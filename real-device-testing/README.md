# HarmonyOS App 开发与真机测试工程体系

一套面向**任意原生 HarmonyOS（ArkTS / ArkUI）应用开发全流程**、原生兼容 **Antigravity、Claude Code、OpenAI Codex、Grok Build** 及通用 Agent 的开发与真机测试工程解决方案——适用于从 0 到 1 搭建新 App、既有应用日常迭代与缺陷修复、多 Agent（Swarm / 跨工具协同）并行开发，以及跨平台应用向鸿蒙重构对齐等全部场景。

---

## 一、背景与第一性原理（为什么需要这套体系）

在多个中大型原生鸿蒙 App 的 Agent 自动化开发实践中，团队普遍遇到同一结构性瓶颈——**编码越来越快，真机测试却成为全局死锁**：

1. **慢**：一轮真机验收耗时往往达到开发时间的 **3 倍以上**，大量时间消耗在“全量编译安装 → 反复手工登录/切号 → 逐屏点击造数据 → 等待异步状态 → 锁屏中断”上。
2. **Token 消耗极高且存在大量重复测试**：Agent 常把大模型当成“单步点屏手指”（点一下 → 等 2 秒 → 拉布局树 → 截高分图 → 推理 20 秒 → 点下一下），单次验收会话滚到数百轮、上下文反复重放几十万 Token；当业务规格或服务端行为不够清晰时，Agent 更容易在真机上来回试错、跨里程碑反复手点回归。
3. **无法并发**：多模块编码可以通过多 Agent / 多 Worktree（甚至混用 Claude Code + Codex + Antigravity + Grok Build）并行推进，但真机测试被锁在单台物理手机屏幕上——一台手机同一时刻只能登录一个账号、停在一个页面、服务一个会话，形成典型的阿姆达尔定律串行瓶颈。

**回归第一性原理**：
> **验证的本质，是用最低的信息成本与时间延迟，消除关于“目标代码是否满足业务契约与平台约束”的不确定性。**

本体系的核心解法：**分层下沉验证载体（L1 → L2 → L3 → L4）、代码驱动替代 LLM 单步点屏、以可测试性设计换取测试速度、以 5 档身份策略兼容无假数据文档的新项目、以跨 Agent 共享短时租约队列打破单机独占。**

---

## 二、按需选配设计（Skill、Subagent、Hook 与 MCP 均非强制全家桶）

本体系遵循**单一事实来源（SSoT）+ 最小必要原则**，按项目规模与所用 Agent 灵活裁剪：

| 组件 | 定位 | 什么时候需要 | 什么时候可以不要 |
| :--- | :--- | :--- | :--- |
| **`AGENTS.md` + `docs/`** | 核心规则、主线流程、5 档身份自举策略与工程规约 | **所有鸿蒙项目必选**（所有 Agent 共用一份） | — |
| **2 个标准 Skill**（`skills/`） | `hmos-layered-verify`（分层验证执行）与 `hmos-visual-audit`（低 Token 拼图走查） | 希望 Agent 按固定 SOP 自动执行分层验证、熔断与拼图审图时启用 | 极小型 Demo 项目可仅用 `AGENTS.md` |
| **专用短命子代理 + 安全 Hook**（`agents/`、`hooks/`、`adapters/`） | 将“≤50 轮、轻量模型跑确定性测试、拦截 TLS 绕过/生产域名/像素盲点”固化为各 Agent 原生护栏 | 使用 Claude Code、Antigravity、Codex、Grok Build 高频迭代时强烈建议启用 | 极简场景可加 `--no-hooks` 跳过 |
| **1 个可选 MCP**（`hmos-verify-broker`） | 跨 Agent 共享设备池锁、可选通用测试凭证池（`token`/`password`/`otp`/`cookie`/`guest`）、3 秒环境探针、截图拼图器、增量验证账本 | **多 Agent 并行开发（含跨工具协同）、高频视觉走查、多模块增量回归**时强烈建议启用；无账号或动态造号项目可直接跳过凭证池工具 | 单人单会话、仅偶发真机测试的小项目，可用 `--no-mcp` 跳过 |
| **工程代码模板**（`templates/`） | 网络注入桥接、Debug 直达挂钩（支持 Token/本地状态种子）、`release` 字节剥离扫描、Hypium 模板 | 落地可测试底座与 L2/L3 自动化时直接按需取用 | 已有成熟等价基建的工程可仅对齐契约 |

---

## 三、目录结构（单一事实来源 + 多 Agent 原生插件根目录）

```text
real-device-testing/
├── README.md                                  # 本文件：背景、组件选配与快速接入指南
├── AGENTS.md                                  # 通用鸿蒙开发与验证规则（唯一规则源）
├── .claude-plugin/plugin.json                 # Claude Code 原生插件 manifest
├── .grok-plugin/plugin.json                   # Grok Build 原生插件 manifest
├── .mcp.json                                  # 便携式 MCP 配置（${CLAUDE_PLUGIN_ROOT}，零硬编码路径）
├── skills/                                    # 标准 Agent Skills（唯一技能源，供所有 Agent 共享）
│   ├── hmos-layered-verify/SKILL.md           # Skill 1: 分层验证执行（L1-L4 + 5 档身份自举 + 熔断）
│   └── hmos-visual-audit/SKILL.md             # Skill 2: UI 断点与深浅色拼图走查
├── agents/
│   └── hmos-verifier.md                       # Claude Code 专有短命验证子代理（haiku + maxTurns:45）
├── hooks/
│   ├── hooks.json                             # Claude Code / Grok Build PreToolUse Hook 配置
│   └── guard-verify-safety.mjs                # 跨 Agent 共享安全守卫脚本（Antigravity/Claude/Grok）
├── adapters/                                  # 各 Agent 轻量特化适配层（薄指针 + 专属子代理/插件）
│   ├── antigravity/                           # Antigravity plugin.json + flash 子代理
│   ├── claude/CLAUDE.md                       # 薄指针（@AGENTS.md + Claude 特化提示）
│   ├── codex/agents/hmos-verifier.toml        # Codex CLI 专用 TOML Subagent
│   ├── grok/agents/hmos-verifier.md           # Grok Build 专用子代理（hmos-verify-broker__ 命名空间）
│   ├── cursor/hmos-verify.mdc                 # Cursor 规则薄指针
│   └── gemini/GEMINI.md                       # Gemini CLI 规则薄指针
├── docs/                                      # 通用方法论与操作手册（含 multi-agent-integration.md）
├── mcp/hmos-verify-broker/                    # 零外部依赖（Node 原生）MCP Server 与测试
├── templates/                                 # 通用 ArkTS / Node 工程代码模板
└── scripts/
    ├── install-agent.mjs                      # 一键接入本机全局多 Agent（自动共享设备锁）
    ├── bootstrap-project.mjs                  # 一键安全注入任意鸿蒙项目（多 Agent 适配）
    ├── lib/config-merge.mjs                   # JSON/TOML 幂等无损合并与软链工具库
    └── multi-agent.test.mjs                   # 跨 Agent Hook / 全局安装 / 项目注入单元测试
```

---

## 四、快速接入（支持全局多 Agent 与项目级两种模式）

> 下面命令中的 `<KIT_ROOT>` 指本目录绝对路径（例如 `~/Documents/experience/real-device-testing`）。完整多 Agent 对比与特性优化说明见 [docs/multi-agent-integration.md](./docs/multi-agent-integration.md)。

### 方式 A：本机全局一键接入多 Agent（推荐：Antigravity / Claude Code / Codex / Grok Build 共用同一把设备锁）

先预检（不修改任何本机配置）：

```bash
node <KIT_ROOT>/scripts/install-agent.mjs --agents auto --dry-run
```

确认无误后执行全局接入（也可显式指定 `--agents antigravity,claude,codex,grok` 或 `--agents all`）：

```bash
node <KIT_ROOT>/scripts/install-agent.mjs --agents antigravity,claude,codex,grok
```

如需无损卸载本工具写入的软链与配置块：

```bash
node <KIT_ROOT>/scripts/install-agent.mjs --agents all --uninstall
```

### 方式 B：Claude Code 原生插件直装（含 PreToolUse Hook + Haiku Subagent + MCP）

```bash
claude --plugin-dir <KIT_ROOT>
```

（或通过仓库根目录 `.claude-plugin/marketplace.json` 在 Claude Code 中执行 `/plugin marketplace add Albert556/experience` 后安装 `hmos-verify-kit`。）

### 方式 C：项目级安全注入任意鸿蒙项目（团队成员 Clone 即用）

先预检（不写入任何文件）：

```bash
node <KIT_ROOT>/scripts/bootstrap-project.mjs \
  --target /path/to/your_hmos_project \
  --agents antigravity,claude,codex,grok \
  --app-name "YourApp" \
  --dry-run
```

确认无误后执行注入（已有同名文件绝不覆盖，自动生成 `.kit-template`；`.mcp.json` / `.codex/config.toml` / `.grok/config.toml` 自动无损合并）：

```bash
node <KIT_ROOT>/scripts/bootstrap-project.mjs \
  --target /path/to/your_hmos_project \
  --agents antigravity,claude,codex,grok \
  --app-name "YourApp"
```

单人轻量项目不需要 MCP 时追加 `--no-mcp` 即可。

---

## 五、运行全套自动化测试

```bash
node --test <KIT_ROOT>/mcp/hmos-verify-broker/server.test.mjs <KIT_ROOT>/scripts/multi-agent.test.mjs
```
