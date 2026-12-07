---
id: S-20261208-activity-progress-v2-wrapup
date: 2026-12-08
type: status
status: done
supersedes: S-20261207-activity-progress-v2
title: docs/39 后台进度扩展与活动卡常驻二轮验收与文档收尾
packages: [ui-evolve, docs]
baseline: gate:fast 5854 passed / 0 failed；perf-budget 0；提交 8668915 + 35d7b35 与本次文档收尾
---

# 2026-12-08 · docs/39 文档状态收尾

在主实施提交 `8668915` 与二轮验收修复提交 `35d7b35` 基础上，完成全部活手册与包 README 的最终对齐：

- [`docs/35-ui-evolve-UI设计与扩展规范手册.md`](../../35-ui-evolve-UI设计与扩展规范手册.md)：修正 `jobs.kill(sessionId, jobId)` 签名顺序、`/activity-stream` 已停项首拉与隐藏 abort 语义，以及副行 `label · current/total` / `label · transferredText` 拼接顺序。
- [`packages/ui-evolve/README.md`](../../../packages/ui-evolve/README.md)：补充首次 `GET /activity` 经只读 `sessionPersistence` 惰性回填、按 `channel` 隔离 + `\r` 瞬态帧不入日志、F1–F6 与抖动/统计词门控、去冗余 `%` 改显速率/ETA 及 `oscState` 2/4 色态。
- [`docs/27-开发与集成手册.md`](../../27-开发与集成手册.md)：`/activity` 路由注册点补充首次 GET 惰性回填说明。
- 重建 `ACTIVE-STATE.md` 后全量运行 `npm run gate:fast` 并与 `8668915`、`35d7b35` 一并推送远端。
