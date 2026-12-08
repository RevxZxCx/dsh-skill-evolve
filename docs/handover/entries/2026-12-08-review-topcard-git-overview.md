---
id: R-20261208-topcard-git-overview
date: 2026-12-08
type: review
status: closed
title: docs/42 顶栏 Git 工作区概览独立审查：首轮 1 P1 + 4 P2，delta 复核全部 fixed，0 新增 P0/P1
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 6122 passed / 0 failed；mutate-git 37 锚点 37 killed / 0 survived / 0 crashed
---

# 2026-12-08 · docs/42 顶栏 Git 工作区概览独立审查

- **审查方式**：`bounded-diff-code-review` + 一次性独立子代理（每轮每单元新派，严禁复用）。改动约 1,568 行 / 16 文件 + 3 个新文件，按**关注点**切成 8 个单元，分两批并行（同时在途 ≤3）：
  - 批 1：`git-overview.js` 1–470（进程护栏与解析）、`git-overview.js` 470–800（缓存与装配）、`/git` 路由与右栏地址（`api.js` diff）；
  - 批 2：`GitTopCard` 取数与生命周期、`GitTopCard` 渲染与展开区、顶栏三段器与设置联动（含 CSS）。
  - 复核轮：只喂首轮发现清单 + 修复产生的 delta，不重发原始 diff；服务端 / 客户端各一个全新子代理。
- **结论**：首轮 **1 P1 + 4 P2 + 12 P3**；修复后两个 delta 复核均 **NO NEW P0/P1**、`VERDICT: patch is correct`。**0 P0 / 0 P1 / 0 P2 未闭环**。

## 首轮 P1/P2 与处置

| # | 级别 | 位置 | 问题 | 处置 |
| --- | --- | --- | --- | --- |
| 1 | **P1** | `git-overview.js:602` | `status` 的 porcelain 路径默认相对**当前目录**，而 `diff --numstat` 相对**仓库根**。会话 cwd 是子目录时两个 key 集不相交：每个 per-file 计数与 `+add/-del` 总数静默变 0，右栏地址也拼成错误文件 | **fixed**：`status` 增加 `-c status.relativePaths=false`（在子命令之前），并加一条真实 git 子目录用例 |
| 2 | P2 | `git-overview.js:593` | bare 仓库（或 `.git` 内）`rev-parse --show-toplevel` 退出 128，实际走 `available:false` + 15s 冷却，与注释承诺的 `isRepo:false` 相反 | **fixed**：新增 `requiresWorkTree()`，首调与旧版 git 重试两处都识别；真实 bare 仓库用例覆盖 |
| 3 | P2 | `git-overview.js:608` | `status` 输出超过 512 KiB `maxBuffer` 时被当作失败抛错并进冷却，卡片全空，与「截断并标记 truncated」承诺不符 | **fixed**：用 Node 已收集的字节继续解析、`completeLines()` 只留完整行、`truncated` 纳入 `statusOutcome.overflow` |
| 4 | P2 | `api.js:570` | 地址守卫只排除 `status === 'D'`，二进制行仍拿到地址，客户端把非空 address 当可点击 → 打开必然失败的预览 | **fixed**：`gitFileAddress` 增加 `binary` 参数并在 `withGitAddresses` 传入 |
| 5 | P2 | `client.js:5815` | `refresh` 计数单调递增且从不复位，切走再切回 Git 卡时挂载读与 `refresh=1` 强制读各发一次，且强制读跳过服务端 2s 缓存 | **fixed**：新增 `seenRefresh` ref，重新挂载不重放历史刷新；真实点击仍触发强制读 |
| 6 | P2 | `client.js:5946` | 不可预览的行仍带 `role="button"` + `tabindex`，可聚焦、有焦点环、读屏宣布为按钮但 Enter 无反应，违反 `docs/35` §Ⅲ.4「失效行可点击假象」 | **fixed**：不可打开时不挂任何交互属性；可打开行补 `event.target === currentTarget` 判断并改用 `tabIndex`；「点击打开右栏」改为按是否存在可打开行条件渲染 |

## 验收反馈轮（2026-12-08 · 用户验收会话）

实施完成后的验收报出 **1 P0 + 4 P2**，逐条核实全部属实，均在本功能新增代码内；修复后由**全新一次性子代理**只读 delta 复核，结论 **5 条全部 `fixed`、`NO NEW P0/P1`、`VERDICT: patch is correct`**。缺陷详情与「为什么测试没抓到」见 [`2026-12-08-defect-git-card-acceptance.md`](./2026-12-08-defect-git-card-acceptance.md)。

| # | 级别 | 位置 | 问题 | 处置 |
| --- | --- | --- | --- | --- |
| 1 | **P0** | `client.js:1290` | `.dsse-monitor{container-type:inline-size}` 开启 layout containment，使监视列成为所有 `position:fixed` 后代的包含块；三个 Modal 与活动卡浮层都被捕获 | **fixed**：删除 `container-type`/`@container`，改由渲染时写 `data-narrow`（`monitor.width <= 245`） |
| 2 | P2 | `client.js:5769` | `/git` 的 200 `available:false`（超时/冷却）覆写并清空已有快照 | **fixed**：`lastGood` ref 仅在可用时更新；带快照时保留并把 `reason` 写进 note |
| 3 | P2 | `git-overview.js:328` | `numstatPath` 对向上移动的重命名产出 `a//foo.js`（丢行数），且目标段含 `$&` 会被替换模式展开 | **fixed**：函数式替换 + 折叠重复斜杠 + 去前导斜杠 |
| 4 | P2 | `git-overview.js:446` | `repoStateOf` 先查 `MERGE_HEAD` 再查 rebase，与自身注释及 git `__git_ps1` 相反 | **fixed**：rebase 判定提前 |
| 5 | P2 | `client.js:8855` | SSE 帧与顶行刷新不联动 Git 卡，`.dsse-git-refresh` 无旋转反馈 | **fixed**：`gitPulse`（非强制）/`gitRefresh`（强制）两个计数 + 520ms 旋转，`seen*` ref 防重挂载重放 |

变异套件随之由 **37 → 44** 个锚点（新增 `data-narrow`、快照保留、两处刷新联动、旋转反馈、斜杠归一、rebase 顺序），44 killed / 0 survived / 0 not applied / 0 crashed。

## P3（本轮只记不修）

| 位置 | 内容 |
| --- | --- |
| `git-overview.js:768` | bare 仓库派生的 worktree，`commonDir` 就是 bare 目录本身，`basename(dirname(commonDir))` 取到父目录名 |
| `git-overview.js:604` | cwd 被删除/卸载时 `execFile` 同样抛 ENOENT，被误判为「git 未安装」 |
| `api.js:588` | 盘符根（`F:\`）或 UNC 根下 `${root}${sep}` 产生双分隔符前缀，该仓库所有行地址变空 |
| `client.js:5766` | `ask()` 覆盖 `pending` 时未 abort 上一个在途请求（结果被 ticket 丢弃，请求本身未取消） |
| `client.js:7690` | 卸载用的 `useEffect(() => () => …)` 清了 `refreshTimer`/`enterTimer` 但未清 `gitSpinTimer`；`Cards` 按 `monitorKey` 重挂载时旧实例的 520ms 定时器会触发一次无效的 `setGitSpin(false)`，无可见影响 |
| `client.js:5890` | 「从未成功过 + 200 `available:false`」的空态分支没有直接测试（抛错路径有测试，200 路径只测了「带快照」的一半） |

## 顺带修掉的 P3

- 删除未使用的 `EMPTY_TREE` 常量（当前 git 对 unborn HEAD 的 `diff --cached` 隐式按空树比较）。
- `gitEnv()` 剔除 `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` / `GIT_COMMON_DIR` / `GIT_OBJECT_DIRECTORY` / `GIT_CEILING_DIRECTORIES`：宿主从 git hook 启动时这些变量会覆盖传入的 cwd，让探测读到另一个仓库。
- 首次读取失败时，「尚无快照」分支显示失败提示，不再永远停在「正在读取工作区…」。
- `repoName` 为空（工作区根是盘符根）时回退到 `cwd`，再回退到「工作区」。

## 变异与门禁

- `scripts/mutate-git.mjs` 新增 **44** 个锚点，覆盖四类行为不变量：进程护栏（`GIT_OPTIONAL_LOCKS`/`shell:false`/超时/环境清洗）、解析与计数（`relativePaths`、quotepath、`-uall`、`AD` 取删除、二进制、rename 目标、unborn、worktree）、缓存与冷却（TTL、single-flight、冷却开合、超限保留）、安全与成本（地址逃逸、绝对路径、删除/二进制不预览、HEAD 不跑 git、`topCard !== 'recap'` 停摘要、客户端挂载条件与 15s 轮询）。
- 两条 `requiresWorkTree` 分支互为兜底（同一 stderr 两条路径），单点变异等价，已写入脚本 `known` 并说明；`counts.dirty` 与 `seenRefresh` 同样在 `known` 里写明为何不计入。
- `npm run gate:fast`：**6140 passed / 0 failed**；`perf-budget` 退出码 0，`payload-real-session` 18,076 B、`state-file-bytes` 41,941 B 与改动前一致（未进 `/panel`、未改 `STATE_VERSION`、未新增 `revisions.bump`）。
- `npm run gate:mutate -- --changed`：8 套受影响变异全部 0 逃逸（`mutate-git` 49.2s，总 475.2s）。
