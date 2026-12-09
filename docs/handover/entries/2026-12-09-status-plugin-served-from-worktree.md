---
id: S-20261209-plugin-served-from-worktree
date: 2026-12-09
type: status
status: verified
title: 切分支后 Git 栏目消失：插件按工作区磁盘加载，切到不含本特性的分支即失去新 UI（非代码缺陷）
packages: [docs]
baseline: master 5642ef7
pending_verify: 无（已恢复并真机复验）
---

# 2026-12-09 · 切分支导致 Git 栏目消失

用户报告：真机点「切换分支」后，监控列里不再出现 `Git` 栏目，后续测试无法进行。

## 结论：不是代码缺陷，是「本仓库自宿主」的加载方式

- 本仓库同时是插件源码与被测工作区。宿主从**磁盘**加载 `packages/ui-evolve/lib/client.js` 与 `lib/index.js`；把工作区分支切到 `feat/ui-settings-review-redesign` 后，磁盘上的 `client.js` 变成了**不含本特性**的旧版本（该文件里 `dsse-top-seg` / `dsse-git` 均为 0 处），监控列自然只剩下总结/快捷卡。
- 现场证据（2026-12-09，配对浏览器）：`document.querySelectorAll('.dsse-top-seg button').length === 0`，`.dsse-git === 0`，服务的 bundle 里 `dsse-top-seg` / `dsse-git` 均不存在；`git branch --show-current` 为 `feat/ui-settings-review-redesign`。
- 恢复：`git switch master`（工作区干净，`5642ef7`）→ 重启宿主 → 监控列三段器回到 `recap,quick,git`，卡片显示 `dsh-skill-evolve / master / 工作区干净`，分支浮层 422px、行内容完整。工作区无未提交改动，`stash list` 只有既有的一条旧 `WIP on master`，无数据损失。

## 操作规则（已写进 docs/43 §7）

- 真机验证写操作必须停留在**包含本特性的分支**（当前 `master`）。
- 卡片切分支 = 切换宿主接下来加载的插件代码；切到旧分支后新 UI 消失是预期行为，切回并重启宿主即恢复。
- 若需要在不含该特性的分支上工作与验证，先把 `master` 合并/变基过去，或另建一个包含该特性的测试分支。
