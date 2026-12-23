import fs from 'node:fs';
import path from 'node:path';

const LEDGER_FILENAME = '.verify-ledger.json';
const VALID_LAYERS = new Set(['L1', 'L2', 'L3', 'L4']);
const VALID_STATUSES = new Set(['PASS', 'FAIL', 'ENV_BLOCKED', 'UNVERIFIED']);

function ledgerPathFor(projectRoot) {
  if (!projectRoot) throw new Error('必须提供 projectRoot 绝对路径。');
  return path.join(path.resolve(projectRoot), LEDGER_FILENAME);
}

function loadLedger(projectRoot) {
  const lp = ledgerPathFor(projectRoot);
  if (!fs.existsSync(lp)) {
    return { schemaVersion: 1, entries: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(lp, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.entries) {
      return { schemaVersion: 1, entries: {} };
    }
    return parsed;
  } catch {
    return { schemaVersion: 1, entries: {} };
  }
}

function saveLedger(projectRoot, ledger) {
  const lp = ledgerPathFor(projectRoot);
  const tmp = `${lp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, lp);
}

function pathMatchesPrefix(filePath, prefix) {
  const normFile = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const normPref = String(prefix || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!normPref) return false;
  return normFile === normPref || normFile.startsWith(`${normPref}/`);
}

export function recordVerification({
  projectRoot,
  module: modName,
  layer,
  commitSha,
  status,
  watchedPaths = [],
  evidence = '',
  notes = ''
} = {}) {
  if (!modName) throw new Error('必须提供 module 名称。');
  const normLayer = String(layer || '').toUpperCase();
  const normStatus = String(status || '').toUpperCase();
  if (!VALID_LAYERS.has(normLayer)) throw new Error(`无效层级 layer: ${layer}，允许值 L1/L2/L3/L4`);
  if (!VALID_STATUSES.has(normStatus)) throw new Error(`无效状态 status: ${status}，允许值 PASS/FAIL/ENV_BLOCKED/UNVERIFIED`);
  if (!commitSha) throw new Error('必须提供 commitSha（如 git rev-parse --short HEAD）。');

  const ledger = loadLedger(projectRoot);
  const key = `${modName}::${normLayer}`;
  const entry = {
    module: modName,
    layer: normLayer,
    commitSha: String(commitSha),
    status: normStatus,
    watchedPaths: Array.isArray(watchedPaths) ? watchedPaths : [],
    evidence: String(evidence || '').slice(0, 500),
    notes: String(notes || '').slice(0, 500),
    updatedAt: new Date().toISOString()
  };

  ledger.entries[key] = entry;
  saveLedger(projectRoot, ledger);
  return { recorded: true, ledgerPath: ledgerPathFor(projectRoot), entry };
}

export function queryDeltaVerification({
  projectRoot,
  changedFiles = [],
  sharedTriggerPaths = ['entry/src/main/ets/app', 'entry/src/main/ets/shared', 'build-profile.json5', 'oh-package.json5'],
  modules = []
} = {}) {
  const ledger = loadLedger(projectRoot);
  const allEntries = Object.values(ledger.entries);
  const filtered = Array.isArray(modules) && modules.length > 0
    ? allEntries.filter((e) => modules.includes(e.module))
    : allEntries;

  const sharedTouched = changedFiles.filter((cf) =>
    sharedTriggerPaths.some((sp) => pathMatchesPrefix(cf, sp))
  );

  const reusable = [];
  const mustRerun = [];
  const envBlocked = [];

  for (const entry of filtered) {
    if (entry.status === 'ENV_BLOCKED') {
      envBlocked.push({ ...entry, decision: 'ENV_BLOCKED_SKIP_UNTIL_PROBE_GREEN' });
      continue;
    }
    if (entry.status !== 'PASS') {
      mustRerun.push({ ...entry, decision: 'RERUN_PREVIOUS_NOT_PASS' });
      continue;
    }
    const directHits = changedFiles.filter((cf) =>
      entry.watchedPaths.some((wp) => pathMatchesPrefix(cf, wp))
    );
    if (directHits.length > 0) {
      mustRerun.push({ ...entry, decision: 'RERUN_DIRECT_CHANGE', matchedFiles: directHits });
    } else if (sharedTouched.length > 0 && entry.watchedPaths.length > 0) {
      mustRerun.push({ ...entry, decision: 'RERUN_SHARED_DEPENDENCY_CHANGE', matchedFiles: sharedTouched });
    } else if (entry.watchedPaths.length === 0 && changedFiles.length > 0) {
      mustRerun.push({ ...entry, decision: 'RERUN_NO_WATCHED_PATHS_DECLARED' });
    } else {
      reusable.push({ ...entry, decision: `REUSED_FROM(${entry.commitSha})` });
    }
  }

  return {
    ledgerPath: ledgerPathFor(projectRoot),
    changedFilesCount: changedFiles.length,
    sharedDependencyChanged: sharedTouched.length > 0,
    reusableCount: reusable.length,
    mustRerunCount: mustRerun.length,
    envBlockedCount: envBlocked.length,
    reusable,
    mustRerun,
    envBlocked
  };
}
