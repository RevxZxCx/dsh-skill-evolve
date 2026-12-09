---
id: DEF-20261209-git-monitor-column-vanished
date: 2026-12-09
type: defect
status: fixed
title: 打开会话后监控列显示一秒即消失（React #310 条件 hooks），且弹窗被 180px 包围盒压扁
packages: [ui-evolve, test, docs]
baseline: f289cbb（用户真机报告）；修复后 gate:fast 1483 client / 6384 全量
---

# 2026-12-09 · 监控列闪现后消失

用户报告（2026-12-09，重启宿主后）：打开会话能看到监控列，约一秒后整列消失。此前版本正常。

## 复现与证据

配对浏览器（1280×900，`/pair-app`，会话 `session-96ddf47f`）：

- 400 ms 时 `.dsse-monitor` 存在，1200 ms 时消失；`--dsse-monitor-reserve` 停在 232px、`data-dsse-monitor="1"`，说明插件认为列是开的，是**渲染树被卸载**而不是布局让位。
- 控制台：`Minified React error #310` + `slot entry crashed in 'shell.overlay'`，栈顶 `GitTopCard → useState`。

## 两个独立缺陷

1. **P0 · 条件 hooks（#310）**。`GitTopCard` 的动作状态（`panel`/`write`/`branches`/`reviewLive` 等 12 个 `useState` 与 3 个 `useEffect`）被拼在了 `if (value === undefined) return …` 之后。首帧无数据 → 提前返回，hooks 较少；数据到达后的第二帧多出 15 个 hooks，React 判定 hook 顺序变化并卸载该 slot。宿主对 slot 崩溃的处理是整块不画，于是整列消失。
   - **修复**：整块移到所有提前返回之前（与既有 hooks 同区）。单测 harness 的 React 替身不计数 hooks，所以新增一条源码级断言：`GitTopCard` 内所有 `React.use*` 必须早于第一处 `if (value === undefined)`。
   - **为什么测试没抓到**：`test/client.test.mjs` 用的是自定义 React 替身，只保证重渲染，不实现 hook 计数/顺序校验；数据到达后的重渲染在替身里照样成功。
2. **P1 · 弹层被 `transform` 捕获**。`.dsse-morph` 的入场动画用 `animation-fill-mode: both`，终帧 `translateY(0) scale(1)` 永久留在元素上；非 `none` 的 `transform` 使其成为 `position: fixed` 后代的包含块，`.dsse-git-dialog` 的 `width:min(420px, calc(100vw - 32px))` 被压进 180px 的卡片（实测 148px），`.dsse-git-layer` `inset:0` 也只覆盖卡片。
   - **修复**：`.dsse-morph` 改 `backwards`（终帧即基态，视觉不变、transform 归 `none`）。新增源码断言：`.dsse-morph` 的 animation 必须含 `backwards`。
   - **为什么测试没抓到**：harness 没有布局，`getBoundingClientRect` 是替身；固定定位包含块问题只能在真机出现。这一条同时写进 `docs/35` §1.3 的坑点表。

## 真机复验（2026-12-09，宿主重启后）

- 打开会话：400–5600 ms 采样 `.dsse-monitor` 持续存在，`--dsse-monitor-reserve` 232px，控制台 0 error；`.dsse-morph` 计算 `transform: none`。
- 分支浮层：`.dsse-git-layer` 宽 1280（不再被捕获），弹窗 422×…，完整在视口内；行内容 `master（✓ 当前/复制）`、`feat/ui-settings-review-redesign`、`origin/master（跟踪）`；新建分支输入 `a..b` 提示「不能包含 .. @{ 或 //」。
- 提交弹窗：含「包含未暂存变更」与「推送 / 提交并推送 / 提交」三个动作，宽度 422 且在视口内。
- 未执行：正式 checkout（会动工作区）、`✨ AI 生成` 与「审查变更」（都会真实调用模型/子代理）。
