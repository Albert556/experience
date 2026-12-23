@AGENTS.md

## Claude Code 专项执行提示

- **短命验证子代理**：执行 L1/L2/L3 确定性测试、3 秒环境探针、增量账本核对或拼图采集时，优先委派给 `hmos-verifier` 子代理（默认轻量模型 `haiku` + `maxTurns: 45` 硬上限，不污染主上下文）。
- **低 Token 视觉走查**：使用 `visual_make_contact_sheet` 拼成 4～6 张单图后，再用 `Read` 一次审查，避免逐张读取原图。
- **安全护栏**：已挂载 `PreToolUse` 安全 Hook，自动拦截关闭 TLS 校验、向生产域名传 `debug_server` 以及裸像素坐标盲点循环。
