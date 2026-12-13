---
id: R-20261213-native-panel-ux-craftsmanship
date: 2026-12-13
type: review
status: closed
title: docs/47 第二轮视觉精修独立 Codex 审查（U1/U2/D1/D2 共 4 个一次性实例）+ PM 两轮 6 图目视审图：0 P0/P1/P2 收敛
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 58 套件 5017 passed / 0 failed；gate:mutate 237 killed / 0 survived
---

# 2026-12-13 · `docs/47` 第二轮独立 Codex 审查与 PM 真机审图记录

- **代码审查（4 个全新一次性 `claude` / `auto/deepseek-v4.1-flash[1m]` 实例，零复用、零自审）**：
  - **U1（`client.js` / `docs/35` / `README`）**：精准拦下 **1 P1 + 1 P2**——删除 `.dsse-top-row` 时遗漏闭合的 CSS 块注释（`client.js:1694-1697` 吞掉 `.dsse-top-propose`/`.dsse-skill-pop-*`/`.dsse-diff*` 等 ~50 条规则）以及文件折叠区沿用旧 `26px` 导致第 7 行被裁切 ~20px；前端立即修复并同步补回 `@keyframes dsse-act-pop-in` 与 `.dsse-wb-surface` `6px 8px` 内边距。
  - **U2（`test/**` / `scripts/mutate-native-panel.mjs` / `docs/27`）**：**0 P0 / 0 P1 / 0 P2** 直接通过（1 P3：建议补充 `.dsse-wb-bar`/`.dsse-sec-foot` 断言，已于 D1 顺带补齐）。
  - **Delta D1**：核验 U1 修复与 5 条 CSS 注释配对/7 行高度回归断言，**0 P0 / 0 P1 / 0 P2** 通过（1 P3：建议全量样式契约改走 `strippedCss` 与精确 `{` 锚点，已于 Round 2b 统一收紧）。
  - **Round 2b Delta D2**：核验 `@property --dsse-sweep-angle` 原地流光、`.dsse-git-menu` 右对齐去重边框、`.dsse-wb-surface .dsse-git` 间距收紧、`.dsse-row-menu` 紧凑右对齐与 5 条 `strippedCss` 回归断言，**0 P0 / 0 P1 / 0 P2** 通过。
- **PM 真机 6 图目视审图（两轮共 12 张 DPI=2 截图）**：
  - 首轮审图（`64dedd2`）直接目视抓出 4 处自动化单测未覆盖的视觉瑕疵（`.dsse-qa-expand[data-sweep="true"]` 旋转圆角方形变发光蓝菱形撞邻、Git 首行「本地」胶囊滞留行中与 `[···]` 边框过重、工作台与 Git 间 20px 空洞、文件复制菜单拉满整行），驱动 Round 2b 精准修净；
  - 二轮审图（`12a2990`）逐张复查 `01`–`06` 全部 6 张新图，6/6 像素级达标签字放行。

## P3 观察项归档（按规则只记不修）

1. `test/client.test.mjs:1653`：死类检查统一改用 `strippedCss` 后不再扫描 CSS 块之外的 JS 字面量；后续可按需加回对整文件源码的辅助守卫。
2. `test/client.test.mjs:1667, 1671, 1672`：3 条样式回归断言以选择器前缀/属性名为锚点，可按需收紧为完整属性取值断言。
3. `scratch/d47r2b-delta-d2.md:16`：临时 delta 摘要未逐条列出 `client.js:1372` `.dsse-git-badges` `gap` 4px→5px 的微调（源码与测试本身无误）。
