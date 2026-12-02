---
id: R-20261202-repeat-budget
date: 2026-12-02
type: review
status: closed
title: 命令重复提醒与预算分流：6 单元独立审查，5 个 P2 已修、1 个 P3 只记
packages: [ui-evolve, test, docs]
baseline: 5155 passed / 0 failed（审查前）→ 5164 passed / 0 failed（修复后）
---

# 2026-12-02 · 审查记录

按 [`bounded-diff-code-review`](../../../docs/31-代码审查提示词模板.md) 的规则：diff 948 行 **> 600**，切成 6 个单元（每单元 ≤ 3 文件、≤ ~240 行），**每个单元一个一次性子代理并行**，rubric 逐字取自 `docs/31`（门禁校验其与上游一致）。修复后只喂 delta 做一轮复核。

## 单元与结果

| 单元 | 范围 | 结果 |
| --- | --- | --- |
| `review-transcript` | `transcript.js` | 2 P2 |
| `review-tool` | `quick-actions-tool.js` | 2 P2 |
| `review-wiring` | `index.js` + `gate-mutate.mjs` + `mutations.test.mjs` | 0 finding（"patch is correct"） |
| `review-tests-a` | `test/command-shortcuts.test.mjs` 前半 | 1 P2 |
| `review-tests-b` | 同文件后半 | 1 P3 |
| `review-mutations` | 13 个新变异锚点 | 0 finding（逐个 import 运行时值核对，非文本比对） |

## 五个 P2 与修法

1. **Windows 路径泄漏进提示**（`quick-actions-tool.js` 的 `deliverySentence`）：搬家时把分隔符正则写成只含 `/`，而 `transcript.delivered` 里是 `canonicalPath()` 归一后的反斜杠路径 → 每步渲染的提醒里出现整条绝对路径。修：双分隔符 + 断言（`F:\repo\docs\a.md` → `a.md`）+ 变异锚点。
2. **脚本提醒带实时次数**：正文写入 `3 times`，脚本再跑一次正文就变，破坏「发布后逐字节不变」——那正是"一轮最多一次"的实现方式。修：两种都用 `more than once`，并给脚本分支补逐字节断言。
3. **命令键被切到 120 字符**：两条共享前缀的不同命令并成一条（`--suite=a` / `--suite=b`），且前缀超长时脚本名落到切口之外完全看不见。修：键保留整条归一化命令（长度由每轮 200 次调用兜底），只把展示截到 120；脚本名从整条命令里找。补两条断言 + 两个变异锚点。
4. **疑问守卫窗口太窄**：「怎么把 npm test 存成快捷方式」被判成请求——恰是守卫要挡的形状，误判会把模型的自作主张写进用户手工维护的 19 格。修：窗口 10 → 24 字符，并把 `，`/`,` 纳入分句边界；「不用查了，把 npm test 存成快捷方式」因此仍然命中（前半句的否定不再否决后半句的请求）。
5. **测试注释自相矛盾**：turn-end 块上方残留「只有回合结束会清零」，而下方注释与实现说的是「完成的回合保留计数，下一个回合清零」。修：删掉残留两句。

## P3（只记不修）

- `test/command-shortcuts.test.mjs` 的「and neither cap moved the other」只重复了落点断言，没有断言另一套预算仍为 0。真正的独立性由相邻两处 `counts` 断言兜住，所以这条是死重而不是缺口。按协议 P3 本轮不修——修它会再生一个 diff，再引一轮审查。

## 复核

一轮 delta 复核（`verify-fixes`）：五个 P2 是否移除触发点 + 是否引入新 P0/P1。结论见本目录同批状态分片。

复核（`verify-fixes`，只喂 delta）结论：**五个 P2 全部移除触发点，无新增 P0/P1**，`patch is correct`。

复核同时留了一条观察（不是缺陷，是设计选择）：疑问守卫仍是**距离有界**的，
「怎么把这个每天都要跑好几遍的 npm test 验收命令存成快捷方式」（动词与疑问词相距 >24 字）仍会被判成请求。
判据保守方向的意思是"漏判 → 进灰带"，但这里的方向相反（进用户区），所以这条记为 P3 待收尾：
真要修，应当按"问句标志 + 句内是否有请求语气"判，而不是继续放大窗口。
