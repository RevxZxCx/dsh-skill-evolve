---
id: R-20261201-agent-shortcuts
date: 2026-12-01
type: review
status: applied
title: 建议带首轮审查：6 个一次性子代理，1 P1 + 10 P2 已修，12 P3 只记不修
packages: [ui-evolve, test, docs]
baseline: 5039 passed / 0 failed
---

# 2026-12-01 · 建议带的独立审查

范围：`91dacd5`（功能）+ `5ac4fca`（本轮修复），diff 约 1,000 行，按 `docs/27` §2 第 6 步
切成 6 个单元（存储读写 / 工具 / 路由 / 接线与提示 / 客户端 / 文档），各派**一次性**子代理
（`rev-storage-read`、`rev-storage-write`、`rev-tool`、`rev-routes`、`rev-wiring`、`rev-client`、
`rev-docs`），每个人格取技能内嵌的 Codex rubric 原文、输出契约取 `docs/31` §3（一行式
`[Pn] file:line — 什么坏了 — 怎么触发`）。

## 修掉的（P0/P1/P2）

| # | 级别 | 位置 | 问题 |
| --- | --- | --- | --- |
| 1 | **P1** | `client.js` 灰带 | 建议格只在 `expanded` 时画，而展开按钮在「一行就装得下」时被 CSS 隐藏——新卡片正是这个状态，**建议永远点不到**。修：建议条目的存在本身也是可展开的理由 |
| 2 | P2 | `client.js` promote | `write()` 在并发保存时返回 `undefined`，被当成成功：菜单关闭、弹出「已固化」，其实什么都没发 |
| 3 | P2 | `client.js` 菜单 | 选中条目被 FIFO 淘汰后菜单回落到第一条，按钮会固化用户没选的那条。修：不回落，直接关 |
| 4 | P2 | `session-state.js` `dropIfOrphan` | 判「孤儿」时没传 `shortcuts`：只有建议的会话文件会被清理侧删掉，而它正是重启后要留下的东西 |
| 5 | P2 | `index.js` 提示 | 用 `snapshot().delivered`（`chooseRows(delivered, produced)`）当「交付」，于是「只是写了 `docs/x.md`」也被说成「delivered」，白花一格 |
| 6 | P2 | 工具文案 | 成功文案说「点一下就留下」，实际点击是执行；留下要进编辑态。已改为如实说法 |
| 7 | P2 | `test/api` 字节断言 | 原来断言的 `read?.data?.agent ?? {}` 在字段缺失时只有 2 B，永远绿；满条带实为约 10.2 KB，方案里的 1,200 B 也一并改成 12,000 B 上限 |
| 8 | P2 | `test/api` 失败固化 | 只测了「找不到的 id」，没测「store 拒绝」；把项目段塞满 19 条后才真正走到 take/add 顺序 |
| 9 | P2 | `test/agent-shortcuts` 去重键 | 重复只用完全相同的三元组，把键改成 `name` 也不会红；补了「同名不同值是新建议」 |
| 10 | P2 | `docs/32` 六处 | 字节上限、v3 会被升成 v4（原写「不写回」）、工具依赖名（写成 `shortcutsFor/userItemsFor`）、提示原文（与实现不一致）、回退语义、`drop` 没有调用方（已在客户端补上丢弃按钮） |

## 记录未修的（P3，本轮不动）

- `readShortcutEntry` 不 trim：纯空白的 `name` 能通过读侧，写侧会拒；只影响手改/越界文件。
- 淘汰按 wall-clock `at` 排序：系统时钟回拨时，刚写入的一条可能被当成最旧淘汰。
- `savesThisTurn` 在 `agent/disposed` 时不清：每会话最多泄漏一个整数（`turn/end` 会清）。
- `budget.take` 对「重复建议」也计数：一轮里同一三元组发两次会花掉两格配额。
- 无 `session.id` 时报「建议带没接线」：文案不准确（带在，缺的是会话 id）。
- 工具省略 `icon` 时灰格画星标，固化后变 `terminal`：图标在固化时跳变。
- `docs/32` §7.3 的依赖描述、§7.6 的提示原文已按实现改正，但 §5 的「每会话状态文件增量 ≤1,200 B」只在值较短时成立（满值约 10.4 KB，已在表内注明）。

> 为什么 P3 不修：修 P3 会生成新 diff，招来下一轮审查——`docs/27` §2 第 6 步记的实测是
> 这个循环烧掉 100 分钟。本条把它们写在台账里，下一次动这一块时一并处理。

## 教训

1. **「恒真断言」有两种**：一种是被测代码变红，另一种是**断言取到的值本身就是 2 B 的
   `{}`**。后者在审查里比测试里更容易发现——所以 P2 那两条测试缺陷都是审查找到的，不是
   测试找到的。
2. **两次读者必须一致的地方，第三个读者最容易漏**：`keepsDocument` 有 `document`、
   `load`、`dropIfOrphan` 三个读者，我加了字段只改了两个；那条注释自己写着「三个读者必须
   一致」，仍然漏了。审查子代理直接指出第 1672 行。
3. **并行跑测试会污染变异结果**：本轮 5 个 CRASHED 全部是后台跑 `gate:mutate` 时我又并发跑
   了 `node test/run.mjs`；清空并发后同一条变异正常 KILLED。变异必须在独占状态下跑。
4. **`git checkout -- <file>` 会连未提交的功能改动一起回滚**：复现变异时用它恢复，丢了
   `api.js` 的全部改动。提交检查点之后再跑变异/回滚，是唯一安全的顺序。
