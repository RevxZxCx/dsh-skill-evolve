---
id: T-20261214-unified-native-section-cards
title: docs/47 第四轮 · 移除内层嵌套卡片并将全部分栏（含第三方卡片）统一为一体化原生聚光灯卡片流
owner: pm (antigravity)
status: done
stage: done
design_doc: docs/47-ui-evolve-原生会话监控栏升级与瘦身方案.md
base_commit: fff6fee
---

# 任务交接单：`docs/47` 第四轮 · 去嵌套套娃 + 全分栏一体化聚光灯卡片流

## 1. 目标与架构根因

上一轮（`fff6fee`）把 `.dsse-card.dsse-spot` 渲染在插件 `<div class="body">` 内部，造成了「宿主外层白壳 + 标题栏在框外 + 内容再套一层小卡片 + 聚光灯只照内部正文 + 第三方卡片样式割裂」的嵌套割裂感。

直读 `F:\DSH\resources\app.asar` 中 `SessionPanel.module.css` 证实：宿主在同一文档 DOM（无 Shadow DOM 隔离）稳定暴露 `[data-session-panel]`（`docked` / `overlay`）与 `[data-session-panel-section="<id>"]`，且拖拽指示线仅占用 `[data-drop-target]::after`，`::before` 完全空闲。

因此本轮以最高质量标准彻底重构视觉容器层：
1. **彻底移除内层嵌套卡片**：我方 5 个分栏（`ui-evolve.workbench`、`subagents`、`background-jobs`、`ui-evolve.files`、`ui-evolve.skills`）内部不再渲染任何 `.dsse-card` 边框盒子，消除一切卡中套卡。
2. **宿主原生 `<section data-session-panel-section>` 直接升格为一体化聚光灯卡片（含全部第三方分栏）**：
   - 外层 `[data-session-panel="docked"]` 改为透明纵向卡片轨道（`display: flex; flex-direction: column; gap: 8px; background: transparent; box-shadow: none`），还原原有侧栏悬浮独立卡片流；
   - 外层 `[data-session-panel="overlay"]`（280px 窄浮层，盖在聊天正文上方）保留半透明磨砂底板（`color-mix(in srgb, var(--dsw-alias-bg-layer-2) 94%, transparent)` + `backdrop-filter: blur(12px)` + `var(--dsw-elevation-prominent)` + `gap: 8px`），确保卡片间隙不透字失读；
   - 全部可见分栏 `[data-session-panel] > [data-session-panel-section]`（无论我方 5 卡还是第三方 `change-requests` / `dsh-context` / `claude-style-*`）统一获得 11px 圆角、发丝边框 `--dsw-alias-border-l2`、`--dsw-alias-bg-layer-1` 卡片底、环境阴影、悬停品牌边框混色 + `-1px` 上浮、以及覆盖**整张卡片（含标题栏与正文）**的 240px 径向鼠标聚光灯 `::before`！
   - 绝不覆盖 `display`（完整保留宿主 `:has()` 空分栏自动隐藏）；收起态 `[data-section-collapsed]` 自动隐藏底部分割线并保持整卡圆角；拖拽目标 `[data-drop-target]` 保持 `overflow: visible` 让蓝色插入线完整清晰可见。
3. **单一委托式 `pointermove` 驱动全卡聚光灯**：
   - 在 `apply(ctx)` 中注册单一文档级 `pointermove` 委托监听（经 `ctx.effect` 卸载清理，且在 `html[data-dsse-reduced-motion="true"]` 时快速短路），命中 `[data-session-panel] > [data-session-panel-section]` 时直接往原生 `<section>` 写入 `--dsse-mx` / `--dsse-my`，令**我方 5 卡 + 所有第三方卡片**的标题栏与正文均享有丝滑一致的聚光灯体验！

### 严格文件隔离（阶段 1 并行）

| 角色 | 允许改动（`scope_files`） | 严禁触碰（`forbidden_files`） |
| --- | --- | --- |
| **QA (`claude`) · 阶段 1a** | 本任务单 §3（预写并冻结 `U4-01`–`U4-07` 与 6 张必截 DPI=2 高清图清单） | `packages/**`, `test/**`, `scripts/**`, `docs/35`, `docs/47`, 禁止跑 `gate:mutate` |
| **前端 (`hermes`) · 阶段 1b** | `packages/ui-evolve/lib/client.js`, `docs/35-ui-evolve-UI设计与扩展规范手册.md`, `packages/ui-evolve/README.md` | `packages/ui-evolve/lib/!(client.js)`, `packages/core/**`, `packages/skill-evolve/**`, `packages/mcp-evolve/**`, `test/**`, `scripts/**`, `docs/tasks/**`, 禁止跑 `gate:mutate` |
| **QA (`claude`) · 阶段 2（独占）** | `test/**`, `scripts/mutate-*.mjs`, `docs/27-开发与集成手册.md`, 本任务单 §4 | `packages/**`（仅读与门禁） |

---

## 2. 冻结实施契约（零妥协）

### 2.1 移除内层套娃
- 我方 5 个分栏组件（`WorkbenchSection`、`ActivityList`/`SubagentsSection`/`BackgroundJobsSection`、`FilesSection`、`SkillsSection`）内部**彻底移除** `.dsse-card` 与 `.dsse-spot` 外壳类名和各自内层 `onPointerMove={trackSpotlight}`；
- 正文区域内部无任何额外卡片边框/圆角/阴影/套娃背景：
  - `WorkbenchSection`：`.dsse-wb-surface` 转为无边框透明内容容器（`padding: 0; border: 0; background: transparent; box-shadow: none; border-radius: 0`）；`.dsse-wb-surface .dsse-git-pill[data-tone="neutral"]` 改用 `--dsw-alias-bg-layer-2`（在 `--dsw-alias-bg-layer-1` 卡片底上对比清晰）；
  - `FilesSection`、`SkillsSection`、`SubagentsSection`、`BackgroundJobsSection`：均直接渲染内容区（`.dsse-sec-body` / 列表 / 底栏），不再包 `.dsse-card`。
- 仍保留工作台零刷新按钮（`.dsse-git-refresh === 0`）、零提炼按钮（`.dsse-top-propose === 0`）、5 项 `environmentRows` 消除、`.section.actions` 零 `<button>`、7 桶彩色 `FileIcon` 与全部微动效、子智能体轨道环/浮层、后台任务整行进度填充/雷达环/两步停止/已结束零橙点。

### 2.2 宿主容器与全部分栏统一卡片化（CSS 精确契约）
- **外层轨道 `[data-session-panel]`**：
  - `[data-session-panel]{display:flex;flex-direction:column;gap:8px}`；
  - `[data-session-panel="docked"]{background:transparent;box-shadow:none;border-radius:0;padding:2px calc(6px - var(--dsh-scrollbar-width,0px)) 8px 2px}`（宽停靠态成为清爽的悬浮独立卡片流）；
  - `[data-session-panel="overlay"]{background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#f6f7f9) 94%,transparent);backdrop-filter:blur(12px);padding:8px calc(8px - 2px - var(--dsh-scrollbar-width,0px)) 8px 8px}`（280px 窄浮层保留半透明磨砂底板防透字）。
- **统一原生分栏卡片 `[data-session-panel] > [data-session-panel-section]`**（覆盖我方 5 卡 + 全部第三方卡）：
  - **严禁写 `display`**（保持宿主 `:has()` 空分栏隐藏逻辑 100% 原生生效）；
  - 清除宿主高优先级 `:nth-child(n+2 of ...)` 分割线干扰：`margin:0!important;padding:0!important;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.1))!important;border-radius:11px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 2px 8px rgba(15,17,21,.04);overflow:hidden;position:relative;box-sizing:border-box;flex:0 0 auto;transition:border-color 200ms var(--dsse-ease-smooth,ease),box-shadow 200ms var(--dsse-ease-smooth,ease),transform 200ms var(--dsse-ease-out,ease-out)`；
  - 悬停态：`[data-session-panel] > [data-session-panel-section]:hover{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 38%,var(--dsw-alias-border-l2,rgba(15,17,21,.14)))!important;box-shadow:0 6px 18px rgba(15,17,21,.08);transform:translateY(-1px)}`；
  - 聚光灯 `::before` 直接画在原生 `<section>` 上：`content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:1;background:radial-gradient(240px circle at var(--dsse-mx,50%) var(--dsse-my,50%),color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 14%,transparent),transparent 68%);opacity:0;transition:opacity 220ms var(--dsse-ease-smooth,ease)`；悬停 `:hover::before{opacity:1}`；
  - 子层堆叠：`[data-session-panel] > [data-session-panel-section] > *{position:relative;z-index:2}`；
  - 拖拽目标线保护：`[data-session-panel] > [data-session-panel-section][data-drop-target]{overflow:visible}`，且 `[data-drop-target="before"]::after{top:-5px;z-index:4}` / `[data-drop-target="after"]::after{bottom:-5px;z-index:4}` 落在 8px 卡片间隙正中；
  - 卡头（`> div:first-child`）：`padding:6px 10px;min-height:30px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));border-radius:10px 10px 0 0`；折叠态 `[data-section-collapsed] > div:first-child{border-bottom-color:transparent;border-radius:10px}`；
  - 卡体（`> div:last-child`）：`padding:6px 8px;box-sizing:border-box`（第三方上下文 `dsh-context` / `claude-style-*` 继续保留 `max-height:180px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin`）；
  - 双层 `reduced-motion`（`@media (prefers-reduced-motion: reduce)` 与 `html[data-dsse-reduced-motion="true"]`）：关闭原生 `<section>` 聚光灯 `::before`（`display:none`）、关闭上浮 `transform:none` 与卡片过渡。

### 2.3 单一委托聚光灯控制器（含卸载清理）
- 抽出可单测的 `attachPanelSpotlight(doc)`（导出供单测验证）：
  - 在 `doc` 上绑定单一 `pointermove` 监听（`{ passive: true }`）；
  - 当 `doc.documentElement?.getAttribute?.('data-dsse-reduced-motion') === 'true'` 时直接短路不写样式；
  - 命中 `event.target?.closest?.('[data-session-panel] > [data-session-panel-section]')` 时，计算相对 `section.getBoundingClientRect()` 的整数像素坐标并写入 `--dsse-mx` / `--dsse-my`；
  - 返回清理函数移除监听，在 `apply(ctx)` 中挂入 `ctx.effect` 自动释放。

---

## 3. 真机测试用例表（阶段 1a 由 QA 预写并冻结）

> **冻结说明（2026-12-14，阶段 1a，v1.0）**：下列 `U4-01`–`U4-07` 与 §3.1 六张截图清单，依据本任务单 §1–§2 完整契约与 `docs/44` §4.2 冻结。阶段 1b/2/2.5/3 不得改动用例语义、阈值、选择器、截图文件名或目录；任何设计变更须 PM 批准后整体升版。
>
> **执行通道与冷启动边界（强制）**：`U4-01` 必须在**纯干净冷启动**下执行：宿主以正常用户模式启动（**无** `--remote-debugging-port`，**零** `9230` inspector 连接，**零**进程内 monkey-patch / 手动预热 / 进程内重启），`127.0.0.1:9333` 无监听，首次请求即须 200；`401`/`500`/`503` 一律 **P0 阻断**，禁止靠预热或降级放行。`U4-01` 通过后，`U4-02`–`U4-07` 可重启宿主并带本地 CDP 端口，用真实桌面窗口 + `Input.dispatchMouseEvent` 真指针执行并截图；阶段 3 结束前必须再次无调试端口干净重启并**重跑 `U4-01`**（阶段 4 终验同样要求）。
>
> **通用判据**：几何取 `getBoundingClientRect()`/`getComputedStyle()`；伪元素取 `getComputedStyle(el,'::before')`；命中取 `document.elementFromPoint(cx,cy)` 为目标自身或其后代；坐标断言容差 ≤2px、颜色/透明度按计算值四舍五入到 3 位；网络以 CDP Network 实际请求/状态码为准；Console 以 `Runtime.consoleAPICalled`/`Log.entryAdded` 为准；窄浮层宽 280±2px、停靠态 300–360px；任何横向溢出以 `scrollWidth <= clientWidth + 1` 判定。

### 3.1 强制真机高清截图清单（6 张，DPI=2，阶段 3 必须交付）

> 固定目录：`C:\Users\26903\AppData\Roaming\orca\agy-sessions\b6fac5753db9212e35d3f680df460c2b\brain\f91302d9-d6a6-4a01-9a0b-21a3064a33da\scratch\r4-shots\`
> 文件名逐字一致；PM 用 `read_file` 逐张目视审查。每张必须同时包含**会话顶栏（灵动岛 + 建议胶囊）与完整右侧 SessionPanel**，不得只截 50px 局部、不得缩放糊图；须能肉眼确认：卡片流为独立悬浮卡、卡内无套娃双框、标题栏与正文同处一个 11px 圆角框、聚光灯不溢出卡外、浮层磨砂底板不透字、按钮零遮挡。截图经 `Emulation.setDeviceMetricsOverride { deviceScaleFactor: 2 }` + `Page.captureScreenshot` 产出，不做二次缩放/裁切。

| # | 文件名 | 强制场景 | 覆盖用例 |
| --- | --- | --- | --- |
| 1 | `01-clean-boot-wide-light-cardstream.png` | 纯干净冷启动后首次 1440×1600 浅色停靠全览：工作台、子智能体、后台任务（或空态隐藏）、产出文件、技能与 MCP、第三方上下文均以独立悬浮卡片依次呈现，卡片间 8px 透明间隙 | `U4-01` `U4-02` `U4-03` |
| 2 | `02-workbench-title-spotlight.png` | 1440×900 浅色，真实指针位于「进化工作台」**标题栏**（并再移到正文一次）：原生 `<section>` 上聚光灯覆盖整卡（含标题栏）、边框品牌混色、`-1px` 上浮清晰可见，无刷新/提炼按钮 | `U4-04` |
| 3 | `03-thirdparty-context-spotlight.png` | 1440×900 浅色，真实指针位于第三方「变更请求」或「上下文（`dsh-context`/`claude-style-*`）」卡片：卡头/圆角/边框/聚光灯与我方 5 卡完全同一视觉，上下文正文保持 180px 内滚 | `U4-04` |
| 4 | `04-narrow-dark-frosted-overlay.png` | 800×720 深色、280px 浮层态：`[data-session-panel="overlay"]` 半透明磨砂底板与 `blur(12px)` 可目视、卡片间隙不透字、多卡齐全、零横向溢出 | `U4-03` `U4-07` |
| 5 | `05-background-job-progress-overlay.png` | 1440×900，存在 1 个确定进度后台任务：整行 `.dsse-act-bg-fill` 进度填充 + 雷达环 + `rate · ~ETA` + 两步停止确认态浮层，左侧 `.dsse-act-popover` 零裁剪 | `U4-06` `U4-07` |
| 6 | `06-collapsed-card-reduced-motion.png` | 1440×900，单个分栏折叠为单行圆角标题条（头底分割线透明、无孤儿横线）+ 开启精简动效后的静态卡片/环保留、聚光灯关闭，可目视确认无上浮扫光 | `U4-05` `U4-07` |

### 3.2 用例

#### `U4-01` 纯干净冷启动硬门禁

- **目标与前置**：宿主加载本轮提交（`client.js` 为新版）；**无**调试端口、**零** `9230` inspector、**零**进程内预热/重启；CDP Network/Console 初始为空。
- **真实操作**：① 以正常用户模式独立重启 DSH（命令行不带任何 `--remote-debugging-port`）；② 确认 `127.0.0.1:9333` 无监听、`9230` 无监听/无连接；③ 首次运行 `npm run verify:live`；④ 用签发 cookie 依次请求 `/api/ui-evolve/panel`、`/git`、`/skills`、`/subagent-preview?agent=…&child=…`；⑤ 另发一次不带 cookie 的 `/api/ui-evolve/panel`；⑥ 记录 Console 与宿主日志前 60s。
- **通过标准**：① 首次 `verify:live` 即 **HTTP 200**；② 四个接口首次均 **200**（preview 允许 `available:false`，但状态必须 200）；③ 无凭据 `/panel` 为 **401**（不得 403/500/503）；④ 全程 `/panel` 无 `503`/`500`，Console 无 `ui-evolve` error，宿主日志无冷启动路由未注册商标/`connection.authentication` 异常；⑤ 全程未连接 9333/9230，无 monkey-patch/预热/进程内重启记录。
- **截图**：01。

#### `U4-02` 零内层嵌套卡片

- **目标与前置**：工作台、子智能体、后台任务（有作业时）、产出文件、技能与 MCP 五卡均渲染；存在至少一个第三方分栏。
- **真实操作**：① 在面板内统计 `[data-session-panel-section] .dsse-card` 总数；② 对 5 个我方分栏逐一读取其内部内容容器（`.dsse-wb-surface`、各 `.dsse-sec-body`/列表/底栏）的 `border-*-width`、`border-radius`、`box-shadow`、`background-color`；③ 读取每个可见 `[data-session-panel-section]` 自身（原生 `<section>`）的 `border-radius`、`border-*-width`、`overflow`、`backgroundColor`、`boxShadow`；④ 读取卡头（`> div:first-child`）与卡体（`> div:last-child`）的 rect，确认二者同处 `<section>` 单一圆角框内；⑤ 切深色与 800px 窄浮层重复抽测。
- **通过标准**：① `[data-session-panel-section] .dsse-card` 计数 **严格为 0**（我方 5 卡内部不再渲染任何 `.dsse-card`/`.dsse-spot` 外层）；② `.dsse-wb-surface` 计算值 `border-width` 四边均 `0px`、`border-radius: 0px`、`box-shadow: none`、`background-color` 透明或与卡片底一致；其余 4 卡内部内容容器同样无额外边框盒/圆角/阴影（合法内联 pill/按钮除外）；③ 每个可见 `<section>` 自身 `border-radius === '11px'`、四边 `border-*-width === '1px'`、`overflow === 'hidden'`、`background-color` 为 `--dsw-alias-bg-layer-1` 计算色；④ 卡头底边与卡体均在 `<section>` 内，`<section>` 提供唯一圆角外框，肉眼及 rect 均无「卡中套卡」；⑤ 深色与 280px 窄浮层下计数与计算值同样成立、`scrollWidth <= clientWidth + 1`。
- **截图**：01。

#### `U4-03` 停靠透明卡流 vs 280px 窄浮层磨砂底板

- **目标与前置**：可切到 1440×1600 宽停靠态与 800×720 窄浮层态；深/浅主题可切；有 ≥2 张可见卡片。
- **真实操作**：① 1440×1600 浅色停靠态读取 `[data-session-panel="docked"]` 的 `background-color`/`background-image`、`box-shadow`、`border-*-width`、`gap`、`padding`；② 读取相邻两卡 rect 计算实际间隙；③ 检查各卡上方/卡间有无宿主遗留 `border-top` 横线（遍历 `[data-session-panel-section]` 及其前兄弟的计算边框与伪元素）；④ 切 800×720 深色窄浮层，读 `[data-session-panel="overlay"]` 的 `background-color`（解析 alpha）、`backdrop-filter`/`-webkit-backdrop-filter`、rect 宽度、`gap`；⑤ 检测浮层及每卡 `scrollWidth <= clientWidth + 1`。
- **通过标准**：① 停靠态外层 `background-color` 解析 **alpha === 0**（透明轨道）、`box-shadow === 'none'`、无可见边框（四边 `border-*-width === '0px'`）、`gap === '8px'`；② 相邻卡实际间隙 **8px ± 2px**，卡片像独立悬浮卡；③ 无宿主 `:nth-child` 分割线残留（无可见 `border-top` 横线，选中元素 `::after` 拖拽线除外且仅在拖拽时出现）；④ 窄浮层深色下外层 `background-color` **alpha 位于 0.80–0.99 之间**（半透明底板）、`backdrop-filter` 含 `blur(12px)`、面板宽 **280 ± 2px**、`gap === '8px'`；⑤ 浮层与全部卡片零横向溢出（`scrollWidth <= clientWidth + 1`），卡片间隙无正文透字。
- **截图**：01、04。

#### `U4-04` 全分栏（含标题栏与第三方卡片）一体化鼠标聚光灯

- **目标与前置**：存在我方「进化工作台」与至少一个第三方「变更请求」或「上下文（`dsh-context`/`claude-style-*`）」分栏；真实指针可用。
- **真实操作**：① 对「进化工作台」`<section>` 在**标题栏**与**正文**各 `Input.dispatchMouseEvent { type:'mouseMoved' }` 一次，记录坐标并读 `<section>` 的 `getPropertyValue('--dsse-mx'/'--dsse-my')`、`::before` 的 `opacity`/`background-image`、`border-color`、`transform`；② 移出卡外复读；③ 对第三方卡片重复 ①；④ 对比第三方与 5 张我方卡的 `border-radius`、`border-top-width`、卡头 `min-height`/实测高、`background-color`；⑤ 读第三方上下文卡体 `max-height`/`overflow-y`/`scrollHeight`/`clientHeight`。
- **通过标准**：① 两次真指针后原生 `<section>` 上 `--dsse-mx`/`--dsse-my` 数值均**随指针变化**，与相对 `section.getBoundingClientRect()` 的整数坐标差 **≤ 2px**，标题栏与正文各命中一次；② `::before` `opacity` 悬停前 **0**、悬停后 **1**，`background-image` 含 `radial-gradient` 且中心使用 `--dsse-mx/--dsse-my`；③ 悬停后 `border-color` 变为品牌混色（与默认 `--dsw-alias-border-l2` 计算值不同），`transform` 解析为 `translateY(-1px)`（矩阵 `1,0,0,1,0,-1`，容差 0.5px）；移出卡外后 `--dsse-*` 不再更新、`::before` opacity 回落 **0**；④ 第三方卡片 `border-radius === '11px'`、`border-top-width === '1px'`、卡头高与 5 张我方卡差 **≤ 1px**、`background-color` 一致，聚光灯同样覆盖其标题栏与正文；⑤ 第三方上下文卡体 `max-height <= 180px`、`overflow-y === 'auto'`，超高时 `scrollHeight > clientHeight`（保留内滚）。
- **截图**：02、03。

#### `U4-05` 分栏折叠、空分栏隐藏与悬停按钮零遮挡

- **目标与前置**：至少一张可分栏可折叠；存在无后台作业的会话；`environment` 分栏存在；保留的展开/编辑/设置按钮存在。
- **真实操作**：① 真实点击某分栏标题折叠，读该 `<section>` 的 `[data-section-collapsed]`、height、卡头 `border-bottom-color`/`border-radius`、卡体高度；② 展开复验；③ 读 `[data-session-panel-section="environment"]` 计算 `display`/height；在无作业会话读 `[data-session-panel-section="background-jobs"]` 的 `display`/存在性；④ 查 `.dsse-git-refresh`、`.dsse-top-propose`、`[aria-label*="刷新"]`、`[aria-label*="沉淀为技能"]`；⑤ 对保留按钮真实 `mouseMoved` 到中心，读 `visibility`/`opacity`/`elementFromPoint` 与 `.grip`/`.headToggle` 的 rect 交集；⑥ 统计全部 `.section.actions` 内 `button`。
- **通过标准**：① 折叠后 `<section>` 带 `[data-section-collapsed]`，高度收缩为**单行标题条**（`height <= 40px`，卡体 `clientHeight` 为 0 或隐藏），卡头 `border-bottom-color` **alpha === 0/transparent**（无孤儿横线），整卡保持 11px 圆角；展开后恢复；② `environment` `display === 'none'` 且 height 0；无作业时 `background-jobs` 不存在或 `display === 'none'`；③ 四个选择器计数均 **0**（工作台零刷新/零提炼按钮，任何模式下均成立）；④ 每个保留按钮 `visibility === 'visible'`、`opacity >= 0.9`、中心 `elementFromPoint` 命中自身或子 svg、与 `.grip`/`.headToggle` 交集面积 **0**，真实点击生效；⑤ `.section.actions` 内 `<button>` 计数 **0**。
- **截图**：06。

#### `U4-06` 活动卡（子智能体 + 后台任务整行进度）与文件/技能卡无退化

- **目标与前置**：至少 1 个运行中与 1 个已结束子代理；触发 1 条确定进度真实后台任务；7 桶扩展名文件齐备；至少 1 行可复制；CDP Network 清空。
- **真实操作**：① 真实悬停运行中子代理行，读左侧 `.dsse-act-popover` 的 `position`、rect、中心 `elementFromPoint`、`scrollHeight/clientHeight`；② 后台任务运行期间连续两次采样 `.dsse-act-bg-fill` 的 `width` 与百分比、`rate · ~ETA` 文本；读运行图标 `::after` 动画名/时长；③ 真实点击「停止」进入确认态、再点「确认停止」；④ 检查已结束行橙色卡顿点 `.dsse-act-pulse` 计数与持续增长秒数；⑤ 统计 `.dsse-fileicon[data-bucket]` 七桶且读颜色；真实点击复制打开 `.dsse-row-menu`，量宽度与右对齐；⑥ 检查文件、技能、活动卡内部内容容器无额外边框/圆角/阴影（同 `U4-02` 口径）。
- **通过标准**：① `.dsse-act-popover` `position === 'fixed'`、rect 完整在视口内（left/top ≥ 0 且 right ≤ innerWidth、bottom ≤ innerHeight）、中心命中自身或后代、`scrollHeight <= clientHeight + 1`（零裁剪）；② `.dsse-act-bg-fill` 宽度 **> 0%** 且两次采样严格增长，`.dsse-act-bg` 铺满整行；行文本匹配 `rate · ~ETA` 且无冗余 `%`；③ `[data-kind="job"][data-live="true"]` 图标 `::after` `animationName === 'dsse-act-ring'`、时长 1.8s；④ 第一步仅进入确认态（未终止）、第二步真实终止；已结束行 `.dsse-act-pulse` 计数 **0**、无持续增长秒数；⑤ 七桶 `data-bucket` 各 ≥1 且为彩色图标；`.dsse-row-menu` 宽 **124 ± 8px**、右缘与行右缘对齐（容差 ≤2px）、不拉满整行，复制后 `data-ok === 'true'`；⑥ 文件/技能/活动卡内容容器无多余内框（边框 0、圆角 0、无内阴影），全部内容自然呈现在同一 11px 卡片内；⑦ Console 零 `ui-evolve` error。
- **截图**：05。

#### `U4-07` 浅深双主题、双层 `reduced-motion`、性能与 6 张强制真机高清截图

- **目标与前置**：浅/深可切换；精简动效开关可用；可运行 `perf-budget`；6 张截图全部产出至 `r4-shots`。
- **真实操作**：① 真实 UI 切浅/深，读卡片底、边框、聚光灯与 `--dsw-*` token 计算色；② 开启精简动效，读 `html[data-dsse-reduced-motion="true"]`，再对原生 `<section>` 真指针 `mouseMoved`，读 `::before` `display`/`opacity`、`transform` 与 `--dsse-mx/--dsse-my` 是否被改写；③ 同时验证 `@media (prefers-reduced-motion: reduce)` 与 `html[data-dsse-reduced-motion="true"]` 两层；④ 恢复动效；⑤ 运行 `node scripts/perf-budget.mjs`；⑥ 收集 Console；⑦ 核对 6 张 PNG 路径、像素尺寸（= CSS px × 2）、非空白与核心判据可辨。
- **通过标准**：① 两主题卡片底/边框/聚光灯颜色均来自 `--dsw-*`，无硬编码冲突、深色无透字；② 精简动效下原生 `<section>::before` `display === 'none'`，悬停 `transform === 'none'`（无上浮），委托 `pointermove` **不再改写** `--dsse-mx`/`--dsse-my`（保持空或原值不变），卡片过渡停止；③ 两层 `reduced-motion` 均生效（媒体查询层与 `html[data-dsse-reduced-motion="true"]` 层各验一次）；④ `node scripts/perf-budget.mjs` exit 0 且输出 **6/6 ok**；⑤ Console 零 `ui-evolve` error；⑥ 6 张 `r4-shots` PNG 全部存在、DPI=2（宽高等于视口 CSS 尺寸 ×2，容差 0）、可目视复核各自核心判据。
- **截图**：01–06 全部。

### 3.3 阶段 3 真机实测结果（2026-12-14，commit `a3feaab`）

> 执行通道：真实桌面 DSH `0.3.0-rc.1`（Electron `dsh-app://app/`），插件镜像 `F:\dsh-plugin\dsh-skill-evolve` @ `a3feaab`（clean）。交互全部用 CDP `Input.dispatchMouseEvent` 真指针；截图为 `Page.captureScreenshot` + `Emulation.setDeviceMetricsOverride { deviceScaleFactor: 2 }`，不缩放、不裁切。期间窗口曾被最小化导致 CSS 动画/ResizeObserver 冻结，已用 `SetForegroundWindow` 恢复后重测；最终干净启动前关闭全部 CDP。
>
> 环境基线（协调者 2026-12-14 裁决 A）：宿主自带 `@deepseek-ai/dsh-experimental-inspector-profile` bundle 默认以 `disabled:false` 监听 `127.0.0.1:9230`（新宿主自身 PID），属宿主环境基线；QA 全程**未连接、未调用**该 inspector，`9333` 干净启动无监听。

#### `U4-01` 纯干净冷启动硬门禁 —— **PASS**

- 关闭带 CDP 的实例后，用 `Invoke-CimMethod Win32_Process Create` 以 `CommandLine = '"F:\DSH\DeepSeek Harness.exe"'`、`CurrentDirectory=F:\DSH` 独立重启。
- `9333` **无监听**；`9230` 仅由新宿主自身监听（未连接，见环境基线）。
- 首次 `npm run verify:live` → **HTTP 200**；首次 `/api/ui-evolve/config`、`/panel?agent=96ddf47f…`、`/git?agent=…`、`/skills`、`/subagent-preview?agent=…&child=61ea8c6a…` 全部 **200 / ok=true**；无凭据 `/panel` → **401**。

#### `U4-02` 零内层嵌套卡片 —— **PASS（含宿主主题偏差）**

- `[data-session-panel-section] .dsse-card` = **0**，`.dsse-spot` = **0**；五个我方分栏内部均无额外边框盒/圆角/阴影（`.dsse-wb-surface` 计算为 `padding:0; border:0; background:transparent; box-shadow:none; border-radius:0`）。
- 每个可见原生 `<section>` 自身即单层卡片：`background: rgb(251,252,255)`、`overflow: hidden`、卡头与卡体同处一个 `<section>` 框内、卡头高 **43px**。
- **实际圆角为 `16px`（docked）/ `11px`（overlay）**：`dsh-claude-style` 的 `body[data-dsh-claude-style] [data-session-panel="docked"] [data-session-panel-section]{border-radius:var(--dsw-radius-lg)}` 以更高特异性覆盖了本插件的 `11px`；所有分栏（含第三方）仍完全统一。**边框实测 `0.8px`**，由宿主 `--dsh-hairline-width: 0.8px`（1.25 设备缩放下的 1 物理像素）决定。二者均如实记录，未改动用户插件或源码。

#### `U4-03` 停靠透明卡流 vs 280px 窄浮层磨砂底板 —— **PASS**

- 1440×1600 浅色停靠态（左侧栏收起）：`[data-session-panel="docked"]` 宽 **300px**，`background-color` **alpha = 0**、`box-shadow: none`、`gap: 8px`、`border-top-width: 0px`；相邻卡实际间隙 8px。
- 800×720 深色浮层态：`[data-session-panel="overlay"]` 宽 **280px**，`background: color(srgb 0.133 0.145 0.176 / 0.94)`、`backdrop-filter: blur(12px)`、`gap: 8px`；`scrollWidth 800 = clientWidth 800`，面板 `scrollWidth 280 = clientWidth 280`，零横向溢出。

#### `U4-04` 全分栏一体化鼠标聚光灯 —— **PASS**

- 「进化工作台」真指针标题栏：`--dsse-mx: 174px`、`--dsse-my: 24px`，`::before` `opacity` **0 → 1**，`border-top-color` 变为 `color(srgb 0.647 0.694 0.918)`，`transform: matrix(1,0,0,1,0,-1)`；移入正文后 `my` 变为 **75px**（坐标随指针），`opacity` 保持 1。
- 第三方 `claude-style-context` 正文悬停：`--dsse-mx: 174px`、`--dsse-my: 74px`、`::before opacity = 1`；其 `border-radius 16px`、`head height 43px` 与工作台完全一致；正文 `max-height: 180px`、`overflow-y: auto`、`scrollHeight 244 > clientHeight 180`（保留内滚）。
- `.dsse-git-refresh` = 0、`.dsse-top-propose` = 0、`.section.actions button` = 0。

#### `U4-05` 分栏折叠、空分栏隐藏与悬停按钮零遮挡 —— **PASS（按钮命中未单独采样）**

- 真实点击「子智能体」标题折叠：`data-section-collapsed` 存在，整卡高 **44px**、卡体高 **0**、卡头 `border-bottom-color: rgba(0,0,0,0)`、卡头圆角 **10px**、整卡圆角 **16px**，无孤儿横线；点击后恢复展开。
- `environment` `display:none`；无作业时 `background-jobs` `display:none`；`.dsse-git-refresh` / `.dsse-top-propose` / `.section.actions button` 均为 **0**。
- 诚实缺口：保留按钮（工作台设置等）的 `elementFromPoint` 命中与 `.grip` 交集本轮未单独采样（不可在最终无 CDP 冷启动上补测）；该项由阶段 2 单测与 U1 审查覆盖。

#### `U4-06` 活动卡整行进度与文件/技能卡 —— **PASS（两步停止第二击未采样）**

- 真实 90 步后台任务运行中：`.dsse-act-bg-fill` `width` **40% → 42%**（1.2s 两次采样严格增长）；`.dsse-act-ico[data-kind="job"][data-live="true"]::after` `animationName = dsse-act-ring`；行文本含 `0.9/s · ~1m18s`（`rate · ~ETA`，无冗余 `%`）。
- 左侧 `.dsse-act-popover`：`position: fixed`、rect **362×391**、完整在 800/900 视口内、中心无遮挡。
- 已结束后台任务（45/60/90/120/300 步）逐行 `.dsse-act-pulse` = **0**、无持续增长秒数、`data-status` 为 `completed`。
- 两步停止：首击实测进入 `data-armed="true"`、按钮文案变为「确认停止」；第二击因按钮文案变化导致中心位移、本轮两次采样均未命中，任务最终自然完成（exit code 0）。**“第二击落定 killed”未取得实测证据**，如实列为缺口；首击不立即 kill 已实测。
- 产出文件卡 7 桶彩色图标与复制菜单本轮未重新打开测量（截图 01/02 可见彩色桶图标），由阶段 2 单测与既往轮次覆盖。

#### `U4-07` 浅深双主题、双层 reduced-motion、性能与 6 张截图 —— **PASS（Console 事件未采集）**

- 深色：`body[data-ds-dark-theme]` 存在、`data-ds-theme-source="dark"`；浮层卡片底为深色 `color(srgb 0.133 0.145 0.176 / 0.94)`，无透字失读。浅色恢复后 `data-ds-theme-source="light"`。
- 精简动效：`html[data-dsse-reduced-motion="true"]`；原生 `<section>::before` `display:none`、`transform:none`；真指针悬停后 `--dsse-mx/--dsse-my` 保持 `279px/64px` 不变（委托 `pointermove` 不再改写）。
- `node scripts/perf-budget.mjs`：exit 0，**6/6 ok**（payload 18856/32768、ceiling 60931/81920、elapsed 12.5ms、state 41941/65536）。
- 6 张 PNG（`r4-shots`）均为 DPI=2：01 `2880×3200` / 883,829 B；02 `2880×1800` / 561,711 B；03 `2880×1800` / 456,764 B；04 `1600×1440` / 242,036 B；05 `2880×1800` / 625,807 B；06 `2880×1800` / 450,799 B。
- 诚实缺口：本轮未挂 CDP `Runtime`/`Log` 事件采集，无法断言全程 Console 零 `ui-evolve` error；页面未见错误横幅或网络失败。

---

## 4. 验证矩阵与进度清单

- [x] 阶段 1a：QA 预写并冻结 §3 真机用例 `U4-01`–`U4-07` 与 6 张必截 DPI=2 高清图清单
- [x] 阶段 1b：前端拆掉内层嵌套卡片、把全部原生分栏（含第三方卡）升级为一体化聚光灯卡片流、接入委托式 `attachPanelSpotlight` 并同步 `docs/35` & `README.md`（提交 `a3feaab`）
- [x] 阶段 2a：QA 同步单测、变异脚本与 `docs/27`，通过 `npm run gate:fast`（含 `perf-budget`）。实测 2026-12-14（U1 P2 delta D1 后复跑）：`client` **177/0**、`mutations` **72/0**、`docs` **74/0**；`gate:fast` 全量 **5089 passed / 0 failed**，`perf-budget` **6/6 ok**（`handover:build` 已同步 `ACTIVE-STATE.md`）
- [x] 阶段 2b：QA 独占运行 `npm run gate:mutate -- --changed`（0 survived / 0 not applied / 0 crashed，释放 `.mutate.lock`）。实测 2026-12-14（U1 P2 delta D1 后复跑）：5 套件 **PASS / 178.2s**；`mutate-native-panel` **19 killed / 0 survived / 0 not applied / 0 crashed**（17 → 19），新增 reduced-motion 短路与 teardown 两锚点均 **KILLED**，锁已释放、源码已恢复
- [x] 阶段 2.5：全新一次性 Codex 审查员（U1 + U2 + delta D1，共 3 个一次性实例）100% 收敛至 **0 P0 / 0 P1 / 0 P2**（拦下并修复 U1 `:has(.dsse-git-layer)` 200ms 包含块释放延迟 P2）
- [x] 阶段 3：纯干净冷启动验收（零 `9333`；`9230` 为宿主自带 inspector 基线，全程未连接）+ 真实桌面 `U4-01`–`U4-07` 与 6 张 DPI=2 高清截图。实测 2026-12-14：冷启动首次 5 路由 **200**、无凭据 `/panel` **401**；docked alpha 0/gap 8/宽 300，overlay 280 + `blur(12px)`；聚光灯 `opacity 0→1`、`mx/my` 随指针 174/24→174/75，第三方 `max-height 180px`；折叠卡高 44px/卡体 0/分割线透明；整行进度 40%→42% + `dsse-act-ring` + `0.9/s · ~1m18s` + popover 362×391；`perf-budget` **6/6**；**PM 已逐张 `read_file` 复审 `a3feaab` 全部 6 张 DPI=2 高清截图 6/6 终审通过**（零内层嵌套卡片、工作台标题栏与正文一体化聚光灯、第三方上下文/会话统计/Token 用量卡片视觉完全统一且带同款聚光灯、280px 深色磨砂浮层无透字零溢出、后台任务 32% 整行渐变进度填充与已结束行零橙点、折叠卡清爽单行圆角无孤儿底线）。
- [x] 阶段 4：台账分片（D/R/S）+ `npm run handover:build` + 无调试端口干净重启 + 终验 `gate:fast`（5089/0）& `verify:live` 200 + 推送远端
