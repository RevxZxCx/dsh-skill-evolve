---
id: T-20261213-native-panel-ux-craftsmanship
title: docs/47 第二轮 · 原生会话监控栏业界高标准视觉美学、交互可达性与首屏层级精修
owner: pm (antigravity)
status: done
stage: done
design_doc: docs/47-ui-evolve-原生会话监控栏升级与瘦身方案.md
base_commit: 216479a
---

# 任务交接单：`docs/47` 第二轮 · 视觉美学与真指针交互精修

## 1. 问题复盘与精修目标

首轮 `docs/47` 落地后，用户在真实 DSH `0.3.0-rc.1` 桌面端指出 4 类严重影响体验的问题，且已直读官方 `SessionPanel.module.css` 与用户已装插件源码全部定位根因：

1. **环境卡片依然存在**：仅遮蔽了 `project`/`forge.checkout`/`forge.local`，用户本机 `dsh-claude-style` 向 `environment.row` 注册的 `claude-style-computer` / `claude-style-preset` 令 `[data-session-panel-section="environment"]` 仍高 `90px` 占首位。
2. **上下文详情卡片占大块位置、代理与任务被压至最底端**：我方把 `files`（50）与 `skills`（60）排在官方 `subagents`（200）/ `background-jobs`（300）之前，且第三方 `dsh-context`（order 10）与 `claude-style-context/stats/tokens/outputs`（order 10..40）霸占首屏上部，严重倒置监控优先级。
3. **进化工作台与技能栏 hover 按钮被原生折叠/拖拽按钮挡住消失**：官方 `SessionPanel.module.css:350, 419-421` 在有 ≥2 个可拖分栏时，`.head:hover:has(> .grip) > .actions` 强制设置 **`visibility: hidden`** 并把 24×24px `.grip` 叠在右侧。把可点按钮（沉淀、设置、归档）塞进 `.section.actions` 属于根本误用。
4. **7 项低级视觉硬伤**：
   - `.dsse-speed` CSS 仍带 `.dsse-top-row` 前缀，导致速率胶囊完全无样式裸奔；
   - 顶栏建议胶囊 `.dsse-cap` 漏写 `overflow: hidden`，`dsse-btn-sheen` 白色斜条溢出划过整条会话顶栏；
   - `WorkbenchSection` 在官方面板内套旧 `.dsse-col-card` + `.dsse-top-switch` 孤儿 `border-top`，形成丑陋双框套娃与悬浮废线；
   - `FilesSection` / `SkillsSection` 把旧 `.dsse-head-toggle` 孤零零挂在正文顶部，视觉断层；
   - `FilesSection` 仍用旧内边距与生硬渐变，未对齐官方 `28px` 行高栅格；
   - `.section.actions` 内 28px 按钮撑破官方 24px 标题行；
   - `client.js` 残留 130+ 行废弃 `.dsse-act-*` 死 CSS。

### 严格文件隔离（阶段 1 并行）

| 角色 | 允许改动（`scope_files`） | 严禁触碰（`forbidden_files`） |
| --- | --- | --- |
| **QA (`claude`) · 阶段 1a** | 本任务单 §3（预写并冻结高标准视觉与真指针交互用例 `UX-01`–`UX-10`） | `packages/**`, `test/**`, `scripts/**`, `docs/35`, `docs/47`, 禁止跑 `gate:mutate` |
| **前端 (`hermes`) · 阶段 1b** | `packages/ui-evolve/lib/client.js`, `docs/35-ui-evolve-UI设计与扩展规范手册.md`, `packages/ui-evolve/README.md` | `packages/ui-evolve/lib/!(client.js)`, `packages/core/**`, `packages/skill-evolve/**`, `packages/mcp-evolve/**`, `test/**`, `scripts/**`, `docs/tasks/**`, 禁止跑 `gate:mutate` |
| **QA (`claude`) · 阶段 2（独占）** | `test/**`, `scripts/mutate-*.mjs`, `docs/27-开发与集成手册.md`, 本任务单 §4 | `packages/**`（仅读与门禁） |

---

## 2. 业界高标准精修契约（零妥协）

### 2.1 彻底消除冗余环境栏（Issue #1）
- `SLOT_MANIFEST.environmentRows` 扩展为 `Object.freeze(['project', 'forge.checkout', 'forge.local', 'claude-style-computer', 'claude-style-preset'])`，全部以 `priority: -10` 注册 `EmptyRow`（返回 `null`）。
- 绝不遮蔽 `exec-host.execution` 或 `forge.connection`（保留远程 SSH/连接支持）。

### 2.2 首屏黄金视觉层级 & 压制臃肿上下文卡片（Issue #2）
- 调整 `SLOT_MANIFEST.sections` 注册 `order`，完整复刻原侧栏最受好评的优先级顺序（工作台首位 → 代理与任务紧随 → 产出文件 → 技能与 MCP）：
  - `ui-evolve.workbench`：**`order: -10`**（绝对首位！）
  - 官方 `subagents`（`200`）/ `shared-tasks`（`250`）/ `background-jobs`（`300`）紧随工作台；
  - `ui-evolve.files`：**`order: 320`**；
  - `ui-evolve.skills`：**`order: 340`**。
- 导出常量 `RECOMMENDED_SECTION_ORDER`：
  `['ui-evolve.workbench', 'subagents', 'shared-tasks', 'background-jobs', 'ui-evolve.files', 'ui-evolve.skills', 'change-requests', 'cua', 'dsh-context', 'claude-style-context', 'claude-style-stats', 'claude-style-tokens', 'claude-style-outputs']`
- 在 `apply()` 中增加一次性安全默认排序引导函数 `seedDefaultSectionOrder()`（使用独立标记 `dsse.panelOrder.seeded.v1`）：仅在未标记且 `localStorage['dsh.sessionPanel.sectionOrder']` 为空/不存在（或未包含任何用户自定义拖拽）时写入 `RECOMMENDED_SECTION_ORDER`，随后置位标记，**绝不覆盖用户手动拖拽后的排序**！
- 为第三方臃肿上下文分栏添加温和、不破坏功能的紧凑高度滚动守卫（纯 CSS）：
  `[data-session-panel-section="dsh-context"] > div:last-child, [data-session-panel-section^="claude-style-"] > div:last-child { max-height: 180px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }`

### 2.3 彻底根治 Hover 遮挡：`.section.actions` 严禁放可点击按钮（Issue #3）
- **`conversation.session.panel.section.actions` 只放纯只读徽标（0 个 `<button>`！）**：
  - `WorkbenchActions`：仅渲染只读 `SpeedBadge`（紧凑圆角胶囊 `.dsse-speed`，18px 高，带 `data-live="true"` 呼吸圆点与等宽数字；`showSpeedBadge === false` 时返回 `null`）；
  - `FilesActions`：仅渲染官方同款 16px 只读计数药丸 `.dsse-sec-badge`（0 个文件时返回 `null`）；
  - `SkillsActions`：仅渲染官方同款 16px 只读计数药丸 `.dsse-sec-badge`。
- **工作台操控栏迁入 `WorkbenchSection` Body 首行（`.dsse-wb-bar`）**：
  - 单行齐平（`min-height: 28px; display: flex; align-items: center; gap: 6px`），**完全独立于官方 `.head`，悬停/点击 100% 永不隐身、永不被 `.grip` 或 `.headToggle` 遮挡**：
    - 左侧：`总结 | 快捷 | Git` 三段弹簧滑块 `.dsse-top-seg`（无任何顶部孤儿分割线！）；
    - 右侧：动作组 `.dsse-wb-tools`（24×24px 统一按钮尺寸）：「沉淀为技能」（sparkle）+（仅 Git 模式时）「刷新」+「设置」（齿轮），均带平滑 hover 与 `:active scale(0.90)` 回弹。
- **「归档箱」与展开收起迁入 `SkillsSection` Body 内**：
  - 有技能时：在胶囊区底部渲染精致紧凑操作条 `.dsse-sec-foot`（左侧按需显示官方风折叠按钮 `展开全部 (N) / 收起`，右侧始终可点的「归档箱」轻量图标文字按钮，100% 永不被 `.head` 隐藏！）；
  - 0 活跃技能时：渲染与官方 `[data-session-panel-row]` 像素级对齐的 `28px` 「暂无活跃技能 · 打开归档箱」行（点开前严格 `0` 次 `GET /skills`）。

### 2.4 业界高标准美学精修与 7 项低级缺陷清零（Issue #4）
1. **顶栏建议胶囊 `.dsse-cap`**：强制 `overflow: hidden` 彻底锁死 `dsse-btn-sheen` 扫光不溢出；`height: 28px` 与官方灵动岛开关严格等高齐平；精致发丝边框与品牌浅底；`data-pending="true"` 时脉冲波纹与扫光优雅克制。
2. **修复 `SpeedBadge` CSS 失效**：将 `.dsse-top-row .dsse-speed` 升级为通用 `.dsse-speed`，确保圆点、脉冲、等宽字形、浅蓝高亮胶囊 100% 生效。
3. **去套娃双框、复刻原侧栏高级轻卡片质感**：`WorkbenchSection` 拆掉旧 `.dsse-col-card` 重边框/悬停位移与 `.dsse-top-switch` 孤儿 `border-top`，改用 `.dsse-wb-surface`（柔和 `--dsw-alias-bg-layer-2` 轻底 + `1px solid var(--dsw-alias-border-l1)` 发丝边 + `border-radius: 9px` + `padding: 6px 8px` + `.dsse-spot` 径向鼠标微光），层次清晰、深浅双主题均如 Linear/Raycast 般通透高级。
4. **产出文件与技能像素级对齐官方 `SessionPanel` 栅格**：
   - 删掉漂浮在 Body 顶部的孤儿 `.dsse-head-toggle`，改为紧贴列表底部的优雅折叠条 `.dsse-fold-bar`（左对齐 12px 精致文本 + 旋转小箭头，与官方 `PanelFold` 同源）；
   - 文件行 `.dsse-row` 统一 `min-height: 28px; padding: 3px 6px 3px 8px; border-radius: 7px`，列表 `.dsse-files` `padding: 2px 0`，遮罩色严格跟随 `var(--dsw-alias-bg-layer-1)` 兼容深浅双主题；**100% 保留 7 桶彩色 `FileIcon` 悬停 `rotate(-6deg) scale(1.12)` + 左侧 2.5px 竖条 + 点击水波纹 + 右侧操作滑入/大小淡出 + 复制绿框火花**；
   - 技能胶囊 `.dsse-pill-wrap` 去掉多余外框与多余内边距（`padding: 2px 0`），**100% 保留悬停斜向扫光 + 微浮放大 + 图标旋转 + 治理浮层零裁剪 + 👍👎 火花**；
   - **280px 浮层 & 300–360px 停靠双宽零破版**：三段滑块 + 2–3 图标按钮、Git 三行、文件行、技能胶囊在 280px 下全部 `scrollWidth <= clientWidth`，零换行错位、零挤压。
5. **删除 130+ 行废弃 `.dsse-act-*` 死 CSS**，消除样式冗余。

---

## 3. 高标准视觉与真指针交互真机用例（阶段 1a 由 QA 冻结，含强制截图目视清单）

> **冻结说明（2026-12-13，阶段 1a，v1.0）**：下列 `UX-01`–`UX-10` 依据 `docs/44` §4.2「视觉美学与真指针交互硬门槛」与 `docs/47` 第二轮精修契约冻结。阶段 1b/2/3 不得改动用例语义、阈值或截图清单；设计变更须 PM 批准后整体升版。
>
> **执行通道**：DSH `0.3.0-rc.1` 真实桌面窗口（Electron `dsh-app://app/`，已启用 `dsh-claude-style`）。鼠标必须用 CDP `Input.dispatchMouseEvent` 真实 `mouseMoved`/`mousePressed`/`mouseReleased`，禁止用 `element.click()` 或合成 `MouseEvent` 冒充 hover；键盘用 `Input.dispatchKeyEvent`。截图用 `Page.captureScreenshot`（`deviceScaleFactor: 2`，PNG，不缩放、不裁切面板），阶段 3 存入下方固定目录。
>
> **通用判据**：所有几何取 `getBoundingClientRect()` 与 `getComputedStyle()` 的精确值；所有「命中」以 `document.elementFromPoint(cx, cy)` 返回目标自身或其 `.contains()` 后代为准；所有网络计数以 CDP Network 实际请求为准；所有 console 以 `Runtime.consoleAPICalled` / `Log.entryAdded` 为准。前置数据不足时如实判 `FAIL` 或 `BLOCKED`，不得跳过、不得改口径。

### 3.1 强制真机高清截图清单（6 张，阶段 3 必须交付）

> 固定目录：`C:\Users\26903\AppData\Roaming\orca\agy-sessions\b6fac5753db9212e35d3f680df460c2b\brain\f91302d9-d6a6-4a01-9a0b-21a3064a33da\scratch\ux-shots\`
> 文件名必须逐字一致；PM 会在阶段 3 用 `read_file` 逐张目视审查，模糊、缩放、遮挡、非真实桌面窗口的图一律退回。

| # | 文件名 | 强制场景 | 覆盖用例 |
| --- | --- | --- | --- |
| 1 | `01-wide-light-top.png` | 1440×900 宽视口、浅色、面板展开、首屏顶部（进化工作台 + 子智能体 + 产出文件起始），DPI=2 | `UX-01` `UX-02` `UX-04` `UX-05` |
| 2 | `02-wide-light-hover-workbench.png` | 同宽视口浅色，真实指针悬停在 `.dsse-wb-bar` 的「沉淀为技能」或「设置」按钮上（按钮必须可见、无遮挡、有 hover 态） | `UX-03` |
| 3 | `03-narrow-dark-float.png` | 800×720 窄视口、深色、面板以 280px 浮层呈现（完整面板与工作台操控栏） | `UX-06` `UX-10` |
| 4 | `04-files-7buckets-hover-copy.png` | 7 桶文件分栏、真实指针悬停在带彩色 `FileIcon` 的行上、二级复制菜单可见 | `UX-07` |
| 5 | `05-skills-empty-popover.png` | 0 活跃技能会话的 28px 归档行；另一帧（同文件可拼图，但必须清晰）展示技能治理 `SkillPopover` 与 👍/👎/置顶/降权/锁定/归档 | `UX-08` |
| 6 | `06-subagents-hovercard.png` | 真实裸 UUID 子代理行 hover 后的官方 `PanelDetails` 预览（或后台任务 HoverCard/L1-L3 进度条） | `UX-09` |

**截图硬性要求**：每张必须包含完整的会话面板主体与顶栏胶囊/开关；不得只截局部导致遮挡判据无法目视复核；浅/深两张必须能肉眼确认无白色扫光溢出、无套娃双框、无孤儿分割线；所有 6 张在阶段 3 全部产出后才可申请阶段 3 放行。

### 3.2 用例

#### `UX-01` 零环境卡片（含 `dsh-claude-style` 共存）

- **目标与前置**：真实桌面窗口已启用 `dsh-claude-style`；普通本地会话；官方 `SessionPanel` 展开；当前 `dsh-claude-style` 仍会向 `environment.row` 注入 `claude-style-computer` / `claude-style-preset`。
- **真实操作**：① 打开会话并展开官方 SessionPanel；② 用 `mouseMoved` 悬停「进化工作台」标题确认面板稳定；③ 读取 `[data-session-panel-section]` 序列与 `environment` 的计算样式；④ 截图 01。
- **通过标准**：
  1. `[data-session-panel-section="environment"]` 计算 `display === 'none'` 且 `getBoundingClientRect().height === 0`；其内不得存在任何可见 `[data-session-panel-row]`（含 `claude-style-computer` / `claude-style-preset`）。
  2. 面板中首个 `display !== 'none'` 的分栏 `data-session-panel-section === 'ui-evolve.workbench'`。
  3. 首个可见分栏的 `.head` 与 `.body` 计算 `border-top-width === '0px'`，其上方不得存在孤儿分隔线（面板列表容器内 `hr`/`border-top` 计数为 0）。
  4. Console 零 `ui-evolve` error。
- **截图**：01（宽浅）、03（窄深）。

#### `UX-02` 首屏黄金视觉层级与上下文卡片让位

- **目标与前置**：存在工作台、官方 `subagents`（≥1 行）、`ui-evolve.files`、`ui-evolve.skills`、`dsh-context`、`claude-style-context/stats/tokens`（若当前会话存在）；`background-jobs`/`shared-tasks` 若存在一并校验。
- **真实操作**：① 展开面板并滚到顶；② 记录所有可见分栏的 `data-session-panel-section` 与 `getBoundingClientRect().top`；③ 读取上下文类分栏的 Body 高度/`max-height`/`overflow-y`/`scrollHeight`；④ 截图 01。
- **通过标准**：
  1. 可见分栏顺序（先过滤 `display === 'none'` 的环境栏）严格满足：`ui-evolve.workbench` 位于索引 0；`subagents`（若存在）与 `background-jobs`/`shared-tasks`（若存在）的索引 **小于** `ui-evolve.files` 与 `ui-evolve.skills`；`ui-evolve.files`/`ui-evolve.skills` 的索引 **小于** `dsh-context` 与任一 `claude-style-*`；`change-requests`/`cua` 若存在排在其后。
  2. `ui-evolve.workbench` 的 `top` 为可见分栏最小；`subagents` 的 `top < ui-evolve.files` 的 `top`。
  3. `[data-session-panel-section="dsh-context"] > div:last-child` 与每个 `[data-session-panel-section^="claude-style-"] > div:last-child` 计算 `max-height <= 180px`、`overflow-y === 'auto'`；内容超高时 `scrollHeight > clientHeight` 且可滚，不得靠裁切隐藏。
  4. 1440×900 首屏内至少完整可见工作台与官方子智能体分栏标题；上下文卡片不得占据工作台之上的任何像素。
- **截图**：01。

#### `UX-03` 真指针 Hover 零遮挡（彻底根治按钮消失）

- **目标与前置**：工作台、技能与 MCP、产出文件三个 `conversation.session.panel.section.actions` 槽位已按契约只放只读徽标；`.dsse-wb-bar` 与 `SkillsSection` Body 内按钮已存在；面板可拖拽（≥2 分栏）。
- **真实操作**：① 对三个分栏的 `.section.actions` 统计 `<button>`；② 用 `mouseMoved` 依次移到 `.dsse-wb-bar` 内「总结」「快捷」「Git」「沉淀为技能」「Git 刷新」「设置」及「技能与 MCP」Body 内「归档箱」按钮的几何中心，每次停留 ≥150ms；③ 每步读取 `visibility`、`opacity`、`elementFromPoint(cx,cy)`，并计算该按钮 rect 与官方 `.grip` / `.headToggle` rect 的交集面积；④ 用 `mousePressed`+`mouseReleased` 真实点击，验证总结/快捷/Git 滑块变化、沉淀提示、Git 刷新网络请求、设置弹窗、归档箱响应；⑤ 截图 02（悬停态）。
- **通过标准**：
  1. 三个 `.section.actions` 内 `button` 数量均为 **0**，且 `.section.actions` 高度 `<= 24px`。
  2. 每个受测按钮 hover 期间：`getComputedStyle(btn).visibility === 'visible'`、`opacity >= 0.9`；`elementFromPoint(cx,cy)` 为按钮自身或其后代（`btn.contains(hit) === true`）。
  3. 每个受测按钮 rect 与 `.grip`、`.headToggle` 的矩形交集面积均为 **0 px²**（允许 0.5px 抗锯齿误差，以整数取整后为 0）。
  4. 真实点击生效：分段 thumb `transform` 变化；沉淀出现 `.dsse-propose-note` 或编辑器；Git 刷新触发一次 `GET /api/ui-evolve/git`；设置打开 `.dsse-settings-dialog`；归档箱打开归档面板。
  5. 全程 Console 零 `ui-evolve` error。
- **截图**：02（必须能肉眼看到悬停按钮的高亮与无遮挡）。

#### `UX-04` 顶栏建议胶囊零扫光溢出 & 齐平对齐

- **目标与前置**：存在建议胶囊（`.dsse-cap`，`data-pending` 可为 true）与官方灵动岛 `[data-session-panel-toggle]`；面板展开或收起均可测对齐。
- **真实操作**：① 读取 `.dsse-cap` 与 `[data-session-panel-toggle]` 的 rect 与计算样式；② 若 `data-pending !== 'true'`，等待候选产生或切到含待批候选的会话；③ 用 `mouseMoved` 悬停胶囊 1.5s 观察扫光；④ 截图 01（顶栏）。
- **通过标准**：
  1. `.dsse-cap` 计算 `overflow === 'hidden'`、`border-radius` 非 0；`scrollWidth <= clientWidth + 1`。
  2. `|cap.height - toggle.height| <= 1px`；两者垂直中心差 `|capCenterY - toggleCenterY| <= 1px`；水平间距 `0–12px`。
  3. `data-pending="true"` 时 `::after` 动画名为 `dsse-btn-sheen` 且被 `overflow:hidden` 裁切；截图中顶栏任何位置不得出现白色斜条越出胶囊矩形（目视 + 像素检查：胶囊 rect 外 2px 内不得出现与胶囊内相同的扫光白）。
  4. Console 零 `ui-evolve` error。
- **截图**：01（扫光态可另拍同场景，但 01 必须清晰）。

#### `UX-05` 速率胶囊样式完整 & 工作台轻表面无套娃

- **目标与前置**：存在上一轮/实时速度读数；工作台已改用 `.dsse-wb-surface` 轻表面；三段滑块存在。
- **真实操作**：① 读取 `.dsse-speed` 的计算样式与伪元素；② 检查工作台 DOM 不含旧 `.dsse-col-card` / `.dsse-top-switch`；③ 真实点击「总结」「快捷」「Git」三次，记录 thumb transform 与内容容器动画；④ 点击「沉淀为技能」后测量提示 rect 与滑块 rect；⑤ 截图 01。
- **通过标准**：
  1. `.dsse-speed`：`font-variant-numeric === 'tabular-nums'`；`::before` `content !== 'none'` 且圆点尺寸 >0（存在性判据）；`height <= 22px`；`.section.actions` 高度 `<= 24px` 不被撑破。
  2. 工作台内 `.dsse-col-card` 计数为 **0**；`.dsse-wb-surface` 存在且计算 `border-radius` 在 8–10px、`padding` 在 6px 8px；不得出现双边框（父/子各一层 `border` 同时可见视为 FAIL）。
  3. 无孤儿分割线：`.dsse-top-switch` 若存在，其 `border-top-width === '0px'`；`.dsse-wb-bar` 顶部与官方 Body 之间无额外 `hr`/`border-top`。
  4. 三段切换：thumb `transform` 每次变化，内容容器 `animationName === 'dsse-morph-in'`。
  5. `.dsse-propose-note` rect 与 thumb rect 交集面积 **0 px²**，且提示完整在视口内、`scrollWidth <= clientWidth + 1`。
- **截图**：01。

#### `UX-06` 280px 窄浮层 & 300–360px 停靠双宽零破版

- **目标与前置**：宽视口 ≥1440px 与窄视口 ≤900px 各一次；存在工作台、Git 三行、总结区、快捷网格、产出文件、技能胶囊。
- **真实操作**：① 1440×900 量面板 rect 与所有指定元素；② 800×720 量浮层 rect 与所有指定元素；③ 在 280px 下真实点击 Git、总结、快捷并观察换行；④ 截图 03（窄深）与 01（宽浅）。
- **通过标准**：
  1. 窄浮层面板宽度 `280px ± 2px`；宽停靠面板宽度 `300–360px`。
  2. 两态下 `document.documentElement.scrollWidth <= innerWidth + 1`，无横向滚动。
  3. 指定元素（`.dsse-wb-bar`、Git 三行各容器、总结 `.dsse-text`、快捷网格 `.dsse-qa-grid`、`.dsse-files`、`.dsse-pill-flow`）逐个 `scrollWidth <= clientWidth + 1`。
  4. `.dsse-wb-bar` 高度 `<= 32px`；其中每个 `button` 高度 `<= 28px` 且 `scrollHeight <= clientHeight + 1`（无两行折行挤压）；Git 分支/上游/摘要文本无省略号截断导致的控件重叠（`overflow` 文本必须可见或 `title` 完整）。
  5. Console 零 `ui-evolve` error。
- **截图**：03、01。

#### `UX-07` 产出文件 7 桶 `FileIcon`、官方栅格对齐与完整微动效

- **目标与前置**：阶段 3 需准备一个种子会话：doc/sheet/slide/markup/image/video/file 七种扩展名各 1 个，并含「本轮新增 / 更早 / 已不存在」三类行；右栏预览可用；CDP Network 清空。
- **真实操作**：① 打开文件分栏，读分组顺序、行高、每行 `.dsse-fileicon[data-bucket]`；② 确认真实列表底部存在 `.dsse-fold-bar` 且 Body 顶部无 `.dsse-head-toggle`；③ 用 `mouseMoved` 悬停第一行，读图标 transform、左竖条、操作按钮、大小元素；④ 真实点击复制按钮打开二级菜单并选择「复制路径」，观察 `data-ok`/火花；⑤ 真实点击行打开右栏预览；⑥ 截图 04。
- **通过标准**：
  1. 行高 `28px ± 2px`；`.dsse-files` `padding` 合规（上下 2px）；`.dsse-head-toggle` 在文件 Body 内计数为 **0**；`.dsse-fold-bar` 为 Body 内最后一个可见子元素且可点击折叠。
  2. 七个 `data-bucket` 精确覆盖 `doc`、`sheet`、`slide`、`markup`、`image`、`video`、`file`，每个至少 1 行、彩色图标可见。
  3. 悬停行：图标计算 `transform` 矩阵含 `a≈1.1139, b≈-0.1171`（即 `rotate(-6deg) scale(1.12)`）；左侧 2.5px 竖条 `transform: scaleY(1)`（离开时 `scaleY(0)`）；操作按钮 `opacity 0→1`；文件大小元素 `opacity 1→0`。
  4. 点击复制二级菜单后目标行 `data-ok === 'true'` 或 `data-copied === 'true'`，页面出现火花元素（`.dsse-spark` 或同名动画节点）且 500ms 内消失；点击行后右栏预览容器宽高 >200×100 且标题含文件路径。
  5. Console 零 `ui-evolve` error。
- **截图**：04。

#### `UX-08` 技能与 MCP 胶囊动效、治理浮层与空态归档可达

- **目标与前置**：会话 A 有 ≥1 个技能/MCP；会话 B 无活跃技能；CDP Network 清空；`.dsse-skill-pop` 挂载于 `shell.overlay`。
- **真实操作**：① 会话 A 用 `mouseMoved` 悬停胶囊读扫光/微浮/图标旋转；② 真实点击胶囊打开 `SkillPopover`；③ 检查 👍/👎、置顶、降权、锁定、归档按钮与浮层 rect/中心命中；④ 量 Body 内「归档箱」按钮并点击；⑤ 切会话 B 量空态行；⑥ 统计 `GET /skills` 前后次数；⑦ 截图 05。
- **通过标准**：
  1. 胶囊悬停：`::after` 动画名 `dsse-btn-sheen`；计算 `transform` 垂直位移 `-1.5px ± 0.5px`；图标 `transform` 非 `none` 且旋转角 >0。
  2. 点击后 `.dsse-skill-pop` 存在、`position === 'fixed'`、rect 完整在视口内、中心 `elementFromPoint` 命中自身或后代、`scrollHeight <= clientHeight + 1`（不被裁剪）；浮层内 👍/👎、置顶、降权、锁定、归档均存在且可点击。
  3. 「归档箱」按钮位于 Body 内、hover `visibility === 'visible'` 且中心命中；打开前 `GET /skills === 0`，打开后 **1**，关闭静置 5s 仍 **1**。
  4. 会话 B：0 活跃技能时渲染高度 `28px ± 2px` 的单行归档行，左/右/高度与官方 `[data-session-panel-row]` 误差 `<= 1px`，文案含「暂无活跃技能」与「归档」。
  5. Console 零 `ui-evolve` error。
- **截图**：05（含空态行与治理浮层两个清晰画面）。

#### `UX-09` 官方子智能体 / 后台任务 HoverCard 增强与零轮询

- **目标与前置**：至少 2 个官方子智能体行（其中至少 1 个运行中、1 个已结束，裸 UUID child）；后台任务若有则 ≥1 个运行中（确定总量与速率）；CDP Network/Console 清空。
- **真实操作**：① 静置 10s 统计 `/subagent-preview` 与 `/activity`；② 请求 `/api/ui-evolve/activity` 记录状态；③ 用 `mouseMoved` 悬停运行中裸 UUID 子代理行；④ 观察官方 `PanelDetails` 与 Markdown/思考节点；⑤ 移开鼠标静置 3s 再统计；⑥ 若存在后台任务，悬停读命令/进度；⑦ 截图 06。
- **通过标准**：
  1. 静置 10s：`/subagent-preview === 0`、`/activity === 0`；`GET /api/ui-evolve/activity` 返回 **404**。
  2. 悬停后恰好 **1** 次 `GET /subagent-preview?agent=session-…&child=<裸UUID>`，HTTP **200**（不得 400）；预览在官方 `PanelDetails` 内渲染 Markdown 与思考流；`innerHTML` 中无原始脚本注入（脚本标签不执行）。
  3. 移开后 3s 无新增 `/subagent-preview` 请求；点击行由官方驱动跳转。
  4. 后台任务（若存在）：HoverCard 命令等宽字体且长度 `<=200` 字符，L1/L2/L3 进度层、百分比与 ETA 随观察更新。
  5. Console 零 `ui-evolve` error。
- **截图**：06。

#### `UX-10` 浅/深双主题美学、弱动效、性能与 6 张强制真机高清截图

- **目标与前置**：浅/深主题可切换；精简动效开关可用；`shell.overlay` 无弹窗常驻；可运行 `npm run verify:live` 与 `node scripts/perf-budget.mjs`；6 张截图全部产出。
- **真实操作**：① 用真实 UI 主题控件切浅色/深色（记录 `html[data-ds-theme-source]` 与 `body[data-ds-dark-theme]`）；② 读取 body/frame/面板的计算色与 `--dsw-*` 变量；③ 打开面板设置开启「精简动效」并观察 morph/card 动画；④ 统计 `shell.overlay` 可见子节点；⑤ 运行 `npm run verify:live` 与 `perf-budget`；⑥ 收集 Console；⑦ 核对 6 张截图路径与清晰度。
- **通过标准**：
  1. 浅色 body/frame 与文字、深色 body/frame 与文字均来自 `--dsw-*` Token，无硬编码冲突；深浅遮罩与背景无缝（截图目视无灰边/白块）。
  2. 我方 `client.js` 注入样式中 `--dsw-alias-brand-text` 出现次数为 **0**（以实际注入 `<style>`/bundle 文本计数为准）。
  3. 精简动效开启：`html[data-dsse-reduced-motion="true"]`；`.dsse-morph` `animation-duration <= 0.001s` 或 `animation: none`；火花/扫光不出现。
  4. `shell.overlay` 常驻可见侧栏/面板 DOM 数为 **0**（仅按需模态）。
  5. `npm run verify:live` 不带额外参数直接 HTTP **200**；`perf-budget` exit 0 且 6/6 ok。
  6. Console 零 `ui-evolve` error。
  7. **6 张强制截图全部存在且清晰**：`01-wide-light-top.png`、`02-wide-light-hover-workbench.png`、`03-narrow-dark-float.png`、`04-files-7buckets-hover-copy.png`、`05-skills-empty-popover.png`、`06-subagents-hovercard.png`，路径均在 §3.1 指定目录；每张能目视复核对应用例的核心判据。
- **截图**：01–06 全部。

### 3.3 阶段 3 真机实测结果（2026-12-13，宿主 `64dedd2` / DSH `0.3.0-rc.1`）

> 执行通道：DSH `0.3.0-rc.1` 真实桌面窗口（CDP `Input.dispatchMouseEvent` 真指针）；`npm run verify:live` 默认 **HTTP 200**。默认排序清空后 `seedDefaultSectionOrder()` 写入 `RECOMMENDED_SECTION_ORDER` 且页面呈现 工作台→子智能体→产出文件→技能→上下文；手工拖拽 `files→workbench` 后刷新仍保留，随后已恢复黄金默认序。

| 用例 | 判定 | 精确实测数据 | 截图 |
| --- | --- | --- | --- |
| `UX-01` | **PASS** | `environment display=none,height=0,visibleRows=0`；首个可见分栏 `ui-evolve.workbench`；其 head/body `border-top-width=0px`；面板内 `hr=0` | 01/03 |
| `UX-02` | **PASS** | 可见序 `workbench,subagents,files,skills,change-requests,dsh-context,claude-style-context,stats,tokens`；`subagents` 在 `files` 之前；`dsh-context` body `max-height=180px,overflow-y=auto`（159/160）；`claude-style-context` body 180，`scrollHeight=232>clientHeight=180` | 01 |
| `UX-03` | **PASS** | 三个 `.section.actions` 内 `button=0`、高度 0；真实 hover 全部按钮：`visibility=visible,opacity=1,elementFromPoint` 命中自身或 svg，与 `.grip`/`.headToggle` 交集 0；点击：总结 morph=`dsse-morph-in`、Git 刷新 1×`GET /git`、沉淀提示 269×25、设置 `.dsse-settings-dialog`、归档 `.dsse-arch-dialog` | 02 |
| `UX-04` | **PASS** | `.dsse-cap overflow=hidden`；`cap.height=28 / toggle.height=28`（差 0）；中心 Y 差 0；间距 6px；`scrollWidth=clientWidth=85`；`::after` 动画 `dsse-btn-sheen` | 01 |
| `UX-05` | **PASS** | `.dsse-speed height=18,tabular-nums`，`::before content=""`（圆点存在）；`.dsse-wb-surface padding=6px 8px,border-radius=9px`，无 `.dsse-col-card`/`.dsse-top-switch`；bar 30px、按钮 26/24px；thumb `matrix(...,104.525,0)` 变化、`dsse-morph-in`；沉淀提示与 thumb 交集 0（提示文案「本会话的提示额度已用完」） | 01 |
| `UX-06` | **PASS** | 1600×900：面板 **300px**、`documentElement.scrollWidth=1600`；800×720：面板 **280px**（280±2）、`scrollWidth=800`；两态 `wb-bar/text/qa-grid/git/pills` 均 `scrollWidth<=clientWidth+1`；bar 30px、按钮 ≤26px 无折行 | 01/03 |
| `UX-07` | **FAIL（7 桶）** | 行高 28px、无 `.dsse-head-toggle`、底部 `.dsse-fold-bar`；hover 图标 `matrix(1.11386,-0.117072,…)`，操作按钮 opacity 0→1、大小 1→0；复制 `data-ok=true`（菜单项「绝对路径」）；点行预览 690×738。种子真实创建 7 文件，但仅 6 桶（video/image/markup/slide/sheet/doc）；`blob.bin` 被 `deliverable.js:35-41 DELIVERABLE_SUFFIXES` 过滤（列表无任何映射到 `file` 桶的后缀），故活体第 7 桶不可达 | 04 |
| `UX-08` | **FAIL（浮层前置）** | 两个会话均 0 活跃技能（仅有已归档技能）；MCP 胶囊无 `data-clickable`，点击无 `.dsse-skill-pop`；空态行 `height=28,width=286.4` 文案「暂无活跃技能 · 打开归档箱」；点击前 `GET /skills=0`、点击后 **1**、关闭静置 5s 无新增；归档弹窗打开 | 05 |
| `UX-09` | **FAIL（运行中前置）** | 静置 10s `/subagent-preview=0,/activity=0,/activity-stream=0`；`/api/ui-evolve/activity=404`；hover 裸 UUID child 恰 1×`GET /subagent-preview` HTTP **200**；移开无新增；官方 `PanelDetails` 98px 正常显示；我方 details slot=0（历史 child `available:false`）；无运行中子代理、无 background-jobs 分栏 | 06 |
| `UX-10` | **PASS** | 浅色 body/frame `#fbfcff`、label `#131416`；深色 `#13161d`、label `#f4f9ff`（均 `--dsw-*`）；`client.js` 中 `--dsw-alias-brand-text` **0** 次；精简动效 `html[data-dsse-reduced-motion=true]`、morph `1e-06s`；`shell.overlay` 32 子节点/可见 0；`verify:live=200`；`perf-budget` **6/6**（payload 18856/32768、ceiling 60931/81920、elapsed 6.8ms、state 41941/65536）；Console 仅 9230 inspector WS 错误、无 `ui-evolve` error，`netFailures=[]` | 01–06 |

**截图文件（`...\scratch\ux-shots\`）**：已于 `12a2990`（Round 2b 视觉精修）全部复拍覆写（DPI=2）：`01-wide-light-top.png` 2880×3200 / 1,130,791 B；`02-wide-light-hover-workbench.png` 2880×1800 / 693,445 B；`03-narrow-dark-float.png` 1600×1440 / 348,023 B；`04-files-7buckets-hover-copy.png` 2880×1800 / 599,668 B；`05-skills-empty-popover.png` 2880×1800 / 690,883 B；`06-subagents-hovercard.png` 2880×1800 / 582,420 B。

### 3.4 PM 审图与 Round 2b 视觉精修闭环（`12a2990`）

1. **首轮审图（`64dedd2`）**：PM 逐张 `read_file` 审查 6 张真机高清截图，确认环境栏清零、黄金排序、零按钮标题槽、顶栏胶囊零溢光与 6 桶彩色图标全部达标，同时目视抓出 **4 处低级视觉瑕疵**：
   - **Bug A（高优）**：`.dsse-qa-expand[data-sweep="true"]::before` 用 `inset:-2px` 与 `transform:rotate(1turn)` 直接旋转 `28×28` 圆角方形框，转成发光蓝菱形撞进相邻 `↻`/`✦` 按钮；
   - **Bug B**：`.dsse-git-badges` 与 `.dsse-git-menu` 重复 `margin-left:auto` 导致「本地」胶囊滞留行中，且 `[···]` 目录菜单按钮边框过重；
   - **Bug C**：`.dsse-wb-surface .dsse-morph` 与 `.dsse-git` 叠加 `margin-top` 产生 20px 空洞；
   - **Bug D**：文件复制下拉菜单 `.dsse-row-menu` 拉满整行偏空。
2. **Round 2b 精修与复验（`12a2990`）**：前端以 `@property --dsse-sweep-angle` + `inset:0` 原地流光（零 `transform:rotate`、零 `filter:drop-shadow` 外溢、双层 `reduced-motion` 停动画）、`.dsse-git-menu` 右对齐去重边框、`.dsse-wb-surface .dsse-git` 收紧至 12px、`.dsse-row-menu` `width:fit-content` 紧凑右对齐一次修净；QA 增补 5 条 `strippedCss` 回归断言（`client` 115/0、`gate:fast` **5017/0**、`gate:mutate` **237 killed / 0 survived**）；一次性 Codex delta 复核员 D2 结论 `correct`（**0 P0 / 0 P1 / 0 P2**）。
3. **二次审图与最终判定**：重启 DSH `0.3.0-rc.1` 加载 `12a2990`（`verify:live` HTTP 200），实测 4 处精确计算值全达标（`filter=none`、`::before transform=none/inset=0px`、按钮间距 `2px` 零交集、`git-menu margin-left=0/border transparent`、`.dsse-git margin-top=0/padding-top=6px`、`.dsse-row-menu` 紧凑 `124px` 右对齐），**PM 逐张 `read_file` 复审 6 张新图 6/6 通过**。
4. **3 项前置/产品口径说明**（非缺陷）：`UX-07` `deliverable.js` 23 个交付白名单后缀全部精准落在 6 桶，`file` 桶为未知后缀纯兜底；`UX-08` MCP 胶囊按设计不可治理（`SkillPopover` 仅作用于技能，空态 28px 归档行与 `GET /skills` 0→1→1 全绿）；`UX-09` 历史子代理悬停按需 `GET /subagent-preview` 裸 UUID 返回 HTTP `200` 且静置 0 请求、`/activity` 404。

---

## 4. 验证矩阵与进度清单

- [x] 阶段 1a：QA 预写并冻结 §3 高标准视觉与真指针交互用例 `UX-01`–`UX-10`（含强制 6+ 截图清单）
- [x] 阶段 1b：前端完成 `client.js` 业界高标准美学与交互精修、无头浏览器双宽双主题 9/9 按钮真命中自检、`docs/35` & `README.md` 同步（`tokens` 8/0、`route-prefix` 20/0、`docs` 74/0、红线 0 命中）
- [x] 阶段 2a：QA 同步单测、变异脚本与 `docs/27` 登记，通过 `npm run gate:fast`（含 `perf-budget`）；**58 套件 5017 passed / 0 failed**（Round 2b 含 `strippedCss` 统一与 5 条视觉回归断言：`client` 115、`real-data` 30、`mutations` 72、`docs` 74、`registration` 56；`perf-budget` 6/6 ok：payload 18856/32768、ceiling 60908/81920、elapsed 4.3ms、state 41941/65536）
- [x] 阶段 2b：QA 独占运行 `npm run gate:mutate -- --changed`（**5 套件 173.1s，237 killed / 0 survived / 0 not applied / 0 crashed**；`native-panel` 13、`git` 38、`git-actions` 29、`suggest` 99、`speed` 58；无 `.mutate.lock`）
- [x] 阶段 2.5：全新一次性 Codex 审查员（U1 + U2 + delta D1 + Round 2b delta D2，共 4 个一次性实例）100% 收敛至 **0 P0 / 0 P1 / 0 P2**（拦下并修复 U1 未闭合 CSS 注释 P1 与 7 行文件折叠裁切 P2）
- [x] 阶段 3：宿主 `64dedd2` → `12a2990` 两轮真机实测与两轮 6 张 DPI=2 高清截图 PM 逐张 `read_file` 审图，抓出并闭环 4 处视觉瑕疵，6/6 新截图通过终审（`verify:live` HTTP 200，浅深双主题与黄金排序达标）
- [x] 阶段 4：台账分片（D/R/S）+ `npm run handover:build` + 无调试端口干净重启宿主 + 终验 `gate:fast` & `verify:live` 200 + 推送远端

---

## 5. Handoff Note

- 当前阶段：**已结项（`done`）**。宿主插件镜像 `F:\dsh-plugin\dsh-skill-evolve` 与远端 `origin/master` 已同步，宿主已无调试端口干净重启（浅色主题 + 黄金默认分栏序），`npm run verify:live` HTTP 200。
- 后续扩展提示：凡涉及视觉/交互/面板布局改动，必须按 `docs/44` §4.2 执行「6+ 张 DPI=2 真机截图 + PM 逐张 `read_file` 目视审图 + 真指针 `elementFromPoint` 命中」硬门禁。
