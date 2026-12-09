---
id: S-20261209-git-diff-view-and-brand-text
date: 2026-12-09
type: status
status: verified
title: Git 卡文件行改为打开宿主差异视图（含删除/二进制），并把 brand-text 误用清扫归零；真机复核通过
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 6165 passed / 0 failed；perf-budget 0；mutate-git 54 锚点 0 逃逸；gate:mutate --changed 5 套 0 逃逸
pending_verify: 无（2026-12-09 真机：差异页签定位目标文件、SHA 为 rgb(77,107,254)）
---

# 2026-12-09 · 差异视图与强调色修复完成

两处验收缺陷已修复、独立审查通过并完成真机复核。

## 内容

- **文件行打开宿主差异视图**：`api.js` 抽出共享 `resolveRepoFile`，新增 `gitDiffAddress`（`dsh-resource://forge-changes/<enc session>/local`，不排除删除与二进制），`withGitAddresses` 每行同时给 `address` 与 `diffAddress`；`client.js` 可选注入 `sidebarRightTabs`，点击先 `openResource(diffAddress, { params: { path } })`，抛错回退文件预览，段头按能力显示 `点击查看差异` / `点击打开右栏`。
- **强调色统一**：`client.js` 中 29 处（28 行）`--dsw-alias-brand-text`（品牌实心底前景色，真实皮肤里是白色）全部改为 `--dsw-alias-state-business-primary`，当前计数为 0；`test/tokens.test.mjs` 新增 0 次断言作为守门。
- **测试与变异**：`api` 578 passed（含编码与双地址边界）、`client` 1474 passed（含能力探测、`params` 透传、抛错回退、注入标签、SHA 令牌、无右栏宿主）、`tokens` 8 passed；`mutate-git.mjs` 44 → **54** 锚点。

## 门禁

- `npm run gate:fast`：**6165 passed / 0 failed**；`perf-budget` 退出码 0，`payload-real-session` 18,076 B、`state-file-bytes` 41,941 B 未变。
- `npm run gate:mutate -- --changed`：5 套 0 逃逸（278.8s）；`mutate-git` 54 killed / 0 survived。

## 审查与真机

- 3 个一次性独立子代理（地址层 / 差异优先降级 / 配色与守门）均 `VERDICT: patch is correct`，0 findings。见 [`R-20261209-git-diff-view-and-brand-text.md`](./2026-12-09-review-git-diff-view-and-brand-text.md)。
- 真机（remote-web-ui 配对浏览器）：点 `docs/27-开发与集成手册.md` → 右栏「本地变更」显示 `全部 11 个文件`、`已审阅 0 / 11`，目标文件 `+2 −2` hunk；`.dsse-git-sha` 计算色 `rgb(77, 107, 254)`。
- 缺陷记录与「为什么测试没抓到」：[`DEF-20261209-git-diff-view-and-brand-text.md`](./2026-12-09-defect-git-diff-view-and-brand-text.md)。
