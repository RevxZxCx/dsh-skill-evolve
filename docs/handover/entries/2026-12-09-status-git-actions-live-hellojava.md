---
id: S-20261209-git-actions-live-hellojava
date: 2026-12-09
type: status
status: verified
title: hello-java 实机反馈：审查深度、移除 AI 按钮（D7）、提交说明可靠性与「审查中」按钮回弹
packages: [ui-evolve, test, scripts, docs]
baseline: 5642ef7 之后；修复后 gate:fast 6410 passed、mutate-git-actions 28 锚点全杀
pending_verify: 正式提交/推送与直接点「审查变更」的完整右栏流程未在 hello-java 上跑完（避免改写用户仓库），其余已实测
---

# 2026-12-09 · hello-java 实机反馈修复

会话 `session-c179aecb-4561-4fa3-b50f-124468c9d3e5`（工作区 `test/hello-java`，分支 `fork1`，2 处变更 / 2 冲突）。

## 1 · 审查启动失败：`subagent depth 1 exceeds max`

子代理自身就是 depth 1，`maxDepth: 0` 会在发布前被宿主拒绝。改为 `maxDepth: 1`（允许这一个孩子，仍挡住孙子）。
实测：修复后 `POST /git/review` 返回 `ok:true` 并拿到 childId，`/activity` 里出现 `kind:'subagent', status:'running'` 的行；此前必然报同一句 depth 错误。

## 2 · 移除 `✨ AI 生成` 按钮（决策 D7）

用户判定按钮多余。弹窗只保留「自己写 / 留空提交时自动生成」两种来路；`POST /git/commit-message` 路由保留（自动回退与后续集成可用），UI 不再直接触发。相关状态（`draftedMessage`、`draftMessage`、`.dsse-git-ai` 样式）一并移除；`docs/43` §1/§2/§3.2/§4.2 已同步，D7 写入决策表。

## 3 · 自动生成「经常报模型没有返回内容」

三条原因一起修：

- **超时太短**：`COMMIT_MESSAGE_TIMEOUT_MS` 15s → 60s（实测该会话一次草稿 16.4s，15s 必超时；此前 40s 仍不够的观测来自一次更慢的调用）。
- **预算太小**：`COMMIT_MESSAGE_MAX_TOKENS` 160 → 400；首答为空时用 800 再试一次（只在失败时多花一次）。
- **上下文过大**：`MAX_COMMIT_CONTEXT_CHARS` 12000 → 8000，缩短输入。
- 截断判定改成宿主的真实 finish 形状（`length` / `max_tokens` / `truncat`），失败文案会说明「预算被推理吃光」。

实测：同一会话 `POST /git/commit-message` 返回 `{ ok:true, message:'feat(cli): 合并个性化问候与命令行选项支持' }`，16.4s。

## 4 · 点「审查变更」后按钮立刻弹回（实机发现）

`reviewLive` 的 `/activity` 轮询第一次查不到子代理行（目录列出有延迟）就当成「已结束」并清空，按钮从「审查中…」弹回「审查变更」。改为**连续 3 次查不到**（约 7.5s）才结束；行一旦出现仍按 `live`/terminal 判定。新增单测（前两次空、第三次出现）与变异锚点。

## 门禁

`gate:fast` **6410 passed / 0 failed**；`mutate-git-actions` **28 锚点 28 killed**（新增 depth=0、首答不重试、activity 早退三条）。
