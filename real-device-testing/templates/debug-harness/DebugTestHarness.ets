/**
 * DebugTestHarness 模板（严格放置于 entry/src/shell/ 或独立 debug HAR 中！）
 *
 * 安全红线：
 * 1. 仅在 buildMode === 'debug' 时参与编译；release 构建必须物理剥离源码集与依赖，
 *    并通过 templates/debug-harness/release-strip-check.mjs 扫描零残留。
 * 2. 禁止输出明文手机号、Token、证件号或设备 UDID；所有状态日志必须先脱敏。
 *
 * 用法（2 秒直达任意深层页面）：
 *   hdc -t <serial> shell aa start -b <bundleName> -a EntryAbility \
 *     --ps debug_server staging-1 \
 *     --pb debug_skip_privacy true \
 *     --ps debug_auth_account 16000000001 \
 *     --ps debug_role member \
 *     --ps debug_route "order/detail?id=1001"
 */

import { Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const VERIFY_DOMAIN = 0x5646; // 'VF'
const VERIFY_TAG = 'VERIFY_STATE';

export interface DebugLaunchDirective {
  readonly serverId: string;
  readonly skipPrivacy: boolean;
  readonly authAccount: string;
  readonly role: string;
  readonly route: string;
}

export interface VerifyStateSnapshot {
  readonly route: string;
  readonly role: string;
  readonly uidHash: string;
  readonly state: string;
  readonly amountMinor: string;
  readonly lastErr: string;
}

function readStringParam(want: Want, key: string): string {
  const params = want.parameters;
  if (!params) {
    return '';
  }
  const value = params[key];
  return typeof value === 'string' ? value.trim() : '';
}

function readBoolParam(want: Want, key: string): boolean {
  const params = want.parameters;
  if (!params) {
    return false;
  }
  const value = params[key];
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    return value.toLowerCase() === 'true' || value === '1';
  }
  return false;
}

export function maskSensitiveText(raw: string): string {
  return raw
    .replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1****$2')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
}

export function parseDebugLaunchDirective(want: Want | undefined): DebugLaunchDirective | undefined {
  if (!want || !want.parameters) {
    return undefined;
  }
  const serverId = readStringParam(want, 'debug_server');
  const skipPrivacy = readBoolParam(want, 'debug_skip_privacy');
  const authAccount = readStringParam(want, 'debug_auth_account');
  const role = readStringParam(want, 'debug_role');
  const route = readStringParam(want, 'debug_route');

  if (!serverId && !skipPrivacy && !authAccount && !role && !route) {
    return undefined;
  }
  return {
    serverId,
    skipPrivacy,
    authAccount,
    role,
    route
  };
}

/**
 * 向 hilog 吐出单行脱敏结构化状态，供 L3/L4 自动化脚本直接轮询断言（替代 dumpLayout 与截屏读图）
 */
export function emitVerifyState(snapshot: VerifyStateSnapshot): void {
  const payload = JSON.stringify({
    ts: Date.now(),
    route: snapshot.route,
    role: snapshot.role,
    uidHash: snapshot.uidHash,
    state: snapshot.state,
    amountMinor: snapshot.amountMinor,
    lastErr: maskSensitiveText(snapshot.lastErr)
  });
  hilog.info(VERIFY_DOMAIN, VERIFY_TAG, '%{public}s', payload);
}
