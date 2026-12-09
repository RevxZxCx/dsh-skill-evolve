---
id: R-20261209-git-diff-view-and-brand-text
date: 2026-12-09
type: review
status: closed
title: 差异视图与强调色修复独立审查：3 单元 0 findings / 全部 VERDICT correct
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 6163 passed / 0 failed；gate:mutate --changed 7 套 0 逃逸（421.7s）
---

# 2026-12-09 · 差异视图与强调色修复独立审查

- **审查方式**：`bounded-diff-code-review` + 3 个**一次性**独立子代理（并发 3，每单元新派）。按关注点切分，每单元只给行范围与契约，不重发全仓：
  1. `api.js` 540–675：`resolveRepoFile` / `gitFileAddress` / `gitDiffAddress` / `withGitAddresses`；
  2. `client.js` 6000–6075、6105–6125、2080–2100、11390–11425：`diffAvailable`、`fileRow` 的 `hasDiff`/`hasPreview`/`openable`/`open`、段头文案、`sidebarRightTabs` 注入；
  3. 配色横扫（样式区）与 `tokens.test.mjs` / `client.test.mjs` 的守门断言。
- **结论**：**3 / 3 `VERDICT: patch is correct`，0 P0 / 0 P1 / 0 P2 / 0 P3**。

## 各单元核实到的关键点

- **地址层**：两个地址共用同一道边界校验；`diffAddress` 的会话 id 逐段编码与宿主 `changesAddress()` 一致；`D`/`binary` 只保留差异地址；`repoRoot` 为空时两者皆空。
- **差异优先/降级**：宿主对未注册类型与无会话的 `openResource` 是**抛错**而非返回 false，因此 `try → 预览` 是真实路径且所有调用点都在 `try` 内；能力探测与宿主 `SidebarRightTabRegistry.get` / `CHANGES_KIND` 一致；注册表缺失或抛错都退化为「先尝试、失败回退」，不会出现未捕获异常；不可点行仍是无 `role`/`tabIndex`/句柄的标签；新注入的 teardown 与相邻通道同样是身份守卫。审查者未能构造出「可点行点了没反应 / 打开抛未捕获异常 / 有差异视图却判成没有 / 段头承诺了列表给不出的动作」的可达状态。
- **配色**：29 处替换逐条对照上下文，没有一处原本是「品牌实心底上的白字」语义（`.dsse-btn-primary` 的前景仍是 `label-primary-foreground`）；`tokens.test.mjs` 的 0 次断言与 `client.test.mjs` 的 `.dsse-git-sha` 断言都能在重新引入 `--dsw-alias-brand-text` 时变红。

## 门禁与真机

- `npm run gate:fast`：**6163 passed / 0 failed**；`perf-budget` 退出码 0（`payload-real-session` 18,076 B、`state-file-bytes` 41,941 B 未变）。
- `npm run gate:mutate -- --changed`：**7 套 0 逃逸**（421.7s）；`scripts/mutate-git.mjs` **52 锚点**，直接运行 52 killed / 0 survived / 0 not applied / 0 crashed。
- 真机（宿主重启 + remote-web-ui 配对浏览器，会话 cwd = 本仓库）：
  - 点 `docs/27-开发与集成手册.md` → 右栏打开「本地变更」（`forge-changes`），显示 `全部 11 个文件` / `已审阅 0 / 11`，目标文件展开并给出 `+2 −2` 的 hunk；
  - `.dsse-git-sha` 计算色 `rgb(77, 107, 254)`（强调色，背景 10% 蓝），不再是白字白底。

## 第二轮（P2 修复复核，2026-12-09）

用户验收又提出 **3 条 P2**，逐条核实属实并修复；修复后由**全新一次性子代理**只读 delta 复核，结论 **3 条全部 `fixed`、`NO NEW P0/P1`、`VERDICT: patch is correct`**。

| # | 位置 | 问题 | 处置 |
| --- | --- | --- | --- |
| 1 | `client.js` panel teardown | 统一清理漏掉 `hasSidebarTab = undefined` | **fixed**：补进 `"skill-evolve: panel teardown"` 的清理体，与子注入的身份守卫清空形成双保险。该行**不可独立观测**（子清理清的是同一个探针，删任一条最终状态相同），因此不进变异，理由写在 `mutate-git.mjs` 的 `known` 里——不是「无法构造」，而是两条清理互为兜底 |
| 2 | `client.js` 段头 | `anyDiff`/`anyPreview` 未门控 `openResource`，无 `sidebarRight` 的宿主上行全是标签、段头仍承诺可点 | **fixed**：抽出 `canOpen`，两个段头值都门控在其下并复用行级谓词 `rowCanDiff`/`rowCanPreview`；补「无右栏宿主」用例 + 两条变异锚点（分别去掉 `anyDiff`/`anyPreview` 的门控） |
| 3 | `client.js` 两处边框 | `.dsse-btn-primary` 黑底多一圈蓝边；`.dsse-git-act:hover` 边框与文字/底色不同族 | **fixed**：前者 border 回退为与 background 同令牌 `--dsw-alias-brand-primary`；后者 border/color/background 三者统一为 `--dsw-alias-state-business-primary` |

**P3（只记）**：`known` 里关于「post-teardown 渲染无法 stage」的措辞不准确——harness 里重新打开 `bridge.open` 仍可渲染，真正原因是子清理也清同一个探针；已按此改写。`anyPreview` 的 `canOpen` 门控原先缺变异锚点，已补（54 锚点）。

**门禁（第二轮后）**：`gate:fast` **6165 passed / 0 failed**；`gate:mutate --changed` **5 套 0 逃逸**（278.8s）；`mutate-git.mjs` **54 锚点**，54 killed / 0 survived。

## 备注（不构成发现）

- 首次点击后约 3.5 s 读到的「全部 0 个文件」是差异视图自身的加载态，8 s 后为 `11 个文件`；属宿主行为，不是本插件的等待缺陷。
