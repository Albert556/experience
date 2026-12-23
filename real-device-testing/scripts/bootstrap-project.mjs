#!/usr/bin/env node
/**
 * 一键将「HarmonyOS 开发与真机测试工程体系」安全注入任意鸿蒙项目，并按需生成多 Agent 适配层。
 *
 * 用法：
 *   node bootstrap-project.mjs --target /path/to/hmos_app
 *                              [--agents antigravity,claude,codex,grok|all]
 *                              [--app-name MyApp] [--no-mcp] [--no-hooks] [--dry-run] [--force]
 *
 * 参数说明：
 *   --target <dir>   目标鸿蒙项目根目录（必填）
 *   --agents <list>  要适配的 Agent 列表（默认 antigravity,claude,codex,grok；可选 all/cursor/gemini）
 *   --app-name <str> 可选，替换模板中的占位应用名
 *   --no-mcp         轻量模式：仅注入规则、文档、Skills 与模板，不写入各 Agent MCP 配置
 *   --no-hooks       不写入安全 Hook 配置
 *   --dry-run        预检模式：仅打印计划改动，不写入任何文件
 *   --force          覆盖已存在的同名文件（默认不覆盖，冲突时生成 .kit-template 供人工合并）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_PROJECT_AGENTS,
  MCP_SERVER_NAME,
  TOML_BLOCK_ID,
  parseAgentList,
  buildBrokerMcpEntry,
  buildBrokerTomlBlock,
  buildAntigravityHooksJson,
  upsertJsonMcpServer,
  upsertTomlManagedBlock,
  writeFileManaged
} from './lib/config-merge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = path.resolve(__dirname, '..');
const SKILLS_SRC = path.join(KIT_ROOT, 'skills');
const MCP_SERVER_ABS = path.join(KIT_ROOT, 'mcp', 'hmos-verify-broker', 'server.mjs');
const HOOK_GUARD_ABS = path.join(KIT_ROOT, 'hooks', 'guard-verify-safety.mjs');

function parseArgs(argv) {
  const out = {
    target: '',
    agents: DEFAULT_PROJECT_AGENTS.join(','),
    appName: '',
    withMcp: true,
    withHooks: true,
    dryRun: false,
    force: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target' && argv[i + 1]) out.target = argv[++i];
    else if (a === '--agents' && argv[i + 1]) out.agents = argv[++i];
    else if (a === '--app-name' && argv[i + 1]) out.appName = argv[++i];
    else if (a === '--no-mcp') out.withMcp = false;
    else if (a === '--with-mcp') out.withMcp = true;
    else if (a === '--no-hooks') out.withHooks = false;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--force') out.force = true;
  }
  return out;
}

function collectFiles(srcDir, baseRel = '') {
  const results = [];
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const full = path.join(srcDir, entry.name);
    const rel = baseRel ? path.join(baseRel, entry.name) : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, rel));
    } else if (entry.isFile()) {
      results.push({ src: full, rel });
    }
  }
  return results;
}

function renderContent(srcPath, appName) {
  let content = fs.readFileSync(srcPath, 'utf8');
  if (appName) {
    content = content.replace(/<APP_NAME>/g, appName);
  }
  return content;
}

export function runProjectBootstrap(opts) {
  if (!opts.target) {
    throw new Error('必须提供 --target <目标项目根目录>');
  }

  const targetRoot = path.resolve(opts.target);
  const selectedAgents = parseAgentList(opts.agents, { defaultList: DEFAULT_PROJECT_AGENTS });
  const stateDir = opts.stateDir || path.join(os.homedir(), '.cache', 'hmos-verify-broker');
  const mcpEntry = buildBrokerMcpEntry({ serverAbsPath: MCP_SERVER_ABS, stateDir });
  const tomlBlock = buildBrokerTomlBlock({ serverAbsPath: MCP_SERVER_ABS, stateDir });

  const fileOps = [];

  // 1. 通用单一事实来源底座（所有 Agent 共享）
  fileOps.push({
    dest: path.join(targetRoot, 'AGENTS.md'),
    content: renderContent(path.join(KIT_ROOT, 'AGENTS.md'), opts.appName)
  });

  for (const f of collectFiles(path.join(KIT_ROOT, 'docs'))) {
    fileOps.push({
      dest: path.join(targetRoot, 'docs', 'verification', f.rel),
      content: renderContent(f.src, opts.appName)
    });
  }

  for (const f of collectFiles(SKILLS_SRC)) {
    fileOps.push({
      dest: path.join(targetRoot, '.agents', 'skills', f.rel),
      content: renderContent(f.src, opts.appName)
    });
  }

  for (const f of collectFiles(path.join(KIT_ROOT, 'templates'))) {
    fileOps.push({
      dest: path.join(targetRoot, 'tools', 'verify', 'templates', f.rel),
      content: renderContent(f.src, opts.appName)
    });
  }

  // 2. 各 Agent 薄适配层与特性优化
  if (selectedAgents.includes('antigravity')) {
    const pluginDir = path.join(targetRoot, '.agents', 'plugins', 'hmos-verify-kit');
    fileOps.push({
      dest: path.join(pluginDir, 'plugin.json'),
      content: fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'antigravity', 'plugin.json'), 'utf8')
    });
    fileOps.push({
      dest: path.join(pluginDir, 'agents', 'hmos-verifier.md'),
      content: fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'antigravity', 'agents', 'hmos-verifier.md'), 'utf8')
    });
    if (opts.withMcp) {
      fileOps.push({
        dest: path.join(pluginDir, 'mcp_config.json'),
        content: JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: mcpEntry } }, null, 2) + '\n'
      });
    }
    if (opts.withHooks) {
      fileOps.push({
        dest: path.join(pluginDir, 'hooks.json'),
        content: JSON.stringify(buildAntigravityHooksJson(HOOK_GUARD_ABS), null, 2) + '\n'
      });
    }
  }

  if (selectedAgents.includes('claude')) {
    // 薄 CLAUDE.md 指针（@AGENTS.md），零规则漂移
    fileOps.push({
      dest: path.join(targetRoot, 'CLAUDE.md'),
      content: fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'claude', 'CLAUDE.md'), 'utf8')
    });
    // 项目级 Skills 镜像（供未装全局插件的 Claude Code 直接发现）
    for (const f of collectFiles(SKILLS_SRC)) {
      fileOps.push({
        dest: path.join(targetRoot, '.claude', 'skills', f.rel),
        content: renderContent(f.src, opts.appName)
      });
    }
    fileOps.push({
      dest: path.join(targetRoot, '.claude', 'agents', 'hmos-verifier.md'),
      content: fs.readFileSync(path.join(KIT_ROOT, 'agents', 'hmos-verifier.md'), 'utf8')
    });
  }

  if (selectedAgents.includes('codex')) {
    // Codex 原生读取根目录 AGENTS.md 与 .agents/skills/，仅需补充专用 TOML Subagent 与 MCP
    fileOps.push({
      dest: path.join(targetRoot, '.codex', 'agents', 'hmos-verifier.toml'),
      content: fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'codex', 'agents', 'hmos-verifier.toml'), 'utf8')
    });
  }

  if (selectedAgents.includes('grok')) {
    // Grok Build 原生读取 AGENTS.md，补充专用 Subagent 与 TOML MCP
    fileOps.push({
      dest: path.join(targetRoot, '.grok', 'agents', 'hmos-verifier.md'),
      content: fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'grok', 'agents', 'hmos-verifier.md'), 'utf8')
    });
  }

  if (selectedAgents.includes('cursor')) {
    fileOps.push({
      dest: path.join(targetRoot, '.cursor', 'rules', 'hmos-verify.mdc'),
      content: fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'cursor', 'hmos-verify.mdc'), 'utf8')
    });
  }

  if (selectedAgents.includes('gemini')) {
    fileOps.push({
      dest: path.join(targetRoot, 'GEMINI.md'),
      content: fs.readFileSync(path.join(KIT_ROOT, 'adapters', 'gemini', 'GEMINI.md'), 'utf8')
    });
  }

  const summary = {
    targetRoot,
    agents: selectedAgents,
    created: [],
    updated: [],
    sidecar: [],
    unchanged: [],
    merged: []
  };

  for (const op of fileOps) {
    const res = writeFileManaged(op.dest, op.content, {
      dryRun: opts.dryRun,
      force: opts.force,
      sidecarOnConflict: true
    });
    const rel = path.relative(targetRoot, res.path);
    if (res.status === 'created') summary.created.push(rel);
    else if (res.status === 'updated') summary.updated.push(rel);
    else if (res.status === 'sidecar') summary.sidecar.push(rel);
    else if (res.status === 'unchanged') summary.unchanged.push(rel);
  }

  // 3. 安全合并项目级 MCP 配置文件（不覆盖项目原有其他 MCP Server）
  if (opts.withMcp) {
    if (selectedAgents.includes('claude')) {
      const r = upsertJsonMcpServer(path.join(targetRoot, '.mcp.json'), MCP_SERVER_NAME, mcpEntry, {
        dryRun: opts.dryRun
      });
      summary.merged.push({ file: '.mcp.json', status: r.status });
    }
    if (selectedAgents.includes('codex')) {
      const r = upsertTomlManagedBlock(path.join(targetRoot, '.codex', 'config.toml'), TOML_BLOCK_ID, tomlBlock, {
        dryRun: opts.dryRun
      });
      summary.merged.push({ file: '.codex/config.toml', status: r.status, note: r.note });
    }
    if (selectedAgents.includes('grok')) {
      const r = upsertTomlManagedBlock(path.join(targetRoot, '.grok', 'config.toml'), TOML_BLOCK_ID, tomlBlock, {
        dryRun: opts.dryRun
      });
      summary.merged.push({ file: '.grok/config.toml', status: r.status, note: r.note });
    }
    if (selectedAgents.includes('cursor')) {
      const r = upsertJsonMcpServer(path.join(targetRoot, '.cursor', 'mcp.json'), MCP_SERVER_NAME, mcpEntry, {
        dryRun: opts.dryRun
      });
      summary.merged.push({ file: '.cursor/mcp.json', status: r.status });
    }
  }

  return summary;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.target) {
    console.error(
      '用法: node bootstrap-project.mjs --target <目标项目根目录> [--agents antigravity,claude,codex,grok|all] [--app-name <名称>] [--no-mcp] [--no-hooks] [--dry-run] [--force]'
    );
    process.exit(2);
  }

  const summary = runProjectBootstrap(opts);
  const modeLabel = opts.dryRun ? '[DRY-RUN 预检]' : '[已完成注入]';
  const mcpLabel = opts.withMcp ? '含 MCP' : '轻量模式（不含 MCP）';

  console.log(`${modeLabel} 目标项目: ${summary.targetRoot} (${mcpLabel})`);
  console.log(`  适配 Agents: ${summary.agents.join(', ')}`);
  console.log(`  新建文件: ${summary.created.length}`);
  console.log(`  更新文件(--force): ${summary.updated.length}`);
  console.log(`  冲突保留(.kit-template): ${summary.sidecar.length}`);
  console.log(`  无变化跳过: ${summary.unchanged.length}`);

  if (summary.merged.length > 0) {
    console.log('\n安全合并的 MCP 配置：');
    for (const m of summary.merged) {
      console.log(`  - ${m.file}: ${m.status}${m.note ? ` (${m.note})` : ''}`);
    }
  }

  if (summary.sidecar.length > 0) {
    console.log('\n以下文件已存在，已生成 .kit-template 侧边文件供安全合并：');
    for (const s of summary.sidecar) console.log(`  - ${s}`);
  }

  if (!opts.dryRun) {
    console.log('\n下一步检查清单：');
    console.log('  1. 检查 .gitignore：确保 .local/、.verify-ledger.json 与本地测试凭证不误提交；');
    console.log('  2. 无假数据文档的新项目按 docs/verification/testability-spec.md 第五节 5 档身份策略自举；');
    console.log('  3. 刷新或开启新会话，所选 Agent 将自动发现规则、Skills、hmos-verifier 子代理' + (opts.withMcp ? '及共享设备锁 MCP。' : '。'));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
