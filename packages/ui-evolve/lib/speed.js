/**
 * How fast the model is writing right now.
 *
 * The host reports output speed as one number for the whole session
 * (`decodeTokens / decodeMs`, summed over every step that reported usage), which
 * is the right number for "how did this conversation go" and the wrong number
 * for "is it moving right now": by the twentieth turn it is mostly describing
 * the first nineteen. This module answers the second question and deliberately
 * never falls back to that session average.
 *
 * Nothing in the event stream carries a live token count. A `usage` chunk
 * arrives once, after `message_stop`, which is exactly when the interesting part
 * is over. So the only way to say anything *during* generation is to count what
 * has arrived and convert it.
 *
 * What follows from those two facts:
 *
 *   1. every decode delta — text, reasoning and tool-call arguments alike —
 *      records (timestamp, estimated tokens) in a short window, and the speed is
 *      the window's tokens over a **fixed** span rather than over the distance to
 *      the oldest mark still inside it. Dividing by "how far back the oldest
 *      surviving mark is" is what made the old reading collapse: one mark sliding
 *      out of the window shrank the divisor from two seconds to the floor and
 *      multiplied the number by three;
 *   2. the estimate is **linear** in characters, so the same text delivered in
 *      one chunk or in fifty estimates the same number of tokens. Rounding each
 *      chunk up on its own made the estimate a function of how the network
 *      happened to slice the stream;
 *   3. the reading is smoothed with a time-weighted EWMA that only advances when
 *      a delta actually arrives, so a pause freezes the number instead of
 *      decaying it into a fake slowdown;
 *   4. when the real `usage` lands, the ratio between the provider's count and
 *      ours is folded in slowly (an EWMA of its own, inside a narrow band) and
 *      reset whenever the model changes — one odd turn can no longer redefine
 *      every later reading.
 *
 * @module @revxz/dsh-ui-evolve/speed
 */

/**
 * How much recent history the sliding window keeps.
 *
 * Two seconds is long enough that the number does not jump with every delta (a
 * delta arrives every few milliseconds) and short enough that it answers "now"
 * rather than "a moment ago".
 */
const WINDOW_MS = 2000

/**
 * The shortest span a reading may be divided by.
 *
 * The first delta of a message has zero elapsed time behind it, and dividing one
 * token by three milliseconds reports three hundred tokens a second. The window
 * cannot be trusted until it has something in it, so the divisor starts here and
 * reaches `WINDOW_MS` as the step goes on. Without this the number on screen is
 * wildly high for the first fraction of every message — which is the one moment a
 * person is most likely to look.
 */
const MIN_SPAN_MS = 800

/**
 * How long after the last delta a step still counts as live.
 *
 * Longer than the window on purpose: a model pauses between paragraphs and while
 * a tool call is assembled, and a badge that dropped to "nothing" after two
 * seconds of silence would blink out in the middle of every reply.
 */
const ACTIVE_TIMEOUT_MS = 2500

/**
 * Time constant of the smoothing applied to live readings.
 *
 * The weight of a new sample is `1 - exp(-dt / tau)`, so the number follows a
 * real change of speed within about half a second while a single bursty frame
 * barely moves it.
 */
const EWMA_TAU_MS = 600

/**
 * What the smoothed reading needs before it exists at all.
 *
 * Either enough time or enough tokens: a step that has just started has a
 * window too short to mean anything, and smoothing a number that is only a first
 * delta would carry its error forward.
 */
const MIN_WARMUP_MS = 350
const MIN_WARMUP_TOKENS = 6

/**
 * The single-frame burst guard.
 *
 * A provider that flushes a cached reply in one frame reports a large token
 * count over a few milliseconds. That is not a speed, it is a delivery artefact,
 * and both the settled reading and the learned scale have to refuse it.
 */
const MIN_SETTLE_MS = 200
const BURST_SETTLE_TOKENS = 50

/**
 * How short a reply may be before it stops replacing the last settled reading.
 *
 * A two-token answer ("好") has a duration made almost entirely of overhead, and
 * reporting it would overwrite the speed of the reply the reader actually
 * watched. A session with no settled reading at all still takes it.
 */
const MIN_SETTLE_TOKENS = 4

/**
 * What a step must look like before its ratio is worth learning from.
 *
 * Both sides of the division have to be big enough for the quotient to mean
 * something: a handful of estimated tokens against a provider count is noise, and
 * a step shorter than half a second is mostly time-to-first-token.
 */
const MIN_CALIBRATE_TOKENS = 20
const MIN_CALIBRATE_MS = 500

/**
 * How far the estimate may be scaled by a measured ratio.
 *
 * A provider that reports a tenth of what arrived is not describing the same
 * thing this meter counts (cached prompt tokens, a different tokenizer, a message
 * the host assembled differently). Correcting by an unbounded ratio would let one
 * odd turn redefine every later reading, so the correction lives in a band and is
 * approached slowly.
 */
const RATIO_FLOOR = 0.4
const RATIO_CEILING = 2.5

/**
 * How fast the learned ratio moves towards a new measurement.
 *
 * A slow EWMA rather than an overwrite: the first calibrated step is one sample,
 * and one sample is not a tokenizer.
 */
const RATIO_EWMA_ALPHA = 0.3

/**
 * The phases a delta can belong to.
 *
 * Kept as a set rather than a chain of comparisons so a chunk type this build
 * does not know falls back to plain text instead of being dropped.
 */
const PHASES = new Set(['text', 'reasoning', 'tool'])

/**
 * The rate a window holding one frame with no time behind it may report.
 *
 * The live half of the burst guard `settle` applies: a cached reply flushed in
 * one frame is a delivery, not a speed, and a cold step whose first frame
 * carries two thousand tokens would otherwise read 2,500 tok/s and hold that
 * number for the whole active timeout. Derived from the settle-side pair rather
 * than invented: fifty tokens over the shortest span a reading may divide by.
 */
const BURST_LIVE_TPS = BURST_SETTLE_TOKENS / (MIN_SPAN_MS / 1000)

/**
 * Estimate the tokens in a piece of text.
 *
 * Linear in characters and additive across chunks: `estimateTokens(a + b)` equals
 * `estimateTokens(a) + estimateTokens(b)` to floating-point error, which is what
 * makes the estimate independent of how the stream was sliced. The weights follow
 * the densities real BPE vocabularies show — CJK runs about three quarters of a
 * token per character, ASCII words and spaces a quarter, punctuation and symbols
 * more.
 *
 * @param {string} text - the delta as it arrived.
 * @returns {number} estimated tokens, never negative.
 */
function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let tokens = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
      (code >= 0x3400 && code <= 0x4dbf) || // CJK Extension A
      (code >= 0x3000 && code <= 0x30ff) || // CJK punctuation and Kana
      (code >= 0xff00 && code <= 0xffef) || // Fullwidth forms
      (code >= 0xac00 && code <= 0xd7af) // Hangul syllables
    ) {
      tokens += 0.75
    } else if (code < 0x80) {
      const isWordOrSpace =
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        code === 0x20 ||
        code === 0x0a ||
        code === 0x0d ||
        code === 0x09
      tokens += isWordOrSpace ? 0.25 : 0.4
    } else {
      tokens += 0.5
    }
  }
  return tokens
}

/**
 * Round a rate to one decimal.
 *
 * Every rate that leaves this module goes through here: a JSON number with
 * eighteen digits costs bytes on a remote tunnel and says nothing a tenth does
 * not.
 *
 * @param {number} tps - tokens per second.
 * @returns {number} the rate rounded to one decimal, never negative.
 */
function roundTps(tps) {
  const value = typeof tps === 'number' && Number.isFinite(tps) ? tps : 0
  return Math.round(Math.max(0, value) * 10) / 10
}

/**
 * The phase a delta belongs to, defaulting to text.
 *
 * @param {any} phase - what the caller said.
 * @returns {'text' | 'reasoning' | 'tool'} one of the three known phases.
 */
function normalizePhase(phase) {
  return PHASES.has(phase) ? phase : 'text'
}

/**
 * A session's entry, holding nothing yet.
 *
 * @returns {object} the empty entry.
 */
function blankEntry() {
  return {
    marks: [],
    stepTokens: 0,
    firstTokenAt: 0,
    lastDeltaAt: 0,
    phase: null,
    smoothedTps: null,
    smoothedAt: 0,
    last: null,
    revision: 0,
  }
}

/**
 * Clear everything the current step streamed, keeping the settled reading.
 *
 * One function for `begin`, `abandon` and `settle` because all three mean the
 * same thing about the step and differ only in what they do afterwards. A fourth
 * copy of this list is how one of them ends up missing the field that was added
 * last.
 *
 * @param {object} entry - one session's entry.
 * @returns {void}
 */
function resetStep(entry) {
  entry.marks = []
  entry.stepTokens = 0
  entry.firstTokenAt = 0
  entry.lastDeltaAt = 0
  entry.phase = null
  entry.smoothedTps = null
  entry.smoothedAt = 0
}

/**
 * Track output speed for the sessions this process is serving.
 *
 * One instance lives for the whole plugin, like the transcript store: a session
 * id is a key, and a session nobody is watching costs one small entry. Nothing
 * here touches disk — the *live* reading is a fact about the last two seconds,
 * and the last two seconds are not worth persisting. The settled reading of the
 * last finished step is persisted by the caller, which owns the session file.
 */
export class SpeedMeter {
  /**
   * @param {object} [options] - options.
   * @param {() => number} [options.now] - clock, injectable so a test can move
   *   time without sleeping.
   */
  constructor(options = {}) {
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    /**
     * @type {Map<string, {
     *   marks: Array<{ at: number, tokens: number }>,
     *   stepTokens: number,
     *   firstTokenAt: number,
     *   lastDeltaAt: number,
     *   phase: 'text' | 'reasoning' | 'tool' | null,
     *   smoothedTps: number | null,
     *   smoothedAt: number,
     *   last: { tokens: number, ms: number, tps: number, at: number } | null,
     *   revision: number,
     * }>}
     */
    this.sessions = new Map()
    /** @type {Map<string, number>} */
    this.ratios = new Map()
    /**
     * The `provider/model` each session last settled with.
     *
     * A density learned from one model says nothing about another, so the ratio
     * is dropped when this changes. Kept separately from `ratios` because a
     * session that has never settled has a ratio question and no answer.
     *
     * @type {Map<string, string>}
     */
    this.modelKeys = new Map()
  }

  /**
   * One entry per session, created on first use.
   *
   * @param {string} agentId - the session.
   * @returns {object | undefined} the entry.
   */
  entryOf(agentId) {
    if (typeof agentId !== 'string' || agentId.length === 0) return undefined
    const existing = this.sessions.get(agentId)
    if (existing !== undefined) return existing
    const created = blankEntry()
    this.sessions.set(agentId, created)
    return created
  }

  /**
   * Start a new attempt: forget what the previous one streamed.
   *
   * Called for every `start` frame, which the host sends each time it asks the
   * provider again — the first step of a turn, a retry after a failure, the step
   * after a tool result. Whatever the previous attempt streamed is not part of
   * this one's token count, so a settle that divided by both would learn a scale
   * a quarter of the truth.
   *
   * The settled reading survives: it describes the reply that finished, and the
   * badge shows it for as long as nothing new is arriving.
   *
   * @param {string} agentId - the session.
   * @returns {void}
   */
  begin(agentId) {
    const entry = this.sessions.get(agentId)
    if (entry === undefined) return
    resetStep(entry)
  }

  /**
   * An attempt ended without a message: forget it and tell the long poll.
   *
   * An abandoned attempt never produces a settle, so without this the text it
   * streamed would still be sitting in the step accumulator when the retry's
   * usage arrives, and the scale learned from that division would be a fraction
   * of the truth for the rest of the session. The revision moves because a
   * waiting request has to learn that the stream stopped, and it has to learn it
   * now rather than when the active timeout runs out.
   *
   * @param {string} agentId - the session.
   * @returns {void}
   */
  abandon(agentId) {
    const entry = this.sessions.get(agentId)
    if (entry === undefined) return
    resetStep(entry)
    entry.revision += 1
  }

  /**
   * Record one streaming delta.
   *
   * Called for every `agent/assistant-stream` chunk frame that carries decode
   * output — text, reasoning and tool-call arguments alike. All three are the
   * model generating tokens, and a meter blind to two of them reads zero for the
   * twenty seconds a reasoning model spends thinking and for the whole time a
   * large `write` call is being assembled.
   *
   * @param {string} agentId - the session.
   * @param {string} text - the delta's text.
   * @param {'text' | 'reasoning' | 'tool'} [phase] - what the delta belongs to.
   * @param {number} [timestamp] - the frame's own time, when it has one.
   * @returns {void}
   */
  push(agentId, text, phase = 'text', timestamp) {
    const entry = this.entryOf(agentId)
    if (entry === undefined) return
    const tokens = estimateTokens(text)
    if (tokens === 0) return
    // The frame's own timestamp when the host provides one, and never earlier
    // than the previous delta: a clock that steps backwards must not turn a
    // later delta into a negative span.
    const rawAt = typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : this.now()
    const at = entry.lastDeltaAt > 0 ? Math.max(rawAt, entry.lastDeltaAt) : rawAt
    if (entry.firstTokenAt === 0) entry.firstTokenAt = at
    entry.marks.push({ at, tokens })
    entry.stepTokens += tokens
    entry.lastDeltaAt = at
    entry.phase = normalizePhase(phase)
    this.prune(entry, at)

    // The window's rate, divided by a span that cannot collapse. `at -
    // firstTokenAt` grows to the window length and stays there; the old
    // `at - oldest.at` shrank to the floor the moment the oldest mark slid out,
    // which is what turned 25 tok/s into 100 between two reads 20ms apart.
    const ratio = this.ratios.get(agentId) ?? 1
    const window = this.windowOf(entry, ratio, at)
    const winTps = window.tps

    // Time-weighted smoothing, advanced only by a real delta: a pause freezes
    // the number rather than letting it decay into a slowdown nobody observed.
    if (entry.smoothedTps === null) {
      if (at - entry.firstTokenAt >= MIN_WARMUP_MS || entry.stepTokens >= MIN_WARMUP_TOKENS) {
        entry.smoothedTps = winTps
        entry.smoothedAt = at
      }
    } else {
      const dt = Math.max(0, at - entry.smoothedAt)
      const alpha = 1 - Math.exp(-dt / EWMA_TAU_MS)
      let bounded = winTps
      // A delta a few milliseconds after the previous one carries one frame's
      // worth of tokens, and one frame is not a rate. Clamping the input for
      // short intervals keeps a single burst from moving the number, while a
      // long pause is left free so a real change of speed is followed at once.
      if (dt < 500 && entry.smoothedTps > 0) {
        bounded = Math.min(entry.smoothedTps * 2.5, Math.max(entry.smoothedTps * 0.4, winTps))
      }
      entry.smoothedTps = entry.smoothedTps + alpha * (bounded - entry.smoothedTps)
      entry.smoothedAt = at
    }

    // The long poll watches this: a request that was waiting for a reply to
    // start has nothing else to look at. Bumping it here rather than leaving the
    // waiter to spot `marks` means the wait ends at the first delta of the reply
    // instead of at the first delta the waiter happens to ask after.
    entry.revision += 1
  }

  /**
   * Fold the provider's real token count into this session's reading.
   *
   * Two products come out of one call: the settled reading of the step that just
   * ended (its own tokens over its own duration, which is the number the badge
   * shows between replies), and a slowly updated density correction for later
   * estimates.
   *
   * @param {string} agentId - the session.
   * @param {number} outputTokens - the provider's count for the step that just ended.
   * @param {number} [decodeMsOverride] - the host's own decode duration, when it knows one.
   * @param {string} [modelKey] - `provider/model`, to notice a change of model.
   * @returns {{ tokens: number, ms: number, tps: number, at: number } | null} the
   *   reading this call settled, or null when it settled nothing.
   */
  settle(agentId, outputTokens, decodeMsOverride, modelKey) {
    if (typeof agentId !== 'string' || agentId.length === 0) return null
    // A density learned from one model says nothing about another: the tokenizer
    // is the model's. Dropping the correction on a change is what keeps a
    // session that switches models mid-conversation from scaling every later
    // estimate by the wrong vocabulary.
    if (typeof modelKey === 'string' && modelKey.length > 0 && this.modelKeys.get(agentId) !== modelKey) {
      this.modelKeys.set(agentId, modelKey)
      this.ratios.delete(agentId)
    }
    const override = typeof decodeMsOverride === 'number' && Number.isFinite(decodeMsOverride) && decodeMsOverride >= 0
      ? decodeMsOverride
      : undefined
    let entry = this.sessions.get(agentId)
    if (entry === undefined) {
      // No live stream was recorded for this step. That is not a reason to throw
      // away an authoritative count the host measured itself — but it is also not
      // a licence to create a session entry for every agent frame in the process,
      // so a call with neither a usable count nor a duration is refused outright.
      const usable = typeof outputTokens === 'number' && Number.isFinite(outputTokens) && outputTokens > 0 && override !== undefined
      if (usable === false) return null
      entry = this.entryOf(agentId)
      if (entry === undefined) return null
    }
    const measured = entry.stepTokens
    const now = this.now()
    const rawSpanMs = override !== undefined
      ? override
      : entry.firstTokenAt > 0
        ? Math.max(0, now - entry.firstTokenAt)
        : Number.NaN
    // Whether this call actually ended a step that was streaming. Only then does a
    // request waiting on the old revision have to hear about it: a settle that
    // refuses an unusable count still cleared the step, and a badge left showing
    // a live number for a step that is over would wait out the whole deadline.
    const wasStreaming = entry.firstTokenAt > 0
    // The step is over whatever happens next, so its stream state is cleared
    // first: a settle that is refused below must not leave the session looking
    // live for the rest of the active timeout.
    resetStep(entry)
    if (typeof outputTokens !== 'number' || Number.isFinite(outputTokens) === false || outputTokens <= 0) {
      if (wasStreaming === true) entry.revision += 1
      return null
    }
    if (Number.isFinite(rawSpanMs) === false) {
      if (wasStreaming === true) entry.revision += 1
      return null
    }
    // One frame carrying a whole cached reply is a delivery artefact, not a
    // speed. Refusing it protects both products: the settled reading and the
    // learned density.
    if (rawSpanMs < MIN_SETTLE_MS && outputTokens >= BURST_SETTLE_TOKENS) {
      entry.revision += 1
      return null
    }
    const span = Math.max(MIN_SPAN_MS, rawSpanMs)
    let settled = null
    // A reply of two tokens has a duration made of overhead; it may not replace
    // the speed of the reply the reader actually watched. A session with nothing
    // settled yet takes it anyway — otherwise the badge would stay empty for a
    // conversation made of short answers.
    if (outputTokens >= MIN_SETTLE_TOKENS || entry.last === null) {
      entry.last = {
        tokens: Math.round(outputTokens),
        ms: Math.round(span),
        tps: roundTps(outputTokens / (span / 1000)),
        at: now,
      }
      settled = entry.last
    }
    // Only a step big enough and long enough to mean something teaches a
    // density, and what it teaches is approached slowly: one sample is not a
    // tokenizer, and a hard overwrite is how a single odd turn used to make every
    // later reading several times too high.
    if (measured >= MIN_CALIBRATE_TOKENS && outputTokens >= MIN_CALIBRATE_TOKENS && rawSpanMs >= MIN_CALIBRATE_MS) {
      const sample = Math.min(RATIO_CEILING, Math.max(RATIO_FLOOR, outputTokens / measured))
      const previous = this.ratios.get(agentId) ?? 1
      this.ratios.set(agentId, previous * (1 - RATIO_EWMA_ALPHA) + sample * RATIO_EWMA_ALPHA)
    }
    entry.revision += 1
    return settled
  }

  /**
   * Install a settled reading this process did not measure.
   *
   * The caller owns the session file, so the only way a restart can show the
   * speed of the last finished step is to hand the stored sample back here. It
   * never replaces a reading this process settled itself — memory is newer than
   * the file — and it allocates an entry only when there is something to install,
   * which is what keeps `read` free of the "reading creates the session it read"
   * problem.
   *
   * @param {string} agentId - the session.
   * @param {{ tokens: number, ms: number, at?: number } | null | undefined} stored - the persisted sample.
   * @returns {void}
   */
  hydrateLast(agentId, stored) {
    if (typeof agentId !== 'string' || agentId.length === 0) return
    if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) return
    const tokens = stored.tokens
    const ms = stored.ms
    if (typeof tokens !== 'number' || Number.isFinite(tokens) === false || tokens <= 0) return
    if (typeof ms !== 'number' || Number.isFinite(ms) === false || ms <= 0) return
    const at = typeof stored.at === 'number' && Number.isFinite(stored.at) && stored.at >= 0 ? stored.at : 0
    const entry = this.entryOf(agentId)
    if (entry === undefined) return
    if (entry.last !== null) return
    entry.last = {
      tokens: Math.round(tokens),
      ms: Math.round(ms),
      tps: roundTps(tokens / (ms / 1000)),
      at,
    }
    // A waiting long poll has to learn that the badge now has something to say;
    // nothing else in this process moves on a hydration.
    entry.revision += 1
  }

  /**
   * Take one session's speed reading.
   *
   * Two numbers come back, and they answer different questions. `tps` is the
   * smoothed rate of the last two seconds — "how fast is it going right now",
   * present only while something is arriving. `last` is the step that finished
   * before it — "how fast did that go", present from the first settled step until
   * the session ends. The badge needs both: one while watching, the other for the
   * rest of the time, which is most of it.
   *
   * @param {string} agentId - the session.
   * @returns {{ tokens: number, ms: number, tps: number, active: boolean, phase: 'text' | 'reasoning' | 'tool' | null, last: { tokens: number, ms: number, tps: number, at: number } | null, revision: number }} the reading.
   */
  read(agentId) {
    const entry = this.sessions.get(agentId)
    if (entry === undefined) return { tokens: 0, ms: 0, tps: 0, active: false, phase: null, last: null, revision: 0 }
    const now = this.now()
    const last = this.lastOf(entry)
    const isActive = entry.firstTokenAt > 0 && entry.lastDeltaAt > 0 && now - entry.lastDeltaAt <= ACTIVE_TIMEOUT_MS
    if (isActive === false) {
      return { tokens: 0, ms: 0, tps: 0, active: false, phase: null, last, revision: entry.revision }
    }
    const ratio = this.ratios.get(agentId) ?? 1
    // The window is measured against the last delta, not against now: a pause
    // must freeze the reading rather than stretch its divisor until the number
    // collapses.
    const window = this.windowOf(entry, ratio, entry.lastDeltaAt)
    const liveTps = entry.smoothedTps !== null ? entry.smoothedTps : window.tps
    return {
      tokens: Math.round(window.winEst * ratio),
      ms: Math.round(window.spanMs),
      tps: roundTps(liveTps),
      active: true,
      phase: entry.phase,
      last,
      revision: entry.revision,
    }
  }

  /**
   * One window's own numbers, before any smoothing.
   *
   * Shared by `push` and `read` so the two can never disagree about what the
   * window holds or what it is divided by — the divergence that let a reading
   * report one span while the smoothing was trained on another.
   *
   * @param {object} entry - one session's entry.
   * @param {number} ratio - the density correction for this session.
   * @param {number} anchor - the moment the window ends: the delta's own time, never `now`.
   * @returns {{ winEst: number, spanMs: number, tps: number }} the window's estimate, its span and its rate.
   */
  windowOf(entry, ratio, anchor) {
    const cutoff = anchor - WINDOW_MS
    let winEst = 0
    let marks = 0
    for (const mark of entry.marks) {
      // Strictly inside: a mark exactly on the boundary is one batch too many,
      // and counting it turns a stream that flushes every 400ms into six batches
      // over two seconds.
      if (mark.at > cutoff) {
        winEst += mark.tokens
        marks += 1
      }
    }
    const spanMs = Math.max(MIN_SPAN_MS, Math.min(WINDOW_MS, anchor - entry.firstTokenAt))
    let tps = (winEst * ratio) / (spanMs / 1000)
    // One frame with no time behind it is a delivery, not a speed: the same
    // artefact `settle` refuses outright, capped here rather than refused
    // because the step has not ended yet.
    if (marks === 1 && anchor - entry.firstTokenAt < MIN_SETTLE_MS) tps = Math.min(tps, BURST_LIVE_TPS)
    return { winEst, spanMs, tps }
  }

  /**
   * The number the badge shows between replies.
   *
   * @param {{ last: { tokens: number, ms: number, tps: number, at: number } | null }} entry - one session's entry.
   * @returns {{ tokens: number, ms: number, tps: number, at: number } | null} the last finished
   *   step, or null before anything has settled.
   */
  lastOf(entry) {
    if (entry.last === null) return null
    // `ms` is floored at `MIN_SPAN_MS` by `settle` and refused outright by
    // `hydrateLast`, so this cannot be a division by zero.
    return {
      tokens: entry.last.tokens,
      ms: entry.last.ms,
      tps: entry.last.tps,
      at: entry.last.at,
    }
  }

  /**
   * The revision a long poll can wait past.
   *
   * Reads the counter without building a reading: a waiting request only needs
   * to know whether something changed, and computing numbers per second per
   * waiting client to throw them away is the work this avoids.
   *
   * @param {string} agentId - the session.
   * @returns {number} the current revision, 0 for a session that never settled.
   */
  revisionOf(agentId) {
    return this.sessions.get(agentId)?.revision ?? 0
  }

  /**
   * Drop the marks that have fallen out of the window.
   *
   * The marks arrive in order, so the scan stops at the first one still inside
   * the window rather than filtering the whole array on every delta.
   *
   * @param {{ marks: Array<{ at: number, tokens: number }> }} entry - one session's entry.
   * @param {number} at - the current time.
   * @returns {void}
   */
  prune(entry, at) {
    const cutoff = at - WINDOW_MS
    let drop = 0
    // Strictly inside, matching what `read` sums. A mark exactly on the boundary
    // is one batch too many: counting it turns a stream that flushes every 400ms
    // into six batches over two seconds, which reads a fifth faster than it is.
    while (drop < entry.marks.length && entry.marks[drop].at <= cutoff) drop += 1
    if (drop === 0) return
    entry.marks.splice(0, drop)
  }

  /**
   * Forget a session.
   *
   * @param {string} agentId - the session.
   * @returns {void}
   */
  forget(agentId) {
    this.sessions.delete(agentId)
    this.ratios.delete(agentId)
    this.modelKeys.delete(agentId)
  }
}

export {
  WINDOW_MS,
  MIN_SPAN_MS,
  ACTIVE_TIMEOUT_MS,
  EWMA_TAU_MS,
  MIN_WARMUP_MS,
  MIN_WARMUP_TOKENS,
  MIN_SETTLE_MS,
  BURST_SETTLE_TOKENS,
  MIN_SETTLE_TOKENS,
  MIN_CALIBRATE_TOKENS,
  MIN_CALIBRATE_MS,
  RATIO_FLOOR,
  RATIO_CEILING,
  RATIO_EWMA_ALPHA,
  estimateTokens,
  roundTps,
}
