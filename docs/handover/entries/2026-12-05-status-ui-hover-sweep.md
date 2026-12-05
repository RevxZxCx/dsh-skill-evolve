---
id: S-20261205-ui-hover-sweep
date: 2026-12-05
type: status
status: verified
supersedes: [S-20261204-ui-compact-ux, S-20261205-ui-compact-ux-v2]
title: ui-evolve 一至三期紧凑布局、动效与悬停光环重构全部闭环（含桌面端真机确认）
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 5217/0（perf-budget 3.8 ms）；mutate-language-and-files 218/218、mutate-checklist-panel 141/141、mutate-panel 14/14
---

# 2026-12-05 · `ui-evolve` 元素级悬停特效与顶栏「总结」展开按钮光环对齐

## 交付内容

1. **恢复技能胶囊（`.dsse-pill`）原型级悬停特效**（[`packages/ui-evolve/lib/client.js`](file:///f:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve/lib/client.js)）：
   - 增加 `position:relative;overflow:hidden`、斜向流光扫面伪元素 `.dsse-pill::after`（hover 时 `translateX(280%) skewX(-18deg)` 划过）、`:hover` 边框主色高亮、`translateY(-1.5px) scale(1.03)` 微浮放大与阴影，以及 `.dsse-pill:hover .dsse-row-icon` 顺逆时针 `-8deg` + `1.12x` 倾角主色联动。
2. **恢复产出文件行（`.dsse-row`）原型级悬停与点击反馈**（[`packages/ui-evolve/lib/client.js`](file:///f:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve/lib/client.js)）：
   - 增加左侧 `2.5px` 弹性光柱 `.dsse-row::before`（hover 时 `scaleY(1)` + `opacity:1` 亮起）、`.dsse-row:hover .dsse-fileicon` 倾角旋转（`rotate(-6deg) scale(1.12)`）、`.dsse-row-open:active` 微缩反馈（`scale(0.985)`），并细化 `.dsse-row-copy:hover` 边线/主色反馈。
   - 保持 `.dsse-fileicon{...}` 前缀与 `.dsse-row-open` 的 `margin:-1px -6px ...` 兼容性，并为 `missing` / `invalid` / `unresolved` / `folder` 非交互行屏蔽左光柱与图标歪斜。
3. **对齐顶栏「总结」与「快捷」展开按钮光环特效**（[`packages/ui-evolve/lib/client.js`](file:///f:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve/lib/client.js)）：
   - 新增 `recapFoldable` / `recapFolded` 派生标志，当顶卡处于「总结」且摘要被 5 行折叠（`showTurn && turnExpandable && !expanded`）时，为 `.dsse-recap-expand` 置位 `data-sweep="true"`，直接复用 `.dsse-qa-expand[data-sweep="true"]` 的彩色流转光环（`conic-gradient` + `dsse-qa-sweep` + `drop-shadow`）及 `prefers-reduced-motion` 静态光环；展开或无需折叠时自动置回 `"false"`。
4. **测试与变异同步**：更新 [`scripts/mutate-language-and-files.mjs`](file:///f:/dsh-plugin/dsh-skill-evolve/scripts/mutate-language-and-files.mjs) CSS 锚点并在 [`test/client.test.mjs`](file:///f:/dsh-plugin/dsh-skill-evolve/test/client.test.mjs) 补齐折叠/展开/未折叠 `data-sweep` 及 `.dsse-pill` / `.dsse-row` 悬停交互断言。

## 实机核验结果（2026-12-05）

- 已重启 `F:\DSH\DeepSeek Harness.exe`（端口 `19387` 监听），经 `POST /api/pair/issue` 配对访问 `http://192.168.0.100:19387`（会话 `快捷方式卡片开发`，截图 [`final_step_30.png`](file:///C:/Users/26903/.gemini/antigravity/brain/8b7345ad-1683-4155-bea1-559b20c135ff/browser_evidence/be6977d7-dc88-4dba-bbfa-d1eab235c2e5/final_step_30.png)）：
  - **`.dsse-pill` 悬停实测**：悬停 `dsh-doc` 胶囊尺寸由 `78.28×24.00` 放大至 `80.57×24.70`（`scale(1.03)` + 上浮），图标由 `12.00×12.00` 倾角缩放至 `15.63×15.63` 并变为品牌蓝，边框与投影同步出现；
  - **`.dsse-row` 悬停实测**：悬停文件行 `2026-12-02-status-docs-audit.md` 时浅灰底亮起、左侧 `2.5px` 品牌色竖条显现、文件图标轻歪；
  - **「总结」`data-sweep` 光环实测**：切至「总结」且 5 行折叠状态下，`.dsse-recap-expand` 亮起与「快捷」模式完全一致的旋转彩色光环与投影（`data-foldable="true"`、`data-sweep="true"`）；点击展开后 `data-sweep="false"`，再次收起恢复 `"true"`；
  - **桌面 Electron 安全上下文确认（用户实机验证）**：已在桌面端点击产出文件单复制按钮并确认「绝对路径 / 相对路径」下拉菜单工作正常，本专项全部验收项闭环。
