# 34 · `ui-evolve` 紧凑布局、人性化交互与高性能动效重构方案

> **状态**：已实现并通过自动化门禁、变异测试、独立代码审查收敛与实机验收（含一至三期定稿）  
> **配套可交互原型**：[`prototypes/34-ui-evolve-compact-ux.html`](./prototypes/34-ui-evolve-compact-ux.html)  
> **适用手册**：[`docs/27-开发与集成手册.md`](./27-开发与集成手册.md) §7、[`docs/28-性能审查手册.md`](./28-性能审查手册.md)

---

## 0 · Q1–Q4 前置核对（`docs/27` §7）

- **Q1 · 它属于哪个包**：全部属于 `packages/ui-evolve`（主改动位于 `packages/ui-evolve/lib/client.js` 及其测试/变异锚点；二期仅在 `lib/gutter.js` 增量导出三档宽度吸附常量与函数并经 `npm run sync` 同步）。不触碰 `packages/core`、`packages/skill-evolve`、`packages/mcp-evolve`，也不改动宿主 HTTP 路由或 `/panel` 载荷结构。
- **Q2 · 有没有先例可以照搬**：
  1. **本仓库既有原型先例**：[`docs/prototypes/30-quick-actions.html`](./prototypes/30-quick-actions.html) 的单文件零依赖、宿主 `--dsw-*` 深浅双主题 token 映射与三档列宽（220 / 300 / 460 px）验收模式；`client.js` 中 `Modal` 的 `data-closing="true"` 退场机制与 `dsse-qa-sweep` 的 `prefers-reduced-motion` 降级模式。
  2. **外部 UI/UX 设计技能参考**（本机与 Marketplace 未内置现成 UI 技能，经调研提炼以下三套开源 Agent 技能的核心工程规范）：
     - `emil-design-eng`（`emilkowalski/skills`）：快启柔停 `ease-out` 曲线、非对称出入场时长（入 200–250 ms / 出 150–180 ms）、严格只动画 GPU 合成属性（`transform` / `opacity`）、禁止 `scale(0)` 改用 `scale(0.96)` + `opacity`、按压微缩 `scale(0.97)`。
     - `ui-ux-pro-max`（`nextlevelbuilder/ui-ux-pro-max-skill`）：可发现性优先（不隐藏高频入口）、操作空间稳定性（控件不跳位）、减少步数、零抖动即时反馈、防误操作二次确认。
     - `frontend-design`（`anthropics/skills`）：保留既有视觉语言与 `--dsw-*` 配色体系，通过排版密度、信息分组与留白收敛提升高级感，不另起色板。
  3. **删掉的历史**：不涉及已删除的四路文件采集器（D-241），完全保留 `lib/deliverable.js` 白名单与现有数据流。
- **Q3 · 它会不会让「每个事件」多走一次**：**不会**。零新增宿主事件监听、零新增 `revisions.bump`、零新增 `/panel` 字段或 `fs.stat` 调用。客户端仍沿用 `panelSignature` 跳过机制；卡片入场动效仅在会话首次加载完成时触发一次，后台 SSE 增量刷新不重播入场动画。
- **Q4 · 怎么知道它成了**：
  1. 300 px 默认列宽下，6 个技能/MCP 胶囊流卡片高度 **≤ 95 px**（改前纵向列表约 240 px，节省 ≥ 60% 垂直高度）；
  2. 产出文件卡单行高度 **24 px**，默认 **7 行免折叠**（改前 `FOLDED_FILES = 4`），常规会话一屏完整可见；
  3. 顶部主卡切换由 4 步降至 **1 次点击**且重启宿主后持久化生效；文件相对路径复制由 2 次点击 + 列表下顶降至 **1 次点击 + 下方行 `offsetTop` 变动 0 px**；
  4. `npm run gate:fast`（含 `test/tokens.test.mjs`、`test/gutter-drift.test.mjs`、`test/registration.test.mjs`、`scripts/perf-budget.mjs`）全绿，`npm run gate:mutate -- --changed` 逃逸归零，独立审查收敛至 0 P0 / 0 P1 / 0 P2。

---

## 1 · 问题

当前 `ui-evolve` 面板在真实高频使用中暴露出三类体验瓶颈：

1. **下半区空间利用率低，频繁以折叠妥协**：
   - 「技能与 MCP」卡采用纵向 `dsse-row` 列表（每行 28 px + 3 px gap），使用 5–6 个技能/MCP 即占去 ~210–240 px，将「产出文件」卡挤出首屏。
   - 「产出文件」卡 `FOLDED_FILES = 4`，叠加多层卡片内边距（`.dsse-card-head` 7 px/11 px、`.dsse-card-body` 11 px、卡片间距 10 px），仅能直视 4 个文件，稍多交付物就被折叠截断。
2. **多处交互存在反直觉摩擦**：
   - **展开按钮隐身且跳位**：`.dsse-expand` 默认 `opacity: 0`（必须 hover 才现身），折叠态浮于底部渐变上遮挡末行，展开后跳到文档流下方，违背可发现性与空间稳定性。
   - **顶部主卡切换路径过深**：在「上一轮总结」与「快捷操作」之间切换需点齿轮 → 开弹窗 → 改下拉框 → 点完成（4 步）。
   - **路径复制需 2 次点击且顶动列表**：点击行尾复制按钮会在列表流中插入 `.dsse-row-menu` 块，把下方全部文件行往下顶；复制完成仅让 14 px 图标短暂变绿。
   - **快捷操作卡细节摩擦**：折叠态模型建议带（`"N 条模型建议，展开查看"`）是一行不可点击的 `<p>`；编辑态 hover 格子时 `.dsse-qa-veil` 将名称隐藏（`opacity: 0`），导致看不清正在编辑哪一条；点击 `×` 无二次确认即永久删除。
   - **反馈缺失与控件风格割裂**：刷新按钮点击无旋转反馈；设置弹窗原生 checkbox 样式与整体卡片质感割裂。
3. **动效匮乏且缺乏统一手感**：
   - 目前仅有简单的 `background-color` / `opacity` 过渡与快捷卡折叠光环，缺少卡片入场、按压回弹、平滑折叠、图标状态形变与弹窗阻尼等丝滑微交互。

---

## 2 · 真实数据

基于当前 `packages/ui-evolve/lib/client.js` 样式常量与本机真实会话基线（2026-12-04 实测 `npm run gate:fast`：5178 passed / 0 failed，`perf-budget.mjs` 实测 19 个真实会话，最大交付会话 61 行，热路径 11.5 ms）：

| 区域 | 改前实测尺寸 / 步数 | 改后目标尺寸 / 步数 | 改善量 |
| --- | --- | --- | --- |
| 技能与 MCP 卡（6 项，300 px 宽） | 标题 33 px + body padding 22 px + 6×28 + 5×3 = **238 px** | 标题 27 px + body padding 12 px + 2 行胶囊 (2×24 + 4) ≈ **81 px**（≤ 95 px） | **节省 ~157 px（-66%）** |
| 产出文件卡（单行 / 免折行数） | 28 px 行高 + 3 px gap；默认 **4 行**（121 px） | 24 px 行高 + 2 px gap；默认 **7 行**（180 px） | **首屏免折文件数 +75%** |
| 顶部主卡（总结 ↔ 快捷）切换 | 齿轮 → 弹窗 → 下拉框 → 完成（**4 步**） | 顶栏内嵌分段控件（**1 步**） | **交互步数 -75%** |
| 文件相对路径复制 | hover → 点复制 → 列表下顶 → 点相对路径（**2 次点击 + 列表跳动**） | hover → 单击「复制」直接复制相对路径（**1 次点击 + 0 px 跳动**） | **零布局抖动** |
| 快捷卡建议带展开 | 必须找右上角 22 px 折叠图标 | 整行提示条直接可点展开 | **点击热区扩大 > 10×** |

---

## 3 · 选项与代价

| 维度 | 选项 A（不改） | 选项 B（整体大改含顶部主卡与后端） | 选项 C（本方案：保留风格与顶卡 + 紧凑下半区 + 人性化交互 + GPU 动效） |
| --- | --- | --- | --- |
| 视觉风格 | 保持不变 | 引入新色板/重写顶卡，破坏用户肌肉记忆与宿主 token 契约 | **100% 沿用宿主 `--dsw-*` token 与顶部主卡外观** |
| 信息密度 | 技能+文件仍频繁折叠 | 改动面扩散至后端与几何 | **技能改流式胶囊 + 文件 24 px×7 行免折**，不碰后端与 `gutter.js` |
| 交互成本 | 6 处摩擦长期存在 | 需新增路由或状态文件字段 | **纯客户端重构 6 处高频摩擦**，复用现有 `POST /config` 等路由 |
| 动效与性能 | 几乎无动效 | 引入第三方动画库（违反无构建手写 bundle 约束） | **纯 CSS 阻尼曲线 + 仅 `transform`/`opacity` 合成层动画**，零运行时依赖 |

---

## 4 · 选择与理由

选择 **选项 C**，并拆分为四个明确阶段实施：

### 阶段 A · 紧凑布局重构（顶部主卡保持原样式）
1. **顶部主卡不变**：`.dsse-col-top` / `.dsse-col-card` 保留原有吸顶结构、`Recap` 5 行展示与 `QuickCard` 5 列网格布局。
2. **「技能与 MCP」改为紧凑流式胶囊（`.dsse-pill-flow`）**：
   - `display: flex; flex-wrap: wrap; gap: 4px`，每个胶囊 `min-height: 24px; padding: 2px 8px; border-radius: 999px`，含 13–14 px 图标 + 名称 + 精简状态/工具数（本插件技能保留 `--dsw-alias-state-business-tertiary` 轻 tint，MCP 显示工具数角标）。
   - 默认折叠最大高度 `54px`（约两行，`SKILLS_FOLD_COUNT = 6`），超过 6 项时通过卡片头常驻按钮一键展开。
3. **「产出文件」高密度列表**：
   - `.dsse-card-head` 压缩至 `6px 10px`，`.dsse-card-body` 压缩至 `6px 8px`，嵌入式卡片间距 `.dsse-rail[data-embedded="true"]` 从 `10px` 收至 `8px`。
   - 文件行 `.dsse-row` 高度从 `28px` 收至 `24px`，gap 从 `3px` 收至 `2px`；`FOLDED_FILES` 从 `4` 提至 **`7`**，展开态 `FILE_LIST_MAX_PX` 提至 `12 * 24 + 11 * 2 = 310px`。

### 阶段 B · 人性化交互重构（6 项定点优化）
1. **常驻、不跳位的卡片头折叠控件**：在「产出文件」与「技能与 MCP」卡片头右侧提供常驻轻量按钮（`.dsse-head-toggle`，如 `+3` / `展开全部 (9)` / `收起`），鼠标无需悬停即可发现，展开前后点击坐标固定不变。
2. **顶部主卡一键分段切换**：在 `.dsse-col-card` 顶栏区嵌入紧凑分段开关（`总结 | 快捷`），单击直接调用既有 `saveConfig({ topCard })`，设置弹窗保留该选项与详细说明。
3. **文件路径一键复制 + 零跳动双选**：
   - 悬停文件行时，行尾在原本文件大小槽位上平滑浮现紧凑操作组：`[复制]`（一键复制相对路径，工作区外自动复制绝对路径）+ `[绝]`（一键复制绝对路径，仅工作区内文件显示，否则只显示单按钮）。
   - 取消撑开列表的内联 `.dsse-row-menu`，点击后直接写入剪贴板，高亮成功/失败颜色（`.dsse-row-copy[data-ok="true"|"false"]`）并保持行高亮 1.5 s，下方行零位移。
4. **快捷操作卡人性化**：
   - 折叠态模型建议提示改为 `<button class="dsse-qa-agent-line">`，整行点击直接展开；
   - 编辑态 hover 格子保留 `.dsse-qa-name` 可见，改为右上角编辑徽标高亮，避免看不清名称；
   - 删除按钮增加原地二次确认态（首次点击变红脉冲提示确认，**2500 ms** 超时或退出编辑态自动重置），防止误删。
5. **刷新按钮旋转反馈**：点击 `.dsse-refresh` 触发 360° 阻尼旋转（**`520ms var(--dsse-ease-out)`**）。
6. **设置弹窗滑动开关**：将 checkbox 美化为与宿主 token 一致的 Toggle Switch（底层保留原生 `<input type="checkbox">` 无障碍语义与键盘操作）。

### 阶段 C · 高性能丝滑动效体系（GPU 合成特效）
- **统一缓动曲线**：
  - `--dsse-ease-out: cubic-bezier(0.22, 1, 0.36, 1)`（入场、展开、浮层）
  - `--dsse-ease-spring: cubic-bezier(0.34, 1.52, 0.64, 1)`（弹簧滑块、按钮回弹）
  - `--dsse-ease-smooth: cubic-bezier(0.4, 0, 0.2, 1)`（分段、悬停、色彩过渡）
- **性能铁律**：
  1. 高频动效只操作 `transform` 与 `opacity`，禁用 `width`/`height`/`top`/`left`/`margin` 过渡；
  2. 卡片跟随聚光灯（`.dsse-spot`）通过 `requestAnimationFrame` + `WeakMap` 节流，仅在指针悬停卡片时更新局部 `--dsse-mx` / `--dsse-my`，不悬停时 `opacity: 0` 零开销；
  3. 点击水波纹（`.dsse-ripple`）与复制微光粒子（`.dsse-spark`）限 **6 颗** 且在 **400–460 ms** 内自动销毁 DOM 节点；
  4. 仅在会话首次就绪时播卡片错峰入场（45 ms 递增，280 ms `ease-out`），严禁后台 SSE 增量刷新重播入场动画；
  5. 全局通过 `@media (prefers-reduced-motion: reduce)` 与 `reducedMotion()` 自动关闭全部动画、伪元素无限循环、聚光灯与粒子/涟漪特效。
- **已实现特效覆盖范围**：
  1. **卡片错峰浮入 & 指针跟随聚光灯**（`.dsse-rail[data-enter="true"]`、`.dsse-spot`）；
  2. **顶部主卡弹簧滑动分段器 & 内容切换柔焦浮入**（`.dsse-seg-thumb`、`.dsse-morph`）；
  3. **待审「建议」流光扫面 + 脉冲计数角标**（`.dsse-queue[data-pending="true"]` 4.8 s 扫光与雷达脉冲环）；
  4. **输出速度脉冲呼吸灯 + 刷新 360° 阻尼旋转**（`.dsse-speed[data-live="true"]::before`、`.dsse-refresh[data-spinning="true"]`）；
  5. **快捷操作格悬停轻浮、编辑态可读保护与删除警示红晕脉冲**（`dsse-danger-pulse`）；
  6. **技能与 MCP 胶囊悬停轻浮与首方技能色板区分**（`.dsse-pill[data-own="true"]`）；
  7. **产出文件行点击水波纹与复制成功 6 颗微光粒子爆发**（`.dsse-ripple`、`.dsse-spark`）；
  8. **下一步建议芯片错峰滑入、光点/扫光引导 & 箭头右弹**（`.dsse-suggest-item`、`spawnRipple`）；
  9. **模态层与设置弹窗非对称弹出 + 设置项错峰入场 + 滑动开关**（`dsse-dialog-in`、`.dsse-setting`、`.dsse-switch`）。

### 阶段 D · 门禁、变异、独立审查与真机验收
- 严格遵循 `docs/27` §2 第 3–10 步执行。

---

## 5 · 验收判据与验收路径

### 验收判据
1. **自动化门禁全绿**：`npm run gate:fast` 退出码 0（全量单测 0 failed、`test/tokens.test.mjs` 0 未定义 token、`test/gutter-drift.test.mjs` 0 漂移、`test/registration.test.mjs` 通过、`scripts/perf-budget.mjs` 退出码 0）。
2. **变异测试归零**：`npm run gate:mutate -- --changed` 逃逸数为 0，且 `test/mutations.test.mjs` 期望数同步。
3. **独立代码审查收敛**：按 diff 规模切分 ≤ 200 行/单元，通过一次性子代理 `bounded-diff-code-review`（含完整 Codex rubric 原文）收敛至 **0 P0 / 0 P1 / 0 P2**。
4. **真机量化实测**（300 px 宽，浅色 + 深色主题，兼测 220 px 最窄宽）：
   - 6 个技能/MCP 卡片高度 ≤ **95 px**；
   - 7 个产出文件默认**全部展示不折叠**，单行高 **24 px**；
   - 顶部主卡 1 次点击切换且重启持久化；
   - 文件相对路径 1 次点击复制且下方行 `offsetTop` 变动 **0 px**；
   - 快捷卡建议带整行可点展开、编辑态名称可读、删除需二次确认；
   - 动效仅用合成层属性，无 > 50 ms 长任务，`prefers-reduced-motion` 正确降级。

### 验收路径
1. **原型审阅（本阶段）**：在浏览器打开 [`docs/prototypes/34-ui-evolve-compact-ux.html`](./prototypes/34-ui-evolve-compact-ux.html)，验证紧凑密度、6 项交互改造与 9 组 GPU 华丽特效手感（支持浅/深色、220/300/380 px、「华丽全开 / 轻盈标准 / 减弱动效」三档与「模拟流式输出」实时切换）。
2. **本地门禁与变异**：`npm run gate:fast` → `npm run gate:mutate -- --changed`。
3. **独立审查**：一次性子代理分单元审查 → 修复 P0–P2 → delta 复核 → 写 `docs/handover/entries/YYYY-MM-DD-review-*.md`。
4. **真机验收**：重启 DSH 宿主 → `npm run verify:live` 探活 200 → 活宿主浅/深双主题逐项核验上述 6 条量化指标。

---

## 6 · 明确不做

- **不改配色与视觉语言**：不引入任何 `--dsw-*` 之外的新色板或花哨渐变装饰。
- **不重构顶部主卡主体结构**：`Recap` 摘要区与 `QuickCard` 网格保持既有卡片形态与存储模型。
- **不改后端路由与状态格式**：不动 `api.js`、`index.js`、`session-state.js`、`session-store.js`、`deliverable.js`、`quick-actions.js`，不升级 `STATE_VERSION`。
- **不改 `gutter.js` 几何约束下限与右栏让位核心**：保持 220–460 px 列宽夹取、右栏让位与 turn rail 守护逻辑不变；二期新增 `MONITOR_WIDTH_TIERS = [220, 340, 460]` 与 `snapMonitorWidth()` 实现三档吸附，仍经 `npm run sync` 同步至 `client.js`。
- **不引入任何前端构建步骤或第三方动画库**：`lib/client.js` 仍保持纯手写无构建 bundle。
- **不做幽灵提示特效**：流式输出期间宿主本就不显示幽灵提示，保留 `SuggestGhost` 原状，不做扫字与键帽呼吸动画。

---

## 7 · 二期与三期实机打磨定稿

在一期方案落地并经真机初验后，针对观感与交互细节完成以下 7 项收口重构：

1. **移除快捷作用域筛选并统一顶部开关操作条**：删除 `QUICK_FILTERS`（`全部 / 当前工作区 / 当前会话`）及 `.dsse-qa-head` / `.dsse-qa-filter`；`quickLoad` 统一以 `filter=all` 读取，并将快捷计数（`filled/20`）、编辑按钮与共享展开按钮收拢至 `.dsse-top-switch` 右侧 `.dsse-top-actions`（切至「总结」仅保留可折叠时的 `.dsse-recap-expand`，切至「快捷」展示计数 + 编辑 + 展开；使用 `rowCount` ref 与 `topCard !== "quick"` 保护防止会话切换 `useEffect` 覆盖展开态高度）。
2. **全卡片展开/收起与隐藏到显示入场动效**：`.dsse-card` 增加 `dsse-card-enter`（`backwards` 填充，不覆盖 `:hover` 上浮）；`.dsse-pill-wrap`、` .dsse-files`、`.dsse-qa-grid` 使用平滑 `max-height` 过渡，`.dsse-group[data-group="earlier"|"gone"]` 与 `.dsse-qa-agent-grid` 使用 `dsse-expand-reveal` 动画；`Clip` 使用 WAAPI `node.animate`，并在测量 `scrollHeight` / `clientHeight` 前主动取消在途动画。
3. **技能与产出底部渐隐铺满卡片宽度**：为 `技能与 MCP` 与 `产出文件` 的 `Card` body 增加 `flush: true`（`data-flush="true"`），将 `6px 8px` 内边距下沉至 `.dsse-pill-wrap` 与 `.dsse-files`，折叠渐隐蒙版左右贴齐容器边缘，消除内部“白条”割裂感。
4. **修复技能与产出卡片悬停态**：修正 `.dsse-monitor-body .dsse-card` 规则顺序，恢复 `:hover` 边框高亮、1px 上浮阴影与 240px 暖阳聚光灯效果。
5. **产出文件单复制按钮 + 绝对/相对路径下拉菜单**：每行仅保留单个 `.dsse-row-copy` 按钮，点击展开带入场动效的 `.dsse-row-menu`（「绝对路径」/「相对路径」），保留 `scrollIntoView({ block: 'nearest' })`、Escape / 外部点击关闭及零态火花反馈。
6. **监视列三档宽度阶段吸附**：在 `gutter.js` 导出并内联 `MONITOR_WIDTH_TIERS = [220, 340, 460]` 与 `snapMonitorWidth(asked)`，拖拽 `.dsse-monitor-grip` 按最近档位吸附并公开 `data-dragging` / `data-tier` 与列宽平滑过渡。
7. **三期元素级悬停特效与顶栏「总结」光环对齐**：恢复 `.dsse-pill` 斜向高光扫面（`.dsse-pill::after`）、`:hover` 微浮缩放（`translateY(-1.5px) scale(1.03)`）及图标倾角主色联动；恢复 `.dsse-row::before` 左侧 `2.5px` 弹性光柱、`.dsse-fileicon` 倾角旋转、`.dsse-row-open:active` 微缩反馈，并在不可用状态行上屏蔽上述微动效；同时让 `.dsse-recap-expand` 根据 `recapFolded` 置位 `data-sweep="true" | "false"`，复用 `.dsse-qa-expand[data-sweep]` 旋转彩色光环与外发光。
