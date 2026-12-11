---
id: D-20261211-multi-agent-orchestration
date: 2026-12-11
type: decision
status: active
title: 建立多 Agent 编排团队（qoder-cn 后端 / hermes 前端 / claude 测试与 Codex 审查）并固化开源人格与协作流程
packages: [docs]
baseline: gate:fast 6416 passed / 0 failed
---

# 2026-12-11 · 多 Agent 编排队友与协作工作流定稿

## 决策内容

1. **三队友编排拓扑与模型映射**（Orca Run `run_149e2875fb7b`）：
   - **后端工程师**：`qoder-cn`（`Qwen4-Max`，由 `~/.qoder-cn/settings.json` 配置，因 Orca 对 `qoder-cn` 不支持 `--model` 启动参数）。
   - **前端工程师**：`hermes`（`wb/minimax-m4` / Minimax M4，由 Hermes 本机配置提供，因 Orca 对 `hermes` 不支持 `--model` 启动参数）。
   - **测试与代码审查工程师**：`claude`（启动显式传 `--model "auto/deepseek-v4.1-flash[1m]"`）。
2. **成熟开源人格来源与可溯源固化**（落盘 `docs/agents/`）：
   - 后端与前端采用 `msitarzewski/agency-agents`（MIT，`dca2ec4d`）对应工程角色 + `obra/superpowers`（MIT，`22f0b463`）验证铁律，并叠加 `dsh-evolve` 四包边界与硬红线。
   - 测试工程师采用 `msitarzewski/agency-agents`（Reality Checker + Test Automation Engineer）+ `obra/superpowers`（TDD + Verification）。
   - 代码审查强制采用 `openai/codex`（Apache-2.0，`a592c38c`，sha256 `ec60e7f3…190f219f`）原文，直接复用 `docs/31-代码审查提示词模板.md` 与 `bounded-diff-code-review` 技能。
3. **双模态隔离守住审查红线**：
   - 常驻 `claude` 队友仅承担模态 A（测试编写、复现、门禁与变异治理、审查切片准备）；
   - 正式代码审查（模态 B）严格按 `AGENTS.md` §3 #5 执行——每轮每单元新派**全新一次性干净 `claude` 实例**（不带 `--keep-open`，并发 ≤ 3，失败阻塞禁自审，P3 只记不修，复核只喂 delta）。
4. **编排总手册落地**：新建 [`docs/44-多Agent编排与队友协作手册.md`](../../44-多Agent编排与队友协作手册.md) 并同步 `docs/00-文档索引.md`。
