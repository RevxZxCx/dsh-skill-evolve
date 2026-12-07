// Prove the live speed badge is guarded on both sides of the wire.
//
// The feature has an unusual failure mode: every part of it can be wrong and
// still look like a working panel, because the badge is the only thing on screen
// that appears and disappears on its own. A meter whose window never expires
// shows a number forever; a client that never asks again shows one number
// forever; a route that answers the wrong session shows a plausible number for
// the wrong conversation. None of those throw, and none of them are visible in a
// screenshot taken a second after the reply stopped.
//
// Four layers, four suites:
//
//   * `speed.js` — the arithmetic. A linear estimate, a divisor that cannot
//     collapse, time-weighted smoothing, and the guards that refuse a reading
//     nobody should believe. `test/speed.test.mjs`.
//   * `api.js` — the wire. A reading has to reach the route, and the route has
//     to refuse the requests it cannot answer. `test/api.test.mjs`.
//   * `index.js` — the wiring. Which frames feed the meter, what a finished step
//     settles, and where a reading comes from after a restart.
//     `test/index.test.mjs`.
//   * `client.js` — the clocks. How often it asks, when the settled reading takes
//     over, and what a backgrounded tab costs. `test/client.test.mjs`.
//
// The two failure modes this repo's mutation scripts have been burned by are
// handled the way every other script here handles them: an anchor that no
// longer matches is its own outcome (NOT APPLIED) rather than a survival, and a
// run with no tally line is CRASHED rather than either answer. A green run with
// no baseline check means nothing, so the baseline runs first.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeWithRetry } from './write-with-retry.mjs'
import { clearProgress, progressPrefix, reportProgress } from './mutation-progress.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))

const api = path.join(repo, 'packages', 'ui-evolve', 'lib', 'api.js')
const client = path.join(repo, 'packages', 'ui-evolve', 'lib', 'client.js')
const index = path.join(repo, 'packages', 'ui-evolve', 'lib', 'index.js')
const speed = path.join(repo, 'packages', 'ui-evolve', 'lib', 'speed.js')

/**
 * Failures reported by a suite, or -1 when it printed no tally at all.
 *
 * The tally is the only honest source: a crash prints no `FAIL` row, so counting
 * rows would call a crashed run a survival.
 */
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
  // Every suite has to have reported. A run that names two and only hears from
  // one has not established anything about the other.
  let total = 0
  for (const output of outputs) {
    const count = failures(output)
    if (count < 0) return -1
    total += count
  }
  return total
}

const meter = ['test/speed.test.mjs']
const wire = ['test/api.test.mjs']
const wiring = ['test/index.test.mjs']
const view = ['test/client.test.mjs']

const mutations = [
  // ---------------------------------------------------------------------
  // The meter: what the window counts and what it divides by
  // ---------------------------------------------------------------------
  {
    file: speed,
    suites: meter,
    label: 'the window keeps the whole session',
    from: 'const WINDOW_MS = 2000',
    to: 'const WINDOW_MS = 120000',
    why: 'a two-minute window is a session average wearing the word "now": it stops moving during a reply, which is the only time anyone reads it',
  },
  {
    file: speed,
    suites: meter,
    label: 'the window forgets everything immediately',
    from: 'const WINDOW_MS = 2000',
    to: 'const WINDOW_MS = 0',
    why: 'a window of zero expires every mark as it arrives, so the meter reads inactive for a stream that is visibly streaming',
  },
  {
    file: speed,
    suites: meter,
    label: 'the divisor floor is gone',
    from: 'const MIN_SPAN_MS = 800',
    to: 'const MIN_SPAN_MS = 1',
    why: 'the first delta of a message has no time behind it, and dividing one token by three milliseconds prints three hundred a second at the one moment a person is most likely to be looking',
  },
  {
    file: speed,
    suites: meter,
    label: 'a mark on the window boundary is counted twice',
    from: '    while (drop < entry.marks.length && entry.marks[drop].at <= cutoff) drop += 1',
    to: '    while (drop < entry.marks.length && entry.marks[drop].at < cutoff) drop += 1',
    why: 'a stream that flushes every 400ms then holds six batches inside a two-second window, and the reading is a fifth faster than the stream really is',
  },
  {
    file: speed,
    suites: meter,
    label: 'marks that fell out of the window are kept',
    from: '    while (drop < entry.marks.length && entry.marks[drop].at <= cutoff) drop += 1',
    to: '    while (false) drop += 1',
    why: 'a window that only ever grows reports the average since the session opened, so the number stops responding and the entry grows without bound',
  },
  {
    file: speed,
    suites: meter,
    label: 'the live span is measured against the clock rather than the last delta',
    from: '    const window = this.windowOf(entry, ratio, entry.lastDeltaAt)',
    to: '    const window = this.windowOf(entry, ratio, now)',
    why: 'a pause would stretch the divisor until the number collapses, which is the fake slowdown a pause must never produce',
  },
  {
    file: speed,
    suites: meter,
    label: 'the live span is not capped at the window',
    from: '    const spanMs = Math.max(MIN_SPAN_MS, Math.min(WINDOW_MS, anchor - entry.firstTokenAt))',
    to: '    const spanMs = Math.max(MIN_SPAN_MS, Math.min(60000, anchor - entry.firstTokenAt))',
    why: 'a cap of a minute turns a two-second reading into the average since the step began, which is the session average this badge exists to replace',
  },
  {
    file: speed,
    suites: meter,
    label: 'the live token count is not scaled by the density',
    from: '      tokens: Math.round(window.winEst * ratio),',
    to: '      tokens: Math.round(window.winEst),',
    why: 'the badge would print a token count from one scale beside a rate from another, and the two would disagree by exactly the density the meter learned',
  },
  {
    file: speed,
    suites: meter,
    label: 'reading a session creates the session it read',
    from: '    const entry = this.sessions.get(agentId)\n    if (entry === undefined) return { tokens: 0, ms: 0, tps: 0, active: false, phase: null, last: null, revision: 0 }',
    to: '    const entry = this.entryOf(agentId)\n    if (entry === undefined) return { tokens: 0, ms: 0, tps: 0, active: false, phase: null, last: null, revision: 0 }',
    why: 'the map would then grow with every id a health check, a stale panel or a route probe asks about, and nothing would ever take those entries back',
  },
  {
    file: speed,
    suites: meter,
    label: 'an inactive session reports no last step',
    from: '      return { tokens: 0, ms: 0, tps: 0, active: false, phase: null, last, revision: entry.revision }',
    to: '      return { tokens: 0, ms: 0, tps: 0, active: false, phase: null, last: null, revision: entry.revision }',
    why: 'the settled reading is the only number the badge can show between replies, and dropping it turns every quiet moment into a dash',
  },
  {
    file: speed,
    suites: meter,
    label: 'a step stays live for ever',
    from: 'const ACTIVE_TIMEOUT_MS = 2500',
    to: 'const ACTIVE_TIMEOUT_MS = 600000',
    why: 'a reply that stopped an hour ago would still be drawn as arriving, and the badge would keep claiming a live number for a conversation that is over',
  },
  {
    file: speed,
    suites: meter,
    label: 'a step is never live',
    from: 'const ACTIVE_TIMEOUT_MS = 2500',
    to: 'const ACTIVE_TIMEOUT_MS = 0',
    why: 'the meter would read inactive between every two deltas, so the badge would never show a live number at all',
  },

  // ---------------------------------------------------------------------
  // The estimator: linear, additive, and weighted by what a tokenizer does
  // ---------------------------------------------------------------------
  {
    file: speed,
    suites: meter,
    label: 'the estimate rounds each call up',
    from: '  return tokens\n}',
    to: '  return Math.ceil(tokens)\n}',
    why: 'rounding per chunk is what made the same text estimate four times as many tokens when it arrived one character at a time',
  },
  {
    file: speed,
    suites: meter,
    label: 'a CJK character costs the same as a letter',
    from: '      tokens += 0.75\n    } else if (code < 0x80) {',
    to: '      tokens += 0.25\n    } else if (code < 0x80) {',
    why: 'CJK runs about three quarters of a token per character in real vocabularies; pricing it like ASCII under-reports a Chinese reply by three times',
  },
  {
    file: speed,
    suites: meter,
    label: 'punctuation costs the same as a letter',
    from: '      tokens += isWordOrSpace ? 0.25 : 0.4',
    to: '      tokens += 0.25',
    why: 'code and punctuation are denser than prose, and pricing them like words under-reports exactly the output a coding session produces',
  },
  {
    file: speed,
    suites: meter,
    label: 'the estimate is not text at all',
    from: "  if (typeof text !== 'string' || text.length === 0) return 0\n  let tokens = 0",
    to: "  if (typeof text !== 'string' || text.length === 0) return 0\n  let tokens = text.length",
    why: 'a character count is a token count only by accident, and the density correction learned from it would be nonsense',
  },
  {
    file: speed,
    suites: meter,
    label: 'an unknown phase is dropped rather than named',
    from: "  return PHASES.has(phase) ? phase : 'text'",
    to: "  return 'text'",
    why: 'the badge would then tell a reader that a reasoning stream is the answer arriving, which is the one thing the phase exists to prevent',
  },
  {
    file: speed,
    suites: meter,
    label: 'a delta with no tokens still becomes a mark',
    from: '    const tokens = estimateTokens(text)\n    if (tokens === 0) return',
    to: '    const tokens = estimateTokens(text)\n    if (tokens < 0) return',
    why: 'an empty frame would then keep the window alive and report a speed for a stream that carries nothing',
  },
  {
    file: speed,
    suites: meter,
    label: 'a backwards timestamp shortens the span',
    from: '    const at = entry.lastDeltaAt > 0 ? Math.max(rawAt, entry.lastDeltaAt) : rawAt',
    to: '    const at = rawAt',
    why: 'a frame stamped earlier than the one before it would produce a negative span, and the reading would go to infinity or below zero',
  },
  {
    file: speed,
    suites: meter,
    label: "a frame's own timestamp is ignored",
    from: '    const rawAt = typeof timestamp === \'number\' && Number.isFinite(timestamp) ? timestamp : this.now()',
    to: '    const rawAt = this.now()',
    why: 'the host stamps the frame when the token arrived; timing it against this process instead measures the queue between them',
  },

  // ---------------------------------------------------------------------
  // Smoothing: a real change is followed, a single burst is not
  // ---------------------------------------------------------------------
  {
    file: speed,
    suites: meter,
    label: 'the reading is not smoothed at all',
    from: '      const alpha = 1 - Math.exp(-dt / EWMA_TAU_MS)',
    to: '      const alpha = 1',
    why: 'the raw window rate jumps with every flush, which is the 20 to 200 flicker the badge was rebuilt to remove',
  },
  {
    file: speed,
    suites: meter,
    label: 'the smoothing never advances',
    from: '      const alpha = 1 - Math.exp(-dt / EWMA_TAU_MS)',
    to: '      const alpha = 0',
    why: 'the number would freeze at whatever the first warm-up sample said, so a reply that speeds up would be reported at its starting rate for good',
  },
  {
    file: speed,
    suites: meter,
    label: 'a short-interval burst is not clamped',
    from: '      if (dt < 500 && entry.smoothedTps > 0) {',
    to: '      if (false) {',
    why: 'one frame carrying a whole paragraph would then move the smoothed number as far as a real change of speed does',
  },
  {
    file: speed,
    suites: meter,
    label: 'the live span is measured from the oldest surviving mark',
    from: '    const spanMs = Math.max(MIN_SPAN_MS, Math.min(WINDOW_MS, anchor - entry.firstTokenAt))',
    to: '    const spanMs = Math.max(MIN_SPAN_MS, Math.min(WINDOW_MS, anchor - entry.marks[0].at))',
    why: 'that is the collapse this rebuild removed: one mark sliding out shrinks the divisor to the floor and multiplies the reading, and it only shows up once a frame arrives after the old mark has really left the window',
  },
  {
    file: speed,
    suites: meter,
    label: 'a single frame with no time behind it is not capped',
    from: '    if (marks === 1 && anchor - entry.firstTokenAt < MIN_SETTLE_MS) tps = Math.min(tps, BURST_LIVE_TPS)',
    to: '    if (false) tps = Math.min(tps, BURST_LIVE_TPS)',
    why: 'a cached reply flushed in one frame would read as thousands of tokens a second and hold that number for the whole active timeout, because nothing else arrives to smooth it away',
  },
  {
    file: speed,
    suites: meter,
    label: 'the clamp has no upper bound',
    from: '        bounded = Math.min(entry.smoothedTps * 2.5, Math.max(entry.smoothedTps * 0.4, winTps))',
    to: '        bounded = Math.max(entry.smoothedTps * 0.4, winTps)',
    why: 'one frame carrying a whole paragraph would then move the smoothed number as far as a real change of speed does',
  },
  {
    file: speed,
    suites: meter,
    label: 'the smoothing never records when it last moved',
    from: '      entry.smoothedTps = entry.smoothedTps + alpha * (bounded - entry.smoothedTps)\n      entry.smoothedAt = at',
    to: '      entry.smoothedTps = entry.smoothedTps + alpha * (bounded - entry.smoothedTps)',
    why: 'the weight of the next sample would be computed from the whole step rather than from the gap since the last delta, so the smoothing would collapse into the raw window rate and the number would jump with every flush',
  },
  {
    file: speed,
    suites: meter,
    label: 'the smoothed reading is never initialised',
    from: '      if (at - entry.firstTokenAt >= MIN_WARMUP_MS || entry.stepTokens >= MIN_WARMUP_TOKENS) {',
    to: '      if (false) {',
    why: 'the badge would fall back to the raw window rate for the whole step, which is exactly the unfiltered number the smoothing exists to tame',
  },

  // ---------------------------------------------------------------------
  // Settling: the authoritative reading and the density it teaches
  // ---------------------------------------------------------------------
  {
    file: speed,
    suites: meter,
    label: 'a one-frame flush is settled as a speed',
    from: '    if (rawSpanMs < MIN_SETTLE_MS && outputTokens >= BURST_SETTLE_TOKENS) {',
    to: '    if (false) {',
    why: 'a cached reply delivered in one frame reports thousands of tokens a second, and it would replace the reading the reader actually watched',
  },
  {
    file: speed,
    suites: meter,
    label: 'a two-token reply replaces the reading on screen',
    from: '    if (outputTokens >= MIN_SETTLE_TOKENS || entry.last === null) {',
    to: '    if (true) {',
    why: 'a two-token answer has a duration made almost entirely of overhead, and it would overwrite the speed of the reply the reader watched',
  },
  {
    file: speed,
    suites: meter,
    label: 'a tiny first reply is refused too',
    from: '    if (outputTokens >= MIN_SETTLE_TOKENS || entry.last === null) {',
    to: '    if (outputTokens >= MIN_SETTLE_TOKENS) {',
    why: 'a conversation made of short answers would then never show a number at all, because nothing it says is long enough to be recorded',
  },
  {
    file: speed,
    suites: meter,
    label: 'a density is learned from any step at all',
    from: '    if (measured >= MIN_CALIBRATE_TOKENS && outputTokens >= MIN_CALIBRATE_TOKENS && rawSpanMs >= MIN_CALIBRATE_MS) {',
    to: '    if (measured > 0) {',
    why: 'a handful of estimated tokens against a provider count is noise, and one noisy quotient would redefine every later reading',
  },
  {
    file: speed,
    suites: meter,
    label: 'the density is not clamped',
    from: '      const sample = Math.min(RATIO_CEILING, Math.max(RATIO_FLOOR, outputTokens / measured))',
    to: '      const sample = outputTokens / measured',
    why: 'a provider counting something else entirely would then scale every later reading by that factor, for the rest of the session',
  },
  {
    file: speed,
    suites: meter,
    label: 'one step overwrites the density',
    from: '      this.ratios.set(agentId, previous * (1 - RATIO_EWMA_ALPHA) + sample * RATIO_EWMA_ALPHA)',
    to: '      this.ratios.set(agentId, sample)',
    why: 'one odd turn would then redefine the scale for every later reading, which is how a single tool-heavy step used to make the badge read four times too fast',
  },
  {
    file: speed,
    suites: meter,
    label: 'a change of model keeps the old density',
    from: '      this.modelKeys.set(agentId, modelKey)\n      this.ratios.delete(agentId)',
    to: '      this.modelKeys.set(agentId, modelKey)',
    why: 'the tokenizer is the model\'s; scaling the next estimate by another model\'s vocabulary is how every later reading ends up wrong',
  },
  {
    file: speed,
    suites: meter,
    label: 'a settle with nothing behind it creates a session',
    from: '      if (usable === false) return null',
    to: '      if (false) return null',
    why: 'every agent frame in the process would then leave an entry behind, and nothing would ever take it back',
  },
  {
    file: speed,
    suites: meter,
    label: "the host's own duration is ignored",
    from: '    const rawSpanMs = override !== undefined\n      ? override\n      : entry.firstTokenAt > 0\n        ? Math.max(0, now - entry.firstTokenAt)\n        : Number.NaN',
    to: '    const rawSpanMs = entry.firstTokenAt > 0 ? Math.max(0, now - entry.firstTokenAt) : Number.NaN',
    why: 'a step whose deltas arrived while this process was busy would then be timed from the wrong start, and the host measured it correctly',
  },
  {
    file: speed,
    suites: meter,
    label: 'a settled step leaves the stream state behind',
    from: '    // The step is over whatever happens next, so its stream state is cleared\n    // first: a settle that is refused below must not leave the session looking\n    // live for the rest of the active timeout.\n    resetStep(entry)',
    to: '    // The step is over whatever happens next, so its stream state is cleared\n    // first: a settle that is refused below must not leave the session looking\n    // live for the rest of the active timeout.\n    // resetStep(entry)',
    why: 'a finished step would keep reporting a live number, and the abandoned text would be counted into the next step\'s density',
  },
  {
    file: speed,
    suites: meter,
    label: 'an abandoned attempt does not wake the long poll',
    from: '    resetStep(entry)\n    entry.revision += 1\n  }',
    to: '    resetStep(entry)\n  }',
    why: 'a request waiting on the old revision would sit out the whole deadline while the stream it was watching has already stopped',
  },
  {
    file: speed,
    suites: meter,
    label: 'a new attempt erases the settled reading',
    from: '  begin(agentId) {\n    const entry = this.sessions.get(agentId)\n    if (entry === undefined) return\n    resetStep(entry)\n  }',
    to: '  begin(agentId) {\n    const entry = this.sessions.get(agentId)\n    if (entry === undefined) return\n    resetStep(entry)\n    entry.last = null\n  }',
    why: 'the badge would lose the only number it can show between replies, and the reader looking up after a step would see a dash',
  },
  {
    file: speed,
    suites: meter,
    label: 'a stored reading replaces one this process settled',
    from: '    if (entry.last !== null) return\n    entry.last = {',
    to: '    entry.last = {',
    why: 'the file is older than this process by construction, and letting it win would put a stale speed beside the conversation',
  },
  {
    file: speed,
    suites: meter,
    label: 'a stored reading is installed without checking it',
    from: '    if (typeof tokens !== \'number\' || Number.isFinite(tokens) === false || tokens <= 0) return',
    to: '    if (typeof tokens !== \'number\') return',
    why: 'a torn file would then install a speed nobody measured, and a zero duration would divide by zero',
  },
  {
    file: speed,
    suites: meter,
    label: 'forgetting a session keeps its model',
    from: '    this.modelKeys.delete(agentId)',
    to: '    // this.modelKeys.delete(agentId)',
    why: 'a session id can be reused, and the next conversation would then start with another model\'s density guard already tripped',
  },

  // ---------------------------------------------------------------------
  // The route: a reading has to reach it, and it has to refuse what it cannot answer
  // ---------------------------------------------------------------------
  {
    file: api,
    suites: wire,
    label: 'the speed route answers without a session',
    from: "        if (typeof agentId !== 'string' || agentId.length === 0) {\n          return json(res, 400, { ok: false, code: 'error.agent.missing', error: 'the speed route needs a session id' }, headOnly)\n        }",
    to: '        if (false) {\n          return json(res, 400, { ok: false, code: \'error.agent.missing\', error: \'the speed route needs a session id\' }, headOnly)\n        }',
    why: 'a request naming no session would read whatever the meter happens to hold, and the badge would show another conversation\'s speed',
  },
  {
    file: api,
    suites: wire,
    label: 'the speed route answers a host that cannot measure',
    from: "        if (typeof deps.speedOf !== 'function') {\n          return json(res, 200, { ok: false, code: 'error.speed.absent', error: 'this panel does not measure output speed' }, headOnly)\n        }",
    to: '        if (false) {\n          return json(res, 200, { ok: false, code: \'error.speed.absent\', error: \'this panel does not measure output speed\' }, headOnly)\n        }',
    why: 'the route would throw on a host half that has no meter, and the badge would retry a broken route every ten seconds for ever',
  },
  {
    file: api,
    suites: wire,
    label: 'the speed route never waits',
    from: '        if (headOnly !== true) await speedWait(deps, req, agentId, url.searchParams)',
    to: '        if (false) await speedWait(deps, req, agentId, url.searchParams)',
    why: 'the badge would fall back to polling on a timer, which is exactly the mechanism the long poll replaced: a reply starting is discovered up to one interval late',
  },
  {
    file: api,
    suites: wire,
    label: 'the long poll ignores the revision it was given',
    from: '  const moved = () => read() !== after',
    to: '  const moved = () => true',
    why: 'every request would be answered at once, and the badge would ask four times a second for a number that had not changed',
  },

  // ---------------------------------------------------------------------
  // The wiring: which frames feed the meter and what a finished step settles
  // ---------------------------------------------------------------------
  {
    file: index,
    suites: wiring,
    label: 'a text delta is recorded as reasoning',
    from: "      speeds.push(agentId, chunk.text, 'text', time)",
    to: "      speeds.push(agentId, chunk.text, 'reasoning', time)",
    why: 'the badge would tell a reader watching the answer arrive that the model is thinking, which is the one claim the phase exists to get right',
  },
  {
    file: index,
    suites: wiring,
    label: 'reasoning is not fed to the meter',
    from: "    if (chunk?.type === 'reasoning-delta') {\n      speeds.push(agentId, chunk.text, 'reasoning', time)\n      return\n    }",
    to: "    if (chunk?.type === 'reasoning-delta') {\n      return\n    }",
    why: 'a reasoning model spends most of a step thinking, and a meter blind to it reads zero for the whole time — which is the dash this work removed',
  },
  {
    file: index,
    suites: wiring,
    label: 'a tool call being assembled is not fed to the meter',
    from: "      if (piece.length > 0) speeds.push(agentId, piece, 'tool', time)",
    to: "      if (false) speeds.push(agentId, piece, 'tool', time)",
    why: 'the seconds a large write spends streaming its arguments are the model generating tokens, and the badge would show a dash through all of them',
  },
  {
    file: index,
    suites: wiring,
    label: 'an abandoned attempt is never told to the meter',
    from: "      if (frame?.outcome?.kind === 'abandoned') speeds.abandon(agentId)",
    to: "      if (false) speeds.abandon(agentId)",
    why: 'the abandoned text would be counted into the retry\'s density, and a waiting long poll would never learn the stream stopped',
  },
  {
    file: index,
    suites: wiring,
    label: 'reasoning tokens are taken out of the settled count',
    from: '    const settled = speeds.settle(agentId, output, decodeMsOverride, modelKey)',
    to: '    const settled = speeds.settle(agentId, output - (typeof usage.reasoningTokens === \'number\' ? usage.reasoningTokens : 0), decodeMsOverride, modelKey)',
    why: 'the meter now counts reasoning deltas too, so subtracting them compares a full count against a partial estimate and pushes the density to its ceiling',
  },
  {
    file: index,
    suites: wiring,
    label: 'the model is never named',
    from: '    const modelKey = `${provider}/${model}`',
    to: "    const modelKey = ''",
    why: 'a session that switches models mid-conversation would keep the density the previous model taught, and every later reading would be scaled by the wrong vocabulary',
  },
  {
    file: index,
    suites: wiring,
    label: "the host's own decode duration is thrown away",
    from: "    const decodeMsOverride = typeof event?.time === 'number' && Number.isFinite(event.time) && firstTokenTime !== null\n      ? Math.max(0, event.time - firstTokenTime)\n      : undefined",
    to: '    const decodeMsOverride = undefined',
    why: 'the step would then be timed by this process, which may have seen its first delta seconds after the host did',
  },
  {
    file: index,
    suites: wiring,
    label: 'a settled reading is never written down',
    from: '    if (settled !== null) sessionState.rememberSpeed(agentId, settled)',
    to: '    if (false) sessionState.rememberSpeed(agentId, settled)',
    why: 'after a restart the badge would have nothing to show for the step that finished, which is the dash this work removed',
  },
  {
    file: index,
    suites: wiring,
    label: 'a stored reading is never restored',
    from: '        if (stored !== null) {\n          speeds.hydrateLast(agentId, stored)\n          return speeds.read(agentId)\n        }',
    to: '        if (false) {\n          speeds.hydrateLast(agentId, stored)\n          return speeds.read(agentId)\n        }',
    why: 'a restarted host would show a dash for every conversation that has already produced a step',
  },
  {
    file: index,
    suites: wiring,
    label: 'a late restore never happens',
    from: '        void Promise.resolve(sessionState.load(agentId)).then(() => {\n          const late = sessionState.readSpeed(agentId)\n          if (late !== null) speeds.hydrateLast(agentId, late)\n        }, () => { /* a session whose file cannot be read keeps its live reading */ })',
    to: '        void Promise.resolve(sessionState.load(agentId)).then(() => {}, () => {})',
    why: 'the first read after a restart answers before the file has been read, so without this the badge would keep a dash until the meter moved on its own',
  },
  {
    file: index,
    suites: wiring,
    label: 'disposal leaves the restore guard behind',
    from: '    hydratedSpeed.delete(agentId)',
    to: '    // hydratedSpeed.delete(agentId)',
    why: 'a session that is reopened later in this process would be refused its own file, because the guard says it was already looked up',
  },

  // ---------------------------------------------------------------------
  // The client: three clocks, one takeover, and a background tab that costs nothing
  // ---------------------------------------------------------------------
  {
    file: client,
    suites: view,
    label: 'the badge asks four times a second again',
    from: '    const SPEED_FAST_MS = 500',
    to: '    const SPEED_FAST_MS = 250',
    why: 'over a remote tunnel this doubles the requests for a number that moves twice a second either way, and the budget was halved on purpose',
  },
  {
    file: client,
    suites: view,
    label: 'the linger is four seconds again',
    from: '    const SPEED_LINGER_MS = 2000',
    to: '    const SPEED_LINGER_MS = 4000',
    why: 'the held live number would then outlive the settle it is bridging to, and the badge would keep pulsing blue for a reply that is over',
  },
  {
    file: client,
    suites: view,
    label: 'the settled reading never takes over from the held one',
    from: "      const settledAfterHeld = last !== null\n        && typeof held.current.revision === 'number'\n        && typeof reading?.revision === 'number'\n        && reading.revision > held.current.revision",
    to: '      const settledAfterHeld = false',
    why: 'the badge would keep the live-styled number for the whole linger after the authoritative reading for that step has already arrived',
  },
  {
    file: client,
    suites: view,
    label: 'a background tab is treated as visible',
    from: "          hidden = document.visibilityState === 'hidden'\n        }",
    to: "          hidden = false\n        }",
    why: 'a tab left in the background would keep polling a route for a number nobody is reading, which is the tunnel traffic this change removed',
  },
  {
    file: client,
    suites: view,
    label: 'a background tab keeps its request in flight',
    from: '            if (pending !== null) {\n              pending.abort()\n              pending = null\n            }',
    to: '            if (pending !== null) {\n              pending = null\n            }',
    why: 'the server would keep one connection and one interval alive for up to twenty-five seconds per conversation the reader has left',
  },
  {
    file: client,
    suites: view,
    label: 'a background tab keeps its timers',
    from: '            if (timer !== null) {\n              clearTimeout(timer)\n              timer = null\n            }\n            if (repaint !== null) {\n              clearTimeout(repaint)\n              repaint = null\n            }',
    to: '            if (timer !== null) {\n              timer = null\n            }\n            if (repaint !== null) {\n              repaint = null\n            }',
    why: 'the badge would resume asking on its own while the page is hidden, and the pause would be a pause in nothing',
  },
  {
    file: client,
    suites: view,
    label: 'coming back does not ask',
    from: '          if (pending === null) ask()',
    to: '          if (false) ask()',
    why: 'the badge would wait out whatever the last answer scheduled, and the meter may have moved several times while nobody was looking',
  },
  {
    file: client,
    suites: view,
    label: 'the visibility listener is never removed',
    from: "          if (watchesVisibility === true) document.removeEventListener('visibilitychange', onVisibility)",
    to: '          // the listener stays for the life of the page',
    why: 'every session switch would add another listener, and each of them would ask on every return to the tab',
  },
  {
    file: client,
    suites: view,
    label: 'a hidden tab still schedules its next ask',
    from: '          if (stopped || hidden) return\n          // One ask timer, always.',
    to: '          if (stopped) return\n          // One ask timer, always.',
    why: 'the pause would be a pause in nothing: an answer that lands while the page is hidden would arm the next request, and the badge would keep polling a tab nobody is looking at',
  },
  {
    file: client,
    suites: view,
    label: 'a reasoning reading is announced as the answer',
    from: "            ? `思考输出速度 ${formatSpeed(shown)} tok/s`",
    to: "            ? `输出速度 ${formatSpeed(shown)} tok/s`",
    why: 'a reader watching an empty reply would be told the answer is arriving, which is the one thing the phase exists to prevent',
  },
  {
    file: client,
    suites: view,
    label: 'a settled reading is announced as a live one',
    from: "          ? `最近一次生成速度 ${formatSpeed(shown)} tok/s`",
    to: "          ? `输出速度 ${formatSpeed(shown)} tok/s`",
    why: 'the same digits mean different things live and settled, and a reader who lands on the badge would think the reply is still going',
  },
  {
    file: client,
    suites: view,
    label: 'the settled tooltip drops the numbers behind the rate',
    from: "          ? `最近一次模型生成 ${formatSpeed(shown)} tok/s（${last?.tokens ?? 0} tok / ${((last?.ms ?? 0) / 1000).toFixed(1)}s）`",
    to: "          ? `最近一次模型生成 ${formatSpeed(shown)} tok/s`",
    why: 'a rate with nothing behind it cannot be checked, and the tooltip is the only place with room for the two numbers it came from',
  },
  {
    file: client,
    suites: view,
    label: 'the badge asks about no particular session',
    from: "            const answer = await call(`/speed?agent=${encodeURIComponent(sessionId)}${query}`, { signal: flight.signal })",
    to: '            const answer = await call(`/speed`)',
    why: 'the route answers 400 for a request with no session, and every conversation would then show the same absence while the network log looked healthy',
  },
  {
    file: client,
    suites: view,
    label: 'a slow reading is rounded to zero',
    from: '      if (value >= 10) return String(Math.round(value))\n      return String(Math.round(value * 10) / 10)',
    to: '      return String(Math.round(value))',
    why: 'a reply running at 2.7 tokens a second would print "3" then "2" then "3", and one at 0.4 would print the zero this badge exists never to print',
  },
  {
    file: client,
    suites: view,
    label: 'a fast reading keeps a decimal',
    from: '      if (value >= 10) return String(Math.round(value))\n      return String(Math.round(value * 10) / 10)',
    to: '      return String(Math.round(value * 10) / 10)',
    why: 'at two readings a second a decimal place is a digit that changes for no reason the reader can see, and it makes the badge jump between two widths',
  },
  {
    file: client,
    suites: view,
    label: 'the badge stops asking when the panel closes, only later',
    from: '          request.current += 1\n          if (timer !== null) clearTimeout(timer)',
    to: '          request.current += 1',
    why: 'a timer left armed after unmount asks a route for a session nobody is looking at, and the answer then sets state on a component that is gone',
  },
]

// Baseline first: a workspace that already fails turns every mutation into a
// false KILLED, because "the suite has failures after the mutation" is then true
// before the mutation as well. The other scripts here check this for the same
// reason; this one has to as well, or a green run means nothing.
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

// Lines a mutation could target and no assertion would notice, printed with the
// run so a later reader knows the list is complete rather than merely green.
const known = [
  '`estimateTokens` on a non-string is covered by `speed.test.mjs` but not mutated here: the only caller passes `chunk.text`, whose type the host already validated',
  'the `title` attribute on the badge is not mutated: it is decoration, and `test/client.test.mjs` asserts the `aria-label` instead',
  'the warm-up thresholds (`MIN_WARMUP_MS`, `MIN_WARMUP_TOKENS`) are not mutated: every fixture here streams ten or twenty tokens a delta, so both branches initialise on the first mark and no assertion can tell them apart',
  'the lower half of the short-interval clamp (`smoothedTps * 0.4`) is not mutated: it cannot bind. The clamp only applies when `dt < 500`, and the window rate can only fall below 0.4x of the smoothed value once the old marks have aged out — which takes the full two-second window, and a gap that long is `dt >= 500` by definition. Measured: removing the lower bound leaves every suite green',
  '`schedule` clearing the timer it is about to replace is not mutated: reaching it needs two answers landing while a timer is already armed, and the client has no path that arms a second one — `ask` clears the armed timer before it runs, and the visibility handler refuses to ask while a request is out. It is defence against a shape that cannot happen yet, not a behaviour a suite can stage',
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
