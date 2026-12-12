#!/usr/bin/env node
/**
 * Prove the Git write engine and the review subagent are guarded.
 *
 * The invariant classes `docs/43` §6 names, and the mutation that stands for each:
 *
 *   1. **Safety and injection** — a branch name that git would refuse, a shell
 *      that would split a path, a commit message that must not travel in argv.
 *   2. **Data loss and races** — a dirty tree switched away from without the
 *      stash round trip, a conflicting pop that drops the stash, two writers in
 *      one checkout.
 *   3. **Cost and context isolation** — a model call with nothing to describe,
 *      a review child that inherits the parent's context, a second click that
 *      starts a second child.
 *   4. **Branch and push gates** — a missing upstream pushed without `-u`, a
 *      terminal that cannot prompt, a commit that landed reported as a failure.
 *
 * Two suites: `test/git-actions.test.mjs` for the engine (pure functions plus
 * two real repositories) and `test/git-review.test.mjs` for the subagent (fakes
 * only — no model turn is ever started here).
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeWithRetry } from './write-with-retry.mjs'
import { clearProgress, progressPrefix, reportProgress } from './mutation-progress.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))

const actions = path.join(repo, 'packages', 'ui-evolve', 'lib', 'git-actions.js')
const review = path.join(repo, 'packages', 'ui-evolve', 'lib', 'git-review.js')

function failures(output) {
  const match = /(\d+) passed, (\d+) failed/.exec(output)
  return match === null ? -1 : Number(match[2])
}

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

const engine = ['test/git-actions.test.mjs']
const subagent = ['test/git-review.test.mjs']
const client = path.join(repo, 'packages', 'ui-evolve', 'lib', 'client.js')
const view = ['test/client.test.mjs']

const mutations = [
  {
    file: client,
    suites: ['test/client.test.mjs'],
    label: 'a dirty worktree is switched without asking',
    from: "            if (answer.code === 'DIRTY_WORKTREE') { setPendingSwitch(row); setPanel({ kind: 'confirm' }); return }",
    to: '            if (false) { setPendingSwitch(row); setPanel({ kind: \'confirm\' }); return }',
    why: 'a checkout over uncommitted changes can lose work; the confirm step is the only guard',
  },
  {
    file: client,
    suites: ['test/client.test.mjs'],
    label: 'AI self-review spends tokens on a single click',
    from: '                  setPanel({ kind: \'review\' })',
    to: '                  void startReview()',
    why: 'the review costs tokens; the confirmation is the only thing between a stray click and a paid subagent turn',
  },
  // 1 · safety and injection
  {
    file: actions,
    suites: engine,
    label: 'a branch name may contain ..',
    from: "  if (raw.includes('..')) return reject('不能包含 ..')",
    to: "  if (false && raw.includes('..')) return reject('不能包含 ..')",
    why: 'git refuses `a..b` as a ref, so the typed name would fail at switch time instead of at the field',
  },
  {
    file: actions,
    suites: engine,
    label: 'a branch name may contain @{',
    from: "  if (raw.includes('@{')) return reject('不能包含 @{')",
    to: "  if (false && raw.includes('@{')) return reject('不能包含 @{')",
    why: '`@{` is how git spells a reflog reference, so a branch named with it can never be checked out',
  },
  {
    file: actions,
    suites: engine,
    label: 'a branch segment may end in .lock',
    from: "    if (part.endsWith('.lock')) return reject('路径段不能以 .lock 结尾')",
    to: "    if (false && part.endsWith('.lock')) return reject('路径段不能以 .lock 结尾')",
    why: 'git reserves the suffix for its own lock files and refuses the ref',
  },
  {
    file: actions,
    suites: engine,
    label: 'git runs through a shell',
    from: '      shell: false,',
    to: '      shell: true,',
    why: 'a branch name or a path with a space becomes two arguments, and the arguments include names a person typed',
  },
  {
    file: actions,
    suites: engine,
    label: 'a credential prompt may park the process',
    from: "    GIT_TERMINAL_PROMPT: '0',",
    to: "    GIT_TERMINAL_PROMPT: '1',",
    why: 'a push against a credential-less remote would wait on a prompt no terminal will answer, until the timeout',
  },
  {
    file: actions,
    suites: engine,
    label: 'a read takes the index lock',
    from: '      optionalLocks: options.read === true,',
    to: '      optionalLocks: false,',
    why: 'the overview and the branch list run while an agent works in the same checkout; without the flag they refresh and rewrite the index under it',
  },

  // 2 · data loss and races
  {
    file: actions,
    suites: engine,
    label: 'a dirty tree is switched away from',
    from: "      if (dirty === true && request?.preserveChanges !== true) {",
    to: '      if (false) {',
    why: 'the edits would be carried by git itself only when they do not conflict; otherwise the switch refuses halfway and the person is left guessing',
  },
  {
    file: actions,
    suites: engine,
    label: 'a status that failed is read as a clean tree',
    from: '    if (status.ok !== true) return null',
    to: '    if (status.ok !== true) return false',
    why: 'a status that timed out or hit `.git/index.lock` is not a clean tree; read as one, the dirty gate is skipped and the switch carries the edits silently',
  },
  {
    file: actions,
    suites: engine,
    label: 'a filtered branch list decides whether HEAD is attached',
    from: '    const currentRow = everything.locals.find((row) => row.current === true)',
    to: '    const currentRow = lists.locals.find((row) => row.current === true)',
    why: 'searching for a branch you are not on would report an attached HEAD as detached, hiding the branch name and paying two extra `rev-parse` calls',
  },
  {
    file: actions,
    suites: engine,
    label: 'a failed diff erases the staged changes',
    from: "    const hasStaged = lines.some((line) => line[0] !== ' ' && line[0] !== '?')",
    to: '    const hasStaged = stagedDiff.ok === true && stagedDiff.stdout.trim().length > 0',
    why: 'a bundle over the buffer ceiling makes `diff` fail while the index is full, and the person is told there is nothing to commit',
  },
  {
    file: actions,
    suites: engine,
    label: 'a conflicting pop drops the stash',
    from: "            code: 'STASH_RECOVERY_REQUIRED',",
    to: "            code: 'STASH_RECOVERY_REQUIRED', dropped: await this.git(cwd, ['stash', 'drop'], { write: true }),",
    why: 'a dropped stash is the only unrecoverable outcome here: the conflict is resolvable, the discarded changes are not',
  },
  {
    file: actions,
    suites: engine,
    label: 'two writes in one checkout overlap',
    from: '    const started = prior.then(() => run(), () => run())',
    to: '    const started = Promise.resolve().then(() => run())',
    why: 'two clicks fight over `.git/index.lock`, and the second one fails with a lock error the person did not cause',
  },

  // 3 · cost and context isolation
  {
    file: actions,
    suites: engine,
    label: 'the model is called with nothing to describe',
    from: '    if (context.hasChanges === false) {',
    to: '    if (false) {',
    why: 'a clean tree has no commit to word, and a paid call for one is money spent to produce a sentence about nothing',
  },
  {
    file: review,
    suites: subagent,
    label: 'the review result never reaches the leader',
    from: "        delivery: 'parent',",
    to: "        delivery: 'caller',",
    why: 'the host only injects its settlement notice for parent delivery; caller delivery returns the result to the code that started it, so the leader would never hear the review finished',
  },
  {
    file: review,
    suites: subagent,
    label: 'a provider that inherits the parent context is accepted',
    from: '    if (provider.inheritsParentContext === true) {',
    to: '    if (false) {',
    why: 'a fork is the parent context; accepting one silently spends the context the review was moved out of',
  },
  {
    file: review,
    suites: subagent,
    label: 'two clicks start two reviews',
    from: '    if (running !== undefined) {',
    to: '    if (false) {',
    why: 'a double click would pay for two children and open two views for one question',
  },
  {
    file: review,
    suites: subagent,
    label: 'the session slot is reserved after the overview read',
    from: '    this.active.set(agentId, reserved)\n    const release = () => {',
    to: '    const release = () => {',
    why: 'the read is an await: two clicks during it both pass the running check, pay twice, and the second record hides the first from dispose',
  },
  {
    file: review,
    suites: subagent,
    label: 'the persona is installed in the wrong slot',
    from: "const PERSONA_SECTION = 'deployment:persona-prefix'",
    to: "const PERSONA_SECTION = 'deployment:persona'",
    why: 'the Host reads its own slot name; a persona under another name is never assembled into the child prompt',
  },
  {
    file: review,
    suites: subagent,
    label: 'the reviewer may write the repository',
    from: "  'write',\n  'edit',",
    to: "  'edit',",
    why: 'a reviewer that can write can "fix" what it is reviewing, so the diff being judged stops being the diff that was read',
  },

  // 4 · branch and push gates
  {
    file: actions,
    suites: engine,
    label: 'a cancelled draft is reported as a timeout',
    from: "      if (timedOut === true) return { ok: false, code: 'TIMEOUT', error: '生成提交说明超时。' }",
    to: "      if (controller.signal.aborted === true) return { ok: false, code: 'TIMEOUT', error: '生成提交说明超时。' }",
    why: 'the caller walk-away and the 15 s timer abort one controller; told it timed out, the person waits for an answer that will never come',
  },
  {
    file: actions,
    suites: engine,
    label: 'a branch without an upstream is pushed without -u',
    from: "      args = ['push', '-u', remote, branch]",
    to: "      args = ['push']",
    why: 'the first push of a new branch would report success while leaving no upstream, so the next push has nothing to compare against',
  },
  {
    file: actions,
    suites: engine,
    label: 'a landed commit is reported as a failed push',
    from: '        return {\n          ok: true,\n          committed: true,\n          sha,\n          subject,\n          branch,\n          pushed: false,\n          pushError: { code: pushed.code ?? \'PUSH_FAILED\', message: pushed.error ?? \'推送失败。\' },\n        }',
    to: '        return { ok: false, code: pushed.code ?? \'PUSH_FAILED\', error: pushed.error ?? \'推送失败。\' }',
    why: 'reporting the whole operation as failed after the commit landed invites a second commit for changes that are already in the history',
  },
  {
    file: actions,
    suites: engine,
    label: 'a fresh repository is read as a detached HEAD',
    from: "      const symbolic = await this.git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD'], { read: true })\n      let current = symbolic.ok === true ? symbolic.stdout.trim() : ''",
    to: "      let current = ''",
    why: '`rev-parse --abbrev-ref HEAD` exits 128 before the first commit, so the first commit in a new repository is refused as if HEAD were detached',
  },
  {
    file: review,
    suites: subagent,
    label: 'the deny list ignores what the host has registered',
    from: '  return asked === true ? deny : null',
    to: '  return [...DENY_TOOLS]',
    why: 'the host rejects the whole restrict call on the first unknown name, so an unfiltered list disables nothing — every writing tool stays open',
  },
  {
    file: review,
    suites: subagent,
    label: 'a published review outlives its timeout',
    from: "      activationDispose = typeof activation?.dispose === 'function' ? activation.dispose : undefined",
    to: '      activationDispose = undefined',
    why: 'the signal only cancels publication; without the host handle a 180 s timeout leaves the child running and billing with nobody watching it',
  },
  {
    file: review,
    suites: subagent,
    label: 'the review child is started at depth zero',
    from: "        ...(provider.capabilities?.depthLimit === true ? { maxDepth: 1 } : {}),",
    to: "        ...(provider.capabilities?.depthLimit === true ? { maxDepth: 0 } : {}),",
    why: 'the child itself is depth 1; a limit of 0 rejects the review before it exists with "subagent depth 1 exceeds max"',
  },
  {
    file: actions,
    suites: engine,
    label: 'an empty first draft is never retried',
    from: '      if (message.length === 0 && controller.signal.aborted === false) {',
    to: '      if (false) {',
    why: 'a thinking model can spend a 400-token budget entirely on reasoning; without the retry the person is told there is no message and has to write it by hand',
  },
]

// Baseline first: a suite that already fails turns every mutation into a false
// KILLED.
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

const known = [
  'the commit message through `-F -` is not mutated to `-m`: `shell: false` passes the message as one argv element, so both spellings produce the same commit for any message a fixture can write. `-F -` is chosen for the process table and for argv length limits, neither of which a unit test can observe',
  'the failed-switch rollback (`stash pop` before reporting) is not mutated: reaching it needs a switch that fails *after* a stash was created, which requires a checkout that becomes invalid between the two commands — no deterministic fixture can stage that without a fake clock or a moving ref',
  'the remote-name choice (origin vs the only remote vs refuse) is not mutated: the refuse branch is asserted through `mapPushError` and the `NO_REMOTE` case, and picking the wrong name fails with git\'s own "does not appear to be a git repository" rather than with a behaviour this suite can name',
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
