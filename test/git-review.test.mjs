#!/usr/bin/env node
/**
 * Tests for the Codex review subagent (`packages/ui-evolve/lib/git-review.js`).
 *
 * ## What this suite is defending
 *
 * The feature's whole promise is "zero cost to the main conversation", and every
 * way it can break is silent:
 *
 * - a review started with `delivery: 'sink'`/`'parent'` would deliver its
 *   settlement into the parent conversation — visible as a stray message, and
 *   paid for twice;
 * - a `fork` provider that inherits the parent context is the exact opposite of
 *   the promise, so the engine must refuse rather than degrade;
 * - a rubric that drifts by one byte means "a bug" changed meaning without
 *   anyone deciding that, which is why the digest is asserted;
 * - two clicks must cost one child, and a clean tree must cost none.
 *
 * Everything here runs on fakes: the review never starts a real model turn.
 */

import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  DENY_TOOLS,
  OUTPUT_LANGUAGE_ZH,
  REVIEW_LABEL,
  SHORT_WORKTREE_REVIEW_PROMPT,
  createGitReview,
  hasSomethingToReview,
  loadRubric,
  restrictableDeny,
  reviewUri,
} from '../packages/ui-evolve/lib/git-review.js'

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

const RUBRIC_SHA256 = 'ec60e7f36a1d1c2679ce095c0205ecc56f7dd8fb57707a13ef362072390f219f'

// ---------------------------------------------------------------- asset ----

{
  const assetPath = fileURLToPath(new URL('../packages/ui-evolve/assets/codex-review-rubric.md', import.meta.url))
  const bytes = readFileSync(assetPath)
  const digest = createHash('sha256').update(bytes).digest('hex')
  equal('the rubric asset is byte-for-byte the upstream rubric', digest, RUBRIC_SHA256)
  equal('and is the documented length', statSync(assetPath).size, 7685)
  check('it opens with the Codex heading', bytes.toString('utf8').startsWith('# Review guidelines:'), bytes.toString('utf8').slice(0, 40))
  check('it ends with the PR-fix rule', bytes.toString('utf8').trimEnd().endsWith('Do not generate a PR fix.'))
  equal('loadRubric reads the same bytes', createHash('sha256').update(loadRubric()).digest('hex'), RUBRIC_SHA256)
}

{
  const persona = createGitReview({ rubric: () => 'RUBRIC' }).persona()
  check('the persona starts with the rubric', persona.startsWith('RUBRIC\n\n'), persona.slice(0, 20))
  check('and carries the Simplified Chinese output contract', persona.includes('Simplified Chinese') && persona.includes('Do not output JSON'))
  check('and forbids writing the repository', persona.includes('Strictly stay read-only'))
  equal('the short task is the Codex worktree template', SHORT_WORKTREE_REVIEW_PROMPT, 'Review the current code changes (staged, unstaged, and untracked files) and provide prioritized findings.')
  equal('the label names the reviewer', REVIEW_LABEL, '代码审查 (Codex)')
}

{
  equal('a dirty repository has something to review', hasSomethingToReview({ available: true, isRepo: true, counts: { dirty: 2 } }), true)
  equal('a clean repository has nothing', hasSomethingToReview({ available: true, isRepo: true, counts: { dirty: 0 } }), false)
  equal('a non-repository has nothing', hasSomethingToReview({ available: true, isRepo: false, counts: { dirty: 3 } }), false)
  equal('an unavailable reader has nothing', hasSomethingToReview({ available: false, counts: { dirty: 3 } }), false)
  equal('no answer at all has nothing', hasSomethingToReview(undefined), false)
}

{
  const uri = reviewUri('child-1', 'parent-1')
  equal('the uri names the child and the parent', uri, 'dsh-resource://subagentchat/session/child-1?parent=parent-1&mode=spawn')
  const encoded = reviewUri('a/b c', 'p/q')
  check('both ids are encoded as one segment', encoded.includes('a%2Fb%20c') && encoded.includes('parent=p%2Fq'), encoded)
}

// ------------------------------------------------------------- the start ---

function harness(overrides = {}) {
  const calls = []
  const subagents = {
    startActivation: async (spec) => {
      calls.push(spec)
      return { result: Promise.resolve({ ok: true }), dispose: async () => { calls.push({ disposed: spec.childId }) } }
    },
    getProvider: (name) => (name === 'spawn' ? { name: 'spawn', inheritsParentContext: false, capabilities: { depthLimit: true } } : undefined),
  }
  const review = createGitReview({
    rubric: () => 'RUBRIC',
    newId: () => 'child-1',
    on: () => () => {},
    ...overrides,
  })
  return { calls, subagents, review }
}

const dirtyOverview = async () => ({ available: true, isRepo: true, counts: { dirty: 1 } })
const cleanOverview = async () => ({ available: true, isRepo: true, counts: { dirty: 0 } })

{
  const { calls, subagents, review } = harness()
  const answer = await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyOverview })
  check('a review starts', answer.ok === true && answer.alreadyRunning === false, JSON.stringify(answer))
  equal('the answer carries the address', answer.address, { parentSessionId: 'p1', childSessionId: 'child-1', mode: 'spawn' })
  equal('and the uri', answer.uri, 'dsh-resource://subagentchat/session/child-1?parent=p1&mode=spawn')
  equal('it uses the spawn provider and delivers to the caller', [calls[0].provider, calls[0].delivery], ['spawn', 'caller'])
  equal('the child id is the one it minted', calls[0].childId, 'child-1')
  equal('a depth-limited provider is allowed exactly one level', calls[0].maxDepth, 1)
  equal('the prompt is the short worktree task', calls[0].request.prompt[0].text, SHORT_WORKTREE_REVIEW_PROMPT)
  check('the parent agent is handed to the host', calls[0].request.parent.id === 'p1')
}

{
  // The flat spec (a host with `rootOf`) puts the task fields at the top level.
  const { calls, subagents, review } = harness()
  subagents.rootOf = () => undefined
  await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyOverview })
  check('a flat spec carries the task at the top level', calls[0].parent?.id === 'p1' && calls[0].request === undefined, JSON.stringify(Object.keys(calls[0])))
}

{
  const { calls, subagents, review } = harness()
  const first = await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyOverview })
  const second = await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyOverview })
  equal('a second click reuses the running child', second.alreadyRunning, true)
  equal('and names the same child', second.childId, first.childId)
  equal('and starts exactly one activation', calls.filter((call) => call.provider === 'spawn').length, 1)
  check('a different conversation starts its own', (await review.start({ agentId: 'p2', parent: { id: 'p2' }, subagents, cwd: '/r', readOverview: dirtyOverview })).alreadyRunning === false)
}

{
  // The slot is reserved before the overview read. Two clicks that land during
  // that read must still cost one child: without the reservation both passed the
  // running check, paid twice, and the second record hid the first from dispose.
  let open
  const gate = new Promise((resolve) => { open = resolve })
  const dirtyAfterWait = async () => {
    await gate
    return { available: true, isRepo: true, counts: { dirty: 1 } }
  }
  let minted = 0
  const { calls, subagents, review } = harness({ newId: () => `child-${++minted}` })
  const first = review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyAfterWait })
  const second = review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyAfterWait })
  open()
  const [a, b] = await Promise.all([first, second])
  equal('a click during the read reuses the reserved child', b.alreadyRunning, true)
  equal('and names the child that is starting', b.childId, a.childId)
  equal('and only one activation is started', calls.filter((call) => call.provider === 'spawn').length, 1)
}

{
  const { calls, subagents, review } = harness()
  const clean = await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: cleanOverview })
  equal('a clean tree is refused', clean.code, 'NOTHING_TO_REVIEW')
  equal('and no child is started', calls.length, 0)
  const notRepo = await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: async () => ({ available: true, isRepo: false }) })
  equal('a non-repository is named', notRepo.code, 'NOT_A_REPO')
}

{
  const { calls, review } = harness()
  const noService = await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents: undefined, cwd: '/r', readOverview: dirtyOverview })
  equal('a host without subagents says so', noService.code, 'SUBAGENT_UNAVAILABLE')
  const noSpawn = await review.start({
    agentId: 'p1',
    parent: { id: 'p1' },
    subagents: { startActivation: async () => ({}), getProvider: () => undefined },
    cwd: '/r',
    readOverview: dirtyOverview,
  })
  equal('a host without the spawn provider says so', noSpawn.code, 'SPAWN_PROVIDER_REQUIRED')
  const inheriting = await review.start({
    agentId: 'p1',
    parent: { id: 'p1' },
    subagents: { startActivation: async () => ({}), getProvider: () => ({ inheritsParentContext: true }) },
    cwd: '/r',
    readOverview: dirtyOverview,
  })
  equal('a provider that inherits the parent context is refused', inheriting.code, 'SPAWN_PROVIDER_REQUIRED')
  equal('and nothing was started', calls.filter((call) => call.provider === 'spawn').length, 0)
}

{
  // The persona and the tool restrictions ride on `agent/created`, matched by id.
  const handlers = []
  const stops = []
  const sections = []
  const restrictions = []
  const { subagents, review } = harness({
    on: (event, handler) => {
      handlers.push({ event, handler })
      const stop = () => stops.push(event)
      return stop
    },
  })
  await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyOverview })
  const hook = handlers.find((row) => row.event === 'agent/created')
  check('an agent/created hook is registered', hook !== undefined)
  const fakeAgent = (id) => ({
    id,
    ctx: {
      systemPrompt: {
        getSectionOrder: () => 0,
        section: (spec) => sections.push(spec),
      },
      tools: {
        // The host validates every deny name against its registry, so the fake
        // has one: a name it does not know is a name `restrict` would throw on.
        registered: (name) => DENY_TOOLS.includes(name),
        restrict: (spec) => restrictions.push(spec),
      },
    },
  })
  hook?.handler({ agent: fakeAgent('someone-else') })
  equal('another agent is ignored', sections.length, 0)
  hook?.handler({ agent: fakeAgent('child-1') })
  equal('the review agent gets a persona section', sections.length, 1)
  check('at the deployment persona slot', sections[0]?.name === 'deployment:persona-prefix', JSON.stringify(sections[0]?.name))
  check('with the rubric in it', String(sections[0]?.text).startsWith('RUBRIC'), String(sections[0]?.text).slice(0, 20))
  equal('and its write tools are denied', restrictions[0]?.deny?.includes('write'), true)
  equal('along with delegation', restrictions[0]?.deny?.includes('subagent'), true)
  equal('the deny list is the documented one', restrictions[0]?.deny?.length, DENY_TOOLS.length)
}

{
  // The host's `restrict` rejects the whole call when any name is unknown, so the
  // engine must send only the tools that exist. An unconditional 15-name list on
  // a host without the expert/skill tools disabled nothing at all.
  const known = new Set(['write', 'edit', 'subagent'])
  const sent = []
  const strict = {
    registered: (name) => known.has(name),
    restrict: (spec) => {
      const unknown = spec.deny.filter((name) => known.has(name) === false)
      if (unknown.length > 0) throw new Error(`tools.restrict() names unknown global tools: ${unknown.join(', ')}`)
      sent.push(spec)
    },
  }
  equal('only the registered tools are denied', restrictableDeny(strict, undefined, {}).join(','), 'write,edit,subagent')
  equal('a host with no registry says so', restrictableDeny({ restrict: () => {} }, undefined, {}), null)

  const { review } = harness()
  review.restrictTools({ id: 'child-1', ctx: { tools: strict } }, undefined)
  equal('a strict host receives one filtered call', sent.length, 1)
  equal('and the call is accepted, not thrown on', sent[0]?.deny?.includes('write'), true)
  equal('with nothing the host does not know', sent[0]?.deny?.some((name) => known.has(name) === false), false)
  const noRegistry = []
  review.restrictTools({ id: 'child-2', ctx: { tools: { restrict: (spec) => noRegistry.push(spec) } } }, undefined)
  equal('an unknown registry still gets the documented list', noRegistry[0]?.deny?.length, DENY_TOOLS.length)
}

{
  // Settling the child frees the conversation for the next review.
  let settle
  const result = new Promise((resolve) => { settle = resolve })
  const disposed = []
  const subagents = {
    startActivation: async (spec) => ({ result, dispose: async () => { disposed.push(spec.childId) } }),
    getProvider: () => ({ inheritsParentContext: false }),
  }
  const review = createGitReview({ rubric: () => 'RUBRIC', newId: () => 'child-x' })
  const started = await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyOverview })
  check('the review is running', review.isRunning('p1') === true, started.childId)
  settle({ ok: true })
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  check('settling clears the running entry', review.isRunning('p1') === false)
  check('and disposes the activation', disposed.includes('child-x'), JSON.stringify(disposed))
  const again = await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyOverview })
  equal('a new click after settling starts again', again.alreadyRunning, false)
}

{
  const { review } = harness()
  const subagents = {
    startActivation: async () => { throw new Error('host refused') },
    getProvider: () => ({ inheritsParentContext: false }),
  }
  const failed = await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyOverview })
  equal('a failing activation is reported', failed.code, 'START_FAILED')
  equal('and leaves nothing running', review.isRunning('p1'), false)
}

{
  // The plugin teardown must stop what is running.
  const aborted = []
  const stopped = []
  const review = createGitReview({ rubric: () => 'RUBRIC', newId: () => 'child-z' })
  const subagents = {
    startActivation: async (spec) => {
      spec.signal.addEventListener('abort', () => aborted.push(spec.childId))
      // The signal only cancels publication; a published child stops through
      // the host's own dispose handle.
      return { result: new Promise(() => {}), dispose: async () => stopped.push(spec.childId) }
    },
    getProvider: () => ({ inheritsParentContext: false }),
  }
  await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyOverview })
  review.dispose()
  check('dispose aborts the running child', aborted.includes('child-z'), JSON.stringify(aborted))
  check('and stops the published child through the host', stopped.includes('child-z'), JSON.stringify(stopped))
  equal('and empties the table', review.isRunning('p1'), false)
}

{
  // A review that outlives its budget must be stopped through the same handle.
  const stopped = []
  const review = createGitReview({ rubric: () => 'RUBRIC', newId: () => 'child-t', timeoutMs: 30 })
  const subagents = {
    startActivation: async () => ({ result: new Promise(() => {}), dispose: async () => stopped.push('child-t') }),
    getProvider: () => ({ inheritsParentContext: false }),
  }
  const started = await review.start({ agentId: 'p1', parent: { id: 'p1' }, subagents, cwd: '/r', readOverview: dirtyOverview })
  equal('the review starts', started.ok, true)
  await new Promise((resolve) => setTimeout(resolve, 90))
  check('the timeout stops the published child', stopped.includes('child-t'), JSON.stringify(stopped))
  equal('and frees the conversation slot', review.isRunning('p1'), false)
}

console.log(`${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
