---
id: R-20261207-activity-card
date: 2026-12-07
type: review
status: closed
title: 代理与任务活动卡独立审查：首轮 3 P1 / 7 P2 / 8 P3，delta 复核 1 P2 修复后 0 新增 P0/P1/P2
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5723 passed / 0 failed；gate:mutate --changed 12 套全绿
---

# 2026-12-07 · 代理与任务活动卡独立审查

- **首轮**（一次性子代理，按 `bounded-diff-code-review`）：3 P1 / 7 P2 / 8 P3。
  - P1：浏览器端 `jobs.kill` 参数顺序；HTTP 回退 kill 缺 `?agent=`；`mutate-activity` 锚点含转义反引号，静态门禁解析失败。
  - P2：本地子代理 `mode` 兜底成非白名单 `local`；空会话时 `hasAnyCard` 抑制活动卡；`recordOf` 热路径全桶扫描；`tailBytes` 切断代理对；跨 chunk CSI/OSC 泄漏；中文 `阶段/进度/完成` 的 `\b` 不可达；另含外部子代理打开按钮（delta 轮发现）。
- **修复**：全部 P1/P2 已修并补回归断言（见 [`S-20261207-activity-card`](./2026-12-07-status-activity-card.md)「独立审查与修复」）。
- **delta 复核**：首轮修复后复核确认 8/9 闭环，发现 1 条新 P2（外部子代理仍显示无响应的「打开会话」按钮）；已改为 `external !== true` 并新增外部子代理用例。再次 delta 复核 **CONFIRMED，无新增 P0/P1/P2**。
- **验收补修轮**：验收另检出 4 条 P2（僵尸 FIFO 记录、stream 未中止/后台空转/停止态持续轮询、缺 Escape/外部关闭与 `subagentchat` 选项、宿主纯文案压制 OSC/L2），已全部修复并补测试；delta 复核另发现 Escape 未消费会连带停止回合，已补 `preventDefault`/`stopPropagation` 与断言。
- **复核 P3（已修）**：4 处修复行加入变异锚点（activity 29→31、checklist 143→147）；client 测试新增 target 消失后 keydown/pointerdown 监听移除断言；job-progress 新增 host determinate 与 OSC 并存的优先级用例。
- **首轮 P3（只记不修）**：`waitAfter` 为被轮询会话建空 bucket；变异脚本 `[i/N]` 前缀改变行首格式（无解析消费者）；`evictSettled` 删除不 `bump`；`splitTrailingEscape` 对未完成 CSI 可能延迟到 4096 字节上限。
