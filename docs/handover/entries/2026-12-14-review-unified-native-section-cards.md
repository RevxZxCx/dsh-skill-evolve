---
id: R-20261214-unified-native-section-cards
date: 2026-12-14
type: review
status: closed
title: docs/47 第四轮独立 Codex 审查（U1/U2/D1 共 3 个一次性实例）+ PM 6 图目视审图：0 P0/P1/P2 收敛
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 58 套件 5089 passed / 0 failed；gate:mutate 245 killed / 0 survived
---

# 2026-12-14 · `docs/47` 第四轮独立 Codex 审查与 PM 真机审图记录

- **代码审查（3 个全新一次性 `claude` / `auto/deepseek-v4.1-flash[1m]` 实例，零复用、零自审）**：
  - **U2（`test/**` / `scripts/mutate-native-panel.mjs` / `docs/27`）**：**0 P0 / 0 P1 / 0 P2** 一次通过（19 条锚点全部唯一匹配且三处计数一致，5 条契约迁移与 8 条 `attachPanelSpotlight` 断言均非空洞）。
  - **U1（`client.js` / `docs/35` / `README.md`）**：对照 `app.asar` 真实 `SessionPanel.module.css` / `SessionPanel.tsx` 逐项核验，**0 P0 / 0 P1 / 1 P2**——精准指出 `:has(.dsse-git-layer):hover{transform:none}` 未取消基础规则的 `transition: transform 200ms`，会导致鼠标悬停 Git 卡点开固定弹窗时包含块释放延迟 ~200ms 闪现裁切；前端立即新增未悬停守卫 `[data-session-panel] > [data-session-panel-section]:has(.dsse-git-layer){overflow:visible;transform:none;transition:none}` 并无头实测 50ms 已 `transform:none / transition:0s none`。
  - **Delta D1**：核验 U1 P2 修复与新增的 `strippedCss` 整段回归断言，结论 `correct`（**0 P0 / 0 P1 / 0 P2**）。
- **PM 真机 6 图目视终审（`a3feaab`，DPI=2）**：
  - PM 逐张 `read_file` 复审 `01-clean-boot-wide-light-cardstream.png` 至 `06-collapsed-card-reduced-motion.png`，**6/6 通过**：零嵌套卡片、我方 5 卡与第三方卡片（`change-requests` / `dsh-context` / `claude-style-*`）视觉完全统一、标题栏与正文整卡聚光灯连贯、280px 深色磨砂浮层无透字零溢出、后台任务整行渐变进度填充与已结束零橙点、折叠卡单行圆角清爽无孤儿底线。

## P3 观察项归档（按规则只记不修）

1. `packages/ui-evolve/lib/client.js:174-175`：`attachPanelSpotlight` 注册期 `quiet()` 短路会使启动即 `reduced-motion` 的用户后续关闭动效时需重新挂载才激活聚光灯（`onMove` 内已有逐次判断）。
2. `packages/ui-evolve/lib/client.js:1999`：`:has(.dsse-git-layer)` 上的 `transition:none` 在弹窗开启期间一并取消了 `border-color`/`box-shadow` 过渡，无功能影响。
3. `test/client.test.mjs:1746-1751`：聚光灯单测的假 `addEventListener` 未断言第三参数 `{ passive: true }`。
4. `docs/35:338`、`packages/ui-evolve/README.md:101-104`、`client.js:12105`：两处历史措辞/分类归属与一处导出行缩进微调，留作后续文档整理。
