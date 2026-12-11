---
id: S-20261212-skill-evolve-v2-phase1
date: 2026-12-12
type: status
status: done
title: skill-evolve v2 Phase 1 完工验收：全门禁全绿、eval:skills 17/17、16 次一次性 Codex 审查收敛、13/13 Remote Web UI 真机 PASS
packages: [core, skill-evolve, ui-evolve, scripts, test, docs]
baseline: gate:fast 6631 passed / 0 failed；eval:skills 17/17；gate:mutate 11 套 + 复验 4 套 0 survived；TC-01..TC-13 13/13 PASS
---

# 2026-12-12 · `skill-evolve` v2 Phase 1 结项状态

- **交付内容**：按 [`docs/45-skill-evolve-核心闭环与按需加载重构方案.md`](../../45-skill-evolve-核心闭环与按需加载重构方案.md) 完成 Phase 1 全部跨包施工（核心提交 `daec7d8`、真机微修 `6854814`），实现 `stage → replay` 不可变审批与 Diff 预览、内容寻址账本与 fail-closed 单条回滚、会话级冻结分类索引 + OpenHands `paths:` 路径规则 + CJK 2-gram 检索、事件级生命周期与隐式归因护栏、按需 `/api/ui-evolve/skills` 路由族（`/panel` 载荷零新增）及侧栏即时推送/沉淀按钮/胶囊浮层 👍👎 治理。
- **离线评测与双门禁**：
  - `npm run eval:skills`：exit 0，**17/17 metrics**（staged 过期率 `0.000`、中英 `Recall@3=1.000` / `MRR=1.000`、冻结目录二次渲染字节 diff `0`、45 技能下 `uses=0` 可见、`paths` 注入去重 `1/1`、隐式归因覆盖 `1.000`、>8 护栏 no harm、90 天半衰期与 4x harmful、PITFALL 保留原文、账本回滚与缺 blob fail-closed 全过）。
  - `npm run gate:fast`：exit 0，**59 套件 6631 passed / 0 failed**（新增 `test/skill-v2.test.mjs` 112/0，`test/mutations.test.mjs` 83/0，`perf-budget.mjs` 6/6 ok）。
  - `npm run gate:mutate -- --changed`：全量 11 受影响套件 + 微修复验 4 套件（含新增第 15 套 `scripts/mutate-skill-v2.mjs` 7/7）全部 **0 survived / 0 not applied / 0 crashed**，无遗留 `.mutate.lock`。
- **独立审查**：12 单元（R1–R12）+ 4 轮 delta-only 复核（D1–D4）全部使用全新一次性 Codex 实例，首轮 1 P1 / 17 P2 全修复收敛至 0 P0 / 0 P1 / 0 P2（见 `R-20261212-skill-evolve-v2-phase1`）。
- **Remote Web UI 配对真机验收**：重启 DSH 宿主加载 `6854814` 后，QA 逐条执行冻结用例 **`TC-01`–`TC-13` 全部 13/13 PASS**，并 100% 清理还原全部测试技能/候选/账本/UI 状态（详见 [`docs/tasks/2026-12-11-skill-evolve-v2-phase1.md`](../../tasks/2026-12-11-skill-evolve-v2-phase1.md)）。
- **后续排期**：
  - `skill-evolve` v2 **Phase 2**（活动量 + 失败/纠正一等优先后台 aux 复盘、跨会话历史证据闸门、确定性 `.archive/` 归档与 opt-in LLM 整合）；
  - 独立小缺陷：修复 `scripts/verify-live.mjs` 端口 cookie 名以匹配当前宿主。
