---
id: S-20261201-docs-audit
date: 2026-12-01
type: status
status: done
title: 文档审计：四处过期或缺失的登记补上，基线 4958 通过 / 0 失败
packages: [docs, ui-evolve]
baseline: gate:fast PASS（4958 通过 / 0 失败）；perf-budget 退出码 0
---

## 为什么要写这一条

用户问「现在的工作有没有按文档的要求更新文档」。按 `docs/27` §2 的十步流程，代码改动要落到
`handover/entries/`、刷新活跃视图、同步 `docs/00-文档索引.md`、并在改状态文件或注册点时同步
`docs/27`/`docs/28`。逐项核对后确认**四处没有同步**，全部补上。这一条同时充当基线快照：
`ACTIVE-STATE.md` §1 的「最新基线」只从最新的 `type: status` 条目读，而上一轮的工作全部记在
`review` 条目里，所以视图一直停在 `4812`。

## 四处补上的内容

| # | 位置 | 之前 | 现在 |
| --- | --- | --- | --- |
| 1 | `docs/30-快捷操作方案.md` 状态行 | `待确认（用户确认后才进入开发）` | 已落地并真机验收（2026-11-29 开发完成，2026-12-01 验过切换/拖拽/折叠/计数/筛选） |
| 2 | `docs/00-文档索引.md` 的 `docs/30` 行 | 「待批准开发」 | 「已交付并真机验收」 |
| 3 | `docs/00-文档索引.md` 的 `docs/27` 行 | 「15 条硬约束」 | 「17 条硬约束」——§4 实际已有 17 条，索引停在旧数 |
| 4 | `panel-prefs.json` 的登记 | 三份文档都没写 | `docs/27` 新增「插件自己的状态文件」一节、路由表 `config` 行、`docs/28` 的预算表脚注、`packages/ui-evolve/README.md` 的路由段与「What the panel remembers」 |

## 第 4 条为什么值得单独写

`panel-prefs.json` 是本轮新增的**第二个落盘文件**，而它此前在手册、性能手册、包 README 三处
都没有名字。一个会写用户目录的文件没人登记，后果是下一个人改 `topCard` 时不知道要去哪里找
它、也不知道为什么它不能并进宿主配置。

补的时候把三件事写进了 `docs/27`：

- **它归谁**：`stateDir()` 下四个文件的归属表（`sessions/<id>.json`、`quick-actions.json`、
  `panel-prefs.json`、账本三件套），每行写清「谁写 / 写什么 / 怎么读怎么删」。
- **为什么 `topCard` 必须单独落盘**：它在插件设置对话框里没有行，面板开关是唯一控件；只放进程内
  `overrides` 里重启就回到 `recap`，用户读到的是「设置坏了」而不是「这是临时的」。
- **为什么别的键不许进来**：宿主已经拥有那些值，第二份副本在两者不一致的那一刻就是 split brain。
  判据写成一句可核对的话——「加键前先问它在设置对话框里有行吗，有行就归宿主」。

`docs/28` 则明确写了**它为什么不进 `state-file-bytes`**：这条预算量的是「每多一个会话就多一份」
的文件，而 `quick-actions.json`（今天 1,207 B）由用户手工增删、`panel-prefs.json` 恒为 42 B，
没有随会话增长的路径。给它们设一条永远通过的预算，等于用假护栏冒充保护。它们的成本在
**写入频率**上：两者都原子写（`mkdir` + `.tmp` + `rename`），`panel-prefs` 的 `set()` 还把前一次
promise 接在一起串行化，所以连点开关不会并发写盘。

## 核对过但不需要改的

- `docs/27` §3「十一套变异套件」与磁盘上的 11 个脚本一致；五个带数字的锚点（187 / 141 / 141 / 70 / 69）
  与 `test/mutations.test.mjs:202-205` 逐字一致。
- `docs/27` §7 的注册点表由 `test/registration.test.mjs`（56 条）与代码逐字对照，全绿，无需手改。
- `docs/00` 索引的「文档清单」里 `docs/31` 与 `prototypes/30` 都已是最新状态。

## 验证

| 命令 | 结果 |
| --- | --- |
| `node test/docs.test.mjs` | 74 passed / 0 failed |
| `node test/registration.test.mjs` | 56 passed / 0 failed |
| `npm run gate:fast`（`TMPDIR=$(pwd)/.tmp-gate`） | **4958 passed / 0 failed**；perf 六条全 ok（`state-file-bytes` 41,941 B / 65,536） |
| `npm run gate:mutate -- --changed` | 不适用：本次只改文档，`No mutation suites matched the selection` |

## 教训

**「基线」这一栏只认 `type: status`，所以 review 条目再多也不会更新它。** 连续几轮只写 `review`
条目时，`ACTIVE-STATE.md` 的第一屏会一直报一个旧的通过数——读者会以为仓库还停在那个状态。
状态条目不是「里程碑才写」，**每次改变基线就应该写一条**，哪怕当天已经有别的条目。

**新增会落盘的文件必须同时进三处**：`docs/27` 的归属表（谁写、怎么删）、`docs/28` 的预算判据
（进不进预算、为什么）、包 README（对外说明）。少任何一处，下一个人都要重新推一遍。
