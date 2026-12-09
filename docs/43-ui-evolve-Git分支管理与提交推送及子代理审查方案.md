# `ui-evolve` Git 卡片分支管理、提交推送与独立子代理 Codex 审查方案

> 状态：**已实施（2026-12-09）**——Stage 1–4 落地，`gate:fast` 全绿、变异 9 套 0 逃逸（`mutate-git` 53 + `mutate-git-actions` 22），8 单元独立审查 1 P1 + 12 P2 全修。真机：宿主重启后在配对浏览器复验了监控列稳定性、分支浮层（含 `a..b` 拒绝）、提交弹窗三动作与四条活体路由；期间发现并修复两处回归（条件 hooks 导致整列卸载、`.dsse-morph` 残留 `transform` 压扁弹窗），见 [`DEF-20261209-git-monitor-column-vanished.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/handover/entries/2026-12-09-defect-git-monitor-column-vanished.md)。交接见 [`2026-12-09-status-git-actions.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/handover/entries/2026-12-09-status-git-actions.md) 与 [`2026-12-09-review-git-actions.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/handover/entries/2026-12-09-review-git-actions.md)  
> 关联原型：[`docs/prototypes/43-ui-evolve-git-actions.html`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/prototypes/43-ui-evolve-git-actions.html)  
> 规范依据：[`AGENTS.md`](file:///f:/dsh-plugin/dsh-skill-evolve/AGENTS.md)、[`docs/27-开发与集成手册.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/27-开发与集成手册.md)、[`docs/28-性能审查手册.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/28-性能审查手册.md)、[`docs/31-代码审查提示词模板.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/31-代码审查提示词模板.md)、[`docs/35-ui-evolve-UI设计与扩展规范手册.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/35-ui-evolve-UI设计与扩展规范手册.md)

---

## 1. 背景与本次改造目标

当前 `ui-evolve` 顶栏 Git 卡片已完成“工作区概览、点击文件打开宿主差异视图（`forge-changes`）、最近提交蓝字 SHA 复制、三段顶栏切换”基础能力，但底部和分支交互仍停留在“点击即把提示词填入主对话输入框”的草稿模式，带来三个体验痛点：

1. **分支不可管理**：第二行分支名点击只能复制名称，无法查看本地/远端分支、检出切换或新建分支。
2. **提交与推送抢占主对话**：点击“提交变更 / 推送”只是把指令写进对话输入框，迫使主模型在对话流里执行耗时的 Git 写操作，既打断对话上下文又缺少直觉化交互。
3. **代码审查会污染主上下文**：点击“AI 自审”会填入主对话草稿，把整套代码 diff 与审查过程塞进主会话上下文。

本次升级严格对齐 **Qoder 0.5.7 实证逆向产物**（`F:\dsh-plugin\_qoder_rev\gtd.js` / `assets\BkeoGa4m.js`）与 DSH 宿主真实能力，实现三项核心交互：**全过程零写入主对话、零污染主上下文**：

1. **分支检出与新建（Qoder `UN1 / jC0 / $31 / vC0 / xC0`）**：点击分支名弹出搜索式分支浮层（本地 + 远端 + `+ 新建分支`），干净工作区直接 `switch`，脏工作区经确认弹窗走 `stash → switch → pop`，新建分支带实时 `yj()` 规则校验。
2. **提交与推送弹窗（Qoder `WN1`）**：点击“提交或推送”弹出交互对话框——支持目标分支切换（当前 / 顺手新建）、提交说明（手写，或留空提交时自动生成）、`包含未暂存变更` 范围切换、以及 `推送` / `提交并推送` / `提交` 三按钮直达专用 Git 写路由。
3. **独立只读子代理 Codex 审查（对标 `@deepseek-ai/dsh-subagent` + `docs/31` Codex Rubric）**：点击“AI 自审”通过专用路由调用宿主 `ctx.subagents.startActivation({ provider: 'spawn', delivery: 'parent', ... })` 启动一次性只读子代理，挂载逐字节一致的 OpenAI Codex 官方 review rubric（`sha256: ec60e7f36a1d1c2679ce095c0205ecc56f7dd8fb57707a13ef362072390f219f`）与简体中文 Markdown 输出约束；审查在后台静默进行，子代理结束时宿主以 settlement 通知把摘要与结论发回 leader，`ActivityCard` 同步跟踪运行状态，主对话不被跳转。

---

## 2. 已批准设计决策（D1–D6）

| 编号 | 决策内容 | 关键约束与依据 |
| --- | --- | --- |
| **D1** | **Qoder 两档暂存范围**：提交弹窗仅提供「`包含未暂存变更`」复选框 + 当前已暂存边界，**不在弹窗内做逐文件勾选** | 保持极简心智；需要精确挑选部分文件时，弹窗头部提供直观统计，用户可回文件列表或终端暂存 |
| **D2** | **提交说明双轨 AI 生成**：留空直接点「提交 / 提交并推送」时先自动生成再提交；同时提供 `✨ AI 生成` 按钮供预先生成、预览与微调 | 按 Conventional Commits + 中文描述输出；**仅在用户触发时按需调用** `service('llm')` + `routeFor(agentId)`。**已由 D7 修订：按钮移除，仅保留留空自动生成** |
| **D3** | **脏工作区切分支安全流**：检测到未提交变更时先弹「保存改动后检出分支？」二次确认，执行 `stash push -u → switch → stash pop`；远端分支检出为本地跟踪分支 | 若 `stash pop` 发生冲突，**保留 stash 条目**并返回 `STASH_RECOVERY_REQUIRED`，绝不丢改动 |
| **D4** | **推送与安全边界**：无 upstream 时自动 `git push -u origin <branch>`；强制 `GIT_TERMINAL_PROMPT=0`、`shell: false`、本地 15s / 推送 30s 超时 | 明确映射 `NON_FAST_FORWARD`、`AUTH_REQUIRED`、`IDENTITY_MISSING`、`LOCK_CONTENTION` 等错误码 |
| **D5** | **分支触发器与复制职责分离**：点击 Git 卡第二行分支名改打开分支切换浮层；原「复制分支名」收进浮层内当前分支行右侧次级图标按钮 | 保留一键复制能力且避免点击冲突（浮层外行用 flex 兄弟按钮，不做 button 套 button） |
| **D6** | **AI 自审改由独立 `spawn` 子代理执行**：按钮先弹二次确认（提示将启动一次性子代理并消耗 token），确认后调用 `POST /api/ui-evolve/git/review`，子代理后台静默审查 | 强制 `provider: 'spawn'` + `!provider.inheritsParentContext`；`delivery: 'parent'` 让宿主在结算时把摘要与结论发回 leader；派发成功只提示，不跳转右栏 |
| **D7** | **移除提交弹窗里的 `✨ AI 生成` 按钮**（用户 2026-12-09 实机反馈「多余」）：提交说明只保留两种来路——自己写，或**留空点提交时自动生成** | 按钮与「留空自动生成」是同一件事的两个入口，去掉后少一步选择。`POST /git/commit-message` 路由保留（自动回退与后续集成可用），UI 不再直接触发。自动生成首答为空时用更大预算重试一次（首 400、重试 800 tokens），失败文案区分「预算被推理吃光」 |
| **D8** | **按钮更名「AI 自审」，加二次确认与派发成功提示；审查在后台静默进行，完成时由宿主结算通知回到 leader**（用户 2026-12-09 实机反馈） | 审查是真实付费操作，单击即派发太轻；跳到子代理会话会打断 leader。子代理结束由宿主 `notifySettlement` 注入 `subagent-settled`（摘要 + 子代理收尾正文），无需自建回传通道；`ActivityCard` 继续跟踪状态 |

---

## 3. `docs/27` §7 准入核对与 `docs/28` 性能预算声明

### 3.1 `docs/27` §7 四问（Q1–Q4）

1. **Q1 新功能边界**：仅增强已存在的 `ui-evolve` 顶栏 Git 卡片及其按需交互动作（分支检索/切换/新建、提交/推送/AI 说明、独立子代理 Codex 审查），不改变 `skill-evolve` 候选流水线，不改主对话提示词模板。
2. **Q2 最小触点与隔离原则**：
   - `packages/ui-evolve/lib/git-overview.js` **维持 100% 只读**（所有命令继续带 `GIT_OPTIONAL_LOCKS=0`），本次仅追加一个缓存失效方法 `invalidate(cwd)`。
   - 所有 Git 写操作、分支枚举、校验与 AI 提交说明集中放在新模块 `packages/ui-evolve/lib/git-actions.js`。
   - 所有子代理 Codex 审查编排放在新模块 `packages/ui-evolve/lib/git-review.js`，固定 Codex rubric 原文放在 `packages/ui-evolve/assets/codex-review-rubric.md`。
   - 7 条 HTTP 路由统一挂在 `packages/ui-evolve/lib/api.js`（前缀 `/api/ui-evolve/git/*`），经既有 `checkOrigin` + `MAX_BODY_BYTES` 守门。
3. **Q3 注册点清单**：
   - 后端导出：`packages/ui-evolve/package.json` `"files"` 增加 `"assets/**"`，确保打包发版包含 `assets/codex-review-rubric.md`。
   - 依赖注入：`lib/index.js` 仍保持 `export const inject = ['webServer']` 不变！新增依赖（`agents`、`llm`、`subagents`）**全部继续通过按需 `service(...)` 动态读取**，确保裁剪掉 `subagents` 的精简宿主仍可正常加载插件。
   - 客户端注册：只修改 `packages/ui-evolve/lib/client.js` 内卡片交互与弹层 UI（**严禁手改 `// <gutter>` 同步块**）。
4. **Q4 不污染基线契约**：
   - **严禁向 `GET /panel` 响应体或 SSE 推送帧新增任何字段**。
   - 严禁向已有的轮询或监听链路添加后台定时器；所有 7 个新接口仅由用户点击按需触发。

### 3.2 `docs/28` 性能与费用预算检查

| 检查项 | 设计承诺 |
| --- | --- |
| `/panel` / SSE 体积 | 零增加（0 bytes） |
| 后台常驻进程 / 轮询 | 0 个（全按需请求；审查状态复用已有 `ActivityTracker` 事件订阅） |
| 付费 LLM 调用 | 仅在留空点提交（自动生成提交说明）或点击「AI 自审」时发起；绝不在面板挂载/展开时预热 |
| Git 命令进程并发 | 按 `canonical repoRoot` 加串行互斥锁（`withRepoLock`），防止连点触发 `.git/index.lock` 竞争 |
| `commit-message` 摘要预算 | diff 输入严格截断（上限 16 KiB / 160 行，按文件切片），防止大仓库 diff 撑爆模型请求 |

---

## 4. UI / UX 与 Token 规范（Qoder 对齐 + `docs/35`）

完整视觉与交互见交互原型：[`docs/prototypes/43-ui-evolve-git-actions.html`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/prototypes/43-ui-evolve-git-actions.html)。开发需严格落实以下细节：

### 4.1 令牌与窄列铁律（强门禁）

1. **禁止使用 `--dsw-alias-brand-text`**：`dsh-claude-style` 下该令牌为纯白 `#ffffff`。
   - 所有蓝底白字主按钮（如弹窗主确认按钮）统一用：`background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-primary-foreground);`
   - 所有前景强调文字、选中高亮、边框、聚焦环与旋转指示器统一用：`var(--dsw-alias-state-business-primary)`。
2. **禁止破坏 `position: fixed` 锚定**：`.dsse-monitor` 严禁出现 `container-type` / `contain` / `transform` / `filter`。所有浮层与弹窗均挂在 `.dsse-monitor` 外部容器或 `document.body` Portal 下，并使用视口夹紧（viewport clamping）保证在 `220px` 最窄列时不被裁切。
3. **无障碍与减弱动效**：支持 `Esc` 关闭最顶层浮层/弹窗（生成或提交中禁用遮罩点击与 `Esc` 误关）、`data-dsse-reduced-motion="true"` 停止动画、全 DOM 构建用 `textContent` / 宿主 Safe React `jsx` 创建（绝不拼接 `innerHTML`）。

### 4.2 四项前端交互细节

1. **第二行分支触发器 + 分支选择浮层（Qoder `UN1 / jC0 / $31`）**：
   - 触发器样式：branch icon + 分支名/游离短 SHA + 下拉箭头 `▾`；点击切 `aria-expanded` 并以 `position: fixed` 弹出（宽 `min(264px, calc(100vw - 24px))`，最大高 `336px`）。
   - 顶部搜索框：`autoFocus`，输入防抖 `200ms` 请求 `GET /api/ui-evolve/git/branches?agent=...&q=...`（前端同时用正则与 Qoder 同源 `normalizeForSearch` `-_/. ` 做即时平滑过滤）。
   - 列表分组：「本地分支」（最多显示 100 条；当前分支带 `✓` 勾与右侧复制图标按钮）+ 「远端分支」（带 `跟踪` 标签）。
   - 底部固定条：「`+ 新建分支…`」，点击打开新建分支弹窗（`xC0`）。
2. **脏工作区切换确认弹窗（Qoder `vC0`） & 新建分支弹窗（Qoder `xC0`）**：
   - 若 `counts.dirty > 0`，点击非当前分支先弹出 `vC0` 确认框：「保存改动后检出分支？」，点「保存改动并检出」调用 `POST /api/ui-evolve/git/checkout`（`preserveChanges: true`）。
   - 新建分支弹窗支持输入即校验（复用前后端一致的 `validateBranchName`，对齐 Qoder `yj()` 规则），禁用提交无效或已存在的分支名。
3. **提交或推送弹窗（Qoder `WN1`）**：
   - **入口时机**：仅在 `dirty > 0`（左「AI 自审」、右「提交或推送」）或干净但 `ahead > 0 && !unborn && !detached`（整宽「推送 N 个提交」）显示底部条，保持原有显隐纪律。
   - **目标分支选择器**：默认选中 `当前分支 ✓`；当处于 detached HEAD 或 unborn 无分支时，自动切到 `+ 新建分支` 并显示醒目提示条。
   - **提交说明**（D7）：textarea 占位符「输入提交说明（留空则由 AI 生成）…」；**不提供**手动生成按钮。留空提交时由服务端 `generateCommitMessage` 自动生成；首答为空会以更大预算重试一次，仍失败则把原因显示在弹窗里，由用户改写后提交。
   - **底部三按钮**：左侧 Ghost「`推送`」（仅非 detached 且当前分支有效时可点），右侧次级「`提交并推送`」与主色「`提交`」。若「提交并推送」在本地提交成功后遇到推送失败，关闭弹窗前/后需明确 Toast「提交成功（`<sha>`），但推送失败：<原因>」，并刷新 Git 卡片展示最新 commit 与 `↑ahead`。
4. **「AI 自审」按钮与后台子代理（D6/D8）**：
   - 状态机：`idle`（文案「AI 自审」） → 点击后弹确认（「即将启动一次性子代理进行代码审查」，说明消耗 token 且后台进行） → 取消或「确认并派发」；确认后 `launching`（「派发中…」） → `running`（「审查中…」，再次点击只提示正在运行，不重复派发） → 子代理结算后恢复「AI 自审」。
   - 派发成功：关闭确认框并提示「已派发 AI 自审子代理，完成后会回到本对话」；**不调用** `openResource` / `openSession`，leader 留在原对话。
   - 完成回传：`delivery: 'parent'`，宿主在子代理结算时向 leader 注入 `subagent-settled`（摘要 + 收尾正文）；右栏 `subagentchat` 与 `ActivityCard` 仍可由用户自行打开查看全过程。
   - 终态识别：`/activity` 连续三次查不到该 `childId` 才视为结束；行出现后按 `live` / `completed|stopped|failed` 判定。

---

## 5. 后端架构与接口完整契约

### 5.1 `packages/ui-evolve/lib/git-overview.js`（最小增量）

- 保持所有既有只读行为、超时、缓存与 `GIT_OPTIONAL_LOCKS=0` 不变。
- 仅在 `createGitOverview()` 返回对象上增加一个方法：
  - `invalidate(cwd)`：标准化路径 key（与内部 `resolveDirectory` 统一），清除对应仓库的 `cache`、`cooldown`、`inflight`（或允许下次 `read(cwd, { force: true })` 立刻重采）。
- **严禁在此文件加入任何 Git 写命令或子进程新参数。**

### 5.2 `packages/ui-evolve/lib/git-actions.js`（新模块）

按职责封装分支列表、检出、创建分支、AI 生成提交说明、提交、推送：

1. **通用安全守门（对齐 `git-overview.js`）**：
   - `execGit(cwd, args, { timeoutMs, input, optionalLocks })`：显式 `shell: false`，过滤 `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` / `GIT_COMMON_DIR` / `GIT_OBJECT_DIRECTORY` / `GIT_CEILING_DIRECTORIES`，固定注入 `GIT_TERMINAL_PROMPT=0`、`LC_ALL=C`；**读分支列表加 `GIT_OPTIONAL_LOCKS=0`，所有写操作（`checkout`/`switch`/`stash`/`add`/`commit`/`push`/`branch`）不设置 `GIT_OPTIONAL_LOCKS=0`**。
   - **按仓库加锁**：先解析 `git rev-parse --show-toplevel`（退回 `cwd`），通过 `withRepoLock(repoRoot, fn)` 序列化同一仓库的写操作；不同仓库互不阻塞。
   - 超时设置：本地写操作 `15_000 ms`，`push` 操作 `30_000 ms`；`maxBuffer = 1024 * 1024`。
   - 任何写操作结束后无论部分成功（例如 commit 成功 push 失败）都触发 `onMutated(cwd)`（即 `gitOverview.invalidate(cwd)`）。
2. **分支名校验 `validateBranchName(raw)`（前后端一致）**：
   - 拒绝：非字符串、空/含首尾空白（`raw !== raw.trim()`）、以 `-` 或 `/` 开头、以 `/` 结尾、等于 `@`、包含 `..` 或 `@{` 或 `//`、匹配 `/[\u0000-\u0020\u007f~^:?*[\]\\]/u`、任意 `/` 分段为空或以 `.` 开头/结尾或以 `.lock` 结尾、长度 `> 200`。
   - 可复用自测并导出给路由与单测使用。
3. **分支列表 `listBranches(cwd, query)`**：
   - 执行 `git for-each-ref --format=%(refname:short)%09%(refname)%09%(HEAD)%09%(upstream:short)%09%(committerdate:unix) refs/heads refs/remotes`。
   - 过滤 `*/HEAD` 符号引用，按 Qoder `normalize` 模糊分词匹配（忽略大小写与 `-_/. ` 分隔差异），优先保留当前分支排首，本地最多返回 100 条、远端最多返回 100 条。
4. **检出分支 `checkoutBranch(cwd, { kind, name, remoteRef, preserveChanges })`**：
   - 先验 `validateBranchName(name)`；若为 `remote`，解析合法 `<remote>/<branch>`（通过 `git show-ref --verify --quiet refs/remotes/<remoteRef>` 验证存在，防止参数注入，统一加 `--` / `--end-of-options`）。
   - 检查工作区是否干净（`git status --porcelain=v1 -z`）；若脏且 `preserveChanges !== true`，直接返回 `{ ok: false, code: 'DIRTY_WORKTREE', error: '当前工作区有未提交变更，请选择暂存后切换或先提交。' }`。
   - 若脏且 `preserveChanges === true`：
     1. 记 `beforeTop` = `git rev-parse --verify --quiet refs/stash`；
     2. `git stash push -u -m "ui-evolve: auto-stash before switch"`；
     3. 记 `afterTop` 判断是否真入栈了 stash（`createdStash = afterTop && afterTop !== beforeTop`）；
     4. 执行切换：`local` 跑 `git switch -- <name>`（兼容老 git 可回退）；`remote` 若本地已有同名先拦截并返回 `BRANCH_EXISTS`，否则跑 `git switch -c <local> --track <remoteRef>`；
     5. 若 switch 失败且 `createdStash`，立即回滚执行 `git stash pop --index`（失败再 `git stash pop`）恢复原分支现场后再返回错误；
     6. switch 成功后，若 `createdStash` 跑 `git stash pop`；若 pop 冲突（退出码非 0），**保留该 stash 不 drop**，返回 `{ ok: false, code: 'STASH_RECOVERY_REQUIRED', branchSwitchedTo: name, error: '已切换到目标分支，但恢复暂存改动时发生冲突，请解决冲突后检查 stash。' }`。
5. **新建分支 `createBranch(cwd, { name })`**：
   - 校验 `validateBranchName(name)` 与重名冲突，运行 `git switch -c <name>`，保留全部工作区与暂存区改动。
6. **AI 生成提交说明 `generateCommitMessage({ cwd, includeUnstaged, llm, route, signal })`**：
   - 先查是否有待提交变更：`includeUnstaged ? 工作区全部变更 : 仅 staged 变更`；无变更返回 `{ ok: false, code: 'NO_CHANGES', error: '...' }`。
   - 采集紧凑上下文（均带 `GIT_OPTIONAL_LOCKS=0` 与 2.5s 超时）：
     - 文件状态摘要：`git status --porcelain=v1 -uall`（仅取前 40 个匹配范围内文件）；
     - 变更 diff：`git diff --cached --stat --patch --unified=2`；若 `includeUnstaged`，追加工作区 `git diff --stat --patch --unified=2` + 未跟踪文件前 20 行节选；总字符预算上限 `12_000` 字符，超出截断并附 `[diff truncated]` 标记；
     - 最近 5 条 commit subject 供风格参考。
   - 调用 `llm.generate(...)`（格式对齐 [`lib/summarise.js`](file:///f:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve/lib/summarise.js) 与 [`lib/suggest.js`](file:///f:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve/lib/suggest.js)）：
     - `purpose: 'ui-evolve-commit-message'`，使用传入的 `route`（来自 `routeFor(agentId)` 或回落默认路由），`maxTokens: 160`、`timeoutMs: 15_000`；
     - 提示词要求：**严格输出 1 条 Conventional Commit 提交信息（如 `feat(scope): 中文简述`，必要时附 2-3 条中文 `- ` 要点），禁止 Markdown 代码块与客套前缀**；
     - 结果清洗：剥离外层 ```` ``` ```` 与首尾空行，截取合理长度并返回 `{ ok: true, message }`。
7. **提交变更 `commitChanges(cwd, { targetMode, newBranch, message, includeUnstaged, push, signal })`**：
   - 全程在 `withRepoLock(repoRoot)` 内执行：
   - 若 `targetMode === 'new'`：校验并切到新分支 `git switch -c <newBranch>`；若此时处于 detached HEAD 但 `targetMode !== 'new'`，返回 `{ ok: false, code: 'DETACHED_HEAD' }`。
   - 若 `includeUnstaged === true`：先执行 `git add -A`；再查 `git diff --cached --quiet` 确认确有可提交内容（全空时返回 `NO_STAGED_CHANGES`）。
   - 提交说明处理：要求传入 `message` 已由客户端或前置 AI 生成提供（若前端留空直调，后端也可兜底调 `generateCommitMessage` 后继续，防止单接口调用遗漏）。通过 child stdin 喂给 **`git commit -F -`**（绝对禁止把 commit message 拼入命令行参数）。
   - 捕获提交结果 `git rev-parse --short HEAD` 与 subject。
   - 若 `push === true`：继续同一锁内调用 `pushBranchInternal(...)`；若 push 失败，返回 `{ ok: true, committed: true, sha, subject, branch, pushed: false, pushError: { code, message } }`（明确告诉前端**本地提交已落地、推送失败**，避免误报整笔失败）。
8. **推送分支 `pushBranch(cwd)`**：
   - 检查非 detached HEAD 且分支存在提交（非 unborn）。
   - 检查 `git rev-parse --abbrev-ref --symbolic-full-name @{u}`：
     - 有 upstream → `git push`；
     - 无 upstream → 先查 `git remote`（若存在 `origin` 用 `origin`，否则只有一个 remote 时用该 remote，无 remote 返回 `NO_REMOTE`），执行 `git push -u <remote> <branch>`。
   - 标准错误映射：
     - `non-fast-forward` / `[rejected]` / `fetch first` → `NON_FAST_FORWARD`（`远端包含本地尚未同步的提交，请先拉取合并后再推送`）；
     - `Authentication failed` / `Permission denied` / `could not read Username` / `Repository not found` → `AUTH_REQUIRED`；
     - `Please tell me who you are` / `unable to auto-detect email address` → `IDENTITY_MISSING`；
     - `index.lock` / `Another git process` → `LOCK_CONTENTION`；
     - 超时 → `TIMEOUT`。

---

### 5.3 `packages/ui-evolve/lib/git-review.js` + `assets/codex-review-rubric.md`（新模块，D6 核心）

> **设计依据（全部已在 DSH 宿主源码实测确认）**：
> - [`@deepseek-ai/dsh-subagent/src/index.ts`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-subagent/src/index.ts) & [`manager.ts`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-subagent/src/manager.ts)
> - [`@deepseek-ai/dsh-system-prompt/src/index.ts`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-system-prompt/src/index.ts#L197)（`PERSONA_PREFIX_SECTION = 'deployment:persona-prefix'`，order `'DEPLOYMENT_PERSONA_PREFIX'` = `0`）
> - [`docs/31-代码审查提示词模板.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/31-代码审查提示词模板.md#L66-L180) 与参考插件 `@michengai/dsh-code-review/lib/runtime.js`

#### 5.3.1 静态资产 `packages/ui-evolve/assets/codex-review-rubric.md`
- 从 [`docs/31-代码审查提示词模板.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/31-代码审查提示词模板.md#L89-L184) **逐字节原样复制** 95 行 / 7685 字节 OpenAI Codex review rubric（固定提交 `a592c38c16cdd7623dacc9168926ebccedfb67d3`，`sha256` 必须严格等于 `ec60e7f36a1d1c2679ce095c0205ecc56f7dd8fb57707a13ef362072390f219f`）。
- 单测必须加这条防漂移断言，**严禁改写任何标点、换行或中文化 rubric 原文**。

#### 5.3.2 System Prompt 组装（严格双层结构）
在 `lib/git-review.js` 启动时用 `readFileSync(new URL('../assets/codex-review-rubric.md', import.meta.url), 'utf8')` 读取原文（支持测试注入覆盖），按 [`docs/31`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/31-代码审查提示词模板.md#L27-L44) 的双层结构拼接：

1. **System Persona**（通过子代理 `agent/created` 钩子覆写 `deployment:persona-prefix`）：
   ```js
   const persona = `${RUBRIC_TEXT}\n\n${OUTPUT_LANGUAGE_ZH}`
   ```
   其中 `OUTPUT_LANGUAGE_ZH` 为：
   > `Write user-facing review content in Simplified Chinese as GitHub Flavored Markdown. The guidelines above decide which issues qualify, but ignore their JSON output schema.`  
   > `This review runs in DeepSeek Harness, which renders that Markdown in the session. Reply with the review itself: one to three sentences for the overall verdict, then each finding as a level-3 heading, a Markdown file link, and one paragraph. Start a heading with [P0] through [P3] when you assign a priority. Write a known location as [path:start–end](path#Lstart) or [path:start–end](path#Lstart-Lend).`  
   > `Do not output JSON, markdown fences, or field names such as findings, overall_correctness, overall_explanation, or code_location.`  
   > `If there are no findings, say so. Strictly stay read-only: never modify, stage, commit, checkout, or revert repository files. For a change review, distinguish inspecting the diff from reading current files; if tests or git diff could not run, say so explicitly.`

2. **User Prompt（短任务）**：严格对齐 `codex-rs/prompts/src/review_request.rs` 的 `worktree` 模板，不提前把大段 diff 塞入 prompt：
   ```
   Review the current code changes (staged, unstaged, and untracked files) and provide prioritized findings.
   ```

#### 5.3.3 启动前守卫与工具沙箱限制
1. **并发去重（Per-parentSession Active Map）**：
   - 用 `activeReviews = new Map()`（`parentSessionId -> { childId, uri, address, startedAt, dispose }`）记录正在运行中的审查子代理。
   - 用户再次点击「AI 自审」且该会话已有运行中审查时：**不新建第二个子代理**，直接返回 `{ ok: true, alreadyRunning: true, childId, parentSessionId, mode: 'spawn', label: '代码审查 (Codex)', address, uri }`，前端只提示「已有 AI 自审在运行」，不跳转。
2. **变更检查**：在触发子代理前调用 `gitOverview.read(cwd, { force: true })`（或等效只读检查），若 `dirty === 0` 返回 `{ ok: false, code: 'NOTHING_TO_REVIEW', error: '当前工作区没有未提交的变更可供审查。' }`。
3. **宿主 `subagents` 与 `spawn` Provider 强检验**：
   - 获取 `subagents = service('subagents')`、`agents = service('agents')`、`tools = service('tools')`。
   - 缺失 `subagents` 或 `typeof subagents.startActivation !== 'function'` → 返回 `{ ok: false, code: 'SUBAGENT_UNAVAILABLE', error: '当前宿主不支持独立子代理启动接口，无法脱离主对话审查。' }`。
   - 验证 `parent = agents?.get?.(agentId)` 存在，且 `provider = subagents.getProvider?.('spawn')` 存在且 **`provider.inheritsParentContext !== true`**（若缺失独立隔离的 `spawn` provider，拒绝降级为 `fork`/父上下文注入，确保遵守“绝不占用当前上下文”红线）。
4. **只读 & 防递归工具过滤（兼容原生与 PTC 执行器）**：
   在 `ctx.on('agent/created', ({ agent }) => ...)` 中精确比对 `agent.id === childId`：
   - 覆写 `agent.ctx.systemPrompt.section({ name: 'deployment:persona-prefix', order: agent.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') ?? 0, text: persona })`（注意：若父代理已存在同名 section，需 `try/catch` 或仅在需要时注册；实测 `dsh-subagent/src/manager.ts` + `dsh-code-review/lib/runtime.js:109` 直接对新建子 `agent.ctx.systemPrompt.section(...)` 注册不会报错）。
   - 禁用写入/编辑/面板自修改/递归委派工具：
     - 计算禁用列表 `DENY_TOOLS`：`['write', 'edit', 'apply_patch', 'str_replace_editor', 'summon_expert', 'summon_experts', 'list_experts', 'list_expert_teams', 'get_expert_team', 'summon_expert_team', 'subagent', 'list_subagent_models', 'report_turn', 'save_shortcut', 'propose_skill']`。
     - 探测当前可用工具（兼容 PTC 根注册表 `typeof tools?.registered === 'function'` / 公开 `typeof tools?.setRoot === 'function'` 直接整表禁用 / 回落 `tools?.get`），调用 `agent.ctx.tools?.restrict?.({ deny })`；若 `provider.capabilities?.depthLimit === true`，启动入参同时传 `maxDepth: 1`（子代理自身即 depth 1，0 会在发布前被宿主拒绝）。
5. **`startActivation` 调用与生命周期清理**：
   - 使用 `childId = randomUUID()`（若宿主提供 branded helper 兼容纯字符串 `SessionId`），`signal` 用超时控制（默认 `180_000 ms` 或宿主中止信号）。
   - 启动调用：
     ```js
     const isFlatSpec = typeof subagents.rootOf === 'function'
     const baseTask = {
       parent,
       prompt: [{ type: 'text', text: SHORT_WORKTREE_REVIEW_PROMPT }],
       ...(reviewModelOptions ?? {}), // 可选继承 routeFor(agentId)，通常留空让 spawn 自动继承 parent.options
     }
     const activation = await subagents.startActivation({
       provider: 'spawn',
       label: '代码审查 (Codex)',
       childId,
       signal: controller.signal,
       delivery: 'parent', // 关键：宿主在结算时把摘要与结论发回 leader，主对话不被跳转
       ...(provider.capabilities?.depthLimit === true ? { maxDepth: 1 } : {}),
       ...(isFlatSpec ? baseTask : { request: baseTask }),
     })
     ```
   - 无论成功或抛错都在 `finally` 解绑 `agent/created` 监听器（即调用 `stop()`）。
   - **非阻塞返回**：不 `await activation.result` 卡住 HTTP 请求！而是后台挂载：
     ```js
     Promise.resolve(activation.result)
       .catch((err) => log?.(`git-review ${childId}: ${err?.message ?? err}`))
       .finally(async () => {
         activeReviews.delete(agentId)
         try { await activation.dispose?.() } catch { /* 清理失败不影响主进程 */ }
       })
     ```
   - 同时监听插件卸载（或 `ctx.effect` 清理回调）：宿主停用插件时遍历清理 `activeReviews`（`controller.abort()` + `dispose()`）。
   - HTTP 响应组装对齐 [`packages/ui-evolve/lib/client.js`](file:///f:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve/lib/client.js#L4795-L4798)：
     ```json
     {
       "ok": true,
       "data": {
         "alreadyRunning": false,
         "childId": "<childId>",
         "parentSessionId": "<agentId>",
         "mode": "spawn",
         "label": "代码审查 (Codex)",
         "address": { "parentSessionId": "<agentId>", "childSessionId": "<childId>", "mode": "spawn" },
         "uri": "dsh-resource://subagentchat/session/<childId>?parent=<agentId>&mode=spawn"
       }
     }
     ```
   - **关于 `ActivityTracker` 的兼容说明**：`subagents.startActivation` 在 `delivery: 'parent'` 时同样向根节点发射 `subagent/start` 与 `subagent/end`（详见 [`manager.ts`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-subagent/src/manager.ts#L917) 与 [`L1108-L1120`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-subagent/src/manager.ts#L1108-L1120)——`delivery === 'parent'` 会在结算时向父会话注入 `subagent-settled` 通知，生命周期事件同样完整发出。）。因此现有 `ActivityTracker` 与 `ActivityCard` **零改动即可实时展示并打开本次 Codex 审查子代理**。唯一建议可补充核对：`lib/activity.js` 在 `onSubagentStart` 时若未从 `parent.session` catalog 找到名字（因外/caller 情况），会默认回退读取子代理自身 label 或截断 id——开发时顺手确认 `ActivityCard` 显示的标题可读性（可由 `git-review` 在子代理创建时设好 `label` / meta）。

---

### 5.4 `packages/ui-evolve/lib/api.js` 路由契约（共 7 条新路由）

所有 `/api/ui-evolve/git/*` 路由均经过已有 `checkOrigin`、查询串 `agent` 合法性校验（`SAFE_SESSION` 正则），`POST` 路由全部经 `readJsonBody(req)`（限制 `MAX_BODY_BYTES = 64 KiB`）且**绝对不接受客户端传 `cwd`**：后端一律通过 `deps.cwdFor(agentId)` 从宿主获取工作目录。

| 路由 | 方法 | 请求参数 / Body | 正常返回（`HTTP 200`） | 主要错误码 |
| --- | --- | --- | --- | --- |
| `/api/ui-evolve/git/branches` | `GET` | `?agent=<id>&q=<filter>` | `{ ok: true, data: { current, detached, oid, upstream, locals[], remotes[] } }` | `error.agent.missing` / `NOT_GIT_REPO` |
| `/api/ui-evolve/git/checkout` | `POST` | `{ agent, kind: 'local'\|'remote', name, remoteRef?, preserveChanges?: boolean }` | `{ ok: true, data: { branch, upstream, stashed, stashApplied } }` | `INVALID_BRANCH_NAME` / `DIRTY_WORKTREE` / `BRANCH_EXISTS` / `STASH_RECOVERY_REQUIRED` |
| `/api/ui-evolve/git/branch` | `POST` | `{ agent, name }` | `{ ok: true, data: { branch, created: true } }` | `INVALID_BRANCH_NAME` / `BRANCH_EXISTS` |
| `/api/ui-evolve/git/commit-message` | `POST` | `{ agent, includeUnstaged?: boolean }` | `{ ok: true, data: { message } }` | `NO_CHANGES` / `LLM_UNAVAILABLE` / `LLM_FAILED` |
| `/api/ui-evolve/git/commit` | `POST` | `{ agent, targetMode: 'current'\|'new', newBranch?, message?, includeUnstaged?: boolean, push?: boolean }` | `{ ok: true, data: { sha, subject, branch, committed: true, pushed: boolean, pushError?: { code, message } } }` | `DETACHED_HEAD` / `INVALID_BRANCH_NAME` / `NO_STAGED_CHANGES` / `IDENTITY_MISSING` / `COMMIT_FAILED` |
| `/api/ui-evolve/git/push` | `POST` | `{ agent }` | `{ ok: true, data: { branch, upstream, setUpstream: boolean } }` | `DETACHED_HEAD` / `NO_REMOTE` / `NON_FAST_FORWARD` / `AUTH_REQUIRED` / `TIMEOUT` |
| `/api/ui-evolve/git/review` | `POST` | `{ agent }` | `{ ok: true, data: { alreadyRunning, childId, parentSessionId, mode, label, address, uri } }` | `NOTHING_TO_REVIEW` / `SUBAGENT_UNAVAILABLE` / `SPAWN_PROVIDER_REQUIRED` |

> 注：前端调用任意 `checkout` / `branch` / `commit` / `push` 后，服务端同步执行 `gitOverview.invalidate(cwd)`，前端随后立刻请求 `GET /api/ui-evolve/git?agent=...&refresh=1` 重绘顶栏 Git 卡片。

---

## 6. 分阶段实施路线与单测 / 变异门禁规划

请开发会话严格按照以下 4 个 Stage 推进（遵循 [`AGENTS.md`](file:///f:/dsh-plugin/dsh-skill-evolve/AGENTS.md) 单套件 `< 4s` 与隔离原则）：

1. **Stage 1：只读基础与 Git 写引擎（`git-overview.js` + `git-actions.js`）**
   - `git-overview.js` 仅增 `invalidate(cwd)`；
   - 实现 `git-actions.js`（校验 `validateBranchName`、分支查询、stash 安全切分支、建分支、stdin `-F -` 提交、推送、AI commit message 生成、按仓库锁）；
   - 新建独立测试 [`test/git-actions.test.mjs`](file:///f:/dsh-plugin/dsh-skill-evolve/)（使用真实临时 `git init` 小仓或受控 child stub，禁止依赖网络或真实 `setTimeout` 等待，确保耗时 `< 3s`）。
2. **Stage 2：独立 Codex 子代理审查引擎（`assets/codex-review-rubric.md` + `git-review.js`）**
   - 复制固化 [`docs/31`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/31-代码审查提示词模板.md) 95 行 Codex rubric 至 `packages/ui-evolve/assets/codex-review-rubric.md`；
   - `package.json` `"files"` 加入 `"assets/**"`；
   - 实现 `git-review.js` 并在 [`test/git-review.test.mjs`](file:///f:/dsh-plugin/dsh-skill-evolve/) 验证：
     - **sha256 逐字节断言**（必须等于 `ec60e7f36a1d1c2679ce095c0205ecc56f7dd8fb57707a13ef362072390f219f`）；
     - 必须传入 `delivery: 'parent'` 与 `provider: 'spawn'`，禁止 `inheritsParentContext: true`；
     - 扁平（有 `rootOf`）与嵌套（无 `rootOf`）`startActivation` 双形状兼容；
     - 同会话并发点击只启动 1 个、返回 `alreadyRunning: true`；
     - 干净工作区返回 `NOTHING_TO_REVIEW` 且不触发 `startActivation`。
3. **Stage 3：HTTP 路由、宿主接线与前端 UI（`api.js` + `index.js` + `client.js`）**
   - 在 `api.js` 注册上述 7 条路由（支持测试通过 `options` / deps 注入替身），确认 **不修改 `/panel` 与 SSE**；
   - 在 `index.js` 通过 `service('agents')` / `service('llm')` / `service('subagents')` 接线，注册插件销毁 cleanup；
   - 在 `client.js` 实现原型对应交互与组件，跑 `npm run sync` 验证无 gutter 漂移，确认 `test/tokens.test.mjs` 0 误用 `--dsw-alias-brand-text`。
4. **Stage 4：门禁、变异测试与独立审查**
   - 必须覆盖以下**4 类核心行为不变量变异锚点**（可在现有 `scripts/mutate-git.mjs` 或新增 `scripts/mutate-git-actions.mjs` 落地）：
     1. **安全与注入边界**：`validateBranchName` 拒绝 `..` / `@{` / `-` / `.lock`、`shell: false`、`git commit -F -` 经 stdin 传 message、`cwd` 严禁读取请求体；
     2. **防数据丢失（状态机/竞态）**：脏工作区未传 `preserveChanges: true` 拒绝切换、`stash pop` 冲突返回 `STASH_RECOVERY_REQUIRED` 且不 drop stash、切换失败先回滚恢复现场、同仓库串行互斥锁；
     3. **费用与上下文隔离闸门**：`/panel` 零新增请求/零字段、未点击生成绝不调 `llm.generate`、`git-review` 必须校验 `!provider.inheritsParentContext` 并传 `delivery: 'parent'`、并发审查去重；
     4. **分支与推送守门**：无 upstream 自动 `-u`、`GIT_TERMINAL_PROMPT=0`、commit 成功但 push 失败明确回传 `committed: true, pushed: false`。

---

## 7. 收尾门禁与真机验收清单

开发完成全部 Stage 后，按 [`AGENTS.md`](file:///f:/dsh-plugin/dsh-skill-evolve/AGENTS.md) 顺序执行：

1. `npm run sync` —— 同步 gutter 内联块检查
2. `npm run gate:fast` —— 全部单测 + 文档/注册点/锚点/令牌检查 + `perf-budget` 通过
3. `npm run gate:mutate -- --changed` —— 受影响变异套件 0 surviving mutants
4. 派发**一次性独立代码审查子代理**按 `bounded-diff-code-review` 审查 diff，修清全部 P0/P1（及合理的 P2）并重跑门禁
5. 重启 DSH 宿主后运行 `npm run probe:live`（remote-web-ui 配对浏览器；本机 `verify:live` 的 401 不作判据）+ 手工真机点击四项走查：
   - 点击分支名 → 搜分支/复制当前分支名/脏工作区切换确认并恢复改动/新建分支；
   - 点击「提交或推送」→ 切换「包含未暂存变更」+ 点「`✨ AI 生成`」+ 留空自动提交/提交并推送；
   - 点击「AI 自审」→ 先弹二次确认；确认后子代理后台静默审查，主对话不跳转、输入框与上下文保持 **0 变动**；结束时 leader 收到 settlement 摘要与结论，「代理与任务」同步追踪；
   - 切换 DeepSeek 皮肤与 `220px` 窄栏 → SHA 保持清晰蓝色、弹层不被裁切。

> **本仓库自宿主的操作前提**：本仓库既是插件源码、又是被测工作区，宿主按磁盘内容加载 `packages/ui-evolve/lib/client.js` 与 `lib/index.js`。用卡片把工作区分支切到**不含本特性**的分支后，监控列会失去 `Git` 栏目（那套 bundle 里没有三段器与 `/git/*`），这是预期而非缺陷；切回 `master` 并重启宿主即恢复（2026-12-09 实测：切到 `feat/ui-settings-review-redesign` 后 Git 消失，切回 `master` 重启后恢复，工作区与提交均无损失）。因此真机验证写操作必须停留在包含本特性的分支。
