/**
 * DebugTestHarness 模板（严格放置于 entry/src/shell/ 或独立 debug HAR 中！）
 *
 * 安全红线：
 * 1. 仅在 buildMode === 'debug' 时参与编译；release 构建必须物理剥离源码集与依赖，
 *    并通过 templates/debug-harness/release-strip-check.mjs 扫描零残留。
 * 2. 禁止输出明文手机号、邮箱、密码、Token、证件号或设备 UDID；所有状态日志必须先脱敏。
 *
 * 常见用法（2 秒直达任意深层页面，按项目鉴权形态任选其一）：
 *
 *   # 方式 A：无账号 / 本地离线 App（直接注入本地种子态）
 *   hdc -t <serial> shell aa start -b <bundleName> -a EntryAbility \
 *     --pb debug_skip_privacy true \
 *     --ps debug_seed_state filled \
 *     --ps debug_route "notes/detail?id=demo_1"
 *
 *   # 方式 B：强风控登录（华为账号/OAuth/真实短信），通过本地忽略文件读取的测试 Token 直注
 *   hdc -t <serial> shell aa start -b <bundleName> -a EntryAbility \
 *     --ps debug_server staging-1 \
 *     --pb debug_skip_privacy true \
 *     --ps debug_auth_token "<ephemeral_test_token>" \
 *     --ps debug_route "order/detail?id=1001"
 *
 *   # 方式 C：测试服开放快捷登录 / 密码登录
 *   hdc -t <serial> shell aa start -b <bundleName> -a EntryAbility \
 *     --ps debug_server staging-1 \
 *     --pb debug_skip_privacy true \
 *     --ps debug_auth_account "e2e_user_1@test.local" \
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
  readonly authToken: string;
  readonly authAccount: string;
  readonly role: string;
  readonly seedState: string;
  readonly route: string;
}

export interface VerifyStateSnapshot {
  readonly route: string;
  readonly role: string;
  readonly uidHash: string;
  readonly state: string;
  readonly summary: string;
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
    .replace(/([A-Za-z0-9._%+-]{1,2})[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, '$1***$2')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/(access_?token|refresh_?token|password|secret)\s*[:=]\s*["']?[^\s"',}]+["']?/gi, '$1=[REDACTED]');
}

export function parseDebugLaunchDirective(want: Want | undefined): DebugLaunchDirective | undefined {
  if (!want || !want.parameters) {
    return undefined;
  }
  const serverId = readStringParam(want, 'debug_server');
  const skipPrivacy = readBoolParam(want, 'debug_skip_privacy');
  const authToken = readStringParam(want, 'debug_auth_token');
  const authAccount = readStringParam(want, 'debug_auth_account');
  const role = readStringParam(want, 'debug_role');
  const seedState = readStringParam(want, 'debug_seed_state');
  const route = readStringParam(want, 'debug_route');

  if (!serverId && !skipPrivacy && !authToken && !authAccount && !role && !seedState && !route) {
    return undefined;
  }
  return {
    serverId,
    skipPrivacy,
    authToken,
    authAccount,
    role,
    seedState,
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
    summary: maskSensitiveText(snapshot.summary),
    lastErr: maskSensitiveText(snapshot.lastErr)
  });
  hilog.info(VERIFY_DOMAIN, VERIFY_TAG, '%{public}s', payload);
}
