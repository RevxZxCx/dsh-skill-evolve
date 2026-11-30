---
id: R-20261130-quick-card-six-faults
date: 2026-11-30
type: review
status: applied
title: 快捷方式卡片六处缺陷（跨会话筛选、重启丢开关、空态提示、折叠失效、无删除、无渐隐）
packages: [ui-evolve, test, docs]
baseline: 4921 passed / 0 failed
---

# 2026-11-30 · 快捷方式卡片六处缺陷

真机上逐条复现后确认的六处缺陷。其中两处不是样式问题而是**状态语义**问题（记的是"点过"而不是"创建于"、进程内对象冒充持久化），所以先定因再动手。

## 缺陷与定因

| # | 现象 | 定因（改动前位置） |
| --- | --- | --- |
| 1 | 设置里把顶部卡片切成快捷方式，重启宿主又回到总结 | `writeConfig` 把 `topCard` 交给 `applyOverride`，而 `overrides` 是 `index.js` 里的进程内对象，注释自己写着 "honoured for this process only"。返回值一直带着 "until the host restarts"，但设置面板没把这句话显示出来。**设计上就没持久化**，不是回归 |
| 2 | 在当前会话新建的快捷方式，"本会话"筛选看不到 | 筛选读 localStorage `dsse.quick.used.<sessionId>`，而那个键只在**点击执行**时写入。记的是"用过"，语义就是错的；服务端 `list('session', …)` 分支同样走 `usedBy`，且没有调用者 |
| 3 | 没有快捷方式时顶部卡片还占一行提示 | `ordered.length === 0` 时渲染 `dsse-qa-empty` 段落，三条文案轮换 |
| 4 | 九个快捷方式全展开；点折叠按钮也不折叠 | CSS 选 `.dsse-qa-grid[data-expanded="false"]`，而 `data-expanded` 只写在**外层 `.dsse-qa`** 上——规则永不命中，网格恒为 `max-height:204px`（四行） |
| 5 | 没有删除入口 | 编辑态只画了一层 `pointer-events:none` 的铅笔遮罩。服务端 `remove` op 早就可用，缺的是入口 |
| 6 | 折叠时看不出下面还有内容 | 折叠容器只 `overflow:hidden`，没有渐隐 |

## 修法要点

- **#1** 新增 `packages/ui-evolve/lib/panel-prefs.js`：插件自己的 `panel-prefs.json`（与 `quick-actions.json` 同目录），只认 `PREFERRED_KEYS = ['topCard']`，值域与 `config.js` 的 `z.union([const('recap'), const('quick')])` 逐字一致。加载时读一次、并入同一份 `overrides`；`applyOverride` 写入时**不 await**（保存失败只记日志，不挡请求）。面板路由用 `deps.whenReady` 等这次读盘落地。**宿主配置一个字都没改**——这是刻意保留的边界。
- **#2** 快捷方式记录**创建它的会话** `sessionId`，筛选按归属比较。`SAFE_SESSION = /^session-[A-Za-z0-9-]{1,80}$/` 守门，非法的 owner 直接丢弃而不是拒绝整条；`list('session', cwd, undefined)` 答空数组，**绝不退化成全量**（否则未绑定会话的宿主会把整个项目泄出来）。旧的 `quickUsage`/`pruneQuickUsage`/`QUICK_USAGE_PREFIX`/`QUICK_USAGE_SESSIONS` 共 64 行与 `activate` 里的 `usage.add` 一并删除。
- **#3** 只留 `overflowed > 0` 的"还有 N 条没显示"。空卡片现在只有 `+` 一格。
- **#4** `QUICK_ROW_MIN = 3`——220px 卡减掉 20 边框、20 内边距、2px，得 178px，48px 列加 4px 间距正好三列；300px 是五列。`drawn = grid.length + (grid.length >= QUICK_LIMIT ? 0 : 1)`，**`+` 那一格计入行数**。`data-expanded`/`data-foldable` 同时挂到网格与按钮上；不能折叠时按钮 `display:none`。
- **#5** 编辑态每格右上角一个 `dsse-qa-del`，`onPointerDown/onPointerUp` 都 `stopPropagation`（否则会触发拖动排序），`onClick` 提交 `{op:'remove', id}`。
- **#6** `.dsse-qa-fold[data-folded="true"]::after` 用 `linear-gradient(to bottom, transparent, var(--dsw-alias-bg-layer-1,#fff))`，26px 高，`pointer-events:none`。**按用户选择只渐隐、不加文字**。

## 教训

### 一、门禁与变异脚本共用 `.tmp-*`，同一时间只能跑一个

第一次 `gate:mutate -- --changed` 报 `BASELINE FAILED — … reported no tally line before any mutation`，六个套件同时红。逐个用同样 `TMPDIR=.tmp-test` 手跑，六个全绿，`client.test.mjs` 只输出一行 tally、退出码 0。根因是**前一个后台门禁还在跑时就发起了第二个**，两边争抢同一份 `.tmp-test`。

这条值得写下来，因为误报的形状和真失败一模一样，而"重跑一次就好了"的直觉恰好会掩盖真正的原因。以后再见到 `BASELINE FAILED`，**先查有没有并发运行**，再怀疑代码。

### 二、颜色令牌凭记忆写，等于写一个永远不生效的兜底

删除按钮的 hover 最初用了 `--dsw-alias-border-danger` 与 `--dsw-alias-label-danger`，两个都**不存在**。宿主令牌表里 danger 只有 `--dsw-alias-interactive-bg-hover-danger`、`--dsw-alias-state-error-primary/secondary`。写着 `var(--x, 兜底)` 的规则不会报错，只是永远走兜底——**看起来定义过颜色，实际上没有**。已改为真实令牌，并加了一条"所有 `dsse-quick-*` 着色必须来自 `var(`"的审计断言。

### 三、声称串行写的代码，得先真的串行

`panel-prefs.js` 第一版的 `set()` 注释写着"串行"，代码却是两个独立的 `await`：并发五次保存时**丢键并残留 `.tmp` 文件**。改成把前一次 promise 接在一起（`this.writing = this.writing.then(…)`）之后才成立。这条是被测试抓到的，不是被读代码看出来的。

### 四、折叠相关的断言必须锚定"哪条规则"，不能锚定"有没有这个词"

`.dsse-qa-del` 的揭示规则（`display:grid`）排在基础规则（`display:none`）前面，用 `includes('display:none')` 判断会被前者蒙混。断言改成 `{.dsse-qa-del{display:none;position:absolute;top:` 连写锚定。同理，删掉空态规则后那行注释里不能再出现 `{display:block}` 字面，否则类名扫描的正则会把注释当规则。

## 第 6 步审查结果（六个一次性子代理 + delta 复核）

按 `docs/27` 第 6 步派发六个一次性子代理，每段只喂自己的 hunk（`.review/unit.diff` 1223 行切六段）。返回九条问题，其中三条是**断言判据本身写错了**，修法如下。

| 单元 | 优先级 | 发现 | 处置 |
| --- | --- | --- | --- |
| `api.js` | P2 | `update` 不能补写 owner，无主的条目永远无主 | 记为已知限制：补写需要新的 UI 或协议字段，超出本轮六条缺陷的范围 |
| `client.js` | P2 | `quickCell` 的 `onClick` 里 `data-dragged` 守卫重复了两次 | 删掉重复的一条 |
| `client.js` | P3 | `QUICK_ROW_MIN = 3` 在 300px 宽卡上是五列，判据偏保守 | 只记不修：保守即多撑一行，不会溢出 |
| `index.js` | P2 | 启动读盘与点击竞态：`POST /config` 不等 `whenReady`，用户先点后读盘落地会被覆盖 | 新增 `pickedAtRuntime`，读盘回调首行检查它并让位 |
| `panel-prefs.js` | P2 | 写失败时不清理 `.tmp` 残留 | `writeJson` 加 `try/catch` + `rm(force)` |
| `quick-actions.js` | **P1** | `update()` 把 `sessionId` 剥掉，**编辑一次归属就永久丢失**，且没有任何后路能补回来 | 把 `sessionId` 与 `id`/`scope`/`projectKey` 一起钉死 |
| `quick-actions-tool.js` | P2 | `skill-evolve` 的 `create_shortcut` 工具调 `store.add` 不传 `sessionId`，工具建出的条目全部无主 | 从 `agent.session.id` 取值写入 |
| 测试 | **P1** | 网格 `data-expanded` 的断言用 `[^}]*` 在第一个 `{` 就截断，实际匹配到的是包装层/内层卡，**把 flag 移回外层仍然全绿** | 换成 `ownAttrs`：只读锚点所在那一层的 `key: value` 连续行 |
| 测试 | P2 | 类名覆盖正则接受整组选择器，`.dsse-quick-area,` 靠邻居 `.dsse-quick-input` 蒙混过关 | 走完整个复合选择器，**以逗号结尾即判为无自己的规则** |
| 测试 | P2 | 删除按钮只断言 `position:absolute` 且有 `top:`，角落改到左下也照样通过 | 连同 `right:-5px` 一起锚定 |
| 测试 | P2 | 会话视图只用单个 `p1`，`startsWith(owner.slice(0,10))` 之类的放宽变异能存活 | 补第二个会话的条目，改为精确相等 |

### 教训五：断言"某个元素有某个属性"时，必须限定到哪个元素

`attrBlock` 第一版从锚点往下读到 `}` 或四十行为止。按钮的 children 里有 `jsx('svg', {…})` 与 `jsx('path', {…})`，其中一行同时含 `{` 和 `}`，大括号配对法会被骗；退成行扫描后又会**读到 41 行、把后代元素上的同名属性算成按钮自己的**——于是"删掉按钮的 flag"这个变异**存活**了。改成只读同层 `key: value` 连续行（遇到 `{`/`(`/`)`/`}` 开闭的行就停）才杀掉。

代价是这类断言只能看清"元素自己声明了什么"，看不到嵌套结构——这正好是本轮需要的粒度。

### 教训六：变异存活先怀疑变异本身

有三次"变异存活"其实是**变异根本没应用**：`client.replace(旧串, 新串)` 的旧串与文件不匹配时静默返回原串。反向验证脚本现在一律先断言 `before !== after`，再跑测试。同一个道理第二次出现：M4 那次 `client.replace` 应用成功、测试却全绿，真相是匹配器判据错（见上表最后三行），不是变异失效——**两者只能靠"先证明变异生效、再证明测试该红"两步分开验证**。

## 复核（delta）

delta 复核只喂了上面九条的修正，给 `patch is incorrect`，指出三处仍未闭环：

1. `test/quick-card-six-faults.test.mjs` 里 `attrBlock` 仍会把后代属性算进来（与上表 P1 同源，未随其他修正一起落地）。
2. `quick-actions.test.mjs` 的归属断言仍只覆盖单会话。
3. `quick-actions-tool.test.mjs` 的 `agentAt` 新增了默认参数，怀疑旧调用点受影响。**经查为误判**：该文件全部调用只传第一个位置参数 `cwd`，默认值生效，无需改动。

前两处已修：`attrBlock` 换 `ownAttrs`（只读同层属性）；归属块补第二个会话的条目，判据改为精确相等。第三处核实为误判，不动。

## 最终验证

| 项 | 结果 |
| --- | --- |
| `test/quick-card-six-faults.test.mjs` | 19 passed / 0 failed |
| `test/panel-prefs.test.mjs` | 26 passed / 0 failed |
| `test/quick-actions-tool.test.mjs` | 34 passed / 0 failed |
| `gate:fast` | 4921 passed / 0 failed |
| 反向验证（最终版 M1–M5） | 5/5 KILLED，且每个变异都先证明已应用 |
| 审查 | 六单元一次性子代理 + 一次 delta 复核，发现全部闭环或明确记为已知限制 |

## 真机验收（宿主重启后，pair-app 与会话头按钮）

宿主重启后，通过 `@linxin666/dsh-remote-web-ui` 的配对链接把真实页面开到另一台设备上逐条点验。

| # | 现象 | 真机结果 |
| --- | --- | --- |
| 1 | 总结切到快捷方式后重启又变回总结 | **通过**。`POST /config {"topCard":"quick"}` 写出 `panel-prefs.json`，重启后 `/panel` 仍回 `topCard: quick` |
| 2 | 本会话建的快捷方式在「当前会话」里不出现 | **首轮未通过，已修**（见下节） |
| 3 | 空卡片的提示文字 | **通过**。`.dsse-qa-empty` 计数为 0，网格里只有「+」 |
| 4 | 超过一行不折叠、按钮无效 | **通过**。`data-expanded` 在 true/false 间切换，网格高度 152px → 48px |
| 5 | 编辑态没有删除按钮 | **通过**。9 格各有一个 18×18 的 `.dsse-qa-del`，定位 `top:-5px; right:-5px` |
| 6 | 折叠时下方应有渐隐 | **通过**。`.dsse-qa-fold[data-folded="true"]::after` 高 26px，渐变到卡片底色 |

### 真机暴露出的一条第四条以外的缺陷：切筛选从不重读

服务端三条筛选都正确（`filter=session` 只回本会话那条，且 `sessionId` 精确匹配），但页面切到「当前会话」后是空的。原因不是判据写错，而是**切换筛选时只改了本地 state 并通知父组件的 ref，从来没有向服务端重新请求**。卡片只能在「服务端最近一次回答」里做本地过滤，而那次回答是 `all` 范围、且是在这条快捷方式被创建之前取的，于是本会话自己刚建的那条根本不在手里。

修法：`onFilter` 回调里用 `liveSessionId() || bridge.sessionId` 重新发一次 `quickLoad(target, next)`。序号守卫 `quickRequest.current` 保证乱序回答被丢弃，连点安全。

新增断言三条：重新读取发生；读的 URL 带 `filter=session`；**且带 `agent=session-a`**。反向验证：删掉那行重读 → 2 条变红；把范围写死成 `all` → 1 条变红；把 agent 写成空串 → 1 条变红。

### 教训七：服务端对了不等于页面对了，本地过滤必须问「手里那份数据覆盖了要过滤的范围吗」

这一轮接口层的 11 项检查全绿，四条筛选在 curl 下逐条正确，页面却仍是空的。差别在于 curl 问的是「服务端有没有」，页面问的是「我手里有没有」。凡是「先取一份、再本地裁剪」的视图，**裁剪字段换了就等于换了一份数据源**，必须跟着重取。

### 本轮审查（第 7 步审查发现）

| 文件 | 级别 | 发现 | 处置 |
| --- | --- | --- | --- |
| `client.js` | P2 | 重新读取失败时，卡片仍用旧范围的条目做本地过滤，标题却已是新范围 | 只记不修：属既有的失败态显示契约（`quickLoad` 的 catch 刻意保留上一份列表），不是本次引入 |
| 测试 | P3 | 重读只断言了 `filter=`，没断言 `agent=` | 补 `agent=session-a` 断言并反向验证 |
| 测试 | P3 | 第二次点击用的是上一帧渲染出来的按钮 | 重新 `deepRender` 后取按钮再点 |
| `client.js` | P3 | 新注释声称的行为没有断言 | 已由上述三条断言覆盖 |

审查结论：`patch is correct`。