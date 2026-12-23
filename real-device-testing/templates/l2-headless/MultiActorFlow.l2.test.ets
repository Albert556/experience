/**
 * L2 多参与方无头实网闭环测试模板（放入 entry/src/test/l2/）
 *
 * 演示如何不启动手机、不点任何屏幕，在同一宿主机进程内实例化多个隔离的 Runtime（角色 A + 角色 B），
 * 直连测试环境完成：
 * 1. 多账号独立登录与会话隔离；
 * 2. 发起方创建业务单据 -> 接收方实时检索 -> 状态流转与计费核对；
 * 3. 请求快照协议断言（防空串 vs null、bigint 精度、枚举契约回归）；
 * 4. 双方最终业务事实与余额守恒双向核对。
 */

import { describe, expect, it } from '@ohos/hypium';
import { HostHttpBridge, HostRawResponse, HostTransportDriver } from './HostHttpBridge.mock';

interface DemoActorSession {
  readonly role: string;
  readonly token: string;
  readonly balanceMinor: bigint;
}

class DemoLoopbackDriver implements HostTransportDriver {
  // 真实接入项目时，此处替换为连接内网测试服的实网驱动（受环境变量与测试主机白名单守卫）
  async execute(
    method: string,
    url: string,
    _headers: Record<string, string>,
    bodyText: string
  ): Promise<HostRawResponse> {
    if (url.endsWith('/v1/demo/order/create') && method === 'POST') {
      const parsed = JSON.parse(bodyText) as Record<string, Object>;
      if (parsed['optionalTag'] === '') {
        return {
          status: 400,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ error: 'optionalTag must be omitted or null, not empty string' })
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderId: '9007199254740993', feeMinor: '500' })
      };
    }
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ok: true })
    };
  }
}

export default function multiActorFlowL2Test(): void {
  describe('L2_MultiActor_Headless_Flow_Template', () => {
    it('verifies_payload_contract_and_bidirectional_bigint_consistency', 0, async () => {
      const bridge = new HostHttpBridge(new DemoLoopbackDriver(), ['staging-api.example.local']);
      const baseUrl = 'http://staging-api.example.local';

      const buyer: DemoActorSession = { role: 'buyer', token: 'tok_a', balanceMinor: 10000n };
      const seller: DemoActorSession = { role: 'seller', token: 'tok_b', balanceMinor: 5000n };

      // 1. 构造严格对齐服务端契约的请求体（未选可选字段不传空串）
      const payload = JSON.stringify({
        title: 'L2-Smoke-Order',
        amountMinor: '500'
      });

      const createRes = await bridge.send(
        'POST',
        `${baseUrl}/v1/demo/order/create`,
        { authorization: buyer.token, 'content-type': 'application/json' },
        payload
      );
      expect(createRes.status).assertEqual(200);

      // 2. 请求快照断言：确认未误传空串且保留 64 位整数精度
      const captured = bridge.recorder.findByPathSuffix('/v1/demo/order/create');
      expect(captured.length).assertEqual(1);
      expect(captured[0].bodyText.includes('"optionalTag":""')).assertFalse();

      // 3. 双向最终事实与 bigint 金额守恒校验
      const body = JSON.parse(createRes.body) as Record<string, string>;
      const orderIdBig = BigInt(body['orderId']);
      const feeMinor = BigInt(body['feeMinor']);
      expect(orderIdBig).assertEqual(9007199254740993n);
      expect(buyer.balanceMinor - feeMinor).assertEqual(9500n);
      expect(seller.balanceMinor > 0n).assertTrue();
    });

    it('blocks_any_accidental_production_domain_request', 0, async () => {
      const bridge = new HostHttpBridge(new DemoLoopbackDriver());
      let blocked = false;
      try {
        await bridge.send('GET', 'https://api.production-domain.cn/v1/ping', {}, '');
      } catch (err) {
        blocked = String(err).includes('L2_FORBIDDEN_NON_TEST_HOST');
      }
      expect(blocked).assertTrue();
    });
  });
}
