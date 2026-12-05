---
id: DEF-20261206-monitor-tier-default
date: 2026-12-06
type: defect
status: fixed
title: 监视列三档宽度的中间档（340）比默认宽度（300）宽，一次吸附就把没人拖过的列拉宽
packages: [ui-evolve, test, docs]
baseline: gate:fast 5398 passed / 0 failed
---

# 2026-12-06 · 中间档与默认宽度不一致

## 现象

`ui-evolve` 监视列的拖拽手柄提供三档宽度，**中间档明显偏宽**：一个从没拖过手柄的人，列宽是配置默认的 `300`，但只要走过任何一次吸附（拖拽起始档、松手写回、非有限值回落），宽度就被拉到 `340`。

## 根因

三处数字各说各话：

| 位置 | 值 | 含义 |
| --- | --- | --- |
| `packages/ui-evolve/lib/config.js:100` | `monitorWidth: z.number().default(300)` | 列打开时的默认宽度 |
| `packages/ui-evolve/lib/client.js` `MONITOR_DEFAULT_WIDTH` | `300` | 客户端在配置缺失时用的默认宽度 |
| `packages/ui-evolve/lib/gutter.js` `MONITOR_WIDTH_TIERS` | `[220, **340**, 460]` | 拖拽吸附的档位 |

`snapMonitorWidth(300)` 取最近档：`|300-220| = 80` vs `|300-340| = 40` → **340**。于是「默认宽度」从来不是任何一个档位，`snapMonitorWidth` 的非有限回落也返回 `340`——两处默认都不在档位上。

## 修法

中间档改为默认宽度：`MONITOR_WIDTH_TIERS = [220, 300, 460]`（`gutter.js`，唯一几何源），`npm run sync` 把内联几何块同步进 `client.js`（`test/gutter-drift.test.mjs` 21/21 逐字比对通过）。连带：

- `snapMonitorWidth(300) === 300`：默认宽度从此是它自己的档位。
- 非有限回落从 `340` 变成 `300`，与两处默认值一致。
- 平局中点由 `280 / 400` 变为 `260 / 380`，仍向宽档解。
- 档位不再等距（步长 80 与 160）——这是结果，不是代价：等距是「对称好看」，而中间档必须等于默认宽度。
- `client.js` 中生成区之外的手写 grip `title` 文案改为「窄 220 / 中 300 / 宽 460」。

## 为什么测试没抓到

`test/monitor.test.mjs` 把档位表当成**契约**逐字断言（`JSON.stringify(MONITOR_WIDTH_TIERS) === '[220,340,460]'`），并逐条钉住 `280 → 340`、`399 → 340`、`NaN → 340`。这些断言在档位表写错的那天**同时变成把 bug 固化下来的断言**：它们证明的是「档位是 340」，而不是「默认宽度不会被吸附改掉」。缺的正是那一条跨模块不变量——**默认宽度必须是档位之一**。本次补上：

- `the default width snaps to itself`：`snapMonitorWidth(300) === 300`
- `and the configured default is one of the tiers`：`MONITOR_WIDTH_TIERS.includes(300)`
- 中点与回落的期望值随档位一起更新（`260 → 300`、`379 → 300`、`380 → 460`、`NaN → 300`）

`test/gutter-drift.test.mjs` 的内联一致性探针也从旧中点 `279/280/340/399/400` 换成 `259/260/300/379/380/460`，否则它继续只验证「两边一样」而碰不到边界。

## 横扫同形（`docs/27` §8 B3）

- `placeMonitor` 在 `asked` 非有限时用 `wanted = MONITOR_MAX_WIDTH`（最宽档），与「无配置时用默认宽度」的直觉相反；但客户端永远传有限值（`bridge.monitorWidth > 0 ? bridge.monitorWidth : MONITOR_DEFAULT_WIDTH`），该分支在真机不可达，本次不动，仅记录。
- 其余「默认值 vs 选项表」配对（`suggestionCount` 的 2–3 夹取在 `clampCount`、`topCard` 的 `recap|quick`）都已由各自测试钉住，未发现同类不一致。

## 连带文档

- `packages/ui-evolve/README.md` 的 `monitorWidth` 行：档位改 `220 / 300 / 460`，并写明「中间档就是默认宽度」。
- `docs/35`（活手册）§4.1 与上线核对清单：三档改为 `220 / 300 / 460`，并记下「中间档必须等于默认宽度」这条不变量与本缺陷编号。
- `docs/34` 与 `docs/tasks/2026-12-04-…` 中的旧 `[220, 340, 460]` 属历史记录，按仓库红线不改写。
