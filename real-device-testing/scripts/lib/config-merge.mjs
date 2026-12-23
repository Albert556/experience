import fs from 'node:fs';
import path from 'node:path';

export const KNOWN_AGENTS = ['antigravity', 'claude', 'codex', 'grok', 'cursor', 'gemini'];
export const DEFAULT_PROJECT_AGENTS = ['antigravity', 'claude', 'codex', 'grok'];
export const MCP_SERVER_NAME = 'hmos-verify-broker';
export const TOML_BLOCK_ID = 'hmos-verify-broker';

export function parseAgentList(raw, { defaultList = DEFAULT_PROJECT_AGENTS, allowAuto = false } = {}) {
  if (!raw) return [...defaultList];
  const norm = String(raw).trim().toLowerCase();
  if (!norm) return [...defaultList];
  if (norm === 'all') return [...KNOWN_AGENTS];
  if (norm === 'auto' && allowAuto) return ['auto'];

  const parts = norm.split(',').map((s) => s.trim()).filter(Boolean);
  const resolved = [];
  for (const p of parts) {
    const alias = p === 'claude-code' ? 'claude'
      : p === 'grok-build' ? 'grok'
      : p === 'agy' ? 'antigravity'
      : p === 'gemini-cli' ? 'gemini'
      : p;
    if (!KNOWN_AGENTS.includes(alias)) {
      throw new Error(`未知 Agent 名称: "${p}"（支持: ${KNOWN_AGENTS.join(', ')}, all${allowAuto ? ', auto' : ''}）`);
    }
    if (!resolved.includes(alias)) resolved.push(alias);
  }
  return resolved;
}

export function buildBrokerMcpEntry({ serverAbsPath, stateDir }) {
  return {
    command: 'node',
    args: [serverAbsPath],
    env: {
      HMOS_BROKER_STATE_DIR: stateDir
    }
  };
}

function escapeTomlString(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildBrokerTomlBlock({
  serverAbsPath,
  stateDir,
  startupTimeoutSec = 15,
  toolTimeoutSec = 300
}) {
  return [
    `[mcp_servers.${MCP_SERVER_NAME}]`,
    `command = "node"`,
    `args = ["${escapeTomlString(serverAbsPath)}"]`,
    `startup_timeout_sec = ${startupTimeoutSec}`,
    `tool_timeout_sec = ${toolTimeoutSec}`,
    '',
    `[mcp_servers.${MCP_SERVER_NAME}.env]`,
    `HMOS_BROKER_STATE_DIR = "${escapeTomlString(stateDir)}"`
  ].join('\n');
}

export function buildAntigravityHooksJson(guardScriptAbsPath) {
  return {
    'hmos-verify-safety': {
      PreToolUse: [
        {
          matcher: 'run_command',
          hooks: [
            {
              type: 'command',
              command: `node "${guardScriptAbsPath}" --format antigravity`,
              timeout: 10
            }
          ]
        }
      ]
    }
  };
}

function atomicWriteFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

/**
 * 幂等、无损合并 JSON 配置文件中的 mcpServers[serverName]，保留其他全部键与配置。
 */
export function upsertJsonMcpServer(filePath, serverName, serverEntry, { dryRun = false } = {}) {
  let root = {};
  let existed = false;

  if (fs.existsSync(filePath)) {
    existed = true;
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (raw) {
      try {
        root = JSON.parse(raw);
      } catch (err) {
        throw new Error(`现有 JSON 配置文件解析失败，为避免破坏配置已中止写入 (${filePath}): ${err.message}`);
      }
      if (!root || typeof root !== 'object' || Array.isArray(root)) {
        throw new Error(`现有 JSON 配置根节点不是对象 (${filePath})`);
      }
    }
  }

  if (!root.mcpServers || typeof root.mcpServers !== 'object' || Array.isArray(root.mcpServers)) {
    root.mcpServers = {};
  }

  const prev = root.mcpServers[serverName];
  const nextJson = JSON.stringify(serverEntry);
  const unchanged = prev && JSON.stringify(prev) === nextJson;
  if (unchanged) {
    return { status: 'unchanged', path: filePath };
  }

  root.mcpServers[serverName] = serverEntry;
  if (!dryRun) {
    atomicWriteFile(filePath, JSON.stringify(root, null, 2) + '\n');
  }
  return { status: existed ? 'updated' : 'created', path: filePath };
}

export function removeJsonMcpServer(filePath, serverName, { dryRun = false } = {}) {
  if (!fs.existsSync(filePath)) {
    return { status: 'absent', path: filePath };
  }
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return { status: 'absent', path: filePath };

  let root;
  try {
    root = JSON.parse(raw);
  } catch {
    return { status: 'skipped_invalid_json', path: filePath };
  }
  if (!root || !root.mcpServers || !(serverName in root.mcpServers)) {
    return { status: 'absent', path: filePath };
  }

  delete root.mcpServers[serverName];
  if (!dryRun) {
    atomicWriteFile(filePath, JSON.stringify(root, null, 2) + '\n');
  }
  return { status: 'removed', path: filePath };
}

/**
 * 幂等、无损合并 TOML 托管块（用于 ~/.codex/config.toml、~/.grok/config.toml 等）。
 */
export function upsertTomlManagedBlock(filePath, blockId, bodyContent, { dryRun = false } = {}) {
  const startMarker = `# >>> BEGIN ${blockId}`;
  const endMarker = `# <<< END ${blockId}`;
  const wrapped = `${startMarker}\n${bodyContent.trim()}\n${endMarker}`;

  let existed = false;
  let existing = '';
  if (fs.existsSync(filePath)) {
    existed = true;
    existing = fs.readFileSync(filePath, 'utf8');
  }

  const startIdx = existing.indexOf(startMarker);
  const endIdx = existing.indexOf(endMarker);

  let next;
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx);
    const after = existing.slice(endIdx + endMarker.length);
    next = `${before}${wrapped}${after}`;
  } else {
    // 防止与用户手写的同名 [mcp_servers.<blockId>] 冲突导致 TOML 重复表报错
    const manualTableRe = new RegExp(`^\\s*\\[mcp_servers\\.${blockId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'm');
    if (manualTableRe.test(existing)) {
      return {
        status: 'skipped_manual_conflict',
        path: filePath,
        note: `检测到已有手工配置的 [mcp_servers.${blockId}]，已保留原配置未覆盖`
      };
    }
    const trimmed = existing.replace(/\s+$/, '');
    next = trimmed ? `${trimmed}\n\n${wrapped}\n` : `${wrapped}\n`;
  }

  if (next === existing) {
    return { status: 'unchanged', path: filePath };
  }
  if (!dryRun) {
    atomicWriteFile(filePath, next);
  }
  return { status: existed ? 'updated' : 'created', path: filePath };
}

export function removeTomlManagedBlock(filePath, blockId, { dryRun = false } = {}) {
  if (!fs.existsSync(filePath)) {
    return { status: 'absent', path: filePath };
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const startMarker = `# >>> BEGIN ${blockId}`;
  const endMarker = `# <<< END ${blockId}`;
  const startIdx = existing.indexOf(startMarker);
  const endIdx = existing.indexOf(endMarker);
  if (startIdx < 0 || endIdx <= startIdx) {
    return { status: 'absent', path: filePath };
  }

  const before = existing.slice(0, startIdx).replace(/\n+$/, '');
  const after = existing.slice(endIdx + endMarker.length).replace(/^\n+/, '');
  const next = before && after ? `${before}\n\n${after}` : (before || after ? `${before || after}\n` : '');
  if (!dryRun) {
    atomicWriteFile(filePath, next);
  }
  return { status: 'removed', path: filePath };
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

export function linkOrCopyDir(src, dest, { copy = false, dryRun = false, force = false } = {}) {
  const absSrc = path.resolve(src);
  const absDest = path.resolve(dest);
  let lstat = null;
  try {
    lstat = fs.lstatSync(absDest);
  } catch {
    lstat = null;
  }

  if (lstat) {
    if (!copy && lstat.isSymbolicLink()) {
      const currentTarget = path.resolve(path.dirname(absDest), fs.readlinkSync(absDest));
      if (currentTarget === absSrc) {
        return { status: 'unchanged', path: absDest };
      }
    }
    if (!force && !lstat.isSymbolicLink()) {
      return { status: 'skipped_exists', path: absDest, note: '目标已存在且非符号链接，使用 --force 覆盖' };
    }
    if (!dryRun) {
      fs.rmSync(absDest, { recursive: true, force: true });
    }
  }

  if (!dryRun) {
    fs.mkdirSync(path.dirname(absDest), { recursive: true });
    if (copy) {
      copyDirRecursive(absSrc, absDest);
    } else {
      fs.symlinkSync(absSrc, absDest, 'dir');
    }
  }
  return { status: lstat ? 'updated' : (copy ? 'copied' : 'linked'), path: absDest };
}

export function writeFileManaged(dest, content, { dryRun = false, force = false, sidecarOnConflict = false } = {}) {
  const absDest = path.resolve(dest);
  const exists = fs.existsSync(absDest);
  if (exists) {
    const current = fs.readFileSync(absDest, 'utf8');
    if (current === content) {
      return { status: 'unchanged', path: absDest };
    }
    if (!force && sidecarOnConflict) {
      const sidecar = `${absDest}.kit-template`;
      if (!dryRun) {
        atomicWriteFile(sidecar, content);
      }
      return { status: 'sidecar', path: sidecar };
    }
    if (!force) {
      return { status: 'skipped_exists', path: absDest, note: '目标文件已存在，使用 --force 覆盖' };
    }
  }

  if (!dryRun) {
    atomicWriteFile(absDest, content);
  }
  return { status: exists ? 'updated' : 'created', path: absDest };
}
