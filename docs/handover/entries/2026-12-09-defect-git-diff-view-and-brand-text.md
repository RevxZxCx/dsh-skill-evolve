---
id: DEF-20261209-git-diff-view-and-brand-text
date: 2026-12-09
type: defect
status: verified
title: Git 卡文件行只开纯文件预览（删除/二进制不可点）、提交 SHA 在真实皮肤下白字白底
packages: [ui-evolve]
baseline: gate:fast 6163 passed / 0 failed；mutate-git 52 锚点 0 逃逸；真机复核差异页签定位 + SHA rgb(77,107,254)
pending_verify: 无（2026-12-09 宿主重启后经 remote-web-ui 配对浏览器实测）
---

# 2026-12-09 · 差异视图与强调色两处体验缺陷

## 现象 1 · 点文件行只看到「现在是啥」，看不到「改了什么」

Git 卡展开后点任一文件行，右栏打开的是普通文件预览（`dsh-resource://file/session/<id>/<path>`）——它渲染当前文本，改动本身不可见；而 `status === 'D'` 与二进制行干脆不可点，恰恰是脏工作区里最需要看的两类。

**宿主原生协议**（已核对源码）：`@deepseek-ai/dsh-experimental-client-ui-forge` 在 `sidebarRightTabs` 注册 `forge-changes` 页签，地址形如 `dsh-resource://forge-changes/<encodeURIComponent(sessionId)>/local`，文件经 `openResource(address, { params: { path } })` 传入，`ChangesTab` 收到后选中、展开并滚动到该文件的 diff 区块，且原生支持删除与二进制。

**修法**：
- `api.js` 抽出共享边界校验 `resolveRepoFile(repoRoot, path)`（空路径 / 绝对路径 / `.`、`..`、空段 / `resolve` 后越界四道），`gitFileAddress` 与新增的 `gitDiffAddress` 都走它；`withGitAddresses` 每行同时给 `address`（预览降级）与 `diffAddress`（差异视图，不排除 `D`/`binary`）。
- `client.js` 新增可选注入 `ctx.inject(['sidebarRightTabs'], …)`（身份守卫式 teardown）；`open()` 先 `openResource(diffAddress, { params: { path } })`，抛错才回退 `address`；`openable = hasDiff || hasPreview`；段头按能力显示 `点击查看差异` / `点击打开右栏` / 不显示。

**真机复核**：点击 `docs/27-开发与集成手册.md` → 右栏出现「本地变更」页签，显示 `全部 11 个文件`、`已审阅 0 / 11`，目标文件行 `27-开发与集成手册.md` 展开并给出 `+2 −2` 的 hunk。

## 现象 2 · 提交 SHA 整行看不见

`.dsse-git-sha` 用 `--dsw-alias-brand-text` 当前景色。该令牌的语义是「品牌实心底上的前景色」：默认主题里是中性近黑/近白，`dsh-claude-style` 皮肤里是纯白——于是它渲染在 10% 浅蓝底上变成白字白底。

**横扫**：本文件 29 处（28 行）同形误用全部改为 `--dsw-alias-state-business-primary`（宿主自己的蓝色强调与活动卡只用它）：Git 卡 9 处（SHA、brand 胶囊、分支悬停、↑N、rename 字标、动作条悬停与三个聚焦环）、`.dsse-btn-primary` 边框、`.dsse-text-link`、`.dsse-combo-opt`、`.dsse-ev` 用户源、`.dsse-quick-*` 选中/聚焦，以及 `.dsse-seg`/`.dsse-top-seg`/`.dsse-nav-btn`/`.dsse-row-*` 等聚焦环。品牌实心底上的文字仍用 `--dsw-alias-label-primary-foreground`，未改动。

**真机复核**：`.dsse-git-sha` 计算色 `rgb(77, 107, 254)`（`#4d6bfe`），背景 10% 蓝，对比度恢复。

## 为什么测试没抓到

1. **地址只有一个「有没有」维度**：`test/api.test.mjs` 只断言 `address` 非空、越界为空，没有「这个地址打开的是哪种视图」的概念；`test/client.test.mjs` 只断言点击把某个字符串交给了 `openResource`，不区分预览与差异。于是「打开的东西不是用户想要的」在两侧都测不到。
2. **令牌只被检查存在性**：`tokens.test.mjs` 原本只问「这个名字宿主定义了吗」，不问「这个语义用对了吗」。`--dsw-alias-brand-text` 是**存在且合法**的令牌，只是语义相反；而配色断言一律是「写了什么就断言什么」，没有对比度或语义校验，白字白底照样全绿。
3. **删除/二进制行的「不可点」曾是刻意断言**：那条断言把「预览不可用」写成了「行不可点」，于是差异视图可用时它反而会挡住正确的行为——测试固化了错误的抽象层级（能力 vs 视图）。

## 补上的守门

- `api`：`diffAddress` 的生成、`sessionId` 含 `/` 与空格的百分号编码、`D`/`binary` 仅保留 `diffAddress`、`../`/绝对/空路径同时拒绝两个地址、`repoRoot` 为空两者皆空。
- `client`：夹具新增 `sidebarTabs` 与 `diffThrows`；覆盖「有 `forge-changes` → 打开差异并透传 `{ params: { path } }`」「无该页签 → 降级预览、二进制行不可点、文案切回」「差异打开抛错 → 回退预览」「注入标签存在」「SHA 使用强调色」。
- `tokens`：`--dsw-alias-brand-text` 在 `client.js` 中的出现次数必须为 **0**，失败信息写明正确令牌。
- 变异：`mutate-git.mjs` 44 → **52** 锚点（差异地址边界与编码、`diffAddress` 附着、差异优先、`params` 透传、预览回退、能力探测、段头文案）。

## 教训

1. **「能不能打开」和「打开什么」是两个问题。** 只有前者时，功能会在最需要它的时候给出正确的错误答案。
2. **令牌的出现次数不是语义。** 一个合法令牌可以完全用错；`tokens.test.mjs` 现在同时守「存在」与「语义」（0 次误用）。
3. **能力断言要断言在能力上。** 「预览不可用 ⇒ 行不可点」把视图选择烧进了可点击性；正确的不变量是「没有任何视图可用 ⇒ 行不可点」。
