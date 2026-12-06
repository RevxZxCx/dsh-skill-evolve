---
id: R-20261206-ui-settings-review-redesign
date: 2026-12-06
type: review
status: closed
title: 设置与候选审核重构独立审查：两轮 8+3 单元，首轮 1 P2 竞态 + 6 P2 + 5 P3 全修，复核 0 P0/P1
packages: [ui-evolve, skill-evolve, test, scripts, docs]
---

# 2026-12-06 · 设置与候选审核重构独立审查

流程遵循 [`docs/27` §2 第 6 步](../../27-开发与集成手册.md) 与 `bounded-diff-code-review`：按关注点拆单元、每单元一个**一次性**子代理、只喂该单元 diff、结构化一行式输出；复核轮只喂 delta。

## 单元划分

| 单元 | 内容 | diff |
| --- | --- | --- |
| U1 后端配置 | `api.js` / `config.js` / `panel-prefs.js` / `index.js` | `.review/unit-backend-code.diff` |
| U2 后端测试 | `test/api.test.mjs` / `test/panel-prefs.test.mjs` | `.review/unit-backend-tests.diff` |
| U3 客户端测试 | `test/client.test.mjs` | `.review/unit-client-tests.diff` |
| U4 变异与文档 | 两个变异脚本、`docs/27`、`docs/35`、包 README | `.review/unit-mutations-docs.diff` |
| U5 设置核心 | 共享配置 store、模态键盘、`SettingsSeg/Switch`、`ModelCombobox`、安全 Markdown、速度/建议门控 | `.review/unit-client-settings-core.diff` |
| U6 设置保存 | 重开重读、乐观更新与回滚、`bridge` 联动、计时器清理 | `.review/unit-client-settings-save.diff` |
| U7 设置 UI | 三页控件与重置 | `.review/unit-client-settings-ui.diff` |
| U8 CSS | 两个弹窗与折叠/减动效 | `.review/unit-client-settings-css.diff` |
| U9 队列状态 | 过滤/搜索/选择/退场/二次确认 | `.review/unit-client-candidate-state.diff` |
| U10 队列 UI | 三栏头、搜索、键盘 | `.review/unit-client-candidate-ui.diff` |
| U11 详情 | 文档头、双视图、Markdown、证据、底栏 | `.review/unit-client-candidate-detail.diff` |

## 首轮发现与处置

| 级别 | 发现 | 处置 |
| --- | --- | --- |
| P2 | 打开设置时在途的 `/config` 读取可覆盖更新的保存（只挡了读，没挡写） | `refreshConfigAndModels` 记录写票据，读取期间写过就丢弃 |
| P2 | 已决定的行在 190 ms 折叠期内仍可被选中/再次批准 | 引入 `selectable`（排除 `leaving`），选择回退与箭头导航都用它 |
| P2 | 队列加载中/失败时右侧误显示「全部候选已处理」 | 详情空态按 `status` 分三态：读取中 / 不可用或失败 / 真空 |
| P2 | `待批` 过滤保留已 staged 行，与头部计数矛盾 | `live` 过滤同时排除 `staged` |
| P2 | `create_shortcut` 挂载时注册，面板关闭后仍可写入建议带 | 工具新增 `enabled()`，`execute` 读取 `liveConfig().agentShortcuts` |
| P2 | `skill-evolve` 投影丢弃 `createdAt`，相对时间永远为空 | 投影补只读 `createdAt`（D4 记录的唯一跨包例外） |
| P2 | `configReads >= 3` 在删除「重开刷新」后仍绿 | 改为记录点击前计数并要求 `+1`，并用临时变异实测会红 |
| P2 | 速度轮询检查只触发猜测的延时，清理丢失仍绿 | 触发所有仍 armed 的计时器；临时变异实测会红 |
| P2 | `innerHTML` 检查扫描的是 CSS 文本 | 改为扫描 bundle 源码（只匹配实际调用）并遍历节点 props；临时变异实测会红 |
| P2 | 文档持久化表仍写「只有 `topCard` 一个键」 | 同步为四键并说明混合 patch 的 `note` 规则 |
| P3 | 关闭设置后回执/微震残留到下次打开 | `closeSettings` 清空回执、微震与三个计时器 |
| P3 | `visibleKey` 死代码；`selected`/`visible` 是旧快照 | 删除死代码，选择改用函数式更新 |
| P3 | 箭头可选中正在折叠的行 | 同 `selectable` |
| P3 | `guide` 元素缺 React key | 补 `'when'` key |
| P3 | 「外观页含速度/动效开关」检查遍历了隐藏页 | 限定到 `data-tab="appearance"` 子树 |
| P3 | 文档称「三根节点」减动效属性，实际四处（含 ghost） | 文档改为四根节点 |
| P3 | 文档称关胶囊后「隧道流量降为 0」，实际只停 `/speed` | 改为「该路由流量为 0」 |
| P2 | 折叠的「切回总结」只靠 `0fr` 隐藏，仍在 Tab 顺序里，键盘可触发并静默重开付费摘要 | 折叠容器加 `inert` + `aria-hidden`（不用 `hidden`，否则折叠动画失效） |
| P3 | 建议关闭后子行仍可聚焦并改 `suggestionCount`/`suggestSurface` | 同一 `inert` 处理 |
| P3 | 设置开关的 `<label>` 只包控件、文本在兄弟节点，复选框无可访问名 | `SettingsSwitch` 增加 `label` → `aria-label`，五行全部传入 |
| P3 | 模型 Popover 向下展开，在可滚动面板末行被裁剪 | 改为向上展开（`bottom: calc(100% + 5px)`、`transform-origin: bottom right`），文档同步 |
| P2 | `.dsse-seg-btn`（0,1,0）被旧 `.dsse-seg button`（0,1,1）压住，分段器仍是旧紧凑尺寸与三级色 | 规则改为 `.dsse-seg .dsse-seg-btn` 及其状态选择器，无需 `!important` |

## 复核

复核轮只喂上一轮发现清单与修复产生的 delta，逐条判定 `fixed / moved / not fixed` 并要求报告新引入的 P0/P1。结论：**13 条全部 fixed，0 P0 / 0 P1**。

## 复核之后追加的一轮（设置核心单元迟到返回）

复核轮返回后，「设置核心」单元才结束，又报出 4 条，均已修复并各配一条断言：

| 级别 | 发现 | 处置 |
| --- | --- | --- |
| P2 | 配置 store 只由 `Cards` 发布，而 `Cards` 仅在监视列绘制时挂载；列隐藏或右栏打开时，`suggestSurface` 与 `reducedMotion` 被忽略 | 改为 `Toggle`（常驻的表头按钮）在首次读到配置时发布，已有值时只 `notify()`，不覆盖更新的值 |
| P2 | 模型搜索把「跟随当前会话」默认行一起过滤掉，搜索中途没有清除路由的入口 | 默认行不受搜索影响 |
| P3 | 配置的模型不在目录中时，触发器回落到第一个选项的标签，谎称已切回默认路由 | 改为显示「provider / model（不在目录中）」 |
| P3 | 只有搜索框带 Escape 处理，Tab 到选项后 Escape 会关掉整个设置弹窗 | 弹窗根节点加 `onKeyDown`，在冒泡到模态监听前收起 Popover |

其中第一条已真机确认修复：关闭监视列后 `/api/ui-evolve/config` 仍能驱动 `html[data-dsse-reduced-motion]` 与建议面。

这 4 条的复核随后补做（delta 单元，一次性子代理）：3 个 P2 判定 `fixed`，无新增 P0/P1。

## 用户验收反馈的一轮（合并前）

用户真机验收又报 3 个 P2，均已修复并各配一条会红的断言；delta 复核判定 3 条全部 `fixed`，无新增 P0/P1：

| 级别 | 发现 | 处置 |
| --- | --- | --- |
| P2 | 分段器 CSS 优先级：本条记录与 9e09dd2 声称已改为 `.dsse-seg .dsse-seg-btn`，实际未落盘（被变异还原覆盖） | 重新落地；新增样式断言，只认后代选择器形式 |
| P2 | 待批视图批准后右栏误显「无匹配候选」：选择 effect 依赖漏了 `staged` | 补入依赖；变异实测去掉即红 |
| P2 | 宿主 `panelSummary: false` 时「切回总结」无法开启总结：派生删除覆盖了同一 patch 的显式值 | `applyOverride` 只在 patch 未显式携带 boolean 时删除；新增 warm 断言，变异实测会红 |

同轮处理的 P3：Popover 改为挂载即播的 keyframes；详情动画按 `row.id:docTab` 重播；`Cards` 用共享 store 初始化以免重开监视列闪挂一次 `/speed`；折叠中的候选行禁用；`moveSelection` 依赖改 `selectable`；复制按钮判 `dataset` 存在；Popover 关闭后焦点归还触发器。

## 真机验收（2026-12-06 重启后）

- `/api/ui-evolve/config` 返回全部新键：`topCard: "quick"`、`agentShortcuts`、`showSpeedBadge`、`suggestSurface`、`reducedMotion`。
- 设置弹窗实测 `562 × 442`，三页导航、五个开关均带 `aria-label`；`topCard=quick` 时摘要开关 `disabled` 且「切回总结」可见可聚焦。
- 候选审核实测 `822 × 562`，头部「13 待批」，三段过滤、`规程 | 证据`、围栏代码与复制按钮均在；搜索无匹配时列表归零并显示「无匹配候选」。
- 未覆盖：真机上的列宽拖拽与 `/speed` 请求计数（需要 Network 面板），以及建议芯片/幽灵的切换观感。

## 备注

- 审查子代理全部一次性新建，未复用；每个单元只读自己的 diff。
- 审查工具不可用时按 `docs/27` 要求阻塞而非自审；本轮无此情况。
- 变异套件运行期间会临时改写源码，此时并行跑单测会读到变异副本而出现假红；本轮两次假故障均由此产生，跑完复验后全绿。
