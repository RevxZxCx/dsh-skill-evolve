---
id: R-20261202-suggest-route
date: 2026-12-02
type: review
status: closed
title: 建议路由兜底的独立审查：无 P0/P1/P2，6 条 P3 只记不修
packages: [ui-evolve, test, scripts]
baseline: 5183 passed / 0 failed（逐套件直跑；`test/runner.test.mjs` 因沙箱 `EPERM` 无法执行）
---

# 2026-12-02 · 建议路由兜底修复的独立审查

一次性子代理（`reviewer-1`），按 `docs/31-代码审查提示词模板.md` 复核 diff（6 文件，+172 / −30）。
结论：**patch is correct**，无 P0/P1/P2。

## 已核实为非问题

- `deps.modelCatalog` 异步化不破坏调用方：唯一调用点 `api.js:1030` 位于 `api.js:979` 起的大 try 内，
  其 catch 把任何拒绝变成 `200 {ok:false, code:'error.internal'}`，不会产生未处理拒绝；
  客户端 `client.js:4786-4799` 只读 `data.providers` 数组，形状未变；`/models` 只在挂载时调一次，不是轮询。
- `resolveRoute` 新循环正确：`pinned` → 会话路由 → 目录三级优先级未变；`skipped` 只在真正尝试后汇总；
  `listModels` 拒绝降级为跳过 + 诊断；abort 重抛符合本仓既有契约（`test/summarise.test.mjs:413`）。
  `suggest.js:1319-1321` 的注释（「这跑在 `run` 的 try 之外」）经核对属实。
- 变异锚点合法：`mutate-suggest.mjs:423` 的 `from` 在 `suggest.js` 恰好出现一次（1328 行），不是存活变异。
- 全仓已无其它旧错形状；`test/api.test.mjs` 与 `test/panel-wiring.test.mjs` 里的 `modelCatalog` 是本插件
  自己的 `deps.modelCatalog` 依赖，不是宿主 llm API。

## P3（只记不修）

1. **`lib/index.js:1446`** — `listProviders()` 返回非数组时静默 `return []`，丢掉旧代码会写进日志的诊断。
   若宿主把该 API 改成 async，`/models` 只答 `providers: []`，唯一痕迹是选择器空着（`01-status.md:5261` 记过同型坑）。
2. **`lib/index.js:1444` 与 `lib/suggest.js:1331`** — 同一次 diff 里两个新循环对同一个宿主对象取了不同的身份字段：
   前者 `id ?? name`，后者 `id` 否则 `provider`。`{name:'x'}` 的条目在选择器里出现但 `resolveRoute` 跳过，反之亦然。
   现有 fixture 全只带 `id`，两个回退分支都没被走到。
3. **`lib/suggest.js:1335`** — `resolveRoute` 丢掉了行内 `entry.models` 回退，而 `index.js:1465` 刻意保留它。
   两处对「宿主形状」的定义互相矛盾：只发行内模型的宿主变体，选择器列得出、路由永远选不到。
4. **`test/index.test.mjs:406-408`** — 四条断言里三条在修复前的代码上也成立，只有 409 行能区分。该回归块的守卫价值压在最后一行。
5. **`test/suggest.test.mjs:922`** — 注释声称「these two assertions fail the moment it widens again」，
   但 `service.modelCatalog === undefined` 只锁死这一个方法名；且它校验的是当场构造的替身，不与宿主比对。
6. **`lib/suggest.js:1337-1340`** — 新增的 abort 重抛路径既无测试也无变异，删掉可存活；
   同构的 `summarise.js` 两样都有（`test/summarise.test.mjs:397-419`、`test/mutate-panel.mjs:62-69`）。
   当前无生产触发路径（`api.js:1096` 调 `suggestions()` 不传 `signal`），属覆盖缺口而非线上缺陷。

## 审查自跑结果

逐套件直跑（`gate:fast` / `gate:mutate` / `test/run.mjs` 因沙箱 `spawnSync` 返回 `EPERM` 无法执行）：
`suggest` 326、`index` 301、`mutations` 55、`api` 487、`panel-wiring` 33、`warm` 25、`summarise` 237，全部 0 failed。

## 下一步（P3 处理建议）

第 2、3 条是「同一个宿主对象被两处用两种形状描述」，建议与 `summarise.js` 一起抽一个人形解析函数，
让 `index.js` / `suggest.js` / `summarise.js` 三处共用同一份定义，而不是各留一套兼容回退 ——
否则下一次宿主换字段，又会是「一处能列出、另一处选不到」。

---

# 第二轮：delta 审查（dispatch 契约）

第一次审查只覆盖了路由兜底。随后真机暴露出第二根因（`INVALID_PREPARED_CALL`，见
`DEF-20261202-suggest-route` 根因二），改动是另一批文件，因此按「复核只喂 delta」再派了一个
**全新的一次性子代理**（`reviewer-2`，不复用 `reviewer-1`）。

## 结论

无 P0/P1/P2。核心主张经宿主包（`app.asar`）源码核对成立：

- `prepareCall(config, signal, configure?)` 两参数调用正确，去掉 `configure` 无任何可观察影响
  （`proposed` 结构不变、`adapterDefaults`/`context`/`modelInfo` 不变，只少两次 `structuredClone`/`deepFreeze`）。
- 全文件只有一个 `prepareCall` 与一个 `stream`，`options` 由 `{...call.config}` 一次成型、此后不再改动；
  `callConfigEquals` 只读六个字段，`messages`/`purpose`/`signal` 被忽略。
- 两条被删的变异体确实随函数一起失效（`withCheapestThinking` / `DISABLE_EFFORTS` 全仓已无引用），
  替换变异体被新断言杀死；锚点数重算为 139（其后新增一条 → 140）。

## P3 与处置

| # | 位置 | 内容 | 处置 |
| --- | --- | --- | --- |
| 1 | `test/suggest.test.mjs` 新注释 | 把 `configure` 说成会制造不匹配；真实机理是「宿主先 configure 再 resolve，回调对最终配置零影响，真正危险的是 `prepareCall` 之后改 options」 | **已修** |
| 2 | 同上，断言 | 标签写「exactly as prepared」却只查 `reasoningEffort`：改 `temperature` 或删 `maxTokens` 也同样是 `INVALID_PREPARED_CALL`，而测试全绿 | **已修**：新增 `sameCallConfig()`（照抄宿主 `callConfigEquals` 六个字段）、`fakeLlm` 记录 `log.prepared`、并新增「失败详情只打六个字段」的 `comparedFields()`；补一条 `temperature` 变异体，锚点数 139 → 140 |
| 3 | `test/suggest.test.mjs` fixture | `efforts` 参数已无任何效果、`log.configured` 写而不读 —— 与「静默无效 fixture」同类 | **已修**：删掉 `efforts` 与 `log.configured`；保留 `configure` 能力，否则 `log.configure === 0` 那条断言会变空洞 |
| 4 | 同上，标签 | 「still produces an answer」只断言「发生了一次 dispatch」 | **已修**：改为断言 `answer.items.length > 0` |
| 5 | `docs/27-开发与集成手册.md` §4 第 16 条 | 注册点表仍把「思考必须关」指向已删除的 `withCheapestThinking`，且未记录真正的开关在 profile 的 `compat.thinkingFormat` | **已修**：第 16 条改为「prepared 配置必须原样派发（六字段比对）＋关思考只能靠方言」，并补记 `DEF-20261202-suggest-route` 的 50 ms 失败形态 |

历史台账（`01-status` / `02-decisions` / `03-defects`）与方案文档 `docs/29` 里同样提到
`withCheapestThinking`，但按 §4 第 14 条「分片只增不改」与任务单 `forbidden_files`，**不回改**。
