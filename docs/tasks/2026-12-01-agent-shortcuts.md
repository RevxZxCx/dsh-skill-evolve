---
id: task-20261201-agent-shortcuts
title: 让模型把本轮可复用的动作固化进「会话建议带」
status: awaiting_live_verify
stage: Step 10/10（代码、测试、变异、两轮独立审查、P3 收尾、灰带六项真机验收均已闭环；仅剩「被要求 → 进用户栏」一次真机确认）
owner: impl-agent
updated: 2026-12-02
scope_files:
  - packages/ui-evolve/lib/session-state.js
  - packages/ui-evolve/lib/transcript.js
  - packages/ui-evolve/lib/quick-actions-tool.js
  - packages/ui-evolve/lib/api.js
  - packages/ui-evolve/lib/index.js
  - packages/ui-evolve/lib/config.js
  - packages/ui-evolve/lib/client.js
  - packages/ui-evolve/README.md
  - docs/00-文档索引.md
  - docs/27-开发与集成手册.md
  - docs/28-性能审查手册.md
  - test/agent-shortcuts.test.mjs
  - test/session-state.test.mjs
  - test/api.test.mjs
  - test/client.test.mjs
  - test/index.test.mjs
  - test/quick-actions-tool.test.mjs
  - test/persistence.test.mjs
  - test/mutations.test.mjs
  - scripts/mutate-persistence.mjs
  - scripts/mutate-language-and-files.mjs
  - scripts/mutate-checklist-panel.mjs
  - test/command-shortcuts.test.mjs
  - docs/30-快捷操作方案.md
  - docs/33-命令重复提醒与预算分流方案.md
  - docs/prototypes/30-quick-actions.html
  - docs/handover/entries/2026-12-01-decision-agent-shortcuts.md
forbidden_files:
  - packages/core/**
  - packages/skill-evolve/**
  - packages/mcp-evolve/**
  - packages/ui-evolve/lib/gutter.js
  - packages/ui-evolve/lib/client.js（仅允许改快捷方式卡一段；内联几何块禁止手改）
  - docs/01-调研报告.md
  - docs/02-可行性分析.md
  - docs/03-Hermes与开源生态补充.md
  - docs/04-开源实现横向对比.md
  - docs/05-设计方案.md
  - docs/06-代码审查与修改建议.md
  - docs/07-方案评价与升级路线.md
  - docs/08-拆分解耦方案.md
  - docs/09-Qoder产出文件机制逆向.md
  - docs/10-产出文件卡改造方案.md
  - docs/11-侧栏与面板机制逆向.md
  - docs/12-技能自进化机制逆向.md
  - docs/13-阶段总结与待决策清单.md
  - docs/14-侧栏分区全清单与显示逻辑.md
  - docs/15-上一轮总结卡优化建议.md
  - docs/16-上一轮总结卡定稿方案.md
  - docs/17-上一轮总结卡开发spec.md
  - docs/18-产出卡对齐Qoder方案.md
  - docs/19-产出采集缺口ABC方案.md
  - docs/20-产出卡噪声计数与降级.md
  - docs/21-产出卡投入与回报反思.md
  - docs/22-Qoder产出卡数据链逆向.md
  - docs/23-Qoder任务监控侧栏产出区逆向.md
  - docs/24-产出文件卡重定为交付文档.md
  - docs/25-产出卡性能审查报告.md
  - docs/26-产出文件采集通道完整方案.md
  - docs/29-下一轮提示词建议方案.md
  - docs/30-快捷操作方案.md
  - docs/31-代码审查提示词模板.md
  - docs/handover/01-status.md
  - docs/handover/02-decisions.md
  - docs/handover/03-defects.md
  - docs/handover/04-reviews.md
---

# 让模型把本轮可复用的动作固化进「会话建议带」

方案：[`docs/32-会话快捷方式自动固化方案.md`](../32-会话快捷方式自动固化方案.md)。
本任务单只负责「已确认后的施工与验证」，方案本身不在本单里改。

## 1. 目标与验收判据（Q4）

- **问题 / 目标**：`create_shortcut` 现在写进用户的 `quick-actions.json`、占 19 格预算，且没有任何提示让模型想起来调用。目标是把模型侧的写入改成**本会话的灰色建议带**（≤5 格、FIFO 淘汰、不占用户预算），并让「看到灰色建议 → 点编辑 → 选择固化到全局/当前工作区」成为唯一进入用户版面的路径。
- **可验证判据**：一轮交付了文件并调用 `create_shortcut` 之后，本会话灰带出现该条目、**用户区计数不变**；切到另一会话看不到它；重启宿主后仍在；点「固化到当前工作区」后灰带 -1、用户区 +1，且 `quick-actions.json` 增量 ≤ 400 B；`state-file-bytes` ≤ 65,536 B；提示只在触发回合出现（非触发回合 `text === ''`）。
- **明确不做**：规则派生（C）、`file` kind、回合末尾额外模型调用（D）、跨会话共享、候选审核队列、自动写入用户版面（见方案 §6）。

## 2. 涉及注册点（docs/27 §7）

- [ ] 无新增注册点
- [x] 涉及注册点：
  - **工具** `create_shortcut`（`packages/ui-evolve/lib/quick-actions-tool.js`）——落点改会话段，参数去掉 `scope`
  - **路由** `/quick-actions`（`packages/ui-evolve/lib/api.js`）——GET 增 `agent` 段、POST 增 `promote`/`seen`/`drop`
  - **配置键（ui-evolve）** 新增 `agentShortcuts`（8 → 9）
  - **状态文件** `sessions/<id>.json` 新增 `shortcuts`，`STATE_VERSION` 3 → 4
  - **提示上下文** 新增 `ui-evolve:shortcut-hint`（`order: 122`，`skill-evolve` 占 121）
  - **推帧点**：`promote`/`drop`/`seen` 走路由，沿用 `panelBump`；不新增 `revisions.bump` 调用点

## 3. 验证矩阵（Verification Matrix）

- [x] `npm run gate:fast`（基线：`4958/0` → 本次 `4972/0` 后又被新测试提高；perf-budget：`exit 0`）
- [x] `npm run gate:mutate -- --all`：187/187、141/141、70/70、69/69、141/141、4/4、14/14、15/15 全 killed；`mutate-guards` 的 3 个 SURVIVED 是既有基线（`gutter.js` 未动）
- [x] `bounded-diff-code-review`：6 个一次性子代理（存储读写/工具/路由/接线/客户端/文档），1 P1 + 10 P2 已修并复跑全量，12 P3 只记（`R-20261201-agent-shortcuts`）
- [ ] 宿主重启 + `npm run verify:live`（真机证据：`/quick-actions` 的 `agent` 段、灰带出现、固化、跨会话隔离、重启存活）——**需要用户重启宿主**
- [x] 分片台账：`D-20261201-agent-shortcuts`、`R-20261201-agent-shortcuts`、`S-20261201-agent-shortcuts`，已 `npm run handover:build`

## 4. Handoff Note（给下一个 Agent）

- **已完成**：
  - 方案 `docs/32` 六段 + Q1–Q4 + 注册点 + 测试计划（2026-12-01）
  - 真实数据实测：264 个会话状态文件 / 1.37 MB；86 个有交付行、平均 7.03 行；`/panel` 18,076 B；`quick-actions.json` 1,207 B
- **已完成（本轮）**：
  - 存储：`STATE_VERSION` 3→4、`shortcuts` 字段、`PATH_VERSIONS` 门控、FIFO 淘汰、四个方法（`test/agent-shortcuts.test.mjs` 56 条）
  - 工具：`create_shortcut` 只写会话段、去 `scope`、每轮 ≤2、用户表去重（`test/quick-actions-tool.test.mjs` 35 条）
  - 路由：`GET` 带 `agent` 段、`POST` 增 `promote`/`seen`/`drop`（先写用户表后移除）、`/panel` 计数（`test/api.test.mjs` 478 条）
  - 提示：`ui-evolve:shortcut-hint`（order 122）+ `agentShortcuts` 开关
  - 客户端：灰带 + `data-new` + hover 落 `seen` + 编辑态固化菜单（`test/client.test.mjs` 1206 条）
- **未完成 / 阻塞点**：
  - `gate:mutate -- --changed` 结果待收（后台运行中）
  - `bounded-diff-code-review` 未派发（diff > 600 行，需按单元并行一次性子代理）
  - **待用户裁决**：shell 命令（`npm test`）不能固化——用户表 store 只收 `/` 开头（`quick-actions.js:516`）；本实现未放宽该校验
- **下一步第一条动作**：
  - 用户确认后：读 [`docs/27`](../27-开发与集成手册.md) §2，`git diff --stat` 记下 0 行基线，从 `session-state.js` 的 `STATE_VERSION` 3→4 开始

---

## 5. 第二期：命令重复提醒与预算分流（2026-12-02）

用户四条裁决见 [`docs/33`](../33-命令重复提醒与预算分流方案.md) §9，落地修正见同文 §10，决策记录 `D-20261202-repeat-budget`。

### 5.1 改了什么

| 文件 | 改动 | 断言 |
| --- | --- | --- |
| `transcript.js` | `isCommandCall`（参数形状优先）/ `normalizeCommand` / `scriptNameOf` / `wantsShortcut`；每轮 `commandCounts` + `scriptCounts`；`view().repeats` | `test/command-shortcuts.test.mjs` 前 250 行 |
| `quick-actions-tool.js` | 双落点分发（用户栏 / 灰带）、两套独立预算、`shortcutHint()` 纯函数、`target` 返回值与 render | 同文件后半 |
| `index.js` | `userSavesThisTurn` 预算 Map（`turn/end` 同点清空）、意图读取、`userSave` 经 store 写 | `test/command-shortcuts.test.mjs` + `test/index.test.mjs` |
| `mutate-language-and-files.mjs` | 13 个新锚点，把 `quick-actions-tool.js` 纳入变异覆盖（此前无覆盖） | 200 killed / 0 survived |

### 5.2 验证矩阵（第二期）

- [x] `npm run gate:fast`：**5155 passed / 0 failed**（第一期基线 5050，新增 105）；perf 六项与改前一致（`payload-real` 18,076/32,768，`state-file-bytes` 41,941/65,536）
- [x] `npm run gate:mutate -- language-and-files`：**200 killed / 0 survived / 0 not applied / 0 crashed**
- [x] 锚点审计 `test/mutations.test.mjs`：55/0（`mutate-language-and-files` 期望值 187 → 200）
- [x] `bounded-diff-code-review`：6 个一次性子代理（transcript / tool / 接线 / 测试前段 / 测试后段 / 变异）+ 1 轮 delta 复核，5 P2 修完（`R-20261202-repeat-budget`）
- [x] P3 收尾：6 条代码 + 2 条文档/原型，又过一轮 2 单元审查（1 P2 + 3 P3 已修，`R-20261202-p3-round`）
- [ ] 宿主重启 + `npm run verify:live`

### 5.3 仍未闭环（与第一期共同）

- **灰带观感需要人眼看一次**：展开后的灰格、`new` 点、固化菜单、编辑态删除按钮。
- **真机验收**：重复提醒在「写最终答复那一步」出现 ✅（18:00 验到）；灰带写入与"未被要求 → 进灰带" ✅（18:58 实测，用户段 3 条未动）；**仍差**「被要求 → 进用户栏」那一下。
- **P3 待收尾**（沿用第一期清单 + 本期新增）：`readShortcutEntry` 无 trim、FIFO 按墙钟 `at`、`savesThisTurn` 未在 `agent/disposed` 清空、`budget.take` 对重复项计数（本期已在工具层修掉，`index.js` 的 Map 仍按调用计数）。
