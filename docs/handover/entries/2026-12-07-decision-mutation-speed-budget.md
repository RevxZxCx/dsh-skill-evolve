---
id: D-20261207-mutation-speed-budget
date: 2026-12-07
type: decision
status: applied
title: 缩短持久化测试防抖、启用变异首败短路并增设单套件耗时预算与变异准入标准
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5747 passed / 0 failed（persistence.test.mjs 3514ms）；gate:mutate --all 12 套 518.8s（0 survived）
---

# 2026-12-07 · 变异测试提速与耗时防反弹门禁

针对全量 12 套变异曾涨至 `23.2 min` 的四大根因（`persistence.test.mjs` 真等 1s 防抖 × 27 次占 `48.8%`、`client`/`api`/`index` 等大单测无早停全跑、缺少慢测试拦截），拍板落地四道轻量机制：

## 决策

1. **注入测试期短防抖 `options.persistDelayMs`（不改生产默认值）**：`packages/ui-evolve/lib/index.js` 在 `options.persistDelayMs` 为非负有限数时透传给 `SessionState`；`test/persistence.test.mjs` 统一传 `25 ms` 并增加断言锁定 `WRITE_DELAY_MS === 1000`。单套件从 `22–24 s` 降至 `3.5 s`，`mutate-persistence.mjs` 从约 `11 min` 降至 `75.6 s`（`8.7×` 提速）。
2. **`test/run.mjs` 强制单套件耗时预算**：每个 `*.test.mjs` 打印运行毫秒数，默认超过 `4000 ms` 输出 `WARN [slow-suite]`，超过 `8000 ms` 直接失败（支持 `SKILL_EVOLVE_SUITE_WARN_MS` / `SKILL_EVOLVE_SUITE_MAX_MS` 覆盖）；在 `test/runner.test.mjs` 补两条回归用例。
3. **重型测试集支持 `DSH_MUTATE_FAIL_FAST=1` 首败短路 + `gate:mutate` 分套件耗时统计**：
   - `client` / `api` / `index` / `persistence` / `session-state` 五套测试在 `DSH_MUTATE_FAIL_FAST=1` 下首条断言失败即打印 `passed/failed` tally 并退出 `1`（正常 `npm test` / `gate:fast` 不启用，仍跑全量；所有临时目录通过 `exit` hook 清理，无泄漏）。
   - `scripts/gate-mutate.mjs` 默认开启 `DSH_MUTATE_FAIL_FAST=1`（`--no-fail-fast` 可关闭），打印每套实际耗时及总耗时排序，并对超过 `120 s` 的套件输出 `WARN [mutate-budget]`。
4. **文档固化行为不变量准入标准**：在 `AGENTS.md` §3（第 8 条，全文件保持 54 行）与 `docs/27` §2/§3 写明单套件耗时预算、优先独立建小单测文件，以及「只为付费/轮询闸门、持久化/防丢失、安全边界、状态机/竞态四类行为不变量加变异，不为纯样式/文案快照加变异」。
