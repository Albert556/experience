---
name: hmos-layered-verify
description: >-
  Guides layered verification (L1 LocalUnit, L2 host-headless real-network integration,
  L3 emulator/device Hypium ohosTest, and L4 thin physical real-device checks) for any
  HarmonyOS ArkTS/ArkUI app. Enforces lowest-cost layer routing, 3-second environment
  preflight probes, delta verification reuse, incremental --apply deploy, short device/account
  leases, and 1-strike anti-flail circuit breaking. Use this skill whenever planning or running
  functional, integration, regression, or real-device verification in a HarmonyOS project.
---

# HarmonyOS 分层验证标准执行流程（L1 / L2 / L3 / L4）

将任何验证需求路由到最低成本载体，避免把接口联调与常规 UI 回归压成低效的单机手点循环。本 Skill 同时兼容 **Antigravity、Claude Code、Codex、Grok Build、Cursor** 等多 Agent 宿主，并兼容启用 `hmos-verify-broker` MCP（部分宿主显示为 `mcp__hmos-verify-broker__<tool>` 或 `hmos-verify-broker__<tool>`）与零 MCP 轻量模式。

> **模型与子会话提示**：执行确定性测试脚本与收集日志时，优先委派给轻量子代理（如已安装的 `hmos-verifier`），将单次设备验证隔离在 ≤50 轮短会话内。

## 执行前红线

1. **先分层，再动手**：严禁在物理手机屏幕上逐屏手点验证 L1/L2 可覆盖的逻辑与接口问题（路由表见 `docs/verification/verification-pyramid.md`）。
2. **禁止 LLM 单步点屏**：超过 3 步的 UI 交互必须写成确定性 `ohosTest` (Hypium + `ON.id()`) 或编排脚本一次执行；严禁“click → sleep → dumpLayout → 截屏 → 问模型”微步循环。
3. **短会话与 0 读图**：单次设备验证子任务限制 **≤ 50 轮 / ≤ 120K 上下文**；功能验证默认 **0 读图**（以代码断言、`VERIFY_STATE` JSON 与脱敏 `hilog` 为证据）。
4. **一次碰壁即熔断**：遇到预期不明或非预期报错，最多复核 1 次现场状态即停止操作设备并释放租约，回本地静态核对代码与接口响应；存在业务歧义时汇总一次请负责人拍板。

## 标准步骤

### 1. 环境预检与增量账本去重（不占设备）
1. **3 秒测试环境探针**：
   - 已挂载 MCP 时：调用 `env_preflight_probe`（传入项目测试探针配置或关键健康探测项）。
   - 零 MCP 模式时：先用单条轻量命令探测测试网关与测试 CDN 证书健康度。
   - 凡确认为测试服外部异常（如 TLS 证书域名不匹配、服务端缺表/索引未就绪），直接标为 `ENV_BLOCKED` 记录并跳过，**严禁改客户端安全校验绕过**。
2. **增量影响面去重**：
   - 获取 `git diff --name-only`；已挂载 MCP 时调用 `verify_ledger_query`，未受改动影响的已通过模块直接复用历史 Commit 证据，仅重跑受影响层级。

### 2. L1 与 L2：宿主机高速闭环（不碰手机，支持无限并发）
1. **L1 逻辑单测**：运行 `hvigorw test` 确认全部纯逻辑、边界与反例单测全绿。
2. **身份与数据隔离自举（无假数据文档时不盲猜、不卡死）**：
   先读项目认证/网络层源码确定鉴权形态，按 5 档策略择一执行（详见 `docs/verification/testability-spec.md` 第五节），**严禁硬猜测试万能验证码**：
   - **无账号 / 纯本地 App**：跳过账号机制，直接用独立内存/临时存储隔离。
   - **测试服支持注册或游客签发（首选）**：用例启动前按 `e2e_<runId>_<ts>` 动态创建临时账号，测完注销/清理，天然支持并发。
   - **强风控登录（华为账号 / OAuth / 真实短信）**：优先复用人工登录 1 次后写入仓库外忽略文件（如 `.local/auth-sessions.json`）的测试 Token 直接注入；仅把登录页本身留作单条 L4 人工辅助冒烟。
   - **有静态凭证池 / 稀缺共享号**：有凭证文件时通过 `account_lease_acquire`（支持 `token`/`password`/`otp`/`cookie`/`guest`）原子领取并在结束前归还；仅 1～2 个共享号时改用 `[e2e-<runId>]` 命名空间隔离（只断言自建实体 ID 并自清理）+ 写操作短锁。
   - **无测试服 / 无任何可用凭证**：L2 先切本地契约 Mock / Record-Replay 闭环逻辑与序列化，结论严格标注 `MOCK_VERIFIED（待实网补验）`；若必须实网联调，一次性向负责人提出“内网快捷造号接口 / 提供 2～3 个测试凭证或 Token / 发版前人工配合真机冒烟”三选一最小诉求。
3. **L2 宿主机无头集成**：
   - 确认统一 `AppHttpTransport` 注入了 `HostHttpBridge` 且测试白名单守卫启用（物理阻断生产域名）。
   - 在同一测试进程内为多角色分别实例化隔离 Runtime，核对**双向最终实体事实与关键数值守恒**，并对关键请求快照核查 `null` vs `""`、枚举与精度契约。

### 3. L3 与 L4：确定性自动化与短时租约执行
仅当验证对象依赖 HarmonyOS 运行时（L3）或物理硬件/云端签名能力（L4）时才触碰设备：
1. **离线备妥全部执行资产（此时不占设备）**：
   - 编写或更新 `ohosTest` (Hypium) 用例：统一用 `ON.id(UiAnchorIds.XXX)` 与 `driver.waitForComponent` 替代坐标与 `sleep`。
   - 需复杂前置业务状态时，**先在宿主机用 API 脚本造好目标单据**，禁止上手机手工填表造数。
   - 若为迭代修复，将改动的 ArkTS/资源路径写入 `.hvigor/changes.txt`。
2. **按能力申请短时设备租约**：
   - L3（页面渲染/路由/深浅色/软键盘/断点/RDB）优先申请 `L3_UI_EMU`（本地 HarmonyOS 模拟器）；
   - L4（云端签名账号登录/真机相机/OCR/音视频/跨机实时推送）申请 `L4_HMOS_PHYSICAL`（物理真机）。
   - 已挂载 MCP 时调用 `device_lease_acquire`（默认 `ttlSeconds=180`），单次占用目标控制在 30～90 秒。
3. **一次连贯执行并立刻释放设备**：
   - 确认物理机已解锁亮屏且在受控签名白名单内（未入白名单则立刻释放并汇报负责人）。
   - 基线包已安装时优先 `devecocli run --device <serial> --apply changes.txt` 增量热更；首次安装或改原生/`.so`/配置时执行完整 `debug` 构建安装。
   - 通过 `DebugTestHarness` DeepLink（`hdc shell aa start ... --ps debug_route ...`）2 秒直达目标页，执行 `ohosTest` / 确定性脚本，收集 `VERIFY_STATE` 与脱敏 `hilog`（仅失败用例额外抓 1 张失败瞬间截图）。
   - **第一时间调用 `device_lease_release`（如租用了静态凭证池则一并 `account_lease_release`）归还资源！**

### 4. 离线分析与结果落账
- 在不占用设备的情况下分析失败堆栈并修复代码；重复第 2～3 步直到通过。
- 已挂载 MCP 时调用 `verify_ledger_record` 登记 `(module, layer, commitSha, status, watchedPaths, evidence)`。
- 按实报告：`通过` / `不通过` / `MOCK_VERIFIED（本地契约通过，待实网补验）` / `ENV_BLOCKED（原因）` / `未测（原因）`。
