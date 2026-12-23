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
| `debug_auth_token` | 直接注入测试环境 `accessToken`/Session（适配华为账号/OAuth/强风控登录） | `--ps debug_auth_token "<test_token>"` |
| `debug_auth_account` | 触发测试服快捷登录/密码登录流并等待会话就绪（仅测试服支持时使用） | `--ps debug_auth_account "e2e_u1@test.local"` |
| `debug_role` | 设定初始业务角色/模式（如应用存在多角色） | `--ps debug_role member` |
| `debug_seed_state` | 无账号/本地离线 App 注入初始本地状态或清空存储 | `--ps debug_seed_state filled` |
| `debug_route` | 状态就绪后直接压栈进入深层目标页面 | `--ps debug_route "order/detail?id=1001"` |

**收益**：一条 `hdc shell aa start` 命令 2 秒直达深层页面，跳过 15～20 步重复登录与层级导航。

### 2. 结构化状态摘要输出（`VERIFY_STATE`）
`debug` 构建下在关键路由切换、状态机跃迁或接口异常时，向专用 `hilog` tag（`VERIFY_STATE`）输出单行脱敏 JSON：

```json
{"ts":1766460000,"route":"order/detail","role":"member","uidHash":"u_9f2a","state":"READY","summary":"items=3","lastErr":""}
```

- **脱敏硬规约**：手机号、邮箱、密码、证件号、Token、银行卡号等必须先掩码或哈希后再输出。
- **收益**：自动化脚本与排障 Agent 直接读取 1 行 JSON 即可验证状态，无需拉取几百 KB 全量布局树或截屏肉眼辨认。

---

## 四、`release` 构建物理剥离安全红线

1. `hvigorfile.ts` 在检测到 `buildMode === 'release'` 时，自动从源码集与依赖表中物理剥离 `src/shell` 与调试壳模块，并清空全部测试环境构建字段。
2. 每次产出 `release` `.hap` 后，必须运行 `templates/debug-harness/release-strip-check.mjs` 扫描全部归档文件原始字节，确保零调试标识残留（`DebugTestHarness`、`debug_route`、`debug_auth_token`、`debug_auth_account`、`debug_seed_state`、`VERIFY_STATE` 等，并可通过 `--extra-marker` 追加项目自有调试壳标识）。

---

## 五、无测试账号 / 无假数据文档时的 5 档身份与数据隔离策略

**静态测试账号池与万能验证码并非通用标准**——多数从 0 到 1、纯本地工具或接入第三方强风控登录的鸿蒙项目并没有现成假数据文档。接手任意项目时，先按以下决策矩阵选择身份与数据隔离策略：

| 档位 | 项目实际形态 | 推荐策略 | 并发与防脏数据做法 |
| :--- | :--- | :--- | :--- |
| **策略 1 · 无账号直跑** | 工具、笔记、播放器、离线阅读、纯匿名浏览类 App | **完全跳过账号机制** | L1/L2 用独立内存/临时存储实例；L3 用 `debug_seed_state` 注入 `empty`/`filled`/`error` 本地状态或启动前清空 `Preferences`/`RDB`。 |
| **策略 2 · 动态现造临时号（首选）** | 无假数据文档，但测试服有注册或游客签发接口 | **Ephemeral Account（用例级动态造号）** | 每次测试前用唯一标识（如 `e2e_<runId>_<ts>@test.local`）现注册/签发临时账号，`afterEach` 注销或由测试服定期清库；零文档维护、天然 100% 并发隔离。 |
| **策略 3 · Token 直注 + 单次人工冒烟** | 强风控登录（华为账号 Account Kit、微信、真实短信、实名认证），无法脚本注册 | **登录与业务解耦** | 负责人/测试人工登录 1 次，将测试环境 `accessToken`/`refreshToken` 写入仓库外忽略文件（如 `.local/auth-sessions.json`）；L2 与 `debug_auth_token` 直接注入登录态测业务，登录链路本身仅保留 1 条 L4 人工辅助冒烟。 |
| **策略 4 · 稀缺共享号隔离** | 只有 1～2 个手工建的共享测试账号，且无充裕账号池 | **命名空间隔离 + 写操作短锁** | 每条测试创建的数据带 `[e2e-<runId>]` 标识，断言只查自己创建的 `entityId`（严禁依赖“列表第 1 条”），测完必须自清理；只读可并发，有状态写操作用 MCP 短锁排队。 |
| **策略 5 · 契约 Mock 降级** | 暂时完全没有测试服、后端全黑盒或尚无任何可用测试凭证 | **本地契约 Mock / 录屏回放（Record-Replay）** | 通过 `AppHttpTransport` 注入本地契约桩（基于 OpenAPI 或 1 次脱敏抓包夹具），先闭环 L1 + 本地 L2 + 模拟器 L3，结论如实标注 `MOCK_VERIFIED（待实网账号就绪后补实网联调）`，严禁冒充实网通过。 |

### 新项目无假数据文档时的 3 步自举 SOP
1. **静态侦察**：先读项目认证/网络层代码，确认鉴权形态（无登录 / 密码 / OTP / 华为账号 / OAuth / 游客），**严禁盲猜万能验证码（如硬试 `123456`）**。
2. **自动选档**：无登录选策略 1；有注册/游客接口选策略 2；尚无实网凭证时先按策略 5 完成本地契约与模拟器 UI 验证，把缺口收敛到最小。
3. **一次提清“三选一”最小可测试性诉求**：若必须做实网联调却无入口，一次性向后端或负责人提出明确选项（不泛泛索要文档）：
   - **选项 A（最优）**：测试内网开一个仅测试环境生效的快捷造号或签发测试 Token 接口；
   - **选项 B（次优）**：提供 2～3 个测试凭证（账号+密码，或手工登录一次导出的测试 Token）放进本地忽略文件；
   - **选项 C（兜底）**：日常开发全走本地契约 Mock + 模拟器 L3，仅发版前人工配合完成 1 轮真机实网冒烟。

---

## 六、API 级测试造数器（Fixture Seeder）

对于依赖复杂前置状态的设备测试（如“待确认的已支付订单”“已触发风控的会话”）：
- 禁止在手机屏幕上通过 UI 填表构造前置数据。
- 直接复用 L2 宿主机接口脚本在 3 秒内把测试服数据推进到目标前置状态，返回实体 ID，再通过 `Debug DeepLink` 让设备直达该实体页面开测。
- 若测试服存在异步审核延迟或长缓存 TTL，建议推动后端提供**仅测试内网生效的快捷触发/清缓存调试接口**，或每日预热常驻测试样本池。
