---
id: S-20261207-activity-card
date: 2026-12-07
type: status
status: verified
title: ui-evolve「代理与任务」活动卡与后台任务三层进度引擎落地并完成真机验收
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 5744 passed / 0 failed；gate:mutate --changed 12 套全部 0 survived / 0 not applied / 0 crashed；独立审查两轮 0 新增 P0/P1/P2
---

# 2026-12-07 · 代理与任务活动卡

需求与施工蓝图见 [`docs/38`](../../38-ui-evolve-子代理与后台任务监控卡方案.md)，离线原型见
[`docs/prototypes/38-ui-evolve-activity-card.html`](../../prototypes/38-ui-evolve-activity-card.html)，
任务单见 [`2026-12-07-activity-card.md`](../../tasks/2026-12-07-activity-card.md)。

## 落地内容

| 层 | 文件 | 说明 |
| --- | --- | --- |
| 纯逻辑 | `packages/ui-evolve/lib/job-progress.js` | L1 OSC 9;4 / 宿主 progress、L2 防误报分数与百分比、L3 诚实脉搏；ANSI 与跨 chunk 转义拼接、`\r` 光标模型、EWMA ETA、命令耗时中位 |
| 内存态 | `packages/ui-evolve/lib/activity.js` | 子代理流（8KB/2KB 截尾）、后台任务 jobs 订阅、活跃永驻、停止态 FIFO≤6 + 10min TTL、1.5s 前台防抖、长轮询 |
| 服务端 | `lib/config.js`、`lib/panel-prefs.js`、`lib/index.js`、`lib/api.js` | `showActivityCard`（默认 true，跨重启保存）、`/activity`（GET/HEAD/POST kill）、`/activity-stream`（GET/HEAD） |
| 客户端 | `lib/client.js` | `<ActivityCard />`、左侧 Hover/钉住浮层、原版 `uiWorkspace.openSession` / `sidebarRight.openResource`、`■` → `■ 确认`（2.5s）、设置开关、visibility 停拉 |
| 脚本 | `scripts/mutate-activity.mjs`、`scripts/mutation-progress.mjs`、`scripts/gate-mutate.mjs`、其余 `mutate-*.mjs` | 新增 29 锚点变异套件；全部变异脚本补 `[i/N]` 与 OSC 9;4 |
| 测试 | `test/job-progress.test.mjs`、`test/activity.test.mjs`、`api`/`client`/`index`/`panel-prefs`/`mutations` | 新增 166 条断言 |
| 文档 | `docs/27` §3/§7、`docs/35` §4.6、`packages/ui-evolve/README.md` | 路由、事件、配置键、UI 规范同步 |

## 独立审查与修复

首轮一次性审查：3 P1 / 7 P2 / 8 P3。已修：

- P1：浏览器端 `jobs.kill(sessionId, jobId)` 参数顺序；HTTP 回退 kill 补 `?agent=`；`mutate-activity` 反引号锚点改为可被静态门禁解析。
- P2：本地子代理 mode 兜底改为宿主白名单内的 `unknown`（并以 `external` 标志控制跳转）；空会话时 rail 仍给活动卡挂载机会；`recordOf` 热路径改为 O(1) 路由；`tailBytes` 不再切断代理对；跨 chunk CSI/OSC 拼接；中文 `阶段/进度/完成` 正则去除无效 `\b`。

## 验证状态

- `npm run gate:fast`：**5744 passed / 0 failed**；perf-budget 全部 0。
- `npm run gate:mutate -- --changed`：**12 套全部通过**（activity 31/31、language 218/218、checklist 147/147、persistence 84/84、speed 74/74、suggest 140/140、panel 14/14 等）。
- 独立审查：首轮 3 P1 / 7 P2 / 8 P3；修复后 delta 复核发现 1 条新 P2（外部子代理无响应按钮），修复后再次 delta 复核 **CONFIRMED，无新增 P0/P1/P2**。
- 验收补修 4 条 P2：① `settleJob` 越过 1.5s 防抖后显式置 `visible = true`，杜绝不可见但占 FIFO 槽的僵尸记录；② `/activity-stream` 补 `AbortController`、`visibilitychange` 停/恢复、停止态只首拉一次；③ 浮层补 `Escape`（`preventDefault`/`stopPropagation`，避免连带取消回合）与外部点击关闭，侧栏子代理透传 `{ kind:'subagentchat', preferNewPane:true }`；④ 宿主纯文案 `job.progress` 不再压制 OSC 9;4 与 L2 数字进度。对应回归测试已补；复核提出的 3 条 P3 也已补齐：4 处修复行加入 `gate:mutate` 锚点（activity 29→31、checklist 143→147）、新增监听移除断言、新增 host determinate 与 OSC 并存的优先级用例。最终 `gate:fast` **5744 passed / 0 failed**，`gate:mutate --changed` 12 套全绿。
- 宿主已重启（监听 `127.0.0.1:19387` 的 PID 7548）。通过 `live-probe` 的真实配对浏览器验证：
  - 打开真实会话后 `.dsse-monitor` / `.dsse-rail` / 设置按钮存在；空活动列表时 `.dsse-act-card` 不存在（0 占位）；
  - `/api/ui-evolve/activity?agent=…` 返回 `200 {ok:true,data:{ok:true,revision:0,items:[]}}`；`/activity-stream` 返回 `200 {ok:false,code:'error.activity.unknown'}`；
  - Network 中可见客户端确实请求了当前会话的 `/activity`；
  - 设置弹窗内 `data-setting="showActivityCard"` 行存在，`html[data-dsse-reduced-motion="false"]`。
- 真实任务交互验收（由宿主内 agent 触发）：
  - 子代理完成态与后台任务 `node -e 'setTimeout(...)'` 都出现在卡中，子代理摘要/耗时正常；任务完成态显示 `exit code: 0`；
  - 运行中任务显示实时耗时（`5s` → `12s`）与 L3 诚实脉搏（`1s` 前输出，无假进度条）；
  - Hover 浮层显示 `12s 前输出`、同类命令历史 `上次 ~1m00s` 与 `■`；点击钉住成功；
  - `■` 第一次只进入确认态，第二次终止任务，行变为 `killed` / `killed before exit; cancelled by the user`；
  - 三档宽度（220/300/460）实测 `.dsse-act-card` 与滚动包裹器均无水平溢出；`data-dsse-reduced-motion="true"` 下插入符动画从 `dsse-act-blink` 变为 `none`。
- **未单独目视**：L1/L2 确定进度条与 ETA 需要一条会打印分母的命令（由 `job-progress` 单测与 29 锚点变异覆盖）；深色主题的最终目视未单独切换（token 由 `tokens.test.mjs` 守门）。
