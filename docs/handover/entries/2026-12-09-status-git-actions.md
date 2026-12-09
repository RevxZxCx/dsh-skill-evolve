---
id: S-20261209-git-actions
date: 2026-12-09
type: status
status: implemented
title: Git 卡分支管理、提交推送与独立 Codex 审查子代理落地（docs/43 Stage 1–4）
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 6381 passed / 0 failed（58 套）；gate:mutate --changed 9 套 0 逃逸（594.3s）；mutate-git 53、mutate-git-actions 22 锚点全杀
pending_verify: 四项点击走查未完成——配对浏览器里右侧栏固定展开，监控列被 `sidebarOpen()` 门控隐藏（`--dsse-monitor-reserve` 归 0），HEAD 版本同样如此；已完成的活体验证见下
---

# 2026-12-09 · Git 写操作与独立审查落地

按 [`docs/43`](../../43-ui-evolve-Git分支管理与提交推送及子代理审查方案.md) §6 的 Stage 1–4 完成：Git 卡不再把指令写进主对话草稿，分支、提交、推送与审查都成为卡片自己的动作。

## 内容

- **写引擎 `lib/git-actions.js`（新）**：`validateBranchName` 逐条对齐 `git check-ref-format`；`gitEnv` 读写入不同环境（读带 `GIT_OPTIONAL_LOCKS=0`，写允许取锁，`GIT_TERMINAL_PROMPT=0`，并清掉 `GIT_DIR`/`GIT_INDEX_FILE` 等重定向）；`shell:false` + argv 数组；按仓库串行锁；脏树切换走 `stash push -u → switch → pop`，pop 冲突保留 stash 并回 `STASH_RECOVERY_REQUIRED`；`status` 读不到时拒绝切换（`STATUS_FAILED`）；提交走 `commit -F -`（stdin），空暂存不调模型，提交成功但推送失败回 `{ committed:true, pushed:false, pushError }`；无 upstream 自动 `push -u`。
- **审查引擎 `lib/git-review.js`（新）**：`provider:'spawn'` + `delivery:'caller'`，拒绝 `inheritsParentContext`；persona 挂 `deployment:persona-prefix`；工具拒写；干净树 `NOTHING_TO_REVIEW`；**会话槽位在异步读工作区之前占位**，读期间的第二次点击只开一个子代理；`dispose` 中止在途子代理。
- **资产 `assets/codex-review-rubric.md`（新）**：与 `docs/31` 内嵌 rubric 逐字节一致（7685 B，sha256 `ec60e7f3…`），`package.json` 的 `files` 加 `assets/**`。
- **路由 `api.js`**：`/git/branches`（GET）与 `checkout`/`branch`/`commit-message`/`commit`/`push`/`review`（POST）七条；会话只来自 query/body 并过 `SAFE_SESSION`；拒绝一律 200 + `data.ok:false`；HEAD 只探活。`index.js` 负责按会话解析工作目录、写后失效概览缓存、无工作目录回 `NO_WORKSPACE`，并注册 teardown。
- **前端 `client.js`**：分支浮层（打开时才读 `/git/branches`，200ms 防抖，可搜索/复制/新建）、脏树确认弹窗、提交或推送弹窗（当前分支/新建、`包含未暂存变更`、`✨ AI 生成`、推送/提交并推送/提交）、页脚「审查变更」；忙碌时全部控件禁用且弹窗不可关；AI 草稿在改写或改范围时退役；审查运行期只读 `/activity` 直到终态；写成功后 `onChanged` 立刻强制重读卡片。
- **`git-overview.invalidate`** 同时清掉在途探测，写后不会马上读到旧快照。

## 门禁

- `npm run gate:fast`：**6381 passed / 0 failed**（58 套），`gutter-drift` 21、`registration` 56、`docs` 74 全绿；`perf-budget` 退出码 0（`payload-real-session` 18,076 B、`state-file-bytes` 41,941 B 未变）——`/panel` 与 SSE 零新增。
- `npm run gate:mutate -- --changed`：**9 套 0 逃逸**（594.3s）；`mutate-git-actions` **22 锚点 22 killed**，`mutate-git` **53 锚点 53 killed**。新增锚点覆盖：分支名校验（`..`/`@{`/`.lock`）、`shell:false`、凭证提示、读不加可选锁、脏树保护、`status` 失败不当干净树、过滤列表不决定 HEAD、diff 溢出不清空已暂存、pop 冲突不 drop、仓库锁、空变更不调模型、`delivery:'caller'`、`inheritsParentContext`、并发去重、槽位先占位、persona 槽位、拒写、取消不报超时、无 upstream `-u`、提交成功推送失败分半。
- 修回一处上一轮误删的断言：`client.test` 的「15s 兜底轮询再读一次」——正是它让 `GIT_POLL_MS=1000` 变异存活。

## 审查与修复

8 个一次性独立审查子代理（并发 ≤3，每单元新派，rubric 逐字注入）按关注点切分。结论见 [`R-20261209-git-actions.md`](./2026-12-09-review-git-actions.md)：**1 P1 + 12 P2 全部修复并补断言**；P3 11 条中 4 条（两处拼接导致的注释错位、弹窗输入未禁用、路由 body 断言过弱）按修复处理，其余 7 条只记不修。

## 真机

宿主已全量重启（杀整棵 `DeepSeek Harness.exe` 后重新启动，`127.0.0.1:19387` LISTENING），经 remote-web-ui 配对入口 `/pair-accept → /pair-app` 打开官方 Web GUI，会话 `session-96ddf47f`（工作区 `dsh-skill-evolve`）：

- **活体路由验证通过**（真实宿主、真实仓库、真实会话）：
  - `GET /git` → `branch: master`、`dirty: 25`（工作区 25 个改动路径）；
  - `GET /git/branches` → `current: master`，本地分支 `master`、`feat/ui-settings-review-redesign`；
  - `POST /git/checkout { name: 'a..b' }` → `200` + `INVALID_BRANCH_NAME`，未执行任何写操作；
  - `POST /git/commit { includeUnstaged: false }` → `200` + `NO_STAGED_CHANGES`，未暂存、未提交。
- **四项点击走查未执行（阻塞）**：该浏览器里监控列始终不渲染。排查记录：右栏处于展开状态，插件按设计在 `sidebarOpen() === true` 时不画列（`--dsse-monitor-reserve` 由 232px 归 0）；页头的「收起右侧栏 / 收起右侧边栏」两个按钮点击后右栏仍未收起（宿主把该侧栏钉在此会话里）。用**已提交版本**的 `client.js`（`git show HEAD:… >` 临时替换后重载）复现同一现象，因此不是本次改动的回归；控制台 `error` / `unhandledrejection` / `console.error` 均为空。下一步：在用户自己的浏览器里（右栏可收起、窗口 ≥ 1600px）按 docs/43 §7 走四项。
