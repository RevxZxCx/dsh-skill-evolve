/**
 * Skill lifecycle: promotion, decay, inversion, and retirement.
 *
 * The premise of this module is that **growth is not the problem, rot is**. A
 * catalog that only grows becomes a set of unverified lenses: every
 * `description` rides in the system prompt and colours how the model reads
 * every later task, and nothing ever checks whether a given lens still helps.
 * So a skill carries its own evidence of usefulness, and the numbers decide
 * what happens to it:
 *
 * ```
 * unverified ──(uses ≥ promoteAfterUses)──► active
 *                                              │
 *              ┌──(harmful ≥ invert)──► inverted (kept as a warning)
 *              └──(no validation for staleAfterDays)──► stale
 * ```
 *
 * A harmful rule is **not deleted**. It becomes an anti-pattern — a warning
 * that names the failure it caused. Deleting it would make a future agent
 * re-discover the same mistake; inverting it teaches the next session what to
 * avoid, which is worth more than the original rule was.
 *
 * Decay uses a 90-day half-life on the *validation* timestamp, and a harmful
 * report weighs four times a helpful one. Both numbers come from `cass-memory`,
 * which arrived at them empirically.
 *
 * @module dsh-skill-evolve/lifecycle
 */

/** Days after which an unvalidated skill is reported stale. */
export const HALF_LIFE_DAYS = 90

/** Weight of one harmful report relative to one helpful report. */
export const HARMFUL_WEIGHT = 4

/** Multiplier each maturity tier applies to the raw evidence score. */
export const MATURITY_MULTIPLIERS = /** @type {const} */ ({
  candidate: 0.5,
  established: 1.0,
  proven: 1.5,
  deprecated: 0
})

/**
 * Decayed net evidence an implicit harm must exceed before it may override
 * explicit human feedback (cass `HARM_OVERRIDE_MARGIN`).
 */
export const HARM_OVERRIDE_MARGIN = 1.0

/**
 * When one turn used more than this many skills, an observed failure is never
 * attributed as harm to any of them (cass `AUTO_GRADE_BLAST_RADIUS`): the
 * blast radius of a wrong blame is the whole loaded set.
 */
export const AUTO_GRADE_BLAST_RADIUS = 8

/** The lifecycle stages a skill can occupy. */
export const STAGES = /** @type {const} */ (['unverified', 'active', 'stale', 'inverted'])

/**
 * Compute the confidence score for one skill.
 *
 * The score is `net evidence × recency`, where recency halves every
 * {@link HALF_LIFE_DAYS} since the last validation. A skill nobody has
 * confirmed in half a year is worth half as much as one confirmed today,
 * which is exactly the intent: absence of re-confirmation is weak evidence
 * of continuing usefulness.
 *
 * @param {object} state - the lifecycle state.
 * @param {number} [state.helpful] - helpful reports.
 * @param {number} [state.harmful] - harmful reports.
 * @param {string} [state.validated] - ISO timestamp of the last validation.
 * @param {Date} [now] - reference time.
 * @returns {number} a non-negative confidence score.
 */
export function confidence(state, now = new Date()) {
  const helpful = Math.max(0, Number(state.helpful ?? 0))
  const harmful = Math.max(0, Number(state.harmful ?? 0))
  const net = helpful - harmful * HARMFUL_WEIGHT
  if (net <= 0) return 0
  const ageDays = ageInDays(state.validated, now)
  const decay = Math.pow(0.5, ageDays / HALF_LIFE_DAYS)
  return net * decay
}

/**
 * Compute how many whole days have passed since an ISO timestamp.
 *
 * @param {string | undefined} timestamp - ISO timestamp.
 * @param {Date} now - reference time.
 * @returns {number} whole days; `Infinity` when the timestamp is unusable.
 */
export function ageInDays(timestamp, now = new Date()) {
  if (typeof timestamp !== 'string' || timestamp.length === 0) return Number.POSITIVE_INFINITY
  const parsed = Date.parse(timestamp)
  if (!Number.isFinite(parsed)) return Number.POSITIVE_INFINITY
  const delta = now.getTime() - parsed
  if (delta <= 0) return 0
  return delta / 86_400_000
}

/**
 * Decide the next stage for one skill.
 *
 * Pure: it reads the state and the configuration and returns a decision, so
 * every branch is testable without touching the filesystem.
 *
 * @param {object} input - decision input.
 * @param {object} input.state - current lifecycle state.
 * @param {number} input.promoteAfterUses - uses needed to leave `unverified`.
 * @param {number} input.invertAfterHarmful - harmful reports that trigger inversion.
 * @param {number} input.staleAfterDays - validation age that triggers `stale`.
 * @param {Date} [input.now] - reference time.
 * @returns {{stage: string, changed: boolean, reason: string}} the decision.
 */
export function decideStage(input) {
  const state = input.state
  const now = input.now ?? new Date()
  const uses = Number(state.uses ?? 0)
  const harmful = Number(state.harmful ?? 0)
  const current = String(state.stage ?? 'unverified')

  if (current === 'inverted') {
    return { stage: 'inverted', changed: false, reason: 'inverted skills stay inverted until rewritten' }
  }
  if (harmful >= input.invertAfterHarmful) {
    return {
      stage: 'inverted',
      changed: current !== 'inverted',
      reason: `${harmful} harmful reports reached the inversion threshold of ${input.invertAfterHarmful}`
    }
  }
  if (uses >= input.promoteAfterUses && (current === 'unverified' || current === 'stale')) {
    return {
      stage: 'active',
      changed: true,
      reason: `${uses} successful uses reached the promotion threshold of ${input.promoteAfterUses}`
    }
  }
  if (current === 'active') {
    const age = ageInDays(state.validated, now)
    if (age >= input.staleAfterDays) {
      return {
        stage: 'stale',
        changed: true,
        reason: `no validation for ${Math.floor(age)} days, past the ${input.staleAfterDays}-day threshold`
      }
    }
  }
  return { stage: current, changed: false, reason: 'no transition applies' }
}

/**
 * Build the frontmatter state block for a skill file.
 *
 * @param {object} state - the lifecycle state.
 * @param {object} [overrides] - fields to force.
 * @returns {Record<string, string|number>} frontmatter fields.
 */
export function stateToFrontmatter(state, overrides = {}) {
  const merged = { ...state, ...overrides }
  return {
    'evolved-id': String(merged.id ?? ''),
    'evolved-stage': String(merged.stage ?? 'unverified'),
    'evolved-created': String(merged.created ?? ''),
    'evolved-uses': Number(merged.uses ?? 0),
    'evolved-helpful': Number(merged.helpful ?? 0),
    'evolved-harmful': Number(merged.harmful ?? 0),
    'evolved-validated': String(merged.validated ?? ''),
    'evolved-evidence': String(merged.evidence ?? '')
  }
}

/**
 * Rewrite a skill body as an anti-pattern warning.
 *
 * The original instructions are preserved under a collapsed section rather
 * than deleted: the warning is only trustworthy if a reader can see what it
 * is warning about.
 *
 * @param {object} input - rewrite input.
 * @param {string} input.name - skill name.
 * @param {string} input.originalBody - the instructions as originally written.
 * @param {number} input.harmful - how many harmful reports triggered this.
 * @returns {string} the replacement body.
 */
export function invertBody(input) {
  // Inverting is not a one-shot event: a skill that is already inverted keeps
  // receiving harmful reports, and each one rewrites the file. Re-wrapping the
  // body each time nested one warning inside another, so after five reports the
  // file opened with five stacked PITFALL blocks and the instructions sat at the
  // bottom of a growing pile. Unwrap first, then wrap once more with the new
  // count — that keeps both the count and the single layer correct.
  const original = unwrapInverted(input.originalBody)
  return [
    `> **PITFALL — do not follow this skill as written.**`,
    `>`,
    `> It was reported harmful ${input.harmful} time${input.harmful === 1 ? '' : 's'}. The instructions below`,
    `> led to a worse outcome than the obvious alternative. Read them as a list of`,
    `> things to avoid, not as a procedure to follow. If you can identify the defect,`,
    `> rewrite this skill rather than deleting it: a named failure is worth more than`,
    `> an empty slot.`,
    ``,
    `# ${input.name} — retired instructions`,
    ``,
    original.trim()
  ].join('\n')
}

/**
 * Strip one layer of the inversion wrapper, if present.
 *
 * The marker is the `# <name> — retired instructions` heading, not the PITFALL
 * block: a person editing the warning prose by hand should not be able to turn
 * the next harmful report into a second nested copy.
 *
 * @param {string} body - a skill body, inverted or not.
 * @returns {string} the body without one wrapper layer.
 */
export function unwrapInverted(body) {
  const text = String(body ?? '')
  const marker = /^# .+ — retired instructions\n\n/
  const at = text.search(/\n# .+ — retired instructions\n\n/)
  if (at === -1) return marker.test(text) ? text.replace(marker, '') : text
  return text.slice(at + 1).replace(marker, '')
}

/**
 * Normalize a registry record's feedback into a timestamped event list.
 *
 * Records written before event-level feedback carry only integer counters.
 * They are synthesized into weight-1 events stamped at the last validation
 * (or creation), so the decay math treats them exactly like the old
 * `confidence()` did: one lump sum aging from `validated`.
 *
 * @param {object} record - registry entry.
 * @returns {Array<{id?: string, at?: string, verdict: string, source?: string, weight: number, note?: string, key?: string}>} events.
 */
export function feedbackEventsOf(record) {
  if (Array.isArray(record.feedbackEvents) && record.feedbackEvents.length > 0) {
    return record.feedbackEvents.filter(
      (event) => typeof event === 'object' && event !== null &&
        (event.verdict === 'helpful' || event.verdict === 'harmful')
    )
  }
  const at = typeof record.validated === 'string' && record.validated.length > 0
    ? record.validated
    : record.created
  const events = []
  const helpful = Math.max(0, Math.floor(Number(record.helpful ?? 0)))
  const harmful = Math.max(0, Math.floor(Number(record.harmful ?? 0)))
  for (let index = 0; index < helpful; index += 1) {
    events.push({ at, verdict: 'helpful', source: 'legacy', weight: 1 })
  }
  for (let index = 0; index < harmful; index += 1) {
    events.push({ at, verdict: 'harmful', source: 'legacy', weight: 1 })
  }
  return events
}

/**
 * Sum feedback per verdict with a 90-day half-life applied to *each event*.
 *
 * Per-event decay is the point: three helpful reports spread over a year are
 * not the same evidence as three from this week, and a single ancient harmful
 * report should not condemn a skill forever.
 *
 * @param {object} record - registry entry (event-level or legacy integers).
 * @param {Date} [now] - reference time.
 * @returns {{helpful: number, harmful: number}} decayed sums.
 */
export function decayedFeedback(record, now = new Date()) {
  let helpful = 0
  let harmful = 0
  for (const event of feedbackEventsOf(record)) {
    const weight = Number.isFinite(Number(event.weight)) ? Math.max(0, Number(event.weight)) : 1
    const decay = Math.pow(0.5, ageInDays(event.at, now) / HALF_LIFE_DAYS)
    if (event.verdict === 'helpful') helpful += weight * decay
    else harmful += weight * decay
  }
  return { helpful, harmful }
}

/**
 * Place a skill on the maturity ladder.
 *
 * `candidate` is the zero-evidence tier, not a punishment: a new skill with
 * no feedback is unproven, and the ladder must never read "no reports" as
 * "bad". `deprecated` needs both a ratio and a minimum sample so one stray
 * harmful click cannot retire a skill.
 *
 * @param {object} record - registry entry.
 * @param {Date} [now] - reference time.
 * @returns {'candidate'|'established'|'proven'|'deprecated'} the tier.
 */
export function calculateMaturity(record, now = new Date()) {
  const events = feedbackEventsOf(record)
  const total = events.length
  const harmfulCount = events.filter((event) => event.verdict === 'harmful').length
  const harmfulRatio = total > 0 ? harmfulCount / total : 0
  if (harmfulRatio > 0.3 && total >= 3) return 'deprecated'
  if (total < 3) return 'candidate'
  const decayed = decayedFeedback(record, now)
  if (decayed.helpful >= 3 && harmfulRatio <= 0.1) return 'proven'
  return 'established'
}

/**
 * Event-level evidence score: `(decayedHelpful − 4·decayedHarmful) × maturity`.
 *
 * Signed on purpose: a negative score is the demotion signal, and clamping
 * here would hide it from ranking. Display layers clamp if they want to.
 *
 * @param {object} record - registry entry.
 * @param {Date} [now] - reference time.
 * @returns {number} the effective score.
 */
export function effectiveScore(record, now = new Date()) {
  const decayed = decayedFeedback(record, now)
  const raw = decayed.helpful - HARMFUL_WEIGHT * decayed.harmful
  return raw * MATURITY_MULTIPLIERS[calculateMaturity(record, now)]
}

/**
 * Confidence for display: the effective score, floored at zero.
 *
 * @param {object} record - registry entry.
 * @param {Date} [now] - reference time.
 * @returns {number} non-negative confidence.
 */
export function computeConfidence(record, now = new Date()) {
  return Math.max(0, effectiveScore(record, now))
}

/**
 * Bounded search multiplier from feedback: `1 + 0.1·(n/(n+3))·tanh(net/4)`.
 *
 * Bounded in `[0.9, 1.1]` so feedback breaks ties between equally relevant
 * skills but can never outrank relevance itself. `n/(n+3)` damps small
 * samples; pinned skills get at least 1.1 — a person's explicit vote is not
 * subject to sample-size doubt.
 *
 * @param {object} record - registry entry.
 * @param {Date} [now] - reference time.
 * @returns {number} multiplier in `[0.9, 1.1]`.
 */
export function feedbackMultiplier(record, now = new Date()) {
  const events = feedbackEventsOf(record)
  const n = events.length
  const decayed = decayedFeedback(record, now)
  const net = decayed.helpful - decayed.harmful
  const value = 1 + 0.1 * (n / (n + 3)) * Math.tanh(net / 4)
  return record.pinned === true ? Math.max(value, 1.1) : value
}

/**
 * Grade a finished observation window into implicit feedback, with guards.
 *
 * Only unambiguous outcomes produce events: `no-error` is weak positive
 * evidence, `errors` is weak negative evidence, and `retried`/`unobserved`
 * say nothing. Harm is refused outright when the turn loaded more than
 * {@link AUTO_GRADE_BLAST_RADIUS} skills (the failure cannot be attributed),
 * or when explicit decayed evidence already favours the skill by
 * {@link HARM_OVERRIDE_MARGIN} (a machine guess does not overrule a person).
 *
 * @param {string} outcome - one of `OUTCOMES` from outcome.js.
 * @param {object} [context] - attribution context.
 * @param {number} [context.skillsUsedCount] - skills loaded in the observed turn.
 * @param {object} [context.record] - the skill's registry entry, for the override margin.
 * @param {Date} [context.now] - reference time.
 * @returns {{verdict: 'helpful'|'harmful', weight: number, reason: string}|undefined} the event, or nothing.
 */
export function scoreImplicitOutcome(outcome, context = {}) {
  const skillsUsedCount = Number(context.skillsUsedCount ?? 1)
  if (outcome === 'no-error') {
    return { verdict: 'helpful', weight: 0.5, reason: 'outcome:no-error' }
  }
  if (outcome !== 'errors') return undefined
  if (skillsUsedCount > AUTO_GRADE_BLAST_RADIUS) return undefined
  if (context.record !== undefined) {
    const decayed = decayedFeedback(context.record, context.now ?? new Date())
    if (decayed.helpful - decayed.harmful >= HARM_OVERRIDE_MARGIN) return undefined
  }
  return { verdict: 'harmful', weight: 0.5, reason: 'outcome:errors' }
}

/**
 * Render a one-line summary of a skill's health for human-facing output.
 *
 * @param {object} state - the lifecycle state.
 * @param {Date} [now] - reference time.
 * @returns {string} e.g. `active · 7 uses · confidence 1.4`.
 */
export function summarize(state, now = new Date()) {
  const score = confidence(state, now)
  return [
    String(state.stage ?? 'unverified'),
    `${Number(state.uses ?? 0)} uses`,
    Number(state.harmful ?? 0) > 0 ? `${Number(state.harmful)} harmful` : undefined,
    `confidence ${score.toFixed(1)}`
  ].filter((part) => part !== undefined).join(' · ')
}
