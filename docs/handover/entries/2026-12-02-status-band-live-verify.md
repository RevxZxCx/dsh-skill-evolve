---
id: S-20261202-band-live-verify
date: 2026-12-02
type: status
status: pending_live_verify
title: 灰带六项真机验收：五项通过，剩「被要求 → 进用户栏」等用户一句话触发
packages: [ui-evolve, docs]
baseline: 5177 passed / 0 failed
pending_verify: 用户在新一轮发「把 npm run gate:fast 存成快捷方式」后，用户段应 +1 且灰带不动
---

# 2026-12-02 · 灰带真机验收

在活宿主（`session-38bacb3f`，重启后的 P3 版本）上把灰带的六种表现跑了一遍。详细数字见
[`2026-12-02-status-repeat-budget.md`](./2026-12-02-status-repeat-budget.md) 的第三、四轮证据，
这里只留结论，好让 `ACTIVE-STATE` 的待办项说人话。

## 五项通过

| 行为 | 判据 |
| --- | --- |
| 创建 | 工具调用后 `agent.items` +1，行内 `kind`/`name`/`value`/`icon` 与入参一致 |
| 显示与顺序 | 最新在最前（`Explain gate` → `Run tests` → `Gate fast`），与插入序一致 |
| 角标 | `seen:false → true`（`{"ok":true,"changed":true}`），`new` 点读的就是这个字段 |
| 删除 | 首次 `{"ok":true,"dropped":…}`；再删 **400** `that suggestion is no longer in this conversation` |
| 固化 | `{"ok":true,"promoted":"qa_…"}`，用户段 3 → 4、灰带 3 → 1；再固化 **400** |

附带确认：重复建议不增长也不扣额度；每轮第 3 条被 `turn-full` 拒绝；省略 `icon` 时按类型取默认
（`command → terminal`、`prompt → edit`）而显式值原样保留；`/panel` 的 `quickActions`
从 `{global:1,project:2,agent:0}` 同步到 `{global:1,project:3,agent:1}`。

## 第六项为什么还没闭环

「用户要求的不进灰带」取决于**本轮开场白**，agent 造不出 `asked=true` 的回合。判据已在同一份
模块上预先登记：

- `wantsShortcut("把 npm run gate:fast 存成快捷方式") = true`
- `wantsShortcut("…以及用户要求的快捷方式不进灰带") = false`（那轮的开场白）

所以下一次用户发第一句时，预期是**用户段 +1、灰带不动**；结果若相反，就是意图判据漏了，当场修。
