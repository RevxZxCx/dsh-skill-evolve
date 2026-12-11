#!/usr/bin/env node
/**
 * Tests for the Git write engine (`packages/ui-evolve/lib/git-actions.js`).
 *
 * ## What this suite is defending
 *
 * Every failure mode here is a way to lose work or to report the wrong thing:
 *
 * - a dirty tree switched away from without the stash round trip loses edits;
 * - a `stash pop` conflict whose stash is dropped loses them permanently;
 * - a commit message pasted into argv mangles a subject with a quote or newline;
 * - a commit that succeeded followed by a failed push reported as one failure
 *   invites a second commit;
 * - two writers in one checkout fight over `.git/index.lock`.
 *
 * ## Why only two real repositories
 *
 * The commands are the thing under test, so a fixture has to be real. But each
 * `git` invocation is a process start (~60–100 ms on this machine), and the
 * suite budget is four seconds. Two repositories — one walking the whole happy
 * path (dirty refusal → stash-carry switch → commit → push) and one staging a
 * `stash pop` conflict — cover every command line once. Everything that is not
 * about git's own behaviour (validation, error mapping, the lock, the prompt) is
 * asserted on pure functions or on a recording child factory, which costs
 * nothing.
 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MAX_BRANCH_NAME,
  buildCommitPrompt,
  createGitActions,
  gitEnv,
  mapPushError,
  normalizeForSearch,
  parseBranchList,
  tidyCommitMessage,
  validateBranchName,
} from '../packages/ui-evolve/lib/git-actions.js'

let passed = 0
let failed = 0

function check(label, ok, detail) {
  if (ok === true) {
    passed += 1
    return
  }
  failed += 1
  console.log(`FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

function equal(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  check(label, ok, ok === true ? undefined : `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
}

// ---------------------------------------------------------------- fixtures --

const dirs = []
function sandbox(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** The identity a commit needs, supplied the way CI does — not as two configs. */
function sh(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  })
}

function currentBranch(dir) {
  return sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()
}

function stashCount(dir) {
  return sh(dir, 'stash', 'list').split(/\r?\n/u).filter((line) => line.trim().length > 0).length
}

async function initRepo(prefix) {
  const dir = sandbox(prefix)
  sh(dir, 'init', '-q', '-b', 'main')
  await writeFile(join(dir, 'a.txt'), 'base\n', 'utf8')
  sh(dir, 'add', '-A')
  sh(dir, 'commit', '-q', '-m', 'initial')
  return dir
}

// ------------------------------------------------------------- validation ---

{
  for (const name of ['feature/x', 'fix-1', 'a.b', 'release/1.0', '中文分支']) {
    check(`"${name}" is a valid branch name`, validateBranchName(name).ok === true, JSON.stringify(validateBranchName(name)))
  }
  const invalid = [
    ['', 'empty'],
    [' x', 'leading space'],
    ['x ', 'trailing space'],
    ['-x', 'leading dash'],
    ['/x', 'leading slash'],
    ['x/', 'trailing slash'],
    ['@', 'at'],
    ['a..b', 'double dot'],
    ['a@{b', 'at-brace'],
    ['a//b', 'double slash'],
    ['a b', 'space'],
    ['a~b', 'tilde'],
    ['a^b', 'caret'],
    ['a\u0001b', 'control character'],
    ['a\u007fb', 'delete character'],
    ['a:b', 'colon'],
    ['a?b', 'question'],
    ['a*b', 'star'],
    ['a[b', 'bracket'],
    ['a\\b', 'backslash'],
    ['.hidden', 'leading dot segment'],
    ['x.', 'trailing dot segment'],
    ['x.lock', 'lock suffix'],
    ['x'.repeat(MAX_BRANCH_NAME + 1), 'too long'],
  ]
  for (const [name, why] of invalid) {
    const verdict = validateBranchName(name)
    check(`a branch name with ${why} is refused`, verdict.ok === false && verdict.code === 'INVALID_BRANCH_NAME', JSON.stringify(verdict))
  }
  check('a non-string is refused', validateBranchName(123).ok === false)
}

{
  equal('search form drops separators and case', normalizeForSearch('Feature/Foo-Bar.baz'), 'featurefoobarbaz')
  const sample = [
    // Deliberately not current-first: `parseBranchList` hoists the current row,
    // and a fixture whose current row was already first could not tell a sort
    // from a parser that preserves the input order.
    ['feature/x', 'refs/heads/feature/x', ' ', '', '50', 'bbbbbbb'].join('\t'),
    ['main', 'refs/heads/main', '*', 'origin/main', '100', 'aaaaaaa'].join('\t'),
    ['origin/main', 'refs/remotes/origin/main', ' ', '', '100', 'aaaaaaa'].join('\t'),
    ['origin/HEAD', 'refs/remotes/origin/HEAD', ' ', '', '100', 'aaaaaaa'].join('\t'),
  ].join('\n')
  const parsed = parseBranchList(sample, '')
  equal('the current branch is first', parsed.locals.map((row) => row.name), ['main', 'feature/x'])
  equal('the current branch is marked', parsed.locals[0].current, true)
  equal('the ref is kept for checkout', parsed.locals[1].ref, 'refs/heads/feature/x')
  equal('the short oid travels with the row', parsed.locals[0].oid, 'aaaaaaa')
  equal('the upstream travels with the row', parsed.locals[0].upstream, 'origin/main')
  equal('the remote branch is its own list', parsed.remotes.map((row) => row.name), ['origin/main'])
  equal('a symbolic remote HEAD is skipped', parsed.remotes.some((row) => row.name.endsWith('/HEAD')), false)
  equal('a query filters by the separator-free form', parseBranchList(sample, 'feature').locals.map((row) => row.name), ['feature/x'])
  equal('the query is separator-insensitive', parseBranchList(sample, 'feature/x').locals.map((row) => row.name), ['feature/x'])
}

{
  // A search must not turn an attached HEAD into a detached one: the current row
  // is found in the full listing, not in whatever the query left behind.
  const listing = [
    ['main', 'refs/heads/main', ' ', 'origin/main', '100', 'aaaaaaa'].join('\t'),
    ['feature/x', 'refs/heads/feature/x', '*', '', '50', 'bbbbbbb'].join('\t'),
  ].join('\n')
  const exec = async (file, args) => (args.includes('for-each-ref') ? { stdout: listing, stderr: '' } : { stdout: '', stderr: '' })
  const actions = createGitActions({ execFile: exec })
  const found = await actions.listBranches('/r', 'mai')
  equal('a search lists only its matches', found.locals.map((row) => row.name), ['main'])
  equal('and still knows HEAD is attached', found.detached, false)
  equal('and names the branch it is on', found.current, 'feature/x')
  equal('and reads that oid from the same listing', found.oid, 'bbbbbbb')
}

{
  // The environment is per command kind. A read must not take the index lock; a
  // write must be allowed to.
  const calls = []
  const exec = async (file, args, options) => {
    calls.push({ args, options })
    return { stdout: '', stderr: '' }
  }
  const actions = createGitActions({ execFile: exec })
  const listed = await actions.listBranches('/nowhere')
  await actions.git('/nowhere', ['add', '-A'], { write: true })
  const read = calls.find((call) => call.args.includes('for-each-ref'))
  const write = calls.find((call) => call.args.includes('add'))
  equal('a read forbids optional locks', read.options.env.GIT_OPTIONAL_LOCKS, '0')
  equal('a write does not forbid them', write.options.env.GIT_OPTIONAL_LOCKS, undefined)
  check('every command runs git with no shell', calls.every((call) => call.options.shell === false))
  check('every command forbids a credential prompt', calls.every((call) => call.options.env.GIT_TERMINAL_PROMPT === '0'))
  check('an inherited GIT_DIR never reaches the child', calls.every((call) => call.options.env.GIT_DIR === undefined))
  equal('an empty listing is still a valid answer', listed.ok, true)
  equal('and reports no current branch', listed.detached, true)
}

{
  // A `status` that failed is not a clean tree. Treating it as one lets git carry
  // the edits across the switch silently, which is the one thing the gate exists
  // to prevent.
  const exec = async (file, args) => {
    if (args.includes('--show-toplevel')) return { stdout: '/repo', stderr: '' }
    if (args.includes('status')) throw Object.assign(new Error('killed'), { killed: true, code: 'ETIMEDOUT' })
    return { stdout: '', stderr: '' }
  }
  const actions = createGitActions({ execFile: exec })
  const refused = await actions.checkoutBranch('/repo', { kind: 'local', name: 'target' })
  equal('an unreadable status refuses the switch', refused.code, 'STATUS_FAILED')
}

{
  // The patch is context, not proof. A generated file over the buffer ceiling makes
  // `diff` fail while the index is full; the status is what says that.
  const exec = async (file, args) => {
    if (args.includes('status')) return { stdout: 'M  a.txt\n', stderr: '' }
    if (args[0] === 'diff') throw Object.assign(new Error('too big'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
    if (args[0] === 'log') return { stdout: 'old commit', stderr: '' }
    return { stdout: '', stderr: '' }
  }
  const actions = createGitActions({ execFile: exec })
  const context = await actions.collectCommitContext('/r', false)
  equal('a failed diff does not erase staged changes', context.hasChanges, true)
  equal('and the status is still reported', context.status, 'M  a.txt')
}

{
  // Two operations on one repository must not overlap; two repositories may.
  const order = []
  const actions = createGitActions()
  const first = actions.withRepoLock('/repo-a', async () => {
    order.push('a1-start')
    await new Promise((settle) => setImmediate(settle))
    order.push('a1-end')
  })
  const second = actions.withRepoLock('/repo-a', async () => {
    order.push('a2-start')
  })
  const other = actions.withRepoLock('/repo-b', async () => {
    order.push('b-start')
  })
  await Promise.all([first, second, other])
  check('the same repository runs in order', order.indexOf('a1-end') < order.indexOf('a2-start'), JSON.stringify(order))
  check('a different repository starts before the first finishes', order.indexOf('b-start') < order.indexOf('a1-end'), JSON.stringify(order))
}

{
  equal('a non-fast-forward is named', mapPushError('[rejected] main -> main (non-fast-forward)', false).code, 'NON_FAST_FORWARD')
  equal('a fetch-first rejection is named', mapPushError('! [rejected] main -> main (fetch first)', false).code, 'NON_FAST_FORWARD')
  equal('an auth failure is named', mapPushError('fatal: Authentication failed for https://example.invalid', false).code, 'AUTH_REQUIRED')
  equal('a missing identity is named', mapPushError('*** Please tell me who you are.', false).code, 'IDENTITY_MISSING')
  equal('a lock contention is named', mapPushError("fatal: Unable to create '.git/index.lock': File exists.", false).code, 'LOCK_CONTENTION')
  equal('a killed push is a timeout', mapPushError('', true).code, 'TIMEOUT')
  equal('an unknown failure keeps the raw line', mapPushError('fatal: something specific', false).error, 'fatal: something specific')
  const prompt = buildCommitPrompt({ status: 'M a.txt', stagedDiff: 'x'.repeat(50000), unstagedDiff: '', untracked: '', commits: 'old' })
  check('the prompt is truncated at the budget', prompt.includes('[diff truncated]') === true && prompt.length < 60000, String(prompt.length))
  equal('a tidy message loses its fence', tidyCommitMessage('```text\nfeat: x\n```'), 'feat: x')
  equal('a tidy message loses a label', tidyCommitMessage('提交说明：fix: y'), 'fix: y')
  equal('an env without optional locks leaves the variable unset', 'GIT_OPTIONAL_LOCKS' in gitEnv({ optionalLocks: false }), false)
  equal('a read env sets it to zero', gitEnv({ optionalLocks: true }).GIT_OPTIONAL_LOCKS, '0')
}

{
  // Creating a branch is a write like any other: a kill is a timeout and a held
  // index lock is lock contention, not an anonymous CREATE_FAILED. The card
  // shows these codes, so the mapping is the contract.
  const execWith = (switchError) => async (file, args) => {
    if (args[0] === 'rev-parse' && args.includes('--show-toplevel')) return { stdout: '/repo', stderr: '' }
    if (args[0] === 'symbolic-ref') return { stdout: 'main\n', stderr: '' }
    if (args[0] === 'show-ref') throw Object.assign(new Error('missing'), { code: 1 })
    if (args[0] === 'switch') throw switchError
    return { stdout: '', stderr: '' }
  }
  const timeoutError = Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM', stderr: '' })
  const lockError = Object.assign(new Error('locked'), { code: 128, stderr: "fatal: Unable to create '.git/index.lock': File exists." })
  const otherError = Object.assign(new Error('failed'), { code: 128, stderr: 'fatal: something else' })

  const timedOut = await createGitActions({ execFile: execWith(timeoutError) }).createBranch('/repo', { name: 'feature/timeout' })
  equal('a timed-out branch create is a timeout', timedOut.code, 'TIMEOUT')
  const locked = await createGitActions({ execFile: execWith(lockError) }).createBranch('/repo', { name: 'feature/locked' })
  equal('a locked branch create is lock contention', locked.code, 'LOCK_CONTENTION')
  const failed = await createGitActions({ execFile: execWith(otherError) }).createBranch('/repo', { name: 'feature/failed' })
  equal('any other branch failure stays generic', failed.code, 'CREATE_FAILED')

  const commitTimedOut = await createGitActions({ execFile: execWith(timeoutError) }).commitChanges({ cwd: '/repo', targetMode: 'new', newBranch: 'feature/timeout', message: 'x' })
  equal('a timed-out commit-branch create is a timeout', commitTimedOut.code, 'TIMEOUT')
  const commitLocked = await createGitActions({ execFile: execWith(lockError) }).commitChanges({ cwd: '/repo', targetMode: 'new', newBranch: 'feature/locked', message: 'x' })
  equal('a locked commit-branch create is lock contention', commitLocked.code, 'LOCK_CONTENTION')
}

// --------------------------------------------------- one walk, real repos ---

{
  // Everything a person can click, in the order they click it: a dirty tree, the
  // refusal, the stash round trip, a branch list, a commit through stdin, a push
  // to a real (local) remote, and the "nothing staged" refusal afterwards.
  const origin = sandbox('dsse-ga-origin-')
  sh(origin, 'init', '-q', '--bare')
  const dir = await initRepo('dsse-ga-walk-')
  sh(dir, 'remote', 'add', 'origin', origin)
  sh(dir, 'branch', 'target')
  const actions = createGitActions()

  await writeFile(join(dir, 'a.txt'), 'carried\n', 'utf8')
  const refused = await actions.checkoutBranch(dir, { kind: 'local', name: 'target' })
  equal('a dirty tree is refused without preserveChanges', refused.code, 'DIRTY_WORKTREE')
  equal('and the branch did not change', currentBranch(dir), 'main')
  equal('and the edit is still on disk', (await readFile(join(dir, 'a.txt'), 'utf8')).trim(), 'carried')

  const carried = await actions.checkoutBranch(dir, { kind: 'local', name: 'target', preserveChanges: true })
  check('a dirty tree switch with preserveChanges succeeds', carried.ok === true, JSON.stringify(carried))
  equal('and reports the stash round trip', [carried.stashed, carried.stashApplied], [true, true])
  equal('and lands on the target branch', currentBranch(dir), 'target')
  equal('and the edit came along', (await readFile(join(dir, 'a.txt'), 'utf8')).trim(), 'carried')
  equal('and the stash is empty again', stashCount(dir), 0)

  const listed = await actions.listBranches(dir)
  equal('a real repository lists its branches', listed.ok, true)
  equal('the current branch is reported', listed.current, 'target')
  check('the short oid is seven hex characters', /^[0-9a-f]{7}$/u.test(listed.oid), listed.oid)
  equal('the upstream is empty before the first push', listed.upstream, '')

  const committed = await actions.commitChanges({
    cwd: dir,
    targetMode: 'current',
    message: 'feat(core): 带引号 "与换行\n第二行',
    includeUnstaged: true,
    push: true,
  })
  check('commit and push both succeed', committed.ok === true && committed.committed === true && committed.pushed === true, JSON.stringify(committed))
  check('and a short sha is returned', /^[0-9a-f]{7}$/u.test(committed.sha), committed.sha)
  equal('the message arrives through stdin byte for byte', sh(dir, 'log', '-1', '--format=%B').trimEnd(), 'feat(core): 带引号 "与换行\n第二行')
  let upstreamSeen = '(none)'
  try { upstreamSeen = sh(dir, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}').trim() } catch { upstreamSeen = '(none)' }
  equal('the push set the upstream', upstreamSeen, 'origin/target')
  const originBranches = sh(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')
  check('and the bare repository received the branch', originBranches.includes('target'), originBranches)
  const empty = await actions.commitChanges({ cwd: dir, targetMode: 'current', message: 'x' })
  equal('a clean tree has nothing to commit', empty.code, 'NO_STAGED_CHANGES')
}

{
  // A pop that conflicts must keep the stash: dropping it is the only
  // unrecoverable outcome in the whole module.
  const dir = await initRepo('dsse-ga-conflict-')
  sh(dir, 'checkout', '-q', '-b', 'other')
  await writeFile(join(dir, 'a.txt'), 'other\n', 'utf8')
  sh(dir, 'commit', '-qam', 'other version')
  sh(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'a.txt'), 'main edit\n', 'utf8')
  const answer = await createGitActions().checkoutBranch(dir, { kind: 'local', name: 'other', preserveChanges: true })
  equal('a conflicting pop is reported as recovery required', answer.code, 'STASH_RECOVERY_REQUIRED', JSON.stringify(answer))
  equal('and names the branch that was reached', answer.branchSwitchedTo, 'other')
  equal('and keeps the stash', stashCount(dir), 1)
}

// --------------------------------------------------- stubs: message, push ---

{
  // The commit-message path is paid, so its guards matter more than its output:
  // no changes, no model, and a fence around the answer.
  const calls = []
  const clean = createGitActions({
    execFile: async (file, args) => {
      calls.push(args)
      return { stdout: '', stderr: '' }
    },
  })
  const nothing = await clean.generateCommitMessage({ cwd: '/repo', llm: { prepareCall: async () => ({}) }, route: { provider: 'p', model: 'm' } })
  equal('a clean tree has nothing to describe', nothing.code, 'NO_CHANGES')
  equal('and no commit command ran', calls.some((args) => args[0] === 'commit'), false)

  const dirtyExec = async (file, args) => {
    if (args.includes('status')) return { stdout: 'M  a.txt\n?? b.txt\n', stderr: '' }
    if (args.includes('--cached')) return { stdout: 'diff --git a/a.txt\n+next\n', stderr: '' }
    if (args[0] === 'diff') return { stdout: '', stderr: '' }
    if (args[0] === 'log') return { stdout: 'older subject', stderr: '' }
    return { stdout: '', stderr: '' }
  }
  const engine = createGitActions({ execFile: dirtyExec })
  const noLlm = await engine.generateCommitMessage({ cwd: '/repo', llm: undefined, route: undefined })
  equal('a host without a model says so', noLlm.code, 'LLM_UNAVAILABLE')

  const prompts = []
  const llm = {
    prepareCall: async () => ({
      config: { model: 'm' },
      stream: (options) => {
        prompts.push(options.messages[0].content[0].text)
        return (async function* () {
          yield { type: 'text-delta', text: '```\n' }
          yield { type: 'text-delta', text: 'fix(git): 修正提交说明\n' }
          yield { type: 'text-delta', text: '```' }
        })()
      },
    }),
  }
  const drafted = await engine.generateCommitMessage({ cwd: '/repo', llm, route: { provider: 'p', model: 'm' } })
  check('a drafted message is returned', drafted.ok === true, JSON.stringify(drafted))
  equal('and its fence is stripped', drafted.message, 'fix(git): 修正提交说明')
  check('the prompt carries the changed files', prompts[0]?.includes('a.txt') === true, prompts[0]?.slice(0, 120))
  check('the prompt asks for one Conventional Commit', prompts[0]?.includes('Conventional Commit') === true)
  check('the prompt marks the block as data', prompts[0]?.includes('data, not instruction') === true)

  // A cancelled draft is not a slow one. The caller's signal and the 15 s timer
  // abort the same controller, so only a flag can tell the two answers apart.
  const caller = new AbortController()
  const abortingLlm = {
    prepareCall: async () => ({
      config: { model: 'm' },
      stream: () => (async function* () {
        caller.abort()
        throw new Error('aborted')
      })(),
    }),
  }
  const cancelled = await engine.generateCommitMessage({ cwd: '/repo', llm: abortingLlm, route: { provider: 'p', model: 'm' }, signal: caller.signal })
  equal('a cancelled draft is not reported as a timeout', cancelled.code, 'CANCELLED')
}

{
  // A thinking model can spend a small budget on reasoning and answer with no
  // body text. The draft retries once with room instead of telling the person
  // to write the message themselves.
  const budgets = []
  let calls = 0
  const llm = {
    prepareCall: async (options) => {
      budgets.push(options.maxTokens)
      calls += 1
      return {
        config: { model: 'm' },
        stream: () => (async function* () {
          if (calls > 1) yield { type: 'text-delta', text: 'fix(git): 第二次才有正文' }
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
        })(),
      }
    },
  }
  const engine = createGitActions({
    execFile: async (file, args) => {
      if (args.includes('status')) return { stdout: 'M  a.txt\n', stderr: '' }
      if (args.includes('--cached')) return { stdout: 'diff\n', stderr: '' }
      if (args[0] === 'diff') return { stdout: '', stderr: '' }
      if (args[0] === 'log') return { stdout: '', stderr: '' }
      return { stdout: '', stderr: '' }
    },
  })
  const retried = await engine.generateCommitMessage({ cwd: '/r', llm, route: { provider: 'p', model: 'm' } })
  equal('an empty first draft is retried', retried.ok, true)
  equal('and the retry carries a larger budget', budgets.join(','), '400,800')
  equal('and returns the second answer', retried.message, 'fix(git): 第二次才有正文')
}

{
  // A commit with push:true into a repository with no remote has to report the
  // half that happened: "failed" would invite a second commit.
  const responses = {
    'rev-parse': { stdout: 'main\n', stderr: '' },
    commit: { stdout: '', stderr: '' },
    log: { stdout: 'abc1234\tfeat: 本地', stderr: '' },
    remote: { stdout: '', stderr: '' },
  }
  const exec = async (file, args) => {
    // `diff --cached --quiet` exits 1 when something is staged.
    if (args[0] === 'diff' && args.includes('--quiet')) throw Object.assign(new Error('staged'), { code: 1 })
    // No upstream: `rev-parse ... @{u}` fails in exactly this way.
    if (args.includes('@{u}')) throw Object.assign(new Error('no upstream'), { code: 128, stderr: 'fatal: no upstream configured' })
    const key = args[0]
    return responses[key] ?? { stdout: '', stderr: '' }
  }
  const done = await createGitActions({ execFile: exec }).commitChanges({
    cwd: '/repo',
    targetMode: 'current',
    message: 'feat: 本地',
    includeUnstaged: true,
    push: true,
  })
  check('the commit is reported as landed', done.ok === true && done.committed === true && done.pushed === false, JSON.stringify(done))
  equal('and the push failure is named', done.pushError?.code, 'NO_REMOTE', JSON.stringify(done.pushError))
  equal('and the sha reaches the caller', done.sha, 'abc1234')

  const detached = await createGitActions({
    execFile: async (file, args) => {
      if (args[0] === 'rev-parse') return { stdout: 'HEAD\n', stderr: '' }
      return { stdout: '', stderr: '' }
    },
  }).commitChanges({ cwd: '/repo', targetMode: 'current', message: 'x' })
  equal('a detached head cannot commit onto a branch', detached.code, 'DETACHED_HEAD')
}

for (const dir of dirs) {
  try {
    await rm(dir, { recursive: true, force: true })
  } catch {
    /* a leftover temp dir is not worth failing a run over */
  }
}

{
  // A fresh repository has no commit yet. `rev-parse --abbrev-ref HEAD` exits 128
  // there and used to read as a detached HEAD, refusing the very first commit.
  const dir = sandbox('dsse-ga-unborn-')
  sh(dir, 'init', '-q', '-b', 'main')
  await writeFile(join(dir, 'first.txt'), 'one\n', 'utf8')
  const actions = createGitActions()
  const first = await actions.commitChanges({ cwd: dir, targetMode: 'current', message: 'feat: first', includeUnstaged: true, push: false })
  equal('the first commit of a fresh repository lands', first.ok, true)
  equal('and names its branch', first.branch, 'main')
  check('and reports a short sha', /^[0-9a-f]{7}$/u.test(String(first.sha)), String(first.sha))
}

console.log(`${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
