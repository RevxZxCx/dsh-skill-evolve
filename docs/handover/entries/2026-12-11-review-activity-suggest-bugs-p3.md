---
id: R-20261211-activity-suggest-bugs-p3
date: 2026-12-11
type: review
status: closed
title: 活动卡 Markdown/0s 耗时、建议胶囊 hover 与 7 项 P3 独立审查：8 单元全正确（0 P0/P1/P2，1 条 P3 只记）
packages: [ui-evolve, test, scripts]
baseline: gate:fast 6486 passed / 0 failed；gate:mutate --changed 9 套 0 survived
---

# 2026-12-11 · 活动卡与建议胶囊三缺陷 + 7 项 P3 独立 Codex 审查记录

- **审查方式**：`bounded-diff-code-review` + **8 个全新一次性** `claude`（`auto/deepseek-v4.1-flash[1m]`）独立实例（Orca Run `run_149e2875fb7b`，并发 ≤ 3 滚动补位，严禁复用），逐字节拼接 `docs/31` Codex rubric 原文（sha256 `ec60e7f3…190f219f`），每单元 42–187 行、≤ 3 文件、附 1 句正向契约与已知故意设计。
- **总计**：**8/8 单元全部 `VERDICT: patch is correct`** —— **0 P0 / 0 P1 / 0 P2 / 1 P3（只记不修）**，单轮收敛，无需复核轮。

## 逐单元结论

| 单元 | 范围 | 行数 | 结论 |
| --- | --- | --- | --- |
| U1 | `activity.js`、`test/activity.test.mjs` | 118 | `FINDINGS: none` / `VERDICT: patch is correct` |
| U2 | `scripts/mutate-activity.mjs`、`test/mutations.test.mjs` | 72 | `FINDINGS: none` / `VERDICT: patch is correct` |
| U3 | `client.js`（Markdown 渲染）、`test/client.test.mjs` | 187 | `FINDINGS: none` / `VERDICT: patch is correct` |
| U4 | `client.js`（`activityFinishedDuration` / 0s 隐藏）、`test/client.test.mjs` | 144 | `FINDINGS: none` / `VERDICT: patch is correct` |
| U5 | `client.js`（建议胶囊 hover + P3-F1/F2/F3）、`test/client.test.mjs` | 102 | **1 条 P3（只记不修）** / `VERDICT: patch is correct` |
| U6 | `git-overview.js`、`test/git-overview.test.mjs` | 42 | `FINDINGS: none` / `VERDICT: patch is correct` |
| U7 | `api.js`、`test/api.test.mjs` | 42 | `FINDINGS: none` / `VERDICT: patch is correct` |
| U8 | `git-actions.js`、`test/git-actions.test.mjs`、`test/client.test.mjs` | 62 | `FINDINGS: none` / `VERDICT: patch is correct` |

## P3（只记不修）

1. `[P3] test/client.test.mjs:12456` — `gitSpinTimer` 卸载清理用例中「the pulse is armed by the click」因组件首次挂载时已存在同为 520 ms 的 `enterTimer`，导致删掉 `client.js:9883` 的 `setTimeout` 时断言仍可绿；后续触碰 `test/client.test.mjs` 时可在点击前记录 `instance.timers.length` 并断言新增一条 520 ms 定时器。
