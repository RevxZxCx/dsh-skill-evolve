# ui-evolve 后台进度扩展与活动卡常驻增量方案（v2）

> **状态**：**已实施**（2026-12-07；代码、测试、变异、独立审查与真机验收闭环）  
> **前置方案**：[`docs/38-ui-evolve-子代理与后台任务监控卡方案.md`](./38-ui-evolve-子代理与后台任务监控卡方案.md)（主实现已随 `c2f2411` 入库）  
> **任务交接单**：[`docs/tasks/2026-12-07-activity-progress-v2.md`](./tasks/2026-12-07-activity-progress-v2.md)  
> **实施约束**：`docs/27-开发与集成手册.md` §2 十步流程、§7 集成红线；`docs/35-ui-evolve-UI设计与扩展规范手册.md`；`docs/28-性能审查手册.md`。

---

## 1. 增量目标、范围与明确不做（Q1–Q4）

- **Q1 核心问题**：
  1. **后台进度解析覆盖率偏窄**：当前 `packages/ui-evolve/lib/job-progress.js` 仅在 `\n` 提交行时跑 L2，且 L2 只认 `KNOWN_FRACTION` / `[i/N]` / 整数 `progress: N%` / `[N%]`；同时 `packages/ui-evolve/lib/activity.js` 把宿主 `stdout`/`stderr`/`log` chunk 拼成一条字符串喂入解析器，导致 `curl`、`wget`、`git clone --progress`、`yt-dlp`、`aria2c`、`rsync`、`rclone`、`tqdm`、`ollama pull`、`ffmpeg`、`7z`、`robocopy` 等原地 `\r` 刷屏或带速率/单位/小数百分比的命令全部停留在 L3。
  2. **卡片/浮层存在冗余 `%`**：当已经渲染确定进度条（`dsse-act-bar` / `dsse-act-pop-bar`）时，主行右侧和浮层仍打印 `45%`，挤占更有价值的瞬时速率（如 `12.5 MB/s`、`1.8x`）与 ETA 展示位。
  3. **任务或子代理完成后卡片会消失**：
     - `dsh-tool-bash` / `dsh-tool-pwsh` 在命令正常跑完时先发 `settled` 再立即发 `removed`，`activity.js` 的 `removeJob()` 无条件删记录，导致运行满 1.5s 的普通后台命令一结束就瞬间消失；
     - `SETTLED_TTL_MS = 10 * 60_000` 导致超过 10 分钟后停止态历史被清光；
     - 纯内存桶在 `agent/disposed` 或宿主重启后清空，切回历史会话时卡片消失。
  4. **本仓测试脚本无确定进度**：`test/run.mjs`（含 `npm run gate:fast`）已预扫全部测试文件数，但未打印 `[i/N]` 和 OSC 9;4。
- **Q2 可验证判据**：
  - 覆盖 F1–F6 六大家族（含 `curl` 默认表与 `-#`、`wget` TTY 与非 TTY dot、`git clone --progress`、`yt-dlp`、`aria2c`、`rsync`、`rclone`、`aws s3`、`tqdm`、`ollama pull`、`ffmpeg`、`webpack`/`gradle`、`7z`/`robocopy` 等）以及 `channel` 隔离、`\r` 瞬态帧不污染 60 行永久日志、多并发层交错抖动保护；
  - 有确定进度条时，卡片主行右侧与浮层不显示多余 `%`，改为优先展示 `rateText` 与 `etaMs`；
  - 已显身后台命令收到 `removed` 后保留在 FIFO≤6 中、取消 10 分钟 TTL；会话首次请求 `/activity` 时从宿主 `sessionPersistence` 惰性回填最近 ≤6 条历史子代理/长任务；
  - `npm run gate:fast` 全绿且 `perf-budget` 全 0（`/panel` 零新增字段/磁盘扫描），`npm run gate:mutate -- --changed` 0 survived。
- **Q3 涉及系统与注册点**：
  - **零新增注册点**（不新增路由、不新增配置键、不新增写盘文件、不触碰 `/panel` 载荷）。
  - 修改范围严格限定于 `ui-evolve` 现有活动卡链路与本仓 `test/run.mjs`。
- **Q4 明确不做**：
  - 不改写外部命令参数（如自动注入 `--progress`、`--json`）；
  - 不为非 TTY 下自己静默不输出的命令伪造 PTY；
  - 不对无分母命令（`rg`、`tsc`、`eslint` 等）编造假进度条；
  - 不修改宿主 `@deepseek-ai/*` 源码。

---

## 2. 增量 A：流通道隔离、`\r` 瞬态帧与 L2 六大进度家族

修改文件：`packages/ui-evolve/lib/job-progress.js`、`packages/ui-evolve/lib/activity.js`。

### A1. 按 `JobChunk.channel` 隔离缓冲与 `gapBefore` 重置

依据宿主 [`@deepseek-ai/dsh-jobs/src/view.ts`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-jobs/src/view.ts#L45-L57)：`JobChunk` 为 `{ at, text, channel?: 'stdout' | 'stderr' | 'log', gapBefore?: true }`。

1. `ProgressParser` 维护按通道键分区的缓冲表 `this.channels`（键为 `'stdout' | 'stderr' | 'log' | 'default'`），每个通道独立保存 `{ partial, column, escapeTail, dirty }`。
2. 新增 `feedChunks(chunks, at)`：
   - 顺序遍历 `chunks`；
   - 若 `chunk.gapBefore === true`，先重置对应 `channel` 的 `{ partial: '', column: 0, escapeTail: '' }`，再消费 `chunk.text`；
   - 内部委托给 `feed(chunk.text, at, chunk.channel ?? 'default')`。
   - 保留原有 `feed(chunkText, at, channel = 'default')` 签名以完全向后兼容既有单测与调用方。
3. `activity.js` 的 `readJobOutput(record)` 改用 `record.parser.feedChunks(chunks, now)`（而非先拼成单一字符串）；仍按 `read.next` 推进 `record.cursor`。

### A2. `\r` / CSI 擦行瞬态帧即时解析（不污染 60 行永久日志）

1. 当某通道处理 `chunkText` 结束时，若该通道 `partial` 非空（例如 `curl`、`tqdm`、`git --progress` 只用 `\r` 或 `\x1b[K` 原地覆写，尚未发 `\n`）：
   - 先做尾空白裁剪 `partial.replace(/\s+$/, '')` 并截断至 `MAX_LINE_CHARS`；
   - 若整行仅由旋转 spinner 字符与空白组成（如 `/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\-\s]+$/`），仅记活动时间不刷新日志文本；
   - 否则将清洗后的行存入 `this.transientLine`（不压入 `this.lines` 60 行永久历史，避免原地进度条或 spinner 刷爆 Hover 预览窗）；
   - 对 `transientLine` 执行只读阶段标题识别 `labelOf`（非空且不是纯空/分隔线时更新 `this.label`）与 L2 `parseLine(cleanPartial, now, { transient: true, channel })`。
2. 当某通道收到 `\n` 走 `commitLine(line, now, channel)` 提交永久行时，只清除**该通道**的瞬态帧（`transientChannel === channel` 时清空 `this.transientLine`）；其他通道尚未换行的 live frame 与 partial 必须保留，因为各通道是独立的终端缓冲。
3. `snapshot(at).lastLine` 优先级调整为：`this.transientLine.length > 0 ? this.transientLine : this.lastLine`。

### A3. L2 六大进度家族与速率提取（带防误报契约）

解析前先执行 `withoutNoise(line)`（日期、版本号、URL、文件路径、HTTP 状态码屏蔽；对有字节/速率单位的行保留其数量级文本供下述 F2 提取）。除保留既有 L1（`setHostProgress`、`noteOsc`）、`KNOWN_FRACTION`、`BRACKET_FRACTION`、`BARE_FRACTION`（2 次单调确认）、`KNOWN_PERCENT`、`BRACKET_PERCENT` 规则外，按以下优先级扩展 L2：

| 家族 | 覆盖工具样本 | 匹配规则与状态管理 | 采信策略 |
| --- | --- | --- | --- |
| **F1 · 图形条纹 + 数值** | `tqdm`、`ollama pull`、`indicatif`/`cargo`、`curl -#`、`wget` TTY、`rich` | 同行同时包含进度条图元（Unicode 块 `[█▓▒░▏▎▍▌▋▊▉]{2,}` 或 ASCII 条 `\[[=>#-]{3,}\s*\]`）以及整数/小数百分比 `(\d{1,3}(?:\.\d{1,2})?)\s*%` 或合法分数 `a/b` | **立即采信**（`linePercent` / `fraction`） |
| **F2 · 传输上下文百分比 / 字节比** | `wget`（含非 TTY dot）、`git clone/fetch/push --progress`、`yt-dlp`、`aria2c`、`rsync -P / --info=progress2`、`rclone -P`、`scp`、`aws s3 cp/sync` | ① 行内带传输上下文（速率 `\d+(?:\.\d+)?\s*(?:[KMGT]i?B|[KMGT]?B|it|files?|pkg)\/s`、`ETA`/`remaining`、关键词 `Receiving\|Counting\|Compressing\|Resolving\|download\|Transferred\|upload\|pulling\|Copying\|Fetching`、或 `wget` dot 行 `^\s*\d+[KMG]\s+\.{5,}`）中的整数/小数 `%`（`0–100`）；<br>② 若无 `%`，识别带单位字节比 `(\d+(?:\.\d+)?)\s*([KMGT]i?B?)\s*/\s*(\d+(?:\.\d+)?)\s*([KMGT]i?B?)`（统一换算字节后要求 `total > 0 && current <= total`），记 `transferredText` | **立即采信** |
| **F3 · `curl` 默认表格进度器状态机** | `curl -O` / `curl -o`（默认多列表格，数据行不含 `%`） | 仅当见过包含 `% Total` 与 `% Received` 的表头行时置 `this.curlTableMode = true`；随后对数据行解析固定多列（第 1 列 `% Total` 为 `0–100` 整数，伴随大小列与速度/时间列），读取第 1 列为百分比；末列速度非 `0` 且非 `--:--:--` 时提取为 `rateText`（如 `12.5M/s`） | **表头门控后立即采信** |
| **F4 · `ffmpeg` 媒体时长比状态机** | `ffmpeg` 视频/音频转码 | 从头输出捕获 `Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)` 记录 `this.mediaDurationSec`（`> 0`）；实时帧读取 `time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)` 换算百分比 `round(curSec / mediaDurationSec * 100)`，同时抓取 `speed=\s*(\d+(?:\.\d+)?x)` 作为 `rateText` | **捕获总时长后立即采信** |
| **F5 · 构建/测试格式补齐** | `webpack`、`gradle`、`pytest`、`vitest`、`playwright`、`cmake`/`ninja` | ① `KNOWN_PERCENT` / `BRACKET_PERCENT` 放宽支持 1–2 位小数（`(\d{1,3}(?:\.\d{1,2})?)\s*%`）；<br>② 支持 `<pct>% building\|EXECUTING\|compiling\|sealing\|optimizing`；<br>③ 圆括号分数 `\(\s*(\d{1,6})\s*(?:\/\|／\|\bof\b)\s*(\d{1,6})\s*\)` 并入裸分数候选确认通道 | 带关键字/`[` 立即采信；`(a/b)` 走 2 次递增确认 |
| **F6 · 裸百分比单调确认兜底** | `7z`、`robocopy`、自定义简单脚本 | 未命中 F1–F5 的裸整数/小数 `%`：先要求整行**不**含非进度词黑名单（`cpu\|mem\|memory\|ram\|disk\|battery\|coverage\|hit\s*rate\|error\|fail\|pass\|discount\|tax\|loss\|accuracy\|成功率\|覆盖率\|占用\|命中率\|错误率`），再进入 `candidatePercent` 观察 | **连续单调递增 ≥ 2 次**（即第 3 个递增读数）后晋升 `determinate` |

- **吞吐速率（`rateText`）与字节比（`transferredText`）提取**：
  - 在 F1–F6 或任意已确认进度行上提取吞吐速率：常规带 `/s` 速率（如 `12.5 MB/s`、`5.43MiB/s`、`35.20it/s`、`14.1M/s`）、`wget` dot 行的速率列（如 `10.2M` → 规范为 `10.2M/s`）、`ffmpeg` 的倍速 `1.8x`、或 `curl` 表末列（非 `0` 时补 `/s`）；限长 24 字符存入 `this.rateText`。
  - `snapshot()` 输出补充：`rateText?: string`、`transferredText?: string`（仅在存在时返回，保留 `percent` 供进度条宽度与 ETA 使用）。

### A4. 并发多层交错抖动保护 + `oscState` 色态

1. **并发层交错防抖动**（应对 `ollama pull` / BuildKit 并行输出多个百分比交错跳变）：
   - 在 `notePercent` 中维护最近 `2000ms` 窗口内的明显方向反转计数（前一步上升，后一步大幅回退超过 `10` 个百分点，随后又跳升；窗口内累计 ≥ 3 次反转则进入 `jittered = true`）。
   - `jittered === true` 期间：清空 `etaMs` / `rate`（避免假倒计时），且忽略向下跳变的百分比以防进度条左右抽搐；当连续出现 3 次以上单调非降更新且距上次反转已过 `2000ms` 时退出 `jittered` 恢复正常。
2. **`oscState` 色态透传**：
   - `client.js` 中活动卡主行 `dsse-act-bar-fill` 与浮层 `dsse-act-pop-bar-fill` 的 `data-tone` 在原有 `stopping` (`warning`) / `failed` (`danger`) 基础上增加：`progress.oscState === 2` → `'danger'`，`progress.oscState === 4` → `'warning'`。

---

## 3. 增量 B：有进度条时去冗余 `%`，右侧改放速度 / ETA

修改文件：`packages/ui-evolve/lib/client.js`（CSS 无需大改，仅调整 `activitySubline`、`activityMetric` 与浮层 `strip` 文案逻辑）。

1. **卡片主行右侧指标位 `activityMetric(item, now)`**：
   - 当 `item.kind === 'job' && live === true && progress.mode === 'determinate'` 且非 `stopping` 时，**不再输出 `${progress.percent}%`**：
     - 若有 `rateText` 且 `etaMs > 0` → `{ text: "${rateText} · ~${activityDuration(etaMs)}", tone }`
     - 否则若有 `rateText` → `{ text: rateText, tone }`
     - 否则若有 `etaMs > 0` → `{ text: "~${activityDuration(etaMs)}", tone }`
     - 否则（如任务刚起前 5s 且无速率）→ `{ text: activityDuration(now - item.startedAt), tone }`
2. **卡片主行副行 `activitySubline(item, now)`**：
   - 当 `progress.mode === 'determinate'` 时：
     - 优先展示 `current/total`（有 `label` 则 `${label} · ${current}/${total}`）；
     - 其次展示 `transferredText`（有 `label` 则 `${label} · ${transferredText}`）；
     - 其次展示 `label`；
     - 否则回落展示最新清洗日志行 `item.latestLine`（**不再回落输出 `${progress.percent}%`**）。
3. **Hover / 钉住浮层 `strip`**：
   - 当 `popProgress.mode === 'determinate'` 时，同样已有 `dsse-act-pop-bar` 进度条：
     - 左侧 `dsse-act-pop-k`：`current/total` → `transferredText` → `label` → `''`（**去掉 `· ${percent}%` 与纯 `${percent}%`**）；
     - 右侧 `dsse-act-pop-v`：`rateText · ~eta` → `rateText` → `~eta` → `''`。

---

## 4. 增量 C：修复活动卡消失 + 取消 10 分钟 TTL + 宿主会话事件惰性回填

修改文件：`packages/ui-evolve/lib/activity.js`、`packages/ui-evolve/lib/index.js`、`packages/ui-evolve/lib/api.js`。

### C1. 修复 `removeJob` 误删已结束后台命令

依据宿主 [`dsh-tool-bash/src/index.ts`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-tool-bash/src/index.ts#L376-L379) 与 `dsh-tool-pwsh/src/index.ts`：普通命令超时前结束会先 `settled` 再立即 `registry.remove()` 发出 `removed`。

- 修改 `ActivityTracker.removeJob(record, bucket, now)`：
  - **若 `record.visible === true && LIVE_STATUSES.has(record.status) === false`**（已经越过 1.5s 防抖显身且已处于终态）：仅调用 `this.releaseRecord(record)`，**保留在 `bucket.items` 中交给 FIFO 淘汰**，不再删除、不清空卡片；
  - 其余情况（瞬时前台命令 `< 1.5s`、`visible === false`、或尚未 `settled` 就被直接移除）保持原删除行为。

### C2. 取消 10 分钟 TTL，仅按 FIFO ≤ 6 保留历史

- 修改 `ActivityTracker.evictSettled(bucket, now)`：移除 `now - finishedAt > SETTLED_TTL_MS` 淘汰分支；停止态仅按 `finishedAt` 倒序保留最新 `MAX_SETTLED_FIFO = 6` 条（运行中与停止中条目永不淘汰）。
- 同步删除 `SETTLED_TTL_MS` 过期淘汰断言并替换成「超过 10 分钟停止态依然保留、仅超 6 条按 FIFO 淘汰」的单测与变异锚点；前端卡片已有 `total > 4` 自动折叠展开控制，列表长度恒定可控。

### C3. 从宿主持久化事件惰性回填最近 6 条（零新增写盘、零影响 `/panel`）

依据宿主源码确认两类官方持久化事件已完整落盘：
- `'subagent/catalog'`（[`dsh-subagent/src/catalog.ts`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-subagent/src/catalog.ts#L32-L44)）：`{ childId, childCreatedAt, mode, label?, name? }`；
- `'job/settled'`（[`dsh-jobs/src/types.ts`](file:///F:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-jobs/src/types.ts#L40-L51)）：`{ jobId, kind, label, startedAt, finishedAt, status, detail? }`。

1. **`ActivityTracker` 扩展**：
   - 构造函数接收可选 `readSessionEvents?: (sessionId: string, signal?: AbortSignal) => Promise<readonly object[] | null>`；
   - 内部新增 `this.hydratedSessions = new Set()` 与 `this.hydrating = new Map()`（单飞并发去重）。
   - 新增 `async hydrate(sessionId, signal)`：
     - 若 `typeof sessionId !== 'string' || sessionId.length === 0 || this.readSessionEvents === undefined || this.hydratedSessions.has(sessionId)` 立即返回；
     - 若 `this.hydrating.has(sessionId)` 直接复用进行中的 Promise；
     - 调用 `readSessionEvents(sessionId, signal)`：
       - 若因 `signal?.aborted === true` 中断，**不写入** `hydratedSessions`（下次可重读）；
       - 若返回 `null` 或非数组，写入 `hydratedSessions` 后返回；
       - 遍历事件，将 `'subagent/catalog'` 与 `'job/settled'` 转换为停止态内存记录：
         - `'subagent/catalog'`：`external = data.mode === 'external'`，`mode = (data.mode === 'one-shot' || data.mode === 'continuable') ? data.mode : 'unknown'`，`title = capText(String(data.label ?? data.name ?? data.childId), 160)`，`status: 'completed'`，`startedAt: data.childCreatedAt`，`finishedAt: data.childCreatedAt`，`streamAvailable: false`，`visible: true`；
         - `'job/settled'`：若 `(data.kind === 'bash' || data.kind === 'pwsh') && (data.finishedAt - data.startedAt < FOREGROUND_DEBOUNCE_MS)` 则跳过；否则创建 `kind: 'job'` 停止态记录（`visible: true`，`detail` 截断 160 字符，`parser` 初始化为静态 `lastActivityAt = finishedAt`）。
       - 对合并结果**不覆盖 `bucket.items` 中已存在的同 `id` 活跃或热记录**；写入后调用 `this.evictSettled(bucket, now)` 截断至最多 6 条，如有实际新增条数则 `this.bump(sessionId)` 并标记 `hydratedSessions.add(sessionId)`。
   - `forget(sessionId)` 同步执行 `this.hydratedSessions.delete(sessionId)`，使会话释放后再次打开时可重新回填。
2. **`index.js` 接线**：
   - 在构建 `activity` 时注入 `readSessionEvents`：通过 `service('sessionPersistence')` 执行 `open(sessionId, 'read', { signal })` → `try { const res = await handle.read(handle.inheritedEventCount ?? 0, undefined, { signal }); return res.events } finally { await handle.close() }`；
   - 若抛出 `SessionPersistenceNotFoundError` 返回 `null`；若因取消抛错则透传供上层识别中止；其余只读异常记日志后返回 `null`。
3. **`api.js` 接线**：
   - 在 `path === "${ROUTE_PREFIX}/activity"` 的 GET（非 `HEAD`）路径中、`activityWait(...)` 之前调用 `if (typeof deps.activity?.hydrate === 'function') await deps.activity.hydrate(agentId, reqSignal)`（使用与 `req` `close` 事件绑定的 `AbortController`）。
   - **性能与内存边界**：每个会话生命周期最多读 1 次持久化日志，`/panel` 路由零接触，活跃热路径零新增磁盘 I/O。

---

## 5. 增量 D：本仓 `test/run.mjs` 补 `[i/N]` 与 OSC 9;4

修改文件：`test/run.mjs`、`test/runner.test.mjs`。

1. `test/run.mjs` 复用 [`scripts/mutation-progress.mjs`](file:///f:/dsh-plugin/dsh-skill-evolve/scripts/mutation-progress.mjs) 中的 `progressPrefix`、`reportProgress`、`clearProgress`。
2. 在遍历 `files`（总数为 `files.length`）执行每个测试套件时：
   - 调用 `reportProgress(index + 1, files.length)` 发出 OSC 9;4（仅 TTY 或 `DSH_OSC_PROGRESS=1` 时生效）；
   - 将输出行前缀改为 `  ${progressPrefix(index + 1, files.length)}ok   ${file.padEnd(24)} ...` 与 `  ${progressPrefix(index + 1, files.length)}FAIL ${file.padEnd(24)} ...`；
   - 循环结束或中途失败退出前调用 `clearProgress()`。
3. 兼容性验证：与 `test/runner.test.mjs` 中的 `/ok\s+a-clean\.test\.mjs/`、`/FAIL b-tally-then-throw\.test\.mjs/`、`/\n3 passed, 5 failed/` 正则完全兼容，并在 `test/runner.test.mjs` 补 1 条前缀输出与 `DSH_OSC_PROGRESS=1` 的断言。

---

## 6. 涉及文件清单与验证矩阵

- **允许修改（`scope_files`）**：
  - `packages/ui-evolve/lib/job-progress.js`、`packages/ui-evolve/lib/activity.js`、`packages/ui-evolve/lib/index.js`、`packages/ui-evolve/lib/api.js`、`packages/ui-evolve/lib/client.js`、`packages/ui-evolve/README.md`
  - `test/run.mjs`、`test/job-progress.test.mjs`、`test/activity.test.mjs`、`test/api.test.mjs`、`test/client.test.mjs`、`test/runner.test.mjs`
  - `scripts/mutate-activity.mjs`
  - `docs/27-开发与集成手册.md`、`docs/35-ui-evolve-UI设计与扩展规范手册.md`、`docs/39-ui-evolve-后台进度扩展与活动卡常驻增量方案.md`、`docs/00-文档索引.md`、`docs/tasks/2026-12-07-activity-progress-v2.md`、`docs/handover/entries/**`
- **禁止修改（`forbidden_files`）**：
  - `packages/core/**`、`packages/skill-evolve/**`、`packages/ui-evolve/lib/gutter.js`、`docs/01`–`26`、`docs/handover/01`–`04`
- **必过验证项**：
  1. `npm run gate:fast` 全绿，单套件耗时保持预算内（`< 4s` / 绝不超过 `8s`），`perf-budget` 全 0；
  2. `npm run gate:mutate -- --changed` 全绿（`scripts/mutate-activity.mjs` 同步补充 channel 隔离、`gapBefore` 重置、`\r` 瞬态帧、F1–F6 关键守卫、`removeJob` 保留已显身终态、FIFO 无 TTL、并发抖动保护、`hydrate` 防覆盖与中止不标记，并移除旧 TTL 锚点）；
  3. 一次性独立子代理 `bounded-diff-code-review` 收敛（0 新增 P0/P1/P2）；
  4. **重启宿主后真机验收**：
     - 跑 `curl -O` / `git clone --progress` / `ffmpeg` 或模拟 F1–F6 命令：确定进度条出现且右侧展示速率/ETA、无多余 `%`；
     - 跑 1 条 >2s 的普通后台 `node -e` 命令结束后：卡片**不消失**，停在停止态；
     - 重启宿主或切回已有历史子代理/长后台任务的旧会话：卡片**惰性回填并显示历史记录**；
     - 跑 `npm run gate:fast` 作为后台命令时，活动卡显示 `[i/55]` 实时进度条与 ETA。
