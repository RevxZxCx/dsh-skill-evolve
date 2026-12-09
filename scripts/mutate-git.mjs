#!/usr/bin/env node
/**
 * Prove the Git workspace overview is guarded on both sides of the wire.
 *
 * The feature's failure modes are all quiet, which is why it needs its own
 * suite rather than more anchors in a larger script:
 *
 * - A probe that runs anyway looks perfect in every screenshot and costs five
 *   processes per repaint. The tests count processes, so every caching rule is
 *   mutated here: the TTL, the single in-flight probe, the failure cooldown and
 *   the mount condition on the client.
 * - A path that escapes the repository is not visible on screen at all: the row
 *   looks right and the address behind it names a file outside the workspace.
 *   The address builders are mutated line by line.
 * - A summary that keeps being warmed behind a card nobody sees is a bill, not a
 *   bug report. The derivation in `lib/index.js` is mutated from "not recap" to
 *   "is quick", which is exactly the shape that reappeared when the second card
 *   was added.
 *
 * Four layers, four suites:
 *
 *   * `git-overview.js` — the child process, the porcelain parse, the cache.
 *     `test/git-overview.test.mjs`.
 *   * `api.js` — the wire and the address escaping guard. `test/api.test.mjs`.
 *   * `index.js` — the derived `panelSummary` gate. `test/warm.test.mjs`.
 *   * `client.js` — the mount condition, the segment, the poll interval.
 *     `test/client.test.mjs`.
 *
 * The two failure modes every script here has been burned by are handled the
 * usual way: an anchor that no longer matches is NOT APPLIED rather than a
 * survival, and a run without a tally line is CRASHED rather than either answer.
 * A green run with no baseline check means nothing, so the baseline runs first.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeWithRetry } from './write-with-retry.mjs'
import { clearProgress, progressPrefix, reportProgress } from './mutation-progress.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))

const api = path.join(repo, 'packages', 'ui-evolve', 'lib', 'api.js')
const client = path.join(repo, 'packages', 'ui-evolve', 'lib', 'client.js')
const index = path.join(repo, 'packages', 'ui-evolve', 'lib', 'index.js')
const overview = path.join(repo, 'packages', 'ui-evolve', 'lib', 'git-overview.js')

/**
 * Failures reported by a suite, or -1 when it printed no tally at all.
 *
 * The tally is the only honest source: a crash prints no `FAIL` row, so counting
 * rows would call a crashed run a survival.
 *
 * @param {string} output - the suite's combined output.
 * @returns {number} failures, or -1.
 */
function failures(output) {
  const match = /(\d+) passed, (\d+) failed/.exec(output)
  return match === null ? -1 : Number(match[2])
}

/**
 * Run one or more suites and add up their failures.
 *
 * @param {string[]} suites - suite paths relative to the repository.
 * @returns {number} total failures, or -1 when a suite printed no tally.
 */
function run(suites) {
  const outputs = []
  for (const suite of suites) {
    try {
      outputs.push(execFileSync(process.execPath, [path.join(repo, suite)], {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 120000,
      }))
    } catch (error) {
      outputs.push(`${error.stdout ?? ''}${error.stderr ?? ''}`)
    }
  }
  let total = 0
  for (const output of outputs) {
    const count = failures(output)
    if (count < 0) return -1
    total += count
  }
  return total
}

const probe = ['test/git-overview.test.mjs']
const wire = ['test/api.test.mjs']
const wiring = ['test/warm.test.mjs']
const view = ['test/client.test.mjs']

const mutations = [
  // ---------------------------------------------------------------------
  // The child process: the safety flags are the whole contract
  // ---------------------------------------------------------------------
  {
    file: overview,
    suites: probe,
    label: 'git may take the index lock',
    from: "    GIT_OPTIONAL_LOCKS: '0',",
    to: "    GIT_OPTIONAL_LOCKS: '1',",
    why: 'the whole point of the flag is that a panel read must never win the lock away from the agent working in the same directory; `git status` otherwise rewrites the index',
  },
  {
    file: overview,
    suites: probe,
    label: 'git runs through a shell',
    from: '      shell: false,',
    to: '      shell: true,',
    why: 'a shell splits a file name with a space into two arguments, and the arguments here include paths from the repository',
  },
  {
    file: overview,
    suites: probe,
    label: 'an inherited GIT_DIR overrides the workspace',
    from: '    delete env[name]',
    to: '    void name',
    why: 'a host started from a git hook carries GIT_DIR/GIT_INDEX_FILE/GIT_WORK_TREE, and each of them wins over the cwd this module passes: every probe would describe a different repository than the session is editing',
  },
  {
    file: overview,
    suites: probe,
    label: 'a git command may hang for ever',
    from: '      timeout: limits.timeoutMs,',
    to: '      timeout: 0,',
    why: 'a workspace on a disconnected network drive never answers; without a timeout the card waits for ever and so does every request behind it',
  },
  {
    file: overview,
    suites: probe,
    label: 'a move up a directory keeps the doubled slash',
    from: "      .replace(/\\/{2,}/gu, '/')",
    to: "      .replace(/\\/{99,}/gu, '/')",
    why: '`a/{b => }/foo.js` then parses as `a//foo.js`, which matches no porcelain row, so that file\'s own +add/-del silently reads 0 while its neighbours are right',
  },
  {
    file: overview,
    suites: probe,
    label: 'a stopped rebase is reported as the merge it runs',
    from: "  if (\n    (await markerExists(gitDir, 'rebase-merge')) ||\n    (await markerExists(gitDir, 'rebase-apply')) ||\n    (await markerExists(gitDir, 'REBASE_HEAD'))\n  ) {\n    return 'rebasing'\n  }\n  if (await markerExists(gitDir, 'MERGE_HEAD')) return 'merging'",
    to: "  if (await markerExists(gitDir, 'MERGE_HEAD')) return 'merging'\n  if (\n    (await markerExists(gitDir, 'rebase-merge')) ||\n    (await markerExists(gitDir, 'rebase-apply')) ||\n    (await markerExists(gitDir, 'REBASE_HEAD'))\n  ) {\n    return 'rebasing'\n  }",
    why: 'a rebase runs the merge machinery and can leave MERGE_HEAD behind; checking it first reports the inner operation and hides the one the person has to finish',
  },
  {
    file: overview,
    suites: probe,
    label: 'the porcelain paths are quoted again',
    from: '      runGit(this.exec, directory, [\'-c\', \'core.quotepath=false\', \'-c\', \'status.relativePaths=false\', \'status\', \'--porcelain=v2\', \'--branch\', \'-uall\'], limits),',
    to: '      runGit(this.exec, directory, [\'-c\', \'core.quotepath=true\', \'-c\', \'status.relativePaths=false\', \'status\', \'--porcelain=v2\', \'--branch\', \'-uall\'], limits),',
    why: 'with quoting on, a Chinese file name arrives as octal escapes, so every row and every preview address name a file that does not exist',
  },
  {
    file: overview,
    suites: probe,
    label: 'untracked files are summarised per directory',
    from: '      runGit(this.exec, directory, [\'-c\', \'core.quotepath=false\', \'-c\', \'status.relativePaths=false\', \'status\', \'--porcelain=v2\', \'--branch\', \'-uall\'], limits),',
    to: '      runGit(this.exec, directory, [\'-c\', \'core.quotepath=false\', \'-c\', \'status.relativePaths=false\', \'status\', \'--porcelain=v2\', \'--branch\'], limits),',
    why: 'without -uall git collapses a new directory into one row, so "3 changes" is really "one folder" and the file list cannot be clicked',
  },
  {
    file: overview,
    suites: probe,
    label: 'status paths stay relative to the working directory',
    from: '      runGit(this.exec, directory, [\'-c\', \'core.quotepath=false\', \'-c\', \'status.relativePaths=false\', \'status\', \'--porcelain=v2\', \'--branch\', \'-uall\'], limits),',
    to: '      runGit(this.exec, directory, [\'-c\', \'core.quotepath=false\', \'status\', \'--porcelain=v2\', \'--branch\', \'-uall\'], limits),',
    why: 'porcelain then answers relative to the session directory while numstat answers from the repository root: in a subdirectory every per-file count reads 0, the totals collapse, and the sidebar address names the wrong file',
  },
  {
    file: overview,
    suites: probe,
    label: 'git is asked for relative paths',
    from: "      ['rev-parse', '--show-toplevel', '--path-format=absolute', '--git-dir', '--git-common-dir', '--is-inside-work-tree'],",
    to: "      ['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir', '--is-inside-work-tree'],",
    why: 'without absolute paths the answer depends on the working directory, and every file address is built by joining what git said',
  },

  // ---------------------------------------------------------------------
  // The parse: what the three lines actually say
  // ---------------------------------------------------------------------
  {
    file: overview,
    suites: probe,
    label: 'an addition wins over a deletion',
    from: "  if (entry.index === 'D' || entry.worktree === 'D') return 'D'",
    to: "  if (entry.index === 'D') return 'D'",
    why: 'a file added to the index and then deleted from the worktree (AD) would read as an addition, and the card would offer a preview of a file that is not on disk',
  },
  {
    file: overview,
    suites: probe,
    label: 'a binary file is counted as a text edit',
    from: "    const binary = added === '-' || removed === '-'",
    to: '    const binary = false',
    why: 'git answers `-` for a binary row; treating it as zero lines turns the flag off and the card prints `+0 -0` for an image',
  },
  {
    file: overview,
    suites: probe,
    label: 'a braced rename keeps the old name',
    from: '  const braced = /\\{(?:[^{}]*) => ([^{}]*)\\}/u.exec(text)',
    to: '  const braced = null',
    why: '`lib/{old => new}.js` would fall through to the plain arrow branch and be keyed as `new}.js`, so its line counts never reach the row',
  },
  {
    file: overview,
    suites: probe,
    label: 'an unborn branch is treated as a normal one',
    from: "    const unborn = state.oid === '(initial)' || state.oid === ''",
    to: '    const unborn = false',
    why: 'the card would print `HEAD @ (initi` as a branch name on a repository whose first commit has not happened',
  },
  {
    file: overview,
    suites: probe,
    label: 'every checkout is a linked worktree',
    from: '    const worktree = samePath(parsed.gitDir, parsed.commonDir) === false',
    to: '    const worktree = true',
    why: 'the badge would claim a worktree for an ordinary repository, which is the one piece of context the badge exists to report',
  },
  {
    file: overview,
    suites: probe,
    label: 'an in-progress merge is invisible',
    from: '    await access(join(gitDir, name))\n    return true',
    to: '    await access(join(gitDir, name))\n    return false',
    why: 'a merge or a rebase makes `git status` look strange; a card that reports "clean" during one is lying about the one moment the person needs it',
  },

  // ---------------------------------------------------------------------
  // The cache: five processes are the price of one probe
  // ---------------------------------------------------------------------
  {
    file: overview,
    suites: probe,
    label: 'a cached answer never expires',
    from: '      if (cached !== undefined && now - cached.at < this.ttlMs) return cached.value',
    to: '      if (cached !== undefined) return cached.value',
    why: 'the card would describe the workspace from the moment it was first opened for the rest of the session',
  },
  {
    file: overview,
    suites: probe,
    label: 'two concurrent reads probe twice',
    from: '    const running = this.inFlight.get(key)\n    if (running !== undefined) return running',
    to: '    const running = this.inFlight.get(key)\n    if (running === null) return running',
    why: 'a click, a repaint and a refresh land inside the same second; without the shared promise each spawns its own five processes',
  },
  {
    file: overview,
    suites: probe,
    label: 'a failure is retried immediately',
    from: '      if (now < cooling.until) {',
    to: '      if (now < 0) {',
    why: 'a broken workspace would be probed on every repaint, which is the disk chatter the cooldown exists to stop',
  },
  {
    file: overview,
    suites: probe,
    label: 'a capped status is thrown away',
    from: '    const cappedStatus = status.ok === false && status.overflow === true',
    to: '    const cappedStatus = false',
    why: 'a repository with thousands of untracked files exceeds the 512 KB cap; discarding the bytes Node collected empties the card and starts a failure cooldown, when the forty-row cap exists precisely so the first rows still show',
  },
  {
    file: overview,
    suites: probe,
    label: 'a failure does not open the cooldown',
    from: '        this.cooldown.set(key, { until: this.now() + this.cooldownMs, reason })',
    to: '        void reason',
    why: 'the cooldown would exist and never engage, so the next read pays the timeout again',
  },

  // ---------------------------------------------------------------------
  // The payload: the list, the total and what the card says
  // ---------------------------------------------------------------------
  {
    file: overview,
    suites: probe,
    label: 'the file list is unlimited',
    from: '      files: files.slice(0, this.maxFiles),',
    to: '      files,',
    why: 'a repository with two thousand changed files would put all of them in one payload the panel re-reads on a timer',
  },
  {
    file: overview,
    suites: probe,
    label: 'the total is the capped length',
    from: '      totalFiles,',
    to: '      totalFiles: Math.min(files.length, this.maxFiles),',
    why: '`+其余 N 个` is computed from the difference between the total and the list; capping both always prints zero',
  },

  // ---------------------------------------------------------------------
  // The wire: who may ask, and what a row may open
  // ---------------------------------------------------------------------
  {
    file: api,
    suites: wire,
    label: 'a parent segment escapes the repository',
    from: "  if (parts.some((part) => part.length === 0 || part === '.' || part === '..') === true) return ''",
    to: "  if (false) return ''",
    why: 'porcelain never emits `..`, so a row carrying one did not come from git; joining it hands the right sidebar a file outside the workspace',
  },
  {
    file: api,
    suites: wire,
    label: 'an absolute path is joined as if it were relative',
    from: "  if (isAbsolute(path) === true) return ''",
    to: "  if (false) return ''",
    why: 'an absolute path wins over the join, so the address names a file the session was never given',
  },
  {
    file: api,
    suites: wire,
    label: 'a binary file offers a preview',
    from: "  if (binary === true) return ''",
    to: "  if (false) return ''",
    why: 'the row survives so the person can see the image changed, but the sidebar has no text to render; an address here is a click that always opens an empty pane',
  },
  {
    file: api,
    suites: wire,
    label: 'the diff address skips the repository boundary',
    from: "  if (resolveRepoFile(repoRoot, path) === '') return ''\n  // The Host's own `changesAddress({ sessionId, source: { kind: 'local' } })`.",
    to: "  if (false) return ''\n  // The Host's own `changesAddress({ sessionId, source: { kind: 'local' } })`.",
    why: 'the diff address would then be minted for `../..`, an absolute path or an empty path — a row that cannot exist in git but could arrive in a hand-edited payload',
  },
  {
    file: api,
    suites: wire,
    label: 'the diff address leaves the session id unencoded',
    from: '  return `dsh-resource://forge-changes/${encodeURIComponent(sessionId)}/local`',
    to: '  return `dsh-resource://forge-changes/${sessionId}/local`',
    why: 'a session id is one opaque segment; an id containing `/` or a space would then split the address and open a different resource or nothing',
  },
  {
    file: api,
    suites: wire,
    label: 'a file row carries no diff address',
    from: '      diffAddress: gitDiffAddress(sessionId, root, file?.path),',
    to: "      diffAddress: '',",
    why: 'every row would fall back to a plain preview, which is the defect this pair of addresses exists to fix: the current text instead of the change',
  },
  {
    file: api,
    suites: wire,
    label: 'a deleted file offers a preview',
    from: "  if (status === 'D') return ''",
    to: "  if (false) return ''",
    why: 'the row survives only so the person can see the file is gone; a click would open a blank pane',
  },
  {
    file: api,
    suites: wire,
    label: 'refresh does not skip the cache',
    from: "        const value = await deps.readGitOverview(agentId, url.searchParams.get('refresh') === '1')",
    to: "        const value = await deps.readGitOverview(agentId, url.searchParams.get('refresh') === 'never')",
    why: 'the refresh button would show the answer from up to two seconds ago, which is the exact moment the person pressed it to avoid',
  },
  {
    file: api,
    suites: wire,
    label: 'a head probe spawns git',
    from: '      if (path === `${ROUTE_PREFIX}/git`) {\n        // The body is deliberately different from `/panel`\'s "ok", so an anchor\n        // written against one route cannot silently match the other.\n        if (headOnly === true) return json(res, 200, { ok: true, data: { probing: false } }, true)',
    to: '      if (path === `${ROUTE_PREFIX}/git`) {\n        // The body is deliberately different from `/panel`\'s "ok", so an anchor\n        // written against one route cannot silently match the other.\n        if (headOnly === false) return json(res, 200, { ok: true, data: { probing: false } }, true)',
    why: 'an uptime check would become the busiest caller of a route that costs five processes per request',
  },
  {
    file: api,
    suites: wire,
    label: 'the git route answers without a session',
    from: "        if (typeof agentId !== 'string' || agentId.length === 0) {\n          return json(res, 400, { ok: false, code: 'error.agent.missing', error: 'the git route needs a session id' })",
    to: '        if (false) {\n          return json(res, 400, { ok: false, code: \'error.agent.missing\', error: \'the git route needs a session id\' })',
    why: 'a request with no session would probe whatever directory the host resolves for "nobody", and the reply would look like a real workspace',
  },

  // ---------------------------------------------------------------------
  // The wiring: any card but the summary pauses the paid read
  // ---------------------------------------------------------------------
  {
    file: index,
    suites: wiring,
    label: 'only the shortcut card pauses the summary',
    from: "    const reserved = typeof merged?.topCard === 'string' && merged.topCard !== 'recap'",
    to: "    const reserved = merged?.topCard === 'quick'",
    why: 'the third card would hide the summary on screen while `warm()` kept paying for a model call nobody sees -- the failure this rule was generalised to prevent',
  },

  // ---------------------------------------------------------------------
  // The client: mount, segment, poll and the draft button
  // ---------------------------------------------------------------------
  {
    file: client,
    suites: view,
    label: 'the git card takes the slot from the summary',
    from: '                : topCard === "git"',
    to: '                : true',
    why: 'the third card would draw for every card choice, including the summary, and the switch would stop meaning anything',
  },
  {
    file: client,
    suites: view,
    label: 'the git segment points at the shortcut slot',
    from: "                    'data-index': topCard === 'git' ? '2' : (topCard === 'quick' ? '1' : '0'),",
    to: "                    'data-index': topCard === 'git' ? '1' : (topCard === 'quick' ? '1' : '0'),",
    why: 'the thumb would sit under the wrong word, so the switcher would say "shortcuts" while the git card is drawn',
  },
  {
    file: client,
    suites: view,
    label: 'the git switch is not acknowledged until the answer',
    from: '        const isTopCardPatch = patch.topCard !== undefined',
    to: "        const isTopCardPatch = patch.topCard === 'quick'",
    why: 'a press on the third segment would sit still until a round trip finishes, which reads as a dead button',
  },
  {
    file: client,
    suites: view,
    label: 'the expand arrow is offered with nothing to expand',
    from: "                            'data-foldable': gitHasDetails === true ? 'true' : 'false',",
    to: "                            'data-foldable': 'true',",
    why: 'an arrow that opens an empty pane is the button that reads as broken, on a clean tree with no commit',
  },
  {
    file: client,
    suites: view,
    label: 'a row that cannot open still reads as a button',
    from: '        const interaction = openable === true',
    to: '        const interaction = true',
    why: 'a deleted or binary row would take focus, show a focus ring and be announced as a button while Enter does nothing — `docs/35` §Ⅲ.4 names that "失效行可点击假象" as forbidden',
  },
  {
    file: client,
    suites: view,
    label: 'a first failed read says nothing',
    from: '              children: sessionId === \'\' ? \'未选择会话\' : (model.note === \'\' ? \'正在读取工作区…\' : model.note),',
    to: '              children: sessionId === \'\' ? \'未选择会话\' : \'正在读取工作区…\',',
    why: 'with no snapshot to keep, the "nothing yet" branch is the only one a failed first read can reach; without the note the card claims to be reading for ever while it retries',
  },
  {
    file: client,
    suites: view,
    label: 'the column never admits it is narrow',
    from: "            'data-narrow': monitor.width <= 245 ? 'true' : 'false',",
    to: "            'data-narrow': 'false',",
    why: 'the 220px tier would then try to draw the full breakdown and directory text, which is the row that wraps and takes a fourth line from the first screen',
  },
  {
    file: client,
    suites: view,
    label: 'a cooldown answer blanks the card',
    from: '            if (answer?.available === false && lastGood.current !== undefined) {',
    to: '            if (false) {',
    why: 'the server reports a timeout or cooldown as HTTP 200 `available:false`, so `call()` resolves and the catch never sees it: one slow probe would blank a good snapshot for the whole fifteen-second window',
  },
  {
    file: client,
    suites: view,
    label: 'a server frame does not nudge the git card',
    from: '            setGitPulse((count) => count + 1)',
    to: '            void 0',
    why: 'after an agent turn the card would wait for its fifteen-second fallback, which is the moment the person is most likely to look at it',
  },
  {
    file: client,
    suites: view,
    label: 'the panel refresh leaves the git card stale',
    from: "                  if (topCard === 'git') setGitRefresh((count) => count + 1)",
    to: "                  if (false) setGitRefresh((count) => count + 1)",
    why: 'the top-row button would spin and refresh everything except the card it is standing above',
  },
  {
    file: client,
    suites: view,
    label: 'the git refresh button never acknowledges the click',
    from: "                            'data-spinning': gitSpin === true ? 'true' : 'false',",
    to: "                            'data-spinning': 'false',",
    why: 'the answer usually comes from a warm cache, so the 520ms spin is the only feedback the click gets',
  },
  {
    file: client,
    suites: view,
    label: 'the diff view never wins over the preview',
    from: '          if (hasDiff === true) {',
    to: '          if (false) {',
    why: 'a changed file would open its current text instead of its change, which is exactly what a person clicking a row in a Git card is asking for',
  },
  {
    file: client,
    suites: view,
    label: 'the diff view is opened without naming the file',
    from: '              openResource(file.diffAddress, { params: { path: file.path } })',
    to: '              openResource(file.diffAddress)',
    why: 'the changes tab would open at the top of the diff instead of at the row the person clicked; the Host selects and scrolls only when `params.path` names it',
  },
  {
    file: client,
    suites: view,
    label: 'a refused diff view is not followed by the preview',
    from: '          if (hasPreview === true) {',
    to: '          if (false) {',
    why: 'on a host without the forge bundle every click would silently do nothing, and the row would read as a dead button',
  },
  {
    file: client,
    suites: view,
    label: 'the capability probe asks about the wrong tab kind',
    from: "      const diffAvailable = typeof hasSidebarTab === 'function' ? hasSidebarTab('forge-changes') === true : true",
    to: "      const diffAvailable = typeof hasSidebarTab === 'function' ? hasSidebarTab('forge-changes-missing') === true : true",
    why: 'a host that does register the changes tab would be treated as one that does not, so every row would fall back to a preview',
  },
  {
    file: client,
    suites: view,
    label: 'the section stops saying the rows open a diff',
    from: "                    ? jsx('span', { children: '点击查看差异' })",
    to: "                    ? jsx('span', { children: '' })",
    why: 'the rows would open the diff view with no hint that they are clickable at all, which is how the folded list reads as a dead list',
  },
  {
    file: client,
    suites: view,
    label: 'the section head ignores whether a sidebar exists',
    from: '      const anyDiff = canOpen === true && files.some(rowCanDiff)',
    to: '      const anyDiff = files.some(rowCanDiff)',
    why: 'on a host with no right sidebar every row is an inert label, yet the head would still say 点击查看差异 — a promise no row can keep',
  },
  {
    file: client,
    suites: view,
    label: 'the section head promises a preview on a host with no sidebar',
    from: '      const anyPreview = canOpen === true && files.some(rowCanPreview)',
    to: '      const anyPreview = files.some(rowCanPreview)',
    why: 'a host without `sidebarRight` draws no clickable row, so the head must stay silent; an ungated preview hint promises an action the list cannot perform',
  },
  {
    file: client,
    suites: view,
    label: 'the card re-reads every second',
    from: '    const GIT_POLL_MS = 15000',
    to: '    const GIT_POLL_MS = 1000',
    why: 'fifteen requests a second of a route that spawns processes, for a workspace that changes when a person saves a file',
  },
  {
    file: client,
    suites: view,
    label: 'the draft button writes nothing',
    from: '        if (seedDraft(bridge.actions, text) === true) {',
    to: '        if (false) {',
    why: 'the collaboration buttons would always report "输入框未就绪" and the composer would stay empty, which is the defect this bridge is asserted through',
  },
]

// Baseline first: a workspace that already fails turns every mutation into a
// false KILLED, because "the suite has failures after the mutation" is then true
// before the mutation as well.
{
  const suites = [...new Set(mutations.flatMap((mutation) => mutation.suites))]
  const before = run(suites)
  if (before !== 0) {
    console.log('\nBASELINE FAILED — the suites must pass before mutations mean anything')
    console.log('  ' + suites.join(', ') + ' reported ' + (before < 0 ? 'no tally line' : before + ' failed') + ' before any mutation')
    process.exit(1)
  }
}

let killed = 0
const survived = []
const notApplied = []
const crashed = []
const backups = new Map()

// Lines a mutation could target and no assertion would notice, printed with the
// run so a later reader knows the list is complete rather than merely green.
const known = [
  'the panel teardown `hasSidebarTab = undefined` is not mutated: the child injection clears the same probe with an identity guard, so deleting either clear leaves the final state identical and no suite can tell which one answered. It is defence in depth for the ordering cordis does not promise, not an observable behaviour',
  'the `seenRefresh` ref is not mutated: it exists so a re-mounted card does not replay the parent\'s refresh counter as a forced read, and the harness has no unmount — a component tree is re-rendered, never torn down and rebuilt — so nothing can stage the second mount that the bug needs',
  'the two `requiresWorkTree` branches are not mutated: they answer the same question from the same stderr on two different paths (the first call, and the retry for a git older than 2.31), so either one alone still reports a bare repository as `isRepo:false` — single-point mutations of them are equivalent, and no fixture can tell which guard answered',
  '`counts.dirty = byPath.size` is not mutated: porcelain v2 emits **one record per path** (a file staged and then edited again arrives as a single `MM` record, not two), so the merge map can only differ from the record count on a corrupt answer no fixture can produce without also changing the stats',
  'the visibility pause is not mutated: the pause is enforced twice (the visibility handler clears the timer and aborts, and `ask` refuses to start while hidden), and the harness cannot stage an in-flight git read, so deleting either guard leaves every assertion green',
  '`whenPrefs` setting `overrides.panelSummary = false` for a saved non-recap card is not mutated: `liveConfig` derives the same answer from the card itself, so the line is belt-and-braces rather than an observable behaviour',
  '`applyOverride` writing `overrides.panelSummary = false` is not mutated for the same reason: `liveConfig` is the single gate both paid paths read, and the override exists so that switching back can delete it, not so that it can be the only thing holding the summary off',
  'the footer instructions\' wording is not mutated: `test/client.test.mjs` asserts the branch and the count reach the composer, not the sentence, and a mutation of prose would only prove the test reads the string',
]

let progressIndex = 0
try {
  for (const mutation of mutations) {
    progressIndex += 1
    reportProgress(progressIndex, mutations.length)
    const tag = progressPrefix(progressIndex, mutations.length)
    if (backups.has(mutation.file) === false) backups.set(mutation.file, fs.readFileSync(mutation.file, 'utf8'))
    const original = backups.get(mutation.file)
    if (original.includes(mutation.from) === false) {
      notApplied.push(mutation.label)
      console.log(`${tag}NOT APPLIED  ${mutation.label}`)
      continue
    }
    if (original.split(mutation.from).length - 1 !== 1) {
      notApplied.push(mutation.label)
      console.log(`${tag}NOT APPLIED  ${mutation.label} — anchor is not unique`)
      continue
    }
    const mutated = original.split(mutation.from).join(mutation.to)
    try {
      writeWithRetry(mutation.file, mutated)
      const failed = run(mutation.suites)
      if (failed > 0) {
        killed += 1
        console.log(`${tag}KILLED      ${mutation.label} — ${failed} failed`)
      } else if (failed === 0) {
        survived.push(mutation.label)
        console.log(`${tag}SURVIVED    ${mutation.label}`)
      } else {
        crashed.push(mutation.label)
        console.log(`${tag}CRASHED     ${mutation.label}`)
      }
    } finally {
      writeWithRetry(mutation.file, original)
      if (fs.readFileSync(mutation.file, 'utf8') !== original) {
        crashed.push(`${mutation.label} (file was not restored)`)
        console.log(`${tag}CRASHED     ${mutation.label} (file was not restored)`)
      }
    }
  }
} finally {
  for (const [file, backup] of backups) writeWithRetry(file, backup)
}

clearProgress()
for (const mutation of mutations) {
  if (survived.includes(mutation.label)) console.log(`\nUNCOVERED  ${mutation.label}\n  ${mutation.why}`)
  if (crashed.includes(mutation.label)) console.log(`\nCRASHED    ${mutation.label}\n  ${mutation.why}`)
}

for (const line of known) console.log(`\nNOT MUTATED  ${line}`)

const total = mutations.length
console.log(`\n${killed} killed, ${survived.length} survived, ${notApplied.length} not applied, ${crashed.length} crashed  (of ${total})`)
if (survived.length > 0 || notApplied.length > 0 || crashed.length > 0) process.exit(1)
