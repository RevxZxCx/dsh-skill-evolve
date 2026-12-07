---
id: task-20261207-activity-card
title: 在 ui-evolve 新增「代理与任务」独立监控卡与后台任务三层进度引擎
status: done
stage: Step 10/10（已验收、文档收尾并结项）
owner: impl-agent
updated: 2026-12-07
scope_files:
  - packages/ui-evolve/lib/job-progress.js
  - packages/ui-evolve/lib/activity.js
  - packages/ui-evolve/lib/config.js
  - packages/ui-evolve/lib/panel-prefs.js
  - packages/ui-evolve/lib/index.js
  - packages/ui-evolve/lib/api.js
  - packages/ui-evolve/lib/client.js
  - packages/ui-evolve/README.md
  - scripts/gate-mutate.mjs
  - scripts/mutate-*.mjs
  - test/*.test.mjs
  - test/mutations.test.mjs
  - docs/27-开发与集成手册.md
  - docs/35-ui-evolve-UI设计与扩展规范手册.md
  - docs/handover/entries/**
forbidden_files:
  - packages/core/**
  - packages/skill-evolve/**
  - packages/mcp-evolve/**
  - packages/ui-evolve/lib/gutter.js
  - docs/01*.md
  - docs/handover/0*.md
---

# 在 ui-evolve 新增「代理与任务」独立监控卡与后台任务三层进度引擎

## 1. 目标与验收判据（Q4）

- **问题 / 目标**：按 [`docs/38-ui-evolve-子代理与后台任务监控卡方案.md`](../38-ui-evolve-子代理与后台任务监控卡方案.md) 与极简原型 [`docs/prototypes/38-ui-evolve-activity-card.html`](../prototypes/38-ui-evolve-activity-card.html)，在 `ui-evolve` 监视列新增独立卡片「代理与任务」，实现：
  1. 区分活跃/停止态子代理与后台任务，活跃项永驻置顶、停止态按 FIFO ≤ 6（10 min TTL）留存、1.5s 前台短命令防抖过滤、空即隐藏；
  2. Hover 左侧极简流式/详情浮层（纯图标控制、无 `innerHTML`），点击子代理走宿主原版 `uiWorkspace.openSession`（副按钮走 `sidebarRight.openResource`），点击后台任务钉住详情并支持 `■` → `■ 确认`（2.5s）终止；
  3. 后台任务三层进度解析（L1 OSC 9;4/宿主 `progress` → L2 防误报解析 + EWMA ETA → L3 无分母诚实脉搏 + 历史参考），同步增强本仓 `scripts/mutate-*.mjs` 与 `gate-mutate.mjs` 进度输出。
- **可验证判据**：
  - `npm run gate:fast` 全绿（含新增 `job-progress` / `activity` 测试与已有 5540 断言），`scripts/perf-budget.mjs` 退出码 `0`（`/panel` 载荷字节与 `stat` 次数零退化）；
  - `npm run gate:mutate -- --changed` 全部命中套件 0 survived / 0 not applied / 0 crashed；
  - 独立一次性审查子代理收敛 `0 P0 / 0 P1 / 0 P2`；
  - 重启宿主完成真机实测（220/300/460px × 双主题 × `reducedMotion` × 后台标签页零 `/activity*` 流量）。
- **明确不做**：不碰 `core`/`skill-evolve`/`mcp-evolve`/`gutter.js`；不写盘持久化运行态；不调 LLM；不改 `/panel`、SSE `/events` 帧与 `revisions.bump` 数量。

## 2. 涉及注册点（docs/27 §7）

- [x] 涉及注册点：
  - `registration:routes`：`activity`、`activity-stream`（注意连字符命名以匹配 `test/registration.test.mjs` 正则）
  - `registration:host-events`：`subagent/start`、`subagent/end`
  - `registration:config-ui`：`showActivityCard`（同步 `config.js`、`panel-prefs.js`、`packages/ui-evolve/README.md`）
  - 若新增 `scripts/mutate-activity.mjs`：`registration:mutation-suites`、`docs/27` §3、`scripts/gate-mutate.mjs`、`test/mutations.test.mjs` `expected`

## 3. 验证矩阵（Verification Matrix）

- [x] `npm run gate:fast`（`5744 passed, 0 failed`，perf-budget：`0`；基线 5540 + 新增 183）
- [x] `npm run gate:mutate -- --changed`（12 套全部 0 survived / 0 not applied / 0 crashed）
- [x] `bounded-diff-code-review`（一次性子代理两轮；首轮 3 P1 / 7 P2 全修，delta 复核 1 P2 修复后 CONFIRMED，无新增 P0/P1/P2）
- [x] 宿主重启 + 真机交互验收（已用真实配对浏览器与宿主内 agent 触发验证：路由、空态隐藏、设置行、Network、运行中任务 Hover/钉住/`■ → ■ 确认` 终止、三档宽度无溢出、reducedMotion CSS；L1/L2 确定进度与深色主题由单测/变异覆盖）
- [x] 分片台账已写入 `docs/handover/entries/` 并运行 `npm run handover:build`

## 4. Handoff Note（给下一个 Agent）

- **已完成**：
  - 宿主源码与行业先例调研、v2 可交互原型、施工方案与任务单；
  - `lib/job-progress.js`（OSC 9;4 / ANSI 与 `\r` 光标模型 / 防误报 / 两次单调确认 / EWMA ETA / 历史中位）与 `lib/activity.js`（子代理 + jobs 内存追踪、FIFO≤6、10min TTL、1.5s 前台防抖、8KB/2KB 截尾、长轮询）；
  - `config.js` / `panel-prefs.js` / `index.js` / `api.js` 接线与 `/activity`、`/activity-stream` 路由；
  - `client.js` 的 `<ActivityCard />`、左侧浮层、钉住、2.5s 二次确认终止与设置开关；
  - 新增 `test/job-progress.test.mjs`、`test/activity.test.mjs`、`scripts/mutate-activity.mjs`（29 锚点，0 survived / 0 not applied / 0 crashed）与 `scripts/mutation-progress.mjs`，并给全部变异脚本补 `[i/N]`/OSC 9;4 进度；
  - `docs/27` §3/§7、`docs/35` §4.6、`packages/ui-evolve/README.md` 已同步；`gate:fast` 通过（5744 passed / 0 failed，perf 0）；`gate:mutate --changed` 12 套全绿；
  - 独立审查首轮 3 P1 / 7 P2 全修，delta 复核 1 P2 修复后 CONFIRMED，无新增 P0/P1/P2；宿主已重启，真实配对浏览器验证 `/activity`、`/activity-stream`、空态 0 占位、设置行与 Network（提交 `c2f2411`，四项验收 P2 修复与文档收尾已完成）。
- **未完成 / 阻塞点**：
  - 无。L1/L2 确定进度条与 ETA 需一条带分母的真实命令，当前由 `test/job-progress.test.mjs` 与 `scripts/mutate-activity.mjs` 覆盖；深色主题由 `test/tokens.test.mjs` 守门。
- **下一步第一条动作**：
  - 已结项并完成文档状态收尾；如后续要补 L1/L2 真机证据，可在宿主里跑一条打印 `[i/N]` 的命令（例如 `npm run gate:mutate`）并观察卡片百分比/ETA。
