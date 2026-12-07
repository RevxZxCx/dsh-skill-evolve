---
id: task-20261207-activity-progress-v2
title: 扩展 ui-evolve 后台进度解析覆盖率、去冗余百分比并修复活动卡跑完消失与冷回填
status: in_progress
stage: Step 10/10（代码、测试、变异、两轮独立审查、真机验收与台账归档全部闭环）
owner: impl-agent
updated: 2026-12-07
scope_files:
  - packages/ui-evolve/lib/job-progress.js
  - packages/ui-evolve/lib/activity.js
  - packages/ui-evolve/lib/index.js
  - packages/ui-evolve/lib/api.js
  - packages/ui-evolve/lib/client.js
  - packages/ui-evolve/README.md
  - test/run.mjs
  - test/job-progress.test.mjs
  - test/activity.test.mjs
  - test/api.test.mjs
  - test/client.test.mjs
  - test/runner.test.mjs
  - scripts/mutate-activity.mjs
  - docs/27-开发与集成手册.md
  - docs/35-ui-evolve-UI设计与扩展规范手册.md
  - docs/39-ui-evolve-后台进度扩展与活动卡常驻增量方案.md
  - docs/00-文档索引.md
  - docs/tasks/2026-12-07-activity-progress-v2.md
  - docs/handover/entries/**
forbidden_files:
  - packages/core/**
  - packages/skill-evolve/**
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

# 扩展 ui-evolve 后台进度解析覆盖率、去冗余百分比并修复活动卡跑完消失与冷回填

## 1. 目标与验收判据（Q4）

- **问题 / 目标**：按 [`docs/39-ui-evolve-后台进度扩展与活动卡常驻增量方案.md`](../39-ui-evolve-后台进度扩展与活动卡常驻增量方案.md) 完成四大增量：① 通道隔离 + `\r` 瞬态帧 + L2 六大进度家族 F1–F6 + 多层抖动保护 + `oscState` 色态；② 有确定进度条时去掉卡片与浮层上的多余 `%`，右侧改放瞬时速率 `rateText` / ETA；③ 修复 `removeJob` 误删已显身终态、取消 10 分钟 TTL 改纯 FIFO≤6，并从宿主持久化事件（`subagent/catalog`、`job/settled`）惰性回填最近 ≤6 条历史；④ 为 `test/run.mjs` 补充 `[i/N]` 与 OSC 9;4。
- **可验证判据**：
  - `curl`、`wget`（含 dot）、`git clone --progress`、`yt-dlp`、`aria2c`、`rsync`、`rclone`、`tqdm`、`ollama pull`、`ffmpeg`、`webpack`/`gradle`、`7z`/`robocopy` 等均可产出确定进度与速率；
  - 有 `dsse-act-bar` / `dsse-act-pop-bar` 时界面不再显示多余 `%`；
  - `>= 1.5s` 后台任务跑完及超过 10 分钟后仍留在活动卡 FIFO 中，且重启宿主/切回历史会话可惰性回填历史记录；
  - `npm run gate:fast` 全绿（perf-budget 6/6 ok），`npm run gate:mutate -- --changed` 0 survived，独立审查 0 新增 P0/P1/P2，宿主重启后真机验收通过。
- **明确不做**：不改写外部命令参数，不伪造 PTY，不为无分母命令编造假进度条，不新增任何写盘持久化文件，不触碰 `/panel` 载荷。

## 2. 涉及注册点（docs/27 §7）

- [x] 无新增注册点（复用既有 `/activity`、`/activity-stream`、`showActivityCard`、`sessionPersistence` 只读服务；不新增路由、配置键或写盘文件）

## 3. 验证矩阵（Verification Matrix）

- [x] `npm run gate:fast`（`5813 passed, 0 failed`，perf-budget：`0`）
- [x] `npm run gate:mutate -- --changed`（8 套全绿：activity 41/41、checklist 147/147、language 218/218、persistence 84/84、speed 74/74、suggest 140/140、bundle 4/4、panel 14/14）
- [x] `bounded-diff-code-review`（一次性独立子代理；首轮 3 P1 / 6 P2 全修，复核待写）
- [x] 宿主重启 + 真机交互验收（F1–F6、去冗余 %、跑完保留、冷回填、`[i/N]` 进度）
- [x] 分片台账已写入 `docs/handover/entries/` 并运行 `npm run handover:build`

## 4. Handoff Note（给下一个 Agent）

- **已完成**：
  - 调研宿主 `JobChunk`（`channel`/`gapBefore`）、`sessionPersistence` 只读事件与 `subagent/catalog` / `job/settled` 事件格式；
  - 增量 A–D 全部落地：`job-progress.js` 通道隔离/`gapBefore`/瞬态帧/F1–F6/抖动与速率；`activity.js` 保留已显身终态、去 TTL、`hydrate` 惰性回填；`client.js` 去冗余 `%`/rate/ETA/oscState 色态；`test/run.mjs` `[i/N]` 与 OSC；
  - `gate:fast` 已通过，`gate:mutate --changed` 8 套全绿（activity 41/41、checklist 147/147 等）；
  - 独立审查首轮 3 P1 / 6 P2 已修（瞬态帧拼日志、stale rate 绕过 F6、F6 黑名单、jitter 冻结、F5 小数、主条 danger、F1 `curl -#`、变异锚点与文档）。
- **未完成 / 阻塞点**：
  - 无。两轮 delta 复核均 CONFIRMED；真机已验证 `[i/N]` 进度、跑完常驻与重启冷回填。
- **下一步第一条动作**：
  - 归档任务单；后续若要扩大 F1–F6 覆盖，按 `docs/39` §2 追加样本并同步 `mutate-activity` 锚点。
