---
id: R-20261205-ui-compact-ux-v2
date: 2026-12-05
type: review
status: closed
title: ui-evolve 二期打磨独立审查：3 单元首轮 2 P1 + 5 P2 + 1 P3，全修后增量收敛至 0 P0/P1/P2
packages: [ui-evolve, test, scripts]
baseline: gate:fast 全绿；mutate-language-and-files 218/218、mutate-checklist-panel 141/141、mutate-persistence 74/74、mutate-speed 69/69、mutate-bundle 4/4、mutate-panel 14/14
---

# 2026-12-05 · `ui-evolve` 二期实机打磨独立代码审查

按 [`docs/31-代码审查提示词模板.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/31-代码审查提示词模板.md) 与 `bounded-diff-code-review` 技能，排除既有的 `DEF-20261202-suggest-route` 未提交改动，将 Phase 2 变更拆分为 3 个独立单元并派发 3 个**一次性 `research` 子代理**独立审查，统一批修后派发第 4 个**一次性 delta 复审子代理**收敛。

## Round 1 · 3 单元独立审查（2 P1 + 5 P2 + 1 P3）

| 单元 | 范围 | 发现汇总 |
| --- | --- | --- |
| Unit A | `gutter.js` + `client.js` CSS（入场、渐隐、悬停、三档拖拽吸附） | **1 P1, 1 P2, 1 P3**：`.dsse-qa-count` 前注释出现早闭 `*/` 破坏 CSS 解析；`.dsse-files` 折叠高度与内边距增量未同步（7 行被裁切）；`.dsse-card` `animation-fill-mode: both` 锁死 `transform` 导致 `:hover` 上浮失效（P3 一并随手修复） |
| Unit B | `client.js` `QuickCard` / `Cards` 顶开关整合 / `Clip` WAAPI | **1 P1, 1 P2**：切换会话时 `Cards` `useEffect` 无条件执行 `setQuickRows(1)` 覆盖 `QuickCard` `useLayoutEffect` 测量结果；`Clip` 读取 `scrollHeight` / `clientHeight` 前未先取消在途 WAAPI 动画 |
| Unit C | `client.js` 单复制菜单 + `test/*` + `scripts/mutate-*` | **3 P2**：`mutate-language-and-files.mjs` 与 `client.test.mjs` 删除了 12 个菜单变异点及 `scrollIntoView({ block: 'nearest' })` 单测；`test/client.test.mjs` `deepRender` 达到 `i >= 24` 未收敛时静默返回而未抛错 |

## 统一修复（Round 1 全部 8 项全修）

1. **`client.js` CSS 注释、高度、填充与悬停**：修正 `.dsse-qa-count` 前注释 `*/`；将 `.dsse-files` 折叠高度同步为 `calc(7 * 26px + 16px)`（198px）；将 `.dsse-card` 入场动画改为 `animation:... backwards` 以释放常态 `transform`，恢复 `:hover` 1px 上浮。
2. **`client.js` `Cards` / `Clip`**：增加 `if (topCard !== "quick") setQuickRows(1)` 保护并在 `QuickCard` 使用 `rowCount` ref 稳定读取行数；`Clip` 在测量高度前先调用 `animRef.current?.cancel?.()`。
3. **测试与变异恢复**：补回 `scrollIntoView` 与下拉菜单全部 12 处变异锚点（`mutate-language-and-files.mjs` 总锚点数升至 `218`），令 `deepRender` 在 `i >= 24` 未收敛时显式抛出异常。

## Round 2 · Delta 收敛复审

派发第 4 个一次性 `research` 子代理对全部修复增量复审：8 项发现全部判定 `fixed`，无新增 P0/P1/P2，conclusion: **`findings: []`, `overall_correctness: "patch is correct"`**（confidence `0.98`）。
