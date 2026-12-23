# HarmonyOS App 开发与真机测试工程体系

一套面向**任意原生 HarmonyOS（ArkTS / ArkUI）应用开发全流程**的通用验证与真机测试工程解决方案——适用于从 0 到 1 搭建新 App、既有应用日常迭代与缺陷修复、多 Agent（Swarm）并行开发，以及跨平台应用向鸿蒙重构对齐等全部场景。

---

## 一、背景与第一性原理（为什么需要这套体系）

在多个中大型原生鸿蒙 App 的 Agent 自动化开发实践中，团队普遍遇到同一结构性瓶颈——**编码越来越快，真机测试却成为全局死锁**：

1. **慢**：一轮真机验收耗往往达到开发时间的 **3 倍以上**，大量时间消耗在“全量编译安装 → 反复手工登录/切号 → 逐屏点击造数据 → 等待异步状态 → 锁屏中断”上。
2. **Token 消耗极高且存在大量重复测试**：Agent 常把大模型当成“单步点屏手指”（点一下 → 等 2 秒 → 拉布局树 → 截高分图 → 推理 20 秒 → 点下一下），单次验收会话滚到数百轮、上下文反复重放几十万 Token；当业务规格或服务端行为不够清晰时，Agent 更容易在真机上来回试错、跨里程碑反复手点回归。
3. **无法并发**：多模块编码可以通过多 Agent / 多 Worktree 并行推进，但真机测试被锁在单台物理手机屏幕上——一台手机同一时刻只能登录一个账号、停在一个页面、服务一个会话，形成典型的阿姆达尔定律串行瓶颈。

**回归第一性原理**：
> **验证的本质，是用最低的信息成本与时间延迟，消除关于“目标代码是否满足业务契约与平台约束”的不确定性。**

常规意义上的“真机测试”把四类完全不同性质的不确定性混进了同一条最昂贵的物理屏幕通道：
- 纯逻辑与状态机（根本不需要网络与设备）
- 协议序列化、后端联调与多角色业务流转（需要真实测试服，但**完全不需要点屏幕**）
- HarmonyOS 框架能力与 UI 布局交互（需要 HarmonyOS 运行时，但绝大部分可由**代码级自动化 + 本地模拟器**完成）
- 硬件、系统云端签名与物理生态能力（**只有这极小一部分必须上物理真机**）

本体系的核心解法：**分层下沉验证载体（L1 → L2 → L3 → L4）、代码驱动替代 LLM 单步点屏、以可测试性设计换取测试速度、以短时租约队列打破单机独占。**

---

## 二、按需选配设计（Skill 与 MCP 并非强制全家桶）

本体系遵循**最小必要原则**，按项目规模灵活裁剪：

| 组件 | 定位 | 什么时候需要 | 什么时候可以不要 |
| :--- | :--- | :--- | :--- |
| **`AGENTS.md` + `docs/`** | 核心规则、主线流程与工程规约 | **所有鸿蒙项目必选**（放入即可生效） | — |
| **2 个专项 Skill**（`.agents/skills/`） | `hmos-layered-verify`（分层验证执行）与 `hmos-visual-audit`（UI 拼图走查） | 希望 Agent 按固定 SOP 自动执行分层验证、熔断与低 Token 审图时启用 | 极小型 Demo 项目可仅用 `AGENTS.md` |
| **1 个可选 MCP**（`hmos-verify-broker`） | 跨会话设备池锁、可选通用测试凭证池（支持 `token`/`password`/`otp`/`cookie`/`guest`）、3 秒环境探针、截图拼图器、增量验证账本 | **多 Agent 并行开发（Swarm）、高频视觉走查、多模块增量回归**时强烈建议启用（避免每次让 LLM 现写临时脚本）；无账号或动态造号项目可直接跳过凭证池工具 | 单人单会话、仅偶发真机测试的小项目，可用 `--no-mcp` 跳过 |
| **工程代码模板**（`templates/`） | 网络注入桥接、Debug 直达挂钩、`release` 剥离扫描、Hypium 模板 | 落地可测试底座与 L2/L3 自动化时直接按需取用 | 已有成熟等价基建的工程可仅对齐契约 |

---

## 三、目录结构

```text
/Users/albert/Documents/experience/real-device-testing/
├── README.md                                  # 本文件：背景、组件选配与接入指南
├── AGENTS.md                                  # 通用鸿蒙开发与验证规则（直接落入新项目根目录）
├── docs/                                      # 通用方法论与操作手册
│   ├── development-and-verification-workflow.md # 鸿蒙 App 全流程开发与分层验证主线
│   ├── verification-pyramid.md                # 四层验证金字塔（L1/L2/L3/L4）与路由决策表
│   ├── testability-spec.md                    # 鸿蒙工程可测试性规约（注入/锚点/Debug直达/剥离）
│   ├── ambiguity-and-anti-flail.md            # 消除需求歧义与重复测试手册（契约/探针/熔断/账本）
│   └── token-and-concurrency-playbook.md      # Agent 降本与多路并发实战手册
├── .agents/                                   # 放入项目根目录即可被 Agent 自动发现
│   ├── skills/
│   │   ├── hmos-layered-verify/SKILL.md       # Skill 1: 分层验证执行（L1/L2/L3/L4 + 热更 + 熔断）
│   │   └── hmos-visual-audit/SKILL.md         # Skill 2: UI 断点与深浅色拼图走查
│   └── plugins/
│       └── hmos-verify-broker/                # 可选 MCP 插件（自动启动本地验证调度服务）
│           ├── plugin.json
│           └── mcp_config.json
├── mcp/hmos-verify-broker/                    # 零外部依赖（Node 原生）MCP Server 与测试
├── templates/                                 # 通用 ArkTS / Node 工程代码模板
└── scripts/
    └── bootstrap-project.mjs                  # 一键安全注入任意鸿蒙项目的初始化脚本
```

---

## 四、快速接入任意全新鸿蒙项目

### 方式 A：标准全量接入（规则 + 文档 + 2 个 Skill + MCP + 模板）

先预检（不写入任何文件）：

```bash
node /Users/albert/Documents/experience/real-device-testing/scripts/bootstrap-project.mjs \
  --target /path/to/your_hmos_project \
  --app-name "YourApp" \
  --dry-run
```

确认无误后执行注入（已有同名文件绝不覆盖，自动生成 `.kit-template` 供合并）：

```bash
node /Users/albert/Documents/experience/real-device-testing/scripts/bootstrap-project.mjs \
  --target /path/to/your_hmos_project \
  --app-name "YourApp"
```

### 方式 B：轻量接入（不需要 MCP，仅规则 + 文档 + Skill + 模板）

```bash
node /Users/albert/Documents/experience/real-device-testing/scripts/bootstrap-project.mjs \
  --target /path/to/your_hmos_project \
  --no-mcp
```

### 方式 C：多项目共享全局 MCP 设备池

若本机同时开发维护多个鸿蒙 App，可将 `hmos-verify-broker` 写入全局 `~/.gemini/config/mcp_config.json`，通过共享 `HMOS_BROKER_STATE_DIR` 让所有项目的 Agent 共用同一把设备池锁与账号锁：

```json
{
  "mcpServers": {
    "hmos-verify-broker": {
      "command": "node",
      "args": [
        "/Users/albert/Documents/experience/real-device-testing/mcp/hmos-verify-broker/server.mjs"
      ],
      "env": {
        "HMOS_BROKER_STATE_DIR": "/Users/albert/.cache/hmos-verify-broker"
      }
    }
  }
}
```
