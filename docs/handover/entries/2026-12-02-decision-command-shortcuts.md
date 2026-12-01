---
id: D-20261202-command-shortcuts
date: 2026-12-02
type: decision
status: applied
title: 放宽用户快捷栏的命令校验：/ 命令与单行 shell 行都收
packages: [ui-evolve, test, docs]
baseline: 5045 passed / 0 failed
---

# 2026-12-02 · 命令类快捷方式收 shell 行

用户裁决（原话）：「对于shell命令冲突，我认为是可以放宽的」。

## 决定

`command` 类不再要求以 `/` 开头。现在接受两种形状，区别只剩**点击是否自动提交**：

- `/gate:fast` —— 宿主自己的斜杠命令手势；
- `npm test` / `node tools/check.mjs` / `./run.sh` —— 单行 shell 行。

仍然拒绝的只有一种：不是单行的值。`clean()`（`quick-actions.js:229`）遇到换行就返回空串，
保存侧因此报 `value is required`；卡片只显示一行，粘贴一整段会被静默提交，这是唯一还
值得守的边界。

## 为什么放宽

旧规则（`value.startsWith('/')`）让模型建议出现一个荒唐组合：灰带里存得下 `npm test`，
点「固化」却被拒，理由是一条用户从未选过的规则。而点击的本质一直是「把文本交给会话执行」，
斜杠命令和 shell 行在这一点上没有区别。拒绝的成本（建议固化不了、用户手动重打）高于接受
的成本（一条自己保存的短命令），后者还可以随时删掉。

## 连带改动

| 位置 | 改动 |
| --- | --- |
| `packages/ui-evolve/lib/quick-actions.js` | 删掉 `startsWith('/')` 分支，注释写清两类形状与唯一保留的拒绝条件 |
| `packages/ui-evolve/lib/quick-actions-tool.js` | 工具描述改为「斜杠命令或单行 shell 行」，不再教模型改用 `prompt` |
| `packages/ui-evolve/lib/client.js` | 新增/编辑弹窗的 value 占位符 `"/gate:fast"` → `"/gate:fast 或 npm run gate:fast"` |
| `test/quick-actions.test.mjs` | 原来断言 `deploy` 被拒 → 改为「shell 行可以保存且保留参数」「多行仍被拒」 |
| `docs/32` | §3 风险表那一行标为已裁决，§7.3 的「必须以 `/` 开头」改为两类形状 |

## 未覆盖

`quick-actions.js` 的 store 校验**没有任何变异套件**覆盖（`scripts/mutate-*.mjs` 里没有一处
指向这个文件）。这是既有缺口，不在本轮范围内；测试有 119 条断言，但没有变异证明它们会红。
下一次动这个文件时应先补一套（或把它挂进 `mutate-persistence` 的覆盖域）。
