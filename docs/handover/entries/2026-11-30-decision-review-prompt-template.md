---
id: D-20261130-review-prompt
date: 2026-11-30
type: decision
status: applied
title: 审查流程改用子代理 + 技能 + 固化 Codex 提示词模板，弃用 dsh_code_review
packages: [docs]
baseline: 4852 passed / 0 failed
---

# 2026-11-30 · 审查提示词模板固化

## 用户裁决（m04180）

> 改手册吧，以后的审查不要求使用dsh_code_review，不过依然使用子代理和技能进行审查。对于审查的提示词模板，我们参考插件的提示模版固定我们文档的审查提示词模版，我认为这个插件的审查提示词可能是比较有价值的。

## 为什么需要这条决策

`docs/27-开发与集成手册.md` 第 6 步长期写着"一次 `dsh_code_review`"，但该工具**在模型侧根本不存在**。2026-11-30 完整核实：

| 事实 | 证据 |
| --- | --- |
| 插件已装、已启用 | `cordis.patch.yml:1134` `- id: michengai-code-review` / `disabled: false`；`node_modules/@michengai/dsh-code-review` v1.0.15 |
| 工具被**主动移除**，不是故障 | 插件迭代记录 `docs/07-迭代归档/2026/I010-对齐Codex纯命令模式与移除全局Tool/00-迭代总览.md`，v1.0.10（2026-11-10）："移除注册到 `ctx.tools` 的全局模型工具 `dsh_code_review`，主 Agent 上下文工具箱保持纯净，杜绝主模型在日常编写代码、修 bug 期间自发调用审查" |
| 源码佐证 | 插件 `lib/` 内**无任何 `ctx.tools.register`**；`lib/index.js:68` 只注册斜杠命令 `review`，`:36` `review-status`，`:32` `review-cancel` |
| 说明文档佐证 | `README.zh-CN.md:123`："不向主 Agent 注入全局工具（杜绝模型在编码时自发调用）" |
| 历史确实用过 | `~/.dsh/code-review/` 有 15 份真实报告缓存，最新 2026-11-15 |
| 即使存在也不能并行 | `lib/index.js` line 73：`if (active.has(agent.id)) throw new Error(t('当前会话已有审查运行，请等待或 /review-cancel。'))` |

**关键推论**：斜杠命令只有**人**能输入，模型无法触发。所以"要不要用 `dsh_code_review`"不是偏好问题，而是**架构上不可选**。

### 旧手册的自相矛盾

第 163 行承认存在"无 `dsh_code_review` 工具的环境"可以改派子代理；第 164 行又规定"审查工具或子代理超时/不可用时**必须阻塞，严禁降级为自审**"。两条规则互斥，导致每次审查都卡在同一个判断上——2026-11-29 那一轮就是这样：工具确实不存在，但手册没给合法出路，于是要么违规推进，要么无限阻塞。

## 决策

### D1 · 审查路径唯一化为"一次性子代理 + 技能 + 固定提示词模板"

| 件 | 职责 |
| --- | --- |
| `bounded-diff-code-review` 技能 | 决定审多大一块、几轮、何时停 |
| `docs/31-代码审查提示词模板.md` § 1 | 决定什么算 bug、优先级怎么定义 |
| 一次性子代理 | 实际审查者，每轮每单元新派 |

插件不再是主力。用户仍可手动 `/review` 做交叉验证，但**审查结论必须落 `R-` 条目**，不依赖 `~/.dsh/code-review/` 缓存（会过期、不随仓库走）。

### D2 · 提示词模板固化并锁定 sha256

新建 `docs/31-代码审查提示词模板.md`，逐字节嵌入 Codex 官方 rubric 原文：

| 项 | 值 |
| --- | --- |
| 上游 | `openai/codex` @ `a592c38c16cdd7623dacc9168926ebccedfb67d3` |
| 路径 | `codex-rs/prompts/templates/review/rubric.md` |
| sha256 | `ec60e7f36a1d1c2679ce095c0205ecc56f7dd8fb57707a13ef362072390f219f` |
| 许可 | Apache-2.0 |
| 体量 | 95 行 / 7685 字节 |

**校验已验证**：从 `docs/31` 抽出的代码块正文与插件自带副本**逐字节相等**，sha256 一致；文档内给出的校验命令已实跑，输出与表中一致。

### D3 · 为什么必须固化，而不能继续"内联八条"

旧 skill 里有一份**压缩版**八条判据。对比原文后发现它丢的正是最关键的部分：

| Codex 原文有 | 压缩版 |
| --- | --- |
| P0/P1/P2/P3 的**定义** | 无。而手册要求"P0/P1 一批修完"，审查者只能猜 |
| 规则 1 含 **maintainability** | 丢 |
| 评论规范 8 条（不夸大严重性、语气克制、不奉承） | 只剩 2 条 |
| Repository Rule Attribution（引用最小区间行号、禁止编造） | 无 |
| `overall_correctness` 判定 | 无 |
| 行范围 5–10 行上限 | 无 |

其中 **P0 原文那句才是要害**："Only for universal issues that do not depend on any assumptions about the inputs." 压掉之后，"这个变量可能为 null"就会被当成 P0。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `docs/31-代码审查提示词模板.md` | **新建**（296 行）。五节：为什么固化 / 第1节 rubric 人格原文 / 第2节 短任务模板 / 第3节 输出契约 / 第4节 规则溯源 / 第5节 派发方式 |
| `docs/27-开发与集成手册.md` | 第 6 步整节重写（141–185 行），三件套 + 派发拼装规则 + 两条硬约束 |
| `~/.dsh/skills/bounded-diff-code-review/SKILL.md` | "Choosing the reviewer" 整节重写（子代理唯一路径）；"The bug definition" 的压缩版换成指向 `docs/31` 的对照表；frontmatter、规则⑦引用、fan-out 统计、计时注意事项共 5 处失效表述修正 |

## 明确不做

- **不改 Codex rubric 一个字符**。它的价值来自与上游逐字一致，本地化改写会让 sha256 失去意义。
- **不用 rubric 自带的 JSON schema**。实测 15/15 份缓存报告 `findings` 数组全空，优先级只散落在最长 20654 字符的 prose 里。改用一行式 `[Pn] file:line — 什么坏了 — 怎么触发`。
- **不删用户手动 `/review` 的权利**，只是不再作为流程必经环节。
- **不改 `docs/handover/01-status.md` 里历史使用记录**——那是历史，只读。

## 验收

| 项 | 结果 |
| --- | --- |
| `docs/31` 嵌入正文与插件副本逐字节相等 | ✅ `embedded equals source: True` |
| 文档内校验命令实跑输出 = 表中 sha256 | ✅ `ec60e7f36a1d1c2679ce095c0205ecc56f7dd8fb57707a13ef362072390f219f` |
| `docs/27` 第 6 步不再要求 `dsh_code_review` | ✅ 全文仅剩 1 处，且是"不要再用"的说明 |
| 行尾统一 LF | ✅ `docs/31` CRLF=0 |
| skill 中失效表述清理 | ✅ 剩余 3 处 `dsh_code_review` 均为"它已不存在"的历史说明，非可执行指令 |
