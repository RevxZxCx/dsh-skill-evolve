---
id: S-20261205-ui-compact-ux-v2
date: 2026-12-05
type: status
status: pending_live_verify
title: ui-evolve 二期实机打磨落地：统一顶部切换操作条、全宽渐隐、卡片悬停、单复制菜单与三档吸附
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 全绿（见最新运行输出）；mutate-language-and-files 218/218、mutate-checklist-panel 141/141、mutate-persistence 74/74、mutate-speed 69/69、mutate-bundle 4/4、mutate-panel 14/14
pending_verify: 桌面 Electron 安全上下文点击产出文件单复制按钮确认绝对/相对路径下拉菜单（非 HTTPS 局域网配对源无 navigator.clipboard）
---

# 2026-12-05 · `ui-evolve` 二期实机打磨与三档宽度吸附

## 交付内容

1. **快捷去筛选与 `.dsse-top-actions` 合并**（[`packages/ui-evolve/lib/client.js`](file:///f:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve/lib/client.js)）：
   - 移除 `QUICK_FILTERS`（`全部 / 当前工作区 / 当前会话`）与 `.dsse-qa-head` / `.dsse-qa-filter`；`quickLoad` 统一使用 `filter=all`。
   - `.dsse-top-switch` 右侧新增 `.dsse-top-actions`：切至「快捷」时显示计数（`filled/20`）、编辑按钮（`.dsse-qa-edit`）与折叠开关（`.dsse-qa-expand`）；切至「总结」时隐藏计数与编辑，仅在内容可折叠（`showTurn && turnExpandable`）时显示 `.dsse-recap-expand`，移除 `Recap` 底部重复 `.dsse-expand`。
   - 将 `quickExpanded`、`quickEditing`、`quickRows` 提升至 `Cards`，使用 `rowCount` ref 与 `if (topCard !== "quick") setQuickRows(1)` 防止切换会话时的 `useEffect` 覆盖 `useLayoutEffect` 测量行数。
2. **全卡片展开/收起与隐藏→显示入场动效**：
   - `.dsse-card` 使用 `dsse-card-enter`（`backwards` 填充模式，避免阻塞 `:hover` 过渡）；`.dsse-pill-wrap`、` .dsse-files`、`.dsse-qa-grid` 使用平滑 `max-height` 过渡；`earlier`/`gone` 分组与 `.dsse-qa-agent-grid` 使用 `dsse-expand-reveal` 动画。
   - `Clip` 使用 WAAPI `node.animate` 平滑过渡，并在读取 `scrollHeight` / `clientHeight` 前先调用 `animRef.current?.cancel?.()` 避免读到中途帧高度；同步补全 `@media (prefers-reduced-motion: reduce)` 禁用。
3. **技能与产出底部渐隐铺满宽度（`flush` 模式）**：
   - 为「技能与 MCP」与「产出文件」`Card` 启用 `flush: true`（`data-flush="true"`），移除 `.dsse-card-body` 外围 `padding` 并下沉至 `.dsse-pill-wrap` 与 `.dsse-files`，折叠渐隐渐变左右紧贴卡片边缘（2px 边线内全宽 `318px/320px`），消除“白条”割裂感。
4. **恢复技能与产出卡片悬停态**：
   - 调整 `.dsse-monitor-body .dsse-card:hover` 规则顺位以恢复浅色描边、投影、`-1px` 上浮与 `240px` 暖阳聚光灯效果。
5. **产出文件单复制按钮 + 路径下拉菜单**：
   - 恢复单 `.dsse-row-copy` 按钮与内嵌 `.dsse-row-menu`（「绝对路径」/「相对路径」），支持 `scrollIntoView({ block: 'nearest' })`、外部点击 / `Escape` 收起与火花动效。
6. **监视列三档宽度阶段吸附**（[`packages/ui-evolve/lib/gutter.js`](file:///f:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve/lib/gutter.js) + `npm run sync`）：
   - 导出并内联 `MONITOR_WIDTH_TIERS = Object.freeze([220, 340, 460])` 与 `snapMonitorWidth(asked)`；`.dsse-monitor-grip` 拖拽实时/松手按最近档位吸附，并公开 `data-dragging` 与 `data-tier` 配合平滑列宽过渡。

## 实机核验结果（2026-12-05）

- 已重启 `F:\DSH\DeepSeek Harness.exe`（端口 `19387` 监听），经 `POST /api/pair/issue` 获取配对链接并在 Remote Web UI（`http://192.168.0.100:19387`）完成核验：
  - Item 1 顶部切换条（0 个 `.dsse-qa-filter`、`4/20`+编辑+展开/总结仅 `.dsse-recap-expand`）实测通过；
  - Item 2 `.dsse-files`（`198px -> 310px`）与 `.dsse-qa-expand` 动效实测通过；
  - Item 3 浅/深主题全宽渐隐无内缩白条实测通过；
  - Item 4 技能与产出卡片 `:hover` `yDelta: -1` 上浮与聚光灯实测通过；
  - Item 6 拖拽监视条严格吸附至 `220px` / `340px` / `387px`（侧栏展开夹限）/ `460px`（侧栏收起）实测通过；
  - Item 5 在 `http://192.168.0.100:19387` 非 HTTPS 源下因浏览器不提供 `navigator.clipboard` 而隐藏操作按钮（`data-actions="false"`），逻辑由 `client.test.mjs` 与 14 个菜单变异点覆盖；开启 Remote Web UI 鉴权时回环 `npm run verify:live` 返回 `401 error.auth.required` 属预期鉴权拦截。
