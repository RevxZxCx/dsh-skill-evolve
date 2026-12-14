// Prove the native panel manifest, file classifier and job-progress noise gate
// actually hold the behaviour the official Slot API depends on.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeWithRetry } from './write-with-retry.mjs'
import { clearProgress, progressPrefix, reportProgress } from './mutation-progress.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const client = path.join(repo, 'packages', 'ui-evolve', 'lib', 'client.js')
const SUITES = ['test/client.test.mjs']

function run(suites) {
  let failed = 0
  for (const suite of suites) {
    let output = ''
    try {
      output = execFileSync('node', [suite], { cwd: repo, encoding: 'utf8', stdio: 'pipe' })
    } catch (error) {
      output = `${error.stdout ?? ''}${error.stderr ?? ''}`
    }
    const tally = /(\d+) passed, (\d+) failed/.exec(output)
    if (tally === null) return -1
    failed += Number(tally[2])
  }
  return failed
}

const mutations = [
  {
    label: 'the environment rows stop shadowing the official ones',
    file: client,
    from: `      environmentRowPriority: -10,`,
    to: `      environmentRowPriority: 0,`,
    suites: SUITES,
    why: 'priority 0 ties the official row and the environment section stops collapsing',
  },
  {
    label: 'the environment shim forgets the neighboring plugins rows',
    file: client,
    from: `      environmentRows: Object.freeze(['project', 'forge.checkout', 'forge.local', 'claude-style-computer', 'claude-style-preset']),`,
    to: `      environmentRows: Object.freeze(['project', 'forge.checkout', 'forge.local']),`,
    suites: SUITES,
    why: 'dsh-claude-style injects two rows; leaving them registered keeps the environment section visible above the workbench',
  },
  {
    label: 'the candidate capsule drifts left of the island',
    file: client,
    from: '      headerQueue: Object.freeze({ id: `${NS}:queue`, order: -5 }),',
    to: '      headerQueue: Object.freeze({ id: `${NS}:queue`, order: 0 }),',
    suites: SUITES,
    why: 'the capsule is required to sit immediately right of the official island toggle',
  },
  {
    label: 'the workbench loses its first position',
    file: client,
    from: `        Object.freeze({ id: 'ui-evolve.workbench', order: -10, label: '进化工作台' }),`,
    to: `        Object.freeze({ id: 'ui-evolve.workbench', order: 70, label: '进化工作台' }),`,
    suites: SUITES,
    why: 'the environment section is hidden so the workbench must lead the panel',
  },
  // Round 3 moved the two activity catalogs out of `activity.item.details` and
  // into first-class sections. These anchors hold the invariants that make the
  // sections safe: nothing drawn when the host has nothing, the row is the
  // workspace's own navigation, only a live job is followed and released, and
  // stopping takes two presses.
  {
    label: 'an empty subagent catalog still draws a section body',
    file: client,
    from: `      // Nothing to show is nothing to draw: the host hides the section itself.
      if (rows.length === 0) return null`,
    to: `      // Nothing to show is nothing to draw: the host hides the section itself.
      if (false) return null`,
    suites: SUITES,
    why: 'returning a zero-row card leaves an empty native seat on screen where the host would have hidden it',
  },
  {
    label: 'a subagent row stops opening the workspace session',
    file: client,
    from: `      if (typeof openSession === 'function') {`,
    to: `      if (false) {`,
    suites: SUITES,
    why: 'the row is the host navigation path; without it every click falls through to the sidebar',
  },
  {
    label: 'the jobs section observes settled rows too',
    file: client,
    from: `        for (const job of liveRef.current) {`,
    to: `        for (const job of jobs) {`,
    suites: SUITES,
    why: 'observing a finished job opens a stream the host will never push to and hides the live-only contract',
  },
  {
    label: 'the jobs section forgets to release its observation stream',
    file: client,
    from: `            offs.push(service.observe(sessionId, job.id))`,
    to: `            service.observe(sessionId, job.id)`,
    suites: SUITES,
    why: 'a stream kept after the section unmounts is a paid background read that outlives its card',
  },
  {
    label: 'one press of stop kills the job immediately',
    file: client,
    from: `      if (activityKill.id !== key) {`,
    to: `      if (false) {`,
    suites: SUITES,
    why: 'the two-press contract exists so a stray click cannot kill a running job',
  },
  {
    label: 'a markdown document is classified as a blank page',
    file: client,
    from: `      if (DOC_EXTENSIONS.has(ext) === true) return "doc"`,
    to: `      if (DOC_EXTENSIONS.has(ext) === true) return "file"`,
    suites: SUITES,
    why: 'the seven-bucket FileIcon contract loses its prose bucket',
  },
  {
    label: 'a version number is read as a job fraction',
    file: client,
    from: `        if (NOISE_TOKEN.test(line) === true) continue`,
    to: `        if (false) continue`,
    suites: SUITES,
    why: 'a version, date, URL or path must never become "3 of 4" progress',
  },
  {
    label: 'the empty skills card hides the archive row',
    file: client,
    from: `      if (items.length === 0) {`,
    to: `      if (false) {`,
    suites: SUITES,
    why: 'the host hides an empty section body, so the 28px archive row is the only route to the archive box',
  },
  {
    label: 'the error banner retry does nothing',
    file: client,
    from: `onClick: () => { store?.load?.(false, true) },`,
    to: `onClick: () => {},`,
    suites: SUITES,
    why: 'the retry is the only manual recovery path left in the native panel',
  },
  {
    label: 'skill feedback posts to the wrong route',
    file: client,
    from: '          const outcome = await call(`/skills/feedback${query}`, {',
    to: '          const outcome = await call(`/skills/not-feedback${query}`, {',
    suites: SUITES,
    why: 'feedback is a persisted governance write; a wrong route silently drops the vote',
  },
  // The first-run order is a default, never a policy. Two independent guards
  // keep it from undoing a reader's drag: the seeded flag, and the check that
  // the stored order still names the workbench. Each gets its own break.
  {
    label: 'the seed runs again after a reader dragged',
    file: client,
    from: `        if (store.getItem(SECTION_ORDER_SEED_KEY) === 'true') return false`,
    to: `        if (false) return false`,
    suites: SUITES,
    why: 'without the flag a first-run default overwrites a hand-dragged order on every load',
  },
  {
    label: 'an existing hand-dragged order is overwritten on first seed',
    file: client,
    from: `              && parsed.includes('ui-evolve.workbench')`,
    to: `              && false`,
    suites: SUITES,
    why: 'an unseeded install that already has a workbench order belongs to the reader, not the default',
  },
  // The host hides title actions on hover, so a clickable control returning to
  // that slot is the exact regression this contract exists to prevent.
  {
    label: 'a section component moves back into the title actions',
    file: client,
    from: `        "ui-evolve.workbench": WorkbenchActions,`,
    to: `        "ui-evolve.workbench": WorkbenchSection,`,
    suites: SUITES,
    why: 'the title slot is hidden on hover; any button there is unclickable exactly when the pointer arrives',
  },
  // Round 4: the delegated spotlight is one document listener with two
  // lifecycle guards. Neither is CSS, so each carries an anchor: dropping
  // either is a live repaint leak or a reduced-motion violation on real cards.
  {
    label: 'the spotlight ignores the reduced-motion switch',
    file: client,
    from: `        if (quiet() === true) return
        const target = event?.target`,
    to: `        const target = event?.target`,
    suites: SUITES,
    why: 'a reader who turned motion off must not get a pointer-driven spotlight repaint',
  },
  {
    label: 'the spotlight teardown leaves the listener attached',
    file: client,
    from: `        if (typeof doc.removeEventListener === "function") doc.removeEventListener("pointermove", onMove)`,
    to: `        if (typeof doc.removeEventListener === "function") void 0`,
    suites: SUITES,
    why: 'a document listener kept after unload is a leak that outlives the plugin',
  },
]

const backups = new Map()
let killed = 0
const survived = []
const notApplied = []
const crashed = []

mutations.forEach((mutation, index) => {
  const tag = progressPrefix(index + 1, mutations.length)
  reportProgress(index + 1, mutations.length)
  if (backups.has(mutation.file) === false) backups.set(mutation.file, fs.readFileSync(mutation.file, 'utf8'))
  const original = backups.get(mutation.file)
  if (original.includes(mutation.from) === false || original.split(mutation.from).length - 1 !== 1) {
    notApplied.push(mutation.label)
    console.log(`${tag}NOT APPLIED  ${mutation.label}`)
    return
  }
  try {
    writeWithRetry(mutation.file, original.split(mutation.from).join(mutation.to))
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
  }
})

clearProgress()
for (const mutation of mutations) {
  if (survived.includes(mutation.label)) console.log(`\nUNCOVERED  ${mutation.label}\n  ${mutation.why}`)
  if (crashed.includes(mutation.label)) console.log(`\nCRASHED    ${mutation.label}\n  ${mutation.why}`)
}
const total = mutations.length
console.log(`\n${killed} killed, ${survived.length} survived, ${notApplied.length} not applied, ${crashed.length} crashed  (of ${total})`)
if (survived.length > 0 || notApplied.length > 0 || crashed.length > 0) process.exit(1)
