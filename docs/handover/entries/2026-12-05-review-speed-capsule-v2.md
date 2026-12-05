---
id: R-20261205-speed-capsule-v2
date: 2026-12-05
type: review
status: closed
title: 速度胶囊计量与常驻重构独立审查：8 单元首轮 2 P1 + 14 P2 + 11 P3，全修后增量复核收敛
packages: [ui-evolve, test, scripts]
baseline: gate:fast 5396 passed / 0 failed；mutate-speed 74/74、mutate-persistence 84/84
---

# 2026-12-05 · 速度胶囊重构的独立代码审查

方案 [`docs/36`](../../36-ui-evolve-速度胶囊计量与常驻重构方案.md)，口径 [`D-20261205-speed-v2`](./2026-12-05-decision-speed-v2.md)，状态 [`S-20261205-speed-capsule-v2`](./2026-12-05-status-speed-capsule-v2.md)。

## 派发方式

按 `docs/27` §2 第 6 步与 `bounded-diff-code-review`：`git diff --stat` 实测 **2,798 插入 / 1,071 删除 / 12 文件**（> 600 行）→ 每单元一个**一次性**子代理、并行。8 个单元按关注点切（估算与滑窗 / 结算与恢复 / index 接线 / session-state 持久化 / client 徽标 / speed 测试与变异 / index+client 测试 / persistence 测试与变异）。每个提示词由三段拼成：技能内嵌的 Codex rubric 原文（`~/.dsh/skills/bounded-diff-code-review/SKILL.md` 四反引号块，sha256 `ec60e7f3…190f219f`，审查者逐字读取使用）、`docs/31` 第 2 节短任务原文、本仓库三个追加项（单元契约、已知故意设计、一行式输出契约）。

首轮 8 个单元中 7 个在第一批次中途失败（无结论），**未降级自审**，按硬红线重新派发全新一次性子代理后全部返回结论。

## 首轮发现与处置

### P1 × 2（已修）

| # | 位置 | 问题 | 修法 |
| --- | --- | --- | --- |
| 1 | `client.js` `settledAfterHeld` | 拿服务端 `last.at` 与客户端响应后取的 `held.current.at` 比较；远程隧道下两者差一个往返，权威 `last` 不一定接管 `heldFresh`（也可能反向误接管） | 改为按 **revision** 判定：`held.current.revision` 记录捕获 live 读数时的 `next.revision`，`reading.revision > held.current.revision && last !== null` 才算 settle 已到；held 重置时一并清空 |
| 2 | `session-state.js` `dropIfOrphan` | 第三个「值得写文件」的读者没带 `lastSpeed`，只含速度的会话文件会被另一进程当孤儿删掉 | 传入 `lastSpeed: stored.lastSpeed`（第四个读者） |

### P2 × 14（已修）

| # | 位置 | 问题 | 修法 |
| --- | --- | --- | --- |
| 1 | `speed.js` settle | 计数不可用时已 `resetStep()` 却不递增 revision，长轮询不醒（burst 拒绝路径却会 bump） | 记录 `wasStreaming`，两条早退路径在 `wasStreaming` 时 `revision += 1` |
| 2 | `speed.js` 平滑首样本 | 冷步单帧整段回复读成 2,500 tok/s 并冻结 2.5s（settle 侧有守卫，live 侧没有） | 新增 `windowOf()` 共享窗口计算 + live 侧单帧守卫（`marks === 1 && anchor - firstTokenAt < MIN_SETTLE_MS` → 封顶 `BURST_LIVE_TPS = 62.5`） |
| 3 | `test/speed.test.mjs` | 坍塌断言没有真正跨窗口边界（变异后仍绿） | 加第三帧（`t=3100`）断言 `tps <= 38` 且 `ms === WINDOW_MS` |
| 4 | `test/speed.test.mjs` | 边界夹具的 mark 在边界外 500ms，`<`/`<=` 都成立 | 第二次 push 改为 `at(3_000)`，cutoff 恰为 1000 |
| 5 | `test/speed.test.mjs` | 五处「保留上次读数」断言在前提失效时两侧同为 `null`，恒真 | 每块补前提断言（首次 settle 必须产出读数） |
| 6 | `test/persistence.test.mjs` | 七条无效样本的路由断言恒真（`hydrateLast` 二次校验挡住） | 补同形状合法样本的正向对照 |
| 7 | `test/persistence.test.mjs` | 旧文件「读作无读数」恒真（load 未落地） | 轮询等 load 落地 + 补带 `lastSpeed` 的旧文件正向对照 |
| 8 | `test/client.test.mjs` | `twoSeconds()` 计数无法归属重绘与下一次请求 | 加请求计数断言（触发最新的那个必须产生一次新 `/speed`） |
| 9 | `test/client.test.mjs` | repaint 堆叠循环靠插入顺序猜，且无请求计数 | 每轮断言请求数 +1 |
| 10 | `test/client.test.mjs` | 无 `visibilityState` 块的 `length >= 1` 是空断言 | 改为与触发前计数比较 |
| 11 | `test/index.test.mjs` | 两行断言逐字相同 | 拆成独立消息（`outputTokens: 400 / reasoningTokens: 390`）断言不扣减 |
| 12 | `test/index.test.mjs` | `during` 只是复述上一读数 | 驱动 start + `tool-call-delta` + end(abandoned) 后再读 |
| 13 | `test/index.test.mjs` | 「restores at once」无法区分同步与异步作答 | 断言未读会话的**第一次**读数必须 `last === null` |
| 14 | `scripts/mutate-speed.mjs` | 四个锚点因源码改写失配（NOT APPLIED） | 重指向 `windowOf` 与新的 revision 表达式；新增「分母退回最老 mark」「单帧未封顶」「夹取无上界」三个锚点 |

### 一条 P2 改为记录（附推导）

`test/speed.test.mjs` 的「夹取下界 0.4x 无覆盖」：实测去掉下界全套仍绿。推导后确认**该下界在当前设计下不可达**——夹取只在 `dt < 500` 时生效，而窗口速率要跌到平滑值的 0.4 倍以下必须等旧 mark 老化出窗（2 秒），那时的 `dt` 必然 ≥ 500。已把该锚点移入 `mutate-speed.mjs` 的 `known`（附推导），并删掉那条会误导的测试。

### P3 × 11（只记不修）

1. `speed.js`：`modelKeys` 在拒绝检查之前写入，被拒绝的 settle 仍留下记录（仅 map 增长与一处不对称）。
2. `session-state.js`：`lastSpeed` 计入事实后，只含速度的记录获得覆盖 foreign 文件的权限——与其它事实（技能、工具、路径）遵循同一条 last-write-wins 规则，属既有行为而非本字段引入的新类别。
3. `session-state.js`：`rememberSpeed` 只与内存比，跨进程方向上可能覆盖盘上更新的样本。
4. `session-state.js`：`normalizeSpeedSample` 先校验后取整，外来文件的 `ms: 0.4` 会被归一化成 0（`hydrateLast` 会二次拒掉，结果是丢一条读数）。
5. `test/persistence.test.mjs`：merge-disk 段等了写盘却没断言写盘真的发生。
6. `test/persistence.test.mjs`：`updated === undefined` 断言的是「一个写都没有」，比契约严格。
7. `test/persistence.test.mjs`：`state === 4` 硬编码（种子已用 `VERSION`）。
8. `index.js`：`extractFirstTokenTime` 取「第一条带时间戳的记录」，真实流首条可能是 `block-start`，会把该间隔算进解码时长。
9. `test/index.test.mjs`：`stream` 夹具全是 `[{ time }]`，`time0` 分支（打包 run）从未被执行。
10. `test/client.test.mjs`：一条断言的标签仍写「a quarter second」而过滤器已是 500ms；`readSpeed(host = speedHost)` 形参从未被传入且遮蔽外层 `host`。
11. `scripts/mutate-speed.mjs`：边界锚点的 `why` 描述与套件实际观察到的失败不完全对应；`test/speed.test.mjs` 里 `whole >= 0` 恒真、期望值取自导出常量。

## 增量复核（delta round）

按技能的停止规则：P0/P1 与局部显然的 P2 同批修完后**只跑一轮复核，且只喂 delta**（上一轮发现清单 + 修复说明 + 取 diff 的命令），由一个全新一次性子代理执行。结论见本条目「复核结论」一节。

## 复核结论

一个全新一次性子代理（`rev3-delta`）只喂 delta 复核，结论：**16 条修复中 15 条确实消除了触发条件且未引入新缺陷**；本轮未发现新引入的 P0/P1，计数 P0 0 / P1 0 / P2 1 / P3 0。

唯一未修好的是首轮第 12 条（无 `visibilityState` 块的请求计数断言）：我把 `length >= 1` 改成 `>= before` 仍是恒真式，`calls` 只增不减。已改为 `asked() === before`（缺状态时触发 `visibilitychange` 不得多发一次请求），`node test/client.test.mjs` → 1265 passed / 0 failed。

按技能的停止规则（复核只跑一轮、只喂 delta），这一处一行式断言收紧不再开启第三轮；它由套件实跑验证。

**收敛状态：P0 0 / P1 0 / P2 0**（P3 共 11 条只记不修，见上）。生产代码路径在 delta 轮未见缺陷。

> 附带说明（delta 轮提出、**非本轮发现**）：`dropIfOrphan` 仍未向 `keepsDocument` 传 `offer` / `interrupted`，这两项在 HEAD 已存在于 `keepsDocument`，属既有缺口，不在本次改动范围。
