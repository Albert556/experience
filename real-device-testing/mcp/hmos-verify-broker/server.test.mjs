import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { DevicePool } from './lib/device-pool.mjs';
import { runPreflightProbe, isLikelyProductionHost } from './lib/env-probe.mjs';
import { AccountPool } from './lib/account-pool.mjs';
import { makeContactSheet } from './lib/contact-sheet.mjs';
import { recordVerification, queryDeltaVerification } from './lib/verify-ledger.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(__dirname, 'server.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('DevicePool prefers emulator for L3, enforces atomic lease & stale expiry', () => {
  const stateDir = makeTempDir('hmos-devpool-');
  let fakeNow = 1_700_000_000_000;
  const fakeDevices = [
    {
      id: 'PHY001',
      name: 'HMOS_Physical_Phone',
      platform: 'harmonyos',
      kind: 'physical',
      deviceType: 'phone',
      capabilities: ['L4_HMOS_PHYSICAL', 'L3_UI_EMU'],
      online: true
    },
    {
      id: '127.0.0.1:5555',
      name: 'HarmonyOS_Phone_Emu',
      platform: 'harmonyos',
      kind: 'emulator',
      deviceType: 'phone',
      capabilities: ['L3_UI_EMU'],
      online: true
    }
  ];

  const pool = new DevicePool({
    stateDir,
    discoverFn: () => fakeDevices,
    nowFn: () => fakeNow
  });

  // L3 must pick emulator first, leaving physical phone idle for L4!
  const l3 = pool.acquire({ capability: 'L3_UI_EMU', owner: 'worker-ui', ttlSeconds: 60 });
  assert.equal(l3.acquired, true);
  assert.equal(l3.lease.deviceId, '127.0.0.1:5555');

  // L4 simultaneously gets physical phone!
  const l4 = pool.acquire({ capability: 'L4_HMOS_PHYSICAL', owner: 'worker-rtc', ttlSeconds: 60 });
  assert.equal(l4.acquired, true);
  assert.equal(l4.lease.deviceId, 'PHY001');

  // Third request sees ALL_MATCHING_DEVICES_BUSY
  const blocked = pool.acquire({ capability: 'L3_UI_EMU', owner: 'worker-3', ttlSeconds: 60 });
  assert.equal(blocked.acquired, false);
  assert.equal(blocked.reason, 'ALL_MATCHING_DEVICES_BUSY');

  // Advance clock past TTL -> stale lease automatically reaped
  fakeNow += 61_000;
  const afterExpire = pool.acquire({ capability: 'L3_UI_EMU', owner: 'worker-3', ttlSeconds: 120 });
  assert.equal(afterExpire.acquired, true);
  assert.equal(afterExpire.lease.deviceId, '127.0.0.1:5555');

  const rel = pool.release({ leaseId: afterExpire.lease.leaseId });
  assert.equal(rel.released, true);
  assert.equal(pool.listPool().idle, 2);

  fs.rmSync(stateDir, { recursive: true, force: true });
});

test('EnvProbe detects healthy endpoints, empty-array ENV_BLOCKED, and blocks prod hosts', async () => {
  assert.equal(isLikelyProductionHost('api.production-app.cn'), true);
  assert.equal(isLikelyProductionHost('127.0.0.1'), false);
  assert.equal(isLikelyProductionHost('staging-api.example-lan.local'), false);

  const srv = http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { items: [{ id: 1 }] } }));
    } else if (req.url === '/empty-search') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { items: [] } }));
    } else if (req.url === '/missing-table') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Table demo_config_table does not exist' }));
    } else {
      res.writeHead(500);
      res.end('err');
    }
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();

  try {
    const report = await runPreflightProbe({
      probes: [
        { id: 'gw', name: 'Gateway', url: `http://127.0.0.1:${port}/ok`, expectNonEmptyArrayPath: 'data.items' },
        { id: 'search', name: 'Search Index', url: `http://127.0.0.1:${port}/empty-search`, expectNonEmptyArrayPath: 'data.items' },
        { id: 'cancel', name: 'Config Check', url: `http://127.0.0.1:${port}/missing-table`, forbidBodyContains: ['demo_config_table'] },
        { id: 'prod', name: 'Prod Guard', url: 'https://api.realprod.cn/v1/ping' }
      ]
    });

    assert.equal(report.healthy, false);
    assert.equal(report.passed, 1);
    assert.equal(report.blockedCount, 3);
    const byId = Object.fromEntries(report.details.map((d) => [d.id, d]));
    assert.equal(byId.gw.status, 'PASS');
    assert.equal(byId.search.status, 'ENV_BLOCKED');
    assert.equal(byId.cancel.status, 'ENV_BLOCKED');
    assert.equal(byId.prod.status, 'FORBIDDEN_PROD_HOST');
  } finally {
    srv.close();
  }
});

test('AccountPool leases disjoint accounts atomically from jsonl.gz and rolls back on shortage', () => {
  const dir = makeTempDir('hmos-accpool-');
  const snapPath = path.join(dir, 'snapshot.jsonl.gz');
  const rows = [
    { category: 'buyer', data: { id: 'b1', phone: '16000001001' } },
    { category: 'buyer', data: { id: 'b2', phone: '16000001002' } },
    { category: 'seller', data: { id: 's1', phone: '16000002001' } }
  ].map((o) => JSON.stringify(o)).join('\n');
  fs.writeFileSync(snapPath, zlib.gzipSync(Buffer.from(rows, 'utf8')));

  const pool = new AccountPool({ stateDir: dir });

  const g1 = pool.acquire({ sourcePath: snapPath, roles: ['buyer', 'seller'], owner: 'w1' });
  assert.equal(g1.acquired, true);
  assert.equal(g1.accounts.length, 2);
  assert.equal(g1.accounts[0].maskedPhone, '160****1001');
  assert.equal(g1.accounts[0].phone, undefined); // masked by default

  // Second concurrent worker wants buyer + seller, but only 1 seller existed -> must fail AND roll back buyer b2!
  const g2 = pool.acquire({ sourcePath: snapPath, roles: ['buyer', 'seller'], owner: 'w2' });
  assert.equal(g2.acquired, false);
  assert.equal(g2.missingRole, 'seller');

  // Verify b2 was rolled back cleanly and is still free for a single buyer request
  const g3 = pool.acquire({ sourcePath: snapPath, roles: ['buyer'], owner: 'w3', includeRawPhone: true });
  assert.equal(g3.acquired, true);
  assert.equal(g3.accounts[0].phone, '16000001002');

  const rel1 = pool.release({ leaseGroupId: g1.leaseGroupId });
  assert.equal(rel1.releasedCount, 2);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('AccountPool supports generic non-phone credentials (token/password/cookie/guest) without hardcoded OTP', () => {
  const dir = makeTempDir('hmos-credpool-');
  const poolPath = path.join(dir, 'auth-sessions.json');
  fs.writeFileSync(
    poolPath,
    JSON.stringify({
      sessions: [
        {
          id: 'oauth_user_1',
          credentialType: 'token',
          identifier: 'alice@example.com',
          roles: ['member'],
          credentials: { accessToken: 'tok_secret_abc', refreshToken: 'ref_xyz' }
        },
        {
          id: 'admin_pwd_1',
          credentialType: 'password',
          username: 'ops_admin',
          password: 'demo-password',
          roles: ['admin']
        },
        {
          id: 'guest_1',
          credentialType: 'guest',
          roles: ['guest']
        }
      ]
    }),
    'utf8'
  );

  const pool = new AccountPool({ stateDir: dir });

  // Masked by default
  const masked = pool.acquire({ sourcePath: poolPath, roles: ['member', 'admin'], owner: 'w1' });
  assert.equal(masked.acquired, true);
  assert.equal(masked.accounts[0].credentialType, 'token');
  assert.equal(masked.accounts[0].maskedIdentifier, 'al***@example.com');
  assert.equal(masked.accounts[0].credentials, undefined);
  assert.equal(masked.accounts[1].credentialType, 'password');
  assert.equal(masked.accounts[1].maskedIdentifier, 'op****in');
  assert.equal(masked.accounts[1].credentials, undefined);

  // Release and acquire with includeSecrets=true
  pool.release({ leaseGroupId: masked.leaseGroupId });
  const raw = pool.acquire({ sourcePath: poolPath, roles: ['member', 'guest'], owner: 'w2', includeSecrets: true });
  assert.equal(raw.acquired, true);
  assert.equal(raw.accounts[0].credentials.accessToken, 'tok_secret_abc');
  assert.equal(raw.accounts[0].smsCode, undefined); // never injects hardcoded 123456
  assert.equal(raw.accounts[1].credentialType, 'guest');
  assert.equal(raw.accounts[1].smsCode, undefined);

  // Shortage returns fallbackAdvice
  const shortage = pool.acquire({ sourcePath: poolPath, roles: ['member'], owner: 'w3' });
  assert.equal(shortage.acquired, false);
  assert.ok(shortage.fallbackAdvice.includes('动态注册'));

  pool.release({ leaseGroupId: raw.leaseGroupId });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ContactSheet stitches sample PNGs into a reduced grid image', () => {
  const dir = makeTempDir('hmos-sheet-');
  const imgs = [path.join(dir, 'a.png'), path.join(dir, 'b.png'), path.join(dir, 'c.png'), path.join(dir, 'd.png')];
  // Create 4 synthetic phone-aspect PNGs via PIL
  execFileSync('python3', [
    '-c',
    `
import sys
from PIL import Image
for i, p in enumerate(sys.argv[1:]):
    Image.new("RGB", (1080, 2340), (40*i, 80, 180)).save(p)
`,
    ...imgs
  ]);

  const outPath = path.join(dir, 'contact_sheet.png');
  const res = makeContactSheet({
    images: imgs.map((p, idx) => ({ path: p, label: `Screen ${idx + 1}` })),
    outputPath: outPath,
    tileWidth: 360,
    redactTopStatusBarPx: 80
  });

  assert.equal(fs.existsSync(outPath), true);
  assert.equal(res.inputCount, 4);
  assert.equal(res.grid, '2x2');
  assert.ok(res.pixelReductionPercent > 75, `Expected >75% pixel reduction, got ${res.pixelReductionPercent}`);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('VerifyLedger computes accurate delta reuse vs rerun decisions', () => {
  const dir = makeTempDir('hmos-ledger-');

  recordVerification({
    projectRoot: dir,
    module: 'auth',
    layer: 'L2',
    commitSha: 'abc1234',
    status: 'PASS',
    watchedPaths: ['entry/src/main/ets/features/auth']
  });
  recordVerification({
    projectRoot: dir,
    module: 'wallet',
    layer: 'L2',
    commitSha: 'abc1234',
    status: 'PASS',
    watchedPaths: ['entry/src/main/ets/features/wallet']
  });
  recordVerification({
    projectRoot: dir,
    module: 'analytics_report',
    layer: 'L2',
    commitSha: 'abc1234',
    status: 'ENV_BLOCKED',
    watchedPaths: ['entry/src/main/ets/features/report']
  });

  // Changing only wallet -> auth reused, wallet must rerun, ai_report stays envBlocked
  const q1 = queryDeltaVerification({
    projectRoot: dir,
    changedFiles: ['entry/src/main/ets/features/wallet/WalletVm.ets']
  });
  assert.equal(q1.reusableCount, 1);
  assert.equal(q1.reusable[0].module, 'auth');
  assert.equal(q1.mustRerunCount, 1);
  assert.equal(q1.mustRerun[0].module, 'wallet');
  assert.equal(q1.envBlockedCount, 1);

  // Changing shared base triggers both PASS modules
  const q2 = queryDeltaVerification({
    projectRoot: dir,
    changedFiles: ['entry/src/main/ets/shared/environment/AppHttpTransport.ets']
  });
  assert.equal(q2.sharedDependencyChanged, true);
  assert.equal(q2.mustRerunCount, 2);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('MCP Stdio Server responds to initialize, tools/list, and tools/call end-to-end', async () => {
  const stateDir = makeTempDir('hmos-mcp-e2e-');
  const proc = spawn('node', [SERVER_PATH], {
    env: { ...process.env, HMOS_BROKER_STATE_DIR: stateDir },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const responses = [];
  let buf = '';
  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) responses.push(JSON.parse(line));
    }
  });

  const send = (obj) => proc.stdin.write(`${JSON.stringify(obj)}\n`);
  const waitForId = async (id) => {
    for (let i = 0; i < 60; i++) {
      const found = responses.find((r) => r.id === id);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`Timeout waiting for JSON-RPC response id=${id}`);
  };

  try {
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } } });
    const r1 = await waitForId(1);
    assert.equal(r1.result.serverInfo.name, 'hmos-verify-broker');
    assert.equal(r1.result.protocolVersion, '2025-03-26');

    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const r2 = await waitForId(2);
    assert.equal(r2.result.tools.length, 9);

    send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'verify_ledger_record',
        arguments: {
          projectRoot: stateDir,
          module: 'smoke',
          layer: 'L2',
          commitSha: '1234567',
          status: 'PASS',
          watchedPaths: ['entry/src/main/ets/features/smoke']
        }
      }
    });
    const r3 = await waitForId(3);
    assert.equal(r3.result.isError, false);
    const payload = JSON.parse(r3.result.content[0].text);
    assert.equal(payload.recorded, true);
  } finally {
    proc.stdin.end();
    proc.kill();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
