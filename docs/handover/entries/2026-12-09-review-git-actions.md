---
id: R-20261209-git-actions
date: 2026-12-09
type: review
status: closed
title: docs/43 Stage 1–4 独立审查：8 单元，1 P1 + 12 P2 全修，7 条 P3 只记
packages: [ui-evolve, test, scripts]
baseline: gate:fast 6381 passed / 0 failed；gate:mutate --changed 9 套 0 逃逸（594.3s）
---

# 2026-12-09 · Git 写操作与独立审查：独立审查记录

- **方式**：`bounded-diff-code-review` + **8 个一次性**独立子代理（并发 ≤3，每完成一个补位，每单元新派、不复用）；Codex rubric 逐字粘贴，单元只给行范围/excerpt 与一句契约。
- **单元**：U1 写引擎安全层（`git-actions.js` 1–460）、U2 写引擎变更层（461–903）、U3 审查子代理（`git-review.js`）、U4 七条路由与宿主接线（`api.js`/`index.js`/`git-overview.js`/`package.json`）、U5 客户端交互（`client.js` JS）、U6 弹层 CSS、U7 两个新测试套件、U8 变异与门禁脚本。
- **结论**：`patch is correct` ×3（U6/U7/U8），`patch is incorrect` ×5（U1–U5）——共 **1 P1 + 12 P2 + 11 P3**；P1/P2 **全部修复并逐条补断言**，随后重跑两套门禁全绿。

## 修复清单

| # | 单元 | 问题 | 处置 |
| --- | --- | --- | --- |
| 1 | U3 | **P1** 审查会话槽位在 `await readOverview` 之后才写入，读期间的两次点击都会通过 `running` 检查、各起一个子代理，且第二条记录会让第一条从 `dispose` 里消失 | 槽位在读取**之前**占位（`reserved` 记录），读失败/无变更统一 `release()`；用一个延迟 `readOverview` 的并发用例锁死，并加变异锚点 |
| 2 | U5 | 页脚「审查变更 / 推送 N 个提交」的拒绝写进 `panelError`，而它只在弹窗里渲染 → 无任何反馈 | 新增 `fail()`：无弹窗走卡片自身的 `say()`；补「页脚拒绝显示在卡上」用例 |
| 3 | U5 | `onChanged` 从未在 `GitTopCard` 的渲染点传入 → 写成功后要等 15s 兜底轮询 | 渲染点传 `onChanged: () => setGitRefresh(+1)`；补「推送落地后带 `refresh=1` 重读」用例 |
| 4 | U5 | `switchTo` 没有在途守卫，分支行在写入期间仍可点，可能并发 checkout 并让旧答案覆盖新面板 | 入口补 `write !== ''` 守卫；行在 busy 时 `tabIndex=-1` + `aria-disabled` + 点击短路 |
| 5 | U4 | 会话工作目录解析为空字符串时仍把 `''` 交给引擎，git 会在宿主进程自身目录里跑 | `gitBranches`/`writeAndRefresh`/`gitCommitMessage` 统一回 `NO_WORKSPACE` |
| 6 | U3 | rubric 读取失败从 `start()` 抛出（`setTimeout` 泄漏），不是结构化拒绝 | 包进 try/catch，返回 `RUBRIC_UNAVAILABLE` |
| 7 | U3 | 工具限制在子代理无 scoped `tools` 时回退到宿主根 `tools`，可能把 `write` 从主会话摘掉 | 只用 `agent.ctx.tools`；缺失时记日志、由 persona 承担只读约束 |
| 8 | U1 | `listBranches` 在**过滤后**的列表里找 current，搜索不到当前分支时把 attached HEAD 报成 detached，并多跑两次 `rev-parse` | current 改从全量解析结果判定；补「搜索时不误判 detached」用例 + 变异锚点 |
| 9 | U2 | `status` 失败被当成干净树，脏树门禁与 stash 往返都被跳过 | `isDirty` 返回 `null`，切换回 `STATUS_FAILED`；补用例 + 变异锚点 |
| 10 | U2 | 巨型 patch 撑爆 1MB buffer 时 `diff` 失败，`hasChanges` 被判成 false，明明有暂存却说「没有可提交的变更」 | `hasChanges` 改由 `git status` 判定，diff 只作上下文；补用例 + 变异锚点 |
| 11 | U2 | 调用方取消与 15s 超时共用一个 controller，取消被报成 `TIMEOUT` | 加 `timedOut` 标志区分 `CANCELLED`；补用例 + 变异锚点 |
| 12 | U7 | 分支名非法表漏了 `^`、控制字符、DEL（validator 本身已拒绝，是覆盖缺口） | 补三行表项 |
| 13 | U7 | 「当前分支置顶」的夹具里当前行本来就在首位，断言测不出排序 | 把当前行放到第二行，断言不变 |

## P3（只记不修）

1. `mapPushError`：注释说 auth 应优先于 timeout，代码先判 timeout（`GIT_TERMINAL_PROMPT=0` 下超时+鉴权同时出现几乎不可达）。
2. `createBranch`：`switch -c` 失败一律 `CREATE_FAILED`，未复用 `checkoutBranch` 的 `LOCK_CONTENTION`/`TIMEOUT` 映射。
3. `git-review.start` 的 JSDoc 写了 `request.log`，实现只用构造时的 `this.log`。
4. `.dsse-git-primary:hover` 与 `:disabled` 同权重，悬停禁用按钮会回到 `.9` 透明度。
5. `git-review.test` 的 deny 列表长度断言用 `DENY_TOOLS.length` 自比，属同义反复；`write`/`subagent` 两条 `includes` 才是真守门。
6. `git-actions.test` 的真实仓库继承机器全局 git config（`commit.gpgsign`/`core.hooksPath` 会拖慢或阻塞）；本机无该配置，未改。
7. `client.test` 的「三个动作」用 `includes('推送')` 判，`推送` 是 `提交并推送` 的子串（`提交` 按钮缺失时仍绿）。

## 复核

- 修复后的 delta 只喂上一轮发现清单与修复 diff，**新增/改动断言逐条对应上表**；未再派第 3 轮。
- `npm run gate:fast`：6381 passed / 0 failed；`npm run gate:mutate -- --changed`：9 套 0 逃逸，`mutate-git-actions` 22/22、`mutate-git` 53/53。
