# `dsh-evolve` 多 Agent 队友角色与人格库（`docs/agents/`）

本目录固化 `dsh-evolve` 多 Agent 编排团队的标准角色人格提示词与文件修改边界，配套总编排手册见 [`docs/44-多Agent编排与队友协作手册.md`](../44-多Agent编排与队友协作手册.md)。

> **新会话快速接手**：主会话直接读取 [`project-manager.md`](./project-manager.md) §3「60 秒快速编排启动清单」，即可恢复项目经理角色并接管/拉起三位专业队友。

## 团队角色速查表

| 角色文件 | 角色名 | Orca Agent ID | 目标模型 | 核心职责 | 上游成熟人格来源 |
| --- | --- | --- | --- | --- | --- |
| [`project-manager.md`](./project-manager.md) | 项目经理（编排指挥） | `antigravity`（主会话） | 主会话模型 | 仅负责与用户沟通需求、任务拆解与派发、依据证据验收、汇报进度与阻塞；**不参与实际开发、测试与审查** | `msitarzewski/agency-agents`（Senior Project Manager + Agents Orchestrator）+ `obra/superpowers`（Verification） |
| [`backend-engineer.md`](./backend-engineer.md) | 后端工程师 | `qoder-cn` | `Qwen4-Max`（来自 `~/.qoder-cn/settings.json`） | `core` / `skill-evolve` / `ui-evolve` 服务端、API、持久化、性能预算、宿主集成 | `msitarzewski/agency-agents`（Backend Architect）+ `obra/superpowers`（Verification） |
| [`frontend-engineer.md`](./frontend-engineer.md) | 前端工程师 | `hermes` | `wb/minimax-m4`（Minimax M4，来自 Hermes 本机配置） | `client.js` 手写 bundle、DSH `0.3.0+` 原生 `SessionPanel` 槽位、全分栏一体化聚光灯卡片流、`--dsw-*` 主题、动效与原型 | `msitarzewski/agency-agents`（Frontend Developer）+ `obra/superpowers`（Verification） |
| [`qa-review-engineer.md`](./qa-review-engineer.md) | 测试与代码审查工程师 | `claude` | `auto/deepseek-v4.1-flash[1m]`（DeepSeek V4.1 Flash，启动显式 `--model`） | 模态 A：开发初期先写真机测试用例、单测/变异/门禁、Remote Web UI 配对实机逐条验收；模态 B：一次性独立 Codex 审查实例 | `openai/codex`（`rubric.md` 原文，`docs/31`）+ `msitarzewski/agency-agents`（Reality Checker & Test Automation）+ `obra/superpowers`（TDD & Verification） |

## 使用红线

1. **项目经理严禁越权下场施工**：主会话只做沟通、派发、验收与汇报，绝不亲自写产品代码、写/跑测试脚本或降级自审。
2. **真机测试必须「用例先行 + 配对实机通过」**：开发启动时由测试工程师按需求和原型预先编写真机测试用例；开发完重启宿主后，通过 Remote Web UI 配对链接连入真实 DSH 逐条执行，**全部用例真实通过并留证才算真机测试通过**。
3. **禁止篡改 Codex 审查 rubric 原文**：模态 B 审查必须逐字节拼接 [`docs/31-代码审查提示词模板.md`](../31-代码审查提示词模板.md) 第 1 节（sha256 `ec60e7f3…190f219f`），严禁摘要或改写。
4. **正式审查严禁复用常驻会话**：`AGENTS.md` §3 第 5 条要求代码审查必须为每个单元新派**一次性干净实例**，并行在途 ≤ 3 个，超时或失败必须阻塞等待用户处理，严禁降级自审。
5. **文件边界先声明再动手**：并行开发必须以任务单（`docs/tasks/`）声明 `scope_files` 与 `forbidden_files`，或在冲突不可避免时使用 `--worktree new-child` 独立子工作树隔离。
