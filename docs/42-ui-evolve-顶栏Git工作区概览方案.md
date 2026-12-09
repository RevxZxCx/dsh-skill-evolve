# 42 · `ui-evolve` 顶栏 Git 工作区概览方案

> **状态**：**已实施（2026-12-08；D1-A～D5-A 落地并通过 `gate:fast` 6140 passed、`scripts/mutate-git.mjs` 44 锚点 0 逃逸、独立审查与真机验收）**  
> **配套离线可交互原型**：[`prototypes/42-ui-evolve-git-overview.html`](./prototypes/42-ui-evolve-git-overview.html)  
> **任务交接单**：[`tasks/2026-12-08-topcard-git-overview.md`](./tasks/2026-12-08-topcard-git-overview.md)  
> **适用手册**：[`27-开发与集成手册.md`](./27-开发与集成手册.md) §2 / §7、[`28-性能审查手册.md`](./28-性能审查手册.md)、[`30-快捷操作方案.md`](./30-快捷操作方案.md)、[`35-ui-evolve-UI设计与扩展规范手册.md`](./35-ui-evolve-UI设计与扩展规范手册.md)、[`37-ui-evolve-设置与候选审核界面重构方案.md`](./37-ui-evolve-设置与候选审核界面重构方案.md)

---

## 0 · Q1–Q4 前置核对（`docs/27` §7）

- **Q1 · 它属于哪个包**：
  - 核心产品代码全部属于 **`packages/ui-evolve`**（纯面板展示与工作区按需只读探测，不依赖 `@revxz/dsh-skill-evolve`，可选复用宿主 `workingDirectory`、`sidebarRight` 与 `inputActions`）。
  - **严禁触碰**：`packages/core/**`、`packages/skill-evolve/**`、`packages/mcp-evolve/**`、`packages/ui-evolve/lib/gutter.js`。
- **Q2 · 有没有先例可以照搬**：
  1. **Qoder 逆向**（[`docs/14`](./14-侧栏分区全清单与显示逻辑.md) §4.3 `Hl1` 环境信息）：
     - **照搬**：单仓极简工作区概览的信息层级——执行位置（本地 / Linked Worktree）、当前分支、远端同步态（`↑N / ↓M`）、工作区变更汇总（`+add/-del`）与轻量协作入口。
     - **不照搬**：多仓同时展开树（D3 范围外，仅围绕会话当前工作区所在仓）、`developmentServers` 开发服务列表、以及远端 PR 状态轮询。
  2. **DSH 宿主源码**（`F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/`）：
     - **照搬安全子进程规范**（[`dsh-workspace-changes/src/git.ts:55-70`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-workspace-changes/src/git.ts#L55-L70)）：`shell: false` 显式参数数组、`GIT_OPTIONAL_LOCKS: '0'`（防止与 Agent 的 `git` 命令争抢 `.git/index.lock`）、`GIT_TERMINAL_PROMPT: '0'`、`LC_ALL: 'C'`、硬超时与 stdout/stderr 字节上限，并追加 `-c core.quotepath=false` 避免中文路径八进制转义；
     - **照搬 Linked Worktree 判定**（`dsh-experimental-client-ui-forge`）：比较 `rev-parse --path-format=absolute --git-dir` 与 `--git-common-dir` 规范路径是否不同；
     - **复用现有服务**：服务端复用 `workspaceFor(agent)`（优先 `workingDirectory.get(agent.session)` 回退 `agent.session.header.cwd`）；客户端复用 `sidebarRight.openResource`（点文件打开右栏预览）与 `bridge.inputActions`（`seedDraft` 填入草稿不直发）；
     - **与宿主自身面板互补**：宿主 `dsh-client-ui-deliverables` 负责单回合正文尾部的 Diff 审阅，可选 `dsh-experimental-forge` 负责重型 PR / Worktree 右栏标签页；本方案是对话旁监视列顶栏的**实时工作区总览**，无功能重复。
  3. **本仓删除历史**（[`docs/24`](./24-产出文件卡重定为交付文档.md) §3 / §5，D-241）：
     - 2026-11-21 曾删除 627 行的旧 `git-changes.js`，原因在于它把全部源码改动混入「产出文件卡」并按每回合全量采集，污染交付文档白名单；
     - 本方案与之有本质区别：**不碰「产出文件卡」、不接管回合采集、不写会话状态文件**，仅作为顶栏互斥槽位的按需只读工作区概览。
- **Q3 · 它会不会让「每个事件」多走一次**：
  - **零污染热路径**：不修改 `/panel` 载荷、不修改 `sessions/<id>.json`（维持 `STATE_VERSION = 4`）、不修改 SSE `/events` 帧（维持 `{agent, revision}`）、**不新增任何 `revisions.bump` 调用点（维持 8 处）**。
  - **切走即停**：当 `topCard !== 'git'`（处于 `总结` 或 `快捷` 模式）时，`<GitTopCard />` 完全卸载，**`/api/ui-evolve/git` 网络请求恒为 0、后端 `git` 子进程执行恒为 0**。
  - **切入时节制**：仅在 `topCard === 'git'` 且标签页可见时按需读取（切入/换会话 1 次、既有 SSE 帧/手动刷新 1 次、前台 15 s 保底轮询，后台 `visibilityState === 'hidden'` 立即停止并 `abort`）；服务端按规范化 `cwd` 实施 **2 s TTL 缓存 + single-flight 并发合并 + 连续超时 15 s 冷却**。
- **Q4 · 怎么知道它成了**：
  - `npm run gate:fast` 全绿（含新增 `test/git-overview.test.mjs` 与扩展测试，`perf-budget.mjs` 退出码 `0` 且 `/panel` 载荷与 `stat` 零增长）；
  - `npm run gate:mutate -- --changed` 所有受影响变异套件 **0 survived / 0 not applied / 0 crashed**；
  - 独立一次性审查子代理收敛 **0 P0 / 0 P1 / 0 P2**；
  - 重启宿主真机实测：切至 `Git` 后 `≤ 250 ms` 渲染完整概览（本机实测 `git` 并行探测 60–90 ms），切回 `总结`/`快捷` 后 `/git` 流量与进程执行归零，`220 / 300 / 460 px` × 双主题 × `reducedMotion` 三段分段器与内容零溢出。

---

## 1 · 问题

自 [`docs/24`](./24-产出文件卡重定为交付文档.md) 将「产出文件」卡重定为只展示 23 类交付文档后，右侧监视列不再展示源码改动。开发者在对话旁实时编码时，缺少一个常驻平视入口确认三件事：

1. **当前在哪个分支 / 是否在 Linked Worktree 里**，相对于远端上游领先或落后几个提交；
2. **工作区当前有多“脏”**（已暂存 / 未暂存 / 未跟踪文件数，总增删行数 `+N -M`，是否处于合并/变基/冲突中）；
3. **有哪些文件正在改动、最近提交是什么**，以及如何一句话交给 Agent 审查或提交这些改动。

若在下半区再单开一张常驻卡片，会直接挤压 `300 px` 桌面视口本已紧张的纵向空间（[`docs/35`](./35-ui-evolve-UI设计与扩展规范手册.md) §5 第 0 步：300 px 桌面视口首屏仅舒适容纳「顶卡 + 2 张紧凑卡片」）。将 Git 监控接入已有吸顶顶栏的互斥切换槽位（`总结 | 快捷 | Git`），既不占额外首屏高度，又能做到**不切不查、零闲置成本**。

---

## 2 · 真实数据与代码实证

- **当前仓库基线**（2026-12-08，`master` @ `e540727`）：
  - `npm run gate:fast`：**55 套件 / 5876 passed, 0 failed**；
  - `scripts/perf-budget.mjs`：退出码 **0**（`stat-per-reported-row` 1× / 61 rows、`payload-real-session` 18,076 B / 32 KB、`payload-ceiling-session` 60,925 B / 80 KB、`elapsed-real-session` 4.2 ms / 200 ms、`stat-when-nothing-is-deliverable` 0 次、`state-file-bytes` 41,941 B / 64 KB）。
- **本机 Windows `git` 命令实测耗时**（仓库 `f:\dsh-plugin\dsh-skill-evolve`，单次 spawn 耗时）：
  - `git rev-parse --show-toplevel --git-dir --git-common-dir --is-inside-work-tree --abbrev-ref HEAD`：**56 ms**
  - `git status --porcelain=v2 --branch -uall`：**58 ms**
  - `git diff --numstat HEAD`：**56 ms**（`--cached --numstat` 52 ms、unstaged `--numstat` 51 ms）
  - `git log -n 5 --format=%h%x09%ct%x09%s`：**55 ms**
  - `git worktree list --porcelain`：**56 ms**
  - **并发结论**：探测阶段并行运行 `rev-parse` + `status --porcelain=v2 --branch -uall` + `diff --numstat` + `log -n 5`，单次冷请求总耗时约 **60–90 ms**，远低于 `250 ms` 交互响应感知阈值。
- **关键源码接线与布局约束实证**：
  - [`packages/ui-evolve/lib/client.js:843-849, 1122-1125`](../packages/ui-evolve/lib/client.js#L843-L849)：既有通用三段分段器 `.dsse-seg-3` 写死了 `min-width: 162px`（为 `560 px` 设置弹窗宽度设计），而 `220 px` 最窄监视列扣除面板内边距 `10px × 2`、卡片内边距 `10px × 2` 与边线 `2px` 后，**顶卡内部净宽仅 `178 px`**。因此顶栏三段器**不能**复用 `.dsse-seg-3`，必须为 `.dsse-col-top .dsse-top-seg` 定义 `min-width: 0` 紧凑三段样式（合计约 `104 px`），为右侧刷新与展开按钮留出充足横向余量。
  - `topCard` 的完整全链路共有 5 个服务端同步点与 3 个客户端同步点：
    - [`packages/ui-evolve/lib/config.js:152`](../packages/ui-evolve/lib/config.js#L152)（Schemastery 枚举）
    - [`packages/ui-evolve/lib/panel-prefs.js:49-52`](../packages/ui-evolve/lib/panel-prefs.js#L49-L52)（`TOP_CARDS` 白名单与持久校验）
    - [`packages/ui-evolve/lib/index.js:199-243, 1330-1361`](../packages/ui-evolve/lib/index.js#L199-L243)（`whenPrefs`、`liveConfig` 派生 `panelSummary`、`applyOverride`）
    - [`packages/ui-evolve/lib/api.js:1676-1687, 1845, 1948`](../packages/ui-evolve/lib/api.js#L1676-L1687)（`readPanel` / `readConfig` / `writeConfig`）
    - [`packages/ui-evolve/lib/client.js:7757-7764, 7804-7840, 7960-8265`](../packages/ui-evolve/lib/client.js#L7757-L7764)（设置弹窗「顶部主卡」、AI 页签折叠联动、`dsse-top-switch` 渲染）

---

## 3 · 选项与代价

| 选项 | 核心做法 | 代价与风险 | 结论 |
| --- | --- | --- | --- |
| **选项 0：不做** | 维持 `总结 \| 快捷` 两段顶栏 | 对话旁仍看不到分支、Worktree 与代码变更统计 | 否决 |
| **选项 1：下半区新建独立 Git 卡** | 插在 `活动卡` 或 `产出文件` 上下 | 300 px 桌面首屏空间被挤占；即使用户不看也要随会话刷新探测 | 否决（用户已选顶栏切换） |
| **选项 2：三段顶栏，但 Git 状态塞进 `/panel` 载荷** | 每次 `GET /panel` 同步执行 `git` 命令并返回 | 每次 SSE 帧与切会话都会跑 git 子进程，即使处于 `总结`/`快捷` 也白付开销，且易污染 `/panel` 延迟预算 | 否决 |
| **选项 3（本方案）：顶栏三段互斥 + 独立 `/git` 路由 + Qoder 极简概览** | 顶栏切换 `总结 \| 快捷 \| Git`；仅切入 `Git` 且页签可见时按需请求 `/api/ui-evolve/git` | 需扩 `topCard` 三枚举、1 个新后端模块/路由、紧凑三段器样式及配套单测/变异 | **选定** |

---

## 4 · 选择与理由（已拍板决策 D1-A ～ D5-A）

**选选项 3**。用户已确认完全采纳原型中的推荐决策（**D1-A ～ D5-A**），锁定如下：

### D1-A · 切至 `Git` 或 `快捷` 顶卡时统一暂停自动总结
- `liveConfig()` 与 `applyOverride()` 将原先 `topCard === 'quick'` 派生 `panelSummary = false` 的规则泛化为 **`topCard !== 'recap'` 时暂停自动总结**；
- 设置弹窗 AI 页签按 `topCard` 动态显示 `已随快捷卡暂停` 或 `已随 Git 卡暂停` 并附一键「切回总结」按钮，避免不展示时仍后台花钱调模型。

### D2-A · 默认折叠态：Qoder 极简 3 行高密度概览（约 90–110 px）
严格对齐 Qoder `Hl1` 环境信息层级与 `220 px` 窄列约束（`178 px` 净宽下零横向溢出）：
1. **第 1 行（仓库与位置）**：仓库图标 + 仓库目录名（`truncate`） + 右侧环境徽标（`本地` 中性胶囊 / `Worktree` 品牌徽标；若处于 `合并中` / `变基中` / `遴选中` / `回退中` / `二分中` 则再显琥珀态徽标）。
2. **第 2 行（分支与同步）**：分支图标 + 等宽分支名（或游离态 `HEAD @ a1b2c3d` / 空仓 `未初始化提交`，点击可复制到剪贴板并触发微光反馈）+ 右侧上游同步胶囊（`↑2` / `↓1` / `已同步` / `无上游`）。
3. **第 3 行（工作区变更汇总）**：
   - **有变更时**：状态圆点 + `N 处变更` + `+add`（绿）/`-del`（红）+ 精简计数微标（如 `暂存 1 · 改动 2 · 新增 1`，`220 px` 窄宽自动收紧隐藏文字分解仅留 `+N -M`）；
   - **工作区干净时**：绿点 `工作区干净` + 最近一条 commit 标题（单行截断）与相对时间。

### D3-A · 展开态：变更文件清单 + 最近 3–5 条提交（封顶 `220 px` 滚动）
- 复用顶栏右侧 `.dsse-qa-expand` 箭头按钮 + `data-sweep="true"` 流光环（只要存在变更文件或最近提交且处于折叠态即点亮引导）；
- **变更文件列表**（最多列 `MAX_GIT_FILES = 40` 条，按冲突 → 修改/暂存 → 未跟踪排序，超限顶部注明 `+其余 N 个`）：每行显示状态字标（`M` / `A` / `D` / `R` / `?` / `U`，暂存态可从 `staged` 区分）、文件名 + 精简目录（`220 px` 隐藏目录）、右侧 `+N -M` 行数（悬停让位给「复制相对路径」按钮）；点击文件行**优先打开宿主的差异视图**（`openResource(diffAddress, { params: { path } })`，见 §5.2），宿主未注册 `forge-changes` 页签时回退到 `sidebarRight.openResource(address)` 的文件预览；两者皆不可用（`diffAddress === '' && address === ''`）时该行是不可点击的标签；
- **最近提交**（3–5 条）：等宽短 hash（点击复制）+ 提交标题（`truncate`）+ 相对时间。

### D4-A · 底部轻量协作动作条（仅填入草稿，零写库风险）
- 仅在对应条件满足且 `bridge.inputActions` 可用时渲染最多 2 个极简微按钮（`height: 24px`）：
  - 当 `dirtyCount > 0`：显示 `审查变更`、`提交变更`（点击后调用 `seedDraft` 填入中文指令草稿，**不自动发送、不直接执行任何 git 写命令**）；
  - 当 `dirtyCount === 0 && ahead > 0`：显示 `推送 N 个提交`（填入推送指令草稿）；
  - 工作区干净且无未推送提交时整条不渲染、不占位。
- **已被 [`docs/43`](./43-ui-evolve-Git分支管理与提交推送及子代理审查方案.md) 取代**：底部两键不再写草稿，改为「审查变更」启动独立只读子代理、「提交或推送」打开专用弹窗走 `/git/*` 写路由；`seedDraft` 路径已从 Git 卡移除（D1–D6 见 docs/43）。

### D5-A · `220 px` 最窄档三段分段器布局
- 专用紧凑三段分段器 `.dsse-col-top .dsse-top-seg`（`min-width: 0`，约 `104 px`，不复用 `min-width: 162px` 的 `.dsse-seg-3`），按钮文字：`总结` | `快捷` | `Git`（`padding: 2px 7px`，字号 `max(.78em, 11px)`）；
- `.dsse-top-actions` 按激活视图精简：`总结` 仅展开箭头（`24 px`）；`快捷` 在 `≤ 245 px` 隐藏 `N/20` 计数只留编辑+展开（`52 px`）；`Git` 右侧仅留刷新 + 展开（`≤ 52 px`）；
- 合计：`104 + 6 + 52 = 162 px < 178 px`，在 `220 px` 最窄档下**单行排满且永不折行**。

---

## 5 · 开发 Agent 施工蓝图（拍板后按此实施）

> 本节为后续开发 Agent 施工规格；**本轮仅输出方案与原型，不修改代码**。

### 5.1 新增 `packages/ui-evolve/lib/git-overview.js`（只读探测 + 单航班缓存）

1. **导出接口**：`createGitOverview(options)` → `{ read(cwd, opts), invalidate(cwd), dispose() }`。
2. **安全子进程规范**：
   - 使用 `execFile`（`shell: false`、禁止命令拼接）、`GIT_OPTIONAL_LOCKS: '0'`、`GIT_TERMINAL_PROMPT: '0'`、`LC_ALL: 'C'`；
   - 默认超时 `2500 ms`、单命令 `maxBuffer = 512 * 1024`（超限即中止并标记 `truncated: true`）；
   - 带 `-c core.quotepath=false` 确保非 ASCII 文件名原样输出。
3. **探测流水线**：
   - 第 1 步（入口判定）：`git rev-parse --show-toplevel --path-format=absolute --git-dir --git-common-dir --is-inside-work-tree`（兼容旧版 git 回退不带 `--path-format=absolute` 再由 `node:path` `resolve(cwd, ...)` 归一）；非 Git 目录（exit 128 `not a git repository`）直接返回 `{ ok: true, available: true, isRepo: false, cwd }`；
   - 第 2 步（并发采集 4 项）：
     1. `git -c core.quotepath=false status --porcelain=v2 --branch -uall`（解析 `branch.head`、`branch.oid`、`branch.upstream`、`branch.ab +A -B`，以及 `1`/`2`/`u`/`?` 变更文件与 `staged`/`unstaged`/`untracked`/`conflicted` 分类）；
     2. `git diff --numstat --cached` 与 `git diff --numstat`（统一按路径聚合 staged/unstaged 的 `+add` / `-del` 及总行数，`binary` 标为 `binary: true`，若为 unborn HEAD 则对 staged 自动跳过或对照空树 `4b825dc642cb6eb9a060e54bf8d69288fbee4904`）；
     3. `git log -n 5 --format=%h%x09%ct%x09%s`（unborn HEAD 时无报错返回 `[]`）；
     4. 检查 `MERGE_HEAD`、`REBASE_HEAD`/`rebase-merge`/`rebase-apply`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`、`BISECT_LOG` 推导 `repoState: 'clean' | 'merging' | 'rebasing' | 'cherry-picking' | 'reverting' | 'bisecting'`；
   - 文件列表排序：冲突优先 → 已修改/暂存 → 未跟踪，默认上限返回 `MAX_GIT_FILES = 40` 条（同时返回 `totalFiles` 供 `+其余 N 个` 提示）。
4. **缓存与防风暴**：
   - 按 `realpath/resolved cwd` 做 **2000 ms TTL 内存缓存**；
   - 并发请求合并为同一个 `inFlight` Promise（single-flight）；
   - 若 git 超时或失败，记入 `15000 ms` 冷却窗口（返回降级结果 `{ available: false, reason }`，禁止高频重试打满磁盘）。

### 5.2 改动文件清单与路由契约（全部限定于 `packages/ui-evolve`）

#### HTTP 路由契约：`GET|HEAD /api/ui-evolve/git?agent=<id>&refresh=1`

- **`HEAD`**：立即返回 `200` 无体响应，**不触发 `git` 子进程**；
- **`GET` 非 Git 目录**：`{ ok: true, data: { available: true, isRepo: false, cwd } }`
- **`GET` 不可用 / 超时冷却**：`{ ok: true, data: { available: false, reason, cwd } }`
- **`GET` 正常仓库**：
  ```json
  {
    "ok": true,
    "data": {
      "available": true,
      "isRepo": true,
      "cwd": "f:\\dsh-plugin\\dsh-skill-evolve",
      "repoRoot": "f:\\dsh-plugin\\dsh-skill-evolve",
      "repoName": "dsh-skill-evolve",
      "worktree": false,
      "repoState": "clean",
      "branch": "master",
      "oid": "e540727",
      "detached": false,
      "unborn": false,
      "upstream": "origin/master",
      "ahead": 2,
      "behind": 0,
      "counts": { "dirty": 4, "staged": 1, "unstaged": 2, "untracked": 1, "conflicted": 0 },
      "additions": 128,
      "deletions": 34,
      "totalFiles": 4,
      "truncated": false,
      "files": [
        { "path": "packages/ui-evolve/lib/client.js", "status": "M", "staged": false, "additions": 86, "deletions": 24, "binary": false, "address": "dsh-resource://file/session/...", "diffAddress": "dsh-resource://forge-changes/<session>/local" }
      ],
      "commits": [
        { "sha": "e540727", "timeSec": 1765170000, "subject": "feat(ui-evolve): ..." }
      ],
      "fetchedAt": 1765170720000
    }
  }
  ```
- **右栏打开地址**：`api.js` 对 `files[]` 生成两个地址，共用同一道仓库边界校验 `resolveRepoFile(repoRoot, path)`：
  - `address` —— 纯文件预览，复用既有 `resourceAddress(agentId, cwd, join(repoRoot, file.path))`（[`api.js:533`](../packages/ui-evolve/lib/api.js#L533)）；删除态（`status === 'D'`）与二进制置 `''`。
  - `diffAddress` —— 宿主差异视图 `dsh-resource://forge-changes/<encodeURIComponent(sessionId)>/local`；**不**排除删除态与二进制（差异视图原生渲染它们），文件经 `{ params: { path } }` 定位。

#### 客户端 `<GitTopCard />` 行为规范

- 仅当 `topCard === 'git'` 时挂载，切至 `'recap'` / `'quick'` 立即卸载并 `abort` 在途请求；
- 切 `sessionId` 时复位 `expanded` 为 `false`、清空上一会话错误态并中止旧请求；
- `document.visibilityState === 'hidden'` 时暂停 15 s 保底轮询并中止在途请求，回到前台立即拉取一次；
- 刷新失败时保留同会话最后一次成功快照并在卡片内附温和提示；
- 全程严禁 `innerHTML` / `dangerouslySetInnerHTML`，复用 `reducedMotion()` 与 CSS 双层降级。

| 文件 | 改动内容 |
| --- | --- |
| [`packages/ui-evolve/lib/config.js`](../packages/ui-evolve/lib/config.js) | `topCard` 枚举扩为 `z.union([z.const('recap'), z.const('quick'), z.const('git')]).default('recap')` |
| [`packages/ui-evolve/lib/panel-prefs.js`](../packages/ui-evolve/lib/panel-prefs.js) | `TOP_CARDS` 扩为 `Object.freeze(['recap', 'quick', 'git'])`（`PANEL_PREFS_VERSION` 保持 `1`） |
| [`packages/ui-evolve/lib/index.js`](../packages/ui-evolve/lib/index.js) | `liveConfig` / `applyOverride` 按 D1-A 泛化 `topCard !== 'recap'`；构造 `gitOverview = createGitOverview({ log })` 并通过 `deps.readGitOverview(agent, force)` 传给 `createPanelApi`，在 `ctx.effect` 卸载清理；新增 `options.gitOverview` 测试注入缝 |
| [`packages/ui-evolve/lib/api.js`](../packages/ui-evolve/lib/api.js) | `readPanel` / `readConfig` / `writeConfig` 接受 `'recap' \| 'quick' \| 'git'`；新增路由 `GET\|HEAD ${ROUTE_PREFIX}/git`（支持 `?agent=<id>&refresh=1`，`HEAD` 立即 200 不跑 git，为文件项附 `address`） |
| [`packages/ui-evolve/lib/client.js`](../packages/ui-evolve/lib/client.js) | 1. 新增紧凑三段分段器 `.dsse-top-seg` 与 `.dsse-git-*` 样式（100% 宿主 `--dsw-*` + 兜底色，`reducedMotion` 双层降级）；<br>2. 新增 `<GitTopCard />` 组件（含 D2-A 3 行概览、D3-A 展开文件+提交、D4-A 底部草稿按钮、D5-A 220px 隐藏快捷计数与不折行）；<br>3. 设置弹窗「顶部主卡」改为 3 张线框卡（`上一轮总结` / `快捷操作` / `Git 概览`），AI 页签联动提示随 `topCard` 动态显示；<br>4. **文件行优先打开宿主的差异视图**：`openResource(diffAddress, { params: { path } })` 走 `forge-changes` 页签（删除态与二进制文件同样可点），宿主未注册该页签时抛错回退到文件预览 `address`；能力判断经可选注入的 `sidebarRightTabs.get('forge-changes')`，缺失时按「先尝试、失败回退」处理 |

### 5.3 四阶段实施路径（推荐施工顺序）

1. **Stage 1（后端只读引擎）**：新增 `packages/ui-evolve/lib/git-overview.js` + `test/git-overview.test.mjs`，跑通 `node test/run.mjs git-overview`。
2. **Stage 2（配置、偏好与路由接线）**：更新 `config.js` / `panel-prefs.js` / `index.js` / `api.js` 与 `api` / `panel-prefs` / `warm` 单测，验证 `topCard !== 'recap'` 计费闸门与 `/git` 契约。
3. **Stage 3（客户端三段顶栏与设置联动）**：更新 `client.js` 与 `client.test.mjs` / `tokens.test.mjs`，核验三段分段器、`<GitTopCard />`、`seedDraft`、右栏预览与 220px 样式。
4. **Stage 4（变异、文档与真机闭环）**：新增 `scripts/mutate-git.mjs`，同步 `gate-mutate.mjs`、`mutations.test.mjs`、`docs/27`、`docs/35`、`packages/ui-evolve/README.md`；依次完成 `npm run gate:fast`、`npm run gate:mutate -- --changed`、`bounded-diff-code-review`（一次性子代理收敛 `0 P0/P1/P2`）、重启宿主真机验收与 `docs/handover/entries/` 分片台账。

### 5.4 注册点、测试与变异同步表（`docs/27` §7）

| 类别 | 目标文件 | 同步内容 |
| --- | --- | --- |
| **文档注册表** | [`docs/27-开发与集成手册.md`](./27-开发与集成手册.md) §3 & §7 | `registration:routes` 增加 `git`；更新 `registration:config-ui` 的 `topCard` 说明；若新增 `scripts/mutate-git.mjs` 则同步 §3 与 `registration:mutation-suites` |
| **包与 UI 手册** | [`packages/ui-evolve/README.md`](../packages/ui-evolve/README.md)、[`docs/35-ui-evolve-UI设计与扩展规范手册.md`](./35-ui-evolve-UI设计与扩展规范手册.md) | 同步 `topCard` 枚举、`/git` 路由与顶栏三态排版规范 |
| **新增单测** | `test/git-overview.test.mjs` | 覆盖非 Git 目录、Worktree 判定、Unborn/Detached HEAD、Porcelain v2 + numstat 聚合、`core.quotepath=false` 中文文件名、状态优先级与 40 条截断、2s TTL + single-flight + 15s 超时冷却 |
| **扩展单测** | `test/api.test.mjs`、`test/client.test.mjs`、`test/panel-prefs.test.mjs`、`test/warm.test.mjs`、`test/tokens.test.mjs`、`test/registration.test.mjs` | 覆盖 `GET/HEAD /git`、三态 `topCard` 路由与 `panelSummary` 暂停、三段切换与 220px 样式断言、切走卸载 0 请求、Token 兜底检查 |
| **变异套件** | 新增 `scripts/mutate-git.mjs`（同步 `scripts/gate-mutate.mjs` 与 `test/mutations.test.mjs` `expected`） | 仅针对行为不变量：`GIT_OPTIONAL_LOCKS` / `shell: false` / 路径防逃逸、2s TTL / single-flight / 冷却、切走 `git` 停止轮询、`topCard !== 'recap'` 阻断 `panelSummary` |

---

## 6 · 验收判据（Q4）

1. `npm run gate:fast` 全绿（0 failed，含 `tokens`、`registration`、`gutter-drift`、`docs`、`mutations`、`perf-budget` 退出码 `0`）；
2. `npm run gate:mutate -- --changed` 所有受影响变异套件 **0 survived / 0 not applied / 0 crashed**；
3. 按 `bounded-diff-code-review` + [`docs/31`](./31-代码审查提示词模板.md) 派发**一次性独立审查子代理**收敛至 **0 P0 / 0 P1 / 0 P2**（P3 只记不修）；
4. **重启 `DeepSeek Harness.exe` 真机验收**：
   - 在顶部卡片将模式从 `总结` 切到 `Git`，`≤ 250 ms` 内显示当前仓库、分支/Worktree、同步态与变更汇总；
   - 切回 `总结` 或 `快捷` 后，Network 面板零 `/api/ui-evolve/git` 请求；
   - 在 `220 / 300 / 460 px` 三档宽度、浅/深双主题、`reducedMotion: true` 与后台标签页下验证三段分段器零折行、零溢出、零多余请求。

---

## 7 · 明确不做

- **不做完整 Git GUI**：不提供 diff hunk 逐行视图、行内编辑、Stage/Unstage、Discard 丢弃修改。分支检出/新建、提交与推送、独立审查已由 [`docs/43`](./43-ui-evolve-Git分支管理与提交推送及子代理审查方案.md) 以增量方案补上（`/git/*` 七条写路由），但**仍不做**逐 hunk 暂存、Discard 与 Pull/Rebase/Merge 冲突编辑，这些继续留在宿主 Source Control 或交给 Agent。
- **不做远端平台轮询**：不调 GitHub/GitLab API 拉取 PR 状态、CI Checks 或 Reviewer（由宿主 `dsh-experimental-forge` 负责）。
- **不做工作区多仓扫描**：只读 `workspaceFor(agent)` 所在 Git 仓库，不递归扫描子模块或兄弟目录。
- **不塞入 `/panel`、不改 `STATE_VERSION`、不用 `localStorage`**：`topCard: 'git'` 沿用 `panel-prefs.json` v1，Git 数据纯粹实时探测 + 内存短缓存。
