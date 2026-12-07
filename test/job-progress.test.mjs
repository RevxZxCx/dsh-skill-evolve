/**
 * The background-progress parser, layer by layer.
 *
 * The feature's promise is "never invent a percentage". Every block here is one
 * of the ways that promise is kept or broken: an explicit OSC frame wins, a
 * bare fraction has to rise twice, a date is not a fraction, an ETA is dropped
 * when the reading goes stale, and a line that is only a separator does not fill
 * the sixty-line window.
 */
import {
  CommandDurationHistory,
  ETA_RATE_ALPHA,
  ETA_STALE_MS,
  MAX_HISTORY_SAMPLES,
  MAX_HISTORY_SIGNATURES,
  MAX_LOG_LINES,
  MIN_ETA_RUNTIME_MS,
  MIN_FRACTION_RISES,
  commandSignature,
  createProgressParser,
  medianOf,
  stripAnsi,
  validFraction,
  withoutNoise,
} from '../packages/ui-evolve/lib/job-progress.js'

let passed = 0
let failed = 0
const failures = []

function check(label, ok, detail) {
  if (ok === true) {
    passed += 1
    return
  }
  failed += 1
  failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

// ---- OSC 9;4, the explicit layer -------------------------------------------

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('\x1b]9;4;1;42\x07', 1000)
  const snap = parser.snapshot(1000)
  check('OSC state 1 states a determinate percentage', snap.mode === 'determinate' && snap.percent === 42, JSON.stringify(snap))
  check('and remembers the OSC state', snap.oscState === 1, String(snap.oscState))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('\x1b]9;4;1;42\x07', 1000)
  parser.feed('\x1b]9;4;3\x07', 2000)
  const snap = parser.snapshot(2000)
  check('OSC state 3 is an explicit indeterminate', snap.mode === 'indeterminate' && snap.percent === undefined, JSON.stringify(snap))
  parser.feed('\x1b]9;4;1;60\x1b\\', 3000)
  check('state 1 with an ST terminator still works', parser.snapshot(3000).percent === 60, JSON.stringify(parser.snapshot(3000)))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('\x1b]9;4;1;42\x07', 1000)
  parser.feed('\x1b]9;4;0\x07', 2000)
  const snap = parser.snapshot(2000)
  check('OSC state 0 clears the explicit percentage', snap.mode === 'indeterminate' && snap.percent === undefined, JSON.stringify(snap))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('\x1b]9;4;1;42\x07', 1000)
  parser.feed('\x1b]9;4;4\x07', 2000)
  const snap = parser.snapshot(2000)
  check('state 4 (warning) does not erase a known percentage', snap.percent === 42 && snap.oscState === 4, JSON.stringify(snap))
  parser.feed('\x1b]9;4;2\x07', 3000)
  check('state 2 (error) is carried without changing the number', parser.snapshot(3000).percent === 42 && parser.snapshot(3000).oscState === 2, JSON.stringify(parser.snapshot(3000)))
}

// ---- ANSI, carriage returns, partial lines --------------------------------

check('stripAnsi removes CSI colour codes', stripAnsi('\x1b[31mred\x1b[0m') === 'red', JSON.stringify(stripAnsi('\x1b[31mred\x1b[0m')))
check('stripAnsi removes an unrelated OSC title', stripAnsi('\x1b]0;title\x07text') === 'text', JSON.stringify(stripAnsi('\x1b]0;title\x07text')))

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('starting\x1b[2K\rprogress: 20%\n', 1000)
  check('an isolated carriage return keeps the overwritten line', parser.snapshot(1000).lastLine === 'progress: 20%', JSON.stringify(parser.snapshot(1000).lastLine))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  // The same line redrawn with `\r` in two different reads. The cursor must be
  // carried across reads; concatenating the segments produces `10%20%`.
  parser.feed('progress: 10%\r', 1000)
  parser.feed('progress: 20%\r', 2000)
  parser.feed('\n', 3000)
  check('a redrawn line overwrites rather than concatenating', parser.snapshot(3000).lastLine === 'progress: 20%', JSON.stringify(parser.snapshot(3000).lastLine))
  check('and its percentage is the last one drawn', parser.snapshot(3000).percent === 20, JSON.stringify(parser.snapshot(3000)))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('first half', 1000)
  check('an unterminated chunk is not committed yet', parser.snapshot(1000).lastLine === undefined, JSON.stringify(parser.snapshot(1000)))
  parser.feed(' of a sentence\nsecond\n', 2000)
  const lines = parser.tail()
  check('a line split across reads is reconstructed', lines[0] === 'first half of a sentence', JSON.stringify(lines))
  check('and the following line is committed too', lines[1] === 'second', JSON.stringify(lines))
}

// ---- L2 fractions ---------------------------------------------------------

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('[12/74]\n', 1000)
  check('one bare fraction is only a candidate', parser.snapshot(1000).mode === 'indeterminate', JSON.stringify(parser.snapshot(1000)))
  parser.feed('[46/74]\n', 2000)
  check('a second rise is still not enough', parser.snapshot(2000).mode === 'indeterminate', JSON.stringify(parser.snapshot(2000)))
  parser.feed('[48/74]\n', 3000)
  const snap = parser.snapshot(3000)
  check('two rises on the same denominator confirm the fraction', snap.mode === 'determinate' && snap.current === 48 && snap.total === 74, JSON.stringify(snap))
  check('and the percentage is rounded from it', snap.percent === Math.round((48 / 74) * 100), String(snap.percent))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('Step 2/5: build\n', 1000)
  const snap = parser.snapshot(1000)
  check('an explicit Step fraction is believed at once', snap.mode === 'determinate' && snap.percent === 40, JSON.stringify(snap))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('progress: 65%\n', 1000)
  check('an explicit percentage is believed at once', parser.snapshot(1000).percent === 65, JSON.stringify(parser.snapshot(1000)))
}

{
  // CJK words are not `\w`, so a `\b` around them never matches. These are the
  // shapes a Chinese build log actually prints.
  const fraction = createProgressParser({ startedAt: 0 })
  fraction.feed('进度: 3/10\n', 1000)
  check('a Chinese progress fraction is read at once', fraction.snapshot(1000).percent === 30, JSON.stringify(fraction.snapshot(1000)))
  const step = createProgressParser({ startedAt: 0 })
  step.feed('阶段 2/5\n', 1000)
  check('a Chinese Step fraction is read at once', step.snapshot(1000).percent === 40, JSON.stringify(step.snapshot(1000)))
  const percent = createProgressParser({ startedAt: 0 })
  percent.feed('完成 65%\n', 1000)
  check('a Chinese completion percentage is read at once', percent.snapshot(1000).percent === 65, JSON.stringify(percent.snapshot(1000)))
}

{
  // A CSI code split across two ring reads. The first read must not eat the
  // half it holds (`\x1b[3`), and the second must not leave `1m` in the log.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('a\x1b[3', 1000)
  parser.feed('1mred\n', 2000)
  check('a split CSI sequence is stitched back together', parser.snapshot(2000).lastLine === 'ared', JSON.stringify(parser.snapshot(2000).lastLine))
}

{
  // An OSC frame split after its semicolon: the percentage is in the second
  // read, and losing the first half would lose the number entirely.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('a\x1b]9;4;1;', 1000)
  parser.feed('55\x07b\n', 2000)
  check('a split OSC frame keeps its percentage', parser.snapshot(2000).percent === 55, JSON.stringify(parser.snapshot(2000)))
  check('and its payload is not left in the log', parser.snapshot(2000).lastLine === 'ab', JSON.stringify(parser.snapshot(2000).lastLine))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('100% complete\n', 1000)
  check('a bare 100% in prose is not a progress reading', parser.snapshot(1000).mode === 'indeterminate', JSON.stringify(parser.snapshot(1000)))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('2026-12-07 3/10\n', 1000)
  check('a date beside a fraction does not confirm it', parser.snapshot(1000).mode === 'indeterminate', JSON.stringify(parser.snapshot(1000)))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('v1.2.3 3/10\n', 1000)
  check('a version beside a fraction does not confirm it', parser.snapshot(1000).mode === 'indeterminate', JSON.stringify(parser.snapshot(1000)))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('GET http://host/api 200 OK\n', 1000)
  check('a URL and HTTP status are not progress', parser.snapshot(1000).mode === 'indeterminate', JSON.stringify(parser.snapshot(1000)))
}

check('withoutNoise blanks a date', withoutNoise('2026-12-07 3/10').includes('2026-12-07') === false, withoutNoise('2026-12-07 3/10'))
check('validFraction rejects a numerator above the denominator', validFraction(11, 10) === false && validFraction(0, 2) === true && validFraction(1, 1) === false)

// ---- L1 host progress -----------------------------------------------------

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.setHostProgress('3/10', 1000)
  const snap = parser.snapshot(1000)
  check('the host progress line is authoritative', snap.mode === 'determinate' && snap.current === 3 && snap.total === 10, JSON.stringify(snap))
  parser.setHostProgress('compiling', 2000)
  check('a phase-only host line falls back to indeterminate', parser.snapshot(2000).mode === 'indeterminate', JSON.stringify(parser.snapshot(2000)))
  check('while keeping the phase as a label', parser.snapshot(2000).label === 'compiling', JSON.stringify(parser.snapshot(2000)))
}

{
  // A workflow that reports only a text phase must not shadow a number the
  // same job put on stdout or in an OSC frame. The host text is a label, not a
  // veto on every later source.
  const parser = createProgressParser({ startedAt: 0 })
  parser.setHostProgress('Phase 1: scanning', 1000)
  parser.feed('\x1b]9;4;1;40\x07', 2000)
  const osc = parser.snapshot(2000)
  check('a phase-only host line does not hide OSC progress', osc.mode === 'determinate' && osc.percent === 40, JSON.stringify(osc))
  check('and the host phase is still the label', osc.label === 'Phase 1: scanning', JSON.stringify(osc.label))

  const second = createProgressParser({ startedAt: 0 })
  second.setHostProgress('Phase 1: scanning', 1000)
  second.feed('Step 2/5: build\n', 2000)
  const fraction = second.snapshot(2000)
  check('nor does it hide an explicit stdout fraction', fraction.mode === 'determinate' && fraction.percent === 40, JSON.stringify(fraction))
}

{
  // A host *determinate* line still wins over a later OSC frame: the host is
  // the producer's own statement, and mixing the two sources must not make the
  // precedence depend on which one arrived last.
  const parser = createProgressParser({ startedAt: 0 })
  parser.setHostProgress('2/5', 1000)
  parser.feed('\x1b]9;4;1;80\x07', 2000)
  const snap = parser.snapshot(2000)
  check('host determinate progress stays ahead of OSC', snap.mode === 'determinate' && snap.percent === 40 && snap.current === 2 && snap.total === 5, JSON.stringify(snap))
}

// ---- ETA ------------------------------------------------------------------

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('progress: 5%\n', 0)
  parser.feed('progress: 20%\n', 5000)
  check('one rise is not enough for an ETA', parser.snapshot(5000).etaMs === undefined, JSON.stringify(parser.snapshot(5000)))
  parser.feed('progress: 35%\n', 10000)
  const snap = parser.snapshot(10000)
  // Both rises are 15% over 5000ms, so the rate is exactly 0.003 %/ms.
  const expected = Math.round(65 / (15 / 5000))
  check('two rises and five seconds produce an ETA', snap.etaMs === expected, `${snap.etaMs} vs ${expected}`)
  check('a stale reading drops the ETA', parser.snapshot(10000 + ETA_STALE_MS + 1).etaMs === undefined, JSON.stringify(parser.snapshot(10000 + ETA_STALE_MS + 1)))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('progress: 5%\n', 0)
  parser.feed('progress: 50%\n', 1000)
  parser.feed('progress: 96%\n', 2000)
  check('the ETA is suppressed above 95%', parser.snapshot(2000).etaMs === undefined, JSON.stringify(parser.snapshot(2000)))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('progress: 5%\n', 0)
  parser.feed('progress: 20%\n', 1000)
  parser.feed('progress: 10%\n', 2000)
  parser.feed('progress: 25%\n', 3000)
  check('a backwards reading clears the rate and its rises', parser.snapshot(3000).etaMs === undefined, JSON.stringify(parser.snapshot(3000)))
}

// ---- line window and labels ----------------------------------------------

{
  const parser = createProgressParser({ startedAt: 0 })
  for (let index = 0; index < MAX_LOG_LINES + 10; index += 1) parser.feed(`line ${index}\n`, index)
  const tail = parser.tail()
  check('the log window keeps only its cap', tail.length === MAX_LOG_LINES, String(tail.length))
  check('and the stored window is capped too', parser.lines.length === MAX_LOG_LINES, String(parser.lines.length))
  check('and it is the newest tail', tail[tail.length - 1] === `line ${MAX_LOG_LINES + 9}`, tail[tail.length - 1])
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('---\n---\n', 1000)
  check('pure separators are not pushed as log lines', parser.tail().length === 0, JSON.stringify(parser.tail()))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('=== build phase ===\n', 1000)
  check('an equals heading names the phase', parser.snapshot(1000).label === 'build phase', JSON.stringify(parser.snapshot(1000).label))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('=== [gate:mutate] node scripts/mutate-speed.mjs ===\n', 1000)
  check('a banner names the tool', parser.snapshot(1000).label === 'gate:mutate', JSON.stringify(parser.snapshot(1000).label))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('x'.repeat(400) + '\n', 1000)
  check('one log line is capped', parser.tail()[0].length === 240, String(parser.tail()[0].length))
}

// ---- duration history -----------------------------------------------------

{
  check('commandSignature drops flags and keeps a script path', commandSignature('npm run gate:mutate -- --changed') === 'npm run gate:mutate', commandSignature('npm run gate:mutate -- --changed'))
  check('commandSignature drops a trailing directory argument', commandSignature('rg -n "subagent" packages/') === 'rg -n', commandSignature('rg -n "subagent" packages/'))
  check('commandSignature keeps a script path', commandSignature('node scripts/mutate-speed.mjs') === 'node scripts/mutate-speed.mjs', commandSignature('node scripts/mutate-speed.mjs'))
}

{
  const history = new CommandDurationHistory()
  check('an unknown signature has no median', history.median('unknown') === null)
  history.record('npm run gate:mutate', 10000)
  history.record('npm run gate:mutate', 20000)
  history.record('npm run gate:mutate', 30000)
  check('the median is the middle duration', history.median('npm run gate:mutate') === 20000, String(history.median('npm run gate:mutate')))
  history.record('npm run gate:mutate', 40000)
  check('an even sample takes the middle two', history.median('npm run gate:mutate') === 25000, String(history.median('npm run gate:mutate')))
  for (let index = 0; index < MAX_HISTORY_SAMPLES + 5; index += 1) history.record('npm run gate:mutate', 1000 + index)
  check('one signature keeps a bounded number of samples', history.entries.get('npm run gate:mutate').length === MAX_HISTORY_SAMPLES, String(history.entries.get('npm run gate:mutate').length))
}

{
  const history = new CommandDurationHistory()
  for (let index = 0; index < MAX_HISTORY_SIGNATURES + 5; index += 1) history.record(`cmd ${index}`, 1000)
  check('the history keeps a bounded number of signatures', history.size === MAX_HISTORY_SIGNATURES, String(history.size))
  check('and forgets the oldest first', history.median('cmd 0') === null && history.median(`cmd ${MAX_HISTORY_SIGNATURES + 4}`) === 1000, String(history.size))
}

check('medianOf answers null for an empty list', medianOf([]) === null)
check('the published constants are the ones the code uses', MIN_FRACTION_RISES === 2 && MIN_ETA_RUNTIME_MS === 5000 && ETA_STALE_MS === 15000 && ETA_RATE_ALPHA === 0.3)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}
