---
id: task-20261208-activity-host-alignment
title: 修复 ui-evolve 活动卡普通前台命令误留存与冷回填过宽问题（对齐宿主 JobListAction 规则 B）
status: in_progress
stage: Step 10/10（代码、测试、变异、独立审查、真机验收与台账归档全部闭环）
owner: impl-agent
updated: 2026-12-08
scope_files:
  - packages/ui-evolve/lib/activity.js
  - packages/ui-evolve/README.md
  - test/activity.test.mjs
  - scripts/mutate-activity.mjs
  - test/mutations.test.mjs
  - docs/27-开发与集成手册.md
  - docs/35-ui-evolve-UI设计与扩展规范手册.md
  - docs/40-ui-evolve-活动卡后台任务准入与宿主对齐修复方案.md
  - docs/00-文档索引.md
  - docs/tasks/2026-12-08-activity-host-alignment.md
  - docs/handover/entries/**
forbidden_files:
  - packages/core/**
  - packages/skill-evolve/**
  - packages/ui-evolve/lib/gutter.js
  - packages/ui-evolve/lib/client.js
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

# 修复 ui-evolve 活动卡普通前台命令误留存与冷回填过宽问题（方案 B）

## 1. 目标与验收判据（Q4）

- **问题 / 目标**：按 [`docs/40-ui-evolve-活动卡后台任务准入与宿主对齐修复方案.md`](../40-ui-evolve-活动卡后台任务准入与宿主对齐修复方案.md) 落实方案 B，镜像宿主 `JobListAction` 规则：① 实时态识别显式 `run_in_background: true` 跳过 `1.5s` 前台防抖，普通前台 `bash`/`pwsh` 仍保持 `1.5s` 防抖；② 严格遵守宿主 `removed` 事件，`awaited: true` 的前台命令结束即从卡片移出（不闪烁、不留历史），只有真后台任务（`run_in_background: true`、超时 `promoted`、`workflow`、`pty-send`）与子代理常驻 FIFO≤6；③ 冷回填 `hydrate` 联合 `tool/call` 与 `tool/result` 精确识别真后台 `bash`/`pwsh`，彻底过滤普通前台长命令。
- **可验证判据**：
  - 普通前台 `bash`/`pwsh` 运行 `> 1.5s` 临时显示并在结束收到 `removed` 后立刻移除，重启冷回填不再出现；
  - `run_in_background: true` / `promoted` / `workflow` / `pty-send` 与子代理完成后留在 FIFO≤6 且重启可惰性回填；
  - `npm run gate:fast` 全绿（perf-budget 6/6 ok），`npm run gate:mutate -- --changed` 0 survived，一次性独立子代理 `bounded-diff-code-review` 0 新增 P0/P1/P2，宿主重启真机验收通过。
- **明确不做**：不改动 `client.js` / `job-progress.js` / `index.js` / `api.js`，不新增写盘文件或注册点，不改变外部命令参数。

## 2. 涉及注册点（docs/27 §7）

- [x] 无新增注册点（复用既有 `session/event`、`jobs.events` 与只读 `sessionPersistence`；仅在活文档补记 `tool/call` / `job/registered` 事件说明与 `mutate-activity` 锚点数）

## 3. 验证矩阵（Verification Matrix）

- [x] `npm run gate:fast`（5870 passed / 0 failed，perf-budget 0）
- [x] `npm run gate:mutate -- --changed`（`mutate-activity` 52/52，0 survived）
- [x] `bounded-diff-code-review`（一次性独立子代理；0 P0/P1、2 P2 已修，delta 复核 CONFIRMED）
- [x] 宿主重启 + 真机交互验收（前台 5s：前 1.5s 隐藏→运行中显现→结束即消失→重启不回填；显式后台：运行中可见→结束常驻→重启回填）
- [x] 分片台账已写入 `docs/handover/entries/` 并运行 `npm run handover:build`

## 4. Handoff Note（给下一个 Agent）

- **已完成**：
  - 查明宿主前台 `removed`、显式 `run_in_background: true`、`promoted` 与 `job/settled` 持久化契约；
  - `activity.js` 实现方案 B：`tool/call`/`job/registered` 关联显式后台、removed 无条件删除、`awaited` 延迟 bump 防闪帧/防漏唤醒、hydrate 用 `tool/call`/`tool/result` 标记过滤前台 shell；
  - `test/activity.test.mjs` 覆盖 1.5s reveal、显式后台 0ms、removed、promoted、冷回填三态与集合上限；`mutate-activity` 52 锚点；
  - `gate:fast` 5870/0，`gate:mutate --changed` 全绿；独立审查 0 P0/P1、2 P2 修复后 delta CONFIRMED；
  - 真机：前台 5s 前 1.5s 隐藏→运行中显现→结束即消失→重启不回填；显式后台运行中可见→结束常驻→重启回填。
- **未完成 / 阻塞点**：
  - 无。
- **下一步第一条动作**：
  - 归档任务单。
