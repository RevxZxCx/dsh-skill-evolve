---
id: S-20261202-docs-audit
date: 2026-12-02
type: status
status: done
title: 收尾文档审计：七处过期或缺失的登记补上，基线 5177 通过 / 0 失败
packages: [docs, ui-evolve]
baseline: 5177 passed / 0 failed
---

# 2026-12-02 · 收尾文档审计

用户要求「重读文档的要求，检查文档是否按机制更新了」。按 `docs/27` §2 的十步与 AGENTS.md §3–§4
的交接协议逐项核对，确认**七处**该同步却没同步，全部补上。这条与
[`2026-12-01-status-docs-audit.md`](./2026-12-01-status-docs-audit.md) 同类：它同时是基线快照。

## 七处

| # | 位置 | 之前 | 现在 |
| --- | --- | --- | --- |
| 1 | `docs/32` 状态行 | `待确认（用户确认后才进入开发）` | 已实施（2026-12-01 落地，12-02 两轮审查 + 真机验收） |
| 2 | `docs/00-文档索引.md` 的 `32` 行 | 「待确认…待点头后进十步」 | 「已实施…两轮审查 + 真机验收」 |
| 3 | `docs/27` 路由表 `quick-actions` 行 | 「`POST` 的四个 op（add/update/remove/move）都落盘 `quick-actions.json`」 | **七个** op，并写清 `seen`/`drop` 只写会话文档的 `shortcuts` 段、`promote` 的顺序契约（先写用户表、成功后才移除） |
| 4 | `docs/27` 事件表 `agent/disposed` 行 | 「清理速度窗口、会话状态、transcript」 | 补上**两套每轮预算**，并写明为什么必须清（agent id 续聊可复用） |
| 5 | `packages/ui-evolve/README.md` | 只写了灰带存在、`agentShortcuts` 开关 | 补两段：**落点由用户原话决定**（含 `no-session`/`no-strip` 两种拒绝）、**每轮最多一次提醒**（按步渲染但逐字节相同、说不出次数） |
| 6 | 任务单 `docs/tasks/2026-12-01-agent-shortcuts.md` | `stage` 停在「等独立审查与宿主重启」；`updated: 2026-12-01`；`scope_files` 缺第二期的文件 | 阶段改 Step 10/10 并写清只剩一项真机确认；补 `transcript.js`、`test/command-shortcuts.test.mjs`、`scripts/mutate-language-and-files.mjs`、`docs/30`、`docs/33`、原型 |
| 7 | `ACTIVE-STATE` §3 / §1 | §3 挂着早已完成的「宿主重启后验 agent 段」，§1 的基线停在 5164 | 第一期的 `pending_verify` 已履行 → 条目转 `verified` 并在正文写收口；新增 `S-20261202-band-live-verify`（`pending_live_verify`）承载**唯一**剩余项；`S-20261202-repeat-budget` 的基线更新到 5177 |

## 为什么第 3 条最要紧

路由表写着「四个 op」，而代码有七个。下一个人给 `seen`/`drop` 加逻辑时，会照着这行去找
`quick-actions.json`，然后发现它根本不写那个文件；更糟的是 `promote` 的**顺序契约**
（先写用户表、成功后才删建议）在这行里完全没有名字——它是这七个 op 里唯一一个「失败会丢用户数据」的。
这类错误不会让任何测试变红：`test/registration.test.mjs` 只数注册点名，不读描述文字。

## 第 5 条为什么不能只写在 `docs/33`

`docs/27` 的配置键表最后一句是「包 README 的配置表才是权威」。第二期改的是**用户可见行为**
（同一次保存可能落到两个地方、每轮多一句话），这些不是配置项，但读 README 的人是最可能踩到它的。
所以两段写进 README，`docs/33` 保持方案与裁决的角色。

## 未补的三处（附理由）

- `docs/28` 的提示词预算已在上轮补过（≤120 token / ≤480 字符断言），本轮只核对，无改动。
- `docs/33` §10.2 与 §6.1 已按实现重写，无改动。
- `docs/prototypes/30-quick-actions.html` 已改为「只拒多行」，本轮核对后无改动。
