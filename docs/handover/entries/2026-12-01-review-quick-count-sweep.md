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

- **220px 列宽下筛选行更挤了。** 计数在右手按钮组里占约 22px，`.dsse-qa-filter` 可用宽度从 128px 降到 105px，第三个按钮「当前会话」在 220px 下只剩约 14px 可见。宽卡（260px 以上）不受影响。按 P3 只记不修：要真正解决得重排筛选行（换行或收纳），那是独立单元，不该塞进这次改动。
- **分母是位置数，不是快捷方式上限。** `19/20` 加上「还有 N 条没显示」是自洽的，但 20 始终指"快捷方式位 + 加号位"这 20 个格子，快捷方式本身最多 19 条。文案里写的是「共 20 个位置」，没有再解释一次，是因为卡片宽度不允许。

## 教训（补充）

6. **`mask` 在 `filter` 之后合成。** 给被遮罩的元素加 `drop-shadow`，光晕会被裁回遮罩本身的形状——而环带已经被彩条填满，于是屏幕上什么也没发光。光晕必须挂在未遮罩的祖先（这里是按钮）上。
7. **断言源码里有某个字符串，不等于它渲染出了效果。** 光晕那条断言一直是绿的，而真机上一圈平彩边；补上「光晕不在遮罩层」的断言、并用本地对照页截图确认，才把这件事钉住。
