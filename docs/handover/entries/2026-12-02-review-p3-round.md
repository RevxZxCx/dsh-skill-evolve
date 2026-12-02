---
id: R-20261202-p3-round
date: 2026-12-02
type: review
status: closed
title: P3 收尾轮审查：2 单元，1 P2 + 3 P3（全是空断言），已修并逐条证明会失败
packages: [ui-evolve, test, scripts, docs]
baseline: 5175 passed / 0 failed → 5177 passed / 0 failed
---

# 2026-12-02 · P3 收尾轮的审查

范围：`eef5527`（P3 六条收尾），diff 564 行 / 13 文件。按 `bounded-diff` 的 200–600 行档
切成 **2 个互不相交的单元**：生产代码（`session-state` / `transcript` / `quick-actions-tool` /
`index`）与测试+变异+文档（3 个测试文件、2 个变异脚本、`docs/30`、`docs/33` §6.1/§10.2、原型）。
各派一次性子代理（`review-p3-code`、`review-p3-tests`），rubric 取 `docs/31` 原文。

## 结果

| 单元 | 结论 |
| --- | --- |
| 生产代码 | **0 findings**，`patch is correct`（7 条契约逐条核对，还实测了空串/普通/否定/疑问四类输入） |
| 测试与文档 | **1 P2 + 3 P3**，全部属于同一类：**断言在，但不会失败** |

## 修掉的四条

| # | 级别 | 问题 | 修法与证据 |
| --- | --- | --- | --- |
| 1 | **P2** | 读侧 FIFO 用**两行**夹具，而排序只发生在超容分支里——把修复前的 `sort((a,b)=>a.at-b.at)` 原样放回去，全套仍 5175/0 | 夹具改成 6 行且 `at` 与文件序相反（保留 `s_1..s_5`），并新增锚点「the read path puts the clock back in charge of eviction」；该锚点被 1 条断言杀死 |
| 2 | P3 | `agent/disposed` 清两套预算既无断言也无锚点：删掉那两行，`node test/run.mjs` 仍 5175/0 | 在 `test/index.test.mjs` 里用现有夹具：同一 agent 连存两条 → 第三条 `turn-full` → `emit('agent/disposed')` → 再用**同一 id** 存一条必须成功。实测移除修复后该套件 **296 passed / 1 failed** |
| 3 | P3 | 「a re-suggested row keeps its old place」锚点改成 `splice(index, 0)` 后会**重复插入**，被「行数不变」类断言杀死，而不是它声称的顺序断言 | 锚点改成修复前的**整块形状**（不 splice、不 push），由「a repeat moves ahead of the rows it was older than」杀死 |
| 4 | P3 | `docs/30` 写「斜杠命令与单行 shell 行的区别只在点击后是否自动提交」，而 `client.js` 对两者走同一条 `seedDraft + submit()` 路径 | 改为「都被提交，区别在宿主拿到文本后怎么解释它」 |

## 这一轮的教训

**「有断言」不等于「断言会失败」。** 上一轮把 P3 全部记成「已修」，其中三条的覆盖是空转的：
夹具小于触发分支、修复点在闭包里没有任何入口、锚点命中了相邻缺陷。判定办法只有一个——
**把修复删掉，看哪条断言红**。本轮四条都用这个办法验过，数字写进上表。

另外两条流程事故（都是同一天）：

- 变异的 `from` 若含正则反斜杠，**审计解析器比 JS 运行时宽容**：审计用 `"\\s"` 解出 `\s` 能匹配，
  而 JS 运行时把未知转义吞成 `s`，于是运行时 NOT APPLIED。凡锚点里有反斜杠，写完要用
  `Function('return ' + literal)` 现场取运行时值再比对。
- 一次「删掉修复 → 跑测试 → 恢复」的脚本因控制台编码（GBK）崩在恢复前，`lib/index.js`
  停在半改状态。有备份才没出事。**这类验证脚本的恢复必须写在 `finally` 里，且备份路径在仓库外。**
