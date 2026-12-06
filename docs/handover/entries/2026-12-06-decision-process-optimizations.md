---
id: D-20261206-process-optimizations
date: 2026-12-06
type: decision
status: applied
title: 开发流程提速：变异写盘统一重试、真机探针脚本化、审查按单元喂 diff
packages: [docs, scripts, test]
---

# 2026-12-06 · 开发流程优化

## 背景（本轮实测）

监控侧栏生命周期修复的复盘给出了四个可量化的瓶颈：

- **独立审查串行 52 分 28 秒**：四个一次性子代理，U1 一个 229 行单元花了 28 分 26 秒、88 次工具调用、176k tokens，最终 0 发现。原因是提示词让它自己 `git diff` 并按需读周围文件，它实际探索了远超 diff 的内容。
- **变异门禁被 Windows 写锁打断**：`mutate-speed` 在 `speed.js` 的恢复路径上连续三次报 `UNKNOWN`（`errno -4094`）。四个脚本各自有一份重试 helper，`mutate-speed` 和另外六个脚本没有；崩溃还把变异留在磁盘上。
- **运行变异时编辑被静默覆盖**：脚本「备份 → 改写 → 恢复」会覆盖运行期间对目标文件的编辑，本轮因此丢掉过两次编辑。
- **真机验证每次手工搭建**：签发配对链接、找 Chrome、CDP 连接、逐条 `eval`、截图、清理，重复且容易留下浏览器进程。

## 决定

1. **变异写盘统一走 [`scripts/write-with-retry.mjs`](../scripts/write-with-retry.mjs)。** 只重试瞬时锁错误（`EBUSY`/`UNKNOWN`/`EPERM`/`EACCES`/`EAGAIN`/`EMFILE`），`ENOSPC`/`ENOENT` 等真实错误立刻抛出；尝试次数与延迟有上限。十一个变异脚本全部改为调用同一实现，删除四处已分叉的本地副本。理由：恢复路径失败会把变异留在磁盘上，比变异失败本身严重；一份实现才不会让下一个脚本又漏掉。
2. **新增开发探针 [`scripts/live-probe.mjs`](../scripts/live-probe.mjs) 与 `npm run probe:live`。** 它签发配对链接、用独立临时 profile 启动无头 Chrome、等待真实页面加载、按顺序执行 `eval`/`wait`/`shot` 步骤、输出 JSON、默认清理浏览器与 profile；`--keep` 留给调试。它是开发工具，不进 `gate:fast`，因为需要 Node ≥ 22 与本机 Chrome/Edge。
3. **审查按单元喂精确 diff。** 派发前把 `git diff -U8 -- <files>` 落成临时文件，把路径、契约、文件清单交给审查者，并明确禁止探索仓库其余部分；文件不相交、关注点独立的单元可以并行。`docs/27` §2 第 6 步已写入。
4. **门禁节奏**：迭代中用单套件，全量 `gate:fast` 放在里程碑；真机探针放在变异门禁之后，跑变异前确认浏览器已退出。
5. **台账时机**：最终状态取决于用户动作（重启/部署）时，先在 `DEF` 的 `pending_verify` 标记，动作完成后再写一条 `status`，不再写 pending + verified 两条。

## 备选与否决

- **继续在每个脚本里复制 helper**：已有四份副本的尝试次数和延迟已经分叉，再复制只会扩大差异。
- **原子写（临时文件 + rename）**：能绕开锁，但改变了文件 inode 与监听器的行为，范围比需要的大；重试已覆盖实测的瞬时锁。
- **把 live-probe 做成自动化测试**：需要浏览器、受环境影响大，会让 `gate:fast` 变得不稳定；它的价值是人工真机验收，不是一个每次提交都跑的测试。
- **依赖应用内浏览器 preview**：本机安装未启用该能力，实测直接失败；CDP 直连更可靠。

## 后果

- 变异脚本多了一个共享模块依赖；它只影响维护者脚本，不影响插件运行时。
- `live-probe` 需要 Node ≥ 22 和 Chrome/Edge；缺失时以 2 退出并给出明确信息。探测失败默认清理，不再留下浏览器进程。
- 审查并行只适用于文件不相交的单元；同一文件或同一关注的单元仍串行。

## 验证

- `npm run gate:fast`：**5421 passed / 0 failed**，新增 `test/write-with-retry.test.mjs` 9 条断言。
- `npm run gate:mutate -- --changed`：11 套全部 PASS；`mutate-language-and-files` 218、`mutate-checklist-panel` 143、`mutate-persistence` 84、`mutate-speed` 74、`mutate-suggest` 140 等均 0 survived。
- 修复后实测 `npm run probe:live -- --eval "1+1"` 正常返回；`throw new Error` 退出 1 并保留结果；`--timeout 1` 退出 2；两条失败路径均不留下 Chrome 或临时 profile。
- 独立审查：变异重试单元 0 发现；调用点扫描单元 0 发现；live-probe 首轮 1 条 P1（`fail()` 的 `process.exit` 跳过清理）→ 修复；delta 复核 1 条 P2（连接错误退出码）→ 修复；最终 delta 复核 0 发现。
