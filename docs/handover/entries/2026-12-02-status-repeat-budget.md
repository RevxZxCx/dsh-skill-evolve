---
id: S-20261202-repeat-budget
date: 2026-12-02
type: status
status: applied
title: 第二期落地：命令/脚本重复提醒、跨环境形状识别、快捷方式预算分流
packages: [ui-evolve, test, scripts, docs]
baseline: 5155 passed / 0 failed → 5164 passed / 0 failed
---

# 2026-12-02 · 第二期状态

## 已完成

| 面 | 落地 | 证据 |
| --- | --- | --- |
| 识别 | `isCommandCall` 参数形状优先、工具名词元兜底；`normalizeCommand`；`scriptNameOf` | `test/command-shortcuts.test.mjs`（114 断言） |
| 计数 | 每轮 `commandCounts` + `scriptCounts`；命令优先于脚本；阈值 2；`view().repeats` | 同上 + 逐字节稳定性断言 |
| 意图 | `wantsShortcut`（否定/疑问守卫、分句边界、中英分开） | 同上表驱动 |
| 提示 | `shortcutHint()` 纯函数：建议带已有 > 用户已要求 > 有重复 > 有交付 > 空 | 优先级与文案断言 |
| 落点 | 用户栏（≤3/轮，`scope: project`）与灰带（≤2/轮）双路径，互不吃预算；重复不扣额度 | 工具套件 + 两条 `counts` 断言 |
| 变异 | 15 个新锚点，`quick-actions-tool.js` 首次进入变异覆盖 | `203 killed / 0 survived / 0 not applied / 0 crashed` |

## 数字

- `npm run gate:fast`：**5164 passed / 0 failed**（第一期 5050 → 本期 5164）
- perf 六项与改前一致：`payload-real` 18,076 / 32,768 B；`payload-ceiling` 60,934 / 81,920 B；`elapsed-real` 3.5 / 200 ms；`state-file-bytes` 41,941 / 65,536 B
- 新提示正文 ~330 字符（预算 ≤480 字符 ≈ 120 token），**一步一渲染**，故按步计成本
- 审查：6 单元 + 1 轮复核，5 P2 修复，1 P3 只记（`R-20261202-repeat-budget`）

## 未闭环

1. **真机验收**（需宿主重启）：`npm run verify:live`；本轮要看的四件事——
   - 重复命令跑两次后，模型在**写最终答复那一步**是否真的看到提醒；
   - 同轮用户说「把这个存成快捷方式」→ `/quick-actions` 的用户段 +1 且 `agent` 段不变；
   - 用户没说 → 只有 `agent` 段 +1；
   - 灰带观感（展开后的灰格、`new` 点、固化菜单、编辑态删除按钮）人眼看一次。
2. **P3 收尾清单**（沿用 + 本期新增）：
   - `readShortcutEntry` 无 trim；FIFO 按墙钟 `at` 而非插入序；
   - `savesThisTurn` 未在 `agent/disposed` 清空；
   - 疑问守卫仍是距离有界（>24 字仍会漏判，方向是"进用户区"）；
   - 测试里「and neither cap moved the other」是死重断言。
3. **文案总收尾**：用户明确留到最后统一改（`docs/33`、工具描述、提示正文的中英一致性）。
