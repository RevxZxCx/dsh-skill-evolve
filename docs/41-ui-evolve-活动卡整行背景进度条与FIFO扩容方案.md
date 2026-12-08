# ui-evolve 活动卡整行背景进度条与 FIFO=10 扩容方案

> **状态**：**已实施**（2026-12-08，`packages/ui-evolve/lib/client.js` + `lib/activity.js` 落地，`gate:fast` / `gate:mutate -- --changed` / 独立审查闭环）  
> **前置方案**：[`docs/38`](./38-ui-evolve-子代理与后台任务监控卡方案.md)、[`docs/39`](./39-ui-evolve-后台进度扩展与活动卡常驻增量方案.md)、[`docs/40`](./40-ui-evolve-活动卡后台任务准入与宿主对齐修复方案.md)  
> **确认原型**：[`docs/prototypes/41-ui-evolve-row-bg-progress.html`](./prototypes/41-ui-evolve-row-bg-progress.html)  
> **任务交接单**：[`docs/tasks/2026-12-08-activity-bg-progress-fifo10.md`](./tasks/2026-12-08-activity-bg-progress-fifo10.md)  
> **实施约束**：`docs/27-开发与集成手册.md` §2 十步流程、§7 集成红线；`docs/35-ui-evolve-UI设计与扩展规范手册.md`。

---

## 1. 变更目标与确认决策（Q1–Q4）

- **Q1 需求变更**：
  1. **整行背景进度填充**：将活动卡中运行中确定进度任务的进度条表现，由原先底部 `2px` 细条（`.dsse-act-bar`）改为**整行背景由左向右铺满**（`.dsse-act-bg` / `.dsse-act-bg-fill`），采用项目品牌蓝色调（`--dsw-alias-state-business-primary`）的「适中」浓度，并保留右侧 `1.5px` 前沿亮线；Hover/钉住左侧预览浮层中的 `3px` 细进度条（`.dsse-act-pop-bar`）保持不变。
  2. **停止态 FIFO 扩容**：将活动卡每会话停止态历史上限 `MAX_SETTLED_FIFO` 由 `6` 调大到 **`10`**（卡片超过 `4` 条自动折叠及展开后 `310px` 内部滚动机制保持不变）。
- **Q2 可验证判据**：
  - 确定进度运行中任务行带 `data-determinate="true"` 与 `.dsse-act-bg-fill`（宽度随 `progress.percent` 在 `2%–100%` 平滑铺满，无旧 `.dsse-act-bar`），Hover/钉住浮层保留 `.dsse-act-pop-bar-fill`；
  - L3 无分母任务、活跃子代理、停止态历史行不渲染 `.dsse-act-bg`；
  - `MAX_SETTLED_FIFO === 10`，超过 10 条停止态时淘汰最旧记录、保留最新 10 条（`hydrateOnce` 与 `evictSettled` 自动同步为 10 条）；
  - `npm run gate:fast` 全绿（含 `tokens.test.mjs`、`client.test.mjs`、`activity.test.mjs`、`perf-budget`），`npm run gate:mutate -- --changed` 0 survived。
- **Q3 注册点影响**：**零新增注册点**（无新路由、无新配置键、无新写盘文件）。
- **Q4 明确不做**：
  - 不改动 `packages/ui-evolve/lib/job-progress.js`、`lib/index.js`、`lib/api.js`、`lib/gutter.js`；
  - 不为 L3 无分母任务或子代理画伪背景进度；
  - 不为纯 CSS 配色/宽度渐变增加行为变异锚点（遵循 `AGENTS.md` 硬红线第 8 条，由 `test/tokens.test.mjs` 与 `test/client.test.mjs` 守门）。

---

## 2. 增量一：整行背景进度填充（`packages/ui-evolve/lib/client.js`）

### 2.1 JSX 结构改动（`ActivityCard` → `row(item)`）

1. 在 `row(item)` 内计算：
   ```js
   const progress = item.progress ?? {}
   const determinate = item.kind === 'job' && live && progress.mode === 'determinate'
   ```
2. `.dsse-act-row` 根节点补充 `'data-determinate': determinate ? 'true' : 'false'`。
3. **移除** `.dsse-act-main` 底部原有的 `.dsse-act-bar` / `.dsse-act-bar-fill` 条件渲染块。
4. 在 `.dsse-act-row` 的 `children` 数组最前插入背景进度层（`z-index: 0`，位于 `.dsse-act-ico` 与 `.dsse-act-main` 之下）：
   ```js
   determinate
     ? jsx('div', {
         className: 'dsse-act-bg',
         'aria-hidden': 'true',
         children: jsx('div', {
           className: 'dsse-act-bg-fill',
           'data-tone': activityBarTone(item, progress),
           style: { width: `${Math.max(2, Math.min(100, Number.isFinite(progress.percent) ? progress.percent : 0))}%` },
         }),
       })
     : null,
   ```
5. 左侧 Hover / 钉住浮层内的 `.dsse-act-pop-bar` / `.dsse-act-pop-bar-fill` **保持原样不动**。

### 2.2 CSS 样式规格（100% 沿用宿主 `--dsw-*` token + `color-mix` 自动双主题）

严禁写死不可变浅/深两套颜色，统一使用 `color-mix(in srgb, var(--dsw-alias-state-*, fallback) <pct>, transparent)` 以自动适配浅色与深色宿主主题（并维持 `test/tokens.test.mjs` 通过）：

1. **行容器与层级**：
   ```css
   .dsse-act-row{position:relative;overflow:hidden;display:flex;align-items:flex-start;gap:6px;min-width:0;padding:4px 6px 4px 8px;border:0;background:transparent;border-radius:7px;cursor:pointer;text-align:left;font:inherit;color:inherit;transition:background-color 140ms var(--dsse-ease-smooth,ease),box-shadow 140ms var(--dsse-ease-smooth,ease)}
   .dsse-act-row[data-determinate="true"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 5%,transparent)}
   .dsse-act-row::before{content:"";position:absolute;left:1px;top:5px;bottom:5px;width:2.5px;border-radius:99px;z-index:2;background:var(--dsw-alias-state-business-primary,#2f4bd8);transform:scaleY(0);opacity:0;transition:transform 180ms var(--dsse-ease-spring,ease),opacity 140ms}
   .dsse-act-ico,.dsse-act-main{position:relative;z-index:1}
   ```
2. **Hover 与 Pinned 共存（不覆盖已填充蓝色背景）**：
   ```css
   .dsse-act-row:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
   .dsse-act-row[data-determinate="true"]:hover{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 6%,var(--dsw-alias-bg-layer-2,#f6f7f9))}
   .dsse-act-row[data-pinned="true"]{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 34%,transparent)}
   .dsse-act-row[data-pinned="true"][data-determinate="false"]{background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.12))}
   ```
3. **整行背景填充层（用户已锁定：适中浓度 + 保留 1.5px 前沿亮线）**：
   ```css
   .dsse-act-bg{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none;z-index:0}
   .dsse-act-bg-fill{position:relative;height:100%;background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 11%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 19%,transparent) 100%);transition:width 240ms var(--dsse-ease-out,ease-out),background 180ms var(--dsse-ease-smooth,ease)}
   .dsse-act-bg-fill::after{content:"";position:absolute;top:0;right:0;bottom:0;width:1.5px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 50%,transparent)}
   .dsse-act-bg-fill[data-tone="warning"]{background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b87314) 12%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b87314) 21%,transparent) 100%)}
   .dsse-act-bg-fill[data-tone="warning"]::after{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b87314) 54%,transparent)}
   .dsse-act-bg-fill[data-tone="danger"]{background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 12%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 21%,transparent) 100%)}
   .dsse-act-bg-fill[data-tone="danger"]::after{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 54%,transparent)}
   ```
   - 副行文字可读性增强：`.dsse-act-row[data-determinate="true"] .dsse-act-sub` 使用 `var(--dsw-alias-label-secondary,#5b6270)`（非确定行维持 `--dsw-alias-label-tertiary`）。
4. **Reduced-motion 与死 CSS 清理**：
   - 将 `html[data-dsse-reduced-motion="true"] .dsse-act-bg-fill` 与 `@media (prefers-reduced-motion: reduce)` 下 `.dsse-act-bg-fill` 设为 `transition: none !important`；
   - 删除失效的 `.dsse-act-bar` / `.dsse-act-bar-fill` CSS（保留浮层的 `.dsse-act-pop-bar` / `.dsse-act-pop-bar-fill`）。

---

## 3. 增量二：停止态 FIFO 上限调至 10（`packages/ui-evolve/lib/activity.js`）

1. 将 `packages/ui-evolve/lib/activity.js:31` 的常量从 `6` 改为 **`10`**：
   ```js
   /** How many stopped items are kept per session. */
   const MAX_SETTLED_FIFO = 10
   ```
2. 同步更新 `activity.js` 文件内注释（如 `six` / `sixth` → `ten` / `tenth`）。
3. 既有 `evictSettled` 与 `hydrateOnce` 均复用 `MAX_SETTLED_FIFO`；前端卡片折叠阈值 `total > 4` 与 `max-height: 310px` 滚动保持不变。

---

## 4. 测试、变异与活文档同步清单

- **允许修改（`scope_files`）**：
  - `packages/ui-evolve/lib/client.js`、`packages/ui-evolve/lib/activity.js`、`packages/ui-evolve/README.md`
  - `test/client.test.mjs`、`test/activity.test.mjs`
  - `scripts/mutate-activity.mjs`
  - `docs/27-开发与集成手册.md`、`docs/35-ui-evolve-UI设计与扩展规范手册.md`、`docs/41-ui-evolve-活动卡整行背景进度条与FIFO扩容方案.md`、`docs/00-文档索引.md`、`docs/tasks/2026-12-08-activity-bg-progress-fifo10.md`、`docs/handover/entries/**`
- **禁止修改（`forbidden_files`）**：
  - `packages/core/**`、`packages/skill-evolve/**`、`packages/ui-evolve/lib/gutter.js`、`packages/ui-evolve/lib/job-progress.js`、`packages/ui-evolve/lib/index.js`、`packages/ui-evolve/lib/api.js`、`docs/01`–`26`、`docs/handover/01`–`04`
- **单测更新**：
  - `test/activity.test.mjs`：将 FIFO 上限测试循环（`:168`、`195`）分别调整为 `MAX_SETTLED_FIFO + 2`（12 条，留 10 条淘汰最旧 2 条）与 `MAX_SETTLED_FIFO + 1`（11 条，淘汰 `old`），并将 `:617` 的 `MAX_SETTLED_FIFO === 6` 更新为 `MAX_SETTLED_FIFO === 10`。
  - `test/client.test.mjs`：将 `:11390-11391` 从 `.dsse-act-bar-fill` 改为 `.dsse-act-bg-fill`，并补断言：`determinate` 行含 `data-determinate="true"` 且无 `.dsse-act-bar`、L3/子代理/停止态行无 `.dsse-act-bg`、浮层内 `.dsse-act-pop-bar-fill` 仍然存在。
- **变异同步（`scripts/mutate-activity.mjs`）**：
  - 将 `MAX_SETTLED_FIFO + 1` 条目的 `why` 注释中的 `six`/`seven` 更新为 `ten`/`eleven`；不新增纯样式变异锚点；执行 `npm run gate:mutate -- --changed` 确认受影响套件全绿（0 survived）。
- **活文档与台账同步**：
  - `docs/27-开发与集成手册.md`（`FIFO≤6` → `FIFO≤10`）、`docs/35-ui-evolve-UI设计与扩展规范手册.md` §4.6（整行背景蓝色进度填充、保留 1.5px 前沿线、浮层 3px 细条保留、`FIFO≤10`）、`packages/ui-evolve/README.md`、`docs/41`（`已实施`）、`docs/00-文档索引.md`、任务单与分片台账（`npm run handover:build`）。
- **重启宿主真机验收**：
  - 跑一条确定进度命令（例如 `npm run gate:fast` 后台任务或 `curl -O`）：观察任务整行呈现品牌蓝适中浓度由左向右平滑铺满、右缘带 `1.5px` 亮线，Hover 浮层内保留 `3px` 细条；L3 与子代理保持透明背景；连续跑满 10 条以上真后台/子代理，停止态列表留存 10 条并正常折叠/滚动。

---

## 5. 实施结果（2026-12-08）

| 项 | 落地内容 |
| --- | --- |
| `packages/ui-evolve/lib/client.js`（CSS） | `.dsse-act-row` 加 `overflow:hidden` 与 `box-shadow` 过渡；`[data-determinate="true"]` 5% 品牌色轨道；新增 `.dsse-act-bg` / `.dsse-act-bg-fill`（11%→19% 线性渐变 + `1.5px` 前沿亮线 + warning/danger 色态）；Hover/Pinned 与已填充背景共存；`.dsse-act-ico,.dsse-act-main{z-index:1}` 保证文字在填充之上；删除失效 `.dsse-act-bar` / `.dsse-act-bar-fill`；`reduced-motion` 两处冻结填充过渡 |
| `packages/ui-evolve/lib/client.js`（JSX） | `row(item)` 计算 `determinate`，根节点输出 `data-determinate`，背景层作为首个子节点（`aria-hidden`），移除旧底部 2px 条；浮层 `.dsse-act-pop-bar-fill` 未改动 |
| `packages/ui-evolve/lib/activity.js` | `MAX_SETTLED_FIFO` `6 → 10`，模块注释与 `evictSettled` 注释同步为 10/11 语义 |
| `test/activity.test.mjs` | FIFO 用例改为 `MAX_SETTLED_FIFO + 2`（12 条淘汰 2 条）与 `+1`（11 条淘汰最旧），常量断言改为 `10` |
| `test/client.test.mjs` | 断言改为 `.dsse-act-bg-fill` 且无 `.dsse-act-bar`；新增 `data-determinate`、L3/停止态/子代理无背景层、浮层细条仍在 |
| `scripts/mutate-activity.mjs` | 仅更新 `why` 文案（six/seven → ten/eleven），锚点未变 |
| 文档 | `docs/27` §7 表、`docs/35` §4.6、`packages/ui-evolve/README.md` 同步 FIFO=10 与整行背景语义 |
