---
id: S-20261206-ui-process-optimizations
date: 2026-12-06
type: status
status: done
title: 开发流程优化落地：变异写盘重试、live-probe 探针、审查按单元喂 diff
packages: [docs, scripts, test]
baseline: gate:fast 5421 passed / 0 failed；gate:mutate --changed 11 套全部 PASS
---

# 2026-12-06 · 开发流程优化

复盘结论与决策见 [`2026-12-06-decision-process-optimizations.md`](./2026-12-06-decision-process-optimizations.md)。本条记录落地结果。

## 落地内容

| 优化 | 文件 |
| --- | --- |
| 变异写盘统一重试，只重试瞬时锁错误 | 新增 [`scripts/write-with-retry.mjs`](../../scripts/write-with-retry.mjs) 与 [`test/write-with-retry.test.mjs`](../../test/write-with-retry.test.mjs)；11 个变异脚本全部改用该 helper，删除 4 份本地副本 |
| 真机探针脚本化 | 新增 [`scripts/live-probe.mjs`](../../scripts/live-probe.mjs)、`package.json` 的 `probe:live`、[`docs/27` §1](../../docs/27-开发与集成手册.md) 与 [`docs/35` §1.1](../../docs/35-ui-evolve-UI设计与扩展规范手册.md) 的用法；失败路径默认清理浏览器与临时 profile |
| 审查按单元喂 diff | [`docs/27` §2 第 6 步](../../docs/27-开发与集成手册.md)：先落 `review-unit-*.diff`，禁止探索仓库；不相交单元可并行 |
| 门禁节奏 | [`docs/27` §2 第 3 步](../../docs/27-开发与集成手册.md)：迭代用单套件，全量 gate 放里程碑 |
| 台账时机 | [`docs/27` §2 第 8 步](../../docs/27-开发与集成手册.md)：等用户动作完成后再写 status |
| 变异卫生 | [`docs/27` §3](../../docs/27-开发与集成手册.md)：运行中禁止编辑被变异文件；先停浏览器/注入；崩溃后先恢复文件 |

## 验证

- `npm run gate:fast`：**5421 passed / 0 failed**。新增 `write-with-retry` 9 条断言。
- `npm run gate:mutate -- --changed`：**11 套全部 PASS**，计数包括 language 218、checklist 143、persistence 84、speed 74、suggest 140；0 survived / 0 not applied / 0 crashed。
- `npm run probe:live -- --eval "1+1"` → 值 `2`、退出 0；`--eval "throw new Error('boom')"` → 结果含错误、退出 1；`--timeout 1` → 退出 2；两次失败均未留下 Chrome 进程或临时 profile。
- 独立审查四轮收敛：U1/U2 0 发现；U3 1 条 P1（`fail()` 的 `process.exit` 跳过清理）→ 修复；U4 1 条 P2（连接错误落到退出码 1）→ 修复；U5 delta 复核 0 发现。
