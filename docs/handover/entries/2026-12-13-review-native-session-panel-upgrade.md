---
id: R-20261213-native-session-panel-upgrade
date: 2026-12-13
type: review
status: closed
title: docs/47 原生会话监控栏升级与瘦身独立一次性 Codex 审查（U1–U3 + D1–D4 共 7 个实例）：0 P0/P1/P2 收敛
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 58 套件 4985 passed / 0 failed；gate:mutate 全量 0 survived
---

# 2026-12-13 · `docs/47` 独立 Codex 审查记录

- **审查机制**：严格遵循 `bounded-diff-code-review` 与 `docs/31` Codex rubric 原文（sha256 `ec60e7f3…190f219f`），全流程共派发 **7 个全新一次性** `claude`（`auto/deepseek-v4.1-flash[1m]`）审查实例（首轮 U1/U2/U3 + delta 复核 D1/D2 + 真机 P0/P1 修复 delta 复核 D3/D4），零复用、零自审。
- **收敛统计**：
  - 首轮 U1（后端）：**0 P0 / 0 P1 / 0 P2** 直接通过（2 P3 记录）；
  - 首轮 U2（前端）：拦下 2 P2（`client.js:10646` `ctx.inject(['uiSession.sessionStatus'])` 缺父服务 `'uiSession'`、`docs/35` 残余旧引用），由前端修复；
  - 首轮 U3（测试/变异/登记）：拦下 1 P1 + 5 P2（`test/client.test.mjs` 覆盖与 `client.js` 变异锚点缩减、`mutate-native-panel` 漏登记审计、空转触发器与两处空转断言、`docs/27` 残余旧指令），经 D1 → D2 两轮 delta 彻底收敛；
  - 真机 P0/P1 修复 delta 复核 D3（`connection.admit(req)` fail-closed）与 D4（`/subagent-preview` 裸 UUID `SAFE_PREVIEW_ID`）：均 **0 P0 / 0 P1 / 0 P2** 一次通过。

## P3 观察项归档（按规则只记不修）

1. `packages/ui-evolve/lib/subagent-preview.js:249-255, 378`：`record.streamed` 在仅收到 `reasoning-delta` 时也会置位；`truncated` 由正文与推理共用单布尔标记。
2. `packages/ui-evolve/lib/index.js:1380-1389`：若非契约异步 `admit` 返回 rejected thenable，未挂 `.catch` 会触发 unhandledRejection（DSH 契约 `admit` 为同步函数）。
3. `test/client.test.mjs:2031`：脏工作区确认框首句匹配 `'工作区有未提交的改动'` 与真实文案 `'有未提交的改动'` 差两字（由后备断言与 `preserveChanges:true` 兜底覆盖）。
4. `packages/ui-evolve/README.md:368`、`docs/35:302`、`scripts/gate-mutate.mjs:5-11`、`test/real-data.test.mjs:666-672`：少量历史措辞/注释数字与零交付分支健壮性微调，留作后续文档整理。
