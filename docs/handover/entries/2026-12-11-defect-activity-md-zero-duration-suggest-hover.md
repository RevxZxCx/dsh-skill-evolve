---
id: DEF-20261211-activity-md-zero-duration-suggest-hover
date: 2026-12-11
type: defect
status: verified
title: 活动卡子代理 Markdown 未渲染、重启冷回填显示 0s、建议胶囊 hover 闪烁及 7 项 P3 收口
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 6486 passed / 0 failed；gate:mutate --changed 9 套 0 survived；Remote Web UI 实机 TC-01~TC-09 全部 PASS
---

# 2026-12-11 · 活动卡 Markdown/0s 耗时与建议胶囊 hover 缺陷修复

## 现象与根因

1. **Bug 1（子代理 Markdown 纯文本显示）**：活动卡浮层 `.dsse-act-pop-prose`（`packages/ui-evolve/lib/client.js`）直接以 `<p>{text}</p>` 纯文本渲染子代理正文，未复用已有的零依赖安全 DOM Markdown 渲染器 `renderMarkdownNodes`。
2. **Bug 2（重启冷回填后显示 `0s`）**：
   - 后端 `packages/ui-evolve/lib/activity.js` 中 `hydrateCatalog` 冷回填 `subagent/catalog` 时将 `finishedAt` 伪造为 `startedAt`；`hydrateSettledJob` 缺失时间戳时同样落入 `finishedAt === startedAt`；
   - 前端 `client.js` 对已结束项无条件调用 `activityDuration(ended - startedAt)`，导致重启冷回填或耗时 `< 1s` 的项在列表与浮层均显示 `0s`。
3. **Bug 3（建议胶囊 hover 背景闪一下消失且动作不协调）**：
   - `.dsse-suggest-item` 入场动画使用 `animation-fill-mode: both`（含 `forwards`），终帧 `transform` 锁死了 `:active { transform: scale(0.985) }` 的按压回弹；
   - `:hover` 依赖与宿主底色相近的 `--dsw-alias-bg-layer-2` 叠加 `::after` 520ms 瞬时扫光，肉眼表现为“hover 背景闪一下就没了”且移出时反向回扫。
4. **顺带收口 7 项近期遗留 P3**：`git-overview.js` `ENOENT` 区分 `cwd-missing` 与缺 git、`api.js` 盘符根/UNC 根双分隔符修复与 FIFO 注释 `six→ten`、`git-actions.js` `createBranch`/`commitChanges` 统一 `TIMEOUT`/`LOCK_CONTENTION` 映射、`.dsse-git-primary:hover:not(:disabled)`、`Cards` 补清 `gitSpinTimer`、`GitTopCard` `ask()` 覆盖前 `abort()`、`test/client.test.mjs` Git 动作按钮精确文案断言。

## 为什么测试没抓到

1. **Bug 1**：既有 `test/client.test.mjs` 仅针对候选审核弹窗验证 `renderMarkdownNodes`，活动卡浮层用例只断言正文文本出现，未断言 Markdown 语义 DOM 节点与裸标记消除。
2. **Bug 2**：既有冷回填测试未断言 `finishedAt === null`，且前端测试未覆盖「冷回填缺失 `finishedAt` 或差值 `< 1000ms` 时不得出现 `0s` 与孤立 ` · `」的反向不变量；`mutate-activity.mjs` 也缺少针对 `finishedAt: null` 与 `lastActivityAt` 排序回退的锚点。
3. **Bug 3**：单测无法感知真实浏览器中 `--dsw-alias-bg-layer-2` 与宿主主题底色的视觉对比度及 `::after` 扫光主观闪烁感，也未对 `.dsse-suggest-item` 检查 `animation-fill-mode: backwards` 禁用 `both`。

## 修复与验证

- **修复**：后端 `activity.js` 冷回填缺失真实耗时统一置 `finishedAt: null`、`evictSettled`/`visibleRecords` 统一按 `finishedAt ?? lastActivityAt ?? startedAt` 倒序；前端 `client.js` 扩展零依赖 `renderMarkdownNodes(..., { compact: true })`、新增 `activityFinishedDuration` 横扫列表与浮层底部、重构 `.dsse-suggest-item` 为 `backwards` + `color-mix` 持续稳定 hover 背景与 `[data-armed="false"]` 隔离，同步更新 `docs/35`。
- **防回归**：新增对应单测（6416 → 6486 passed / 0 failed）、`mutate-activity.mjs` 新增 4 条锚点（52 → 56，同步 `test/mutations.test.mjs`）、9 套受影响变异全部 0 逃逸。
- **真机验收**：重启宿主并经 Remote Web UI 配对链接逐条执行预写用例 `TC-01`–`TC-09` 全部 PASS（`TC-10` 可选由单测覆盖）；记录独立观察项：历史长会话 `session-96ddf47f` 中建议胶囊曾出现 `data-shown="false"`，新建会话正常显示，待后续评估。
