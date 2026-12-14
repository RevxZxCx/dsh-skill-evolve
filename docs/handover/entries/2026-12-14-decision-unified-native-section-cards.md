---
id: D-20261214-unified-native-section-cards
date: 2026-12-14
type: decision
status: active
title: 彻底移除内层嵌套卡片并将全部宿主原生分栏（含第三方卡）统一为一体化聚光灯卡片流（docs/47 第四轮）
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 58 套件 5089 passed / 0 failed；gate:mutate 245 killed / 0 survived；纯干净冷启动五路由 200 + 6/6 真机 DPI=2 截图终审通过
---

# 2026-12-14 · 去嵌套卡片与全分栏一体化原生聚光灯卡片流决策（`docs/47` 第四轮）

## 决策内容

针对第三轮把 `.dsse-card.dsse-spot` 嵌套在插件 `<div class="body">` 内导致的“标题栏在框外、内容套小框、第三方卡片样式割裂”问题，确立以下终态视觉容器规范：

1. **零内层嵌套卡片**：我方 5 个分栏组件（`WorkbenchSection`、`SubagentsSection`、`BackgroundJobsSection`、`FilesSection`、`SkillsSection`）内部彻底移除 `.dsse-card` / `.dsse-spot` 边框盒子与组件级 `onPointerMove`，运行态 `[data-session-panel-section] .dsse-card` 恒为 **0**；`.dsse-wb-surface` 转为无边框透明容器。
2. **宿主外层轨道按停靠/浮层双态分工**：
   - 宽停靠态 `[data-session-panel="docked"]` 为透明纵向独立卡片轨道（`display: flex; flex-direction: column; gap: 8px; background: transparent; box-shadow: none`）；
   - 窄浮层态 `[data-session-panel="overlay"]`（280px）保留半透明磨砂底板（`color-mix(in srgb, var(--dsw-alias-bg-layer-2) 94%, transparent)` + `backdrop-filter: blur(12px)`），防止浮层间隙透出聊天正文。
3. **全部原生分栏（含第三方卡片）直接升格为一体化聚光灯卡片**：
   - 直接修饰 `[data-session-panel] > [data-session-panel-section]`（覆盖我方 5 卡 + 全部第三方卡 `change-requests` / `dsh-context` / `claude-style-*`），**绝不写 `display`**（完整保留宿主 `:has()` 空分栏自动隐藏）；
   - 统一 11px 圆角、发丝边框、环境阴影、悬停品牌混色 + `-1px` 上浮、覆盖标题栏与正文整卡的 240px 径向聚光灯 `::before`、统一卡头/卡体与折叠态圆角收敛、拖拽目标 `[data-drop-target]` `overflow: visible` 保护宿主 `::after` 蓝线、以及 `:has(.dsse-git-layer){overflow:visible;transform:none;transition:none}` 0ms 包含块瞬时释放守卫；
   - 第三方上下文分栏继续保持 `max-height: 180px; overflow-y: auto` 细滚动条封顶。
4. **单一委托式全卡聚光灯 `attachPanelSpotlight(doc)`**：
   - 在 `apply(ctx)` 挂入单一 `{ passive: true }` 文档级 `pointermove` 委托监听（经 `ctx.effect` 自动释放），命中 `[data-session-panel] > [data-session-panel-section]` 时将 `--dsse-mx` / `--dsse-my` 写入原生 `<section>`，在 `html[data-dsse-reduced-motion="true"]` 下直接短路，并与 `@media (prefers-reduced-motion: reduce)` 双层协同停动画。
