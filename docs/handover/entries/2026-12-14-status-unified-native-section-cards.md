---
id: S-20261214-unified-native-section-cards
date: 2026-12-14
type: status
status: done
title: 去嵌套卡片与全分栏一体化原生聚光灯卡片流结项（docs/47 第四轮）：5089/0、变异 245/0、纯干净冷启动 200、6/6 真机截图终审通过
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 58 套件 5089 passed / 0 failed；gate:mutate 245 killed / 0 survived；纯干净冷启动五路由 200 + 6/6 真机 DPI=2 截图终审通过
---

# 2026-12-14 · `docs/47` 第四轮去嵌套与全分栏一体化卡片流结项状态

- **交付提交**：`a3feaab`（`feat(ui-evolve): remove nested inner cards and unify all native SessionPanel sections into one spotlight card flow (docs/47 round 4)`）。
- **核心成果**：
  - 我方 5 个分栏内部彻底移除嵌套 `.dsse-card` / `.dsse-spot`，运行态 `[data-session-panel-section] .dsse-card === 0`；
  - 宽停靠 `[data-session-panel="docked"]` 改为透明 8px 独立卡片轨道，窄浮层 `[data-session-panel="overlay"]`（280px）保留半透明磨砂底板防透字；
  - 全部宿主原生 `<section data-session-panel-section>`（我方 5 卡 + 全部第三方卡 `change-requests` / `dsh-context` / `claude-style-*`）统一为 11px 圆角一体化聚光灯卡片（不覆盖 `display`，补 `:has(.dsse-git-layer)` 0ms 包含块释放守卫），由单一委托式 `attachPanelSpotlight(doc)` 驱动整卡（含标题栏与正文）聚光灯。
- **双门禁与独立审查**：
  - `npm run gate:fast`：exit 0，**58 套件 5089 passed / 0 failed**（`client` 177、`mutations` 72、`docs` 74、`registration` 56、`perf-budget` **6/6 ok**）；
  - `npm run gate:mutate -- --changed`：5 套件 178.2s，**245 killed / 0 survived / 0 not applied / 0 crashed**（`mutate-native-panel` 19/19，`.mutate.lock` 已释放）；
  - 3 个全新一次性 Codex 审查员（U1/U2/D1）100% 收敛至 **0 P0 / 0 P1 / 0 P2**。
- **纯干净冷启动与真机终审（`a3feaab`）**：
  - 无 `9333`、零连接 `9230`（宿主 desktop profile 自带监听基线），独立进程冷启动首次即测得 `/config`、`/panel`、`/git`、`/skills`、`/subagent-preview` 全 **200**，无凭据 `/panel` **401**；
  - `U4-01`–`U4-07` 与 6 张 DPI=2 真机高清截图经 PM 逐张 `read_file` 复审 **6/6 通过**，已同步镜像并推送远端 `origin/master`。
