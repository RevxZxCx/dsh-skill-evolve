---
id: R-20261207-workflow-guards
date: 2026-12-07
type: review
status: closed
title: 开发流程三项护栏独立审查：首轮 1 条 P2 过期锁清理竞态修复，delta 复核 0 发现
packages: [scripts, test, docs]
---

# 2026-12-07 · 开发流程三项护栏独立审查

按 `bounded-diff-code-review` + `docs/31` Codex rubric 原文派发一次性独立 `research` 子代理审查本次改动（覆盖 `scripts/mutation-lock.mjs`、`scripts/gate-mutate.mjs`、`test/run.mjs`、`test/mutation-lock.test.mjs`、`package.json`、`.gitignore`、`AGENTS.md`、`docs/27-开发与集成手册.md`）。

## 首轮发现与处置（`7b5f588c`）

| 级别 | 发现 | 处置 |
| --- | --- | --- |
| P2 | `acquireMutateLock` / `assertNoActiveMutateLock` 清理过期或死锁 `.mutate.lock` 时存在 TOCTOU 竞态：两个进程同时看到旧锁，后者可能误删前者刚建立的新活跃锁 | 引入 `tryCleanStaleLock` 经由 `.mutate.lock.cleanup` 互斥串行清理，并在临界区内重读验证仍为同记录且确属过期后才删除；在 `.gitignore` 忽略 `.mutate.lock.cleanup`；新增两条竞态单测验证不会误删胜者活锁 |

## 复核轮（`df115b20`，只喂 delta）

- 派发新一次性 `research` 子代理复核上一轮 P2 修复与 delta 文件（`scripts/mutation-lock.mjs`、`test/mutation-lock.test.mjs`、`.gitignore`）。
- 结论：**Prior P2 finding status: fixed**，`findings: []`，`overall_correctness: "patch is correct"`，无新增 P0/P1/P2。
