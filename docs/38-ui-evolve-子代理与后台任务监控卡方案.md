# 38 · `ui-evolve` 子代理与后台任务监控卡方案

> **状态**：**已实施**（2026-12-07，提交 `c2f2411`，两轮独立审查与四项验收 P2 修复均已闭环）  
> **配套离线可交互原型**：[`prototypes/38-ui-evolve-activity-card.html`](./prototypes/38-ui-evolve-activity-card.html)（v2 极简去框版）  
> **适用手册**：[`27-开发与集成手册.md`](./27-开发与集成手册.md) §2 / §7、[`28-性能审查手册.md`](./28-性能审查手册.md)、[`35-ui-evolve-UI设计与扩展规范手册.md`](./35-ui-evolve-UI设计与扩展规范手册.md)、[`37-ui-evolve-设置与候选审核界面重构方案.md`](./37-ui-evolve-设置与候选审核界面重构方案.md)  
> **任务交接单**：[`tasks/2026-12-07-activity-card.md`](./tasks/2026-12-07-activity-card.md)

---

## 0 · Q1–Q4 前置核对（`docs/27` §7）

- **Q1 · 它属于哪个包**：
  - 核心产品代码全部属于 **`packages/ui-evolve`**（纯展示与观测，不依赖 `@revxz/dsh-skill-evolve`，可选消费宿主 `ctx.jobs`、`ctx.subagents`、`ctx.uiWorkspace`、`ctx.sidebarRight`）。
  - **独立辅助改进**：本仓开发脚本 `scripts/mutate-*.mjs` 与 `scripts/gate-mutate.mjs` 补齐 `[i/N]` 与 OSC 9;4 进度输出，用于配合新卡片实机验证。
  - **严禁触碰**：`packages/core/**`、`packages/skill-evolve/**`、`packages/mcp-evolve/**`、`packages/ui-evolve/lib/gutter.js`。
- **Q2 · 有没有先例可以照搬**：
  1. **宿主源码先例**（`F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/`）：
     - `dsh-jobs` / `dsh-jobs-local`：`ctx.jobs` 提供 `list`、`get`、`readAt(id, from, caller)`（非破坏性读取，不移动模型的 `modelCursor`）、`kill` 与 `events.subscribe`（`registered` / `progress` / `stopping` / `settled` / `removed` / `output`）。
     - `dsh-client-ui-jobs/src/client/JobListAction.tsx`：活跃项置顶、终态倒序、悬停 `150ms` 开 / `120ms` 关、两段确认终止、防误触 `3s`（本仓 `docs/37` 统一为 `2.5s`）。
     - `dsh-subagent`：`subagent/start` / `subagent/end` 生命周期事件，进程内子代理同样通过 `dsh-agent-loop` 派发 `agent/assistant-stream`。
     - `dsh-client-ui-subagent/src/client/index.ts`：点击子代理调用 `ctx.uiWorkspace.openSession(address)`；侧栏打开调用 `ctx.sidebarRight.openResource(subagentChatAddress(address), { kind: 'subagentchat', preferNewPane: true })`。
     - **宿主踩坑提醒**：`dsh-tool-bash` 与 `dsh-tool-pwsh` 在执行**普通前台命令**时也会先向 `ctx.jobs` 注册，正常结束时立刻调 `jobs.remove(id)` 撤回（见 `dsh-tool-bash/src/index.ts:277-380`）。
  2. **本仓先例**：
     - `packages/ui-evolve/lib/speed.js` 与 `/speed` 路由：长轮询 `after=<revision>`（上限 25 s）、EWMA 平滑、与 `/panel` 载荷解耦、后台标签页 `visibilityState === 'hidden'` 停拉。
     - [`docs/35`](./35-ui-evolve-UI设计与扩展规范手册.md) & [`docs/37`](./37-ui-evolve-设置与候选审核界面重构方案.md)：`frontend-design`（去框去噪）、`ui-ux-pro-max`（极简微文案、原地二次确认）、`emil-design-eng`（原点感知 Popover、≤ 240ms 动效、纯图标操作）。
  3. **行业标准**：OSC 9;4（`ESC ] 9 ; 4 ; <state> ; <progress> ST`）终端进度协议（Windows Terminal / Ghostty / WezTerm / xterm.js v6）+ 保守分层正则降级（无可靠分母时绝不伪造 ETA）。
- **Q3 · 它会不会让「每个事件」多走一次**：
  - **零污染既有热路径**：不改 `/panel` 载荷、不改 `sessions/<id>.json`、不改 SSE `/events` 帧（维持 `{agent, revision}`）、**不新增任何 `revisions.bump` 调用点**（维持现有 8 处）。
  - `agent/assistant-stream` 已有监听器；新卡片仅在存在活跃子代理时对登记的 `childSessionId` 写内存环形缓冲（每子代理 `text ≤ 8 KB`、`reasoning ≤ 2 KB`），**零 syscall、零磁盘 IO**。
  - `jobs.events` 的 `output` 事件经 `250ms` 合并节流后调用内存态 `jobs.readAt`，零磁盘 IO。
  - `/activity-stream` 仅在用户 Hover 或钉住浮层时按需拉取，无人 Hover 时流量为 **0**。
- **Q4 · 怎么知道它成了**：
  1. `npm run gate:fast` 全绿（含新增 `test/job-progress.test.mjs`、`test/activity.test.mjs`，以及扩展的 `api`/`client`/`panel-prefs`/`tokens`/`registration`/`docs` 测试），`scripts/perf-budget.mjs` 退出码 `0`（`/panel` 载荷字节与 `stat` 次数零增长）；
  2. `npm run gate:mutate -- --changed` 所有受影响变异套件 **0 survived / 0 not applied / 0 crashed**；
  3. 独立一次性审查子代理收敛 `0 P0 / 0 P1 / 0 P2`；
  4. 重启宿主后真机实测：无活动时卡片隐藏 0 占位；子代理流式输出可在 Hover 左侧浮层实时滚动观看，点击按宿主原版跳转子会话；后台任务 `gate:mutate` 命中 L1 显示真实进度与 ETA，无分母 `rg` 扫描不画假进度条，点击后台任务可钉住并通过 `■` → `■ 确认` 终止；`220/300/460 px` × 双主题 × `reducedMotion` 无溢出与报错；切走标签页或关闭开关后 `/activity*` 流量归零。

---

## 1 · 问题

DSH 宿主虽然已经在会话顶栏提供了子代理树（`SubagentHeaderLineage`）与后台任务菜单（`JobListAction`），但在真实使用中存在三类直观短板：

1. **无法在对话旁常驻平视**：两项都收在顶栏下拉按钮里，用户必须反复点开才能确认子代理与后台脚本是否还在跑。
2. **子代理缺乏轻量实时流预览**：不切走当前主会话就看不到子代理当前在思考什么、调了什么工具、正在输出什么正文。
3. **shell 后台任务呈“黑箱”**：宿主 `JobView.progress` 协议只有 `dsh-tool-workflow` 调用了 `job.updateProgress()`，`dsh-tool-bash` / `dsh-tool-pwsh` / `dsh-tool-terminal` 从未写入 `progress`，下拉菜单里只能看到命令名与总耗时，看不出当前阶段与距离结束还有多少未完成。

---

## 2 · 真实数据与代码实证

- **仓库基线**（2026-12-07，`master` @ `7c052f2`）：
  - `npm run gate:fast`：**5540 passed, 0 failed**；
  - `scripts/perf-budget.mjs`：退出码 **0**（`stat-per-reported-row` 1× / 61 rows、`payload-real-session` 18,076 B / 32 KB、`payload-ceiling-session` 60,925 B / 80 KB、`elapsed-real-session` 12 ms / 200 ms、`stat-when-nothing-is-deliverable` 0 次、`state-file-bytes` 41,941 B / 64 KB）。
- **宿主源码证据**：
  - 全宿主 `updateProgress` 仅 [`dsh-tool-workflow/src/record.ts:43`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-tool-workflow/src/record.ts#L43) 一处写入；
  - [`dsh-jobs-local/src/index.ts:335-341`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-jobs-local/src/index.ts#L335-L341) 提供非破坏性 `readAt(id, from, caller)`，环形缓冲默认 256 KB、终态保留 16 KB；
  - [`dsh-tool-bash/src/index.ts:277-380`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-tool-bash/src/index.ts#L277-L380) 所有前台命令也会短暂注册入 `ctx.jobs`，正常结束时立刻 `jobs.remove()`；
  - [`dsh-client-ui-subagent/src/client/index.ts:56-64`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-ui-subagent/src/client/index.ts#L56-L64) 通过 `ctx.uiWorkspace.openSession(address)` 切换子代理会话，通过 `ctx.sidebarRight.openResource('dsh-resource://subagentchat/session/...')` 在右侧分栏打开。
- **本仓脚本输出证据**：
  - [`scripts/mutate-speed.mjs:741-783`](file:///f:/dsh-plugin/dsh-skill-evolve/scripts/mutate-speed.mjs#L741-L783) 逐条仅打印 `KILLED <label> — N failed`，中间过程不输出序号与分母 `total`；
  - [`scripts/gate-mutate.mjs:159-186`](file:///f:/dsh-plugin/dsh-skill-evolve/scripts/gate-mutate.mjs#L159-L186) 会先打印 `Selected mutation suites (N):` 与逐套 `=== [gate:mutate] node ... ===`。

---

## 3 · 选项与代价

| 方案 | 实时性与成本 | 进度可信度 | 复杂度与风险 | 结论 |
| --- | --- | --- | --- | --- |
| **选项 A：不做** | 无改动 | 黑箱依旧 | 零 | 否决 |
| **选项 B：塞进 `/panel` + 全局正则强算 ETA** | 每次输出/流式 delta 触发 `revisions.bump` 会引爆全量 `/panel` 重装与文件 `stat` | 无分母命令被迫造假 ETA，日期/路径误报严重 | 必破 `docs/28` 性能预算 | 否决 |
| **选项 C（本方案）：独立 `/activity` + `/activity-stream` + 三层进度解析 + 极简去框 UI** | 运行态纯内存独立通道，无人 Hover 零流式流量，`/panel` 零新增开销 | **L1 协议 → L2 防误报解析 → L3 诚实脉搏**，绝不造假 | 中等，模块完全正交且可独立单测与变异 | **选定** |

---

## 4 · 选择与理由（已拍板决策 D1–D5）

1. **D1 · 活跃永驻 + 停止态 FIFO + 前台短命令防抖**：
   - 活跃项（`running` / `stopping`）固定置顶（按 `startedAt` 升序），**永不被 FIFO 淘汰**；
   - 仅对停止态（`completed` / `failed` / `killed` / `inactive`）执行 **FIFO 上限 6 条**（按 `finishedAt` 倒序）+ **10 分钟 TTL**；
   - 对 `bash` / `pwsh` 注册后 `1.5s` 内即被宿主 `jobs.remove()` 撤回的普通前台短命令，静默丢弃、不进入停止态历史。
2. **D2 · 后台任务三层进度模型**：
   - **L1 显式协议**：宿主原生 `job.progress` + stdout 中的 OSC 9;4（`\x1b]9;4;<state>;<pct>`）；
   - **L2 结构化解析**：剥离 ANSI、拆分 `\r` 后匹配高置信度 `%`、`[a/b]` / `Step a/b` / `a of b`、阶段头 `=== ... ===` 与工具指纹；过滤日期/路径/版本，裸 `a/b` 要求 `0 ≤ a ≤ b`、`b ≥ 2` 且**同分母连续两次单调递增**才确认。确定进度下满足 `percent ∈ [5, 95]`、单调推进 `≥ 2` 次、已运行 `≥ 5s` 时启用 **EWMA 平滑 ETA**（15s 无增长则淡出）；
   - **L3 诚实脉搏**：无确定分母时**绝不画假进度条、绝不造假 ETA**，展示最新有效清洗行 + 耗时 + 输出静默脉搏（`≥ 60s` 琥珀警告）+ 进程内轻量同类命令历史中位耗时参考。
3. **D3 · 本仓变异脚本进度增强**：
   - 为 `scripts/mutate-*.mjs` 与 `scripts/gate-mutate.mjs` 增加 `[i/N]` 前缀与按需 OSC 9;4 序列输出（由 TTY 或环境变量门控，不破坏现有单测与 `gate-mutate` 解析）。
4. **D4 · Hover 预览全覆盖**：
   - Hover 子代理行（流式思考/工具芯片/正文）与后台任务行（三层进度 + 清洗尾日志）均在左侧弹出预览浮层（`150ms` 开 / `180ms` 关容错），移入可滚动且支持右上角纯图标「钉住」。
5. **D5 · 差异化点击与极简去噪 UI（对齐原型 v2）**：
   - **点击子代理**：走宿主原版 `uiWorkspace.openSession(address)`（悬停右侧小图标走 `sidebarRight.openResource(subagentChatAddress)`）；
   - **点击后台任务**：直接**钉住**详情预览浮层，底部提供纯图标 `■` 两段确认（`2.5s` 原地变红 `■ 确认`）调用终止；
   - **极简视觉**：去掉图标外边框、去掉文字分组栏、去掉工程术语与状态文字胶囊，停止态压缩为单行，浮层头部采用 `36px` 纯图标操作栏。

---

## 5 · 详细实施设计（开发 Agent 施工蓝图）

### 5.1 新增 `packages/ui-evolve/lib/job-progress.js`（纯函数状态机）

导出 `createProgressParser()`（每个后台任务持有一个实例）与历史耗时表 `CommandDurationHistory`（`Map` 上限 50 条，命令签名去数字/路径尾参数）：

1. **流清洗 `feed(chunkText, now)`**：
   - 识别并提取 **OSC 9;4** 序列：`/\x1b\]9;4;([0-4])(?:;(\d{1,3}))?(?:\x07|\x1b\\)/g`；
     - `state=1` 且 `0 <= pct <= 100` → L1 `determinate`；
     - `state=2` → 标记错误态；`state=4` → 标记警告/暂停；`state=3` → `indeterminate`；`state=0` → 清除显式百分比。
   - 剥离其余 ANSI/CSI/OSC 转义符，将 `\r\n` 规范化并把孤立 `\r` 视作覆写当前行；
   - 维护清洗后的尾日志行数组（最多保留 **60 行**，单行截断 240 字符，过滤纯空行、纯分隔线 `---`/`===` 仅作阶段候选不重复刷屏）。
2. **L2 解析与防误报守卫**：
   - **反误报黑名单**：排除日期（`\d{4}[/-]\d{1,2}[/-]\d{1,2}`）、版本号（`v?\d+\.\d+\.\d+`）、URL/Unix 路径片段、HTTP 状态码与 `100%` 非进度词干扰；
   - **分数单调确认**：裸分数 `a/b`（如 `[12/74]`、`Step 2/5`、`3 of 10`）要求 `0 <= a <= b`、`b >= 2`。非显式关键词（`Step`/`阶段`/`progress`）的裸 `a/b` 须观察到**同一分母 `b` 且 `a` 至少两次非降递增**才从候选升级为 `determinate`；
   - **阶段标题识别**：匹配 `=== [...] ... ===`、`▸ Step ...`、常见工具名（`gate:mutate`、`test/run.mjs`、`pytest`/`vitest`/`cargo`/`docker`）提取精简 `label`（去掉冗余前缀，仅留阶段名）。
3. **EWMA ETA 计算**：
   - 仅当 `mode === 'determinate'`、`percent >= 5 && percent <= 95`、已运行 `>= 5000ms`、且观测到 `>= 2` 次正向百分比推进时计算瞬时速率 `instantRate = deltaPct / deltaMs`，按 `rate = prevRate ? 0.3 * instantRate + 0.7 * prevRate : instantRate` 更新，`etaMs = Math.round((100 - percent) / rate)`；
   - 若距上次百分比上升已超过 `15000ms`，清除 `etaMs` 避免倒计时冻结欺骗。
4. **快照输出 `snapshot(now)`**：
   - 返回 `{ mode: 'determinate' | 'indeterminate', percent?, current?, total?, label?, etaMs?, silentMs, lastLine?, oscState? }`。

### 5.2 新增 `packages/ui-evolve/lib/activity.js`（内存态活动追踪器）

设计对照 `SpeedMeter`（[`packages/ui-evolve/lib/speed.js`](file:///f:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve/lib/speed.js)），完全驻留内存、不写盘：

1. **常数边界**：
   - `MAX_SETTLED_FIFO = 6`
   - `SETTLED_TTL_MS = 10 * 60_000`
   - `FOREGROUND_DEBOUNCE_MS = 1500`
   - `JOB_OUTPUT_THROTTLE_MS = 250`
   - `SUBAGENT_TEXT_CAP_BYTES = 8192`、`SUBAGENT_REASONING_CAP_BYTES = 2048`、`JOB_LOG_CAP_BYTES = 8192`
   - `MAX_WAIT_MS = 25_000`
2. **数据结构**：
   - `buckets: Map<parentSessionId, Bucket>`；每个 `Bucket` 含 `revision`、`waiters: Set`、`items: Map<itemId, ActivityRecord>`、`settledOrder`；
   - `childToParent: Map<childSessionId, parentSessionId>`（供 `agent/assistant-stream` 与 `session/event` O(1) 路由子代理输出）。
3. **子代理钩子**：
   - `onSubagentStart(info)`：登记 `{ kind: 'subagent', id: info.id, parentSessionId: info.parentSessionId, mode, title, status: 'running', startedAt, phase: 'thinking', streamAvailable: info.local === true }`，写入 `childToParent` 并 `bump(parentSessionId)`。
     - 注：`mode` 与 `title` 可由宿主 `sessions.get(info.id)` 或 `subagent` descriptor / 父 catalog 读取，读不到时优雅降级为 `info.provider` / `info.id`。
   - `onAssistantStream(agentId, frame)`：若 `childToParent.has(agentId)`：
     - `start` → 复位当前 step 态；`chunk` 分别追加到环形截断的 `reasoning`（`reasoning-delta`）、`text`（`text-delta`）或更新 `activeTool`（`tool-call-delta`，仅提取工具名与首参数摘要）；节流唤醒订阅该流或 `bump(parentSessionId)`（副行展示变更时 `bump`，**避免每个 token 都触发 `/activity` 列表重拉**——建议子代理副行摘要变更每 `300ms` 合并一次 `bump`）。
   - `onSubagentEnd(info)`：状态置为 `'completed' | 'failed' | 'inactive'`，若终态带 `output` 且缓冲为空则写入尾段，设置 `finishedAt`，执行停止态 FIFO 裁剪与 TTL 清理，`bump(parentSessionId)`。
4. **后台任务钩子**：
   - `attachJobs(jobs)`：通过 `jobs.events.subscribe({ owners: 'all' }, ...)` 订阅（返回一个取消订阅函数存入清理队列）：
     - `registered`：若 `job.kind === 'bash' || job.kind === 'pwsh'`，先标记 `hiddenUntil = startedAt + FOREGROUND_DEBOUNCE_MS` 并设 `.unref()` 定时器到点后 `bump(owner)`；其余类型立即显露；
     - `removed`：若仍在防抖期内（前台短命令正常结束），**直接删除记录不留停止态**；否则正常移除；
     - `progress`：立即更新 L1 `hostProgress` 并 `bump`；
     - `output`：`250ms` 节流后调用 `jobs.readAt(job.id, cursor, job.owner)` 喂入 `progressParser.feed()` 并更新 `cursor`；
     - `stopping` / `settled`：做最后一次 `readAt` 排空残留日志、记录历史中位耗时（仅 `completed`）、清除 `progressParser` 定时器、执行停止态 FIFO ≤ 6 裁剪并 `bump`。
   - 注：若 `job.owner` 为 `undefined`（unowned job），可投递到所有活跃会话或标记 `owner: null` 在读侧合并可见。
5. **读接口与长轮询**：
   - `list(sessionId, now)`：惰性清理过期 TTL 项，返回 `{ ok: true, revision, items }`（**不返回完整流正文**，每条仅包含卡片渲染所需摘要与进度字段，单包 < 4 KB）；
   - `readStream(sessionId, kind, id, now)`：供 `/activity-stream` 按需读取 `{ ok: true, item, stream }`；
   - `waitAfter(sessionId, after, timeoutMs, signal)`：完全复用 `SpeedMeter.waitAfter` 语义。
6. **清理**：`forget(sessionId)` 在 `agent/disposed` 时清空并释放所有 waiter 与 timer。

### 5.3 更新 `packages/ui-evolve/lib/config.js`、`panel-prefs.js`、`index.js`、`api.js`

1. **`config.js`**：新增 `showActivityCard: z.boolean().default(true)`。
2. **`panel-prefs.js`**：`PREFERRED_KEYS` 加入 `'showActivityCard'`，`isValidPref` 校验 `typeof value === 'boolean'`。
3. **`index.js`**：
   - `whenPrefs` 合并 `saved.showActivityCard`；
   - 实例化 `const activity = createActivityTracker({ log, getSession: ... })`；
   - 订阅 `subagent/start`、`subagent/end`（经 `safe(...)` 包裹）；
   - 在已有 `agent/assistant-stream` 与 `session/event` 中顺带转发至 `activity`（注意仅当 `childToParent.has(agentId)` 时生效，零额外开销）；
   - `agent/disposed` 末尾调用 `activity.forget(agentId)`；
   - 可选挂载 `jobs`：`ctx.inject(['jobs'], (jobCtx) => { ... activity.attachJobs(jobCtx.jobs) ... })`（若宿主无 `jobs` 服务，插件仍正常启动，只追踪子代理）；
   - 将 `activity` 与 `killJob: (sessionId, jobId) => service('jobs')?.kill(jobId, sessionId)` 传入 `createPanelApi`；
   - 在插件 `effect` 卸载清理中销毁 `activity`。
4. **`api.js`**：
   - `readConfig` / `writeConfig` 补齐 `showActivityCard`；
   - 新增两条路由（**必须使用连字符命名**，匹配 `test/registration.test.mjs` 的 `/path === \`\$\{ROUTE_PREFIX\}\/([A-Za-z0-9-]+)\`/gu`）：
     - `path === \`${ROUTE_PREFIX}/activity\``：`GET`（支持 `after` 长轮询，≤ 25s）、`HEAD`（立即 200）、`POST`（`op === 'kill'` 转调 `deps.killJob(agent, jobId)`）；
     - `path === \`${ROUTE_PREFIX}/activity-stream\``：`GET`（读 `activity.readStream`）、`HEAD`（立即 200）。

### 5.4 更新 `packages/ui-evolve/lib/client.js`（严格对齐原型 v2 与 `docs/35` / `docs/37`）

1. **宿主能力可选注入**：
   - 在 `apply()` 中通过独立 `ctx.inject(['uiWorkspace'], ...)` 获取 `openSession(address)`；
   - 通过独立 `ctx.inject(['jobs'], ...)` 获取 `ctx.jobs.kill(sessionId, jobId)`（失败或缺失时自动回退 `POST /api/ui-evolve/activity { op: 'kill' }`）；
   - 复用已有 `sidebarRight` 的 `openResource` 构造 `dsh-resource://subagentchat/session/${encodeURIComponent(id)}?parent=${encodeURIComponent(parent)}&mode=${mode}`（并做 `try/catch` 保护）。
2. **新增 `<ActivityCard />` 与 `<ActivityPreviewPopover />`**：
   - 卡片位置：`<ActivityCard />` 插入 `.dsse-rail` 第一位（吸顶顶卡下方、`Skills` 卡片之前）；
   - 空态与开关：`showActivityCard === false` 或 `items.length === 0` 时返回 `null`（**0 占位且立即停止 `/activity` 长轮询**）；
   - 样式与 Token 契约：
     - 全部颜色走 `test/host-tokens.txt` 实存 Token 并带兜底色：
       - 品牌色：`var(--dsw-alias-state-business-primary, #2f4bd8)`
       - 成功色：`var(--dsw-alias-state-success-primary, #1f7a4d)`
       - **警告色**：`var(--dsw-alias-state-warn-primary, #b87314)`（**注意**：宿主 token 名是 `warn-primary`，不是 `warning-primary`！）
       - 错误色：`var(--dsw-alias-state-error-primary, #c8322b)`
       - 背景/边框/文字：`--dsw-alias-bg-layer-1/2/3`、`--dsw-alias-border-l1/2/3`、`--dsw-alias-label-primary/secondary/tertiary`。
     - 动效与减动效：仅用 `transform` / `opacity`（轨道弧旋转、脉冲环扩散、浮层 `160ms` `scale(0.96)->1`），结束态立刻停止动画，`html[data-dsse-reduced-motion="true"]` 与 `@media (prefers-reduced-motion: reduce)` 下冻结动画并保持静态品牌指示环；
     - 安全渲染：**严禁使用 `innerHTML` / `dangerouslySetInnerHTML`**，浮层内文本、思考片段、工具芯片、日志全部使用 JSX 文本节点；
     - 省流与会话隔离：`document.visibilityState === 'hidden'` 暂停长轮询与 Hover 定时拉取；切换 `sessionId` 时重置 `expanded`、`pinnedId`、`hoverId`、`armedKillId` 并中止在途 `AbortController`。
3. **设置弹窗集成**：
   - 在设置弹窗「外观」页签加一行 `代理与任务卡片`（`data-setting="showActivityCard"`），与 `showSpeedBadge` 一致即改即生效、落盘 `panel-prefs.json`。

### 5.5 更新本仓脚本 `scripts/mutate-*.mjs` & `scripts/gate-mutate.mjs`

1. `scripts/gate-mutate.mjs`：套件循环输出 `[${idx}/${selected.length}] === [gate:mutate] node ${script} ===`；当 `process.stdout.isTTY || process.env.DSH_OSC_PROGRESS === '1'` 时在每套开始/结束写 `\x1b]9;4;1;${pct}\x07`，全部结束写 `\x1b]9;4;0\x07`。
2. `scripts/mutate-*.mjs`（所有 10 个变异脚本）：在变异循环内打印 `[${idx}/${mutations.length}]` 进度前缀（并在 TTY 或 `DSH_OSC_PROGRESS=1` 时发 OSC 9;4），**保持原有 `KILLED / SURVIVED / CRASHED` 及汇总行格式不变**，确保 `scripts/gate-mutate.mjs` 的正则解析与 `test/mutations.test.mjs` 全量兼容。

### 5.6 注册点与测试 / 变异同步清单（`docs/27` §7）

| 类型 | 目标文件 | 必须同步的内容 |
| --- | --- | --- |
| **文档注册表** | `docs/27-开发与集成手册.md` §7 | `registration:routes` 增加 `activity`、`activity-stream`；`registration:host-events` 增加 `subagent/start`、`subagent/end`；`registration:config-ui` 增加 `showActivityCard` |
| **包与 UI 文档** | `packages/ui-evolve/README.md`、`docs/35-ui-evolve-UI设计与扩展规范手册.md` | 补齐第 13 个配置键 `showActivityCard`、路由说明与「代理与任务」卡片规范 |
| **新增单测** | `test/job-progress.test.mjs`、`test/activity.test.mjs` | 覆盖 OSC 9;4 全部状态、ANSI/`\r` 清洗、日期/路径反误报、两次单调确认、EWMA ETA 与 15s 淡出、FIFO ≤ 6 与活跃永不淘汰、1.5s 前台防抖、子代理流式环形缓冲 |
| **扩展单测** | `test/api.test.mjs`、`test/client.test.mjs`、`test/panel-prefs.test.mjs`、`test/tokens.test.mjs`、`test/registration.test.mjs` | 路由 `GET/HEAD/POST`、长轮询唤醒、客户端渲染/空态隐藏/折叠/Hover 浮层/钉住/原版点击跳转/两段确认终止/`showActivityCard` 关停、Token 兜底校验 |
| **变异与锁门禁** | 新增 `scripts/mutate-activity.mjs`（或并入清单 + 新套件），更新 `scripts/gate-mutate.mjs`、`test/mutations.test.mjs`、`docs/27` §3 & §7 | 若新增 `scripts/mutate-activity.mjs`，四处（`docs/27` §3、§7、`gate-mutate.mjs`、`test/mutations.test.mjs` `expected`）必须同步，并先用 `node test/docs.test.mjs` 与 `node test/mutations.test.mjs` 守门 |

---

## 6 · 验收判据（Q4）

1. `npm run gate:fast` 全绿（0 failed，含 `tokens`、`registration`、`gutter-drift`、`docs`、`mutations` 与 `perf-budget` 退出码 `0`）；
2. `npm run gate:mutate -- --changed` 所有受影响变异套件 **0 survived / 0 not applied / 0 crashed**；
3. 按 `bounded-diff-code-review` + [`docs/31`](./31-代码审查提示词模板.md) 派发**一次性独立审查子代理**（严禁复用、严禁降级自审、同时在途 ≤ 3），收敛至 **0 P0 / 0 P1 / 0 P2**（P3 只记不修）；
4. **重启 `DeepSeek Harness.exe` 真机验收**：
   - 无运行中任务且无留存停止态时，卡片不渲染（0 占位）；
   - 启动真实子代理时，Hover 向左弹出实时流（思考/工具/正文），点击切换进入子代理会话，点右侧小图标在右侧栏打开；
   - 后台运行 `npm run gate:mutate -- --changed` 时，卡片命中 L1 显示确定进度条与剩余估算；运行无分母扫描命令时，不出现假进度条与假 ETA；点击任务行钉住浮层并通过 `■` → `■ 确认` 终止任务；
   - 在 `220 / 300 / 460 px` 三档列宽、浅/深双主题、`reducedMotion: true` 与后台标签页下验证无溢出、无悬空动画、Network 无多余请求。

---

## 7 · 明确不做

- **不触碰** `packages/core`、`packages/skill-evolve`、`packages/mcp-evolve` 与 `packages/ui-evolve/lib/gutter.js`；
- **不写盘持久化**子代理流式输出或后台任务运行态（不修改 `sessions/<id>.json` 结构与 `STATE_VERSION`）；
- **不改 `/panel` 载荷与 SSE `/events` 帧**，不新增 `revisions.bump` 调用点；
- **不调用 LLM** 总结或猜测后台任务进度；
- **不使用 `innerHTML` / `dangerouslySetInnerHTML`** 渲染任何流式文本或日志输出。
