---
id: S-20261207-workflow-guards
date: 2026-12-07
type: status
status: done
title: 流程优化三项护栏落地（审查并发≤3、禁空转轮询、防死锁 .mutate.lock）并收尾推送
packages: [scripts, test, docs]
baseline: gate:fast 5540 passed / 0 failed；独立审查两轮 0 P0/P1/P2
---

# 2026-12-07 · 开发流程三项护栏

决策依据见 [`D-20261207-workflow-guards`](./2026-12-07-decision-workflow-guards.md)，独立审查见 [`R-20261207-workflow-guards`](./2026-12-07-review-workflow-guards.md)。

## 落地内容

| 优化 | 改动文件 |
| --- | --- |
| 并发审查子代理硬上限 ≤ 3/批 | `AGENTS.md` §3、`docs/27-开发与集成手册.md` §2 第 6 步、`bounded-diff-code-review/SKILL.md`（未改 rubric 原文） |
| 严禁主会话 `true`/`echo`/`sleep`/`tail`/`until` 空转轮询 | `AGENTS.md` §3、`docs/27-开发与集成手册.md` §2 第 4/6 步 |
| 防死锁 `.mutate.lock` + 解锁脚本 + 测试拦截 | 新增 `scripts/mutation-lock.mjs`、`test/mutation-lock.test.mjs`（27 条断言）；接线 `package.json`（`mutate:unlock`）、`scripts/gate-mutate.mjs`、`test/run.mjs`、`.gitignore` |

## 验证

- `npm run gate:fast`：**5540 passed / 0 failed**（含 `mutation-lock.test.mjs` 27/0、`runner.test.mjs` 11/0、`registration.test.mjs` 56/0、`docs.test.mjs` 74/0、`check:review-skill` 校验 `ec60e7f3…`、`perf-budget` 退出码 0）。
- `npm run gate:mutate -- --changed --dry-run`：0 套命中（本次未修改被变异插件源码）；`npm run mutate:unlock -- --status`：`unlocked`。
- 独立审查两轮一次性子代理收敛：首轮 1 条 P2 过期锁清理竞态已修并补 2 条回归断言，delta 复核 **0 发现**。
