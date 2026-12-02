---
id: S-20261202-repeat-budget
date: 2026-12-02
type: status
status: applied
title: 第二期落地：命令/脚本重复提醒、跨环境形状识别、快捷方式预算分流
packages: [ui-evolve, test, scripts, docs]
baseline: 5155 passed / 0 failed → 5164 passed / 0 failed
---

# 2026-12-02 · 第二期状态

## 已完成

| 面 | 落地 | 证据 |
| --- | --- | --- |
| 识别 | `isCommandCall` 参数形状优先、工具名词元兜底；`normalizeCommand`；`scriptNameOf` | `test/command-shortcuts.test.mjs`（114 断言） |
| 计数 | 每轮 `commandCounts` + `scriptCounts`；命令优先于脚本；阈值 2；`view().repeats` | 同上 + 逐字节稳定性断言 |
| 意图 | `wantsShortcut`（否定/疑问守卫、分句边界、中英分开） | 同上表驱动 |
| 提示 | `shortcutHint()` 纯函数：建议带已有 > 用户已要求 > 有重复 > 有交付 > 空 | 优先级与文案断言 |
| 落点 | 用户栏（≤3/轮，`scope: project`）与灰带（≤2/轮）双路径，互不吃预算；重复不扣额度 | 工具套件 + 两条 `counts` 断言 |
| 变异 | 15 个新锚点，`quick-actions-tool.js` 首次进入变异覆盖 | `203 killed / 0 survived / 0 not applied / 0 crashed` |

## 数字

- `npm run gate:fast`：**5164 passed / 0 failed**（第一期 5050 → 本期 5164）
- perf 六项与改前一致：`payload-real` 18,076 / 32,768 B；`payload-ceiling` 60,934 / 81,920 B；`elapsed-real` 3.5 / 200 ms；`state-file-bytes` 41,941 / 65,536 B
- 新提示正文 ~330 字符（预算 ≤480 字符 ≈ 120 token），**一步一渲染**，故按步计成本
- 审查：6 单元 + 1 轮复核，5 P2 修复，1 P3 只记（`R-20261202-repeat-budget`）

## 未闭环

1. **真机验收**（宿主已于 11:29 重启，`verify:live` 200）：**已验 5 项，剩 1 项**，见下节 §真机证据。
   原本要看的四件事——
   - 重复命令跑两次后，模型在**写最终答复那一步**是否真的看到提醒；
   - 同轮用户说「把这个存成快捷方式」→ `/quick-actions` 的用户段 +1 且 `agent` 段不变；
   - 用户没说 → 只有 `agent` 段 +1；
   - 灰带观感（展开后的灰格、`new` 点、固化菜单、编辑态删除按钮）人眼看一次。
2. **P3 收尾：已全部闭环（2026-12-02 晚）**，见 §P3 收尾。修复本身又过了一轮 2 单元审查
   （1 P2 + 3 P3，全是"断言不会失败"，已修并逐条证明会红），记录见 `R-20261202-p3-round`。
3. **文案总收尾**：用户明确留到最后统一改（`docs/33`、工具描述、提示正文的中英一致性）。

## 真机证据（2026-12-02 11:30，重启后）

会话 `session-38bacb3f`，轮次 12，工具调用 185。

| # | 验的什么 | 结果 |
| --- | --- | --- |
| 1 | 重复是否真的触发提醒 | ✅ 同一脚本连跑两次后，**模型自己的下一步上下文**里出现了：`This turn ran .tmp-live-probe.mjs more than once. Repeats are usually just this turn's loop…` |
| 2 | 脚本分支的形态 | ✅ 报的是 basename（`.tmp-live-probe.mjs`），且**没有次数**——正是 P2 修复后的形状，两次调用的参数不同（一次带参数、一次不带）仍然合成一个脚本键 |
| 3 | 是否进了 `/panel` 载荷 | ✅ `payload carries "repeats": false`（`/panel` 6,266 B，键集合与改前一致） |
| 4 | 计数没有被 `slice(-8)` 限制 | ✅ 读取时 `commands` 里**已经看不到**那两次调用（后面又跑了 8 条以上），提醒仍点名了它——整轮计数与展示列表是分开的，正是设计要的 |
| 5 | 快捷方式段未被污染 | ✅ `quick-actions`：用户段 3 条（global 1 + project 2），`agent:{items:[],cap:5}` |
| 6 | 工具是否真的在模型目录里 | ✅ 会话记录的 `request/context` 里有 `{"name":"create_shortcut","tokens":519/551/499/499}`，4 条 |

**当时记为"没验到"的一条，当晚已验**（见下节）。当时的判断是「本 agent 的调用面没有 `create_shortcut`」——**这个判断是错的**，
纠正记录在同一节的末尾。

## P3 收尾（2026-12-02 晚，`eef5527` + `4b28981`）

| P3 | 修法 |
| --- | --- |
| 意图守卫距离有界 | 改成按**分句前缀**判否定/疑问，去掉长度阈值 |
| FIFO 按墙钟 `at` | 一律按**插入位置**：读侧不排序、重复建议移到队尾、展示按位置倒序 |
| `readShortcutEntry` 无 trim | 读到就 trim，trim 后为空则丢弃 |
| `agent/disposed` 不清预算 | 与 `speeds.forget` 同点清空两套 Map（并有断言证明移除即红） |
| `no-strip` 文案不准 | 拆出 `no-session`，两种原因各说各的 |
| 省略 `icon` 时固化跳变 | 写入时就定成 `KIND_ICONS[kind][0]` |
| 死重断言 | 改为断言另一套预算计数仍为 0 |
| `docs/30` §7.2 旧规则、原型按 `/` 保留值 | 校验表改为"非空 + 无行终止符"，原型改为"只拒多行" |

数字：`gate:fast` **5177 passed / 0 failed**；变异 `language-and-files` **205/205**、
`persistence` **74/74**，全部 0 survived / 0 not applied / 0 crashed。

仍未闭环的只有两件：**真机写入那一下**（见上节末段，需要一次自然使用或你手动验一句）与
**文案总收尾**（用户明确留到最后）。

## 真机证据（第二轮，17:30 重启后）

宿主重启加载 P3 版本后，同一会话（`session-38bacb3f`，轮 14）复验：

| # | 验的什么 | 结果 |
| --- | --- | --- |
| 1 | 提示链路是否仍工作 | ✅ 同一条 `verify-live` 命令跑两次后，模型下一步上下文里再次出现提醒（**command** 分支，报的是整条命令） |
| 2 | 分句守卫是否误判本轮开场白 | ✅ 「目前已经重启」判为"没要求"，所以提醒照常发布——守卫若误判为 true，这句提醒会被静默吞掉 |
| 3 | 快捷方式段与用户栏 | ✅ `quick-actions` 200：用户段仍 3 条（global 1 + project 2），`agent:{items:[],cap:5}` |
| 4 | `/panel` 载荷 | ✅ 6,686 B，键集合不变，仍不含 `repeats` |

**没有 HTTP 观测面能区分新旧构建**：本轮改动（分句守卫、插入序、trim、`no-session`）都不暴露在路由上，
所以第 1 项只能证明链路在重启后正常，不能证明宿主加载的是新模块——后者由「git 干净 + 宿主已重启 +
ESM 不缓存旧文件」推断。

## 真机证据（第三轮，18:58 写入实测）

**结论先说：写入本来就能用，不需要新会话。** 前两轮把「没试过」写成了「不可用」，是错的。

| # | 验的什么 | 结果 |
| --- | --- | --- |
| 1 | `create_shortcut` 是否真的可调用 | ✅ 直接调用成功：`Suggested "Gate fast" as a command shortcut…` |
| 2 | 落点（本轮没有被要求） | ✅ 灰带 +1：`{id:s_7b36b1, kind:command, name:"Gate fast", value:"npm run gate:fast", icon:"play", seen:false}` |
| 3 | 用户快捷栏是否被污染 | ✅ 仍是 3 条（`global:test` / `project:新会话` / `project:test`），一条没动 |
| 4 | 显式 `icon` 是否原样保留 | ✅ `icon:"play"`（P3 的"写入时定死图标"没有覆盖调用方给的值） |
| 5 | `seen` 初值 | ✅ `false`，所以灰带该亮 `new` 点 |

**为什么此前误判**：`ops_discover_tools('select:create_shortcut')` 返回
`No allowed, implemented capability matched`，我把「这个工具搜不到」当成了「这个工具不存在」。
它只搜索 OPS 自己的能力面，插件通过 `ctx.tools.register` 注册的工具根本不在那个索引里。
对照证据当时就有：同一次 `ctx.inject(['tools'])` 里注册的 `report_output_files` 一直出现在工具表里，
而 `create_shortcut` 与它只差一行 `agentShortcuts` 判断。**判定"有没有某个工具"只能靠实测调用**，
不能靠某个发现接口的负结果。

**仍差的一条**：`asked` 为真时的用户栏落点。判据——在新一轮里说「把 npm run gate:fast 存成快捷方式」，
用户段应 3 → 4 且灰带不变。
