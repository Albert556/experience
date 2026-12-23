---
name: hmos-visual-audit
description: >-
  Conducts HarmonyOS ArkUI visual, dark/light theme, edge-to-edge safe-area, keyboard
  avoidance, and multi-breakpoint layout audits at minimal token cost. Prefers local
  HarmonyOS emulators and stitches 4-6 screenshots into a single labeled, redacted
  Contact Sheet grid image before inspection instead of reading dozens of high-res images.
  Use this skill when visually inspecting UI pages, layout alignment, responsive breakpoints,
  or dark/light theming on HarmonyOS.
---

# HarmonyOS UI 视觉与多断点走查（低 Token 拼图模式）

以“模拟器优先分流 + 批量抓图 + 拼图 Contact Sheet 分级审图”替代几十张高分辨率单图刷屏，将视觉走查 Token 消耗降低 75%～85%。

## 核心原则

1. **只审定型 UI**：临时占位骨架界面不做视觉走查；仅对正式设计稿落地、主题改版或排版缺陷修复执行本流程。
2. **模拟器优先**：常规排版、深浅色、空态/错态、折叠屏/宽窗断点优先在本地 HarmonyOS 模拟器（`L3_UI_EMU`）采集；物理真机仅抽检挖孔/圆角避让、真实模糊阴影与相机/视频覆盖层。
3. **拼图批审 + 分级分辨率**：每批采集 4～6 张截图，合成 1 张带编号标签的网格图后用 `low` / `medium` 一次性审查；仅局部像素疑难才单张切 `high` 放大。

## 标准步骤

### 1. 规划采集批次（4～6 张/批）
按页面簇规划需要覆盖的状态（如：浅色态 / 深色态 / 空态 / 错误态 / 软键盘弹起态 / 宽屏断点态），准备好对应的 `DebugTestHarness` DeepLink 路由列表。

### 2. 短时租用设备批量抓图（采集期 0 视觉 Token）
1. 申请设备租约（启用 MCP 时调 `device_lease_acquire(capability="L3_UI_EMU", ttlSeconds=180)`，真机专项选 `L4_HMOS_PHYSICAL`）。
2. 用一条确定性脚本连续完成整批截屏并保存到主机 `/tmp/hmos_visual_audit_<batch>/`：
   - DeepLink 直达目标页 → 轮询 `VERIFY_STATE` 渲染完成 → `devecocli ui screenshot --device <serial> --path /tmp/hmos_visual_audit_<batch>/01_light.png`
   - 切换深色：`devecocli device viewmode dark --device <serial>` → 截 `02_dark.png` → 测后恢复 `viewmode light`
   - 依此类推完成本批 4～6 张截图。
3. **立刻释放设备租约**（`device_lease_release`）。

### 3. 合成脱敏拼图（Contact Sheet）
- 已挂载 MCP 时：调用 `visual_make_contact_sheet`，传入本批截图路径、中文/英文短标签及可选 `redactTopStatusBarPx`（遮盖状态栏敏感信息），输出单张 `/tmp/hmos_visual_audit_<batch>/sheet_01.png`。
- 零 MCP 模式时：用本机 Python Pillow 脚本将 4～6 张图等比缩放到 420px 宽并拼接为带标题的 2×2 或 3×2 网格 PNG。

### 4. 分级审图与核对清单
使用当前 Agent 的多模态图片读取工具审查拼图（若工具支持分辨率控制，如 Antigravity 的 `read_file` 配 `ImageOptions: { MediaResolution: "medium" }` 或 `"low"`，优先用中等/低分辨率；Claude Code 用 `Read` 读取单张拼图；Codex / Grok Build 直接载入单张拼图），一次核查：
- 沉浸式状态栏融合与前景色对比度、底部导航条穿透与可点击热区防遮挡。
- 深浅色双模式语义色板一致，无硬编码白底/黑字断层。
- 软键盘弹出时输入区与主操作条可见，无大块异常留白或裁切。
- 长文本换行/滚动合理、图片宽高比无拉伸、按钮文案无溢出截断。
- **仅对拼图中发现疑似细微对齐问题的单张原图**，再单独以高分辨率（如 `MediaResolution: "high"`）复核。

### 5. 批量修复与复验
汇总本批所有视觉问题一次改完 → 优先用 `devecocli run --apply`（或样式热重载 `--hotreload-apply`）热更 → 仅重抓受改动页面重新拼图复验 → 记录账本并清理 `/tmp/hmos_visual_audit_*`。
