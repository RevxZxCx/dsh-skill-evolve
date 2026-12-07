---
id: R-20261207-activity-progress-v2
date: 2026-12-07
type: review
status: closed
title: docs/39 增量独立审查：首轮 3 P1 / 6 P2 / 12 P3，两轮 delta 复核后 0 新增 P0/P1/P2
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5854 passed / 0 failed；gate:mutate --changed 全绿
---

# 2026-12-07 · docs/39 增量独立审查

- **首轮**（一次性子代理）：
  - P1：瞬态帧被 `reopenFrame` 写回后与后续行拼成永久日志；`hasRate` 用生命周期级 `rateText`，stale rate 让裸百分比绕过 F6；`NON_PROGRESS_WORD` 定义未使用，单调统计被采信。
  - P2：jitter 未冻结显示且 trip 丢失高水位；F5 小数未落到 `KNOWN_PERCENT`/`BRACKET_PERCENT`；主条缺 `danger` 色；F1 不覆盖 `curl -#`；新不变量缺变异锚点；README/docs/27/测试头仍写 TTL/旧计数。
- **修复**：全部 P1/P2 已修并补测试；`mutate-activity` 32→41。
- **delta 复核**：发现 2 条新 P2 —— F1 无括号 bar 绕过统计黑名单；`commitLine` 无条件清全局瞬态帧导致跨通道 partial 丢失。修复为 F1 加黑名单门控、bar 收窄 `#{4,}`、`commitLine(raw, now, channel)` 按通道清理、drop 后清 `lastRiseAt`；补跨通道/横幅/单次上升测试。
- **验收复核轮**：又检出 3 P1 / 3 P2（trailing `\r` 吞跨 chunk 行、旧 fraction 遮蔽新阶段、wget dot 速率、subline 丢 label、hydrate 并发 signal、速率闪烁）；修复后 delta 又发现 2 P2（同 line fraction 被百分比清掉、无关 bare fraction 顶掉显式阶段）与 2 P3；全部修复并补测试/锚点。
- **最终 delta**：**CONFIRMED，无新增 P0/P1/P2**。
- **P3（只记）**：偶发速率帧会让 rate 短暂为空；F6 对两帧裸百分比命令偏保守；jitter 标记在连续 drop 间可能累积（已缓解）；`feed('\n')` 的缓冲行提交已补。
