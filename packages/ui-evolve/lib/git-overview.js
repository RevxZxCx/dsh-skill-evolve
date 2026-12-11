/**
 * A read-only overview of the Git working tree a conversation is running in.
 *
 * ## Why this is a module of its own
 *
 * The panel already knows two things about a workspace: which files a turn
 * delivered (the output card) and which skills it loaded. It knows nothing about
 * the repository those files live in, so a person editing beside the conversation
 * has to open a terminal to answer three questions that change by the minute:
 * which branch and worktree am I on, how dirty is the tree, and what did I just
 * commit.
 *
 * That is exactly the gap `docs/24` (D-241) closed the *other* way: the old
 * `git-changes.js` collected every source change per turn and mixed it into the
 * delivery card, which polluted a list about handed-over documents and paid a
 * process per event for a card nobody had asked about. This module is the
 * inverse bargain. It collects **only when asked**, it never touches a session
 * document, `/panel`, the SSE frames or a revision counter, and it never writes
 * to the repository: every command below is a read, every one runs with
 * `GIT_OPTIONAL_LOCKS=0` so it cannot take `.git/index.lock` away from the agent
 * that is working in the same directory.
 *
 * ## The four things it must not do
 *
 * 1. **Run on a schedule nobody asked for.** There is no timer here. The route
 *    that calls `read()` is only mounted while the Git top card is on screen,
 *    and the client unmounts that card the moment the person switches away, so
 *    "not looking" means zero processes rather than a cheaper poll.
 *
 * 2. **Stack up processes.** Two clicks, a repaint and a refresh all land inside
 *    the same second; without a shared in-flight promise each would spawn five
 *    `git` processes of its own. The second caller joins the first answer.
 *
 * 3. **Retry a broken git forever.** A workspace on a disconnected network drive
 *    makes every command wait out the timeout. Fifteen seconds of cooldown after
 *    a failure is the difference between "the card shows why" and "the disk
 *    chatters".
 *
 * 4. **Trust the shell.** Every argument is an array element and `shell: false`
 *    is explicit; the working directory is the one the host resolved for the
 *    session, never a path from a request body.
 *
 * ## What it deliberately does not collect
 *
 * No diff hunks, no per-file staging state beyond the porcelain XY letters, no
 * remote comparison (`git fetch` would write), no PR or CI state (the host's own
 * forge plugin owns that), and no scan of sibling repositories or submodules.
 *
 * @module @revxz/dsh-ui-evolve/lib/git-overview
 */

import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/** How long one `git` process may take before it is killed. */
export const GIT_TIMEOUT_MS = 2500

/** The most a single command may print. A larger answer is reported as truncated. */
export const GIT_MAX_BUFFER = 512 * 1024

/** A fresh answer is reused for this long, so a refresh and a repaint share one probe. */
export const GIT_TTL_MS = 2000

/** After a failed probe, no new process is spawned for this long. */
export const GIT_COOLDOWN_MS = 15000

/** The list stops here; `totalFiles` still reports how many there really are. */
export const MAX_GIT_FILES = 40

/** The expanded card shows this many recent commits. */
export const MAX_GIT_COMMITS = 5

/**
 * The environment every git child gets.
 *
 * `GIT_OPTIONAL_LOCKS=0` is the important one: `git status` otherwise refreshes
 * and rewrites the index, and the agent working in the same directory may be
 * holding the lock. `GIT_TERMINAL_PROMPT=0` stops a credential prompt from
 * parking a process with no terminal, and `LC_ALL=C` keeps the porcelain and
 * numstat formats in the byte forms parsed below instead of a localised variant.
 *
 * The inherited environment is then filtered. A host started from a git hook (or
 * from any wrapper that exports these) carries `GIT_DIR`, `GIT_WORK_TREE` or
 * `GIT_INDEX_FILE`, and each of them wins over the working directory this module
 * passes: every probe would then describe a different repository than the one
 * the session is editing, or read a different index, and the card would be
 * confidently wrong. Discovery ceilings are dropped for the same reason -- the
 * workspace is the only directory this module is allowed to describe.
 *
 * @returns {Record<string, string>} the environment.
 */
function gitEnv() {
  const env = {
    ...process.env,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  }
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_CEILING_DIRECTORIES']) {
    delete env[name]
  }
  return env
}

/**
 * Promise-shaped `execFile`.
 *
 * Resolves for a successful exit and rejects with the error Node produced for a
 * non-zero exit, a kill or a buffer overflow. Keeping the rejection shape means
 * an injected child factory only has to answer like Node does, rather than
 * imitate a second contract invented here.
 *
 * @param {string} file - the executable.
 * @param {string[]} args - the arguments.
 * @param {object} options - execFile options.
 * @returns {Promise<{ stdout: string, stderr: string }>} the output.
 */
function execFileAsync(file, args, options) {
  return new Promise((settle, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error !== null && error !== undefined) {
        // Attach the output Node collected before the failure: a timeout or an
        // overflow still has a partial answer, and the caller decides what a
        // partial answer is worth.
        error.stdout = String(stdout ?? '')
        error.stderr = String(stderr ?? '')
        reject(error)
        return
      }
      settle({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

/**
 * Run one git command.
 *
 * Every failure is flattened to a value, because "git exited 128 because this is
 * not a repository" is an answer while a thrown exception would be an accident.
 *
 * @param {Function} exec - the child factory.
 * @param {string} cwd - the directory to run in.
 * @param {string[]} args - arguments after `git`.
 * @param {object} limits - `{ timeoutMs, maxBuffer }`.
 * @returns {Promise<{ ok: boolean, stdout: string, stderr: string, code: number | null, missing: boolean, timeout: boolean, overflow: boolean }>} the outcome.
 */
async function runGit(exec, cwd, args, limits) {
  try {
    const answer = await exec('git', args, {
      cwd,
      env: gitEnv(),
      timeout: limits.timeoutMs,
      maxBuffer: limits.maxBuffer,
      // Explicit rather than implied: a shell would turn a file name with a
      // space into two arguments, and a file name is data here.
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
    })
    return { ok: true, stdout: answer?.stdout ?? '', stderr: '', code: 0, missing: false, timeout: false, overflow: false }
  } catch (error) {
    const code = typeof error?.code === 'number' ? error.code : null
    const overflow = error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || error?.code === 'ENOBUFS'
    const missing = error?.code === 'ENOENT'
    // Node reports a killed child as `killed: true` with a signal; it says
    // nothing about which limit fired, so the timeout is the only one that
    // produces it here (maxBuffer has its own code above).
    const timeout = error?.killed === true || error?.signal === 'SIGTERM' || error?.code === 'ETIMEDOUT'
    return {
      ok: false,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? ''),
      code,
      missing,
      timeout,
      overflow,
    }
  }
}

/**
 * Whether git refused because there is no working tree to name.
 *
 * `--show-toplevel` answers `fatal: this operation must be run in a work tree`
 * in a bare repository and inside a `.git` directory. Both are directories a
 * session can legitimately have as its cwd, and both mean "this directory has
 * nothing to summarise" rather than "git is broken".
 *
 * @param {string} stderr - the command's error output.
 * @returns {boolean} whether this is the no-worktree refusal.
 */
function requiresWorkTree(stderr) {
  return /must be run in a work tree/iu.test(String(stderr ?? ''))
}

/**
 * The complete lines at the front of a capped answer.
 *
 * A child killed by `maxBuffer` leaves a byte prefix, which usually ends in the
 * middle of a path. Keeping only whole lines keeps the rows that were really
 * read, and drops the one row that would have named a file that does not exist.
 *
 * @param {string} text - the partial stdout.
 * @returns {string} whole lines only.
 */
function completeLines(text) {
  const value = String(text ?? '')
  const cut = value.lastIndexOf('\n')
  return cut < 0 ? '' : value.slice(0, cut + 1)
}

/**
 * Split porcelain-v2's XY pair into the letter the card shows.
 *
 * The letters are chosen for a reader, not for git: `U` means "you have to
 * resolve this", `?` means "git has never seen this file", and a deletion
 * anywhere wins over an addition. That last rule is what makes `AD` (added to
 * the index, then deleted from the worktree) read as a deletion — the file the
 * person wanted is not on disk, so offering to preview it would fail.
 *
 * @param {{ index: string, worktree: string, kind: string }} entry - one porcelain entry.
 * @returns {string} one of `M A D R U ?`.
 */
function letterOf(entry) {
  if (entry.kind === 'unmerged') return 'U'
  if (entry.kind === 'untracked') return '?'
  if (entry.index === 'D' || entry.worktree === 'D') return 'D'
  if (entry.index === 'A') return 'A'
  if (entry.index === 'R' || entry.index === 'C') return 'R'
  return 'M'
}

/**
 * Parse `git status --porcelain=v2 --branch`.
 *
 * Only the four record types the card can use are read. Ignored entries (`!`)
 * are skipped: with `-uall` they are not printed anyway, and a list of build
 * output is not a list of work in progress.
 *
 * @param {string} text - the command's stdout.
 * @returns {{ head: string, oid: string, upstream: string, ahead: number, behind: number, entries: Array<{ path: string, index: string, worktree: string, kind: string }> }} the parsed status.
 */
export function parsePorcelain(text) {
  const answer = { head: '', oid: '', upstream: '', ahead: 0, behind: 0, entries: [] }
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    if (raw.length === 0) continue
    if (raw.startsWith('# branch.oid ')) {
      answer.oid = raw.slice('# branch.oid '.length).trim()
      continue
    }
    if (raw.startsWith('# branch.head ')) {
      answer.head = raw.slice('# branch.head '.length).trim()
      continue
    }
    if (raw.startsWith('# branch.upstream ')) {
      answer.upstream = raw.slice('# branch.upstream '.length).trim()
      continue
    }
    if (raw.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/u.exec(raw.trim())
      if (match !== null) {
        answer.ahead = Number(match[1])
        answer.behind = Number(match[2])
      }
      continue
    }
    // Every other `#` line describes something the card does not draw (stash
    // count, a message from a hook).
    if (raw.startsWith('# ')) continue
    const kind = raw[0]
    if (kind === '1' || kind === '2') {
      // `1 XY sub mH mI mW hH hI path`
      // `2 XY sub mH mI mW hH hI Xscore path<TAB>origPath`
      const fields = raw.split(' ')
      const xy = fields[1] ?? '..'
      if (kind === '1') {
        answer.entries.push({
          path: fields.slice(8).join(' '),
          index: xy[0] ?? '.',
          worktree: xy[1] ?? '.',
          kind: 'ordinary',
        })
      } else {
        // The separator is a TAB and the original path may itself contain
        // spaces, so the tab is the only safe split.
        const tab = raw.indexOf('\t')
        const head = tab < 0 ? raw : raw.slice(0, tab)
        answer.entries.push({
          path: head.split(' ').slice(9).join(' '),
          index: xy[0] ?? '.',
          worktree: xy[1] ?? '.',
          kind: 'renamed',
        })
      }
      continue
    }
    if (kind === 'u') {
      // `u XY sub m1 m2 m3 mW h1 h2 h3 path`
      const fields = raw.split(' ')
      const xy = fields[1] ?? 'UU'
      answer.entries.push({
        path: fields.slice(10).join(' '),
        index: xy[0] ?? 'U',
        worktree: xy[1] ?? 'U',
        kind: 'unmerged',
      })
      continue
    }
    if (kind === '?') {
      answer.entries.push({ path: raw.slice(2), index: '?', worktree: '?', kind: 'untracked' })
    }
  }
  return answer
}

/**
 * The path a numstat row names, in the spelling the porcelain uses.
 *
 * Rename detection is on by default in modern git, so a renamed file appears as
 * `old => new` or, when the two names share a suffix, as `dir/{old => new}.js`.
 * The new name is what exists on disk and what the porcelain entry names, so the
 * two are keyed together by it.
 *
 * @param {string} raw - the third column of a numstat row.
 * @returns {string} the destination path.
 */
export function numstatPath(raw) {
  const text = String(raw ?? '')
  const braced = /\{(?:[^{}]*) => ([^{}]*)\}/u.exec(text)
  if (braced !== null) {
    // A function replacement, not a string: `$&`, `$$` and `$'` in a destination
    // name are replacement patterns to `String.replace`, and a path is data.
    //
    // The replacement also leaves a doubled or leading slash when the move goes
    // up a directory — `a/{b => }/foo.js` becomes `a//foo.js`, and a move to the
    // root becomes `/foo.js`. Either one misses the porcelain key, so that file's
    // line counts read 0 while its neighbours are right.
    return text
      .replace(braced[0], () => braced[1])
      .replace(/\/{2,}/gu, '/')
      .replace(/^\//u, '')
  }
  if (text.includes(' => ')) {
    const parts = text.split(' => ')
    return parts[parts.length - 1]
  }
  return text
}

/**
 * Parse `git diff --numstat`.
 *
 * A binary file's counts are `-` rather than a number. Reporting them as zero
 * is honest — git does not know either — and the flag lets the card avoid the
 * `+0 -0` that would look like an edit that changed nothing.
 *
 * @param {string} text - the command's stdout.
 * @returns {Map<string, { additions: number, deletions: number, binary: boolean }>} counts by path.
 */
export function parseNumstat(text) {
  const answer = new Map()
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    if (raw.length === 0) continue
    const first = raw.indexOf('\t')
    if (first < 0) continue
    const second = raw.indexOf('\t', first + 1)
    if (second < 0) continue
    const added = raw.slice(0, first)
    const removed = raw.slice(first + 1, second)
    const path = numstatPath(raw.slice(second + 1))
    const binary = added === '-' || removed === '-'
    const prior = answer.get(path)
    answer.set(path, {
      additions: (prior?.additions ?? 0) + (binary ? 0 : Number(added) || 0),
      deletions: (prior?.deletions ?? 0) + (binary ? 0 : Number(removed) || 0),
      binary: binary === true || prior?.binary === true,
    })
  }
  return answer
}

/**
 * Parse `git log --format=%h%x09%ct%x09%s`.
 *
 * @param {string} text - the command's stdout.
 * @returns {Array<{ sha: string, timeSec: number, subject: string }>} newest first.
 */
export function parseLog(text) {
  const answer = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    if (raw.length === 0) continue
    const first = raw.indexOf('\t')
    const second = raw.indexOf('\t', first + 1)
    if (first < 0 || second < 0) continue
    const sha = raw.slice(0, first)
    const timeSec = Number(raw.slice(first + 1, second))
    if (sha.length === 0 || Number.isFinite(timeSec) === false) continue
    answer.push({ sha, timeSec, subject: raw.slice(second + 1) })
    if (answer.length >= MAX_GIT_COMMITS) break
  }
  return answer
}

/**
 * Resolve `--path-format=absolute`'s replacements on an older git.
 *
 * @param {string} cwd - the directory the command ran in.
 * @param {string} value - one line of `rev-parse` output.
 * @returns {string} an absolute path.
 */
function absoluteOf(cwd, value) {
  const text = String(value ?? '').trim()
  if (text.length === 0) return ''
  return isAbsolute(text) === true ? resolve(text) : resolve(cwd, text)
}

/**
 * Whether two paths name the same directory.
 *
 * Windows compares case-insensitively, and git may answer `F:/work` where the
 * host said `f:\work`. Comparing the raw strings would call a normal checkout a
 * linked worktree, which is the one badge this comparison exists to set.
 *
 * @param {string} a - one absolute path.
 * @param {string} b - another.
 * @returns {boolean} whether they are the same.
 */
function samePath(a, b) {
  if (a.length === 0 || b.length === 0) return false
  const left = process.platform === 'win32' ? a.toLowerCase() : a
  const right = process.platform === 'win32' ? b.toLowerCase() : b
  return left.replace(/[\\/]+$/u, '') === right.replace(/[\\/]+$/u, '')
}

/**
 * Whether one of git's in-progress markers exists.
 *
 * The markers are files or directories directly under the worktree's own git
 * directory, so this costs one `access` per state and needs no process.
 *
 * @param {string} gitDir - the absolute git directory.
 * @param {string} name - the marker.
 * @returns {Promise<boolean>} whether it exists.
 */
async function markerExists(gitDir, name) {
  try {
    await access(join(gitDir, name))
    return true
  } catch {
    return false
  }
}

/**
 * Which multi-step operation the repository is in the middle of.
 *
 * Ordered: a rebase runs a merge internally and a cherry-pick runs inside a
 * rebase, so the outer operation is the one worth naming. `clean` is the answer
 * when no marker exists, and it is a real answer rather than a failure.
 *
 * @param {string} gitDir - the absolute git directory.
 * @returns {Promise<string>} one of the six states.
 */
async function repoStateOf(gitDir) {
  if (gitDir.length === 0) return 'clean'
  // Rebase first, then merge. A rebase runs the merge machinery, so a stopped
  // rebase can leave `MERGE_HEAD` behind; checking it first would report the
  // inner operation and hide the one the person has to finish. Git's own
  // `__git_ps1` orders the same way.
  if (
    (await markerExists(gitDir, 'rebase-merge')) ||
    (await markerExists(gitDir, 'rebase-apply')) ||
    (await markerExists(gitDir, 'REBASE_HEAD'))
  ) {
    return 'rebasing'
  }
  if (await markerExists(gitDir, 'MERGE_HEAD')) return 'merging'
  if (await markerExists(gitDir, 'CHERRY_PICK_HEAD')) return 'cherry-picking'
  if (await markerExists(gitDir, 'REVERT_HEAD')) return 'reverting'
  if (await markerExists(gitDir, 'BISECT_LOG')) return 'bisecting'
  return 'clean'
}

/**
 * The order the file list is drawn in: conflicts, then work, then unknowns.
 *
 * @param {{ status: string }} file - one row.
 * @returns {number} the sort bucket.
 */
function bucketOf(file) {
  if (file.status === 'U') return 0
  if (file.status === '?') return 2
  return 1
}

/**
 * The Git overview of one workspace, with a short cache.
 */
export class GitOverview {
  /**
   * @param {object} [options] - construction options.
   * @param {Function} [options.execFile] - child factory, for tests.
   * @param {() => number} [options.now] - clock, for tests.
   * @param {(message: string, detail?: unknown) => void} [options.log] - diagnostics.
   * @param {number} [options.timeoutMs] - per-command budget.
   * @param {number} [options.maxBuffer] - per-command output cap.
   * @param {number} [options.ttlMs] - how long a fresh answer is reused.
   * @param {number} [options.cooldownMs] - how long a failure silences probing.
   * @param {number} [options.maxFiles] - how many files the list may hold.
   */
  constructor(options = {}) {
    this.exec = typeof options.execFile === 'function' ? options.execFile : execFileAsync
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.log = typeof options.log === 'function' ? options.log : () => {}
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : GIT_TIMEOUT_MS
    this.maxBuffer = Number.isFinite(options.maxBuffer) && options.maxBuffer > 0 ? options.maxBuffer : GIT_MAX_BUFFER
    this.ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs >= 0 ? options.ttlMs : GIT_TTL_MS
    this.cooldownMs = Number.isFinite(options.cooldownMs) && options.cooldownMs >= 0 ? options.cooldownMs : GIT_COOLDOWN_MS
    this.maxFiles = Number.isFinite(options.maxFiles) && options.maxFiles > 0 ? options.maxFiles : MAX_GIT_FILES

    /** @type {Map<string, { at: number, value: object }>} answers by canonical cwd. */
    this.cache = new Map()
    /** @type {Map<string, Promise<object>>} the probe already running per cwd. */
    this.inFlight = new Map()
    /** @type {Map<string, { until: number, reason: string }>} failure windows per cwd. */
    this.cooldown = new Map()
    /** Whether `dispose` has run; a late probe still resolves but is not cached. */
    this.disposed = false
  }

  /**
   * The key an answer is cached under.
   *
   * The resolved path is used rather than the raw one so `F:\work`, `f:/work`
   * and a trailing separator share a probe. It is not `realpath`: that is a
   * syscall on every request, and two spellings of one directory costing two
   * probes costs nothing a person can see.
   *
   * @param {string} cwd - the directory.
   * @returns {string} the key.
   */
  keyOf(cwd) {
    const resolved = resolve(String(cwd ?? ''))
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }

  /**
   * Read the overview.
   *
   * @param {string} cwd - the session's working directory.
   * @param {object} [options] - read options.
   * @param {boolean} [options.force] - ignore a cached answer (a manual refresh).
   * @returns {Promise<object>} the overview.
   */
  async read(cwd, options = {}) {
    const directory = typeof cwd === 'string' && cwd.length > 0 ? resolve(cwd) : ''
    if (directory.length === 0) {
      return { available: false, reason: 'this session has no working directory', cwd: '' }
    }
    const key = this.keyOf(directory)
    const now = this.now()
    const cooling = this.cooldown.get(key)
    if (cooling !== undefined) {
      if (now < cooling.until) {
        // No process, no disk: this is the whole point of the window. The
        // answer says why, so the card can stop pretending it is loading.
        return { available: false, reason: cooling.reason, cwd: directory }
      }
      this.cooldown.delete(key)
    }
    if (options.force !== true) {
      const cached = this.cache.get(key)
      if (cached !== undefined && now - cached.at < this.ttlMs) return cached.value
    } else {
      this.cache.delete(key)
    }
    const running = this.inFlight.get(key)
    if (running !== undefined) return running
    const probing = this.probe(directory)
      .then((value) => {
        if (this.disposed === false) this.cache.set(key, { at: this.now(), value })
        return value
      })
      .catch((error) => {
        const reason = `git could not be read: ${error?.message ?? error}`
        this.log('git overview:', reason)
        this.cooldown.set(key, { until: this.now() + this.cooldownMs, reason })
        return { available: false, reason, cwd: directory }
      })
      .finally(() => {
        if (this.inFlight.get(key) === probing) this.inFlight.delete(key)
      })
    this.inFlight.set(key, probing)
    return probing
  }

  /**
   * Probe one directory with five read-only commands.
   *
   * The first one decides everything else. `rev-parse` answers "is this a
   * repository at all", and its exit code separates the two failure shapes the
   * card must not confuse: a directory that is not a repository is a fact, while
   * a git that cannot run is a problem with a reason to show.
   *
   * @param {string} directory - an absolute path.
   * @returns {Promise<object>} the overview.
   */
  async probe(directory) {
    const limits = { timeoutMs: this.timeoutMs, maxBuffer: this.maxBuffer }
    const head = await runGit(
      this.exec,
      directory,
      ['rev-parse', '--show-toplevel', '--path-format=absolute', '--git-dir', '--git-common-dir', '--is-inside-work-tree'],
      limits,
    )
    let parsed = null
    if (head.ok === true) {
      parsed = this.parseRevParse(directory, head.stdout)
    } else if (head.missing === true) {
      // ENOENT has two causes: no `git` on PATH, or the cwd itself is gone
      // (a deleted workspace). One `access`, only on this error branch, tells
      // them apart — the hot path pays no extra stat.
      let cwdExists = true
      try {
        await access(directory)
      } catch {
        cwdExists = false
      }
      if (cwdExists === false) {
        return { available: false, reason: 'cwd-missing: the workspace directory no longer exists', cwd: directory }
      }
      // No `git` on PATH at all. Not a repository question, and not the
      // person's fault.
      return { available: false, reason: 'git is not installed on this machine', cwd: directory }
    } else if (head.timeout === true) {
      throw new Error('git did not answer in time')
    } else if (/not a git repository/iu.test(head.stderr) === true) {
      return { available: true, isRepo: false, cwd: directory }
    } else if (requiresWorkTree(head.stderr) === true) {
      // A bare repository, or a directory inside `.git`. `--show-toplevel`
      // refuses because there is no working tree to name; that is an answer
      // about this directory, not a git that failed.
      return { available: true, isRepo: false, cwd: directory }
    } else {
      // `--path-format=absolute` arrived in git 2.31. An older git refuses the
      // option rather than ignoring it, so the same command is retried without
      // it and the two paths are made absolute here.
      const retry = await runGit(
        this.exec,
        directory,
        ['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir', '--is-inside-work-tree'],
        limits,
      )
      if (retry.ok === true) parsed = this.parseRevParse(directory, retry.stdout)
      else if (/not a git repository/iu.test(retry.stderr) === true) return { available: true, isRepo: false, cwd: directory }
      else if (requiresWorkTree(retry.stderr) === true) return { available: true, isRepo: false, cwd: directory }
      else if (retry.timeout === true) throw new Error('git did not answer in time')
      else throw new Error(firstLine(retry.stderr) || `git rev-parse exited ${retry.code ?? 'without a code'}`)
    }
    if (parsed === null || parsed.insideWorkTree === false || parsed.toplevel.length === 0) {
      // A bare repository has no working tree to summarise. Reporting it as
      // "not a repository" is the honest answer for a card about files.
      return { available: true, isRepo: false, cwd: directory }
    }

    // Four independent reads, one wall-clock cost. Each answers for itself: a
    // failed `log` on an unborn HEAD must not take the branch name with it.
    //
    // `status.relativePaths=false` is load-bearing, not tidiness. Porcelain
    // reports paths relative to the **current directory** by default, while
    // `diff --numstat` reports them relative to the repository root. With the
    // session working in a subdirectory the two key sets never meet, so every
    // per-file count reads 0, the totals collapse, and the sidebar address built
    // from `repoRoot + path` names the wrong file. Measured on this machine:
    // `f.txt` from inside `sub/`, `sub/f.txt` from the root.
    const [status, cached, unstaged, log, repoState] = await Promise.all([
      runGit(this.exec, directory, ['-c', 'core.quotepath=false', '-c', 'status.relativePaths=false', 'status', '--porcelain=v2', '--branch', '-uall'], limits),
      runGit(this.exec, directory, ['-c', 'core.quotepath=false', 'diff', '--numstat', '--cached'], limits),
      runGit(this.exec, directory, ['-c', 'core.quotepath=false', 'diff', '--numstat'], limits),
      runGit(this.exec, directory, ['-c', 'core.quotepath=false', 'log', `-n`, String(MAX_GIT_COMMITS), '--format=%h%x09%ct%x09%s'], limits),
      repoStateOf(parsed.gitDir),
    ])
    // A capped `status` is still worth reading: the forty-row cap exists so a
    // repository with thousands of changes shows the first forty rather than
    // nothing. Node hands back the bytes it collected before killing the child,
    // and only whole lines are kept -- half a path parsed as a row would name a
    // file that does not exist.
    const cappedStatus = status.ok === false && status.overflow === true
    if (status.ok === false && cappedStatus === false) {
      if (status.timeout === true) throw new Error('git status did not answer in time')
      throw new Error(firstLine(status.stderr) || `git status exited ${status.code ?? 'without a code'}`)
    }
    return this.assemble(directory, parsed, {
      text: cappedStatus === true ? completeLines(status.stdout) : status.stdout,
      overflow: cappedStatus,
    }, cached, unstaged, log, repoState)
  }

  /**
   * Read the four `rev-parse` answers.
   *
   * With `--path-format=absolute` the two directory lines are already absolute;
   * without it they may be relative to the workspace (`--git-common-dir` in a
   * linked worktree answers `.git`'s real home only when asked absolutely), so
   * both spellings are accepted and resolved.
   *
   * @param {string} directory - the workspace.
   * @param {string} stdout - the command's output.
   * @returns {{ toplevel: string, gitDir: string, commonDir: string, insideWorkTree: boolean }} the answers.
   */
  parseRevParse(directory, stdout) {
    const lines = String(stdout ?? '').split(/\r?\n/).map((line) => line.trim())
    const toplevel = absoluteOf(directory, lines[0])
    const gitDir = absoluteOf(directory, lines[1])
    const commonDir = absoluteOf(directory, lines[2])
    return {
      toplevel,
      gitDir,
      commonDir,
      insideWorkTree: lines[3] !== 'false',
    }
  }

  /**
   * Build the payload from the five answers.
   *
   * @param {string} directory - the workspace.
   * @param {object} parsed - the `rev-parse` answers.
   * @param {{ text: string, overflow: boolean }} statusOutcome - the `status`
   *   text to parse and whether the child was killed by the output cap.
   * @param {object} cachedOutcome - the staged `diff --numstat` outcome.
   * @param {object} unstagedOutcome - the unstaged `diff --numstat` outcome.
   * @param {object} logOutcome - the `log` outcome.
   * @param {string} repoState - the in-progress operation.
   * @returns {object} the payload.
   */
  assemble(directory, parsed, statusOutcome, cachedOutcome, unstagedOutcome, logOutcome, repoState) {
    const now = this.now()
    const state = parsePorcelain(statusOutcome.text)
    const stagedCounts = cachedOutcome.ok === true ? parseNumstat(cachedOutcome.stdout) : new Map()
    const unstagedCounts = unstagedOutcome.ok === true ? parseNumstat(unstagedOutcome.stdout) : new Map()
    const commits = logOutcome.ok === true ? parseLog(logOutcome.stdout) : []

    const unborn = state.oid === '(initial)' || state.oid === ''
    const detached = state.head === '(detached)'
    const worktree = samePath(parsed.gitDir, parsed.commonDir) === false

    // One row per path. A file staged and then edited again appears once in the
    // index diff and once in the worktree diff; the card is a list of files, so
    // the two are summed rather than drawn twice.
    const byPath = new Map()
    const counts = { dirty: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0 }
    for (const entry of state.entries) {
      if (entry.kind === 'unmerged') counts.conflicted += 1
      else if (entry.kind === 'untracked') counts.untracked += 1
      else {
        if (entry.index !== '.' && entry.index !== ' ') counts.staged += 1
        if (entry.worktree !== '.' && entry.worktree !== ' ') counts.unstaged += 1
      }
      const prior = byPath.get(entry.path)
      if (prior === undefined) {
        byPath.set(entry.path, {
          path: entry.path,
          status: letterOf(entry),
          staged: entry.kind === 'untracked' ? false : entry.index !== '.' && entry.index !== ' ',
          additions: 0,
          deletions: 0,
          binary: false,
        })
      } else {
        // A path can be unmerged in one record and ordinary in another only in
        // a corrupt answer; keeping the stricter letter is the safe merge.
        if (letterOf(entry) === 'U') prior.status = 'U'
        if (entry.index !== '.' && entry.index !== ' ') prior.staged = true
      }
    }
    counts.dirty = byPath.size

    let additions = 0
    let deletions = 0
    for (const [path, row] of byPath) {
      const stagedStat = stagedCounts.get(path)
      const unstagedStat = unstagedCounts.get(path)
      row.additions = (stagedStat?.additions ?? 0) + (unstagedStat?.additions ?? 0)
      row.deletions = (stagedStat?.deletions ?? 0) + (unstagedStat?.deletions ?? 0)
      row.binary = stagedStat?.binary === true || unstagedStat?.binary === true
      additions += row.additions
      deletions += row.deletions
    }

    const files = [...byPath.values()]
      .sort((left, right) => (bucketOf(left) - bucketOf(right)) || left.path.localeCompare(right.path))
    const totalFiles = files.length
    const truncated = totalFiles > this.maxFiles || statusOutcome.overflow === true || cachedOutcome.overflow === true || unstagedOutcome.overflow === true
    const repoName = worktree === true
      // A linked worktree's top level is named after the branch's directory
      // (`.agents/worktrees/dsh-a1b2c3d4`), which is not the repository a
      // person is looking for. The common directory's parent is.
      ? basename(dirname(parsed.commonDir))
      : basename(parsed.toplevel)

    return {
      available: true,
      isRepo: true,
      cwd: directory,
      repoRoot: parsed.toplevel,
      repoName,
      worktree,
      repoState,
      branch: detached === true || unborn === true ? '' : state.head,
      // The short form: it is what the card shows and what a click copies.
      oid: unborn === true ? '' : state.oid.slice(0, 7),
      detached,
      unborn,
      upstream: unborn === true ? '' : state.upstream,
      ahead: unborn === true ? 0 : state.ahead,
      behind: unborn === true ? 0 : state.behind,
      counts,
      additions,
      deletions,
      // The real total, not the length of the list: `+其余 N 个` is computed
      // from the difference, so capping this too would always print zero.
      totalFiles,
      truncated,
      files: files.slice(0, this.maxFiles),
      commits,
      fetchedAt: now,
    }
  }

  /**
   * Forget one workspace's answer.
   *
   * @param {string} cwd - the workspace.
   * @returns {void}
   */
  invalidate(cwd) {
    const key = this.keyOf(cwd)
    this.cache.delete(key)
    this.cooldown.delete(key)
    // A write just happened, so an answer already in flight describes the tree
    // from before it. Dropping the in-flight entry lets the next read start a
    // fresh probe instead of joining an answer that is about to be wrong.
    this.inFlight.delete(key)
  }

  /** Drop every answer and stop caching late ones. */
  dispose() {
    this.disposed = true
    this.cache.clear()
    this.cooldown.clear()
    this.inFlight.clear()
  }
}

/**
 * The first non-empty line of git's error output.
 *
 * @param {string} text - stderr.
 * @returns {string} one line, or an empty string.
 */
function firstLine(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length > 0) return trimmed
  }
  return ''
}

/**
 * Build the overview reader.
 *
 * @param {object} [options] - see `GitOverview`.
 * @returns {GitOverview} the reader.
 */
export function createGitOverview(options = {}) {
  return new GitOverview(options)
}
