---
id: R-20261208-activity-host-alignment
date: 2026-12-08
type: review
status: closed
title: docs/40 方案 B 独立审查：0 P0/P1、2 P2 修复，delta 复核 CONFIRMED
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5870 passed / 0 failed；gate:mutate --changed 全绿
---

# 2026-12-08 · docs/40 方案 B 独立审查

- **首轮**（一次性子代理）：**0 P0 / 0 P1 / 2 P2 / 7 P3**。宿主契约逐条核实无误（`tool/call`/`job/registered` 字段与顺序、`removed` 语义、promoted 标识）。
  - P2：`settled awaited` 被当成“宿主即将 remove”，promoted 被 `job_output(wait)` 收走时不发 `removed`，卡片会卡在 running 到 25s 长轮询到期；
  - P2：测试未真正断言“运行满 1.5s 临时显示”（只断言注册时隐藏与结算时强制可见）。
- **修复**：`settled awaited` 改为 `later(...,0)` 延迟 bump，`removeJob` 取消；`ActivityTracker` 增加可注入 `later`，用假调度器断言 1500ms reveal；删除死代码 `hasBackgroundJob`、修正 JSDoc、补显式后台/`started background job` 冷回填与 200 上限测试；`mutate-activity` 50→52。
- **delta 复核**：**CONFIRMED**，真实 timer 下四种时序均正确（前台 settle→remove 只 bump 一次；promoted 无 remove 必唤醒；未显身前台不 bump），无新增 P0/P1/P2。
- **P3（只记）**：延迟 timer 取消无独立单测；`settleJob` 在 `removed` 前 `evictSettled` 可能挤掉一条真后台历史（HEAD 既有语义）。
