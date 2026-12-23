# 多 Agent 统一接入与特性优化手册

本体系采用 **“单一事实来源（SSoT）+ 薄适配层 + 各 Agent 特性深度优化”** 架构：同一套规范、Skills、安全 Hook 与 MCP 调度服务可同时接入 **Antigravity、Claude Code、OpenAI Codex、Grok Build** 及通用 Agent（Cursor / Gemini CLI 等），且**所有 Agent 共用同一个 `HMOS_BROKER_STATE_DIR`**，支持跨 Agent 并发协同开发——例如用 Claude Code 改模块 A、Codex 改模块 B、Antigravity 审 UI 视觉，三方自动共享同一把真机/模拟器原子锁与测试凭证锁，互不抢机、互不串数据。

---

## 一、全 Agent 兼容矩阵与专属优化

| Agent | 推荐接入形态 | 规则 / Skill / MCP 发现路径 | 针对该 Agent 的专属优化 |
| :--- | :--- | :--- | :--- |
| **Antigravity** | 原生 Plugin（`~/.gemini/config/plugins/hmos-verify-kit/` 或项目 `.agents/plugins/hmos-verify-kit/`） | 规则：`AGENTS.md`<br>Skills：`skills/` / `.agents/skills/`<br>MCP：`mcp_config.json`<br>Hook：插件根 `hooks.json` | 1. 读图使用 `read_file` 配 `ImageOptions: { MediaResolution: "medium"/"low" }`；<br>2. 专属子代理 `agents/hmos-verifier.md`（`subagent: true`，建议 `Model="flash"`）；<br>3. `plugin.json` 内置 3 条 `suggestedPrompts` 与 `PreToolUse (run_command)` 安全 Hook；<br>4. 绝不手改 `~/.gemini/config/config.json`。 |
| **Claude Code** | 原生 Plugin（`--plugin-dir` 或 GitHub Marketplace）+ 薄 `CLAUDE.md` 指针 | 规则：`CLAUDE.md`（仅 `@AGENTS.md` + 专属提示，0 漂移）<br>Skills：插件 `skills/` 或 `.claude/skills/`<br>MCP：`.mcp.json`（`${CLAUDE_PLUGIN_ROOT}` 便携路径）或 `~/.claude.json` | 1. **短命轻量 Subagent**（`agents/hmos-verifier.md`）：显式锁定 `model: haiku`、`maxTurns: 45`、只读+Bash 工具集（无 `Edit`/`Write`），把“≤50 轮 + 轻量模型 + 验证不篡改业务码”做成硬上限；<br>2. **`PreToolUse (Bash)` 安全 Hook**：自动阻断 TLS 绕过、生产域名 `debug_server` 与像素盲点循环；<br>3. 仓库根目录内置 `.claude-plugin/marketplace.json`，支持 `/plugin marketplace add` 跨机分发。 |
| **OpenAI Codex** | 标准 `AGENTS.md` + `.agents/skills/` + TOML MCP + TOML Subagent | 规则：`AGENTS.md`（原生读取）<br>Skills：`.agents/skills/`（原生读取，`$hmos-layered-verify` 触发）<br>MCP：`~/.codex/config.toml` / `.codex/config.toml` 的 `[mcp_servers.hmos-verify-broker]` | 1. 零重复文件：原生直读 `AGENTS.md` 与 `~/.agents/skills/`；<br>2. **专用 TOML Subagent**（`agents/hmos-verifier.toml`）；<br>3. TOML 托管块带 `startup_timeout_sec = 15` / `tool_timeout_sec = 300`，匹配短租设备节奏，并采用 `# >>> BEGIN/END` 标记实现幂等升级与无损卸载。 |
| **Grok Build** | 原生 Plugin（`.grok-plugin/plugin.json` / `~/.grok/plugins/`）+ TOML MCP + Subagent | 规则：`AGENTS.md`（原生读取）<br>Skills：`~/.grok/skills/` 与 `~/.agents/skills/`<br>MCP：`~/.grok/config.toml` / `.grok/config.toml` 的 `[mcp_servers.hmos-verify-broker]` | 1. 兼容 Root / `.grok-plugin` / `.claude-plugin` 三种插件规范，一份目录直接挂载；<br>2. 专属子代理 `hmos-verifier.md` 明确提示 `hmos-verify-broker__<tool>` 命名空间；<br>3. 与 Codex 共用同一套幂等 TOML MCP 托管块与共享设备锁。 |
| **Cursor / Gemini CLI** | 开放标准薄适配 | 规则：`.cursor/rules/hmos-verify.mdc`（`alwaysApply: true`）或 `GEMINI.md` 引用 `AGENTS.md`<br>MCP：`.cursor/mcp.json` / `~/.gemini/settings.json` | 自动安全合并 JSON `mcpServers`，保留用户原有全部配置，零覆盖风险。 |

---

## 二、两种一键接入方式（按需任选或组合）

### 方式 1：本机全局一键接入（推荐：一次安装，所有鸿蒙项目共用）

先预检（不修改任何文件）：

```bash
node <KIT_ROOT>/scripts/install-agent.mjs --agents auto --dry-run
```

按需为当前机器已安装的 Agent（或显式指定列表 `antigravity,claude,codex,grok` / `all`）执行全局接入：

```bash
node <KIT_ROOT>/scripts/install-agent.mjs --agents antigravity,claude,codex,grok
```

- 默认使用符号链接挂载 Skills，仓库更新后所有 Agent 自动同步（Windows 或需脱离源目录可加 `--copy`）。
- 支持 `--no-mcp`、`--no-hooks` 与无损 `--uninstall`（仅移除本工具的托管块与软链，保留原有所有个人配置）。

### 方式 2：Claude Code 原生插件 / Marketplace 直装

```bash
# 本地目录直接加载完整插件（含 Skills + Haiku Subagent + PreToolUse 安全 Hook + MCP）
claude --plugin-dir <KIT_ROOT>

# 或在任意机器通过 GitHub Marketplace 安装
# /plugin marketplace add Albert556/experience
# /plugin install hmos-verify-kit@experience-kit-marketplace
```

### 方式 3：项目级仓库注入（让团队成员 Clone 即用）

```bash
# 预检
node <KIT_ROOT>/scripts/bootstrap-project.mjs \
  --target /path/to/your_hmos_project \
  --agents antigravity,claude,codex,grok \
  --dry-run

# 执行注入（已有文件绝不覆盖，冲突生成 .kit-template；JSON/TOML MCP 配置自动无损合并）
node <KIT_ROOT>/scripts/bootstrap-project.mjs \
  --target /path/to/your_hmos_project \
  --agents antigravity,claude,codex,grok
```

---

## 三、跨 Agent 共享安全 Hook 守卫

[guard-verify-safety.mjs](../hooks/guard-verify-safety.mjs) 是一份零依赖 Node 脚本，自动适配 **Antigravity (`run_command` / camelCase JSON)** 与 **Claude Code / Grok Build (`Bash` / snake_case JSON + exit 2)**，精准拦截 3 类高频红线（对 `git` / `grep` / `cat` / `node --test` 等只读命令零误报）：

1. **`NO_TLS_BYPASS`**：拦截 `NODE_TLS_REJECT_UNAUTHORIZED=0`、`curl -k/--insecure`、`wget --no-check-certificate`，防止关闭校验掩盖测试环境证书问题。
2. **`NO_PROD_DEBUG_SERVER`**：拦截在 `hdc shell aa start` 中向非测试白名单公网域名传入 `--ps debug_server`。
3. **`NO_RAW_PIXEL_CLICK`**：拦截把 `uitest uiInput click <x> <y>` 当常规 UI 自动化使用（确需点击无锚点系统弹窗时，加前缀 `HMOS_ALLOW_RAW_CLICK=1` 即可显式放行）。
