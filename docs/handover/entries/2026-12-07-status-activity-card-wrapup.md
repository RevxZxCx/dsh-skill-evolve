---
id: S-20261207-activity-card-wrapup
date: 2026-12-07
type: status
status: done
supersedes: S-20261207-activity-card
title: ui-evolve「代理与任务」活动卡文档状态收尾与任务单结项
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5744 passed / 0 failed；perf-budget 0；代码主提交 c2f2411 + 本次文档收尾
---

# 2026-12-07 · 代理与任务活动卡文档收尾

在代码与真机验收主提交 `c2f2411` 与台账 [`S-20261207-activity-card`](./2026-12-07-status-activity-card.md) 基础上，完成全仓文档状态与交叉引用收尾：

- `docs/27-开发与集成手册.md`：更新变异套件数量（`11` → `12`）、`activity-stream` 按需拉取/停止态首拉与 abort 语义、`agent/disposed` 清理 `activity.forget`，以及 `panel-prefs.json` 的五个面板自有键（补 `showActivityCard`）。
- `packages/ui-evolve/README.md`：修正浏览器端 `jobs.kill(sessionId, jobId)` 参数顺序。
- `docs/38-ui-evolve-子代理与后台任务监控卡方案.md` & `docs/00-文档索引.md`：状态由「已定稿（待开发 Agent 实施）」更新为「已实施（`c2f2411`，任务单已结项）」，同步索引中的 `12 套变异表`。
- `docs/tasks/2026-12-07-activity-card.md`：状态转为 `done` 并结项归档；重建 `docs/handover/ACTIVE-STATE.md` 后任务表已清空为无进行中任务。
