---
id: S-20261206-speed-wrapup
date: 2026-12-06
type: status
status: done
title: 收尾审计：速度胶囊重构、中档宽度与变异计分修复均已入库推送，活手册与基线视图已对齐
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5398 passed / 0 failed（perf-budget elapsed 3.6–4.9 ms / state-file-bytes 41,941 B）；mutate-speed 74/74、mutate-persistence 84/84、mutate-guards 8/8、mutate-checklist-panel 141/141
---

# 2026-12-06 · 速度胶囊重构收尾与文档同步

## 1. 已入库提交汇总（`origin/master`）

- `f5b13b4`：`feat(ui-evolve): 速度胶囊改用全量 decode 同口径计量并持久化单步权威速度`
- `5bae90e`：`fix(ui-evolve): 监视列中间档改为默认宽度 300，默认宽度不再被吸附拉宽`（`DEF-20261206-monitor-tier-default`）
- `7ae4fac`：`fix(scripts): 变异运行把「无 tally 的套件」算成负数，killed 被伪装成 survived`（`DEF-20261206-mutation-runner-crash-scoring`）

## 2. 更正既有分片中的审查前旧数字（只增不改，不改写旧条目）

- [`S-20261205-speed-capsule-v2`](./2026-12-05-status-speed-capsule-v2.md) 与 [`D-20261205-speed-v2`](./2026-12-05-decision-speed-v2.md) 的 `baseline` 记录为审查修复前的 `5376 passed / mutate-speed 71/71`，`S-20261205-speed-capsule-v2` 正文另写到 `last.at >= held.at`。
- 实际入库代码与 [`R-20261205-speed-capsule-v2`](./2026-12-05-review-speed-capsule-v2.md) 独立审查收敛结果为：**`5396`（叠加 `5bae90e` 后当前为 `5398`）passed / `0 failed`**、`mutate-speed` **74/74**、`mutate-persistence` **84/84**；客户端权威接管已改为共享 **`reading.revision > held.current.revision`**，规避远程隧道 RTT / 时钟偏差。

## 3. 本次活手册与文档同步

- [`docs/27-开发与集成手册.md`](../../27-开发与集成手册.md)：同步 §3 与 §7 的变异锚点计数（`218 / 140 / 84 / 74`）、精确等式校验说明（`anchors.length === expected`），以及 §7 `sessions/<sessionId>.json` 的 `STATE_VERSION = 4`（含 `shortcuts` 与 `lastSpeed`）。
- [`docs/36-ui-evolve-速度胶囊计量与常驻重构方案.md`](../../36-ui-evolve-速度胶囊计量与常驻重构方案.md) 与 [`docs/00-文档索引.md`](../../00-文档索引.md)：更新状态为已入库推送、独立审查收敛且宿主已加载，仅剩四项目视确认。

## 4. 剩余人工真机提示

- **速度胶囊（`f5b13b4`）**：已在 `2026-12-06 00:27:55` 重启的宿主（PID `39688`）加载生效，仅剩四项目视确认（流式无 `20 ↔ 200` 骤跳、30s+ 工具执行期不出现 `—`、切回/重启直接恢复最近一步速度、后台标签页 Network 无 `/speed` 请求）。
- **监视列中间档 `300`（`5bae90e`，提交于 `01:00:32`）**：晚于 `00:27:55` 宿主启动时间，需下次重启宿主后在拖拽手柄上生效。
