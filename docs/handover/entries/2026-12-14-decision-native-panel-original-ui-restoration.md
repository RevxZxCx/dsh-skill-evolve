---
id: D-20261214-native-panel-original-ui-restoration
date: 2026-12-14
type: decision
status: active
title: 自有高级前端 UI 全面复原（原生数据源驱动、槽位替换 subagents/background-jobs）与彻底移除刷新/提炼按钮（docs/47 第三轮）
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 58 套件 5070 passed / 0 failed；gate:mutate 243 killed / 0 survived；纯干净冷启动五路由全 200 + 6/6 真机高清图通过 PM 终审
---

# 2026-12-14 · 自有高级前端 UI 全面复原与原生数据源融合决策（`docs/47` 第三轮）

## 决策内容

基于用户明确指示（「保留原有插件的卡片背景动效、任务/子代理活动动效、背景进度显示等优秀前端构成，仅借用宿主栏位与非前端数据源」以及「彻底移除监控栏中的刷新与提炼按钮」），确立以下架构与体验决策：

1. **一等公民原生替换 `subagents` 与 `background-jobs` 分栏（零 `SlotOwnershipError`、零 CSS 遮盖）**：
   - 依托官方 `SessionPanel` `projectSections()` 的 `if (seen.has(activity.id)) continue` 原生机制，我方直接向 `conversation.session.panel.section` 注册 `id: 'subagents'`（`order: 200`）与 `id: 'background-jobs'`（`order: 300`）及只读 `.section.actions` 徽标，无缝替换官方平庸列表；同时保留官方收起态灵动岛计数、空分栏自动隐藏、拖拽重排、折叠、停靠/280px 浮层外壳；
   - 移除已冗余的两条 `conversation.session.panel.activity.item.details` 注册（`SLOT_MANIFEST.activityDetails = []`）。
2. **100% 消费 DSH `0.3.0` 原生浏览器数据源（零 `/activity` 轮询）**：
   - 子智能体消费 `ctx.sessions.list`、`ctx.uiSession.sessionStatus`、`ctx.uiWorkspace.openSession`、`ctx.sidebarRight.openResource` 及悬停/钉住按需 `GET /api/ui-evolve/subagent-preview`（静置 0 请求）；
   - 后台任务消费 `ctx.jobs.state`、`ctx.jobs.watchRows`、仅针对 `running|stopping` 作业挂载并随 settle/卸载即时释放的 `ctx.jobs.observe`、以及 `ctx.uiSession.whenAccess('job/kill')` + `ctx.jobs.kill` 两步停止确认。
3. **全五张卡片全面复原自有 `.dsse-card.dsse-spot` 与活动微动效**：
   - 工作台、子智能体、后台任务、产出文件、技能与 MCP 统一包裹于 `.dsse-card.dsse-spot`（圆角 11px、鼠标跟踪 240px 径向聚光灯、悬停边框品牌混色与 `-1px` 上浮、`dsse-card-enter` 入场）；
   - 子智能体恢复 `dsse-act-orbit` 轨道环、左侧 `2.5px` 弹簧竖条、快速侧开按钮与左侧 `.dsse-act-popover` 实时 Markdown/思考预览；
   - 后台任务恢复整行背景进度填充 `.dsse-act-bg-fill` + `dsse-act-bg-shimmer` 流光 + `dsse-act-ring` 雷达环 + `rate · ~ETA`（去冗余 `%`）+ 两步停止 + 左侧 `.dsse-act-popover` 实时终端流；已结束历史作业绝不显示橙色卡顿点与持续增长秒数（`jobLive(job) === false` 固定展示 `finishedDuration` 或单行收敛）；
   - 全部动效在 `@media (prefers-reduced-motion: reduce)` 与 `html[data-dsse-reduced-motion="true"]` 双层均完整停用。
4. **彻底移除监控栏的刷新与提炼按钮**：
   - 从工作台 `.dsse-wb-tools` 彻底删除 `.dsse-git-refresh`（刷新 Git 状态）与 `.dsse-top-propose`（将当前对话沉淀为技能）及其关联死状态与死 CSS，保留极简 `[展开]` + `[设置]`（快捷视图另含 `[编辑]`）。
