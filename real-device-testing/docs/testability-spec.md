# HarmonyOS 工程可测试性规约（Design for Testability）

> **第一性原理推论**：自动化测试的效率上限，由被测工程在设计阶段预留的**可控入口（Controllability）**与**可观测出口（Observability）**决定。从工程初始化第一天起就内置以下 5 项低成本契约，可让整个项目生命周期的验证成本下降一个数量级。

---

## 一、统一网络传输层可注入（支撑 L2 宿主机无头实网测试）

应用内全部网络请求（含业务 SDK 与自建接口）应收敛到唯一的 `AppHttpTransport`，并预留请求客户端工厂注入点：

```ts
export interface AppHttpTransportHooks {
  readonly startupGuard: AppStartupGuard;
  readonly readEnvironment: () => AppEnvironmentConfig;
  readonly readEpoch: () => number;
  readonly onUnauthorized?: (authorization: string, requestEpoch: number) => void;
  // 默认使用 @kit.NetworkKit；L2 宿主机测试时注入实网桥接驱动，L1 单测注入内存替身
  readonly createRequest?: () => http.HttpRequest;
}
```

- **安全边界**：`HostHttpBridge`（见 `templates/l2-headless/HostHttpBridge.mock.ets`）内置 `isAllowedL2TestHost()` 测试白名单校验，**物理阻断任何指向生产域名的测试请求**；普通 L1 单元测试不启用实网开关，保持 100% 离线确定性。
- **多实例并发隔离**：每个 L2 测试用例在宿主机进程内独立实例化 `AppRuntime`（含内存版存储与独立会话代次），同一进程可同时驱动多个用户角色完成端到端后端联调，彻底摆脱单机切号。

---

## 二、UI 稳定测试锚点契约（`.id()` 规范）

**严禁在自动化测试中硬编码屏幕坐标或易碎的视觉文本/层级下标。**

1. **命名规范**：`<app>_<domain>_<page>_<role>_<name>`（全小写下划线），集中声明在 `entry/src/main/ets/shared/testing/UiAnchorIds.ets`（页面与 `ohosTest` 共享常量，编译期防漂移）：
   - 按钮：`app_order_detail_btn_submit`
   - 输入框：`app_auth_login_input_account`
   - 列表项：`app_feed_list_item_${entityId}`
   - 断言文本/容器：`app_wallet_header_text_balance`、`app_common_state_empty`
2. **覆盖范围**：所有可交互控件、顶栏返回、弹窗确认/取消、列表根节点及核心业务状态展示位。

---

## 三、`DebugTestHarness`（仅 `debug` 构建的测试加速器）

将测试加速器严格隔离在 `src/shell/` 或独立 debug 模块中，**严禁侵入 `src/main/` 业务逻辑**：

### 1. `Want` 参数 / DeepLink 直达协议
在 `EntryAbility.onCreate` / `onNewWant` 中仅于 `debug` 构建挂载参数解析器（见 `templates/debug-harness/DebugTestHarness.ets`）：

| 参数键 | 作用 | 示例 |
| :--- | :--- | :--- |
| `debug_server` | 切换测试环境标识或白名单测试地址（过白名单校验） | `--ps debug_server staging-1` |
| `debug_skip_privacy` | 非隐私专项用例跳过重复点首次隐私弹窗 | `--pb debug_skip_privacy true` |
| `debug_auth_account` | 触发测试服快捷登录流并等待会话就绪 | `--ps debug_auth_account 16000000001` |
| `debug_role` | 设定初始业务角色/模式（如应用存在多角色） | `--ps debug_role member` |
| `debug_route` | 会话就绪后直接压栈进入深层目标页面 | `--ps debug_route "order/detail?id=1001"` |

**收益**：一条 `hdc shell aa start` 命令 2 秒直达深层页面，跳过 15～20 步重复登录与层级导航。

### 2. 结构化状态摘要输出（`VERIFY_STATE`）
`debug` 构建下在关键路由切换、状态机跃迁或接口异常时，向专用 `hilog` tag（`VERIFY_STATE`）输出单行脱敏 JSON：

```json
{"ts":1766460000,"route":"order/detail","role":"buyer","uidHash":"u_9f2a","state":"PAID","amountMinor":"5000","lastErr":""}
```

- **脱敏硬规约**：手机号、邮箱、证件号、Token、银行卡号等必须先掩码或哈希后再输出。
- **收益**：自动化脚本与排障 Agent 直接读取 1 行 JSON 即可验证状态，无需拉取几百 KB 全量布局树或截屏肉眼辨认。

---

## 四、`release` 构建物理剥离安全红线

1. `hvigorfile.ts` 在检测到 `buildMode === 'release'` 时，自动从源码集与依赖表中物理剥离 `src/shell` 与调试壳模块，并清空全部测试环境构建字段。
2. 每次产出 `release` `.hap` 后，必须运行 `templates/debug-harness/release-strip-check.mjs` 扫描全部归档文件原始字节，确保零调试标识残留（`DebugTestHarness`、`debug_route`、`debug_auth_account`、`VERIFY_STATE` 等，并可通过 `--extra-marker` 追加项目自有调试壳标识）。

---

## 五、API 级测试造数器（Fixture Seeder）

对于依赖复杂前置状态的设备测试（如“待确认的已支付订单”“已触发风控的会话”）：
- 禁止在手机屏幕上通过 UI 填表构造前置数据。
- 直接复用 L2 宿主机接口脚本在 3 秒内把测试服数据推进到目标前置状态，返回实体 ID，再通过 `Debug DeepLink` 让设备直达该实体页面开测。
- 若测试服存在异步审核延迟或长缓存 TTL，建议推动后端提供**仅测试内网生效的快捷触发/清缓存调试接口**，或每日预热常驻测试样本池。
