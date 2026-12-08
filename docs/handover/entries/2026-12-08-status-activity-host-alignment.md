---
id: S-20261208-activity-host-alignment
date: 2026-12-08
type: status
status: verified
title: 活动卡前台/后台准入对齐宿主 JobListAction：removed 即删、显式后台免防抖、冷回填按标记过滤
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5870 passed / 0 failed；gate:mutate --changed 全绿；独立审查 0 P0/P1、2 P2 修复后 delta CONFIRMED
---

# 2026-12-08 · 活动卡后台任务准入与宿主对齐（docs/40 方案 B）

方案见 [`docs/40`](../../40-ui-evolve-活动卡后台任务准入与宿主对齐修复方案.md)，任务单见
[`2026-12-08-activity-host-alignment.md`](../../tasks/2026-12-08-activity-host-alignment.md)。

## 落地内容（全部在 `packages/ui-evolve/lib/activity.js`）

| 规则 | 实现 |
| --- | --- |
| 显式后台免防抖 | `tool/call`（`run_in_background: true`）→ `job/registered`（`toolCall.callId → jobId`）关联；`registerJob` 命中则 `debounced = false`，0ms 可见，<1.5s 结束也常驻 |
| 严格遵循 `removed` | `removeJob` 无条件删除并 bump；普通前台命令结束即消失，不留历史 |
| 防闪帧 + 防漏唤醒 | `settled awaited` 用 `later(...,0)` 延迟 bump；前台 settle→remove 同 tick 取消，promoted 无 `removed` 时仍会唤醒 |
| 冷回填按标记过滤 | `collectBackgroundMarkers` 从 `tool/call` 与 `tool/result`（`started`/`moved to background job <id>`）提取标记；shell 行无标记一律不回填，非 shell 与 `subagent/catalog` 照常 |
| 边界 | 标记按会话 200 上限；`forget`/`dispose` 清理；`later` 可注入供测试驱动 1.5s reveal |

## 验证

- `npm run gate:fast`：**5870 passed / 0 failed**；perf-budget 全 0。
- `npm run gate:mutate -- --changed`：`mutate-activity` **52/52**，0 survived / 0 not applied / 0 crashed。
- 独立审查：0 P0 / 0 P1 / 2 P2（promoted + `job_output(wait)` 漏唤醒；1.5s reveal 未被断言）已修；delta 复核 **CONFIRMED，无新增 P0/P1/P2**。
- 真机（宿主重启后）：
  - 前台 5s 命令：前 1.5s 不出现，运行中显现，结束瞬间消失；重启宿主后该会话不回填；
  - 显式 `run_in_background: true`：运行中即可见，结束后保留为 completed；重启后 `/activity` 从 `job/settled` 回填；
  - 其它会话里 20s 前台命令未被回填（仅真后台/子代理进入历史）。
