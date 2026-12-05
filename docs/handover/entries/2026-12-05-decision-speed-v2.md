---
id: D-20261205-speed-v2
date: 2026-12-05
type: decision
status: applied
title: 速度胶囊改用全量 decode 同口径 + 线性估算 + 固定分母 + EWMA，并持久化单步权威速度
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 5376 passed / 0 failed；mutate-speed 71/71、mutate-persistence 84/84
---

# 2026-12-05 · 速度胶囊计量与常驻口径（取代 D-82 的旧口径）

方案见 [`docs/36`](../../36-ui-evolve-速度胶囊计量与常驻重构方案.md)。本条只记**口径**与**实施中与方案原文不同的地方**。

## 三条裁决（用户已确认）

1. **绝不回退宿主 `sessionStats` 全会话均值**。胶囊只表达「当下 2 秒窗口的平滑速度」或「最近刚完成的单步权威速度」；只有全新空会话、没有任何已结算步时才显示 `—`。
2. **动态跟手参数**：`WINDOW_MS = 2000`、`MIN_SPAN_MS = 800`、`EWMA_TAU_MS = 600`。
3. **远程隧道省流**：活跃采样 `SPEED_FAST_MS = 500`（原 250）、服务端 `tps` 保留 1 位小数、`document.visibilityState === 'hidden'` 时暂停调度并 `abort()` 在途请求。

## 口径变更（相对 D-82）

| 项 | 旧（D-82） | 新（本条） |
| --- | --- | --- |
| 计入的 delta | 仅 `text-delta` | `text-delta` + `reasoning-delta` + `tool-call-delta`（与宿主 `isTokenDelta` 同口径） |
| 结算 | 含 `tool-call` 块的消息整条跳过；`outputTokens` 扣 `reasoningTokens` | **所有 step 都结算**，直接取 `usage.outputTokens` |
| 估算 | 逐 chunk `Math.ceil(len / 4)` | 逐字符线性累加（CJK 0.75 / ASCII 词与空白 0.25 / 标点 0.40 / 其他 0.50），分片不变 |
| 分母 | `at - oldest`（前缘坍塌） | `max(MIN_SPAN_MS, min(WINDOW_MS, at - firstTokenAt))`，停顿期冻结 |
| 平滑 | 无（客户端裸渲染） | 时间加权 EWMA，仅在真实 delta 到达时推进；短间隔输入夹取在 `[0.4x, 2.5x]` |
| 密度校准 | 单次硬覆盖，区间 0.25..4 | 慢速 EWMA（α=0.3），区间 0.4..2.5，仅从 ≥20 tok 且 ≥500ms 的步学习，切 `provider/model` 即清空 |
| 守卫 | 无 | 单帧 `<200ms && ≥50tok` 整包 flush 拒绝结算；`<4tok` 极短回复不覆写已有 `last` |
| 常驻 | 纯内存，跨重启丢失 | `lastSpeed` 落 `sessions/<id>.json`（`STATE_VERSION` 仍为 4），`/speed` 读路径回填 |

## 与方案原文的四处偏差（实施中实测得出）

1. **窗口边界用严格 `>`**（`prune` 用 `<=`）。方案未规定边界归属；实测 400ms 批式 flush 下 `>=` 会把边界那批算进 2 秒窗口，稳态读数 60 tok/s（真值 50，+20%），与方案 Q4 第 3 条「±15%」冲突。改严格后稳态落在 50。
2. **磁盘回填的 load 触发放在 `speedOf`，`readSpeed` 保持纯内存无副作用**。方案写「`readSpeed` 复用既有一次性 load」；但 `/speed` 路由的 `deps.speedOf` 是**同步**依赖（`api.js` 不在本次改动范围），回填必须由调用方拿到 `load` 的 promise 才能在落地后 `hydrateLast` 并 `bump revision` 唤醒长轮询。两处都触发会让变异测试判 `readSpeed` 那一处不可达（实测 SURVIVED），故收敛到调用方。
3. **`rememberSpeed` 也遵守「较新 `at` 胜出」**，而不仅是 `readInto` 的 merge。方案只写了 merge；实测写侧不守会把磁盘上更新的样本覆盖掉（时钟回拨/跨进程场景）。
4. **客户端两处防御**：`schedule()` 与 `ask()` 都会清掉已武装的旧 ask 定时器；隐藏期间不武装 repaint。前者修的是「两个答案先后落地各留一个定时器、清理只能清最后一个」的真实泄漏（测试先红后绿），后者让「后台零定时器」成立。

## 明确不做

- 不引入外部 BPE tokenizer；不合并 `/speed` 与 `/panel`；不把速度塞进 SSE 帧；不改 `.dsse-top-row` 顺序与 `gutter.js` 几何；不改宿主官方包。
