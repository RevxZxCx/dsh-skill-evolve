---
id: S-20261204-ui-compact-ux
date: 2026-12-04
type: status
status: pending_live_verify
title: ui-evolve 紧凑布局、6 项交互重构与 GPU 合成动效落地（待重启宿主真机验收）
packages: [ui-evolve, test, scripts, docs]
baseline: client.test.mjs 1189/0、mutations.test.mjs 55/0、mutate-language-and-files 205/205、mutate-checklist-panel 141/141（待 handover:build 后跑最终 gate:fast）
pending_verify: 重启 DSH 宿主加载新版 client.js 后运行 npm run verify:live，并在活宿主浅/深双主题下目测 300px 宽紧凑密度、一键切换顶卡、一键双按钮复制与动效手感
---

# 2026-12-04 · `ui-evolve` 紧凑布局、人性化交互与 GPU 动效重构

## 交付内容

1. **方案与原型**：[`docs/34-ui-evolve-紧凑交互与动效重构方案.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/34-ui-evolve-紧凑交互与动效重构方案.md)（已登记至 [`docs/00-文档索引.md`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/00-文档索引.md)）与可交互原型 [`docs/prototypes/34-ui-evolve-compact-ux.html`](file:///f:/dsh-plugin/dsh-skill-evolve/docs/prototypes/34-ui-evolve-compact-ux.html)。按用户最终决定**剔除 `SuggestGhost` 幽灵流光/呼吸特效**。
2. **紧凑布局（保留现有 `--dsw-*` 配色与顶部主卡骨架）**：
   - 「技能与 MCP」重构为 `.dsse-pill-flow` 紧凑胶囊流（`SKILLS_FOLD_COUNT = 6`，超出折叠至 `54px` 并提供头部按钮展开）；保留 `.dsse-row-icon[data-kind]` 与首方技能 `.dsse-pill[data-own="true"]`。
   - 「产出文件」收紧 `.dsse-row` 至 `24px`（`2px` gap），`FOLDED_FILES = 7`，展开滚动上限 `FILE_LIST_MAX_PX = 310`（12 行），卡片内边距与 `.dsse-rail[data-embedded="true"]` 间距 `8px`。
3. **6 项人性化交互重构**：
   - 卡片头常驻不跳位折叠按钮（`.dsse-head-toggle.dsse-expand-action`，保持 `显示其余 N 个` aria-label 兼容）；
   - `.dsse-col-card` 内嵌顶卡分段切换器 `.dsse-seg`（总结 ↔ 快捷 1 次点击切换，独立 `topCardRequest` 防并发覆盖与往返竞争）；
   - 移除撑开列表的 `.dsse-row-menu`，悬停/聚焦平滑浮现零跳变双按钮（主 `[data-mode="rel"]` 一键相对路径，辅 `[data-mode="abs"]` 「绝」一键绝对路径；工作区外仅绝对路径）与 1.5s 复制成功反馈；
   - `QuickCard` `.dsse-qa-agent-line` 改为 `<button>` 点击直接展开；编辑态悬停名称保持可读；删除按钮增加 2.5s 两步确认防误删并清理定时器；
   - `.dsse-refresh` 点击 520ms 阻尼旋转（`data-spinning="true"`）；设置弹窗 checkbox 包装在 `.dsse-switch` 滑动开关中并保留 `.dsse-check` 原生交互。
4. **GPU 合成动效与降级**：错峰卡片入场（通过 `state.sessionId` 防止切换会话误播）、`WeakMap` + `rAF` 节流 `.dsse-spot` 聚光灯、`.dsse-morph` 切卡浮入、`.dsse-queue[data-pending="true"]` 扫光脉冲、`.dsse-speed[data-live="true"]` 呼吸灯、`.dsse-ripple` 与 6 颗 `.dsse-spark`（显式 `--dsse-ease-out` 回退），并由 `reducedMotion()` 与完整 `@media (prefers-reduced-motion: reduce)` 兜底关闭全部动画与无限伪元素循环。
5. **未触碰范围**：未改 `gutter.js` 几何核心、未改任何后端路由或状态结构，未触及工作区既有的 `DEF-20261202-suggest-route` 未提交改动。
