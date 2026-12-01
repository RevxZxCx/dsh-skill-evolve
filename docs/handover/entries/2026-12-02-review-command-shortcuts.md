---
id: R-20261202-command-shortcuts
date: 2026-12-02
type: review
status: applied
title: 命令校验放宽的独立审查：1 P2（Unicode 行分隔符）已修，3 P3 只记
packages: [ui-evolve, test, docs]
baseline: 5049 passed / 0 failed
---

# 2026-12-02 · 放宽命令校验的审查

范围：`64dd8f1`（命令类接受单行 shell 行）。单元是「store 校验 + 模型工具描述 + 测试」
三文件，按 `docs/27` §2 第 6 步派**一次性**子代理 `rev-command-rule`（人格取技能内嵌的
Codex rubric 原文，输出契约取 `docs/31` §3）。

## 修掉的

| 级别 | 位置 | 问题 |
| --- | --- | --- |
| P2 | `quick-actions.js` `clean()` | 只拦 `\n`/`\r`。U+2028/U+2029 在 JSON 字符串里合法、`trim()` 也不会去掉中间的那个，于是「只收单行」的注释是假的：一条 `npm test<U+2028>npm run build` 能写进文件，格子只显示一行，点一下提交两行。修：`clean()` 拒绝四种行终止符，并补一条断言 |

## 记录未修（P3）

- `quick-actions-tool.js` 的 `value` 字段描述仍写「starting with "/" for a slash command」，
  与 `kind` 的新描述不一致；模型可能把 `npm test` 写成 `/npm test`（校验会接受，点击会提交
  一条不存在的斜杠命令）。
- `docs/30` §7.2 的校验表仍要求 command 以 `/` 开头（那份方案是交付时的历史 spec，本轮只
  更新了 `docs/32`）。
- `docs/prototypes/30-quick-actions.html` 的原型在切类型时仍按 `/` 保留 value，并在提示里
  写「填入 /xxx 后立即提交」；`client.js` 的注释说原型与面板保持同步，本轮只改了面板占位符。

> 为什么不修：P3 一律本轮只记（`docs/27` §2 第 6 步），修完生成新 diff 会再招一轮审查。

## 过程说明

`rev-command-rule` 在返回结论后以**失败状态**结束（子代理运行时错误）。它交回的是完整的
结构化发现（1 P2 + 3 P3），不是中途截断的输出；本轮按「独立审查的结论」采用，**没有**
用自审替代，也没有把它当成功运行记录在案。若下次再出现「有结论但状态失败」，应直接重派
一个新的**一次性**子代理，而不是复用这一个（本轮它已经完成，无复用）。

## 教训

「单行」这种约束最容易只拦 `\n`。JSON 字符串里合法的行终止符有四个（`\n`、`\r`、
U+2028、U+2029），而后两个 `trim()` 不会碰。凡是「只收一行」的地方，判据要写成
`/[\n\r\u2028\u2029]/`，不是 `includes('\n')`。
