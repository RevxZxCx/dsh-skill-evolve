# AGENTS.md

本仓库是 DeepSeek Harness 插件套件（`core` / `skill-evolve` / `ui-evolve` / `mcp-evolve`）。所有 AI Agent（主会话、子 Agent、审查 Agent）在修改任何代码或文档前，先按本文件完成冷启动。

## 1. 冷启动（必须按顺序，约 1 分钟）

```bash
git status                              # 确认工作区干净，不覆盖其他 Agent 的未提交改动
npm run gate:fast                       # 建立当前基线（单测 + 契约 + 文档 + 视图 + 性能预算）
```

然后只读以下**活跃视图**（不要通读历史文件）：
1. [`docs/handover/ACTIVE-STATE.md`](docs/handover/ACTIVE-STATE.md) —— 当前最新基线、未闭环真机验收项、活跃任务单。
2. [`docs/tasks/`](docs/tasks/README.md) —— 若本次属于接力/协作任务，先读对应任务交接单。
3. [`docs/27-开发与集成手册.md`](docs/27-开发与集成手册.md) —— 唯一权威操作手册（集成、十步流程、硬约束、注册点表）。

## 2. 按任务定位文档（不要加载无关目录）

| 你的任务 | 先读什么 |
| --- | --- |
| 新建功能（非修 bug） | `docs/27-开发与集成手册.md` §7（先答 Q1–Q4 与注册点表） |
| 修 Bug（复现、定因、防回归） | `docs/27-开发与集成手册.md` §8（先走 B1–B5，再走 §2 十步） |
| 改 `/panel`、状态文件、SSE、轮询、摘要或 `MAX_*` | `docs/28-性能审查手册.md` + `node scripts/perf-budget.mjs` |
| 改 `skill-evolve` / `ui-evolve` / `core` | 对应包的 `packages/<pkg>/README.md` |
| 改面板 UI、动效、卡片布局或新增卡片部件 | `docs/35-ui-evolve-UI设计与扩展规范手册.md` + `packages/ui-evolve/README.md` |
| 多 Agent 编排、队友角色人格或真机用例流程 | `docs/44-多Agent编排与队友协作手册.md` + `docs/agents/README.md` |
| 查当前生效的架构决策 | `docs/handover/ACTIVE-DECISIONS.md`（历史见 `02-decisions.md`） |
| 查历史调研、逆向、旧方案 | `docs/00-文档索引.md`（按状态栏按需翻阅，勿全量加载） |

## 3. 硬红线（违反会直接导致故障或审查退回）

1. **禁止覆盖官方 `SessionPanel` 外壳或破坏槽位所有权**：`packages/ui-evolve/lib/client.js` 仅通过 DSH `0.3.0+` 原生槽位（`conversation.session.panel.section` 五个分栏 / `.section.actions` 零 `<button>` 只读徽标 / `environment.row` 五行遮蔽 / `header.utilities` / `turnTail` / `input.overlay` / 按需 `shell.overlay`）接入，严禁遮蔽 `conversation.chat.aside` 或声明已由官方拥有的子槽位，改动槽位或路由后必须同步 `SLOT_MANIFEST` 与 `docs/27` §7 注册点表。
2. **禁止修改既有历史记录**：`docs/01`–`26` 与 `docs/handover/01`–`04` 历史台账只读/只增不改；新交接记录一律在 `docs/handover/entries/` 新建分片文件，再运行 `npm run handover:build`。
3. **禁止盲目 `git add -A`**：提交前用 `git status` 核对并显式 `git add <文件列表>`，严禁提交 `.tmp-*`、`.review/`、`.research/`、`.pair-url` 等临时产物。
4. **改任何 `lib/*.js` 必须重启宿主才能真机验收**：主进程 ESM 缓存不会热更新；重启后用 `npm run verify:live` 验证 `/panel` 返回 200 且含新字段。
5. **每次代码修改必须经受影响变异套件与独立代码审查**：用 `npm run gate:mutate -- --changed` 跑变异；审查遵循 `bounded-diff-code-review`（P3 只记不修，复核只喂 delta），**凡派发审查子代理必须使用一次性子代理（严禁复用旧子代理），且同时在途的并行子代理严禁超过 3 个（超出分批补位）**；若审查工具或子代理超时/不可用，**必须阻塞进度待用户处理，严禁降级为自审**。
6. **严禁主会话空转轮询等待**：派发后台命令或审查子代理后，若无其他完全独立的工作，必须直接结束当前回合（不调用任何工具）等待系统回调通知；严禁调用 `true`、`echo`、`sleep`、`tail`、`until` 等空转/轮询命令占着回合等待。
7. **变异运行期间工作区独占**：`npm run gate:mutate` 运行期间持有 `.mutate.lock`，严禁并行编辑源码、跑外部单测（`test/run.mjs` 会自动拦截）或派审查子代理读源码；若异常中断遗留锁，用 `npm run mutate:unlock`（卡死时加 `-- --force`）解除并核对 `git status`。
8. **单测耗时预算与变异准入**：`test/run.mjs` 强制执行单套件预算（> 4s 告警 / > 8s 失败），测试内严禁真实等待 1s 防抖或长轮询（通过 `persistDelayMs` 等注入短延迟），新功能优先独立建 `test/<feature>.test.mjs`；变异条目只针对「付费/轮询闸门、持久化/防丢失、安全边界、状态机/竞态」四类行为不变量，不为纯 CSS/配色/文案快照加变异。

## 4. 多 Agent 协作与交接协议

- **声明范围**：中大型或多 Agent 协作任务，先在 `docs/tasks/` 基于 `_template.md` 建交接单，写明 `scope_files`（允许改动的文件）与 `forbidden_files`，避免并行踩文件。
- **零冲突台账**：需要记录状态、决策（D）、缺陷（DEF）或审查（R）时，在 `docs/handover/entries/` 新建独立文件（`YYYY-MM-DD-<type>-<slug>.md`），然后运行 `npm run handover:build` 刷新 `ACTIVE-STATE.md` 与 `ACTIVE-DECISIONS.md`。
- **交接必写**：交接给下一个 Agent 前，更新任务单的 `stage`、`Verification Matrix` 与 `Handoff Note`（明确下一步第一条命令与未解阻塞）。

## 5. 常用门禁命令

```bash
npm run gate:fast                 # 全量单测 + 文档/注册点/锚点/视图校验 + 性能预算
npm run gate:mutate -- --changed  # 按 git diff 自动挑选并串行运行受影响的变异套件
npm run mutate:unlock             # 查看/解除遗留的变异互斥锁（卡死时加 -- --force）
npm run handover:build            # 从 docs/handover/entries/ 重建活跃视图
npm run verify:live               # 签发本机 cookie 并校验活宿主 /api/ui-evolve/panel
```
