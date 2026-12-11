---
id: D-20261212-skill-evolve-v2-phase2
date: 2026-12-12
type: decision
status: active
title: skill-evolve v2 Phase 2 架构落地：活动量与失败优先 aux 复盘、跨会话多帧 zstd 证据闸门、确定性可恢复 Curator 归档与 verify-live 修复
packages: [core, skill-evolve, ui-evolve, scripts, docs]
baseline: gate:fast 6854 passed / 0 failed；eval:skills 31/31；gate:mutate 11 套 0 survived；TC-01..TC-10 10/10 PASS
---

# 2026-12-12 · `skill-evolve` v2 Phase 2 架构落地决策

## 决策内容

延续 [`docs/45-skill-evolve-核心闭环与按需加载重构方案.md`](../../45-skill-evolve-核心闭环与按需加载重构方案.md) §4.2，完成 `skill-evolve` v2 Phase 2 四项治理能力落地（LLM umbrella 整合继续保持默认 OFF）：

1. **活动量 + 失败/纠正一等优先触发 & 带四道硬闸门的轻量 aux 复盘**：
   - `reflection.js` 在既有 3 回合翻倍退避基础上新增 `TOOL_ITERATION_NUDGE = 10` 活动量触发及失败/打断恢复一等优先（不再因 `reason.kind !== 'completed'` 跳过）；
   - 新增 `packages/skill-evolve/lib/aux-review.js`：日限 12、冷却 10min、超时 20s、失败冷却 60s、仅收真实人类消息（`source.kind === 'user'`）的尾 24 条 ≤ 12KB 输入、`prepared` 配置原样派发、Hermes 提取三件套与 `read-before-write` 守卫，无路由/超额/冷却自动零费用降级主会话 hint。
2. **跨独立历史会话证据闸门（Node ≥ 20 兼容 + 真实嵌套多帧 `.zstd` 流式扫描）**：
   - 新增 `packages/core/lib/cross-session-evidence.js`：采用 `import * as zlib from 'node:zlib'` 运行时探测避免 Node 20–22.14 链接崩溃；按 64KB 压缩块 + 多帧 magic 边界 + `StringDecoder('utf8')` 流式扫描嵌套 `session.v4.jsonl.zstd`（彻底解决 8KB 头部截断），排除提案来源会话、受 ≤30 会话/时间/字节预算约束，产出五态 `verdict`（`strong`/`moderate`/`single-session`/`contradicted`/`unavailable`）。
3. **确定性可恢复 Curator 归档治理**：
   - 新增 `packages/skill-evolve/lib/curator.js`：首跑延迟 168h 绝不装完即归档；仅管理自有技能（`evolved-by`），`pinned`/`locked`/14d 零使用宽限与手写/外部技能永久豁免；单条异常故障隔离不中止 sweep；归档完整包移入 `<skillRoot>/.archive/<name>/` 并必过 `SkillLedger` 记账，支持 `dry-run` 只读预览、防撞名 `restore`、单条账本回滚与自底向上空目录递归裁剪。
4. **零新增顶级路由 / 零改动 `/panel` 热路径 & `verify-live.mjs` 端口剥离修复**：
   - 在既有 `/api/ui-evolve/skills` 路由族下扩展 `archive` / `restore` / `curator-run` 与 `GET /skills` 的 `archived`/`curator`（`halfDependency` 安全包装降级）；前端补齐来源徽标、跨会话五态证据卡、浮层二次确认归档与卡头按需「归档箱与治理」弹窗（紧凑卡头按钮 22×22 图标态）；修复 `scripts/verify-live.mjs` 默认剥离端口哈希 cookie 名（保留 `--port-in-cookie` 兼容），`npm run verify:live` 实测直接 HTTP 200。
