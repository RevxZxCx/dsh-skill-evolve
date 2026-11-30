---
id: R-20261130-quick-dialog-css
date: 2026-11-30
type: review
status: applied
title: 快捷方式弹窗 22 个类零样式 + 项目键恒为空——真机截图驱动的两处修复
packages: [ui-evolve, test, docs]
baseline: 4853 passed / 0 failed（本次提交后 4867）
---

# 2026-11-30 · 快捷方式弹窗样式与项目作用域定位

## 真机证据（用户 m04492）

用户从 remote web ui 的配对链接打开 `http://172.30.203.21:19387/pair-app`，截图显示新增快捷方式窗口：**图标网格溢出弹窗左边界**（`78c74ed285c5…f789bb`）。这是本仓库第一次在 ego 浏览器里成功截到真机画面——此前 `ego_screenshot` 与 CDP 在本机一律超时。

## 缺陷一：弹窗的 22 个类名，样式表里一条规则都没有

`packages/ui-evolve/lib/client.js` 的 `QuickDialog`（`client.js:2483`）写出 22 个 `dsse-quick-*` 类名，而 `const CSS = \`` 模板里**零定义**；同批的快捷卡片有 17 条 `.dsse-qa-*` 规则。于是整个弹窗是浏览器默认样式：图标按钮是行内元素、按文字基线排，换行后从容器左边界外开始；三种类型按钮和标签挤在同一基线；两张作用域卡片只剩裸文字。

这不是"功能没做"，是**少写了一整段样式**，而没有任何断言问过「组件写出的类名，样式表里有没有」。

### 修复

在卡片样式段之后补 22 个类的规则，约定与卡片一致：只用宿主 token、每个都带兜底色、注释用中文写理由。关键几条：

- `.dsse-quick-icons{display:grid;grid-template-columns:repeat(auto-fill,minmax(34px,1fr));grid-auto-rows:34px}`——固定行高，免得没有 SVG 的坏图标撑高整行；
- `.dsse-quick-field{display:flex;flex-direction:column}`——标签在上、控件在下，不再同基线；
- `.dsse-quick-scope{display:grid;grid-template-columns:1fr 1fr}`——两张作用域卡片等宽并排。

### 断言（`test/client.test.mjs`，6 条）

对样式表**文本**断言（mock DOM 不解析 CSS，这正是监控栏那组断言的同一理由）：样式模板可定位；组件写出的类名 ≥20；**每一个类名都必须有一条以它开头的规则**；图标区是 grid；列定义可换行；字段是纵向。

### 两个真坑

1. **CSS 注释里绝对不能出现反引号。** 初版注释里写了 `QuickDialog`、`.dsse-quick-`、`.dsse-qa-cell .dsse-icon` 三处反引号，把模板字符串提前闭合，报 `Unexpected identifier 'QuickDialog'`，随后报 `quick is not defined`（截断后的裸标识符）。排查绕了一圈（怀疑保留字、怀疑 boot 的 eval 帧），最后靠 `git checkout` 回到 HEAD 得到 1152/0 才确认是自己引入的，再用 `body.match(/`/g)` 定位。**同 `docs/33` 的同类教训：反引号是模版字符串的地雷。**
2. **原始正则 `[.]cls[{:, .]` 会误判。** 它能匹配 `.dsse-quick-foot .dsse-btn`（后代选择器）和选择器列表，于是删掉 `.dsse-quick-foot` / `.dsse-quick-tabs` 自身规则时断言仍然绿——**5 个变异里 2 个存活**。改为要求类名出现在规则起点：`(?:^|[},/\n*])\s*[.]cls\s*[{,]`，重跑 **7/7 全部变红**。

## 缺陷二：项目作用域永远命中不了（`projectKey: ""`）

真机 `/api/ui-evolve/panel` 返回 `"quickActions":{"global":0,"project":0,"projectKey":""}`，而磁盘上确有 1 条项目域快捷方式（`car-4d6cc756` / `烧录APM32`）。

### 定因

`packages/ui-evolve/lib/index.js:1079` 的 `cwdFor` → `workspaceFor` 只读 `agent?.session?.header?.cwd`。宿主 `dsh-session` 的 `prepare()` 是：

```js
const header = { version: 4, id: sessionId, createdAt: …,
  ...meta?.cwd === void 0 ? {} : { cwd: meta.cwd }, … }
```

**`cwd` 是条件写入的可选字段**——创建者没传 `meta.cwd`，header 里就没有这个键。而宿主自己维护的是另一个权威来源：`dsh-working-directory` 的 `WorkingDirectoryService`（`ctx.workingDirectory`），注释写明「One owner for each Session's effective directory」，`get(session)` 读已提交的投影（无文件 I/O），会跟随会话里执行过的 `cd`，并把部署默认目录作为兜底。

我们用 header 绕过了它。于是所有不是自己创建、或创建时没带 cwd 的会话，项目域一律解析成空键。

### 修复

`workspaceFor` 改为**先问 `service('workingDirectory')?.get(session)`**，取到非空串就用它；服务缺席、抛错或回答空串时回退 header。`workingDirectory` **不写进 `inject`**——缺这个服务的 profile 仍然要有面板，这与 `skillEvolve` 的处理一致。

### 断言（`test/index.test.mjs`，4 条）

构造一个 header **没有 cwd** 的 agent，`provide('workingDirectory', …)` 后 `/panel` 必须报出宿主给的目录、且 `quickActions.projectKey` 非空；撤掉服务后回退 header 的值；挂一个返回空串的服务时**不得**把空串当目录（必须回退 header）。

### 变异（4/4 全杀）

| 变异 | 结果 |
| --- | --- |
| 只读 header（回旧代码） | KILLED |
| 宿主回答空串也直接采信 | KILLED（补了回退用例之后；补之前**存活**） |
| 服务存在也不问它 | KILLED |
| 去掉 header 回退 | KILLED |

**教训：给回退路径写断言，必须让被回退的那一侧有值**，否则「回退成功」和「什么都没答」两种情况都报绿。

## 测试替身与宿主不一致（为什么单测一直没抓到）

`test/*.mjs` 里 8 处 fake agent 全部手写 `header: { id, cwd, … }`，永远带 cwd。**替身比被替身的东西更宽松，测试就会替缺陷背书。** 本轮两条断言都改为按宿主的真实约定构造：缺 `cwd` 的 header、以及一个真正提供 `workingDirectory` 的 ctx。

## 流程记录

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| B1 排假故障 | ✅ | 真机 `/panel` + 截图 + 磁盘数据三方对照 |
| B2 最小失败复现 | ✅ | 先写断言，红：`cwd: null` / `projectKey: ""` / 22 个类无规则 |
| B3 定因横扫 | ✅ | 读宿主 `dsh-session` / `dsh-working-directory` 源码确认语义 |
| B4 反向验证 | ✅ | 样式 7/7、目录 4/4 变异全杀 |
| gate:fast | ✅ | 全量通过，性能预算全部达标 |
| 第 6 步审查 | 见下 | 一次性子代理 + `bounded-diff-code-review` + `docs/31` 模版 |

## 第 6 步审查结果（第四轮：delta 复核）

审查按三单元并行派发一次性子代理，单元 1（`client.js` 样式）与单元 3（两条测试）各报 1 个 P1，单元 2（目录解析）报 1 个 P2，整体结论 `patch is incorrect`。上一轮（限流中断）的子代理全部作废，未复用。

修完后按 `bounded-diff-code-review` 的 delta 规则再派一个子代理，**只喂增量 diff**，结论仍是 `patch is incorrect`。它抓到四条，全部核实为真：

| 严重度 | 位置 | 发现 |
| --- | --- | --- |
| P1 | `test/index.test.mjs` | 路径字面量少写一个反斜杠：`'F:\dsh-plugin\dsh-skill-evolve'` 的实际值是 `"F:dsh-plugindsh-skill-evolve"`，`'F:\from-the-header'` 实际是换页符加 `rom-the-header`。断言能过，只因为两侧同样错 |
| P1 | `test/client.test.mjs` | 锚点缺失时 `sheet` 为 `null`、`css` 是空串，22 个类全部被判「无样式」，同一个根因被报 5 次 |
| P2 | `test/index.test.mjs` | `projectKey.length > 0` 锁不住回归：改回读 header 时键仍非空 |
| P2 | `packages/skill-evolve/lib/index.js` | 同形缺陷漏改，`workspaceFor` 仍只读 `header.cwd` |

我此前对空 id 路径的论证也被指出有事实错误：`quickActionCounts(deps, cwd)` 在 `readPanel` 函数体里，**不在** `viewOf` 内，所以「空 id 不可达」不成立。

修复后：路径改为双反斜杠；`projectKey` 断言改用 `projectKeyFor(cwd)` 的真实派生值并断言它与 header 派生的键不同；`sheet === null` 时整块跳过；`skill-evolve` 侧改为同一套「宿主服务优先、header 兜底」。

**教训：字符串转义造成的错误是静默的。**两侧同样错时断言照样通过，只有拿真实函数算期望值才能发现。测试里凡是路径字面量，一律双写反斜杠，并用真实实现计算期望值而不是手工重算。

## 变异门禁里发现的既有问题

`npm run gate:mutate -- --changed` 本轮暴露了两个**先前就损坏**的脚本，与本次改动无关：

- `scripts/mutate-outcome.mjs:18` 写 `const LIB = 'lib/outcome.js'`
- `scripts/mutate-result-shape.mjs` 若干条写 `file: 'lib/evidence.js'`

包拆分后文件已在 `packages/core/lib/`、`packages/skill-evolve/lib/`，裸 `lib/` 路径一律 ENOENT，两个套件从拆分起就没真正跑过。修好后分别 `17 killed / 0 survived` 与 `5 killed / 0 survived`。

另有一条**先前就存活**的变异 `inlined usableRect checks only the horizontal pair`：`mutate-bundle.mjs` 只跑名称含 `gutter` 的套件，而该函数的守卫逻辑在 `client.js` 内联副本里，没有行为测试覆盖。已在 `test/client.test.mjs` 补 4 条针对内联副本的断言。

**教训：变异门禁报 FAIL 时先分清是「新变异存活」还是「老旧脚本根本跑不起来」。后者会伪装成门禁通过，因为它从未产生过任何杀伤记录。**
