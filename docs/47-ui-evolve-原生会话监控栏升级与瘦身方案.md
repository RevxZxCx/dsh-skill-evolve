# 47 · `ui-evolve` 原生会话监控栏升级与瘦身方案（DSH `0.3.0+` 路线 A）

> **状态**：**Round 1–4 全部实施并完成 DSH `0.3.0-rc.1` 真机终验结项**（2026-12-13–14；原型归档于 [`prototypes/47-ui-evolve-native-session-panel.html`](./prototypes/47-ui-evolve-native-session-panel.html)）。
> - **Round 1（原型迁槽与瘦身）**：原生接入 DSH `0.3.0+` `SessionPanel`，净删 22k 行旧 `gutter.js` / `activity.js` / `sync-gutter.mjs`，新增按需 `subagent-preview.js` + `connection.admit(req)` + 裸 UUID 预览修复（`d224014` / `38174e9` / `d2a361a` / `216479a`，任务单 [`tasks/2026-12-13-native-session-panel-upgrade.md`](./tasks/2026-12-13-native-session-panel-upgrade.md)）。
> - **Round 2（视觉美学精修 & P0 冷启动 503 根治）**：遮蔽 5 个冗余环境行、黄金默认排序 + `seedDefaultSectionOrder()` + 180px 上下文内滚守卫、`.section.actions` 零 `<button>` 铁律、`@property` 原地流光环与 PM 6 图目视门禁（`64dedd2` / `12a2990` / `62f5b43`，任务单 [`tasks/2026-12-13-native-panel-ux-craftsmanship.md`](./tasks/2026-12-13-native-panel-ux-craftsmanship.md)）；并用可选子注入 `ctx.inject(['connection', 'connection.authentication'])` 根治冷启动 503 陷阱（`b17c6dd` / `6af8344`）。
> - **Round 3（自有高级前端 UI 全面复原）**：完全基于宿主推送数据源接管 `subagents`（200）与 `background-jobs`（300）分栏（移除 `activity.item.details`），复原轨道/雷达环、整行背景进度条、两步停止与左侧预览浮层，修复已结束作业橙点，彻底移除工作台刷新与提炼按钮（`8ac313a` / `b576732` / `fff6fee`，任务单 [`tasks/2026-12-13-native-panel-original-ui-restoration.md`](./tasks/2026-12-13-native-panel-original-ui-restoration.md)）。
> - **Round 4（去嵌套全分栏一体化聚光灯卡片流）**：清零全部内层 `.dsse-card`/`.dsse-spot`，将宿主全部原生 `<section data-session-panel-section>`（含第三方卡）统一为 11px 聚光灯卡片流，单文档委托 `attachPanelSpotlight(doc)` + 0ms `:has(.dsse-git-layer)` 包含块释放（`a3feaab` / `c717621`，任务单 [`tasks/2026-12-14-unified-native-section-cards.md`](./tasks/2026-12-14-unified-native-section-cards.md)；最终基线见 [`docs/35`](./35-ui-evolve-UI设计与扩展规范手册.md) §0/§0.1）。
> **前置决策**：用户已确认选择 **路线 A（原生一等公民升级，不替换官方 `SessionPanel` 外壳）+ 全面瘦身（面向 DSH `0.3.0+`，淘汰旧 `shell.overlay`/`gutter.js` 与自建活动轮询）**；旧版 `docs/46` 第二轮遗留改动已备份至 `archive/d46-round2-adaptive-polish`（`eb916ca`）。下文 §0–§4 保留 Round 1 初始设计记录，现行终态架构与注册表以 `docs/35` §0/§0.1 与 `docs/27` §7 为准。

---

## 0 · Q1–Q4 先行作答（`docs/27` §7）

- **Q1 · 它属于哪个包**：`packages/ui-evolve` 架构升级与瘦身（前端 `lib/client.js` 迁移至官方 `dsh-client-ui-session-panel` 原生槽位；后端移除冗余 `activity.js` / `gutter.js` 与对应路由/同步脚本）；**零改动** `packages/core`、`packages/skill-evolve`、`packages/mcp-evolve`。
- **Q2 · 先例核查（直读 DSH `0.3.0-rc.1` 源码）**：
  - 官方 `@deepseek-ai/dsh-client-ui-session-panel` 挂载于 `conversation.chat.aside`（停靠 300–360px / 浮层 280px）+ `conversation.session.header.utilities`（`id: 'session-panel'` 灵动岛开关），通过 1px `dockProbe` + `--dsh-chat-end-reserve` 平滑让位，无需任何 DOM hack；
  - `dsh-client-ui-slots` 强制「子槽位一槽一声明者」（`SlotOwnershipError`），因此**不替换**官方 `SessionPanel` 外壳，而是以标准 `conversation.session.panel.section` + `section.actions` + `activity.item.details`（keyed 槽位/遮蔽）接入，100% 保留官方「环境 / 子智能体 / 后台任务 / 共享任务 / Forge PR / CUA」全生态与灵动岛流光；
  - DSH `0.3.0` 共享模块基座已向动态插件开放 `@deepseek-ai/dsh-client-ui-primitives/client` 与 `@deepseek-ai/dsh-client-ui-slots/client`；同时 `ctx.jobs`、`ctx.sessions.list`、`ctx.uiSession.sessionStatus` 均提供原生引用计数推送流与持久化投影。
- **Q3 · 它会不会让「每个事件」多走一次**：**不仅不会，反而大幅减负！**
  - 删除后端 `activity.js` 的 `session/event` / `subagent/start` / `subagent/end` 监听、冷回填磁盘扫描与 `/activity`（5s 轮询 + 长轮询）和 `/activity-stream`（500ms 轮询）；
  - 删除前端 `ResizeObserver` 逐帧重测正文与 `documentElement` 样式写入；
  - 保留 `docs/28` 全部 7 条性能红线（`/panel` 载荷更轻、`stat/row ≤ 1`、无交付行 `stat = 0`、技能胶囊点击前 0 次 `GET /skills`）。
- **Q4 · 怎么知道它成了**：
  1. DSH `0.3.0+` 上不再出现双监控侧栏或双开关冲突，点击官方灵动岛开关统一收放包含官方分栏与我方进化分栏的完整监控面板；
  2. 进化工作台（总结/快捷/Git + 建议队列/沉淀/速度/设置）、跨回合产出文件（含预览/复制/Diff 联动）、技能与 MCP（含治理浮层与归档 Curator）100% 原生融入官方 `SessionPanel`，支持官方折叠与拖拽排序；
  3. 官方「子智能体」与「后台任务」行悬停左侧 `HoverCard` 分别叠加我方「实时流式 Markdown + 思考预览」与「L1/L2/L3 确定进度条 + ETA」；
  4. 净删 `gutter.js`、`sync-gutter.mjs`、`activity.js` 等冗余代码，全量门禁、变异、独立 Codex 审查与 Remote Web UI 真机验收 100% 通过。

---

## 1 · 原生接入拓扑与插槽清单

### 1.1 面板内分栏排布（全部注册至 `conversation.session.panel.section`）

用户可在官方面板内自由折叠任一分栏，也可拖动除远程环境外的任意分栏调整顺序（持久化于 `dsh.sessionPanel.sectionOrder`）：

> **环境与 Git 顶栏去重策略（已按用户评审意见收敛）**：
> 官方内置「环境」分栏（`id: 'environment'`）在本地会话下展示的工作目录（`id: 'project'`）与检出/本地变更（`forge.checkout` / `forge.local`）与我方 Git 顶栏高度重复，且白白占去面板首屏约 90px。本方案利用 `dsh-client-ui-slots` 的 `list` 槽位 `priority` 遮蔽机制，向 `conversation.session.panel.environment.row` 注册 `priority: -10`（低于官方默认 `0`）的空占位以遮蔽 `project` / `forge.checkout` / `forge.local`；根据官方 `SessionPanel.module.css:203-207`，当「环境」分栏无非空行时**官方 CSS 自动将其整栏隐藏（含标题与分隔线）**，面板首位直接呈现我方「进化工作台」，同时不触碰非重叠的远程执行主机行（`exec-host.execution`）与远程连接行（`forge.connection`）。原工作区目录与 Git 分支信息统一以我方既有 `GitTopCard` 形式收拢至「进化工作台 → Git」顶栏，并接入官方目录上下文菜单（`useContextMenu` + `contextMenu.button`），实现零功能倒退。

| `order` | 来源 | 分栏 ID / 名称 | `.section.actions` 标题尾 | 正文内容与核心交互 |
| --- | --- | --- | --- | --- |
| `0` | **DSH 官方（本地自动隐藏）** | `environment` · 环境 | — | 本地/Worktree 会话下 `project` / `forge.checkout` / `forge.local` 由我方以 `priority: -10` 遮蔽归并进 Git 顶栏，官方 CSS 自动隐藏空栏；仅在配置了远程 ExecHost / Forge 连接时按需显现 |
| **`10`** | **我方新增（默认首位）** | `ui-evolve.workbench` · **进化工作台** | 沉淀为技能按钮 + 实时速度胶囊 + 设置齿轮 | 三段互斥（`总结 \| 快捷 \| Git`）：① 总结（5 行折叠、展开封顶 `min(240px, 32vh)` 自滚）；② 快捷（48×48 网格 + 灰带建议 + 编辑拖拽）；③ **Git 顶栏（完整保留既有 `GitTopCard` 形式）**：首行工作区/仓库名（悬停显示 `~` 缩写完整路径 + 右键/`···` 唤起官方目录菜单）+ `本地 / Worktree` 及异常状态徽标；次行可点击分支切换按钮 + 上游同步（`↑↓` / `✓`）；三行变更/干净摘要 + 展开文件清单（跳官方 Diff）与最近提交 + 「AI 自审」「提交或推送」（非 Git 目录首行同样保留工作区名与目录菜单）；错误态内联横幅 + 重试 |
| **`50`** | **我方新增** | `ui-evolve.files` · **产出文件** | 交付文件总数 | 采用官方 `[data-session-panel-row]` 对齐规范：本轮新增（倒序置顶）→「更早」→「已不存在」（划线）；行内悬停复制路径；点行在右侧栏预览；>5 行走紧凑折叠行；支持跳转官方 `changes-review` Diff 页 |
| **`60`** | **我方新增** | `ui-evolve.skills` · **技能与 MCP** | 归档按钮 + 计数 | 紧凑流式胶囊，点击技能在左侧打开 `SkillPopover`（生命周期/👍👎反馈/置顶降权锁定/撤销/归档）；**0 活跃技能时渲染单行 28px 归档直达行**（防官方 CSS `:has()` 隐藏空 body 分栏导致归档箱不可达），点开前 0 次 `GET /skills` |
| `100` | **DSH 官方** | `change-requests` · 变更请求 | 官方计数 | 官方 Forge 插件（启用时自动显示） |
| `200` | **DSH 官方 + 我方增强** | `subagents` · **子智能体** | 官方总数徽标 | **行与数据 100% 官方零轮询**；我方注册 `activity.item.details`（`key: 'subagents'`），在官方左侧 `HoverCard` 中叠加**实时流式思考 + 安全 Markdown 预览** |
| `250` | **DSH 官方** | `shared-tasks` · 共享任务 | 官方总数徽标 | 官方 `dsh-client-ui-agent-team`（有任务树时自动显示） |
| `300` | **DSH 官方 + 我方增强** | `background-jobs` · **后台任务** | 官方总数徽标 | **行、终端抽屉与两步停止 100% 官方零轮询**；我方以 `priority: -10` 增强 `activity.item.details`（`key: 'background-jobs'`），在官方等宽命令预览下叠加 **L1/L2/L3 确定进度条 + 速率/ETA** |
| `400` | **DSH 官方** | `cua` · 自动电脑操作 | 官方总数徽标 | 官方 CUA 插件（启用时自动显示） |

### 1.2 面板外槽位映射（零冲突、精准分工）

| 宿主槽位 | 注册项 | 说明 |
| --- | --- | --- |
| `conversation.session.panel.environment.row` | `id: 'project' \| 'forge.checkout' \| 'forge.local'`, `priority: -10` | 遮蔽官方重复的本地目录与 Git 检出行（返回 `null`），由官方 CSS 自动隐藏空「环境」栏；不遮蔽 `exec-host.execution` / `forge.connection`，同时在 Git 顶栏补齐原生 `directory` 上下文菜单 |
| `conversation.session.header.utilities` | `id: '@revxz/dsh-ui-evolve:queue'`, `order: -5` | 紧挨官方灵动岛开关（`order: -10`）右侧的紧凑**「建议 N」技能候选胶囊按钮**，点击打开候选审核弹窗（面板收起或新会话 Hero 页均可 1 键直达，**彻底移除旧的重复面板开关**） |
| `conversation.chat.turnTail` | `id: '@revxz/dsh-ui-evolve:suggestions'`, `order: 30` | 下一轮提示词建议芯片（保持不变） |
| `conversation.input.overlay` | `id: '@revxz/dsh-ui-evolve:ghost'`, `order: 10` | 空输入框 Tab 幽灵补全（保持不变） |
| `shell.overlay` | `id: '@revxz/dsh-ui-evolve:modals'`, `order: 60` | **仅挂载按需弹出的全局模态层**（候选审核弹窗、面板设置弹窗、快捷编辑弹窗、Git 写操作弹窗、归档与 Curator 弹窗、技能浮层）；**常驻零 DOM、零 `pointer-events`、彻底告别 fixed 弹窗被 containment 裁剪的历史隐患** |

### 1.3 既有文件图标与动效体系完整保留（强制契约）

向官方 `SessionPanel` 迁移时，**仅替换外层容器入场与灵动岛开关（交由官方原生动画负责），我方既有的全部 7 桶彩色文件图标与 GPU 合成微动效必须 100% 保留**：

1. **7 桶语义彩色 `FileIcon`（`FILE_MARKS` + `data-bucket`）**：
   - `doc`（文档页）、`sheet`（表格绿 `#2f8a72`）、`slide`（幻灯片金 `#b08a3e`）、`markup`（代码/HTML 暖棕 `#b06a4a`）、`image`（山与太阳 `#a8654f`）、`video`（播放帧紫 `#8a6aa8`）、`file`（折角通用）；
   - 悬停文件行时弹簧倾斜放大 `transform: rotate(-6deg) scale(1.12)`；「已不存在」行自动退回三级灰；同时适用于「产出文件」与 Git 变更文件列表。
2. **全套既有微动效（三曲线 `--dsse-ease-out / --dsse-ease-spring / --dsse-ease-smooth` + `prefers-reduced-motion` 双层降级）**：
   - **顶栏「建议 N」胶囊**：`dsse-btn-sheen` 定期扫光 + `dsse-ping` 计数扩散波纹 + 按压 `scale(0.95)` 回弹；
   - **实时速率胶囊**：`dsse-speed-pulse` 脉冲圆点；
   - **工作台三段切换**：弹簧滑块 `.dsse-seg-thumb` + 切换内容浮入 `dsse-morph-in` + 列表展开 `dsse-expand-reveal` + 工作台/卡片鼠标跟随微光 `.dsse-spot` + 图标按钮按压 `scale(0.90)`；
   - **产出文件行**：左侧 2.5px 主色竖条弹簧展开（`.dsse-row::before` `scaleY(0→1)`）、点击水波纹（`dsse-ripple-kf`）、按压微缩（`scale(0.985)`）、操作按钮滑入与文件大小淡出让位（`.dsse-row-actions` / `.dsse-size`）、复制成功绿框缩放（`data-ok="true"` `scale(1.08)`）+ 粒子火花（`dsse-spark-kf`）；
   - **技能与 MCP 胶囊**：悬停斜向扫光（`.dsse-pill::after`）、微浮放大（`translateY(-1.5px) scale(1.03)`）、图标俏皮旋转（`rotate(-8deg) scale(1.12)`）、👍👎 反馈火花（`dsse-spark-kf`）。

---

## 2 · 全面瘦身清单（面向 DSH `0.3.0+`）

| 瘦身模块 | 处置方式 | 收益 |
| --- | --- | --- |
| `packages/ui-evolve/lib/gutter.js` + `scripts/sync-gutter.mjs` + `test/gutter-drift.test.mjs` | **彻底移除**（连同 `client.js` ~700 行内联几何、拖拽手柄、`--dsse-monitor-reserve`、`forceTurnRail`、独立 `Overlay` 列与 `Toggle`） | 消除与官方右侧栏重叠冲突、零 `ResizeObserver` 重排、少维护一整套脆弱的宿主 DOM 样式注入 |
| `packages/ui-evolve/lib/activity.js` + `/api/ui-evolve/activity` 路由 + `client.js` 自建 `ActivityCard` / `ActivityPopover` | **彻底移除**列表追踪、冷回填扫描与 `/activity` 轮询；后台任务与子智能体名册全面交还官方零轮询推送流 | 砍掉后端 3 条事件监听、冷回填磁盘读与前端长轮询/5s 轮询 |
| 后台任务进度解析（`job-progress.js`） | 精简为纯无状态解析器，在浏览器侧对 `ctx.jobs.observe` 流输出做轻量解析，直接渲染进 `activity.item.details`（`key: 'background-jobs'`） | 零后端路由、零重复缓存，仅悬停/观测时消费 |
| 子代理流式 Markdown 预览 | 仅在悬停官方子智能体行时按需拉取（优先评估浏览器 `ctx.sessions` 原生读取，兜底保留极简只读按需端点），不驻留后台轮询 | 零常驻流量、零后台定时器 |
| 设置项精简 | 移除 `monitorWidth`、`showActivityCard`（交由官方面板停靠/折叠原生管理）；保留 `topCard`、摘要/建议/速度开关、模型选择、快捷操作管理、减弱动效 | 设置面板更聚焦有效偏好 |

---

## 3 · 视觉对齐与原型验证标准（先原后码）

在进入代码重构前，先产出零依赖可交互单文件原型 [`docs/prototypes/47-ui-evolve-native-session-panel.html`](./prototypes/47-ui-evolve-native-session-panel.html)，供用户直接打开浏览器评审：
1. **双主题 100% 对齐 `--dsw-*` Token**（浅色 + 深色一键切换）；
2. **四种宿主形态一键切换**：停靠态（320px 宽，正文自动左移让位）、窄窗浮层态（280px 浮层覆盖 + Esc/外部点击关闭）、收起灵动岛态（顶栏开关展开显示运行中子智能体/后台任务图标与流光边框）、空会话态（展示「技能与 MCP」空态归档直达行与顶栏建议入口）；
3. **全量核心交互真实可点**：分栏折叠/展开、拖拽分栏手柄重排、「进化工作台」`总结 | 快捷 | Git` 三段切换与总结展开滚动、点击「沉淀为技能」内联提示、文件行悬停复制与展开折叠、技能胶囊点击左侧弹出治理浮层、悬停官方「子智能体」行弹出左侧 `PanelDetails` + 流式 Markdown/思考预览、悬停官方「后台任务」行弹出左侧命令 + 确定进度条/ETA、点击后台任务展开原生终端抽屉、悬停两步停止确认、点「建议 2」/「归档」/「设置」预览对应弹窗入口。

---

## 4 · 明确不做

- **不替换**官方 `SessionPanel` 外壳（不遮蔽 `conversation.chat.aside`），不破坏官方 `SlotOwnership` 与第三方分栏生态；
- **不改动** `packages/core`、`packages/skill-evolve`、`packages/mcp-evolve` 核心协议与 `STATE_VERSION=4` 持久化格式；
- **不兼容** DSH `< 0.3.0`（不再保留旧版 `shell.overlay` 侧栏分支，彻底瘦身）；
- **不修改**历史冻结文档（`docs/01`–`26`、`docs/34`、`docs/handover/01`–`04`）。
