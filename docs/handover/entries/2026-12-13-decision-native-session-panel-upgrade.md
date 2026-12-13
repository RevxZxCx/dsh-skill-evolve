---
id: D-20261213-native-session-panel-upgrade
date: 2026-12-13
type: decision
status: active
title: ui-evolve 路线 A 升级至 DSH 0.3.0+ 官方 SessionPanel 原生槽位与彻底瘦身（含环境栏去重、connection.admit 兼容与裸 UUID 预览）
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 58 套件 4985 passed / 0 failed；gate:mutate 0 survived；DSH 0.3.0-rc.1 桌面真机验收结项
---

# 2026-12-13 · `ui-evolve` 原生会话监控栏升级与瘦身决策（`docs/47`）

## 决策内容

基于对本机 `DeepSeek Harness 0.3.0-rc.1`（`@deepseek-ai/dsh-client-ui-session-panel`、`dsh-client-ui-slots`、`dsh-client-ui-jobs`、`dsh-client-ui-subagent`、`dsh-client-connection`）全量源码调研及先原后码评审，正式确定并落地以下架构决策（旧版 `docs/46` 第二轮遗留归档于 `archive/d46-round2-adaptive-polish` `eb916ca`）：

1. **路线 A（原生一等公民接入，不替换官方 `SessionPanel` 外壳）**：
   - 因 `SlotCore` 强制「子槽位一槽一声明者」（`SlotOwnershipError`），不遮蔽 `conversation.chat.aside`，全面迁移至官方原生槽位：`conversation.session.header.utilities`（`order: -5` 紧凑「建议 N」胶囊）、`conversation.session.panel.section` + `.section.actions`（`ui-evolve.workbench` `10` / `ui-evolve.files` `50` / `ui-evolve.skills` `60`）、`conversation.session.panel.activity.item.details`（`subagents` 与 `background-jobs` `priority: -10`）、以及常驻零 DOM 的按需 `shell.overlay` 模态层。
   - 多槽位共享单一按 `sessionId` 引用计数的面板 store，确保每会话至多 1 条 `/events` SSE 与 1 次 `/panel` 请求。
2. **环境栏去重合并进 Git 顶栏**：
   - 向 `conversation.session.panel.environment.row` 注册 `priority: -10` 空占位遮蔽官方重复的 `project` / `forge.checkout` / `forge.local`（不遮蔽非重叠的 `exec-host.execution` / `forge.connection` 及第三方行），将工作区目录（含原生 `directory` 上下文菜单）与 Git 分支统一以既有 `GitTopCard` 三行形式收敛在「进化工作台 → Git」顶栏。
3. **100% 保留 7 桶彩色 `FileIcon` 与既有 GPU 合成微动效**：
   - 完整保留 `FILE_MARKS` 7 桶配色与悬停 `rotate(-6deg) scale(1.12)`，以及 `dsse-btn-sheen`、`dsse-ping`、`dsse-speed-pulse`、`dsse-morph-in`、`dsse-expand-reveal`、`.dsse-spot`、`.dsse-row::before`、`dsse-ripple-kf`、`dsse-spark-kf`、胶囊扫光微浮与 `prefers-reduced-motion` 双层降级。
4. **面向 DSH `0.3.0+` 彻底瘦身（净删 >22,000 行）**：
   - 永久退役 `gutter.js`、`scripts/sync-gutter.mjs`、`package.json` `sync`、`activity.js`、`job-progress.js` 后端副本、`/api/ui-evolve/activity` 与 `/activity-stream`、`monitorColumn` / `monitorWidth` / `showActivityCard` 配置键与旧侧栏/重复 Toggle；
   - 以 ~400 行有界环形缓冲 `subagent-preview.js` + 只读 `GET/HEAD /api/ui-evolve/subagent-preview` 替代 1000+ 行 `activity.js`（零磁盘回填、零长轮询、零作业监听、严格跨会话隔离）；后台任务进度改在浏览器侧悬停时按需消费 `ctx.jobs.observe`。
5. **DSH `0.3.0+` 真机运行时协议适配**：
   - `packages/ui-evolve/lib/index.js` `admission(req)` 优先调用 DSH `0.3.0` `connection.admit(req)`（严格 fail-closed：数字 `rejection` 原样透传、`peer` 非空放行、异常/Promise/畸形返回恒 `503`），保留 `requestRejection` 回退；
   - `packages/ui-evolve/lib/api.js` `/subagent-preview` 新增 `SAFE_PREVIEW_ID`，同时兼容 `session-...` 与 DSH `0.3.0` 子代理裸 36 位 UUID；
   - `scripts/verify-live.mjs` 默认启用 DSH `0.3.0` `portInCookie=true`（保留 `--no-port-in-cookie` 兼容旧宿主）。
