---
id: D-20261209-git-actions-d7-d8
date: 2026-12-09
type: decision
status: applied
title: Git 卡实机定稿两项交互裁决：移除 AI 草稿按钮（D7）与 AI 自审二次确认+静默结算回传（D8）
packages: [ui-evolve, test, scripts, docs]
baseline: dece3fe（gate:fast 6416 passed / mutate-git-actions 29/29）
---

# 2026-12-09 · Git 卡实机定稿裁决（D7 / D8）

针对 [`docs/43`](../../43-ui-evolve-Git分支管理与提交推送及子代理审查方案.md) 初版落地后在真机（`hello-java` 与本仓自宿主）上的交互实测反馈，确认并固化以下两项产品与架构裁决：

1. **D7 · 移除提交弹窗里的独立 `✨ AI 生成` 按钮**：
   - 独立预览按钮与「留空点提交时由服务端自动生成」属于同一能力的两套入口，增加心智负担；UI 改为仅保留手写与留空自动生成。
   - `POST /api/ui-evolve/git/commit-message` 路由与 `GitActions.generateCommitMessage` 能力保留。将上下文预算收紧至 `8000` 字符、单次 `maxTokens` 提至 `400`（仅首答为空时用 `800` 重试一次）、超时 `60s`，并将 `finish.reason.kind` 对齐 `@deepseek-ai/dsh-llm` 以区分推理耗尽预算导致的空输出。

2. **D8 · 审查改为「AI 自审」二次确认、后台静默运行、完成由宿主结算回传 leader**：
   - 按钮更名为「AI 自审」，点击先弹确认对话框说明 token 消耗与后台执行，避免误触直接发起付费子代理；`mutate-git-actions.mjs` 新增锚点锁定二次确认闸门。
   - 取消派发后自动跳转 `subagentchat` / `openSession` 的行为，leader 留在当前对话不被打断；子代理仍通过 `provider: 'spawn'` + `maxDepth: 1` + `!inheritsParentContext` 隔离执行，但 `delivery` 从 `'caller'` 改为 `'parent'`，复用宿主 `SubagentManager.notifySettlement` 在子代理结束后把结论回传父会话（同时 `/activity` 连续 3 次未见才清除运行态防按钮回弹）。
