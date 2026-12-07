---
id: S-20261207-activity-progress-v2
date: 2026-12-07
type: status
status: verified
title: 后台进度解析扩展（F1–F6/通道隔离/抖动）、活动卡去冗余 % 与跑完常驻/冷回填落地
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5854 passed / 0 failed；gate:mutate --changed 全绿；独立审查多轮最终 0 新增 P0/P1/P2
---

# 2026-12-07 · 后台进度扩展与活动卡常驻（docs/39）

方案见 [`docs/39`](../../39-ui-evolve-后台进度扩展与活动卡常驻增量方案.md)，任务单见
[`2026-12-07-activity-progress-v2.md`](../../tasks/2026-12-07-activity-progress-v2.md)。

## 落地内容

| 增量 | 文件 | 说明 |
| --- | --- | --- |
| A · 进度解析 | `lib/job-progress.js` | `feedChunks` 按 `channel` 隔离、`gapBefore` 重置、`\r` 瞬态帧不污染 60 行日志；F1–F6（bar 图元、传输上下文/字节比、curl 表、ffmpeg 时长、构建小数、裸百分比两次单调）；`rateText`/`transferredText` 按行作用域；抖动保护冻结高水位；F6 统计词黑名单 |
| B · 去冗余 % | `lib/client.js` | 有确定进度条时主行右侧改 `rate · ~ETA`、副行 `current/total → transferredText → label → 最新行`；浮层同样去 `%`；`oscState` 2/4 → danger/warning（主条补 danger CSS） |
| C · 常驻与回填 | `lib/activity.js`、`lib/index.js`、`lib/api.js` | `removeJob` 保留已显身后台终态；删除 10min TTL，纯 FIFO≤6；`hydrate` 从 `subagent/catalog`/`job/settled` 惰性回填（单飞、abort 不标记、`forget` 取消在途） |
| D · 测试进度 | `test/run.mjs` | 每套 `[i/N]` 与 OSC 9;4，`runner.test` 覆盖前缀/OSC/清理 |

## 验证

- `npm run gate:fast`：**5854 passed / 0 failed**；perf-budget 全 0。
- `npm run gate:mutate -- --changed`：**全绿**（activity 47/47、checklist 148/148、speed 74/74、suggest 140/140、bundle 4/4）。
- 独立审查首轮 3 P1 / 6 P2 / 12 P3、delta 2 P2、验收轮 3 P1 / 3 P2、二次复核 2 P2：全部修复；最终 delta **CONFIRMED，无新增 P0/P1/P2**。
  - 验收轮补修包括：跨 chunk 行不再被 trailing `\r` 吞掉、`\r` 重绘清残尾、旧 fraction 不遮蔽新阶段、wget dot 速率、subline `label · fraction`、hydrate 并发独立 signal、速率不逐行闪烁、同 line fraction+percent 共存、bare run 不顶掉显式阶段、post-read abort 清理 abandoned 标记。
- 真机（宿主重启后）：
  - 后台运行 `npm run gate:fast`：卡片实时显示 `9/55`、进度条、`~16s` ETA，**不显示多余 `%`**；
  - 命令结束后行保留为 `exit code: 0` / completed，45s 后仍在（无 TTL）；
  - 重启宿主后 `GET /activity?agent=session-acdf08f3…` 从 `job/settled` 回填该任务（revision 1，completed）。
- P3（只记）：偶尔打印速率的帧会让 rate 列短暂为空；F6 两次确认会让只有两帧的裸百分比命令停留在 L3；jitter 反转标记在连续 drop 间仍可能积累（已用 `lastRiseAt` 清空缓解）。
