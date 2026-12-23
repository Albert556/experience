import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const MAX_LEASE_TTL_SECONDS = 600;
export const DEFAULT_LEASE_TTL_SECONDS = 180;

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function sanitizeId(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

function defaultExec(cmd, args, timeoutMs = 6000) {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return { ok: true, stdout: stdout || '' };
  } catch (err) {
    return {
      ok: false,
      stdout: err && err.stdout ? String(err.stdout) : '',
      stderr: err && err.stderr ? String(err.stderr) : (err ? String(err.message) : '')
    };
  }
}

function parseJsonSafe(raw) {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  // Some CLIs print spinner/status lines before JSON; extract first JSON array/object
  const idxObj = trimmed.indexOf('{');
  const idxArr = trimmed.indexOf('[');
  let start = -1;
  if (idxObj >= 0 && idxArr >= 0) start = Math.min(idxObj, idxArr);
  else start = Math.max(idxObj, idxArr);
  if (start < 0) return null;
  try {
    return JSON.parse(trimmed.slice(start));
  } catch {
    return null;
  }
}

export function discoverDevices(execFn = defaultExec) {
  const devices = [];
  const seen = new Set();

  // 1. HarmonyOS physical devices + running emulators via devecocli
  const devRes = execFn('devecocli', ['device', 'list', '--format', 'json'], 8000);
  const parsedDev = devRes.ok ? parseJsonSafe(devRes.stdout) : null;
  const devItems = Array.isArray(parsedDev)
    ? parsedDev
    : (parsedDev && Array.isArray(parsedDev.devices) ? parsedDev.devices : []);

  for (const item of devItems) {
    const serial = String(item.serial || item.id || item.udid || '').trim();
    if (!serial || seen.has(serial)) continue;
    seen.add(serial);
    const kind = String(item.kind || item.type || '').toLowerCase();
    const isEmu = kind.includes('emulator') || serial.startsWith('127.0.0.1:') || serial.startsWith('emulator-');
    devices.push({
      id: serial,
      name: String(item.name || serial),
      platform: 'harmonyos',
      kind: isEmu ? 'emulator' : 'physical',
      deviceType: String(item.deviceType || item.device_type || 'phone'),
      capabilities: isEmu ? ['L3_UI_EMU'] : ['L4_HMOS_PHYSICAL', 'L3_UI_EMU'],
      online: true
    });
  }

  // Fallback to hdc list targets if devecocli returned empty
  if (devices.length === 0) {
    const hdcRes = execFn('hdc', ['list', 'targets'], 5000);
    if (hdcRes.ok) {
      for (const line of hdcRes.stdout.split(/\r?\n/)) {
        const serial = line.trim();
        if (!serial || serial === '[Empty]' || seen.has(serial)) continue;
        seen.add(serial);
        const isEmu = serial.startsWith('127.0.0.1:');
        devices.push({
          id: serial,
          name: serial,
          platform: 'harmonyos',
          kind: isEmu ? 'emulator' : 'physical',
          deviceType: 'phone',
          capabilities: isEmu ? ['L3_UI_EMU'] : ['L4_HMOS_PHYSICAL', 'L3_UI_EMU'],
          online: true
        });
      }
    }
  }

  // 2. Android peer devices via adb (for dual-device interop verification)
  const adbRes = execFn('adb', ['devices', '-l'], 5000);
  if (adbRes.ok) {
    for (const line of adbRes.stdout.split(/\r?\n/)) {
      const m = line.match(/^(\S+)\s+device\b(.*)$/);
      if (!m) continue;
      const serial = m[1];
      if (seen.has(serial)) continue;
      seen.add(serial);
      const modelMatch = m[2].match(/model:(\S+)/);
      devices.push({
        id: serial,
        name: modelMatch ? modelMatch[1] : serial,
        platform: 'android',
        kind: serial.startsWith('emulator-') ? 'emulator' : 'physical',
        deviceType: 'phone',
        capabilities: ['L4_ANDROID_PEER'],
        online: true
      });
    }
  }

  return devices;
}

export class DevicePool {
  constructor(options = {}) {
    this.stateDir = options.stateDir || process.env.HMOS_BROKER_STATE_DIR || path.join(os.homedir(), '.cache', 'hmos-verify-broker');
    this.leaseDir = path.join(this.stateDir, 'device-leases');
    this.discoverFn = options.discoverFn || (() => discoverDevices());
    this.nowFn = options.nowFn || (() => Date.now());
    ensureDir(this.leaseDir);
  }

  _lockPath(deviceId) {
    return path.join(this.leaseDir, `${sanitizeId(deviceId)}.lock.json`);
  }

  _readLease(deviceId) {
    const lp = this._lockPath(deviceId);
    if (!fs.existsSync(lp)) return null;
    try {
      const data = JSON.parse(fs.readFileSync(lp, 'utf8'));
      if (data.expiresAt <= this.nowFn()) {
        // Stale/expired lease: reap automatically
        try { fs.unlinkSync(lp); } catch { /* ignore race */ }
        return null;
      }
      return data;
    } catch {
      try { fs.unlinkSync(lp); } catch { /* ignore */ }
      return null;
    }
  }

  listPool() {
    ensureDir(this.leaseDir);
    const discovered = this.discoverFn();
    const now = this.nowFn();
    const items = discovered.map((d) => {
      const lease = this._readLease(d.id);
      return {
        ...d,
        status: lease ? 'BUSY' : 'IDLE',
        lease: lease
          ? {
              leaseId: lease.leaseId,
              owner: lease.owner,
              purpose: lease.purpose,
              remainingSeconds: Math.max(0, Math.ceil((lease.expiresAt - now) / 1000))
            }
          : null
      };
    });

    return {
      total: items.length,
      idle: items.filter((i) => i.status === 'IDLE').length,
      busy: items.filter((i) => i.status === 'BUSY').length,
      devices: items
    };
  }

  acquire({ capability = 'L3_UI_EMU', deviceId = '', owner = 'agent', purpose = '', ttlSeconds = DEFAULT_LEASE_TTL_SECONDS } = {}) {
    ensureDir(this.leaseDir);
    const boundedTtl = Math.max(15, Math.min(Number(ttlSeconds) || DEFAULT_LEASE_TTL_SECONDS, MAX_LEASE_TTL_SECONDS));
    const discovered = this.discoverFn();

    let candidates = discovered;
    if (deviceId) {
      candidates = discovered.filter((d) => d.id === deviceId || d.name === deviceId);
    } else if (capability) {
      candidates = discovered.filter((d) => d.capabilities.includes(capability));
      // For L3_UI_EMU, strictly prefer emulators over physical phones so physical phones remain free for L4!
      if (capability === 'L3_UI_EMU') {
        candidates.sort((a, b) => (a.kind === 'emulator' ? 0 : 1) - (b.kind === 'emulator' ? 0 : 1));
      }
    }

    if (candidates.length === 0) {
      return {
        acquired: false,
        reason: 'NO_MATCHING_DEVICE',
        hint: capability === 'L3_UI_EMU'
          ? '未检测到可用 HarmonyOS 模拟器或真机；可用 devecocli emulator start 启动本地模拟器或检查 USB/hdc 连接。'
          : `未找到满足能力 [${capability || deviceId}] 的在线设备。`,
        availableDevices: discovered.map((d) => ({ id: d.id, name: d.name, kind: d.kind, capabilities: d.capabilities }))
      };
    }

    const busyInfo = [];
    for (const dev of candidates) {
      // Clean expired lease before attempting atomic lock creation
      const existing = this._readLease(dev.id);
      if (existing) {
        busyInfo.push({
          deviceId: dev.id,
          name: dev.name,
          owner: existing.owner,
          remainingSeconds: Math.max(1, Math.ceil((existing.expiresAt - this.nowFn()) / 1000))
        });
        continue;
      }

      const lp = this._lockPath(dev.id);
      const now = this.nowFn();
      const lease = {
        leaseId: `dev_${crypto.randomBytes(6).toString('hex')}`,
        deviceId: dev.id,
        deviceName: dev.name,
        platform: dev.platform,
        kind: dev.kind,
        capability,
        owner: String(owner || 'agent'),
        purpose: String(purpose || '').slice(0, 120),
        acquiredAt: now,
        expiresAt: now + boundedTtl * 1000,
        ttlSeconds: boundedTtl
      };

      try {
        const fd = fs.openSync(lp, 'wx');
        fs.writeFileSync(fd, JSON.stringify(lease, null, 2), 'utf8');
        fs.closeSync(fd);
        return {
          acquired: true,
          lease,
          reminder: `已获得短时租约（${boundedTtl}s 上限）。请在确定性脚本跑完后立即调用 device_lease_release，切勿边思考边占机。`
        };
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          const raceLease = this._readLease(dev.id);
          busyInfo.push({
            deviceId: dev.id,
            name: dev.name,
            owner: raceLease ? raceLease.owner : 'unknown',
            remainingSeconds: raceLease ? Math.max(1, Math.ceil((raceLease.expiresAt - this.nowFn()) / 1000)) : 5
          });
          continue;
        }
        throw err;
      }
    }

    const minWait = Math.min(...busyInfo.map((b) => b.remainingSeconds));
    return {
      acquired: false,
      reason: 'ALL_MATCHING_DEVICES_BUSY',
      suggestedRetryAfterSeconds: Math.min(minWait, 15),
      busyDevices: busyInfo
    };
  }

  release({ leaseId = '', deviceId = '', force = false } = {}) {
    ensureDir(this.leaseDir);
    const files = fs.readdirSync(this.leaseDir).filter((f) => f.endsWith('.lock.json'));
    for (const file of files) {
      const fullPath = path.join(this.leaseDir, file);
      let data = null;
      try {
        data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      } catch {
        continue;
      }
      const matchByLease = leaseId && data.leaseId === leaseId;
      const matchByDevice = deviceId && data.deviceId === deviceId && (force || !leaseId);
      if (matchByLease || matchByDevice) {
        try { fs.unlinkSync(fullPath); } catch { /* ignore */ }
        return {
          released: true,
          leaseId: data.leaseId,
          deviceId: data.deviceId,
          heldSeconds: Math.max(0, Math.round((this.nowFn() - data.acquiredAt) / 1000))
        };
      }
    }
    return {
      released: false,
      reason: 'LEASE_NOT_FOUND',
      leaseId: leaseId || null,
      deviceId: deviceId || null
    };
  }
}
