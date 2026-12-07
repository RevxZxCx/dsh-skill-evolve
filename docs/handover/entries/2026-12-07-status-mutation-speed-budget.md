---
id: S-20261207-mutation-speed-budget
date: 2026-12-07
type: status
status: done
title: 变异提速与单套件耗时预算落地：全量 12 套从 23.2 分钟降至 8.6 分钟（0 逃逸）
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5747 passed / 0 failed；gate:mutate --all 12 套 518.8s（0 survived / 0 not applied / 0 crashed）
---

# 2026-12-07 · 变异提速与耗时预算收尾

决策依据见 [`D-20261207-mutation-speed-budget`](./2026-12-07-decision-mutation-speed-budget.md)，独立审查见 [`R-20261207-mutation-speed-budget`](./2026-12-07-review-mutation-speed-budget.md)。

## 实测对比

| 指标 | 优化前基线 | 优化后实测 | 降幅 / 状态 |
| --- | --- | --- | --- |
| `test/persistence.test.mjs` 单跑 | `22.2–24.1 s` | **`3,514 ms`**（`129 passed, 0 failed`） | **-84.8%**（低于 4s 告警线） |
| 全量 55 套单测告警数（> 4s） | 1 个（24.1 s） | **0 个** | 全绿无告警 |
| `scripts/mutate-persistence.mjs`（84 条） | ~660 s（约 11 min） | **`75.6 s`** | **8.7× 提速** |
| `npm run gate:mutate -- --all`（全部 12 套） | `23.2 min`（1,392 s） | **`518.8 s`（8.6 min）** | **-62.7%**（0 survived / 0 crashed） |

- 注：`scripts/mutate-language-and-files.mjs`（218 条）本次实测 **`137.3 s`**，触发了新增的 `120 s` 预算提示 `WARN [mutate-budget]`，可作后续按需精简低价值 UI 快照锚点或按函数拆分的观测基准。
- 验证：`npm run gate:fast` **5747 passed / 0 failed**，独立一次性审查收敛 **0 P0/P1/P2**。
