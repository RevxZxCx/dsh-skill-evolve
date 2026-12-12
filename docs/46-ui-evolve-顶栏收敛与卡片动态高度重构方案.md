# 46 · `ui-evolve` 顶栏窄列收敛与监控卡片动态自适应高度方案

> 状态：已实施并验收（2026-12-12；双门禁、独立 Codex 审查与 Remote Web UI 10/10 真机验收闭环）。
> 前置依据：2026-12-12 前端像素/层叠实测审计（`%TEMP%\panel-layout-research-fe.md`）与 QA 影响面/VS Code & Qoder 布局算法调研（`%TEMP%\panel-layout-research-qa.md`）。

---

## 0 · Q1–Q4 先行作答（`docs/27` §7）

- **Q1 · 它属于哪个包**：纯 `packages/ui-evolve` 前端视图与样式（`packages/ui-evolve/lib/client.js`、`docs/35`、`packages/ui-evolve/README.md`），零后端代码改动，零触碰 `core` / `skill-evolve` / `mcp-evolve` / `gutter.js` / `session-state.js`。
- **Q2 · 先例核查**：
  - **Qoder 逆向**（`docs/11` §3.3、`docs/14` §2.1）：借核心分组（`artifact`/`source`）空态保留占位、次要分组（`browser`）空态隐藏的分层原则；
  - **VS Code `SplitView` / `PaneView`**（`splitview.ts` / `paneview.ts`）：借 `LayoutPriority`（高/中/低优先级权重）、`min/max` 夹取、空态/折叠态仅保留 header 高度、隐藏视图零贡献五条布局不变量；
  - **本仓既有约束**（`docs/34`、`docs/35` §4.7、`docs/28`）：严禁在 `.dsse-monitor` 及浮层祖先加 `container-type`/`transform`/`filter`/`will-change`；不引入 `ResizeObserver` 视口高度自激循环；`/panel` 载荷零新增字段；
  - **D-254 删除清理纪律**：删除顶栏刷新按钮时，清零全部生效代码/测试/变异/活手册（`client.js`、`test/client.test.mjs`、`scripts/mutate-*.mjs`、`docs/35`、`packages/ui-evolve/README.md`）的旧按钮引用；历史只读文档（`docs/34`、`docs/prototypes/`、`docs/handover/01`–`04` 与历史分片）遵循 `AGENTS.md` 红线 2 原地冻结豁免。
- **Q3 · 它会不会让「每个事件」多走一次**：不会。不新增宿主事件、不新增路由、不新增 `revisions.bump`；`data-density` 档位纯由现有渲染数据推导（`active.length` / `fresh.length` / `items.length`），零网络请求与零磁盘 `stat` 增长（`ActivityCard` 空态仍保持既有逻辑，`Skills` 仍 0 次 `GET /skills`，`Files` 空态 `stat = 0`）。
- **Q4 · 怎么知道它成了**：见 §5 量化验收判据。

---

## 1 · 问题（现在的行为是什么，谁受影响）

1. **「沉淀为技能」提示被遮挡（Bug 1）**：点击顶栏「沉淀为技能」后的 `.dsse-propose-note` 提示被下方「总结 | 快捷 | Git」切换栏（`.dsse-top-switch`）压住不可见；根因是 `.dsse-spot > * { position: relative; z-index: 2 }` 把 `.dsse-top-row` 和 `.dsse-top-switch` 各自锁成同级 `z-index: 2` 的层叠上下文（后者 DOM 靠后胜出），同时 `.dsse-propose-wrap` 锚在 26px 按钮上导致 220px 窄列左缘被 `overflow-x: hidden` 裁剪。
2. **220px 窄列顶栏溢出 + 刷新按钮低效占位（Bug 2）**：220px 净宽 178px，现状 5 个顶栏元素实测 258.3px（溢出 80px），将速度胶囊、刷新按钮、设置图标挤出卡片外；连 300px 档在 13px 字号下也临界溢出 2px；同时顶栏刷新按钮功能价值极低（已有 SSE + 60s 轮询 + Git 卡自带刷新 + 候选审核自带重试）。
3. **顶栏下方卡片高度割裂不均衡（需求 1）**：`.dsse-card` 写死 `flex: 0 0 auto` + 各自静态 `max-height`，矮屏下卡片互相挤压推到视口外，高屏下大量空白，且有运行中子代理/任务时无法动态抢占空间、无活跃项时也不收缩让位。
4. **核心卡片无内容整卡消失（需求 2）**：代理与任务、产出文件、技能与 MCP 三张核心卡片无数据时整卡隐藏，空间锚点跳跃，且「技能与 MCP」卡头的「归档」按钮随数据消失不可达。

---

## 2 · 真实数据（2026-12-12 实测像素与视口核算）

- **顶栏净宽实测**（Chromium 12/13/14px 三档）：
  - 220px 档（净宽 178px）：现状 **258.3px**（溢出 80px）→ 删刷新后仍溢出 46px → 删刷新 + 窄列隐藏「沉淀为技能」与「设置」后 **160.3px（余量 17.7px，三位数角标 170.3px 仍不溢出）**；
  - 300px 档（净宽 258px）：现状 13px 溢出 2px → 删刷新后 **余量 31.7px**；
  - 460px 档（净宽 418px）：始终充裕。
- **视口高度实测**：
  - 顶栏下方可用卡片区：720p 矮屏 **620 / 572 / 504px**（顶栏 82 / 130 / 198），900p **800 / 752 / 684px**，1440p **1340 / 1292 / 1224px**；
  - 三张核心卡空态单行标题占位：29×3 + gap 16 = **103px**（720p 仅占 14%）；
  - 常规折叠态（无运行）：**463px**（720p 一屏全放下）；3 并发子代理全展开：**654px**（900p 一屏放下，720p 自动按权重收缩并启用内部滚动）。

---

## 3 · 选项与代价

| 方案 | 原理 | 优缺点 | 结论 |
| --- | --- | --- | --- |
| **方案 A（纯 CSS Flex）** | 仅给卡片固定 `flex-grow` | 零抖动，但无法按「运行中 vs 已结束」「有新增 vs 无新增」动态升降权 | 不选 |
| **方案 B（JS 高度预算分配器）** | `ResizeObserver` 测视口高并算像素写内联样式 | 精确到像素，但 SSE 高频更新下「测高→改样式→重排→再测」易循环抖动，耦合渲染时序 | 否决 |
| **方案 C（CSS Flex 优先级底盘 + 数据驱动 `data-density` 档位）** | 数据派生 `live/normal/settled/empty`，CSS 控制 `flex-grow`/`min-height`/`max-height` 与内部滚动 | **零 `ResizeObserver`、零抖动、100% 遵守无祖先 containment 红线**，且档位纯数据可单测 | **采纳** |

---

## 4 · 选择与理由（定稿设计）

### 4.1 两项遗留 Bug 修复与顶栏收敛
1. **层叠与锚点修复**：
   - `.dsse-col-top .dsse-top-row { z-index: 3 }`（抬过同级 `.dsse-top-switch` 的 `z-index: 2`，同时一并消除候选审核弹窗被 `top-row` 压制的隐患）；
   - `.dsse-propose-wrap { position: static }` 使 `.dsse-propose-note` 锚定到整条 `.dsse-top-row` 居中/左对齐且不被窄列 `overflow-x: hidden` 裁掉；
   - 不删除 `.dsse-spot > * { position: relative; z-index: 2 }`（卡片聚光渐变依赖它），绝不引入 `container-type`/`transform`/`filter`/`will-change`。
2. **删除顶栏刷新按钮 + 窄列隐藏 + 错误横幅重试兜底**：
   - 彻底删除顶栏 `.dsse-refresh` 按钮、`refreshSpin`/`refreshTimer` 状态与对应旋转 CSS，改写两处「刷新后重试」文案（`client.js:8238`/`8242` →「重新打开候选列表后重试」），保留 Git 卡自带 `.dsse-git-refresh`；
   - 在面板**错误横幅**中增加轻量「重试」按钮（`onClick` 调用 `load(false, true)`），正常无错态不占顶栏 1px 空间；
   - 窄列规则：`.dsse-monitor[data-narrow="true"] .dsse-propose-wrap, .dsse-monitor[data-narrow="true"] .dsse-settings-open { display: none }`，确保 220px 档零溢出。

### 4.2 顶栏下方卡片顺序与统一动态高度（方案 C）
新建包裹层 `.dsse-cards-region`（位于顶栏卡 `.dsse-col-top` 下方，`flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: 8px; overflow-y: auto`；`SkillPopover`/`ArchiveDialog`/设置弹窗保留在容器之外；`ActivityPopover` 作为 `ActivityCard` 的兄弟节点渲染，且 `.dsse-rail[data-enter="true"] > .dsse-cards-region { animation: none }` 确保其祖先链在任何时刻零 `transform`/`filter`/`container-type`，实机 `fixed` 零裁剪）。

核心三卡**按优先级从高到低**统一排布为：**① 代理与任务 → ② 产出文件 → ③ 技能与 MCP**，由纯数据函数推导 `data-density`：

| 顺序与卡片 | `hideWhenEmpty` | `live`（重点活跃） | `settled` / `normal`（静止有内容） | `empty`（无内容） |
| --- | --- | --- | --- | --- |
| **1. 代理与任务** | `false` | 有运行中项（`active > 0`）：`grow: 3`，floor `89px`，cap `none`（优先全量展开，超预算内部滚动） | 全已结束：`grow: 1`，floor `59px`，cap `176px`（自动收缩让位） | `grow: 0`，`29px` 单行标题占位 |
| **2. 产出文件** | `false` | 本轮有新增（`fresh > 0`）：`grow: 2`，floor `107px`，cap `310px`（本轮新增恒置顶） | 仅更早文件：`grow: 1`，floor `55px`，cap `198px` | `grow: 0`，`29px` 单行标题占位 |
| **3. 技能与 MCP** | `false` | 有胶囊（`normal`）：`grow: 1`，floor `59px`，cap `480px`（内部滚动） | 同左 | `grow: 0`，`29px` 单行标题占位（卡头「归档」常驻） |
| **未来次要卡片** | `true` | — | — | 不渲染（0px） |

补充纪律：
- 卡片体 `.dsse-card` 在 `.dsse-cards-region` 内采用 `display: flex; flex-direction: column; flex: var(--dsse-grow, 0) 1 auto; min-height: var(--dsse-floor, 29px); max-height: var(--dsse-cap, none)`，其列表区 `flex: 1 1 auto; min-height: 0; overflow-y: auto`；
- 卡片自身不做 `max-height` transition（防与 Flex 分配打架抖动），保留既有入场动效 `backwards`；
- 用户手动点「展开全部」时临时将该卡升为高权放开 cap，手动收起恢复数据档位；
- 当 `config.showActivityCard === false` 时，「代理与任务」卡依然尊重用户关闭开关直接卸载（零 `/activity` 流量，不违反配置契约）。

### 4.3 核心卡片空态占位规范
- `hideWhenEmpty: false` 的三张核心卡片在无数据时渲染 **29px 纯单行标题行**（仅标题 + 右侧 `0` 计数 + 必要卡头操作如「技能与 MCP」的「归档」按钮，不渲染空态正文区，不出现 `border-bottom` 分割线），`data-density="empty"`、`flex-grow: 0`。
- 重写 `hasAnyCard` / 空态兜底：不再把三张核心卡整体吞掉（仅首帧 `loading` 且未拿到任何面板数据时保持加载态）。

---

## 5 · 验收判据（Q4）

1. **Bug 1（提示不被遮挡）**：点击「沉淀为技能」后，`document.elementFromPoint(noteCenterX, noteCenterY)` 命中 `.dsse-propose-note` 内部（不再被 `.dsse-top-seg` 遮挡），且提示文字在 300px/460px 下完整可见不被裁剪。
2. **Bug 2（顶栏窄列零溢出 + 刷新删除）**：全仓生效代码与渲染 DOM 中 `.dsse-refresh` 计数 **= 0**；220px 窄列下 `.dsse-propose-wrap` 与 `.dsse-settings-open` 隐藏，顶栏 `scrollWidth <= clientWidth`（溢出 = 0px），300px/460px 下正常显示且零溢出；报错横幅内提供可用「重试」按钮。
3. **动态自适应高度与核心卡空态占位**：
   - 三张核心卡按 `代理与任务 → 产出文件 → 技能与 MCP` 顺排，全空态时均以 **29px ± 2px** 单行标题占位（合计 ~103px），「技能与 MCP」卡头「归档」按钮常驻且未点开前 **0 次** `GET /skills`；
   - 代理运行中时 `data-density="live"`（`grow: 3`、优先全量展开），全部结束后自动降为 `settled`（`≤176px`）把高度让给文件与技能卡；文件卡本轮新增恒在最前；
   - 1280×720 与 1920×1080 双视口、220/300/460 三档宽度下无卡片重叠、无横向溢出、浮层（`SkillPopover` / `ActivityPopover` / 归档弹窗）`position: fixed` 不被裁剪；
   - `showActivityCard === false` 时活动卡仍卸载且零 `/activity` 请求。
4. **门禁与性能红线**：`npm run gate:fast` 全绿、`node scripts/perf-budget.mjs` exit `0`（`/panel` 维持 15 键零新增、`stat/row ≤ 1`、无交付行 `stat = 0`）、`npm run gate:mutate -- --changed` 0 survived、全新一次性 Codex 审查 0 P0/P1/P2、重启宿主 Remote Web UI 真机用例全部 PASS。

---

## 6 · 明确不做

- **不调整**顶栏 `topCard`（总结 / 快捷 / Git）内部布局与交互；
- **不修改**后端 `/panel` 载荷字段、`gutter.js` 几何与 `STATE_VERSION=4`；
- **不引入**拖拽卡片分隔条（SplitView 拖拽手柄）或 `ResizeObserver` JS 高度分配；
- **不修改**历史冻结文档（`docs/34`、`docs/prototypes/`、`docs/handover/01`–`04`）。
