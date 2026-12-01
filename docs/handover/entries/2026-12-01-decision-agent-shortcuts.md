---
id: D-20261201-agent-shortcuts
date: 2026-12-01
type: decision
status: applied
title: 模型的快捷方式建议写进会话文档的「建议带」，固化才进用户快捷栏
packages: [ui-evolve, test, docs]
baseline: 5039 passed / 0 failed
---

# 2026-12-01 · 建议带与用户快捷栏的分界

方案见 [`docs/32-会话快捷方式自动固化方案.md`](../../32-会话快捷方式自动固化方案.md)，施工单见
[`docs/tasks/2026-12-01-agent-shortcuts.md`](../../tasks/2026-12-01-agent-shortcuts.md)。

## 决定

1. **`create_shortcut` 不再写 `quick-actions.json`。** 模型给的是猜测，落进本会话的
   `shortcuts`（`sessions/<id>.json`，`STATE_VERSION` 4，≤5 条、FIFO、每轮 ≤2），面板画成
   灰带；用户进编辑态点它、选「全局 / 当前工作区」，才由 `POST /quick-actions` 的
   `promote` 写进他自己的 19 格。
2. **`promote` 的顺序是「先写用户表，成功后才从灰带移除」。** 反过来，一次被拒的固化会
   永久吃掉那条建议。
3. **一个 `agentShortcuts` 开关管三件事**：工具不注册、提示恒空、灰带不读不写；已存的
   建议不删。
4. **不改用户表的既有校验。** store 只收 `/` 开头的命令（`quick-actions.js:516`），所以
   shell 行（`npm test`、`node tools/x.mjs`）在固化时会被拒。工具描述改用
   `prompt` 类承载 shell 行（只填不发，用户按一次回车）。**放宽这条校验是未决项**，见 §5。

## 为什么不是「规则派生」

`deliverables/presented` 与 bash 调用是既成事实，但规则分不清「三次才对」和「每条
`npm test`」。五格上限里塞进一次性命令，灰带就失去「模型判断过」的意义。模型判断 +
五格淘汰 + 灰底 = 隔离、可淘汰、可推广三层兜底，且零新增模型调用。

## 为什么不做回合末尾的额外模型调用

`docs/27` §4 第 13/16 条只允许两条付费路径。ReAct 式「回合结束再复盘」在 Claude Code 里
是 `Stop` hook + prompt hook，那是**另一次调用**；本仓库的选择是用一句动态提示
（`ui-evolve:shortcut-hint`，order 122）把判断提前到回合内，条件不成立时 `''`（零 token）。

## 未决 / 已知缺口

- **shell 命令固化不了**（上文 §4）。两个选项：放宽 store 的命令校验，或让模型只用
  `prompt` 承载。当前实现选后者，没有动用户数据规则。
- **`savesThisTurn` 在 `agent/disposed` 时不清**（审查 P3）：每会话最多泄漏一个整数；
  未修，记在 `R-20261201-agent-shortcuts`。
