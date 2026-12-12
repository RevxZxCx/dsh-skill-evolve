// Prove the on-demand subagent preview guards its four promises: bytes are
// bounded, one parent cannot read another's child, a finished child is kept only
// for the grace window, and a disposed parent releases its children.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeWithRetry } from './write-with-retry.mjs'
import { clearProgress, progressPrefix, reportProgress } from './mutation-progress.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const preview = path.join(repo, 'packages', 'ui-evolve', 'lib', 'subagent-preview.js')
const api = path.join(repo, 'packages', 'ui-evolve', 'lib', 'api.js')
const SUITES = ['test/subagent-preview.test.mjs']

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
    label: 'a parent can read another parent\'s child',
    file: preview,
    from: `    if (parent !== agentId) return { available: false, reason: 'that subagent belongs to another session' }`,
    to: `    if (false) return { available: false, reason: 'that subagent belongs to another session' }`,
    suites: SUITES,
    why: 'the cross-session red line is the whole security boundary of the preview route',
  },
  {
    label: 'the text tail grows past its byte cap',
    file: preview,
    from: `    record.text = tailBytes(combined, SUBAGENT_TEXT_CAP_BYTES)`,
    to: `    record.text = combined`,
    suites: SUITES,
    why: 'an unbounded stream would keep every token of every child in memory',
  },
  {
    label: 'the reasoning tail grows past its byte cap',
    file: preview,
    from: `    record.reasoning = tailBytes(combined, SUBAGENT_REASONING_CAP_BYTES)`,
    to: `    record.reasoning = combined`,
    suites: SUITES,
    why: 'thinking can be longer than the answer and must have its own ceiling',
  },
  {
    label: 'the per-parent FIFO never evicts the oldest child',
    file: preview,
    from: `    while (set.size > MAX_CHILDREN_PER_PARENT) {`,
    to: `    while (false) {`,
    suites: SUITES,
    why: 'a long-lived parent would hold every child it ever spawned',
  },
  {
    label: 'a finished child is kept for ever',
    file: preview,
    from: `    }, ENDED_GRACE_MS)`,
    to: `    }, 1)`,
    suites: SUITES,
    why: 'the grace window is the only cleanup for a child whose parent never disposes',
  },
  {
    label: 'a durable message duplicates prose the stream already built',
    file: preview,
    from: `    if (type === 'assistant/message' && record.streamed === false) {`,
    to: `    if (type === 'assistant/message') {`,
    suites: SUITES,
    why: 'a committed message after a local stream would double the preview',
  },
  {
    label: 'the end fallback never uses the final message',
    file: preview,
    from: `      if (finalText.length > 0) {`,
    to: `      if (false) {`,
    suites: SUITES,
    why: 'a child that never streamed locally still needs its final prose',
  },
  {
    label: 'forget leaves the children behind',
    file: preview,
    from: `    for (const childId of [...children]) this.#removeChild(childId)`,
    to: `    void 0`,
    suites: SUITES,
    why: 'a closed parent would keep every child record for the life of the process',
  },
  {
    label: 'dispose leaves the records behind',
    file: preview,
    from: `    this.children.clear()`,
    to: `    void 0`,
    suites: SUITES,
    why: 'plugin teardown must release the map, not only the timers',
  },
  // The route's id fence, not the tracker's. These two are the live boundary a
  // real hover crosses: a bare-UUID child must be accepted, and every malformed
  // or traversal-shaped id must still be refused before any lookup. The shape
  // was too narrow on 0.3.0 (400 on every real child) and the obvious widening
  // is an unanchored pattern, so both edges get a mutation of their own.
  {
    label: 'the preview accepts any agent id',
    file: api,
    from: `        if (typeof agentId !== 'string' || SAFE_PREVIEW_ID.test(agentId) === false) {`,
    to: `        if (false) {`,
    suites: ['test/api.test.mjs'],
    why: 'the parent id is the ownership anchor; without its shape check a traversal or a quoted id reaches the tracker lookup',
  },
  {
    label: 'the preview id pattern accepts anything',
    file: api,
    from: `const SAFE_PREVIEW_ID = /^(?:session-[A-Za-z0-9-]{1,80}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i`,
    to: `const SAFE_PREVIEW_ID = /^.*$/i`,
    suites: ['test/api.test.mjs'],
    why: 'both ids are filesystem-adjacent lookups; an unanchored pattern admits ../escape, spaces and quotes',
  },
]

const backups = new Map()
let killed = 0
const survived = []
const notApplied = []
const crashed = []

let progressIndex = 0
try {
  for (const mutation of mutations) {
    progressIndex += 1
    reportProgress(progressIndex, mutations.length)
    const tag = progressPrefix(progressIndex, mutations.length)
    if (backups.has(mutation.file) === false) backups.set(mutation.file, fs.readFileSync(mutation.file, 'utf8'))
    const original = backups.get(mutation.file)
    if (original.includes(mutation.from) === false || original.split(mutation.from).length - 1 !== 1) {
      notApplied.push(mutation.label)
      console.log(`${tag}NOT APPLIED  ${mutation.label}`)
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
const total = mutations.length
console.log(`\n${killed} killed, ${survived.length} survived, ${notApplied.length} not applied, ${crashed.length} crashed  (of ${total})`)
if (survived.length > 0 || notApplied.length > 0 || crashed.length > 0) process.exit(1)
