---
id: S-20261206-ui-monitor-page-lifecycle
date: 2026-12-06
type: status
status: pending_live_verify
title: 监控侧栏页面生命周期修复：换页隐藏并归还宽度、新会话恢复显示、宿主侧栏开合后归位
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 5412 passed / 0 failed；mutate-checklist-panel 143/143
pending_verify: 重启 DeepSeek Harness 后按 DEF-20261206-monitor-page-lifecycle 文末四条复核（宿主当前仍持有旧客户端 bundle）
---

# 2026-12-06 · 监控侧栏页面生命周期

## 结果

三个用户报告的现象已复现、定位并修复，根因与证据见
[`2026-12-06-defect-monitor-page-lifecycle.md`](./2026-12-06-defect-monitor-page-lifecycle.md)。

| 现象 | 修复后 |
| --- | --- |
| 插件 / MCP 管理器等非会话页仍显示监视列，并留下 300 px 缩进 | 列隐藏，`--dsse-monitor-reserve`、`data-dsse-monitor`、`data-dsse-turn-rail` 全部归零 |
| 新会话 hero 页不显示监视列，且保留不可见缩进 | 列在右边缘显示（`x=1122, width=300, reserve=300`），队列与快捷卡可见 |
| 宿主右栏开→关后列卡在窗口中央（`x=562, width=220`），需关开监视列才恢复 | 右栏打开时列让位；关闭后自动回到 `x=1122, width=300`，无需再关开 |

## 实现要点

- 可见性从 `data-content-phase === "hero"` 改为「页面是否有会话体」：会话、settling、新会话 hero 都画，无会话体的设置页不画。
- 新增页面级观察器，挂在 **app frame 以下的最高 `data-slot`**（实测 `[data-slot="main"]`）的直接子节点上；没有 shell overlay 时退回显式 `[data-slot="main"]` 查询。
- 正文 `ResizeObserver` 在每次测量时按节点身份重新挂载；换页/换会话后不再盯着已移除的旧节点。
- 右栏打开读两个信号：`data-rightbar-collapsed` 缺失，或新宿主的 `data-dsh-header-rightbar-open` 存在。

## 验证

- `npm run gate:fast`：**5412 passed / 0 failed**，性能预算全部通过（载荷 18,076 B、`elapsed 4.2 ms`、状态文件 41,941 B）。
- `npm run gate:mutate -- --changed`：PASS，4 套通过；`mutate-checklist-panel` **143 killed / 0 survived**。
- 独立审查（一次性子代理，串行四单元）：U1 产品代码 0 发现；U2 测试/变异 0 发现；U3 frame 边界 1 条 P2（无 shell overlay 时爬到 root slot）→ 已修；U4 对 P2 的 delta 复核 0 发现。P0/P1/P2 收敛为 0。
- 真机核验使用 CDP `Fetch` 拦截把本地新 `client.js` 注入活页面（Remote Web UI，`http://192.168.0.100:19387`）：新会话页、八个非会话页、右栏开合、左栏开合、底部面板开合均符合上表。**宿主进程未重启**，因此仍持有旧 bundle；注入验证证明代码行为，不替代「宿主启动时加载新 bundle」。

## 下一步

1. 重启 `DeepSeek Harness.exe`。
2. 打开 Remote Web UI，按 DEF 文末四条复验。
3. 复验通过后，把本条 `status` 改为 `done`（新建更正条目或在下次状态分片中说明），再决定是否提交本轮改动。
