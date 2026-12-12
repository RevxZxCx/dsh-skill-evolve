---
id: D-20261212-panel-layout-dynamic-height
date: 2026-12-12
type: decision
status: active
title: ui-evolve 顶栏窄列收敛与卡片优先级动态高度重构（删刷新+错误重试、方案 C Flex+data-density、核心三卡空态 29px 标题占位）
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 6909 passed / 0 failed；gate:mutate 6 套 639/639 0 survived；TC-01..TC-10 10/10 PASS (v1.1)
---

# 2026-12-12 · `ui-evolve` 顶栏收敛与监控卡片动态自适应高度决策

## 决策内容

按 [`docs/46-ui-evolve-顶栏收敛与卡片动态高度重构方案.md`](../../46-ui-evolve-顶栏收敛与卡片动态高度重构方案.md) 纯前端落地四项改进（零后端/零 `/panel` 载荷/零 `gutter.js` 改动）：

1. **修复「沉淀为技能」提示遮挡与窄列裁剪**：
   - `.dsse-col-top .dsse-top-row` 抬升至 `z-index: 3`（高于同级 `.dsse-top-switch` 的 `z-index: 2`），`.dsse-propose-wrap` 改为 `position: static` 让 `.dsse-propose-note` 锚定整条顶栏行，避免被切换栏压住或被 220px `overflow-x: hidden` 裁切。
2. **彻底删除顶栏 `.dsse-refresh` 按钮 + 错误横幅「重试」兜底 + 220px 窄列隐藏次要图标**：
   - 按 D-254 删除纪律清零生效代码、单测、变异脚本与活手册中的顶栏刷新按钮（保留 Git 卡自带 `.dsse-git-refresh`）；
   - 在面板错误横幅内新增 `.dsse-error-retry` 轻量重试按钮（正常无错态零占位）；
   - 220px 窄列隐藏 `.dsse-propose-wrap` 与 `.dsse-settings-open`，确保 220/300/460 三档（含 999 三位角标与 13px 字号压力）顶栏溢出恒为 `0px`。
3. **顶栏下方 `.dsse-cards-region` 方案 C 动态高度（Flex 优先级 + 数据驱动 `data-density`，零 `ResizeObserver`）**：
   - 核心三卡按优先级顺排：**代理与任务 → 产出文件 → 技能与 MCP**，由纯数据 `CORE_CARDS` + `activityDensity`/`filesDensity`/`skillsDensity`/`cardWeights`/`cardStyle`（通过 `module.exports.panelLayout` 导出）计算内联 `--dsse-grow` / `--dsse-floor` / `--dsse-cap`；
   - 运行中活动卡升为 `live`（`grow: 3, cap: none`），结束后自动降为 `settled`（`grow: 1, cap: 176px`）让位；本轮有新增文件时文件卡升为 `live`（`grow: 2, cap: 310px`）；手动展开临时放开 cap；
   - `.dsse-rail[data-enter="true"] > .dsse-cards-region { animation: none }`，入场动效直接施加在子 `.dsse-card` 上，确保 `.dsse-act-popover` 及所有 `position: fixed` 浮层祖先链恒零 `transform`/`filter`/`container-type`。
4. **核心三卡 `hideWhenEmpty: false` 空态单行标题占位**：
   - 无数据时渲染约 `29±2px` 纯单行标题占位（`cap: none`、`flex: 0 0 auto`、无正文、无底部分割线），「技能与 MCP」卡头「归档」按钮常驻且未点击前保持 `0` 次 `GET /skills`；`config.showActivityCard === false` 时活动卡依然卸载且零 `/activity` 请求。
