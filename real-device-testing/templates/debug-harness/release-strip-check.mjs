#!/usr/bin/env node
/**
 * Release HAP 物理剥离安全门禁脚本
 *
 * 用法：
 *   node release-strip-check.mjs /path/to/entry-default-unsigned.hap [--extra-marker FooShell]
 *
 * 作用：
 *   解压扫描 release .hap (ZIP) 全部归档文件的原始字节，确认零调试壳、零 DebugTestHarness、
 *   零测试直达参数残留。命中任意禁止标记即以退出码 1 阻断发布。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DEFAULT_FORBIDDEN_MARKERS = [
  'DebugTestHarness',
  'debug_skip_privacy',
  'debug_auth_token',
  'debug_auth_account',
  'debug_seed_state',
  'debug_route',
  'debug_server',
  'VERIFY_STATE',
  'debug_shell'
];

const PYTHON_SCANNER = `
import json, sys, zipfile

hap_path = sys.argv[1]
markers = [m.encode("utf-8") for m in json.loads(sys.argv[2])]
hits = []
scanned = 0

with zipfile.ZipFile(hap_path, "r") as zf:
    for info in zf.infolist():
        if info.is_dir():
            continue
        scanned += 1
        data = zf.read(info.filename)
        for m in markers:
            if m in data or m.decode("utf-8") in info.filename:
                hits.append({"file": info.filename, "marker": m.decode("utf-8")})

print(json.dumps({"hap": hap_path, "scannedFiles": scanned, "hits": hits}))
`;

function main() {
  const args = process.argv.slice(2);
  const hapArg = args.find((a) => !a.startsWith('--'));
  if (!hapArg) {
    console.error('用法: node release-strip-check.mjs <path-to-release.hap> [--extra-marker <name>]');
    process.exit(2);
  }

  const extraMarkers = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--extra-marker' && args[i + 1]) {
      extraMarkers.push(args[i + 1]);
    }
  }

  const resolvedHap = path.resolve(hapArg);
  if (!fs.existsSync(resolvedHap)) {
    console.error(`错误: HAP 文件不存在 -> ${resolvedHap}`);
    process.exit(2);
  }

  const markers = [...new Set([...DEFAULT_FORBIDDEN_MARKERS, ...extraMarkers])];
  const rawOut = execFileSync('python3', ['-c', PYTHON_SCANNER, resolvedHap, JSON.stringify(markers)], {
    encoding: 'utf8',
    timeout: 30000
  });
  const report = JSON.parse(rawOut.trim());

  if (report.hits.length > 0) {
    console.error(`FAIL: 在 release HAP 中发现 ${report.hits.length} 处调试壳/测试挂钩残留！`);
    console.error(JSON.stringify(report, null, 2));
    process.exit(1);
  }

  console.log(`PASS: 已扫描 ${report.scannedFiles} 个归档文件，0 处调试壳/DebugTestHarness 字节残留 (${path.basename(resolvedHap)})。`);
}

main();
