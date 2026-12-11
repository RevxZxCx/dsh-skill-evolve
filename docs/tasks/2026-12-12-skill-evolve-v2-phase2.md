---
id: task-20261212-skill-evolve-v2-phase2
title: 实施 skill-evolve v2 Phase 2：活动量与失败优先复盘、跨会话证据闸门、确定性可恢复归档与 verify-live 修复
status: in_progress
stage: Step 2/10（U1–U9 审查 2 P1 + 8 P2 已收敛；QA 2 项 P2 + 10 项回归完成；D1/D2 delta 切片已产出，待复核后进入阶段 3 真机）
owner: project-manager
updated: 2026-12-12
scope_files:
  - docs/45-skill-evolve-核心闭环与按需加载重构方案.md
  - docs/00-文档索引.md
  - docs/27-开发与集成手册.md
  - docs/35-ui-evolve-UI设计与扩展规范手册.md
  - docs/tasks/2026-12-12-skill-evolve-v2-phase2.md
  - packages/core/lib/cross-session-evidence.js
  - packages/core/lib/index.js
  - packages/core/lib/store.js
  - packages/core/README.md
  - packages/skill-evolve/lib/reflection.js
  - packages/skill-evolve/lib/aux-review.js
  - packages/skill-evolve/lib/curator.js
  - packages/skill-evolve/lib/tools.js
  - packages/skill-evolve/lib/index.js
  - packages/skill-evolve/README.md
  - packages/ui-evolve/lib/index.js
  - packages/ui-evolve/lib/api.js
  - packages/ui-evolve/lib/client.js
  - packages/ui-evolve/README.md
  - scripts/verify-live.mjs
  - scripts/eval-skills.mjs
  - scripts/mutate-skill-v2.mjs
  - test/**
forbidden_files:
  - packages/mcp-evolve/**
  - packages/ui-evolve/lib/gutter.js
  - packages/ui-evolve/lib/session-state.js
  - docs/01-*
  - docs/02-*
  - docs/handover/01-*
  - docs/handover/02-*
  - docs/handover/03-*
  - docs/handover/04-*
---

# 实施 `skill-evolve` v2 Phase 2：智能提取提质、跨会话证据闸门与确定性归档治理

## 1. 目标与验收判据（Q4）

- **问题 / 目标**：按 [`docs/45-skill-evolve-核心闭环与按需加载重构方案.md`](../45-skill-evolve-核心闭环与按需加载重构方案.md) §4.2 落地 Phase 2 四大模块，补全「提取触发只看工具名且跳过失败」「证据门只验当前会话不验泛化」「技能库长期只进不出」以及 `scripts/verify-live.mjs` 端口 cookie 401 问题。
- **分工与文件独占边界（100% 互斥，严禁踩文件）**：
  - **后端工程师 (`qoder-cn`)**：
    - `packages/core/lib/{cross-session-evidence.js,index.js,store.js}`、`packages/core/README.md`
    - `packages/skill-evolve/lib/{reflection.js,aux-review.js,curator.js,tools.js,index.js}`、`packages/skill-evolve/README.md`
    - `packages/ui-evolve/lib/{index.js,api.js}`（仅扩展 `/skills` 同族 3 动作与 `/candidates` 透传字段，严禁改 `/panel` 字段或碰 `client.js`/`gutter.js`）
    - `scripts/verify-live.mjs`（修复 cookie 名忽略端口，保留 `--port-in-cookie` 兼容）
    - `docs/27-开发与集成手册.md` §7 `registration:routes` 中 `skills` 行文字同步
  - **前端工程师 (`hermes`)**：
    - `packages/ui-evolve/lib/client.js`、`docs/35-ui-evolve-UI设计与扩展规范手册.md`、`packages/ui-evolve/README.md`
    - 严禁碰 `api.js`/`index.js`/`gutter.js`/`core`/`skill-evolve`/`scripts`/`test`
  - **测试/审查工程师 (`claude` 模态 A)**：
    - 阶段 1：预写并冻结本单 §3 真机测试用例 `TC-01` ~ `TC-10`
    - 阶段 2：补齐 Phase 2 单测、扩展 `scripts/eval-skills.mjs` 与 `scripts/mutate-skill-v2.mjs`（四类行为不变量：aux 费用/冷却闸门、跨会话排除来源会话、Curator 豁免与首跑延迟、归档恢复拒撞名与过账本）、独占跑 `eval:skills` / `gate:fast` / `gate:mutate -- --changed`、切分 Codex 审查单元
    - 阶段 3：重启 DSH 宿主，用 `npm run verify:live`（验证 200！）+ Remote Web UI 配对链接逐条执行 §3 全部 `TC-*`
- **冻结接口契约**：严格以 `docs/45` §4.2 为唯一真相源：
  - `GET /api/ui-evolve/skills`：在 `{ available, skills }` 同级增返 `archived` 与 `curator`（按需请求，`/panel` 零新增字段）
  - `POST /api/ui-evolve/skills/archive`：`{ name, reason? }` → `{ ok, archived, ledgerEntryId, curator }`
  - `POST /api/ui-evolve/skills/restore`：`{ name }` → `{ ok, restored, ledgerEntryId, curator }`
  - `POST /api/ui-evolve/skills/curator-run`：`{ dryRun?: boolean }` → `{ ok, dryRun, movedToStale, archived, skipped, curator }`
  - `GET /api/ui-evolve/candidates`：增返 `sourceKind` 与 `crossSessionEvidence`
- **可验证判据**：
  1. 活动量（每 10 工具迭代）与失败/打断纠正回合能触发复盘，aux 复盘受日限 12 / 冷却 10min / 超时 20s / 失败冷却 60s / 输入 ≤12KB 保护且 prepared 配置原样派发，无 llm 时自动降级 hint；
  2. 跨会话证据闸门排除来源会话、有界扫描 ≤30 会话/≤50KB，正确区分 `strong` / `single-session` / `contradicted` / `unavailable` 并在候选「证据」页签展示；
  3. Curator 首跑延迟 168h 绝不装完即归档；自有技能 14d→stale、30d→`.archive/` 可恢复且必过账本；手写/`pinned`/`locked`/年轻 `use=0` 永久豁免；恢复拒撞名；UI 归档弹窗可预检 `dry-run`、手动归档与一键恢复；
  4. `npm run verify:live` 直接返回 HTTP 200；`perf-budget` exit 0；`eval:skills` / `gate:fast` / `gate:mutate -- --changed` 全绿；全新一次性 Codex 审查 0 P0/P1/P2；Remote Web UI 真机用例全部 PASS。
- **明确不做**：LLM umbrella 整合（明确保持默认 OFF 不实现自动合并）、不改 `/panel` 字段、不新增顶级路由/宿主事件/配置键数量、不改 `gutter.js` 与 `STATE_VERSION=4`。

## 2. 涉及注册点（docs/27 §7）

- [x] 涉及注册点：
  - `registration:routes`：复用 `skills` 路由族（更新该行说明，补充 `POST /skills/archive`、`POST /skills/restore`、`POST /skills/curator-run`，总路由数不变）
  - 其余注册点（slots / host-events / bump-sites / config / tools / commands / bundle-id / state-version）数量均不变。

## 3. 真机测试用例（开发启动时由 QA 按需求与原型预先编写）

> **强制规则**：开发完成、门禁与 Codex 审查收敛、并重启 DSH 宿主后，由测试工程师通过 **Remote Web UI 配对链接**连入真实 DSH 逐条执行下表用例；**全部用例真实执行通过并留存证据，才算真机测试通过**（见 `docs/44` §4.2）。

| 用例 ID | 场景与前置条件 | 操作步骤 | 预期结果（DOM / 接口 / 视觉 / 数值） | 实机结果（PASS/FAIL） | 实测证据（截图 / DOM / 接口回包） |
| --- | --- | --- | --- | --- | --- |
| `TC-01` | **`verify:live` 回归**。宿主重启加载 Phase 2 代码；`$DSH_HOME/.credentials.yaml` 有 43 字符 base64url `client-connection/browser-session` secret。 | 1. 运行 `npm run verify:live`；2. 运行 `npm run verify:live -- --route /api/ui-evolve/panel`；3. 记录退出码与响应头。 | 两条命令均 **exit 0** 且输出 `GET … -> HTTP 200`；默认 cookie 名按**端口剥离**的 authority 计算（不再 401）；`--port-in-cookie` 仅保留给旧宿主，默认路径不得使用它；`/panel` 返回 JSON 顶层 `ok,data`；无任何鉴权错误 `error.auth.required`。 | `PENDING` | — |
| `TC-02` | **候选来源标签与跨会话证据字段**。候选队列至少有 1 条 `foreground` 候选，并尽量覆盖 `panel` 与 `aux-review`（由真实模型提交、真实 propose 触发或 aux 复盘自动产出，严禁伪造候选）。 | 1. 调 `GET /api/ui-evolve/candidates`；2. 逐项核对 `sourceKind` 与 `crossSessionEvidence`；3. 抽查证据片段来自哪些历史会话。 | 每项都有 `sourceKind ∈ {foreground,aux-review,panel}` 与 `crossSessionEvidence: {checkedAt,sessionsScanned,supportingSessions,contradictingSessions,snippets,verdict,suggestedInitialStage}`；`verdict ∈ {strong,moderate,single-session,contradicted,unavailable}`；`suggestedInitialStage ∈ {active,unverified}`；`sessionsScanned ≤ 30`，`snippets` 总数 ≤ 20、每会话 ≤ 1、单次读取 ≤ 50KB；**snippets 的会话 id 不等于候选来源会话**（排除 `sourceSession`）；不可读时 `verdict:'unavailable'` 且提交不失败；这些字段不出现在 `/panel`（TC-10）。 | `PENDING` | — |
| `TC-03` | **候选审核弹窗「证据」页签展示**。队列中存在至少 1 条带跨会话证据的候选与 1 条 `single-session` 或 `unavailable` 候选。 | 1. 打开候选审核弹窗并选中候选；2. 切到「证据」页签；3. 读取徽标、片段与来源标签；4. 扫描 bundle 源码与渲染树；5. 刷新后再看。 | 「证据」页签显示跨会话徽标（`data-verdict` 为 `strong`/`moderate`/`single-session`/`contradicted`/`unavailable` 之一，文本含对应可读文案）与历史摘要片段（含会话来源/时间，不泄露无关正文）；来源标签为 `自动复盘`（aux-review）/`主动沉淀`（panel）/`对话提炼`（foreground，PM 口径对齐），与 `sourceKind` 一一对应；刷新后徽标与片段不丢；源码与渲染树中 `dangerouslySetInnerHTML`、`.innerHTML =`、`innerHTML:` 三种写法均为 false。 | `PENDING` | — |
| `TC-04` | **技能浮层归档动作（正常路径）**。准备 disposable owned 技能 `qa-phase2-probe`（frontmatter 含 `evolved-by`，未锁定、未 pinned）；先在会话内加载它使胶囊出现。 | 1. 点开胶囊浮层；2. 点击「归档」；3. 读取二次确认并点击确认；4. 记录 `POST /skills/archive`；5. 核对主目录、`.archive/` 与账本。 | 未锁定 owned 技能浮层有可访问名含「归档」的按钮；第一次点击进入二次确认（按钮文本变为「确认归档？」或等价），第二次点击才发请求；请求体 `{name:'qa-phase2-probe'}`；回包 `{ok:true, archived, ledgerEntryId, curator}`，`ledgerEntryId` 非空；`<skillRoot>/qa-phase2-probe/` 已不存在，`<skillRoot>/.archive/qa-phase2-probe/SKILL.md` 存在且与归档前字节/hash 完全一致；`skill-ledger.jsonl` 有 `action:'archive'` 条目且 before/after 记录完整；UI 胶囊/列表不再把该技能当活技能。 | `PENDING` | — |
| `TC-05` | **归档护栏：锁定/外部技能拒绝**。准备 `qa-phase2-locked`（owned 且 locked）与 `qa-phase2-external`（手写或 owned:false）两个测试技能。 | 1. 分别打开浮层看是否有归档按钮；2. 直接 `POST /skills/archive` 两个名字；3. 对比目录 hash。 | 锁定技能浮层**不提供**归档按钮（或按钮 disabled 且 title 说明锁定）；外部/手写技能同样不提供；直接调 API 均返回 `{ok:false, code}`，code 分别为 `locked` 与 `not-owned`（实现若用 `refused` 等等价拒绝码，须在证据中记录实际值），且两技能目录 hash 不变、`.archive/` 无新增；`pinned` 技能同样豁免（可选加测，code 记录实际值）。 | `PENDING` | — |
| `TC-06` | **「技能与 MCP」卡头归档入口与治理弹窗**。面板可见；尚未打开任何归档弹窗或技能浮层。 | 1. 记录 Network 中 `/skills` 请求数；2. 点击卡头「归档」；3. 核对弹窗；4. 把列宽切到 220px 再核对按钮；5. 关闭弹窗并等待 5s。 | 打开前 **0 次** `GET /skills`；卡头按钮可访问名含「归档」，220px 下为 26×26 图标且 aria/title 仍可读、可点击；点击后恰好 **1 次** `GET /skills`；弹窗为 `[role="dialog"]` 且可访问名含「归档」，列出所有已归档技能（名称、description、archivedAt、reason、uses、lastActivityAt）与 Curator 统计（`lastRunAt`/`nextRunAt`/`counts`/`preview`），数值与 `GET /skills` 的 `archived`/`curator` 逐项一致；关闭后 5s 内不再有 `/skills` 请求；无横向撑破。 | `PENDING` | — |
| `TC-07` | **恢复与撞名拒绝**。治理弹窗中已有 TC-04 归档的 `qa-phase2-probe`；另备一个用于撞名的同名主目录占位。 | 1. 点击「恢复」；2. 记录 `POST /skills/restore`；3. 核对主目录与 `.archive/`；4. 在已归档技能仍存在时手建同名主目录，再点恢复。 | 正常恢复：请求体 `{name}`，回包 `{ok:true, restored, ledgerEntryId, curator}`；技能完整迁回 `<skillRoot>/qa-phase2-probe/`（字节/hash 与归档前一致），`.archive/qa-phase2-probe/` 被移除，账本有 `restore` 记录；弹窗列表刷新后该行消失。撞名：回包 `{ok:false, code:'name-taken' 或 'conflict'}`（记录实际 code），主目录同名占位内容不变、归档副本仍在、无覆盖/半迁移。 | `PENDING` | — |
| `TC-08` | **Curator dry-run 与执行归档**。准备 3 个 disposable 自进化技能：A=`now-15d` 未使用（应 stale）、B=`now-31d` 未使用（应归档）、C=`now-2d` 零使用（宽限豁免）；另备 pinned/locked 各一。 | 1. 点击「预览清理（dry-run）」；2. 记录 `POST /skills/curator-run {dryRun:true}`；3. 对比所有技能目录 hash 与 `.archive/`；4. 点击「执行归档」；5. 记录 `{dryRun:false}` 并刷新列表。 | dry-run 回包 `{ok:true, dryRun:true, movedToStale, archived, skipped, curator}`，只读：全部技能目录 hash、mtime 与 `.archive/` 均不变；执行回包 `{ok:true, dryRun:false}`，A 被标 stale 但未归档、B 移入 `.archive/B/` 且主目录消失、C 与 pinned/locked 不动；`skipped` 列出豁免原因（`young`/`pinned`/`locked`/`not-owned`）；第二次执行幂等，不重复归档或重复账本；治理弹窗列表与计数刷新。 | `PENDING` | — |
| `TC-09` | **归档后单条账本回滚**。已有一笔归档账本（TC-04 的 `ledgerEntryId` 或 TC-08 的 B）。 | 1. 调 `POST /skills/rollback {entryId}`；2. 核对回包；3. 对比主目录、`.archive/`、账本；4. 再归档一次验证可重复。 | 回包 `{ok:true, entryId, safetyEntryId, skillName, skill}`，`safetyEntryId` 非空；归档目录从 `.archive/<name>/` 移除，主目录 `<skillRoot>/<name>/` 以归档前字节/hash 完整恢复；`skill-ledger.jsonl` 新增 `pre-rollback` 安全条目；可再次归档同一技能并产生新的 `ledgerEntryId`。 | `PENDING` | — |
| `TC-10` | **性能与按需边界（Phase 2 增量）**。新开配对页；尚未打开任何技能浮层或归档弹窗。 | 1. 记录 Network；2. 保持面板 30s；3. 读取 `/panel` 回包；4. 首次打开归档弹窗，再记录；5. 首次打开技能浮层，再记录；6. 关闭并等待 5s；7. 跑 `node scripts/perf-budget.mjs`。 | 打开前 **0 次** `GET /skills`；`/panel` 顶层字段集合仍为既有 **15 键**、无 `archived`/`curator`/`sourceKind` 等新增字段，载荷 ≤32KB；归档弹窗首次打开恰好 1 次 `GET /skills`（`archived`/`curator` 在响应中）；技能浮层可按 30s TTL 复用或再取 1 次；关闭后 5s 内无轮询；`HEAD /skills` 200 且 0 body；`perf-budget` exit 0（`stat/row ≤1`、无交付行 `stat=0`、state≤64KB）。 | `PENDING` | — |

### 3.3 覆盖矩阵

| Phase 2 变更 | 覆盖用例 |
| --- | --- |
| `verify:live` 端口剥离 cookie 修复（默认 200，`--port-in-cookie` 兼容） | `TC-01` |
| `GET /candidates` 透传 `sourceKind` 与 `crossSessionEvidence`（含来源会话排除/预算） | `TC-02` |
| 候选「证据」页签跨会话徽标、历史摘要片段、来源标签、零 innerHTML | `TC-03` |
| 技能浮层归档动作（owned 未锁定、二次确认、账本 entry、`.archive/` 迁移） | `TC-04`、`TC-09` |
| 归档护栏：locked / pinned / 外部或手写技能拒绝 | `TC-05` |
| 「技能与 MCP」卡头归档入口、220px 图标态、治理弹窗 archived/curator 展示、按需 `/skills` | `TC-06`、`TC-10` |
| 恢复与撞名拒绝 | `TC-07` |
| Curator dry-run 只读预览、执行归档、豁免与幂等 | `TC-08` |
| 归档账本单条回滚 | `TC-09` |
| `/panel` 15 键零新增、按需 `/skills`、perf-budget | `TC-10` |

### 3.4 不由浏览器真机覆盖的纯引擎项（阶段 2 单测 + `npm run eval:skills`）

以下由离线基准/单测守门，不硬塞进真机用例：

| 引擎项 | 守门方式 |
| --- | --- |
| 活动量触发：每 10 次工具迭代到期触发一次复盘 | `test/reflection.test.mjs` + `test/skill-v2.test.mjs` 固定迭代计数 + 变异锚点 |
| 失败/打断纠正一等优先：`toolErrors >= 2`、失败后恢复或打断后纠正优先触发，不再因 `reason.kind !== 'completed'` 跳过 | `test/reflection.test.mjs` + `test/index.test.mjs` + 变异锚点 |
| aux 费用闸门：日限 12、10min 冷却、20s 超时、60s 失败冷却、输入尾 24 条 + 摘要且 ≤12KB | `test/aux-review.test.mjs`（固定时钟） + `eval:skills` + 变异锚点 |
| aux `prepared` 配置原样派发（`callConfigEquals` 比对字段不得改动） | `test/aux-review.test.mjs` + `test/index.test.mjs` |
| 无 llm 路由/超额/冷却时零费用降级为主会话 hint | `test/aux-review.test.mjs` + `test/index.test.mjs` |
| `read-before-write`：补丁/修订未先读取当前正文即拒绝 | `test/tools.test.mjs` + `test/skill-v2.test.mjs` + 变异锚点 |
| 跨会话证据排除提案来源会话、≤30 会话、单会话 ≤1 片段、总 ≤20 条、≤50KB、不可读降级 `unavailable` | `test/cross-session-evidence.test.mjs`（新增） + `eval:skills` + 变异锚点 |
| Curator 首跑延迟 168h（装完不归档）、零使用 14d 宽限、30d 归档、pinned/locked/手写永久豁免、恢复拒撞名、`dryRun()` 只读 | `test/curator.test.mjs`（新增，固定时钟） + `eval:skills` + 变异锚点 |

## 4. 验证矩阵（Verification Matrix）

- [x] 真机测试用例已于开发初期按 `docs/45` §4.2 落盘并冻结（上表 `TC-01..TC-10`，含 §3.3 覆盖矩阵与 §3.4 纯引擎项）
- [x] `npm run eval:skills` 离线基准全绿（含 Phase 2 新增维度）—— exit 0，**31/31 metrics**：活动量 10 迭代、2 次工具错误优先、aux 日限/冷却/≤12KB、跨会话强/矛盾/不可用与来源排除、Curator 决策矩阵/168h 首跑/14d 宽限/locked 豁免/30d 归档/恢复撞名
- [x] `npm run gate:fast`（全量单测 + 契约 + 文档 + 视图 + `perf-budget` exit 0）—— exit 0；**62 套件 6854 passed / 0 failed**（curator 74、cross-session 30、aux-review 45、skill-v2 126、api 658、index 334、client 1588、mutations 83）；perf-budget 六条全 ok
- [x] `npm run gate:mutate -- --changed`（全部受影响变异套件 0 survived）—— exit 0；11 套件 564.5s，全部 0 survived / 0 not applied / 0 crashed；`mutate-skill-v2` **17/17**（基线遍历 5 个唯一套件）；最终测试改动后单跑 skill-v2 套件 14.4s 17/17；无遗留 `.mutate.lock`
- [ ] `bounded-diff-code-review`（全新一次性 Codex 实例，分单元审查收敛，0 P0/P1/P2）—— U1–U9 已审出 2 P1 + 8 P2 并全部收敛；QA 修复 U1/U9 两项 P2 并补 10 项回归；delta 切片 `p2-delta-d1.md` / `p2-delta-d2.md` 已产出，待 D1/D2 复核
- [ ] `npm run verify:live` HTTP 200 + 宿主重启 + Remote Web UI 配对链接逐条执行真机测试用例全部 PASS（附证据）
- [ ] 分片台账已写入 `docs/handover/entries/` 并运行 `npm run handover:build`

## 5. Handoff Note（给下一个 Agent）

- **已完成**：
  - Phase 1（`7b6de9f`）已推送 `origin/master` 与 `origin/RevxZxCx/dsh-evolve`；
  - PM 已将 Phase 2 契约冻结于 [`docs/45`](../45-skill-evolve-核心闭环与按需加载重构方案.md) §4.2 并创建本任务单。
- **未完成 / 阻塞点**：
  - 待三线并行启动：① QA 预写并冻结 §3 真机用例；② 后端实现 Phase 2 引擎/路由/`verify-live.mjs`；③ 前端实现归档治理弹窗、浮层归档动作与跨会话证据展示。
- **下一步第一条动作**：
  - 三位队友严格按各自 `scope_files` 并行施工（零文件重叠，开发期严禁运行 `gate:mutate`）。
