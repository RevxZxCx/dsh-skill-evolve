---
id: S-20261202-live-verify
date: 2026-12-02
type: status
status: verified
title: 建议带真机通过路由层验收：agent 段与 promote 拒绝都在活宿主上确认；基线 5050 通过 / 0 失败
packages: [ui-evolve, test, docs]
baseline: gate:fast PASS（5050 通过 / 0 失败）；真机请求三条均符合预期
pending_verify: 灰带的像素级观感（展开后的灰色格子与 new 点）需要人眼一次
---

# 2026-12-02 · 重启后的真机验收

宿主重启后（用户操作），用 `scripts/verify-live.mjs --print-cookie` 签发的本地 cookie 实测：

| 请求 | 结果 |
| --- | --- |
| `GET /api/ui-evolve/config` | HTTP 200 |
| `GET /api/ui-evolve/quick-actions?agent=<最近会话>` | `{"ok":true,"items":3,"agent":{"items":[],"cap":5}}` —— **新字段活着**，空条带如实回答空、上限 5 |
| `POST /api/ui-evolve/quick-actions {op:"promote",id:"s_nope"}` | HTTP 400，`that suggestion is no longer in this conversation` —— promote 分支在活宿主上可达且拒绝得体 |

## 还差什么

灰带的**观感**（展开后一排灰色格子、右上角 `new` 圆点、编辑态的固化/丢弃按钮）只能靠人眼。
触发方式：在任一对话里让模型「把这个命令存成快捷方式」，或等它在一轮交付后自己建议；然后
在面板打开快捷卡片、点编辑。

## 顺带

同一批还完成了用户裁决的「放宽 shell 命令」：`command` 现在收 `/gate:fast` 与 `npm test`
两类，非单行（含 U+2028/U+2029）仍拒；细节见 `D-20261202-command-shortcuts` 与
`R-20261202-command-shortcuts`。
