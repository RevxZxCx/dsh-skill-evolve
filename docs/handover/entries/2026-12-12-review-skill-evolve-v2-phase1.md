---
id: R-20261212-skill-evolve-v2-phase1
date: 2026-12-12
type: review
status: closed
title: skill-evolve v2 Phase 1 独立一次性 Codex 审查（R1–R12 + delta D1–D4）：1 P1 / 17 P2 全修复收敛
packages: [core, skill-evolve, ui-evolve, scripts, test]
baseline: gate:fast 6631 passed / 0 failed；eval:skills 17/17；mutate 0 survived
---

# 2026-12-12 · `skill-evolve` v2 Phase 1 独立 Codex 审查记录

- **审查机制**：严格执行 `bounded-diff-code-review` 与 `docs/31` Codex rubric 原文（sha256 `ec60e7f3…190f219f`），全量 50 个切片归并为 **12 个逻辑单元（R1–R12）** + 4 轮 **delta-only 复核（D1–D4）**，全部使用**全新一次性** `claude`（`auto/deepseek-v4.1-flash[1m]`）实例，并发严格 ≤ 3，绝不复用、绝不自审。
- **收敛统计**：首轮 R1–R12 拦下 **0 P0 / 1 P1 / 17 P2**（全部一次性修复并补齐回归单测），随后 delta 复核 **D1–D4 全部 `VERDICT: patch is correct`（0 P0 / 0 P1 / 0 P2）**。

## 首轮已拦下并修复收敛的 P1 / P2 摘要

- **前端（1 P1 + 3 P2，R8/R9 → D2 0 findings）**：
  - `[P1]` `client.js:8916` `SkillPopover` 底部误用未定义 `busy`（实际为 `writing`）致点开浮层崩溃 → 全部改为 `writing` 并补真实挂载渲染单测；
  - `[P2]` `client.js:8807` `rollback` 回调盲目 `setMeta(outcome.skill)` → 改为先失效 30s 缓存、区分对象/null/`missing` 态；
  - `[P2]` `client.js:3852-3861` 灰带星标缺键盘 Enter/Space 处理 → 补齐 `onKeyDown`；
  - `[P2]` `client.js:7662-7666` `decide()` `discard` 收到 `ok:false` 误删本地行 → 统一拒稿分支保留行并报错。
- **后端（11 P2，R2–R6 → D1 0 P0/P1/P2）**：
  - `skill-ledger.js` blob 改为临时文件 + rename 原子写与读校验、强制 64 位 hex sha256 校验防路径穿越；
  - `path-rules.js` 补读宿主 `event.data.meta.path` 与剥离相对路径前导 `./`；
  - `tools.js` / `store.js` `helpful` 反馈刷新 `validated`、patch 继承原文件 `when-to-use`；
  - `skill-evolve/index.js` `pathRules()` 改用 `pathRulesGen` 世代号防丢并发失效、自动降级不污染手动 `demoted`、并发双批准写锁内重读 `stage` 幂等、`rollbackLedgerEntry` 进锁复位队列行并返回一致元数据、`finalize` 对旧行重跑陈旧校验。
- **测试/评测（3 P2，R10/R11 → D3 0 findings）**：
  - `mutate-skill-v2.mjs`（7 锚点）正式登记入 `test/mutations.test.mjs` 审计（83/0）；
  - `eval-skills.mjs` 冻结目录字节 diff 改为真实二次渲染对比；
  - `test/skill-v2.test.mjs` 补负分下界与反向边界断言。
- **真机验收微修（D4 0 findings）**：`api.js:propose()` 补齐 `status` 字段、`client.js` `paths=[]` 显式显示「路径触发：无」与 `.dsse-skill-pop` `box-sizing: border-box`。

## P3 与真机观察项（按规则只记不修）

1. `[P3] packages/ui-evolve/lib/api.js:1410` — `SKILL_WRITE_ACTIONS` 普通对象查找可改为 `Object.hasOwn` / `Set` 防 `toString`/`__proto__` 返回 405 而非 404。
2. `[P3] packages/skill-evolve/lib/index.js:2674-2678` — 回滚复位队列行残留 `awaitingFinal` 及“撤回的撤回”队列行状态边缘；`index.js:1794-1799` 与 `packages/skill-evolve/README.md:300` 自动降级目录文案微差。
3. `[P3] packages/skill-evolve/lib/tools.js:145-146` — `create` 预览 diff 对空 `before` 多输出一条空减号行。
4. `[P3] packages/ui-evolve/lib/client.js:8312-8315` — `data-tone="ok"` 缺少显式高亮色规则（呈现中性灰）。
5. `[P3] test/review-fixes.test.mjs:592-601`、`test/index.test.mjs:2761-2763` — 少量测试断言清理与注释对齐。
6. **真机观察项**：`scripts/verify-live.mjs` 仍将端口哈希进本机 cookie 名，而当前 DSH 宿主生成 cookie 名已忽略端口（返回 401；端口剥离探针全部 200），建议后续单开缺陷修复 `scripts/verify-live.mjs`。
