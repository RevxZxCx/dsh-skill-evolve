#!/usr/bin/env node
/**
 * Tests for the Git working-tree overview (`packages/ui-evolve/lib/git-overview.js`).
 *
 * ## What this suite is defending
 *
 * The module spawns processes. That makes almost every failure mode either
 * invisible or expensive:
 *
 * - A wrong `git` argument array is only visible when a real repository
 *   answers — `-c core.quotepath=false` placed after the subcommand is a syntax
 *   error, and a fixture would never notice. So one case uses a real `git`.
 * - A probe that runs on every call looks correct in every screenshot and
 *   spawns five processes per repaint. The process count is asserted instead of
 *   the payload.
 * - A cooldown that never expires, or one that never engages, are both silent:
 *   the first shows a card that never recovers, the second makes a broken
 *   workspace chatter at the disk twice a second. Both directions are asserted
 *   with an injected clock.
 * - A path that is not a repository and a `git` that cannot run are different
 *   answers to the person looking at the card ("nothing to show" versus "here is
 *   why"). They used to be one branch in an earlier design of this feature, so
 *   each gets a case.
 *
 * Everything except the real-git case injects the child factory: the parse
 * shapes are git's, the timing is the test's.
 */

import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  GIT_COOLDOWN_MS,
  GIT_MAX_BUFFER,
  GIT_TIMEOUT_MS,
  GIT_TTL_MS,
  MAX_GIT_COMMITS,
  MAX_GIT_FILES,
  createGitOverview,
  numstatPath,
  parseLog,
  parseNumstat,
  parsePorcelain,
} from '../packages/ui-evolve/lib/git-overview.js'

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

const OID = '1111111111111111111111111111111111111111'

const REV_PARSE = [
  'f:\\work\\demo',
  'f:\\work\\demo\\.git',
  'f:\\work\\demo\\.git',
  'true',
].join('\n')

const STATUS_DIRTY = [
  `# branch.oid ${OID}`,
  '# branch.head master',
  '# branch.upstream origin/master',
  '# branch.ab +2 -1',
  '1 .M N... 100644 100644 100644 aaaa bbbb packages/ui-evolve/lib/client.js',
  '1 M. N... 100644 100644 100644 aaaa bbbb packages/ui-evolve/lib/api.js',
  '? test/new file.mjs',
  '? docs/顶栏.md',
  'u UU N... 100644 100644 100644 100644 aaaa bbbb cccc conflict.txt',
  '2 R. N... 100644 100644 100644 aaaa bbbb R100 new-name.md\told-name.md',
].join('\n')

const CACHED_NUMSTAT = [
  '24\t6\tpackages/ui-evolve/lib/api.js',
  '18\t0\tnew-name.md',
].join('\n')

const UNSTAGED_NUMSTAT = [
  '86\t24\tpackages/ui-evolve/lib/client.js',
  '-\t-\tassets/logo.png',
].join('\n')

const LOG = [
  `e540727\t1765170000\tfeat(ui-evolve): 活动卡整行背景进度条与 FIFO=10`,
  `2972c65\t1765160000\tfix(ui-evolve): 活动卡前台/后台准入对齐宿主 JobListAction`,
].join('\n')

/**
 * A child factory that answers from a table and remembers every call.
 *
 * Returns the same rejection shape Node's `execFile` produces, so the module's
 * error mapping is exercised rather than short-circuited.
 *
 * @param {object} table - answer per command kind.
 * @returns {Function} the factory, with `calls` attached.
 */
function fakeExec(table = {}) {
  const calls = []
  async function exec(file, args, options) {
    calls.push({ file, args, options })
    const kind = kindOf(args)
    const answer = typeof table[kind] === 'function' ? table[kind](args, calls.length) : table[kind]
    if (answer === undefined) throw Object.assign(new Error(`unexpected git ${args.join(' ')}`), { code: 1 })
    if (answer.fail === true) {
      throw Object.assign(new Error(answer.message ?? 'git failed'), {
        code: answer.code ?? 128,
        killed: answer.killed === true,
        signal: answer.signal,
        stdout: answer.stdout ?? '',
        stderr: answer.stderr ?? '',
      })
    }
    return { stdout: answer.stdout ?? '', stderr: '' }
  }
  exec.calls = calls
  return exec
}

function kindOf(args) {
  if (args.includes('rev-parse')) return args.includes('--path-format=absolute') ? 'rev-parse' : 'rev-parse-plain'
  if (args.includes('status')) return 'status'
  if (args.includes('log')) return 'log'
  if (args.includes('diff')) return args.includes('--cached') ? 'diff-cached' : 'diff-staged'
  return 'other'
}

function standardTable(overrides = {}) {
  return {
    'rev-parse': { stdout: REV_PARSE },
    // The same answer for the pre-2.31 spelling. Keeping it here means a mutation
    // that drops `--path-format=absolute` fails on the argument assertion rather
    // than making the fake throw an unexpected command — a thrown fake turns every
    // later assertion in that block into a crash with no tally, which the mutation
    // runner can only report as CRASHED rather than KILLED.
    'rev-parse-plain': { stdout: REV_PARSE },
    status: { stdout: STATUS_DIRTY },
    'diff-cached': { stdout: CACHED_NUMSTAT },
    'diff-staged': { stdout: UNSTAGED_NUMSTAT },
    log: { stdout: LOG },
    ...overrides,
  }
}

function fixedClock(start = 1000) {
  const clock = { now: start }
  return clock
}

// --------------------------------------------------------------- parsing ---

{
  const parsed = parsePorcelain(STATUS_DIRTY)
  equal('branch.oid is read', parsed.oid, OID)
  equal('branch.head is read', parsed.head, 'master')
  equal('branch.upstream is read', parsed.upstream, 'origin/master')
  equal('branch.ab splits into ahead and behind', [parsed.ahead, parsed.behind], [2, 1])
  equal('six change records are kept', parsed.entries.length, 6)
  equal('an unstaged modification keeps its index letter', parsed.entries[0].index, '.')
  equal('an unstaged modification keeps its worktree letter', parsed.entries[0].worktree, 'M')
  equal('a path with spaces is one entry', parsed.entries[2].path, 'test/new file.mjs')
  equal('a non-ASCII path is passed through whole', parsed.entries[3].path, 'docs/顶栏.md')
  equal('an unmerged record is its own kind', parsed.entries[4].kind, 'unmerged')
  equal('a rename keeps the destination name', parsed.entries[5].path, 'new-name.md')
}

{
  // Ignored entries and the header lines a stash or a hook adds are not changes.
  const parsed = parsePorcelain(
    ['# branch.oid (initial)', '# branch.head main', '# message HEAD is unborn', '! build/', '1 A. N... 100644 000000 100644 aaaa 0000 added.md'].join('\n'),
  )
  equal('an ignored entry is not a change', parsed.entries.length, 1)
  equal('an added file keeps its A letter', parsed.entries[0].index, 'A')
  equal('an unborn HEAD is reported verbatim', parsed.oid, '(initial)')
}

{
  const stats = parseNumstat(CACHED_NUMSTAT)
  equal('numstat reads additions', stats.get('packages/ui-evolve/lib/api.js').additions, 24)
  equal('numstat reads deletions', stats.get('packages/ui-evolve/lib/api.js').deletions, 6)
  const unstaged = parseNumstat(UNSTAGED_NUMSTAT)
  equal('a binary row is flagged rather than counted', unstaged.get('assets/logo.png').binary, true)
  equal('a binary row counts zero lines', unstaged.get('assets/logo.png').additions, 0)
}

{
  equal('a plain numstat path is unchanged', numstatPath('docs/42.md'), 'docs/42.md')
  equal('an arrow rename keeps the destination', numstatPath('old.md => new.md'), 'new.md')
  equal('a braced rename keeps the shared directory', numstatPath('lib/{old => new}.js'), 'lib/new.js')
  equal('a rename with a shared prefix keeps the destination', numstatPath('src/{a/b => a/c}/f.js'), 'src/a/c/f.js')
  // Moving a file up a directory leaves an empty destination segment, and the
  // naive replacement turns it into a doubled slash that never matches the
  // porcelain key — that file's line counts then read 0.
  equal('a move up one directory drops the doubled slash', numstatPath('a/{b => }/foo.js'), 'a/foo.js')
  equal('a move to the repository root drops the leading slash', numstatPath('{a/b => }/foo.js'), 'foo.js')
  // `$&` in a destination name is a replacement pattern to `String.replace`; a
  // path is data.
  equal('a destination containing $& is not expanded', numstatPath('d/{one => d$&}/two.js'), 'd/d$&/two.js')
}

{
  const commits = parseLog(LOG)
  equal('log reads the hash', commits[0].sha, 'e540727')
  equal('log reads the epoch seconds', commits[0].timeSec, 1765170000)
  equal('log keeps a subject with colons', commits[0].subject.startsWith('feat(ui-evolve): '), true)
  equal('log output is capped at the newest five', parseLog(Array.from({ length: 9 }, (_, i) => `abc${i}\t1\ts`).join('\n')).length, MAX_GIT_COMMITS)
}

// ------------------------------------------------------------ the payload --

{
  const clock = fixedClock(5000)
  const exec = fakeExec(standardTable())
  const overview = createGitOverview({ execFile: exec, now: () => clock.now })
  const value = await overview.read('f:\\work\\demo')

  check('a repository is reported as one', value.isRepo === true && value.available === true, JSON.stringify(value))
  equal('the repository name is the top level basename', value.repoName, 'demo')
  equal('the branch is the head line', value.branch, 'master')
  equal('the oid is shortened to seven characters', value.oid, OID.slice(0, 7))
  equal('a normal checkout is not a worktree', value.worktree, false)
  equal('nothing in progress reads as clean', value.repoState, 'clean')
  equal('the upstream is reported', value.upstream, 'origin/master')
  equal('ahead and behind come from branch.ab', [value.ahead, value.behind], [2, 1])
  equal('the change count counts unique paths, not records', value.counts.dirty, 6)
  equal('staged counts index-side changes', value.counts.staged, 2)
  equal('unstaged counts worktree-side changes', value.counts.unstaged, 1)
  equal('untracked is its own count', value.counts.untracked, 2)
  equal('conflicted is its own count', value.counts.conflicted, 1)
  equal('additions aggregate both diffs', value.additions, 24 + 18 + 86)
  equal('deletions aggregate both diffs', value.deletions, 6 + 0 + 24)
  equal('totalFiles is the full list length', [value.totalFiles, value.files.length, value.truncated], [6, 6, false])
  equal('the fetch time is the injected clock', value.fetchedAt, 5000)

  const byPath = new Map(value.files.map((file) => [file.path, file]))
  equal('a conflicting file sorts first', value.files[0].path, 'conflict.txt')
  equal('a conflicting file keeps the U letter', value.files[0].status, 'U')
  equal('an untracked file sorts last', value.files.at(-1).status, '?')
  equal('an untracked file carries the question mark', byPath.get('test/new file.mjs').status, '?')
  equal('an untracked file is never marked staged', byPath.get('test/new file.mjs').staged, false)
  equal('a staged modification is marked staged', byPath.get('packages/ui-evolve/lib/api.js').staged, true)
  equal('a worktree-only modification is not staged', byPath.get('packages/ui-evolve/lib/client.js').staged, false)
  equal('a rename keeps its own letter', byPath.get('new-name.md').status, 'R')
  equal('per-file counts come from the matching numstat row', byPath.get('packages/ui-evolve/lib/api.js').additions, 24)
  equal('recent commits are attached', value.commits.length, 2)

  // Ordering is conflicts first, then work, then untracked.
  const buckets = value.files.map((file) => (file.status === 'U' ? 0 : file.status === '?' ? 2 : 1))
  equal('the file list is bucketed conflicts → work → untracked', buckets, buckets.slice().sort((a, b) => a - b))
}

{
  // The command line itself: this is what a fixture cannot catch.
  const exec = fakeExec(standardTable())
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  await overview.read('f:\\work\\demo')
  const revParse = exec.calls.find((call) => kindOf(call.args) === 'rev-parse')
  check('the first command is rev-parse', revParse !== undefined)
  // Optional chaining, not a bare `revParse.args`: a mutation that renames or
  // drops the flag makes this lookup miss, and a throw here would end the suite
  // with no tally line — which the mutation runner can only report as CRASHED,
  // the one outcome that proves nothing.
  equal('rev-parse asks for absolute paths', revParse?.args?.includes('--path-format=absolute'), true)
  check('every command runs git with no shell', exec.calls.every((call) => call.options.shell === false && call.file === 'git'))
  check('every command hides its window', exec.calls.every((call) => call.options.windowsHide === true))
  check('every command forbids optional locks', exec.calls.every((call) => call.options.env.GIT_OPTIONAL_LOCKS === '0'))
  check('every command forbids a credential prompt', exec.calls.every((call) => call.options.env.GIT_TERMINAL_PROMPT === '0'))
  check('every command pins the locale', exec.calls.every((call) => call.options.env.LC_ALL === 'C'))
  check('every command caps its output', exec.calls.every((call) => call.options.maxBuffer === GIT_MAX_BUFFER))
  check('every command has a timeout', exec.calls.every((call) => call.options.timeout === GIT_TIMEOUT_MS))
  check('five commands run for one probe', exec.calls.length === 5, String(exec.calls.length))

  const status = exec.calls.find((call) => kindOf(call.args) === 'status')
  const statusAt = status.args.indexOf('status')
  equal(
    'status disables quotepath before the subcommand',
    status.args.indexOf('core.quotepath=false') >= 0 && status.args.indexOf('core.quotepath=false') < statusAt,
    true,
  )
  // Load-bearing, not tidiness: porcelain paths default to the current
  // directory while `diff --numstat` paths are repository-relative, so without
  // this the per-file counts and the sidebar addresses are wrong for any
  // session whose cwd is a subdirectory.
  equal(
    'status reports paths relative to the repository root',
    status.args.includes('status.relativePaths=false') && status.args.indexOf('status.relativePaths=false') < statusAt,
    true,
  )
  check('status lists all untracked files', status.args.includes('-uall'))
  check('status asks for branch headers', status.args.includes('--branch'))
}

{
  // An older git rejects `--path-format=absolute`; the command is retried
  // without it and the relative answers are resolved against the workspace.
  const exec = fakeExec(standardTable({
    'rev-parse': { fail: true, code: 129, stderr: "fatal: unrecognized argument: --path-format=absolute" },
    'rev-parse-plain': { stdout: ['f:/work/demo', '.git', '.git', 'true'].join('\n') },
  }))
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const value = await overview.read('f:/work/demo')
  check('an old git still yields an overview', value.isRepo === true, JSON.stringify(value))
  equal('a relative git dir is resolved against the workspace', value.repoRoot, 'f:\\work\\demo')
  check('the fallback was actually attempted', exec.calls.some((call) => kindOf(call.args) === 'rev-parse-plain'))
}

{
  const exec = fakeExec(standardTable({
    'rev-parse': { stdout: ['f:\\work\\demo', 'f:\\work\\demo\\.git\\worktrees\\w1', 'f:\\work\\demo\\.git', 'true'].join('\n') },
  }))
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const value = await overview.read('f:\\work\\demo')
  equal('a per-worktree git dir marks the checkout as a worktree', value.worktree, true)
  equal('a worktree is named after the repository, not its own directory', value.repoName, 'demo')
}

{
  // Windows answers one path in either case; that must not look like worktree.
  const exec = fakeExec(standardTable({
    'rev-parse': { stdout: ['F:\\Work\\Demo', 'f:/work/demo/.git', 'F:\\work\\demo\\.git', 'true'].join('\n') },
  }))
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const value = await overview.read('f:/work/demo')
  equal('two spellings of one directory are the same directory', value.worktree, false)
}

{
  // Unborn HEAD: no commits, no upstream, no ahead/behind, and `git log` fails.
  const exec = fakeExec(standardTable({
    status: {
      stdout: [
        '# branch.oid (initial)',
        '# branch.head main',
        '1 A. N... 100644 000000 100644 0000 0000 first.md',
      ].join('\n'),
    },
    'diff-cached': { stdout: '12\t0\tfirst.md' },
    'diff-staged': { stdout: '' },
    log: { fail: true, code: 128, stderr: 'fatal: your current branch \'main\' does not have any commits yet' },
  }))
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const value = await overview.read('f:/work/demo')
  equal('an unborn HEAD is flagged', value.unborn, true)
  equal('an unborn HEAD has no branch name to copy', value.branch, '')
  equal('an unborn HEAD has no oid', value.oid, '')
  equal('an unborn HEAD has no upstream', value.upstream, '')
  equal('an unborn HEAD has no ahead count', value.ahead, 0)
  equal('an unborn HEAD still lists its staged file', value.counts.dirty, 1)
  equal('a failed log is an empty list, not a failure', value.commits, [])
}

{
  const exec = fakeExec(standardTable({
    status: { stdout: ['# branch.oid 2222222222222222222222222222222222222222', '# branch.head (detached)'].join('\n') },
  }))
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const value = await overview.read('f:/work/demo')
  equal('a detached HEAD is flagged', value.detached, true)
  equal('a detached HEAD has no branch name', value.branch, '')
  equal('a detached HEAD keeps its short oid', value.oid, '2222222')
}

{
  // A binary edit has no line counts in git's answer. It must keep its row with
  // the flag, not vanish and not read as `+0 -0`.
  const exec = fakeExec(standardTable({
    status: { stdout: ['# branch.oid 5555555555555555555555555555555555555555', '# branch.head master', '1 .M N... 100644 100644 100644 aaaa bbbb assets/logo.png'].join('\n') },
    'diff-cached': { stdout: '' },
    'diff-staged': { stdout: '-\t-\tassets/logo.png' },
    log: { stdout: '' },
  }))
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const value = await overview.read('f:/work/demo')
  equal('a binary row keeps its file', value.files.length, 1)
  equal('a binary row is flagged', value.files[0].binary, true)
  equal('a binary row counts zero lines', [value.additions, value.deletions], [0, 0])
}

{
  // A file added to the index and then deleted from the worktree (`AD`) carries a
  // letter from each side. Deletion wins: the file a person would click is not on
  // disk, so calling it an addition would offer a preview that cannot open.
  const exec = fakeExec(standardTable({
    status: { stdout: ['# branch.oid 6666666666666666666666666666666666666666', '# branch.head master', '1 AD N... 100644 000000 100644 aaaa 0000 added-then-gone.md'].join('\n') },
    'diff-cached': { stdout: '0\t0\tadded-then-gone.md' },
    'diff-staged': { stdout: '' },
    log: { stdout: '' },
  }))
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const value = await overview.read('f:/work/demo')
  equal('a deletion anywhere wins over the addition', value.files[0].status, 'D')
  equal('and the row is still marked staged', value.files[0].staged, true)
}

{
  // In-progress operations come from marker files under the worktree's git dir.
  const directory = await mkdtemp(join(tmpdir(), 'dsse-git-state-'))
  try {
    const exec = fakeExec(standardTable({
      'rev-parse': { stdout: [directory, join(directory, '.git'), join(directory, '.git'), 'true'].join('\n') },
      status: { stdout: ['# branch.oid 3333333333333333333333333333333333333333', '# branch.head master'].join('\n') },
      'diff-cached': { stdout: '' },
      'diff-staged': { stdout: '' },
      log: { stdout: '' },
    }))
    await mkdir(join(directory, '.git', 'rebase-merge'), { recursive: true })
    // A rebase runs the merge machinery and can leave `MERGE_HEAD` behind. The
    // outer operation is the one the person has to finish, so rebasing must win —
    // git's own `__git_ps1` orders the same way.
    await writeFile(join(directory, '.git', 'MERGE_HEAD'), 'x\n', 'utf8')
    const overview = createGitOverview({ execFile: exec, now: () => 1 })
    const value = await overview.read(directory)
    equal('a rebase marker names the rebase', value.repoState, 'rebasing')
    equal('and it wins over the merge it runs internally', value.repoState === 'rebasing', true)
    await rm(join(directory, '.git', 'rebase-merge'), { recursive: true, force: true })
    await rm(join(directory, '.git', 'MERGE_HEAD'), { force: true })
    await writeFile(join(directory, '.git', 'CHERRY_PICK_HEAD'), 'x\n', 'utf8')
    const picked = await createGitOverview({ execFile: exec, now: () => 1 }).read(directory)
    equal('a cherry-pick marker names the cherry-pick', picked.repoState, 'cherry-picking')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

{
  // 45 changed files: the list stops at the cap, the total does not.
  const lines = ['# branch.oid 4444444444444444444444444444444444444444', '# branch.head master']
  for (let i = 0; i < 45; i += 1) lines.push(`? f${String(i).padStart(2, '0')}.md`)
  const exec = fakeExec(standardTable({
    status: { stdout: lines.join('\n') },
    'diff-cached': { stdout: '' },
    'diff-staged': { stdout: '' },
    log: { stdout: '' },
  }))
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const value = await overview.read('f:/work/demo')
  equal('the file list is capped', value.files.length, MAX_GIT_FILES)
  equal('the total still reports every file', value.totalFiles, 45)
  equal('a capped list is marked truncated', value.truncated, true)
}

{
  const exec = fakeExec(standardTable())
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  await overview.read('')
  equal('a session without a directory asks git nothing', exec.calls.length, 0)
  const value = await overview.read('')
  equal('a session without a directory says so', value.available, false)
}

// ----------------------------------------------------- caching and storms --

{
  const clock = fixedClock(1000)
  const exec = fakeExec(standardTable())
  const overview = createGitOverview({ execFile: exec, now: () => clock.now })
  await overview.read('f:/work/demo')
  await overview.read('f:/work/demo')
  equal('two reads inside the TTL share one probe', exec.calls.length, 5)
  clock.now += GIT_TTL_MS
  await overview.read('f:/work/demo')
  equal('a read after the TTL probes again', exec.calls.length, 10)
  clock.now += 1
  await overview.read('f:/work/demo', { force: true })
  equal('a forced read probes regardless of the TTL', exec.calls.length, 15)
}

{
  // Two spellings of one workspace must not double the process cost.
  const exec = fakeExec(standardTable())
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  await overview.read('F:\\Work\\Demo')
  await overview.read('f:/work/demo')
  equal('case and separator variants share one cache entry', exec.calls.length, 5)
}

{
  const clock = fixedClock(1000)
  let release
  const gate = new Promise((settle) => { release = settle })
  const inner = fakeExec(standardTable())
  const exec = async (file, args, options) => {
    if (kindOf(args) === 'status') await gate
    return inner(file, args, options)
  }
  const overview = createGitOverview({ execFile: exec, now: () => clock.now })
  const first = overview.read('f:/work/demo')
  const second = overview.read('f:/work/demo')
  release()
  const [a, b] = await Promise.all([first, second])
  equal('concurrent reads join one probe', inner.calls.filter((call) => kindOf(call.args) === 'status').length, 1)
  check('both callers get the same answer', a === b)
}

{
  const clock = fixedClock(1000)
  const exec = fakeExec(standardTable({ status: { fail: true, code: 128, stderr: 'fatal: unable to read index' } }))
  const overview = createGitOverview({ execFile: exec, now: () => clock.now })
  const first = await overview.read('f:/work/demo')
  equal('a failing status answers unavailable', first.available, false)
  check('the failure reason reaches the caller', String(first.reason).includes('unable to read index'), first.reason)
  const spawned = exec.calls.length

  clock.now += GIT_COOLDOWN_MS - 1
  const second = await overview.read('f:/work/demo')
  equal('a read inside the cooldown answers the same way', second.available, false)
  equal('a read inside the cooldown spawns nothing', exec.calls.length, spawned)

  clock.now += 1
  await overview.read('f:/work/demo')
  check('a read after the cooldown probes again', exec.calls.length > spawned)
}

{
  const exec = fakeExec(standardTable({ 'rev-parse': { fail: true, killed: true, signal: 'SIGTERM', stderr: '' } }))
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const value = await overview.read('f:/work/demo')
  equal('a timed-out probe answers unavailable', value.available, false)
  check('a timeout is named as one', String(value.reason).includes('in time'), value.reason)
  equal('a timed-out probe is not retried', exec.calls.length, 1)
}

{
  // `code: 'ENOENT'` has two causes -- no git on PATH, or a cwd that no longer
  // exists. The module now probes the directory on this branch, so the "git is
  // missing" case needs a directory that really is there.
  const directory = await mkdtemp(join(tmpdir(), 'dsse-git-nogit-'))
  try {
    const exec = fakeExec(standardTable({ 'rev-parse': { fail: true, code: 'ENOENT', message: 'spawn git ENOENT' } }))
    // `code: 'ENOENT'` is a string; the module looks for exactly that.
    const overview = createGitOverview({ execFile: exec, now: () => 1 })
    const value = await overview.read(directory)
    equal('a missing git answers unavailable', value.available, false)
    check('a missing git is named as one', String(value.reason).includes('not installed'), value.reason)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

{
  // A deleted workspace is not a machine without git. Saying "git is not
  // installed" sends the person to fix the wrong thing and hides the real
  // answer the card can act on.
  const exec = fakeExec(standardTable({ 'rev-parse': { fail: true, code: 'ENOENT', message: 'spawn git ENOENT' } }))
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const missing = join(tmpdir(), `dsse-git-gone-${process.pid}-${Date.now()}`)
  const value = await overview.read(missing)
  equal('a missing cwd answers unavailable', value.available, false)
  check('and is named as cwd-missing', String(value.reason).includes('cwd-missing'), value.reason)
  check('without claiming git is not installed', String(value.reason).includes('not installed') === false, value.reason)
  equal('and echoes the directory it was asked about', value.cwd, missing)
}

{
  const exec = fakeExec({
    'rev-parse': { fail: true, code: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' },
  })
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const value = await overview.read('f:/work/plain')
  equal('a plain directory is available but not a repository', [value.available, value.isRepo], [true, false])
  equal('a plain directory answers with one command', exec.calls.length, 1)
  equal('a plain directory echoes the cwd it was asked about', value.cwd, 'f:\\work\\plain')
}

{
  const exec = fakeExec(standardTable())
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  await overview.read('f:/work/demo')
  overview.invalidate('f:/work/demo')
  await overview.read('f:/work/demo')
  equal('invalidate drops the cached answer', exec.calls.length, 10)
}

{
  const clock = fixedClock(1000)
  const exec = fakeExec(standardTable())
  const overview = createGitOverview({ execFile: exec, now: () => clock.now })
  await overview.read('f:/work/demo')
  overview.dispose()
  await overview.read('f:/work/demo')
  equal('dispose stops caching late answers', exec.calls.length, 10)
}

// ------------------------------------------------------------- real git ----

{
  // The one case a fixture cannot make: the real command line. `-c` after the
  // subcommand is a syntax error, and `--path-format=absolute` has to be
  // accepted by the git in this machine's PATH.
  const directory = await mkdtemp(join(tmpdir(), 'dsse-git-real-'))
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    git('init', '-q')
    git('config', 'user.email', 'test@example.invalid')
    git('config', 'user.name', 'Test')
    await writeFile(join(directory, 'a.txt'), 'one\n', 'utf8')
    await writeFile(join(directory, '中文 名.txt'), 'one\n', 'utf8')
    git('add', '.')
    git('commit', '-q', '-m', 'first commit')
    await writeFile(join(directory, 'a.txt'), 'one\ntwo\n', 'utf8')
    await writeFile(join(directory, '中文 名.txt'), 'one\ntwo\n', 'utf8')
    await writeFile(join(directory, 'added.md'), 'x\n', 'utf8')

    const overview = createGitOverview()
    const value = await overview.read(directory)
    equal('a real repository is detected', value.isRepo, true)
    equal('a real repository is not an unborn HEAD', value.unborn, false)
    check('a real repository reports a branch', typeof value.branch === 'string' && value.branch.length > 0, value.branch)
    equal('a real repository counts two tracked edits and one untracked file', value.counts.dirty, 3)
    equal('a real repository counts the tracked edits as unstaged', value.counts.unstaged, 2)
    equal('a real repository counts the new file as untracked', value.counts.untracked, 1)
    check('a real repository reports additions from the worktree diff', value.additions >= 2, String(value.additions))
    equal(
      'a real repository lists a non-ASCII path unescaped',
      value.files.some((file) => file.path === '中文 名.txt'),
      true,
    )
    equal('a real repository reports the last commit', value.commits.length, 1)
    equal('a real repository reports the commit subject', value.commits[0].subject, 'first commit')
    check('a real repository reports the short hash', /^[0-9a-f]{7}$/u.test(value.commits[0].sha), value.commits[0].sha)
    equal('a real repository reports a clean repo state', value.repoState, 'clean')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

{
  // The session's cwd is often a subdirectory of the repository, and git's two
  // path sources disagree there: `status` defaults to current-directory-relative
  // paths while `diff --numstat` is repository-relative. Measured before the
  // `status.relativePaths=false` argument: `f.txt` against `sub/f.txt`, so every
  // per-file count read 0 and the sidebar address named `repoRoot/f.txt`.
  const directory = await mkdtemp(join(tmpdir(), 'dsse-git-sub-'))
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    await mkdir(join(directory, 'sub'), { recursive: true })
    git('init', '-q')
    git('config', 'user.email', 'test@example.invalid')
    git('config', 'user.name', 'Test')
    await writeFile(join(directory, 'sub', 'f.txt'), 'one\n', 'utf8')
    git('add', '.')
    git('commit', '-q', '-m', 'first')
    await writeFile(join(directory, 'sub', 'f.txt'), 'one\ntwo\n', 'utf8')

    const value = await createGitOverview().read(join(directory, 'sub'))
    equal('a subdirectory still reports repository-relative paths', value.files.map((file) => file.path), ['sub/f.txt'])
    check('and its line counts are not lost', value.files[0].additions >= 1, String(value.files[0].additions))
    check('and the totals agree with the row', value.additions >= 1, String(value.additions))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

{
  // A rename that moves a file up one directory. git writes the destination as
  // `a/{b => }/foo.js`; parsed naively that is `a//foo.js`, which matches no
  // porcelain row, so this file's own `+add/-del` silently reads 0 while its
  // neighbours are right.
  const directory = await mkdtemp(join(tmpdir(), 'dsse-git-move-'))
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    await mkdir(join(directory, 'a', 'b'), { recursive: true })
    git('init', '-q')
    git('config', 'user.email', 'test@example.invalid')
    git('config', 'user.name', 'Test')
    await writeFile(join(directory, 'a', 'b', 'foo.js'), 'one\n', 'utf8')
    git('add', '.')
    git('commit', '-q', '-m', 'first')
    git('mv', 'a/b/foo.js', 'a/foo.js')
    await writeFile(join(directory, 'a', 'foo.js'), 'one\ntwo\nthree\n', 'utf8')
    git('add', 'a/foo.js')

    const value = await createGitOverview().read(directory)
    const row = (value.files ?? []).find((file) => file.path === 'a/foo.js')
    equal('a move up a directory keeps the destination path', row?.path, 'a/foo.js')
    check('and its line counts survive the rename', row !== undefined && row.additions >= 2, JSON.stringify(row))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

{
  // A bare repository has no working tree to name, and `--show-toplevel` refuses
  // with "must be run in a work tree". That is an answer about the directory,
  // not a broken git: reporting `available:false` would put the card into the
  // failure cooldown and leave it permanently empty.
  const directory = await mkdtemp(join(tmpdir(), 'dsse-git-bare-'))
  try {
    execFileSync('git', ['init', '-q', '--bare', directory], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const value = await createGitOverview().read(directory)
    equal('a bare repository is available', value.available, true)
    equal('but has no working tree to summarise', value.isRepo, false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

{
  // A host started from a git hook carries GIT_DIR/GIT_INDEX_FILE, and each of
  // them wins over the cwd passed here: every probe would describe another
  // repository than the one the session is editing.
  const exec = fakeExec(standardTable())
  const overview = createGitOverview({ execFile: exec, now: () => 1 })
  const saved = { ...process.env }
  process.env.GIT_DIR = 'C:\\elsewhere\\.git'
  process.env.GIT_WORK_TREE = 'C:\\elsewhere'
  process.env.GIT_INDEX_FILE = 'C:\\elsewhere\\index'
  try {
    await overview.read('f:/work/demo')
  } finally {
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  }
  check('an inherited GIT_DIR never reaches the child', exec.calls.every((call) => call.options.env.GIT_DIR === undefined), JSON.stringify(exec.calls.map((call) => call.options.env.GIT_DIR)))
  check(
    'and neither does an inherited index or work tree',
    exec.calls.every((call) => call.options.env.GIT_INDEX_FILE === undefined && call.options.env.GIT_WORK_TREE === undefined),
  )
}

{
  // A repository with thousands of untracked files can exceed the 512 KB cap.
  // The forty-row cap exists so the card shows the first forty rather than
  // nothing, so the bytes Node collected before killing the child are parsed —
  // whole lines only, because half a path would name a file that does not exist.
  const partial = [
    '# branch.oid 7777777777777777777777777777777777777777',
    '# branch.head master',
    '? first.md',
    '? second.md',
    '? third.md',
    '? half',
  ].join('\n')
  const exec = fakeExec(standardTable({
    status: { fail: true, code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout: partial },
    'diff-cached': { stdout: '' },
    'diff-staged': { stdout: '' },
    log: { stdout: '' },
  }))
  const value = await createGitOverview({ execFile: exec, now: () => 1 }).read('f:/work/demo')
  equal('a capped status still answers an overview', value.available, true)
  // `?? []`, not `value.files.map`: a mutation that drops the capped answer makes
  // this read return `available:false` with no list, and a throw here would end
  // the suite with no tally — which the mutation runner can only report as
  // CRASHED, the one outcome that proves nothing.
  equal('and keeps the whole rows it read', (value.files ?? []).map((file) => file.path), ['first.md', 'second.md', 'third.md'])
  equal('and drops the half row', (value.files ?? []).some((file) => file.path === 'half'), false)
  equal('and marks the answer truncated', value.truncated, true)
}

console.log(`${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
