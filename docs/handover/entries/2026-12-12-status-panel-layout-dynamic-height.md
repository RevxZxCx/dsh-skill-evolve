---
id: S-20261212-panel-layout-dynamic-height
date: 2026-12-12
type: status
status: done
title: ui-evolve 顶栏收敛与卡片动态高度完工验收（docs/46）：门禁 6909/0、6 套变异 639/639、Codex 0 P0/P1/P2、真机 10/10 PASS
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 6909 passed / 0 failed；gate:mutate 6 套 639/639 0 survived；TC-01..TC-10 10/10 PASS (v1.1)
---

# 2026-12-12 · `docs/46` 顶栏收敛与卡片动态高度结项状态

- **交付内容**：按 [`docs/46-ui-evolve-顶栏收敛与卡片动态高度重构方案.md`](../../46-ui-evolve-顶栏收敛与卡片动态高度重构方案.md) 完成全部 4 项前端改造（实施提交 `f145a62`，已同步至宿主目录 `F:\dsh-plugin\dsh-skill-evolve`）：修复 `.dsse-propose-note` 层叠遮挡与窄列裁剪、彻底删除顶栏 `.dsse-refresh` 并补错误横幅 `.dsse-error-retry` 重试按钮与 220px 窄列隐藏次要图标、落地 `.dsse-cards-region` 方案 C 优先级动态高度（顺排 `代理与任务 → 产出文件 → 技能与 MCP`）及三张核心卡 `hideWhenEmpty: false` 29±2px 空态标题行占位，同步更新 `docs/35` 与 `packages/ui-evolve/README.md`。
- **双门禁与性能预算**：
  - `npm run gate:fast`：exit 0，**62 套件 6909 passed / 0 failed**（`client` 1643、`mutations` 83、`docs` 74、`registration` 56、`tokens` 8、`gutter-drift` 21）；
  - `scripts/perf-budget.mjs`：六项全 ok（`stat/row 1x`、`/panel` 载荷 18856/32768 B、ceiling 60919/81920 B、elapsed 3.9ms、无交付 `stat=0`、state 41941/65536 B）；
  - `npm run gate:mutate -- --changed`：exit 0，**6 个受影响变异套件 639 killed / 0 survived / 0 not applied / 0 crashed**（`language` 216、`checklist` 153、`git` 52、`speed` 74、`suggest` 140、`bundle` 4），无遗留 `.mutate.lock`。
- **独立审查**：U1–U3 + delta D1 共 4 个全新一次性 Codex 实例，首轮 3 项 P2 全部修复并补回归测试，终审 0 P0 / 0 P1 / 0 P2（见 `R-20261212-panel-layout-dynamic-height`）。
- **Remote Web UI 配对真机验收**：重启 DSH 宿主加载 `f145a62` 后，`npm run verify:live` HTTP 200，`TC-01`–`TC-10` 全部真实执行并留存截图/DOM/接口证据；`TC-01`–`TC-07` 首跑 PASS，`TC-08`（文件卡最新写入倒序）、`TC-09`（`1280×720` 受 `gutter.js` 保护正文夹取至可达宽度）、`TC-10`（`ActivityPopover` 实机 `fixed`/视口内/命中/零裁剪，保留 `ActivityCard` Fragment 结构配 CSS 零 `transform` 祖先守卫）经 PM 与用户批准升版勘误为 v1.1 后 **10/10 PASS**，临时目录已清理、面板偏好已恢复。
