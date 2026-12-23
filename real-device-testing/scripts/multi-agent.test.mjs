import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { evaluateCommandSafety } from '../hooks/guard-verify-safety.mjs';
import { runGlobalInstall } from './install-agent.mjs';
import { runProjectBootstrap } from './bootstrap-project.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = path.resolve(__dirname, '..');
const GUARD_SCRIPT = path.join(KIT_ROOT, 'hooks', 'guard-verify-safety.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('guard-verify-safety blocks TLS bypass, prod debug_server, and raw pixel clicks with zero false positives', () => {
  // Allowed normal commands & read-only inspections
  assert.equal(evaluateCommandSafety('hvigorw test').allowed, true);
  assert.equal(evaluateCommandSafety('devecocli run --apply changes.txt').allowed, true);
  assert.equal(evaluateCommandSafety('grep -rn NODE_TLS_REJECT_UNAUTHORIZED .').allowed, true);
  assert.equal(
    evaluateCommandSafety('hdc shell aa start -b com.demo.app -a EntryAbility --ps debug_server staging-1').allowed,
    true
  );
  assert.equal(
    evaluateCommandSafety('hdc shell aa start -b com.demo.app -a EntryAbility --ps debug_server http://staging-api.example.local').allowed,
    true
  );

  // Blocked: TLS bypass
  const tls = evaluateCommandSafety('NODE_TLS_REJECT_UNAUTHORIZED=0 node probe.mjs');
  assert.equal(tls.allowed, false);
  assert.equal(tls.rule, 'NO_TLS_BYPASS');

  const curlK = evaluateCommandSafety('curl -sSk https://staging.example.local/health');
  assert.equal(curlK.allowed, false);
  assert.equal(curlK.rule, 'NO_TLS_BYPASS');
  assert.equal(evaluateCommandSafety('curl --keepalive-time 30 https://staging.example.local/health').allowed, true);

  // Blocked: production host in debug_server
  const prod = evaluateCommandSafety(
    'hdc shell aa start -b com.demo.app -a EntryAbility --ps debug_server https://api.realprod.cn'
  );
  assert.equal(prod.allowed, false);
  assert.equal(prod.rule, 'NO_PROD_DEBUG_SERVER');

  // Blocked: raw pixel clicks unless explicitly opted in
  const click = evaluateCommandSafety('hdc shell uitest uiInput click 540 1200');
  assert.equal(click.allowed, false);
  assert.equal(click.rule, 'NO_RAW_PIXEL_CLICK');

  const exemptedClick = evaluateCommandSafety('HMOS_ALLOW_RAW_CLICK=1 hdc shell uitest uiInput click 540 1200');
  assert.equal(exemptedClick.allowed, true);
});

test('guard-verify-safety speaks both Antigravity and Claude Code / Grok Build wire protocols', () => {
  // Antigravity protocol: exit 0 + stdout JSON decision="deny"
  const agyDeny = spawnSync('node', [GUARD_SCRIPT, '--format', 'antigravity'], {
    input: JSON.stringify({
      toolCall: { name: 'run_command', args: { CommandLine: 'curl --insecure https://test.local' } }
    }),
    encoding: 'utf8'
  });
  assert.equal(agyDeny.status, 0);
  const agyOut = JSON.parse(agyDeny.stdout.trim());
  assert.equal(agyOut.decision, 'deny');
  assert.ok(agyOut.reason.includes('NO_TLS_BYPASS'));

  // Antigravity allow: exit 0 + {}
  const agyAllow = spawnSync('node', [GUARD_SCRIPT, '--format', 'antigravity'], {
    input: JSON.stringify({
      toolCall: { name: 'run_command', args: { CommandLine: 'hvigorw test' } }
    }),
    encoding: 'utf8'
  });
  assert.equal(agyAllow.status, 0);
  assert.deepEqual(JSON.parse(agyAllow.stdout.trim()), {});

  // Claude Code / Grok Build protocol: exit 2 + stderr reason
  const claudeDeny = spawnSync('node', [GUARD_SCRIPT, '--format', 'claude'], {
    input: JSON.stringify({
      tool_name: 'Bash',
      tool_input: { command: 'hdc shell uitest uiInput click 100 200' }
    }),
    encoding: 'utf8'
  });
  assert.equal(claudeDeny.status, 2);
  assert.ok(claudeDeny.stderr.includes('NO_RAW_PIXEL_CLICK'));
});

test('install-agent installs idempotently across all 6 agents, preserves existing configs, and uninstalls cleanly', () => {
  const fakeHome = makeTempDir('hmos-home-');
  const sharedStateDir = path.join(fakeHome, '.cache', 'hmos-verify-broker');

  // Seed existing personal configs to verify zero data loss
  fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true });
  fs.writeFileSync(
    path.join(fakeHome, '.codex', 'config.toml'),
    'model = "gpt-5"\n\n[mcp_servers.context7]\ncommand = "npx"\nargs = ["-y", "@upstash/context7-mcp"]\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(fakeHome, '.claude.json'),
    JSON.stringify({ theme: 'dark', mcpServers: { existingServer: { command: 'echo' } } }, null, 2),
    'utf8'
  );

  // 1. Install for all agents
  const res1 = runGlobalInstall({
    agents: 'all',
    home: fakeHome,
    stateDir: sharedStateDir,
    withMcp: true,
    withHooks: true,
    copy: false,
    force: false,
    dryRun: false,
    uninstall: false
  });
  assert.deepEqual(res1.detectedOrSelectedAgents, ['antigravity', 'claude', 'codex', 'grok', 'cursor', 'gemini']);

  // Verify Antigravity plugin created and config.json untouched
  const agyPluginDir = path.join(fakeHome, '.gemini', 'config', 'plugins', 'hmos-verify-kit');
  assert.equal(fs.existsSync(path.join(agyPluginDir, 'plugin.json')), true);
  assert.equal(fs.existsSync(path.join(agyPluginDir, 'mcp_config.json')), true);
  assert.equal(fs.existsSync(path.join(agyPluginDir, 'hooks.json')), true);
  assert.equal(fs.existsSync(path.join(agyPluginDir, 'agents', 'hmos-verifier.md')), true);
  assert.equal(fs.existsSync(path.join(fakeHome, '.gemini', 'config', 'config.json')), false);

  // Verify Claude Code preserved existingServer and added broker + subagent + skills
  const claudeCfg = JSON.parse(fs.readFileSync(path.join(fakeHome, '.claude.json'), 'utf8'));
  assert.equal(claudeCfg.theme, 'dark');
  assert.ok(claudeCfg.mcpServers.existingServer);
  assert.equal(claudeCfg.mcpServers['hmos-verify-broker'].env.HMOS_BROKER_STATE_DIR, sharedStateDir);
  assert.equal(fs.existsSync(path.join(fakeHome, '.claude', 'agents', 'hmos-verifier.md')), true);
  assert.equal(fs.lstatSync(path.join(fakeHome, '.claude', 'skills', 'hmos-layered-verify')).isSymbolicLink(), true);

  // Verify Codex preserved context7 and added managed block + TOML subagent + shared ~/.agents/skills
  const codexToml = fs.readFileSync(path.join(fakeHome, '.codex', 'config.toml'), 'utf8');
  assert.ok(codexToml.includes('[mcp_servers.context7]'));
  assert.ok(codexToml.includes('[mcp_servers.hmos-verify-broker]'));
  assert.equal(fs.existsSync(path.join(fakeHome, '.codex', 'agents', 'hmos-verifier.toml')), true);
  assert.equal(fs.lstatSync(path.join(fakeHome, '.agents', 'skills', 'hmos-visual-audit')).isSymbolicLink(), true);

  // Verify Grok Build plugin symlink + config.toml + subagent
  assert.equal(fs.lstatSync(path.join(fakeHome, '.grok', 'plugins', 'hmos-verify-kit')).isSymbolicLink(), true);
  assert.ok(fs.readFileSync(path.join(fakeHome, '.grok', 'config.toml'), 'utf8').includes('[mcp_servers.hmos-verify-broker]'));
  assert.equal(fs.existsSync(path.join(fakeHome, '.grok', 'agents', 'hmos-verifier.md')), true);

  // Verify Cursor & Gemini CLI shared same stateDir
  const cursorCfg = JSON.parse(fs.readFileSync(path.join(fakeHome, '.cursor', 'mcp.json'), 'utf8'));
  const geminiCfg = JSON.parse(fs.readFileSync(path.join(fakeHome, '.gemini', 'settings.json'), 'utf8'));
  assert.equal(cursorCfg.mcpServers['hmos-verify-broker'].env.HMOS_BROKER_STATE_DIR, sharedStateDir);
  assert.equal(geminiCfg.mcpServers['hmos-verify-broker'].env.HMOS_BROKER_STATE_DIR, sharedStateDir);

  // 2. Idempotent second run
  const res2 = runGlobalInstall({
    agents: 'all',
    home: fakeHome,
    stateDir: sharedStateDir,
    withMcp: true,
    withHooks: true,
    copy: false,
    force: false,
    dryRun: false,
    uninstall: false
  });
  assert.ok(res2.actions.every((a) => a.status === 'unchanged'));

  // 3. Clean uninstall preserves user's own configs
  runGlobalInstall({
    agents: 'all',
    home: fakeHome,
    stateDir: sharedStateDir,
    withMcp: true,
    withHooks: true,
    copy: false,
    force: false,
    dryRun: false,
    uninstall: true
  });
  const claudeAfter = JSON.parse(fs.readFileSync(path.join(fakeHome, '.claude.json'), 'utf8'));
  assert.ok(claudeAfter.mcpServers.existingServer);
  assert.equal(claudeAfter.mcpServers['hmos-verify-broker'], undefined);

  const codexAfter = fs.readFileSync(path.join(fakeHome, '.codex', 'config.toml'), 'utf8');
  assert.ok(codexAfter.includes('[mcp_servers.context7]'));
  assert.equal(codexAfter.includes('hmos-verify-broker'), false);
  assert.equal(fs.existsSync(agyPluginDir), false);

  fs.rmSync(fakeHome, { recursive: true, force: true });
});

test('bootstrap-project generates multi-agent adapters safely with conflict protection', () => {
  const projectDir = makeTempDir('hmos-proj-');
  // Pre-existing AGENTS.md and .mcp.json should never be clobbered
  fs.writeFileSync(path.join(projectDir, 'AGENTS.md'), '# Existing Project Rules\n', 'utf8');
  fs.writeFileSync(
    path.join(projectDir, '.mcp.json'),
    JSON.stringify({ mcpServers: { db: { command: 'sqlite-mcp' } } }, null, 2),
    'utf8'
  );

  const summary = runProjectBootstrap({
    target: projectDir,
    agents: 'all',
    appName: 'DemoApp',
    withMcp: true,
    withHooks: true,
    dryRun: false,
    force: false
  });

  // Existing AGENTS.md preserved; sidecar created
  assert.equal(fs.readFileSync(path.join(projectDir, 'AGENTS.md'), 'utf8'), '# Existing Project Rules\n');
  assert.ok(summary.sidecar.includes('AGENTS.md.kit-template'));

  // Thin pointers & subagents created for all agents
  assert.ok(fs.readFileSync(path.join(projectDir, 'CLAUDE.md'), 'utf8').startsWith('@AGENTS.md'));
  assert.equal(fs.existsSync(path.join(projectDir, 'GEMINI.md')), true);
  assert.equal(fs.existsSync(path.join(projectDir, '.cursor', 'rules', 'hmos-verify.mdc')), true);
  assert.equal(fs.existsSync(path.join(projectDir, '.agents', 'skills', 'hmos-layered-verify', 'SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(projectDir, '.claude', 'skills', 'hmos-layered-verify', 'SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(projectDir, '.claude', 'agents', 'hmos-verifier.md')), true);
  assert.equal(fs.existsSync(path.join(projectDir, '.codex', 'agents', 'hmos-verifier.toml')), true);
  assert.equal(fs.existsSync(path.join(projectDir, '.grok', 'agents', 'hmos-verifier.md')), true);
  assert.equal(fs.existsSync(path.join(projectDir, '.agents', 'plugins', 'hmos-verify-kit', 'hooks.json')), true);

  // .mcp.json merged without dropping existing `db` server
  const mcpJson = JSON.parse(fs.readFileSync(path.join(projectDir, '.mcp.json'), 'utf8'));
  assert.ok(mcpJson.mcpServers.db);
  assert.ok(mcpJson.mcpServers['hmos-verify-broker']);

  // Codex & Grok TOML configs created
  assert.ok(fs.readFileSync(path.join(projectDir, '.codex', 'config.toml'), 'utf8').includes('[mcp_servers.hmos-verify-broker]'));
  assert.ok(fs.readFileSync(path.join(projectDir, '.grok', 'config.toml'), 'utf8').includes('[mcp_servers.hmos-verify-broker]'));

  fs.rmSync(projectDir, { recursive: true, force: true });
});
