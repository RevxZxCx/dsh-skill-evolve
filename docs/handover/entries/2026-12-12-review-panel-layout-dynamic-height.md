---
id: R-20261212-panel-layout-dynamic-height
date: 2026-12-12
type: review
status: closed
title: docs/46 顶栏收敛与卡片动态高度独立一次性 Codex 审查（U1–U3 + delta D1）：0 P0/P1、3 P2 全修复收敛
packages: [ui-evolve, scripts, test]
baseline: gate:fast 6909 passed / 0 failed；gate:mutate 6 套 639/639 0 survived
---

# 2026-12-12 · `docs/46` 独立 Codex 审查记录

- **审查机制**：严格遵循 `bounded-diff-code-review` 与 `docs/31` Codex rubric 原文（sha256 `ec60e7f3…190f219f`），3 个逻辑单元（U1 `client.js` / U2 `test/client.test.mjs` / U3 3 个变异脚本与 `test/mutations.test.mjs`）+ 1 轮 delta-only 复核（D1），全部采用**全新一次性** `claude`（`auto/deepseek-v4.1-flash[1m]`）实例，严禁复用与自审。
- **收敛统计**：首轮 U3 0 findings 通过；U1 拦下 2 P2、U2 拦下 1 P2 + 1 P3；3 项 P2 全部一次性修复并补 2 条样式回归单测，随后 delta 复核 **D1 `VERDICT: patch is correct`（0 P0 / 0 P1 / 0 P2）**。

## 首轮已拦下并修复收敛的 P2 摘要

1. **U1 `[P2]` `packages/ui-evolve/lib/client.js:11308`**：空态「技能与 MCP」卡带 22px 归档按钮，`max-height: 29px` + `overflow: hidden` 会裁切按钮底边 → 将 `CORE_CARDS.*.empty.cap` 与 `cardWeights` 兜底改为 `'none'`，空态卡改 `flex: 0 0 auto; max-height: none` + 紧凑 27px 卡头与 20px 归档按钮（三卡齐平 ~30–31px，按钮 `fullyInsideCard=true`）。
2. **U1 `[P2]` `packages/ui-evolve/lib/client.js`（`.dsse-cards-region` 入场动画）**：`.dsse-rail[data-enter="true"]` 520ms 入场动画带 `transform` 会影响区内 `ActivityPopover` 的 `position: fixed` 定位 → 增加 `.dsse-rail[data-enter="true"] > .dsse-cards-region { animation: none }`，把 `dsse-card-enter`（含 45ms/90ms 错峰）移至 `.dsse-cards-region > .dsse-card`，使 `.dsse-act-popover` 祖先链零 `transform`。
3. **U2 `[P2]` `test/client.test.mjs:4808`**：recap 断言误用 `byClass(resting, 'dsse-card').find(...)` 致查找恒为 `undefined` 空转 → 改为 `firstByClass(resting, 'dsse-recap')` 并同步 3 条 `empty.cap === 'none'` 断言与 2 条 CSS 回归单测。

## P3（按规则只记不修）

1. `[P3] test/client.test.mjs:4318` — 4285–4291 块级注释仍沿用旧的「加载态不画卡」措辞，与 4318/4321–4322 新断言注释略有不一致，可后续整理测试注释时同步。
