---
id: D-20261207-workflow-guards
date: 2026-12-07
type: decision
status: applied
title: 流程优化三项护栏：审查并发≤3、禁空转轮询与防死锁变异互斥锁
packages: [scripts, test, docs]
baseline: gate:fast 5540 passed / 0 failed
---

# 2026-12-07 · 开发流程效率与防碰撞护栏

针对 `feat/ui-settings-review-redesign`（269.6 min）复盘定位到的三项流程耗时与撞车根因，拍板并落地以下护栏：

## 决策

1. **审查子代理并发硬上限 ≤ 3 个/批**：在 `AGENTS.md` §3、`docs/27` §2 第 6 步与全局审查技能 `bounded-diff-code-review/SKILL.md` 同步限制并行在途审查子代理最多 3 个（超出分批补位），避免一次性拉起 8–11 个子代理打满 API 并发导致单轮 200–380 s 长尾（Codex rubric 原文未改动，`check:review-skill` 校验通过）。
2. **严禁主会话空转轮询等待**：在 `AGENTS.md` §3 与 `docs/27` §2 第 4/6 步明确禁止主会话在派发后台任务/审查子代理后调用 `true`、`echo`、`sleep`、`tail`、`until` 占回合等待；无独立工作时直接结束回合等待回调通知。
3. **防死锁 `.mutate.lock` + `npm run mutate:unlock` + `test/run.mjs` 拦截**：
   - 新增 `scripts/mutation-lock.mjs`（刻意避开 `mutate-*.mjs` 命名，因 `test/registration.test.mjs` 与 `test/docs.test.mjs` 会把 `mutate-*.mjs` 识别为变异套件），由 `gate:mutate` 持有 `.mutate.lock`（`--list` / `--dry-run` 不加锁），并向变异子进程注入 `DSH_MUTATE_CHILD=1`。
   - **四重防死锁保障**：`wx` 原子创建 + PID 存活性与 2 小时 TTL 自动清理 + `.mutate.lock.cleanup` 串行化过期清理（消除多进程清理 TOCTOU 竞态）+ UUID `token` 校验释放 + `npm run mutate:unlock`（`--status` / `--force`）手动紧急解锁。
   - `test/run.mjs` 入口检测到非变异子进程的存活 `.mutate.lock` 时快速退出 1，杜绝并行测试踩到被临时变异的源码造成假红。
