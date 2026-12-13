---
id: D-20261213-native-panel-ux-craftsmanship
date: 2026-12-13
type: decision
status: active
title: 原生会话监控栏视觉美学、黄金层级、零按钮标题槽与 PM 6 图目视门禁决策（docs/47 第二轮）
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 58 套件 5017 passed / 0 failed；gate:mutate 237 killed / 0 survived；DSH 0.3.0-rc.1 6/6 真机高清图通过 PM 终审
---

# 2026-12-13 · 原生会话监控栏业界高标准视觉美学与交互可达性决策（`docs/47` 第二轮）

## 决策内容

基于真实 DSH `0.3.0-rc.1` 桌面端用户验收反馈与对官方 `SessionPanel.module.css` 及已装第三方插件源码的逐行核验，正式确立以下 5 项架构与视觉工艺硬约束：

1. **5 项冗余环境行彻底消除（保留远程连接行）**：
   - `SLOT_MANIFEST.environmentRows` 固定为 `['project', 'forge.checkout', 'forge.local', 'claude-style-computer', 'claude-style-preset']`，以 `priority: -10` 注册 `EmptyRow`（返回 `null`），令本地会话中官方 `environment` 分栏完全 `display: none`；严禁遮蔽 `exec-host.execution` / `forge.connection`。
2. **首屏黄金视觉层级与第三方上下文卡片限高**：
   - 我方分栏 `order` 调整为 `ui-evolve.workbench: -10`、`ui-evolve.files: 320`、`ui-evolve.skills: 340`，将官方 `subagents (200)` / `shared-tasks (250)` / `background-jobs (300)` 自然夹在工作台与文件/技能之间；
   - 新增 `RECOMMENDED_SECTION_ORDER` 与一次性迁移 `seedDefaultSectionOrder()`（迁移键 `dsse.panelOrder.seeded.v1`，在 `apply()` 首行调用；已置位或用户手工拖拽过永不覆盖）；
   - 通过属性选择器为 `dsh-context` 与 `claude-style-*` 的正文容器增加 `max-height: 180px; overflow-y: auto` 滚动封顶，保留功能但杜绝霸占首屏。
3. **`.section.actions` 零按钮铁律（彻底根治官方 hover 隐藏冲突）**：
   - 官方 `SessionPanel.module.css:419-421` 在 `.head:hover:has(> .grip) > .actions` 强制设置 `visibility: hidden`；
   - 因此所有 `.section.actions` 槽位**严禁放置任何 `<button>` 或可点击控件**，仅渲染只读微徽标（速率胶囊 `.dsse-speed`、16px 只读计数 `.dsse-sec-badge`）；工作台全部操控按钮迁入 Body 首行 `.dsse-wb-bar`，文件折叠与技能归档箱迁入 Body 底部 `.dsse-fold-bar` / `.dsse-sec-foot`。
4. **像素级视觉工艺与原地贴边微动效**：
   - 顶栏 `.dsse-cap` 强制 `overflow: hidden; height: 28px` 裁切 `dsse-btn-sheen` 扫光；`.dsse-speed` 去除废弃 `.dsse-top-row` 前缀独立生效；工作台采用单层 `.dsse-wb-surface` 轻表面（清零 `.dsse-col-card` / `.dsse-top-switch` / `.dsse-head-toggle` 与 151 行废弃 `.dsse-act-*` CSS）；文件列表对齐官方 `28px` 行高与 `calc(7 * 28px + 6 * 3px + 6px)` 折叠高度；
   - 展开流光提示 `.dsse-qa-expand[data-sweep="true"]::before` 改用 `@property --dsse-sweep-angle` + `inset: 0; padding: 1.5px` 原地角度流光（彻底根治 `transform: rotate` 将圆角方框转成菱形撞邻的视觉缺陷），同步覆盖 `prefers-reduced-motion` 与 `html[data-dsse-reduced-motion="true"]`；
   - `.dsse-git-menu` 归零 `margin-left` 并去重边框紧随 `.dsse-git-badges` 右对齐，`.dsse-wb-surface .dsse-git` 收紧至 12px 节奏，`.dsse-row-menu` 改为 `width: fit-content` 紧凑右对齐。
5. **永久升级 QA 真机验收门禁（`docs/44` §4.2）**：
   - 凡涉及 UI/视觉/交互改动，QA 真机阶段必须使用真实 CDP 指针 `mouseMoved` + `elementFromPoint` 验证按钮可达性，产出 6+ 张 DPI=2 高清截图，并由 PM 逐张 `read_file` 目视审图签字后方可结项。
