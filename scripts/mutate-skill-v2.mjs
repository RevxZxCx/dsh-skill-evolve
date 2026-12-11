/**
 * Mutation check for the Phase 1 core loop.
 *
 * The new tests prove the contract; this script proves the tests would notice
 * the contract being broken. Each mutation removes one guard that the frozen
 * plan calls an invariant: the locked write gate, the preview/patch equality
 * check, feedback idempotency, the outcome/use accounting split, the catalog
 * freeze key, the rollback safety entry, and pending-first resolution.
 *
 * Restoration is in-memory, never `git checkout`: the working tree is expected
 * to carry uncommitted work while iterating.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeWithRetry } from './write-with-retry.mjs'
import { clearProgress, progressPrefix, reportProgress } from './mutation-progress.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))

const SUITE = 'test/skill-v2.test.mjs'
// `test/mutations.test.mjs` audits every anchor against the file named by the
// `file:` constant. It resolves those constants from `path.join(repo, ...)`
// declarations, so these must stay in that shape rather than plain strings.
const INDEX = path.join(repo, 'packages', 'skill-evolve', 'lib', 'index.js')
const TOOLS = path.join(repo, 'packages', 'skill-evolve', 'lib', 'tools.js')
const CATALOG = path.join(repo, 'packages', 'skill-evolve', 'lib', 'catalog.js')
const STORE = path.join(repo, 'packages', 'core', 'lib', 'store.js')
const LEDGER = path.join(repo, 'packages', 'core', 'lib', 'skill-ledger.js')
const XSESSION = path.join(repo, 'packages', 'core', 'lib', 'cross-session-evidence.js')
const AUX = path.join(repo, 'packages', 'skill-evolve', 'lib', 'aux-review.js')
const CURATOR = path.join(repo, 'packages', 'skill-evolve', 'lib', 'curator.js')
const API = path.join(repo, 'packages', 'ui-evolve', 'lib', 'api.js')

const MUTATIONS = [
  {
    // Both approval gates read this flag (one before the write lock, one after);
    // disabling either gate alone is caught by the other, so the honest anchor
    // for the locked invariant is the command that sets it.
    name: 'locking a skill does not set the flag',
    file: INDEX,
    from: '    lock: { locked: true },',
    to: '    lock: { locked: false },',
    suites: [SUITE]
  },
  {
    name: 'a submitted body may disagree with its anchor',
    file: TOOLS,
    from: '        if (finalBody.trim() !== body.trim()) {',
    to: '        if (false) {',
    suites: [SUITE]
  },
  {
    name: 'a replayed feedback key is recorded twice',
    file: STORE,
    from: '      if (input.key !== undefined && events.some((event) => event.key === input.key)) return known',
    to: '      if (false) return known',
    suites: [SUITE]
  },
  {
    name: 'an outcome report counts as a new use',
    file: STORE,
    from: "        uses: Number(known.uses ?? 0) + (input.verdict === 'helpful' && input.source !== 'outcome' ? 1 : 0),",
    to: "        uses: Number(known.uses ?? 0) + (input.verdict === 'helpful' ? 1 : 0),",
    suites: [SUITE]
  },
  {
    name: 'the catalog freeze key follows session use',
    file: CATALOG,
    from: "  return JSON.stringify(entries.map((entry) => [String(entry?.name ?? ''), String(entry?.description ?? '')]))",
    to: "  return JSON.stringify(entries.map((entry) => [String(entry?.name ?? ''), String(entry?.description ?? ''), entry?.sessionUsed === true]))",
    suites: [SUITE]
  },
  {
    name: 'rollback writes no pre-rollback safety entry',
    file: LEDGER,
    from: "      action: 'pre-rollback',",
    to: "      action: 'rollback',",
    suites: [SUITE]
  },
  {
    name: 'a settled row is approved ahead of a pending revision',
    file: INDEX,
    from: "  return [...pending, ...queue.filter((entry) => (entry.stage ?? 'pending') !== 'pending')]",
    to: '  return queue',
    suites: [SUITE]
  },
  // ---------------------------------------------------------------- Phase 2 --
  {
    name: 'the aux daily cap never closes',
    file: AUX,
    from: "    if (this.todayCount >= MAX_AUX_REVIEWS_PER_DAY) return 'daily-cap'",
    to: "    if (false) return 'daily-cap'",
    suites: ['test/aux-review.test.mjs']
  },
  {
    name: 'the aux cooldown never holds',
    file: AUX,
    from: "    if (now - this.lastRunAt < AUX_REVIEW_COOLDOWN_MS) return 'cooldown'",
    to: "    if (false) return 'cooldown'",
    suites: ['test/aux-review.test.mjs']
  },
  {
    name: 'the proposing session is scanned as evidence',
    file: XSESSION,
    from: "    if (candidate.sessionId === source || candidate.sessionId.replace(/^session-/, '') === sourceBare) continue",
    to: '    if (false) continue',
    suites: ['test/cross-session-evidence.test.mjs']
  },
  {
    name: 'the scan ignores its session cap',
    file: XSESSION,
    from: '  for (const candidate of candidates.slice(0, MAX_SESSIONS_SCAN)) {',
    to: '  for (const candidate of candidates) {',
    suites: ['test/cross-session-evidence.test.mjs']
  },
  {
    name: 'the curator sweeps on first install',
    file: CURATOR,
    from: "    if (nowMs - this.#lastRunAtMs < INTERVAL_MS) return { ran: false, reason: 'not-due' }",
    to: "    if (false) return { ran: false, reason: 'not-due' }",
    suites: ['test/curator.test.mjs']
  },
  {
    name: 'a young zero-use skill loses its grace',
    file: CURATOR,
    from: "  if (uses === 0 && age < STALE_AFTER_DAYS) return { action: 'skip', reason: 'young' }",
    to: "  if (false) return { action: 'skip', reason: 'young' }",
    suites: ['test/curator.test.mjs']
  },
  {
    name: 'a locked skill can be archived',
    file: CURATOR,
    from: '      if (row.locked === true) return { ok: false, code: \'locked\', error: `"${name}" is locked; unlock it before archiving` }',
    to: '      if (false) return { ok: false, code: \'locked\', error: \'locked\' }',
    suites: ['test/curator.test.mjs']
  },
  {
    name: 'restore overwrites a live name',
    file: CURATOR,
    from: '      if (await exists(destDir)) return { ok: false, code: \'conflict\', error: `a live "${name}" already exists; refusing to overwrite it` }',
    to: '      if (false) return { ok: false, code: \'conflict\', error: \'conflict\' }',
    suites: ['test/curator.test.mjs']
  },
  {
    name: 'a blind full rewrite is allowed',
    file: TOOLS,
    from: "      if (revision !== undefined && operation !== 'patch'\n        && typeof deps.hasReadSkill === 'function' && deps.hasReadSkill(agent, name) !== true) {",
    to: '      if (false) {',
    suites: ['test/aux-review.test.mjs']
  },
  {
    name: 'the skill action resolves prototype members',
    file: API,
    from: '        const dependency = Object.hasOwn(SKILL_WRITE_ACTIONS, action) ? SKILL_WRITE_ACTIONS[action] : undefined',
    to: '        const dependency = SKILL_WRITE_ACTIONS[action]',
    suites: ['test/api.test.mjs']
  }
]

function run(suites) {
  let text = ''
  let ok = true
  for (const suite of suites) {
    try {
      text += execFileSync(process.execPath, [suite], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      ok = false
      text += `${error.stdout ?? ''}${error.stderr ?? ''}`
    }
  }
  return { ok, text }
}

const originals = new Map()
for (const file of [INDEX, TOOLS, CATALOG, STORE, LEDGER, XSESSION, AUX, CURATOR, API]) originals.set(file, readFileSync(file, 'utf8'))

{
  // Every suite this script can kill must be green before the first mutation.
  // A baseline that only ran skill-v2 would report a typo'd or already-red
  // suite as KILLED on the first mutation and prove nothing about the others.
  const suites = [...new Set(MUTATIONS.flatMap((mutation) => mutation.suites))]
  const baseline = run(suites)
  if (!baseline.ok) {
    console.error('BASELINE FAILED — the suites must pass before mutations mean anything')
    console.error(baseline.text.split('\n').filter((line) => line.includes('FAIL')).slice(0, 10).join('\n'))
    process.exit(1)
  }
  console.log(`baseline: ${suites.length} suites pass (${suites.join(', ')})`)
}

let killed = 0
let survived = 0
let notApplied = 0

let progressIndex = 0
try {
  for (const mutation of MUTATIONS) {
    progressIndex += 1
    reportProgress(progressIndex, MUTATIONS.length)
    const tag = progressPrefix(progressIndex, MUTATIONS.length)
    const original = originals.get(mutation.file)
    if (!original.includes(mutation.from)) {
      notApplied += 1
      console.error(`${tag}NOT APPLIED  ${mutation.name} — anchor not found in ${mutation.file}`)
      continue
    }
    const occurrences = original.split(mutation.from).length - 1
    if (occurrences > 1) {
      console.error(`  note: "${mutation.name}" anchor appears ${occurrences}x — replacing the first only`)
    }
    const mutated = original.replace(mutation.from, mutation.to)
    if (mutated === original) {
      notApplied += 1
      console.error(`${tag}NOT APPLIED  ${mutation.name} — the replacement changed nothing`)
      continue
    }
    writeWithRetry(mutation.file, mutated)
    const result = run(mutation.suites)
    writeWithRetry(mutation.file, original)
    if (result.ok) {
      survived += 1
      console.error(`${tag}SURVIVED     ${mutation.name}`)
    } else {
      killed += 1
      const first = result.text.split('\n').find((line) => line.includes('FAIL')) ?? '(no FAIL line)'
      console.log(`${tag}KILLED       ${mutation.name}\n               ${first.trim()}`)
    }
  }
} finally {
  for (const [file, text] of originals) writeWithRetry(file, text)
  console.log('restored: five source files written back from memory')
}

clearProgress()
console.log(`\n${killed} killed, ${survived} survived, ${notApplied} not applied`)
if (survived > 0 || notApplied > 0) process.exitCode = 1
