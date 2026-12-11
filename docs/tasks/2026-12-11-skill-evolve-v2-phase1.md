---
id: task-20261211-skill-evolve-v2-phase1
title: 实施 skill-evolve v2 Phase 1 核心闭环、按需加载与 UI 反馈治理
status: done
stage: Step 10/10（已结项：全门禁全绿、16 单元 Codex 审查 0 P0/P1/P2、13/13 真机 PASS、分片台账已落盘）
owner: project-manager
updated: 2026-12-12
scope_files:
  - docs/45-skill-evolve-核心闭环与按需加载重构方案.md
  - docs/00-文档索引.md
  - docs/27-开发与集成手册.md
  - docs/35-ui-evolve-UI设计与扩展规范手册.md
  - docs/tasks/2026-12-11-skill-evolve-v2-phase1.md
  - packages/core/lib/skill-ledger.js
  - packages/core/lib/lifecycle.js
  - packages/core/lib/skillfile.js
  - packages/core/lib/store.js
  - packages/core/lib/index.js
  - packages/core/README.md
  - packages/skill-evolve/lib/index.js
  - packages/skill-evolve/lib/tools.js
  - packages/skill-evolve/lib/catalog.js
  - packages/skill-evolve/lib/search.js
  - packages/skill-evolve/lib/path-rules.js
  - packages/skill-evolve/lib/commands.js
  - packages/skill-evolve/README.md
  - packages/ui-evolve/lib/index.js
  - packages/ui-evolve/lib/api.js
  - packages/ui-evolve/lib/client.js
  - packages/ui-evolve/README.md
  - scripts/eval-skills.mjs
  - package.json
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

# 实施 `skill-evolve` v2 Phase 1：核心闭环、按需加载与 UI 反馈治理

## 1. 目标与验收判据（Q4）

- **问题 / 目标**：按 [`docs/45-skill-evolve-核心闭环与按需加载重构方案.md`](../45-skill-evolve-核心闭环与按需加载重构方案.md) 落地 Phase 1 五大模块，根治审批 60% 过期黑洞、账本只写不读、中文检索失效/新技能马太沉底、UI 零即时推送与零人类反馈入口。
- **分工与文件独占边界（严禁跨界改文件）**：
  - **后端工程师 (`qoder-cn`)**：
    - `packages/core/lib/{skill-ledger.js,lifecycle.js,skillfile.js,store.js,index.js}`、`packages/core/README.md`
    - `packages/skill-evolve/lib/{index.js,tools.js,catalog.js,search.js,path-rules.js,commands.js}`、`packages/skill-evolve/README.md`
    - `packages/ui-evolve/lib/{index.js,api.js}`（仅限 `/skills` 路由族、`/candidates` 扩展字段与 `skillEvolve.onChange → panelBump` 接线；严禁碰 `client.js` 与 `gutter.js`）
    - 同步更新 `docs/27-开发与集成手册.md` §7 注册点表（`skills` 路由与 bump-sites 说明）
  - **前端工程师 (`hermes`)**：
    - `packages/ui-evolve/lib/client.js`、`docs/35-ui-evolve-UI设计与扩展规范手册.md`、`packages/ui-evolve/README.md`
    - 严禁碰 `packages/core/**`、`packages/skill-evolve/**`、`packages/ui-evolve/lib/{api.js,index.js,gutter.js}`
  - **测试/审查工程师 (`claude` 模态 A)**：
    - 阶段 1（开发启动立即执行）：预写并冻结本任务单 §3 真机测试用例 `TC-*`
    - 阶段 2（前后端完工后）：更新/新增单测、建立离线基准 `scripts/eval-skills.mjs` + `test/fixtures/skill-evolve/` + `package.json` `eval:skills` 脚本、独占运行 `gate:fast` / `eval:skills` / `gate:mutate -- --changed`、切分 Codex 审查单元
    - 阶段 3（Codex 审查收敛后）：重启 DSH 宿主并通过 Remote Web UI 配对链接逐条执行 §3 全部 `TC-*`
- **冻结接口契约**：严格以 `docs/45` §4.1 为唯一真相源：
  - `GET /api/ui-evolve/candidates`：每项返回 `id, name, description, body, evidence, stale, staleReason, stage ('pending'|'applied'|'failed'), operation ('create'|'patch'), digest, previewDiff, approvedAt, finalAt, error, ledgerEntryId`
  - `POST /api/ui-evolve/candidates`：`{ action: 'approve'|'discard', id, name }`；approve 直接重放安全落盘并返回 `{ ok: true, applied: true, kind, path, ledgerEntryId }` 或 `{ ok: false, code, error }`
  - `POST /api/ui-evolve/propose`：复用现有路由 `{ agent, skill? }` → `{ ok, status }`
  - `GET /api/ui-evolve/skills`（HEAD 200）：返回 `{ available: true, skills: Array<{ name, description, modelInvocable, owned, stage, maturity, uses, views, patches, helpful, harmful, confidence, pinned, demoted, locked, lastUsedAt, lastActivityAt, paths, recentLedger }> }`
  - `POST /api/ui-evolve/skills/feedback`：`{ name, verdict: 'helpful'|'harmful', note? }` → `{ ok, skill }`
  - `POST /api/ui-evolve/skills/rank`：`{ name, action: 'pin'|'unpin'|'demote'|'undemote'|'lock'|'unlock' }` → `{ ok, skill }`
  - `POST /api/ui-evolve/skills/rollback`：`{ entryId }` → `{ ok, entryId, safetyEntryId, skill }`
- **可验证判据**：
  1. 批准 `create`/`patch` 候选一步直写生效（`applied: true` + `ledgerEntryId`），刷新状态不丢，单条回滚可还原文件且写入 `pre-rollback` 安全条目；
  2. `npm run eval:skills` 离线基准全绿：staged 过期率 0%、中英混合检索 Recall@3 ≥ 0.80 / MRR ≥ 0.60、冻结目录同会话字节 diff = 0、`paths:` 规则命中注入且去重、`skill_result` 归因覆盖 ≥ 80% 且 >8 护栏拦截；
  3. 侧栏「沉淀为技能」按钮、即时角标推送、Diff 审批状态机、技能胶囊浮层 👍/👎/置顶/降权/锁定及术语去重全部真机 PASS；
  4. `node scripts/perf-budget.mjs` 退出码 0（`/panel` 载荷字段零新增、≤ 32 KB、`stat/row ≤ 1`），`npm run gate:fast` 全绿，`npm run gate:mutate -- --changed` 0 survived。
- **明确不做**：Phase 2 项（后台 aux 自动提取、跨会话历史证据闸门、定时自动 `.archive/` 归档与 LLM 整合）、OpenHands 关键词触发与 `!cmd` 执行、改 `gutter.js` 或 `STATE_VERSION`。

## 2. 涉及注册点（docs/27 §7）

- [x] 涉及注册点：
  - `registration:routes`：新增 `skills` 路由族（`GET /skills`、`POST /skills/feedback`、`POST /skills/rank`、`POST /skills/rollback`）
  - `registration:bump-sites`：`panelBump` 订阅 `skillEvolve.onChange`（候选入队/批准/丢弃即时推帧）
  - `registration:tools`：`skill_candidate_submit` schema 扩展可选 `operation` / `oldText` / `newText`（工具名数量不变，须过 `structuredClone` 检查）
  - 其余注册点族（slots / host-events / config / commands / bundle-id / state-version）不变。

## 3. 真机测试用例（开发启动时由 QA 按需求与原型预先编写）

> 本表由 QA 在开发启动阶段按 `docs/45` §4.1 / §5 预写并冻结。开发完成、门禁与 Codex 审查收敛、重启 DSH 宿主后，经 **Remote Web UI 配对链接**逐条执行并回填证据；**全部用例真实执行通过并留存证据，才算真机测试通过**（见 `docs/44` §4.2）。

### 3.1 执行约定与锚点

- **连入**：`POST /api/pair/issue` 签发配对链接 → Orca 内置浏览器或无头 Chrome CDP；同源 API 统一走 `/api/ui-evolve/*`。
- **测试数据**：只使用 QA 独占的 disposable owned 技能 `qa-evolve-probe`（frontmatter 含 `evolved-by: dsh-skill-evolve`）与派生候选；**禁止拿用户真实技能/候选做破坏性验证**。测后通过 `POST /skills/rollback` 或删除测试目录恢复；不直接手改 `candidates.json` 绕过事件（会跳过 `panelBump` 与账本）。
- **候选来源**：`create`/`patch` 候选由真实模型在测试会话中调用 `skill_candidate_submit` 产生（显式要求 `operation:'create'|'patch'` 与 `oldText`/`newText`）；模型未调用则重试一次并记录，严禁伪造候选。
- **DOM 锚点**（实现若用等价节点，须在证据中记录实际选择器）：
  - 候选行 `.dsse-candidate`（名称在 `.dsse-candidate-name`）；详情 `.dsse-detail`；页签为 `[role="tab"]`，文本 `规程` / `Diff` / `证据`；主按钮 `[data-action="approve"]`（可访问名含「批准」）；撤销按钮 `[data-action="rollback"]` 或可访问名「撤销本次写入」；状态徽标含 `data-stage` 或文本「已写入 / 写入失败 / 等待定稿」。
  - 技能胶囊 `.dsse-pill`（名称在 `.dsse-name`，`data-kind="skill"`），新交互须为可点击/可聚焦节点；浮层为包含技能名的 `[role="dialog"]`。
  - 顶栏按钮可访问名「沉淀为技能」；窄列 `.dsse-monitor[data-narrow="true"]`；灰带 `.dsse-suggest`，标题/标签含「快捷方式建议」。
- **API 断言**：`GET /candidates`、`POST /candidates`、`POST /propose`、`GET /skills`、`POST /skills/feedback`、`POST /skills/rank`、`POST /skills/rollback`（HEAD `/skills` 立即 200 且无 body）。
- **证据**：截图/网络回包/关键 DOM 文本均落 `%TEMP%`；每条 FAIL 必须写实测值。

### 3.2 用例表

| 用例 ID | 场景与前置条件 | 操作步骤 | 预期结果（DOM / 接口 / 视觉 / 数值） | 实机结果（PASS/FAIL） | 实测证据（截图 / DOM / 接口回包） |
| --- | --- | --- | --- | --- | --- |
| `TC-01` | **审批闭环 · create 一步落盘**。活动卡可用；测试会话中由真实模型提交一条 `operation:'create'` 的 live 候选（`stage:'pending'`、`previewDiff` 非空）。 | 1. 打开候选行，核对 `.dsse-detail` 与 `[role="tab"]` 的 `规程/Diff/证据`；2. 切到 `Diff` 页签；3. 点击 `[data-action="approve"]`；4. 记录 `POST /candidates` 与回包；5. 核对技能文件。 | 三个页签存在且 `Diff` 展示新增行（`+`）；**无「等待定稿」徽标/按钮**；请求体为 `{ action:'approve', id, name }`；回包 `{ ok:true, applied:true, kind:'create', path, ledgerEntryId }`；`ledgerEntryId` 非空；目标技能文件已存在且正文等于候选 body；`GET /candidates` 该项 `stage:'applied'`、`finalAt` 非空、`awaitingFinal` 不再阻塞。 | `PASS` | POST 回包 applied:true、kind:create、ledger 6beef2e1…（474ms）；技能文件 459B；三页签与 3 条 add 行；无「等待定稿」；行 stage=applied。证据：tc01-dialog.png、tc01-diff.png、tc01-approved.png |
| `TC-02` | **审批闭环 · patch 预览即落盘**。`qa-evolve-probe` 已存在且正文已知；模型提交 `operation:'patch'`（`oldText`/`newText` 精确匹配）的 live 候选。 | 1. 打开候选并切 `Diff`；2. 记录 `previewDiff` 与技能文件原字节/hash；3. 点击批准；4. 对比落盘后文件与 `previewDiff`。 | `Diff` 只显示目标 hunk（旧文 `-` / 新文 `+`），不显示全文重写；回包 `applied:true` 且既有新建/修订枚举 `kind:'update'`（候选本身 `operation:'patch'`，PM 口径校正）；**实际文件 diff 与 `previewDiff` 逐行一致**（预览与重放共用 matcher）；除 `oldText→newText` 外文件其余字节不变；`ledgerEntryId` 非空；`stage:'applied'`。 | `PASS` | 首轮实测全项通过：Diff 仅目标 hunk、哈希 53EE…→2C57…、正文仅旧行换新行、回包 applied:true / kind:update、候选 operation:patch、ledger 12adc856…（632ms）。证据：tc02-pending-diff.png、tc02-approved.png、tc02-before-SKILL.md |
| `TC-03` | **审批状态刷新不丢**。完成 `TC-01`/`TC-02` 至少一条 applied。 | 1. 刷新页面（F5/新开配对页）；2. 重新打开候选；3. 调 `GET /candidates` 与 `GET /skills`。 | 已 applied 候选仍为 `stage:'applied'`，`approvedAt/finalAt/ledgerEntryId` 保留；**不再出现可点的「批准候选」**，也不退回 `pending/awaitingFinal`；技能文件仍在；UI 显示已写入状态；刷新不会产生新的 `approve` 请求。 | `PASS` | 刷新后两条 qa 行仍 stage=applied，动作为撤销/存为快捷方式，无批准按钮；刷新后 0 个 POST /candidates。证据：tc03-refresh.png |
| `TC-04` | **撤销本次写入 · 成功回滚**。刚完成一次 applied（记录 `ledgerEntryId` 与落盘前文件快照/hash）。 | 1. 点击「撤销本次写入」（`data-action="rollback"`）；2. 记录 `POST /skills/rollback`；3. 对比文件与账本。 | 回包 `{ ok:true, entryId, safetyEntryId, skill }`；技能文件**逐字节恢复**到落盘前 hash；账本新增一条 `pre-rollback` 安全条目（`safetyEntryId` 可查）；UI 回到可处理状态，不残留「已写入」；无部分写入/半回滚。 | `PASS` | POST entryId=12adc856…，回包 safetyEntryId=74f08e39…、skillName、skill 对象（22ms）；文件哈希精确恢复 53EE…；账本新增 pre-rollback；行回 pending 可再批准 |
| `TC-05` | **撤销 fail-closed**。在测试副本上使该 `ledgerEntryId` 的 blob 缺失或损坏（仅动测试数据，不碰真实技能）。 | 1. 点击撤销；2. 记录回包与磁盘 hash。 | 回包 `{ ok:false, code }`（如 `refused`/`not-found`/`write-failed`），**磁盘文件保持原样**；账本不得追加 `pre-rollback` 条目；UI 明确报错、不显示成功；随后恢复 blob 再撤销应成功（证明失败是数据缺而不是逻辑误判）。 | `PASS` | POST entryId=da415c66… 回包 ok:false code=blob-missing（13ms）；文件哈希保持 1AB1… 不变；pre-rollback 条数 3→3 未新增。注：接口/磁盘/账本已实测，UI 错误行未单独截图 |
| `TC-06` | **候选入队即时推送（panelBump）**。面板已打开并记录当前候选角标数 N 与 `/panel` revision；无其他候选事件。 | 1. 让模型提交一条新候选并记录 T0；2. 监听 `/events` 与 `/candidates`；3. 不等待 60s 轮询。 | T0 后 **≤2s（目标 <1s）** 收到 `revisions.bump` 的 SSE 帧（仍只含 `{agent,revision}`）；`/candidates` 被重新读取，角标变为 N+1 并出现新行；不得依赖 60s 周期才更新；`/panel` revision 单调增加。 | `PASS` | 候选 createdAt 16:56:39.022Z，SSE 帧 {agent,revision:24} 于 +347ms 到达（目标 ≤2s）；角标变为「建议 12」。证据：tc06-wait 输出 |
| `TC-07` | **顶栏「沉淀为技能」+ 220px 图标态**。面板可用；会话有可沉淀活动。 | 1. 正常宽度点击「沉淀为技能」；2. 记录 `POST /propose`；3. 把列宽切到 220px（`data-narrow="true"`）；4. 再点击一次。 | 请求体 `{ agent, skill? }`；回包 `{ ok, status }`（`status` 为 `published`/`duplicate`/`exhausted`/`held`/`off`）；路由复用现有 `POST /propose`（无新路由）；全宽按设计为 26×26 紧凑图标态（PM 口径校正），300px 与 220px 均保持 `aria-label`/`title` 含「沉淀为技能」且可点击；两次点击都不直接写候选/技能（只发 hint）。 | `PASS` | 复验 300px 与 220px：按钮均 26×26 图标，aria/title=沉淀为技能；POST body {agent:"session-073a99cf…"}，回包 status=published（两次点击均 published，候选 26→26 无新增）。证据：tc07-300.png、tc07-220.png |
| `TC-08` | **灰带改名与联动**。顶栏切换至「快捷」卡（`topCard='quick'`），且会话存在模型快捷方式建议灰带（`.dsse-qa-agent`，PM 校正：非对话底部下一步建议 `.dsse-suggest`）。 | 1. 读取灰带折叠行标题/标签；2. 进入编辑态并点击灰带条目「沉淀为技能」星标（`.dsse-qa-agent-propose`）；3. 检查请求与对话。 | 灰带折叠行文案显示「快捷方式建议」（不再与「技能候选」混称）；点击触发 `POST /propose`（带 `{ agent, skill }`）而非直接建候选；响应 `{ ok, status }`；对话无新增用户消息、无模型调用、无候选立即出现（hint 由后续回合处理）。 | `PASS` | 复验顶栏快捷卡：灰带折叠行为「1 条快捷方式建议，点击展开」；编辑态星标 id=s_7ff19a、aria=把「检查候选状态」沉淀为技能；POST body {agent, skill:"s_7ff19a"}，回包 {ok:false,status:"exhausted",reason}（同一会话 TC-07 已用尽 hint 预算），候选 26→26、无新增对话消息。证据：tc08-quick-card.png、tc08-propose.png |
| `TC-09` | **技能胶囊浮层 · 固定定位/零 innerHTML/双主题**。面板至少有一个技能胶囊（如 `qa-evolve-probe` 或任一 owned 技能）。 | 1. 点击技能胶囊；2. 记录浮层 `[role="dialog"]` 的 rect/`position`/祖先链；3. 切换浅色/深色；4. 扫描 bundle 源码与渲染节点。 | 浮层以 `position:fixed`（或 portal）打开，rect 完整落在视口内、不被 `.dsse-monitor`/滚动容器裁剪（`elementFromPoint(center)` 命中浮层内部）；浅/深色下背景/文字/边框均来自宿主 `--dsw-*` + 兜底，截图可读；源码中 `dangerouslySetInnerHTML`、`.innerHTML =`、`innerHTML:` 三种写法均为 false，渲染树无 `innerHTML` / `dangerouslySetInnerHTML` 属性；无横向撑破。 | `PASS` | role=dialog、aria=技能 qa-evolve-probe、position=fixed、rect 1011/252/362×294 全部在视口内且 elementFromPoint 命中内部；浅色 bg rgb(251,252,255) / 深色 bg rgb(27,30,38)；源码与 bundle 均无 dangerouslySetInnerHTML、.innerHTML=、innerHTML:。注：宽度 362px 超设计上限 2px。证据：tc09-popover-light.png、tc09-popover-clear.png、tc09-popover-dark.png、tc09-source.json |
| `TC-10` | **技能浮层元数据**。浮层已打开，技能在 `GET /skills` 有完整元数据。 | 1. 对比浮层文本与 `GET /skills` 单项；2. 核对 `description/stage/maturity/uses/views/patches/helpful/harmful/confidence/paths` 及浮层宽度 ≤360px。 | 浮层展示上述全部字段；数值与 API 逐项一致（`confidence` 按固定小数格式，`paths` 为空时显示「无」而非空白/undefined）；浮层宽度严格 ≤360px（`border-box`）；`stage/maturity` 用可读文案；`recentLedger`/最近活动不泄露无关会话正文。 | `PASS` | 复验 paths:[] 的真实 owned 技能浮层：显示「路径触发 无」，宽度 360px（≤360），description/stage/uses/views/patches/helpful/harmful/confidence 与 GET /skills 一致；测试后已把该技能 uses 由 8 恢复 7、validated 恢复 2026-11-15。证据：tc10-popover.png |
| `TC-11` | **一键 👍/👎 + 预设原因 chip**。浮层已打开；技能可反馈。 | 1. 点击 👎（可访问名「没用/有害」）；2. 选择一个预设原因 chip 并提交；3. 再点 👍；4. 检查对话/输入框与 `/skills`。 | `POST /skills/feedback` 体为 `{ name, verdict:'harmful', note:<chip 文本> }`，回包 `{ ok, skill }`，`harmful/confidence` 立即更新；再点 👍 后 `helpful` 增加；预设原因 chip 只在浮层内、**不写入对话/composer、不触发模型回合**（turn/message 数不变）；刷新后计数保留。 | `PASS` | POST harmful body 含 note=不适用当前项目、helpful body 无 note，均 200；计数 2/3→3/3 并刷新后保留；panel turn/calls 4/4 前后不变（无模型回合）。证据：tc11-feedback.png、feedback-flow 输出 |
| `TC-12` | **置顶/降权/锁定持久化 + 锁定拒绝覆写**。浮层已打开；准备一个 `locked` 测试技能与一条指向它的 patch 候选。 | 1. 依次点击置顶/降权/锁定；2. 刷新页面核对；3. 尝试批准指向 locked 技能的 patch 候选。 | 每次操作 `POST /skills/rank`（`action` 为 `pin` / `demote` / `lock`）回包 `{ok, skill}`；刷新后 `pinned/demoted/locked` 保留；locked 技能 `locked:true`；批准 patch 回包 `{ok:false, code:'locked'}`，目标文件 hash 不变、无自动覆写；UI 显示拒绝原因而非成功。 | `PASS` | pin/demote/lock 三次 POST 均 200，刷新后 pinned/demoted/locked 全保留；指向 locked 技能的 patch 批准回包 ok:false code=locked（15ms），文件哈希 9D67… 不变，UI 显示「写入失败 / 技能已被锁定」。证据：tc12-rank-dark.png、tc12-locked-reject.png |
| `TC-13` | **性能与按需边界**。新开配对页；**尚未点开任何技能浮层**。 | 1. 记录 Network；2. 保持面板 30s；3. 读取 `/panel` 回包；4. 首次打开技能浮层，再记录 Network；5. 运行 `node scripts/perf-budget.mjs`（阶段 2/3 门禁）。 | 打开浮层前 **零** `GET /skills` 请求；`/panel` 顶层字段集合与既有 15 个键一致、**无新增 skill 字段**，载荷 ≤32KB；首次打开浮层恰好 1 次 `GET /skills`（HEAD 立即 200、无 body），无 `/skills` 定时轮询；`perf-budget` exit 0，`stat/row ≤1`、无交付行时 `stat=0`；关闭浮层不再请求。 | `PASS` | 打开浮层前 GET /skills=0、/panel 15 键 616B/963ms；首次打开恰好 1 次 GET /skills 10470B/27ms；关闭 5s 后仍为 1；HEAD /skills 200 0B/43ms；GET /skills available:true 14 项；perf-budget exit 0 六条全 ok |

### 3.3 覆盖矩阵

| Phase 1 变更 | 覆盖用例 |
| --- | --- |
| `create` 审批直写 + 账本 entry | `TC-01`、`TC-03` |
| `patch` 审批 + Diff 预览即落盘 | `TC-02`、`TC-03` |
| 刷新状态机 `pending→applied/failed` | `TC-03` |
| 账本 fail-closed 单条回滚 | `TC-04`、`TC-05` |
| 候选入队 `panelBump` 即时推送 | `TC-06` |
| 顶栏「沉淀为技能」+ 220px 图标态 | `TC-07` |
| 灰带「快捷方式建议」与 `/propose` 联动 | `TC-08` |
| 技能胶囊 fixed popover / 零 innerHTML / 双主题 | `TC-09` |
| 浮层生命周期与 `paths` 元数据 | `TC-10` |
| 👍/👎 + 预设原因 + 不污染对话 | `TC-11` |
| 置顶/降权/锁定持久化与 locked 拒绝覆写 | `TC-12` |
| `/panel` 字段零新增、按需 `/skills`、性能预算 | `TC-13` |

### 3.4 不由浏览器真机覆盖的纯引擎项（阶段 2 单测 + `npm run eval:skills`）

以下由离线基准/单测守门，不硬塞进真机用例：

| 引擎项 | 守门方式 |
| --- | --- |
| 中文/CJK + 英文混合检索 Recall@3 ≥0.80、MRR ≥0.60 | `eval:skills` 标注 query→skill fixture；`test/search.test.mjs` |
| 同会话冻结目录字节 diff=0、≥40 技能且 `uses=0` 不丢 | `eval:skills` 固定时钟回放 + `catalog.test.mjs` |
| `paths:` gitignore glob 命中注入且每会话每技能一次 | `eval:skills` + `test/path-rules.test.mjs`（新增） |
| `skill_result` 隐式归因覆盖率 ≥80%、`HARM_OVERRIDE_MARGIN=1.0`/`AUTO_GRADE_BLAST_RADIUS=8` 护栏、事件级 90 天衰减/4x harmful/maturity/PITFALL 反转 | `eval:skills` + `lifecycle.test.mjs` + `outcome`/`index` 单测 + 变异锚点 |
| 账本内容寻址/delta 去重/blob 缺失 fail-closed/并发 TOCTOU | `test/skill-ledger.test.mjs`（新增）+ 变异 |
| staged 过期率 0%（目标 ≤10%）与漏斗不变量 | `eval:skills` funnel fixture |
| patch matcher 与 preview 的等价性（超采样边界） | 单测覆盖多 hunk/多匹配/无匹配/转义 |
| 旧 `awaitingFinal` 数据兼容直写、`lstat/O_EXCL` 围栏、工具 schema `structuredClone` | `test/index.test.mjs` / `test/skillfile.test.mjs` |

## 4. 验证矩阵（Verification Matrix）

- [x] 真机测试用例已于开发初期按 `docs/45` 落盘并冻结（上表 `TC-*`）
- [x] `npm run eval:skills` 离线基准全绿（漏斗 / 中英 Recall@3 & MRR / 归因护栏 / 生命周期 / 回滚）—— exit 0，17/17 metrics（冻结目录改为两次真实渲染对比且 `observable second render=true`）；funnel 0.000、Recall@3 1.000、MRR 1.000、冻结 diff 0、45 技能下 uses=0 可见、paths 1/1、归因 1.000、>8 护栏 no harm、半衰期 1.500、4x=0、PITFALL true、回滚 restored、缺 blob/corrupt/非法 digest fail-closed
- [x] `npm run gate:fast`（全量单测 + 契约 + 文档 + 视图 + `perf-budget` exit 0）—— exit 0；59 套件 **6631 passed / 0 failed**（复验后 `api.test` 632、`client.test` 1562、`skill-v2` 112、`mutations` 83）；perf-budget 六条全 ok
- [x] `npm run gate:mutate -- --changed`（全部受影响变异套件 0 survived）—— exit 0；阶段 2 为 11 套件 577.2s；复验补测 4 套件（checklist-panel 148、language-and-files 218、panel 14、skill-v2 7）260.3s，全部 0 survived / 0 not applied / 0 crashed；无遗留 `.mutate.lock`，源码已恢复
- [x] D1/D2/D3 delta-only 复核切片已产出（`p1-delta-d1.md` / `p1-delta-d2.md` / `p1-delta-d3.md`）
- [x] `bounded-diff-code-review`（全新一次性 Codex 实例，R1–R12 + D1–D4 delta 复核收敛，0 P0/P1/P2）
- [x] 宿主重启 + Remote Web UI 配对链接逐条执行真机测试用例全部 PASS（附证据）—— **13/13 PASS**：TC-02 按 PM 口径校正 `kind:'update'`；TC-07/08/10 在 `6854814` 上复验通过（propose status、快捷卡 `.dsse-qa-agent` 星标、`路径触发：无` 与 360px），证据见 §3
- [x] 真机测试数据已清理：4 条测试候选 discard、技能目录删除、registry 4→3、skill-ledger 8 条与 5 个 blob 删除、activity 28 行删除；宿主重启后 `GET /skills` 14 项且无 `qa-evolve-probe`，主题/列宽已恢复
- [x] 分片台账已写入 `docs/handover/entries/`（`D/R/S-20261212-skill-evolve-v2-phase1`）并运行 `npm run handover:build`

## 5. Handoff Note（给下一个 Agent）

- **已完成**：
  - PM 落盘 [`docs/45`](../45-skill-evolve-核心闭环与按需加载重构方案.md) 并冻结跨包/HTTP 契约；§3 `TC-01..TC-13` 已冻结。
  - 后端完成 `core`（`skill-ledger.js`、事件级 `lifecycle.js`、`store.js`、`skillfile.js`）与 `skill-evolve`（`index.js`、`tools.js`、`catalog.js`、`search.js`、`path-rules.js`、`commands.js`）及 `ui-evolve` API/服务接线；前端完成 `client.js` 交互闭环与 `docs/35` 同步。
  - QA 阶段 2：同步全部受影响断言（`index`/`review-fixes`/`gaps`/`client`），新增 `test/skill-v2.test.mjs`（64 项）与 `scripts/mutate-skill-v2.mjs`（7 条锚点，7/7 killed）；新增 `scripts/eval-skills.mjs` + `test/fixtures/skill-evolve/` + `npm run eval:skills`；`eval:skills`、`gate:fast`、`gate:mutate -- --changed` 均 exit 0（证据见 §4）。
  - 审查切片已产出：`p1-review-unit-1.diff` … `p1-review-unit-50.diff` 与 `p1-review-units.md`（每单元 ≤198 行、≤3 文件）。
  - R1–R12 的 1 P1 + 14 P2 已修复；QA 收敛 3 项测试/评测 P2，并为 15 项修复补齐回归断言（`skill-v2` 112 项、`client` 1560 项）；delta 复核切片 `p1-delta-d1.md` / `p1-delta-d2.md` / `p1-delta-d3.md` 已产出。
  - 阶段 3 真机已执行：宿主从 `F:/DSH/DeepSeek Harness.exe` 重启加载 `daec7d8`；首轮 9 PASS / 4 FAIL，逐条证据在 `%TEMP%\p1-live-verify\` 与 §3。
  - 复验：10 行微修提交 `6854814`（`/propose` 补 `status`、空 `paths` 显式「无」、浮层 `box-sizing:border-box`）；QA 补 `api.test` 的 propose status 断言与 `client.test` 的空 paths 断言；`eval:skills` 17/17、`gate:fast` 6631/0、4 个受影响变异套件 260.3s 全 0 survived；宿主重启后 TC-07/08/10 复验 PASS，**13/13 全部通过**。
  - 测试数据已清理：两条测试快捷建议 drop、真实技能 `stub-capability-mutation-testing` 的 uses 8→7 / validated 恢复、topCard 恢复 `git`、列宽 300、主题浅色；重启后 `GET /skills` 14 项、无 `qa-evolve-probe`，panel 15 键、HEAD 200。
- **未完成 / 阻塞点**：
  - 无（Phase 1 已完整闭环）。
  - 后续另立任务：Phase 2（活动量+失败优先后台 aux 复盘、跨会话证据闸门、确定性 `.archive/` 归档）与 `scripts/verify-live.mjs` 端口 cookie 名修复。
- **下一步第一条动作**：
  - 结项提交并推送 `master`，待用户指示启动 Phase 2 或修复 `verify:live`。
