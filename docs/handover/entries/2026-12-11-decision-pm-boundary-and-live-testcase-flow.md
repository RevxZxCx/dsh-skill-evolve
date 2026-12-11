---
id: D-20261211-pm-boundary-and-live-testcase-flow
date: 2026-12-11
type: decision
status: active
title: 确立项目经理纯管理边界（不参与开发测试）并升级真机测试为「用例先行 + Remote Web UI 配对实机逐条验收」
packages: [docs]
baseline: gate:fast 6416 passed / 0 failed
---

# 2026-12-11 · 项目经理职责边界与真机测试流程优化

## 决策内容

1. **确立主会话 = 纯项目经理（`project-manager`）职责铁律**：
   - 新建可溯源人格文档 [`docs/agents/project-manager.md`](../../agents/project-manager.md)（上游：`msitarzewski/agency-agents` `project-manager-senior.md` + `agents-orchestrator.md`、`obra/superpowers` `verification-before-completion`），含新会话 60 秒快速编排启动清单。
   - **只负责**：与用户讨论需求与任务派发、维护任务单与冻结契约、按实证证据完成交付验收、向用户汇报实际进度与阻塞。
   - **严禁**：直接修改产品代码（`packages/**`、`scripts/**`）、编写或亲自执行开发/变异/真机测试（`test/**`）、或降级自审。
2. **真机测试升级为「用例先行 + Remote Web UI 配对实机逐条验收」**：
   - **开发启动阶段**：测试工程师（`qa-review-engineer` / `claude`）立即依据需求和原型，在任务单 `docs/tasks/<task>.md` 中预先编写结构化真机测试用例（`TC-*`），与开发并行推进。
   - **开发完成并重启宿主后**：测试工程师通过 **Remote Web UI 配对链接**连入真实运行的 DSH 宿主（`npm run probe:live` 或 Orca 内置浏览器），严格逐条执行预写测试用例并采集实证证据。
   - **唯一通过判据**：全部真机测试用例真实执行通过才算真机测试通过（依赖安全上下文的剪贴板类用例须显式标注 `MANUAL_ELECTRON_CHECK` 请用户在桌面端补验）。
3. **同步落盘**：更新 `docs/44-多Agent编排与队友协作手册.md`、`docs/agents/README.md`、`docs/agents/qa-review-engineer.md` 与 `docs/tasks/_template.md`。
