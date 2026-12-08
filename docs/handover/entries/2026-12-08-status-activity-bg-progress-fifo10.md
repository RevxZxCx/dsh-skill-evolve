---
id: S-20261208-activity-bg-progress-fifo10
date: 2026-12-08
type: status
status: verified
title: 活动卡整行背景进度与 FIFO=10 已实施并通过宿主重启后的 remote-web-ui 真机验收
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5876 passed / 0 failed；gate:mutate --changed 5 套件 0 survived；独立审查 0 findings / PASS
---

# 2026-12-08 · 活动卡整行背景进度 + FIFO=10（docs/41）

方案见 [`docs/41`](../../41-ui-evolve-活动卡整行背景进度条与FIFO扩容方案.md)，任务单见
[`2026-12-08-activity-bg-progress-fifo10.md`](../../tasks/2026-12-08-activity-bg-progress-fifo10.md)。

## 落地内容

| 位置 | 改动 |
| --- | --- |
| `packages/ui-evolve/lib/client.js` | 行根新增 `data-determinate`；`.dsse-act-bg > .dsse-act-bg-fill` 作为首个子节点（`aria-hidden`），删除旧 `.dsse-act-bar*`；CSS 用 `color-mix` 品牌色 11%→19% 整行渐变 + 行底 5% 轨道 + `1.5px` 前沿亮线，warning/danger 色态，hover/pinned 分层共存，`z-index` 保证正文在填充之上，reduced-motion 冻结过渡；浮层 `3px` 细条未动 |
| `packages/ui-evolve/lib/activity.js` | `MAX_SETTLED_FIFO` 6 → 10，注释同步 10/11 语义 |
| `test/*.mjs` | client 新增 `data-determinate` / 无旧条 / L3/停止态/子代理无填充 / 浮层细条断言；activity FIFO 用例改 `MAX+2` 与 `MAX` 条填充，常量钉死 10 |
| `scripts/mutate-activity.mjs` | 仅 `why` 文案 six/seven → ten/eleven，锚点未变 |

## 验证

- `npm run gate:fast`：**5876 passed / 0 failed**；perf-budget 全绿（payload 18076 B / 上限 32768）。
- `npm run gate:mutate -- --changed`：5 套件（activity / checklist-panel / suggest / speed / bundle）**0 survived / 0 not applied / 0 crashed**（243.7s）。
- 独立审查：一次性子代理，**0 findings / PASS**；确认新断言在改动前会失败、常量被 `test/activity.test.mjs:617` 钉死。
- **真机验收**（宿主 `DeepSeek Harness.exe` 全量重启后，经 remote-web-ui 配对入口 `/pair-accept → /pair-app` 打开官方 Web GUI）：
  - **FIFO=10**：会话 `session-c91fadb4-…` 的 `/api/ui-evolve/activity` 返回 **10 条**停止态历史（旧值 6 下不可能），卡片渲染 10 行、`data-open="false"` 折叠于 `176px`；
  - **整行填充**：在真实页面渲染一条确定进度运行任务后，`data-determinate="true"` 行含 `.dsse-act-bg-fill`（宽度 `164.9px` = 62%），计算样式 `linear-gradient(90deg, color(srgb .302 .420 .996 / .11), … / .19)`、行底 `…/ .05` 轨道、`::after` 宽 `1.5px` 且 `/ .5` 品牌色，填充层高 39.16px 覆盖整行、圆角 7px、行 `overflow:hidden`，图标/正文 `z-index:1` 在填充之上；
  - **旧条消失**：页面内 `.dsse-act-bar` 命中数为 **0**；
  - **无伪进度**：不确定进度任务、子代理、停止态行均为 `data-determinate="false"` 且无 `.dsse-act-bg`；
  - **浮层细条保留**：Hover 弹出 `.dsse-act-popover` 内 `.dsse-act-pop-bar` 高 `3px`、填充宽 `210.8px`（62%），文案 `62/100 · 12.5M/s · ~30s`。
- **环境说明**：`npm run verify:live` 在本机仍返回 `401 error.auth.required`（宿主 admission 拒绝脚本本地签发的 cookie），与本次改动无关；按用户指示改用 remote-web-ui 的官方 Web 入口完成验收。深色主题未在探针中强制切换（宿主主题不由 `data-ds-theme-source` 驱动），配色全部走 `--dsw-*` + `color-mix`，由 `test/tokens.test.mjs` 守门。
