#!/usr/bin/env node
/**
 * 跨 Agent 验证安全守卫 Hook（零外部依赖）
 *
 * 同时兼容：
 *   - Claude Code PreToolUse (stdin: { tool_name, tool_input: { command } }, exit 2 + stderr 阻断)
 *   - Antigravity PreToolUse (stdin: { toolCall: { name, args: { CommandLine } } }, stdout JSON decision="deny")
 *   - Grok Build PreToolUse  (与 Claude Code 同构，自动识别)
 *
 * 用法：
 *   node guard-verify-safety.mjs [--format auto|claude|antigravity|grok]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isLikelyProductionHost } from '../mcp/hmos-verify-broker/lib/env-probe.mjs';

function parseFormat(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--format' && argv[i + 1]) {
      return String(argv[i + 1]).toLowerCase();
    }
  }
  return 'auto';
}

function readStdinSafe() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function extractCommandInfo(payload) {
  if (!payload || typeof payload !== 'object') {
    return { protocol: 'claude', toolName: '', command: '' };
  }
  // Antigravity camelCase protojson payload
  if (payload.toolCall && typeof payload.toolCall === 'object') {
    const toolName = String(payload.toolCall.name || '');
    const args = payload.toolCall.args || {};
    const command = String(args.CommandLine || args.command || '');
    return { protocol: 'antigravity', toolName, command };
  }
  // Claude Code / Grok Build snake_case payload
  const toolName = String(payload.tool_name || payload.toolName || '');
  const input = payload.tool_input || payload.toolInput || {};
  const command = String(input.command || input.CommandLine || '');
  return { protocol: 'claude', toolName, command };
}

function isReadOnlyInspectionCommand(cmd) {
  const trimmed = cmd.trim();
  return /^(?:git\s+(?:status|diff|log|show|commit|grep)|grep|egrep|fgrep|rg|ag|ack|cat|head|tail|sed|awk|less|ls|echo|printf|node\s+--test)\b/.test(trimmed);
}

export function evaluateCommandSafety(command) {
  const cmd = String(command || '').trim();
  if (!cmd || isReadOnlyInspectionCommand(cmd)) {
    return { allowed: true };
  }

  // 1. 禁止绕过测试环境 TLS 校验（遇到测试 CDN 证书问题应直接标 ENV_BLOCKED）
  const tlsBypassPatterns = [
    /\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0\b/,
    /\bcurl\b[^|;\n]*\s(?:-[A-Za-z]*k[A-Za-z]*|--insecure)(?:\s|$)/,
    /\bwget\b[^|;\n]*\s--no-check-certificate(?:\s|$)/
  ];
  for (const pat of tlsBypassPatterns) {
    if (pat.test(cmd)) {
      return {
        allowed: false,
        rule: 'NO_TLS_BYPASS',
        reason: '安全拦截（NO_TLS_BYPASS）：禁止通过关闭 TLS 证书校验绕过测试环境异常。请运行 env_preflight_probe 确认后直接标记为 ENV_BLOCKED。'
      };
    }
  }

  // 2. 禁止在 Debug DeepLink 中传入疑似生产域名
  const debugServerMatch = cmd.match(/--ps\s+debug_server\s+["']?(https?:\/\/[^"'\s]+)["']?/i);
  if (debugServerMatch) {
    try {
      const host = new URL(debugServerMatch[1]).hostname;
      if (isLikelyProductionHost(host)) {
        return {
          allowed: false,
          rule: 'NO_PROD_DEBUG_SERVER',
          reason: `安全拦截（NO_PROD_DEBUG_SERVER）：debug_server 指向非测试白名单主机 "${host}"，严禁将调试直达测试接入生产环境。`
        };
      }
    } catch {
      // Ignore non-URL short env identifiers like "staging-1"
    }
  }

  // 3. 拦截裸像素坐标盲点循环（除非显式设置 HMOS_ALLOW_RAW_CLICK=1 豁免极少数系统弹窗）
  if (/\buitest\s+uiInput\s+(?:click|doubleClick|longClick)\s+\d+\s+\d+\b/.test(cmd)) {
    if (!/\bHMOS_ALLOW_RAW_CLICK=1\b/.test(cmd)) {
      return {
        allowed: false,
        rule: 'NO_RAW_PIXEL_CLICK',
        reason: '效率拦截（NO_RAW_PIXEL_CLICK）：禁止将像素坐标点击（uitest uiInput click x y）用作常规 UI 测试，请改用 ohosTest (Hypium + ON.id())。若确属无法加锚点的系统弹窗，请显式加前缀 HMOS_ALLOW_RAW_CLICK=1 后执行。'
      };
    }
  }

  return { allowed: true };
}

function main() {
  const cliFormat = parseFormat(process.argv.slice(2));
  const raw = readStdinSafe().trim();
  if (!raw) {
    process.exit(0);
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    // Fail-open on malformed stdin to avoid breaking user shell workflow
    process.exit(0);
  }

  const { protocol, command } = extractCommandInfo(payload);
  const effectiveFormat = cliFormat === 'auto' ? protocol : cliFormat;
  const verdict = evaluateCommandSafety(command);

  if (verdict.allowed) {
    if (effectiveFormat === 'antigravity') {
      process.stdout.write('{}\n');
    }
    process.exit(0);
  }

  if (effectiveFormat === 'antigravity') {
    process.stdout.write(
      JSON.stringify({
        decision: 'deny',
        reason: verdict.reason
      }) + '\n'
    );
    process.exit(0);
  }

  // Claude Code & Grok Build: exit code 2 blocks tool call and feeds stderr to model
  process.stderr.write(`${verdict.reason}\n`);
  process.exit(2);
}

// Allow importing evaluateCommandSafety in unit tests without running main
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
