---
id: S-20261206-ui-settings-review-redesign
date: 2026-12-06
type: status
status: done
title: 设置弹窗与候选审核按 docs/37 重构落地，独立审查两轮收敛
packages: [ui-evolve, skill-evolve, test, scripts, docs]
baseline: gate:fast 5505 passed / 0 failed；gate:mutate --changed 0 survived；真机验收通过（设置弹窗 562x442、候选审核 822x562）
---

# 2026-12-06 · 设置与候选审核界面重构

方案与逐文件蓝图见 [`docs/37`](../../37-ui-evolve-设置与候选审核界面重构方案.md)，开发前四项决策的最终取值见 [`2026-12-06-decision-ui-settings-review-redesign.md`](./2026-12-06-decision-ui-settings-review-redesign.md)。

## 落地内容

| 区域 | 内容 |
| --- | --- |
| 配置读链路 | `readConfig` 补齐 `topCard`、`agentShortcuts` 及三项新偏好；`writeConfig` 补齐 `agentShortcuts` 与三项新偏好的白名单写入；`note` 按「全部面板自有键 / 混入宿主键」分两种 |
| 持久化 | `panel-prefs.js` 的 `PREFERRED_KEYS` 扩为 `topCard` / `showSpeedBadge` / `suggestSurface` / `reducedMotion`，逐键类型与枚举校验；`index.js` 启动折叠改为**按键**判定（点击赢过在途读取，且不丢弃其他已保存键），`applyOverride` 串行落盘 |
| 设置弹窗 | `560 × 440` 双栏三页（外观 / 智能辅助 / 快捷操作），窄屏折叠顶栏；每次打开重读 `/config` + `/models`；列宽选择实时改 `bridge.monitorWidth`；`topCard=quick` 锁摘要并给「切回总结」；速度胶囊、精简动效、建议条数/展示方式、模型搜索 Popover、`agentShortcuts` 全部可调；保存回执 + 失败微震回滚；恢复默认 2.5 s 原地二次确认 |
| 候选审核 | `820 × 560` Triage：`全部/待批/失效` 分段过滤、`/` 搜索、`↑↓` 连续切换、`规程 | 证据` 双视图、零 `innerHTML` 安全 Markdown（标题/列表/行内码/围栏代码 + 复制）、原地 2.5 s 二次确认、190 ms 折叠退场、收件箱归零态、后端拒绝时按钮区微震 |
| 速度胶囊 | `showSpeedBadge=false` 直接卸载 `SpeedBadge`，`/speed` 长轮询与定时器一并停止 |
| 建议面 | `suggestSurface` 决定芯片/幽灵是否绘制；`panelSuggestions` 仍是付费开关 |
| 减动效 | `reducedMotion` 同时驱动 `html[data-dsse-reduced-motion]` 与四个根节点的 `data-reduced-motion`，与系统媒体查询取并集 |
| 快捷工具 | `create_shortcut` 在 `execute` 读取实时开关，关闭后不再写入建议带（注册无法在进程内撤销） |
| 候选时间 | `skill-evolve` 的 `listCandidates` 投影补只读 `createdAt`（docs/37 D4 记录的唯一跨包例外） |

## 验证

- `npm run gate:fast`：**5505 passed / 0 failed**（含 tokens、registration、gutter-drift、docs、handover 视图与 perf-budget）。
- `node scripts/perf-budget.mjs`：退出码 **0**；`payload-real-session` 18,076 B、`payload-ceiling-session` 60,932 B、`elapsed-real-session` 3.9 ms、`state-file-bytes` 41,941 B。
- `npm run gate:mutate -- --changed`：9 套全部 PASS，checklist 143 / suggest 140 等计数不变，**0 survived / 0 not applied / 0 crashed**。
- 独立审查两轮、每单元一次性子代理：首轮 8 单元 + 候选 3 单元，共 1 P2 竞态、6 P2、5 P3 全部修复或加固；复核轮只喂 delta，收敛至 **0 P0/P1**。
- 额外做了三处临时变异实测（重开不刷新、速度清理丢失、Markdown 改 `dangerouslySetInnerHTML`），确认加固后的断言会红，文件已还原。

## 待真机验收

- 重启 `DeepSeek Harness.exe` 后：切换顶卡为「快捷操作」再开设置，确认「快捷操作」选中、「每轮自动总结」锁定且「切回总结」生效。
- 三档列宽实时缩放监视列；关闭速度胶囊后 Network 面板不再出现 `/speed`。
- 候选审核的 `/` 搜索、`↑↓`、Markdown 代码块复制在 Electron 桌面端可用；忽略确认按钮不跳位。
