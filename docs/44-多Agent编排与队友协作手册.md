# 44 · 多 Agent 编排与队友协作手册

> **状态**：**最新**（活手册，随多 Agent 编排实践同步维护）  
> **生效日期**：2026-12-11  
> **前置必读**：[`AGENTS.md`](../AGENTS.md)（冷启动与红线）、[`27-开发与集成手册.md`](./27-开发与集成手册.md)（唯一权威十步开发与注册点手册）、[`28-性能审查手册.md`](./28-性能审查手册.md)（7 条性能预算）、[`31-代码审查提示词模板.md`](./31-代码审查提示词模板.md)（固化 Codex 审查标准）、[`35-ui-evolve-UI设计与扩展规范手册.md`](./35-ui-evolve-UI设计与扩展规范手册.md)（UI 与动效规范）  
> **配套角色库**：[`docs/agents/README.md`](./agents/README.md)（含项目经理 60 秒快速编排入口 [`project-manager.md`](./agents/project-manager.md)）

本手册沉淀 `dsh-evolve` 仓库在 Orca 环境下的多 Agent 协同研发体系，固化四个核心部分：**经实证核验的工程与环境事实**、**四类角色与边界（纯管理项目经理 + 三名专业队友）**、**可溯源的成熟开源人格体系（含 Codex 审查标准）**、以及**用例先行、Remote Web UI 配对实机闭环的高效编排工作流**。

---

## 1 · 重要事实（实证基线）

本节只记录经过仓库代码与本机命令实测验证的硬事实，作为所有编排决策的共同前提（不靠假设猜环境）：

### 1.1 项目架构与核心硬约束事实

1. **按功能拆包，不是按前后端分层**：四包不可合并、不可改名（`docs/27` §4 #5）：
   - `packages/core`（`@revxz/dsh-evolve-core`）：纯库，无 `apply()`、无 Cordis、无 React；
   - `packages/skill-evolve`（`@revxz/dsh-skill-evolve`）：检测器、hint 通道、目录预算、工具与命令，提供 `skillEvolve` Cordis 服务，**无任何 `/api/*` 路由**；
   - `packages/ui-evolve`（`@revxz/dsh-ui-evolve`）：`/api/ui-evolve/*` 路由、会话持久化、SSE、摘要/建议/速度/活动卡/Git 概览与写引擎，以及手写客户端 bundle `lib/client.js`，按请求可选消费 `skillEvolve` 服务（不缓存）；
   - `packages/mcp-evolve`（`@revxz/dsh-mcp-evolve`）：占位包，**`apply()` 故意抛错**，严禁“修复”它。
2. **前端零构建与原生 `SessionPanel` 槽位**：
   - `packages/ui-evolve/lib/client.js` 是手写无构建 bundle（注册 id 必须逐字等于 `@revxz/dsh-ui-evolve`，禁 `import`）。
   - 面板几何与停靠/折叠/排序由 DSH `0.3.0+` 官方 `SessionPanel` 负责（旧 `gutter.js` 与 `npm run sync` 已随 `docs/47` 退役），本插件通过 `SLOT_MANIFEST` 原生注册五个分栏（无内层 `.dsse-card` 嵌套，`.section.actions` 零 `<button>`）与五行环境遮蔽，改槽位/路由须同步 `docs/27` §7。
   - 主题颜色全部来自宿主 `--dsw-*`（见 `test/host-tokens.txt`），必须带兜底色，**禁用 `--dsw-alias-brand-text`**（`test/tokens.test.mjs` 强制 0 出现），零 `innerHTML`；分栏祖先链禁止 `container-type` / `filter` / `will-change`，并保留 `:has(.dsse-git-layer)` 0ms 包含块释放守卫（避免捕获无 portal 的 `position: fixed` 弹窗）。
3. **付费与性能护栏不可松动**：
   - 摘要每回合最多 1 次调用（≤ 6000 字、20s 超时、60s 失败冷却），**任意 `topCard !== 'recap'` 必须派生 `panelSummary = false`**；
   - `/suggestions` 无事件监听、按需 GET、HEAD 免费、**prepared 配置必须原样派发**（改动任意被 `callConfigEquals` 检查的字段即 `INVALID_PREPARED_CALL`）；
   - `scripts/perf-budget.mjs` 守卫 6 条量化预算 + `test/api.test.mjs` 守卫 SSE 帧只含 `{ agent, revision }`（`revisions.bump` 仅 8 处，过滤在 `stat` 之前）；
   - 状态文件 `STATE_VERSION = 4`、`PATH_VERSIONS` 门控 ≥ v3、不可读文件留着不删。
4. **测试、变异、审查与真机验收铁律**：
   - 单测耗时预算：`test/run.mjs` 单套件 > 4s 告警 / > 8s 失败，严禁测试中真实等待 1s 防抖或长轮询；
   - **变异独占锁**：`npm run gate:mutate -- --changed` 持有 `.mutate.lock` 并临时改写源码，运行期间**严禁并行编辑文件、跑外部单测或派审查子代理读源码**；变异只覆盖四类行为不变量，增删条目必须同步 `test/mutations.test.mjs` 的 `expected` 等式；
   - **代码审查三件套与红线**：`docs/31-代码审查提示词模板.md`（Codex rubric 原文 sha256 `ec60e7f3…190f219f`）+ `bounded-diff-code-review` 技能 + **一次性干净审查实例（严禁复用、并发 ≤ 3、失败即阻塞严禁降级自审、P3 只记不修、复核只喂 delta）**；
   - **真机测试铁律（用例先行 + Remote Web UI 配对实机）**：任何 `lib/*.js` 改动均须重启宿主（ESM 进程缓存不会热失效）；真机验收不再止步于 `/panel` 200 探活，必须**在开发启动时先按需求与原型编写真机测试用例**，待开发完成并重启宿主后，由测试工程师通过 **Remote Web UI 配对链接**连入真实 DSH 逐条执行，**全部用例真实通过并留证才算真机测试通过**；
   - **零冲突台账**：`docs/handover/01`–`04` 已冻结只读（`test/docs.test.mjs` 校验 sha256），新记录一律写入 `docs/handover/entries/YYYY-MM-DD-<type>-<slug>.md` 后执行 `npm run handover:build`。

### 1.2 本机 Orca 编排与工作区实证事实（2026-12-11 实测）

| 事实项 | 实测结果 | 编排应对方式 |
| --- | --- | --- |
| **Orca CLI 可执行文件** | `ORCA_CLI_COMMAND=F:\AI-tools\Orca\resources\bin\orca.exe` | 所有编排命令显式加 `--environment local`，多行文本一律用 `--spec-file` / `--body-file`，禁用 heredoc |
| **已安装 Orca 代理** | `claude`、`qoder-cn`、`antigravity`（默认）、`hermes`、`copilot`、`dsh` | 使用精确 agent id：`qoder-cn`、`hermes`、`claude` |
| **`--model` 启动参数支持差异** | `claude` 支持 `--model`（实测返回 `auto/deepseek-v4.1-flash[1m]` 等）；**`qoder-cn` 与 `hermes` 返回 `capability_unsupported`**（不支持启动时传 `--model`） | `claude` 显式传 `--model "auto/deepseek-v4.1-flash[1m]"`；`qoder-cn` 与 `hermes` 不传 `--model`，依赖各自本机配置 |
| **本机三代理当前模型核实** | `qoder-cn`：`~/.qoder-cn/settings.json` → `model.name = "Qwen4-Max"`；<br>`hermes`：`hermes status` → `Model: wb/minimax-m4`（`Provider: magpie`）；<br>`claude`：`~/.claude/settings.json` 与 `orca agent models` → `auto/deepseek-v4.1-flash[1m]`（default effort: `high`） | 换机或换模型后，启动前需先核对这三处配置，避免静默跑错模型 |
| **Orca 新 Worktree 依赖链接** | `package-lock.json` 将 `@deepseek-ai/schemastery` 链接到本地 DSH profile 绝对路径，在路径层级不同的子 worktree 上直接跑 `npm install` 会触发 `EMISSINGTARGET` | **严禁删除或改写 `package-lock.json`**；新建子 worktree 后，在 `.gitignore` 覆盖的 `node_modules/` 下为 `@revxz/*`（指向当前 worktree `packages/*`）及 `@deepseek-ai/*`、`@standard-schema/spec` 建立目录 Junction，随后即可全绿运行 `npm run gate:fast`（当前基线：**6416 passed, 0 failed**） |

---

## 2 · 团队角色矩阵与职责边界

本团队采用 **1 名纯管理型项目经理（Project Manager）+ 3 名常驻专业队友 + 按需派生的一次性 Codex 审查实例** 的星型编排结构：

| 角色 | Orca Agent ID | 目标模型 | 人格文件 | 核心职责 | 默认 `scope_files` | 默认 `forbidden_files` |
| --- | --- | --- | --- | --- | --- | --- |
| **0. 项目经理（PM / 编排指挥）** | `antigravity`（主会话） | 主会话模型 | [`docs/agents/project-manager.md`](./agents/project-manager.md) | **仅负责**：与用户讨论需求与方案、拆解并冻结任务单/接口契约、派发专业队友与一次性 Codex 审查、按实证证据验收放行、向用户汇报进度与阻塞 | `docs/tasks/**`、`docs/agents/**`、`docs/44-*.md`（治理与编排协调） | **严禁直接改动 `packages/**`、`scripts/**`、`test/**`、`docs/prototypes/**`**；严禁亲自跑开发测试/变异或降级自审 |
| **1. 后端工程师** | `qoder-cn` | `Qwen4-Max`（配置文件） | [`docs/agents/backend-engineer.md`](./agents/backend-engineer.md) | `core` / `skill-evolve` / `ui-evolve` 服务端模块、HTTP/SSE 路由、持久化、工具与命令、脚本、性能预算 | `packages/core/lib/**`、`packages/skill-evolve/lib/**`、`packages/ui-evolve/lib/*.js`（除 `client.js`）、`scripts/**`、包 `README.md` | `client.js`、`docs/prototypes/**`、冻结历史台账 |
| **2. 前端工程师** | `hermes` | `wb/minimax-m4`（Minimax M4，配置文件） | [`docs/agents/frontend-engineer.md`](./agents/frontend-engineer.md) | `client.js` 手写 bundle、DSH `0.3.0+` 原生 `SessionPanel` 槽位、全分栏一体化聚光灯卡片流、`--dsw-*` Token 契约、动效与无障碍、HTML 原型 | `packages/ui-evolve/lib/client.js`、`docs/prototypes/*.html`、`docs/35-*.md` | `packages/core/**`、`packages/skill-evolve/**`、服务端状态持久化、冻结历史台账 |
| **3. 测试与审查工程师** | `claude` | `auto/deepseek-v4.1-flash[1m]`（显式 `--model`） | [`docs/agents/qa-review-engineer.md`](./agents/qa-review-engineer.md) | **模态 A（常驻 QA）**：开发启动时按需求与原型先写真机测试用例；负责复现、单测/契约、变异与 `gate:fast` / `perf-budget`；开发完重启宿主后通过 **Remote Web UI 配对链接**逐条执行真机测试用例；<br>**模态 B（一次性 Codex 审查者）**：每轮每单元新开干净 `claude` 实例，按 Codex rubric 独立审查 | 模态 A：`test/*.test.mjs`、`scripts/mutate-*.mjs`、任务单测试用例与验证矩阵、`R-` 条目；<br>模态 B：**严格只读** | 产品代码 `packages/*/lib/**`（只报缺陷不越权代改）、冻结历史台账 |

### 当前活跃编排 Run 注册快照（2026-12-11 创建并全部就绪）

- **Run ID**：`run_149e2875fb7b`
- **绑定工作区**：`0e1f26de-d51f-47c3-b145-b7aecc971119::C:/Users/26903/orca/workspaces/dsh-skill-evolve/dsh-evolve`（`RevxZxCx/dsh-evolve`）

| 队友 | Agent / Model | Mode | Task ID | Dispatch ID | Handle | 常驻状态 |
| --- | --- | --- | --- | --- | --- | --- |
| 后端工程师 | `qoder-cn` / `Qwen4-Max` | `structured` | `task_6e7e306e3f86` | `ctx_7ba11dc4a4b0` | `structworker_baa65ee9-395f-4075-b7cb-7c3cde10bb3c` | `READY_STANDBY`（`keptOpen: true`） |
| 前端工程师 | `hermes` / `wb/minimax-m4` | `structured` | `task_52bf77d39150` | `ctx_4450807e31c0` | `structworker_5e487724-7865-4c3c-8971-0249654fe112` | `READY_STANDBY`（`keptOpen: true`） |
| 测试与审查工程师（模态 A） | `claude` / `auto/deepseek-v4.1-flash[1m]` | `structured` | `task_c4d73eaa5034` | `ctx_2b7663df7c7f` | `structworker_92282022-d0a8-411e-9eee-36264a03aca7` | `READY_STANDBY`（`keptOpen: true`） |

> **句柄生命周期说明**：Orca Handle 属于运行时作用域；若 Orca 重启或出现 `terminal_handle_stale`，项目经理须先运行 `orca orchestration worker-list --environment local --run <runId> --json` 刷新当前有效句柄，严禁向过期句柄重复发信。

---

## 3 · 成熟人格来源与 Codex 审查标准

所有角色（含项目经理与三位队友）均采用**开源社区经过实战检验的成熟提示词**作为底座，叠加本仓库硬红线覆盖层，杜绝临场即兴发挥：

| 角色 | 上游项目 | 上游路径 | 固定 Commit SHA | 许可 | 原文 SHA-256（前 12 位） | 本仓库落盘与使用方式 |
| --- | --- | --- | --- | --- | --- | --- |
| **项目经理（主会话）** | [`msitarzewski/agency-agents`](https://github.com/msitarzewski/agency-agents) | `project-management/project-manager-senior.md` + `specialized/agents-orchestrator.md` | `dca2ec4dfad654e7e0b355786aa79566ecdeb7d1` | MIT | `70fb27cab174` / `3f900ee286eb` | 吸收忠实拆解、拒绝镀金蔓延、端到端管线调度、质量闭环与结构化进度汇报，强化「只讨论/派发/验收/汇报，绝不亲自参与开发与测试」铁律 → [`project-manager.md`](./agents/project-manager.md) |
| **后端工程师** | [`msitarzewski/agency-agents`](https://github.com/msitarzewski/agency-agents) | `engineering/engineering-backend-architect.md` | `dca2ec4dfad654e7e0b355786aa79566ecdeb7d1` | MIT | `ac717bde4848` | 去除 K8s/PostgreSQL 噪音，保留安全纵深、API 契约治理、数据演进安全与超时/冷却可靠性，叠加四包边界与 `docs/28` 预算 → [`backend-engineer.md`](./agents/backend-engineer.md) |
| **前端工程师** | [`msitarzewski/agency-agents`](https://github.com/msitarzewski/agency-agents) | `engineering/engineering-frontend-developer.md` | `dca2ec4dfad654e7e0b355786aa79566ecdeb7d1` | MIT | `1ae4cc10b2e0` | 保留编辑器集成工程、性能优先与 WCAG 2.1 AA 可达性，叠加零构建 `client.js`、DSH `0.3.0+` 原生 `SessionPanel` 槽位、`--dsw-*` 与 `docs/35` 动效分级 → [`frontend-engineer.md`](./agents/frontend-engineer.md) |
| **测试工程师（模态 A）** | [`msitarzewski/agency-agents`](https://github.com/msitarzewski/agency-agents) | `testing/testing-reality-checker.md` + `testing/testing-test-automation-engineer.md` | `dca2ec4dfad654e7e0b355786aa79566ecdeb7d1` | MIT | `6d32fcdb1142` / `4299d038e883` | 吸收“默认 `NEEDS WORK`、反对幻想放行、零容忍 `sleep()`、确定性隔离”，叠加 4s/8s 套件预算、四类变异准入与 Remote Web UI 用例先行实机闭环 → [`qa-review-engineer.md`](./agents/qa-review-engineer.md) |
| **全员验证铁律** | [`obra/superpowers`](https://github.com/obra/superpowers) | `skills/verification-before-completion/SKILL.md` + `skills/test-driven-development/SKILL.md` | `22f0b463e7a5e579904dd6211a520321035526f7` | MIT | `2befe7fc55bc` / `64b03fce4aee` | 注入全员：无新鲜命令退出码与实测证据不得宣称完成；Bug 修复强制 Red-Green 反向验证 |
| **代码审查（模态 B，硬性）** | [`openai/codex`](https://github.com/openai/codex) | `codex-rs/prompts/templates/review/rubric.md` | `a592c38c16cdd7623dacc9168926ebccedfb67d3` | Apache-2.0 | `ec60e7f36a1d` | **逐字节原样冻结**于 [`docs/31-代码审查提示词模板.md`](./31-代码审查提示词模板.md) 与 `~/.dsh/skills/bounded-diff-code-review/SKILL.md`（由 `npm run check:review-skill` 守门），**严禁摘要或篡改** |

### Codex 代码审查执行红线（双模态严格隔离）

1. **常驻 QA 不能直接自审**：`AGENTS.md` §3 第 5 条与 `docs/27` §2 第 6 步硬性规定**审查子代理必须一次性、严禁复用旧上下文**。常驻 `qa-review-engineer` 负责写用例、跑测试与变异；正式代码审查必须由项目经理为每个审查单元**新开一个全新的一次性干净 `claude`（`--model "auto/deepseek-v4.1-flash[1m]"`）实例**（不带 `--keep-open`，审完自动释放）。
2. **三段无摘要组装**：`docs/31` 第 1 节 Codex rubric 原文（逐字节粘贴）+ `docs/31` 第 2 节短任务与三项追加契约（单元契约、已知故意设计、一行式输出契约）+ 本单元文件路径（≤ 200 行、≤ 3 文件）。
3. **并发、收敛与阻塞**：≤ 200 行单发 1 个；200–600 行串行 2–3 个；> 600 行分批并行且**同时在途严格 ≤ 3 个**。输出强制 `[P0|P1|P2|P3] <file>:<line> — <什么坏了> — <怎么触发>`（区间 ≤ 10 行）；P0/P1 一批全修、局部 P2 同批修、**P3 本轮只记不修**；复核**再开新的一次性实例且只喂 delta**。审查实例超时或失败时**立即阻塞上报用户，严禁跳过或降级自审**。

---

## 4 · 高效多 Agent 协作工作流

本流程将四类角色直接映射到 [`docs/27-开发与集成手册.md`](./27-开发与集成手册.md) 的十步开发流程、§7 新功能准入与 §8 Bug 修复 SOP，核心原则是**“PM 只统筹不施工、契约与真机用例先行、前后端文件隔离并行、门禁独占、审查一次性、Remote Web UI 配对实机逐条验收”**。

### 4.1 端到端协作流程图

```mermaid
flowchart TD
    U["用户需求 / 原型 / 缺陷报告"] --> PM0["项目经理(PM): 与用户对齐 Q1-Q4/B1, 冻结接口契约并建 docs/tasks 任务单"]
    PM0 --> KICK["并行启动阶段"]

    KICK --> TC["测试工程师(claude 模态A): 按需求与原型预先编写【真机测试用例】写入任务单"]
    KICK --> SPLIT{"开发形态?"}

    SPLIT -->|"跨前后端新功能"| PAR["并行施工: 后端(qoder-cn) 与 前端(hermes) 按不重叠 scope_files 或 new-child 子工作树开发"]
    SPLIT -->|"纯后端 / 纯前端"| SINGLE["单侧直通: PM 派发对应工程师实现"]
    SPLIT -->|"Bug 修复"| BUG["QA 先建最小失败复现 B2 -> 对应开发定因横扫 B3 -> QA 反向验证 B4"]

    TC --> INT["PM 核对契约、用例表与注册点齐备(改槽位/路由须同步 SLOT_MANIFEST 与 docs/27 §7)"]
    PAR --> INT
    SINGLE --> INT
    BUG --> INT

    INT --> FAST["测试工程师(claude 模态A): 补齐单测 + 运行 npm run gate:fast + perf-budget"]
    FAST -->|"未通过"| FIX1["PM 回传责任工程师修复"]
    FIX1 --> FAST

    FAST -->|"全绿"| MUT["独占锁阶段(.mutate.lock): PM 确认全员停写, QA 串行跑 npm run gate:mutate -- --changed"]
    MUT -->|"有存活"| FIX2["补断言或修实现(同步 expected)"]
    FIX2 --> FAST

    MUT -->|"0 存活"| REV["QA 切片(<=200行/<=3文件) -> PM 派发全新一次性 claude(Codex rubric) 审查(并发<=3)"]
    REV -->|"发现 P0/P1 或局部 P2"| FIX3["责任工程师一批修复(P3 只记不修)"]
    FIX3 --> DELTA["PM 再派全新一次性 claude 复核(只喂 delta)"]
    DELTA -->|"未收敛"| FIX3

    REV -->|"0 P0/P1"| RESTART["PM 通知重启 DSH 宿主(清除主进程 ESM 与 bundle 缓存)"]
    DELTA -->|"收敛"| RESTART

    RESTART --> LIVE["测试工程师(claude 模态A): 通过 Remote Web UI 配对链接连入 DSH, 逐条执行预写真机测试用例"]
    LIVE -->|"任一用例失败"| FIX4["PM 定位归因并派发责任工程师修复 -> 回到门禁与复验"]
    FIX4 --> FAST

    LIVE -->|"全部真机用例真实通过并留证"| ACC["PM 验收放行: 沉淀 docs/handover/entries 分片 + handover:build + 向用户汇报交付"]
```

### 4.2 优化后的真机测试闭环（Test-Case-First + Remote Web UI）

为彻底消除「改完才临时想测什么」「只看 `/panel` 返回 200 就宣称真机通过」的假验收漏洞，所有涉及可见行为或接口联动的改动均执行三段式真机测试闭环：

1. **阶段 1 · 开发启动即先写用例（Test-Case-First）**：
   - 项目经理在建立 `docs/tasks/<task>.md` 并冻结需求/原型后，**立即派发测试工程师（`claude`）根据需求与原型编写《真机测试用例表》**（与前后端开发同步进行，零串行等待损耗）。
   - 每条用例必须写清：`用例 ID`、`前置条件`、`操作步骤`、`预期 DOM / 接口 / 视觉 / 数值结果`（如停靠宽态 300–360px 与窄浮层 280px、浅/深双主题、`reducedMotion`、网络静默与交互回执）；必要时配套编写可复跑的 `probe:live` JSON 步骤脚本。
2. **阶段 2 · 重启宿主 + Remote Web UI 配对实机执行**：
   - 代码通过 `gate:fast`、`gate:mutate` 与 Codex 审查收敛后，先重启 `DeepSeek Harness` 宿主（加载最新 `lib/*.js` 与 `client.js`）。
   - 测试工程师通过 **Remote Web UI 配对链接**连入真实运行的 DSH 宿主（可由 `npm run probe:live -- --steps <cases.json> --shot <out.png>` 自动签发配对链接并驱动无头 Chrome，或由 `POST /api/pair/issue` 获取配对链接后通过 Orca 内置浏览器 `orca-cli` 打开交互并截图），**严格逐条执行任务单里的全部 `TC-*` 用例**，记录实际结果与截图/DOM/接口证据。
   - **安全上下文例外显式标注**：若某用例依赖 HTTPS/安全上下文（例如非 HTTPS 局域网源下不可用的 `navigator.clipboard`），测试工程师必须明确标记为 `MANUAL_ELECTRON_CHECK`，由项目经理提示用户在 Electron 桌面窗口补做该项确认，严禁静默跳过或伪造 PASS。
3. **阶段 3 · 视觉美学与真指针交互硬门槛（2026-12-13 升级，缺一不可）**：
   - **严禁「纯 DOM 数字假放行」**：涉及 UI 变更的真机验收必须同时满足四条刚性标准，缺任一条即判定不通过：
     1. **真机高清截图强制目视审查（PM Eye-Check）**：QA 必须在真实宿主中截取关键状态的高清 PNG 截图（至少涵盖：浅色常态全览、深色常态全览、真实鼠标 hover 标题/工具栏状态、工作台三段切换与核心交互态、窄浮层态），存入 scratch 目录；**PM 必须用 `read_file` 亲眼逐张审视真实截图**，凡出现肉眼可见的错位、双框套娃、扫光溢出、文字截断、层次杂乱或按钮被遮挡，一律打回重修。
     2. **真指针 Hover + 命中硬校验**：对每一个可交互按钮（不得仅测 DOM 存在！），必须用真实指针事件（CDP `Input.dispatchMouseEvent` `mouseMoved`）悬停至按钮中心坐标，强验 `getComputedStyle(btn).visibility === 'visible'`、`parseFloat(opacity) >= 0.9`、`document.elementFromPoint(cx, cy)` 命中该按钮（或其子图标），绝不被官方 `.grip` / `.headToggle` 或兄弟浮层遮挡，且真实点击生效。
     3. **视觉洁净度与信息层级硬门槛**：核验所有扫光/波纹伪元素祖先必须 `overflow: hidden`（零溢出串色）、无冗余环境/上下文卡片霸占首屏压低核心代理与任务、所有按钮与行高对齐误差 ≤ 1px、窄浮层（280px）与停靠态（300–360px）均零横向溢出（`scrollWidth <= clientWidth`）。
     4. **纯干净冷启动硬门禁（严禁进程内预热/绕过）**：重启 DSH 宿主后，必须在**无 `--remote-debugging-port`、严禁连接 `127.0.0.1:9230` inspector、严禁任何进程内 monkey-patch 或手动预热**的纯干净冷启动状态下，直接运行 `npm run verify:live` 及真实 `/panel` 数据拉取，首次即稳定返回 HTTP **200**；凡冷启动出现 `503`/`500`/`401` 一律判 **P0 阻断退回**，绝不允许靠进程内预热变绿后放行或降级为“观察备注”。
   - **只有全部预写真机测试用例在真实 DSH 上真实执行通过并经 PM 逐张审图放行，才算真机测试通过**；测试工程师不得以单测全绿或 `verify:live` 200 替代用例与审图。
   - 任一用例或审图不通过，由项目经理归因后派发对应后端/前端工程师修复，并重走受影响门禁、delta 复核与真机审图复测。

### 4.3 三种场景快车道（避免过度流程化）

| 场景 | 参与角色 | 推荐工作区策略 | 关键提速点 |
| --- | --- | --- | --- |
| **A. 跨前后端新功能**（如新增面板卡 + 路由） | PM + 后端 + 前端 + QA + 一次性 Codex 审查 | **PM 先冻结契约，随后三线并行**：QA 写 `TC-*` 真机用例、后端写服务端、前端按原型与契约写 UI（存在共享文件冲突时用 `--worktree new-child`） | 契约先行 + 用例与开发并行，开发完即可直接进入单测/变异/审查/配对真机执行 |
| **B. 单侧改动**（纯后端逻辑或纯 UI/动效调整） | PM + 单个工程师 + QA + 一次性 Codex 审查 | `--worktree current` 单工作区串行接力，零分支合并成本 | 开发启动时 QA 同步写好精简 `TC-*` 用例，开发中只跑目标单套件，里程碑再跑全量 `gate:fast` |
| **C. Bug 修复** | PM + QA（B2/B4/真机）+ 责任开发（B3）+ 一次性 Codex 审查 | `--worktree current` | QA 先写最小红用例（确认非假故障 B1）与真机复现用例，开发横扫同形（B3），QA 反向验证（B4）+ 配对真机确认原症状消失 |

### 4.4 六条防撞车与边界硬护栏

1. **项目经理绝不下场写代码或跑测试**：PM 只负责与用户沟通、维护任务单、派发队友、审阅证据验收与汇报进度；所有编码、测试、变异与配对真机执行一律派发对应专业队友。
2. **契约与真机用例先行**：后端改 API 或配置键前先在 `docs/tasks/<task>.md` 冻结字段、类型、默认值与错误码；QA 同步基于需求与原型固化 `TC-*` 真机用例。
3. **文件所有权唯一入口**：同一时间同一文件只允许一个写入者；`packages/ui-evolve/lib/client.js` 与 `docs/35` 由前端工程师主责，后端严禁触碰（`gutter.js` 与 `npm run sync` 已随 `docs/47` 退役）。
4. **变异锁期间全队静默**：QA 启动 `npm run gate:mutate` 前，PM 确认后端与前端无在途写任务且所有浏览器探针已退出；变异期间 `.mutate.lock` 生效，全队禁止写文件、跑外部 `test/run.mjs` 或派审查读源码。
5. **事件驱动等待，严禁空转轮询**：派发后台命令或队友任务后，若无完全独立工作，立即结束当前回合等待 Orca 唤醒；严禁 `sleep` / `tail` / `until` / `echo` 空转。
6. **只增不改与显式暂存**：多 Agent 沉淀结论时各自在 `docs/handover/entries/` 新建不同 `<short-slug>` 的分片文件，最后统一运行 `npm run handover:build` 与显式 `git add <文件列表>` 提交（严禁 `git add -A`），Windows 推送带 `-c http.proxy=http://127.0.0.1:7890 -c http.sslBackend=openssl`。

---

## 5 · Orca 编排实战命令速查

> 下述命令中的 `$env:ORCA_CLI_COMMAND` 在本机为 `F:\AI-tools\Orca\resources\bin\orca.exe`。所有多行任务说明一律先落盘 `.md` 再通过 `--spec-file` / `--body-file` 传递。

### 5.1 新会话 60 秒恢复项目经理编排态

```powershell
# 1. 查看已有 Run 与常驻队友句柄
& $env:ORCA_CLI_COMMAND orchestration run-list --environment local --json
& $env:ORCA_CLI_COMMAND orchestration worker-list --environment local --run run_149e2875fb7b --json
& $env:ORCA_CLI_COMMAND orchestration task-list --environment local --run run_149e2875fb7b --json
```

若 Run 不存在或队友已关闭，参考 §5.3 使用 `worker-start --keep-open` 重新并行拉起 `qoder-cn`、`hermes`、`claude --model "auto/deepseek-v4.1-flash[1m]"` 并加载 `docs/agents/*.md`。

### 5.2 向已常驻队友派发具体任务（推荐）

```powershell
# 后端工程师 (qoder-cn / Qwen4-Max):      --to dispatch:ctx_7ba11dc4a4b0
# 前端工程师 (hermes / wb/minimax-m4):    --to dispatch:ctx_4450807e31c0
# 测试与审查 (claude / DeepSeek V4.1):    --to dispatch:ctx_2b7663df7c7f
& $env:ORCA_CLI_COMMAND orchestration send `
  --environment local `
  --to dispatch:ctx_7ba11dc4a4b0 `
  --type dispatch `
  --subject "实现 /api/ui-evolve/<feature> 后端路由与契约" `
  --body-file "C:\path\to\task-body.md" `
  --json
```

### 5.3 并行启动前后端与 QA 任务（PowerShell 并发模板）

需要新开独立子工作树（物理隔离）或重建三队友时，在单条 PowerShell 命令中并发启动：

```powershell
$orca = $env:ORCA_CLI_COMMAND
$defs = @(
  @{ Name = 'be'; Args = "orchestration worker-start --environment local --run run_149e2875fb7b --worktree new-child --name feat-be --agent qoder-cn --spec-file `"$env:TEMP\be-spec.md`" --json" },
  @{ Name = 'fe'; Args = "orchestration worker-start --environment local --run run_149e2875fb7b --worktree new-child --name feat-fe --agent hermes --spec-file `"$env:TEMP\fe-spec.md`" --json" }
)
$procs = foreach ($d in $defs) {
  $p = Start-Process -FilePath $orca -NoNewWindow -PassThru -WorkingDirectory (Get-Location) `
    -ArgumentList $d.Args -RedirectStandardOutput "$env:TEMP\$($d.Name).out" -RedirectStandardError "$env:TEMP\$($d.Name).err"
  $null = $p.Handle
  [pscustomobject]@{ Name = $d.Name; Process = $p }
}
foreach ($s in $procs) { $s.Process.WaitForExit(); "$($s.Name) exit $($s.Process.ExitCode)"; Get-Content "$env:TEMP\$($s.Name).out" }
```

### 5.4 派发一次性独立 Codex 代码审查（模态 B，严禁复用）

1. 由 QA 切分单元并落盘 diff（≤ 200 行、≤ 3 文件）：
   ```powershell
   git diff -U8 -- <unit-files> > "$env:TEMP\review-unit-1.diff"
   ```
2. 按 [`docs/agents/qa-review-engineer.md`](./agents/qa-review-engineer.md) §4 将「`docs/31` 第 1 节 Codex rubric 原文 + 短任务/契约/故意设计/输出契约 + 文件路径」写入 `"$env:TEMP\review-unit-1-spec.md"`（末行加 `Placement: this machine (local), the user named it.`）。
3. 由 PM 启动**不带 `--keep-open`** 的全新一次性 `claude` 实例（每批同时在途 ≤ 3 个，完成后自动释放）：
   ```powershell
   & $env:ORCA_CLI_COMMAND orchestration worker-start `
     --environment local `
     --run run_149e2875fb7b `
     --worktree current `
     --agent claude `
     --model "auto/deepseek-v4.1-flash[1m]" `
     --task-title "Codex Review Unit 1 (one-shot)" `
     --spec-file "$env:TEMP\review-unit-1-spec.md" `
     --json
   ```
4. 收敛后由 QA 将结论写入 `docs/handover/entries/YYYY-MM-DD-review-<slug>.md`。

### 5.5 Remote Web UI 配对实机测试执行（由 QA 队友执行）

重启 DSH 宿主后，QA 队友通过以下两种方式之一连入 Remote Web UI 配对链接，逐条执行任务单中的 `TC-*` 真机用例并留存截图/DOM/接口证据：

- **自动化探针方式（推荐用于批跑用例与回归截图）**：
  ```powershell
  # 自动签发本机配对链接并按 JSON 步骤执行 eval/wait/shot，退出自动清理浏览器
  npm run probe:live -- --steps "$env:TEMP\live-cases.json" --shot "$env:TEMP\live-result.png"
  # 若用户已提供或已签发指定配对链接：
  npm run probe:live -- --url "<pair-accept-url>" --steps "$env:TEMP\live-cases.json" --shot "$env:TEMP\live-result.png"
  ```
- **交互式浏览器方式（用于复杂点击、浮层拖拽、实时流式观察）**：通过 `POST http://127.0.0.1:19387/api/pair/issue` 签发配对链接（或使用用户提供的配对链接），经 Orca 内置浏览器（`orca-cli` `tab create` / `snapshot` / `click`）逐条执行 `TC-*` 用例并核验界面与接口回包。

---

## 6 · 验收与维护纪律

- 调整队友模型、角色边界或新增队友时，同步更新本手册 §1.2、§2 与 `docs/agents/` 对应人格文件；
- 升级上游开源人格提示词时，须保留并更新 Commit SHA、License 与 SHA-256 校验记录；
- `docs/31-代码审查提示词模板.md` 中的 Codex rubric 代码块受 `test/docs.test.mjs` 与 `scripts/check-review-skill.mjs` 字节级校验，**任何编排脚本或人格文档均不得修改其原文**。
