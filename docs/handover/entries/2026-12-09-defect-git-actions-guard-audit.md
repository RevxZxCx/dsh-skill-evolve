---
id: DEF-20261209-git-actions-guard-audit
date: 2026-12-09
type: defect
status: fixed
title: f289cbb 复审：P0 残留 setDraftNote、P1 工具限制整表被拒且超时不停止子代理，另有 6 条 P2
packages: [ui-evolve, test, scripts, docs]
baseline: bfa697f（用户复审报告）；修复后 gate:fast 全绿、mutate-git-actions 25/25
---

# 2026-12-09 · Git 写操作复审缺陷

用户对 `f289cbb` 的复审报告逐条核实，全部属实并修复。

## 阻断级

1. **P0 · `setDraftNote('')` 残留**（`client.js` 成功路径）：`f289cbb` 删除了 `draftNote` state 却漏删 `ask()` 成功分支里的一行，`/git` 每次成功返回后先写数据、紧接着抛 `ReferenceError`，被同一个 `catch` 吞掉并把卡片覆写成「状态暂时读不到，稍后自动重试」。真机上每次读取都显示失败提示，但数据仍在（`prior.value` 保留），所以截图看不出来。
   - 修复：删掉该行；`client.test` 增加「成功读取后卡片文本不得含该提示」。
2. **P1 · `restrict()` 整表被拒 → 0 个工具被禁**（`git-review.js`）：宿主 `tools.restrict({ deny })` 校验每个名字都在其注册表内，任一未知即整体抛错；写死的 15 个名字包含专家/技能类非必装工具，真实宿主上必然整表被拒，`write`/`edit`/`apply_patch` 全部开放，且异常被 `catch` 吞掉。
   - 修复：新增 `restrictableDeny`，先用子代理 `ctx.tools.registered(name)`（回落 `get`）过滤，再用根 `tools` 补；注册表完全不可问时回退完整列表（保持旧行为）。仅发送宿主认识的子集。
   - 单测：模拟严格宿主（未知即抛）+ 部分注册表，断言只发 `write/edit/subagent`；无注册表时仍发完整列表。
3. **P1 · 超时/卸载不停止已发布子代理**（`git-review.js`）：`spec.signal` 只取消发布前阶段，发布后的子代理只能由 `activation.dispose()` 终止；原实现只在 `result.finally` 里 dispose，180s 超时与插件卸载都只 `abort()`，审查继续跑并继续计费。
   - 修复：`kill()` 统一清 timer + abort + `activation.dispose()`，并释放会话槽位；timeout 回调、`dispose()`、`finally` 全部走它；`startActivation` 返回后若已 abort 立即 `kill()`。
   - 单测：timeout 与插件 `dispose()` 都断言宿主 handle 被调用、槽位释放。

## 重要（P2）

- **推送后弹窗不关**：`pushNow()` 成功后 `setPanel(null)`（弹窗内点「推送」不再滞留遮挡）。
- **`push -u` 后 upstream 为空**：返回 `${remote}/${branch}`，不再让卡片误以为没有上游。
- **切换会话串态**：会话变化时清空 `panel/pendingSwitch/branches/branchQuery/message/draftedMessage/newBranch/reviewLive/panelError/write/flash`（真实界面里列本身按会话 key 重挂载，这是第二道保险）。
- **审查打开降级不可达**：`openResource` 抛错时不会走 `openSession`（原来的 `else if` 挂在资源条件上）；改为 `focusReview()`，先资源、失败再会话，并把 `address` 存进 `reviewLive` 供再次点击使用。
- **分支空态/错误态错位**：空态判断从 `rowsForPicker` 改为 `pickerRows`；`/git/branches` 返回 `{ ok:false, error }` 时显示引擎句子，不再误显示「没有匹配的分支」。
- **unborn HEAD 拒绝首次提交**：`commitChanges` / `pushBranchLocked` 先用 `symbolic-ref --short -q HEAD`，取不到再回落 `rev-parse`；新仓库的第一次提交恢复正常。补真实仓库用例。
- **中文未跟踪路径被跳过**：`collectCommitContext` 的 `status` 加 `-c core.quotepath=false`；未跟踪文件读取前 `stat` 检查，> 64 KiB 直接跳过。

## 门禁与验证

- `git-actions` **105 passed**、`git-review` **66 passed**、`client` **1489 passed**；`mutate-git-actions` **25 锚点 25 killed**（新增：unborn HEAD、deny 过滤、published 超时 dispose）。
- 单套件耗时复测 `git-actions` **2.8s**（此前报 4.1s 是负载下的波动），仍在 4s 预算内。
- 真机（宿主重启 + 配对浏览器）：卡片正常读取不再出现「状态暂时读不到」；分支/提交弹窗行为不变。
