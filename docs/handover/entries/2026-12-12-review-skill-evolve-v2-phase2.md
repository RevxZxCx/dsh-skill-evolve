---
id: R-20261212-skill-evolve-v2-phase2
date: 2026-12-12
type: review
status: closed
title: skill-evolve v2 Phase 2 独立一次性 Codex 审查（U1–U9 + delta D1–D2）：2 P1 / 10 P2 全修复收敛
packages: [core, skill-evolve, ui-evolve, scripts, test]
baseline: gate:fast 6854 passed / 0 failed；eval:skills 31/31；gate:mutate 11 套 0 survived
---

# 2026-12-12 · `skill-evolve` v2 Phase 2 独立 Codex 审查记录

- **审查机制**：严格执行 `bounded-diff-code-review` 与 `docs/31` Codex rubric 原文（sha256 `ec60e7f3…190f219f`），9 个高内聚单元（U1–U9）+ 2 个 delta-only 复核（D1–D2），全部采用**全新一次性** `claude`（`auto/deepseek-v4.1-flash[1m]`）实例，并发 ≤ 3，严禁复用、严禁自审。
- **收敛统计**：首轮 U1–U9 拦下 **0 P0 / 2 P1 / 10 P2**（前端 0 P1/P2），全部一次性修复并补齐 10 项回归测试；随后 delta 复核 **D1–D2 全部 `VERDICT: patch is correct`（0 P0 / 0 P1 / 0 P2）**。

## 首轮已拦下并修复收敛的 P1 / P2 摘要

- **U1 (`cross-session-evidence.js` + 测试，2 P1 + 1 P2)**：
  - `[P1]` 静态导入 Node 22.15+ `zstd` API 破坏本仓 Node ≥ 20 加载 → 改命名空间导入 + 运行时能力探测；
  - `[P1]` 8KB 头部截断在 60/60 真实生产会话里永远读不到 `turn/end`（落在 66–218KB）→ 改 64KB 流式多帧 magic 行走 + `StringDecoder('utf8')`，真机 574 会话冒烟 217ms 命中 16 个真实会话；
  - `[P2]` 单测新增真实嵌套多帧 `.zstd` >16KB 偏移中文命中测试。
- **U3 (`aux-review.js`，1 P2)**：`digestHistory` 仅收 `source.kind === 'user'` 过滤 86:15 宿主注入噪声。
- **U4 & U7 (`curator.js`，3 P2)**：`pruneEmptyArchiveDirs` 递归清空嵌套空目录；sweep 循环单条 try/catch 故障隔离且仍推进 `lastRunAt`；`status().counts` 补齐冻结契约 `active`/`stale`/`pinned`/`locked` 四键。
- **U5 (`skill-evolve/index.js`，2 P2)**：撤销 `restore` 后同步递归清空活目录防再恢复 `conflict`；批准写盘清除旧条目 `archived`/`archivedAt`/`archiveReason` 标志。
- **U6 (`ui-evolve/api.js`，2 P2)**：`halfDependency` 调用统一 `Promise.resolve().then(...)` 防远端缺方法 `undefined.catch` 崩溃；`curator-run` 先判 `result === undefined` 返 `unavailable`。
- **U9 (`scripts/mutate-skill-v2.mjs`，1 P2)**：基线改为遍历全部 5 个唯一涉及套件后再跑变异。

## P3（按规则只记不修）

1. `[P3] packages/skill-evolve/lib/reflection.js:212-217` / `test/index.test.mjs:1214-1221` — `correctionPending` 分支排在 `recoveryPending` 之后导致合并报告为 recovery 原因。
2. `[P3] packages/skill-evolve/lib/aux-review.js:113-120,493-495` — 单行 digest 暂无单行帽；未存在 create 标已读的跨会话边缘。
3. `[P3] packages/skill-evolve/lib/curator.js:296-303,427-428` — `dry-run` 预览未预检冲突；`restore()` 可同步补 `.archive` 符号链接守卫。
4. `[P3] packages/ui-evolve/lib/client.js:8183-8187` — 跨会话片段 `outcome` 芯片直接渲染 `success`/`failure`/`neutral` 英文枚举，后续可映射中文标签并对齐 CSS tone。
5. `[P3] scripts/eval-skills.mjs:365-368` / `scripts/mutate-skill-v2.mjs:229` / `test/cross-session-evidence.test.mjs:196` — 离线基准可补 `moderate`/`single-session` 与显式源会话文件；变异日志文件名计数文案微调；Node-20 静态导入守卫正则可拆分 `createZstdDecompress` 分支。
