---
id: S-20261205-speed-capsule-v2
date: 2026-12-05
type: status
status: pending_live_verify
title: ui-evolve 速度胶囊计量与常驻重构落地（代码、测试、变异闭环，待重启宿主真机验收）
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 5376 passed / 0 failed（perf-budget elapsed 3.8 ms / state-file-bytes 41,941 B）；mutate-speed 71/71、mutate-persistence 84/84
pending_verify: 宿主已于 2026-12-06 00:27:55 重启（监听 19387 的 PID 39688），服务端与客户端新代码均已实证加载；剩四项**目视**验收需在真实对话里看：流式平滑、30s+ 工具执行期不出现 —、切回/重启后直接显示最近一步速度、后台标签页 Network 无 /speed 请求
---

# 2026-12-05 · 速度胶囊计量与常驻重构

方案 [`docs/36`](../../36-ui-evolve-速度胶囊计量与常驻重构方案.md)，口径决策 [`D-20261205-speed-v2`](./2026-12-05-decision-speed-v2.md)。

## 改了什么

1. **`packages/ui-evolve/lib/speed.js`（重写）**：线性可加的 CJK/代码感知 `estimateTokens`；固定分母滑窗（`firstTokenAt` 锚定 + `WINDOW_MS` 封顶，边界严格 `>`）；时间加权 EWMA（τ=600ms，短间隔输入夹取 `[0.4x, 2.5x]`，停顿期冻结）；`phase`（`text`/`reasoning`/`tool`）；`settle()` 的单帧 burst 守卫与极短回复守卫、保守密度校准（0.4..2.5、α=0.3、≥20 tok 且 ≥500ms）、切模型清空；`abandon()`；`hydrateLast()`；`read()` 不分配、`settle()` 无流且无 `decodeMsOverride` 时不分配。
2. **`packages/ui-evolve/lib/index.js`**：三类 delta 全量喂表；`end` 帧 `outcome.kind === 'abandoned'` → `abandon()`；`assistant/message` 不再跳过含 `tool-call` 的消息、不再扣 `reasoningTokens`，直接用 `usage.outputTokens`；从 `message.source` 取 `provider/model` 拼 `modelKey`；优先用宿主事件自洽时间差（`event.time - extractFirstTokenTime(stream)`）作 `decodeMsOverride`；结算结果写入 `sessionState.rememberSpeed()`（**不 bump 面板 revision**）；`speedOf()` 在内存无 `last` 时按会话一次性回填 `lastSpeed`（同步命中内存，否则触发既有一次性 `load`，落地后 `hydrateLast` + revision 唤醒长轮询），**绝不回退 `sessionStats`**；`agent/disposed` 清理回填守卫。
3. **`packages/ui-evolve/lib/session-state.js`**：新增可选顶级字段 `lastSpeed`（`{ tokens, ms, at } | null`，`STATE_VERSION` 仍为 4）；`normalizeSpeedSample()` 严格校验并导出；`rememberSpeed()` / `readSpeed()`；`readInto` merge 按 `at` 取较新；`keepsDocument`/`hasFacts` 把 `lastSpeed` 计入「值得写文件」。
4. **`packages/ui-evolve/lib/client.js`**：`SPEED_FAST_MS = 500`、`SPEED_LINGER_MS = 2000`；权威 `last`（`last.at >= held.at`）立即接管 `heldFresh`；分阶段 `title`/`aria-label`（思考中 / 生成工具调用 / 上一轮带 tok 与秒数）；`visibilitychange` 隐藏时清定时器 + `abort()` 在途请求、可见时立刻 `ask()`；`schedule()`/`ask()` 清旧定时器；隐藏期间不武装 repaint。

## 测试与变异

- `test/speed.test.mjs` 重写（159 断言）：分片不变性 `< 1e-9`、防前缘坍塌（跨窗口边界读数变化 ≤ 25%）、停顿冻结、400ms 批式 burst 相邻跳变 ≤ 15% 且稳态落在真值 ±15%、单帧守卫、极短回复守卫、切模型重置、密度夹取与慢速校准、`hydrateLast`、不凭空分配。
- `test/index.test.mjs`（319）：三类 delta 驱动实时活跃、`tool-call` 消息正常结算且不扣 `reasoningTokens`、切模型重置、宿主时间差优先、`speedOf` 从 `SessionState` 恢复（内存命中与延迟落地两条路径）、不回退 `sessionStats`；该块改用独立临时 `DSH_HOME` + 独立宿主，避免污染真实状态目录。
- `test/persistence.test.mjs`（126）：`lastSpeed` 读写、字段层严格校验、跨重启恢复、并发 merge 两个方向、只有速度是事实时仍写文件、旧 v3/v4 无该字段兼容。
- `test/client.test.mjs`（1260）：`500ms`/`2000ms` 节拍、权威 `last` 立即接管、分阶段文案、`last` 详情 tooltip、`visibilitychange` 隐藏暂停/可见恢复、无 `visibilityState` 桩不被误判为隐藏、后台零定时器。
- `scripts/mutate-speed.mjs` 重写为新口径 **71 锚点**（71 killed / 0 survived / 0 not applied / 0 crashed）；`scripts/mutate-persistence.mjs` 追加 10 个 `lastSpeed` 锚点共 **84**（84 killed / 0 survived / 0 not applied / 0 crashed）；`test/mutations.test.mjs` 的 `expected` 同步为 71 / 84。

## 未闭环

- **真机重启验收**（`docs/27` §2 第 10 步）——**已完成的部分**（2026-12-06 00:28 起）：
  - 宿主已重启；监听 `127.0.0.1:19387` 的进程为 PID 39688，启动时间 `00:27:55`，晚于四个源文件的最后修改（`speed.js` 00:05:20 / `session-state.js` 00:07:36 / `index.js` 00:07:38 / `client.js` 00:07:14），因此加载的是新代码。
  - **服务端实证**：本会话的状态文件 `~/.dsh/plugin-data/skill-evolve/sessions/session-f41221c7-….json` 已带 `lastSpeed: { tokens: 149, ms: 1583, at: 1796488287202 }` —— 只有新的 `rememberSpeed` 会写这个字段。
  - **客户端实证**：经 `POST /api/pair/issue` 配对后取到宿主下发的插件 bundle（`…@revxz/dsh-ui-evolve/client.js…`，13,414,821 B），实测含 `SPEED_FAST_MS = 500`、`SPEED_LINGER_MS = 2000`、`visibilityState === 'hidden'`、`reading.revision > held.current.revision`、`最近一次生成速度`、`思考输出速度`，且**不再含** `SPEED_FAST_MS = 250`。
  - `npm run verify:live` 与插件路由直连仍回 `401 error.auth.required`（Remote Web UI 鉴权：插件路由要求「宿主担保」，远程浏览器与本地签名 cookie 都给不了），所以路由级探活改用上面两条实证替代。
- **仍需目视确认的四项**：在真实对话里看流式是否平滑（无 20↔200 骤跳）、30s+ 工具执行期是否保持最近一步速度、切回/重启后是否直接显示最近一步速度、切到后台标签页时 Network 面板是否无 `/speed` 请求。
