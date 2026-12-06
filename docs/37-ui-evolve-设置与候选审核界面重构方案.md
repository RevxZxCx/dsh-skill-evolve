# 37 · `ui-evolve` 设置与候选审核界面重构方案

> **状态**：**已实施**（2026-12-06，按本方案完成代码、测试、变异与独立审查；真机验收项见 §5）  
> **配套离线可交互原型**：[`prototypes/37-ui-evolve-settings.html`](./prototypes/37-ui-evolve-settings.html)、[`prototypes/37-ui-evolve-candidate-review.html`](./prototypes/37-ui-evolve-candidate-review.html)  
> **适用手册**：[`docs/27-开发与集成手册.md`](./27-开发与集成手册.md) §2 / §7、[`docs/28-性能审查手册.md`](./28-性能审查手册.md)、[`docs/35-ui-evolve-UI设计与扩展规范手册.md`](./35-ui-evolve-UI设计与扩展规范手册.md)

---

## 0 · Q1–Q4 前置核对（`docs/27` §7）

- **Q1 · 它属于哪个包**：全部属于 `packages/ui-evolve`（`lib/client.js`、`lib/api.js`、`lib/index.js`、`lib/quick-actions-tool.js`，以及按 D1/D2 决策扩展的 `lib/panel-prefs.js` / `lib/config.js`）。**严禁触碰** `packages/core`、`packages/mcp-evolve` 与 `packages/ui-evolve/lib/gutter.js`（只消费其导出的 `MONITOR_WIDTH_TIERS` 与 `snapMonitorWidth`）。对 `packages/skill-evolve` 的唯一例外见 D4：`listCandidates` 投影补一个只读 `createdAt`，否则相对时间在真实数据上永远为空。
- **Q2 · 有没有先例可以照搬**：
  1. **本仓既有 UI/UX 规范**：延续 [`docs/34`](./34-ui-evolve-紧凑交互与动效重构方案.md) 确立的三套 UI 设计 Skill 准则——`emil-design-eng`（≤ 300ms 铁律、非对称出入场、`scale(0.96)` 起步、原点感知 Popover、禁装饰性过载）、`ui-ux-pro-max`（极简微文案、44 px 单行扫视、克制中性用色、空间稳定原地确认）与 `frontend-design`（去框留白、单页一处视觉记忆点）；
  2. **业界桌面设置与审阅台**：参考 Linear / Raycast / Cursor 的左导航双栏分组（桌面双栏 + 窄屏折叠顶栏）、即时保存微回执、可搜索按厂商分组模型 Combobox，以及 Triage 队列（过滤分段器 + `/` 搜索 + `↑↓` 键盘连续审阅 + 收件箱归零态）；
  3. **本仓交互原型**：[`prototypes/30-quick-actions.html`](./prototypes/30-quick-actions.html) 的 2.5 s 原地二次确认模式与 [`prototypes/34-ui-evolve-compact-ux.html`](./prototypes/34-ui-evolve-compact-ux.html) 的三条标准缓动曲线及 `--dsw-*` 双主题映射。
- **Q3 · 它会不会让「每个事件」多走一次**：
  - **零新增每事件/每轮调用**：设置弹窗与候选审核弹窗全部由用户主动点击触发；
  - 打开设置弹窗时复用现有的 `GET /api/ui-evolve/config` + `GET /api/ui-evolve/models`（纯内存读取）；打开候选审核时复用 `GET /api/ui-evolve/candidates`；
  - 若纳入 D1 `showSpeedBadge = false`，关闭顶栏速度胶囊后不挂载 `SpeedBadge` 实例，直接将 `/api/ui-evolve/speed` 的远程隧道轮询流量降至 **0 B/s**。
- **Q4 · 怎么知道它成了**：
  1. **修复 `topCard` 读链路断层**：`readConfig()` 返回 `topCard` 与 `agentShortcuts`；当前停留在「快捷操作」时首次打开设置弹窗，卡片正确高亮「快捷操作」且「每轮自动总结」呈锁定态并附带「切回总结」单行动作（由 `api.test.mjs` 与 `client.test.mjs` 先红后绿验证）；
  2. **配置覆盖完整且零噪音**：设置弹窗覆盖 `ui-evolve` 全部可调项（`topCard`、`monitorWidth`、`panelSummary`、`panelSuggestions`、`suggestionCount`、`summaryProvider`/`summaryModel`、`agentShortcuts` 及 D1 确认项），桌面尺寸收敛为 `560 × 440 px` 一屏免多余滚动，窄屏 `< 520 px` 自动折叠为顶部 3 段导航，全弹窗仅保留 ≤ 2 处必要短注；
  3. **候选审核 Triage 流畅闭环**：支持 `全部 / 待批 / 失效` 过滤、`/` 搜索、`↑↓` 连续切换、`规程 | 证据` 双视图切换、零 `innerHTML` 安全 DOM 轻量 Markdown 渲染、原地 2.5 s 二次确认（按钮坐标不变）与 190 ms 列表平滑折叠退场；
  4. **Token / 动效 / 门禁全绿**：`test/tokens.test.mjs` 100% 通过（所有 `--dsw-*` 带兜底色）、所有 CSS 动效 ≤ 240 ms 且支持 `prefers-reduced-motion`；`npm run gate:fast` 全绿、`scripts/perf-budget.mjs` 退出码 `0`、`npm run gate:mutate -- --changed` 逃逸数 `0`、独立一次性审查子代理收敛 `0 P0/P1/P2`。

---

## 1 · 问题与代码根因定位

### 1.1 设置弹窗现状与缺陷（[`client.js:5306-5416`](../packages/ui-evolve/lib/client.js#L5306-L5416)、[`api.js:1696-1823`](../packages/ui-evolve/lib/api.js#L1696-L1823)）

1. **配置暴露严重残缺（9 键仅露出 3 项）**：
   - [`packages/ui-evolve/lib/config.js`](../packages/ui-evolve/lib/config.js) 定义了 9 个配置键，但当前弹窗仅绘制了 `topCard`、`panelSummary`、`summaryProvider/summaryModel` 3 行。
   - **第二个花钱路径 `panelSuggestions`** 及其 `suggestionCount`（2/3）、`monitorWidth`（220 / 300 / 460）、`agentShortcuts` 全部缺席，用户在面板内既无法关闭下一步建议的模型调用，也无法用点击切换三档列宽或调整 AI 建议带。
2. **`topCard` 读链路断层（现有真 Bug）**：
   - [`readConfig(deps)`](../packages/ui-evolve/lib/api.js#L1696-L1717) 返回对象漏掉了 `topCard` 和 `agentShortcuts`；`writeConfig(deps, body)` 同样漏掉了 `agentShortcuts`。
   - 同时 [`client.js:4911-4927`](../packages/ui-evolve/lib/client.js#L4911-L4927) 仅在组件初次挂载时请求过一次 `/config` 与 `/models`。当用户在面板顶栏切换过 `topCard` 或拖拽调整过列宽后，重新打开设置弹窗时不会刷新 `/config`，弹窗内控件仍停留在旧值或 `undefined`。
3. **样式缺失与底部说明失真**：
   - [`client.js:5410,5413`](../packages/ui-evolve/lib/client.js#L5410-L5413) 使用的 `.dsse-settings-note` 与 `.dsse-settings-foot` 在整份 CSS 中完全没有定义，导致底部「完成」按钮裸贴左下角。
   - 底部文案统一写「此处修改立即生效，重启宿主后恢复」，与 `topCard` 已通过 [`panel-prefs.js`](../packages/ui-evolve/lib/panel-prefs.js) 跨重启持久化的实际行为矛盾。
4. **模型选择器无搜索无分组**：原生 `<select>` 在接入多厂商模型列表后无法按厂商分组或关键字过滤，也无法自然贴合宿主深浅双主题样式。

### 1.2 候选审核弹窗现状与缺陷（[`client.js:3992-4290`](../packages/ui-evolve/lib/client.js#L3992-L4290)、[`api.js:1375-1464`](../packages/ui-evolve/lib/api.js#L1375-L1464)）

1. **信息噪音与重复文案过重**：
   - 弹窗固定副标题与每条右侧底部的「证据已在提案时通过校验」、标题下的「证据已验证」徽标反复表达同一件事；左栏每条候选均挂灰色状态胶囊，大队列下视觉冗余明显，且缺乏 `全部 / 待批 / 失效` 快速过滤。
2. **Markdown 规程纯文本硬堆**：
   - `row.body`（上限 4000 字符）本质是 Markdown 技能规程，现行直接放入 `<p className="dsse-field-copy">` 仅做 `pre-wrap`，标题、编号步骤与命令代码块混成一团，无法一键复制命令行。
3. **二次确认导致按钮跳位且危险语义混乱**：
   - 点击「忽略」后，[`detailBody`](../packages/ui-evolve/lib/client.js#L4242-L4250) 会把整栏替换成 `[取消] [确认忽略]`，且「确认忽略」使用蓝色主按钮 `.dsse-btn-primary`，破坏空间稳定性与危险操作直觉。
   - 缺少键盘流（`↑↓` 切项、`/` 聚焦搜索）以及移除/写入后的平滑退场过渡。
4. **轻量元信息缺口**：`candidates.json` 原生带有 `createdAt`，但 [`readCandidates()`](../packages/ui-evolve/lib/api.js#L1390-L1406) 映射载荷时未透出；`confirm` 模式下已批准但尚未定稿的 `staged` 状态目前仅存于客户端局部 state，关闭弹窗重开后即恢复为未批准外观。

---

## 2 · 真实数据与 UI 设计 Skill 基线

### 2.1 仓库基线（2026-12-06 提交 `922503b` 本机实测）

- `npm run gate:fast`：**5421 passed, 0 failed**；
- `scripts/perf-budget.mjs`：退出码 **0**，`stat-per-reported-row` 1×（61 rows）、`payload-real-session` 18,076 B（上限 32,768 B）、`payload-ceiling-session` 60,930 B（上限 81,920 B）、`elapsed-real-session` 4.2 ms（上限 200 ms）、`state-file-bytes` 41,941 B（上限 65,536 B）。

### 2.2 三套 UI 设计 Skill 的核心约束映射

本方案按 [`docs/34`](./34-ui-evolve-紧凑交互与动效重构方案.md#L14-L17) 沿用的三套工程化 UI Skill 执行「去噪减法」设计：

| 设计 Skill | 核心约束 | 在本方案中的具体落地 |
| :--- | :--- | :--- |
| **`frontend-design`** | Substance Over Decoration · One Memorable Thing | 去掉弹窗装饰图标盒、去掉多色药丸标签、去掉嵌套外框卡片；全画布中性灰黑/白层级，品牌色仅落在激活控件。设置弹窗唯一视觉记忆点：**顶部主卡微型线框选项卡**；审核弹窗唯一视觉记忆点：**「规程 \| 证据」双视图文档画布**。 |
| **`ui-ux-pro-max`** | 极简微文案 · 单行扫视 · 空间稳定 | 自解释开关收紧为 `44 px` 单行（左标题 + 右控件），删除长句小字；全设置窗仅 2 处确实存在隐藏语义的控件保留 ≤ 12 字极短注；审核忽略采用 **2.5 s 原地二次确认**（按钮不换位，确认态染危险红）。 |
| **`emil-design-eng`** | 300 ms 铁律 · 原点感知 · 零装饰过载 | 砍掉点击水波纹、烟花粒子与聚光灯对配置表单的干扰；所有动效收紧至 `140–220 ms`（`cubic-bezier(0.23,1,0.32,1)` 与克制微弹簧 `cubic-bezier(0.34,1.4,0.64,1)`）；禁 `scale(0)`，弹窗从 `0.96` 起步；模型 Popover `transform-origin: top right` 原点展开；依赖子项用 `grid-template-rows` 零过冲折叠。 |

---

## 3 · 选项与代价 & 开发前待确认决策（D1–D4）

### 3.1 方案对比

| 方案 | 覆盖率与准确性 | 视觉噪音与认知负担 | 交互效率与动效质感 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| **选项 A：不做** | 9 键缺 6，`topCard` 初次打开错乱，缺过滤与 Markdown 排版 | 高（重复提示语 + 缺失 footer 样式） | 低（原生 select、无键盘流、按钮跳位） | 否决 |
| **选项 B：仅修 `readConfig` 并在单列里加行** | 修通读写但表单拉长至 9 行需要滚动 | 差（所有开关与子参数混排） | 一般（缺分段联动与审阅分工） | 否决 |
| **选项 C（本方案）：双栏极简去噪重构** | 全量覆盖 `ui-evolve` 面板设置 + 完整候选 Triage | **极佳**（去小字去彩色标签，单屏免滚） | **极佳**（即时联调、原点 Popover、键盘流、平滑折叠） | **选定** |

### 3.2 待用户确认的范围决策（已附推荐默认值）

若开始开发前未做额外变更，开发 Agent 默认按表中**「推荐默认」**直接施工：

| 编号 | 决策项 | 推荐默认 | 备选方案 | 影响范围 |
| :--- | :--- | :--- | :--- | :--- |
| **D1** | **设置新增 UI 偏好** | 全部纳入 3 项：`showSpeedBadge`（默认 `true`，关闭后停挂 `SpeedBadge` 实现 `/speed` 零流量）、`suggestSurface`（`both \| chips \| ghost`，默认 `both`）、`reducedMotion`（默认 `false`） | 仅做其中 1–2 项，其余延后 | `config.js` / `panel-prefs.js` / `api.js` / `client.js` |
| **D2** | **持久化契约边界** | **方案 A（守契约）**：`panel-prefs.json` 只存无宿主配置行的纯 UI 偏好（`topCard` + D1 三项，升 `PANEL_PREFS_VERSION = 2` 或保持同结构扩展 `PREFERRED_KEYS`），其余宿主既有键保持进程内覆盖，底部一行轻注「部分设置重启后恢复」 | **方案 B**：把 `monitorWidth` 等高频项一并写入 `panel-prefs.json`（需另落 ADR 修订 [`panel-prefs.js`](../packages/ui-evolve/lib/panel-prefs.js) 防 split-brain 说明） | `panel-prefs.js` / `index.js` / README |
| **D3** | **`agentShortcuts` 暴露方式** | 在第 3 页「快捷操作」提供热切开关 + 11 字短注「写入会话建议带 · 工具注册需重启」 | 仅只读展示状态并引导去宿主插件设置修改 | `api.js` / `client.js` |
| **D4** | **候选审核后端轻补** | `ui-evolve` 的 `readCandidates` 透出已有 `createdAt`，并在 `skill-evolve` 的 `listCandidates` 投影补上这一个只读字段（否则真实队列里该字段被投影丢掉、相对时间永远为空）；仍不跨包持久化 `staged` | 跨包让 `skill-evolve` 把已确认待定稿态落入候选字段，重开弹窗自动续接「等待定稿」 | `api.js` + `skill-evolve/lib/index.js` 一行只读投影；`staged` 持久化仍是备选 |

---

## 4 · 详细实施设计（开发 Agent 施工蓝图）

### 4.1 `packages/ui-evolve/lib/api.js`

1. **`readConfig(deps)`**（[`api.js:1696-1717`](../packages/ui-evolve/lib/api.js#L1696-L1717)）：
   - 补齐 `topCard: config.topCard === 'quick' ? 'quick' : 'recap'`；
   - 补齐 `agentShortcuts: config.agentShortcuts !== false`；
   - 按 D1 补齐：`showSpeedBadge: config.showSpeedBadge !== false`、`suggestSurface: normalizeSuggestSurface(config.suggestSurface)`（仅收 `'both' | 'chips' | 'ghost'`，默认 `'both'`）、`reducedMotion: config.reducedMotion === true`。
2. **`writeConfig(deps, body)`**（[`api.js:1769-1823`](../packages/ui-evolve/lib/api.js#L1769-L1823)）：
   - 补齐 `if (typeof body?.agentShortcuts === 'boolean') patch.agentShortcuts = body.agentShortcuts`；
   - 按 D1 补齐 `showSpeedBadge`（boolean）、`suggestSurface`（白名单校验 `'both' | 'chips' | 'ghost'`）、`reducedMotion`（boolean）；
   - 更新返回的 `note` 判断：命中 `panel-prefs.json` 持久化键时返回已记住提示，仅改进程覆盖键时返回重启后恢复提示（或供客户端按本次改动的键分类显示简短回执）。
3. **`readCandidates(deps)`**（[`api.js:1390-1406`](../packages/ui-evolve/lib/api.js#L1390-L1406)）：
   - 在映射出的每个候选对象追加 `createdAt: typeof row.createdAt === 'string' ? row.createdAt : undefined`，供左栏队列渲染极简相对时间（`12m` / `2h` / `3d`）。

### 4.2 `packages/ui-evolve/lib/panel-prefs.js` 与 `lib/index.js`

1. **偏好持久化（按 D1 + D2 方案 A）**：
   - 若 D1 纳入 `showSpeedBadge`、`suggestSurface`、`reducedMotion`，三者在宿主插件设置均无独立行（仅归面板交互体验），与 `topCard` 同理纳入 `panel-prefs.json` 的 `PREFERRED_KEYS`，并在 `PanelPrefs.read()` 与 `PanelPrefs.set()` 做类型白名单校验（布尔 / 枚举）。
   - `lib/index.js` 启动合并 `whenPrefs` 与 `applyOverride()` 时按同样顺序写回 `overrides` 与 `panelPrefs.set(...)`（`void` 链式串行写，不阻塞点击响应）。
   - 若仅变更客户端纯显示键（`showSpeedBadge`、`suggestSurface`、`reducedMotion`），`index.js` 不需要增加任何每事件监听器；`client.js` 直接读取 `config` 渲染，并在写入 `/config` 成功回包后生效。
2. **保持已有派生契约**：`liveConfig()` 仍维持 `topCard === 'quick' => panelSummary = false`，且 `applyOverride` 在切换回 `'recap'` 时清除派生的 `overrides.panelSummary`。

### 4.3 `packages/ui-evolve/lib/client.js` — 设置弹窗重构（对照原型 [`37-ui-evolve-settings.html`](./prototypes/37-ui-evolve-settings.html)）

1. **尺寸与响应式双栏骨架**：
   - `.dsse-settings-dialog` 固定为桌面 `width: min(560px, 100%); height: min(440px, calc(100% - 16px))`；
   - 左侧精简导航 `144 px`（3 项：`外观` / `智能辅助` / `快捷操作`），带共享弹性激活滑块 `.dsse-nav-pill`（高度 `32 px`，品牌色左侧 `2.5 px` 竖条）；支持 `1 / 2 / 3` 数字键切页（非输入框聚焦时）；
   - `@media (max-width: 560px)` 下自动折叠为顶部 3 列横向分段栏，保证窄窗口可用。
2. **数据同步与真实联动**：
   - 提取 `refreshConfigAndModels()`，**每次打开设置弹窗（点击齿轮按钮）均重新请求 `/config` 与 `/models`**，消除「重开弹窗看到旧值」问题；
   - 修改 `monitorWidth`（`220 / 300 / 460`）成功后，同步更新 `bridge.monitorWidth = width` 并触发 `placeMonitor` 重新测量，令右侧监视列实时缩放；
   - 顶部主卡为「快捷操作」时，「每轮自动总结」开关禁用，并在其下方平滑展开单行 `.dsse-inline-action`（`已随快捷卡暂停` + `切回总结` 按钮，一键提交 `{ topCard: 'recap', panelSummary: true }`）；
   - 开关 `showSpeedBadge === false` 时，`SpeedBadge` 直接跳过请求挂载（返回 `null`），彻底停止 `/speed` 轮询；
   - `panelSuggestions === false` 时，`SuggestChips` 与 `SuggestGhost` 均不渲染；`suggestSurface` 为 `'chips'` 时只画芯片、`'ghost'` 时只画输入幽灵。
3. **可搜索分组模型 Popover（替代原生 `<select>`）**：
   - `ModelCombobox` 组件按厂商 `provider` 分组，内置即时过滤输入框；
   - 弹窗从触发器右上角原点（`transform-origin: top right`）`170 ms` 弹簧展开，点击外部或按 `Esc` 收起（注意 `Esc` 在搜索框打开时先收起 Popover，不直接关掉整张设置弹窗）。
4. **底栏与即时回执**：
   - 补齐 `.dsse-settings-foot` 样式：左侧一行静默文字 `部分设置重启后恢复`；右侧幽灵按钮 `恢复默认`（2.5 s 原地二次确认变红 `确认恢复？`，复用 `confirmTimer` 并在卸载/切窗清理）+ 主按钮 `完成`；
   - 每次改动乐观更新并在右上角 `.dsse-status` 轻显 `1.4 s` 回执（`已保存` / `已应用` / `保存失败`）；失败时触发行内 `240 ms` 微震（`±3 px`）并回滚至 `confirmedConfig`。

### 4.4 `packages/ui-evolve/lib/client.js` — 候选审核弹窗重构（对照原型 [`37-ui-evolve-candidate-review.html`](./prototypes/37-ui-evolve-candidate-review.html)）

1. **Triage 双栏与顶部过滤**：
   - 弹窗尺寸 `width: min(820px, 100%); height: min(560px, calc(100% - 12px))`；
   - 头部 3 段式：`左（候选审核 + N 待批）` · `中（全部 | 待批 | 失效 弹簧过滤分段器）` · `右（静默状态回执 + 关闭）`。
2. **左栏高密度列表（`256 px`）**：
   - 顶部搜索框带 `/` 快捷键提示；
   - 每行仅 2 行：第一行 `6 px` 语义状态点（新建 = 实心品牌点、修订 = 空心品牌环、等待定稿 = 琥珀点、失效 = 淡灰点）+ 等宽技能名 + 右侧 `formatShortAge(createdAt)`；第二行单行截断描述（等待定稿态显示 `等待模型定稿`）；
   - 选中态用左侧 `2.5 px` 品牌竖条 + 抬升白底；**彻底删除列表行里的灰色重复状态胶囊**。
3. **右栏唯一视觉记忆点：「规程 | 证据」双视图文档画布**：
   - 顶部文档头精简为：一行元信息（`新建/修订 · 相对时间 · 失效/等待定稿态`）+ 等宽标题 + 简介 + 弹簧下划线选项卡（`规程` / `证据 N`）；
   - **零依赖安全 DOM Markdown 渲染器 `renderMarkdownNodes(body)`**：仅按行扫描并创建 React/JSX 节点（`h4` 标题、`ol`/`ul` 列表、`` `inline` `` 行内代码、```` ``` ```` 代码块 + 一键复制按钮、`p` 段落），**严禁使用 `innerHTML` 或 `dangerouslySetInnerHTML`**；
   - `证据` 视图按权威度样式区分左边框（`user` 品牌色、`tool` 深中性、`action` 常规、`self` 降淡），去掉重复的「证据已验证」徽标与底部「证据已在提案时通过校验」。
4. **空间稳定决策流与键盘效率**：
   - 底部 `.dsse-foot` 按钮坐标永不跳动：点 `忽略` / `移除失效` 时按钮原地 `2.5 s` 变为红色 `确认忽略？` / `确认移除？`（不再整行替换成 `[取消] [确认忽略]`，也不再用蓝色 `.dsse-btn-primary`）；
   - 键盘流：非搜索输入状态支持 `↑`/`↓` 切换队列条目、`/` 聚焦搜索框、`Esc` 退出搜索或关闭弹窗（需注意搜索框聚焦时按 `Esc` 先 blur 不关弹窗）；
   - `discard` 或 `direct` 模式批准成功后，执行 `190 ms` 列表项平滑折叠退场（`grid-template-rows: 1fr -> 0fr` + `translateX(-10px)`），随后自动选中下一条；队列全部清空时显示极简「全部候选已处理」收件箱归零态；后端拒绝（如证据门失败）时底部按钮区水平微震并在头部右侧提示错误原因。

### 4.5 动效、Token 与无障碍硬约束

- **100% `--dsw-*` + 兜底色**：所有新增 CSS 变量引用（`--dsw-alias-bg-layer-*`、`--dsw-alias-border-*`、`--dsw-alias-label-*`、`--dsw-alias-brand-*`、`--dsw-alias-state-error-*`、`--dsw-alias-state-warning-*`、`--dsw-alias-state-success-*`）必须先对照 `test/host-tokens.txt` 逐字核验存在并带兜底色，运行 `node test/run.mjs tokens` 验证；
- **时序与减动效**：所有动画控制在 `140–220 ms`，统一遵守 `@media (prefers-reduced-motion: reduce)`；若 D1 启用 `reducedMotion`，在 `.dsse-monitor`、`.dsse-layer` 与 `.dsse-suggest` 根节点同步挂 `data-reduced-motion="true"` 并在 JS 侧 `reducedMotion()` 中并集读取该偏好。

### 4.6 测试、变异锚点与文档同步清单

| 类别 | 目标文件 | 同步内容 |
| :--- | :--- | :--- |
| **API 单测** | `test/api.test.mjs` | 补齐 `readConfig` 返回 `topCard`/`agentShortcuts`（及 D1 偏好）、`writeConfig` 写入 `agentShortcuts`（及 D1 偏好）、`readCandidates` 透出 `createdAt` |
| **偏好存储单测** | `test/panel-prefs.test.mjs` | 若 D1 纳入新 UI 偏好，测试多键读写、非法值回退与跨重启保留 |
| **客户端单测** | `test/client.test.mjs` | 覆盖设置 3 分类切换、每次打开重拉 `/config`、`monitorWidth` 联动 `bridge`、`topCard` 联动「切回总结」、模型搜索过滤、候选过滤/Markdown 渲染（含零 `innerHTML` 校验）/规程证据切页/`↑↓ /` 键盘导航/原地 2.5s 二次确认/清空态 |
| **Token 与注册** | `test/tokens.test.mjs`、`test/registration.test.mjs` | 确保无自造 `--dsw-*` token；若 D1 在 `config.js` 加新键，同步更新 `docs/27` §7 `registration:config-ui` 表 |
| **变异套件** | `scripts/mutate-checklist-panel.mjs`、`test/mutations.test.mjs` | 因重构设置与审核弹窗 DOM/CSS/交互结构，同步更新失效锚点并补齐新逻辑锚点，**精确更新 `test/mutations.test.mjs` 中的 `expected` 计数** |
| **文档与台账** | `packages/ui-evolve/README.md`、`docs/35-ui-evolve-UI设计与扩展规范手册.md`、`docs/handover/entries/` | 同步包配置表与 UI 手册的弹窗规范；完成后落盘 `S-` / `D-` / `R-` 分片并跑 `npm run handover:build` |

---

## 5 · 验收判据（Q4）与交付门禁

开发阶段严格按 [`docs/27`](./27-开发与集成手册.md) §2 十步走完：

1. `npm run gate:fast` 全绿（含 `tokens`、`registration`、`gutter-drift`、`docs` 与 `perf-budget`）；
2. `npm run gate:mutate -- --changed`（重点覆盖 `scripts/mutate-checklist-panel.mjs`、`test/mutate-panel.mjs` 等）**0 survived / 0 not applied / 0 crashed**；
3. `node scripts/perf-budget.mjs` 退出码 **0**；
4. 遵循 `bounded-diff-code-review` + [`docs/31`](./31-代码审查提示词模板.md) 派发**一次性独立审查子代理**（严禁复用、严禁降级自审），收敛至 **0 P0/P1/P2**（P3 只记不修，复核只喂 delta）；
5. 显式 `git add` 提交推送 → 重启 `DeepSeek Harness.exe` → 真机实测：
   - 切换顶卡为「快捷操作」后首次打开设置弹窗，「快捷操作」正确选中、「每轮自动总结」锁定且点击「切回总结」生效；
   - 设置三档列宽实时缩放监视列，关闭速度胶囊后 Network 面板不再产生 `/speed` 请求；
   - 候选审核左栏过滤与 `/` 搜索即时响应，Markdown 步骤与代码块复制在 Electron 桌面端可用，原地二次确认按钮不跳位。

---

## 6 · 明确不做

- **不跨包搬运配置**：不把 `@revxz/dsh-skill-evolve` 的 28 个检测器/反思/目录参数塞进面板设置（两包保持独立配置边界）；
- **不放自毁关闭开关**：不在设置弹窗里放 `monitorColumn` 总开关（会话头已有专属按钮，弹窗内关闭会导致自身连同背景瞬间消失）；
- **不手改几何源码**：不手改 `client.js` 中 `gutter.js` 生成的内联几何块；
- **不引入外部依赖与不安全注入**：不引外部 Markdown/UI 库，不用 `innerHTML`/`dangerouslySetInnerHTML`；
- **不增加每事件开销**：不往 `session/event` 或 SSE 帧添加任何新逻辑或字段。
