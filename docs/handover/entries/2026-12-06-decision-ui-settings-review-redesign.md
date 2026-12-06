---
id: D-20261206-ui-settings-review-redesign
date: 2026-12-06
type: decision
status: applied
title: 设置与候选审核界面按 docs/37 重构，并采用 D1–D4 推荐默认
packages: [ui-evolve]
baseline: gate:fast 5421 passed / 0 failed（改动前）
---

# 2026-12-06 · 设置与候选审核界面重构决策

方案与逐文件蓝图见 [`docs/37`](../../37-ui-evolve-设置与候选审核界面重构方案.md)。本条只记录开发前四项待确认决策最终采用的取值。

## 决策

| 编号 | 取值 | 理由 |
| --- | --- | --- |
| **D1** | 三项新 UI 偏好全部纳入：`showSpeedBadge`（默认 `true`）、`suggestSurface`（默认 `both`）、`reducedMotion`（默认 `false`） | 关闭速度胶囊后 `SpeedBadge` 直接卸载，`/speed` 长轮询与定时器一并停止；后两项是纯展示选择，不改变付费开关 `panelSuggestions` |
| **D2** | 方案 A（守契约）：`panel-prefs.json` 只保存无宿主设置行的纯 UI 偏好——`topCard` + D1 三项；其余键仍为进程内 override | 避免与宿主设置形成 split brain。文档形状未变，`PANEL_PREFS_VERSION` 保持 `1`，旧文件只含 `topCard` 仍可读 |
| **D3** | 在「快捷操作」页暴露 `agentShortcuts` 热切开关 + 11 字短注「写入会话建议带 · 工具注册需重启」 | 用户可在面板内关闭模型建议；工具注册变更仍需重启宿主，短注即说明代价 |
| **D4** | `ui-evolve` 的 `readCandidates` 透出 `createdAt`；`skill-evolve` 的 `listCandidates` 投影只补这一个只读字段 | 队列一直写入该时间戳，但 `skill-evolve` 的投影把它丢掉了，只在 `ui-evolve` 加字段会让相对时间永远是空。补充仅限「把已有字段原样交出去」，不读写、不落盘；**仍不跨包持久化 `staged`**，已批准待定稿态仍只在本次弹窗生命周期内保留。这是对 docs/37 §0「严禁触碰 skill-evolve」的唯一例外，记录在此 |

## 影响

- `config.js` 新增三个带默认值的键；`readConfig` / `writeConfig` 补齐所有面板可调项。
- `panel-prefs.js` 的 `PREFERRED_KEYS` 扩为四项，并按键做类型/枚举白名单校验。
- `index.js` 启动折叠新偏好，`applyOverride` 串行落盘；`topCard = quick` 仍派生 `panelSummary = false`。
- `client.js` 设置弹窗改为 `560 × 440` 双栏三页，候选审核改为 `820 × 560` Triage；新增 `ModelCombobox`、安全 Markdown 渲染、键盘流与原地二次确认。
