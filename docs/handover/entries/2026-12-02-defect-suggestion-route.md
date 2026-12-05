---
id: DEF-20261202-suggest-route
date: 2026-12-02
type: defect
status: fixed-pending-live-verify
title: 建议芯片几乎不产出——路由兜底调了宿主没有的 modelCatalog，替身比宿主宽松；关思考的 profile 补丁在同日重写中丢失
packages: [ui-evolve, test, scripts, docs]
baseline: 5177 passed / 0 failed → 5183 passed / 0 failed（本机沙箱内逐套件跑，`test/runner.test.mjs` 因沙箱禁止 spawn 无法在本机执行）
---

# 2026-12-02 · 「每轮建议」几乎不产出

## 现象

`panelSuggestions` 打开、宿主在前台、回合正常结束，回答下方仍没有 3 个建议芯片。

真机统计（`$DSH_HOME/plugin-data/skill-evolve/sessions/`）：

| 口径 | 数量 |
| --- | --- |
| 会话状态文件总数 | 250 |
| 其中留下过 `offer` 文本 | **3** |
| 近期（12-01 起）有已完成回合的会话 | 18 |
| 其中留下过 `offer` 文本 | **2** |

`session-38bacb3f`（17 个 `turn/end`）的时间线，从 `session.v4.jsonl.zstd` 解出：

| 时刻（本地） | 事件 |
| --- | --- |
| 19:16:55.438 | `turn/end`（第 17 轮结束） |
| 19:46:05.267 | `session/title`（用户切回该会话） |
| 19:46:44.372 | 建议才产出（`offer.at`） |

**相差 1789 秒。** 同一会话 `session-96ddf47f`（本次接手会话）第 1 轮 20:09:21 结束、状态文件 20:09:22 落盘，`offer` 却是 `undefined` —— 回合结束那一问什么也没产出。

## 根因一（确定性，代码）：路由兜底是死代码

`Suggestor.resolveRoute` 的最后一档写的是：

```js
const catalog = typeof llm?.modelCatalog === 'function' ? await llm.modelCatalog(signal) : undefined
if (catalog === undefined || catalog === null) return undefined
```

宿主的 llm 服务**没有 `modelCatalog`**。真实接口是 `listProviders()` + `await listModels(id)` —— `lib/summarise.js` 一直是这么用的。于是 `typeof` 判空后第一行就 `return undefined`，凡是借不到会话自身路由的会话全部回 `no model route is available`，**兜底从未执行过**。

真机取证：

- `GET /api/ui-evolve/suggestions?agent=4bf9296d-…` → `{"items":[],"reason":"no model route is available"}`
- `GET /api/ui-evolve/suggestions?agent=0d4a9a97-…` → 同上

同形第二处 `lib/index.js modelCatalog()`：读 `provider.models ?? []`，而宿主不填这个字段。真机 `GET /api/ui-evolve/models` → 三个 provider（`deepseek-official` / `deepseek-account` / `magpie`）**`models` 全是 `[]`**。后果是面板的模型选择器空着，人也没法用 UI 钉住 `summaryProvider/summaryModel` 这个逃生口。

## 为什么测试没抓到

`test/suggest.test.mjs` 的 `fakeLlm` **自带 `modelCatalog`**，而宿主没有。替身比宿主宽松，于是「兜底能跑」这件事在套件里永远成立，在机器上永远不成立 —— 与 `R-20261130` 记过的教训同型，只是方向相反的一次。

## 根因二（确定性，代码）：dispatch 前删掉 `reasoningEffort`，被宿主判为非法调用

宿主 `prepareCall` 返回的是**冻结**配置，`stream(options)` 在派发前用 `callConfigEquals` 逐字段比对：

```js
function callConfigEquals(a, b) {
  if (a.provider !== b.provider || a.model !== b.model || a.reasoningEffort !== b.reasoningEffort
      || a.temperature !== b.temperature || a.maxTokens !== b.maxTokens) return false
  ...
}
```

不等就抛 `INVALID_PREPARED_CALL`（`prepared LLM call config changed before adapter dispatch`），**根本到不了适配器**。

插件当时在 dispatch 前 `delete options.reasoningEffort`（11-28 为了让思考关掉而加的），而今天的宿主会自己解析出一个 effort —— 于是**每一次建议调用都在约 50 ms 内失败**，`reason` 里只有这一句，看不出和「建议」有什么关系。

真机取证（重启后、路由兜底已修好的新代码上，打一条未加载的会话）：

```
{"items":[],"reason":"the suggestion call failed: prepared LLM call config changed before adapter dispatch"}
elapsed: 51 ms
```

**这才是「芯片永远不出现」的主因**；`no model route` 是另一道，只在借不到会话路由时先挡住。

修法：删掉 `delete options.reasoningEffort` 与 `withCheapestThinking`（宿主在 configure 之后会**重新解析** effort，那个回调对最终配置零影响，是死代码），dispatch 原样交回 `call.config`。关思考改由方言层负责（`compat.thinkingFormat`，D-271）—— 与 `summarise.js` 一直以来的写法一致。

## 根因三（配置）：关思考的 profile 补丁在同日重写中丢失

`DEF-20261128-thinking` 的结论是：magpie 走 `compat.thinkingFormat: qwen-chat-template`，该方言无条件发 `chat_template_kwargs = { enable_thinking: !!effort }`，网关实测 294 ms / 0 思考 token；不发该字段时网关默认**开思考**（实测 25 921 ms / 700 思考 token，39 倍）。

现状：

| 文件 | `thinkingFormat` |
| --- | --- |
| `~/.dsh/profiles/desktop/cordis.patch.yml`（源，2026-12-02 17:28 重写） | **0 处** |
| `~/.dsh/profiles/desktop/cordis.patch.yml.bak-*`（11 个历史备份） | 有 |

即 11-28 的手工补丁在今天 17:28 那次 profile 重写里被抹掉了，思考回到默认开，建议调用重新贴到 `SUGGEST_TIMEOUT_MS = 20000` 的上限上。客户端 `SUGGEST_REQUEST_MS = 25000`、空答案只重试一次（`SUGGEST_RETRY_MS = 15000`），抢不到就整轮静默。

## 修法（本轮已落地）

| 面 | 改动 |
| --- | --- |
| `lib/suggest.js` | `resolveRoute` 改走 `listProviders()` + `await listModels(id)`，逐 provider 走完并记 `skipped` 诊断；abort 不算目录失败 |
| `lib/suggest.js` | 删掉 `delete options.reasoningEffort` 与 `withCheapestThinking`，dispatch 原样交回 `call.config`（宿主契约：与 `resolvedConfig` 逐字段相等） |
| `lib/index.js` | `modelCatalog()` 改 async，按 `listModels(id)` 取模型，`provider.models` 作为兼容回退 |
| `lib/api.js` | `/models` 路由 `await deps.modelCatalog()` |
| `test/suggest.test.mjs` | `fakeLlm` 改成宿主形状（`listProviders`/`listModels`，无 `modelCatalog`）；「关思考」那一簇断言按新契约重写为「prepared 配置原样派发」；`test/index.test.mjs` 新增走真实实现的 `/models` 回归 |
| `scripts/mutate-suggest.mjs` | 锚点随代码同步；`withCheapestThinking` 的两条变异随函数删除，新增「dispatching 时改动配置」一条（`test/mutations.test.mjs` 的期望计数 141 → 139） |

## 证据

- 改前（替身换成宿主形状后）：`suggest.test.mjs` **241 passed / 85 failed**，失败原因清一色 `no model route is available` —— 真机症状在套件里复现。
- 改后：`suggest.test.mjs` **321 passed / 0 failed**；`index` 301 / 0；`mutations` 54 / 0。
- 反向验证（B4）：① 把 `index.js` 的 `listModels` 分支临时短路，`test/index.test.mjs` 立刻红在「and a provider is asked for its models」（`prov-b` 回退成 `models: []`）；② 把 `reasoningEffort: undefined` 注回 dispatch 的 options，`test/suggest.test.mjs` 立刻红 4 条（`low`/`high`/`resolved` 三条 effort 契约 + 「模型没有菜单时不许给它一个」）。
- 门禁：`npm run gate:fast` **PASS**（5123 passed / 0 failed + 性能预算 + 文档/注册点/视图校验）。沙箱放行 `spawnSync` 之后 `test/runner.test.mjs` 也恢复 11/0。
- 真机（重启后、root 因二未修时）：路由兜底已生效，不再报 `no model route`；暴露出的正是 `INVALID_PREPARED_CALL`。

## 未闭环

1. **代码改动需要再重启一次宿主**才生效（`lib/*.js`，ESM 缓存不热更新）。
2. **profile 补丁需人工恢复**：在 `~/.dsh/profiles/desktop/cordis.patch.yml` 的 `magpie` provider 下补
   ```yaml
        compat:
          thinkingFormat: qwen-chat-template
        streamIdleTimeoutMs: 600000
   ```
   **必须改 profile 源文件，不要改 `~/.dsh/settings.yaml`** —— 后者是宿主启动时渲染出来的产物（DEF-216）。
   这一项只影响**延迟**，不影响「有没有」：主因一、二都已修，但思考不关掉，芯片仍可能贴着 20 s 上限。
3. 重启后跑 `npm run verify:live`：`/models` 应带出真实模型列表（已验证过一次：`deepseek-account` 2 个、`magpie` 二十余个）。
4. 重启后量一次真机延迟：回合结束 → 芯片出现。11-28 的对照值是 **523 ms**。
5. 分片审查结论见 `R-20261202-suggest-route`。

## 教训

- **替身只要比宿主多一个方法，就能让一条死代码永久绿着。** 替身必须照着宿主抄，而且要有断言锁住「替身没有宿主没有的东西」。
- **宿主把「你拿到的配置」冻成契约之后，任何「悄悄改一点再发」的技巧都会变成硬失败。** 想省下的那点参数，要么在 configure 里说，要么改方言配置；dispatch 之后只剩原样交回这一条路。
- 「没有建议」有四种完全不同的成因：没触发、没路由、模型没答、答了没画。区分它们的唯一办法是看 `reason` 与状态文件的时间戳，而不是看屏幕。
- 会话自己的路由是**借来的**，不是所有权：进程没加载这个会话就没有它。所有「借路由」的路径都必须有一条真正能跑通的目录兜底。
