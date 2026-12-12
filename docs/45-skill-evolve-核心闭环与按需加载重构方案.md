# 45 · `skill-evolve` 核心闭环与按需加载重构方案（v2）

> 状态：Phase 1 契约已冻结，Phase 2 留作下一阶段。
> 前置依据：2026-12-11 三方基线体检（后端全量 21 文件 ~8,959 行、前端交互链路、QA 本地生产漏斗 `~/.dsh/plugin-data/skill-evolve/`）与成熟 Agent 源码级横评（`NousResearch/hermes-agent @ 2ec212a9/be65d50`、`OpenHands/software-agent-sdk` + `OpenHands/OpenHands @ 73d5cea`、`Dicklesworthstone/cass_memory_system`、`alibaba/skill-up/plugins/dsh-skill-up`、`AMAP-ML/SkillClaw`、本仓 [`docs/12`](./12-技能自进化机制逆向.md)）。

---

## 0 · Q1–Q4 先行作答（`docs/27` §7）

- **Q1 · 它属于哪个包**：跨三包协同（`mcp-evolve` 保持占位不动）：
  - `packages/core`：内容寻址审计账本（`skill-ledger.js`）、事件级反馈与半衰期/反模式生命周期数学（`lifecycle.js`）、路径规则 frontmatter 读写（`skillfile.js`）、兼容旧数据的持久化（`store.js`）。
  - `packages/skill-evolve`：`stage → replay` 不可变审批与 fuzzy patch 引擎、会话级冻结分类索引（`catalog.js`）、OpenHands 风格路径 glob 规则按需注入（`path-rules.js`）、中文切词+效果加权检索（`search.js`）、观测归因与隐式反馈闭环（`index.js`）、`skillEvolve` 服务扩展与变更回调。
  - `packages/ui-evolve`：按需 `/skills` 路由族（`api.js`，绝不膨胀 `/panel`）、候选入队/变更 `panelBump`、`client.js` 顶栏「沉淀为技能」按钮、无黑洞 Diff 审批状态机、技能胶囊生命周期与 👍/👎 反馈浮层、术语去重。
- **Q2 · 先例核查**：
  - **Qoder 逆向**（`docs/11`、`docs/12`）：借 `pendingIds` + `finally` 解锁、单调 `revision`、规范错误码映射；**明确不抄**「采纳=开新会话」（弱于本仓安全直写）与整仓内容哈希基建 `hash_invalidated`。
  - **同宿主 DSH 插件**（`alibaba/skill-up/plugins/dsh-skill-up`）：借 `session/event` 显式(`/skill`)+工具(`skill`)双路归因、1 小时自然 follow-up 候选采集、`case_results` 逐 case 离线对比；保留本仓已有 `session/event` 单监听点不新增宿主事件名。
  - **成熟开源 Agent 源码**：
    - `NousResearch/hermes-agent`：借 `stage → replay` 不可变 payload 审批（`write_approval.py`）、同 matcher Diff 预览、内容寻址 JSONL+sha256 blob 账本与 fail-closed 单条回滚（`skill_ledger.py`）、会话级冻结索引与压缩不丢条目（`prompt_builder.py`）、三计数器侧车与零使用宽限（`skill_usage.py` / `curator.py`）、`/learn` 零阻塞主动沉淀；**不抄** daemon 线程 cache-parity fork 与 16 迭代大预算。
    - `OpenHands/software-agent-sdk`：借 `PathTrigger`（`paths:` gitignore glob 在工具结果后按需注入并每会话去重）；**不抄** ASCII 词法关键词触发（对中文同样失效）与 ``!`cmd`` 渲染期 shell 执行（严重安全风险）。
    - `Dicklesworthstone/cass_memory_system`：借事件级带时间戳反馈、90 天逐事件半衰期、4x harmful、`candidate/established/proven/deprecated` 阶梯、机械结果→隐式反馈归因与 `HARM_OVERRIDE_MARGIN=1.0`/`AUTO_GRADE_BLAST_RADIUS=8` 防误杀护栏、有界 `tanh` 检索乘数、保留原文的 PITFALL 反转。
  - **本仓删掉的历史**（D-241）：本次不新增任何产出文件四路采集，不触碰 `deliverable.js` 与 `STATE_VERSION`。
- **Q3 · 它会不会让「每个事件」多走一次**：
  - 不新增宿主事件名；复用现有 `session/event`。
  - 路径规则匹配在 `tool/call` / `tool/result` 上仅做内存态 LRU 编译正则匹配（O(路径技能数 × 模式数)，**零磁盘 IO、零模型调用**），且每会话每技能命中一次后写入 `activatedPaths` Set 即短路。
  - 候选入队/批准/反馈通过 `panelBump()` 推帧，低频（非每事件触发），SSE 帧仍仅含 `{ agent, revision }`。
  - 技能生命周期全部走按需 `GET /api/ui-evolve/skills`（用户打开浮层时拉取），**不进 `/panel` 热路径**，`/panel` 载荷与 `stat` 次数零增长。
- **Q4 · 怎么知道它成了（验收判据）**：见 §5 量化指标表与 `npm run eval:skills` 离线门禁。

---

## 1 · 问题（现在的行为是什么，谁受影响）

三方体检暴露 `skill-evolve` 虽有极佳的工程防线（`evolved-by` 围栏、`lstat`/`O_EXCL` TOCTOU 防护、四轨证据隔离与自工具回声排除），但学习闭环在 5 个结构性位置断裂：

1. **审批黑洞（最高频失血）**：`confirm` 两段式握手在用户点击批准后，只把候选标为 `awaitingFinal: true`，没有任何机制推送模型在下回合调用 `final: true`；前端 `staged` 仅存客户端内存，刷新即退回可点「批准」；且长会话上下文压缩后逐字证据门导致模型无法复现引文。
2. **效果闭环断裂（账本只写不读）**：`skill_result` 追加到 `ledger.jsonl` 后全仓零处读取；`load === use === validated`，加载 3 次坏技能就会晋级 `active`；`confidence` 与 `helpful/harmful` 恒为 0；UI 零 👍/👎 反馈与治理入口。
3. **召回冷启动马太效应与中文失效**：`catalog.js` 按历史 `uses` 分层，新技能（`uses=0`）被截断为 80 字符或在 ≥40 技能时退化为裸名永久沉底；`search.js` 按非字母数字切词导致中文无空格查询几乎必空；`catalogSessionAware` 在会话中动态改变目录文本击穿前缀缓存。
4. **提取触发语义盲且漏掉失败**：`signal.js` 仅看工具名、会话销毁即失忆；`reflection.js` 固定 3/9 回合且显式跳过 `reason.kind !== 'completed'` 的失败/中断回合；检测器漏排除 `skill_search`/`skill_market_*`；前端已有 `POST /propose` 路由却零按钮调用，且候选入队不推帧最长滞后 60 秒。
5. **只进不出、无撤销兜底**：技能永不退出，`stale` 一经加载立即复活，无安全归档，也无内容寻址单条回滚让用户敢于放手批准或演化。

---

## 2 · 真实数据（2026-12-11 本机生产态基线）

来源：QA 只读审计 `~/.dsh/plugin-data/skill-evolve/{candidates.json,registry.json,ledger.jsonl}` 与 `~/.dsh/skills/`（完整报告见 `%TEMP%\skill-evolve-baseline-audit.md`，复核命令见 QA 阶段产出 `scripts/eval-skills.mjs`）：

| 维度 | 当前线上真实基线 | 暴露的问题 |
| --- | --- | --- |
| 候选提交 → 落盘漏斗 | `propose` **33** → `approve-staged` **10** → `approve` 终写 **3** | **60%（6/10）用户已批准的候选因无人推进 30 天过期作废** |
| 候选滞留结构 | `candidates.json` 残余 26 条：pending 11 / `awaitingFinal` 6（全过期）/ 未批 stale 9 | 队列大量僵尸行且刷新后状态失真 |
| 归因与反馈闭环 | `skill_used` **16** → `skill_result` **1**（6.25%，`retried`）→ `feedback` **0** | 归因极稀疏、反馈彻底断流 |
| 技能库健康度 | 自进化 3 个（16 KB：2 `active`、1 `unverified`、`helpful/harmful` 全 **0/0**、`confidence` 全 **0**）；手写/安装 4 个（8.08 MB） | `confidence` 死字段、零淘汰、零人类判断写回 |
| 现有测试基线 | `npm run gate:fast` 58 套件 6486/0；`perf-budget` 六条全 ok | 缺提取/中英检索 Recall@3/归因/生命周期离线评测 |

---

## 3 · 选项与代价

| 决策议题 | 选项 1（不做 / 维持现状） | 选项 2（局部修补） | 选项 3（采纳成熟源码架构重构，**已选**） |
| --- | --- | --- | --- |
| **审批流** | 维持两段式 confirm（60% 过期） | 给 `awaitingFinal` 注入 hint 催模型写终稿（仍依赖模型存活、仍会压缩失忆与改字重批） | **Hermes `stage → replay` 不可变 payload**：审核真实 Diff 后点批准直接安全落盘 + 内容寻址账本单条回滚 |
| **检索与按需加载** | 维持 `uses` 分层 + 英文切词 | 只给 `search.js` 补中文分词（仍依赖模型主动搜、仍击穿缓存、仍马太沉底） | **Hermes 会话级冻结分类索引（压缩描述不丢条目）+ OpenHands `paths:` glob 路径规则自动注入 + CJK 兜底检索** |
| **归因与淘汰** | 维持整数计数器与只写不读 | 只补 UI 按钮写整数字段（无时间衰减、无自动归因、无安全退出） | **cass 事件级衰减/4x harmful/PITFALL 反转/隐式归因护栏 + `dsh-skill-up` 1h follow-up + Hermes 三计数器/可恢复归档 + UI 👍/👎 治理** |
| **后台提取** | 维持工具名+3/9 回合（跳过失败） | 零额外费用仅改主会话 hint | **Phase 2 引入活动量(10 迭代)+失败/纠正一等优先的轻量 aux 复盘（尾 24 条+摘要+日限/冷却）**；Phase 1 先补齐主动沉淀按钮、自工具排除修复与 `patch` 优先 |

---

## 4 · 选择与理由（分两阶段落地）

已与项目负责人对齐，采用**选项 3** 并拆分为两阶段执行，严控单轮变更半径与回归风险：

### Phase 1（本轮施工：打通核心主干与 UI 闭环）
1. **`stage → replay` 不可变审批 + Diff 预览 + 账本单条回滚**：
   - 保留现有 `evolved-by` 围栏、`lstat`/`O_EXCL`/fd-offset TOCTOU 防护与四轨证据隔离；
   - `skill_candidate_submit` 新增 `operation: 'create' | 'patch'`（及 `oldText` / `newText` 锚定补丁参数），落盘不可变 payload、digest 与真实 `previewDiff`（预览与重放共用同一 matcher，保证预览即落盘）；
   - 用户批准（面板或命令）直接安全重放落盘（旧 `awaitingFinal` 候选兼容直接落盘），不再等待模型二次调 `final: true`；
   - 新增 `packages/core/lib/skill-ledger.js`（内容寻址 `skill-ledger.jsonl` + `ledger-blobs/<sha256>`，delta 去重，TELEMETRY NOT A GATE，fail-closed `rollbackEntry` 先预检 blob 再写 `pre-rollback` 安全条目）。
2. **会话级冻结分类索引 + `paths:` 路径规则 + 中文检索**：
   - `catalog.js` 按 `sessionId` 冻结首帧索引文本（保 prefix cache），超预算仅压缩 description（新/改技能受限额约束），绝不丢弃或屏蔽 `uses=0` 新技能；
   - `skillfile.js` + `path-rules.js` 支持 frontmatter `paths: string[]`（gitignore 风格 glob + LRU 缓存），声明 `paths:` 的技能不占模型索引槽，在现有 `session/event` 命中文件操作时每会话注入一次（零磁盘 `stat`）；
   - `search.js` 补 CJK bigram/子串切词，并引入 cass 有界 `tanh` 反馈乘数做 tiebreak，body 探测按初筛分排序。
3. **观测归因与事件级生命周期**：
   - `lifecycle.js` + `store.js` 升级为事件级 `feedbackEvents`（向后兼容旧 `registry.json` 整数计数），实现逐事件 90 天半衰期、4x harmful、`candidate/established/proven/deprecated` 阶梯、`score < 0` 降级、三计数器（`views`/`uses`/`patches` + `patchGeneration`/`lastReusedPatchGeneration` + `locked`）；高害技能保留原文反转成 PITFALL 并写账本可回滚；
   - `skill-evolve/lib/index.js` 将 `skill_result` 经 `scoreImplicitOutcome`（含 `HARM_OVERRIDE_MARGIN=1.0` 与 `AUTO_GRADE_BLAST_RADIUS=8` 护栏）读回生命周期，捕获 1h 内下一条用户回复作为 `followup` 候选；修复检测器遗漏排除 `skill_search`/`skill_market_*` 与 8/12 字符引文阈值不一致。
4. **`ui-evolve` 交互闭环（严守 `docs/28` 与 `docs/35`）**：
   - 冻结跨包服务与 HTTP 契约（见 §4.1）；候选入队/批准/反馈通过 `panelBump()` 即时推帧；
   - 顶栏「技能候选」旁新增图标按钮「沉淀为技能」（调用 `POST /propose`，220px 仅图标）；灰带改名「快捷方式建议」并补「沉淀为技能」入口；
   - 候选弹窗升级为 `规程 | Diff | 证据` 与持久化状态机（`pending → applying → applied / failed`，含「撤销本次写入」与「存为快捷方式」）；
   - 技能胶囊可点弹出 fixed popover（零 `innerHTML`、无祖先 containment、按需拉 `GET /skills`），展示描述/调用策略/生命周期/置信度/`paths`，提供一键 **👍 / 👎**（含 3 预设原因 chip）与 **置顶 / 降权 / 锁定** 治理。
5. **离线评测门禁 `npm run eval:skills`**：
   - 新增 `scripts/eval-skills.mjs` + `test/fixtures/skill-evolve/`（零网络、固定时钟），卡死漏斗、中英检索 Recall@3/MRR、隐式归因护栏、事件级衰减/反转与账本回滚。

### Phase 2（下一阶段：提取提质与自动治理）
- 活动量（每 10 次工具迭代）+ 失败/纠正回合一等优先的轻量 aux 复盘（尾 24 条消息+摘要、每日上限/冷却）与 `read-before-write` 强制；
- 跨独立历史会话证据闸门（区分 `candidate` 与 `established`）；
- 低频空闲确定性 Curator（`14d stale → 30d .archive/` 可恢复归档，仅限自进化技能，手写/`pinned`/`locked`/零使用宽限豁免）；
- 可选 opt-in LLM 整合（默认 OFF，禁裸 delete 必带 `absorbed_into`，禁 shell 工具）。

---

## 4.1 · Phase 1 冻结接口契约（跨包 & HTTP）

### `skillEvolve` 服务新增/扩展方法（`packages/skill-evolve/lib/index.js` → `packages/ui-evolve/lib/index.js`）
- `onChange(listener)`: 订阅队列/技能变更（返回 `dispose` 函数），用于驱动 `ui-evolve` 的 `panelBump()`。
- `listCandidates()`: 每项新增持久化字段 `stage: 'pending' | 'applied' | 'failed'`、`operation: 'create' | 'patch'`、`digest`、`previewDiff`、`approvedAt`、`finalAt`、`error`、`ledgerEntryId`。
- `approveCandidate(name, agent, id)`: 直接安全重放 payload 落盘，返回 `{ ok, applied: true, kind, path, ledgerEntryId }` 或 `{ ok: false, code, error }`（规范错误码：`not-found` / `stale` / `locked` / `patch-mismatch` / `conflict` / `refused` / `write-failed`）。
- `listSkillsMeta()`: 按需返回全量技能生命周期视图（`name, description, modelInvocable, owned, stage, maturity, uses, views, patches, helpful, harmful, confidence, pinned, demoted, locked, lastUsedAt, lastActivityAt, paths, recentLedger`）。
- `recordSkillFeedback({ name, verdict, note, source })`: 写入事件级反馈并更新生命周期，返回更新后的技能元数据。
- `updateSkillRank({ name, action })`: `action` 支持 `'pin' | 'unpin' | 'demote' | 'undemote' | 'lock' | 'unlock'`，返回更新后的技能元数据。
- `rollbackLedgerEntry(entryId)`: fail-closed 单条回滚，返回 `{ ok, entryId, safetyEntryId, skill }` 或 `{ ok: false, code, error }`。

### `packages/ui-evolve/lib/api.js` HTTP 契约（前缀 `/api/ui-evolve`）
- **`/panel`**：**字段零改动**（守住 32 KB / `stat×1` / 200 ms 性能预算）。
- **`GET /candidates` / `POST /candidates`**：扩展上述字段与 `applied` / `ledgerEntryId` 回包。
- **`POST /propose`**：路由已存在，前端接线。
- **`/skills`（新增 1 条顶级路由族，与 `/git` 同构）**：
  - `GET /skills`（HEAD 立即 200）：按需返回 `{ available, skills }`，不挂任何事件、零热路径 `stat`。
  - `POST /skills/feedback`：`{ name, verdict: 'helpful' | 'harmful', note? }`。
  - `POST /skills/rank`：`{ name, action: 'pin' | 'unpin' | 'demote' | 'undemote' | 'lock' | 'unlock' }`。
  - `POST /skills/rollback`：`{ entryId }`。

### 涉及注册点（`docs/27` §7 同步清单）
- `registration:routes`：新增 `skills` 一行（Phase 1 4 个动作；Phase 2 同族扩展 `POST /skills/archive`、`POST /skills/restore`、`POST /skills/curator-run`，顶级路由数不变）。
- `registration:bump-sites`：现有 `panelBump` 扩展订阅 `skillEvolve.onChange`（总 `revisions.bump` 处数或说明按代码实数同步 `test/registration.test.mjs`）。
- `registration:tools`：`skill_candidate_submit` schema 扩展 `operation`/`oldText`/`newText`（工具名数量不变，同步 `test/index.test.mjs` clone 校验）。
- 其余（宿主槽位、宿主事件名、配置键数量、命令列表、bundle id、`STATE_VERSION=4`）：Phase 1 与 Phase 2 **均保持不变**。

---

## 4.2 · Phase 2 冻结接口契约与工程护栏

### 1. 活动量 + 失败/纠正一等优先触发 & 轻量 aux 后台复盘（`packages/skill-evolve`）
- **触发升级（`reflection.js` + `index.js`）**：
  - 保留人类回合节奏，新增 **活动量计数**（每 `10` 次工具迭代到期）与 **失败/纠正一等优先**（取消跳过 `reason.kind !== 'completed'`，回合内 `toolErrors >= 2`、失败后恢复或打断后纠正优先触发复盘，受会话总预算与冷却约束）。
  - 提取提示词升级为 Hermes 三件套（记教训不记流水账、未解决失败绝不包装成工作流、警惕否定性断言硬化、patch 优先），并实施 `read-before-write` 校验。
- **轻量 aux 复盘四道费用闸门（`packages/skill-evolve/lib/aux-review.js`）**：
  - 仅在 `turn/end` 满足触发条件且存在可用 `llm` 路由时异步运行；**prepared 配置原样派发**（严禁改动 `callConfigEquals` 比对字段）；
  - 硬闸门：`MAX_AUX_REVIEWS_PER_DAY = 12`、`AUX_REVIEW_COOLDOWN_MS = 10 * 60 * 1000`、`AUX_REVIEW_TIMEOUT_MS = 20_000`、`AUX_REVIEW_FAILURE_COOLDOWN_MS = 60_000`；输入历史采用尾 24 条消息逐字 + 前文摘要（总输入 ≤ `12_000` 字符）；
  - aux 仅输出候选建议（`sourceKind: 'aux-review'`），须过证据门落入 `candidates.json` 待人审并触发 `panelBump`；无路由/超额/冷却时自动零费用降级到主会话 hint。

### 2. 跨独立历史会话证据闸门（`packages/core/lib/cross-session-evidence.js`）
- 只读扫描本机历史会话持久化记录（排除提案来源会话 `sourceSession`，上限最近 30 个会话、每会话至多 1 片段、总计 ≤ 20 条、单次读取 ≤ 50 KB），复用 CJK 2-gram + Latin 关键词匹配历史文本与结果信号；
- 输出 `crossSessionEvidence: { checkedAt, sessionsScanned, supportingSessions, contradictingSessions, snippets, verdict ('strong'|'moderate'|'single-session'|'contradicted'|'unavailable'), suggestedInitialStage ('active'|'unverified') }`；
- 历史目录不可读时确定性降级 `unavailable`，绝不阻塞提交流程，绝不进 `/panel` 热路径。

### 3. 确定性 Curator 可恢复归档（`packages/skill-evolve/lib/curator.js`）
- **纯确定性、零 LLM 成本**（LLM umbrella 整合保持默认 OFF）；
- 周期性空闲检查：首次安装仅锚定 `lastRunAt`（首跑延迟一整个 `168h` 周期，不装完即归档）；
- **五道护栏**：仅管本插件自进化技能（`evolved-by` 标记）、`pinned`/`locked` 永久豁免、零使用宽限（未满 `14d` 绝不标 stale 或归档）、移入 `<skillRoot>/.archive/<name>/` 保持完整包且必经 `SkillLedger` 记账、恢复拒撞名；支持纯只读 `dryRun()` 预览。

### 4. Phase 2 跨包与 HTTP 增量契约（全部复用既有 `/skills` 与 `/candidates` 路由）
- `skillEvolve` 服务新增：`listArchivedSkills()`、`archiveSkill(name, reason?)`、`restoreSkill(name)`、`curatorStatus()`、`runCurator({ dryRun })`。
- `GET /api/ui-evolve/skills`：在 `{ available, skills }` 同级增返 `archived: Array<{ name, description, archivedAt, reason, uses, lastActivityAt }>` 与 `curator: { lastRunAt, nextRunAt, counts, preview }`（仍仅按需请求，`/panel` 零新增字段）。
- `POST /api/ui-evolve/skills/archive`：`{ name, reason? }` → `{ ok, archived, ledgerEntryId, curator }`。
- `POST /api/ui-evolve/skills/restore`：`{ name }` → `{ ok, restored, ledgerEntryId, curator }`。
- `POST /api/ui-evolve/skills/curator-run`：`{ dryRun?: boolean }` → `{ ok, dryRun, movedToStale, archived, skipped, curator }`。
- `GET /api/ui-evolve/candidates`：每项增透传 `sourceKind ('foreground'|'aux-review'|'panel')` 与 `crossSessionEvidence`。
- 顺修 `scripts/verify-live.mjs`：默认对 cookie 名做端口剥离（匹配当前宿主），保留 `--port-in-cookie` 兼容旧宿主。

---

## 5 · 验收判据（Q4）

1. **审批无黑洞**：在真机与单测中提交 `create` 与 `patch` 候选，点击「批准」后无需模型二次回复即直接落盘生效（`applied: true`、`ledgerEntryId` 非空），`candidates.json` 与 UI 刷新后状态一致；离线漏斗基准 `staged` 过期率从 60% 降至 **0%**（目标 ≤ 10%）；点击「撤销本次写入」后文件恢复原貌且账本写入 `pre-rollback` 安全条目。
2. **中英检索与前缀缓存**：`npm run eval:skills` 离线基准通过——中英混合检索 **Recall@3 ≥ 0.80**、**MRR ≥ 0.60**；同一会话内连续加载多个技能，冻结后的 system prompt 目录字节**完全不变**（diff = 0）；≥40 技能且 `uses=0` 的新技能仍出现在索引中；命中 `paths:` 规则的文件操作触发一次注入且重复操作不重复注入。
3. **归因与人类反馈闭环**：`skill_result` 结算自动写入 `source: 'outcome'` 反馈事件（覆盖率 ≥ 80%），命中 >8 个技能时护栏拦截不产生 harm；在侧栏点开技能浮层点 👍/👎 与锁定开关后，刷新页面持久化保留，且高害技能触发 PITFALL 反转后可通过账本单条回滚；手写或 `locked` 技能拒绝自动覆写。
4. **性能与规范硬红线**：`node scripts/perf-budget.mjs` 退出码 **0**（`/panel` 载荷 ≤ 32 KB、无交付行 `stat = 0`、真实 `stat/row ≤ 1`）；`npm run gate:fast` 全绿；`npm run gate:mutate -- --changed` 全部 0 survived；全部分单元一次性 Codex 审查无 P0/P1/P2；重启宿主后 Remote Web UI 配对真机用例全部 PASS。

---

## 6 · 明确不做（Phase 1 范围红线）

- **不做**后台独立 aux 模型自动提取与跨会话历史检索验证（明确归 Phase 2）。
- **不做**定时自动 `.archive/` 归档与 LLM umbrella 整合（明确归 Phase 2，LLM 整合默认 OFF）。
- **不做** OpenHands 关键词触发器（中文失效）与 ``!`cmd`` 渲染期 shell 执行（安全红线）。
- **不做** Qoder「采纳=开新会话」与全仓 `hash_invalidated` 基建。
- **不改** `/panel` 载荷字段、不改 `gutter.js` 几何与 `STATE_VERSION=4`、不碰 `packages/mcp-evolve`。

---

## 7 · 长期运行效果校验标准（14 / 30 / 90 天实机复盘表）

> `skill-evolve` 的真实价值不在代码跑通当天，而在持续使用 2–12 周后是否真的减少重复沟通、提升任务一次通过率且不污染技能库。以下作为日后复盘的唯一硬标准（数据源：`~/.dsh/plugin-data/skill-evolve/{candidates.json,registry.json,ledger.jsonl,skill-ledger.jsonl,curator-state.json}` 与 `npm run eval:skills`）。

### 7.1 分阶段观察节点

| 复盘节点 | 核心检验问题 | 及格线（健康） | 警报红线（需调参或返工） |
| --- | --- | --- | --- |
| **第 14 天（信号与信噪比体检）** | 1. 审批漏斗是否真正闭环？<br>2. 候选提炼的信噪比够不够？<br>3. `aux-review` 是否产生明显噪音或费用异常？ | - 批准→落盘转化率 **≥ 95%**（旧基线仅 30%）；`staged` 过期 **= 0**<br>- 候选人工采纳率（批准 / (批准+丢弃)）**≥ 40%**<br>- 至少 50% 新落盘技能在 14 天内产生 **≥ 1 次真实复用**<br>- `skill_result` 覆盖 `skill_used` **≥ 70%**（旧基线 6.25%） | - 采纳率 **< 20%**（说明触发过噪或提示词抓不住重点）<br>- 超过 50% 候选为流水账/一次性任务<br>- `aux-review` 触发的候选几乎全被丢弃 |
| **第 30 天（闭环与归因体检）** | 1. 技能是不是越用越好、好坏拉开差距？<br>2. 零使用沉底是否改善？<br>3. Curator 首轮归档是否准确无误杀？ | - 有效反馈（隐式 outcome + 人工 👍/👎）覆盖活跃技能 **≥ 50%**，`confidence > 0` 的技能占比 **≥ 50%**（旧基线 0%）<br>- 满 14 天宽限期的自进化技能中，零使用比例 **≤ 25%**<br>- 发生过至少 1 次 `patch` 迭代，且 `reuse_after_patch` 为正<br>- Curator 首次归档无误伤手写/活跃技能（误归档恢复率 **≤ 10%**） | - 超过半数技能 30 天后 `confidence` 仍为 0<br>- 反复出现同一坑却未触发 `patch` 或 `PITFALL` 反转<br>- 用户频繁因误归档去归档箱手动恢复 |
| **第 90 天（长期生产力与防膨胀体检）** | 1. 技能库规模是否受控？<br>2. 是否具备开放「分级自动通过」的条件？ | - 活跃自进化技能库规模稳定可控（无几十条近重复窄技能堆积）<br>- 复用高频技能（`proven` / `uses ≥ 5`）对应的同类任务返工/重试率明显低于无技能基线<br>- 回滚账本无异常损坏，`.archive/` 与主目录边界清晰 | - 技能数持续膨胀 > 50 条且大多近重复 → **触发开启 Phase 3 opt-in LLM 整合（umbrella）**<br>- 人工审核疲劳明显且 30/90 天采纳率持续 **≥ 75%** → **触发升级为「分级自动采纳」** |

### 7.2 复盘采集清单（一行核对）
1. 跑 `npm run eval:skills` 与 `npm run gate:fast` 确认离线基准 31/31 与性能预算零退化；
2. 统计 `~/.dsh/plugin-data/skill-evolve/ledger.jsonl` 中最近 14/30 天的 `propose` / `approve` / `discard` / `skill_used` / `skill_result` / `skill_feedback` 计数；
3. 检查 `registry.json` 中自进化技能的 `stage` / `maturity` / `confidence` / `uses` / `patches` / `helpful` / `harmful` 分布；
4. 检查 `skill-ledger.jsonl` 中 `create` / `patch` / `archive` / `restore` / `rollback` 比例，抽查 3 条近期落盘的 `SKILL.md` 看是否符合「记教训不记流水账」。

### 7.3 演进闸门：何时从「全量人审」升级为「分级自动通过」
- **当前保持人审的理由**：技能会持久注入未来会话上下文，在缺少重型静态安全扫描器与自动 LLM 整合器的前提下，放开全自动写盘容易出现错误否定教训（硬化为数月误拒）与近重复碎片堆积；且 Phase 1 已将审核成本降至「即时角标 + 看 Diff 一点落盘 + 一键撤销」。
- **触发升级的量化条件**：在 **30 天复盘**满足「人工采纳率 ≥ 75% 且回滚率 ≤ 5%」时，启用**分级采纳**——对**自有未锁定技能的小幅 `patch`** 或 **跨 ≥2 个独立历史会话证实（`verdict: 'strong'`）** 的候选自动落盘并弹「已自动更新 · 撤销」通知；新建 `single-session`、含 `paths:` 全局自动触发规则或大段重写仍保持人审。
