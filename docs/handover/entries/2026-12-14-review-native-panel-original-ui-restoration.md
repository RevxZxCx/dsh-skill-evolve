---
id: R-20261214-native-panel-original-ui-restoration
date: 2026-12-14
type: review
status: closed
title: docs/47 第三轮独立 Codex 审查（U1/U2/D1/D2 共 4 个一次性实例）+ PM 6 图目视审图：0 P0/P1/P2 收敛
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 58 套件 5070 passed / 0 failed；gate:mutate 243 killed / 0 survived
---

# 2026-12-14 · `docs/47` 第三轮独立 Codex 审查与 PM 真机审图记录

- **代码审查（4 个全新一次性 `claude` / `auto/deepseek-v4.1-flash[1m]` 实例，零复用、零自审）**：
  - **U1（`client.js` / `docs/35` / `README.md`）**：精准拦下 **1×P1 + 2×P2**——活动浮层在分栏卸载/切会话时未清空导致旧会话浮层与 600ms `/subagent-preview` 轮询残留（P1，前端新增 `closeActivityFor(sessionId, kind)` 根治）、运行中浮层耗时冻结（P2，前端补 live-only 1s 动态计时）、`ActRow` `onKeyDown` 截胡嵌套子按钮 Enter/Space（P2，前端首行加 `event?.target !== event?.currentTarget` 放行）。
  - **U2（`test/**` / `scripts/mutate-native-panel.mjs` / `docs/27`）**：精准拦下 **3×P2**——`docs/27:472` 引用块打断 §7 槽位表、`test/client.test.mjs:1687` 缺双层 reduced-motion 分别断言与 orbit/ring 停动效锚点、`:2380` 仅测卸载未测 `running → completed` settle 立即释放 `jobs.observe`。全部由 QA 一次修净并补 U1 回归断言。
  - **Delta D1**：核验 U1+U2 全部修复，结论 `correct`（**0 P0 / 0 P1 / 0 P2**）。
  - **Round 3b Delta D2**：核验 PM 审图抓出的已结束后台任务橙色卡顿点修复（`jobSubline` `jobLive(job) === false` 分支 + 3 条回归断言），结论 `correct`（**0 P0 / 0 P1 / 0 P2 / 0 P3**）。
- **PM 真机审图**：
  - 提前审阅阶段 3 中途截图 `04-subagents-running-popover.png` 时，目视抓出已结束后台任务（`exit code: 0`）仍画橙色卡顿圆点与持续增长 `1157s` 的真实视觉缺陷，立即驱动 Round 3b（`b576732`）彻底修净；
  - 终审 `b576732` 全部 6 张 DPI=2 高清截图（`01`–`06`），**6/6 通过**（`05-background-job-progress.png` 清晰呈现 31% 整行渐变背景进度填充 + 雷达环 + `0.9/s · ~34s` + 左侧实时终端流 + 下方已结束任务零橙点）。

## P3 观察项归档（按规则只记不修）

1. `packages/ui-evolve/lib/client.js:10733-10735`：多轮 continuable 子智能体运行中在浮层底栏按本轮 `active.since` 计算耗时，未叠加历史 `settledMs`。
2. `packages/ui-evolve/lib/client.js:11142, 11802/11821/11841, 1309-1312`：可选服务晚到时 `watchRows` 重订阅、清理器 `typeof off === 'function'` 防御与一处孤儿注释清理，留作后续整理。
3. `test/client.test.mjs:1691, 2551-2574`：`mediaStop` 正则对换行的耦合及 U1 浮层关闭断言增加 `live: true` 600ms 轮询停止覆盖，留作后续增强。
4. `docs/27-开发与集成手册.md:468`、`docs/35-ui-evolve-UI设计与扩展规范手册.md:261`：两处历史措辞微调（环境行数量 3→5、`transferredText` 措辞）。
