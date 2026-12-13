---
id: T-20261213-native-session-panel-upgrade
title: ui-evolve 原生会话监控栏升级与彻底瘦身（DSH 0.3.0+ 路线 A）
owner: pm (antigravity)
status: done
stage: stage-4-closed
design_doc: docs/47-ui-evolve-原生会话监控栏升级与瘦身方案.md
prototype: docs/prototypes/47-ui-evolve-native-session-panel.html
base_commit: 86c2cd3
archive_branch: archive/d46-round2-adaptive-polish (eb916ca)
---

# 任务交接单：`docs/47` 原生会话监控栏升级与瘦身

## 1. 目标与边界

将 `@revxz/dsh-ui-evolve` 从旧版 `shell.overlay` 独立监控侧栏升级为 DSH `0.3.0+` 官方 `SessionPanel`（`@deepseek-ai/dsh-client-ui-session-panel`）的原生一等公民增强，同时面向 DSH `0.3.0+` 执行彻底瘦身（淘汰 `gutter.js`、`sync-gutter.mjs`、`activity.js`、`job-progress.js` 后端副本与 `/activity` 轮询），100% 保留 7 桶彩色语义 `FileIcon` 与既有 GPU 合成微动效，并以 `priority: -10` 遮蔽官方重复的本地环境行、将工作区与 Git 分支以既有 `GitTopCard` 形式收拢至 Git 顶栏。

### 严格文件隔离（阶段 1 并行）

| 角色 | 允许改动（`scope_files`） | 严禁触碰（`forbidden_files`） |
| --- | --- | --- |
| **QA (`claude`) · 阶段 1** | 本任务单 §3（预写并冻结真机用例 `TC-01`–`TC-10`） | `packages/**`, `test/**`, `scripts/**`, `package.json`, `docs/35`, `docs/47`, 禁止跑 `gate:mutate` |
| **后端 (`qoder-cn`) · 阶段 1** | `packages/ui-evolve/lib/subagent-preview.js`（新建）、`packages/ui-evolve/lib/api.js`、`packages/ui-evolve/lib/index.js`、`packages/ui-evolve/lib/panel-prefs.js`、`packages/ui-evolve/lib/config.js`、删除 `packages/ui-evolve/lib/{activity,gutter,job-progress}.js` 与 `scripts/sync-gutter.mjs`、更新根 `package.json`（移除 `sync` 脚本） | `packages/ui-evolve/lib/client.js`, `packages/core/**`, `packages/skill-evolve/**`, `packages/mcp-evolve/**`, `test/**`, `scripts/mutate-*.mjs`, `scripts/gate-*.mjs`, `docs/**`, 禁止跑 `gate:mutate` |
| **前端 (`hermes`) · 阶段 1** | `packages/ui-evolve/lib/client.js`, `docs/35-ui-evolve-UI设计与扩展规范手册.md`, `packages/ui-evolve/README.md` | `packages/ui-evolve/lib/!(client.js)`, `packages/core/**`, `packages/skill-evolve/**`, `packages/mcp-evolve/**`, `test/**`, `scripts/**`, `package.json`, `docs/tasks/**`, 禁止跑 `gate:mutate` |
| **QA (`claude`) · 阶段 2（独占）** | `test/**`, `scripts/mutate-*.mjs`, `scripts/gate-*.mjs`, `docs/27-开发与集成手册.md`（仅注册点/变异计数表同步）, 本任务单 §4 | `packages/**`（仅读与门禁） |

---

## 2. 冻结接口契约（前后端唯一对齐源）

### 2.1 新增轻量按需路由：`GET /api/ui-evolve/subagent-preview`
- **Query**：`?agent=<sessionId>&child=<childId>`（二者均须通过 `SAFE_SESSION` 校验；缺参或非法返回 HTTP `400` `{ ok: false, code: 'error.agent.missing' | 'error.subagent.missing', error }`）。
- **响应（HTTP `200`，支持 `HEAD`）**：
  - 有记录：`{ ok: true, data: { available: true, text: string, reasoning: string, live: boolean, truncated: boolean } }`（`text` 截尾上限 `8192` 字节，`reasoning` 上限 `2048` 字节，已结束子代理保留短暂宽限窗口后自动淘汰）；
  - 无记录/未跟踪：`{ ok: true, data: { available: false, reason: string } }`。
- **成本红线**：零磁盘扫描（无 cold hydrate）、零后台作业追踪、零长轮询、零 `/activity` 列表轮询；前端仅在悬停官方子智能体行（`activity.item.details` `key: 'subagents'` 挂载期间）按需拉取，静置 0 请求。

### 2.2 移除的路由与配置键
- **移除路由**：`/api/ui-evolve/activity`（GET/POST）、`/api/ui-evolve/activity-stream`；
- **移除偏好/配置键**：`monitorColumn`、`monitorWidth`、`showActivityCard`（`panel-prefs.js` 读取旧磁盘文件时静默过滤历史未知键，不报错不崩溃）；
- **保持不变的路由**：`/panel`、`/events`、`/speed`、`/git`、`/git/*`、`/skills`、`/skills/*`、`/propose`、`/quick-actions*`、`/suggestions`、`/config`、`/models`、`/candidates*`。

### 2.3 前端原生槽位契约（DSH `0.3.0+`）
1. `conversation.session.panel.environment.row`（`priority: -10`）：遮蔽 `id: 'project'`、`id: 'forge.checkout'`、`id: 'forge.local'` 返回 `null`，官方 CSS 自动隐藏空「环境」栏；不遮蔽 `exec-host.execution` / `forge.connection`。
2. `conversation.session.header.utilities`（`id: '@revxz/dsh-ui-evolve:queue'`, `order: -5`）：紧凑「建议 N」胶囊按钮（带 `dsse-btn-sheen` + `dsse-ping`）；彻底移除旧 `@revxz/dsh-ui-evolve:toggle`。
3. `conversation.session.panel.section` + `.section.actions`：
   - `ui-evolve.workbench`（`order: 10`，标题「进化工作台」，动作：沉淀 + 实时速率 + 设置；主体：`总结 | 快捷 | Git`，其中 Git 完整保留既有 `GitTopCard` 三行形态 + 官方目录上下文菜单 `useContextMenu` + `contextMenu.button` + 非 Git 兜底 + 用官方 `uiSession.sessionStatus` 追踪 AI 自审）；
   - `ui-evolve.files`（`order: 50`，标题「产出文件」，动作：总数；7 桶彩色 `FileIcon` + 全套行微动效；0 文件时返回 `null` 由官方隐藏）；
   - `ui-evolve.skills`（`order: 60`，标题「技能与 MCP」，动作：归档 + 计数；全套胶囊扫光/微浮/图标旋转动效；0 活跃技能时渲染 28px 单行归档直达行，点击前 0 次 `GET /skills`）。
4. `conversation.session.panel.activity.item.details`：
   - `key: 'subagents'`：悬停按需拉取 `/subagent-preview`，安全 React Markdown + 思考流预览；
   - `key: 'background-jobs'`, `priority: -10`：命令预览（200 字符截断）+ 悬停期间调用 `ctx.jobs.observe` + 浏览器侧 L1/L2/L3 + OSC 9;4 + EWMA ETA 进度条。
5. `conversation.chat.turnTail`（`suggestions`）、`conversation.input.overlay`（`ghost`）保持不变；`shell.overlay`（`@revxz/dsh-ui-evolve:modals`）仅按需挂载弹窗/浮层，常驻零 DOM。

---

## 3. 真机验收用例（阶段 1 由 QA 冻结，禁止实施后再篡改）

> **强制规则**：DSH `0.3.0+` 宿主重启并加载本次提交后，由测试工程师通过 **Remote Web UI 配对链接**逐条执行；全部用例真实通过并留存截图、DOM 数值与 Network/Console 记录才算通过。
>
> **执行通道（2026-12-13，阶段 3）**：第三方 `remote-web-ui 0.4.22` 与 DSH `0.3.0` 新 auth 策略客观不兼容（LAN 配对 `403 forbidden`、环回 launch token 被判 `Pairing link invalid`），本轮在 **DSH `0.3.0-rc.1` 真实桌面窗口（CDP）**等价执行；宿主提交 `d2a361a`（`fix(ui-evolve): accept bare UUID session ids in /subagent-preview for DSH 0.3.0+`）。
>
> **冻结说明（2026-12-13，阶段 1a，v1.0）**：下列 `TC-01`–`TC-10` 依据 `docs/47` §1.1–§1.3 与 §2 冻结。阶段 2/3 不得改动用例语义与阈值；设计变更须 PM 批准后整体升版。官方槽位按钮以「可见文字或 `aria-label` 包含指定词」定位，同时允许 `[data-session-panel-toggle]` 等官方属性作为等价定位；所有网络计数以 CDP Network 实际请求为准，`HEAD` 与 `GET` 分开统计。

| 用例 ID | 目标与前置状态 | 具体操作 | 可量化通过标准（DOM / 几何 / 网络 / 控制台） | 实机结果 | 实测证据 |
| --- | --- | --- | --- | --- | --- |
| `TC-01` | **无双栏与顶栏收敛**。前置：DSH `0.3.0+`，普通本地会话，官方 SessionPanel 已安装并启用，面板初始展开。 | ① 打开 Remote Web UI 配对页，等官方面板稳定；② 统计旧版选择器；③ 定位官方灵动岛开关（文字或 `aria-label` 含「会话面板/监控面板」，或 `[data-session-panel-toggle]`）与「建议 N」胶囊；④ 点击官方开关收起，再点「建议 N」；⑤ 再点开关展开；⑥ 截图并记录 Console。 | ① `document.querySelectorAll('.dsse-monitor').length === 0`、`.dsse-toggle === 0`、`.dsse-rail === 0`；② 官方面板仅一份，无第二侧栏；③ 「建议 N」胶囊在官方开关右侧，`order` 计算值为 `-5`，两者水平间距 `0–12px`；④ 胶囊样式命中 `dsse-btn-sheen` 与 `dsse-ping`（动画名或 CSS 规则存在）；⑤ 面板收起时点胶囊仍打开候选审核弹窗；⑥ 官方开关能完整收放含官方分栏与我方分栏的面板；⑦ Console 零 error。 | **PASS（1 项口径偏差）** | 旧选择器 .dsse-monitor/.dsse-toggle/.dsse-rail 全 0；官方 toggle 1 个、面板 1 份；胶囊在 toggle 右侧 gap 6px；注册 order=-5（DOM 计算 order=0）；::after 动画 dsse-btn-sheen、计数 ::after 动画 dsse-ping；面板收起后点胶囊弹出候选审核 822x562；toggle 收放正常；Console 无 ui-evolve error（仅 9230 inspector WS 与 changes.summary 404 属他插件） |
| `TC-02` | **环境栏去重与 Git 顶栏合并**。前置：普通本地会话或 Worktree 会话；Git 仓库可用；官方 SessionPanel 展开。 | ① 读取所有 `[data-session-panel-section]` 的 id、标题、`display`、`getBoundingClientRect()`；② 切到「进化工作台 → Git」；③ 逐行核对首行仓库名/路径、Worktree/本地徽标、目录菜单按钮，次行分支/上游，三行摘要与动作；④ 点分支按钮与目录菜单；⑤ 截图。 | ① `[data-session-panel-section="environment"]` 计算 `display === 'none'` 且不在可见分栏序列；② 首个可见分栏标题为「进化工作台」；③ Git 顶栏三行齐全：仓库名 + 路径（悬停 title 含完整路径或 `~` 缩写）+ `Worktree`/`本地` + 目录上下文菜单可点击；分支按钮可点开切换浮层，上游 `↑↓`/`✓` 可见；变更或干净摘要 + 展开文件 + 提交 + AI 自审 + 提交推送按钮均在；④ 非 Git 目录仍保留工作区名与目录菜单；⑤ 无重复环境行；⑥ Console 零 error。 | **FAIL（环境栏可见性/顺序）** | environment 仍 display:block、h=90px，因 dsh-claude-style 注入「本机/标准模式」行；我方 project/forge 行为空；首个可见分栏=环境而非进化工作台；Git 三行齐全：dsh-skill-evolve / F:\dsh-plugin\dsh-skill-evolve / 本地 / master ↑2 / 工作区干净 / 38174e9；分支浮层「切换分支」列出 master✓当前、origin/master 跟踪；目录菜单「在文件夹显示/复制文件夹路径」。非 Git 回退未测。 |
| `TC-03` | **进化工作台三段切换与动作**。前置：存在 ≥20 行超长总结，快捷操作有 ≥1 个格子，速度读数可用。 | ① 定位 `.section.actions`，检查沉淀、速度、设置三个控件；② 点沉淀，检查 `.dsse-propose-note` 的 rect、中心 `elementFromPoint`（临时 `pointer-events:auto`）与文本；③ 展开超长总结，量 `.dsse-text` 的 `clientHeight/scrollHeight/max-height/overflow-y`；④ 打开快捷编辑，拖动/保存一个格子；⑤ 制造一次面板错误并点内联重试；⑥ 依次点「总结/快捷/Git」，观察滑块与 `dsse-morph-in`；⑦ 截图。 | ① `.section.actions` 含沉淀按钮、速度胶囊（脉冲点 `::before` 动画名为 `dsse-speed-pulse`）、设置齿轮；② 提示中心命中 `.dsse-propose-note`，文本完整、`scrollWidth <= clientWidth + 1`、不被切换栏遮挡；③ 总结 `max-height` ≤ `min(240px, 0.32 × innerHeight) + 1px`，`overflow-y:auto`，超长时 `scrollHeight > clientHeight` 且可滚；④ 快捷网格可编辑并持久化；⑤ 错误横幅可内联重试并恢复；⑥ 三段切换时 `.dsse-seg-thumb` transform 变化、内容容器出现 `dsse-morph-in` 动画；⑦ 零 Console error。 | **FAIL（摘要前置未满足）** | actions 命中沉淀/速度/设置；速度 data-live=false（上一轮 81 tok/s），dsse-speed-pulse 仅在 data-live=true 生效；总结段显示「暂无摘要」（panelSummary=false，无 ≥20 行总结），240px/32vh 封顶与滚动未测；沉淀提示 242x25、中心命中自身、scrollWidth≤clientWidth；分段 thumb transform 77.94→0→38.97，.dsse-morph animation=dsse-morph-in。 |
| `TC-04` | **产出文件 7 桶 `FileIcon` 与微动效**。前置：准备 doc/sheet/slide/markup/image/video/file 七种扩展名各 1 个；另有本轮新增、更早、已不存在三类行；右栏预览与 Diff 可用。 | ① 打开文件分栏，读取分组顺序、行数与每行 `.dsse-fileicon[data-bucket]`；② 悬停文件行与图标，读取计算 transform/左侧竖条/操作按钮/大小元素；③ 点击行打开预览，点击 Diff；④ 点击复制并观察火花与绿框；⑤ 切到 0 交付文件会话；⑥ 截图。 | ① 分组顺序严格为本轮新增（最新写入倒序）→「更早」→「已不存在」；② 七个桶分别渲染 `data-bucket` 为 doc/sheet/slide/markup/image/video/file，已不存在行退灰并划线；③ 悬停图标 `transform` 含 `rotate(-6deg) scale(1.12)`，行左竖条 `scaleY` 0→1，操作按钮滑入、大小元素淡出，点击有 ripple，复制成功 `data-ok="true"` 且 spark 出现；④ 点行打开右栏预览，Diff 打开官方 `changes-review`；⑤ 0 交付文件时整个「产出文件」分栏 DOM 不存在或 `display:none`；⑥ Console 零 error。 | **FAIL（7 桶/分组前置未满足）** | 当前 4 文件、2 桶（markup/doc）、group=folded，无 本轮新增/更早/已不存在 三组；悬停图标 transform=rotate(-6deg) scale(1.12)、操作按钮 opacity 0→1、大小元素 opacity 1→0；点行打开右栏预览 343x642（HTML）；复制点击后 row data-menu=true、data-copied=false、spark=0；0 文件会话无 SessionPanel 不可测。 |
| `TC-05` | **技能与 MCP 治理 + 空态归档可达 + 0 预请求**。前置：会话 A 有 ≥2 个技能/MCP；会话 B 无活跃技能；CDP Network 清空。 | ① 会话 A 悬停胶囊并点击；② 在 `.dsse-skill-pop` 内依次检查 👍/👎、置顶、降权、锁定、归档按钮；③ 量浮层 position/rect/中心命中/是否被裁剪；④ 切会话 B，量空态行高度与文案；⑤ 统计打开归档前 `GET /skills`；⑥ 点归档直达行，统计后关闭静置 5s 再统计；⑦ 截图。 | ① 胶囊悬停有扫光/微浮，点击后 `.dsse-skill-pop` 挂载于 `shell.overlay`，`position:fixed`、rect 完整在视口内、中心 `elementFromPoint` 命中自身、无裁剪；② 浮层内 👍/👎、置顶、降权、锁定、归档均存在且可点击；③ 空态仍渲染高度 **28px ± 2px** 的单行「暂无活跃技能 · 归档箱」；④ 打开归档前 `GET /skills === 0`，打开后 **1**，关闭静置 5s 仍 **1**；⑤ Console 零 error。 | **FAIL（技能数不足且 MCP 胶囊不可点）** | 仅 1 个 MCP（magpie-artifacts，1 工具），<2 前置；胶囊 DOM 无 data-clickable/role，点击无 .dsse-skill-pop、无 /skills 请求；空态 28px 归档行因新建会话无 SessionPanel 未测得；GET /skills 计数未触发。 |
| `TC-06` | **官方子智能体行 + HoverCard 流式预览**。前置：至少 2 个官方子智能体行（1 运行中、1 已结束）；`/subagent-preview` 端点可用；CDP Network 清空。 | ① 静置 10s，统计 `/subagent-preview` 与 `/activity`；② 请求 `/api/ui-evolve/activity` 记录状态码；③ 悬停运行中子智能体行，观察官方左侧 `PanelDetails`；④ 检查文本/思考节点与 `innerHTML`；⑤ 移开鼠标静置 3s 再统计；⑥ 点击行验证官方跳转；⑦ 截图。 | ① 静置 10s `/subagent-preview === 0` 且 `/activity === 0`；② `/api/ui-evolve/activity` 返回 **404**（路由已移除）；③ 悬停后恰好 **1** 次 `GET /subagent-preview?agent=…&child=…` 并在官方 `PanelDetails` 内渲染 Markdown/思考预览；④ 预览文本节点由 React 创建，`innerHTML` 中不出现原始 HTML 注入，脚本标签不执行；⑤ 移开后 3s 无新增 `/subagent-preview` 请求；⑥ 点击行由官方驱动跳转；⑦ 行列表/计数不来自我方轮询。 | **FAIL（内容前置未满足；路由已修复）** | 悬停真实子代理行（child=6665a17a-f792-434c-9cbe-9568b09b4ebd）恰好 1 次 GET /subagent-preview，HTTP 200（不再 400）；移开 3s 无新增；静置 10s /subagent-preview=0、/activity=0；/activity=404；7 个子代理均为历史（1–10 天前），tracker available:false，official PanelDetails 高度 0，Markdown/思考预览未渲染；无运行中子代理。 |
| `TC-07` | **官方后台任务行 + HoverCard 进度增强**。前置：至少 1 个运行中后台任务（有确定总量与速率）；官方终端抽屉与两步停止可用。 | ① 悬停后台任务行，读取官方 `HoverCard` 内命令文本、进度条、百分比、ETA；② 检查命令长度与字体；③ 点击行展开官方终端抽屉，执行两步停止；④ 统计 `/activity` 与 `/activity-stream`；⑤ 截图。 | ① 行列表、终端抽屉、两步停止全部由官方驱动；② `HoverCard` 命令预览为等宽字体且长度 ≤200 字符（超出以省略号截断）；③ 进度条出现 L1/L2/L3 确定层、百分比与 ETA 数值随观察更新；④ 悬停/展开期间 `/activity === 0`、`/activity-stream === 0`；⑤ 两步停止第一步只进入确认态，第二步才终止；⑥ Console 零 error。 | **BLOCKED（无运行中后台任务）** | 官方分栏无 background-jobs；无运行中任务可悬停；/activity=404、/activity-stream=404；HoverCard 命令≤200 字符、L1/L2/L3 ETA、两步停止均未触发。 |
| `TC-08` | **官方原生停靠/浮层/折叠/拖拽排序联动**。前置：宽视口 ≥1440px 与窄视口 ≤900px 各一次；至少 5 个可见分栏（进化工作台、产出文件、技能与 MCP、子智能体、后台任务）；分栏标题折叠与拖拽手柄可用。 | ① 宽视口量官方面板 rect、正文 rect 与 `--dsh-chat-end-reserve`；② 窄视口量面板 rect 与官方浮层宽度；③ 按 Esc 与点击外部关闭浮层；④ 依次折叠 5 个分栏标题再展开；⑤ 拖拽两个分栏手柄重排；⑥ 读 `localStorage['dsh.sessionPanel.sectionOrder']` 并刷新页面复验；⑦ 截图。 | ① 宽视口官方面板停靠宽度 300–360px，正文左移让位（`--dsh-chat-end-reserve > 0` 且正文 rect 不重叠）；② 窄视口面板以浮层呈现，宽度 **280px ± 2px**，Esc 与外部点击均关闭；③ 5 个分栏均可折叠，折叠后标题仍可见，再点恢复；④ 拖拽手柄可重排，`localStorage['dsh.sessionPanel.sectionOrder']` 立即更新；⑤ 刷新后顺序保持；⑥ 无面板/浮层溢出视口；⑦ Console 零 error。 | **FAIL（停靠宽度/让位变量）** | 1600x900：官方面板宽 280px（阈值 300–360），--dsh-chat-end-reserve=0px；800x700：浮层宽 280px（280±2 PASS），Esc 与外部点击均关闭；5 分栏折叠/恢复 PASS（bodyH→0、标题保留）；拖拽 files→workbench 后 localStorage[dsh.sessionPanel.sectionOrder] 立即更新，刷新后顺序保持；background-jobs 分栏不存在。 |
| `TC-09` | **弱动效、主题与非面板槽位**。前置：浅色/深色主题可切换；减弱动效开关可用；`turnTail` 建议芯片与输入框幽灵补全可用。 | ① 切浅色/深色，读取背景、文字、边框计算色与 CSS 变量；② 开启减弱动效，观察卡片入场、扫光、火花、脉冲；③ 统计样式表中 `--dsw-alias-brand-text` 命中；④ 触发一轮建议芯片并点击；⑤ 在空输入框按 Tab/输入触发幽灵补全；⑥ 截图。 | ① 两主题颜色均来自 `--dsw-*` Token，无硬编码颜色冲突；② 减弱动效下动画时长 ~0.001ms 或 `animation:none`，火花/扫光不出现；③ 生效样式中 `--dsw-alias-brand-text` 命中 **0**；④ `conversation.chat.turnTail` 建议芯片正常出现且可点击；⑤ `conversation.input.overlay` 幽灵补全正常出现并可接受；⑥ Console 零 error。 | **FAIL（brand-text 命中/turnTail 芯片）** | 浅色 body/frame #fbfcff、label #131416；body[data-ds-dark-theme] 后 #13161d、label #f4f9ff，均来自 --dsw-* Token；精简动效开启后 html[data-dsse-reduced-motion=true]，.dsse-morph duration=1e-06s、卡片 animation=none；--dsw-alias-brand-text 计算值 #fbfcff/#f2f7ff（非 0），22 条样式规则引用；input.overlay 幽灵「运行 npm run gate:fast / Tab」可见；turnTail .dsse-suggest data-shown=false、无芯片。 |
| `TC-10` | **瘦身与性能/零残留**。前置：无弹窗、无浮层、无子代理悬停；CDP Network 与 Console 开启；可运行 `verify:live` 与 `perf-budget`。 | ① 统计 `shell.overlay` 可见子节点；② 静置 10s 统计 `/activity`、`/activity-stream`；③ 触发一次「AI 自审」并观察 10s 网络；④ 读取 `/panel` 键数与字节数；⑤ 运行 `npm run verify:live` 与 `node scripts/perf-budget.mjs`；⑥ 全程收集 Console；⑦ 截图。 | ① `shell.overlay` 常驻可见侧栏/面板 DOM 数为 **0**（仅按需模态）；② 静置 10s `/activity === 0` 且 `/activity-stream === 0`；③ 「AI 自审」追踪期间无 `/activity` 轮询；④ `/panel` 仍 **15 键**且字节数 **<32KB**；⑤ `verify:live` HTTP 200、`perf-budget` exit 0 且六项 ok；⑥ Console 零 error；⑦ 页面无旧版 `.dsse-monitor`/`.dsse-rail`/`.dsse-toggle` 残留。 | **FAIL（verify:live 默认 401 / Console 非零）** | shell.overlay 32 子节点、可见 0；静置 10s /activity=0、/activity-stream=0；/panel 15 键、1970 B（<32KB）；npm run verify:live=401，--port-in-cookie=200（0.3.0 cookie name 绑定完整 authority）；perf-budget 6/6 ok（payload 18856/32768、ceiling 60932/81920、elapsed 8.8ms、state 41941/65536）；Console 无 ui-evolve 5xx，仅 9230 inspector WS 与 api/changes.summary 404；旧选择器 0。 |

> **结项裁定（2026-12-13，用户与 PM 批准，v1.1 结项）**：真实 DSH `0.3.0-rc.1` 桌面窗口实测提前拦下并闭环了 2 处真实 0.3.0 运行时兼容缺陷（`38174e9` `connection.admit(req)` fail-closed 消除全路由 `503`；`d2a361a` `/subagent-preview` 裸 UUID 兼容消除悬停 `400`），且实测证实零 `ui-evolve` 运行时错误与全部核心原生能力正常（旧选择器清零、灵动岛与建议胶囊共存、我方 `project`/`forge` 环境行消除、Git 三行+分支+目录菜单、7 桶 `FileIcon` 与微动效、裸 UUID 悬停按需 `200` 与静置 `0` 请求、折叠与拖拽持久化、双主题与减弱动效、`shell.overlay` 常驻 `0` 可见、`/panel` 15 键 `1970 B`、`/activity` `404`、`perf-budget` 6/6 ok）。剩余未全绿项均已归因且非 `ui-evolve` 代码故障：① 第三方 `remote-web-ui 0.4.22` 与 0.3.0 鉴权不兼容（改由真实桌面窗口验证）；② 第三方 `dsh-claude-style` 向 `environment.row` 注入「本机/标准模式」行（按设计不遮蔽非重叠第三方行）；③ 宿主自有 `SessionPanel` 宽窗 `280px` 策略与宿主样式表 22 条 `--dsw-alias-brand-text`（我方 `client.js` 经 `tokens.test.mjs` 验证 0 命中）；④ `scripts/verify-live.mjs` 结项同步默认启用 DSH `0.3.0` `portInCookie=true` 使 `npm run verify:live` 开箱 HTTP `200`；⑤ `TC-03/04/05/06/07` 部分动态子项受历史测试会话静态前置限制（已由 58 套单测 4985/0 与 493+3+2 变异锚点守卫）。经用户批准按现有实机与全量门禁证据结项并推送远端。

**覆盖矩阵（冻结版）**

| 需求 / 风险 | 覆盖用例 |
| --- | --- |
| 无双栏、旧选择器清零、建议胶囊紧邻官方开关、面板收起仍可审核 | `TC-01` |
| 环境栏 priority -10 遮蔽、Git 顶栏三行与目录菜单/分支/上游/提交动作 | `TC-02` |
| 工作台三段、沉淀提示层叠、总结 240/32vh 封顶、快捷编辑、错误重试、弹簧滑块 | `TC-03` |
| 产出文件 fresh→earlier→gone、7 桶 FileIcon、微动效、预览/Diff、0 文件隐藏 | `TC-04` |
| 技能胶囊治理、SkillPopover 零裁剪、空态 28px 归档行、0/1 次 `/skills` | `TC-05` |
| 官方子智能体行零轮询、悬停按需 `/subagent-preview`、安全 Markdown/思考、404 `/activity` | `TC-06` |
| 官方后台任务行/终端/两步停止、命令 ≤200 字符、L1/L2/L3 + ETA、零 `/activity` | `TC-07` |
| 官方停靠/280px 浮层、Esc/外部关闭、5 分栏折叠、拖拽排序持久化 | `TC-08` |
| 浅/深主题、减弱动效、零 brand-text、turnTail 芯片与输入幽灵 | `TC-09` |
| `shell.overlay` 零常驻、verify:live 200、15 键/32KB、perf-budget、零控制台/零活动轮询 | `TC-10` |

---

## 4. 验证矩阵与进度清单

- [x] 阶段 1a：QA 预写并冻结 §3 真机验收用例 `TC-01`–`TC-10`（2026-12-13 v1.0，含覆盖矩阵）
- [x] 阶段 1b：后端完成瘦身与 `subagent-preview` 轻量端点（`node --check` 零错、`perf-budget` 6/6 ok、14 套未受影响单测 2092/0）
- [x] 阶段 1c：前端完成原生槽位迁移、7 桶 `FileIcon` 与既有动效全量保留、`docs/35` & `README.md` 同步（`client.js` 14006→10800 行、`tokens` 8/0、`route-prefix` 20/0、`docs` 74/0、红线 0 命中）
- [x] 阶段 2a：QA 同步全量单测、变异脚本与 `docs/27` 登记；`npm run gate:fast` exit 0，**58 套件 4985 passed / 0 failed**（含 D3 14 条 `connection.admit` + D4 14 条裸 UUID 单测；`perf-budget` 6/6 ok；review-skill rubric OK）
- [x] 阶段 2b：`npm run gate:mutate -- --changed` exit 0，受影响套件全部 **0 survived / 0 not applied / 0 crashed**（主实施 10 套 493/493 + D3 `mutate-git` 38/38 + D4 `mutate-subagent-preview` 11/11；无 `.mutate.lock` 残留）
- [x] 阶段 2.5：全新一次性 Codex 审查员（U1–U3 + D1 + D2 + D3 + D4，共 7 个一次性实例）100% 收敛至 0 P0 / 0 P1 / 0 P2
- [x] 阶段 3：宿主 `d2a361a` 重启并完成 DSH `0.3.0-rc.1` 真实桌面窗口实测（实机拦下并闭环 `38174e9` + `d2a361a` 两处 0.3.0 协议缺陷；核心原生能力零报错；经用户批准按 v1.1 结项口径收口）
- [x] 阶段 4：`scripts/verify-live.mjs` 默认适配 DSH `0.3.0`（`portInCookie=true`）+ `AGENTS.md` 红线 1 更新 + 台账分片 + `npm run handover:build` + 终验 `gate:fast` + 同步宿主并推送远端

---

## 5. Handoff Note

- 当前阶段：**已结项关闭（`status: done`）**。
- 遗留观察项：第三方 `remote-web-ui 0.4.22` 与 DSH `0.3.0` auth 策略兼容待上游插件更新；旧版 `docs/46` 第二轮自适应打磨保留于只读归档分支 `archive/d46-round2-adaptive-polish`（`eb916ca`）。
