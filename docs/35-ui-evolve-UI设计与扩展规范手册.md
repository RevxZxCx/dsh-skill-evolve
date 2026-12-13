# 35 · `ui-evolve` UI 更新、动效设计与新卡片扩展规范手册

> **状态**：**最新**（活手册，随 `packages/ui-evolve` UI 演进就地维护；§0 为 `docs/47` 落地后的 DSH `0.3.0+` 原生槽位架构，§4.1/§4.2/§4.6/§4.9 描述的旧独立监视列已随瘦身移除，仅作历史参考）  
> **前置必读**：[`27-开发与集成手册.md`](./27-开发与集成手册.md)（十步开发流程与注册点）、[`28-性能审查手册.md`](./28-性能审查手册.md)（7 条性能预算）  
> **配套参考**：[`34-ui-evolve-紧凑交互与动效重构方案.md`](./34-ui-evolve-紧凑交互与动效重构方案.md)、[`packages/ui-evolve/README.md`](../packages/ui-evolve/README.md)、[`prototypes/34-ui-evolve-compact-ux.html`](./prototypes/34-ui-evolve-compact-ux.html)

---

本手册总结 [`packages/ui-evolve`](../packages/ui-evolve/README.md) 在多轮真机重构与审查中沉淀出的工程方法论，回答四个长期问题：

1. **怎么改**：后续更新插件 UI 的标准流程、Token 契约与常见 CSS/DOM 深坑；
2. **怎么做特效**：缓动物理曲线、合成层策略、内置动效原语与无障碍降级；
3. **哪里做 / 哪里不做**：不同交互与刷新路径的动效分级决策矩阵；
4. **怎么排与怎么扩**：三档宽度下的卡片布局规范，以及新增一张卡片部件时的完整设计思路与代码骨架。

---

## 0 · DSH `0.3.0+` 原生槽位架构（`docs/47` 落地）

面板不再是「自己找空位的独立侧栏」，而是官方 `SessionPanel`（`@deepseek-ai/dsh-client-ui-session-panel`）的一等公民：

| 宿主槽位 | 注册项 | 职责 |
| --- | --- | --- |
| `conversation.session.panel.environment.row` | `id: project` / `forge.checkout` / `forge.local` / `claude-style-computer` / `claude-style-preset`，`priority: -10` | 组件返回 `null`，遮蔽与 Git 顶栏重复的五行（含 `dsh-claude-style` 注册的两行）；官方 CSS 自动隐藏空「环境」分栏。**不遮蔽** `exec-host.execution` / `forge.connection` |
| `conversation.session.header.utilities` | `@revxz/dsh-ui-evolve:queue`，`order: -5` | 紧挨官方灵动岛开关右侧的「建议 N」胶囊（`dsse-btn-sheen` 扫光 + `dsse-ping` 波纹 + `:active scale(0.95)`）；旧 `@revxz/dsh-ui-evolve:toggle` 已删除 |
| `conversation.session.panel.section` + `.section.actions` | `ui-evolve.workbench`（**-10**）/ `ui-evolve.files`（**320**）/ `ui-evolve.skills`（**340**） | 进化工作台（Body 首行自带操控栏 `.dsse-wb-bar`：`总结 | 快捷 | Git` 弹簧滑块 + 沉淀为技能 / Git 刷新 / 设置；错误横幅「重试」）、产出文件（7 桶 `FileIcon` + 全套行微动效 + 列表底部折叠条 `.dsse-fold-bar`；0 交付时返回 `null` 由官方隐藏）、技能与 MCP（胶囊流 + Body 底栏 `.dsse-sec-foot`：折叠条 + 「归档箱」；0 活跃技能时渲染 28px 归档直达行，打开前 0 次 `GET /skills`）。**`.section.actions` 只放只读徽标（速率胶囊 / `.dsse-sec-badge` 计数药丸），0 个 `<button>`** |
| `conversation.session.panel.activity.item.details` | `key: subagents`；`key: background-jobs`（`priority: -10`） | 只在官方行 HoverCard 挂载期间增强：子智能体走 `GET /subagent-preview`（`live` 时 600ms 轻轮询，unmount 立即 abort）；后台任务走 `ctx.jobs.observe` + 浏览器侧 L1/L2/L3 进度解析。静置 0 请求 |
| `conversation.chat.turnTail` / `conversation.input.overlay` | `suggestions`（30）/ `ghost`（10） | 保持不变 |
| `shell.overlay` | `@revxz/dsh-ui-evolve:modals`（60） | 只渲染**已打开**的弹窗/浮层（候选审核、设置、快捷编辑、归档、技能浮层）；无弹窗时返回 `null`，常驻零 DOM |

**单会话共享 Store**：三个分栏、顶栏胶囊与模态层位于不同槽位子树，因此按 `sessionId` 引用计数的轻量 store 持有唯一一条 `/api/ui-evolve/events` SSE 与唯一一次 `/panel` 拉取，并保留 60s 兜底刷新、15s `AbortController` 超时、deferred in-flight 重试（保留现有好载荷）与 `visibilitychange` 后台暂停。模态路由状态（`null | 'queue' | 'settings' | 'quick-edit' | 'archive' | { kind: 'skill', skill, anchorRect }`）同样是模块级单值，由 `shell.overlay` 按需渲染。

**瘦身后的组件结构**：`EmptyRow` / `QueueCapsule` / `WorkbenchSection` + `WorkbenchActions` / `FilesSection` + `FilesActions` / `SkillsSection` + `SkillsActions` / `SubagentDetails` / `JobDetails` / `ModalsLayer`（含 `SettingsDialog`）。已删除：`Overlay`、`.dsse-monitor` / `.dsse-rail` / `.dsse-cards-region` / `.dsse-toggle`、`ActivityCard` / `ActivityPopover` 与 `/activity`、`/activity-stream` 轮询、`killJob` 注入、`panelLayout` 权重表、`monitorWidth` / `showActivityCard` 设置项。

**首屏层级与一次性默认排序**：`ui-evolve.workbench` 注册 `order: -10` 绝对首位，我方 `files`（320）/ `skills`（340）排在官方 `subagents`（200）、`shared-tasks`（250）、`background-jobs`（300）之后；`apply()` 调用 `seedDefaultSectionOrder()`，仅在独立迁移键 `dsse.panelOrder.seeded.v1` 未置位且 `localStorage['dsh.sessionPanel.sectionOrder']` 缺失 / `'[]'` / 非法 JSON / 不含 `ui-evolve.workbench` 时写入 `RECOMMENDED_SECTION_ORDER`，**置位后永不覆盖用户手动拖拽**。第三方臃肿上下文分栏（`dsh-context`、`claude-style-*`）只加 `max-height: 180px` + 内滚守卫，绝不隐藏其功能。

**铁律：`.section.actions` 严禁渲染 `<button>`**。官方 `SessionPanel.module.css` 在标题行 hover 且有拖拽手柄时对 `.actions` 置 `visibility: hidden` 并让 24×24px `.grip` 叠在右侧（实测：hover 时 `.actions` 计算样式确为 `hidden`）。所有可点交互一律放进 Body 自己的操控栏（`.dsse-wb-bar` / `.dsse-sec-foot` / `.dsse-fold-bar`），实测悬停标题行时这些按钮 `visibility === 'visible'` 且 `elementFromPoint` 100% 命中自身。

**可测纯函数/常量导出**：`SLOT_MANIFEST`、`RECOMMENDED_SECTION_ORDER`、`seedDefaultSectionOrder`、`parseJobProgress`、`jobCommandPreview`、`fileBucket`、`FILE_MARKS`。

---

## 1 · 更新插件 UI 的标准方法与工程红线

### 1.1 六步 UI 迭代闭环

UI 改动虽然多数只落在一个文件（`packages/ui-evolve/lib/client.js`），仍必须走完以下闭环：

1. **先原后码（较大改动适用）**：视觉与动效变化较大时，先在 [`docs/prototypes/`](./prototypes/34-ui-evolve-compact-ux.html) 用零依赖单文件 HTML 原型固定交互与双主题效果，避免在 `client.js` 7600+ 行上下文里盲调。
2. **遵守源码边界**：
   - `packages/ui-evolve/lib/client.js` 是**无构建手写 bundle**，禁止使用 `import`/构建语法；`require()` 只允许 `react` 与 `react/jsx-runtime`，所有宿主服务一律走 `ctx.slots.inject` / `ctx.inject` 的可选注入。
   - **几何归宿主所有**：`docs/47` 之后不再有 `gutter.js`、内联几何同步块、拖拽调宽手柄、`applyMonitorReserve` / `--dsse-monitor-reserve` / `forceTurnRail` 与宿主 `ResizeObserver`。分栏宽度、停靠、折叠与拖拽排序全部由官方 `SessionPanel` 负责，本插件不得再测量或改写宿主的滚动容器。
3. **补齐测试与变异锚点**：`npm run gate:fast` 全绿只是底线，涉及 CSS 规则字面量（如 `.dsse-row`、`.dsse-row-open`、`.dsse-fileicon`）时，必须检查 `scripts/mutate-*.mjs` 中对应的精确替换锚点是否失配。
4. **串行运行受影响变异**：运行 `npm run gate:mutate -- --changed`（或按 [`docs/27`](./27-开发与集成手册.md) §7 的注册表串行直跑对应套件，例如 `node scripts/mutate-language-and-files.mjs`、`node scripts/mutate-native-panel.mjs`、`node test/mutate-panel.mjs`），逃逸数必须为 0。几何已归宿主所有，**不再有「改 `gutter.js` 再跑同步」这一步**，`scripts/mutate-checklist-panel.mjs` 也已随瘦身删除。
5. **一次性子代理独立审查**：遵循 `bounded-diff-code-review` 派发一次性 `research` 子代理（严禁复用、严禁降级自审），收敛至 `0 P0 / 0 P1 / 0 P2`（P3 只记不修）。
6. **重启宿主真机核验**：主进程与客户端 bundle 均存在启动缓存，**改任何 `lib/*.js` 必须重启 `DeepSeek Harness.exe`**。
   - 若本机启用了 Remote Web UI 鉴权，`npm run verify:live` 回环请求可能返回 `401 error.auth.required`，可通过 `POST /api/pair/issue` 获取局域网配对链接在浏览器中核验布局、动效与拖拽；
   - 需要点击页面、读 DOM/几何或截图时，用 [`scripts/live-probe.mjs`](../scripts/live-probe.mjs)：`npm run probe:live -- --steps probe.json --shot out.png`。它会签发配对链接、启动独立临时 profile 的无头 Chrome、执行 `eval` / `wait` / `shot` 步骤并在退出时清理；**跑变异门禁前确认它已退出**，避免浏览器持有文件造成 Windows 写锁；
   - **安全上下文限制**：非 HTTPS 的局域网源（如 `http://192.168.x.x:19387`）下浏览器不暴露 `navigator.clipboard`，剪贴板与复制下拉菜单等依赖安全上下文的交互必须在 Electron 桌面端窗口实机确认。

### 1.2 宿主 `--dsw-*` Token 契约（`test/tokens.test.mjs` 强制执行）

- **禁止自造色板**：颜色一律复用 [`test/host-tokens.txt`](../test/host-tokens.txt) 中定义好的宿主 `--dsw-*` 变量，确保浅色/深色主题自动跟随切换。
- **必须带兜底色**：每处 `var(--dsw-..., fallback)` 都必须写回退色，禁止出现无回退的裸 `var(--dsw-...)`（`test/tokens.test.mjs` 直接拦截）。
- **透明度混色统一用 `color-mix`**：深浅双主题下需要主色调透明底色或渐变停靠点时，优先使用 `color-mix(in srgb, var(--dsw-alias-state-business-primary, #2f4bd8) 14%, transparent)`，不要硬编码仅在浅色模式下成立的白色/黑色 `rgba`。
- **挂载到 `document.body` 的元素自带曲线回退**：例如 `.dsse-spark` 直接追加到 `document.body` 上，处于 `.dsse-monitor` / `.dsse-layer` / `.dsse-suggest` 作用域外，动画声明必须写成 `var(--dsse-ease-out, cubic-bezier(0.22,1,0.36,1))`。

### 1.3 本仓库已踩过的 CSS / DOM 深坑清单

| 坑点 | 症状 | 规范写法 |
| --- | --- | --- |
| `animation-fill-mode: both` 锁死常态 `transform` | `.dsse-card` 入场动画结束后，`forwards` 压住常规 `:hover { transform: translateY(-1px) }` 导致卡片悬停不浮起 | 入场动画统一用 `backwards`（如 `.dsse-card { animation: dsse-card-enter 280ms ... backwards }`） |
| 入场动画残留 `transform` 捕获 `position: fixed` 后代 | `.dsse-morph` 用 `both` 把终帧 `translateY(0) scale(1)` 永久留在元素上；`transform` 非 `none` 时它就是所有 fixed 后代的包含块，Git 卡弹层被压进 180 px 的卡片（实测 `.dsse-git-dialog` 宽 148 px） | 入场动画一律 `backwards`；带 fixed 浮层的祖先链禁止 `transform` / `filter` / `contain` / `container-type`（见 §4.7） |
| 规则书写顺序覆盖 `:hover` | `.dsse-monitor-body .dsse-card { box-shadow: none }` 特异性高于 `.dsse-card:hover`，压掉阴影与描边 | 必须在其后紧跟更高或同权重的 `.dsse-monitor-body .dsse-card:hover` |
| `filter` 与 `mask` 同节点合成 | 把 `drop-shadow` 写在带 `mask-composite: exclude` 的 `::before` 伪元素上，光晕会被裁回环带内部导致平直无光 | 旋转彩环只写在 `::before` + `mask`；**不要再给宿主按钮加外发光 `filter: drop-shadow(...)`**——真机截图证实蓝光会溢到相邻图标上（`docs/47` 第二轮已改为 `box-shadow: 0 0 0 1px color-mix(… 10%, transparent)`） |
| 伪元素旋转把方形框转成菱形 | `.dsse-qa-expand[data-sweep="true"]::before` 用 `inset:-2px` + `animation: … transform: rotate(1turn)`，28px 方形一转就是对角线 39.6px 的菱形，撞进相邻的 `↻` / `✦` 按钮 | **严禁对状态环做 `transform: rotate`**。用 `@property --dsse-sweep-angle{syntax:"<angle>";inherits:false;initial-value:0deg}` 声明角度变量，环带 `inset:0; padding:1.5px`，`conic-gradient(from var(--dsse-sweep-angle,0deg), …)`，`@keyframes dsse-qa-sweep{to{--dsse-sweep-angle:360deg}}`；不认 `@property` 的引擎停在 `0deg`，退化为贴合的静态彩色环，绝不变形 |
| WAAPI 动画中途读高度 | `Clip` 收起/展开动画尚未结束时再次测量 `scrollHeight` / `clientHeight`，读到过渡中途帧高度 | 测量前先执行 `animRef.current?.cancel?.()` 清掉在途动画 |
| 注释早闭破坏整段样式 | CSS 注释中误放 `*/` 导致紧随其后的第一条规则被当成语法错误吞掉 | `CSS` 模板内注释严禁嵌套 `*/`，单测需用正则校验注释后首条规则可解析 |
| `padding` 留在 `.dsse-card-body` 造成渐隐“白条” | 当列表本身带有 `overflow:hidden` 与 `::after` 底部渐隐时，父容器外围 padding 会在底部留出一截透明/白条缝隙 | 启用 `Card` 的 `flush: true`（`data-flush="true"` 令 `.dsse-card-body` 零内边距），将 `padding` 下沉至可滚动/渐隐子容器内部（如 `.dsse-pill-wrap`、`.dsse-files`） |
| 会话切换时 `useEffect` 覆盖 `useLayoutEffect` | 切换会话引发的异步 `useEffect` 把折叠行数复位，打掉子组件刚刚测出来的真实网格行数 | 由子组件 `useLayoutEffect` 报告行数，父级仅在非当前视图时重置（如 `if (topCard !== "quick") setQuickRows(1)`） |

---

## 2 · 特效与动效设计体系

### 2.1 三条物理曲线与非对称时序

在 `.dsse-monitor,.dsse-layer,.dsse-suggest` 上统一声明三条标准缓动曲线，禁止散落自定义线性或乱跳的 `cubic-bezier`：

| Token | 值 | 物理手感与用途 |
| --- | --- | --- |
| `--dsse-ease-out` | `cubic-bezier(0.22, 1, 0.36, 1)` | **快启柔停**：卡片入场、内容切换（`.dsse-morph`）、列表 `max-height` 展开、水波纹/火花散开 |
| `--dsse-ease-spring` | `cubic-bezier(0.34, 1.52, 0.64, 1)` | **轻过冲弹簧**：分段器滑块 `.dsse-seg-thumb`、胶囊/图标悬停微弹、弹窗入场、开关拨片与按压回弹 |
| `--dsse-ease-smooth` | `cubic-bezier(0.4, 0, 0.2, 1)` | **平滑过渡**：背景色、边框色、透明度、聚光灯淡入淡出 |

**非对称时长建议**：
- 按压回弹（`:active { transform: scale(0.95~0.985) }`）：`120–140 ms`；
- 悬停反馈与开关切换：`140–200 ms`；
- 入场 / 切卡 / 弹窗显现：`220–280 ms`（退场应更干脆，约 `150–180 ms`）；
- 流光掠过（`.dsse-pill::after`）：`460–520 ms`。

**悬停是状态，不是事件**：需要「指针停在这里就一直看得见」的反馈（每轮建议胶囊 `.dsse-suggest-item`、列表行）必须由持续存在的 `:hover` 背景 / 描边承担，**禁止用一条掠过即走的 `::after` 光带充当悬停反馈**——光带扫完后指针还在行上，背景却已经空了，移出时还会反向回扫一次。`.dsse-suggest-item` 因此在 2026-12-11 去掉了 `::after` 扫光，改为 `color-mix(in srgb, var(--dsw-alias-state-business-primary, #2f4bd8) 8%, var(--dsw-alias-bg-layer-2, #f6f7f9))` 背景 + `1px` 内描边（`box-shadow: inset`，不触发布局）；其入场动画同时由 `both` 改为 `backwards`，否则 `forwards` 会锁死常态 `transform`、吞掉 `:active { transform: scale(0.985) }`。不可点击态（`[data-armed="false"]`）必须同时撤掉背景、描边、圆点与箭头位移，**不得**留下「会亮会按但点了没反应」的误导性高亮。

### 2.2 属性选择原则：合成层优先

1. **高频与悬停动效只改 `transform` 和 `opacity`**（配合 `border-color` / `box-shadow` 小范围使用），严禁动画 `width`、`height`、`top`、`left`、`margin`、`padding`。
2. **折叠高度例外边界**：`max-height` 仅用于可预测上限的容器展开/收起（如 `.dsse-pill-wrap`、` .dsse-files`、`.dsse-qa-grid` `260–280 ms`），`Clip` 长文本使用 WAAPI `node.animate`；长列表内部滚动条严禁绑定逐帧滚动动画。
3. **零悬停零开销**：全卡片跟随聚光灯 `.dsse-spot::before` 在不悬停时保持 `opacity: 0`，仅在指针进入且移动时通过事件回调更新坐标。

### 2.3 内置可复用特效原语（优先复用，不重复造轮子）

[`packages/ui-evolve/lib/client.js`](../packages/ui-evolve/lib/client.js#L144-L220) 已封装好四项基础原语与若干通用 CSS 类，新增交互或卡片时直接复用：

1. **`reducedMotion()`**：检查 `(prefers-reduced-motion: reduce)`；JS 触发瞬时 DOM 特效前先调用，命中则直接跳过。
2. **`trackSpotlight(event)` + `.dsse-spot`**：使用 `WeakMap`（`spotlightFrames`）+ `requestAnimationFrame` 将每帧多次 `pointermove` 合成为最多 1 次 `getBoundingClientRect()` 读取与 `--dsse-mx` / `--dsse-my` 写入，配合 `.dsse-spot::before` 绘制 `240px` 辐射聚光灯。
3. **`spawnRipple(container, event)` + `.dsse-ripple`**：在点击坐标生成点击水波纹，利用 `.unref()` 定时器在 `460 ms` 后自动 `.remove()` 清理 DOM。
4. **`spawnSparks(anchorEl)` + `.dsse-spark`**：在锚点元素中心迸发 `6` 颗微光粒子（交替 `data-tone="success"|"brand"`），`400 ms` 后自动移除且定时器 `.unref()` 不阻塞进程退出。
5. **通用样式态**：
   - `.dsse-morph`（视图切换时的柔焦浮入）；
   - `.dsse-qa-expand[data-sweep="true"]`（待展开状态下的 `conic-gradient` 流光提示环：颜色靠 `@property` 角度变量在渐变内部流动、形状零变形、环带贴按钮内部 `inset:0`，无外发光；用于工作台「快捷」「总结」「Git」折叠态）。

### 2.4 双重无障碍降级纪律

所有新特效必须同时满足 CSS 与 JS 两层降级（见 `client.js` `@media (prefers-reduced-motion: reduce)`）：
- CSS 层覆盖 `.dsse-monitor`、`.dsse-layer`、`.dsse-suggest` 下全部元素及其 `::before`/`::after`（动画/过渡压缩至 `0.001ms`），隐藏装饰性伪元素动画（`.dsse-spot::before`、`.dsse-pill::after`、`.dsse-queue[data-pending="true"]::after`、`.dsse-spark`、`.dsse-ripple`）。
- **关键区别**：承载状态信息的指示器不能整个抹掉，例如 `.dsse-qa-expand[data-sweep="true"]::before` 在 `prefers-reduced-motion: reduce` **与** `html[data-dsse-reduced-motion="true"]` 双层降级下都只写 `animation: none`、**保留一圈静态彩色环**（不再额外重画 `background`），让关掉动效的用户仍能看清「这里还有折叠内容」。

---

### 2.5 前景强调色只用 state-business-primary

1. **禁止把 `--dsw-alias-brand-text` 当作强调色。** 它是「品牌实心底上的前景色」：宿主默认主题里它是中性近黑/近白，`dsh-claude-style` 皮肤里它是纯白。用在浅色背景的文字、边框或聚焦环上，浅色主题下就是白字白底——Git 卡的提交 SHA 曾整行看不见。语义化的强调色是 **`--dsw-alias-state-business-primary`**（浅色 `rgb(65,118,230)`、深色 `rgb(122,170,255)`、`deepseek` 皮肤 `#4d6bfe`，兜底 `#2f4bd8`），宿主自己的蓝色强调与活动卡只用它。
2. **品牌实心底上的文字用 `--dsw-alias-label-primary-foreground`**，不要用 brand-text 反推前景。
3. 守门：`test/tokens.test.mjs` 断言 `client.js` 里 `--dsw-alias-brand-text` 的出现次数为 **0**。新增强调一律用 `state-business-primary` / `state-business-tertiary`，不要再造第二个蓝。

## 3 · 动效分级矩阵：哪些地方该做、哪些地方绝不做

| 级别 | 适用场景 | 推荐特效做法 | 仓库现例 |
| --- | --- | --- | --- |
| **Ⅰ 应该做**（高频直接反馈） | 用户主动悬停、点击、拖拽、切换页签、弹窗打开、复制成功 | 微浮缩放 + 边框/光柱亮起 + 图标轻歪、点击水波纹、成功粒子、滑块弹簧位移、内容 `.dsse-morph` | `.dsse-pill:hover`、`.dsse-row:hover`、`spawnRipple`、`spawnSparks`、`.dsse-seg-thumb` |
| **Ⅱ 克制做**（可消退状态提示） | 待处理队列、流式输出实时状态、折叠态待展开引导 | 柔和低频扫描或小圆点呼吸，**状态一结束立刻停止动画** | `.dsse-queue[data-pending="true"]`、`.dsse-speed[data-live="true"]`、`.dsse-qa-expand[data-sweep="true"]`、`.dsse-qa-del[data-confirm="true"]` |
| **Ⅲ 严禁做**（反模式与性能禁忌） | **1. SSE 增量刷新**<br>**2. 流式输出高频路径与幽灵提示**<br>**3. 会顶动他人坐标的布局动画**<br>**4. 不可交互/已失效条目** | 禁止后台刷新重播 `.dsse-rail[data-enter="true"]`；禁止在 `childList` 上做每 token 动画，**已定稿不做 `SuggestGhost` 流光或键帽呼吸**；禁止在按钮自身上做高度变化导致连点偏移；禁止给失效行加可点击悬停假象 | `entered` 仅随首次就绪/切会话触发；`test/client.test.mjs` 断言 `dsse-text-shimmer`/`dsse-key-breathe` 保持排除；`.dsse-row[data-status="missing\|invalid\|unresolved\|folder"]` 屏蔽光柱与图标倾斜 |

---

## 4 · 卡片布局规范与三档宽度适配

### 4.1 三档监视列宽度与拖拽契约（已随 `docs/47` 移除，仅作历史参考）

- 右侧监视列宽度源定义在 [`packages/ui-evolve/lib/gutter.js`](../packages/ui-evolve/lib/gutter.js)：
  - `MONITOR_MIN_WIDTH = 220`、`MONITOR_DEFAULT_WIDTH = 300`、`MONITOR_MAX_WIDTH = 460`
  - `MONITOR_WIDTH_TIERS = Object.freeze([220, 300, 460])`，由 `snapMonitorWidth(asked)` 执行最近档位吸附。**中间档必须等于默认宽度**（`monitorWidth` 默认 `300`、`MONITOR_DEFAULT_WIDTH = 300`）：中间档曾为 `340`，于是 `snapMonitorWidth(300)` 把一个没人拖过的列拉宽到 340（DEF-20261206-monitor-tier-default）。平局中点是 260 / 380，向宽档解。
- **所有新布局必须在 `220 px` 最窄档下成立**：
  - 扣去 body 水平内边距 `10px × 2` 与卡片边线 `2px` 后，**卡片内部可用净宽仅 `198 px`**；
  - 卡片标题（`.dsse-card-title`）、计数（`.dsse-head-stats`）、长文件名（`.dsse-name`）与胶囊名必须配合 `min-width: 0` + `overflow: hidden` + `text-overflow: ellipsis` + `white-space: nowrap`；
  - 工具/胶囊容器禁止定死大于 `198 px` 的不可折行宽度，优先采用 `flex-wrap: wrap` 或自适应 Grid。

### 4.2 上下双区结构（已随 `docs/47` 移除，仅作历史参考）

1. **吸顶顶部主卡（`.dsse-col-top` > `.dsse-col-card.dsse-spot`）**：
   - **第一行 `.dsse-top-row`**：左侧为高频/动作入口（`.dsse-queue` 待审建议）与「沉淀为技能」图标按钮，中间靠 `margin-left: auto` 的状态徽标（`SpeedBadge`）隔开右侧工具图标（设置），**变化宽度的数字绝不能插在两个固定点击按钮中间**。**顶栏没有刷新按钮**（`docs/46`）：面板自己会重读（SSE + 分钟兜底 + Git 卡自带 `.dsse-git-refresh` + 候选审核自带重试），出错时在错误横幅右侧给一个「重试」（`.dsse-error-retry` → `load(false, true)`），正常态零占宽。
   - **窄列收敛与提示层叠**（`docs/46` §4.1）：
     - `.dsse-monitor[data-narrow="true"]` 下 `.dsse-propose-wrap` 与 `.dsse-settings-open` 整体隐藏；220px 档顶卡净宽 178px，实测溢出 **0px**（只留队列按钮与速度胶囊）。
     - 「沉淀为技能」的提示 `.dsse-propose-note` 锚定**整条 `.dsse-top-row`**（`.dsse-propose-wrap` 为 `position: static`，包含块上移到行），因此不会向左越出卡片被 `.dsse-monitor-body` 的 `overflow-x: hidden` 裁掉；
     - `.dsse-col-top .dsse-top-row { z-index: 3 }` 抬过同级 `.dsse-top-switch` 的 `z-index: 2`：两者都由 `.dsse-spot > * { position: relative; z-index: 2 }` 赋成层叠上下文，**同值时 DOM 靠后者胜出**，提示自己的 `z-index: 4` 只在行内有效，不抬行就永远被切换栏压住。聚光层规则本身不动，也绝不引入 `container-type`/`transform`/`filter`/`will-change`。
   - **第二行 `.dsse-top-switch`**：左侧为互斥视图分段开关（`总结 | 快捷 | Git`），右侧为 `.dsse-top-actions`。操作按钮按当前激活子视图动态精简，共用的折叠开关 `.dsse-qa-expand`（切至总结时叠加 `.dsse-recap-expand`，切至 Git 时叠加 `.dsse-git-expand`）在可折叠且未展开时点亮 `data-sweep="true"`。
     - **顶栏必须用专用的紧凑三段器 `.dsse-top-seg`**（`min-width: 0`、`padding: 2px 7px`、字号 `max(.78em, 11px)`，三段合计约 104 px），**不能复用设置弹窗的 `.dsse-seg-3`**：后者 `min-width: 162 px` 是按 560 px 弹窗写的，而 220 px 监视列扣掉面板/卡片内边距与边线后，顶卡内部净宽只有 178 px。
     - 三段互斥是**同一个槽位**的三个值（`topCard`），不是三张可以同时出现的卡：非 `recap` 值一律派生 `panelSummary = false`（见 `docs/42` D1-A），且 `Git` 卡卸载即停止 `/git` 流量。
     - **窄宽度取舍用属性信号，不用容器查询**：`.dsse-monitor[data-narrow="true"]` 由 JS 在渲染时按 `monitor.width <= 245` 写入（拖宽同步），用它隐藏 `.dsse-qa-count`、`.dsse-git-breakdown`、`.dsse-git-fdir`。**禁止在 `.dsse-monitor` 上写 `container-type`**：它会开启 layout containment，让监视列成为所有 `position: fixed` 后代的包含块，而三个 `Modal`（`.dsse-layer`：设置 / 候选审核 / 快捷编辑）与活动卡浮层（`.dsse-act-popover`）都渲染在这棵子树里且没有 portal，真机上会被挤进 220–300 px 窄列或飞出屏幕。被隐藏的只能是次要文字，`N 处变更 / +N -M` 在 220 px 下必须仍然可读且零折行。
     - Git 卡的三行结构（仓库+位置徽标 / 分支+同步胶囊 / 变更汇总或最近提交）见 `docs/42` §4 D2-A–D5-A；展开区封顶 `220 px` 自滚动，文件行与提交行只读，底部两个按钮**只填草稿、不发送**。
2. **下半区（`.dsse-monitor-body` > `.dsse-rail[data-embedded="true"]` > `.dsse-cards-region`）**：
   - 顶栏卡 `.dsse-col-top` 为 `flex: 0 0 auto`；`.dsse-cards-region` 是 `flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: 8px; overflow-y: auto`，**区域自己就是滚动容器**；所有 `position: fixed` 浮层（技能浮层、归档弹窗、候选审核、设置、Git 弹窗）一律留在区域之外，绝不被裁剪。
   - 卡片在区域内按 `data-density` 取权重（`docs/46` §4.2）：`flex: var(--dsse-grow, 0) 1 auto; min-height: var(--dsse-floor, 29px); max-height: var(--dsse-cap, none)`，内部列表 `flex: 1 1 auto; min-height: 0; overflow-y: auto`；权重由 `CORE_CARDS` 描述符以**内联自定义属性**写入（唯一真源，可单测），手动「展开全部」时该卡临时 `grow: 3` + `cap: none`，收起即恢复数据档位。卡片自身**不做 `max-height` 过渡**（与 Flex 分配打架会抖）。
   - **核心卡片非隐藏**（`docs/46` §4.3）：`hideWhenEmpty: false` 的三张核心卡（代理与任务 / 产出文件 / 技能与 MCP）空态渲染 **29px 纯单行标题行**（只有标题 + 右侧 `0` + 卡头操作如「归档」，不画正文、不画分隔线），`data-density="empty"`、`flex-grow: 0`；`hideWhenEmpty: true` 留给未来次要卡片（空则整卡不渲染）。`showActivityCard === false` 时活动卡仍按用户设置直接卸载（零 `/activity` 请求）。
   - 渲染顺序即优先级：**① 代理与任务 → ② 产出文件 → ③ 技能与 MCP**。
3. **监视列的显示条件是「当前页面有会话体」，不是 `data-content-phase`**：
   - 会话页、正在打开的会话页、**新会话 hero 页**都画监视列；新会话页的「建议」队列与快捷卡正是开始工作前要看的内容。
   - 插件、MCP 管理器等没有 `[data-conversation-content]` 的页面一律不画，并且必须把 `--dsse-monitor-reserve` 与 `data-dsse-monitor` / `data-dsse-turn-rail` 归零，不能留下一条看不见的 300 px 缩进。
   - 离开会话时宿主会把 `[data-slot="main"]` 下的整棵子树替换掉，任何挂在旧子树里的 observer 都会一起失效；页面级 observer 必须挂在**稳定外层 slot**（不超过 app frame 的最高 `data-slot`），只监听直接子节点（`subtree` 会在每个流式 token 上触发）。
   - 正文的 `ResizeObserver` 必须在每次测量时重新指向**当前**的 `[data-conversation-content]`；宿主换页/换会话后继续盯旧节点会让列宽停在旧几何（DEF-20261206-monitor-page-lifecycle）。
   - 右栏打开状态读两个信号：旧宿主的 `data-rightbar-collapsed` 缺失，或新宿主的 `data-dsh-header-rightbar-open` 存在；任一成立都让监视列让位。

### 4.3 三种标准高密度正文模板

| 模板类型 | 代表卡片 | 关键几何参数 | 默认折叠门槛 |
| --- | --- | --- | --- |
| **流式胶囊流**（`.dsse-pill-flow`） | 技能与 MCP | `gap: 4px`，单枚 `.dsse-pill` 最小高 `24px`，圆角 `999px`，图标 + 单行缩略名 + 紧凑徽标 | `SKILLS_FOLD_COUNT = 6`，折叠态 `.dsse-pill-wrap` 高 `66px` |
| **高密度单行列表**（`.dsse-files`） | 产出文件 | `.dsse-row` 最小高 `28px`（对齐官方 `[data-session-panel-row]`）、`.dsse-group` `gap: 3px`、`.dsse-files` `padding: 2px 0`，文件大小常态靠右占位、悬停隐退让位给 `.dsse-row-actions` | `FOLDED_FILES = 7`，折叠高度 `calc(7 * 28px + 6 * 3px + 6px)`（`220px`，7 行完整露出并留 2px 余量防亚像素裁切），展开上限 `FILE_LIST_MAX_PX = 310px` |
| **自适应图标格**（`.dsse-qa-grid`） | 快捷操作 | `grid-template-columns: repeat(auto-fill, minmax(48px, 1fr))`，`48px × 48px`、`gap: 4px` | 默认 1 行 `48px`，展开上限 4 行 `204px` |

### 4.4 标准 `Card` 外壳与全宽渐隐准则

- **头部固定，不放悬浮底角遮挡按钮**：下层卡片的折叠开关使用头部右侧常驻 `.dsse-head-toggle`，保证展开与收起前后鼠标坐标完全不动、且不遮挡列表最后一行内容。
- **`flush: true` 全宽渐隐**：凡内容存在折叠与底部渐变遮罩（`::after`）的卡片，**务必**传入 `flush: true`（`data-flush="true"`），把内边距 `6px 8px` 放在内部的滚动/裁剪包裹器上，令 `::after` 渐隐渐变左右贴齐卡片边线 `left: 0; right: 0; bottom: 0`，杜绝内容区域与边框之间出现内部“白条”错层。

### 4.5 设置与候选审核弹窗规范（docs/37 落地）

**设置弹窗（`.dsse-settings-dialog`）**

- 几何：桌面 `560 × 440 px` 一屏；`@media (max-width: 560px)` 折叠为顶部 3 段导航，宽度 `400 px`。左栏固定 `144 px`，共享 `.dsse-nav-pill` 激活滑块。
- 分类只有三项：`外观` / `智能辅助` / `快捷操作`；支持非输入状态下按 `1/2/3` 切页。页签内容常驻 DOM，用 `hidden` 隐藏，避免切换时重复挂载/读配置。
- 每一行是 `44 px` 单行（`.dsse-srow`：左标题 + 右控件），全窗最多两处必要短注。开关统一 `data-setting` 标识，测试按语义选择，不按位置。
- 模型选择使用可搜索、按 provider 分组的 Popover（`.dsse-combo`），禁止退回原生 `<select>`；模型行位于可滚动面板末行，Popover 向**上**展开（`transform-origin: bottom right`），避免被面板裁剪；`Esc` 只收起 Popover。
- 打开弹窗必须重新 `GET /config` 与 `/models`；分栏几何由宿主 `SessionPanel` 负责，设置里**不再有 `monitorWidth`**，保存后也不需要同步任何列宽。
- 底栏：左侧 `部分设置重启后恢复`，右侧「恢复默认」（2.5 s 原地二次确认）+「完成」。保存回执 `.dsse-status` 轻显 1.4 s；失败时对应行 `240 ms` 微震并回滚到 `confirmedConfig`。

**候选审核弹窗（`.dsse-review-dialog`）**

- 几何：`820 × 560 px`；三栏头部（标题 + 待批数 / `全部|待批|失效` 分段器 / 状态 + 关闭），左栏队列 `256 px`。
- 列表每行两行：语义状态点（新建实心品牌点、修订空心环、等待定稿琥珀点、失效淡灰点）+ 等宽技能名 + 相对时间；第二行单行截断描述。禁止重复的灰色状态胶囊。
- 右栏是唯一视觉记忆点：`规程 | 证据` 双视图；规程用零依赖安全 DOM Markdown（标题、有序/无序列表、行内代码、围栏代码 + 复制），**严禁 `innerHTML` / `dangerouslySetInnerHTML`**。
- 键盘：非输入状态 `↑↓` 切换（循环）、`/` 聚焦搜索、`Esc` 先让搜索框失焦再关弹窗。
- 决策：`忽略/移除失效` 按钮原地 2.5 s 变红二次确认，按钮坐标不变；写入成功后列表项 `190 ms` 折叠退场（`grid-template-rows: 1fr -> 0fr` + `translateX(-10px)`）再移除；队列清空显示「全部候选已处理」。
- 后端拒绝（证据门失败）时底部按钮区水平微震，头部右侧显示原因。

**动效与偏好**

- 新增动效一律 `140–220 ms`，最长不超过 `240 ms`；`prefers-reduced-motion` 与面板内 `reducedMotion` 取并集：根属性 `html[data-dsse-reduced-motion="true"]` 与四个根节点（`.dsse-monitor`、`.dsse-layer`、`.dsse-suggest`、`.dsse-ghost`）的 `data-reduced-motion` 同时可读。
- `panel-prefs.json` 只保存无宿主设置行的纯 UI 偏好：`topCard`、`showSpeedBadge`、`suggestSurface`、`reducedMotion`；其余键仍走进程内 override。`showActivityCard` 已随 `docs/47` 删除（活动行与后台任务由官方零轮询推送流负责）。

### 4.6 「代理与任务」活动卡（docs/38 落地；已随 `docs/47` 移除，改由官方活动行 + `activity.item.details` 增强）

**位置与去框**

- 卡片插在 `.dsse-rail` 吸顶顶部卡之后、`技能与 MCP` 之前；空列表或 `showActivityCard: false` 时整卡返回 `null`（0 占位）。
- 去框：18×18 无边框图标位 + `6px` 语义状态点 + `1px` 发丝分隔线；停止态压成单行 `min-height: 26px`。不做状态文字胶囊、不做工程术语。
- 图标位动效：子代理活跃为轨道弧旋转（1.4s linear），后台任务活跃为脉冲呼吸环（1.8s）；停止态立刻停动画。

**配色与 Token**

- 全部颜色走宿主 `--dsw-*` 并带兜底色。警告色 **必须** 用 `--dsw-alias-state-warn-primary`（宿主没有 `--dsw-alias-state-warning-primary`）；品牌 `--dsw-alias-state-business-primary`、成功 `--dsw-alias-state-success-primary`、错误 `--dsw-alias-state-error-primary`。
- 轨道/进度条只用 `transform` / `width` / `opacity`；HTMLElement 上禁止 `innerHTML`，子代理正文走零 `innerHTML` 的安全 DOM Markdown（JSX 节点），思考片段、日志与工具芯片为 JSX 文本节点。

**交互与浮层**

- Hover 行 `150ms` 开、移出 `180ms` 关；浮层固定定位在列左侧，宽度 `260–360px`，头部 `36px` 纯图标栏（打开会话 / 钉住 / 关闭）。移入浮层取消关闭，移出重新计时。
- 点击子代理走 `uiWorkspace.openSession(address)`，右侧小图标走 `sidebarRight.openResource(dsh-resource://subagentchat/session/...)`；外部子代理不提供本地跳转。
- 点击后台任务钉住浮层；底部纯图标 `■` 第一次只进入 `2.5s` 二次确认（原地变红 `■ 确认`），第二次才调用 `jobs.kill(sessionId, jobId)`，无该服务时回退 `POST /activity { op: 'kill' }`。
- 流式区显示 reasoning（左侧 2px 发丝引用）、正文与闪烁插入符；用户上滚时出现「回到底部」纯图标按钮。

**省流与降级**

- `/activity` 在列表非空时用 `after=<revision>` 长轮询；列表为空时停止长轮询，改为 `5s` 普通读。`document.visibilityState === 'hidden'` 时中止在途请求并停止计时器，回到前台立即刷新。
- `/activity-stream` 仅在 Hover 或钉住时按需拉取（活跃项每 `500ms` 轮询，已停项仅首拉一次）；关闭浮层或 `document.visibilityState === 'hidden'` 时立即 abort 停拉，回到前台恢复。
- `reducedMotion` 或 `prefers-reduced-motion` 下冻结轨道/脉冲/插入符，但保留静态品牌指示环。

**进度语义（docs/39 增量）**

- 有确定进度条时，主行右侧与浮层不再重复 `%`：主行右侧显示 `rateText · ~ETA`，副行优先 `label · current/total`（无 `label` 时 `current/total`）→ `label · transferredText`（无 `label` 时 `transferredText`）→ `label` → 最新清洗行；浮层左 `current/total`/字节比/阶段，右 `rate · ~eta`。
- 停止态只按 FIFO≤10 保留，**没有 10 分钟 TTL**；规则必须镜像宿主 `JobListAction`：普通前台 `bash`/`pwsh` 满 `1.5s` 才临时显示，宿主 `removed` 一到立刻移出、不留历史；只有真后台任务（显式 `run_in_background: true`、超时 `promoted`、`workflow`、`pty-send`）与子代理常驻 FIFO。显式后台从注册第 0ms 起显示并跳过防抖。
- 冷回填只恢复真后台：`job/settled` 仅在持久化日志存在 `run_in_background: true` 的 `tool/call` 或 `started`/`moved to background job` 的 `tool/result` 标记时回填；普通前台 shell 命令无论跑多久都不回填。子代理由 `subagent/catalog` 回填。
- 进度表现（docs/41 增量）：确定进度的后台任务用**整行背景填充**表达进度——行根节点 `data-determinate="true"`，背景层 `.dsse-act-bg` / `.dsse-act-bg-fill` 以品牌主色 `color-mix` 11%→19% 由左向右铺满（行底另有 5% 同色轨道），右缘保留 `1.5px` 前沿亮线；Hover / 钉住的左侧浮层保留自己的 `3px` 细进度条 `.dsse-act-pop-bar`。L3 无分母任务、子代理与停止态历史行**不画**背景填充（`data-determinate="false"`、无 `.dsse-act-bg`），避免伪进度。
- 进度条色态：`stopping`/OSC 4 为 `warning`，`failed`/OSC 2 为 `danger`；行背景填充与浮层细条使用同一 `activityBarTone`，且 reduced-motion 下背景填充宽度不做过渡。
- 解析按 `channel` 隔离，`gapBefore` 重置对应通道；`\r` 原地刷新只作为瞬态帧，不进入 60 行永久日志；F1–F6 覆盖 `tqdm`/`curl`/`wget`/`ffmpeg`/构建器与裸百分比，F6 对统计词与抖动有门控。

**子代理正文的安全 Markdown 渲染（2026-12-11）**

- 浮层里子代理的正文走 `client.js` 既有的零依赖渲染器 `renderMarkdownNodes(body, { compact: true })`（与候选审核弹窗同一份），**全程零 `innerHTML` / `dangerouslySetInnerHTML`**：标题、段落、有序/无序列表、加粗/斜体、行内代码、围栏代码块、引用块、分隔线都是带文本子节点的 React 元素，模型输出里的标记只会画成字、不会执行。
- `compact: true` 只影响围栏代码块：不画复制按钮，改为 `.dsse-act-pop-code`（`overflow-x: auto; max-width: 100%; min-width: 0`），长行横向滚动而**不撑破 260–360px 浮层**；浮层正文容器 `.dsse-act-pop-prose` 同样 `min-width: 0` + `overflow-wrap: anywhere`。
- 流式半截输出必须优雅降级：未闭合的代码围栏一直读到当前已到达的末尾、不会抛错也不会吞掉后续内容；未闭合的 `**` / `*` 保持为普通文本；`live === true && phase === 'writing'` 时 `.dsse-act-pop-caret` 仍跟在最后一个块之后闪烁。
- 颜色一律 `--dsw-*` + 显式兜底色（代码底 `--dsw-alias-bg-layer-2`、描边 `--dsw-alias-border-l1`/`l2`），**禁用 `--dsw-alias-brand-text`**。

**已结束项的零耗时隐藏规则（2026-12-11）**

- 宿主重启后的冷回填会传 `finishedAt: null`（后端不再伪造 `finishedAt === startedAt`），旧载荷也可能没有 `startedAt`。前端统一用 `activityFinishedDuration(item)` 判定：**已结束项**（`live === false`）在 `finishedAt` 非有限数字、或 `startedAt` 非有限数字/≤0、或 `finishedAt - startedAt < 1000`（格式化会落成 `0s`）时返回 `''`，**列表与浮层都不画时间**——`0s` 说的是「没花时间」，真相是「没人计时」。
- 横扫范围：`activityMetric()`（子代理行与已结束任务行）与浮层底部 `footMeta`。浮层底部在耗时为空时只显示 `detail`；两者皆空时整个 `<span>` 不渲染，**严禁出现孤立的 ` · ` 分隔符**。
- 运行中项（`live === true`）与真实耗时 ≥ 1s 的已结束项照常显示用时。

### 4.7 Git 卡写操作浮层（docs/43 落地）

- **四个浮层共用 `GitDialog`**：分支选择、新建分支、脏树确认、提交或推送。结构是 `.dsse-git-layer`（`position:fixed;inset:0;z-index:60` 的遮罩 + 居中 flex）内嵌 `.dsse-git-dialog`，几何为 `width:min(420px,calc(100vw - 32px))`、`max-height:min(560px,calc(100vh - 32px))`，正文区 `overflow-y:auto;min-height:0` 自行滚动。**没有 portal**，因此从渲染点到 `.dsse-monitor` 的祖先链上禁止 `container-type` / `transform` / `filter` / `will-change`（前三者都会成为 `position:fixed` 的包含块，220 px 窄列里弹窗会被压进列宽或飞出视口）。
- **忙碌锁**：`write !== ''`（任一 `/git/*` 在途）时遮罩点击与 `Esc` 都不关闭弹窗，所有动作按钮 `disabled`，正在跑的按钮文案变「切换中… / 提交中… / 推送中… / 审查中…」，避免半途切走留下未归位的 stash 或半提交。
- **分支名双端同规**：前端 `branchNameProblem` 只做即时的「不能包含 …／路径段不能以 .lock 结尾」提示，唯一裁决仍是后端 `validateBranchName`；前端规则放宽只影响提示，不影响安全。
- **分支行可达性**：行是 `role="button"` + `tabIndex=0` + Enter/Space 触发，当前分支行 `cursor:default` 且点击无动作；行内「复制」按钮 `stopPropagation`，避免复制同时切分支。
- **提交说明只有两种来路**（docs/43 D7）：自己写，或留空点提交时由服务端自动生成。弹窗里**不再有** `✨ AI 生成` 按钮——按钮与「留空自动生成」是同一件事的两个入口，留着只会多一步选择。
- **AI 自审要二次确认、后台进行、结论回 leader**（docs/43 D6/D8）：按钮文案「AI 自审」；点击先弹确认（「即将启动一次性子代理进行代码审查」，说明消耗 token），确认后派发并提示「已派发 AI 自审子代理，完成后会回到本对话」。**不打开** `subagentchat`、不切会话，leader 留在原对话；子代理结束由宿主 `delivery:'parent'` 的 settlement 通知把摘要与结论发回本对话。
- **审查运行期只订阅宿主状态表**（`docs/47`）：派发后到结算之间订阅 `uiSession.sessionStatus`，读 `reviewLive.childId` 的 `running`；子代理尚未进入状态表时，**仅在 `reviewLive !== null` 期间**用 `GET /subagent-preview` 轻查，**连续三次查不到**才视为结束（目录列出有延迟，第一次为空不代表已结束），一旦见过 `running` 再转为非运行即停表。**不轮询 `/git`**，卡片自身的 15s 兜底轮询不受影响。**`/activity` 与 `/activity-stream` 路由已删除**，不再存在活动列表轮询。

### 4.8 技能自进化 v2 交互（docs/45 Phase 1 落地）

**术语去重与主动沉淀**

- 顶栏候选入口的 `title` 是「技能候选」，`aria-label` 是「建议 技能候选」——**必须包含可见文字**（WCAG label-in-name），所以名字以「建议」开头而不是替换它。灰带折叠行改为「N 条快捷方式建议，点击展开」，两处不再同名。
- 「沉淀为技能」是**仅图标**按钮 `.dsse-top-propose`（26×26，`title="将当前对话沉淀为技能"` + `aria-label`）：220px 档顶卡净宽只有 178px，**不得**为它加文字。调用 `POST /api/ui-evolve/propose { agent }`——路由只往下一步塞 hint，**前端绝不自己造候选**。
- 反馈是内联 `.dsse-propose-note`（绝对定位、`pointer-events:none`、2.4s 自动消失），按 `status` 映射：`published`→「已请模型提炼技能」、`duplicate` / `exhausted` / `held` / `off` 各自一句中文；**不弹窗、不阻塞**。灰带编辑态的 `.dsse-qa-agent-propose` 传 `{ agent, skill: <shortcut id 或 label> }`，把快捷方式升级成技能。

**无黑洞的 Diff 审批状态机**

- 状态只有四个：`pending → applying（本地在途）→ applied / failed`。**删除**客户端内存的 `staged` 与「等待定稿」文案：一切以服务端持久化的 `stage` 为准，刷新/换页后一致。
- 动作防竞态抄 Qoder：行在请求发出时进 `pendingIds`（**Set**，不是单个 id），`finally` 里无条件移除；任何失败都不会留下永久转圈。
- 详情页签 `规程 | Diff | 证据`（`data-tab`）；`previewDiff` 非空或 `operation === 'patch'` 时 Diff 页签高亮。diff 用 `.dsse-diff-line[data-kind="add|del|hunk|ctx"]`，新增/删除行用 `color-mix` + `--dsw-alias-state-success-primary` / `--dsw-alias-state-error-primary`（带兜底色），**零 `innerHTML`**。
- 四态动作：`pending`→「批准落盘」+「忽略」；`applying`→「写入中…」禁用；`applied`→「已落盘」徽标 + 「撤销本次写入」（`POST /skills/rollback { entryId }`）+「存为快捷方式」（`POST /quick-actions` `op:add`）；`failed`→后端规范错误码（`not-found`/`stale`/`locked`/`patch-mismatch`/`conflict`/`refused`/`write-failed`）映射成一句话 + 「重试」。前端**不自己编错误码**。
- `pending` 计数只统计 `stage === 'pending'` 且非 stale 的行，与服务端 `pendingCandidates` 对齐；`applied` / `failed` 行留在列表里（要能撤销与重试），但不再算待批。

**技能胶囊生命周期浮层**

- 技能胶囊由静态 `div` 改为 `button`（`.dsse-pill[data-clickable="true"]`，`aria-expanded` + focus-visible 描边）；MCP 胶囊保持不可点。`.dsse-skill-counts` 只画**已经读过**的生命周期分布。分栏宽度由宿主 `SessionPanel` 负责，**不再有 `.dsse-monitor[data-narrow="true"]` 窄列隐藏规则**（该根节点已随 `docs/47` 删除）。
- 浮层 `SkillPopover` 复用活动卡的 `.dsse-act-popover` 几何（`position:fixed`、260–360px、列左侧、视口夹取），并**显式 `animation-fill-mode:backwards`**。**祖先链禁止 `container-type`/`transform`/`filter`/`will-change`**（无 portal）。
- **严格按需**：只有点开浮层才 `GET /api/ui-evolve/skills`，30s 客户端缓存，写操作后立即失效；**平时零请求，`/panel` 零新增字段**（`docs/28` §4 第 8 条）。
- 内容：所有权徽标（自进化/外部）+ `stage` / `maturity` 徽标 + 描述 + `modelInvocable` + `paths` 触发胶囊 + `uses/views/patches`、`helpful/harmful`、`confidence`；底部 👍/👎（`aria-pressed` + `title`）、👎 展开 3 个预设原因 chip + 可选备注（**全部留在浮层内，不写输入框、不进对话流**）、置顶/降权/锁定三个治理开关（乐观更新 + 失败回滚，`POST /skills/rank`）、自有技能且 `recentLedger` 非空时的「撤销上次变更」（二次确认 → `POST /skills/rollback`）。`Esc` 关闭并把焦点还给触发胶囊，点击外部关闭。

**技能自进化 v2 Phase 2 增量（`docs/45` §4.2 冻结契约）**

- **候选来源徽标**：候选列表行与详情头部的 `.dsse-src-badge`（`aux-review`→「自动复盘」、`panel`→「主动沉淀」、`foreground`→「对话提炼」；字段缺失时不渲染）。只加文字与描边，不动行高。
- **跨会话验证卡片**：详情「证据」页签顶部固定一张 `.dsse-xev`，先答「这条经验在别的会话里站不站得住」，再列当前会话引文（现有 `.dsse-ev-list` 结构不变）。`verdict` 五态文案固定：`strong`→「跨 N 个历史会话证实」、`moderate`→「发现 N 个相关历史会话」、`contradicted`→「发现 N 处历史矛盾（请谨慎审阅）」、`single-session`→「仅当前会话提炼」、`unavailable`/缺失→「未检索到其他历史会话」；`snippets` 最多 5 条，每条带 `outcome` 徽标 + 120 字符截断摘要。跨会话片段是**别人会话**的内容，同样禁止 `innerHTML`，一律 React 文本节点。
- **技能浮层「归档」**：只对 `owned === true && locked !== true` 渲染可点按钮；外部技能或已锁定技能渲染禁用按钮并用 `title` 说明原因（外部技能不归本插件管理 / 已锁定需先解锁）。二次确认：文案「归档」→「确认归档（移入 .archive/，可恢复）」，**2.5s 自动复位**，确认后 `POST /skills/archive { name }`；成功后失效 `/skills` 缓存并重读（归档技能会离开活跃列表，必须以服务端为准），内联提示「已归档到 `.archive/`，可在归档箱恢复」。
- **「技能与 MCP」卡头归档入口**：`.dsse-archive-open`（`data-action="open-archive"`，`title`/`aria-label` = 「已归档技能与清理治理」），与折叠开关并排放在 `.dsse-card-actions` 里；`data-narrow="true"` 时隐藏文字只留图标，保住 178px 净宽。**卡头本身不发任何请求**，只有点开弹窗才 `loadSkillsMeta({ force: true })`。
- **「技能归档与治理」弹窗**：复用候选审核弹窗的 `Modal` 容器（`Esc` 关闭 + 焦点归还，祖先链零 containment）。顶部概览条画 Curator 计数（`active`/`stale`/`archived`/`pinned`/`locked`）与上次巡检时间（无则「尚未运行，首跑将延迟保护」）；治理操作栏是**纯确定性、零模型调用**的：「预览清理（dry-run）」→ `POST /skills/curator-run { dryRun: true }` 行内列出拟标陈旧 / 拟归档 / 受保护豁免，并明写「仅预览，未修改磁盘」；「执行清理」二次确认后 `{ dryRun: false }`，执行后失效缓存、重读列表并汇报本次归档数。已归档列表空态文案固定：「暂无已归档技能（仅本插件自进化技能在长期未用后移入 `.archive/`，手写/置顶/锁定技能永久豁免）」；每行 `name`/`description`/归档时间与原因/历史 `uses` + 「恢复」按钮（`pendingIds` 防重入 + `finally` 解锁，`POST /skills/restore { name }`；撞名等失败只显示后端错误文案，**不删行**）。

### 4.9 顶栏收敛与卡片动态自适应高度（docs/46 落地；`CORE_CARDS` / `panelLayout` 已随 `docs/47` 移除）

- **两个遗留 Bug**：
  - 「沉淀为技能」提示被切换栏遮挡 = 层叠上下文陷阱（`.dsse-spot > *` 把两行都赋成 `z-index: 2`，同值时 DOM 靠后者胜出）+ 窄列左缘被 `overflow-x: hidden` 裁掉；修法是 `.dsse-col-top .dsse-top-row { z-index: 3 }` 与 `.dsse-propose-wrap { position: static }`（提示改锚整行）。同一行修复同时解除候选审核弹窗（`.dsse-review-root` 是 `display: contents`，其 `.dsse-layer` 落在 top-row 的上下文里）被压制的隐患。
  - 220px 顶栏溢出 = 五子元素实测 258.3px > 净宽 178px；**删刷新 + 窄列隐藏「沉淀为技能」与「设置」后实测 160.3px、溢出 0px**（三位数角标最坏 170.3px 仍不溢出）。300px 档删刷新后余量 31.7px。
- **删除顶栏刷新按钮**（D-254 清理纪律）：`client.js` 中的按钮、`refreshSpin` / `refreshTimer` 状态与清理、`.dsse-refresh` 旋转 CSS 全部清零；`dsse-spin-once` 关键帧与 Git 卡自带 `.dsse-git-refresh` 保留。面板自愈路径不变（其余调用点全是 `load(true, true)`）；候选审核两处「刷新后重试」文案改为「重新打开候选列表后重试」；**错误横幅右侧新增「重试」**（`.dsse-error-retry` → `load(false, true)`，正常态不渲染）。
- **统一动态高度（方案 C，零 `ResizeObserver`）**：`.dsse-cards-region` 包裹三张核心卡，权重来自 `CORE_CARDS` 描述符（纯数据，`module.exports.panelLayout` 导出，可单测）：

| 顺序与卡片 | `hideWhenEmpty` | `live` | `settled` / `normal` | `empty` |
| --- | --- | --- | --- | --- |
| 1 代理与任务 | `false` | 有运行中项：`grow 3` / floor `89px` / cap `none` | 全已结束：`grow 1` / floor `59px` / cap `176px` | `grow 0` / `29px` |
| 2 产出文件 | `false` | 本轮有新增：`grow 2` / floor `107px` / cap `310px` | 仅更早文件：`grow 1` / floor `55px` / cap `198px` | `grow 0` / `29px` |
| 3 技能与 MCP | `false` | — | 有胶囊（`normal`）：`grow 1` / floor `59px` / cap `480px` | `grow 0` / `29px`（卡头「归档」常驻） |
| 未来次要卡片 | `true` | — | — | 不渲染 |

- **档位由数据推导**：`activityDensity(items)`（有 `activityLive` 项即 `live`）、`filesDensity(delivered, fresh)`、`skillsDensity(items)`；`cardWeights(descriptor, density, expanded)` 负责手动展开覆盖；`cardStyle(weights)` 写成 `--dsse-grow / --dsse-floor / --dsse-cap` 内联自定义属性。
- **核心卡空态占位**：空态只画 29px 标题行（实测 30px，含边线），不画正文与分隔线；三卡全空时整列仍有稳定形状，顶栏与卡头操作（「归档」）不再随数据消失。
- **红线**：区域内卡片只改 `flex` / `min-height` / `max-height` / `overflow`，不引入 `container-type` / `transform` / `filter` / `will-change`；浮层全部留在区域外；`/panel` 零新增字段；空态仍零 `GET /skills`（归档弹窗未点开时）。

---

## 5 · 新增卡片部件的设计思路与落地模板

当你准备在面板中新增一块卡片功能时，严格按下面四步推进：

### 第 0 步：先过准入与落位决策（先于写代码）

1. **走 `docs/27` §7 四问**：归属哪个包、是否有现成先例、是否给每轮/每事件增加额外路径、量化验收标准是什么。
2. **决定它放在哪一层**：
   - **能并入既有卡片分组或顶栏切换就不要单开新卡**：监视列默认首屏空间极其宝贵（300 px 宽桌面视口通常只能舒适容纳「顶卡 + 2 张紧凑卡片」）；若信息与已有主题同源（如更细分的文件状态、工具子统计），优先做成现有卡片内的子分组（`.dsse-group`）或顶卡内部状态。
   - **只有满足三项独立性才单建一张下层 `Card`**：有独立生命周期/关闭开关、数据量可动态折叠、与现有「总结/快捷」「技能/MCP」「产出文件」语义正交。
3. **不触发热路径放大**：禁止因新卡片增加对宿主状态目录的全量扫描、禁止在 SSE 流式 token 期间每秒读写文件，载荷预算须经 [`docs/28-性能审查手册.md`](./28-%E6%80%A7%E8%83%BD%E5%AE%A1%E6%9F%A5%E6%89%8B%E5%86%8C.md) 与 `node scripts/perf-budget.mjs` 守卫（参见 `scripts/perf-budget.mjs` 实测预算）。

### 第 1 步：先画状态机与会话生命周期

新卡片组件必须在实现前明确四种状态的表现：
1. **未就绪 / 无内容**：返回 `null`，绝不提前画空白占位框；
2. **精简折叠态**（默认态）：控制首屏垂直占用 ≤ 2–4 行，超限由尾部全宽渐变引导 + 头部 `.dsse-head-toggle` 展开，且只有真的超出上限才渲染 `.dsse-head-toggle`；
3. **展开滚动态**：设好明确的 `max-height` 滚动封顶（如 `<= 320px`）与 `overscroll-behavior: contain`，防止一张超长卡片把其余卡片推离视口；
4. **错误 / 不可用态**：不可点条目置 `cursor: default`、降灰（`--dsw-alias-label-tertiary`）并屏蔽 hover 微动效；破坏性操作（删除/清空）复用 `2500 ms` 原地二次确认 + 组件卸载/切会话清理定时器。

**切换会话必清清单**：在分栏组件内随 `sessionId` 变化时，重置展开态/编辑态/临时菜单 `menuFor`/确认态定时器，防止上一会话的 UI 残影带进下一会话（`Cards` 组件已随 `docs/47` 删除，状态现在由各原生分栏自己持有）。

### 第 2 步：标准卡片 JSX + CSS 复用模板

新部件不再自建卡片外壳（`Card(props)` 已随 `docs/47` 删除），而是**注册为官方 `SessionPanel` 的自定义分栏**，外层容器、折叠与拖拽排序全部交给宿主：

```js
// 1) 注册分栏与它的标题行尾控件（见 §0 的槽位表）
ctx.slots.register({
  name: 'conversation.session.panel.section',
  id: 'ui-evolve.my-part',
  order: 70,
  label: () => '部件标题',
  registrant: NS,
}, MySection)
ctx.slots.register({
  name: 'conversation.session.panel.section.actions',
  key: 'ui-evolve.my-part',
  registrant: NS,
}, MySectionActions)

// 2) 分栏正文：读共享 store，绝不自己拉 /panel 或开第二条 SSE
function MySection(props) {
  const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
  const store = useSessionPanel(sessionId)
  const items = Array.isArray(store?.data?.myItems) ? store.data.myItems : []

  // 3) 为空返回 null，由官方 CSS 自动隐藏空分栏
  if (items.length === 0) return null

  const foldable = items.length > MY_FOLD_COUNT
  const expanded = myOpen === true || foldable === false
  return jsx('div', {
    className: 'dsse-sec',
    children: jsx('div', {
      className: 'dsse-my-wrap',
      'data-open': expanded === true ? 'true' : 'false',
      'data-has-more': foldable === true && myOpen === false ? 'true' : 'false',
      children: items.map((item) => /* 行或胶囊，交互行加 spawnRipple / min-width: 0 */),
    }),
  })
}
```

**空态例外**：若空态必须保留一个入口（如「技能与 MCP」的归档直达行），就渲染一行 `28px` 的真实内容绕开官方「空分栏隐藏」规则，而不是返回 `null`。

配套 CSS 最简骨架（全部走 `--dsw-*` + 兜底色，`2px` 边线内全宽渐隐）：

```css
.dsse-my-wrap{position:relative;padding:6px 8px;box-sizing:border-box;max-height:310px;overflow-y:auto;overscroll-behavior:contain;transition:max-height 280ms var(--dsse-ease-out,ease-out)}
.dsse-my-wrap[data-open="false"]{max-height:112px;overflow:hidden}
.dsse-my-wrap[data-open="false"][data-has-more="true"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:30px;pointer-events:none;background:linear-gradient(to bottom,color-mix(in srgb,var(--dsw-alias-bg-layer-1,#fff) 0%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-bg-layer-1,#fff) 58%,transparent) 52%,var(--dsw-alias-bg-layer-1,#fff) 96%)}
```

交互细节补充：
- 若行内需要次级弹窗菜单（类似 `.dsse-row-menu`）：用内嵌相对流式或行下展开，挂 `menuRef` 调用 `scrollIntoView({ block: 'nearest' })`，并监听 `window` 的 `mousedown`（使用 `target.closest` 避开触发按钮自身）与 `Escape` 键；选定后将焦点归还触发按钮；
- 图标按钮必须提供准确的 `aria-label`、`aria-expanded` / `aria-pressed` 与 `title`，非禁用且可点击的 `<div role="button">` 必须响应 `Enter` / `Space`。

### 第 3 步：上线前核对清单

- [ ] **三档宽 × 双主题 × 减弱动效**：在 `220px`、`300px`、`460px` 列宽与浅色、深色主题以及 `prefers-reduced-motion: reduce` 下均无文字截断失效、无横向溢出、无刺眼白边；
- [ ] **门禁零异常**：`npm run gate:fast` 全绿（`test/tokens.test.mjs`、`test/route-prefix.test.mjs`、`test/docs.test.mjs`、`scripts/perf-budget.mjs` 全部通过；`test/gutter-drift.test.mjs` 已随 `gutter.js` 删除）；
- [ ] **测试与变异对齐**：在 [`test/client.test.mjs`](../test/client.test.mjs) 为新组件补齐渲染、空态隐藏、折叠/展开、键盘可达性、会话切换清理及 CSS 规则断言，并在 `scripts/mutate-*.mjs`（与 [`test/mutations.test.mjs`](../test/mutations.test.mjs)）登记防退化变异点；
- [ ] **审查、重启与台账**：经独立一次性审查子代理收敛 `0 P0/P1/P2`、重启 DSH 宿主实机验收，并在 `docs/handover/entries/` 追加分片记录后运行 `npm run handover:build`。
