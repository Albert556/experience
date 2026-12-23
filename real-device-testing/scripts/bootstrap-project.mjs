#!/usr/bin/env node
/**
 * 一键将「HarmonyOS 开发与真机测试工程体系」注入任意鸿蒙项目。
 *
 * 用法：
 *   node bootstrap-project.mjs --target /path/to/hmos_app [--app-name MyApp] [--no-mcp] [--dry-run] [--force]
 *
 * 参数说明：
 *   --target <dir>   目标鸿蒙项目根目录（必填）
 *   --app-name <str> 可选，替换模板中的占位应用名
 *   --no-mcp         轻量模式：仅注入 AGENTS.md、docs、Skills 与代码模板，不挂载 MCP 插件
 *   --dry-run        预检模式：仅打印计划改动，不写入任何文件
 *   --force          覆盖已存在的同名文件（默认不覆盖，冲突时生成 .kit-template 供人工合并）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = path.resolve(__dirname, '..');
const MCP_SERVER_ABS = path.join(KIT_ROOT, 'mcp', 'hmos-verify-broker', 'server.mjs');

function parseArgs(argv) {
  const out = { target: '', appName: '', withMcp: true, dryRun: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target' && argv[i + 1]) out.target = argv[++i];
    else if (a === '--app-name' && argv[i + 1]) out.appName = argv[++i];
    else if (a === '--no-mcp') out.withMcp = false;
    else if (a === '--with-mcp') out.withMcp = true;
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

function planOperations(targetRoot, withMcp) {
  const ops = [];

  // 1. Root AGENTS.md
  ops.push({
    src: path.join(KIT_ROOT, 'AGENTS.md'),
    dest: path.join(targetRoot, 'AGENTS.md'),
    kind: 'copy'
  });

  // 2. Docs -> docs/verification/
  for (const f of collectFiles(path.join(KIT_ROOT, 'docs'))) {
    ops.push({
      src: f.src,
      dest: path.join(targetRoot, 'docs', 'verification', f.rel),
      kind: 'copy'
    });
  }

  // 3. Skills -> .agents/skills/
  for (const f of collectFiles(path.join(KIT_ROOT, '.agents', 'skills'))) {
    ops.push({
      src: f.src,
      dest: path.join(targetRoot, '.agents', 'skills', f.rel),
      kind: 'copy'
    });
  }

  // 4. Optional MCP Plugin -> .agents/plugins/hmos-verify-broker/
  if (withMcp) {
    ops.push({
      src: path.join(KIT_ROOT, '.agents', 'plugins', 'hmos-verify-broker', 'plugin.json'),
      dest: path.join(targetRoot, '.agents', 'plugins', 'hmos-verify-broker', 'plugin.json'),
      kind: 'copy'
    });
    ops.push({
      dest: path.join(targetRoot, '.agents', 'plugins', 'hmos-verify-broker', 'mcp_config.json'),
      kind: 'generated_mcp_config'
    });
  }

  // 5. Engineering templates -> tools/verify/templates/
  for (const f of collectFiles(path.join(KIT_ROOT, 'templates'))) {
    ops.push({
      src: f.src,
      dest: path.join(targetRoot, 'tools', 'verify', 'templates', f.rel),
      kind: 'copy'
    });
  }

  return ops;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.target) {
    console.error('用法: node bootstrap-project.mjs --target <目标项目根目录> [--app-name <名称>] [--no-mcp] [--dry-run] [--force]');
    process.exit(2);
  }

  const targetRoot = path.resolve(opts.target);
  const ops = planOperations(targetRoot, opts.withMcp);
  const summary = { created: [], sidecar: [], overwritten: [] };

  for (const op of ops) {
    let destPath = op.dest;
    const exists = fs.existsSync(destPath);
    let action = 'created';

    if (exists && !opts.force) {
      destPath = `${op.dest}.kit-template`;
      action = 'sidecar';
    } else if (exists && opts.force) {
      action = 'overwritten';
    }

    summary[action].push(path.relative(targetRoot, destPath));
    if (opts.dryRun) continue;

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    if (op.kind === 'generated_mcp_config') {
      const cfg = {
        mcpServers: {
          'hmos-verify-broker': {
            command: 'node',
            args: [MCP_SERVER_ABS],
            env: {
              HMOS_BROKER_STATE_DIR: path.join(process.env.HOME || '/tmp', '.cache', 'hmos-verify-broker')
            }
          }
        }
      };
      fs.writeFileSync(destPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    } else {
      let content = fs.readFileSync(op.src, 'utf8');
      if (opts.appName) {
        content = content.replace(/<APP_NAME>/g, opts.appName);
      }
      fs.writeFileSync(destPath, content, 'utf8');
    }
  }

  const modeLabel = opts.dryRun ? '[DRY-RUN 预检]' : '[已完成注入]';
  const mcpLabel = opts.withMcp ? '含 MCP 插件' : '轻量模式（不含 MCP）';
  console.log(`${modeLabel} 目标项目: ${targetRoot} (${mcpLabel})`);
  console.log(`  新建文件: ${summary.created.length}`);
  console.log(`  冲突保留(.kit-template): ${summary.sidecar.length}`);
  console.log(`  覆盖更新(--force): ${summary.overwritten.length}`);

  if (summary.sidecar.length > 0) {
    console.log('\n以下文件已存在，已生成 .kit-template 侧边文件供安全合并：');
    for (const s of summary.sidecar) console.log(`  - ${s}`);
  }

  if (!opts.dryRun) {
    console.log('\n下一步检查清单：');
    console.log('  1. 检查 .gitignore：确保 .verify-ledger.json 与本地测试配置不误提交敏感数据；');
    console.log('  2. 按 tools/verify/templates/project-config/ 配置本机测试探针与账号池路径；');
    console.log('  3. 刷新或开启新会话，Agent 将自动加载 AGENTS.md 与验证 Skill' + (opts.withMcp ? ' 及 hmos-verify-broker MCP 工具。' : '。'));
  }
}

main();
