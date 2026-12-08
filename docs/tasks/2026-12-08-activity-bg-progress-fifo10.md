---
id: task-20261208-activity-bg-progress-fifo10
title: 将活动卡任务进度改为整行品牌蓝背景填充（适中浓度+前沿亮线）并将 FIFO 扩至 10 条
status: done
stage: Step 10/10（代码、单测、变异、独立审查、活文档、台账与宿主重启后的 remote-web-ui 真机验收全部闭环）
owner: impl-agent
updated: 2026-12-08
scope_files:
  - packages/ui-evolve/lib/client.js
  - packages/ui-evolve/lib/activity.js
  - packages/ui-evolve/README.md
  - test/client.test.mjs
  - test/activity.test.mjs
  - scripts/mutate-activity.mjs
  - docs/27-开发与集成手册.md
  - docs/35-ui-evolve-UI设计与扩展规范手册.md
  - docs/41-ui-evolve-活动卡整行背景进度条与FIFO扩容方案.md
  - docs/00-文档索引.md
  - docs/tasks/2026-12-08-activity-bg-progress-fifo10.md
  - docs/handover/entries/**
forbidden_files:
  - packages/core/**
  - packages/skill-evolve/**
  - packages/ui-evolve/lib/gutter.js
  - packages/ui-evolve/lib/job-progress.js
  - packages/ui-evolve/lib/index.js
  - packages/ui-evolve/lib/api.js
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

# 将活动卡任务进度改为整行品牌蓝背景填充（适中浓度+前沿亮线）并将 FIFO 扩至 10 条

## 1. 目标与验收判据（Q4）

- **问题 / 目标**：按 [`docs/41-ui-evolve-活动卡整行背景进度条与FIFO扩容方案.md`](../41-ui-evolve-活动卡整行背景进度条与FIFO扩容方案.md) 完成两项增量：① 在 `client.js` 中把活动卡行内 `.dsse-act-bar` 替换为整行背景填充 `.dsse-act-bg` / `.dsse-act-bg-fill`（品牌主色 `color-mix` 适中浓度 11%–19%、保留 1.5px 前沿亮线、支持 warning/danger 色态及 hover/pinned 共存，Hover 浮层保留 `.dsse-act-pop-bar`）；② 在 `activity.js` 中将 `MAX_SETTLED_FIFO` 由 `6` 调为 `10`。
- **可验证判据**：
  - 确定进度运行行含 `data-determinate="true"` 与 `.dsse-act-bg-fill`，无 `.dsse-act-bar`，浮层仍含 `.dsse-act-pop-bar-fill`；
  - `MAX_SETTLED_FIFO === 10`，超过 10 条停止态按完成时间淘汰最旧记录；
  - `npm run gate:fast` 全绿（含 `tokens.test.mjs`、`perf-budget`），`npm run gate:mutate -- --changed` 0 survived，一次性独立子代理 `bounded-diff-code-review` 0 新增 P0/P1/P2，宿主重启真机验收通过。
- **明确不做**：不改动 `job-progress.js`、`index.js`、`api.js`、`gutter.js`，不新增配置键/路由/写盘文件，不为纯样式新增变异锚点。

## 2. 涉及注册点（docs/27 §7）

- [x] 无新增注册点（复用既有活动卡组件、`/activity` 与 `MAX_SETTLED_FIFO` 常量）

## 3. 验证矩阵（Verification Matrix）

- [x] `npm run gate:fast`（实测基线：`5876 passed, 0 failed`，perf-budget：`0`）
- [x] `npm run gate:mutate -- --changed`（5 套件全绿：`mutate-activity` / `mutate-checklist-panel` / `mutate-suggest` / `mutate-speed` / `mutate-bundle`，0 survived / 0 not applied / 0 crashed）
- [x] `bounded-diff-code-review`（一次性独立子代理审查，**0 findings / PASS**，见 [`R-20261208`](../handover/entries/2026-12-08-review-activity-bg-progress-fifo10.md)）
- [x] 宿主重启 + 真机交互验收（经 remote-web-ui 配对入口：10 条停止态历史、整行 11%→19% 品牌蓝 + 1.5px 前沿线、`62%` 宽度、L3/子代理/停止态无填充、浮层 3px 细条保留；详见 [`S-20261208`](../handover/entries/2026-12-08-status-activity-bg-progress-fifo10.md)）
- [x] 分片台账已写入 `docs/handover/entries/` 并运行 `npm run handover:build`

## 4. Handoff Note（给下一个 Agent）

- **已完成**：
  - 原型 [`docs/prototypes/41-ui-evolve-row-bg-progress.html`](../prototypes/41-ui-evolve-row-bg-progress.html) 与方案 [`docs/41`](../41-ui-evolve-活动卡整行背景进度条与FIFO扩容方案.md) 定稿（锁定：适中浓度 + 1.5px 前沿亮线 + 保留浮层 3px 细进度条）；
  - `client.js`：`data-determinate` + `.dsse-act-bg/.dsse-act-bg-fill` 整行填充（11%→19%、5% 轨道、`1.5px` 前沿线、warning/danger、hover/pinned 共存、reduced-motion），删除旧 `.dsse-act-bar*`，浮层细条未动；
  - `activity.js`：`MAX_SETTLED_FIFO` 6 → 10（含注释）；
  - 单测：`client.test.mjs` 新断言 + `activity.test.mjs` FIFO 用例与常量断言；`mutate-activity.mjs` 文案同步；
  - 门禁：`gate:fast` **5876 passed / 0 failed**；`gate:mutate -- --changed` **5 套件 0 survived**；独立审查 **0 findings / PASS**；
  - 文档：`docs/27` §7、`docs/35` §4.6、包 README、`docs/41` §5、`docs/00`、审查分片 [`R-20261208`](../handover/entries/2026-12-08-review-activity-bg-progress-fifo10.md)。
- **未完成 / 阻塞点**：
  - 无。真机验收已闭环（宿主已重启，remote-web-ui 配对入口实测）。
  - 环境备注：`npm run verify:live` 在本机返回 **401 `error.auth.required`**（宿主 admission 拒绝脚本本地签发的 cookie），与本次改动无关；需要时由用户用 `/review` 或 remote-web-ui 入口复核。
  - P3（只记）：`packages/ui-evolve/lib/api.js:1139` 注释仍写「last six things」，该文件属本任务 `forbidden_files`，留给下次触碰 `api.js` 时改 ten。
- **下一步第一条动作**：
  - 按显式文件列表 `git add` 并提交（`feat(ui-evolve): 活动卡整行背景进度条与 FIFO=10`），推送后任务结项。
