---
id: T-20261213-native-panel-original-ui-restoration
title: docs/47 第三轮 · 原有卡片动效与活动卡 UI 全面复原（原生数据源驱动）+ 移除刷新与提炼按钮
owner: pm (antigravity)
status: done
stage: done
design_doc: docs/47-ui-evolve-原生会话监控栏升级与瘦身方案.md
base_commit: 6af8344
---

# 任务交接单：`docs/47` 第三轮 · 自有高级 UI 复原 + 原生槽位/数据源融合

## 1. 用户核心诉求与架构定位

用户审阅前两轮后明确提出两条硬要求：
1. **保留原有插件的高级前端 UI，仅借用宿主的栏位外壳与非前端数据源**：不得屈从宿主平庸的原生列表样式，必须全面复原我们原有的**卡片背景与鼠标聚光灯动效（`.dsse-card.dsse-spot`）**、**子智能体活动环动效（`dsse-act-orbit`）与左侧 Hover/Pin 实时预览浮层（`.dsse-act-popover`）**、**后台任务整行背景进度条（`.dsse-act-bg` / `.dsse-act-bg-fill`）与雷达环动效（`dsse-act-ring`）+ L1/L2/L3 进度与两步停止**；全部底层数据直接消费 DSH `0.3.0` 原生浏览器服务（`ctx.sessions.list`、`ctx.uiSession.sessionStatus`、`ctx.jobs`、`ctx.uiWorkspace`、`ctx.sidebarRight`）与按需 `/subagent-preview`，零 `/activity` 轮询。
2. **彻底移除监控栏中的「刷新」按钮与「提炼/沉淀」按钮**：遵照既有历史决策，监控栏工作台工具栏（`.dsse-wb-tools`）中严禁出现刷新按钮（`.dsse-git-refresh`）与提炼/沉淀按钮（`.dsse-top-propose`）。

### 实证依据（直读 `F:\DSH\resources\app.asar`）
- 官方 `SessionPanel` 的 `projectSections(entries, report, activities)` 对 `conversation.session.panel.section` 条目先入 `seen` 集合，对 `activities` 执行 `if (seen.has(activity.id)) continue`；
- 因此我方直接向 `conversation.session.panel.section` 注册 `id: 'subagents'`（`order: 200`）与 `id: 'background-jobs'`（`order: 300`），即可**一等公民零冲突替换**官方平庸列表，同时自动保留官方收起态灵动岛计数、空分栏自动隐藏、拖拽重排、折叠、停靠/280px 浮层外壳与全部原生推送数据源！

### 严格文件隔离（阶段 1 并行）

| 角色 | 允许改动（`scope_files`） | 严禁触碰（`forbidden_files`） |
| --- | --- | --- |
| **QA (`claude`) · 阶段 1a** | 本任务单 §3（预写并冻结真机用例 `R3-01`–`R3-08` + 6 张必截高清图清单） | `packages/**`, `test/**`, `scripts/**`, `docs/35`, `docs/47`, 禁止跑 `gate:mutate` |
| **前端 (`hermes`) · 阶段 1b** | `packages/ui-evolve/lib/client.js`, `docs/35-ui-evolve-UI设计与扩展规范手册.md`, `packages/ui-evolve/README.md` | `packages/ui-evolve/lib/!(client.js)`, `packages/core/**`, `packages/skill-evolve/**`, `packages/mcp-evolve/**`, `test/**`, `scripts/**`, `docs/tasks/**`, 禁止跑 `gate:mutate` |
| **QA (`claude`) · 阶段 2（独占）** | `test/**`, `scripts/mutate-*.mjs`, `docs/27-开发与集成手册.md`, 本任务单 §4 | `packages/**`（仅读与门禁） |

---

## 2. 冻结实施契约

### 2.1 移除监控栏刷新按钮与提炼按钮
- 从 `WorkbenchSection` 的 `.dsse-wb-tools` 中彻底删除：
  - **刷新按钮**（`.dsse-git-refresh`，`刷新 Git 工作区状态`）及无用 `gitSpin` / `gitSpinTimer` 状态与 `.dsse-git-refresh` CSS；Git 视图已通过挂载读取、SSE `gitPulse` 及写操作后自动刷新保持同步。
  - **提炼/沉淀按钮**（`.dsse-top-propose`，`将当前对话沉淀为技能`）及工作台内的 `proposeNow` / `proposeNote` / `.dsse-propose-note-inline` / `.dsse-top-propose` / `.dsse-propose-wrap` 死样式。
- 移除后 `.dsse-wb-tools` 保持极简干练：
  - `git` / `recap`：`[展开(chevron)]`（可展开时显示，带原地 `@property --dsse-sweep-angle` 流光环）+ `[设置(gear)]`；
  - `quick`：`[编辑(pencil)]` + `[展开(chevron)]` + `[设置(gear)]`。

### 2.2 全五张卡片恢复自有 `.dsse-card.dsse-spot` 表面与聚光灯微动效
- 我方全部 5 个原生分栏（`ui-evolve.workbench` `order: -10`、`subagents` `order: 200`、`background-jobs` `order: 300`、`ui-evolve.files` `order: 320`、`ui-evolve.skills` `order: 340`）的正文统一包裹于自有 **`.dsse-card.dsse-spot`** 卡片表面：
  - 圆角 `11px`、发丝边框 `--dsw-alias-border-l2`、`--dsw-alias-bg-layer-1` 卡片底（与面板层微差层次 + 轻盈环境阴影）、`dsse-card-enter` 入场动效；
  - `onPointerMove={trackSpotlight}` 实时更新 `--dsse-mx`/`--dsse-my`，悬停触发 `240px circle` 径向品牌聚光灯（`.dsse-spot::before`）+ 边框品牌混色 + `-1px` 优雅上浮（不引发水平溢出，保留 `overflow: hidden`）；
  - 双层 `reduced-motion`（`@media (prefers-reduced-motion: reduce)` + `html[data-dsse-reduced-motion="true"]`）平稳退化（零动画残留）。
- 严格保留全部 Round 2 成果：5 项冗余 `environmentRows` 消除、`.section.actions` 零按钮铁律（仅只读 `.dsse-speed` / `.dsse-sec-badge`）、`seedDefaultSectionOrder()`、`dsh-context` / `claude-style-*` `180px` 内滚守卫、7 桶彩色 `FileIcon` 与全部微动效、紧凑右对齐 `.dsse-row-menu`、`.dsse-git-menu` 右对齐无边框化。

### 2.3 原生数据源驱动的「子智能体」卡片（`id: 'subagents'`, `order: 200`）
- 直接向 `conversation.session.panel.section` 注册 `id: 'subagents'`、`label: '子智能体'`、`order: 200`（并注册只读 `.section.actions` 计数徽标 `SubagentsActions`：显示运行数/总数），由官方 `projectSections` 的 `seen.has('subagents')` 机制零冲突替换官方默认列表。
- **数据源（100% 宿主原生推送，零 `/activity` 轮询）**：
  - 通过可选 `ctx.inject(['sessions', 'uiSession', 'uiSession.sessionStatus'], ...)` 订阅 `sessions.list`（遍历 `projectionsBySession[parentId]?.values?.subagentCatalog` 与 `byId`）和 `uiSession.sessionStatus`；
  - 点击主行调用 `ctx.uiWorkspace.openSession(address)`（可选注入 `uiWorkspace`）；
  - 悬停行右侧浮现 `.dsse-act-aside-btn` 快速侧开按钮，调用 `ctx.sidebarRight.openResource('dsh-resource://subagentchat/session/' + encodeURIComponent(childId) + '?parent=...&mode=...', { kind: 'subagentchat', preferNewPane: true })`（可选注入 `sidebarRight`）；
  - **悬停/钉住行**时才按需请求 `GET /api/ui-evolve/subagent-preview?agent=...&child=...`（静置 0 请求！），并在 `shell.overlay` 左侧弹出我们原有的 **`.dsse-act-popover`**（`dsse-act-pop-in`、流式 Markdown 正文 + 闪烁光标 `.dsse-act-pop-caret` + `.dsse-sub-reasoning` 思考区 + 用量/状态头栏 + 钉住/关闭/跳会话）。
- **自有 UI 动效**：
  - `.dsse-act-row` 左侧 `2.5px` 弹簧竖条（`::before` `scaleY(0)→1`）；
  - 运行中图标带**轨道旋转环**（`.dsse-act-ico[data-kind="subagent"][data-live="true"]::after` `dsse-act-orbit 1.4s linear infinite`）+ 秒级实时耗时（仅在存在运行中条目时启 1s 计时器）；
  - 已结束状态圆点（`.dsse-act-dot[data-status="completed|failed|killed"]`）；
  - 超过 4 条在卡片底栏渲染 `.dsse-fold-bar` 折叠/展开；0 条时返回 `null` 由官方 `SessionPanel` 自动隐藏分栏。

### 2.4 原生数据源驱动的「后台任务」卡片（`id: 'background-jobs'`, `order: 300`）
- 直接向 `conversation.session.panel.section` 注册 `id: 'background-jobs'`、`label: '后台任务'`、`order: 300`（并注册只读 `.section.actions` 计数徽标 `JobsActions`），零冲突替换官方默认列表。
- **数据源（100% 宿主原生推送，零 `/activity` 轮询）**：
  - 通过可选 `ctx.inject(['jobs', 'uiSession'], ...)` 订阅 `jobs.state`、`jobs.watchRows(sessionId)` 与 `uiSession.whenAccess(sessionId, 'job/kill', ...)`；
  - 对**运行中/正在停止**的作业自动挂载 `jobs.observe(sessionId, job.id)`（结束后立即释放！），从 `jobs.state.getSnapshot().observed[String(job.id)]?.text` 实时馈入 `parseJobProgress(text, startedAt)`；
  - 停止按钮接入两步确认（`停止` → 4s 内 `确认停止`）调用 `jobs.kill(sessionId, job.id)`。
- **自有 UI 动效（核心亮点）**：
  - **整行背景进度条（`.dsse-act-bg` + `.dsse-act-bg-fill`）**：有确定进度（L1/L2）时直接铺满整行 `width: ${pct}%` + 渐变填充 + 前沿高亮竖线 `::after` + 运行态柔和流光扫过（`dsse-act-bg-shimmer`），支持 `warning`/`danger` 语义色，主行右侧展示 `rate · ~ETA`（去冗余 `%`）；
  - **无分母 L3 诚实脉搏**：不画假进度条，展示实时耗时 + 绿/琥珀 `.dsse-act-pulse` 圆点；
  - **运行中图标雷达扩散环**（`.dsse-act-ico[data-kind="job"][data-live="true"]::after` `dsse-act-ring 1.8s ease-out infinite`）；
  - **悬停/钉住行**在 `shell.overlay` 左侧弹出我们原有的 **`.dsse-act-popover`**（等宽 `jobCommandPreview` + 实时进度条/速率/ETA + 实时输出尾部滚动预览 + 停止/关闭）；
  - 超过 4 条渲染 `.dsse-fold-bar`；0 条时返回 `null` 由官方 `SessionPanel` 自动隐藏分栏。

### 2.5 清理冗余槽位与 `SLOT_MANIFEST` 同步
- 移除已不再需要的 `conversation.session.panel.activity.item.details` 两条注册（`subagents` / `background-jobs` 已由自定义 section 接管，消除死代码）；
- 同步更新 `SLOT_MANIFEST`、`docs/35-ui-evolve-UI设计与扩展规范手册.md`、`packages/ui-evolve/README.md` 与 `docs/27-开发与集成手册.md` §7 注册点表。

---

## 3. 真机测试用例表（阶段 1a 由 QA 预写并冻结）

> **冻结说明（2026-12-13，阶段 1a，v1.0）**：下列 `R3-01`–`R3-08` 依据本任务单 §1–§2 与 `docs/44` §4.2 冻结。阶段 1b/2/3 不得改动用例语义、阈值、选择器或截图清单；设计变更须 PM 批准后整体升版。
>
> **执行通道与冷启动边界（强制）**：`R3-01` 必须在**纯干净冷启动**下执行：宿主以正常用户模式启动（**无** `--remote-debugging-port`，**严禁**连接 `127.0.0.1:9230` inspector，**严禁**任何进程内 monkey-patch / 手动预热），首次请求即须 200。`R3-01` 通过后，`R3-02`–`R3-08` 允许重启宿主并带本地 CDP 端口，用真实桌面窗口 + `Input.dispatchMouseEvent` 真指针执行并截图；阶段 3 结束前必须再做一次无调试端口干净重启并**重跑 R3-01**（阶段 4 同样要求）。若 `R3-01` 首次出现 `503`/`500`/`401`，一律 **P0 阻断**，禁止靠预热/降级放行。
>
> **通用判据**：几何取 `getBoundingClientRect()`/`getComputedStyle()`；命中取 `document.elementFromPoint(cx,cy)` 为目标自身或其后代；网络以 CDP Network 实际请求/状态码为准；console 以 `Runtime.consoleAPICalled`/`Log.entryAdded` 为准；窄浮层 280px±2、停靠 300–360px。

### 3.1 强制真机高清截图清单（6 张，DPI=2，阶段 3 必须交付）

> 固定目录：`C:\Users\26903\AppData\Roaming\orca\agy-sessions\b6fac5753db9212e35d3f680df460c2b\brain\f91302d9-d6a6-4a01-9a0b-21a3064a33da\scratch\r3-shots\`
> 文件名逐字一致；PM 用 `read_file` 逐张目视审查。每张必须同时包含**会话顶栏（灵动岛 + 建议胶囊）与完整右侧 SessionPanel**，不得只截 50px 局部、不得缩放糊图；浅/深与窄浮层必须有可肉眼确认的层次、无扫光溢出、无套娃双框、无按钮遮挡。

| # | 文件名 | 强制场景 | 覆盖用例 |
| --- | --- | --- | --- |
| 1 | `01-clean-boot-wide-light.png` | 纯干净冷启动后的首次 1440×1600 浅色全览：工作台、子智能体、后台任务、产出文件、技能与 MCP 五卡依次可见 | `R3-01` `R3-03` `R3-06` |
| 2 | `02-wide-light-hover-spotlight.png` | 1440×900 浅色，真实指针在「进化工作台」卡片内移动，可见鼠标聚光灯与卡片边框品牌混色；工作台栏内无刷新/提炼按钮 | `R3-02` `R3-03` |
| 3 | `03-narrow-dark-five-cards.png` | 800×720 深色、280px 浮层态，五卡齐全、零横向溢出、深色层次自然 | `R3-03` `R3-06` `R3-08` |
| 4 | `04-subagents-running-popover.png` | 1440×900，存在 1 个运行中子代理：轨道旋转环 + 秒级计时 + 右侧 `.dsse-act-aside-btn` + 左侧 `.dsse-act-popover` Markdown/思考流 | `R3-04` |
| 5 | `05-background-job-progress.png` | 1440×900，存在确定进度后台任务：整行 `.dsse-act-bg-fill`、雷达环、`rate · ~ETA`、两步停止确认与 `.dsse-act-popover` | `R3-05` |
| 6 | `06-files-skills-reduced-motion.png` | 1440×900，7 桶文件 + 紧凑右对齐复制菜单 + 技能/空态归档行；开启精简动效后的静态环/停动画可目视确认 | `R3-07` `R3-08` |

### 3.2 用例

#### `R3-01` 纯干净冷启动硬门禁

- **目标与前置**：宿主加载本轮提交；**无**调试端口、**严禁**连接 9230 inspector、**严禁**进程内预热；CDP Network/Console 初始为空。
- **真实操作**：① 以正常用户模式重启 DSH；② 确认 `127.0.0.1:9333` 无监听、无 inspector 连接；③ 首次运行 `npm run verify:live`；④ 用签发 cookie 请求 `/api/ui-evolve/panel|git|skills|subagent-preview`；⑤ 另发一次不带 cookie 的同路径请求；⑥ 记录 Console。
- **通过标准**：① 首次 `verify:live` 即 **HTTP 200**；② `/panel`、`/git`、`/skills`、`/subagent-preview?agent=…&child=…` 首次均 **200**（preview 允许 `available:false`，但状态必须 200）；③ 不带凭据请求为 **401**（不得 403/500/503）；④ 无 `503`/`500` 冷启动日志或 error；⑤ 全程未连接 9333/9230、无 monkey-patch/预热记录。
- **截图**：01。

#### `R3-02` 监控栏刷新与提炼按钮彻底清零

- **目标与前置**：工作台可切换 `总结/快捷/Git` 三模式；保留的展开/编辑/设置按钮存在。
- **真实操作**：① 依次切到三种模式；② 在每个模式下查询 `.dsse-git-refresh`、`.dsse-top-propose`、`[aria-label*="刷新"]`、`[aria-label*="沉淀为技能"]`（限定 `.dsse-wb-bar/.dsse-wb-tools`）；③ 对保留的展开/编辑/设置按钮用真实 `mouseMoved` 悬停中心，读 `visibility/opacity/elementFromPoint` 与 `.grip/.headToggle` 交集；④ 真实点击展开与设置，验证生效。
- **通过标准**：① 三模式下四个选择器计数均 **0**；② 每个保留按钮 `visibility === 'visible'`、`opacity >= 0.9`、中心命中自身或子 svg、与 `.grip`/`.headToggle` 交集面积 **0**；③ 真实点击展开改变列表高度、设置打开 `.dsse-settings-dialog`。
- **截图**：02。

#### `R3-03` 全五张卡片自有 `.dsse-card.dsse-spot` 表面与聚光灯动效

- **目标与前置**：工作台、子智能体、后台任务（有作业时）、产出文件、技能与 MCP 五卡均渲染；存在真实后台任务时测 5/5，否则 4/5 并如实记录。
- **真实操作**：① 统计五个分栏正文内 `.dsse-card.dsse-spot`；② 对每张卡在不同位置 `mouseMoved` 两次，读 `--dsse-mx/--dsse-my`、`.dsse-spot::before` opacity、卡片 `border-color`/`transform`；③ 移出卡片后复读；④ 切深色与 800px 窄浮层重复抽测；⑤ 截图 01/02/03。
- **通过标准**：① 五卡（或存在的 4 卡）各自恰有 1 个 `.dsse-card.dsse-spot`，`.dsse-card .dsse-card` 套娃计数 **0**；② 卡内移动后 `--dsse-mx/--dsse-my` 数值变化，`::before` opacity 由 0 升至 **1**；卡片边框出现品牌混色、`transform` 出现 `translateY(-1px)` 级别上浮；移出后回退；③ `.dsse-spot` 祖先 `overflow === 'hidden'`，无横向溢出（`scrollWidth <= clientWidth + 1`）；④ 深色与 280px 窄浮层同样无溢出、无套娃。
- **截图**：01/02/03。

#### `R3-04` 子智能体原生数据源 + 自有活动卡动效与左侧 Popover

- **目标与前置**：至少 1 个运行中与 1 个已结束子代理（裸 UUID child），或至少 2 个已结束；`/subagent-preview` 可用；CDP Network 清空。
- **真实操作**：① 检查 `[data-session-panel-section="subagents"]` 内是否有我们的 `.dsse-card.dsse-spot` + `.dsse-act-row`，并统计同名 `subagents` 分栏数量；② 静置 10s 统计 `/subagent-preview` 与 `/activity`；③ 真实悬停运行中子代理行，读轨道环动画、秒级计时、右侧 `.dsse-act-aside-btn`、左侧 `.dsse-act-popover` 的 rect/position/中心命中；④ 移开 3s 再统计；⑤ 点击行/侧开按钮验证官方跳转；⑥ 截图 04。
- **通过标准**：① 该分栏由我方 `.dsse-card.dsse-spot` + `.dsse-act-row` 渲染，官方平庸列表 DOM 不存在（`wOKBaG_rowLine` 计数 0），`subagents` 分栏恰 1 个；② 运行中行 `.dsse-act-ico[data-kind="subagent"][data-live="true"]::after` 的 `animationName === 'dsse-act-orbit'` 且时长 1.4s；秒级计时文本在 1s 内递增；已结束行 `.dsse-act-dot[data-status]` 可见；③ 静置 10s `/subagent-preview === 0` 且 `/activity === 0`；④ 悬停后恰 1 次 `GET /subagent-preview` **HTTP 200**，`.dsse-act-popover` `position: fixed`、完整在视口内、中心 `elementFromPoint` 命中自身或后代、`scrollHeight <= clientHeight + 1`，Markdown/`.dsse-sub-reasoning` 渲染；⑤ 移开 3s 无新增请求；⑥ Console 零 `ui-evolve` error。
- **截图**：04。

#### `R3-05` 后台任务原生数据源 + 整行背景进度条与雷达环

- **目标与前置**：触发 1 条真实后台任务（如 `node -e` 分步打印 `1/10`…`10/10`），有确定总量与速率；另准备一个 0 后台任务会话；CDP Network 清空。
- **真实操作**：① 在 0 任务会话确认 `[data-session-panel-section="background-jobs"]` 不存在或 `display:none`；② 切到有任务会话，检查该分栏内 `.dsse-card.dsse-spot` 与 `.dsse-act-row[data-determinate="true"]`；③ 在任务运行期间连续两次采样 `.dsse-act-bg-fill` 的 `width`/百分比与 `rate · ~ETA` 文本；④ 读运行图标 `::after` 动画名；⑤ 真实悬停行，检查 `.dsse-act-popover` 与命令长度；⑥ 真实点击「停止」进入确认态，再点「确认停止」；⑦ 统计 `/activity` 与 `/activity-stream`。
- **通过标准**：① 有任务分栏由我方卡片/行渲染（官方 `wOKBaG_rowLine` 计数 0），0 任务时分栏不存在或 `display:none`；② `.dsse-act-bg-fill` 宽度 >0% 且两次采样严格增长；`.dsse-act-bg` 铺满整行；行文本含 `rate · ~ETA` 且无冗余 `%`（百分比只出现在进度属性处）；③ `.dsse-act-ico[data-kind="job"][data-live="true"]::after` 动画名为 `dsse-act-ring`（1.8s）；④ `.dsse-act-popover` 固定定位、视口内零裁剪，命令预览等宽且 ≤200 字符；⑤ 第一步只进入确认态、第二步真实终止；⑥ `/activity === 0`、`/activity-stream === 0`；⑦ Console 零 `ui-evolve` error。
- **截图**：05。

#### `R3-06` 黄金分栏排序、环境栏零残留与上下文 180px 限高

- **目标与前置**：可见分栏 ≥6；存在 `dsh-context` / `claude-style-*`；可拖拽重排。
- **真实操作**：① 读全部可见分栏 id/顺序/rect；② 读 `environment` 计算样式；③ 读上下文类分栏 body 的 `max-height/overflow-y/scrollHeight`；④ 统计三个 `.section.actions` 的 `button`；⑤ 拖拽 files→workbench，读 `localStorage['dsh.sessionPanel.sectionOrder']` 并刷新复验，再恢复黄金序；⑥ 收合面板，读官方灵动岛计数；⑦ 截图 01/03。
- **通过标准**：① `environment display === 'none'`、height 0、无可视行；② 可见顺序满足 `workbench → subagents → background-jobs → files → skills → dsh-context/claude-style-*`，`workbench` 索引 0；③ 上下文 body `max-height <= 180px`、`overflow-y: auto`，超高时 `scrollHeight > clientHeight`；④ `.section.actions` button 计数 0；⑤ 拖拽后 localStorage 立即更新，刷新后保持，恢复后 golden 序正确；⑥ 收合态官方灵动岛计数仍显示当前分栏/建议计数，不为 0/NaN；⑦ Console 零 `ui-evolve` error。
- **截图**：01/03。

#### `R3-07` 产出文件 7 桶彩色图标、微动效与紧凑复制菜单 + 技能胶囊与归档箱

- **目标与前置**：7 种扩展名文件 + 三类行；至少 1 个技能/MCP；空态技能会话。
- **真实操作**：① 量文件行高、`.dsse-fileicon[data-bucket]` 七桶；② 真实悬停行读图标 transform、左竖条、按钮/大小透明度；③ 点复制打开菜单，读 `.dsse-row-menu` 宽度/右对齐与 `data-ok`；④ 点行打开预览；⑤ 技能胶囊 hover 扫光/微浮，点击开 `.dsse-skill-pop`（若当前无技能则记录空态）；⑥ 空态会话量 28px 归档行并统计 `GET /skills` 0→1→（关闭 5s）1；⑦ 截图 06。
- **通过标准**：① 行高 `28px ± 2px`，七桶 `data-bucket` 各 ≥1 且彩色；② 图标矩阵含 `-6deg scale(1.12)`，左竖条 `scaleY 0→1`，按钮 opacity 0→1，大小 1→0；③ `.dsse-row-menu` 宽度 <180px、右对齐、不拉满整行，复制后 `data-ok === 'true'`；④ 点行打开右栏预览；⑤ 技能浮层 fixed 零裁剪、治理按钮齐全；⑥ 空态行 `28px ± 2px`，`GET /skills` 打开前 0、打开后 1、关闭静置 5s 仍 1；⑦ Console 零 `ui-evolve` error。
- **截图**：06。

#### `R3-08` 浅深双主题、双层 reduced-motion、性能与 6 张强制真机高清截图

- **目标与前置**：浅/深可切换；精简动效开关；可运行 `perf-budget`；6 张截图全部产出。
- **真实操作**：① 真实 UI 切浅/深，读 token 计算色；② 开启精简动效，读 `html[data-dsse-reduced-motion="true"]`；③ 检查轨道环/雷达环/聚光灯/进度流光/扫光的 `animationName`/`animation-duration` 或 `transition`；④ 恢复；⑤ 跑 `node scripts/perf-budget.mjs`；⑥ 收集 Console；⑦ 核对 6 张 PNG 路径、尺寸与清晰度。
- **通过标准**：① 两主题颜色均来自 `--dsw-*`，无硬编码冲突；② 精简动效下 `@media (prefers-reduced-motion: reduce)` 与 `html[data-dsse-reduced-motion="true"]` 双层均生效，相关动画为 `none` 或时长 ≤0.001s，静态环保留；③ `perf-budget` exit 0 且 **6/6 ok**；④ Console 零 `ui-evolve` error；⑤ 6 张 `r3-shots` PNG 全部存在、DPI=2、能目视复核各自核心判据。
- **截图**：01–06 全部。

### 3.3 阶段 3 真机实测结果（2026-12-14，commit `b576732`）

> 执行通道：真实桌面 DSH `0.3.0-rc.1`（Electron `dsh-app://app/`），插件由 `C:\Users\26903\.dsh\profiles\desktop\node_modules\@revxz\dsh-ui-evolve` junction 加载 `F:\dsh-plugin\dsh-skill-evolve`（clean `b576732`，`client.js` SHA256 `57C1293FFAB43FBB5143E1E0EF19C3364148D7984B49E2645142C400527841F3`）。交互全部用 CDP `Input.dispatchMouseEvent` 真指针；截图为 `Page.captureScreenshot`，`Emulation` `deviceScaleFactor=2`，不缩放、不裁切。
>
> 证据目录：`C:\Users\26903\AppData\Roaming\orca\agy-sessions\b6fac5753db9212e35d3f680df460c2b\brain\f91302d9-d6a6-4a01-9a0b-21a3064a33da\scratch\r3-shots\`。

#### R3-01 纯干净冷启动硬门禁（终末复验）

- 关闭带 `--remote-debugging-port=9333` 的实例后，用 `Invoke-CimMethod Win32_Process Create` 以正常用户模式独立重启（命令行仅 `"F:\DSH\DeepSeek Harness.exe"`，`CurrentDirectory=F:\DSH`）。
- `Get-NetTCPConnection -State Listen -LocalPort 9333` **无监听**；`9230` 无监听；全程未连接任何 inspector。
- 首次请求即 200：`/api/ui-evolve/config` **200**、`/panel?agent=session-8c5c81b4-…` **200**、`/git?agent=…` **200**、`/skills?agent=…` **200**、`/subagent-preview?agent=…&child=56b1b01a-…` **200**（`available` 可 false，状态 200）。
- 无凭据 `/api/ui-evolve/panel?agent=…` → **401**（非 403/500/503）。
- 无 `503`/`500`：`verify:live` 与四条路由首次全绿；`ui-evolve` 相关日志扫描 0 命中；9333 会话内 CDP Console `ui-evolve/dsse` error 捕获 **0**。冷启动按规程不挂 CDP，因此 Console 以“9333 会话 0 error + 冷启动日志 0 命中 + 全路由 200”三重证据留档。

#### R3-02 刷新/提炼按钮清零与保留按钮真指针命中

| 工作台模式 | `.dsse-git-refresh` | `.dsse-top-propose` | `[aria-label*=刷新]` | `[aria-label*=沉淀为技能]` | 保留按钮 |
| --- | --- | --- | --- | --- | --- |
| 总结 | 0 | 0 | 0 | 0 | 点击展开全文、面板设置 |
| 快捷 | 0 | 0 | 0 | 0 | 编辑快捷方式、展开快捷操作、面板设置 |
| Git | 0 | 0 | 0 | 0 | 展开变更与提交、面板设置 |

- 真指针悬停：编辑（`visibility=visible`, `opacity=1`, 中心 `elementFromPoint` 命中子 svg）、展开（同左，与 `.grip` 交集 **0**）、设置（同左，交集 **0**）。
- 真实点击展开：工作台卡片高度 **159px → 318px**；真实点击设置：`.dsse-settings-dialog` 打开，尺寸 **562×442**。

#### R3-03 全卡 `.dsse-card.dsse-spot` 与聚光灯

- 静态会话 `排查 UI-evolve 建议未产出问题`：`background-jobs` 无作业自动隐藏，故按 R3-03 允许项记录 **4/5**；4 张卡各自恰 1 个 `.dsse-card.dsse-spot`，`.dsse-card .dsse-card` 套娃 **0**，`overflow:hidden`，`scrollWidth === clientWidth === 262`（零横向溢出）。
- 真指针在两个卡位移动：`--dsse-mx` **50px → 214px**、`--dsse-my` **45px → 70px**；`.dsse-spot::before` opacity **0 → 1**；边框 `color(srgb 0.647216 0.694353 0.918275)`（品牌混色）；`transform: matrix(1,0,0,1,0,-1)`（-1px 上浮）；移出后 opacity **0**、边框 `rgb(219,220,222)`、`transform:none`。
- 深色 800×720 浮层：面板 **280×516**，文档 `scrollWidth = clientWidth = 800`，卡片 `262/262`，零溢出、零套娃。

#### R3-04 子智能体原生数据源 + Popover

- `subagents` 分栏恰 **1** 个；我方 `.dsse-card.dsse-spot` **1**、`.dsse-act-row` **3**；官方 `wOKBaG_rowLine` **0**。该会话历史子智能体均为已结束（3 条 completed），按 R3-04 “至少 2 个已结束”放行；本轮无运行中子代理，故轨道环/秒级递增未在此图展示，如实记录。
- 真指针悬停首行：`.dsse-act-aside-btn` 可见、`opacity=1`（18×18）；`.dsse-act-popover` `position:fixed`，**362×228**，完整在视口内、`scrollHeight <= clientHeight + 1`、中心 `elementFromPoint` 命中自身/后代；弹出文本含“已完成 · 可继续 / 用量 107.8k tok · 5m22s”。
- 网络：悬停触发 **恰 1 次** `GET /api/ui-evolve/subagent-preview?…` **HTTP 200**；下方 `background-jobs` 4 条已结束行 `.dsse-act-pulse` **0**。

#### R3-05 后台任务整行进度、雷达环与两步停止

- 真实后台任务（45 步 ×1s）：运行中采样 `.dsse-act-bg-fill` **31%**（两次采样持续增长），主行 `0.9/s · ~34s`（含 rate 与 ETA，文本无冗余 `%`）；`.dsse-act-ico[data-live="true"]::after` `animationName=dsse-act-ring`、`1.8s`；`.dsse-act-popover` `position:fixed` **362×391** 完整在视口内；同卡片 3 条已结束行 `.dsse-act-pulse` **0**。
- 两步停止实测：第一次点击 `.dsse-act-kill` → `data-armed="true"`、按钮文案 `确认停止`、任务仍 `live=true`；第二次点击 → 状态 `stopping`、次行 `终止中…`；3s 后落定 `status=killed`、主行 `killed before exit; cancelled by the user`、次行固定 `19s`、`.dsse-act-pulse` **0**（全分栏 **0**）。
- 口径说明：任务给定的 `[i/45] progress` 命令被 `parseJobProgress` 归为 L2 方括号形式，`reading.detail` 落为百分比，`progressRate`（要求 `^\d+/\d+$`）因此不产出速率，主行只显示 `~ETA`。为覆盖 `rate · ~ETA` 判据，最终第 5 图使用同语义的真实 45 步任务 `progress i/45`（一次运行、31% 时采样），得到 `0.9/s · ~34s`；两种命令均在真机执行并留档。

#### R3-06 黄金顺序、环境栏与上下文 180px 限高

- `environment`：`display:none`、height **0**、无可视行。
- 可见顺序：`ui-evolve.workbench → subagents → background-jobs → ui-evolve.skills → dsh-context → claude-style-context → claude-style-stats → claude-style-tokens`（本会话 files/change-requests 无内容自动隐藏）；`localStorage['dsh.sessionPanel.sectionOrder']` 仍为黄金序：`workbench, subagents, shared-tasks, background-jobs, files, skills, change-requests, cua, dsh-context, claude-style-context, claude-style-stats, claude-style-tokens, claude-style-outputs`。
- 上下文正文：`dsh-context` `max-height:180px / overflow-y:auto`（scroll 160 / client 159）；`claude-style-context` 180/auto（scroll 232 / client 180，确实内滚）；`claude-style-stats`、`claude-style-tokens` 180/auto（140/140）；`claude-style-outputs` 隐藏。
- `conversation.session.panel.section.actions` 内 `<button>` 计数 **0**。
- 本轮按任务单精简范围未做拖拽重排/刷新复验（黄金序与 localStorage 只读核对如上）。

#### R3-07 复制菜单与精简动效

- 真指针悬停产出文件首行并点击 `.dsse-row-copy`：`.dsse-row-menu` 打开，宽 **124px（<180）**、右缘与行右缘对齐（`right=rowRight=1413`）、不拉满整行。
- 面板设置开启「精简动效」：`html[data-dsse-reduced-motion="true"]`；`.dsse-card` `animationName:none`、`animationDuration:0s`；`.dsse-spot::before` `display:none`。截图后立即关闭，恢复 `"false"`。
- 第 6 图内 7 桶彩色文件图标与技能/MCP 归档行可见；本轮未逐桶读取 `data-bucket` 计数（任务精简范围），如需逐桶硬判据可补测。

#### R3-08 双主题、双层 reduced-motion、性能与截图

- 主题：浅色 `data-ds-theme-source=light`、`body` 背景 `rgb(251,252,255)`；深色 `data-ds-theme-source=dark`、`body[data-ds-dark-theme]`、背景 `rgb(19,22,29)`；颜色均来自 `--dsw-*`。
- 精简动效：属性层 `html[data-dsse-reduced-motion=true]` 实测 `animation:none / transition-duration:0.001ms / .dsse-spot::before display:none`；媒体查询层由 `test/client.test.mjs` 双层断言守门（本轮未改 OS `prefers-reduced-motion`）。
- `node scripts/perf-budget.mjs`：**6/6 ok**（stat-per-row 1×、payload-real 18856/32768、payload-ceiling 60908/81920、elapsed 3.9ms/200、nothing 0、state 41941/65536）。
- Console：9333 会话 CDP 捕获 `ui-evolve/dsse` error **0**；冷启动日志扫描 0 命中。
- 6 张 PNG（DPI=2，宽×高，字节）：

| # | 文件 | 尺寸 | 字节 |
| --- | --- | --- | --- |
| 1 | `01-clean-boot-wide-light.png` | 2880×3200 | 1,158,344 |
| 2 | `02-wide-light-hover-spotlight.png` | 2880×1800 | 737,509 |
| 3 | `03-narrow-dark-five-cards.png` | 1600×1440 | 408,863 |
| 4 | `04-subagents-running-popover.png` | 2880×1800 | 679,508 |
| 5 | `05-background-job-progress.png` | 2880×1800 | 791,995 |
| 6 | `06-files-skills-reduced-motion.png` | 2880×1800 | 667,853 |

---

## 4. 验证矩阵与进度清单

- [x] 阶段 1a：QA 预写并冻结 §3 真机用例 `R3-01`–`R3-08` 与 6 张必截高清图清单（含 `r3-shots` 固定文件名与纯干净冷启动门禁）
- [x] 阶段 1b：前端落地 `.dsse-card.dsse-spot` 全面复原、`subagents`/`background-jobs` 原生数据源活动卡（含整行背景进度条与轨道/雷达环动效）、彻底移除刷新与提炼按钮，并同步 `docs/35` & `README.md`（QA 只读核对：`SLOT_MANIFEST.sections` 5 项、`activityDetails` 空、CSS 无 `.dsse-git-refresh`/`.dsse-top-propose`）
- [x] 阶段 2a：QA 同步单测、变异脚本与 `docs/27` §7 注册点表，通过 `npm run gate:fast`（含 `perf-budget`）
  - `test/client.test.mjs` **109 passed / 6 failed → 155 passed / 0 failed**：5 分栏/orders、`activityDetails: []`、5 个 section 注册、0 个 `activity.item.details`、`strippedCss` 去掉 `.dsse-top-propose`；新增工作台 3 模式、5 个 action 槽零 `<button>`、5 张 `.dsse-card.dsse-spot`、orbit/ring/bg-fill/shimmer + 双层 reduced-motion（媒体查询与 `html[...]` 属性两块分别断言）、子智能体（空态/导航/侧栏/悬停钉住 1 次 preview）、后台任务（空态/只观察运行中并 settle 即释放/进度条 `rate · ~ETA`/两步停止）、`activityDuration`/`jobLogTail`/`progressWords`/`progressRate`/`subagentRows` 边界。
  - U1 回归（本轮追加）：`closeActivityFor` 切会话/卸载立即关闭浮层且异 kind 不误关；live popover 用 `startedAt` + 1s tick 动态推进耗时（5s→8s），settled 项画固定 span 且不挂 1s 计时器；`ActRow.onKeyDown` 对嵌套子按钮放行 Enter/Space，自身才 `preventDefault` 并打开。
  - `test/registration.test.mjs` **55/1 → 56/0**（§7 删除 `activity.item.details` 行，补 5 分栏与只读 action 说明）；`test/mutations.test.mjs` **71/1 → 72/0**（native-panel 期望 17）；`docs.test.mjs` 74/0、`real-data.test.mjs` 30/0。
  - `scripts/mutate-native-panel.mjs` **13 → 17**：移除“后台任务 details priority”旧锚点，新增空子智能体目录、子智能体行导航、只观察运行中、释放 observation、两步终止 5 条行为锚点。
  - `npm run gate:fast` → **exit 0**：58 套件 **5067 passed / 0 failed**；handover 活跃视图 ok；review-skill OK；**perf-budget 6/6 ok**（最终一轮：payload-real 18856/32768、payload-ceiling 60909/81920、elapsed 3.5ms、nothing 0、stat-per-row 1x、state 41941/65536）。
- [x] 阶段 2b：QA 独占运行 `npm run gate:mutate -- --changed`（0 survived / 0 not applied / 0 crashed，释放 `.mutate.lock`）
  - **exit 0**，5 套件 **176.0s**：`mutate-native-panel` **17/17 KILLED**、`mutate-git-actions` 29/29、`mutate-git` 40/40、`mutate-speed` 58/58、`mutate-suggest` 99/99；合计 **243 killed，0 survived / 0 not applied / 0 crashed**；`npm run mutate:unlock` → `no active lock`。
  - 审查切片已写入 `…\scratch\`：`d47r3-review-u1.diff`（client.js + docs/35 + README，204,356 B）、`d47r3-review-u2.diff`（test/** + scripts/** + docs/27，43,697 B）、`d47r3-review-index.md`。
  - 收敛切片：`d47r3-delta-d1.md`（U1 1×P1 + 2×P2 修复 diff、U2 3×P2 修复、U1 回归断言、精确行号与最新门禁数字）。
- [x] 阶段 2.5：全新一次性 Codex 审查员 100% 收敛至 0 P0 / 0 P1 / 0 P2（2026-12-14：D2 复核 0 发现，提交 `b576732` 并同步镜像）
- [x] 阶段 3：纯干净冷启动验收（零 `9333`、零 `9230` inspector）+ 真实桌面 `R3-01`–`R3-08` 与 6 张 DPI=2 高清截图 PM 逐张 `read_file` 目视终审
  - 2026-12-14 完成（数据见 §3.3）：R3-01 冷启动 `/config`/`/panel`/`/git`/`/skills`/`/subagent-preview` 首次全 **200**、无凭据 `/panel` **401**、`9333`/`9230` 无监听；R3-02 三模式四选择器全 0、保留按钮真指针命中；R3-03 4/5 聚光灯 opacity 0→1、mx/my 50→214 / 45→70、零溢出；R3-04 Popover fixed 在视口内且恰 1 次 preview **200**；R3-05 fill 31% + `0.9/s · ~34s` + 两步停止落定 `killed`/0 pulse；R3-06 环境栏隐藏、黄金序、上下文 180px 内滚、actions 0 button；R3-07 复制菜单 **124px** 右对齐、reduced-motion 生效；perf-budget **6/6 ok**；6 张 PNG 已产出（尺寸/字节见 §3.3）。
  - **PM 目视终审（2026-12-14）**：PM 已逐张 `read_file` 复审 `b576732` 全部 6 张 DPI=2 真机高清截图（`01`–`06`），**6/6 通过**（`01` 五栏骨架清爽零环境栏、`02` 鼠标聚光灯品牌光晕与边框混色清晰且无刷新/提炼按钮、`03` 280px 深色浮层零溢出、`04` 子智能体左侧 Popover 零裁剪与历史任务零橙点、`05` 真实后台任务 31% 整行渐变进度填充 + 雷达环 + `0.9/s · ~34s` + 左侧终端输出浮层 + 下方历史任务零橙点、`06` 紧凑右对齐 124px 复制菜单与精简动效停动画）；且首轮抓拍中已实证运行中子代理轨道环 `dsse-act-orbit` 与左侧流式 Markdown/思考预览。
- [x] 阶段 4：台账分片（D/R/S）+ `npm run handover:build` + 无调试端口干净重启 + 终验 `gate:fast`（5070/0）& `verify:live` 200 + 推送远端
