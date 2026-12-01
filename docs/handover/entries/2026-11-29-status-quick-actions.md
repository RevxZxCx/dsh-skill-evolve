---
id: S-20261129-quick-actions
date: 2026-11-29
type: status
status: verified
title: 快捷操作卡开发完成：顶部卡二选一、摘要真停不花钱、三显示域、94 图标、模型工具
packages:
  - ui-evolve
baseline: gate:fast PASS（**4812 通过 / 0 失败**）；gate:mutate --changed 7 套件 625 靶点全击杀；perf-budget 退出码 0
supersedes:
  - 2026-11-28-status-session-closed.md
---

## 这一阶段做了什么

`docs/30-快捷操作方案.md` 从五轮裁决定稿到落地：面板顶部那一格现在归两张卡竞争，不是新建第二张卡。

| 能力 | 落点 | 验收 |
| --- | --- | --- |
| 顶部卡二选一（上一轮总结 / 快捷操作） | `lib/config.js` 新键 `topCard`；`lib/client.js` `showTurn` 与渲染点 | client **1124/0**；切到 quick 时 recap 节点数 0 |
| **切到 quick 后摘要真的不花钱** | `lib/index.js` `liveConfig()` 硬闸 + `applyOverride()` 派生 `panelSummary=false`；`lib/api.js` `readPanel` 短路 | `test/warm.test.mjs` 25/0，四条断言：预热 prepareCall 不增、按需读不增、切回后恢复、中途切换即停 |
| 三显示域 全部 / 当前工作区 / 当前会话 | `lib/quick-actions.js` `list(filter, cwd, agentId)` | store **110/0**；session 域是 workspace 的子集 |
| 作用域 global / project | `projectKeyFor(cwd)` 归一化（先小写盘符再哈希，幂等） | 幂等与「F:\「与「f:/「同键」有断言 |
| 19 条 + 第 20 格「+」 | `MAX_ITEMS = 19`（满了不画「+」） | client 断言满额无 add 格 |
| 94 个线框图标、全局彩色按类型着色 | `QUICK_ICON_PATHS` + `QUICK_PALETTE` + CSS 变量 `--_ink/--_tint` | tokens 7/0；颜色走 computed style 断言 |
| 编辑态（铅笔 + 蒙层 + 抖动）与拖拽排序 | `QuickCard` 的 `data-editing` / `data-dragging` / `data-drop` | 拖拽段内夹取，跨段拒绝 |
| 三类点击：命令直接跑、提示词只填不发、网页开 tab | `seedDraft` / 守卫 `gates.idle && gates.empty` 后 submit / `openBrowserTab` | 命令类繁忙时不覆盖草稿，只闪提示 |
| 模型工具 `create_shortcut` | `lib/quick-actions-tool.js` + `index.js` 注册 | tool 28/0；只保存从不执行 |

规模：约 +1,970 行（产品约 +1,440、测试约 +540）；`client.js` 由 5838 行增至 6958 行，其中约 9.5 KB 是从 `docs/prototypes/30-quick-actions.html` 逐规则搬来的 CSS（样式以原型为准，不做自由发挥）。

## 这一轮抓到的真缺陷（都是「单元各自绿、接起来就红」）

| 缺陷 | 症状 | 为什么会漏掉 |
| --- | --- | --- |
| `cwdFor is not defined` | `index.js` 在 `apply()` 里注册工具时引用了一个后面才出现在 deps 对象里的标识符，整块 apply 抛错，真机上会表现为插件根本没加载 | 单元测试用的是自己拼的假 deps，没有跑真实 `apply()`；是 `test/warm.test.mjs` 先炸出来的 |
| `Cannot access 'topCard' before initialization` | 读快捷列表的 `useEffect` 写在 `const topCard` 之前，第一帧就抛，整列卡片消失 | 组件级测试只渲染了一个座位，没有走到完整 `Cards` |
| `projectKey` 二次哈希 | `segment()` 把已经是一把键的字符串又哈希了一遍，刚写入的条目读不回来 | store 单测直接用 cwd，没走「客户端回传键」的路径 |
| 全局条目永远存不进去 | `{ ...item, projectKey: undefined }` 展开后属性仍在，被「全局条目不该有 projectKey」的校验拒掉 | 同类断言先测了项目作用域 |
| **`quickBridge` 与 `bridge` 是两个对象** | 卡片读 `quickBridge.actions`，而唯一的发布点只写 `bridge.actions`，于是提示词与命令类点击**一律**回「输入框未就绪」——功能整体失效，1116 条 client 断言全绿 | 断言测的是「点击后调用某函数」，没测「那条函数真的拿到了输入框」。修法是把 `quickBridge = bridge` 绑成同一个对象，并补一条从点格子到 `setDraft` 的端到端断言 |
| `scripts/mutate-checklist-panel.mjs` 整文件 CRLF | 锚点里的 `\n` 在 CRLF 文件里永远匹配不上，55 条锚点检查整体报「missing | missing | …」 | 文件换行符由编辑器/工具写入时决定，门禁只比对内容不比对行尾。已把该脚本转成 LF（`.gitattributes` 本就声明 `eol=lf`） |
| 工具数 8 → 9 / 变异锚点不再唯一 | 两条既有断言和一条变异靶点因新增代码失效 | 这是**应该**红的：门禁在提醒登记表要同步 |
| `data-empty` / `data-moved` / `onFilter` 只接了一半 | 样式表只让 `.dsse-qa[data-empty="true"]` 下的空态与超限提示可见，而卡片根节点从不设这个属性——两条提示永久 `display:none`；同理 `onClick` 读 `dataset.moved` 但没有任何代码写它，6px 微动仍会打开编辑框；`onFilter` 被传给 `QuickCard` 却没人读，父组件的 `quickFilter.current` 恒为 `all` | 这三处都是**读取端或写入端只改了一半**：断言写的是「字段被读了」，没写「字段真的会被写」。修法是补齐另一侧，并各补一条断言 |
| | `||` 与 `|` 混淆让一行表格被拆成两行 | 上一版这张表里有一行 `... 报「missing | missing | …」`，表格因此错位 | Markdown 表格里的竖线必须转义。本轮已改成 `\|` |

## 门禁记录

- `gate:fast`：**4821 passed / 0 failed**，handover views ok，perf-budget PASS（payload-real-session 18075 B / 32768；elapsed 7.1 ms / 200；state-file-bytes 41941 / 65536）。
- `gate:mutate --changed`：7 套件全部 PASS——language-and-files 187、checklist-panel **141**、persistence 70、speed 69、suggest 141、panel 14、bundle 3/4（1 个已知等效）——**靶点全部击杀，0 存活**。
- 修的锚点：`mutate-panel.mjs` 的 `summarise run` 靶点参数表早已过期（`language` → `routeKey, agentId`）；`mutate-checklist-panel.mjs` 的 `sidebarRight` 锚点因新增浏览器 tab 注入而不再唯一，已改用带下一行的长锚点。
- 本轮新增断言 9 条（client 1124 → 1133）：空卡片必须自报 `data-empty` 且网格自报 `data-has-items=false`；有内容时两者必须为 `false`/`true`；三个筛选范围按 `all / workspace / session` 顺序绘出；按筛选会真的换一次 state。**每一条都先跑红过一次**——测试用 `treeNodes` 一开始遍历的是 `node.children`，而 `deepRender` 的 `expand()` 把子节点放在 `props.children`，于是它只走到根节点、什么都没断言却「通过」了。这类「空断言」是本轮最该记住的教训。
- 换行符：`client.js` / `quick-actions.js` / `client.test.mjs` 又被 Python 的 `read_text`/`write_text` 按平台默认写回 CRLF，导致 55 条多行锚点整体报 missing。已统一转 LF 并**复跑确认**（转完 `client.js` 的 CRLF 计数必须为 0，再跑 `gate:fast`）。注意 `npm run sync` 会重写 `client.js` 里的几何块，它之后要再查一次行尾。

## 补充：空列表把「+」一起藏掉了（真机发现）

真机上打开面板，快捷操作卡**只有一行说明文字，没有任何入口**——连「+」都没有，用户无法添加第一条快捷方式。

| 项 | 内容 |
| --- | --- |
| 症状 | `/api/ui-evolve/quick-actions` 返回 `{"available":true,"version":1,"items":[]}`，卡片绘出空态文案，但网格与「+」格都不在第一屏 |
| 根因 | 「+」格与条目同在 `dsse-qa-grid` 里，而空态规则 `[data-empty="true"]:not([data-has-items="true"]) .dsse-qa-grid{display:none}` 把**整个网格**藏掉；`data-has-items` 取 `grid.length > 0`，空列表即为 `false`，恰好命中 |
| 性质 | **原型里就是错的**：`docs/prototypes/30-quick-actions.html` 的空态文案写着「点「+」新建一个」，而那条 CSS 让「+」不存在。我照抄了原型，没有验证「按文案操作是否真的可行」 |
| 修法 | 空态只隐藏条目：`.dsse-qa-cell:not(.dsse-qa-add){display:none}`。网格本身永远保持显示，因为它是「+」的容器 |
| 落点 | `packages/ui-evolve/lib/client.js:1210` 与 `docs/prototypes/30-quick-actions.html` 同步修改，注释写明「藏掉网格就等于藏掉唯一的新增入口」 |

**为什么测试没抓到**：已有的空卡片断言只检查 `data-empty` / `data-has-items` 两个属性，这两个属性在修好之前**就是对的**——错的是样式表如何解读它们。组件树断言看不见 CSS，而样式表断言只覆盖了 `.dsse-monitor-body` 等旧规则，没有覆盖这条空态规则。

新增 3 条断言（client 1133 → 1136）：

1. 空卡片仍然绘出 `dsse-qa-grid`；
2. 且该网格里仍有 `data-qa-add="1"` 的格子；
3. 且空态规则的目标是条目而非网格（读 `client.js` 源码断言正则命中 `.dsse-qa-cell:not(.dsse-qa-add)`）。

**反向验证**：把 CSS 改回 `.dsse-qa-grid{display:none}` 后跑 `node test/client.test.mjs`，得 `1135 passed, 1 failed`，失败项正是第 3 条并把那条旧规则原样打印出来；恢复后重新变绿。断言不是装饰品。

**门禁**：`gate:fast` **4824 passed / 0 failed**（比上一轮 4821 多 3 条即本轮新增），perf-budget PASS，handover views ok。换行符本轮又出现一次（`client.js` 与原型都被写回 CRLF，导致 55 条多行锚点整体 missing、bundle 长度差 401），已用 `.tmp-test/lf.py` 统一转 LF 后再跑 `npm run sync`，并在转完后立刻复跑 `gate:fast`。

::: note 换行符：第三次
同一类问题第三次复发（编辑器写入、Python `write_text`、`npm run sync`）。`sync` 之后必须再查行尾，因为它会重写 `client.js` 的几何块。目前仍靠人工纪律，没有门禁自动拦截。
:::

## 本机跑门禁的前置（否则会看到假失败）

Windows 上 `os.tmpdir()` 只在 **`TMP` 与 `TEMP` 同时设定**时才认账（只设 `TMPDIR` 会被忽略），且路径必须用**正斜杠**——反斜杠形式会被 node 归一化掉变成「盘符根 + 整条路径」，`mkdtempSync` 于是报 `EPERM` 或拼出 `\c\Users\…` 的双重前缀，表现为 api / end-to-end / persistence / market 四个套件几十条「路径不对」的失败，与业务代码无关。

```bash
export TMPDIR="F:/dsh-plugin/dsh-skill-evolve/.tmp-test" \
       TMP="F:/dsh-plugin/dsh-skill-evolve/.tmp-test" \
       TEMP="F:/dsh-plugin/dsh-skill-evolve/.tmp-test"
```

## 仍然开着的

1. **真机验收未做**：本轮所有证据都是 Node 与组装 DOM 读数。`ego_screenshot` 在本机长期 `CDP request timed out`，观感只能人工看一眼。
2. **「当前会话」的使用记录存在浏览器 localStorage**（`dsse.quick.used.<sessionId>`，上限 200 条），不进状态文件——理由是它只影响 session 这一种筛选视图，丢了也不影响数据本身。
3. **`liveConfig()` 硬闸是「补算」而不是「拒绝」**（见 `docs/30` §7.8.2.1）：配置文件里直写 `topCard: quick` 时它会把 `panelSummary` 补成 false，若用户随后手动勾上「每轮自动总结」会短暂花钱，直到下一次切换或重启。本轮不改。
4. **未发布**：`package.json` 仍是 0.2.0，npm 未发布。

## 冷启动该读什么

先读 `ACTIVE-STATE.md`（本条目是最近一条），再读 `docs/30-快捷操作方案.md` 的 §7 与 §9；改任何与 `topCard` 有关的代码前先读 §7.8 与 `test/warm.test.mjs`，那里写清了「不展示」和「不花钱」是两件事。

## 真机验收（2026-12-01，重启后）

`npm run verify:live` 通过：`GET http://127.0.0.1:19387/api/ui-evolve/config -> HTTP 200`，
`Top-level keys: ok, data`。

**顶部卡切换**：`POST /api/ui-evolve/config` 裸对象 `{"topCard":"recap"}` → `data.applied` 是
`{"topCard":"recap"}`，落盘 `~/.dsh/plugin-data/skill-evolve/panel-prefs.json` 为
`{"version":1,"prefs":{"topCard":"recap"}}`；再切回 `{"topCard":"quick"}` 同样生效。也就是说
「切了会记住」这条在真机上是通的，不只是单测里通。

**拖拽**：卡片里三条快捷方式 `qa_629502eb8cad(test,global)`、`qa_a1443bc40ba1(新会话,project)`、
`qa_f957ce60c9fc(test,project)`，计数 `3/20`。用真实鼠标事件拖第三个到最左、再拖回中间，DOM 顺序
随之变化（`test / 新会话 / test` → `新会话 / test / test` → 回原位）。

**这里有个必须写下来的坑**：第一次拖拽「失败」，原因不是功能坏，是**坐标过期**。卡片头部改成可换行
后，格子从 `y=217` 移到了 `y=279`，用旧坐标拖拽时指针落在筛选行上；而 `onPointerMove` 绑在格子
按钮上，指针一离开格子就收不到事件，连 `QUICK_DRAG_THRESHOLD = 6` 都过不了。重新量坐标后一次就成。
所以「拖不动」在真机上报时，先怀疑坐标与事件目标，再怀疑代码。

**磁盘顺序看起来「没变」是对的**：`quick-actions.json` 里仍按
`qa_629502eb8cad, qa_75d654680cf2, qa_a1443bc40ba1, qa_f957ce60c9fc` 排列，因为 `move` 只在该条目自己
的 scope 段内重排，而 `qa_75d654680cf2(烧录APM32)` 属于 `car-4d6cc756` 工作区、根本不在当前这张卡里。
卡内相对顺序与磁盘相对顺序一致，所以这不是缺陷。
