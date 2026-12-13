---
id: DEF-20261213-coldstart-503-connection-auth
date: 2026-12-13
type: defect
status: fixed
title: DSH 0.3.0 冷启动永久 HTTP 503 error.auth.required（Cordis createTraceable 子服务未注入）根治
packages: [ui-evolve, test, scripts, docs]
baseline: gate:fast 58 套件 5027 passed / 0 failed；gate:mutate 138 killed / 0 survived；纯干净冷启动 5 路由全 200 + 无凭据 401
---

# 2026-12-13 · P0 缺陷复盘与根治：DSH `0.3.0` 冷启动永久 HTTP 503 `error.auth.required`

## 根因定位（直读 `F:\DSH\resources\app.asar`）
- DSH `0.3.0` 的 `HostConnectionService.prototype.admit(request)` 内部读取 `this.authentication.authenticate(request)`。
- 因 `packages/ui-evolve/lib/index.js` 顶层仅声明 `inject = ['webServer']`、`admission(req)` 直接通过 `service('connection')` 拿代理调用 `connection.admit(req)`，Cordis `createTraceable` 检测到 `connection.authentication` 是已注册子服务，把 `this.authentication` 重写为 `Reflect.get(ctx, 'connection.authentication')`，因我方 `ctx` 未声明注入该子服务而直接抛出 **`Error: cannot get property "connection.authentication" without inject`**。
- 原先 `index.js` 的静默 `catch { return 503 }` 吞掉该异常，导致每次正常冷启动后所有路由永久 `503`（此前 QA 误通过 `9230` inspector 在 `root` 上对 `c.admit` 做 `.bind(c)` 绕过了该检查，已封堵该流程漏洞）。

## 修复与防回归（提交 `b17c6dd`）
1. **生产修复**：`packages/ui-evolve/lib/index.js` 保持顶层 `inject = ['webServer']` 不变，新增可选子上下文 `ctx.inject(['connection', 'connection.authentication'], (connCtx) => ...)` 并用 `connCtx.effect` 在卸载/重载时清理 `admittedConnection`；`admission(req)` 优先使用 `admittedConnection ?? service('connection')`，并通过 `admitWithLog` 去重记录异常后原样重抛进入 `try/catch { return 503 }`（保留全部 `fail-closed` 与 `requestRejection` 兼容闸门）。
2. **单测与安全变异**：`test/index.test.mjs` 新增 10 条 Cordis 子服务陷阱断言（`354/0`）；`scripts/mutate-git.mjs` 新增 2 条安全/状态机变异锚点（38 → 40，同步 `test/mutations.test.mjs` 与 `docs/27`）。
3. **流程加固**：`docs/44` §4.2 新增「纯干净冷启动硬门禁」，明令禁止 QA 使用 `9230` inspector 或任何进程内预热/monkey-patch 绕过冷启动失败。
4. **验证与审查**：
   - `npm run gate:fast`：**58 套件 5027 passed / 0 failed**、`perf-budget` **6/6 ok**（3.8ms）；
   - `npm run gate:mutate -- --changed`：**138 killed / 0 survived / 0 not applied / 0 crashed**（`mutate-git` 40/40）；
   - 全新一次性 Codex delta 审查员：**0 P0 / 0 P1 / 0 P2**（`correct`）；
   - **纯干净冷启动真机实测**（零 `9333`、零 `9230` inspector、独立进程重启 `DeepSeek Harness.exe`）：`/config`（10 键）、`/panel`（15 键）、`/git`（3 键）、`/skills`（4 键）、`/subagent-preview`（2 键）首次全部 HTTP **200**，无凭据 `/panel` 返回 HTTP **401**。
