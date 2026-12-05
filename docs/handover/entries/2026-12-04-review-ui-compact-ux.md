---
id: R-20261204-ui-compact-ux
date: 2026-12-04
type: review
status: closed
title: ui-evolve 紧凑交互与动效重构独立审查：4 单元首轮 2 P1 + 8 P2 + 2 P3，修复后增量收敛至 0 P0/P1/P2
packages: [ui-evolve, test, scripts, docs]
baseline: client 1189/0、mutations 55/0、docs 74/0、tokens 7/0、mutate-language-and-files 205/205、mutate-checklist-panel 141/141
---

# 2026-12-04 · `ui-evolve` 紧凑交互与动效重构独立代码审查

按 [`docs/31-代码审查提示词模板.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/31-代码审查提示词模板.md) 与 `bounded-diff-code-review` 技能，排除无关 `DEF-20261202-suggest-route` 改动后，将本次变更拆分为 4 个独立单元并派发 4 个**一次性 `research` 子代理**独立审查，随后统一批处理修复全部 P1/P2 并派发第 5 个**一次性 delta 复审子代理**收敛。

## Round 1 · 4 单元独立审查（2 P1 + 8 P2 + 2 P3）

| 单元 | 范围 | 发现汇总 |
| --- | --- | --- |
| Unit A | `client.js` 常量/动效辅助（125–225）+ CSS（700–1455） | **1 P1, 1 P2**：`client.js:888` `.dsse-spark` 挂载在 `document.body` 上使用无回退的 `var(--dsse-ease-out)` 导致动效被丢弃；`client.js:1447` `prefers-reduced-motion` 未覆盖伪元素（尤其 `.dsse-speed[data-live="true"]::before`）、`.dsse-layer`、`.dsse-toggle` 与 `.dsse-spark` |
| Unit B | `client.js` `QuickCard` / `SpeedBadge` / `Card` / `Cards` 顶卡状态 / `SuggestChips` | **1 P1, 2 P2**：`client.js:4997` 并发保存非 `topCard` 设置推进 `configRequest.current` 后会跳过 `pendingTopCard` 回滚；`client.js:5439` 往返快切时旧 `data?.topCard` 提前清空 `pendingTopCard`；`client.js:4752` 切会话首帧 `entered` 误用旧会话 `state.data` |
| Unit C | `client.js` 技能胶囊/产出文件/设置开关 + `mutate-checklist-panel.mjs` / `mutate-suggest.mjs` | **2 P2**：`scripts/mutate-checklist-panel.mjs:769` 仅删 `.dsse-expand-action` 的 `cursor:pointer` 被 `.dsse-head-toggle` 掩盖；`:778` 仍变异已无匹配元素的 `.dsse-card[data-open="true"] .dsse-expand` |
| Unit D | `test/client.test.mjs` + `scripts/mutate-language-and-files.mjs` + `docs/34` | **3 P2, 2 P3**：`test/client.test.mjs:9918` 回退测试未校验乐观中间态 `'1'` 与成功路径；`:9971` `prefers-reduced-motion` 正则过弱；`docs/34` 常量/计时与已落地范围（如 `310px`、`SKILLS_FOLD_COUNT=6`、`2500ms`、`520ms`）漂移；2 条 P3 记下不修 |

## 统一修复（P1 + P2 全修，P3 只记不修）

1. **`client.js:842-960`（Unit A P1）**：为 `.dsse-spark` 及 CSS Part 2 所有 `var(--dsse-ease-*)` 添加显式 fallback（`.dsse-spark` 使用 `var(--dsse-ease-out,cubic-bezier(0.22,1,0.36,1))`）。
2. **`client.js:1446-1450`（Unit A P2）**：扩展 `@media (prefers-reduced-motion: reduce)` 至容器本身与 `*::before` / `*::after`、`.dsse-toggle`、`.dsse-spark`，并显式声明 `.dsse-spark,.dsse-ripple{display:none !important}` 与 `.dsse-top-row .dsse-speed[data-live="true"]::before{animation:none !important}`。
3. **`client.js:4512, 4979-5015, 5449-5455`（Unit B P1 + P2）**：新增独立 `topCardRequest` 计数器与 `{ value, req, settled }` 结构化状态，解决并发非 `topCard` 保存抑制回滚与快切往返提前清零问题。
4. **`client.js:4673, 4754-4767`（Unit B P2）**：`setState({ status: "ready", data, sessionId: target })` 携带来源会话并在 `entered` effect 校验 `state.sessionId === activeSid`。
5. **`scripts/mutate-checklist-panel.mjs:205-212, 767-785`（Unit C P2）**：改为变异 `.dsse-head-toggle` `cursor:pointer`、`.dsse-recap[data-expanded="true"] .dsse-expand` 可见性规则及 `try` 分支 `configRequest` 守卫。
6. **`test/client.test.mjs:6095, 7521, 9902-10018` & `docs/34`（Unit D P2）**：改用 deferred Promise 校验乐观 `'1'` → 并发保存失败回滚 `'0'` → 成功持久化 `'1'`；加强 `prefers-reduced-motion` 属性体与 `.dsse-spark` 回退断言；同步 `docs/34` 实装参数与状态。

## P3（只记不修）

1. **`test/client.test.mjs:9874`** — `.dsse-pill[data-own]` 断言仅验证了 `pills[0]['data-own'] === 'true'`，未显式断言非首方/MCP 胶囊为 `'false'`。
2. **`test/client.test.mjs:9891`** — `spinTimer` 与 `2500ms armTimer` 触发回调后未再做 `deepRender` 验证 `data-spinning`/`data-confirm` 复位为 `'false'`（当前仅检查定时器调度与 `unmount` 清理）。

## Round 2 · Delta 收敛复审

派发第 5 个一次性 `research` 子代理逐条核验上述 7 项修复的 delta 改动：**全部 7 项 `fixed`，无新增 P0/P1/P2， verdict: `patch is correct`**。
