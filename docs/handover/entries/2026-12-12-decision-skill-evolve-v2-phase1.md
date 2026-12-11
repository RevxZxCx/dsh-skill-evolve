---
id: D-20261212-skill-evolve-v2-phase1
date: 2026-12-12
type: decision
status: active
title: skill-evolve v2 重构架构决策：stage→replay 不可变审批、内容寻址账本回滚、冻结索引+路径规则+CJK 检索、事件级归因与 UI 人类反馈闭环
packages: [core, skill-evolve, ui-evolve, scripts, docs]
baseline: gate:fast 6631 passed / 0 failed；eval:skills 17/17；gate:mutate 11+4 套 0 survived
---

# 2026-12-12 · `skill-evolve` v2 重构架构决策（Phase 1 已落地，Phase 2 待排期）

## 决策内容

基于 2026-12-11 三方基线体检与成熟 Agent 源码级横评（`NousResearch/hermes-agent`、`OpenHands/software-agent-sdk` + `OpenHands/OpenHands`、`Dicklesworthstone/cass_memory_system`、`alibaba/skill-up/plugins/dsh-skill-up`、`AMAP-ML/SkillClaw` 与本仓 `docs/12`），确立 [`docs/45-skill-evolve-核心闭环与按需加载重构方案.md`](../../45-skill-evolve-核心闭环与按需加载重构方案.md) 并在 Phase 1 落地以下核心决策：

1. **废除“批准后等模型再写终稿”的两段式 confirm 黑洞，改用 Hermes 式 `stage → replay` 不可变审批**：
   - 模型提交 `create` / `patch` 载荷落盘并生成共用 matcher 的真实 `previewDiff`（Preview === Replay）；
   - 用户批准时插件在写锁内直接重放落盘（复用 `evolved-by` 围栏与 `lstat`/`O_EXCL`/fd-offset TOCTOU 防护），彻底根治线上 60%（6/10）已批准候选 30 天过期烂尾与长会话压缩死锁；
   - 配套新增 `packages/core/lib/skill-ledger.js`（内容寻址 `skill-ledger.jsonl` + sha256 blob 原子写与 delta 去重，TELEMETRY NOT A GATE，fail-closed `rollbackEntry` 先验路径与全部 before blob 再写 `pre-rollback` 安全条目）。
2. **以「会话级冻结分类索引 + OpenHands `paths:` 路径规则 + CJK 2-gram」替代 `uses` 分层与纯英文切词**：
   - 会话内目录按 `[name, description]` + exclude 冻结，连续加载技能不击穿前缀缓存；超预算压描述、绝不丢弃 `uses=0` 新技能；
   - 声明 frontmatter `paths:` glob 的技能不占常驻索引槽，在现有 `session/event` 命中文件触碰时每会话自动注入一次（零磁盘 `stat`）；
   - 兜底检索补 CJK 2-gram 与 cass 有界 `[0.9, 1.1]` `tanh` 反馈平局乘数；**明确不抄** OpenHands ASCII 关键词触发与 ``!`cmd`` 渲染期 shell 执行。
3. **打通观测归因与事件级生命周期 + 零热路径开销的 UI 人类反馈闭环**：
   - `lifecycle.js` / `store.js` 升级为事件级 `feedbackEvents`（上限 200、key 幂等、向后兼容旧整数计数），支持 90 天逐事件半衰期、4x harmful、`candidate/established/proven/deprecated` 阶梯、`HARM_OVERRIDE_MARGIN=1.0` 与 `AUTO_GRADE_BLAST_RADIUS=8` 护栏及保留原文的 PITFALL 反转；
   - 新增按需 `/api/ui-evolve/skills` 路由族（`GET/HEAD /skills`、`POST /skills/{feedback,rank,rollback}`），`/panel` 载荷字段零新增；前端补齐顶栏「沉淀为技能」按钮、灰带「快捷方式建议」术语去重与联动、`规程 | Diff | 证据` 审批状态机、技能胶囊 fixed popover 与一键 👍/👎 / 置顶 / 降权 / 锁定。
4. **分期范围**：Phase 2（活动量每 10 迭代 + 失败/纠正一等优先的轻量 aux 复盘、跨会话历史证据闸门、低频空闲确定性 `.archive/` 归档与默认 OFF 的 opt-in LLM 整合）留作下一阶段独立排期。
