/**
 * Tests for the live output-speed meter.
 *
 * The host already reports a speed, but it is `decodeTokens / decodeMs` summed
 * over every step of the conversation: by the twentieth turn it is mostly
 * describing the first nineteen, which is the right answer to "how did this go"
 * and the wrong one to "is it moving right now". This module answers the second
 * question, and it must never fall back to the first.
 *
 * The facts it has to work with are unhelpful:
 *
 * - no event carries a live token count. `usage` arrives once, after the message
 *   is over, which is exactly when nobody needs a live number any more;
 * - so the count during generation is an estimate, and an estimate that is never
 *   corrected is a permanent fiction;
 * - the estimate must not depend on how the network sliced the stream, or the
 *   same text reads as four times as many tokens when it arrives in single
 *   characters;
 * - the first delta of a message arrives with almost no time behind it, so a
 *   naive division reports hundreds of tokens a second in the one moment a
 *   person is most likely to be looking;
 * - and a window whose divisor is "how far back the oldest surviving mark is"
 *   collapses the instant that mark slides out, which is what turned 25 tok/s
 *   into 100 between two reads twenty milliseconds apart.
 *
 * The clock is injected rather than slept through: every assertion here is about
 * what the meter does at a particular instant, and a test that waits two seconds
 * to find out is a test nobody runs.
 */

import {
  ACTIVE_TIMEOUT_MS,
  BURST_SETTLE_TOKENS,
  EWMA_TAU_MS,
  MIN_CALIBRATE_MS,
  MIN_CALIBRATE_TOKENS,
  MIN_SETTLE_MS,
  MIN_SETTLE_TOKENS,
  MIN_SPAN_MS,
  MIN_WARMUP_MS,
  MIN_WARMUP_TOKENS,
  RATIO_CEILING,
  RATIO_EWMA_ALPHA,
  RATIO_FLOOR,
  SpeedMeter,
  WINDOW_MS,
  estimateTokens,
  roundTps,
} from '../packages/ui-evolve/lib/speed.js'

let passed = 0
let failed = 0
const failures = []

function check(label, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failed += 1
  failures.push(detail === undefined ? label : `${label} — ${detail}`)
}

/**
 * A meter on a clock the test moves by hand.
 *
 * @returns {{ meter: SpeedMeter, at: (ms: number) => void, advance: (ms: number) => void, time: () => number }} the meter and its controls.
 */
function clocked() {
  let current = 1_000_000
  const meter = new SpeedMeter({ now: () => current })
  return {
    meter,
    at: (ms) => {
      current = ms
    },
    advance: (ms) => {
      current += ms
    },
    time: () => current,
  }
}

/** Forty ASCII letters, which is ten estimated tokens. */
const TEN = 'x'.repeat(40)

/**
 * Relative distance between two readings, as a fraction.
 *
 * @param {number} a - one reading.
 * @param {number} b - the other.
 * @returns {number} |a - b| / a, or 0 when `a` is not positive.
 */
function drift(a, b) {
  if (!(a > 0)) return 0
  return Math.abs(a - b) / a
}

// ---- the constants are the contract ----------------------------------------

check('the window is two seconds, not a guess', WINDOW_MS === 2000, String(WINDOW_MS))
check('the divisor floor is 800ms', MIN_SPAN_MS === 800, String(MIN_SPAN_MS))
check('a step stays live for 2.5s after its last delta', ACTIVE_TIMEOUT_MS === 2500, String(ACTIVE_TIMEOUT_MS))
check('the smoothing constant is 600ms', EWMA_TAU_MS === 600, String(EWMA_TAU_MS))
check('the warm-up asks for 350ms or 6 tokens', MIN_WARMUP_MS === 350 && MIN_WARMUP_TOKENS === 6, `${MIN_WARMUP_MS}/${MIN_WARMUP_TOKENS}`)
check('a single-frame burst is under 200ms and 50 tokens', MIN_SETTLE_MS === 200 && BURST_SETTLE_TOKENS === 50, `${MIN_SETTLE_MS}/${BURST_SETTLE_TOKENS}`)
check('a reply under 4 tokens may not replace a real reading', MIN_SETTLE_TOKENS === 4, String(MIN_SETTLE_TOKENS))
check('a density is learned only from 20 tokens over 500ms', MIN_CALIBRATE_TOKENS === 20 && MIN_CALIBRATE_MS === 500, `${MIN_CALIBRATE_TOKENS}/${MIN_CALIBRATE_MS}`)
check('the density band is 0.4 to 2.5', RATIO_FLOOR === 0.4 && RATIO_CEILING === 2.5, `${RATIO_FLOOR}/${RATIO_CEILING}`)
check('and it is approached at 0.3 per step', RATIO_EWMA_ALPHA === 0.3, String(RATIO_EWMA_ALPHA))

// ---- counting what arrived -------------------------------------------------

check('forty ASCII letters are ten tokens', estimateTokens(TEN) === 10, String(estimateTokens(TEN)))
check('nothing is not a token', estimateTokens('') === 0, String(estimateTokens('')))
check('and neither is a missing delta', estimateTokens(undefined) === 0, String(estimateTokens(undefined)))
check('a number is not text either', estimateTokens(42) === 0, String(estimateTokens(42)))
check('a CJK character is about three quarters of a token', estimateTokens('中') === 0.75, String(estimateTokens('中')))
check('four of them are three tokens', estimateTokens('中文测试') === 3, String(estimateTokens('中文测试')))
check('an ASCII word character is a quarter', estimateTokens('ab') === 0.5, String(estimateTokens('ab')))
check('a space is a quarter too', estimateTokens(' ') === 0.25, String(estimateTokens(' ')))
check('punctuation costs more than a letter', estimateTokens('{}') === 0.8, String(estimateTokens('{}')))
check('a non-ASCII, non-CJK character is half', estimateTokens('é') === 0.5, String(estimateTokens('é')))
check('a fullwidth form counts as CJK', estimateTokens('，') === 0.75, String(estimateTokens('，')))

{
  // The property the whole estimator exists for: the estimate must not depend on
  // how the stream was sliced. Rounding each chunk up on its own made one
  // character per chunk four times the tokens of four characters per chunk.
  const mixed = `${'中文混合输出'.repeat(6)}${'const x = 42; // a comment\n'.repeat(6)}${'，。！（）'.repeat(6)}`
  const whole = estimateTokens(mixed)
  let singles = 0
  for (const character of mixed) singles += estimateTokens(character)
  let fifties = 0
  for (let at = 0; at < mixed.length; at += 50) fifties += estimateTokens(mixed.slice(at, at + 50))
  check('one chunk and one character per chunk estimate the same', Math.abs(whole - singles) < 1e-9, `${whole} vs ${singles}`)
  check('and so do fifty-character chunks', Math.abs(whole - fifties) < 1e-9, `${whole} vs ${fifties}`)
  check('and the estimate is never negative', whole >= 0, String(whole))
}

// ---- rounding --------------------------------------------------------------

check('a rate is rounded to one decimal', roundTps(47.349) === 47.3, String(roundTps(47.349)))
check('a negative rate is zero, not a negative badge', roundTps(-5) === 0, String(roundTps(-5)))
check('and a rate that is not a number is zero', roundTps(Number.NaN) === 0, String(roundTps(Number.NaN)))

// ---- an idle meter ---------------------------------------------------------

{
  const { meter } = clocked()
  const cold = meter.read('never-seen')
  check('a session nobody has streamed reads as zero', cold.tps === 0 && cold.tokens === 0, JSON.stringify(cold))
  check('and it says it is not active', cold.active === false, JSON.stringify(cold))
  check('and it has no phase to report', cold.phase === null, JSON.stringify(cold))
  check('and nothing from a previous step', cold.last === null, JSON.stringify(cold))
  // Reading a session that has never pushed must not create an entry: the map
  // would then grow with every id a health check or a stale panel asks about.
  check('reading does not create the session it read', meter.sessions.size === 0, String(meter.sessions.size))
}

// ---- the speed of a steady stream -----------------------------------------

{
  const { meter, advance } = clocked()
  for (let step = 0; step < 10; step += 1) {
    meter.push('s1', TEN)
    advance(100)
  }
  const reading = meter.read('s1')
  // Ten deltas of ten tokens over 900ms of arrival. The window rate is 111 a
  // second, and the smoothed number is still climbing towards it: a reading that
  // started at the first delta's 12.5 has had less than a second to follow.
  check('ten deltas of ten tokens is a hundred tokens', reading.tokens === 100, JSON.stringify(reading))
  check('over the span they arrived in', reading.ms === 900, JSON.stringify(reading))
  check('and the smoothed number is on its way up', reading.tps > 40 && reading.tps < 111.2, JSON.stringify(reading))
  check('and the meter calls that active', reading.active === true, JSON.stringify(reading))
  check('and it never claims more than the window holds', reading.tps <= 111.2, JSON.stringify(reading))
}

{
  const { meter, advance } = clocked()
  // The same stream, long enough for the smoothing to settle: forty deltas of
  // ten tokens, a hundred milliseconds apart, is exactly a hundred a second, and
  // the two-second window holds twenty of them.
  for (let step = 0; step < 40; step += 1) {
    meter.push('long', TEN)
    advance(100)
  }
  const reading = meter.read('long')
  check('a steady stream fills the window exactly', reading.tokens === 200, JSON.stringify(reading))
  check('over the whole window', reading.ms === WINDOW_MS, JSON.stringify(reading))
  check('and the smoothed number is the real rate', Math.abs(reading.tps - 100) <= 15, JSON.stringify(reading))
}

// ---- the first delta has no time behind it --------------------------------

{
  const { meter, advance } = clocked()
  meter.push('fast', 'x'.repeat(400))
  advance(3)
  const reading = meter.read('fast')
  // A hundred tokens in three milliseconds is thirty-three thousand a second.
  // The floor exists so the number is wrong in a direction a reader can still
  // believe, and one frame with no time behind it is capped at the same pair the
  // settle-side burst guard uses: fifty tokens over the shortest span.
  check('one delta is not divided by its own three milliseconds', reading.tps < 1000, JSON.stringify(reading))
  check('it is divided by the shortest span instead', reading.ms === MIN_SPAN_MS, JSON.stringify(reading))
  check('and a single frame with no time behind it is capped', reading.tps === 62.5, JSON.stringify(reading))
}

{
  // The cold-step case the cap exists for: a provider that flushes a whole
  // cached reply in one frame. Uncapped, the first reading is 2,500 tok/s and it
  // holds for the whole active timeout, because nothing else arrives to smooth
  // it away.
  const { meter, advance } = clocked()
  meter.push('flush', 'x'.repeat(8000))
  advance(1000)
  const early = meter.read('flush')
  advance(1400)
  const later = meter.read('flush')
  check('a whole reply in one frame does not read as a speed', early.tps <= 62.5, JSON.stringify(early))
  check('and it does not hold that number for the active timeout', later.tps <= 62.5, JSON.stringify(later))
  check('while the tokens it really delivered are still counted', early.tokens === 2000, JSON.stringify(early))
}

// ---- the window must not collapse when a mark slides out ------------------

{
  // The failure this whole design exists to remove. Ten tokens arrive at t=1000,
  // a buffered batch of forty lands at t=2800. The old divisor was "now minus
  // the oldest surviving mark", so it fell from 1990ms to the floor the moment
  // one mark slid out and the reading tripled. The new divisor is anchored on
  // the step's first token and capped at the window length.
  const { meter, at } = clocked()
  at(1_000)
  meter.push('edge', TEN)
  at(2_800)
  meter.push('edge', 'x'.repeat(160))
  at(2_990)
  const inside = meter.read('edge')
  at(3_510)
  const outside = meter.read('edge')
  check('both readings are live', inside.active === true && outside.active === true, `${JSON.stringify(inside)} ${JSON.stringify(outside)}`)
  check('and the number barely moves across the boundary', drift(inside.tps, outside.tps) <= 0.25, `${inside.tps} -> ${outside.tps}`)
  check('which is the point: no collapse, no spike', outside.tps < 40 && inside.tps > 15, `${inside.tps} -> ${outside.tps}`)
  // And the case the pair above cannot reach: a third frame arrives *after* the
  // first mark has really left the window, so the oldest surviving mark is now
  // 300ms old. A divisor measured from that mark would floor at 800ms and
  // report a hundred a second; the anchored divisor reports the window's own
  // rate.
  at(3_100)
  meter.push('edge', 'x'.repeat(160))
  const afterSlide = meter.read('edge')
  check('a mark that really left the window does not collapse the divisor', afterSlide.tps <= 38, JSON.stringify(afterSlide))
  check('and the span it divides by is the whole window', afterSlide.ms === WINDOW_MS, JSON.stringify(afterSlide))
}

// ---- a pause freezes the reading instead of decaying it -------------------

{
  const { meter, at } = clocked()
  // The step's clock starts at a real timestamp: `firstTokenAt` uses zero to
  // mean "no delta has arrived yet", which is what a wall clock never is.
  at(1_000)
  meter.push('pause', TEN)
  at(2_500)
  const early = meter.read('pause')
  at(3_400)
  const late = meter.read('pause')
  check('a pause keeps the step live', early.active === true && late.active === true, `${JSON.stringify(early)} ${JSON.stringify(late)}`)
  check('and the number does not decay while nothing arrives', early.tps === late.tps, `${early.tps} -> ${late.tps}`)
  check('nor does the span it is divided by', early.ms === late.ms, `${early.ms} -> ${late.ms}`)
  at(3_501)
  const gone = meter.read('pause')
  check('past the active timeout the step is over', gone.active === false && gone.tps === 0, JSON.stringify(gone))
}

// ---- the window slides ----------------------------------------------------

{
  const { meter, at } = clocked()
  at(1_000)
  meter.push('slide', TEN)
  at(2_500)
  check('a delta a second and a half old is still a speed', meter.read('slide').active === true, JSON.stringify(meter.read('slide')))
  at(3_501)
  const stale = meter.read('slide')
  check('a delta past the active timeout is no longer a speed', stale.active === false, JSON.stringify(stale))
  check('and it reads as zero rather than as its last value', stale.tps === 0, JSON.stringify(stale))
}

{
  const { meter, at } = clocked()
  at(1_000)
  meter.push('pruned', TEN)
  // Exactly two seconds later, so the first mark sits *on* the boundary rather
  // than outside it: `<=` drops it and `<` keeps it, which is the whole rule.
  at(3_000)
  meter.push('pruned', TEN)
  check('a mark on the boundary is not counted twice', meter.read('pruned').tokens === 10, JSON.stringify(meter.read('pruned')))
  check('and the old mark really is gone', meter.sessions.get('pruned').marks.length === 1, String(meter.sessions.get('pruned').marks.length))
}

// ---- smoothing against a bursty stream ------------------------------------

{
  // Fifty tokens a second, delivered as one batch every 400ms — the shape a
  // provider's buffering produces. Without smoothing the reading jumps with
  // every flush; with a divisor anchored on the step it converges, and the
  // smoothed number has to stay within a few percent of its neighbours.
  const { meter, at } = clocked()
  const readings = []
  for (let step = 1; step <= 16; step += 1) {
    at(step * 400)
    meter.push('burst', 'x'.repeat(80))
    at(step * 400 + 200)
    readings.push(meter.read('burst').tps)
  }
  const warmed = readings.slice(3)
  let worst = 0
  for (let index = 1; index < warmed.length; index += 1) {
    worst = Math.max(worst, drift(warmed[index - 1], warmed[index]))
  }
  check('after a second of warm-up neighbouring readings stay close', worst <= 0.15, `worst drift ${worst.toFixed(3)} in ${warmed.join(', ')}`)
  const settled = readings.at(-1)
  check('and the steady state is the real fifty a second', Math.abs(settled - 50) <= 50 * 0.15, `${settled} tok/s`)
  check('while the raw window never claims a batch twice', meter.read('burst').tokens === 100, JSON.stringify(meter.read('burst')))
}

{
  // A single frame carrying a whole paragraph is one frame, not a rate. The
  // smoothing has to refuse to move as far as a real change of speed would
  // move it, or one buffered flush reads as a reply that suddenly got faster.
  const { meter, at } = clocked()
  // Long enough for the window to be full and the smoothing to have settled, so
  // what follows is measured against a steady rate rather than against warm-up.
  for (let step = 1; step <= 40; step += 1) {
    at(step * 100)
    meter.push('spike', 'x'.repeat(80))
  }
  const before = meter.read('spike').tps
  // One frame carrying two thousand tokens — five times the stream's own rate.
  // Unclamped it would pull the smoothed number most of the way to that figure
  // in a single step, which is a change of speed nobody observed.
  at(4100)
  meter.push('spike', 'x'.repeat(8000))
  const after = meter.read('spike').tps
  check('one burst frame does not move the reading like a real change', drift(before, after) <= 0.35, `${before} -> ${after}`)
  check('and the number is still a live one', after > 0, String(after))
}

// ---- phases ---------------------------------------------------------------

{
  const { meter } = clocked()
  meter.push('phases', TEN, 'reasoning')
  check('a reasoning delta reports its phase', meter.read('phases').phase === 'reasoning', JSON.stringify(meter.read('phases')))
  meter.push('phases', TEN, 'tool')
  check('and so does a tool-call delta', meter.read('phases').phase === 'tool', JSON.stringify(meter.read('phases')))
  meter.push('phases', TEN, 'nonsense')
  check('an unknown phase falls back to text', meter.read('phases').phase === 'text', JSON.stringify(meter.read('phases')))
  meter.push('phases', TEN)
  check('and so does no phase at all', meter.read('phases').phase === 'text', JSON.stringify(meter.read('phases')))
}

// ---- timestamps that step backwards ---------------------------------------

{
  const { meter, at } = clocked()
  at(1000)
  meter.push('clock', TEN, 'text', 1000)
  // A frame stamped earlier than the previous delta must not produce a negative
  // span; it is held at the last delta's time instead.
  meter.push('clock', TEN, 'text', 400)
  at(1200)
  const reading = meter.read('clock')
  check('a backwards timestamp does not shorten the span', reading.ms === MIN_SPAN_MS, JSON.stringify(reading))
  check('and both deltas are still counted', reading.tokens === 20, JSON.stringify(reading))
  check('and it is not a negative rate', reading.tps > 0, JSON.stringify(reading))
  check('and the late delta really was held at the earlier time', meter.sessions.get('clock').marks.at(-1)?.at === 1000, JSON.stringify(meter.sessions.get('clock').marks))
}

{
  const { meter, at } = clocked()
  at(5000)
  // A frame carrying its own time is timed by the host, not by this process.
  meter.push('hosted', TEN, 'text', 1000)
  check("a frame's own timestamp is what the step is timed from", meter.sessions.get('hosted').marks[0]?.at === 1000, JSON.stringify(meter.sessions.get('hosted').marks))
  at(1200)
  const reading = meter.read('hosted')
  check('so a clock far ahead of it does not age the step out', reading.active === true, JSON.stringify(reading))
  at(5000)
  check('while the process clock alone would have', meter.read('hosted').active === false, JSON.stringify(meter.read('hosted')))
}

// ---- settling: the authoritative reading ----------------------------------

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('one', TEN)
  }
  const settled = meter.settle('one', 100)
  check('a settle reports what it settled', settled !== null && settled.tokens === 100, JSON.stringify(settled))
  const reading = meter.read('one')
  check('a settled step leaves a last reading', reading.last !== null, JSON.stringify(reading))
  check('and it reports the provider own token count', reading.last?.tokens === 100, JSON.stringify(reading.last))
  check('over the time the step took', reading.last?.ms === 900, JSON.stringify(reading.last))
  check('at the rate it actually produced', reading.last?.tps === 111.1, JSON.stringify(reading.last))
  check('and it carries the moment it settled', typeof reading.last?.at === 'number' && reading.last.at > 0, JSON.stringify(reading.last))
  check('the step is over, so the live window is too', reading.active === false && reading.tps === 0, JSON.stringify(reading))
  check('and settling moved the revision', reading.revision === 11, String(reading.revision))
}

{
  const { meter, advance } = clocked()
  // A step the host timed itself, with no delta this process ever saw. The
  // authoritative count must not be thrown away just because the stream was not
  // observed — but a call with neither a count nor a duration must not create a
  // session either.
  advance(10)
  check('a settle with no stream and no duration settles nothing', meter.settle('ghost', 100) === null, 'settled')
  check('and it leaves no session behind', meter.sessions.has('ghost') === false, JSON.stringify([...meter.sessions.keys()]))
  check('nor a density', meter.ratios.has('ghost') === false, String(meter.ratios.get('ghost')))
  const settled = meter.settle('ghost', 120, 2000)
  check('a settle with the host own duration settles', settled !== null && settled.tokens === 120, JSON.stringify(settled))
  check('at the rate those two numbers describe', settled?.tps === 60, JSON.stringify(settled))
  check('and it is readable as the last step', meter.read('ghost').last?.tps === 60, JSON.stringify(meter.read('ghost').last))
}

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('override', TEN)
  }
  // The host's own timestamps outrank this process's arithmetic: a step whose
  // deltas arrived while the host was busy must not be timed from the wrong
  // start.
  const settled = meter.settle('override', 100, 2000)
  check('the host duration wins over the observed span', settled?.ms === 2000, JSON.stringify(settled))
  check('and the rate follows it', settled?.tps === 50, JSON.stringify(settled))
}

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('bad', TEN)
  }
  const before = meter.read('bad').revision
  check('a settle without a count settles nothing', meter.settle('bad', undefined) === null, 'settled')
  check('nor does a NaN count', meter.settle('bad', Number.NaN) === null, 'settled')
  check('nor a negative one', meter.settle('bad', -5) === null, 'settled')
  check('nor a zero one', meter.settle('bad', 0) === null, 'settled')
  check('and no density is learned from any of them', meter.ratios.has('bad') === false, String(meter.ratios.get('bad')))
  check('and nothing is settled either', meter.read('bad').last === null, JSON.stringify(meter.read('bad').last))
  // A refused settle still ended the step it was asked about, so a request
  // waiting on the old revision has to be told — otherwise the badge keeps a live
  // number for a step that is over until the long poll's own deadline.
  check('and the step it refused is no longer live', meter.read('bad').active === false, JSON.stringify(meter.read('bad')))
  check('and a waiting long poll is woken for it', meter.read('bad').revision > before, `${before} -> ${meter.read('bad').revision}`)
}

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('empty', TEN)
  }
  const first = meter.settle('empty', 100, 1000)
  const before = meter.read('empty')
  // The premise, asserted: without it the comparison below would be two nulls
  // and could never fail.
  check('the first settle produced a reading to protect', first !== null && before.last?.tokens === 100, JSON.stringify([first, before.last]))
  // A settle that never saw a delta and was given no duration has nothing to
  // divide: it must not overwrite the reading the reader actually watched, and
  // it must not pretend something changed.
  const settled = meter.settle('empty', 500)
  const after = meter.read('empty')
  check('a settle with no stream behind it settles nothing', settled === null, JSON.stringify(settled))
  check('and it keeps the reading that was there', after.last?.tokens === before.last?.tokens, JSON.stringify([before.last, after.last]))
  check('and it does not move the revision either', after.revision === before.revision, `${before.revision} -> ${after.revision}`)
}

// ---- the single-frame burst guard -----------------------------------------

{
  const { meter, advance } = clocked()
  advance(100)
  meter.push('flush', TEN)
  advance(50)
  meter.push('flush', TEN)
  const first = meter.settle('flush', 60, 1200)
  const before = meter.read('flush')
  const density = meter.ratios.get('flush')
  check('the first settle produced a reading to protect', first !== null && before.last?.tokens === 60, JSON.stringify([first, before.last]))
  // A cached reply delivered in one frame: 120 tokens over twenty milliseconds
  // is six thousand a second, and it is not a speed. It must not replace the
  // reading on screen and must not teach a density.
  const settled = meter.settle('flush', 120, 20)
  const after = meter.read('flush')
  check('a one-frame flush settles nothing', settled === null, JSON.stringify(settled))
  check('and the real reading survives it', after.last?.tokens === before.last?.tokens && after.last?.tps === before.last?.tps, JSON.stringify([before.last, after.last]))
  check('and the density it would have taught is not learned', meter.ratios.get('flush') === density, `${density} -> ${meter.ratios.get('flush')}`)
  check('but the long poll is still told something happened', after.revision === before.revision + 1, `${before.revision} -> ${after.revision}`)
}

{
  const { meter } = clocked()
  // The same guard must not swallow an ordinary short step: a small reply that
  // took 150ms is a real, if unremarkable, reading.
  const settled = meter.settle('short', 12, 150)
  check('a short step under the burst size still settles', settled !== null && settled.tokens === 12, JSON.stringify(settled))
  check('at the floor rather than at its own 150ms', settled?.ms === MIN_SPAN_MS, JSON.stringify(settled))
}

// ---- the very short reply guard -------------------------------------------

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('tiny', TEN)
  }
  const first = meter.settle('tiny', 100, 1000)
  const before = meter.read('tiny').last
  check('the first settle produced a reading to protect', first !== null && before?.tokens === 100, JSON.stringify([first, before]))
  // A two-token answer has a duration made almost entirely of overhead. It may
  // not replace the speed of the reply the reader actually watched.
  const settled = meter.settle('tiny', 2, 300)
  const after = meter.read('tiny').last
  check('a two-token reply settles nothing', settled === null, JSON.stringify(settled))
  check('and the real reading is still the one on screen', after?.tokens === before?.tokens, JSON.stringify([before, after]))
}

{
  const { meter } = clocked()
  // With nothing on screen there is nothing to protect, so even a tiny reply is
  // worth showing — otherwise a conversation made of short answers stays empty.
  const settled = meter.settle('first', 2, 300)
  check('a tiny first reply still settles', settled !== null && settled.tokens === 2, JSON.stringify(settled))
  check('and it is readable', meter.read('first').last?.tokens === 2, JSON.stringify(meter.read('first').last))
}

// ---- learning the density -------------------------------------------------

{
  const { meter, advance } = clocked()
  // A hundred estimated tokens over a second, and the provider says 150.
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('ratio', TEN)
  }
  meter.settle('ratio', 150, 1000)
  // One sample of 1.5, approached at 0.3: the density is not replaced, it moves.
  const learned = meter.ratios.get('ratio')
  check('a density is approached, not overwritten', Math.abs(learned - (1 * 0.7 + 1.5 * 0.3)) < 1e-9, String(learned))
  const next = meter.read('ratio')
  check('and it is not applied to a step that is over', next.tokens === 0, JSON.stringify(next))
  meter.begin('ratio')
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('ratio', TEN)
  }
  const scaled = meter.read('ratio')
  check('but it does scale the next live reading', scaled.tokens === Math.round(100 * learned), `${scaled.tokens} vs ${Math.round(100 * learned)}`)
}

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('floor', 'x'.repeat(400))
  }
  // A thousand estimated tokens against twenty reported is a quotient of 0.02,
  // which is not a tokenizer — it is a provider counting something else.
  meter.settle('floor', 20, 1000)
  const learned = meter.ratios.get('floor')
  check('an implausibly low density is clamped', Math.abs(learned - (1 * 0.7 + RATIO_FLOOR * 0.3)) < 1e-9, String(learned))
}

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 2; index += 1) {
    advance(300)
    meter.push('ceiling', TEN)
  }
  // Twenty estimated tokens against a thousand reported: 50, clamped to 2.5.
  meter.settle('ceiling', 1000, 600)
  const learned = meter.ratios.get('ceiling')
  check('an implausibly high density is clamped', Math.abs(learned - (1 * 0.7 + RATIO_CEILING * 0.3)) < 1e-9, String(learned))
}

{
  const { meter, advance } = clocked()
  // Ten estimated tokens is below the calibration floor: the quotient would be
  // noise, so nothing is learned at all.
  advance(100)
  meter.push('small', TEN)
  meter.settle('small', 40, 1000)
  check('a step too small to mean anything teaches no density', meter.ratios.has('small') === false, String(meter.ratios.get('small')))
  check('though it still settles its own reading', meter.read('small').last?.tokens === 40, JSON.stringify(meter.read('small').last))
}

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(30)
    meter.push('quick', TEN)
  }
  // Three hundred milliseconds is mostly time-to-first-token; the quotient says
  // nothing about density.
  meter.settle('quick', 100, 300)
  check('a step too short to mean anything teaches no density', meter.ratios.has('quick') === false, String(meter.ratios.get('quick')))
}

// ---- a change of model resets the density ---------------------------------

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('switch', TEN)
  }
  // A hundred estimated tokens against two hundred reported: a sample of two,
  // approached at 0.3 from one.
  meter.settle('switch', 200, 1000, 'provider-a/model-a')
  check('the first settle records the model', meter.modelKeys.get('switch') === 'provider-a/model-a', String(meter.modelKeys.get('switch')))
  const learned = meter.ratios.get('switch')
  check('and learns a density from it', Math.abs(learned - (1 * 0.7 + 2 * 0.3)) < 1e-9, String(learned))
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('switch', TEN)
  }
  // The same estimator, a different model's tokenizer: the density the previous
  // model taught must not be the starting point for this one.
  meter.settle('switch', 150, 1000, 'provider-b/model-b')
  check('a different model is recorded', meter.modelKeys.get('switch') === 'provider-b/model-b', String(meter.modelKeys.get('switch')))
  const relearned = meter.ratios.get('switch')
  check('and it starts from one rather than from the old scale', Math.abs(relearned - (1 * 0.7 + 1.5 * 0.3)) < 1e-9, String(relearned))
}

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('same', TEN)
  }
  meter.settle('same', 150, 1000, 'provider-a/model-a')
  const first = meter.ratios.get('same')
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('same', TEN)
  }
  meter.settle('same', 150, 1000, 'provider-a/model-a')
  const second = meter.ratios.get('same')
  check('the same model keeps the density it already had', first !== undefined && second !== undefined && second > first, `${first} -> ${second}`)
}

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('blank', TEN)
  }
  // An unknown model is not a change of model: the session simply cannot say
  // which one it used.
  meter.settle('blank', 150, 1000, '')
  check('an unknown model is not a change of model', meter.modelKeys.has('blank') === false, JSON.stringify([...meter.modelKeys.keys()]))
  check('and the density is still learned', meter.ratios.has('blank') === true, String(meter.ratios.get('blank')))
}

// ---- a new attempt --------------------------------------------------------

{
  const { meter, advance } = clocked()
  advance(100)
  meter.push('retry', TEN)
  advance(600)
  const before = meter.read('retry')
  check('the attempt left a reading', before.tokens > 0 && before.active === true, JSON.stringify(before))
  meter.begin('retry')
  const after = meter.read('retry')
  // `begin` clears what the step streamed, so a retry is timed from its own
  // first delta — and the badge has nothing live to show until it arrives.
  check('starting again clears the step it was measuring', after.active === false && after.tokens === 0, JSON.stringify(after))
  check('and an attempt that never settled has no reading to keep', after.last === null, JSON.stringify(after.last))
}

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('kept', TEN)
  }
  const first = meter.settle('kept', 100, 1000)
  const before = meter.read('kept').last
  // The premise, asserted: without it the comparison below would be two nulls
  // and could never fail.
  check('the settle produced a reading to protect', first !== null && before?.tokens === 100, JSON.stringify([first, before]))
  meter.begin('kept')
  const after = meter.read('kept').last
  check('a new attempt does not erase the settled reading', after?.tokens === before?.tokens && after?.tps === before?.tps, JSON.stringify([before, after]))
}

{
  const fresh = clocked()
  fresh.meter.begin('never-seen')
  check('a begin for an unknown session allocates nothing', fresh.meter.sessions.has('never-seen') === false, JSON.stringify([...fresh.meter.sessions.keys()]))
  fresh.meter.abandon('never-seen')
  check('and neither does an abandon', fresh.meter.sessions.has('never-seen') === false, JSON.stringify([...fresh.meter.sessions.keys()]))
}

// ---- an abandoned attempt -------------------------------------------------

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('abandoned', TEN)
  }
  const first = meter.settle('abandoned', 100, 1000)
  const before = meter.read('abandoned')
  const density = meter.ratios.get('abandoned')
  check('the settle produced a reading to protect', first !== null && before.last?.tokens === 100, JSON.stringify([first, before.last]))
  advance(100)
  meter.push('abandoned', TEN)
  const streaming = meter.read('abandoned')
  check('the next attempt is live', streaming.active === true, JSON.stringify(streaming))
  meter.abandon('abandoned')
  const after = meter.read('abandoned')
  check('abandoning clears the step', after.active === false && after.tokens === 0, JSON.stringify(after))
  check('and it keeps the reading of the step that settled', after.last?.tokens === before.last?.tokens, JSON.stringify([before.last, after.last]))
  check('and it wakes a waiting long poll', after.revision === streaming.revision + 1, `${streaming.revision} -> ${after.revision}`)
  check('and it leaves the density alone', meter.ratios.get('abandoned') === density, `${density} -> ${meter.ratios.get('abandoned')}`)
}

{
  const { meter, advance } = clocked()
  // An abandoned attempt must not be counted into the retry's density: the
  // retry's usage covers its own tokens only.
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('retry2', TEN)
  }
  meter.abandon('retry2')
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('retry2', TEN)
  }
  meter.settle('retry2', 150, 1000)
  const learned = meter.ratios.get('retry2')
  check('the retry learns from its own text alone', Math.abs(learned - (1 * 0.7 + 1.5 * 0.3)) < 1e-9, String(learned))
}

// ---- restoring a reading this process never measured ----------------------

{
  const { meter } = clocked()
  meter.hydrateLast('restored', { tokens: 120, ms: 2000, at: 5000 })
  const reading = meter.read('restored')
  check('a stored reading comes back as the last step', reading.last?.tokens === 120 && reading.last?.ms === 2000, JSON.stringify(reading.last))
  check('at the rate those two numbers describe', reading.last?.tps === 60, JSON.stringify(reading.last))
  check('with the moment it was taken', reading.last?.at === 5000, JSON.stringify(reading.last))
  check('and the session is not live', reading.active === false, JSON.stringify(reading))
  check('and hydrating moved the revision, so a long poll wakes', reading.revision === 1, String(reading.revision))
}

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('mine', TEN)
  }
  meter.settle('mine', 100, 1000)
  const before = meter.read('mine').last
  meter.hydrateLast('mine', { tokens: 999, ms: 1000, at: 99999 })
  const after = meter.read('mine').last
  check('a stored reading never replaces one this process settled', after?.tokens === before?.tokens, JSON.stringify([before, after]))
}

{
  const { meter } = clocked()
  meter.hydrateLast('rubbish', null)
  meter.hydrateLast('rubbish', undefined)
  meter.hydrateLast('rubbish', { tokens: 0, ms: 1000, at: 1 })
  meter.hydrateLast('rubbish', { tokens: 100, ms: 0, at: 1 })
  meter.hydrateLast('rubbish', { tokens: Number.NaN, ms: 1000, at: 1 })
  meter.hydrateLast('rubbish', { tokens: 100, ms: Number.POSITIVE_INFINITY, at: 1 })
  meter.hydrateLast('rubbish', 'a string')
  meter.hydrateLast('rubbish', [1, 2, 3])
  check('a stored reading that says nothing usable installs nothing', meter.sessions.has('rubbish') === false, JSON.stringify([...meter.sessions.keys()]))
  check('and reading it is still an empty session', meter.read('rubbish').last === null, JSON.stringify(meter.read('rubbish')))
}

{
  const { meter } = clocked()
  // A timestamp this build cannot use is not a reason to refuse the sample: the
  // two numbers that make a rate are both there, and the moment it was taken is
  // only used to decide which of two copies is newer.
  meter.hydrateLast('oddAt', { tokens: 100, ms: 1000, at: -5 })
  check('a stored reading with an unusable timestamp still installs', meter.read('oddAt').last?.tps === 100, JSON.stringify(meter.read('oddAt').last))
  check('with that moment left at zero', meter.read('oddAt').last?.at === 0, JSON.stringify(meter.read('oddAt').last))
}

{
  const { meter } = clocked()
  meter.hydrateLast('noAt', { tokens: 100, ms: 1000 })
  check('a stored reading without a timestamp still installs', meter.read('noAt').last?.tps === 100, JSON.stringify(meter.read('noAt').last))
  check('with the moment it was taken left at zero', meter.read('noAt').last?.at === 0, JSON.stringify(meter.read('noAt').last))
}

// ---- the last reading outlives the window ---------------------------------

{
  const { meter, advance } = clocked()
  for (let index = 0; index < 10; index += 1) {
    advance(100)
    meter.push('stand', TEN)
  }
  meter.settle('stand', 100, 1000)
  advance(30_000)
  const later = meter.read('stand')
  check('the live window has emptied by then', later.active === false, JSON.stringify(later))
  check('but the last reading is still there', later.last !== null, JSON.stringify(later))
  check('and it still describes the step that ended', later.last?.tokens === 100, JSON.stringify(later.last))
}

// ---- sessions do not grow without bound -----------------------------------

{
  const { meter, advance } = clocked()
  advance(100)
  meter.push('gone', TEN)
  meter.settle('gone', 10, 1000, 'provider/model')
  meter.forget('gone')
  check('a disposed session keeps no speed', meter.sessions.has('gone') === false, String(meter.sessions.size))
  check('and no density either', meter.ratios.has('gone') === false, String(meter.ratios.size))
  check('and no model either', meter.modelKeys.has('gone') === false, String(meter.modelKeys.size))
  check('forgetting a session that was never seen is not an error', meter.forget('never') === undefined, 'threw')
}

// ---- the meter refuses ids it cannot key on --------------------------------

{
  const { meter } = clocked()
  meter.push('', TEN)
  meter.push(undefined, TEN)
  meter.settle('', 10, 1000)
  meter.hydrateLast('', { tokens: 10, ms: 1000, at: 1 })
  check('an empty id is not a session', meter.sessions.size === 0, String(meter.sessions.size))
  const reading = meter.read('')
  check('and reading it is not active', reading.active === false && reading.tps === 0, JSON.stringify(reading))
}

// ---- a delta that carries no text -----------------------------------------

{
  const { meter } = clocked()
  meter.push('blank', '')
  meter.push('blank', undefined)
  check('a delta with no text is not a mark', meter.sessions.get('blank')?.marks.length === 0, JSON.stringify(meter.sessions.get('blank')))
  check('and it is not an active reading', meter.read('blank').active === false, JSON.stringify(meter.read('blank')))
  check('and it did not move the revision', meter.read('blank').revision === 0, String(meter.read('blank').revision))
}

// ---- a trickle ------------------------------------------------------------

{
  const { meter, advance } = clocked()
  meter.push('slow', 'x'.repeat(4))
  advance(MIN_SPAN_MS)
  const reading = meter.read('slow')
  // One token in eight hundred milliseconds is 1.25 a second, and a number that
  // small has to survive rounding in the badge rather than being reported as
  // zero by the meter.
  check('a trickle is still a positive speed', reading.tps > 0, JSON.stringify(reading))
  check('and it is the trickle it should be', reading.tps === 1.3, JSON.stringify(reading))
}

const summary = `${passed} passed, ${failed} failed`

if (failed > 0) {
  for (const failure of failures) console.log(`FAIL ${failure}`)
  console.log(summary)
  process.exit(1)
}
console.log(summary)
