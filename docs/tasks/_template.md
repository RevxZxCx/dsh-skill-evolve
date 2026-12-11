---
id: task-YYYYMMDD-slug
title: <一句祈使句说清本次任务>
status: in_progress        # in_progress | in_review | awaiting_live_verify | blocked | done
stage: Step 1/10           # 对应 docs/27 §2 的十步
owner: <当前负责的 Agent 角色，如 project-manager / backend-engineer / frontend-engineer / qa-review-engineer>
updated: YYYY-MM-DD
scope_files:
  - packages/ui-evolve/lib/...
  - test/...
forbidden_files:
  - packages/core/**
---

# <任务标题>

## 1. 目标与验收判据（Q4）

- **问题 / 目标**：<当前行为是什么、要改成什么>
- **接口与交互契约**：<前后端共享的路由/字段/状态机/原型路径，开发前冻结>
- **可验证判据**：<一句可验证的话 + 具体数字，例如：`/panel` 载荷 < 32 KB、某用例从失败变通过>
- **明确不做**：<本轮不碰的范围，防止范围膨胀>

## 2. 涉及注册点（docs/27 §7）

- [ ] 无新增注册点
- [ ] 涉及注册点：<列明具体族与名称，如 路由 `/suggestions`、配置键 `panelSuggestions`>

## 3. 真机测试用例（开发启动时由 QA 按需求与原型预先编写）

> **强制规则**：开发完成、门禁与 Codex 审查收敛、并重启 DSH 宿主后，由测试工程师通过 **Remote Web UI 配对链接**连入真实 DSH 逐条执行下表用例；**全部用例真实执行通过并留存证据，才算真机测试通过**（见 `docs/44` §4.2）。

| 用例 ID | 场景与前置条件 | 操作步骤 | 预期结果（DOM / 接口 / 视觉 / 数值） | 实机结果（PASS/FAIL） | 实测证据（截图 / DOM / 接口回包） |
| --- | --- | --- | --- | --- | --- |
| `TC-01` | <前置条件> | <步骤> | <可验证预期> | `PENDING` | — |

## 4. 验证矩阵（Verification Matrix）

- [ ] 真机测试用例已于开发初期按需求与原型落盘（上表 `TC-*`）
- [ ] `npm run gate:fast`（基线：`<passed>/<failed>`，perf-budget：`<exit code>`）
- [ ] `npm run gate:mutate -- --changed`（受影响套件：`<套件名与杀伤数>`）
- [ ] `bounded-diff-code-review`（轮次与收敛结论，全新一次性 Codex 实例）
- [ ] 宿主重启 + Remote Web UI 配对链接逐条执行真机测试用例全部 PASS（附证据）
- [ ] 分片台账已写入 `docs/handover/entries/` 并运行 `npm run handover:build`

## 5. Handoff Note（给下一个 Agent）

- **已完成**：
  - ...
- **未完成 / 阻塞点**：
  - ...
- **下一步第一条动作**：
  - `<明确命令或文件位置>`
