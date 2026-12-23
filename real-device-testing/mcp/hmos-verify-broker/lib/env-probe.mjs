import fs from 'node:fs';
import { URL } from 'node:url';

const DEFAULT_TIMEOUT_MS = 3000;

export function isLikelyProductionHost(hostname, allowedHosts = []) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (allowedHosts.some((rule) => {
    const r = String(rule || '').trim().toLowerCase();
    if (!r) return false;
    if (r.startsWith('*.')) return host.endsWith(r.slice(1)) && host.length > r.length - 1;
    return host === r;
  })) {
    return false;
  }
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
  if (/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) return false;
  if (
    host.includes('-lan.') ||
    host.includes('.lan.') ||
    host.includes('-test.') ||
    host.includes('.test.') ||
    host.includes('-staging.') ||
    host.includes('.staging.') ||
    host.endsWith('.local')
  ) {
    return false;
  }
  return true;
}

function getByPath(obj, dotPath) {
  if (!dotPath) return undefined;
  return dotPath.split('.').reduce((acc, part) => (acc != null ? acc[part] : undefined), obj);
}

async function runSingleProbe(probe, allowedHosts = []) {
  const id = String(probe.id || probe.name || probe.url);
  const name = String(probe.name || id);
  const method = String(probe.method || 'GET').toUpperCase();
  const timeoutMs = Math.max(500, Math.min(Number(probe.timeoutMs) || DEFAULT_TIMEOUT_MS, 10000));
  const started = Date.now();

  let parsedUrl;
  try {
    parsedUrl = new URL(probe.url);
  } catch {
    return {
      id,
      name,
      status: 'INVALID_CONFIG',
      blocked: false,
      latencyMs: 0,
      reason: `URL 非法: ${probe.url}`
    };
  }

  if (isLikelyProductionHost(parsedUrl.hostname, allowedHosts)) {
    return {
      id,
      name,
      status: 'FORBIDDEN_PROD_HOST',
      blocked: true,
      latencyMs: 0,
      reason: `安全拦截：主机 ${parsedUrl.hostname} 不在测试环境白名单中，拒绝探测生产域名。`
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const fetchInit = {
      method,
      headers: probe.headers || {},
      signal: controller.signal
    };
    if (probe.body !== undefined && method !== 'GET' && method !== 'HEAD') {
      fetchInit.body = typeof probe.body === 'string' ? probe.body : JSON.stringify(probe.body);
      if (!fetchInit.headers['content-type'] && !fetchInit.headers['Content-Type']) {
        fetchInit.headers = { ...fetchInit.headers, 'content-type': 'application/json' };
      }
    }

    const res = await fetch(probe.url, fetchInit);
    const text = await res.text();
    const latencyMs = Date.now() - started;

    const expectedStatuses = Array.isArray(probe.expectStatus)
      ? probe.expectStatus
      : (probe.expectStatus ? [probe.expectStatus] : [200]);

    if (!expectedStatuses.includes(res.status)) {
      return {
        id,
        name,
        status: 'ENV_BLOCKED',
        blocked: true,
        httpStatus: res.status,
        latencyMs,
        reason: `HTTP 状态码 ${res.status} 不在预期 ${JSON.stringify(expectedStatuses)} 内`,
        snippet: text.slice(0, 200)
      };
    }

    if (Array.isArray(probe.forbidBodyContains)) {
      for (const bad of probe.forbidBodyContains) {
        if (bad && text.includes(bad)) {
          return {
            id,
            name,
            status: 'ENV_BLOCKED',
            blocked: true,
            httpStatus: res.status,
            latencyMs,
            reason: `响应命中已知服务端阻塞关键字: "${bad}"`,
            snippet: text.slice(0, 200)
          };
        }
      }
    }

    if (probe.expectNonEmptyArrayPath) {
      let parsedBody = null;
      try { parsedBody = JSON.parse(text); } catch { /* ignore */ }
      const val = getByPath(parsedBody, probe.expectNonEmptyArrayPath);
      if (!Array.isArray(val) || val.length === 0) {
        return {
          id,
          name,
          status: 'ENV_BLOCKED',
          blocked: true,
          httpStatus: res.status,
          latencyMs,
          reason: `预期非空数组字段 "${probe.expectNonEmptyArrayPath}" 为空或缺失（疑似测试环境索引/数据未就绪）`
        };
      }
    }

    return {
      id,
      name,
      status: 'PASS',
      blocked: false,
      httpStatus: res.status,
      latencyMs
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const cause = err && err.cause ? err.cause : err;
    const code = (cause && cause.code) || (err && err.name) || 'NETWORK_ERROR';
    const message = (cause && cause.message) || (err && err.message) || String(err);

    let category = 'ENV_BLOCKED';
    let hint = '测试环境不可达或超时';
    if (String(code).includes('CERT') || String(code).includes('TLS') || message.toLowerCase().includes('certificate')) {
      hint = 'TLS 证书校验失败（等同端侧 CURLcode 60）。严禁修改客户端跳过 TLS 校验，应直接标记外部阻塞！';
    } else if (code === 'AbortError') {
      hint = `超过 ${timeoutMs}ms 探测超时`;
    }

    return {
      id,
      name,
      status: category,
      blocked: true,
      errorCode: String(code),
      latencyMs,
      reason: `${hint} (${code}: ${message.slice(0, 160)})`
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runPreflightProbe({ configPath = '', probes = [], allowedHosts = [] } = {}) {
  let effectiveProbes = Array.isArray(probes) ? [...probes] : [];
  let effectiveAllowed = Array.isArray(allowedHosts) ? [...allowedHosts] : [];

  if (configPath) {
    if (!fs.existsSync(configPath)) {
      return {
        healthy: false,
        error: `探针配置文件不存在: ${configPath}`
      };
    }
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (Array.isArray(cfg.probes)) effectiveProbes = [...cfg.probes, ...effectiveProbes];
    if (Array.isArray(cfg.allowedHosts)) effectiveAllowed = [...cfg.allowedHosts, ...effectiveAllowed];
  }

  if (effectiveProbes.length === 0) {
    return {
      healthy: true,
      checkedAt: new Date().toISOString(),
      total: 0,
      passed: 0,
      blockedItems: [],
      details: [],
      note: '未提供探测项。建议在项目中配置 env-probe.config.json 以在 3 秒内识别测试服外部阻塞。'
    };
  }

  const results = await Promise.all(effectiveProbes.map((p) => runSingleProbe(p, effectiveAllowed)));
  const blockedItems = results.filter((r) => r.blocked).map((r) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    reason: r.reason
  }));

  return {
    healthy: blockedItems.length === 0,
    checkedAt: new Date().toISOString(),
    total: results.length,
    passed: results.filter((r) => r.status === 'PASS').length,
    blockedCount: blockedItems.length,
    blockedItems,
    details: results,
    guidance: blockedItems.length > 0
      ? '检测到外部环境阻塞项：请将其直接标记为 ENV_BLOCKED 写入 docs/status.md，严禁在真机上重复点击碰壁或放宽客户端安全校验。'
      : '测试环境探针全部通过，可继续执行 L2/L3/L4 验证。'
  };
}
