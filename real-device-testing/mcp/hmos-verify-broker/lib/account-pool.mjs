import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

export const DEFAULT_ACCOUNT_TTL_SECONDS = 300;
export const MAX_ACCOUNT_TTL_SECONDS = 1800;

const VALID_CREDENTIAL_TYPES = new Set(['token', 'password', 'otp', 'cookie', 'guest', 'custom']);

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function sanitizeKey(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function maskPhone(phone) {
  const s = String(phone || '');
  if (!s) return '';
  if (/^\d{11}$/.test(s)) {
    return `${s.slice(0, 3)}****${s.slice(7)}`;
  }
  if (s.length <= 4) return '****';
  return `${s.slice(0, 2)}****${s.slice(-2)}`;
}

export function maskIdentifier(raw) {
  const s = String(raw || '').trim();
  if (!s) return '****';
  if (/^\d{11}$/.test(s)) {
    return maskPhone(s);
  }
  const atIdx = s.indexOf('@');
  if (atIdx > 0 && atIdx < s.length - 1) {
    const local = s.slice(0, atIdx);
    const domain = s.slice(atIdx + 1);
    const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
    return `${visible}***@${domain}`;
  }
  if (s.length <= 4) return '****';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 2)}****${s.slice(-2)}`;
}

function inferCredentialType(raw, creds) {
  const declared = String(raw.credentialType || raw.authType || raw.type || '').trim().toLowerCase();
  if (declared && VALID_CREDENTIAL_TYPES.has(declared)) {
    return declared;
  }
  if (creds.accessToken || creds.refreshToken) return 'token';
  if (creds.password) return 'password';
  if (creds.cookie) return 'cookie';
  if (creds.otpCode || raw.phone || raw.mobile || raw.phoneNumber) return 'otp';
  return 'guest';
}

function extractCredentials(raw) {
  const creds = raw.credentials && typeof raw.credentials === 'object'
    ? { ...raw.credentials }
    : {};

  if (raw.username && !creds.username) creds.username = String(raw.username);
  if (raw.email && !creds.email) creds.email = String(raw.email);
  if (raw.password && !creds.password) creds.password = String(raw.password);
  const otp = raw.otpCode ?? raw.smsCode;
  if (otp !== undefined && otp !== null && String(otp).trim() !== '' && !creds.otpCode) {
    creds.otpCode = String(otp);
  }
  const accessToken = raw.accessToken ?? raw.token;
  if (accessToken && !creds.accessToken) creds.accessToken = String(accessToken);
  if (raw.refreshToken && !creds.refreshToken) creds.refreshToken = String(raw.refreshToken);
  if (raw.cookie && !creds.cookie) creds.cookie = String(raw.cookie);
  if (raw.headers && typeof raw.headers === 'object' && !creds.headers) {
    creds.headers = raw.headers;
  }
  return creds;
}

function normalizeAccount(raw, idx) {
  const phone = String(raw.phone || raw.mobile || raw.phoneNumber || '').trim();
  const identifier = String(
    raw.identifier || raw.email || raw.username || phone || raw.id || `acc_${idx + 1}`
  ).trim();
  const roles = Array.isArray(raw.roles)
    ? raw.roles.map((r) => String(r).toLowerCase())
    : (raw.role ? [String(raw.role).toLowerCase()] : ['general']);
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((t) => String(t).toLowerCase())
    : [...roles];
  const credentials = extractCredentials(raw);
  const credentialType = inferCredentialType(raw, credentials);

  return {
    id: String(raw.id || identifier || `acc_${idx + 1}`),
    credentialType,
    identifier,
    maskedIdentifier: maskIdentifier(identifier),
    phone,
    maskedPhone: phone ? maskPhone(phone) : '',
    roles,
    tags,
    credentials,
    meta: raw.meta || {}
  };
}

export function loadAccountsFromFile(sourcePath) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw new Error(
      `测试凭证/账号池文件不存在: ${sourcePath}（若项目无账号、支持动态注册临时账号或走契约 Mock，可直接跳过静态账号池）`
    );
  }
  const lower = sourcePath.toLowerCase();
  if (lower.endsWith('.json')) {
    const parsed = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
    const list = Array.isArray(parsed)
      ? parsed
      : (parsed.accounts || parsed.sessions || parsed.credentials || []);
    return list.map((a, idx) => normalizeAccount(a, idx));
  }

  let rawText = '';
  if (lower.endsWith('.jsonl.gz') || lower.endsWith('.gz')) {
    rawText = zlib.gunzipSync(fs.readFileSync(sourcePath)).toString('utf8');
  } else {
    rawText = fs.readFileSync(sourcePath, 'utf8');
  }

  const byKey = new Map();
  let idx = 0;
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    const data = obj.data && typeof obj.data === 'object' ? obj.data : obj;
    const phone = String(data.phone || data.mobile || data.phoneNumber || obj.phone || '').trim();
    const dedupKey = String(
      data.id || data.identifier || data.email || data.username || phone || obj.id || ''
    ).trim();
    if (!dedupKey) continue;
    const category = String(obj.category || obj.role || data.role || 'general').toLowerCase();
    const existing = byKey.get(dedupKey);
    if (!existing) {
      byKey.set(dedupKey, normalizeAccount({
        ...data,
        id: data.id || `acc_${++idx}`,
        ...(phone ? { phone } : {}),
        roles: Array.isArray(data.roles) ? data.roles : [category],
        tags: Array.isArray(data.tags) ? data.tags : [category],
        meta: {
          ...(data.meta && typeof data.meta === 'object' ? data.meta : {}),
          ...(data.nickname || data.name ? { nickname: data.nickname || data.name } : {})
        }
      }, idx));
    } else {
      if (!existing.roles.includes(category)) existing.roles.push(category);
      if (!existing.tags.includes(category)) existing.tags.push(category);
    }
  }
  return Array.from(byKey.values());
}

export class AccountPool {
  constructor(options = {}) {
    this.stateDir = options.stateDir || process.env.HMOS_BROKER_STATE_DIR || path.join(os.homedir(), '.cache', 'hmos-verify-broker');
    this.leaseDir = path.join(this.stateDir, 'account-leases');
    this.nowFn = options.nowFn || (() => Date.now());
    ensureDir(this.leaseDir);
  }

  _lockPath(accountId) {
    return path.join(this.leaseDir, `${sanitizeKey(accountId)}.lock.json`);
  }

  _readLease(accountId) {
    const lp = this._lockPath(accountId);
    if (!fs.existsSync(lp)) return null;
    try {
      const data = JSON.parse(fs.readFileSync(lp, 'utf8'));
      if (data.expiresAt <= this.nowFn()) {
        try { fs.unlinkSync(lp); } catch { /* ignore */ }
        return null;
      }
      return data;
    } catch {
      try { fs.unlinkSync(lp); } catch { /* ignore */ }
      return null;
    }
  }

  acquire({
    sourcePath = '',
    accounts = null,
    roles = ['general'],
    owner = 'agent',
    ttlSeconds = DEFAULT_ACCOUNT_TTL_SECONDS,
    includeSecrets = false,
    includeRawPhone = false
  } = {}) {
    ensureDir(this.leaseDir);
    const boundedTtl = Math.max(30, Math.min(Number(ttlSeconds) || DEFAULT_ACCOUNT_TTL_SECONDS, MAX_ACCOUNT_TTL_SECONDS));
    const exposeSecrets = Boolean(includeSecrets || includeRawPhone);
    const pool = Array.isArray(accounts)
      ? accounts.map((a, i) => normalizeAccount(a, i))
      : loadAccountsFromFile(sourcePath);

    const requestedRoles = Array.isArray(roles) && roles.length > 0 ? roles : ['general'];
    const leaseGroupId = `acgrp_${crypto.randomBytes(6).toString('hex')}`;
    const lockedFiles = [];
    const granted = [];
    const usedIds = new Set();

    try {
      for (const reqRole of requestedRoles) {
        const wanted = String(reqRole || 'general').toLowerCase();
        const candidateList = pool.filter((a) => {
          if (usedIds.has(a.id)) return false;
          if (wanted === 'any' || wanted === 'general') return true;
          return a.roles.includes(wanted) || a.tags.includes(wanted);
        });

        let picked = null;
        for (const acc of candidateList) {
          if (this._readLease(acc.id)) continue;
          const lp = this._lockPath(acc.id);
          const now = this.nowFn();
          const record = {
            leaseGroupId,
            accountId: acc.id,
            credentialType: acc.credentialType,
            maskedIdentifier: acc.maskedIdentifier,
            ...(acc.maskedPhone ? { maskedPhone: acc.maskedPhone } : {}),
            roleAssigned: wanted,
            owner: String(owner || 'agent'),
            acquiredAt: now,
            expiresAt: now + boundedTtl * 1000
          };
          try {
            const fd = fs.openSync(lp, 'wx');
            fs.writeFileSync(fd, JSON.stringify(record, null, 2), 'utf8');
            fs.closeSync(fd);
            lockedFiles.push(lp);
            usedIds.add(acc.id);
            picked = {
              accountId: acc.id,
              credentialType: acc.credentialType,
              roleAssigned: wanted,
              maskedIdentifier: acc.maskedIdentifier,
              ...(acc.maskedPhone ? { maskedPhone: acc.maskedPhone } : {}),
              ...(exposeSecrets
                ? {
                    identifier: acc.identifier,
                    credentials: acc.credentials,
                    ...(acc.phone ? { phone: acc.phone } : {}),
                    ...(acc.credentials.otpCode ? { smsCode: acc.credentials.otpCode } : {})
                  }
                : {}),
              roles: acc.roles,
              tags: acc.tags
            };
            break;
          } catch (err) {
            if (err && err.code === 'EEXIST') continue;
            throw err;
          }
        }

        if (!picked) {
          // Roll back all locks acquired in this atomic batch
          for (const lf of lockedFiles) {
            try { fs.unlinkSync(lf); } catch { /* ignore */ }
          }
          return {
            acquired: false,
            reason: 'INSUFFICIENT_FREE_ACCOUNTS',
            missingRole: wanted,
            hint: `角色 "${wanted}" 无空闲可用测试凭证（可能已被其他并发会话租用，或该角色未配置）。`,
            fallbackAdvice: '若项目无充裕静态账号池，可按身份策略改用：动态注册临时账号、人工登录导出 Token 直注，或单号命名空间隔离（[e2e-<runId>]）+ 写操作短锁。'
          };
        }
        granted.push(picked);
      }

      return {
        acquired: true,
        leaseGroupId,
        ttlSeconds: boundedTtl,
        accounts: granted,
        securityNote: exposeSecrets
          ? '已返回明文测试凭据供运行时注入；严禁将其写入源码、文档、提交记录或汇报原文！'
          : '默认返回脱敏标识；需要运行时自动注入登录/Token 时传入 includeSecrets=true（兼容旧参数 includeRawPhone），且严禁落盘进仓库。'
      };
    } catch (err) {
      for (const lf of lockedFiles) {
        try { fs.unlinkSync(lf); } catch { /* ignore */ }
      }
      throw err;
    }
  }

  release({ leaseGroupId = '', accountId = '' } = {}) {
    ensureDir(this.leaseDir);
    const files = fs.readdirSync(this.leaseDir).filter((f) => f.endsWith('.lock.json'));
    const releasedIds = [];
    for (const file of files) {
      const fullPath = path.join(this.leaseDir, file);
      let data;
      try { data = JSON.parse(fs.readFileSync(fullPath, 'utf8')); } catch { continue; }
      if ((leaseGroupId && data.leaseGroupId === leaseGroupId) || (accountId && data.accountId === accountId)) {
        try { fs.unlinkSync(fullPath); } catch { /* ignore */ }
        releasedIds.push(data.accountId);
      }
    }
    return {
      released: releasedIds.length > 0,
      releasedCount: releasedIds.length,
      releasedAccountIds: releasedIds
    };
  }
}
