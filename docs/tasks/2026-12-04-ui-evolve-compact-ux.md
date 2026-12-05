---
id: task-20261204-ui-evolve-compact-ux
title: 重构 ui-evolve 面板紧凑布局、人性化交互与 9 组 GPU 华丽动效
status: done
stage: 已闭环（Phase 1–3 全部实现、审查收敛，Remote Web UI 与桌面端实机验收通过）
owner: impl-agent
updated: 2026-12-05
scope_files:
  - packages/ui-evolve/lib/gutter.js
  - packages/ui-evolve/lib/client.js
  - packages/ui-evolve/README.md
  - test/client.test.mjs
  - test/quick-card-six-faults.test.mjs
  - test/monitor.test.mjs
  - test/gutter-drift.test.mjs
  - test/mutations.test.mjs
  - scripts/mutate-checklist-panel.mjs
  - scripts/mutate-language-and-files.mjs
  - docs/34-ui-evolve-紧凑交互与动效重构方案.md
  - docs/prototypes/34-ui-evolve-compact-ux.html
  - docs/00-文档索引.md
  - docs/27-开发与集成手册.md
  - docs/tasks/2026-12-04-ui-evolve-compact-ux.md
  - docs/handover/entries/2026-12-04-*
  - docs/handover/entries/2026-12-05-*
forbidden_files:
  - packages/core/**
  - packages/skill-evolve/**
  - packages/ui-evolve/lib/api.js
  - packages/ui-evolve/lib/index.js
  - packages/ui-evolve/lib/suggest.js
---

# 重构 ui-evolve 面板紧凑布局、人性化交互与 9 组 GPU 华丽动效

## 1. 目标与验收判据（Q4）

- **问题 / 目标**：保留现有宿主 `--dsw-*` 配色与顶部主卡骨架，将「技能与 MCP」重构为紧凑流式胶囊、「产出文件」收紧为 24px 行高 + 默认 7 行免折，重构 6 项人性化交互（常驻固定展开按钮、顶卡一键分段切换、文件零跳动一键复制、快捷卡编辑态可读/防误删/建议带整行可点、刷新旋转、设置 Switch），并落地 9 组纯 GPU 合成动效。
- **可验证判据**：
  1. `npm run gate:fast` 全绿（0 failed，`tokens` / `gutter-drift` / `registration` / `mutations` / `docs` / `perf-budget` 全部通过）。
  2. `npm run gate:mutate -- --changed` 逃逸数归零。
  3. 300px 宽真机下：6 个技能/MCP 卡片高度 ≤ 95px，7 个文件免折叠直接展示，顶卡 1 次点击切换持久化，文件复制 0px 下方位移，动效支持 `prefers-reduced-motion` 降级。
- **明确不做**：不改后端路由与状态版本，不改 `gutter.js` 几何下限与让位核心（二期仅增量导出三档宽度吸附常量与函数并经 `npm run sync` 同步），**不做幽灵提示流光/呼吸特效**（流式输出时宿主本就不显示幽灵）。

## 2. 涉及注册点（docs/27 §7）

- [x] 无新增注册点（不新增路由、槽位、事件、配置键、工具或命令）

## 3. 验证矩阵（Verification Matrix）

- [x] `npm run gate:fast`（已在本轮 `handover:build` 后复跑终验：`5217 passed, 0 failed`）
- [x] `npm run gate:mutate -- --changed`（Phase 2/3 串行全过：`mutate-language-and-files` 218/218、`mutate-checklist-panel` 141/141、`test/mutate-panel` 14/14、`mutate-persistence` 74/74、`mutate-speed` 69/69、`mutate-bundle` 4/4；注：`mutate-guards` 因 `gutter.js` 含本次改动，内联一致性由 `gutter-drift.test.mjs` 21/0 与 `monitor.test.mjs` 48/0 覆盖）
- [x] `bounded-diff-code-review`（Phase 1：4 单元首轮 + Round 2 收敛；Phase 2：3 单元首轮 2 P1 + 5 P2 + 1 P3 → 统一批修全部 8 项 → Round 2 delta 复审 0 P0/P1/P2；Phase 3：独立审查 0 P0/P1/P2，1 条既有 P3 只记不修，verdict `patch is correct`）
- [x] 宿主重启 + Remote Web UI & 桌面端真机核验（已重启 `DeepSeek Harness.exe` 并经配对访问 `http://192.168.0.100:19387` 验证技能胶囊 `.dsse-pill` / 文件行 `.dsse-row` 原型级悬停、顶栏「总结」`.dsse-recap-expand[data-sweep]` 光环对齐、全宽渐隐与三档拖拽 `[220, 340, 460]`；用户已在桌面端安全上下文确认产出文件单复制按钮及「绝对路径 / 相对路径」下拉菜单工作正常）
- [x] 分片台账已写入 `docs/handover/entries/` 并运行 `npm run handover:build`

## 4. Handoff Note（给下一个 Agent）

- **已完成**：
  - Phase 1–3（紧凑布局、GPU 动效、统一 `.dsse-top-actions`、全宽 `flush` 渐隐、三档 `[220, 340, 460]` 吸附、单 `.dsse-row-copy` 下拉菜单、恢复 `.dsse-pill`/`.dsse-row` 原型级悬停特效、对齐「总结」`.dsse-recap-expand` `data-sweep` 光环）全部落地并通过独立 `bounded-diff-code-review`（收敛至 `0 P0 / 0 P1 / 0 P2`）。
  - Remote Web UI（配对链接实测截图核验）与桌面端 Electron 安全上下文（单复制下拉菜单实机确认）均已通过，任务单闭环（`status: done`）。
  - 已写入一至三期分片台账 [`2026-12-04-status-ui-compact-ux.md`](../handover/entries/2026-12-04-status-ui-compact-ux.md)、[`2026-12-04-review-ui-compact-ux.md`](../handover/entries/2026-12-04-review-ui-compact-ux.md)、[`2026-12-05-status-ui-compact-ux-v2.md`](../handover/entries/2026-12-05-status-ui-compact-ux-v2.md)、[`2026-12-05-review-ui-compact-ux-v2.md`](../handover/entries/2026-12-05-review-ui-compact-ux-v2.md)、[`2026-12-05-status-ui-hover-sweep.md`](../handover/entries/2026-12-05-status-ui-hover-sweep.md) 与 [`2026-12-05-review-ui-hover-sweep.md`](../handover/entries/2026-12-05-review-ui-hover-sweep.md)。
- **备注**：
  - 提交时分为两笔独立提交（先提交既有的 `DEF-20261202-suggest-route`，再提交本专项改动），禁止使用 `git add -A`。
