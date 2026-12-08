---
id: DEF-20261208-git-card-acceptance
date: 2026-12-08
type: defect
status: verified
title: 验收反馈 1 P0 + 4 P2：container-type 捕获 fixed 浮层、冷却答案清空快照、移动重命名丢计数、rebase 误报 merge、SSE 不联动 Git 卡
packages: [ui-evolve]
baseline: gate:fast 6140 passed / 0 failed；mutate-git 44 锚点 44 killed；真机复核 204 ms / 0 流量 / 220 px 零溢出
pending_verify: 无（2026-12-08 宿主重启后经 remote-web-ui 配对浏览器实测通过）
---

# 2026-12-08 · Git 卡验收反馈的五个缺陷

实施完成后的验收会话报了 1 P0 + 4 P2，逐条核实全部属实。五条都在本功能自己新增的代码里。

## 1（P0）· `container-type` 让监视列捕获所有 `position: fixed` 浮层

`.dsse-monitor{container-type:inline-size}` 的初衷是让 `@container (max-width:245px)` 按列宽隐藏次要文字。但 `container-type: inline-size` 会开启 layout containment，从而让该元素成为所有 `position: fixed` 后代的**包含块**。而三个 `Modal`（`.dsse-layer`：设置 / 候选审核 / 快捷编辑）与活动卡浮层（`.dsse-act-popover`）都渲染在 `.dsse-monitor` 子树里、没有 `createPortal`：

- 弹窗被挤在 220–300 px 的监视列内（整块 `inset:0` 参考列而不是视口）；
- 活动卡浮层向右偏移约 1,140 px，落到屏幕外。

**修法**：删除 `container-type` 与 `@container`；在 `Overlay()` 渲染 `.dsse-monitor` 时写 `data-narrow: monitor.width <= 245 ? 'true' : 'false'`，CSS 用 `.dsse-monitor[data-narrow="true"]` 隐藏那三个次要元素。

**真机复核**：设置弹层 `.dsse-layer` 尺寸 `1422×804`（整视口），对话框 562 px 宽居中；改回 300 px 后 `data-narrow="false"`、分类明细恢复。

## 2（P2）· 冷却/超时的 200 答案清空了已有快照

`/git` 在服务端超时或 15 s 冷却里返回 **HTTP 200** `{ ok:true, data:{ available:false, reason } }`，`call()` 正常 resolve，所以 `catch` 里那条「保留最后一次成功快照」的分支根本收不到它；成功分支的 `setModel({ value: answer })` 直接覆写，卡片进入整卡空态。

**修法**：加 `lastGood` ref，只在 `available !== false` 时更新；`available:false` 且已有快照时保留旧快照、把 `reason` 写进温和提示；从未成功过才渲染不可用空态。

## 3（P2）· 向父目录移动的重命名丢掉该文件的行数

`git mv a/b/foo.js a/foo.js` 的 `diff --numstat` 输出 `a/{b => }/foo.js`。旧实现 `text.replace(braced[0], braced[1])` 得到 `a//foo.js`，与 porcelain 的 `a/foo.js` 对不上，该文件的 `+add/-del` 静默归零。同一处的字符串替换还会把目标名里的 `$&`/`$$` 当替换模式展开。

**修法**：函数式替换 + 折叠重复斜杠 + 去前导斜杠（`a/{b => }/foo.js` → `a/foo.js`，`{a/b => }/foo.js` → `foo.js`）。

## 4（P2）· rebase 被报成 merge，与自身注释相反

`repoStateOf()` 的注释写着「rebase 内部会跑 merge，因此优先报告外层操作」，代码却先查 `MERGE_HEAD` 再查 rebase marker。rebase 停下时可能同时留下 `MERGE_HEAD`，于是误报 `merging`。

**修法**：rebase 判定提前到 `MERGE_HEAD` 之前，与 git `__git_ps1` 一致。

## 5（P2）· SSE 帧与顶行刷新都不联动 Git 卡

`docs/42` §0 Q3 承诺「切入/换会话 1 次、既有 SSE 帧/手动刷新 1 次」，但实现里只有卡片自己的刷新按钮会 bump `gitRefresh`：Agent 回合结束改完代码后，卡片最多要等 15 s 保底轮询；点顶行「刷新面板」也不会刷 Git；`.dsse-git-refresh` 点击无旋转反馈。

**修法**：SSE 帧 bump `gitPulse`（**非强制**读，走服务端 2 s 缓存）；顶行刷新在 `topCard === 'git'` 时 bump `gitRefresh`（强制读）；两个计数器都用 `seen*` ref 防止重新挂载时重放；Git 刷新按钮补 520 ms 旋转。

## 为什么测试没抓到

逐条对上「哪条断言朝着绿的方向失明了」：

1. **P0**：当时 `test/client.test.mjs` 有一条断言**正着**要求 `.dsse-monitor{container-type:inline-size}` 存在，等于把缺陷钉成了契约；而 `@container` 的隐藏效果只用样式表文本断言，从未渲染一个 `position: fixed` 弹层去量它的 rect。树断言看不见 CSS containment。
2. **P2 快照**：测试只走了**抛错**路径（fetch reject），而服务端把冷却表达为 200 + `available:false`——这条「不抛错的失败」没有任何断言。
3. **P2 rename**：rename 用例只有 `lib/{old => new}.js`（目标段非空），没有「向上移动/移到根」这种目标段为空的形态；`$&` 那条在首轮审查里是 P3，按规则只记未修，验收把它升级成 P2 后一并修掉。
4. **P2 repoState**：测试每次只创建一个 marker，从没让 `MERGE_HEAD` 与 `rebase-merge` 同时存在，所以顺序写反也全绿。
5. **P2 联动**：`gitRefresh` 只被「卡片自己的按钮」驱动过；SSE 帧与顶行刷新属于**跨面接线**，没有断言「帧到了，卡读了」。

补上的守门：

- 样式层：断言 `container-type`/`@container` **不存在**（并说明原因），`data-narrow` 由宽度算出；
- 渲染层：宽度 300 → `data-narrow="false"`；拖到 240 → `"true"` 且卡片仍绘制；
- 路由层：先成功、再 `available:false` → 快照与 `reason` 都在；
- 解析层：`a/{b => }/foo.js`、`{a/b => }/foo.js`、`d/{one => d$&}/two.js` 三条单测 + 一条真实 `git mv` 用例；
- 状态机：`MERGE_HEAD` 与 `rebase-merge` 并存 → `rebasing`；
- 接线：SSE 帧 → +1 次非强制读；顶行刷新 → +1 次强制读；按钮 `data-spinning` 在点击后为 true。

变异套件 `scripts/mutate-git.mjs` 由 37 增至 **44** 个锚点，新增的 7 条分别守 `data-narrow`、快照保留、两处刷新联动、旋转反馈、斜杠归一与 rebase 顺序；44 killed / 0 survived。

## 教训

1. **CSS containment 是布局契约，不是样式细节。** `container-type`、`contain`、`transform`、`filter` 都会改变 `position: fixed` 的参考系；为一个「按宽度隐藏文字」的小需求引入它们，代价可能是三个弹窗的位置。要按宽度分支，就写一个属性。
2. **失败的形状不止「抛错」一种。** 服务端把冷却/超时表达成 200，客户端就必须为「200 说不行」写分支和断言；只测 `catch` 等于只测一半。
3. **注释与代码不一致时，两边都要被测试钉住。** `repoStateOf` 的顺序写反能活下来，是因为没有任何用例让两种状态并存。
4. **跨面接线要有自己的断言。** 「文档说会联动」不是测试；`SSE → 卡片`、`顶行按钮 → 卡片` 各自需要一条计数断言。
