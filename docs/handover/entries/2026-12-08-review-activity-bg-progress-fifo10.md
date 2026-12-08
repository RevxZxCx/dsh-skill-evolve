---
id: R-20261208-activity-bg-progress-fifo10
date: 2026-12-08
type: review
status: closed
title: docs/41 整行背景进度与 FIFO=10 独立审查：0 findings / PASS
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5876 passed / 0 failed；gate:mutate --changed 5 套件 0 survived
---

# 2026-12-08 · docs/41 活动卡整行背景进度 + FIFO=10 独立审查

- **审查方式**：一次性独立子代理（无本次上下文），按 `bounded-diff-code-review`（diff ≈150 行 / 10 文件，未超 200 行阈值，单子代理单轮），内联 Codex rubric 评分。
- **结论**：**FINDINGS none，VERDICT PASS**。0 P0 / 0 P1 / 0 P2 / 0 P3 代码问题。
- **逐条核实**：
  - 确定进度闸门严格为 `kind === 'job' && live && progress.mode === 'determinate'`（`client.js:5124`），L3 无分母任务、子代理、停止态历史均不渲染 `.dsse-act-bg`；
  - 填充被行 `overflow:hidden` 与 `.dsse-act-bg` 自身圆角/裁切双重约束，且 `z-index:0` 位于 `z-index:1` 的图标/正文之下，不会溢出 7px 圆角或盖住文字；
  - Hover / Pinned 规则是分层叠加而非互相覆盖；浮层 `.dsse-act-pop-bar-fill` 未被改动；
  - `MAX_SETTLED_FIFO=10` + `finishedAt` 倒序 + `slice(10)` 保留最新 10 条且永不淘汰 running/stopping；`hydrateOnce` 末尾同样走 `evictSettled`；
  - 子代理实测三套受影响单测全绿（activity 89/0、client 1388/0、tokens 7/0），并确认新断言在改动前的树上会失败（`data-determinate` 不存在、`.dsse-act-bg-fill` 为 0），`test/activity.test.mjs:617` 把常量钉死为 10，符号化循环无法在常量回退时蒙混通过。
- **P3（只记，本轮不修）**：`packages/ui-evolve/lib/api.js:1139` 注释仍写「shows the last six things」，与 FIFO=10 不符。该文件在本任务 `forbidden_files` 内，须在下一次触碰 `api.js` 的改动中顺手改成 ten。
- **变异策略说明**：按 `AGENTS.md` 红线 8，纯 CSS/配色/宽度不改变异锚点；`data-determinate` 这类渲染闸门由 `test/client.test.mjs` 与 `test/tokens.test.mjs` 守门，`mutate-activity.mjs` 只同步了 FIFO 文案。
