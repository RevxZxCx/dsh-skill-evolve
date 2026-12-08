---
id: task-20261208-topcard-git-overview
title: 新增顶栏 Git 工作区概览（总结/快捷/Git 三段互斥与按需只读探测）
status: done
stage: Step 10/10（代码、测试、变异、两轮独立审查、验收反馈 1 P0 + 4 P2 修复与真机验收均闭环）
owner: impl-agent
updated: 2026-12-08
scope_files:
  - packages/ui-evolve/lib/git-overview.js
  - packages/ui-evolve/lib/config.js
  - packages/ui-evolve/lib/panel-prefs.js
  - packages/ui-evolve/lib/index.js
  - packages/ui-evolve/lib/api.js
  - packages/ui-evolve/lib/client.js
  - packages/ui-evolve/README.md
  - test/git-overview.test.mjs
  - test/api.test.mjs
  - test/client.test.mjs
  - test/panel-prefs.test.mjs
  - test/warm.test.mjs
  - test/tokens.test.mjs
  - test/registration.test.mjs
  - test/mutations.test.mjs
  - test/docs.test.mjs
  - scripts/mutate-git.mjs
  - scripts/gate-mutate.mjs
  - docs/27-开发与集成手册.md
  - docs/35-ui-evolve-UI设计与扩展规范手册.md
  - docs/42-ui-evolve-顶栏Git工作区概览方案.md
  - docs/00-文档索引.md
  - docs/tasks/2026-12-08-topcard-git-overview.md
  - docs/handover/entries/**
forbidden_files:
  - packages/core/**
  - packages/skill-evolve/**
  - packages/mcp-evolve/**
  - packages/ui-evolve/lib/gutter.js
  - docs/01*.md
  - docs/02*.md
  - docs/03*.md
  - docs/04*.md
  - docs/05*.md
  - docs/06*.md
  - docs/07*.md
  - docs/08*.md
  - docs/09*.md
  - docs/10*.md
  - docs/11*.md
  - docs/12*.md
  - docs/13*.md
  - docs/14*.md
  - docs/15*.md
  - docs/16*.md
  - docs/17*.md
  - docs/18*.md
  - docs/19*.md
  - docs/20*.md
  - docs/21*.md
  - docs/22*.md
  - docs/23*.md
  - docs/24*.md
  - docs/25*.md
  - docs/26*.md
  - docs/handover/01-status.md
  - docs/handover/02-decisions.md
  - docs/handover/03-defects.md
  - docs/handover/04-reviews.md
---

# 新增顶栏 Git 工作区概览（总结/快捷/Git 三段互斥与按需只读探测）

## 1. 目标与验收判据（Q4）

- **问题 / 目标**：按已定稿方案 [`docs/42-ui-evolve-顶栏Git工作区概览方案.md`](../42-ui-evolve-顶栏Git工作区概览方案.md)（已拍板 **D1-A～D5-A**）与原型 [`docs/prototypes/42-ui-evolve-git-overview.html`](../prototypes/42-ui-evolve-git-overview.html)，将顶部吸顶主卡扩展为 `总结 | 快捷 | Git` 三段互斥切换，并在 `packages/ui-evolve` 新增按需只读探测模块 `git-overview.js` 与 `GET|HEAD /api/ui-evolve/git` 路由，实现 Qoder 极简 3 行工作区概览、展开文件/提交清单、点击右栏预览与轻量草稿协作入口。
- **可验证判据**：
  1. `topCard !== 'recap'` 时 `panelSummary` 自动派生为 `false`，停留在 `总结`/`快捷` 时 `/api/ui-evolve/git` 与后端 `git` 子进程调用次数恒为 `0`；
  2. 切入 `Git` 后 `≤ 250 ms` 内渲染完整工作区概览（2s TTL + single-flight + 15s 超时冷却、`GIT_OPTIONAL_LOCKS=0`、`shell: false`、`-c core.quotepath=false`）；
  3. `220 / 300 / 460 px` 三档宽度 × 浅/深双主题 × `reducedMotion` 下三段分段器与内容零折行、零溢出、零 `innerHTML`；
  4. `npm run gate:fast` 全绿（`perf-budget.mjs` 退出码 `0`、`/panel` 载荷与 `stat` 零增长），`npm run gate:mutate -- --changed` 0 survived / 0 not applied / 0 crashed，一次性独立审查子代理 `bounded-diff-code-review` 收敛 `0 P0 / 0 P1 / 0 P2`，重启宿主完成真机验收。
- **明确不做**：不做完整 Git GUI（diff hunk/Stage/Unstage/Discard/直接 Commit/Push/Checkout）、不做远端 PR 轮询、不做多仓扫描、不改 `/panel` 载荷、不改 `STATE_VERSION = 4`、不用 `localStorage`。

## 2. 涉及注册点（docs/27 §7）

- [ ] 无新增注册点
- [x] 涉及注册点（开发 Agent 实施时需同步更新 `docs/27-开发与集成手册.md` §3 & §7）：
  - `registration:routes`：新增 `git`（`GET|HEAD /api/ui-evolve/git`）
  - `registration:config-ui`：扩展 `topCard` 说明（新增 `'git'` 值与 `topCard !== 'recap'` 派生规则）
  - `registration:mutation-suites`（同步 `docs/27` §3 & `scripts/gate-mutate.mjs` & `test/mutations.test.mjs`）：新增 `scripts/mutate-git.mjs`

## 3. 验证矩阵（Verification Matrix）

- [x] 方案与原型定稿（`docs/42` 已锁定 D1-A～D5-A，原型 `docs/prototypes/42-ui-evolve-git-overview.html` 完成，`docs.test.mjs` 74 passed）
- [x] Stage 1：后端 `git-overview.js` + `node test/run.mjs git-overview`（140 passed）
- [x] Stage 2：配置 / 偏好 / 路由接线 + `node test/run.mjs api panel-prefs warm`（567 / 42 / 34 passed）
- [x] Stage 3：客户端三段顶栏 + `<GitTopCard />` + 设置联动 + `node test/run.mjs client tokens`（1448 / 7 passed）
- [x] `npm run gate:fast`（**6140 passed / 0 failed**，`perf-budget`：`0`，`/panel` 载荷与状态文件零增长）
- [x] `npm run gate:mutate -- --changed`（8 套受影响变异 0 逃逸；`scripts/mutate-git.mjs` 44 锚点 44 killed）
- [x] `bounded-diff-code-review`（一次性独立子代理，并发 ≤3；首轮 8 单元 1 P1 / 4 P2 / 12 P3，其后验收反馈 1 P0 / 4 P2，全部 P0/P1/P2 已 fixed，delta 复核 NO NEW P0/P1）
- [x] 宿主重启 + 真机验收（remote-web-ui 配对浏览器，真实仓库会话 `session-4e06e53e`，工作目录 `F:\dsh-plugin\dsh-skill-evolve`）：
  - 冷切换 `总结 → Git`：**204 ms** 出现仓库名/分支/变更汇总（单次 `/git`，无 `refresh=1`），阈值 250 ms；
  - 切回 `总结` 后 2 s 窗口内 `/git` 请求 **0** 次，卡片卸载；再切回 `Git` 恰好 **1** 次挂载读；
  - `220 px`：`data-narrow="true"`、分类明细 `display:none`、`+1852 / -83` 仍可见、三段器 121×25 单行、`.dsse-top-switch` 与 `.dsse-git-summary` 的 `scrollWidth === clientWidth`（零横向溢出）；
  - 展开态：24 个文件行 / 5 条提交、行 `role="button"` 且可打开；`300 px` 恢复 `data-narrow="false"` 与分类明细；
  - **P0 复核**：设置弹层 `.dsse-layer` 尺寸 `1422×804`（整视口）、对话框宽 562 px 居中，不再被监视列宽约束。
- [x] 分片台账已写入 `docs/handover/entries/` 并运行 `npm run handover:build`

## 4. Handoff Note（给下一个 Agent）

- **已完成**：
  - 调研并核实宿主先例（`dsh-workspace-changes/src/git.ts`、`dsh-experimental-client-ui-forge`、`dsh-client-ui-deliverables`）与本机 `git` 并行耗时（60–90 ms）；
  - 定稿技术方案 [`docs/42-ui-evolve-顶栏Git工作区概览方案.md`](../42-ui-evolve-顶栏Git工作区概览方案.md)（D1-A～D5-A）与离线可交互原型 [`docs/prototypes/42-ui-evolve-git-overview.html`](../prototypes/42-ui-evolve-git-overview.html)；
  - **四阶段全部实施并完成验收闭环**：`lib/git-overview.js`（只读探测 + 2s TTL + single-flight + 15s 冷却）、`GET|HEAD /api/ui-evolve/git`、`topCard` 三值枚举与「非 `recap` 停摘要」派生、`client.js` 三段顶栏与 `<GitTopCard />`、`scripts/mutate-git.mjs`（44 锚点）；
  - 验收反馈发现 1 P0 + 4 P2 均已修复并由全新 delta 子代理复核通过（见 [`2026-12-08-defect-git-card-acceptance.md`](../handover/entries/2026-12-08-defect-git-card-acceptance.md)）；
  - `gate:fast` **6140 passed / 0 failed**（`perf-budget` 退出码 0）；`gate:mutate --changed` 8 套 44+ 锚点 0 逃逸；宿主重启真机复核通过；
  - 台账：[`2026-12-08-status-topcard-git-overview.md`](../handover/entries/2026-12-08-status-topcard-git-overview.md)、[`2026-12-08-review-topcard-git-overview.md`](../handover/entries/2026-12-08-review-topcard-git-overview.md)、[`2026-12-08-defect-git-card-acceptance.md`](../handover/entries/2026-12-08-defect-git-card-acceptance.md)。
- **未完成 / 阻塞点**：
  - 无（P3 项按 `bounded-diff-code-review` 规范只记不修，详见审查台账）。
- **下一步第一条动作**：
  - 任务已结项并显式提交推送至 `origin/master`。
