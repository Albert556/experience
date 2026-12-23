# `hmos-verify-broker` MCP Server

零外部 npm 依赖（基于 Node.js 24 原生模块 + Python 3 Pillow）的本地 Stdio MCP Server，用于为多 Agent Swarm 提供统一的**设备池队列租约、测试环境 3 秒健康探针、多角色测试账号互斥租约、低 Token 拼图审图器与增量验证账本**。

## 暴露的 9 个 MCP 工具

| 工具名 | 核心能力 | 解决的痛点 |
| :--- | :--- | :--- |
| `device_pool_list` | 自动发现 HarmonyOS 真机、本地模拟器与 Android 联调机及空闲状态 | 看清当前设备并发容量 |
| `device_lease_acquire` | 原子文件锁申请短时租约（默认 180s、上限 600s）；L3 自动优先选模拟器 | 解决单机独占冲突、释放物理真机 |
| `device_lease_release` | 立刻归还设备锁并回收过期锁 | 把设备利用率从 <10% 提到 >80% |
| `env_preflight_probe` | 3 秒并发检测测试服接口/索引/TLS 证书健康度，阻断生产域名 | 消灭已知后端异常导致的反复踩雷 |
| `account_lease_acquire` | 【可选】从本地凭证文件（`.json`/`.jsonl`/`.jsonl.gz`）原子租用互不冲突的多类型测试身份（`token`/`password`/`otp`/`cookie`/`guest`）；无账号或支持动态造号的项目可直接跳过 | 支撑静态账号池模式下的多 Agent 并发不串号 |
| `account_lease_release` | 批量归还租用的测试凭证组 | 保证静态测试凭证可持续周转 |
| `visual_make_contact_sheet` | 将 2～9 张截图缩放到 420px 宽并拼接为带标签单图（可选顶部脱敏） | 视觉走查 Token 直降 75%～85% |
| `verify_ledger_record` | 记录模块在 L1/L2/L3/L4 的验证结果与 Commit SHA | 沉淀可追溯验证事实 |
| `verify_ledger_query` | 根据 `git diff` 判定哪些模块直接复用结论、哪些必须增量重测 | 终结里程碑全量重复手工回归 |

## 运行测试

```bash
node --test ./server.test.mjs
```

## 适用边界与多 Agent 接入方式

- **何时需要**：多 Agent 并行开发（含 Antigravity / Claude Code / Codex / Grok Build 跨工具协同）、高频视觉走查或多模块增量回归时，建议启用本 MCP；单人轻量项目可通过 `--no-mcp` 跳过，仅使用规则与 Skill。
- **本机全局一键接入（跨 Agent 共享同一把设备/凭证锁）**：运行 `node ../../scripts/install-agent.mjs --agents antigravity,claude,codex,grok`，所有 Agent 自动共享 `HMOS_BROKER_STATE_DIR=~/.cache/hmos-verify-broker`。
- **项目级注入**：运行 `node ../../scripts/bootstrap-project.mjs --target <项目根目录> --agents antigravity,claude,codex,grok`。
