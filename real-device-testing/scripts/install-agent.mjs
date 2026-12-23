#!/usr/bin/env node
/**
 * 本机全局一键接入多 Agent 脚本（Antigravity / Claude Code / Codex / Grok Build / Cursor / Gemini CLI）
 *
 * 特点：
 * - 单一事实来源（SSoT）：Skills 默认用符号链接指向本仓库，改一处所有 Agent 同步更新（--copy 可切换物理复制）。
 * - 跨 Agent 共享设备锁与凭证锁：所有 Agent 默认共用同一 HMOS_BROKER_STATE_DIR (~/.cache/hmos-verify-broker)，
 *   允许 Claude Code、Codex、Antigravity、Grok Build 在同一台电脑上协同并发测试，互不抢真机！
 * - 安全无损合并：JSON/TOML 配置只更新 hmos-verify-broker 对应项，绝不破坏已有配置；绝不触碰 Antigravity config.json。
 *
 * 用法：
 *   node install-agent.mjs [--agents auto|all|antigravity,claude,codex,grok,cursor,gemini]
 *                          [--no-mcp] [--no-hooks] [--copy] [--force] [--dry-run] [--uninstall]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  KNOWN_AGENTS,
  MCP_SERVER_NAME,
  TOML_BLOCK_ID,
  parseAgentList,
  buildBrokerMcpEntry,
  buildBrokerTomlBlock,
  buildAntigravityHooksJson,
  upsertJsonMcpServer,
  removeJsonMcpServer,
  upsertTomlManagedBlock,
  removeTomlManagedBlock,
  linkOrCopyDir,
  writeFileManaged
} from './lib/config-merge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = path.resolve(__dirname, '..');
const SKILLS_SRC = path.join(KIT_ROOT, 'skills');
const MCP_SERVER_ABS = path.join(KIT_ROOT, 'mcp', 'hmos-verify-broker', 'server.mjs');
const HOOK_GUARD_ABS = path.join(KIT_ROOT, 'hooks', 'guard-verify-safety.mjs');
const PLUGIN_DIR_NAME = 'hmos-verify-kit';

function parseArgs(argv) {
  const out = {
    agents: 'auto',
    home: os.homedir(),
    stateDir: '',
    withMcp: true,
    withHooks: true,
    copy: false,
    force: false,
    dryRun: false,
    uninstall: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--agents' && argv[i + 1]) out.agents = argv[++i];
    else if (a === '--home' && argv[i + 1]) out.home = path.resolve(argv[++i]);
    else if (a === '--state-dir' && argv[i + 1]) out.stateDir = path.resolve(argv[++i]);
    else if (a === '--no-mcp') out.withMcp = false;
    else if (a === '--no-hooks') out.withHooks = false;
    else if (a === '--copy') out.copy = true;
    else if (a === '--force') out.force = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--uninstall') out.uninstall = true;
  }
  if (!out.stateDir) {
    out.stateDir = path.join(out.home, '.cache', 'hmos-verify-broker');
  }
  return out;
}

function detectInstalledAgents(homeDir) {
  const detected = [];
  if (fs.existsSync(path.join(homeDir, '.gemini', 'config'))) detected.push('antigravity');
  if (fs.existsSync(path.join(homeDir, '.claude')) || fs.existsSync(path.join(homeDir, '.claude.json'))) {
    detected.push('claude');
  }
  if (fs.existsSync(path.join(homeDir, '.codex'))) detected.push('codex');
  if (fs.existsSync(path.join(homeDir, '.grok'))) detected.push('grok');
  if (fs.existsSync(path.join(homeDir, '.cursor'))) detected.push('cursor');
  if (fs.existsSync(path.join(homeDir, '.gemini', 'settings.json'))) detected.push('gemini');
  return detected;
}

function listSkillNames() {
  return fs.readdirSync(SKILLS_SRC, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function removePathIfExists(targetPath, { dryRun = false } = {}) {
  try {
    fs.lstatSync(targetPath);
  } catch {
    return { status: 'absent', path: targetPath };
  }
  if (!dryRun) {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
  return { status: 'removed', path: targetPath };
}

export function runGlobalInstall(opts) {
  const parsedAgents = parseAgentList(opts.agents, { defaultList: ['auto'], allowAuto: true });
  const targetAgents = parsedAgents.includes('auto')
    ? detectInstalledAgents(opts.home)
    : parsedAgents;

  const skillNames = listSkillNames();
  const mcpEntry = buildBrokerMcpEntry({ serverAbsPath: MCP_SERVER_ABS, stateDir: opts.stateDir });
  const tomlBlock = buildBrokerTomlBlock({ serverAbsPath: MCP_SERVER_ABS, stateDir: opts.stateDir });

  const report = {
    mode: opts.uninstall ? 'uninstall' : 'install',
    dryRun: opts.dryRun,
    home: opts.home,
    stateDir: opts.stateDir,
    detectedOrSelectedAgents: targetAgents,
    actions: [],
    notes: []
  };

  const record = (agent, action, res) => {
    report.actions.push({ agent, action, ...res });
  };

  if (targetAgents.length === 0) {
    report.notes.push('未在当前 HOME 目录检测到已知 Agent 配置目录；可使用 --agents all 或显式指定 --agents antigravity,claude,codex,grok。');
    return report;
  }

  // 1. 通用共享层 ~/.agents/skills/（被 Antigravity / Codex / Grok Build 共同识别）
  if (targetAgents.some((a) => ['antigravity', 'codex', 'grok'].includes(a))) {
    for (const sk of skillNames) {
      const dest = path.join(opts.home, '.agents', 'skills', sk);
      if (opts.uninstall) {
        record('shared', `skill:${sk}`, removePathIfExists(dest, { dryRun: opts.dryRun }));
      } else {
        record('shared', `skill:${sk}`, linkOrCopyDir(path.join(SKILLS_SRC, sk), dest, {
          copy: opts.copy,
          dryRun: opts.dryRun,
          force: opts.force
        }));
      }
    }
  }

  // 2. 各 Agent 专属适配与优化
  for (const agent of targetAgents) {
    if (agent === 'antigravity') {
      const pluginDir = path.join(opts.home, '.gemini', 'config', 'plugins', PLUGIN_DIR_NAME);
      if (opts.uninstall) {
        record(agent, 'plugin-dir', removePathIfExists(pluginDir, { dryRun: opts.dryRun }));
        continue;
      }

      const manifest = fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'antigravity', 'plugin.json'), 'utf8');
      record(agent, 'plugin.json', writeFileManaged(path.join(pluginDir, 'plugin.json'), manifest, {
        dryRun: opts.dryRun,
        force: true
      }));

      for (const sk of skillNames) {
        record(agent, `plugin-skill:${sk}`, linkOrCopyDir(
          path.join(SKILLS_SRC, sk),
          path.join(pluginDir, 'skills', sk),
          { copy: opts.copy, dryRun: opts.dryRun, force: opts.force }
        ));
      }

      const verifier = fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'antigravity', 'agents', 'hmos-verifier.md'), 'utf8');
      record(agent, 'subagent:hmos-verifier', writeFileManaged(
        path.join(pluginDir, 'agents', 'hmos-verifier.md'),
        verifier,
        { dryRun: opts.dryRun, force: true }
      ));

      if (opts.withMcp) {
        const mcpCfg = JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: mcpEntry } }, null, 2) + '\n';
        record(agent, 'mcp_config.json', writeFileManaged(path.join(pluginDir, 'mcp_config.json'), mcpCfg, {
          dryRun: opts.dryRun,
          force: true
        }));
      }

      if (opts.withHooks) {
        const hooksCfg = JSON.stringify(buildAntigravityHooksJson(HOOK_GUARD_ABS), null, 2) + '\n';
        record(agent, 'hooks.json', writeFileManaged(path.join(pluginDir, 'hooks.json'), hooksCfg, {
          dryRun: opts.dryRun,
          force: true
        }));
      }

      report.notes.push(`Antigravity 插件已就绪：可在 Plugins 页面管理 [${PLUGIN_DIR_NAME}](customization://${PLUGIN_DIR_NAME})（未修改 config.json）。`);
    }

    if (agent === 'claude') {
      for (const sk of skillNames) {
        const dest = path.join(opts.home, '.claude', 'skills', sk);
        record(agent, `skill:${sk}`, opts.uninstall
          ? removePathIfExists(dest, { dryRun: opts.dryRun })
          : linkOrCopyDir(path.join(SKILLS_SRC, sk), dest, { copy: opts.copy, dryRun: opts.dryRun, force: opts.force })
        );
      }

      const subagentDest = path.join(opts.home, '.claude', 'agents', 'hmos-verifier.md');
      if (opts.uninstall) {
        record(agent, 'subagent:hmos-verifier', removePathIfExists(subagentDest, { dryRun: opts.dryRun }));
      } else {
        const body = fs.readFileSync(path.join(KIT_ROOT, 'agents', 'hmos-verifier.md'), 'utf8');
        record(agent, 'subagent:hmos-verifier', writeFileManaged(subagentDest, body, {
          dryRun: opts.dryRun,
          force: opts.force || true
        }));
      }

      if (opts.withMcp) {
        const claudeJson = path.join(opts.home, '.claude.json');
        record(agent, 'mcp:~/.claude.json', opts.uninstall
          ? removeJsonMcpServer(claudeJson, MCP_SERVER_NAME, { dryRun: opts.dryRun })
          : upsertJsonMcpServer(claudeJson, MCP_SERVER_NAME, mcpEntry, { dryRun: opts.dryRun })
        );
      }

      if (!opts.uninstall) {
        report.notes.push(
          `Claude Code 亦可直接加载完整原生插件（含 PreToolUse 安全 Hook）：claude --plugin-dir "${KIT_ROOT}"`
        );
      }
    }

    if (agent === 'codex') {
      const subagentDest = path.join(opts.home, '.codex', 'agents', 'hmos-verifier.toml');
      if (opts.uninstall) {
        record(agent, 'subagent:hmos-verifier', removePathIfExists(subagentDest, { dryRun: opts.dryRun }));
      } else {
        const body = fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'codex', 'agents', 'hmos-verifier.toml'), 'utf8');
        record(agent, 'subagent:hmos-verifier', writeFileManaged(subagentDest, body, {
          dryRun: opts.dryRun,
          force: opts.force || true
        }));
      }

      if (opts.withMcp) {
        const codexToml = path.join(opts.home, '.codex', 'config.toml');
        record(agent, 'mcp:~/.codex/config.toml', opts.uninstall
          ? removeTomlManagedBlock(codexToml, TOML_BLOCK_ID, { dryRun: opts.dryRun })
          : upsertTomlManagedBlock(codexToml, TOML_BLOCK_ID, tomlBlock, { dryRun: opts.dryRun })
        );
      }
    }

    if (agent === 'grok') {
      for (const sk of skillNames) {
        const dest = path.join(opts.home, '.grok', 'skills', sk);
        record(agent, `skill:${sk}`, opts.uninstall
          ? removePathIfExists(dest, { dryRun: opts.dryRun })
          : linkOrCopyDir(path.join(SKILLS_SRC, sk), dest, { copy: opts.copy, dryRun: opts.dryRun, force: opts.force })
        );
      }

      const subagentDest = path.join(opts.home, '.grok', 'agents', 'hmos-verifier.md');
      if (opts.uninstall) {
        record(agent, 'subagent:hmos-verifier', removePathIfExists(subagentDest, { dryRun: opts.dryRun }));
      } else {
        const body = fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'grok', 'agents', 'hmos-verifier.md'), 'utf8');
        record(agent, 'subagent:hmos-verifier', writeFileManaged(subagentDest, body, {
          dryRun: opts.dryRun,
          force: opts.force || true
        }));
      }

      const pluginDest = path.join(opts.home, '.grok', 'plugins', PLUGIN_DIR_NAME);
      record(agent, 'plugin:~/.grok/plugins', opts.uninstall
        ? removePathIfExists(pluginDest, { dryRun: opts.dryRun })
        : linkOrCopyDir(KIT_ROOT, pluginDest, { copy: opts.copy, dryRun: opts.dryRun, force: opts.force })
      );

      if (opts.withMcp) {
        const grokToml = path.join(opts.home, '.grok', 'config.toml');
        record(agent, 'mcp:~/.grok/config.toml', opts.uninstall
          ? removeTomlManagedBlock(grokToml, TOML_BLOCK_ID, { dryRun: opts.dryRun })
          : upsertTomlManagedBlock(grokToml, TOML_BLOCK_ID, tomlBlock, { dryRun: opts.dryRun })
        );
      }
    }

    if (agent === 'cursor') {
      if (opts.withMcp) {
        const cursorMcp = path.join(opts.home, '.cursor', 'mcp.json');
        record(agent, 'mcp:~/.cursor/mcp.json', opts.uninstall
          ? removeJsonMcpServer(cursorMcp, MCP_SERVER_NAME, { dryRun: opts.dryRun })
          : upsertJsonMcpServer(cursorMcp, MCP_SERVER_NAME, mcpEntry, { dryRun: opts.dryRun })
        );
      }
    }

    if (agent === 'gemini') {
      if (opts.withMcp) {
        const geminiSettings = path.join(opts.home, '.gemini', 'settings.json');
        record(agent, 'mcp:~/.gemini/settings.json', opts.uninstall
          ? removeJsonMcpServer(geminiSettings, MCP_SERVER_NAME, { dryRun: opts.dryRun })
          : upsertJsonMcpServer(geminiSettings, MCP_SERVER_NAME, mcpEntry, { dryRun: opts.dryRun })
        );
      }
    }
  }

  return report;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const report = runGlobalInstall(opts);

  const prefix = `${opts.dryRun ? '[DRY-RUN 预检] ' : ''}${opts.uninstall ? '[全局卸载]' : '[全局接入]'}`;
  console.log(`${prefix} 目标 Agents: ${report.detectedOrSelectedAgents.join(', ') || '(无)'}`);
  console.log(`共享设备/凭证锁目录 (HMOS_BROKER_STATE_DIR): ${report.stateDir}`);
  console.log('');

  for (const act of report.actions) {
    const extra = act.note ? ` — ${act.note}` : '';
    console.log(`  [${act.agent}] ${act.action}: ${act.status} -> ${act.path}${extra}`);
  }

  if (report.notes.length > 0) {
    console.log('\n提示：');
    for (const n of report.notes) console.log(`  - ${n}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
