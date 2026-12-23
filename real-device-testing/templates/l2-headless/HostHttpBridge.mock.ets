/**
 * L2 宿主机无头实网桥接模板（放入新项目 entry/src/test/helpers/ 或 entry/src/mock/）
 *
 * 设计要点：
 * 1. 默认阻断一切非测试白名单主机，物理防止测试代码连入生产环境。
 * 2. 通过可注入的 HostTransportDriver 将应用统一 AppHttpTransport 的请求转发到真实测试服，
 *    同时自动记录脱敏后的请求快照（CapturedRequest），用于 L2 阶段对照接口契约逐字段核对。
 * 3. 在 HarmonyOS LocalUnit 中，如果运行时提供原生网络能力或本地 loopback 桥接，可将底层执行器
 *    注入 HostHttpBridge；普通 L1 单测请继续使用纯内存 TestDouble，不启用实网桥接。
 */

export interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly headerKeys: string[];
  readonly bodyText: string;
  readonly timestampMs: number;
}

export interface HostRawResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

export interface HostTransportDriver {
  execute(
    method: string,
    url: string,
    headers: Record<string, string>,
    bodyText: string
  ): Promise<HostRawResponse>;
}

const ALLOWED_TEST_SUFFIXES: string[] = [
  '.lan.local',
  '.staging.local',
  '.test.local'
];

export function isAllowedL2TestHost(rawUrl: string, extraAllowedHosts: string[] = []): boolean {
  const match = /^https?:\/\/([^/:?#]+)/i.exec(rawUrl.trim());
  if (!match) {
    return false;
  }
  const host = match[1].toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host === '127.0.0.1') {
    return true;
  }
  if (/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) {
    return true;
  }
  for (let i = 0; i < ALLOWED_TEST_SUFFIXES.length; i++) {
    if (host.endsWith(ALLOWED_TEST_SUFFIXES[i])) {
      return true;
    }
  }
  for (let i = 0; i < extraAllowedHosts.length; i++) {
    const rule = extraAllowedHosts[i].trim().toLowerCase();
    if (!rule) {
      continue;
    }
    if (rule.startsWith('*.') && host.endsWith(rule.slice(1))) {
      return true;
    }
    if (host === rule) {
      return true;
    }
  }
  return false;
}

export class L2RequestRecorder {
  private readonly records: CapturedRequest[] = [];

  record(method: string, url: string, headers: Record<string, string>, bodyText: string): void {
    const keys = Object.keys(headers).sort();
    this.records.push({
      method: method.toUpperCase(),
      url,
      headerKeys: keys,
      bodyText,
      timestampMs: Date.now()
    });
  }

  list(): CapturedRequest[] {
    return this.records.slice();
  }

  findByPathSuffix(pathSuffix: string): CapturedRequest[] {
    const result: CapturedRequest[] = [];
    for (let i = 0; i < this.records.length; i++) {
      if (this.records[i].url.includes(pathSuffix)) {
        result.push(this.records[i]);
      }
    }
    return result;
  }

  clear(): void {
    this.records.length = 0;
  }
}

export class HostHttpBridge {
  private readonly driver: HostTransportDriver;
  private readonly extraAllowedHosts: string[];
  readonly recorder: L2RequestRecorder = new L2RequestRecorder();

  constructor(driver: HostTransportDriver, extraAllowedHosts: string[] = []) {
    this.driver = driver;
    this.extraAllowedHosts = extraAllowedHosts;
  }

  async send(
    method: string,
    url: string,
    headers: Record<string, string>,
    bodyText: string
  ): Promise<HostRawResponse> {
    if (!isAllowedL2TestHost(url, this.extraAllowedHosts)) {
      throw new Error(`L2_FORBIDDEN_NON_TEST_HOST: 拒绝向非测试白名单地址发起实网请求 -> ${url}`);
    }
    this.recorder.record(method, url, headers, bodyText);
    return await this.driver.execute(method, url, headers, bodyText);
  }
}
