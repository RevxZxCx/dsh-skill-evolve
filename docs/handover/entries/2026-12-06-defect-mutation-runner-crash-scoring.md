---
id: DEF-20261206-mutation-runner-crash-scoring
date: 2026-12-06
type: defect
status: fixed
title: 变异脚本把「没跑出 tally 的套件」算成负数，抵消真实失败，三条已被杀死的变异被报成 SURVIVED
packages: [scripts]
baseline: gate:fast 5398 passed / 0 failed；mutate-guards 8/8 killed；mutate-checklist-panel 141/141 killed
---

# 2026-12-06 · 变异运行的崩溃计分把 killed 伪装成 survived

## 现象

`node scripts/mutate-guards.mjs` 长期报 **5/8 mutations killed**，三条 SURVIVED：

1. `usableRect accepts a rect with one missing edge (the original bug)`
2. `placeNear lets a popover start past the left edge`
3. `placeNear ignores the rectangle it was told to keep clear`

看上去是三条覆盖缺口。实际**三条都被真实断言杀死了**：

| 变异 | 杀死它的断言 |
| --- | --- |
| `usableRect` 缺边 | `test/gutter-drift.test.mjs:191` — `every edge it is asked about is required` |
| `placeNear` 越过左边缘 | `test/placeNear.test.mjs:141` — `no window or anchor puts a popover off screen`（`left -8 at 760x1440 anchor 380,1640 w380`） |
| `placeNear` 无视避让矩形 | `test/placeNear.test.mjs:321` — `the detail card never covers the list it hangs off` |

## 根因（两处叠加）

1. **runner 跑了一个不存在的套件**：`scripts/mutate-guards.mjs` 里 `run({ ref: 'test/gutter.test.mjs' })`，而仓库里没有这个文件（gutter 几何的套件是 `gutter-drift` / `monitor` / `placeNear`）。`node` 回 `MODULE_NOT_FOUND`，输出里没有 tally。
2. **`failures()` 对「无 tally」返回 `-1`，而这个 `-1` 被加进了求和**：
   `const killed = failures(gutterOut) + failures(driftOut) + failures(clientOut) + failures(nearOut)`，
   随后 `killed > 0 ? 'killed' : 'SURVIVED'`。于是每个变异都带一个 **-1** 偏移：真实失败数恰好为 1 时，`-1 + 1 = 0` → 报 SURVIVED。

两条合起来，就是「一个证明不了任何事的套件，把真实失败吃掉了」。修完后 8/8 全部 killed、退出码 0。

## 修法

**`scripts/mutate-guards.mjs`**
- 套件列表改为真实存在的四个：`gutter-drift` / `monitor` / `client` / `placeNear`（`monitor` 才是当初那个名字想指的东西——它拥有 `placeMonitor` 与宽度档位）。
- 判定改为三分类：`crashed`（任一套件无 tally）/ `killed`（真实失败 > 0）/ `SURVIVED`；**无 tally 不再参与求和**，且 `crashedCount > 0` 让运行失败（`process.exitCode = 1`）。
- 文件头注释补上第三条「烧过这个脚本的失败模式」。

**`scripts/mutate-checklist-panel.mjs`**（B3 横扫同形的同族缺口）
- 它的 `failures()` 数 `FAIL ` 行，崩溃套件得 0 → 被读作 SURVIVED。改为：输出里没有 `N passed, M failed` 即判 `crashed`，记 `CRASHED` 并让运行失败。实测仍 **141 killed / 0 survived / 0 not applied**（新检测未误伤）。

## 为什么测试没抓到

这两个脚本**没有自己的测试**：它们的正确性靠「跑一次看结果」，而结果本身正是错的——`5/8` 被当成基线接受了一个多月（本仓 `docs/27` §3 把它列为「自检」套件，默认它绿）。真正缺失的判据是：**一个套件没跑出 tally 时，这次运行不构成任何结论**。这条判据现在写进了两个脚本的注释与判定里。

## 横扫同形（`docs/27` §8 B3）

| 脚本 | 崩溃分类 | 结论 |
| --- | --- | --- |
| `mutate-speed` / `mutate-suggest` / `mutate-language-and-files` | `run()` 内 `count < 0 → return -1` → 调用方三分类 | 已正确，不动 |
| `mutate-persistence` / `mutate-session-store` | `failed > 0 / === 0 / else` 三分类 | 已正确，不动 |
| `mutate-bundle` | 崩溃显式记 `{ killed: true, crashed: true }` | 另一套策略（崩溃即算杀死），不掩盖，不动 |
| `mutate-checklist-panel` | 只数 `FAIL ` 行 | **同族缺口，已修** |
| `mutate-guards` | `-1` 参与求和 + 套件不存在 | **本缺陷，已修** |

## 独立审查

按 `bounded-diff-code-review` 派发一次性子代理（单元＝两个脚本的判定逻辑，diff 很小）：

- 首轮 **0 P0 / 0 P1 / 1 P2 / 1 P3**。
  - **P2（已修）**：`mutate-checklist-panel.mjs` 的 CRASHED 复用 `failed` 计数器，汇总行把它报成 "not applied"——读者会去查漂移的锚点，而真相是套件没跑到 tally。修法：独立 `crashed` 计数器 + 汇总行改为 `killed / survived / crashed / not applied` 四段 + 退出条件加 `crashed === 0`。实测 `141 killed, 0 survived, 0 crashed, 0 not applied`，退出码 0。
  - **P3（只记不修）**：`mutate-guards.mjs` 的 `crashedCount` 算出后只进退出码、从不打印，汇总只输出 `killed/total`——纯因崩溃失败的运行看不出其中几条是 CRASHED 而非覆盖缺口（逐行结果里有 CRASHED，故仅汇总层信息缺失）。
- 增量复核（只喂 delta，一轮）：**0 条发现，patch is correct**。

## 连带事实

- `packages/ui-evolve/lib/gutter.js` 的注释里提到的 `test/gutter-fractional.test.mjs` 同样不存在（几何的分数取整用例实际在 `gutter-drift.test.mjs` 与 `monitor.test.mjs` 里）。属注释指向过期，本次未改，仅记录。
