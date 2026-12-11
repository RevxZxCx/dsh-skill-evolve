#!/usr/bin/env node
/**
 * The paid background reviewer and its four cost gates, plus the reflection
 * priority paths and the read-before-write guard. The model is a fake, the clock
 * is injected, and no real timer is allowed to expire: every cooldown is moved
 * by the clock or asserted on `gate()` directly.
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store, renderSkillFile } from '../packages/core/lib/index.js'
import { Config } from '../packages/skill-evolve/lib/config.js'
import { createTools } from '../packages/skill-evolve/lib/tools.js'
import { ReflectionPacer } from '../packages/skill-evolve/lib/reflection.js'
import {
  AUX_REVIEW_COOLDOWN_MS,
  AUX_REVIEW_FAILURE_COOLDOWN_MS,
  AUX_REVIEW_TIMEOUT_MS,
  AuxReviewer,
  MAX_AUX_INPUT_CHARS,
  MAX_AUX_REVIEWS_PER_DAY,
  digestHistory,
} from '../packages/skill-evolve/lib/aux-review.js'

let passed = 0
let failed = 0
const failures = []
function check(label, ok, detail) {
  if (ok === true) { passed += 1; return }
  failed += 1
  failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

const NOW = new Date('2026-12-12T00:00:00Z')
const EVENTS = [
  { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Always use the guarded path for this step.' }] } },
  { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'I will use the guarded path.' }] } } },
]
const PROPOSAL = {
  proposal: {
    name: 'aux-guard-skill',
    description: 'Use the guarded path for a step.',
    body: '1. Use the guarded path.',
    evidence: [{ class: 'user', quote: 'Always use the guarded path for this step.' }],
  },
}

async function makeAux(options = {}) {
  const root = options.root ?? await mkdtemp(join(tmpdir(), 'skill-v2-aux-'))
  process.env.DSH_HOME = root
  const skillRoot = join(root, 'skills')
  await mkdir(skillRoot, { recursive: true })
  const store = new Store({ root })
  const clock = { now: NOW.getTime() }
  const dispatched = []
  const prepared = []
  let answer = JSON.stringify(PROPOSAL)
  let finish = 'stop'
  let callGate = () => 'ok'
  const llm = {
    listProviders: () => [{ id: 'provider-a' }],
    listModels: async () => [{ id: 'model-a' }],
    prepareCall: async (config) => {
      prepared.push(config)
      return {
        config: { temperature: 0.3, topP: 0.9, provider: config.provider, model: config.model, maxTokens: config.maxTokens },
        stream: (input) => {
          dispatched.push(input)
          return (async function* stream() {
            if (callGate() !== 'ok') throw new Error(callGate())
            yield { type: 'text-delta', text: answer }
            yield { type: 'finish', reason: finish }
          })()
        },
      }
    },
  }
  const reviewer = new AuxReviewer({
    config: Config({ mode: 'suggest', maxCandidates: 20 }),
    store,
    service: (name) => name === 'llm' ? (options.noRoute === true ? undefined : llm) : undefined,
    eventsFor: () => EVENTS,
    sessionIdFor: () => 'session-aux',
    workspaceFor: () => root,
    skillRootFor: () => skillRoot,
    notifyChange: () => {},
    markSkillRead: () => {},
    now: () => clock.now,
    log: () => {},
  })
  return { root, skillRoot, store, clock, reviewer, dispatched, prepared, setAnswer: (value) => { answer = value }, setFinish: (value) => { finish = value }, setGate: (fn) => { callGate = fn } }
}

const candidatesOf = async (root) => {
  try { return JSON.parse(await readFile(join(root, 'candidates.json'), 'utf8')) } catch { return [] }
}

// --------------------------------------------------------------- constants --
check('the daily cap is 12', MAX_AUX_REVIEWS_PER_DAY === 12)
check('the cooldown is ten minutes', AUX_REVIEW_COOLDOWN_MS === 600_000)
check('the call timeout is twenty seconds', AUX_REVIEW_TIMEOUT_MS === 20_000)
check('the failure cooldown is one minute', AUX_REVIEW_FAILURE_COOLDOWN_MS === 60_000)
check('the history budget is twelve thousand characters', MAX_AUX_INPUT_CHARS === 12_000)

// ---------------------------------------------------------------- history --
{
  const events = []
  for (let index = 0; index < 30; index += 1) {
    events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: `message ${index} ${'z'.repeat(800)}` }] } })
  }
  const digestText = digestHistory(events)
  check('the digest is bounded by the input budget', digestText.length <= MAX_AUX_INPUT_CHARS, String(digestText.length))
  check('the digest keeps the newest lines verbatim', digestText.includes('message 29'))
  check('the digest drops the oldest lines first', digestText.includes('message 0 ') === false)

  const sources = [
    { kind: 'user', text: 'A real human correction.' },
    { kind: 'runtime-context', text: 'INJECTED runtime context' },
    { kind: 'agent-instructions', text: 'INJECTED agent instructions' },
    { kind: 'user-approval', text: 'INJECTED approval receipt' },
  ].map((row) => ({ type: 'user/message', data: { source: { kind: row.kind }, content: [{ type: 'text', text: row.text }] } }))
  sources.push({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'The assistant answer.' }] } } })
  const filtered = digestHistory(sources)
  check('the digest keeps a real human message', filtered.includes('A real human correction.'))
  check('the digest excludes host-injected messages', ['INJECTED runtime', 'INJECTED agent', 'INJECTED approval'].every((text) => filtered.includes(text) === false), filtered)
  check('the digest keeps assistant and tool material', filtered.includes('The assistant answer.'))
}

// --------------------------------------------------------- prepared dispatch --
{
  const ctx = await makeAux()
  const outcome = await ctx.reviewer.maybeRun({ agentId: 'session-aux', agent: {} })
  check('a gated review runs', outcome.ran === true && outcome.queued === true, JSON.stringify(outcome))
  check('the prepared call is dispatched once', ctx.dispatched.length === 1 && ctx.prepared.length === 1)
  const sent = ctx.dispatched[0]
  check('the prepared temperature survives verbatim', sent.temperature === 0.3, JSON.stringify(sent))
  check('the prepared topP survives verbatim', sent.topP === 0.9)
  check('the prepared provider and model survive verbatim', sent.provider === 'provider-a' && sent.model === 'model-a', JSON.stringify(sent))
  check('only messages, purpose and signal are added', Object.keys(sent).sort().join(',') === 'maxTokens,messages,model,provider,purpose,signal,temperature,topP', Object.keys(sent).sort().join(','))
  const queue = await candidatesOf(ctx.root)
  check('exactly one aux proposal is queued', queue.length === 1, String(queue.length))
  check('the row is attributed to aux-review', queue[0]?.sourceKind === 'aux-review' && queue[0]?.source === 'model', JSON.stringify(queue[0]))
  check('the row is pending and create-only', queue[0]?.stage === 'pending' && queue[0]?.kind === 'create', JSON.stringify(queue[0]))
  check('the row carries a digest and preview', typeof queue[0]?.digest === 'string' && typeof queue[0]?.previewDiff === 'string')
  await rm(ctx.root, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 4 gates --
{
  const ctx = await makeAux()
  // The cooldown consumes the first call; a second immediate attempt is refused
  // without touching the model.
  await ctx.reviewer.maybeRun({ agentId: 'session-aux', agent: {} })
  const before = ctx.dispatched.length
  const cooled = await ctx.reviewer.maybeRun({ agentId: 'session-aux', agent: {} })
  check('a second review inside ten minutes is refused', cooled.ran === false && cooled.reason === 'cooldown', JSON.stringify(cooled))
  check('the cooldown makes no model call', ctx.dispatched.length === before)
  ctx.clock.now += AUX_REVIEW_COOLDOWN_MS + 1
  const again = await ctx.reviewer.maybeRun({ agentId: 'session-aux', agent: {} })
  check('after the cooldown the call is allowed', again.ran === true, JSON.stringify(again))
  check('the duplicate is not queued twice', (await candidatesOf(ctx.root)).length === 1, String((await candidatesOf(ctx.root)).length))
  check('the duplicate is reported as already-pending', again.reason === 'already-pending', JSON.stringify(again))

  ctx.reviewer.todayCount = MAX_AUX_REVIEWS_PER_DAY
  check('the daily cap refuses', ctx.reviewer.gate() === 'daily-cap')
  ctx.reviewer.todayCount = 0
  ctx.reviewer.busy = true
  check('a busy reviewer refuses', ctx.reviewer.gate() === 'busy')
  ctx.reviewer.busy = false
  ctx.reviewer.noteFailure('test failure')
  check('a failure opens its own cooldown', ctx.reviewer.gate() === 'failure-cooldown')
  ctx.clock.now += AUX_REVIEW_FAILURE_COOLDOWN_MS + 1
  ctx.reviewer.lastRunAt = 0
  check('the failure cooldown expires', ctx.reviewer.gate() === 'ok', ctx.reviewer.gate())
  await rm(ctx.root, { recursive: true, force: true })
}

// ------------------------------------------------------- refusal fallbacks --
{
  const ctx = await makeAux({ noRoute: true })
  const noRoute = await ctx.reviewer.maybeRun({ agentId: 'session-aux', agent: {} })
  check('no route falls back without spending', noRoute.ran === false && noRoute.reason === 'no-route', JSON.stringify(noRoute))
  check('no route queues nothing', (await candidatesOf(ctx.root)).length === 0)
  await rm(ctx.root, { recursive: true, force: true })
}

{
  const ctx = await makeAux()
  ctx.setFinish({ kind: 'error', failure: { message: 'upstream 500' } })
  const failed = await ctx.reviewer.maybeRun({ agentId: 'session-aux', agent: {} })
  check('a failed aux call reports call-failed', failed.ran === false && failed.reason === 'call-failed', JSON.stringify(failed))
  check('the failure opens the gate', ctx.reviewer.gate() === 'failure-cooldown')
  check('nothing is queued on a failed call', (await candidatesOf(ctx.root)).length === 0)
  await rm(ctx.root, { recursive: true, force: true })
}

{
  const ctx = await makeAux()
  ctx.setAnswer('{"proposal":null}')
  const nothing = await ctx.reviewer.maybeRun({ agentId: 'session-aux', agent: {} })
  check('an honest nothing consumes the checkpoint', nothing.ran === true && nothing.queued === false && nothing.reason === 'no-proposal', JSON.stringify(nothing))
  check('an empty answer queues nothing', (await candidatesOf(ctx.root)).length === 0)
  await rm(ctx.root, { recursive: true, force: true })
}

// ------------------------------------------------- reflection priority paths --
{
  const pacer = new ReflectionPacer({ cadence: 3, minToolCalls: 1, maxPerSession: 2 })
  pacer.countHumanMessage('s')
  pacer.countToolCall('s')
  pacer.countToolError('s'); pacer.countToolError('s')
  pacer.noteTurnEnd('s', 'completed')
  const errors = pacer.evaluate('s', { extended: true, turnKind: 'completed' })
  check('two tool errors are a priority trigger', errors.due === true && errors.reason.includes('2 tool errors'), JSON.stringify(errors))

  const recovery = new ReflectionPacer({ cadence: 3, minToolCalls: 1, maxPerSession: 2 })
  recovery.countHumanMessage('s'); recovery.countToolCall('s'); recovery.noteTurnEnd('s', 'error')
  const failed = recovery.evaluate('s', { extended: true, turnKind: 'error' })
  check('a failed turn alone is not due', failed.due === false)
  recovery.countHumanMessage('s'); recovery.countToolCall('s'); recovery.noteTurnEnd('s', 'completed')
  const recovered = recovery.evaluate('s', { extended: true, turnKind: 'completed' })
  check('recovery after a failure is a priority trigger', recovered.due === true && recovered.reason.includes('recovered'), JSON.stringify(recovered))

  const activity = new ReflectionPacer({ cadence: 3, minToolCalls: 1, maxPerSession: 2 })
  activity.countHumanMessage('s')
  for (let index = 0; index < 10; index += 1) activity.countToolCall('s')
  activity.noteTurnEnd('s', 'completed')
  const counted = activity.evaluate('s', { extended: true, turnKind: 'completed' })
  check('ten tool iterations are an activity trigger', counted.due === true && counted.reason.includes('10 tool iterations'), JSON.stringify(counted))
  activity.markReflected('s')
  check('a reflection spends every trigger', activity.counter('s').toolIterationsSinceReflection === 0 && activity.counter('s').turnToolErrors === 0)
}

// ------------------------------------------------------- read-before-write --
{
  const root = await mkdtemp(join(tmpdir(), 'skill-v2-readfirst-'))
  process.env.DSH_HOME = root
  const skillRoot = join(root, 'skills')
  await mkdir(join(skillRoot, 'known-skill'), { recursive: true })
  await writeFile(join(skillRoot, 'known-skill', 'SKILL.md'), renderSkillFile({
    name: 'known-skill',
    description: 'A known skill.',
    body: 'Original body.',
    state: { 'evolved-stage': 'active', 'evolved-created': NOW.toISOString() },
  }), 'utf8')
  const store = new Store({ root })
  const events = [{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Always keep the guarded path.' }] } }]
  let read = false
  const tools = createTools({
    config: Config({ mode: 'suggest' }),
    store,
    eventsFor: () => events,
    sessionIdFor: () => 'session-read',
    workspaceFor: () => root,
    skillRootFor: () => skillRoot,
    loadQueue: async () => [],
    finalize: async () => ({ ok: false }),
    writeSkill: async () => {},
    applyLifecycle: async () => {},
    service: () => undefined,
    notifyChange: () => {},
    hasReadSkill: () => read,
  })
  const submit = tools.find((tool) => tool.name === 'skill_candidate_submit')
  const args = {
    name: 'known-skill',
    description: 'A known skill.',
    body: 'Rewritten from memory.',
    evidence: [{ class: 'user', quote: 'Always keep the guarded path.' }],
  }
  const refused = await submit.execute(args, { agent: { id: 'session-read' } })
  check('a blind full rewrite is refused', refused.ok === false && refused.code === 'read-first', JSON.stringify(refused))
  check('the refusal names the file to read', String(refused.error).includes('SKILL.md'), String(refused.error))
  read = true
  const allowed = await submit.execute(args, { agent: { id: 'session-read' } })
  check('after reading, the rewrite is accepted', allowed.ok === true, JSON.stringify(allowed).slice(0, 200))
  await rm(root, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  FAIL ${failure}`)
  process.exit(1)
}
