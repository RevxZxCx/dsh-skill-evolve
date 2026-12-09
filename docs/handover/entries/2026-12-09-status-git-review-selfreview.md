---
id: S-20261209-git-review-selfreview
date: 2026-12-09
type: status
status: implemented
title: 「AI 自审」：二次确认、后台静默、完成时由宿主 settlement 通知回到 leader（D8）
packages: [ui-evolve, test, scripts, docs]
baseline: 修复后 gate:fast 6416 passed / 0 failed、mutate-git-actions 29 锚点全杀
pending_verify: 真机已实测确认框/派发提示/不跳转与子代理完成；结算消息由宿主注入父会话（父会话在结算后继续产生轮次，宿主按空闲 queue / 忙碌 steer 处理）
---

# 2026-12-09 · AI 自审交互与结算回传

用户三条实机反馈：按钮名应为「AI 自审」、付费操作要有二次确认与派发成功提示；派发后不要跳到子代理会话；审查完成后子代理应像宿主自己的子代理那样自动给 leader 发消息。

## 改了什么

- **按钮更名与确认**：文案从「审查变更」改为「AI 自审」。点击不再直接派发，而是打开 `GitDialog` 确认框：正文「即将启动一次性子代理进行代码审查。」+「审查会消耗模型 token，并且在后台静默进行；完成后结论会发回本对话。」，按钮「取消 / 确认并派发」。确认成功关闭弹窗并提示「已派发 AI 自审子代理，完成后会回到本对话」。
- **不再跳转**：删掉 `focusReview`（`openResource(subagentchat)` / `openSession` 两条路径）。leader 留在原对话；右栏 `subagentchat` 仍可由用户自行打开。
- **结论自动回到 leader**：`delivery: 'caller'` → `'parent'`。宿主 `manager.notifySettlement` 对非 caller 投递会 `createSettlementMessage` 并注入父会话（摘要 + 子代理收尾正文 + 结构化结果/诊断），随后才 `resolve(result)`。这正是「leader 派发子代理、子代理完成后给 leader 发消息」的宿主原生机制——我们之前用 `caller` 恰好把它关掉了。
- **标签**：`REVIEW_LABEL` 改为「AI 自审」，ActivityCard 与结算通知都显示这个名字。

## 为什么之前没有回传

`types.ts`：*"Parent delivery notifies the model; caller delivery only returns the result."* `manager.ts` 的 `notifySettlement` 第一行是 `if (!activation.accepted || activation.delivery === 'caller') return`。所以 `caller` 下结果只 resolve 给发起代码，房间里的人永远不知道审查结束了。

## 测试与门禁

- `client`：按钮文案、确认框文案、确认前不发请求、确认后 POST、不打开任何 resource、派发成功提示；原「页脚拒绝」用例改为「拒绝后确认框仍开着，可重试」。
- `git-review`：`delivery === 'parent'` 与标签断言。
- `mutate-git-actions` 新增/调整锚点：`delivery` 回退为 caller（leader 永远收不到结论）、单击直接派发（绕过确认）；**29 锚点 29 killed**。
- `gate:fast` **6416 passed / 0 failed**。

## 真机（hello-java，`session-c179aecb`）

- 卡片按钮显示「AI 自审」；点击弹出确认框，正文「即将启动一次性子代理进行代码审查。审查会消耗模型 token，并且在后台静默进行；完成后结论会发回本对话。」+「取消 / 确认并派发」。
- 确认后：确认框关闭、URL 不变（`/pair-app`，未跳子代理会话）、按钮变「审查中…」、卡片尾部提示「已派发 AI 自审子代理，完成后会回到本对话」。
- 子代理约 **2m10s** 完成（`/activity` 该 `childId` 转 `completed`），「代理与任务」显示 `+1 spawn` 并持续流式显示审查过程；父会话在结算后继续产生轮次，符合宿主 `notifySettlement` 的 queue/steer 语义。
- 待观察（非本轮要求）：活动卡里该行的标题仍显示 `spawn`（子代理会话标题来自宿主 catalog），按钮与工作流不受影响。

