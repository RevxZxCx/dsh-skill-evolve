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
  // An unterminated line is now visible as the transient frame (docs/39 A2:
  // `curl`/`tqdm` may never send a newline) but must not enter the log.
  check('an unterminated chunk shows as the transient frame', parser.snapshot(1000).lastLine === 'first half', JSON.stringify(parser.snapshot(1000)))
  check('but is not committed to the log', parser.tail().length === 0, JSON.stringify(parser.tail()))
  parser.feed(' of a sentence\nsecond\n', 2000)
  const lines = parser.tail()
  check('a line split across reads is reconstructed', lines[0] === 'first half of a sentence', JSON.stringify(lines))
  check('and the following line is committed too', lines[1] === 'second', JSON.stringify(lines))
  check('and the transient frame is cleared by the newline', parser.snapshot(2000).lastLine === 'second', JSON.stringify(parser.snapshot(2000)))
}

{
  // A chunk that ends with both a newline and a redrawn frame must commit the
  // line it continued, not drop the part that arrived before this read.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('hello ', 1000)
  parser.feed('world\n45% 10MB/s\r', 2000)
  check('a cross-chunk line is not swallowed by the trailing frame', JSON.stringify(parser.tail()) === '["hello world"]', JSON.stringify(parser.tail()))
  check('and the frame is the current line', parser.snapshot(2000).lastLine === '45% 10MB/s', JSON.stringify(parser.snapshot(2000).lastLine))
}

{
  // A redraw that opens with `\r` replaces the whole frame: the shorter new
  // text must not leave the old tail on screen.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('Downloading 30% 10.0MB/s', 1000)
  parser.feed('\r40% 12.0MB/s', 2000)
  check('a carriage-return redraw replaces the frame', parser.snapshot(2000).lastLine === '40% 12.0MB/s', JSON.stringify(parser.snapshot(2000).lastLine))
  check('and its percentage is the new one', parser.snapshot(2000).percent === 40, JSON.stringify(parser.snapshot(2000)))
}

{
  // A chunk that opens with `\n` closes the line this channel had buffered;
  // the line must be committed, not discarded.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('first half', 1000)
  parser.feed('\n', 2000)
  check('a bare newline commits the buffered line', JSON.stringify(parser.tail()) === '["first half"]', JSON.stringify(parser.tail()))
  check('and it becomes the committed line', parser.snapshot(2000).lastLine === 'first half', JSON.stringify(parser.snapshot(2000)))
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
  // The mutation this pins: a separator that is *not* suppressed fills the
  // window with `---` and pushes the useful lines out.
  parser.feed('first\n---\nsecond\n---\nthird\n', 2000)
  check('separators between real lines are suppressed too', JSON.stringify(parser.tail()) === '["first","second","third"]', JSON.stringify(parser.tail()))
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

{
  // A new stage's percentage must not be shadowed by the previous stage's
  // confirmed fraction (`git clone`'s Receiving → Resolving delta).
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('Step 1000/1000\n', 1000)
  check('the first stage is complete', parser.snapshot(1000).percent === 100 && parser.snapshot(1000).current === 1000, JSON.stringify(parser.snapshot(1000)))
  parser.feed('progress: 10%\n', 2000)
  const next = parser.snapshot(2000)
  check('a new percentage drops the old fraction', next.percent === 10 && next.current === undefined && next.total === undefined, JSON.stringify(next))
}

{
  // A line that prints both a fraction and a percentage keeps both: the
  // percentage is not a new stage, it is the same line's other reading.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('Step 3/4 progress: 75%\n', 1000)
  const snap = parser.snapshot(1000)
  check('a same-line fraction and percentage coexist', snap.current === 3 && snap.total === 4 && snap.percent === 75, JSON.stringify(snap))
}

{
  // An unrelated bare fraction (`Retrying (1/3)`) must not displace an
  // explicit stage fraction; only another explicit line or a percentage does.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('Step 3/10: build\n', 1000)
  parser.feed('processed 3/4 batches\n', 2000)
  const snap = parser.snapshot(2000)
  check('an unrelated bare fraction leaves the explicit stage alone', snap.percent === 30 && snap.current === 3 && snap.total === 10, JSON.stringify(snap))
  // A *run* of bare fractions may pass the two-rise confirmation; it still
  // must not promote over the explicit stage.
  parser.feed('Retrying (1/3)\n', 3000)
  parser.feed('Retrying (2/3)\n', 4000)
  parser.feed('Retrying (3/3)\n', 5000)
  const after = parser.snapshot(5000)
  check('and a promoted bare run does not replace it either', after.percent === 30 && after.current === 3 && after.total === 10, JSON.stringify(after))
}

check('medianOf answers null for an empty list', medianOf([]) === null)
check('the published constants are the ones the code uses', MIN_FRACTION_RISES === 2 && MIN_ETA_RUNTIME_MS === 5000 && ETA_STALE_MS === 15000 && ETA_RATE_ALPHA === 0.3)

// ---- docs/39 A1: channel isolation ---------------------------------------

{
  // A `log` phase line interleaved with the redrawn progress bar must not be
  // read as one line: each stream has its own buffer, and the transient frame
  // is only the last frame of whichever channel painted it. The `40%` chunk
  // is the continuation of the redrawn frame — the ring cut between two
  // frames — so the newest number replaces the old one.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feedChunks([
    { at: 0, text: 'downloading 30% 45.2M/s\r' },
    { at: 1, text: 'phase: scanning\n', channel: 'log' },
    { at: 2, text: '40% 45.2M/s' },
  ], 100)
  const snap = parser.snapshot(100)
  check('channel chunks feed one parser', snap.percent === 40, JSON.stringify(snap))
  check('and the committed log line is intact', JSON.stringify(parser.tail()) === '["phase: scanning"]', JSON.stringify(parser.tail()))
  check('the two streams do not share a line', snap.lastLine === '40% 45.2M/s', JSON.stringify(snap.lastLine))
}

{
  // A live frame ended by `\r` must not be appended to: the next read redraws
  // from column zero, and a summary line after the frame is its own log line.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feedChunks([{ at: 0, text: 'Fetching 512M/1024M\r' }], 1000)
  parser.feedChunks([{ at: 1, text: '45% building\n' }], 2000)
  check('a redrawn frame does not become a log prefix', JSON.stringify(parser.tail()) === '["45% building"]', JSON.stringify(parser.tail()))
  check('and the percentage comes from the new line', parser.snapshot(2000).percent === 45, JSON.stringify(parser.snapshot(2000)))
}

{
  // A log line committed on another channel must not clear this channel's
  // unfinished partial line: the two streams are independent buffers.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feedChunks([
    { at: 0, text: 'first half' },
    { at: 1, text: 'phase: scanning\n', channel: 'log' },
  ], 100)
  check('a log commit does not clear the live frame of another channel', parser.snapshot(100).lastLine === 'first half', JSON.stringify(parser.snapshot(100)))
  parser.feedChunks([{ at: 2, text: ' of a sentence\n' }], 200)
  check('a log line does not clear another channel partial', JSON.stringify(parser.tail()) === '["phase: scanning","first half of a sentence"]', JSON.stringify(parser.tail()))
}

{
  // A rate on an earlier line must not turn a later statistic into a transfer,
  // but the displayed rate survives an unrelated log line (no blinking).
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('downloading 12.5 MB/s\n', 1000)
  parser.feed('phase: scanning\n', 1500)
  check('an unrelated line keeps the displayed rate', parser.snapshot(1500).rateText === '12.5MB/s', JSON.stringify(parser.snapshot(1500)))
  parser.feed('coverage: 95% lines\n', 2000)
  check('a stale rate does not bypass F6', parser.snapshot(2000).mode === 'indeterminate', JSON.stringify(parser.snapshot(2000)))
  parser.feed('coverage: 96% lines\n', 3000)
  parser.feed('coverage: 97% lines\n', 4000)
  check('and a monotonic statistic stays indeterminate', parser.snapshot(4000).mode === 'indeterminate', JSON.stringify(parser.snapshot(4000)))
}

{
  // `gapBefore`: retention dropped bytes before this chunk, so the partial
  // line it continues is not the line the terminal holds. The stale prefix
  // must not survive into the new frame.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('progress: 55%\r', 1000)
  check('the stale frame is readable before the gap', parser.snapshot(1000).percent === 55, JSON.stringify(parser.snapshot(1000)))
  parser.feedChunks([
    { at: 2000, text: '90%\r', gapBefore: true },
  ], 2000)
  const snap = parser.snapshot(2000)
  check('gapBefore resets the transient frame', snap.lastLine === '90%', JSON.stringify(snap))
  // The gap dropped the bytes the last reading came from. The frame itself is
  // new output and is read; the old reading is not — a bare `90%` still
  // waits for the monotonic confirmation, which is the F6 rule for a bare
  // percentage, and the same rule that keeps a statistic out of the bar.
  check('and the new frame is read on top of the reset', snap.percent === undefined || snap.percent === 90, JSON.stringify(snap))
  parser.feed('progress: 95%\r', 3000)
  check('and an explicitly labelled percentage is read at once', parser.snapshot(3000).percent === 95, JSON.stringify(parser.snapshot(3000)))
}

// ---- docs/39 A2: transient frames -----------------------------------------

{
  const parser = createProgressParser({ startedAt: 0 })
  for (let index = 0; index < 5; index += 1) {
    parser.feed(`${30 + index}%  1.2 MB/s\r`, 1000 + index)
  }
  check('a redrawn frame never enters the log window', parser.tail().length === 0, JSON.stringify(parser.tail()))
  check('but the snapshot shows the newest frame', parser.snapshot(2000).lastLine === '34%  1.2 MB/s', JSON.stringify(parser.snapshot(2000).lastLine))
  // The bare `34%` is F6's bare-percentage channel: it rises every frame but
  // each rise needs the previous one, and the first frame of a run seeds it.
  // The rate next to it makes the frame a transfer line — F2's context — so
  // the percentage is believed immediately.
  check('and the transfer frame percentage is believed at once', parser.snapshot(2000).percent === 34, JSON.stringify(parser.snapshot(2000)))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('⠋ ⠙ ⠹\r', 1000)
  check('a spinner updates the clock without becoming the frame', parser.snapshot(1000).lastLine === undefined, JSON.stringify(parser.snapshot(1000)))
  parser.feed('\n', 2000)
  check('and commits nothing', parser.tail().length === 0, JSON.stringify(parser.tail()))
}

// ---- docs/39 A3: the six families -----------------------------------------

{
  // F1 — tqdm: bar glyphs plus a decimal percentage.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('45%|████▌     | 123/274 [00:05<00:06, 24.1it/s]\r', 1000)
  const snap = parser.snapshot(1000)
  check('F1 reads a bar-glyph percentage immediately', snap.percent === 45, JSON.stringify(snap))
  check('F1 extracts the rate text', snap.rateText === '24.1it/s', JSON.stringify(snap.rateText))
  check('and the frame stays out of the log', parser.tail().length === 0, JSON.stringify(parser.tail()))
}

{
  // F2 — wget non-TTY: dots plus a rate column, and a byte ratio.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('10.2M .......... 45%  2.35M/s  eta 0:00:12\r', 1000)
  const snap = parser.snapshot(1000)
  check('F2 reads a transfer-context percentage', snap.percent === 45, JSON.stringify(snap))
  check('F2 normalises the wget rate column', snap.rateText === '2.35M/s', JSON.stringify(snap.rateText))
  const dots = createProgressParser({ startedAt: 0 })
  dots.feed('50K .......... .......... .......... .......... ..........  24% 10.2M 1s\n', 1000)
  const dotSnap = dots.snapshot(1000)
  check('a wget dot line reads its percentage', dotSnap.percent === 24, JSON.stringify(dotSnap))
  check('and its unit-less rate is normalised', dotSnap.rateText === '10.2M/s', JSON.stringify(dotSnap.rateText))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('Transferred: 512M/1024M (50%), ETA 0:00:30\r', 1000)
  const snap = parser.snapshot(1000)
  check('F2 reads a byte ratio with its percentage', snap.percent === 50, JSON.stringify(snap))
  check('and keeps the ratio as text', snap.transferredText === '512M/1024M', JSON.stringify(snap.transferredText))
}

{
  // A confirmed (non-explicit) fraction is cleared as soon as a line with a
  // different denominator arrives: it cannot describe the new run.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('[1/10]\n', 0)
  parser.feed('[2/10]\n', 1000)
  parser.feed('[3/10]\n', 2000)
  check('the first run is confirmed', parser.snapshot(2000).percent === 30, JSON.stringify(parser.snapshot(2000)))
  parser.feed('[1/20]\n', 3000)
  check('a different denominator clears the old confirmed fraction', parser.snapshot(3000).mode === 'indeterminate', JSON.stringify(parser.snapshot(3000)))
}

{
  // F2 — a byte ratio without a percentage still arms the progress.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('Fetching 12.5G/50G\r', 1000)
  parser.feed('Fetching 25G/50G\r', 2000)
  parser.feed('Fetching 37.5G/50G\r', 3000)
  check('a repeated transfer ratio is believed', parser.snapshot(3000).percent === 75, JSON.stringify(parser.snapshot(3000)))
}

{
  // F3 — curl's default table: header gates, data row reads column one.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('  % Total    % Received % Xferd  Average Speed  Time   Time  Current\n', 1000)
  parser.feed('                                 Dload  Upload   Total   Spent  Left Speed\n', 1001)
  parser.feed('  0     0    0     0    0     0      0      0 --:--:-- --:--:-- --:--:--     0\n', 1002)
  const idle = parser.snapshot(1002)
  check('the idle table row reads 0 and no speed', idle.percent === 0 && (idle.rateText === undefined || idle.rateText === '0/s'), JSON.stringify(idle))
  parser.feed(' 45  1024M   45  460M    0     0  12.5M     0  0:00:38  0:00:38 --:--:-- 12.5M\n', 1003)
  const snap = parser.snapshot(1003)
  check('F3 reads the curl table percent', snap.percent === 45, JSON.stringify(snap))
  check('and its speed column', snap.rateText === '12.5M/s', JSON.stringify(snap.rateText))
}

{
  // F4 — ffmpeg: duration then per-frame time/speed.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('  Duration: 00:02:00.00, start: 0.000000, bitrate: 1918 kb/s\n', 1000)
  parser.feed('frame=  900 fps=180 q=28.0 size= 12000KiB time=00:01:00.00 bitrate=1638.4kbit/s speed= 1.8x\r', 2000)
  const snap = parser.snapshot(2000)
  check('F4 reads the media time ratio', snap.percent === 50, JSON.stringify(snap))
  check('and the ffmpeg speed', snap.rateText === '1.8x', JSON.stringify(snap.rateText))
}

{
  // F5 — build verbs and decimal percentages. `75.5` rounds to 76.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('75.5% building\n', 1000)
  check('F5 reads a build percentage', parser.snapshot(1000).percent === 76, JSON.stringify(parser.snapshot(1000)))
  const second = createProgressParser({ startedAt: 0 })
  second.feed(' 10% compiling\n', 1000)
  second.feed(' 20% compiling\n', 2000)
  // The build verb makes the percentage believed at once (F5).
  check('the percentage of the line wins over its parenthesised fraction', second.snapshot(2000).percent === 20, JSON.stringify(second.snapshot(2000)))
}

{
  // F5 relaxes the labelled percentage forms to decimals as well.
  const labelled = createProgressParser({ startedAt: 0 })
  labelled.feed('progress: 75.5%\n', 1000)
  check('a labelled decimal percentage is read at once', labelled.snapshot(1000).percent === 76, JSON.stringify(labelled.snapshot(1000)))
  const bracketed = createProgressParser({ startedAt: 0 })
  bracketed.feed('[45.5%]\n', 1000)
  check('a bracketed decimal percentage is read at once', bracketed.snapshot(1000).percent === 46, JSON.stringify(bracketed.snapshot(1000)))
}

{
  // F1 also covers `curl -#`'s bare hash bar.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('########## 45.0%\r', 1000)
  check('F1 reads a bare hash bar', parser.snapshot(1000).percent === 45, JSON.stringify(parser.snapshot(1000)))
}

{
  // A rule drawn around a statistic is still a statistic: the F1 bar gate
  // must not let `#### 95% tests passed ####` become progress.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('#### 95% tests passed ####\n', 1000)
  check('a banner about passed tests is not progress', parser.snapshot(1000).mode === 'indeterminate', JSON.stringify(parser.snapshot(1000)))
  const coverage = createProgressParser({ startedAt: 0 })
  coverage.feed('#### coverage 95% ####\n', 1000)
  check('a rule around coverage is not progress', coverage.snapshot(1000).mode === 'indeterminate', JSON.stringify(coverage.snapshot(1000)))
  const equals = createProgressParser({ startedAt: 0 })
  equals.feed('===== 45% =====\n', 1000)
  check('an equals rule is not a bar', equals.snapshot(1000).mode === 'indeterminate', JSON.stringify(equals.snapshot(1000)))
}

{
  // F6 — a bare percentage in a statistics line is not believed at once.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('coverage: 95% lines\n', 1000)
  check('F6 refuses a bare percentage on its first read', parser.snapshot(1000).mode === 'indeterminate', JSON.stringify(parser.snapshot(1000)))
}

{
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('10%\n', 1000)
  parser.feed('30%\n', 2000)
  parser.feed('50%\n', 3000)
  check('F6 believes a bare percentage after two rises', parser.snapshot(3000).percent === 50, JSON.stringify(parser.snapshot(3000)))
}

{
  // A statistic that wobbles must not become a progress bar.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('hit rate 10%\n', 1000)
  parser.feed('hit rate 30%\n', 2000)
  parser.feed('hit rate 12%\n', 3000)
  parser.feed('hit rate 40%\n', 4000)
  check('a wobbly statistic stays indeterminate', parser.snapshot(4000).mode === 'indeterminate', JSON.stringify(parser.snapshot(4000)))
}

// ---- docs/39 A4: jitter and noise ------------------------------------------

{
  // Two interleaved layers inside the 2s window: three big drops after rises
  // trip the guard. The drop that trips it must not become the displayed
  // value — the bar freezes at the high-water mark.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('progress: 10%\n', 0)
  parser.feed('progress: 40%\n', 500)
  parser.feed('progress: 12%\n', 1000)
  parser.feed('progress: 42%\n', 1500)
  parser.feed('progress: 14%\n', 2000)
  parser.feed('progress: 44%\n', 2500)
  parser.feed('progress: 16%\n', 3000)
  const tripped = parser.snapshot(3000)
  check('the trip does not display the drop', tripped.percent === 44, JSON.stringify(tripped))
  check('and the jittered ETA is withheld', tripped.etaMs === undefined, JSON.stringify(tripped))
  check('the guard is actually on', parser.jittered === true, String(parser.jittered))
  parser.feed('progress: 20%\n', 3500)
  check('a later drop is also frozen at the high-water mark', parser.snapshot(3500).percent === 44, JSON.stringify(parser.snapshot(3500)))
  parser.feed('progress: 46%\n', 4000)
  parser.feed('progress: 48%\n', 4500)
  parser.feed('progress: 50%\n', 5000)
  check('and clean rises still move it', parser.snapshot(5000).percent === 50, JSON.stringify(parser.snapshot(5000)))
  parser.feed('progress: 52%\n', 5600)
  check('and the guard clears after the quiet window', parser.jittered === false, String(parser.jittered))
}

{
  // A single rise followed by a run of drops is one reset, not interleaved
  // counters; it must not freeze the bar at an old high-water mark.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('progress: 10%\n', 0)
  parser.feed('progress: 40%\n', 500)
  parser.feed('progress: 25%\n', 1000)
  parser.feed('progress: 10%\n', 1500)
  parser.feed('progress: 0%\n', 2000)
  check('a single rise then consecutive drops is not jitter', parser.jittered === false, String(parser.jittered))
  check('and the reset value is shown', parser.snapshot(2000).percent === 0, JSON.stringify(parser.snapshot(2000)))
}

{
  // The same drops, spaced more than the window apart, are plain resets.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('progress: 10%\n', 0)
  parser.feed('progress: 40%\n', 1000)
  parser.feed('progress: 12%\n', 10000)
  parser.feed('progress: 42%\n', 20000)
  parser.feed('progress: 14%\n', 30000)
  const snap = parser.snapshot(30000)
  check('spaced resets stay honest', snap.percent === 14, JSON.stringify(snap))
  check('and do not trip the jitter guard', parser.jittered === false, String(parser.jittered))
}

{
  // A date and a dotted version must not arm any family.
  const parser = createProgressParser({ startedAt: 0 })
  parser.feed('2026-12-07 released v1.2.3\r', 1000)
  parser.feed('2026-12-08 released v1.2.4\r', 2000)
  check('dates and versions still produce nothing', parser.snapshot(2000).mode === 'indeterminate', JSON.stringify(parser.snapshot(2000)))
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}
