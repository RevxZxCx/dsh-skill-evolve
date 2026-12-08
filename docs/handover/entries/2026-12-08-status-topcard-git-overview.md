---
id: S-20261208-topcard-git-overview
date: 2026-12-08
type: status
status: done
title: 顶栏 Git 工作区概览实施完成并通过真机验收（总结/快捷/Git 三段互斥 + 按需只读 /git）
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 6140 passed / 0 failed；perf-budget 0；mutate-git 44 锚点 0 逃逸；审查与验收反馈 0 P0/P1/P2 未闭环
pending_verify: 无（2026-12-08 真机实测：冷切换 204 ms、切走 0 流量、220/300 px 零溢出、P0 弹层铺满视口）
---

# 2026-12-08 · 顶栏 Git 工作区概览实施完成

按 [`docs/42`](../42-ui-evolve-顶栏Git工作区概览方案.md)（D1-A～D5-A）与任务单 [`2026-12-08-topcard-git-overview.md`](../../tasks/2026-12-08-topcard-git-overview.md) 完成四阶段实施。

## 落地的内容

- **新模块** `packages/ui-evolve/lib/git-overview.js`：只读探测一个工作区。`execFile` + `shell:false` + 参数数组、`GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`、`LC_ALL=C`、`-c core.quotepath=false`、`-c status.relativePaths=false`、2.5s 超时、512 KB 输出上限。五条命令：`rev-parse`（含 `--path-format=absolute`，旧版 git 自动回退）、`status --porcelain=v2 --branch -uall`、`diff --numstat`（index 与 worktree 各一次）、`log -n 5`；另用四个 marker 文件判定合并/变基/遴选/回退/二分。2s TTL + single-flight + 15s 失败冷却，列表封顶 40 条但保留真实总数。
- **新路由** `GET|HEAD /api/ui-evolve/git?agent=<id>&refresh=1`：HEAD 立即 200 且不跑 git；目录只来自 `workspaceFor(agent)`，绝不接受请求里的路径；`files[]` 用 `resourceAddress` 生成右栏地址，删除态、二进制、逃出仓库根的路径一律置空。
- **配置与派生**：`topCard` 扩为 `recap | quick | git`；`panel-prefs.js` 的 `TOP_CARDS` 同步；`liveConfig` / `whenPrefs` / `applyOverride` 三处把「`quick` 停摘要」泛化为「**不是 `recap` 就停摘要**」，第三种卡不会悄悄把账单带回来。
- **客户端**：顶栏改为 `总结 | 快捷 | Git` 三段互斥，使用专用紧凑三段器 `.dsse-top-seg`（约 104px，不复用 162px 的 `.dsse-seg-3`，因为 220px 列顶卡净宽只有 178px）；`<GitTopCard />` 三行概览 + 展开文件/提交 + 底部只填草稿的协作按钮；`.dsse-monitor[data-narrow="true"]`（`monitor.width <= 245`）在窄列隐藏分类明细与目录名（避免 `container-type` 捕获 `position: fixed` 弹窗）；设置弹窗三张线框卡，AI 页签按卡片显示「已随 Git 卡暂停 / 已随快捷卡暂停」。
- **成本模型**：`GitTopCard` 只在 `topCard === 'git'` 时挂载，切走即卸载并 abort 在途请求——停在总结/快捷时 `/git` 请求与 `git` 子进程恒为 0，不是「更便宜的轮询」。

## 门禁

- `npm run gate:fast`：**6140 passed / 0 failed**；`perf-budget` 退出码 0，`payload-real-session` 18,076 B、`state-file-bytes` 41,941 B 与改动前逐字节一致（未进 `/panel`、未改 `STATE_VERSION = 4`、未新增 `revisions.bump`，仍为 8 处）。
- `npm run gate:mutate -- --changed`：8 套受影响变异 0 逃逸（`mutate-git` 44 锚点 0 逃逸，总 475.2s）。
- 独立审查：见 [`2026-12-08-review-topcard-git-overview.md`](./2026-12-08-review-topcard-git-overview.md)，0 P0/P1/P2 未闭环。

## 待真机验收（重启宿主后）

1. 切至 `Git` 后 **≤250 ms** 内显示仓库名、分支/Worktree、同步态与变更汇总（本机 `git` 并行探测 60–90 ms）。
2. 切回 `总结` 或 `快捷` 后，Network 面板 **零** `/api/ui-evolve/git` 请求。
3. `220 / 300 / 460 px` 三档 × 浅/深双主题 × `reducedMotion`：三段分段器与三行内容零折行、零溢出；220px 档分类明细与目录名隐藏、`N 处变更 +A -M` 仍可读。
4. 展开态：文件行点击在右栏打开预览；删除态/二进制行不可点；点 SHA 复制；底部按钮只填草稿不发送。
5. 页签切到后台：`/git` 停止；回到前台立即再读一次。

## 真机验收结果（2026-12-08，宿主重启后经 remote-web-ui 配对浏览器）

会话 `session-4e06e53e-82f4-43b2-bb13-437f5e705c95`，工作目录 `F:\dsh-plugin\dsh-skill-evolve`（`isRepo: true`）。

| 项 | 实测 |
| --- | --- |
| 冷切换 `总结 → Git` 到真实仓库名 | **204 ms**（阈值 250），本次仅 1 次 `/git`，URL 无 `refresh=1` |
| 卡片三行内容 | 仓库 `dsh-skill-evolve` / 徽标 `本地` / 分支 `master` / `已同步` / `24 处变更 +1852 -83`（300 px 档含 `改动 16 · 新增 8`） |
| 展开态 | 24 个文件行、5 条提交；行 `role="button"`、`data-openable="true"`；两个段头「点击打开右栏」「点 SHA 复制」 |
| 切回 `总结` 后 2 s 窗口 | `/git` 新增 **0** 次，`.dsse-git` 卸载，滑块 index 0 |
| 再切回 `Git` | 恰好 **1** 次挂载读 |
| `220 px`（`data-narrow`） | `narrow="true"`、分类明细 `display:none`、`+1852 / -83` 仍在、三段器 `121×25` 单行、`.dsse-top-switch` 与 `.dsse-git-summary` 的 `scrollWidth === clientWidth` |
| `300 px` 恢复 | `narrow="false"`、分类明细恢复 `display:block` |
| `reducedMotion` 开/关 | `html[data-dsse-reduced-motion]` 依次为 `true` / `false` |
| **P0 复核** | 设置弹层 `.dsse-layer` 为 `1422×804`（整视口），对话框 562 px 居中 |

未覆盖：深色主题由宿主题切换驱动，探针无该入口（浅色下双主题 token 由 `tokens.test.mjs` 守门）；后台页签暂停与右栏点击预览由单测/变异守门，未做真机点击。
