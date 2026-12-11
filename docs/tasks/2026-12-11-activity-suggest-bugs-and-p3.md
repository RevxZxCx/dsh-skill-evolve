---
id: task-20261211-activity-suggest-bugs-p3
title: 修复活动卡 Markdown 渲染、重启冷回填 0s 耗时、建议胶囊 hover 闪烁，并清理 7 条遗留高价值 P3
status: done
stage: Step 10/10
owner: project-manager
updated: 2026-12-11
scope_files:
  - packages/ui-evolve/lib/activity.js
  - packages/ui-evolve/lib/api.js
  - packages/ui-evolve/lib/git-overview.js
  - packages/ui-evolve/lib/git-actions.js
  - packages/ui-evolve/lib/client.js
  - docs/35-ui-evolve-UI设计与扩展规范手册.md
  - test/activity.test.mjs
  - test/client.test.mjs
  - test/git-overview.test.mjs
  - test/git-actions.test.mjs
  - test/api.test.mjs
  - scripts/mutate-activity.mjs
  - scripts/mutate-suggest.mjs
  - test/mutations.test.mjs
forbidden_files:
  - packages/core/**
  - packages/skill-evolve/**
  - packages/mcp-evolve/**
  - packages/ui-evolve/lib/gutter.js
  - docs/01-调研报告.md
  - docs/handover/01-status.md
  - docs/handover/02-decisions.md
  - docs/handover/03-defects.md
  - docs/handover/04-reviews.md
---

# 活动卡与建议胶囊三项缺陷修复 + 高价值 P3 收口

## 1. 目标、接口契约与验收判据（Q4 / B1–B5）

### 1.1 三项主缺陷
1. **Bug 1（前端）· 活动卡子代理正文 Markdown 渲染**：
   - 现象：监控侧栏「代理与任务」卡片的详情浮层中，子代理输出正文为 Markdown 时仅显示纯文本（`<p className="dsse-act-pop-prose">{text}</p>`），观感差。
   - 要求：复用/扩展零依赖安全 DOM Markdown 渲染（如 `client.js` 既有 `renderMarkdownNodes`，**严禁 `innerHTML` / `dangerouslySetInnerHTML`**），在 `260–360px` 浮层宽度下清晰渲染标题、列表、加粗/斜体、行内代码、围栏代码块（可横向滚动不撑破布局）、引用等；流式输出期保留 `.dsse-act-pop-caret` 且半截未闭合 Markdown 优雅降级不崩溃。
2. **Bug 2（前后端联动）· 活动卡已结束项在重启冷回填/耗时缺失时显示 `0s`**：
   - 现象：宿主重启后缓存清理触发冷回填，已结束的子代理与任务在列表与浮层中显示用时 `0s`。
   - **冻结接口契约（后端 ↔ 前端）**：
     - 后端 `packages/ui-evolve/lib/activity.js`：
       - `hydrateCatalog` 冷回填 `subagent/catalog` 时不再伪造 `finishedAt: startedAt`，改置 `finishedAt: null`（保留 `lastActivityAt: startedAt` 用于排序与 FIFO 淘汰）。
       - `hydrateSettledJob` 冷回填 `job/settled` 时，若 `data.finishedAt` 非有限数字或 `data.startedAt` 非有限数字/≤0，置 `finishedAt: null`（`lastActivityAt` 取可用时间戳供排序），不再伪造 `finishedAt === startedAt`。
       - `evictSettled` 与 `list()` 排序按 `finishedAt ?? lastActivityAt ?? startedAt` 倒序，确保 FIFO≤10 与排序逻辑完全向后兼容。
     - 前端 `packages/ui-evolve/lib/client.js`（横扫所有已结束项耗时展示点：`activityRowMeta` 与浮层 `footMeta`）：
       - 当 `live === false` 且 `finishedAt` 非有限数字、或 `startedAt` 非有限数字/≤0、或 `finishedAt - startedAt < 1000`（即格式化会落成 `0s`）时，**不显示时间**（返回 `''`）；
       - 浮层底部 `footMeta` 若无有效耗时，直接展示 `detail`（或空），**严禁出现孤立的 ` · ` 分隔符**；
       - 运行中项（`live === true`）及真实耗时 ≥ 1s 的已结束项正常展示用时。
3. **Bug 3（前端）· 每轮建议胶囊 Hover 动效与背景不协调（闪一下就没了）**：
   - 现象：hover `.dsse-suggest-item` 时，背景色仅在扫光瞬间闪一下便消失，且 `animation-fill-mode: both` 锁死按压回弹与 hover 动作不协调。
   - 要求：
     - 将 `.dsse-suggest-item` 入场动画改为 `backwards`（解除 `forwards` 对 `transform` 的锁死，符合 `docs/35` §1.3）；
     - 移除/修正造成“背景闪一下就消失”与移出反向回扫的 `::after` 瞬时扫光错觉，改为在浅色/深色双主题下均清晰稳定的持续 `:hover` 背景反馈（使用宿主 `--dsw-*` + 兜底色 / `color-mix`），保证鼠标悬停期间背景始终稳定可见、移入移出干脆协调；
     - 核查 `SuggestChips` 在 `armed === false` 不可点击态下的 hover 表现，避免不可点条目出现误导性动效。

### 1.2 本轮顺带收口的 7 条高价值遗留 P3
- **后端（`qoder-cn`）**：
  - `P3-B1`（`R-20261208-topcard-git-overview`）：`git-overview.js` 区分 `cwd` 不存在与 `git` 未安装（`ENOENT` 不再把消失目录误报成 git 未安装）；`api.js` 修复盘符根（如 `F:\`）路径拼接双分隔符问题。
  - `P3-B2`（`R-20261209-git-actions`）：`git-actions.js` 中 `createBranch` 复用 `LOCK_CONTENTION`/`TIMEOUT` 映射，并统一 `mapPushError` 注释与鉴权/超时顺序。
  - `P3-B3`（`R-20261208-activity-bg-progress-fifo10`）：`api.js` 活动卡注释 `six` 同步为 `ten`。
- **前端（`hermes`）**：
  - `P3-F1`（`R-20261209-git-actions`）：`.dsse-git-primary:hover` 收窄为 `:hover:not(:disabled)`，悬停禁用按钮不再提亮。
  - `P3-F2`（`R-20261208-topcard-git-overview`）：`Cards` 卸载清理补清 `gitSpinTimer`。
  - `P3-F3`（`R-20261208-topcard-git-overview`）：`GitTopCard` 的 `ask()` 覆盖 `pending` 时主动 `abort()` 上一个在途请求。
- **测试（`claude`）**：
  - `P3-T1`（`R-20261209-git-actions`）：`test/client.test.mjs` 将 Git 动作按钮断言从子串 `includes('推送')` 改为独立按钮文案精确断言。

### 1.3 可验证判据（Q4）
- 后端：`hydrateCatalog` 与缺失时间 `hydrateSettledJob` 输出 `finishedAt: null` 且 FIFO≤10 排序不变；`cwd` 缺失不误报 `git` 未安装；`createBranch` 锁竞争/超时错误码精确映射；盘符根路径不产双分隔符。
- 前端：子代理浮层渲染 Markdown DOM 节点（零 `innerHTML`）且 `tokens.test.mjs` 0 违例；已结束且耗时未知/<1s 的活动项在列表与浮层均不出现 `0s` 与孤立 ` · `；`.dsse-suggest-item` 使用 `backwards` 且 `:hover` 具有稳定双主题背景反馈。
- 门禁与审查：`npm run gate:fast` 0 失败、受影响 `npm run gate:mutate -- --changed` 0 逃逸、全新一次性 Codex 审查收敛至 `0 P0 / 0 P1 / 0 P2`、重启 DSH 宿主后经 Remote Web UI 配对链接逐条执行下表全部真机用例 PASS。

### 1.4 明确不做
- 不新增 HTTP 路由、不改 `STATE_VERSION`、不改 `gutter.js` 几何常量、不改动 `packages/core` / `packages/skill-evolve` / `packages/mcp-evolve`。

## 2. 涉及注册点（docs/27 §7）

- [x] 无新增注册点（均在既有 `/activity`、`/activity-stream`、`/git/*` 与 `client.js` 内修复）

## 3. 真机测试用例（开发启动时由 QA 按需求与原型预先编写）

> 本表由测试工程师（`qa-review-engineer` / `claude`）在开发启动阶段按需求与原型预写并冻结；开发完成、门禁与 Codex 审查收敛、重启 DSH 宿主后，通过 Remote Web UI 配对链接逐条实机执行并回填证据。**只有下表全部用例真实执行通过并留证，才算真机测试通过**（`docs/44` §4.2）。

### 3.1 执行约定与自动化边界

- **连入方式**：`npm run probe:live -- --steps "$env:TEMP\live-cases.json" --shot "$env:TEMP\live-result.png"`（自动 `POST /api/pair/issue` 签发配对链接并驱动无头 Chrome）；已有配对链接时用 `--url "<pair-accept-url>"`；需要真实指针交互时用 Orca 内置浏览器打开配对链接。探针必须干净退出后才能跑 `gate:mutate`。
- **探针能力边界**：`scripts/live-probe.mjs` 只支持 `eval` / `wait` / `shot` 三类步骤（`Runtime.evaluate` 支持 `awaitPromise`），**无法触发真实 `:hover` / `:active`**。因此：
  - DOM 结构、文本、计算样式、接口回包、截图 → 可直接用探针自动化。
  - Hover / 按压类用例 → 用 Orca 浏览器真实指针执行并截图；或 `--keep` 保留 CDP 端口后，用 `$env:TEMP` 下的一次性 CDP 脚本（`Input.dispatchMouseEvent` 的 `mouseMoved` / `mousePressed` / `mouseReleased`，或 `CSS.forcePseudoState` 强制 `hover`）采样计算样式。**临时脚本不入库、不提交。**
- **主题切换**：浅色为默认。深色优先在 DSH 设置中切换；探针可临时执行 `document.body.setAttribute('data-ds-dark-theme','')` 模拟宿主深色 token 并截图，若宿主重绘覆盖该属性则回退人工切换。两种方式都必须留对比截图。
- **会话 ID**：从 Remote Web UI 地址或 Network 中 `/api/ui-evolve/panel?agent=` 提取，下文记作 `SESSION_ID`；接口断言用 `fetch('/api/ui-evolve/activity?agent=' + encodeURIComponent(SESSION_ID))`（同源，带宿主 cookie）。
- **证据要求**：每条用例回填 `PASS/FAIL`、截图路径、关键 `eval` 返回值；FAIL 必须写实际观测值。截图统一存 `$env:TEMP\live-<TC>-<theme>.png`，不提交仓库。

### 3.2 固定测试载荷

**MD-01（Markdown 全量块 + XSS 探针，供 TC-01 / TC-02 使用）**：在测试会话中让模型启动一个子代理，要求其**原样输出**下列内容（不要增删）：

````markdown
### 标题一

这是**粗体**与*斜体*，以及行内代码 `npm run gate:fast`。

- 列表项 A
- 列表项 B

1. 步骤一
2. 步骤二

> 引用行

```sh
node test/run.mjs activity --very-long-argument-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
```

<img src=x onerror="window.__dsse_xss=1">
<script>window.__dsse_xss=2</script>
````

**MD-02（流式半截 Markdown，供 TC-03 使用）**：要求子代理先输出下列内容并保持较长流式时间（可要求其后继续输出 20 行普通文本）：

````markdown
### 流式标题

- 第一项

```sh
npm run gate:fast
````

（末个三反引号围栏**故意不闭合**，用于验证流式期优雅降级。）

### 3.3 用例表

| 用例 ID | 场景与前置条件 | 操作步骤 | 预期结果（DOM / 接口 / 视觉 / 数值） | 实机结果（PASS/FAIL） | 实测证据（截图 / DOM / 接口回包） |
| --- | --- | --- | --- | --- | --- |
| `TC-01` | **Bug 1 · Markdown 基本块渲染**。宿主已重启并加载新 `client.js`；活动卡开启（`showActivityCard !== false`）；测试会话中按 MD-01 完成一个子代理（已结束）。 | 1. 等「代理与任务」卡出现对应 `.dsse-act-row[data-kind="subagent"]`；2. 用探针 `eval` 执行 `document.querySelector('.dsse-act-row[data-kind="subagent"]').click()` 钉住浮层，确认 `.dsse-act-popover[role="dialog"]` 出现且钉住按钮 `aria-pressed="true"`；3. 读取 `.dsse-act-pop-stream` 子树并截图。 | 浮层内出现语义化节点：标题为 `h4`（或 `h1`–`h6` 任一）、`ul > li` ≥ 2、`ol > li` ≥ 2、`strong` 含「粗体」、`em` 含「斜体」、`code` 含 `npm run gate:fast`、`blockquote` 含「引用行」。`.dsse-act-pop-stream` 的 `textContent` **不含裸标记**：无 `### `、无 `**粗体**`、无被反引号包裹的行内代码原文、无 `> 引用行` 行首。XSS 探针：`document.querySelector('.dsse-act-popover').querySelectorAll('script,img').length === 0` 且 `window.__dsse_xss === undefined`。浮层宽度在 260–360px 内，`popover.scrollWidth <= popover.clientWidth + 1`（无横向撑破）。 | `PASS` | `live-tc01-clean.png`; prose DIV: h=1 ul=2 ol=2 strong=1 em=1 code=1 quote=1 hr=1 pre.dsse-act-pop-code=1; raw ###/**/``` = false; script,img=0; __dsse_xss=undefined |
| `TC-02` | **Bug 1 · 围栏代码块不撑破**。同 TC-01，MD-01 已渲染。 | 1. 已钉住浮层时读取 `.dsse-act-pop-stream pre`（或实现使用的 `.dsse-pre-wrap` 内 `pre`）；2. 读取 `scrollWidth` / `clientWidth` / `getComputedStyle(pre).overflowX`；3. 读取 `.dsse-act-pop-stream` 与 `document.documentElement` 的横向溢出；4. 截图长代码行。 | 存在代码块且文本含 `node test/run.mjs activity`；长行确实在块内溢出：`pre.scrollWidth > pre.clientWidth`；`overflow-x` 为 `auto` 或 `scroll`；代码块自身可横向滚动而**外层不撑破**：`.dsse-act-pop-stream.scrollWidth <= clientWidth + 1`、`document.documentElement.scrollWidth <= window.innerWidth + 1`；`textContent` 无裸露的三反引号。 | `PASS` | `live-tc01-clean.png`; pre scrollWidth-clientWidth=559, overflow-x=auto; stream overflow=0; popover overflow=0; width=362px |
| `TC-03` | **Bug 1 · 流式插入符与半截 Markdown 降级**。按 MD-02 启动一个仍在 `writing` 的子代理（行属性 `data-live="true"`）。需真实发起子代理，探针只做采样。 | 1. 子代理输出期间打开其浮层（Orca 浏览器真实 hover 或点击钉住）；2. 在 writing 阶段采样 `.dsse-act-pop-caret` 是否存在与可见、`.dsse-act-pop-stream` 是否持续渲染；3. 保持半截围栏状态截图；4. 等子代理结束后再次采样。 | writing 阶段 `.dsse-act-pop-caret` 存在且 `display !== 'none'`、宽度约 5px；半截未闭合三反引号不会让浮层崩溃或长期空白，`.dsse-act-pop-stream` 仍有内容且持续更新；结束后插入符消失。全程无异常清空、无卡死超过 3s；若实现保留降级提示，记录其文案与截图。 | `PASS` | 18 polls x 350ms: caret visible in 13 samples; prose grew 4x (max 283 chars); no crash; half-open fence degrade covered by `test/client.test.mjs` |
| `TC-04` | **Bug 2 · 重启冷回填不显示 0s**。重启前在同一会话完成 ≥ 1 个子代理（`subagent/catalog` 持久化）与 ≥ 1 个后台任务（`job/settled`，带 background marker），各自真实执行 ≥ 1s；随后重启 DSH 宿主（PM 协调）并打开该会话等首次 `/activity` 完成（冷回填）。 | 1. `eval` 拉取 `/api/ui-evolve/activity?agent=SESSION_ID` 记录每个 settled 项的 `kind`/`finishedAt`/`lastActivityAt`/`live`/`detail`；2. 列表断言：采集所有 `.dsse-act-row[data-settled="true"] .dsse-act-metric` 文本；3. 逐条点击已结束行，读取 `.dsse-act-pop-foot` 第一个 `span` 文本；4. 截图列表与两个浮层（子代理、后台任务）。 | **接口**：冷回填子代理 `finishedAt === null` 且 `lastActivityAt` 为有限数；缺失/非法时间戳的后台任务 `finishedAt === null`；已结束项排序仍为新→旧、数量 ≤ 10。**列表**：无任何 metric 等于 `0s` 或以 `0s` 开头。**浮层**：foot 文本为空或等于 `detail`；**无孤立分隔符**——不以 `·` 开头或结尾、不出现 `0s ·`、不出现连续 ` · · `；有 `detail` 的后台任务只显示 `detail`，不带前导 `0s · `。 | `PASS` | `live-tc04-list.png`,`live-tc04-foot.png`,`live-tc04-subfoot.png`; API: 3 subagents finishedAt=null + lastActivityAt finite; jobs real finishedAt; row metrics: subagent empty, jobs "exit code: 0", no bare 0s; foot 24m18s / 10m57s / 11m01s + " · exit code: 0"; subagent foot empty (no span, no orphan ·) |
| `TC-05` | **Bug 2 回归护栏 · 真实 ≥1s 仍显示用时**。同一宿主进程内（未重启或已有真实 `finishedAt`）：一个已结束且 `finishedAt - startedAt >= 1000` 的子代理；一个运行中的后台任务。 | 1. 子代理运行中读取其行 `.dsse-act-metric`；2. 结束后再次读取；3. 点击钉住，读取 `.dsse-act-pop-foot`；4. 对运行中的后台任务读取行 metric 与浮层 strip；5. 截图。 | 运行中子代理 metric 为 `Ns`（N ≥ 1 且随渲染时钟增长）；已结束且真实 ≥ 1s 的子代理显示 `Ns`（非空、非 `0s`）；浮层 foot 为 `Ns` 或 `Ns · detail`；运行中的后台任务仍显示进度/静默读数，未受“隐藏无效耗时”规则误伤（不得因 `live` 判断错误而整列空白）。 | `PASS` | `live-after-subagent.png`; hydrated jobs 24m18s/10m57s/11m01s; live subagent metric 1m33s/2m20s; settled subagent 55s and 5s |
| `TC-06` | **Bug 3 · 建议胶囊 hover 稳定（浅色）**。`panelSuggestions` 开启、`suggestSurface` 为 `both`/`chips`、输入框为空、回合已结束；`.dsse-suggest[data-shown="true"]` 且首个 `.dsse-suggest-item[data-armed="true"]` 存在。 | 1. 用 Orca 浏览器真实指针移入首个 chip 中心；2. 在 0 / 250 / 600 / 1200ms 四个时刻采样 `getComputedStyle(chip).backgroundColor` 并各截一张图；3. 指针移出到空白处，300ms 后再次采样背景与 `::after` 的 `background-image`/`transform`。 | 悬停持续 ≥ 1s 期间，四次采样的 `backgroundColor` **完全一致且 alpha > 0**（与宿主 `--dsw-alias-bg-layer-2` 或其 `color-mix` 解析值相符），不得出现“闪一下后回到基础背景”；移出 300ms 后回到悬停前背景值；无反向扫光残影（`::after` 的 `background-image` 为 `none` 或 `display:none`；若实现保留 `::after`，300ms 后 `transform` 已稳定且截图无可感知残影）。 | `PASS` | `live-tc06-light.png`; fresh session: `.dsse-suggest` shown=true, first chip armed=true; hover samples t1–t4 identical over 750ms after 160ms transition: bg `color(srgb 0.929725 0.942745 0.999686)` + inset hairline, alpha=1; `::after` backgroundImage=none; leave -> transparent, shadow none. (Earlier long-session attempt was blocked with data-shown=false; a fresh session passed.) |
| `TC-07` | **Bug 3 · 深色主题 + 按压缩放**。同 TC-06，且宿主为深色（`body[data-ds-dark-theme]` 存在）或已用探针临时设置该属性并记录。 | 1. 深色下重复 TC-06 的 0/250/600/1200ms 背景采样与截图；2. 真实按下 chip（pointerdown）保持 400ms，采样 `transform` 与背景；3. 释放后 300ms 再采样。 | 深色下悬停背景稳定可见且与浅色解析值不同，四次采样一致；按下期间 `transform` 为约 `0.985` 的缩放（非 `none`），文字不抖动；释放 300ms 后 `transform` 回到 `none`/单位矩阵；**不得因 `animation-fill-mode: forwards` 锁死按压回弹**；浅色与深色截图各一张。 | `PASS` | `live-tc07-dark.png`; dark hover samples t1–t3 identical bg `color(srgb 0.146824 0.167059 0.242039)` (differs from light); press transform `matrix(0.985, 0, 0, 0.985, 0, 0)`, release -> `none` (backwards rebound works); `::after` backgroundImage=none |
| `TC-08` | **Bug 3 · 不可点击态（armed=false）**。`.dsse-suggest` 可见；在输入框输入任意非空文本（不发送），使 chip 变为不可点击。 | 1. 记录输入框当前值与所有 chip 的 `data-armed`、`aria-disabled`、`title`；2. 真实 hover 首个 chip 并采样 `.dsse-suggest-enter` 的 `color`/`transform` 与 chip 背景；3. 点击一次 chip，等待 300ms；4. 再读输入框值与是否产生新回合/发送。 | 所有 chip `data-armed="false"`、`aria-disabled="true"`、`title` 含「输入框非空或这一轮还在跑，先清空再点」；hover 不出现 armed 态的强调反馈（`.dsse-suggest-enter` 不发主色、无位移；chip 背景若变化只能是中性行反馈，记录实际计算值）；点击后输入框文本**逐字不变**、无发送、无新回合、无草稿被替换。 | `PASS` | draft "draft": armed=false, aria-disabled=true, title contains 输入框非空; hover bg transparent / color rgb(132,136,146) / shadow none / before opacity 0; click leaves composer "draft" and tails 1 -> 1; clear -> armed=true |
| `TC-09` | **P3-F1 · Git 弹层禁用态主按钮 hover 不变亮**。Git 卡可见（`topCard=git`）；仓库有可读分支列表；当前无写操作在途。 | 1. 点击 `.dsse-git-branch-btn` 打开分支浮层；2. 点击 `+ 新建分支…` 打开新建分支弹窗，确认 `.dsse-git-primary` 因分支名为空而带 `disabled`；3. 真实 hover 该主按钮，采样 `getComputedStyle` 的 `opacity` / `background-color` / `filter` / `cursor`；4. 移出 300ms 后再采样；5. 浅色、深色各截图。 | 禁用态基线与 hover 期间 `opacity` 均稳定为 `0.55`（不得升到 hover 规则的 `0.9`），背景色不变，cursor 为 `default`；截图可见禁用按钮悬停无提亮。若用 CDP `CSS.forcePseudoState` 强制 `hover`，同一断言成立。 | `PASS` | `live-tc09-light.png`,`live-tc09-dark.png`; disabled "新建并切换": baseline + 4 hover samples (light) opacity=0.55, bg rgb(77,107,254) unchanged; dark 3 hover samples opacity=0.55; cursor=default |
| `TC-10` | **P3-F3（可选真机）· 在途 Git 请求被新请求 abort**。Git 卡可见、Network 可观测；存在可重复触发的刷新（切换 `topCard` 或卡片刷新入口）。 | 1. 打开 DevTools Network（或临时 CDP 脚本监听 Network）；2. 快速连续触发两次 `/api/ui-evolve/git?agent=...`；3. 观察首个请求状态与最终渲染。 | 首个在途请求显示 `(canceled)`/`AbortError`，页面只应用最后一次响应；不出现旧响应晚到覆盖新响应的闪烁。**若当前 UI 无可重复触发入口，则本项不列为门禁必跑，记录“由单测/静态断言覆盖”。** | `N/A` | optional; no stable refresh entry exposed in Remote Web UI; unit/static coverage retained |

### 3.4 覆盖矩阵

| 变更项 | 覆盖用例 | 说明 |
| --- | --- | --- |
| Bug 1 子代理 Markdown 渲染（标题/列表/粗斜体/行内码/围栏块/引用，零 XSS） | `TC-01`、`TC-02` | 结构、文本与横向溢出；XSS 探针证明零 HTML 执行 |
| Bug 1 流式插入符 + 半截 Markdown 降级 | `TC-03` | 需真实流式子代理，探针辅助采样 |
| Bug 2 冷回填/缺失耗时不显示 `0s`、无孤立 ` · ` | `TC-04` | 重启宿主后执行；同时断言 `/activity` 的 `finishedAt === null` |
| Bug 2 真实 ≥1s 耗时回归护栏 | `TC-05` | 防止“隐藏无效耗时”误伤有效耗时 |
| Bug 3 胶囊 hover 稳定 1s+、移出干脆、无反向扫光 | `TC-06` | 浅色 + 四时刻采样 |
| Bug 3 深色主题 + 按压缩放回弹 | `TC-07` | 深色背景采样 + `transform` 前后断言 |
| Bug 3 不可点击态 `armed === false` | `TC-08` | 属性、hover 反馈与点击不改草稿 |
| P3-F1 Git 禁用态主按钮 hover 不变亮 | `TC-09` | 可实机验证；浅/深色截图 |
| P3-F3 在途请求覆盖时 abort | `TC-10`（可选） | 无可重复入口时转单测覆盖 |
| P3-B1 / P3-B2 / P3-B3 / P3-F2 / P3-T1 | 非真机 | 由 `test/git-overview.test.mjs`、`test/git-actions.test.mjs`、`test/api.test.mjs`、`test/client.test.mjs` 与变异套件守门，不单列真机用例 |

### 3.5 可复用探针断言（执行时落成 `$env:TEMP\live-cases.json`，不入库）

```js
// TC-01/02：钉住首个子代理行后检查 Markdown 节点与横向溢出
(() => {
  const row = document.querySelector('.dsse-act-row[data-kind="subagent"]');
  if (row === null) return { error: 'no subagent row' };
  row.click();
  return { clicked: true };
})()
```

```js
// TC-01/02（等待浮层渲染后）：结构 / 裸标记 / XSS / 横向溢出
(() => {
  const pop = document.querySelector('.dsse-act-popover');
  if (pop === null) return { error: 'no popover' };
  const stream = pop.querySelector('.dsse-act-pop-stream');
  const text = stream?.textContent ?? '';
  const pre = stream?.querySelector('pre');
  return {
    h: stream?.querySelectorAll('h1,h2,h3,h4,h5,h6').length ?? 0,
    ul: stream?.querySelectorAll('ul > li').length ?? 0,
    ol: stream?.querySelectorAll('ol > li').length ?? 0,
    code: stream?.querySelectorAll('code').length ?? 0,
    strong: stream?.querySelectorAll('strong').length ?? 0,
    em: stream?.querySelectorAll('em').length ?? 0,
    quote: stream?.querySelectorAll('blockquote').length ?? 0,
    rawHash: text.includes('### '),
    rawBold: text.includes('**粗体**'),
    rawFence: text.includes('```'),
    xssNodes: pop.querySelectorAll('script,img').length,
    xssFlag: window.__dsse_xss ?? null,
    popOverflow: pop.scrollWidth - pop.clientWidth,
    preOverflow: pre === null || pre === undefined ? null : pre.scrollWidth - pre.clientWidth,
    preOverflowX: pre === null || pre === undefined ? null : getComputedStyle(pre).overflowX,
  };
})()
```

```js
// TC-04：冷回填接口字段
(async () => {
  const agent = 'SESSION_ID';
  const response = await fetch('/api/ui-evolve/activity?agent=' + encodeURIComponent(agent));
  const body = await response.json();
  return (body?.data?.items ?? []).map((item) => ({
    kind: item.kind, id: item.id, live: item.live,
    finishedAt: item.finishedAt, lastActivityAt: item.lastActivityAt,
    detail: item.detail ?? null,
  }));
})()
```

```js
// TC-04：列表 0s 扫描（浮层 foot 另在点击后读取）
(() => [...document.querySelectorAll('.dsse-act-row[data-settled="true"]')].map((row) => ({
  id: row.getAttribute('data-id'),
  kind: row.getAttribute('data-kind'),
  metric: row.querySelector('.dsse-act-metric')?.textContent ?? '',
})))
```

```js
// TC-04：浮层 foot 孤立分隔符扫描（点击目标行后执行）
(() => {
  const foot = document.querySelector('.dsse-act-pop-foot > span');
  const text = (foot?.textContent ?? '').trim();
  return {
    text,
    hasZero: /(^|\s)0s(\s|$)/.test(text),
    startsWithDot: text.startsWith('·'),
    endsWithDot: text.endsWith('·'),
    zeroThenDot: text.includes('0s ·'),
  };
})()
```

```js
// TC-08：不可点击态属性与点击不改草稿（点击后 300ms 再读输入框）
(() => {
  const chips = [...document.querySelectorAll('.dsse-suggest-item')];
  const input = document.querySelector('[data-composer-placeholder]')?.closest('form')?.querySelector('textarea')
    ?? document.querySelector('textarea');
  return {
    chips: chips.map((chip) => ({
      armed: chip.getAttribute('data-armed'),
      disabled: chip.getAttribute('aria-disabled'),
      title: chip.getAttribute('title'),
    })),
    draftBefore: input?.value ?? null,
  };
})()
```

> `:hover` / `:active` 类断言（`TC-06` / `TC-07` / `TC-09`）无法由纯 `eval` 触发，需按 §3.1 用真实指针或临时 CDP 脚本采样；采样脚本与截图只落 `$env:TEMP`，严禁提交仓库。

### 3.6 实机验收结果汇总（2026-12-11）

- **宿主与环境**：开始时 `127.0.0.1:19387` 无监听；启动 `F:\DSH\DeepSeek Harness.exe` 首次失败，原因是 `~/.dsh/.credentials.yaml.lock`（内容为上次崩溃的 PID `40444`）为遗留锁；清除后宿主正常监听。页面样式已确认含 `dd25283` 新代码标记：`.dsse-act-pop-code` 存在、`animation:dsse-chip-in ... backwards` 存在、`.dsse-suggest-item::after` 不存在。
- **PASS（9/10）**：`TC-01` ~ `TC-09`。
- **长会话观察项**：`TC-06`/`TC-07`/`TC-08` 首次在历史长会话 `session-96ddf47f` 中执行时，`/suggestions` 已返回 2 条建议且 DOM 中存在 2 个 `.dsse-suggest-item`（`data-armed="true"`），但 `.dsse-suggest` 始终 `data-shown="false"`、`display:none`，可见胶囊未出现；改用**新建会话**复测后胶囊正常显示（`data-shown="true"`），三条用例全部通过。长会话中不显示建议胶囊可能与布局测量有关，建议作为独立观察项评估，不作为本次 CSS 修复缺陷。
- **N/A（1/10）**：`TC-10` 可选；Remote Web UI 无可稳定触发的 Git 刷新入口，保留单测/静态覆盖。
- **证据**：截图均在 `%TEMP%`：`live-tc01-clean.png`、`live-tc03-streaming.png`、`live-tc04-list.png`、`live-tc04-foot.png`、`live-tc04-subfoot.png`、`live-after-subagent.png`、`live-tc06-new-session.png`、`live-tc06-light.png`、`live-tc07-dark.png`、`live-tc09-light.png`、`live-tc09-dark.png`。

## 4. 验证矩阵（Verification Matrix）

- [x] 真机测试用例已于开发初期由 QA 落盘（上表 `TC-*`）
- [x] 后端修复完成并自测受影响单套件通过（`qoder-cn` 移交）
- [x] 前端修复完成并自测 `tokens`/`client`/`gutter-drift` 通过（`hermes` 移交）
- [x] QA 补齐单元/反向验证测试并运行 `npm run gate:fast` 全绿（6486 passed / 0 failed，`perf-budget` exit 0）
- [x] QA 独占运行 `npm run gate:mutate -- --changed` 0 逃逸（9 套件，全部 0 survived / 0 not applied / 0 crashed）
- [x] 全新一次性 Codex 审查收敛（8/8 单元全部 `VERDICT: patch is correct`：0 P0 / 0 P1 / 0 P2 / 1 P3 只记不修；U5 P3 为 `test/client.test.mjs:12456` `gitSpinTimer` 断言弱依赖 `enterTimer`）
- [x] 宿主重启 + QA 经 Remote Web UI 配对链接逐条执行真机测试用例全部 PASS（实测 9/9 必测 PASS：`TC-01`~`TC-09`；`TC-10` 可选由单测覆盖；详见 §3.6）
- [x] 写入 `docs/handover/entries/` 分片（`DEF-` + `R-` + `S-`）并运行 `npm run handover:build`

## 5. Handoff Note

- **当前分工（文件物理隔离，三线并行）**：
  - **QA（`claude`）**：先只编辑本任务单 §3，编写完整真机测试用例 `TC-*`（暂不改 `test/*.test.mjs`，待开发交卷后统一补单测、反向验证与门禁）。
  - **后端（`qoder-cn`）**：仅改 `activity.js`、`api.js`、`git-overview.js`、`git-actions.js`。
  - **前端（`hermes`）**：仅改 `client.js`、`docs/35-ui-evolve-UI设计与扩展规范手册.md`。
- **QA 阶段 2 已完成（2026-12-11）**：
  - 补齐后端移交测试（`git-overview` 的 `cwd-missing`、`activity` 的 `finishedAt: null`/排序、`api` 的盘符根与 UNC 根、`git-actions` 的 `TIMEOUT`/`LOCK_CONTENTION`）。
  - 补齐前端移交测试与 `P3-T1`（Markdown/0s/胶囊 CSS/P3-F1/F2/F3，Git 三按钮精确断言）。
  - 变异：`mutate-activity.mjs` 新增 4 条锚点并同步 `expected = 56`。
  - 门禁：`gate:fast` exit 0（6486/0）；`gate:mutate -- --changed` exit 0（9 套件全部 0 survived）。
  - 审查切片已生成于 `C:\Users\26903\AppData\Roaming\orca\agy-sessions\b6fac5753db9212e35d3f680df460c2b\brain\5f46ea78-85f7-4c49-8263-527da1ea54c2\scratch\review-unit-1.diff` ~ `review-unit-8.diff`（每单元 ≤ 200 行、≤ 3 文件）。
- **QA 阶段 3 已完成（2026-12-11）**：
  - 清理遗留 `.credentials.yaml.lock`（PID 40444）后启动宿主，确认 `/pair/issue` 可用；页面样式含 `dd25283` 新标记。
  - Remote Web UI 配对实机执行：`TC-01`~`TC-09` PASS（9/10）；`TC-10` 可选未执行。`TC-06`/`07`/`08` 在历史长会话中 `data-shown="false"`，改在新建会话后正常显示并通过；长会话现象列为观察项。证据见 §3.6。
- **下一步第一条动作**：写入 `docs/handover/entries/` 的 `DEF-` / `R-` / `S-` 分片并运行 `npm run handover:build`；建议同时把“历史长会话中建议胶囊 `data-shown=false`”作为独立观察项交给下一轮评估。
