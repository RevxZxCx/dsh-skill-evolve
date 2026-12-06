---
id: S-20261206-ui-monitor-page-lifecycle-verified
date: 2026-12-06
type: status
status: verified
title: 监控侧栏页面生命周期修复已在重启后的宿主上完成真机验收
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 5412 passed / 0 failed；mutate-checklist-panel 143/143、mutate-speed 74/74、mutate-suggest 140/140
supersedes: S-20261206-ui-monitor-page-lifecycle
---

# 2026-12-06 · 重启后的真机验收

[`2026-12-06-status-ui-monitor-page-lifecycle.md`](./2026-12-06-status-ui-monitor-page-lifecycle.md) 记录的待闭环项已在本机完成。

## 重启

- 关闭全部 `DeepSeek Harness.exe` 进程后重新启动 `F:\DSH\DeepSeek Harness.exe`。
- 端口 `19387` 在 6 秒内恢复监听；通过 `POST /api/pair/issue` 重新签发配对链接并进入 Remote Web UI。
- 本次页面加载的是宿主从磁盘读取的新 `client.js`，**没有使用 CDP 注入**。

## 四条复验

| 项目 | 结果 |
| --- | --- |
| 插件 / 插件市场 / 定时任务 / 上下文洞察 / Purge / 免费搜索 / MCP 连接器 / 搜索 八个非会话页 | 全部 `monitor=false`、`reserve=0px`、`data-dsse-monitor=0` |
| 新会话 hero 页 | `monitor=true`，`x=1122 / width=300 / reserve=300` |
| 从会话页返回并打开宿主右栏 → 关闭 | 打开时 `monitor=false / reserve=0`；关闭后自动回到 `x=1122 / width=300 / reserve=300` |
| 宿主左栏收起 → 展开 | 监视列始终保持 `x=1122 / width=300`，无漂移 |

另外复验了底部面板开合：列高度随内容区变化（`728 → 508 → 728`），左右与宽度不变。

## 基线

- `npm run gate:fast`：5412 passed / 0 failed，性能预算全部通过。
- `npm run gate:mutate -- --changed`：PASS；checklist-panel 143 killed / 0 survived，speed 74/74，suggest 140/140，bundle 自检。
- 独立审查四单元收敛：U1/U2 0 发现；U3 1 条 P2（无 shell overlay 时爬到 root slot）已修；U4 delta 复核 0 发现。

本轮改动仍未提交，等待用户决定提交与推送。
