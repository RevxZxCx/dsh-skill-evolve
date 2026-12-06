# 36 · `ui-evolve` 顶栏速度显示胶囊计量与常驻重构方案

> **状态**：**已实施并入库推送**（2026-12-06 提交 `f5b13b4` 已推送 `origin/master`，独立审查 8 单元 + delta 复核收敛至 `0 P0/P1/P2` 且权威接管升级为共享 `revision`；决策见 [`handover/entries/2026-12-05-decision-speed-v2.md`](./handover/entries/2026-12-05-decision-speed-v2.md)，收尾基线见 [`handover/entries/2026-12-06-status-speed-wrapup.md`](./handover/entries/2026-12-06-status-speed-wrapup.md)；宿主已加载新代码，仅剩四项目视确认）  
> **适用手册**：[`docs/27-开发与集成手册.md`](./27-开发与集成手册.md) §2 / §7、[`docs/28-性能审查手册.md`](./28-性能审查手册.md)、[`docs/35-ui-evolve-UI设计与扩展规范手册.md`](./35-ui-evolve-UI设计与扩展规范手册.md)  
> **修订历史决策**：本方案取代 [`handover/02-decisions.md`](./handover/02-decisions.md) 中 `D-82` 的「仅计 `text-delta` 并跳过工具调用结算」旧口径，实施完成后须在 `docs/handover/entries/` 落盘 `D-20261205-speed-v2` 并运行 `npm run handover:build`。

---

## 0 · Q1–Q4 前置核对（`docs/27` §7）

- **Q1 · 它属于哪个包**：全部属于 `packages/ui-evolve`（`lib/speed.js`、`lib/index.js`、`lib/session-state.js`、`lib/client.js` 及其测试、变异脚本与文档）。不触碰 `packages/core`、`packages/skill-evolve`、`packages/mcp-evolve`、`lib/gutter.js` 与宿主源码。
- **Q2 · 有没有先例可以照搬**：
  1. **行业与开源成熟方案**：llama.cpp / Ollama / LM Studio、Open WebUI / LobeChat / Cherry Studio、`opencode-tps` / `tokenx`（扣除 TTFT 仅计 decode 阶段、全量 decode 输出同口径对齐 Provider `usage`、CJK/ASCII 分权重连续估算、时间加权 EWMA 平滑、单帧异常守卫、停流后粘性保留最近权威速度）。
  2. **DSH 宿主官方实现**：`@deepseek-ai/dsh-llm` 的 `isTokenDelta(chunk)`（统一纳入 `text-delta`、`reasoning-delta`、`tool-call-delta`）与 `@deepseek-ai/dsh-session-stats` 的 `decodeMs = event.time - firstToken` / `decodeTokens = usage.outputTokens`。**未照搬的部分**：宿主 `sessionStats` 计算的是**全会话累计平均速度**（到第 20 轮时主要描述前 19 轮），本方案**故意不照搬且明确不回退该全会话均值**，确保胶囊永远只表达「当下 2 秒实时速度」或「最近已完成单步速度」。
  3. **本仓既有历史**：`D-82` / `D-83` / `D-86` / `D-87` / `D-88`（保留独立 `/speed` 长轮询路由、`agent/assistant-stream` 通道、`aria-live="off"` 与常驻策略；修订 `D-82` 中「仅计正文、跳过工具调用、逐包 `Math.ceil(len / 4)`、以 `at - oldest` 作分母」的缺陷口径）。
- **Q3 · 它会不会让「每个事件」多走一次 & 远程隧道流量评估**：
  - `agent/assistant-stream` 内仅执行 O(n) 字符码扫描与纯内存数值更新，**零 syscall、零磁盘 IO、零模型调用、不触发 `revisions.bump`**；
  - 持久化 `lastSpeed` 复用 `SessionState` 既有 `1s` 合并写盘与 `turn/end` / `agent/disposed` 立即 flush，单会话 JSON 仅增加约 `55 B`（远低于 `state-file-bytes` 64 KB 上限）；
  - **远程隧道流量实测估算**（单次 `/api/ui-evolve/speed` 响应 JSON ~160–180 B + HTTP 头与隧道封装 ≈ 0.5 KB）：
    - 空闲 / 跑长工具任务期（25s 长轮询挂起）：`~20 B/s`（约 `72 KB/h`）；
    - 流式输出期（将 `SPEED_FAST_MS` 从 `250ms` 调优至 `500ms`）：`~1.0 KB/s`（正常开发 20% 活跃占比约 `0.7 MB/h`，比旧版降半）；
    - 后台浏览器标签页（`document.visibilityState === 'hidden'` 暂停拉取）：`0 B/s`。
- **Q4 · 怎么知道它成了**：
  1. **分片不变性**：同一段 200 字中英混合文本按 1 字符/chunk 与 50 字符/chunk 喂入 `estimateTokens`，估算总和差 **< 1e-9**；
  2. **消除前缘坍塌**：模拟 `t=0ms` 到达 10 tok、`t=1800ms` 突发 40 tok，在 `t=1990ms` 与 `t=2510ms`（跨过窗口边界）连续读数，读数变化幅度 **≤ 25%**（旧版暴涨 300%+）；
  3. **抗 SSE 突发与稳态收敛**：模拟平均 50 tok/s 且每 400ms 批量 flush 一次的流式输出，预热 1s 后相邻采样读数跳变 **≤ ±15%**，最终稳定值落在真实速度 **±15%** 内；
  4. **异常单包守卫**：`decodeMs = 20ms`、`outputTokens = 120` 的单帧瞬时回包步被拒绝，不产生 `> 200 tok/s` 假值且不覆写前序可靠 `last`；
  5. **长任务与跨重启常驻 + 后台零流量**：连续 5 步纯 `tool-call` + 60s 工具执行空窗期间胶囊出现 `—` 次数 **= 0**；宿主重启后打开历史会话首次 `/speed` 直接恢复持久化 `lastSpeed`；页面切换至 `hidden` 时在途请求立即 `abort` 且后续请求数 **= 0**。

---

## 1 · 问题与代码根因定位

当前 `ui-evolve` 顶栏速度胶囊在真实高频使用中暴露出两类核心问题：

### 1.1 问题 A：实时速度在 20 ↔ 200 tok/s 剧烈跳变且读数失真

由五个数学与口径缺陷叠加导致：

1. **滑动窗口「前缘坍塌 + 后缘衰减」**（[`packages/ui-evolve/lib/speed.js:274`](../packages/ui-evolve/lib/speed.js#L268-L280)）：
   - 现有分母为 `ms = Math.max(MIN_SPAN_MS, at - oldest)`（`MIN_SPAN_MS = 500`，`WINDOW_MS = 2000`）。
   - **前缘坍塌**：若 `t=0s` 到 1 个小包，`t=1.8s` 经缓冲冲刷到一批 40 tok，在 `t=1.99s` 时分母为 `1990ms`（≈25 tok/s）；仅 20ms 后到 `t=2.01s`，`t=0s` 的 mark 滑出窗口，`oldest` 跳跃至 `1.8s`，分母瞬间坍缩至 `500ms`，读数暴涨 3–4 倍。
   - **后缘衰减**：流短暂停顿但未满 2s 时，`at = now()` 继续推进而无新 token，分母被不断拉长到 `2000ms`，同一批 token 越除越小，形成假暴跌。
2. **逐 chunk `Math.ceil(len / 4)` 切片放大 + 中英文密度失配**（[`packages/ui-evolve/lib/speed.js:79-82`](../packages/ui-evolve/lib/speed.js#L79-L82)）：
   - 每个 SSE delta 单独向上取整：4 个单字符 delta 算成 `4 × Math.ceil(1/4) = 4 tok`，合并成 1 个 4 字符包却只算 `1 tok`，估算量随网络切片粒度波动高达 4 倍。
   - 固定 `/4` 对英文偏准（~0.25 tok/char），但中文 BPE 密度约为 `0.65–1.0 tok/char`，中英混排时系统性低估 2.5–4 倍。
3. **`ratio` 校准被未拆分推理 Token 污染且单次硬覆盖**（[`packages/ui-evolve/lib/index.js:513-515`](../packages/ui-evolve/lib/index.js#L513-L515)、[`speed.js:225-227`](../packages/ui-evolve/lib/speed.js#L225-L227)）：
   - 当供应商/网关未单独填充 `usage.reasoningTokens`（已并入 `outputTokens`）时，`outputTokens / measured` 直接冲顶 `RATIO_CEILING = 4`，并单次硬覆盖 `this.ratios.set(agentId, 4)`，导致整场会话后续实时读数永久虚高 4 倍。
4. **客户端无滤波裸渲染**（[`packages/ui-evolve/lib/client.js:3848`](../packages/ui-evolve/lib/client.js#L3848)）：直接渲染原始瞬时商值，放大 SSE 批量冲刷抖动。
5. **缺少单帧瞬时回包与极短回复守卫**（[`speed.js:217-235`](../packages/ui-evolve/lib/speed.js#L217-L235)）：极短或缓存一次性 flush 的消息容易产生失真的超高 `last` 样本。

### 1.2 问题 B：跑任务 / 长时间无模型交互时胶囊直接显示为空（`—`）

由三个机制断层导致：

1. **工具调用步全部跳过结算**（[`packages/ui-evolve/lib/index.js:505-506`](../packages/ui-evolve/lib/index.js#L505-L506)）：
   - 代码硬编码 `if (content.some(readToolCallBlock)) return`，导致 Coding Agent 跑多步工具任务期间 `speeds.settle()` 永不触发，`entry.last` 始终为 `null`。2s 滑窗 + 4s `SPEED_LINGER_MS` 过期后直接掉回 `—`。
2. **对 `reasoning-delta` 与 `tool-call-delta` 失明**（[`packages/ui-evolve/lib/index.js:483`](../packages/ui-evolve/lib/index.js#L483)）：
   - 模型在 20 秒思考或 15 秒流式输出 `write/str_replace` 大段参数期间处于高速 decode，但胶囊完全读不到活跃流。
3. **纯内存存储跨重启丢失**（[`packages/ui-evolve/lib/speed.js:109`](../packages/ui-evolve/lib/speed.js#L109)）：
   - 重启宿主或切回已完成过的历史会话时，内存 `sessions` 为空，胶囊直接显示 `—`。

---

## 2 · 真实数据与调研基线

### 2.1 仓库基线（2026-12-05 本机实测）

- `npm run gate:fast`：**5217 passed, 0 failed**；
- `scripts/perf-budget.mjs`：`stat-per-reported-row` 1×（61 rows）、`payload-real-session` 18,076 B（上限 32,768 B）、`elapsed-real-session` 4.1 ms（上限 200 ms）、`state-file-bytes` 最大 41,941 B（上限 65,536 B）。

### 2.2 业界与宿主方案横向对照

| 方案来源 | 权威速度口径 | 实时流式估算与平滑 | 推理 / 工具调用处理 | 空闲 / 长任务期策略 |
| :--- | :--- | :--- | :--- | :--- |
| **llama.cpp / Ollama / LM Studio** | 引擎 $\frac{\text{eval\_tokens}}{t_{\text{eval}}}$，扣除 TTFT | 步内累计均速或平滑窗口 | 全量 decode token 统一计入 | 保留最近一条回复最终速度 |
| **DSH 宿主官方**（`dsh-llm` + `dsh-session-stats`） | $\frac{\text{decodeTokens}}{\text{decodeMs}/1000}$，起点 `assistantStreamFirstTokenTime`，终点 `assistant/message` | 无实时估算，仅 step 结算累加 | `isTokenDelta` 统一纳入 `text` + `reasoning` + `tool-call`；分子取 `usage.outputTokens` | 展示**全会话累计均值**（不随任务跑动变空，但第 20 轮被前 19 轮拉平） |
| **Open WebUI / LobeChat / Cherry Studio** | `usage.output_tokens / (t_end - t_first_token)` | 字符启发式 + 短包/除零保护 | 统一计入全量输出（与 Provider 计费口径一致） | 卡片 / 状态栏常驻上次权威速度 |
| **`opencode-tps` / `tokenx` + 遥测工程实践** | 结束后用 Provider `usage` 锚定校准 | CJK/ASCII 分权重浮点估算 + 时间加权 EWMA | 同口径统计输出流，保守比例校准 | 保持最近有效步速度 |

### 2.3 远程隧道出站带宽测算（HTTP/1.1 + 隧道封装 ≈ 0.5 KB/次）

| 状态 | 采样节拍 | 单连接服务端出站速率 | 连续 1 小时流量估算 |
| :--- | :--- | :--- | :--- |
| 空闲 / 长工具任务期 | 25s 长轮询挂起（2.4 次/分） | **~20 B/s** | **~72 KB / h** |
| 流式输出期（旧版 `250ms`） | 4 次/秒 | ~2.0 KB/s | 20% 活跃占比 ≈ 1.4 MB / h |
| 流式输出期（**本方案 `500ms`**） | **2 次/秒** | **~1.0 KB/s** | 20% 活跃占比 ≈ **0.7 MB / h** |
| 浏览器后台标签页（**本方案暂停**） | `visibilityState === 'hidden'` | **0 B/s** | **0 KB / h** |

---

## 3 · 选项与代价

| 方案 | 实时动态感（是否受历史轮次拖累） | 跳变平抑与准确率 | 长任务常驻 | 隧道流量与性能预算 |
| :--- | :--- | :--- | :--- | :--- |
| **选项 A：不做** | 实时但不稳，经常 `20 ↔ 200` 乱跳 | 差（切片/坍塌/ratio 污染） | 差（工具步全程掉回 `—`） | `250ms` 轮询，后台继续挂连接 |
| **选项 B：直接展示宿主 `sessionStats`** | **差**（全会话累计均值，第 20 轮被前 19 轮拖死，丧失实时感） | 仅步后精确，流式期间无实时读数 | 好 | 不需额外估算 |
| **选项 C（本方案）：全量 decode 同口径 + 浮点 CJK 估算 + 固定窗长防坍塌 + EWMA + 单步持久化常驻** | **优**（流式仅看近 2s 窗口，停流仅看最近 1 步，零历史均值污染） | **优**（线性可加 + 固定分母 + 0.6s EWMA + 切模型重置 ratio） | **优**（所有 step 皆可结算 + `lastSpeed` 跨重启落盘，**不回退 `sessionStats`**） | **`500ms` 活跃采样 + `tps` 1 位小数 + 后台标签页暂停** |

---

## 4 · 选择与详实实施设计（开发 Agent 施工蓝图）

选择 **选项 C**。以下为已确认的终稿口径与逐文件实现规范，开发 Agent 严格按本节施工（须同时遵守 `docs/27` §2 十步流程、`docs/28` 与 `docs/35`）。

### 已确认的三项核心口径裁决

1. **绝不回退宿主 `sessionStats` 全会话均值**：胶囊永远只展示「当下 2 秒窗口实时平滑速度（`live`）」或「最近刚完成的单步权威速度（`previous`，来自内存或 `sessions/<id>.json` 持久化的 `lastSpeed`）」，仅全新空会话无任何已结算步时展示 `—`。
2. **动态跟手参数选定**：采用 `WINDOW_MS = 2000`、`MIN_SPAN_MS = 800`、`EWMA_TAU_MS = 600`（半衰期 ~0.42s），在消除 `20 ↔ 200` 尖峰的同时确保 0.5–1.0s 内跟上真实变速。
3. **远程隧道省流优化**：活跃采样间隔 `SPEED_FAST_MS` 调整为 `500ms`；服务端返回 `tps` 保留 1 位小数（避免 18 位浮点长串）；客户端在 `document.visibilityState === 'hidden'` 时暂停调度并 `abort()` 在途请求，切回 `'visible'` 立刻恢复拉取。

---

### 4.1 `packages/ui-evolve/lib/speed.js` 详细设计

#### A. 常量表（全部具名导出供单测验证）

| 常量 | 值 | 用途 |
| :--- | :--- | :--- |
| `WINDOW_MS` | `2000` | 滑动窗口总时长（2s） |
| `MIN_SPAN_MS` | `800` | 窗口及单步结算的最小时间分母（防首包/瞬间 burst 尖峰） |
| `ACTIVE_TIMEOUT_MS` | `2500` | 距最后一次 delta 超过此时间后判为非活跃 |
| `EWMA_TAU_MS` | `600` | 时间加权 EWMA 时间常数（$\alpha = 1 - e^{-\Delta t / \tau}$） |
| `MIN_WARMUP_MS` | `350` | EWMA 初始化最小预热时长 |
| `MIN_WARMUP_TOKENS` | `6` | EWMA 初始化最小预热估算 token 数（时长与数量满足其一即初始化） |
| `MIN_SETTLE_MS` | `200` | 触发单帧瞬时异常守卫的时间下限 |
| `BURST_SETTLE_TOKENS` | `50` | 与 `MIN_SETTLE_MS` 配合：`rawSpanMs < 200 && outputTokens >= 50` 视为整包 cache flush 异常步 |
| `MIN_SETTLE_TOKENS` | `4` | 若已有可靠 `last`，极短回复（`< 4 tok`）不覆写 `last` |
| `MIN_CALIBRATE_TOKENS` | `20` | 更新 `ratio` 所需的最小步估算与实测 token 数 |
| `MIN_CALIBRATE_MS` | `500` | 更新 `ratio` 所需的最小步时长 |
| `RATIO_FLOOR` / `RATIO_CEILING` | `0.4` / `2.5` | 密度校准系数安全夹取区间 |
| `RATIO_EWMA_ALPHA` | `0.3` | 校准系数的慢速 EWMA 更新权重（禁止单步硬覆盖） |

#### B. 线性可加的 CJK / 代码感知估算器 `estimateTokens(text)`

彻底移除逐 chunk `Math.ceil(text.length / 4)`，改用逐字符码线性累加，确保 `estimateTokens(a + b) === estimateTokens(a) + estimateTokens(b)`（浮点误差内）：

```js
/**
 * Estimate tokens linearly without per-chunk rounding amplification.
 * Weights reflect typical BPE densities across CJK, code symbols, and prose.
 *
 * @param {string} text - the delta text.
 * @returns {number} estimated fractional tokens, never negative.
 */
function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let tokens = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
      (code >= 0x3400 && code <= 0x4dbf) || // CJK Ext A
      (code >= 0x3000 && code <= 0x30ff) || // CJK symbols/punct + Kana
      (code >= 0xff00 && code <= 0xffef) || // Fullwidth forms
      (code >= 0xac00 && code <= 0xd7af)    // Hangul syllables
    ) {
      tokens += 0.75
    } else if (code < 0x80) {
      const isWordOrSpace =
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09
      tokens += isWordOrSpace ? 0.25 : 0.40
    } else {
      tokens += 0.50
    }
  }
  return tokens
}
```

#### C. 会话数据结构与核心方法

`SpeedMeter` 除 `sessions`（`Map`）与 `ratios`（`Map<string, number>`）外，增加 `modelKeys`（`Map<string, string>`，记录会话最近一次使用的 `provider/model`，变化时重置 `ratio`）。

每个 `entry` 字段：
- `marks`: `Array<{ at: number, tokens: number }>`
- `stepTokens`: `number`（本步累计估算 token）
- `firstTokenAt`: `number`（本步首个有效 delta 时间，`0` 表示尚未收到）
- `lastDeltaAt`: `number`（本步最近有效 delta 时间）
- `phase`: `'text' | 'reasoning' | 'tool' | null`
- `smoothedTps`: `number | null`
- `smoothedAt`: `number`
- `last`: `{ tokens: number, ms: number, tps: number, at: number } | null`
- `revision`: `number`

方法规范：
1. **`roundTps(tps)`**：`Math.round(Math.max(0, tps) * 10) / 10`（所有对外返回的 `tps` 均保留 1 位小数，节省 JSON 体积）。
2. **`begin(agentId)`**：若存在 `entry`，重置本步活跃字段（`marks = []`, `stepTokens = 0`, `firstTokenAt = 0`, `lastDeltaAt = 0`, `phase = null`, `smoothedTps = null`, `smoothedAt = 0`），**保留 `last` 与 `ratio`**；未知 `agentId` 不分配 entry。
3. **`abandon(agentId)`**：与 `begin` 同等清理本步活跃状态并递增 `revision`（确保长轮询立刻收到停流通知并回落至 `last`，同时不污染 `ratio` 与 `last`）。
4. **`push(agentId, text, phase = 'text', timestamp)`**：
   - `tokens = estimateTokens(text)`；`tokens === 0` 直接返回（不推进时间、不分配空白 mark）。
   - 单调时间戳：`rawAt = Number.isFinite(timestamp) ? timestamp : this.now()`；`at = entry.lastDeltaAt > 0 ? Math.max(rawAt, entry.lastDeltaAt) : rawAt`。
   - 若 `entry.firstTokenAt === 0`，记 `entry.firstTokenAt = at`。
   - `entry.marks.push({ at, tokens })`、`entry.stepTokens += tokens`、`entry.lastDeltaAt = at`、`entry.phase = normalizePhase(phase)`。
   - 按 `cutoff = at - WINDOW_MS` 裁剪过期 `marks`。
   - **固定有效跨度计算无坍塌窗口速率**（严禁再用 `at - oldest.at`！）：
     - `winEst = sum(entry.marks.tokens)`
     - `spanMs = Math.max(MIN_SPAN_MS, Math.min(WINDOW_MS, at - entry.firstTokenAt))`
     - `winTps = (winEst * (this.ratios.get(agentId) ?? 1)) / (spanMs / 1000)`
   - **时间加权 EWMA 平滑更新**（仅在真实 delta 到达时推进，停顿期冻结不假衰减）：
     - 若 `entry.smoothedTps === null`：当 `at - entry.firstTokenAt >= MIN_WARMUP_MS || entry.stepTokens >= MIN_WARMUP_TOKENS` 时，初始化 `entry.smoothedTps = winTps`、`entry.smoothedAt = at`。
     - 否则：
       - `dt = Math.max(0, at - entry.smoothedAt)`
       - `alpha = 1 - Math.exp(-dt / EWMA_TAU_MS)`
       - 短间隔毛刺限幅：若 `dt < 500 && entry.smoothedTps > 0`，将本次输入的 `winTps` 夹取在 `[entry.smoothedTps * 0.4, entry.smoothedTps * 2.5]`（`dt >= 500` 时直接放开，保证长停顿恢复能迅速跟随真实速度）。
       - `entry.smoothedTps = entry.smoothedTps + alpha * (boundedWinTps - entry.smoothedTps)`
       - `entry.smoothedAt = at`
   - `entry.revision += 1`。
5. **`settle(agentId, outputTokens, decodeMsOverride, modelKey)`**：
   - 若传入非空 `modelKey` 且与 `this.modelKeys.get(agentId)` 不同：`this.modelKeys.set(agentId, modelKey)` 并 `this.ratios.delete(agentId)`（切模型后清空旧密度校准）。
   - 允许在「无实时流记录但有明确 `decodeMsOverride`」的情况下，不因为 `sessions` 无活跃流而白白丢弃权威数据，但对从未建表且 `outputTokens` 非法或 `decodeMsOverride` 缺失的无效调用仍须守住不泄漏 Map（对应 `speed.test.mjs` 的不凭空分配测试：无流且无 `decodeMsOverride` 时 `sessions.get(agentId) === undefined` 直接返回）。
   - 取 `measured = entry.stepTokens`，`now = this.now()`，`rawSpanMs = Number.isFinite(decodeMsOverride) && decodeMsOverride >= 0 ? decodeMsOverride : (entry.firstTokenAt > 0 ? Math.max(0, now - entry.firstTokenAt) : Number.NaN)`。
   - **先清理本步活跃态**（同 `begin` 重置流字段），避免失败或被拦截的步一直卡在活跃态。
   - 校验 `outputTokens` 为有限正数且 `Number.isFinite(rawSpanMs)`。
   - **单帧瞬时异常守卫**：若 `rawSpanMs < MIN_SETTLE_MS && outputTokens >= BURST_SETTLE_TOKENS`，跳过本次 `last` 更新与 `ratio` 校准，仅 `entry.revision += 1` 后返回。
   - `span = Math.max(MIN_SPAN_MS, rawSpanMs)`。
   - **极短回复守卫**：若 `outputTokens >= MIN_SETTLE_TOKENS || entry.last === null`，更新 `entry.last = { tokens: Math.round(outputTokens), ms: Math.round(span), tps: roundTps(outputTokens / (span / 1000)), at: now }`。
   - **保守 EWMA 校准 `ratio`**：仅当 `measured >= MIN_CALIBRATE_TOKENS && outputTokens >= MIN_CALIBRATE_TOKENS && rawSpanMs >= MIN_CALIBRATE_MS`：
     - `sample = Math.min(RATIO_CEILING, Math.max(RATIO_FLOOR, outputTokens / measured))`
     - `prev = this.ratios.get(agentId) ?? 1`
     - `this.ratios.set(agentId, prev * (1 - RATIO_EWMA_ALPHA) + sample * RATIO_EWMA_ALPHA)`
   - `entry.revision += 1`。
6. **`hydrateLast(agentId, stored)`**：
   - 仅当 `stored` 含有效正有限 `tokens` 与 `ms` 且当前内存 `entry.last === null` 时，创建或读取 entry 填入 `entry.last = { tokens, ms, tps: roundTps(tokens / (ms / 1000)), at: stored.at ?? 0 }`（注意：不能破坏 `read()` 对未知会话“只读不分配”的契约，只在确实有非空 `stored` 时调用）。
7. **`read(agentId)`**：
   - 无 entry 直接返回 `{ tokens: 0, ms: 0, tps: 0, active: false, phase: null, last: null, revision: 0 }`。
   - `now = this.now()`；`last = this.lastOf(entry)`。
   - 活跃判定：`isActive = entry.firstTokenAt > 0 && entry.lastDeltaAt > 0 && (now - entry.lastDeltaAt) <= ACTIVE_TIMEOUT_MS`。
   - 若 `!isActive`：返回 `{ tokens: 0, ms: 0, tps: 0, active: false, phase: null, last, revision: entry.revision }`。
   - 若 `isActive`：
     - 计算当前实时平滑速率 `liveTps`：若 `entry.smoothedTps !== null` 则取 `entry.smoothedTps`；否则用当前窗口（`winEst * ratio / (Math.max(MIN_SPAN_MS, Math.min(WINDOW_MS, entry.lastDeltaAt - entry.firstTokenAt)) / 1000)`）作为首 350ms 预热输出（注意分母用 `lastDeltaAt` 而非 `now`，**停顿期间冻结不衰减**）。
     - `winTokens` 取窗口内缩放后 `Math.round(winEst * ratio)`，`winMs` 取 `Math.round(Math.max(MIN_SPAN_MS, Math.min(WINDOW_MS, entry.lastDeltaAt - entry.firstTokenAt)))`。
     - 返回 `{ tokens: winTokens, ms: winMs, tps: roundTps(liveTps), active: true, phase: entry.phase, last, revision: entry.revision }`。
8. **`forget(agentId)`**：同时清理 `this.sessions`、`this.ratios`、`this.modelKeys`。

---

### 4.2 `packages/ui-evolve/lib/index.js` 详细设计

1. **`agent/assistant-stream` 监听器**（[`index.js:464-485`](../packages/ui-evolve/lib/index.js#L464-L485)）：
   - `frame?.type === 'start'` → `speeds.begin(agentId)`
   - `frame?.type === 'end'` → 若 `frame?.outcome?.kind === 'abandoned'`，调 `speeds.abandon(agentId)`
   - `frame?.type === 'chunk'`：
     - `chunk?.type === 'text-delta'` → `speeds.push(agentId, chunk.text, 'text', frame.time)`
     - `chunk?.type === 'reasoning-delta'` → `speeds.push(agentId, chunk.text, 'reasoning', frame.time)`
     - `chunk?.type === 'tool-call-delta'` → 拼接 `const piece = `${typeof chunk.name === 'string' ? chunk.name : ''}${typeof chunk.argumentsDelta === 'string' ? chunk.argumentsDelta : ''}` `，非空则 `speeds.push(agentId, piece, 'tool', frame.time)`
2. **`session/event` (`assistant/message`) 监听器**（[`index.js:487-516`](../packages/ui-evolve/lib/index.js#L487-L516)）：
   - **删除** `readToolCallBlock` 跳过判断；
   - **删除**从 `outputTokens` 扣除 `reasoningTokens` 的逻辑，直接取 `usage.outputTokens`（与三类流式 delta 完全同口径）；
   - 从 `event?.data?.message?.source` 读取 `provider` 与 `model`，拼成 `modelKey`（如 `${provider}/${model}`，均空则传 `''`）；
   - 计算兜底 `decodeMsOverride`：若实时流未记录 `firstTokenAt`（可先从 `speeds.sessions.get(agentId)?.firstTokenAt` 判断），或优先检查 `event?.time` 与 `extractFirstTokenTime(event?.data?.stream)`（辅助函数：若 `stream` 为非空数组，取首个有效 delta/run 的 `time` 或 `time0`，计算 `Math.max(0, event.time - firstTime)`；注意若实时流已记录 `firstTokenAt`，实时 `now - firstTokenAt` 与 `event.time - firstTime` 优先取宿主事件自洽时间差）；
   - 调用 `const settled = speeds.settle(agentId, output, decodeMsOverride, modelKey)`（可让 `settle` 返回本次结算出的 `last` 对象或 `null`）；若返回有效 `settled`，调用 `sessionState.rememberSpeed(agentId, settled)` 纳入既有 1s 合并写盘（**不触发 `revisions.bump`**，因为面板 `/panel` 载荷不包含速度）。
3. **`speedOf(agentId)` 读路径回填**（[`index.js:1204-1206`](../packages/ui-evolve/lib/index.js#L1204-L1206)）：
   - 先读 `const current = speeds.read(agentId)`；
   - 若 `current.last === null` 且尚未为该 `agentId` 尝试过从磁盘恢复（可用一个轻量的 `hydratedSpeed = new Set()` 守卫并在 `agent/disposed` 时清理，确保每会话最多查一次存储、不反复读盘）：
     - 调用 `sessionState.readSpeed(agentId)`（若内存中已有则 O(1) 返回；若刚重启宿主未在内存，复用 `sessionState` 已有的一次性 `load` 机制读取已存文档中的 `lastSpeed`，不单独造第二套文件读取器）；
     - 若读到有效 `lastSpeed`，调用 `speeds.hydrateLast(agentId, lastSpeed)` 并重新返回 `speeds.read(agentId)`；
   - **严格不回退 `sessionStats`**。

---

### 4.3 `packages/ui-evolve/lib/session-state.js` 详细设计

1. **存储字段**：在现有 `STATE_VERSION = 4` 文档内新增可选顶级字段 `lastSpeed`：
   - 结构：`{ tokens: number, ms: number, at: number } | null`（默认 `null`）。
   - 保持 `STATE_VERSION = 4` 不变（v4 本身兼容缺省可选字段，读旧 v3/v4 文件缺失 `lastSpeed` 时视为 `null`；写盘单文件仅增 ~55 B）。
2. **校验与归一化辅助函数 `normalizeSpeedSample(raw)`**：
   - 要求为 plain object，且 `tokens`、`ms` 为有限正数、`at` 为有限非负数；合法返回 `{ tokens: Math.round(tokens), ms: Math.round(ms), at }`，否则返回 `null`。
3. **方法与合并策略**：
   - `rememberSpeed(agentId, sample)`：归一化后写入当前会话内存 state，若变化则走既有 `scheduleWrite(agentId)`（1s 合并写盘；`turn/end` 与 `agent/disposed` 自动 flush）。
   - `readSpeed(agentId)`：返回内存中已加载会话的 `lastSpeed ?? null`（或触发与 `readPanel` 一致的受控一次性 load；注意遵守 `docs/27` §4 第 9 条：**损坏或未知版本文件保持只读不覆盖**）。
   - `merge()`（进程重启后事件先于首次读发生）：比较内存与磁盘 `lastSpeed` 的 `at` 时间戳，较新者胜出。

---

### 4.4 `packages/ui-evolve/lib/client.js` 详细设计

1. **节拍常量调整**：
   - `SPEED_FAST_MS = 500`（原 `250`，流式采样频率减半以大幅降低远程隧道出站并发与请求量）；
   - `SPEED_LINGER_MS = 2000`（原 `4000`，仅用于段落间极短停顿过渡；一旦权威 `last` 到达即刻接管）；
   - 保持 `SPEED_SLOW_MS = 2000`、`SPEED_WAIT_MS = 25000`、`SPEED_IDLE_MS = 10000` 不变。
2. **权威 `last` 即时接管 `heldFresh`**：
   - 在计算显示状态时，增加判断：
     `const settledAfterHeld = last !== null && typeof last.at === 'number' && last.at >= held.current.at`
     `const heldFresh = held.current.at !== 0 && now - held.current.at < SPEED_LINGER_MS && settledAfterHeld === false`
   - 效果：回复结束并触发 `settle()` 后，胶囊立即平滑切换到精确的 `last.tps`（`.dsse-speed-previous`），不再继续闪烁蓝色脉冲 2–4 秒。
3. **后台标签页暂停轮询（远程隧道省流）**：
   - 在 `SpeedBadge` 的 `useEffect` 内，若 `typeof document !== 'undefined' && typeof document.addEventListener === 'function'`：
     - 监听 `visibilitychange`：当 `document.visibilityState === 'hidden'` 时，清理 `timer`/`repaint`，执行 `pending?.abort()` 并暂停后续 `schedule`；
     - 当切回 `'visible'` 时，立即执行一次 `ask()`（若 `pending === null`）拉取最新状态与新 `revision`。
     - 组件卸载 / 切换 `sessionId` 时务必 `removeEventListener('visibilitychange', onVisibility)`。
     - 注意初始化阶段：若挂载时 `document.visibilityState === 'hidden'`，可先跳过或等可见再发首次请求（需同步检查 `test/client.test.mjs` 中的虚拟 DOM 桩默认 `visibilityState` 是否为 `undefined`：仅当明确 `=== 'hidden'` 时才视为隐藏，避免误伤无 `visibilityState` 字段的测试环境！）。
4. **分阶段无障碍文案与 Tooltip（正文极简不变，确保 `220px` 窄档不溢出）**：
   - 正文依然仅渲染 `数字 + tok/s` 或 `—`；
   - `title` / `aria-label`：
     - `live` 时按 `reading?.phase` 区分：
       - `'reasoning'` → `title: '最近窗口平滑速度（思考中）'` / `aria-label: '思考输出速度 ${v} tok/s'`
       - `'tool'` → `title: '最近窗口平滑速度（生成工具调用）'` / `aria-label: '工具调用生成速度 ${v} tok/s'`
       - 其他 → `title: '最近两秒平滑输出速度'` / `aria-label: '输出速度 ${v} tok/s'`
     - `previous` 时：
       - `title: '最近一次模型生成 ${v} tok/s（${last.tokens} tok / ${(last.ms / 1000).toFixed(1)}s）'`
       - `aria-label: '最近一次生成速度 ${v} tok/s'`
     - `idle` 时：`title: '当前没有输出'` / `aria-label: '输出速度：当前没有输出'`。
5. **UI 规范守卫（`docs/35`）**：不修改 `.dsse-top-row` 布局顺序、不修改 `gutter.js` 内联几何块、不引入无回退 `--dsw-*` token、保留 `aria-live="off"` 与 `prefers-reduced-motion` 规则。

---

### 4.5 测试、变异锚点与文档同步清单

| 类别 | 文件 | 具体任务 |
| :--- | :--- | :--- |
| **单测补齐** | `test/speed.test.mjs` | 覆盖：线性 `estimateTokens` 分片不变性 & 中英符号权重；`at - firstTokenAt` 防前缘坍塌；停顿期冻结不假衰减；时间加权 EWMA 抗 400ms burst 跳变；`abandon()` 保留 `last`；单帧 `<200ms && >=50tok` 异常守卫；`<4tok` 极短回复守卫；切 `modelKey` 重置 `ratio`；`RATIO_FLOOR=0.4 / RATIO_CEILING=2.5` 保守 EWMA 校准；`hydrateLast` 行为 |
| **接线测试** | `test/index.test.mjs` | 覆盖：`reasoning-delta` 与 `tool-call-delta` 驱动实时活跃速度；含 `tool-call` 块的 `assistant/message` 正常结算 `last` 且不扣减 `reasoningTokens`；模型切换重置校准；`speedOf` 从 `SessionState` 恢复持久化 `lastSpeed` 且**不回退 `sessionStats`** |
| **持久化测试** | `test/persistence.test.mjs` | 覆盖：`lastSpeed` 读写、非法值过滤、跨重启恢复、并发 merge 取较新 `at`、旧 v3/v4 无 `lastSpeed` 兼容 |
| **客户端测试** | `test/client.test.mjs` | 覆盖：`SPEED_FAST_MS = 500`、权威 `last` 到达立即接管 `heldFresh`、分阶段 `phase` 提示文案、`last` 详情 tooltip、`visibilitychange` 隐藏暂停/可见恢复、`hidden` 守卫兼容无 `visibilityState` 桩 |
| **变异套件同步** | `scripts/mutate-speed.mjs`、`scripts/mutate-persistence.mjs`、`test/mutations.test.mjs` | 移除/替换 `mutate-speed.mjs` 中已废弃旧口径锚点（原 `exclusion of reasoning / tool-call`、`Math.ceil`、`SPEED_FAST_MS = 250`），补充新口径核心防退化锚点（线性累加、固定分母防坍塌、EWMA 平滑、单帧 burst 守卫、tool-call 结算、切模型重置、`lastSpeed` 持久化与 `visibilitychange` 后台暂停），**精确更新 `test/mutations.test.mjs` 的 `expected` 计数**（`anchors.length === expected`） |
| **文档与台账** | `packages/ui-evolve/README.md`、`docs/handover/entries/`、`docs/00-文档索引.md` | 更新 `packages/ui-evolve/README.md` 中关于速度胶囊的一节；在 `docs/handover/entries/` 新增 `D-20261205-speed-v2`、状态分片与审查分片后运行 `npm run handover:build`；实施完成后同步本方案顶部状态 |

---

## 5 · 验收判据（Q4）与交付门禁

开发 Agent 完工前必须逐项通过以下门禁（顺序不可跳，见 [`docs/27-开发与集成手册.md`](./27-开发与集成手册.md) §2）：

1. **全量快速门禁**：`npm run gate:fast` 全部通过（全量单测 + `docs.test.mjs` + `tokens.test.mjs` + `registration.test.mjs` + `gutter-drift.test.mjs` + `scripts/perf-budget.mjs`）。
2. **受影响变异套件清零**：
   ```bash
   npm run gate:mutate -- --changed
   ```
   至少覆盖并清零 `scripts/mutate-speed.mjs` 与 `scripts/mutate-persistence.mjs`（**0 survived / 0 not applied / 0 crashed**）。
3. **性能自检**（命中 `docs/27` §5 第 1、2、4 项）：`node scripts/perf-budget.mjs` 退出码必须为 **0**，且 `state-file-bytes`、`elapsed-real-session` 无明显劣化。
4. **独立代码审查（硬约束）**：遵循 `bounded-diff-code-review` + [`docs/31-代码审查提示词模板.md`](./31-代码审查提示词模板.md)，派发**一次性独立审查子代理**（严禁复用、严禁降级自审），P0/P1/P2 收敛为 **0**（P3 只记不修，复核只喂 delta），结论落入 `docs/handover/entries/`。
5. **真机重启验收**：
   - 重启 `DeepSeek Harness.exe`（清主进程 ESM 与客户端 bundle 缓存）；
   - 执行 `npm run verify:live` 及 `npm run verify:live -- --session <id>` 确认存活；
   - 在真实对话中跑一轮含「中文输出 + 深度思考 + 多步工具调用（含超过 30s 的命令执行）」的任务，验证：
     1. 流式期间速度平滑连续动态变化，无 `20 ↔ 200` 骤跳；
     2. 工具长时间执行期间胶囊稳定保留最近一步真实速度（不显示 `—`）；
     3. 切走再切回或重启宿主后，已有历史步的会话直接展示最近一步速度；
     4. 打开浏览器 DevTools Network 确认切到后台标签页时 `/speed` 暂停无新请求，切回前台立即恢复。

---

## 6 · 明确不做

- 不引入外部 BPE tokenizer（如 `tiktoken` 或 WASM 分词包），避免包体膨胀与同步阻塞；
- 不回退、不混入宿主 `sessionStats` 全会话累计均值；
- 不合并 `/speed` 与 `/panel`，不把速度载荷塞入 SSE 帧；
- 不改动 `.dsse-top-row` 四元素顺序、`lib/gutter.js` 几何宽度常量或宿主 `@deepseek-ai/*` 官方代码。
