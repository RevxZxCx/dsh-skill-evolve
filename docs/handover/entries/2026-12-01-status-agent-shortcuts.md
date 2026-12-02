---
id: S-20261201-agent-shortcuts
date: 2026-12-01
type: status
status: verified
title: 建议带落地：模型快捷方式写会话文档、固化才进用户栏；基线 5045 通过 / 0 失败
packages: [ui-evolve, test, docs, scripts]
baseline: gate:fast PASS（5045 通过 / 0 失败）；perf-budget 退出码 0；变异 187+141+70+69+141+15+14+4 killed / 0 survived
---

> **2026-12-02 收口**：`pending_verify` 已履行——`/quick-actions` 的 `agent` 段在活宿主上出现过，
> 灰带的创建/顺序/角标/删除/固化与「未被要求 → 进灰带」都在真机上跑过，记录见
> [`2026-12-02-status-repeat-budget.md`](./2026-12-02-status-repeat-budget.md) 的第三、四轮证据。

# 2026-12-01 · 会话建议带

方案 [`docs/32`](../../32-会话快捷方式自动固化方案.md)，决策 `D-20261201-agent-shortcuts`，
审查 `R-20261201-agent-shortcuts`，施工单 [`docs/tasks/2026-12-01-agent-shortcuts.md`](../../tasks/2026-12-01-agent-shortcuts.md)。

本次交付：`create_shortcut` 从「直接写用户快捷栏」改为写本会话的 5 格建议带
（`STATE_VERSION` 4），面板灰带 + `new` 点 + 编辑态「固化到全局 / 当前工作区」与「丢弃」；
`promote` 先写用户表成功后才移除灰带行；`agentShortcuts` 一个开关管工具注册、提示与读写。

## 验证

| 命令 | 结果 |
| --- | --- |
| `npm run gate:fast` | **5045 passed / 0 failed**；docs/registration/tokens/perf 全过（`payload-real` 18,076 / 32,768；`state-file-bytes` 41,941 / 65,536） |
| `npm run gate:mutate -- --all`（前 5 套） | 187 / 141 / 70 / 69 killed，**0 survived、0 crashed** |
| 其余受影响套件单跑 | `mutate-suggest` 141/141、`mutate-bundle` 4/4、`test/mutate-panel` 14/14、`mutate-session-store` 15/15 |
| 独立审查 | 6 个一次性子代理（存储读写 / 工具 / 路由 / 接线 / 客户端 / 文档）：1 P1 + 10 P2 已修，12 P3 只记不修 |

## 未闭环

- **真机验收**：`lib/*.js` 与 `client.js` 的改动要重启宿主才生效；重启后应看到
  `GET /api/ui-evolve/quick-actions` 响应里出现 `agent: { items, cap }`，卡片展开后有一
  条灰色建议带。`npm run verify:live` 只能证明路由活着，灰带要用真机看。
- **`mutate-guards` 的 3 个 SURVIVED 是既有基线**：`usableRect` / `placeNear` 两条不杀，
  与本次改动无关（`git diff` 证明 `gutter.js` 与 `placeNear.test.mjs` 未动），记在这里
  以免下一次被当成新回归。

## 待裁决

**shell 命令不能固化**：用户表 store 只收 `/` 开头（`quick-actions.js:516`），`npm test`
这类脚本行从灰带固化会被拒；本次未放宽该校验，工具描述改为让模型用 `prompt` 类承载。
