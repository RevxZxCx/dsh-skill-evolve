---
id: DEF-20261206-monitor-page-lifecycle
date: 2026-12-06
type: defect
status: fixed
title: 监视侧栏把「会话体」当成永久节点：换页不消失、新会话不显示、宿主侧栏开关后卡在中央
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 5412 passed / 0 failed
---

# 2026-12-06 · 监视侧栏的页面生命周期

三个现象来自同一个错误假设：**`[data-conversation-content]` 和它所在的 slot 会随插件一直存在**。宿主换页时会整棵替换它们，而观察点、显示判断和宽度预留都建立在「节点还在」之上。

## 现象（Remote Web UI 实测，`http://192.168.0.100:19387`）

1. **换到非会话页面后监视列不消失**：从「快捷方式卡片开发」切到 插件 / 插件市场 / 定时任务 / 上下文洞察 / Purge / 免费搜索 / MCP 连接器 / 搜索 八个页面，监视列全部继续显示，`--dsse-monitor-reserve` 仍是 `300px`，整页被一条看不见的列宽缩进。
2. **新会话页不显示监视列**：点「新会话」（`data-content-phase="hero"`）后列消失，但 `--dsse-monitor-reserve` 仍为 `300px`，hero 内容被无面板地缩窄；从会话页切过去时相反——残留的 `monitor.phase` 是旧的 `active`，列会以旧几何画在页面中央。
3. **宿主右栏开合后列卡在中央**：列打开时（`x=1122, width=300`）打开右侧栏，列隐藏；关闭右侧栏后列回到 `x=562, width=220`（窗口中央的窄列），只有把监视列开关关掉再打开才恢复。左栏开合也不会让它重新测量。

## 根因

| 缺陷 | 根因 |
| --- | --- |
| 1 | `slotObserver` 挂在 `[data-slot="main.conversation"]` 与 `content.parentElement` 上，换页时这两个节点被宿主**连同观察器一起移除**；`ResizeObserver` 挂的也是已移除的旧 content。没有任何观察器还连着存活节点，于是最后一次 `remeasure` 的状态留在屏幕上，宽度预留也留着。 |
| 2 | 可见性用 `data-content-phase === "hero"` 判断，把「启动器」和「新会话」混为一谈；而 `phase` 又从 `monitor` 状态里读，换页后可能是上一次测量留下的旧值。提前 `return null` 的路径没有调用 `applyMonitorReserve(0)`。 |
| 3 | `ResizeObserver` 只在挂载时创建一次并 observe 当时的 content。宿主换页/换会话后 content 节点被替换，观察器停在已脱离文档的旧节点上；右栏开合引起的宽度过渡因此一次都不上报。属性观察器只触发一次「过渡开始帧」的测量：当时 content 仍是被右栏挤窄的 `502px`，于是算出 `left=562 / width=220`，之后再无测量修正。新宿主用 `data-dsh-header-rightbar-open` 表示右栏打开，旧代码只读 `data-rightbar-collapsed`。 |

## 修法

- **可见性改为「页面是否有会话体」**：`measure()` 找到 `[data-conversation-content]` 就画（会话、settling、新会话 hero 都画），找不到就隐藏。`data-content-phase` 不再决定显示，只保留在属性观察器里触发重测。
- **新增页面级观察器**：从 content 向上爬到 **app frame 以下的最高 `data-slot`**（实测是 `[data-slot="main"]`；再往上会到 `[data-slot="root"]`，它的直接子节点永不变化），只观察直接子节点（`childList: true`，不用 `subtree`，否则每个流式 token 都会触发）。换页时它收到整棵子树被替换的记录，重测、隐藏、归零预留。**没有 shell overlay 可作边界时**，爬升不可信，改用显式的 `[data-slot="main"]` 查询；否则会停在 root slot，页面观察器永远收不到换页记录（独立审查 U3 的 P2）。
- **每次测量重新挂载正文观察器**：`attachContentObserver()` 以节点身份判等，发现 content 变了就 `disconnect` 旧观察器并 observe 新节点；`remeasure()` 顶部通过 `reattachRef` 调用三个 attach 函数，所以任何一次测量都会修正观察点。
- **右栏打开读两个信号**：`data-rightbar-collapsed` 缺失（旧宿主）或 `data-dsh-header-rightbar-open` 存在（新宿主）任一成立，列就让位；后者也加入属性观察器的 filter。
- **移除 hero 守卫**，所有「画不出来」的路径都继续归零 `--dsse-monitor-reserve` 与两个 `<html>` 属性。

## 为什么测试没抓到

1. **fixture 只有一个 `data-slot`**：旧观察器和页面观察器在测试里没有区别，无法表达「内层 slot 会随页面一起被移除、外层不会」。
2. **没有模拟换页**：只有 `swapConversation`（同一 slot 内换 content），没有「整棵子树从 `[data-slot="main"]` 下消失」的路径，所以缺陷 1 不可能变红。
3. **hero 只断言「隐藏」**：测试把 `phase === "hero"` 当成契约固定下来（`the launcher page draws no cards at all`），没有断言「新会话应该画」。实现改对后这条断言反而变成把 bug 固化的断言。
4. **非 grid 套件不提供 `ResizeObserver`**：`typeof ResizeObserver === "undefined"` 让正文观察器整条路径直接返回，观察点是否跟随新节点无法被观测。
5. **右栏 fixture 只建模 `data-rightbar-collapsed`**：新宿主的 `data-dsh-header-rightbar-open` 从未出现在测试环境。

本次补齐：

- fixture 改为两层 slot（稳定 `mainSlot` + 会话 `slot`），`setConversationPage(false/true)` 只向**稳定外层 slot** 的观察器投递记录，模拟真实换页。
- 新增 `stageResize` 的 `ResizeObserver` 收集器，断言离开页面时旧观察器被 disconnect、返回后新观察器 observe 的是新 content 节点。
- hero/settling/active/缺属性四种页面都断言「有会话体就画」；换页后断言列消失、`reserve` 归零、两个 `<html>` 属性归零，再返回时恢复。
- 右栏新增「`data-rightbar-collapsed` 仍在、`data-dsh-header-rightbar-open` 存在」的用例，断言列让位且宽度归还。

## 横扫同形

- 八个左侧导航页面逐一实测：全部无监视列、`reserve=0`、`data-dsse-monitor=0`、`data-dsse-turn-rail=0`。
- 新会话 hero 页与从非会话页返回会话页：列都回到 `x=1122 / width=300` 的右边缘。
- 宿主左栏开合：列保持右对齐（`x=1122`），不因 content 左边界变化而漂移。
- 宿主右栏开→关：列先隐藏、关闭后立即回到 `x=1122 / width=300 / reserve=300`，无需再关开监视列。
- `sidebarOpen()` 的另一个调用点（`remeasure` 的 `on` 判断）随同一函数一起生效，没有第二份判断。
- `data-content-phase` 现在只用于触发重测；仓库内没有第二处读取它来决定显示。

## 连带文档与登记

- `packages/ui-evolve/README.md`：重写「Only where there is a conversation body」一节，写明新会话也画、离开页面隐藏并归还宽度、稳定 slot 观察点、正文观察器重挂、右栏双信号。
- `docs/35` §4.2：新增「监视列的显示条件是页面有会话体」及 observer/ResizeObserver/双信号三条工程约束，引用本 DEF。
- `docs/27` §3：`mutate-checklist-panel.mjs` 锚点数 141 → 143（新增五条：新宿主右栏 flag、稳定 slot、frame 边界、直接子节点、正文观察器重挂；删除三条已不存在的 hero 守卫锚点）。
- `scripts/mutate-checklist-panel.mjs` 与 `test/mutations.test.mjs` 同步；本缺陷五个新锚点均被 `test/client.test.mjs` 杀死。

## 验证证据

- `npm run gate:fast`：**5412 passed / 0 failed**（新增断言含换页、新会话、右栏 flag、无 shell overlay 的稳定 slot）；性能预算不变：`stat` 1×、载荷 18,076 B、`elapsed 4.2 ms`、状态文件 41,941 B。
- `npm run gate:mutate -- --changed`：`PASS`，4 套全部通过（checklist-panel 143、speed 74、suggest 140，bundle 自检）。
- 修复阶段先用 CDP `Fetch` 拦截把本地新 `client.js` 注入活页面确认行为；随后**重启宿主**（`DeepSeek Harness.exe`，端口 19387 在 6 秒内恢复监听），在宿主从磁盘加载新 bundle 的页面上完成最终复验：
  - 新会话页：`monitor=true, x=1122, width=300, reserve=300`；
  - 八个非会话页：`monitor=false, reserve=0, data-dsse-monitor=0`；
  - 右栏开→关：`false/0px` → `x=1122, width=300, reserve=300`，无需关开监视列；
  - 左栏开合：列保持 `x=1122`；底部面板开合：高度 `728 → 508 → 728`，左右与宽度不变。

验收记录另见 [`2026-12-06-status-ui-monitor-page-lifecycle-verified.md`](./2026-12-06-status-ui-monitor-page-lifecycle-verified.md)。
