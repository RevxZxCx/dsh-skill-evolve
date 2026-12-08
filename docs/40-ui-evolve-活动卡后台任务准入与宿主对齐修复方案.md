# ui-evolve 活动卡后台任务准入与宿主对齐修复方案（方案 B）

> **状态**：**已实施**（2026-12-08；代码、测试、变异、独立审查与真机验收闭环）  
> **前置方案**：[`docs/38`](./38-ui-evolve-子代理与后台任务监控卡方案.md)、[`docs/39`](./39-ui-evolve-后台进度扩展与活动卡常驻增量方案.md)  
> **任务交接单**：[`docs/tasks/2026-12-08-activity-host-alignment.md`](./tasks/2026-12-08-activity-host-alignment.md)  
> **实施约束**：`docs/27-开发与集成手册.md` §2 十步流程、§7 集成红线。

---

## 1. 问题根因与宿主真实规则（实证对照）

### 1.1 宿主 `JobListAction` 与 `ctx.jobs` 的真实语义

实查宿主 `@deepseek-ai/dsh-tool-bash`、`@deepseek-ai/dsh-tool-pwsh`、`@deepseek-ai/dsh-tool-terminal`、`@deepseek-ai/dsh-tool-workflow`、`@deepseek-ai/dsh-jobs-local`、`@deepseek-ai/dsh-api-job-controller`、`@deepseek-ai/dsh-client-ui-jobs` 确认：

1. **宿主把普通前台命令也短暂放进 `ctx.jobs`**：
   - `dsh-tool-bash/src/index.ts:535-549`（`dsh-tool-pwsh/src/index.ts:8-11` 同理）：当 `promoteOnTimeout` 开启时，即使模型未传 `run_in_background: true`，`bash` / `pwsh` 也会在启动时调用 `registry.start()`，使命令在超时前运行期间可被人工中止、超时后可直接转后台（`kind: 'promoted'`）。
2. **宿主自己靠 `removed` 区分「普通前台命令」与「真后台任务」**：
   - **普通前台命令（超时前正常结束）**（`dsh-tool-bash/src/index.ts:376-379`、`dsh-tool-pwsh/src/index.ts:394`、`dsh-jobs-local/src/index.ts:644`）：结束时发出 `settled`（且带 `awaited: true`），紧接着立即调用 `registry.remove()` 发出 **`removed`**。宿主原版任务菜单 `JobListAction.tsx:332-366` 直接镜像 `registry.list()`（`rows.ts:42-48`），因此**普通前台命令跑完立刻消失，绝不留在历史列表里**。
   - **真后台任务（`run_in_background: true`、超时 `promoted`、`workflow`、`pty-send`）**：结束时 `awaited: false`，且**宿主永远不会在结束时调用 `registry.remove()`**，因此会保留在任务列表的已结束分区中。
3. **当前偏差根因（`docs/39` 过度留存）**：
   - **实时路径**：`activity.js` `removeJob()` 无视了宿主 `removed` 的清理意图（`if (settled === true && visible === true) return`），把宿主刚删掉的所有 `>= 1.5s` 普通前台命令强留进 FIFO；同时显式 `run_in_background: true` 的 `bash`/`pwsh` 仍受 `1.5s` 防抖影响（若 `< 1.5s` 完成也会被当成前台误删）。
   - **冷回填路径**：宿主把所有进入过 `registry` 的命令（含前台命令）都记入持久化事件 `job/settled`，`hydrateSettledJob()` 仅靠 `finishedAt - startedAt >= 1500` 判断，导致重启或切回会话时把历史普通前台长命令全量回填进卡片。

### 1.2 方案 B 目标规则（与宿主原生 `JobListAction` 100% 对齐 + 保留 `1.5s` 前台防抖）

| 阶段 | 显式后台任务（`run_in_background: true` / `workflow` / `pty-send`） | 超时转后台的前台命令（`promoted`） | 普通前台 `bash`/`pwsh` 命令 | 子代理 |
| --- | --- | --- | --- | --- |
| **运行中** | **0 延迟立即显示** | 满 `1.5s` 显示，超时转后台后持续显示 | 满 `1.5s` 才临时显示（方便看进度/中止） | 立即显示 |
| **正常结束后** | **常驻 FIFO≤6（无 TTL）**（不发 `removed`） | **常驻 FIFO≤6（无 TTL）**（不发 `removed`） | **立刻随宿主 `removed` 移出，不留历史** | **常驻 FIFO≤6（无 TTL）** |
| **冷回填（`hydrate`）** | **回填**（哪怕耗时 `< 1.5s`） | **回填**（命中 `moved to background job`） | **不回填**（哪怕跑过 20 秒） | **回填**（`subagent/catalog`） |

- **明确不做**：不改动前端 React/CSS，不新增宿主事件监听，不新增注册点或写盘文件，不改写外部命令参数。

---

## 2. 代码改动设计（全部收敛在 `packages/ui-evolve/lib/activity.js`）

`packages/ui-evolve/lib/index.js:624-626` 已经把所有会话的 `ctx.on('session/event', (session, event) => activity.onSessionEvent(session?.id, event))` 传给 `activity.js`，无需修改 `index.js` 或 `api.js`。

### 2.1 实时识别显式 `run_in_background: true`（免受 `1.5s` 防抖误杀）

1. **新增有界内存追踪结构**（均以父 `sessionId` 为第一级 key，确保 `forget(sessionId)` 精准释放）：
   - `this.backgroundCallIds = new Map()`：`Map<string, Set<string>>`（父会话 → 已看到 `run_in_background: true` 的工具调用 `callId` 集合）；
   - `this.backgroundJobIds = new Map()`：`Map<string, Set<string>>`（父会话 → 经 `job/registered` 关联出的显式后台 `jobId` 集合；宿主 ownerless 任务不落 `job/registered`，无需 UNOWNED 兜底）；
   - 设置上限保护（例如每个集合上限 `200` 条，超限删最老键），防止异常会话未触发结束时无限增长。
2. **扩展 `onSessionEvent(agentId, event)`**：
   - 在现有 `if (this.childToParent.has(agentId) === false) return`（子代理事件路由）**之前**增加父会话事件旁路嗅探（`agentId` 与 `event.type` 均做 O(1) 字符串检查，对绝大多数无关事件零额外开销）：
     - **`event.type === 'tool/call'`**：
       - `const data = event?.data`；当 `data?.name === 'bash' || data?.name === 'pwsh'` 且 `typeof data.callId === 'string'` 时，调用纯辅助函数 `isExplicitBackgroundArgs(data.arguments)`（优先 `JSON.parse`，解析失败或传字符串时检查合法 JSON 字段 `"run_in_background":true` 容错空白）。
       - 命中后将 `data.callId` 存入 `backgroundCallIds`（按 `agentId` 分组）。
     - **`event.type === 'job/registered'`**：
       - 宿主 `dsh-jobs-local/src/index.ts` 先发射 `session.append('job/registered', data)` 再发布 `jobs.events` `'registered'`。
       - 读取 `callId = data?.toolCall?.callId`、`jobId = data?.jobId`；若 `backgroundCallIds.get(agentId)` 包含该 `callId`，删除 `callId` 并将 `jobId` 放入 `backgroundJobIds.get(agentId)`。
   - **重要**：之后仍继续执行原有的子代理 `childToParent` 路由逻辑（互不干扰）。
3. **调整 `registerJob(job, now)`**：
   - 提取 `explicitBackground = this.takeBackgroundJob(owner, job.id)`（从 `backgroundJobIds` 取出并删除）；
   - `const debounced = (job.kind === 'bash' || job.kind === 'pwsh') && explicitBackground === false`；
   - 结果：显式 `run_in_background: true` 的 `bash`/`pwsh` 任务（以及 `workflow`、`pty-send`）从注册第 0ms 起即为 `visible: true`，且 `debounced: false`——即使运行 `0.3s` 结束也会正常留在卡片 FIFO 中；普通未传 `run_in_background` 的 `bash`/`pwsh` 仍保持 `1.5s` 前台防抖。

### 2.2 严格遵守宿主 `removed` 信号 + 消除前台结束瞬间闪烁

1. **修复 `removeJob(record, bucket, now)`**：
   - **移除** `if (settled === true && visible === true) return` 的特例保留逻辑；
   - 无论 `record` 是否处于 `settled`，收到 `removed` 一律执行：
     - `const foreground = record.debounced === true && now - record.startedAt < FOREGROUND_DEBOUNCE_MS`
     - `const visible = record.visible === true`
     - `this.releaseRecord(record)`
     - `bucket.items.delete(record.id)`
     - `if (foreground === false && visible === true) this.bump(record.parentSessionId)`
   - **同时清理**：若存在与 `record.id` 对应的 `backgroundJobIds` 残余标记也一并清理。
   - 效果：
     - 普通前台 `bash`/`pwsh` 命令跑满 `1.5s` 后临时显示，跑完收到宿主 `removed` 时立刻移出卡片；
     - 真后台任务（`run_in_background: true`、超时 `promoted`、`workflow`、`pty-send`）宿主结束时**不发 `removed`**，自然常驻卡片 FIFO≤6。
2. **消除 `awaited: true` 前台结束的 1 微任务闪烁**：
   - `onJobEvent` 的 `'settled'` 分支把 `event.awaited === true` 传给 `settleJob(record, bucket, job, now, awaited = false)`；
   - `settleJob` 在完成内部状态更新与 `this.history.record(...)` 之后，判断是否发出前端唤醒：
     - 当 `awaited === true && record.debounced === true` 时（`waitOnJob` 等待完毕的前台命令，或超时 `promoted` 后被 `job_output(wait)` 收走的任务）：用 `this.later(..., 0)` **延迟一次 bump**；若宿主紧接着发出 `removeJob()`，该定时器被取消并由 `removeJob` 自行 bump 一次（UI 不会在 1ms 内闪烁“已完成 → 消失”）；而 promoted 任务不发 `removed`，延迟唤醒仍会到达，不会让卡片卡在 running 直到 25s 长轮询到期；
     - 当 `awaited === false` 且 `record.visible === true` 时，照常立即 `this.bump(record.parentSessionId)`。
3. **`forget(sessionId)` & `dispose()` 同步清理**：
   - `forget(sessionId)` 删除 `this.backgroundCallIds.delete(sessionId)` 与 `this.backgroundJobIds.delete(sessionId)`；
   - `dispose()` 清空 `this.backgroundCallIds.clear()` 与 `this.backgroundJobIds.clear()`。

### 2.3 冷回填 `hydrateOnce` / `hydrateSettledJob` 精确区分真后台与普通前台

1. **新增纯辅助函数 `collectBackgroundMarkers(events)`**：
   - 单遍遍历 `events`，返回 `{ bgCallIds: Set<string>, bgJobIds: Set<string> }`：
     - 遇到 `event?.type === 'tool/call'`：`data = event.data`，若 `(data?.name === 'bash' || data?.name === 'pwsh') && typeof data.callId === 'string' && isExplicitBackgroundArgs(data.arguments)`，将 `data.callId` 加入 `bgCallIds`；
     - 遇到 `event?.type === 'tool/result'`：从 `event?.data?.message?.content` 提取文本（复用既有 `typeof content === 'string' ? content : textOfBlocks(content)`），匹配 `/(?:started|moved to) background job ([A-Za-z0-9_-]+)/g`，将捕获到的所有 `jobId` 加入 `bgJobIds`（同时覆盖 `dsh-tool-bash` 与 `dsh-tool-pwsh` 的显式后台返回值与超时 `promoted` 文本）。
2. **更新 `hydrateOnce` 与 `hydrateSettledJob(bucket, data, markers)`**：
   - `hydrateOnce` 先调用 `const markers = collectBackgroundMarkers(events)`，再将其传入 `hydrateSettledJob(bucket, data, markers)`；
   - `hydrateSettledJob` 判定规则：
     - `const isShell = kind === 'bash' || kind === 'pwsh'`
     - `const hasBgMark = markers !== undefined && (markers.bgJobIds.has(id) || (typeof data.toolCall?.callId === 'string' && markers.bgCallIds.has(data.toolCall.callId)))`
     - **若 `isShell && hasBgMark === false`，直接返回 `false` 跳过**（不再用 `finishedAt - startedAt < FOREGROUND_DEBOUNCE_MS` 猜测）。
     - **若非 shell（如 `workflow`、`pty-send`）或 `hasBgMark === true`**（显式 `run_in_background: true` 或超时 `promoted`），无论耗时多少毫秒均回填为停止态历史记录。

---

## 3. 涉及文件清单与验证矩阵

- **允许修改（`scope_files`）**：
  - `packages/ui-evolve/lib/activity.js`、`packages/ui-evolve/README.md`
  - `test/activity.test.mjs`、`scripts/mutate-activity.mjs`、`test/mutations.test.mjs`
  - `docs/27-开发与集成手册.md`、`docs/35-ui-evolve-UI设计与扩展规范手册.md`、`docs/40-ui-evolve-活动卡后台任务准入与宿主对齐修复方案.md`、`docs/00-文档索引.md`、`docs/tasks/2026-12-08-activity-host-alignment.md`、`docs/handover/entries/**`
- **禁止修改（`forbidden_files`）**：
  - `packages/core/**`、`packages/skill-evolve/**`、`packages/ui-evolve/lib/gutter.js`、`packages/ui-evolve/lib/client.js`、`packages/ui-evolve/lib/job-progress.js`、`packages/ui-evolve/lib/index.js`、`packages/ui-evolve/lib/api.js`、`docs/01`–`26`、`docs/handover/01`–`04`
- **单元测试（`test/activity.test.mjs`）必补/必改用例**：
  1. 前台 `bash`/`pwsh` 运行 `> 1.5s` 时先临时显示，收到 `settled(awaited: true)` 不多余触发无效闪烁 bump，收到 `removed` 后立刻从列表移除；
  2. 显式 `run_in_background: true`（经 `tool/call` + `job/registered`）的 `bash`/`pwsh` 任务 **0 延迟立即显示**，即使 `< 1.5s` 结束且不收 `removed` 也保留在 FIFO 中；
  3. 超时 `promoted`（未标记 `run_in_background`，但结束后 `awaited: false` 且无 `removed`）正常保留在 FIFO 中；
  4. 冷回填 `hydrate` 对普通前台 `bash`/`pwsh`（哪怕运行 20 秒）一律过滤不回填，而对 `run_in_background: true`（含 `< 1.5s`）、`promoted`（`moved to background job <id>`）、`workflow`、`pty-send` 及 `subagent/catalog` 正常回填；
  5. `forget(sessionId)` / `dispose()` 清理 `backgroundCallIds` / `backgroundJobIds` 防止映射泄漏与跨会话污染。
- **变异门禁（`scripts/mutate-activity.mjs` & `test/mutations.test.mjs`）**：
  - 移除或替换旧的 `a settled background job is removed with the foreground one` 锚点；
  - 新增/保留行为不变量锚点：
    - `removed` 必须移除已结束前台命令；
    - 显式 `run_in_background: true` 跳过前台 `1.5s` 防抖；
    - `hydrate` 必须过滤无后台标记的前台 `bash`/`pwsh`。
  - 同步更新 `test/mutations.test.mjs` 中 `scripts/mutate-activity.mjs` 的 `expected` 计数与 `docs/27-开发与集成手册.md` §3。
- **活文档同步**：
  - `docs/27-开发与集成手册.md` §3（变异锚点数）与 §7（`activity` 路由/事件备注同步 `job/registered`、`tool/call`）；
  - `docs/35-ui-evolve-UI设计与扩展规范手册.md` §4.6（纠正「已显身前台命令 `removed` 后移除、仅真后台任务常驻与冷回填」）；
  - `packages/ui-evolve/README.md`（同步修改 `The activity card` 下的前景/真后台规则说明）；
  - `docs/40`、`docs/00-文档索引.md`、任务单与分片台账（`npm run handover:build`）。
- **重启宿主真机验收对照**：
  1. 在宿主让模型前台执行 5 秒命令：前 1.5s 不出现，1.5s 后临时出现在活动卡展示实时耗时/进度，5s 结束瞬间自动从卡片消失；重启宿主打开该会话，卡片不回填该前台命令。
  2. 让模型执行 `run_in_background: true` 后台命令：立即出现在活动卡，完成后保留在停止态列表；重启宿主打开该会话，仍能通过惰性回填看到该后台任务。
  3. 派发子代理完成后：常驻卡片且重启可回填。
