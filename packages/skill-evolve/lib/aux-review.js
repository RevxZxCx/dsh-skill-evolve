/**
 * The lightweight background review: one bounded model call at a checkpoint,
 * producing at most one candidate proposal for human approval.
 *
 * The main-session reflection hint is free but unreliable — the model may
 * ignore it, and a long turn's lessons scroll out of its working set. This
 * module is the second chance: when a checkpoint is due and the host has a
 * callable model route, it digests the recent history and asks a prepared call
 * for one structured proposal. The proposal goes through the *same* evidence
 * gate and the *same* serialized queue write as a foreground submit, lands in
 * `candidates.json` with `sourceKind: 'aux-review'`, and waits for a person.
 * Nothing is ever written to a skill file from here.
 *
 * Four hard cost gates, all module constants (no new config keys):
 *
 * - {@link MAX_AUX_REVIEWS_PER_DAY} calls per calendar day;
 * - {@link AUX_REVIEW_COOLDOWN_MS} between successful runs;
 * - {@link AUX_REVIEW_TIMEOUT_MS} per call, enforced with an AbortController;
 * - {@link AUX_REVIEW_FAILURE_COOLDOWN_MS} after any failure that reached the
 *   model, so a broken route cannot be retried on every turn end.
 *
 * When any gate refuses — or there is no route at all — the caller falls back
 * to the zero-cost main-session hint. The fallback is the contract, not an
 * error path: a machine without a callable model must behave exactly as it
 * did before this module existed.
 *
 * The prepared config is dispatched **unchanged**. `stream(options)` compares
 * provider/model/reasoningEffort/temperature/maxTokens/stop against the frozen
 * config `prepareCall` returned and throws `INVALID_PREPARED_CALL` on any
 * difference; this module spreads `call.config` and adds only messages,
 * purpose and signal, the same discipline `ui-evolve/lib/suggest.js` follows.
 *
 * @module dsh-skill-evolve/aux-review
 */

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  contentDigest,
  evaluateCrossSessionEvidence,
  isLive,
  lanesFromEvents,
  listOwnedSkills,
  readSkillFile,
  runGate,
  SKILL_FILE
} from '@revxz/dsh-evolve-core'
import { renderPreviewDiff } from './tools.js'

/** Successful aux reviews allowed per calendar day. */
export const MAX_AUX_REVIEWS_PER_DAY = 12

/** Minimum gap between two successful aux reviews. */
export const AUX_REVIEW_COOLDOWN_MS = 10 * 60 * 1000

/** Hard wall-clock budget for one aux call. */
export const AUX_REVIEW_TIMEOUT_MS = 20_000

/** Quiet period after a failed call, so a broken route is not hammered. */
export const AUX_REVIEW_FAILURE_COOLDOWN_MS = 60_000

/** Total characters of history one aux call may carry. */
export const MAX_AUX_INPUT_CHARS = 12_000

/** Recent messages kept verbatim; everything older is compressed. */
const AUX_TAIL_MESSAGES = 24

/** Output budget for the proposal call. */
const AUX_MAX_TOKENS = 2048

/** Same limits the foreground submit tool enforces. */
const MAX_BODY_CHARS = 24_000
const MAX_DESCRIPTION_CHARS = 280

/** Per-line caps inside the digest, so one huge tool result cannot eat it. */
const CALL_LINE_CHARS = 300
const RESULT_LINE_CHARS = 500

/**
 * The extraction instruction: the Hermes three-piece quality contract.
 *
 * Lessons, not narratives; an unresolved failure is a dead end, never a
 * workflow; a negative assertion must stay scoped to what was observed.
 */
const AUX_INSTRUCTION = [
  'You are reviewing one coding session to decide whether it taught a reusable procedure.',
  'Reply with ONE JSON object and nothing else: either',
  '{"proposal":{"name":"kebab-case-name","description":"one sentence","whenToUse":"one sentence","body":"the procedure","evidence":[{"class":"user|tool|action","quote":"verbatim quote from the history"}]}}',
  'or {"proposal":null} when nothing is worth saving. At most one proposal.',
  '',
  'Quality rules:',
  '- Write lessons, not narratives: imperative rules plus the reason each exists. No retelling of the session, no PR numbers, issue links or dates.',
  '- Failures and user corrections are first-class material: name the dead end and the way through.',
  '- NEVER package an unresolved failure as a reliable workflow. If the problem was not solved, propose null or record the dead end as a warning, not a procedure.',
  '- Beware negative assertions ("X never works") hardening into months of refusal: scope them to what was actually observed and say what to try instead.',
  '- Every evidence quote must be copied VERBATIM from the history below (a user sentence or a tool result). Quotes you invent are rejected.',
  '- Do not propose a skill that duplicates one already listed as owned below.'
].join('\n')

/**
 * Render one history event as a digest line, or `''` for plumbing events.
 *
 * @param {object} event - one session event.
 * @returns {string} the labelled line.
 */
function digestLine(event) {
  const data = event?.data
  if (data === undefined || data === null) return ''
  const contentText = (content) => Array.isArray(content)
    ? content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join(' ')
    : ''
  switch (event.type) {
    case 'user/message': {
      // Host-injected messages (agent-instructions, runtime-context,
      // user-approval, …) are noise, not human material; a missing source is
      // kept for test compatibility.
      const kind = data.source?.kind
      if (kind !== undefined && kind !== 'user') return ''
      const text = contentText(data.content)
      return text.length > 0 ? `[user:${kind ?? 'unknown'}] ${text}` : ''
    }
    case 'assistant/message': {
      const text = contentText(data.message?.content)
      return text.length > 0 ? `[assistant] ${text}` : ''
    }
    case 'tool/call': {
      const args = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? '')
      return `[tool call] ${data.name ?? '?'} ${args.slice(0, CALL_LINE_CHARS)}`
    }
    case 'tool/result': {
      const text = contentText(data.message?.content)
      if (text.length === 0) return ''
      const flag = data.message?.isError === true ? ' ERROR' : ''
      return `[tool result${flag}] ${text.slice(0, RESULT_LINE_CHARS)}`
    }
    default:
      return ''
  }
}

/**
 * Build the bounded history digest: tail-24 messages verbatim, earlier
 * material compressed, total at most {@link MAX_AUX_INPUT_CHARS} characters.
 *
 * The tail is kept whole because the evidence gate checks quotes against the
 * real events: a quote from the recent past must survive the digest verbatim
 * or the model cannot cite it. Older material is compressed to first lines —
 * context for the lesson, not citable evidence.
 *
 * @param {Array<object>} events - the session's events.
 * @returns {string} the digest text.
 */
export function digestHistory(events) {
  const lines = []
  for (const event of Array.isArray(events) ? events : []) {
    const line = digestLine(event)
    if (line.length > 0) lines.push(line)
  }
  const tail = lines.slice(-AUX_TAIL_MESSAGES)
  const earlier = lines.slice(0, Math.max(0, lines.length - AUX_TAIL_MESSAGES))
  const compressed = earlier.map((line) => line.slice(0, 120)).join('\n').slice(0, 2000)
  let text = (compressed.length > 0 ? `EARLIER (compressed):\n${compressed}\n\n` : '')
    + `RECENT (verbatim):\n${tail.join('\n')}`
  if (text.length > MAX_AUX_INPUT_CHARS) {
    // Trim the compressed head first, then the oldest tail lines, so the most
    // recent citable material is the last thing sacrificed.
    const recent = `RECENT (verbatim):\n${tail.join('\n')}`
    text = recent.length <= MAX_AUX_INPUT_CHARS
      ? recent
      : recent.slice(recent.length - MAX_AUX_INPUT_CHARS)
  }
  return text
}

/**
 * Extract the first JSON object from a model answer.
 *
 * Tolerates a code fence and prose around the object; refuses anything that
 * is not one parseable object.
 *
 * @param {string} text - the raw answer.
 * @returns {object | undefined} the parsed object.
 */
function parseProposal(text) {
  if (typeof text !== 'string') return undefined
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) return undefined
  try {
    const value = JSON.parse(text.slice(start, end + 1))
    return value !== null && typeof value === 'object' && Array.isArray(value) === false ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * Collect text and finish reason from the host's chunk stream.
 *
 * Own copy rather than an import: `ui-evolve` sits *above* this package in the
 * dependency direction, and importing it here would invert the seam.
 *
 * @param {AsyncIterable<any>} stream - the host's chunk stream.
 * @param {AbortSignal} signal - cancellation.
 * @returns {Promise<{text: string, finish: any}>} the joined text and finish.
 */
async function collectText(stream, signal) {
  let text = ''
  let finish
  for await (const chunk of stream) {
    signal?.throwIfAborted()
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    else if (chunk?.type === 'finish') finish = chunk.reason
  }
  return { text, finish }
}

/**
 * The gated background reviewer. One instance per plugin mount.
 */
export class AuxReviewer {
  /**
   * @param {object} deps - collaborators.
   * @param {object} deps.config - plugin config (reads `mode`).
   * @param {object} deps.store - the serialized store.
   * @param {(name: string) => any} deps.service - service probe.
   * @param {(agent: any) => Array<object>} deps.eventsFor - session events.
   * @param {(agent: any) => string} deps.sessionIdFor - session id.
   * @param {(agent: any) => string} deps.workspaceFor - workspace path.
   * @param {(agent: any) => string} deps.skillRootFor - skill root.
   * @param {() => void} [deps.notifyChange] - queue-change signal.
   * @param {(agentId: string, name: string) => void} [deps.markSkillRead] - read-before-write preload.
   * @param {(...parts: any[]) => void} [deps.log] - logger sink.
   * @param {() => number} [deps.now] - clock override for tests.
   */
  constructor(deps) {
    this.deps = deps
    this.log = deps.log ?? (() => {})
    this.now = deps.now ?? (() => Date.now())
    this.day = ''
    this.todayCount = 0
    this.lastRunAt = 0
    this.lastFailureAt = 0
    this.busy = false
  }

  /**
   * Which gate refuses right now, or `'ok'`.
   *
   * @returns {'ok'|'busy'|'daily-cap'|'cooldown'|'failure-cooldown'} the gate verdict.
   */
  gate() {
    if (this.busy === true) return 'busy'
    const now = this.now()
    const day = new Date(now).toISOString().slice(0, 10)
    if (day !== this.day) {
      this.day = day
      this.todayCount = 0
    }
    if (this.todayCount >= MAX_AUX_REVIEWS_PER_DAY) return 'daily-cap'
    if (now - this.lastFailureAt < AUX_REVIEW_FAILURE_COOLDOWN_MS) return 'failure-cooldown'
    if (now - this.lastRunAt < AUX_REVIEW_COOLDOWN_MS) return 'cooldown'
    return 'ok'
  }

  /**
   * Find a callable route in the host's model catalogue.
   *
   * Walks every provider rather than trusting the first: a provider registers
   * as soon as its adapter activates, and on this host several advertise no
   * model the account may call.
   *
   * @param {AbortSignal} signal - cancellation.
   * @returns {Promise<{provider: string, model: string} | undefined>} the route.
   */
  async resolveRoute(signal) {
    const llm = this.deps.service('llm')
    if (llm === undefined || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return undefined
    let providers
    try {
      providers = llm.listProviders()
    } catch {
      return undefined
    }
    if (Array.isArray(providers) === false) return undefined
    for (const entry of providers) {
      signal?.throwIfAborted()
      if (entry === null || typeof entry !== 'object') continue
      const id = typeof entry.id === 'string' ? entry.id : typeof entry.provider === 'string' ? entry.provider : ''
      if (id.length === 0) continue
      let models
      try {
        models = await llm.listModels(id)
      } catch {
        continue
      }
      signal?.throwIfAborted()
      if (Array.isArray(models) === false || models.length === 0) continue
      const chosen = models[0]
      if (typeof chosen?.id === 'string' && chosen.id.length > 0) return { provider: id, model: chosen.id }
    }
    return undefined
  }

  /**
   * Remember a failure that reached the model, opening the failure cooldown.
   *
   * @param {string} reason - what went wrong, for the log.
   * @returns {void}
   */
  noteFailure(reason) {
    this.lastFailureAt = this.now()
    this.log(`aux review failed: ${reason}`)
  }

  /**
   * Run one gated review for a due checkpoint.
   *
   * Never throws: every refusal is a `{ ran: false, reason }` the caller
   * answers with the zero-cost main-session hint. `ran: true` means the call
   * completed and the checkpoint is consumed — whether or not a proposal was
   * queued (a honest `null` answer is a successful reflection).
   *
   * @param {object} input - run input.
   * @param {string} input.agentId - the session.
   * @param {any} input.agent - the agent object.
   * @returns {Promise<{ran: boolean, reason: string, queued?: boolean, name?: string}>} the outcome.
   */
  async maybeRun({ agentId, agent }) {
    if (this.deps.config.mode === 'off') return { ran: false, reason: 'off' }
    const gate = this.gate()
    if (gate !== 'ok') return { ran: false, reason: gate }
    const llm = this.deps.service('llm')
    if (llm === undefined || typeof llm.prepareCall !== 'function') return { ran: false, reason: 'no-route' }

    const events = this.deps.eventsFor(agent)
    if (Array.isArray(events) === false || events.length === 0) return { ran: false, reason: 'no-history' }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), AUX_REVIEW_TIMEOUT_MS)
    this.busy = true
    try {
      const route = await this.resolveRoute(controller.signal)
      if (route === undefined) return { ran: false, reason: 'no-route' }

      const owned = await this.ownedNames(agent)
      const digest = digestHistory(events)
      const prompt = [
        AUX_INSTRUCTION,
        '',
        owned.length > 0 ? `Owned skills (do not duplicate):\n${owned.join('\n')}` : 'Owned skills: none.',
        '',
        'SESSION HISTORY:',
        digest
      ].join('\n')

      const call = await llm.prepareCall(
        { provider: route.provider, model: route.model, maxTokens: AUX_MAX_TOKENS },
        controller.signal
      )
      // Dispatched exactly as prepared — see the module doc. Only messages,
      // purpose and signal are added; the frozen config fields pass through.
      const { text, finish } = await collectText(call.stream({
        ...call.config,
        messages: [{
          role: 'user',
          content: [{ type: 'text', text: prompt }],
          source: { kind: 'dsh-skill-evolve-aux-review' }
        }],
        purpose: 'skill-evolve-aux-review',
        signal: controller.signal
      }), controller.signal)

      const finishKind = typeof finish === 'string' ? finish : (finish?.kind ?? '')
      if (finishKind !== '' && /length|max[_-]?tokens|truncat/i.test(finishKind)) {
        this.noteFailure(`truncated at the token budget (finish: ${finishKind})`)
        return { ran: false, reason: 'truncated' }
      }
      if (finish?.kind === 'error' || finish?.kind === 'aborted') {
        this.noteFailure(finish?.failure?.message ?? finishKind)
        return { ran: false, reason: 'call-failed' }
      }

      const parsed = parseProposal(text)
      const proposal = parsed?.proposal
      if (proposal === null || proposal === undefined) {
        // A honest "nothing worth saving" — the checkpoint is consumed.
        this.lastRunAt = this.now()
        this.todayCount += 1
        return { ran: true, reason: 'no-proposal', queued: false }
      }
      const queued = await this.queueProposal({ proposal, agent, agentId, events })
      this.lastRunAt = this.now()
      this.todayCount += 1
      if (queued.ok === false) {
        this.log(`aux review proposal refused: ${queued.code}`)
        return { ran: true, reason: queued.code, queued: false }
      }
      return { ran: true, reason: 'queued', queued: true, name: queued.name }
    } catch (error) {
      const timedOut = controller.signal.aborted
      this.noteFailure(timedOut ? 'timed out' : (error?.message ?? String(error)))
      return { ran: false, reason: timedOut ? 'timeout' : 'call-failed' }
    } finally {
      clearTimeout(timer)
      this.busy = false
    }
  }

  /**
   * Names and descriptions of the skills this plugin owns, for the prompt.
   *
   * @param {any} agent - the agent whose root to read.
   * @returns {Promise<string[]>} one line per owned skill.
   */
  async ownedNames(agent) {
    try {
      const root = this.deps.skillRootFor(agent)
      const skills = await listOwnedSkills(root)
      return skills.slice(0, 40).map((skill) => `- ${skill.name}`)
    } catch {
      return []
    }
  }

  /**
   * Validate one proposal through the evidence gate and queue it.
   *
   * The record carries the same fields a foreground submit writes, plus
   * `sourceKind: 'aux-review'` and the cross-session evidence computed at
   * enqueue time. Duplicate and queue-full refusals mirror the submit tool.
   *
   * @param {object} input - proposal input.
   * @param {object} input.proposal - the parsed proposal.
   * @param {any} input.agent - the agent.
   * @param {string} input.agentId - the session.
   * @param {Array<object>} input.events - the session events.
   * @returns {Promise<{ok: boolean, code?: string, name?: string}>} the outcome.
   */
  async queueProposal({ proposal, agent, agentId, events }) {
    const name = String(proposal?.name ?? '').trim()
    const description = String(proposal?.description ?? '').trim()
    const body = String(proposal?.body ?? '').trim()
    if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) === false) return { ok: false, code: 'bad-name' }
    if (description.length === 0 || description.length > MAX_DESCRIPTION_CHARS) return { ok: false, code: 'bad-description' }
    if (body.length === 0 || body.length > MAX_BODY_CHARS) return { ok: false, code: 'bad-body' }
    if (Array.isArray(proposal?.evidence) === false || proposal.evidence.length === 0) return { ok: false, code: 'no-evidence' }

    const gate = runGate({ evidence: proposal.evidence, lanes: lanesFromEvents(events) })
    if (gate.survived.length === 0 || gate.authoritative !== true) return { ok: false, code: 'no-verified-evidence' }

    // Aux proposals create; a revision needs the read-before-write discipline
    // the foreground tool enforces, which a background call cannot honour.
    const root = this.deps.skillRootFor(agent)
    const existing = await readSkillFile(join(root, name, SKILL_FILE)).catch(() => undefined)
    if (existing !== undefined) return { ok: false, code: 'name-exists' }

    const now = new Date().toISOString()
    const sessionId = this.deps.sessionIdFor(agent)
    const crossSessionEvidence = await evaluateCrossSessionEvidence({
      name,
      description,
      whenToUse: typeof proposal.whenToUse === 'string' ? proposal.whenToUse : undefined,
      sourceSession: sessionId
    }).catch(() => undefined)
    const record = {
      id: randomUUID(),
      name,
      kind: 'create',
      operation: 'create',
      description,
      whenToUse: typeof proposal.whenToUse === 'string' && proposal.whenToUse.trim().length > 0 ? proposal.whenToUse.trim() : undefined,
      body,
      evidence: gate.survived,
      droppedEvidence: gate.dropped,
      sessionId,
      verifiedAt: now,
      verifiedInSession: sessionId,
      workspace: this.deps.workspaceFor(agent),
      createdAt: now,
      source: 'model',
      sourceKind: 'aux-review',
      stage: 'pending',
      ...(crossSessionEvidence === undefined ? {} : { crossSessionEvidence })
    }
    record.digest = contentDigest(record)
    record.previewDiff = renderPreviewDiff({ name, before: '', after: body })

    const appended = await this.deps.store.mutateCandidates(async (queue) => {
      const blocking = queue.find((entry) => entry.name === name && isLive(entry) && (entry.stage ?? 'pending') === 'pending')
      if (blocking !== undefined) return { result: { ok: false, code: 'already-pending' } }
      const live = queue.filter((entry) => isLive(entry) && (entry.stage ?? 'pending') === 'pending').length
      if (live >= this.deps.config.maxCandidates) return { result: { ok: false, code: 'queue-full' } }
      return { candidates: [...queue, record], result: { ok: true } }
    })
    if (appended.ok === false) return appended
    await this.deps.store.record({ at: now, actor: 'model', action: 'propose', skill: name, sessionId, evidence: record.evidence.length, sourceKind: 'aux-review' })
    // The aux call read the proposal's target name against the live root; a
    // foreground revision of it in this session starts from known bytes.
    this.deps.markSkillRead?.(agentId, name)
    this.deps.notifyChange?.()
    this.log(`aux review queued ${name} (${gate.survived.length} quotes)`)
    return { ok: true, name }
  }
}