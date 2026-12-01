---
id: R-20261201-quick-count-sweep
date: 2026-12-01
type: review
status: applied
title: 快捷方式卡片：编辑按钮旁的 n/20 计数 + 折叠时按钮上的整圈彩色流转光
packages: [ui-evolve, test, docs]
baseline: 4944 passed / 0 failed
---

# 2026-12-01 · 计数与折叠扫光

用户提了两件事：卡片折叠时看不出下面还藏了多少（原来只有底部渐隐），所以要在编辑按钮旁给一个 `n/20` 的占位计数；折叠按钮要有一道彩色流转光，提示"这里可以展开"。第二件事第一版做错了一次，返工才落地。

## 需求原文

> 目前，实际未展开的内容提示很不明显，我认为可以在编辑按钮旁边增加一个数量显示，5/20 此类，表示已有的快捷方式和总数。当有快捷方式被折叠的时候，折叠按钮会显示彩色扫光特效，提醒用户可以展开

> 你这似乎不是扫光特效，我只看到有线条在展开按钮旁边旋转

## 实现

### 计数（`packages/ui-evolve/lib/client.js`）

- `QUICK_SLOTS = QUICK_LIMIT + 1`，即 20。**分母是 20 而不是 19**：网格有 19 个快捷方式格加 1 个尾部 `+` 格，`QUICK_LIMIT` 上方原有注释已经这么写（"Nineteen rows plus the new cell, which is the twentieth position"）。
- 分子 `filled = Math.min(ordered.length, QUICK_LIMIT)`。服务端在"全部"范围下会把 19 条全局与 1 条项目合并成 20 行返回，直接用 `ordered.length` 会印出 `20/20`，而网格只画 19 格加 `+`、下面还写着"还有 1 条没显示"——分子声称占满了一个它永远到不了的天花板。封顶到 19 后，满卡读 `19/20`，隐藏项由溢出行负责说明。
- 位置在 `.dsse-qa-headend`（右手的按钮组）里、编辑按钮之前，用 `margin-left:auto` 推过去，不占新的一行。空卡不画计数：空态已经说了自己那一次话。
- 样式 `.dsse-qa-count`：10px、`tabular-nums`（数字不抖动）、`--dsw-alias-label-tertiary` 三级文字色、`user-select:none`、`cursor:default`。

### 折叠扫光（`packages/ui-evolve/lib/client.js`）

- 按钮上挂 `data-sweep="false|true"`，值为 `folded === true`。**不叫 `data-hint`**：`.dsse-recap` 已用 `data-hint` 表示"有 badge"，`.dsse-card` 已用同名表示"展开按钮已挂载"，同名不同义迟早让某个选择器命中它本不该命中的东西。
- `.dsse-qa-expand[data-sweep="true"]::before`：`inset:-2px; padding:2px` 加两层 mask 求差集得到 2px 环；`conic-gradient` 从品牌蓝 → 成功绿 → 业务紫蓝 → 回到品牌蓝，**整圈都有颜色**；`animation:dsse-qa-sweep 3s linear infinite` 转一整圈。
- 光晕在**按钮**上，不在环上：`.dsse-qa-expand[data-sweep="true"]{filter:drop-shadow(0 0 3px 品牌色)}`。写进 `::before` 会被 `mask` 裁回那 2px 环带——`mask` 在 `filter` 之后合成，环带本身已被彩条填满，屏幕上什么都不会发光。
- `@media (prefers-reduced-motion: reduce)`：只 `animation:none`，保留同一圈静态彩色环。关掉动效不等于关掉提示。
- 用 `::before` 而不是按钮自身背景，是因为按钮在编辑态下有自己的主色淡底，两套底色叠加会互相打架。

### 返工原因（第一版）

第一版 conic-gradient 只覆盖 `.1turn`–`.26turn`（约 58°），其余 `transparent`。22px 的按钮上，这读起来就是**一根短线绕着按钮转**，完全不是"彩色扫光"。

处置方式值得记：先写了 `.tmp-sweep.html`，做四个候选并排（A 整圈彩环 / B 面内光带 + 外发光 / C 彩环 + 光晕呼吸 / D 彗星头尾环），每个候选各出浅色、深色、放大 4 倍三张，用 `ego_navigate file://…` 加 `ego_screenshot` 直接看。**截图证明 B 和 D 在 22px 下仍然是一条细弧，只有 A 整圈彩色色看得出来是光环在转**，于是选 A，并把环宽从 1px 提到 2px、补 `drop-shadow`。比重启宿主试错快得多。

## 断言与反向验证

`test/client.test.mjs` 新增 16 条（全量 1180 条全绿）：

| 断言 | 变异 | 结果 |
| --- | --- | --- |
| 折叠按钮上有 `data-sweep`，折叠为 true、展开为 false | 删掉 `data-sweep` 或写死 false | KILLED |
| 一格宽时不提示、多格才提示 | `folded` 判据改成 `expandable` | KILLED |
| 计数读 `2/20`、`6/20`、`19/20` | 分母 19 / 分子不封顶 | KILLED（报 `20/20`） |
| 空卡不画计数 | 去掉 `ordered.length > 0` 守卫 | KILLED |
| 计数在按钮组里，不在筛选行 | 挪进 `.dsse-qa-filter` 容器 | KILLED |
| 环是整圈：规则内不含 `transparent` | 改回 58° 弧 | KILLED（"an arc is transparent"） |
| 按钮规则内 `drop-shadow(`（光晕必须在未遮罩的层） | 删掉按钮上的 `filter:drop-shadow` | KILLED（"no glow rule"） |
| 光晕不在被 `mask` 的伪元素上 | 把 `drop-shadow` 移回 `::before` | KILLED（"shadow sits on the masked layer"） |
| 环在按钮外侧 2px：`inset:-2px` + `padding:2px` | 改成 `-1px/1px` | KILLED |
| 环是环形不是实心：`mask-composite:exclude` | 去掉 mask | KILLED |
| 动画转一整圈：`rotate(1turn)` | 改成 `rotate(.5turn)` | KILLED |
| reduced-motion 保留静态环 | 把回退写成 `background:none` | KILLED |

反向验证脚本 `.tmp-rev-sweep.mjs` 每个变异都先断言"补丁真的改到了文件"（`patched !== original`），否则"存活"可能只是没改上。

## 门禁

- `npm run gate:fast`：**4944 passed / 0 failed**，`review-skill` 内嵌 rubric 仍与上游逐字节一致，性能预算四项全绿（真实会话 payload 18076 字节 / 上限 32768）。
- `npm run gate:mutate -- --changed`：**141 killed / 0 survived**（4 套件）。
- 首轮 `gate:fast` 曾红在 `test/tokens.test.mjs`：`--dsw-alias-state-business-secondary` 在宿主主题里不存在（`test/host-tokens.txt` 只有 `-primary`/`-tertiary`）。换成 `--dsw-alias-state-business-primary` 后通过。**新颜色一律先去 `test/host-tokens.txt` 里查，不要凭 alias 命名规律猜。**

## 审查

一次性子代理 `nine-u1`（rubric 取 `~/.dsh/skills/bounded-diff-code-review/SKILL.md` 内嵌块，7685 字节，sha256 `ec60e7f3…190f219f`；单元 = `.review/unit.diff`，176 行 2 文件）。

| 发现 | 优先级 | 处置 |
| --- | --- | --- |
| 计数器分子未按 19 个快捷方式格封顶：「19 全局 + 1 项目」合并后印 `20/20`，但网格只画 19 格加 `+`，下面仍写着"还有 1 条没显示" | P2 | **已修**：`filled = Math.min(ordered.length, QUICK_LIMIT)`，并补两条断言（`19/20` 与"还有 1 条没显示"同时成立），反向验证 KILLED |
| `drop-shadow` 与被 `mask` 的伪元素同层：`mask` 在 `filter` 之后合成，光晕被裁回 2px 环带，环看起来是平的 | P2 | **已修**：光晕移到按钮自身（`.dsse-qa-expand[data-sweep="true"]{filter:drop-shadow(…)}`），并补两条断言守住「不许回到遮罩层」 |
| 220px 列宽下计数占约 22px，第三个筛选按钮「当前会话」只剩 14px 可点 | P3 | **只记不修**：随本次改动引入，窄卡是明确支持的宽度，但调整筛选行布局属于另一个单元。见下「已知限制」 |

（`eight-u1` 本轮也审过一版，但那一版是 `data-hint` 与未封顶的旧代码，结论只作参考，未计入上表。）

## 教训

1. **CSS 动效不能只靠断言判断效果。** 断言能证明"有 conic-gradient、有 animation"，证明不了"看起来像扫光"。先做本地 HTML 对照页截图，再改宿主。
2. **分子不能超过分母所描述的天花板。** 一个永远到不了的 `20/20` 比没有计数更糟：它同时在说"满了"和"还有一条"。
3. **`data-*` 属性名一旦被复用，语义就开始泄漏。** 同一个名字在三个组件里表示三件事时，下一个选择器就会命中它没打算命中的东西。宁可给效果命名（`data-sweep`）。
4. **`client.js` 的 CSS 模板里写注释，绝对不能出现反引号**——它会把模板字面量提前闭合。本轮再次确认了这条（历史上已踩过两次）。
5. **新 token 先查 `test/host-tokens.txt`。** alias 命名有规律但没有"business-secondary"这种东西，猜出来的名字会让 `tokens.test.mjs` 直接红。

## 已知限制

- **~~220px 列宽下筛选行更挤了~~（已修）。** 上一轮按 P3 记为「只记不修：要真正解决得重排筛选行，那是独立单元」。真机验收证明它不是锦上添花——窄卡上第三个 tab 被整块裁掉。已由本轮的 `flex-wrap` 修法解决，见下文「真机暴露的新问题」。
- **分母是位置数，不是快捷方式上限。** `19/20` 加上「还有 N 条没显示」是自洽的，但 20 始终指"快捷方式位 + 加号位"这 20 个格子，快捷方式本身最多 19 条。文案里写的是「共 20 个位置」，没有再解释一次，是因为卡片宽度不允许。

## 教训（补充）

6. **`mask` 在 `filter` 之后合成。** 给被遮罩的元素加 `drop-shadow`，光晕会被裁回遮罩本身的形状——而环带已经被彩条填满，于是屏幕上什么也没发光。光晕必须挂在未遮罩的祖先（这里是按钮）上。
7. **断言源码里有某个字符串，不等于它渲染出了效果。** 光晕那条断言一直是绿的，而真机上一圈平彩边；补上「光晕不在遮罩层」的断言、并用本地对照页截图确认，才把这件事钉住。

## 追加：折叠判据改为实测行数（同日，回头修）

用户报：**"第一行没占满的情况下都还有特效显示"**。原文：

> 目前，展开按钮的扫光特效有问题——我之前描述的需求是：当有快捷方式被隐藏后，展开按钮就会显示特效，但是实际上现在第一行没占满的情况下都还有特效显示，请你看一下实际的逻辑

### 根因

上一版把"要不要折叠"判成 `drawn > QUICK_ROW_MIN`，而 `QUICK_ROW_MIN = 3` 是**最窄卡 220px 下一行的格数**（220 − 20 边框 − 20 内边距 − 2 = 178px，48px 列 + 4px 间距 → 3 列）。真实卡片宽得多，4~5 列，所以 4 个格子明明一行放得下，判据仍说"会折行"，光环就亮在一张根本没折的卡上。

一句话：**用常量近似一个布局事实，必然在某个宽度上撒谎。**

### 实现（`packages/ui-evolve/lib/client.js`）

- 判据改成实测：数网格里各格 `offsetTop` 去重后的个数，`measured = Math.max(1, tops.size)`，`rows > 1` 才算折叠。单份 `measureRows` 被首帧和观察者共同调用，两个调用点不会各自演化。
- `React.useLayoutEffect`（`afterPaint`，无 `useLayoutEffect` 时退化为 `useEffect`）在绘制前量一次；`ResizeObserver` 观察网格本身，用户拖宽监控列后重新量，行数从 2 变 1 时光环随之消失。
- **无布局不做兜底，只答它看见的**：渲染器从不布局时每个格子的 `offsetTop` 都是 0，这与"所有格子都在第一行"在 DOM 上完全同形。早先试过在这里按常量折算（`Math.ceil(cells.length / QUICK_ROW_MIN)`），结果一行四格被算成两行——正是本次要修的那个谎。最终改为"没看见第二行就回答一行"，并用一条断言把这个取舍钉住。
- 折叠按钮与网格都把同一个答案挂在 `data-foldable` 上，`data-sweep` 由 `folded` 派生。

### 断言与反向验证

测试桩：`fakeNode` 现在认 `frame.gridPerRow` / `frame.gridCells`，可以模拟"4 格 5 列"与"4 格 3 列"两种布局。夹具 `staged(cells, perRow, layout)` 里 `cells` 是**网格格数**（快捷方式 + 尾部 `+`），它据此生成同样条数的夹具数据——桩和卡片必须描述同一件事，否则断言读的是另一个东西。

新增 8 条断言：

| 断言 | 钉住什么 |
| --- | --- |
| a half-filled first row is not a fold | `staged(4, 5)` 不折叠 |
| and it does not sweep the fold button | 同上且按钮不亮 |
| the same cells in a three-wide grid do fold | `staged(4, 3)` 折叠（同样 4 格，换布局换答案） |
| and that fold is the one that sweeps | 折叠与扫光同源 |
| a renderer with no layout claims no fold it cannot see | 无布局时不凭空承诺折叠 |
| and offers no sweep for it | 同上且不亮 |
| the card registered a watcher on its own grid | 观察者确实被装上 |
| and that watcher is watching the grid itself | 且盯的是网格节点（不是任何别的元素） |
| the watcher re-measures when the grid changes size | 尺寸变化触发重量 |
| a wider grid re-measures and drops the fold / and drops the sweep with it | 拖宽后折叠与光环一起消失 |

反向验证 **5/5 全部击杀**，外加两条观察目标变异也击杀：折叠判据退回常量、网格 `data-foldable` 退回常量、`setRows(1)` 恒一行、`tops.size === 1` 读成两行、观察者根本不建、建了但 `observe` 没调、`observe` 的目标换成别的元素。

其中一条走了弯路：起初 `observed` 只断言"观察过某个东西"，而 bundle 里共有 4 处 `new ResizeObserver`（另三处在 rail、turn tail、frame），所以即使删掉折叠的观察者，收集器里依然有别人注册的目标，M5 连续两轮"存活"。改成桩按回调名 `measureRows` 认领自己的观察者、并断言观察目标就是网格节点之后才击杀。

### 审查（一次性子代理 `fold-u2`）

`patch is correct`，只有一条 [P3]：`QUICK_ROW_MIN` 与 `drawn` 在本次改动后已无人读取，而常量的文档块仍写着"超过三个格子在任何卡片上都会折行"——那正是本次判定为错的推理。已按意见删除两者（`client.js` 的常量和它在 `QuickCard` 里的派生值），只留下 `measureRows` 这一条规则。删除后 `node test/client.test.mjs` 仍是 1192 passed / 0 failed，说明它们是真正的死代码。

审查同时确认：`rows` 初值 1 的首次提交不会画出错误的一帧，因为 `afterPaint` 是 layout effect 槽位，状态更新落在绘制之前；网格 `auto-fill` + 固定 48px 轨道使 `offsetTop` 是公平的行数；`data-sweep` 与 `data-foldable` 在每一帧同源。
### 真机验收（重启宿主后，`b4496f2`）

从 remote web ui 的配对链接进入真实会话 `session-ec17785b`，收起右侧栏后读到：

| 观察 | 实测值 | 结论 |
| --- | --- | --- |
| 网格列数 | `56.65px × 3`（200px rail 下的最窄卡） | 3 列 |
| 格子 / 行数 | 4 格 → `offsetTop` 去重 2 行 | 测量生效 |
| 折叠后网格高 | `48px`（`max-height:48px`） | 只留首行 |
| 折叠后 `data-sweep` | `true`，展开后 `false` | 光环只随折叠出现 |
| 光环 | `conic-gradient(...)` + `animation: dsse-qa-sweep` | 整圈彩环在转 |
| 按钮发光 | `drop-shadow(rgb(77,107,254) 0 0 3px)` | 光晕在按钮上、不被 mask 裁掉 |
| 底部渐隐 | `::after` 26px `linear-gradient(transparent, #fbfcff)` | 渐隐生效 |
| 计数 | `3/20` | 分子分母都对 |

**半满首行不亮光环**这一条，本轮没能直接复现——当前卡在 200px rail 下就是 3 列，4 格必然两行。它的证据是测试里 `staged(4, 5)` 与 `staged(4, 3)` 的对照断言（同样 4 格、只换布局、答案不同），以及拖宽后 `ResizeObserver` 重新测量使光环消失的断言。

### 真机暴露的新问题：计数挤掉了筛选按钮

截图（`.dsse-qa`，178px 宽）显示筛选行只剩「全部 当前工作区 当」——第三个 tab 被裁在 `overflow:hidden` 里。量出来的数：

| 元素 | 宽度 |
| --- | --- |
| `.dsse-qa-head` | 178px |
| 三个 tab 需要 | 29.8 + 59.5 + 49.6 = **139.9px** |
| `.dsse-qa-headend`（计数 + 两个按钮） | **69.2px** |

两者相加 209px，超出 31px，而 `.dsse-qa-filter` 是 `overflow:hidden`，被裁掉的正好是最后一个 tab。上一轮审查把「220px 窄卡下计数占约 22px，筛选行从 128px 降到 105px」记为 P3 只记不修——**它当时就是对的，我判断错了优先级**。

### 修法（`packages/ui-evolve/lib/client.js`）

第一次的修法**不成立**，记在这里因为它看起来完全合理：把计数移出 `.dsse-qa-headend`，成为头部与网格之间的独立一行（`display:block;margin:0 0 6px;text-align:right`）。理由写的是「按钮组回到 47px，三个 tab 拿回全部 178px」。

用本地复刻页量了一遍就否掉了：178px 里三个 tab 需 141px、两个图标按钮 46px、间距 4px = **191px**，把计数挪走只减了 22px，仍然超出 13px，第三个 tab 依旧被 `overflow:hidden` 裁掉（复刻页实测 `filterW:128`、`filterScroll:141`、`clipped:true`）。

真正的修法是让头部换行：

- `.dsse-qa-head` 加 `flex-wrap:wrap`、行间距 `gap:2px 4px`。三个 tab 因此拿回完整的 141px，永远不被裁。
- 计数留在 `.dsse-qa-headend`（它是卡片的状态，不是筛选行的第四个范围），改成 `flex:0 0 auto;margin-right:1px`。
- 窄卡（178px）上按钮组落到第二行，头部高 43px；宽卡（438px）一行放得下，头部仍是 22px。**只有最窄的那一档多一行，而不是所有卡片都多一行。**
- 空卡仍然不画计数（`ordered.length > 0` 才渲染），空态不重复说话。

复刻页实测（`file:///…/.tmp-head2.html`）：

| 卡片宽 | 头部高 | 筛选区宽 | 需要 | 裁切 | 按钮组同行 |
| --- | --- | --- | --- | --- | --- |
| 178px | 43px | 142px | 142px | 否 | 否（第二行） |
| 438px | 22px | 142px | 142px | 否 | 是 |

### 断言与反向验证

- 三条断言，每一条都钉在本补丁真正改过的规则上：`the count sits in the button group`（`.dsse-qa-headend` 里有 `data-count`）、`the head wraps instead of clipping the filter`（正则读 `.dsse-qa-head{…}` 断言 `flex-wrap:\s*wrap`）、`and the count cannot be squeezed`（正则读 `.dsse-qa-count{…}` 断言 `flex:\s*0\s*0\s*auto`）。
- 第三条最初钉的是 `.dsse-qa-filter` 的 `min-width:0`，审查指出**那条规则本补丁根本没碰**（HEAD 上就是那样），所以它在改动前也是绿的，测不到本补丁的任何回归；而且名字说反了——`min-width:0` 是允许收缩，不是保持满宽。已改为钉 `flex:0 0 auto`，那才是本补丁在 `.dsse-qa-count` 上加的东西。
- `node test/client.test.mjs`：**1194 passed / 0 failed**。
- 反向验证 **3/3 击杀**：头部不换行（`FAIL the head wraps instead of clipping the filter — display:flex;align-items:center;gap:4px;…`）、计数离开按钮组（`FAIL the card counts the shortcuts it holds — 0`）、计数丢掉 `flex:0 0 auto`（`FAIL and the count cannot be squeezed — margin-right:1px;font:inherit;…`）。
- `gate:fast` PASS；`gate:mutate --changed` 141 killed / 0 survived / 0 not applied / 0 crashed（4 套件）。
- 第 4 个变异（`gap:2px 4px` → `gap:4px`，只把行间距从 2px 提到 4px）**存活，且它是等价变异**：换行能力来自 `flex-wrap`，行间距只决定两行之间留多少空隙，不影响「能不能换行」这个判据。真正该被杀的是「不换行」（M1，已击杀），不是「换行后间距多少」。把它记在这里，是为了让下一个看到 3/4 的人知道这不是漏网。

### 教训

15. **「只是变窄」和「消失」不是一回事。** P3 当时写的是「按钮只剩约 14px 可点」，真机上它直接整块被裁掉了。窄容器里的空间预算必须按「最小可用宽度」算，不能按「还看得见一点」算。
18. **钉在没改过的规则上的断言是假护栏。** 第三条断言原本查 `.dsse-qa-filter` 的 `min-width:0`，那条规则 HEAD 上就是那样，本补丁没碰过——它在改动前也全绿，所以它既不能证明修复有效，也不能拦住回归。**一条新断言必须能指出「本补丁的哪一行改了它才会红」**，指不出来就说明它在测别人的代码。

### 真机复验（重启后，`d7009f4`）

宿主重启，经配对链接 `http://172.30.203.21:19387/pair-app` 进入真实对话（`session-ec17785b-c68b-4f24-875b-19c4578ebeb4`），`Ctrl+Shift+B` 收起右侧栏让 rail 出现。rail 200px、卡片 178px。

| 项 | 实测 |
| --- | --- |
| 头部高 | **43px**（两行），宽 178px |
| 筛选区宽 / 需要 | **140.9 / 141**，`scrollWidth === clientWidth`，未裁切 |
| 三个 tab 右边界 | 全部 ≤ 容器右边界 1205.9（最后一个正好贴齐） |
| 计数 | `3/20`，与两个按钮同在第二行 |
| 折叠态 | `data-expanded="false"`、网格高 48、`data-sweep="true"`、`conic-gradient` + `dsse-qa-sweep` |
| 展开后 | `data-expanded="true"`、网格高 100、`data-sweep="false"`、label「收起快捷操作」 |
| 「当前会话」筛选 | 只余 1 格 `qa_f957ce60c9fc`（本会话所建），切回「全部」3 格、计数回 `3/20` |

截图（`.dsse-qa`，178×106 与 178×158）确认：三个 tab 同一行完整可读、计数与两个图标按钮在第二行、折叠态外圈是彩色光环而不是一条线。

一个观察，不是缺陷：切筛选后要等一次往返（实测约 1~2.5s）才更新网格，因为切换筛选现在会重新向服务端取数而不是本地裁剪。这正是上一轮 `onFilter` 修复的代价，换来的是「本会话」筛选真正可用。
16. **真机截图的第一个价值是暴露你没在测的东西。** 折叠与光环全部按预期工作，问题出在上一轮已经知道、却被我降级为 P3 的那一处。审查意见里被记为「只记不修」的项，应该在真机验收时逐条回看。
### 门禁（最终）

- `node test/client.test.mjs`：1194 passed / 0 failed
- `gate:fast`：PASS（含性能预算与 token 校验）
- `gate:mutate --changed`：141 killed / 0 survived / 0 not applied / 0 crashed（4 个套件）

### 教训

8. **布局事实只能在渲染后量，不能从样式推。** 列数由宽度、`minmax`、间距共同决定，任何静态换算都只是某一个宽度下的特例。
9. **测试桩不提供布局时，新分支永远不会被执行。** 这次给桩补上 `gridPerRow`/`gridCells`，否则"半满首行"这个 case 在测试里根本不存在，断言只会全绿。
10. **变异锚点必须落在真正被执行的代码上。** 起初有一条变异改的是注释里的字符串，还有一条只命中两处属性中的一处，两者都"存活"了一轮——被改的代码根本没跑。
11. **夹具有几个格子，卡片就得有几条数据。** 早先把 `gridCells: 4` 喂给桩、卡片却只有 3 条快捷方式，`drawn` 读到 3，断言与测量在两个不同的世界上对话，改了半天都不动。
12. **"等价的变异"要能说清为什么等价。** 有一条变异把观察者换成 `undefined`，看似删除了注册，实际是让构造抛错——那是崩溃，不是存活；真正该被击杀的是"建了但没 observe"和"observe 了别的元素"。
13. **`globalThis` 上的桩会跨用例泄漏。** ResizeObserver 当初装到全局上且从不卸载，后开的 boot 会把观察者登记进前一个 boot 的收集器，`seen` 一路涨到 21 却没人发现。改成由 renderer 作用域持有、作为 `new Function` 的形参注入。
14. **连续两轮改完没变化，就该放探针，而不是继续猜。** 这次定位靠的就是在 `measureRows` 里打印 `tops`/`rows`，一次看到"tops 是 1 而 rows 是 2"，才停止盲改。
