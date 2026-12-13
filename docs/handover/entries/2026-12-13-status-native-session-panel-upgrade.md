---
id: S-20261213-native-session-panel-upgrade
date: 2026-12-13
type: status
status: done
title: ui-evolve 原生会话监控栏升级与瘦身结项（docs/47）：净删 22k 行、门禁 4985/0、变异 0 survived、DSH 0.3.0-rc.1 桌面真机验收闭环
packages: [ui-evolve, scripts, test, docs]
baseline: gate:fast 58 套件 4985 passed / 0 failed；gate:mutate 0 survived；DSH 0.3.0-rc.1 桌面真机验收结项
---

# 2026-12-13 · `docs/47` 原生会话监控栏升级与瘦身结项状态

- **交付提交链**：
  - `d224014`：`feat(ui-evolve): migrate to DSH 0.3.0+ native SessionPanel slots and retire legacy gutter/activity modules (docs/47)`（45 文件，`+7,421 / −29,424`，净瘦身 **−22,003 行**）；
  - `38174e9`：`fix(ui-evolve): support DSH 0.3.0+ connection.admit(req) fail-closed admission`（真机拦堵 P0 修复 + 14 条单测 + 3 条安全边界变异）；
  - `d2a361a`：`fix(ui-evolve): accept bare UUID session ids in /subagent-preview for DSH 0.3.0+`（真机拦堵 TC-06 修复 + 14 条单测 + 2 条安全边界变异）；
  - 历史归档：旧 `docs/46` 第二轮自适应打磨改动已安全保存至独立分支 `archive/d46-round2-adaptive-polish`（`eb916ca`）。
- **双门禁与性能预算**：
  - `npm run gate:fast`：exit 0，**58 套件 4985 passed / 0 failed**（`api` 646、`index` 344、`client` 84、`docs` 74、`mutations` 72、`registration` 56、`subagent-preview` 19）；
  - `scripts/perf-budget.mjs`：六项全 ok（`stat/row 1x`、`/panel` 18856/32768 B、ceiling 60932/81920 B、elapsed 8.8ms、无交付 `stat=0`、state 41941/65536 B）；
  - `npm run gate:mutate -- --changed`：全量受影响套件 **0 survived / 0 not applied / 0 crashed**（含新增 `mutate-subagent-preview` 11/11、`mutate-native-panel` 9/9、`mutate-git` 38/38、`mutate-git-actions` 29/29、`mutate-suggest` 99/99、`mutate-speed` 58/58、`mutate-language-and-files` 139/139），无 `.mutate.lock` 残留。
- **独立审查**：7 个全新一次性 Codex 审查员（U1–U3 + D1–D4）100% 收敛至 0 P0 / 0 P1 / 0 P2（见 `R-20261213-native-session-panel-upgrade`）。
- **DSH `0.3.0-rc.1` 真实桌面真机验收**：
  - 重启宿主加载 `d2a361a`，因第三方 `remote-web-ui 0.4.22` 与 `0.3.0` 新鉴权策略客观不兼容（LAN 403 / 环回 `Pairing link invalid`），经批准在真实桌面窗口（CDP）完成实测；
  - 实测证实零 `ui-evolve` 运行时报错与全部核心原生能力正常（旧选择器清零、灵动岛与建议胶囊共存、我方 `project`/`forge` 环境行消除、Git 三行+分支+目录菜单、7 桶 `FileIcon` 与悬停微动效、裸 UUID `/subagent-preview` 悬停按需 `200` 与静置 `0` 请求、`/activity` `404`、折叠与拖拽持久化、双主题与减弱动效、`shell.overlay` 常驻可见 `0`、`/panel` 15 键 `1970 B`）；
  - 同步将 `scripts/verify-live.mjs` 默认切换为 DSH `0.3.0` `portInCookie=true`，使 `npm run verify:live` 开箱 HTTP `200`，并更新 `AGENTS.md` 硬红线 1。
