---
id: S-20261211-activity-suggest-bugs-p3-verified
date: 2026-12-11
type: status
status: done
title: 活动卡 Markdown/0s 耗时、建议胶囊 hover 修复与 7 项 P3 完成双门禁、8 单元 Codex 审查与 Remote Web UI 真机验收
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 6486 passed / 0 failed；gate:mutate --changed 9 套 0 survived；master dd25283
---

# 2026-12-11 · 活动卡与建议胶囊三项缺陷 + 7 项 P3 验收结项

- **多 Agent 编排实跑首单闭环**：由项目经理统筹，后端（`qoder-cn` / `Qwen4-Max`）、前端（`hermes` / `wb/minimax-m4`）、测试（`claude` / `auto/deepseek-v4.1-flash[1m]`）三线并行按 `docs/44` 流程交付，开发启动期先冻结 10 条真机测试用例（`TC-01`–`TC-10`）。
- **门禁与审查**：`npm run gate:fast` 6486 passed / 0 failed（`perf-budget` 6/6 ok）；`npm run gate:mutate -- --changed` 9 套 0 逃逸（`mutate-activity` 56/56）；8 个全新一次性 Codex 审查实例全部 `VERDICT: patch is correct`（0 P0 / 0 P1 / 0 P2 / 1 P3 只记）。
- **真机验收（Remote Web UI 配对链接实机执行）**：重启 `DeepSeek Harness.exe` 加载 `dd25283` 后，QA 逐条执行 `TC-01`–`TC-09` 全部 **PASS**（`TC-10` 可选转单测覆盖），详见 `docs/tasks/2026-12-11-activity-suggest-bugs-and-p3.md` §3.3 / §3.6。
- **后续观察项**：实机排查发现历史长会话 `session-96ddf47f` 中 `/suggestions` 已返回建议但 `.dsse-suggest` 保持 `data-shown="false"`（新建会话正常显示），保留为独立后续观察项。
