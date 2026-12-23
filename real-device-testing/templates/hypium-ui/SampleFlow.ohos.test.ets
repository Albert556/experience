/**
 * L3 确定性 UI 自动化测试模板（放入 entry/src/ohosTest/ets/test/）
 *
 * 规范要点：
 * 1. 全程使用 ON.id(UiAnchorIds.XXX) 定位控件，严禁硬编码像素坐标；
 * 2. 全程使用 driver.waitForComponent(..., timeoutMs) 条件等待，彻底消灭盲目 sleep；
 * 3. 优先在本地 HarmonyOS 7.0 模拟器（L3_UI_EMU）运行，执行期 0 Token，失败时仅回传堆栈与失败瞬间截图。
 */

import { describe, beforeAll, it, expect } from '@ohos/hypium';
import { Driver, ON } from '@kit.TestKit';
import { UiAnchorIds } from '../../../main/ets/shared/testing/UiAnchorIds';

export default function sampleFlowOhosTest(): void {
  describe('L3_Sample_UI_Flow_Template', () => {
    let driver: Driver;

    beforeAll(async () => {
      driver = Driver.create();
      await driver.delayMs(300);
    });

    it('renders_home_and_supports_deterministic_anchor_navigation', 0, async () => {
      // 若首次启动停在 Stage 0 隐私弹窗，按稳定锚点点击同意
      const agreeBtn = await driver.waitForComponent(ON.id(UiAnchorIds.PRIVACY_BTN_AGREE), 2000);
      if (agreeBtn) {
        await agreeBtn.click();
      }

      // 条件轮询等待首页根节点就绪（替代盲目 sleep）
      const homeRoot = await driver.waitForComponent(ON.id(UiAnchorIds.HOME_ROOT), 5000);
      expect(homeRoot !== null).assertTrue();

      const feedList = await driver.waitForComponent(ON.id(UiAnchorIds.HOME_FEED_LIST), 5000);
      expect(feedList !== null).assertTrue();
    });
  });
}
