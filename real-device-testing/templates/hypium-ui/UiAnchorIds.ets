/**
 * UI 稳定测试锚点集中注册表模板（放入 entry/src/main/ets/shared/testing/UiAnchorIds.ets）
 *
 * 命名规范：<app>_<domain>_<page>_<role>_<name>
 * 规则：
 * - 业务 .ets 页面与 entry/src/ohosTest/ 用例共用同一常量，编译期防漂移；
 * - 严禁在自动化测试中硬编码像素坐标或脆弱文本下标。
 */

export class UiAnchorIds {
  // Stage 0 隐私门禁
  static readonly PRIVACY_DIALOG_ROOT: string = 'app_startup_privacy_dialog_root';
  static readonly PRIVACY_BTN_AGREE: string = 'app_startup_privacy_btn_agree';
  static readonly PRIVACY_BTN_DISAGREE: string = 'app_startup_privacy_btn_disagree';

  // 登录页（按项目实际鉴权形态裁剪；无账号 App 可直接删除本段）
  static readonly LOGIN_INPUT_ACCOUNT: string = 'app_auth_login_input_account';
  static readonly LOGIN_INPUT_CREDENTIAL: string = 'app_auth_login_input_credential';
  static readonly LOGIN_BTN_AUX_ACTION: string = 'app_auth_login_btn_aux_action';
  static readonly LOGIN_BTN_SUBMIT: string = 'app_auth_login_btn_submit';

  // 首页与通用导航
  static readonly HOME_ROOT: string = 'app_home_index_root';
  static readonly HOME_FEED_LIST: string = 'app_home_index_list_feed';
  static readonly NAV_BTN_BACK: string = 'app_common_nav_btn_back';
  static readonly EMPTY_STATE_CONTAINER: string = 'app_common_state_empty';
  static readonly ERROR_STATE_RETRY_BTN: string = 'app_common_state_btn_retry';

  static homeFeedItem(entityId: string): string {
    return `app_home_index_item_${entityId}`;
  }
}
