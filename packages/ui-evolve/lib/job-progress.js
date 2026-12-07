/**
 * How far along a background command is, and how sure we are.
 *
 * The host gives a job exactly one place to report progress: `JobView.progress`,
 * a free-form string that only `dsh-tool-workflow` ever fills. `bash`, `pwsh`
 * and `terminal` jobs leave it empty and stream ordinary terminal output instead,
 * so a panel that reads only the field shows a command name and a stopwatch.
 *
 * This module turns what actually arrives into one honest answer. Three layers,
 * weakest last:
 *
 *   1. **L1 — explicit protocol.** The host's `progress` line and OSC 9;4
 *      (`ESC ] 9 ; 4 ; state ; percent ST`), which terminals use for taskbar
 *      progress. These are statements, not guesses, so they win outright.
 *   2. **L2 — structured output.** Fractions (`[12/74]`, `Step 2/5`, `3 of 10`)
 *      and percentages, with guards. A bare fraction has to come back with the
 *      same denominator and rise twice before it is believed; dates, versions,
 *      URLs, paths and `100%` in prose are removed before anything is matched.
 *   3. **L3 — no denominator.** Nothing is invented. The caller gets
 *      `mode: 'indeterminate'`, the cleaned last line and how long it has been
 *      silent, which is enough for a pulse and an elapsed time and not enough to
 *      draw a percentage.
 *
 * The ETA is the same bargain in one number: computed only from a determinate
 * reading, only after five seconds and two real rises, smoothed with an EWMA,
 * and dropped after fifteen seconds without a rise so a frozen estimate cannot
 * count down forever.
 *
 * Nothing here touches the host, disk or a clock it was not handed.
 *
 * @module @revxz/dsh-ui-evolve/job-progress
 */

/** How many cleaned output lines are kept for the hover preview. */
const MAX_LOG_LINES = 60
/** The longest one cleaned line may be, in characters. */
const MAX_LINE_CHARS = 240
/** How many distinct command signatures the duration history remembers. */
const MAX_HISTORY_SIGNATURES = 50
/** How many durations one signature keeps. */
const MAX_HISTORY_SAMPLES = 20
/** A bare fraction needs this many rises before it is believed. */
const MIN_FRACTION_RISES = 2
/** The ETA needs this much runtime before it means anything. */
const MIN_ETA_RUNTIME_MS = 5000
/** The ETA is dropped when the percentage has not risen for this long. */
const ETA_STALE_MS = 15000
/** The EWMA weight of a new rate sample. */
const ETA_RATE_ALPHA = 0.3

/**
 * OSC 9;4, the terminal taskbar-progress protocol.
 *
 * `state` follows the specification: 0 clears, 1 is determinate, 2 is an error,
 * 3 is indeterminate and 4 is a warning/pause. `percent` is optional and only
 * meaningful for state 1.
 */
const OSC_PROGRESS = /\x1b\]9;4;([0-4])(?:;(\d{1,3}))?(?:\x07|\x1b\\)/g

/** CSI sequences (colours, cursor movement) and the remaining OSC forms. */
const CSI_SEQUENCE = /\x1b\[[0-?]*[ -/]*[@-~]/g
const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const OTHER_ESCAPE = /\x1b[@-_]/g

/** A line that is only a separator is a phase boundary, not log content. */
const SEPARATOR_ONLY = /^[-=_*~#]{3,}$/

/** A date, a dotted version, a URL or a filesystem path is never a fraction. */
const NOISE_PATTERNS = [
  /\b\d{4}[/-]\d{1,2}[/-]\d{1,2}\b/g,
  /\bv?\d+\.\d+\.\d+\b/gi,
  /\b(?:https?|file):\/\/\S+/gi,
  /\b[A-Za-z]:\\[^\s"'`]+/g,
  /(?:^|\s)(?:~|\.{1,2})?\/[^\s"'`]+/g,
  /\bHTTP\/\d(?:\.\d)?\s*[1-5]\d{2}\b/gi,
  /\b[1-5]\d{2}\s+(?:OK|Created|No Content|Moved|Found|Not Modified|Bad Request|Unauthorized|Forbidden|Not Found|Conflict|Internal Server Error)\b/gi
]

/** `Step 2/5`, `阶段 2/5`, `progress: 3/10`, `[12/74]`. */
// CJK words cannot carry `\b`: both sides are non-word characters, so a
// boundary never exists and `\b阶段\b` matches nothing at all. The words are
// specific enough without it.
const KNOWN_FRACTION = /(?:\[|\()?\s*(?:\bstep\b|\bphase\b|\bprogress\b|阶段|进度|▸)\s*[:\-]?\s*(\d{1,6})\s*(?:\/|／|\bof\b)\s*(\d{1,6})/i
/** A bracket holds a fraction strongly enough to be a candidate. */
const BRACKET_FRACTION = /\[\s*(\d{1,6})\s*(?:\/|／|\bof\b)\s*(\d{1,6})\s*\]/i
/** Any bare `a/b`, used only after the guards above have run. */
const BARE_FRACTION = /(?<![\d./-])(\d{1,6})\s*(?:\/|／|\bof\b)\s*(\d{1,6})(?![\d./-])/i
/** `progress: 65%`, `完成 65%`, `▸ 65%` — decimals allowed since F5. */
const KNOWN_PERCENT = /(?:\bprogress\b|\bpercent\b|\bpct\b|阶段|进度|完成|▸)\s*[:\-]?\s*(\d{1,3}(?:\.\d{1,2})?)\s*%/i
/** `[65%]`, a percentage a program printed as a progress field. */
const BRACKET_PERCENT = /\[\s*(\d{1,3}(?:\.\d{1,2})?)\s*%\s*\]/

/** `=== [label] ===`, `=== label ===`. */
const EQUALS_HEADING = /^=+\s*\[?\s*(.+?)\s*\]?\s*=+$/
/** `▸ Step 2/5: label` / `▸ label`. */
const ARROW_HEADING = /^(?:▸|➤|→)\s*(?:step|phase|阶段)?\s*\d*\s*[:：-]?\s*(.+)$/i
/** Tool fingerprints that make a line a phase heading worth keeping. */
const TOOL_HEADING = /\b(gate:[a-z-]+|mutate-[a-z0-9_-]+\.mjs|test\/run\.mjs|[a-z0-9_-]+\.test\.mjs|pytest|vitest|cargo|docker|webpack|vite|eslint|tsc)\b/i

/**
 * Strip everything a terminal uses to paint rather than to say.
 *
 * @param {string} text - raw output.
 * @returns {string} the same text without escape sequences.
 */
function stripAnsi(text) {
  return String(text)
    .replace(OSC_SEQUENCE, '')
    .replace(CSI_SEQUENCE, '')
    .replace(OTHER_ESCAPE, '')
}

/**
 * Split a chunk that ends in the middle of an escape sequence.
 *
 * A ring buffer and a pipe both cut wherever the producer flushed. A CSI code
 * split across two reads used to lose its head — `\x1b[3` was removed as an
 * "other escape", leaving `1m` in the log — and a split OSC lost the percentage
 * entirely. Holding the unfinished tail until the next read is what a terminal
 * would do.
 *
 * @param {string} text - one raw chunk.
 * @returns {{ body: string, tail: string }} the processable part and the held tail.
 */
function splitTrailingEscape(text) {
  const at = text.lastIndexOf('\x1b')
  if (at === -1) return { body: text, tail: '' }
  const candidate = text.slice(at)
  // A producer that opens an OSC and never terminates it must not turn the
  // held tail into an unbounded buffer. Past this size it is output, not a
  // sequence, and the normal stripper can have it.
  if (candidate.length > 4096) return { body: text, tail: '' }
  const next = candidate[1]
  // A lone ESC may be the first byte of a sequence that lands in the next read.
  if (next === undefined) return { body: text.slice(0, at), tail: candidate }
  // An escape followed by ordinary text is not a sequence at all; the normal
  // stripper should see it and remove the one-byte escape.
  if (next !== '[' && next !== ']' && (next < '@' || next > '_')) {
    return { body: text, tail: '' }
  }
  // A complete sequence (possibly followed by plain text) needs no holding.
  // `[` and `]` introduce CSI/OSC; they are not the final byte of a two-byte
  // escape, and treating `\x1b[` as complete is what swallowed the CSI head.
  const complete = /^(?:\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b(?!\[|\])[@-_])/.exec(candidate)
  if (complete !== null) return { body: text, tail: '' }
  return { body: text.slice(0, at), tail: candidate }
}

// ---------------------------------------------------------------------------
// L2 progress families (docs/39 A3)
//
// Real terminal output from `curl`, `wget`, `git --progress`, `yt-dlp`,
// `aria2c`, `rsync`, `rclone`, `tqdm`, `ollama`, `ffmpeg`, `webpack`, `7z` and
// friends carries the number in six distinct shapes. Each family below is a
// small state machine over one cleaned line; all of them are stricter than
// "a percent appeared", because the failure mode that matters is a fake
// progress bar, not a missing one.
// ---------------------------------------------------------------------------

/** A progress bar glyph run: Unicode blocks, an ASCII `[===> ]` bar, or `curl -#`'s bare `####`. */
const BAR_GLYPHS = /(?:[█▓▒░▏▎▍▌▋▊▉━]{2,})|(?:\[[=>#-]{3,}\s*\])|(?:#{4,})/
/** A percentage, optionally with one or two decimals (F5 relaxes the old integer-only form). */
const DECIMAL_PERCENT = /(?<![\d.])(\d{1,3}(?:\.\d{1,2})?)\s*%/
/** A transfer rate: `12.5 MB/s`, `35.20it/s`, `14.1M/s`. */
const RATE_TEXT = /(\d+(?:\.\d+)?\s?(?:[KMGT]i?B|[KMGT]?B|it|files?|pkg)\s*\/\s*s|\d+(?:\.\d+)?\s?[KMGT]?\s*\/\s*s)/i
/** The words that make a percentage a progress statement rather than a statistic. */
const TRANSFER_CONTEXT = /\b(?:Receiving|Counting|Compressing|Resolving|download\w*|Transferred|upload\w*|pulling|Copying|Fetching)\b|\bETA\b|\bremaining\b/i
/** A `wget` non-TTY progress line: `10.2M ..........`. */
const WGET_DOTS = /^\s*\d+(?:\.\d+)?[KMG]\s+\.{5,}/i
/** `curl`'s default table header. The data rows below it carry a percent. */
const CURL_TABLE_HEADER = /%\s*Total.*%\s*Received/i
/**
 * `curl` data row: ` 45  1024M   45  460M    0     0  12.5M     0  0:00:38  0:00:38 --:--:-- 12.5M`.
 *
 * Column one is `% Total`, the last column is the speed (`12.5M`, or `0` for
 * nothing yet). The middle is whatever widths the header printed; only the
 * two ends are read. The quantifier form is deliberate: twelve separate
 * `(?:\s+\S+)` groups do not match here, the repeated group does.
 */
const CURL_TABLE_ROW = /^\s*(\d{1,3})(?:\s+\S+){10}\s+(\S+)\s*$/i
/** `ffmpeg`'s `Duration: 00:01:23.45` banner. */
const MEDIA_DURATION = /Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/i
/** `ffmpeg`'s per-frame `time=00:00:45.12` / `speed= 1.8x` frame line. */
const MEDIA_TIME = /\btime=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/i
const MEDIA_SPEED = /\bspeed=\s*(\d+(?:\.\d+)?x)/i
/** A build/test verb that makes a bare percentage a progress statement (F5). */
const BUILD_VERB = /(\d{1,3}(?:\.\d{1,2})?)\s*%\s*(?:\w+\s+)?(?:building|EXECUTING|compil(?:e|ing)|sealing|optimizing)/i
/** A parenthesised fraction, `(2/5)`, fed to the two-rise confirmation channel. */
const PAREN_FRACTION = /\(\s*(\d{1,6})\s*(?:\/|／|\bof\b)\s*(\d{1,6})\s*\)/
/**
 * Words that make a percentage a statistic about something else, never
 * progress: a bare `95%` in a line about coverage is the coverage number.
 */
const NON_PROGRESS_WORD = /\b(?:cpu|mem(?:ory)?|ram|disk|battery|coverage|hit\s*rate|error|fail(?:ed|ure)?|pass(?:ed|es)?|discount|tax|loss|accuracy)\b|成功率|覆盖率|占用|命中率|错误率/i
/** The jitter guard: direction reversals counted inside a sliding window. */
const JITTER_WINDOW_MS = 2000
/** A reversal only counts when the drop is this big, in percentage points. */
const JITTER_DROP_MIN = 10
/** This many reversals inside the window marks the stream jittered. */
const JITTER_REVERSALS = 3
/** This many clean rises (and this much quiet) clear the jittered flag. */
const JITTER_CLEAR_RISES = 3

/**
 * How many bytes one unit stands for.
 *
 * The suffixes are treated as binary (`K` = `KiB`), which is within 2.4% of the
 * decimal reading `curl`/`wget` print; that is far inside what a progress bar
 * can display, and one convention is simpler than two.
 *
 * @param {number} value - the number.
 * @param {string} unit - the unit suffix.
 * @returns {number} bytes.
 */
function bytesOf(value, unit) {
  const text = String(unit).toUpperCase()
  if (text.startsWith('T')) return value * 1024 ** 4
  if (text.startsWith('G')) return value * 1024 ** 3
  if (text.startsWith('M')) return value * 1024 ** 2
  if (text.startsWith('K')) return value * 1024
  return value
}

/**
 * `HH:MM:SS.ss` to seconds.
 *
 * @param {string} hours - the hour part.
 * @param {string} minutes - the minute part.
 * @param {string} seconds - the seconds part.
 * @returns {number} the total seconds.
 */
function secondsOf(hours, minutes, seconds) {
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)
}

/**
 * Truncate a string to a character budget, keeping the start.
 *
 * @param {string} text - the text.
 * @param {number} cap - maximum characters.
 * @returns {string} the text, cut if it was longer.
 */
function cap(text, limit = MAX_LINE_CHARS) {
  const value = String(text)
  return value.length <= limit ? value : value.slice(0, limit)
}

/**
 * Remove the things that look like numbers but are not progress.
 *
 * Dates, versions, URLs and paths are replaced with spaces rather than deleted,
 * so `2026-12-07 12/74` cannot become a fraction spanning the two.
 *
 * @param {string} line - one cleaned line.
 * @returns {string} the line with noise blanked out.
 */
function withoutNoise(line) {
  let out = line
  for (const pattern of NOISE_PATTERNS) out = out.replace(pattern, ' ')
  // A bare 1xx-5xx is only an HTTP status when the line is talking about HTTP.
  if (/\b(?:http|status|response|请求|响应)\b/i.test(line)) out = out.replace(/\b[1-5]\d{2}\b/g, ' ')
  return out
}

/**
 * Whether a fraction is structurally plausible.
 *
 * @param {number} current - numerator.
 * @param {number} total - denominator.
 * @returns {boolean} true for `0 <= current <= total` and `total >= 2`.
 */
function validFraction(current, total) {
  return Number.isInteger(current) && Number.isInteger(total) &&
    current >= 0 && total >= 2 && current <= total
}

/**
 * A stable signature for a command, used to remember how long it usually takes.
 *
 * Digits and trailing flags/arguments are dropped so `npm run gate:mutate --
 * --changed` and `npm run gate:mutate` share a history. A script token is kept
 * even though it contains a slash: `node test/run.mjs` is the command, not an
 * argument.
 *
 * @param {string} text - a job label or command line.
 * @returns {string} the signature, or `''` when nothing usable remains.
 */
function commandSignature(text) {
  if (typeof text !== 'string' || text.trim().length === 0) return ''
  const tokens = text.trim().match(/"[^"]*"|'[^']*'|`[^`]*`|\S+/g) ?? []
  const kept = []
  for (const token of tokens) {
    // A quoted argument is data (`rg "needle"`), not part of the command.
    if (/^["'`]/.test(token)) continue
    // Everything after `--` is an argument, not the command.
    if (token === '--') break
    if (/^\d+(?:\.\d+)*$/.test(token)) continue
    if (/^\d+$/.test(token)) continue
    const pathLike = /[\\/]/.test(token)
    const scriptLike = /\.(?:m?js|cjs|py|sh|ps1|bat|cmd|exe)$/i.test(token)
    if (pathLike && scriptLike === false) continue
    kept.push(token)
    if (kept.length >= 3) break
  }
  return kept.join(' ')
}

/**
 * The median of a list of durations, rounded.
 *
 * @param {number[]} values - finite, positive durations.
 * @returns {number | null} the median, or null for an empty list.
 */
function medianOf(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? Math.round(sorted[middle])
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

/**
 * How long commands with the same signature usually take.
 *
 * Bounded on both axes: fifty signatures and twenty samples each is a few
 * kilobytes for the life of the process, and a host that runs a thousand
 * different commands cannot turn a hint into a leak.
 */
export class CommandDurationHistory {
  constructor() {
    /** @type {Map<string, number[]>} */
    this.entries = new Map()
  }

  /**
   * Remember one completed command.
   *
   * @param {string} signature - `commandSignature` output.
   * @param {number} durationMs - how long it ran.
   * @returns {void}
   */
  record(signature, durationMs) {
    if (typeof signature !== 'string' || signature.length === 0) return
    if (typeof durationMs !== 'number' || Number.isFinite(durationMs) === false || durationMs <= 0) return
    let samples = this.entries.get(signature)
    if (samples === undefined) {
      samples = []
      this.entries.set(signature, samples)
      // Map iteration is insertion order, so the first key is the oldest.
      while (this.entries.size > MAX_HISTORY_SIGNATURES) {
        const oldest = this.entries.keys().next().value
        this.entries.delete(oldest)
      }
    }
    samples.push(Math.round(durationMs))
    if (samples.length > MAX_HISTORY_SAMPLES) samples.shift()
  }

  /**
   * The usual duration for a signature.
   *
   * @param {string} signature - `commandSignature` output.
   * @returns {number | null} median milliseconds, or null when unknown.
   */
  median(signature) {
    if (typeof signature !== 'string' || signature.length === 0) return null
    return medianOf(this.entries.get(signature) ?? [])
  }

  /** The number of signatures remembered (useful to tests). */
  get size() {
    return this.entries.size
  }
}

/**
 * Track one job's output and answer "where is it".
 *
 * One parser per job; `feed` is synchronous and allocation-light because it runs
 * on every throttled output read. The parser never calls `Date.now` itself
 * unless the caller omits `now`, which is what lets a test move time.
 */
export class ProgressParser {
  /**
   * @param {object} [options] - construction options.
   * @param {number} [options.startedAt] - when the job began.
   * @param {() => number} [options.now] - clock, injectable for tests.
   * @param {CommandDurationHistory} [options.history] - shared duration table.
   * @param {string} [options.signature] - this job's command signature.
   */
  constructor(options = {}) {
    this.startedAt = Number.isFinite(options.startedAt) ? options.startedAt : this.clockNow(options.now)
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.history = options.history instanceof CommandDurationHistory ? options.history : undefined
    this.signature = typeof options.signature === 'string' ? options.signature : ''
    /** @type {string[]} */
    this.lines = []
    /** The partial line a chunk ended in the middle of. */
    this.partial = ''
    /** Where the cursor sits in `partial`: `\r` moves it back to zero. */
    this.column = 0
    /** An escape sequence the previous read ended in the middle of. */
    this.escapeTail = ''
    /** When anything visible last arrived. */
    this.lastActivityAt = 0
    /** The last non-empty cleaned line. */
    this.lastLine = ''
    /** The last phase heading seen. */
    this.label = ''
    /** The last explicit OSC state (0-4), or null before any. */
    this.oscState = null
    /** How the last OSC frame described the mode, if it did. */
    this.oscMode = null
    /** The percentage an OSC frame stated, if any. */
    this.oscPercent = null
    /** The `progress` line the host itself reported. */
    this.hostMode = null
    this.hostPercent = null
    this.hostCurrent = null
    this.hostTotal = null
    /** The fraction L2 has accepted (explicit or confirmed). */
    this.fraction = null
    /** A percentage stated by a line L2 trusted. */
    this.linePercent = null
    /** The fraction L2 is still watching. */
    this.candidate = null
    /** A counter advanced per parsed line, so same-line fraction+percent coexist. */
    this.lineSerial = 0
    /** The line serial that accepted the current fraction. */
    this.fractionSerial = -1
    /** Percentage plumbing for the ETA. */
    this.lastPercent = null
    this.lastPercentAt = 0
    this.rises = 0
    this.rate = null
    /** The current line being redrawn in place (`\r`), never a log line. */
    this.transientLine = ''
    /** The throughput rate as printed (`12.5 MB/s`, `1.8x`), capped at 24 chars. */
    this.rateText = ''
    /** The transferred/total pair in bytes (`1023.2M/1024M`). */
    this.transferredText = ''
    /** `curl`'s multi-column table was seen; its data rows carry `% Total`. */
    this.curlTableMode = false
    /** `ffmpeg`'s declared duration, in seconds, when it printed one. */
    this.mediaDurationSec = null
    /** A bare percentage is being observed before it is believed (F6). */
    this.percentCandidate = null
    /** The interleaved-stream jitter guard (docs/39 A4). */
    this.jittered = false
    /** `{ at, percent }` marks of recent reversals, newest last. */
    this.jitterMarks = []
    /** Clean rises since the last reversal, for leaving the jittered state. */
    this.jitterRises = 0
    /** When the last reversal happened, to separate interleave from restart. */
    this.lastJitterAt = 0
    /** When the last rise happened; a drop after one is an interleave mark. */
    this.lastRiseAt = undefined
    /**
     * Per-channel line state (`stdout` is folded into `default`: a redrawn
     * progress bar on one stream and a phase line on another are different
     * terminal buffers, but both are "not stderr").
     *
     * @type {Map<string, { partial: string, column: number, escapeTail: string }>}
     */
    this.channels = new Map()
    /** The channel the shared `partial`/`column`/`escapeTail` currently mirror. */
    this.activeChannel = 'stdout'
    /** The channel whose frame is the current transient line. */
    this.transientChannel = ''
  }

  /**
   * A clock even when the caller supplied none.
   *
   * @param {(() => number) | undefined} now - the injected clock.
   * @returns {number} the current time.
   */
  clockNow(now) {
    return typeof now === 'function' ? now() : Date.now()
  }

  /**
   * Feed one throttled read of a job's output.
   *
   * @param {string} chunkText - raw text since the previous read.
   * @param {number} [at] - when it arrived.
   * @returns {{ changed: boolean, line?: string }} what was noticed.
   */
  feed(chunkText, at, channel = 'default') {
    // The line state is per channel. Merging the streams into one buffer let a
    // `log` phase line interleave with a redrawn progress bar and commit as a
    // single line (`phase: scanning 45.2M/s`), so each stream keeps its own
    // buffer, cursor and escape tail. The shared `partial`/`column`/`escapeTail`
    // fields stay bound to the most recently fed channel, which is what the
    // direct `feed(text)` callers of today always fed.
    const key = channel === 'stderr' || channel === 'log' ? channel : 'stdout'
    const state = this.channelState(key)
    // The frame this channel is redrawing lives in the shared transient line.
    // When a *different* channel painted it last, the new channel starts its
    // own line instead of inheriting it: a log line and a progress bar are
    // two terminal buffers, and interleaving them must not concatenate.
    if (state.partial.length === 0 && this.transientChannel !== key && this.transientLine.length > 0 && this.transientLine !== '') {
      // `transientLine` still describes the previous channel's frame; keep it
      // until that channel says something else or a newline commits history.
      state.partial = ''
      state.column = 0
    }
    const now = Number.isFinite(at) ? at : this.clockNow()
    if (typeof chunkText !== 'string' || chunkText.length === 0) return { changed: false }
    let changed = false
    let newestLine
    // A sequence split by the previous read is stitched back on before any
    // parsing: stripping the head of a CSI code is not the same as removing it.
    const stitched = `${state.escapeTail}${chunkText}`
    state.escapeTail = ''
    const split = splitTrailingEscape(stitched)
    state.escapeTail = split.tail
    // OSC frames are extracted before any stripping, because stripping removes
    // the sequence that carries the number. They are job-wide facts, not part
    // of any one channel's line, so they are consumed here whatever the stream.
    let rest = split.body.replace(OSC_PROGRESS, (match, oscState, percent) => {
      this.noteOsc(Number(oscState), percent === undefined ? null : Number(percent), now)
      changed = true
      return ''
    })
    rest = stripAnsi(rest).replace(/\r\n/g, '\n')
    // A chunk that starts a fresh line (the previous frame was committed by a
    // newline elsewhere, or the ring cut between two frames) begins at column
    // zero of an empty buffer: the redraw starts over, it does not write on
    // top of a stale frame. `column` alone would leave the old text under the
    // new one, which is what a terminal does *within* a frame — but across
    // frames the producer always redraws the whole line, so keeping the tail
    // only ever shows `40%nloading 30% 45.2M/s`.
    if (rest.startsWith('\n') === true) {
      // The chunk opens with a newline, so whatever this channel had buffered
      // is a complete line: commit it before starting the new one (the old
      // `partial` behaviour), rather than dropping it.
      if (state.partial.trim().length > 0) {
        if (this.commitLine(state.partial, now, key) === true) {
          changed = true
          newestLine = this.lastLine
        }
      }
      state.partial = ''
      state.column = 0
    }
    if (rest.length > 0) {
      const pieces = rest.split('\n')
      for (let index = 0; index < pieces.length; index += 1) {
        const piece = pieces[index]
        const carriage = piece.split('\r')
        // A terminal line is a buffer plus a cursor. Text writes at the cursor
        // (overwriting what was there), `\r` moves it to column zero, and `\n`
        // commits the line. Modelling only "the last segment wins" broke the
        // commonest case: `10%\r` then `20%\r` in two reads must leave `20%`,
        // not `10%20%`, and the cursor is the state that distinguishes them.
        if (index > 0) {
          state.partial = ''
          state.column = 0
        }
        for (let part = 0; part < carriage.length; part += 1) {
          const segment = carriage[part]
          if (segment.length > 0) {
            const before = state.partial.slice(0, state.column)
            const after = state.partial.slice(state.column + segment.length)
            state.partial = `${before}${segment}${after}`
            state.column += segment.length
          }
          // A `\r` inside the chunk moves the cursor home: what follows is
          // written on top of what came before, not after it. The redraw
          // replaces the frame, so an old tail shorter than the new text must
          // not survive (`Downloading 30%...\r40%...` stays clean).
          if (part < carriage.length - 1) {
            state.column = 0
            if (carriage[part + 1].length > 0) state.partial = ''
          }
        }
        const isLast = index === pieces.length - 1
        if (isLast) {
          // The partial line and the cursor survive into the next read.
          continue
        }
        const line = state.partial
        state.partial = ''
        state.column = 0
        if (this.commitLine(line, now, key) === true) {
          changed = true
          newestLine = this.lastLine
        }
      }
    }
    // A channel that ends on a redrawn line (`\r` with no `\n` yet) still has
    // something to say: `curl`, `tqdm` and `git --progress` may never send a
    // newline. It is parsed as the current frame but never stored as log.
    if (state.partial.trim().length > 0) {
      if (this.commitTransient(state.partial, now) === true) changed = true
      this.transientChannel = key
      // A trailing `\r` ends the live frame. The next read redraws the line
      // from column zero; keeping this buffer would append the next frame to
      // it and, at the next newline, commit both as one log line.
      if (rest.endsWith('\r') === true) {
        state.partial = ''
        state.column = 0
      }
    }
    // The most recently fed channel is the one `resetChannel` and the
    // legacy field readers (tests, the gap reset) see.
    this.partial = state.partial
    this.column = state.column
    this.escapeTail = state.escapeTail
    this.activeChannel = key
    return newestLine === undefined ? { changed } : { changed, line: newestLine }
  }

  /**
   * One channel's line state, created on first use.
   *
   * `stdout` and the legacy `default` name are the same buffer: a job's output
   * ring folds them, and a redrawn frame must survive whichever name the
   * caller used to open it.
   *
   * @param {string} channel - `stdout` / `stderr` / `log` / `default`.
   * @returns {{ partial: string, column: number, escapeTail: string }} the state.
   */
  channelState(channel) {
    const key = channel === 'stderr' || channel === 'log' ? channel : 'stdout'
    let state = this.channels.get(key)
    if (state !== undefined) return state
    state = { partial: '', column: 0, escapeTail: '' }
    this.channels.set(key, state)
    return state
  }

  /**
   * Feed a whole read of the output ring, keeping channels apart.
   *
   * `gapBefore` resets the channel's line state: bytes were dropped before this
   * chunk, so the partial line it continues is not the line the terminal holds.
   *
   * @param {Array<{ text?: string, channel?: string, gapBefore?: true }>} chunks - the ring chunks in offset order.
   * @param {number} [at] - when they arrived.
   * @returns {{ changed: boolean, line?: string }} what was noticed.
   */
  feedChunks(chunks, at) {
    const now = Number.isFinite(at) ? at : this.clockNow()
    let changed = false
    let newestLine
    if (Array.isArray(chunks) === false) return { changed }
    for (const chunk of chunks) {
      if (chunk === null || typeof chunk !== 'object') continue
      const channel = chunk.channel === 'stderr' || chunk.channel === 'log' ? chunk.channel : 'stdout'
      if (chunk.gapBefore === true) this.resetChannel(channel)
      const answer = this.feed(String(chunk.text ?? ''), now, channel)
      if (answer.changed === true) changed = true
      if (answer.line !== undefined) newestLine = answer.line
    }
    return newestLine === undefined ? { changed } : { changed, line: newestLine }
  }

  /**
   * Forget the in-flight line state of the active channel.
   *
   * Called on `gapBefore`: the bytes before this chunk were dropped, so the
   * partial line it continues is not the line the terminal holds.
   *
   * @returns {void}
   */
  resetChannel(channel) {
    const state = this.channelState(typeof channel === 'string' && channel.length > 0 ? channel : this.activeChannel)
    this.transientLine = ''
    state.partial = ''
    state.column = 0
    state.escapeTail = ''
    this.partial = ''
    this.column = 0
    this.escapeTail = ''
    // The gap dropped the bytes the last reading came from, so the last
    // reading is about output that no longer exists. Keeping it would put an
    // old percentage on a new bar — the one thing the reset is for.
    this.linePercent = null
    this.lastPercent = null
    this.lastPercentAt = 0
    this.rises = 0
    this.rate = null
    this.candidate = null
    this.percentCandidate = null
    this.fraction = null
    this.fractionSerial = -1
    this.lastRiseAt = undefined
  }

  /**
   * Parse a redrawn line without storing it as history.
   *
   * A spinner or an in-place percentage refresh would otherwise fill the
   * sixty-line window within a second. The frame still updates the activity
   * clock, the phase label and every L2 rule; it only skips the log push.
   *
   * @param {string} raw - the in-flight line.
   * @param {number} now - arrival time.
   * @returns {boolean} whether anything visible was noticed.
   */
  commitTransient(raw, now) {
    const clean = cap(String(raw).replace(/\s+$/, ''))
    if (clean.length === 0) return false
    // A spinner is motion without information: it keeps the pulse alive and
    // says nothing the label cannot.
    if (/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\-\s]+$/.test(clean)) {
      this.lastActivityAt = now
      return false
    }
    // The same live line redrawn. The frame is *replaced* by the newest text,
    // not appended to it — `partial` carries the cursor model, and the
    // transient line is only ever what the channel's buffer holds.
    this.transientLine = clean
    this.lastActivityAt = now
    const label = this.labelOf(clean)
    if (label !== null && label.length > 0) this.label = label
    this.parseLine(clean, now)
    return true
  }

  /**
   * Take one finished line through suppression, storage and L2 parsing.
   *
   * @param {string} raw - the line as it was written.
   * @param {number} now - arrival time.
   * @returns {boolean} whether anything visible was found.
   */
  commitLine(raw, now, channel = 'stdout') {
    const clean = String(raw).replace(/\s+$/, '')
    if (clean.length === 0) return false
    // A spinner committed on a newline carries nothing: it is motion, and the
    // rule that keeps it out of the live frame keeps it out of the log too.
    // The character class must not swallow a bare separator (`---`): that is
    // the phase boundary the separator rule owns, not motion.
    const isSeparator = SEPARATOR_ONLY.test(clean)
    const isSpinner = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|\s]+$/.test(clean)
    if (isSeparator === false && isSpinner === true) return false
    const line = cap(clean)
    const separator = SEPARATOR_ONLY.test(line.trim())
    // A separator is a phase boundary. It may name the phase but it is never
    // repeated into the log, or a command that prints a rule every step pushes
    // the useful lines out of the sixty-line window.
    if (separator === false) {
      this.lastLine = line
      this.lines.push(line)
      if (this.lines.length > MAX_LOG_LINES) this.lines.splice(0, this.lines.length - MAX_LOG_LINES)
    }
    // A real newline ends the redrawn frame *of this channel*: another
    // channel's live frame must survive it, and its partial line must not be
    // cleared just because a log line committed.
    if (this.transientChannel === channel) {
      this.transientLine = ''
      this.transientChannel = ''
    }
    this.lastActivityAt = now
    const label = this.labelOf(line)
    if (label !== null && label.length > 0) this.label = label
    this.parseLine(line, now)
    return separator === false
  }

  /**
   * The phase a line names, if it names one.
   *
   * @param {string} line - one cleaned line.
   * @returns {string | null} the label, trimmed, or null.
   */
  labelOf(line) {
    const text = line.trim()
    // A bracketed banner names the phase inside the brackets; the rest of the
    // line is the command, not the label. The brackets need not be the whole
    // line: `=== [gate:mutate] node script ===` is one banner.
    if (/^=+/.test(text) === true && /=+$/.test(text) === true) {
      const bracketed = /\[([^\]]+)\]/.exec(text)
      if (bracketed !== null) {
        const inside = bracketed[1].trim()
        if (inside.length > 0) return cap(inside, 80)
      }
    }
    const equals = EQUALS_HEADING.exec(text)
    if (equals !== null) {
      const inside = equals[1].replace(/^\[|\]$/g, '').trim()
      return inside.length > 0 ? cap(inside, 80) : null
    }
    const arrow = ARROW_HEADING.exec(text)
    if (arrow !== null) {
      const inside = arrow[1].trim()
      if (inside.length > 0 && /[A-Za-z一-鿿]/.test(inside)) return cap(inside, 80)
    }
    const tool = TOOL_HEADING.exec(text)
    if (tool !== null && text.length <= 120) return cap(tool[1], 80)
    return null
  }

  /**
   * L2: read a line for a fraction or a percentage, with the guards.
   *
   * @param {string} line - one cleaned line.
   * @param {number} now - arrival time.
   * @returns {void}
   */
  parseLine(line, now) {
    this.lineSerial += 1
    // `hasRate` is the *current line's* answer: a stale `12.5MB/s` from an
    // earlier frame must not make a later bare `95%` look like a transfer
    // (that would bypass F6). The displayed rate itself is not cleared per
    // line — a log line printed between two progress frames would otherwise
    // make the right-hand rate blink off and on.
    const hasRate = this.captureRateText(line)
    const cleaned = withoutNoise(line)
    // F3 — `curl`'s default table. The header gates the state machine; the
    // data rows carry a percent in column one and a speed at the end.
    if (CURL_TABLE_HEADER.test(line) === true) this.curlTableMode = true
    if (this.curlTableMode === true && CURL_TABLE_ROW.test(line) === true) {
      const row = CURL_TABLE_ROW.exec(line)
      const value = Number(row[1])
      if (value >= 0 && value <= 100) {
        this.setLinePercent(value, now)
      }
      // The last column is the speed: `12.5M` is `12.5M/s`, `--`/`0` is
      // "nothing yet". A `0` reading is the table's idle row, not a rate.
      const speed = typeof row[2] === 'string' ? row[2] : ''
      if (/^\d+(?:\.\d+)?[KMGT]?\/s$/i.test(speed) === true) this.noteRateText(speed)
      else if (/^\d+(?:\.\d+)?[KMGT]?$/i.test(speed) === true && speed !== '0') this.noteRateText(`${speed}/s`)
      return
    }
    // F4 — `ffmpeg`'s time/duration state machine.
    if (MEDIA_DURATION.test(line) === true) {
      const duration = MEDIA_DURATION.exec(line)
      const total = secondsOf(duration[1], duration[2], duration[3])
      if (total > 0) this.mediaDurationSec = total
    }
    if (this.mediaDurationSec !== null && MEDIA_TIME.test(line) === true) {
      const time = MEDIA_TIME.exec(line)
      const current = secondsOf(time[1], time[2], time[3])
      const percent = Math.max(0, Math.min(100, Math.round((current / this.mediaDurationSec) * 100)))
      this.setLinePercent(percent, now)
      const speed = MEDIA_SPEED.exec(line)
      if (speed !== null) this.noteRateText(speed[1])
      return
    }
    // The fraction channel, unchanged: explicit wins, bracket/bare confirm.
    const known = KNOWN_FRACTION.exec(cleaned)
    if (known !== null) {
      const current = Number(known[1])
      const total = Number(known[2])
      // A transfer-context line whose numbers are byte magnitudes, not counts
      // (`Fetching 12.5G/50G`): the decimal ratio is read by F2 instead, and a
      // fraction must never claim a decimal numerator.
      const decimalRatio = /(\d+\.\d+)\s*[KMGT]i?B?\s*\/\s*(\d+(?:\.\d+)?)\s*[KMGT]i?B?/i.test(line)
      if (decimalRatio === true) return
      if (Number.isInteger(current) === false || Number.isInteger(total) === false) return
      if (validFraction(current, total)) this.acceptFraction(current, total, now)
    } else {
      const bracket = BRACKET_FRACTION.exec(cleaned)
      const bare = bracket ?? PAREN_FRACTION.exec(cleaned) ?? BARE_FRACTION.exec(cleaned)
      if (bare !== null) {
        const current = Number(bare[1])
        const total = Number(bare[2])
        if (validFraction(current, total)) this.candidateFraction(current, total, now)
      }
    }
    const percent = KNOWN_PERCENT.exec(line)
    if (percent !== null) {
      const value = Number(percent[1])
      if (value >= 0 && value <= 100) {
        this.setLinePercent(value, now)
      }
      return
    }
    const bracketPercent = BRACKET_PERCENT.exec(cleaned)
    if (bracketPercent !== null) {
      const value = Number(bracketPercent[1])
      if (value >= 0 && value <= 100) {
        this.setLinePercent(value, now)
      }
      return
    }
    // F1 — a bar glyph plus a number is a statement from the tool's own
    // renderer (`tqdm`, `ollama`, `cargo`, `curl -#`), believed at once — but
    // a line about coverage/CPU/failures is a statistic even when someone drew
    // a rule around it.
    if (BAR_GLYPHS.test(line) === true && NON_PROGRESS_WORD.test(cleaned) === false) {
      const decimal = DECIMAL_PERCENT.exec(cleaned)
      if (decimal !== null) {
        const value = Number(decimal[1])
        if (value >= 0 && value <= 100) {
          this.setLinePercent(value, now)
          return
        }
      }
      const fraction = BRACKET_FRACTION.exec(cleaned) ?? BARE_FRACTION.exec(cleaned)
      if (fraction !== null) {
        const current = Number(fraction[1])
        const total = Number(fraction[2])
        if (validFraction(current, total)) {
          this.acceptFraction(current, total, now)
          return
        }
      }
    }
    // F2 — a transfer line may carry a percentage or a byte ratio without
    // either being labelled "progress". A printed rate is itself the
    // signature of a transfer: `30% 1.2 MB/s` is a downloader, and a
    // percentage next to a rate is progress, not a statistic.
    if (TRANSFER_CONTEXT.test(line) === true || WGET_DOTS.test(line) === true || hasRate === true) {
      // The byte ratio is read first: `512M/1024M (50%)` carries both, and
      // the ratio is the more informative half — the percentage can be
      // re-derived from it, the ratio cannot from the percentage.
      const ratio = /(\d+(?:\.\d+)?)\s*([KMGT]i?B?)\s*\/\s*(\d+(?:\.\d+)?)\s*([KMGT]i?B?)/i.exec(line)
      if (ratio !== null) {
        const current = bytesOf(Number(ratio[1]), ratio[2])
        const total = bytesOf(Number(ratio[3]), ratio[4])
        if (total > 0 && current <= total) {
          this.transferredText = `${ratio[1]}${ratio[2]}/${ratio[3]}${ratio[4]}`
          this.setLinePercent(Math.max(0, Math.min(100, Math.round((current / total) * 100))), now)
          return
        }
      }
      const decimal = DECIMAL_PERCENT.exec(cleaned)
      if (decimal !== null && NON_PROGRESS_WORD.test(cleaned) === false) {
        const value = Number(decimal[1])
        if (value >= 0 && value <= 100) {
          this.setLinePercent(value, now)
          return
        }
      }
    }
    // F5 — a build verb after the number makes it a build percentage.
    const build = BUILD_VERB.exec(cleaned)
    if (build !== null) {
      const value = Number(build[1])
      if (value >= 0 && value <= 100) {
        this.setLinePercent(value, now)
        return
      }
    }
    // F6 — nothing above claimed the number, so it enters observation: a bare
    // `65%` in a statistics line is not progress, and the monotonic channel is
    // the only honest way to believe one. A line that talks about coverage,
    // CPU, failures and the like never enters at all: three rising coverage
    // readings are still coverage.
    if (NON_PROGRESS_WORD.test(cleaned) === true) return
    const barePercent = DECIMAL_PERCENT.exec(cleaned)
    if (barePercent !== null) {
      const value = Number(barePercent[1])
      if (value >= 0 && value <= 100) this.candidatePercent(value, now)
    }
  }

  /**
   * Capture the throughput rate a line prints, if any.
   *
   * @param {string} line - one cleaned line.
   * @returns {void}
   */
  captureRateText(line) {
    // `ffmpeg`'s `1.8x` is a multiple, not a byte rate, but it is exactly the
    // "how fast is it going" number the card wants.
    const speed = MEDIA_SPEED.exec(line)
    if (speed !== null) {
      this.noteRateText(speed[1])
      return true
    }
    // A `wget` dot line prints the speed without `/s` (`10.2M 1s`); the
    // table normalises it. RATE_TEXT requires the `/s`, so this is its own
    // shape rather than a special case bolted onto that regex.
    if (WGET_DOTS.test(line) === true) {
      const dots = /(\d+(?:\.\d+)?[KMG])\s+(?:\d+(?:\.\d+)?[smh]|--:--:--)\b/i.exec(line)
      if (dots !== null) {
        this.noteRateText(`${dots[1]}/s`)
        return true
      }
    }
    const rate = RATE_TEXT.exec(line)
    if (rate === null) return false
    this.noteRateText(rate[1].replace(/\s+/g, ''))
    return true
  }

  /**
   * Store a rate reading under the 24-character cap.
   *
   * @param {string} text - the rate as printed.
   * @returns {void}
   */
  noteRateText(text) {
    if (typeof text !== 'string' || text.length === 0) return
    this.rateText = cap(text.replace(/\s+/g, ''), 24)
  }

  /**
   * F6: observe a bare percentage until it has risen twice.
   *
   * The first two reads only watch. A `95%` in a coverage line is flat or
   * random; a real progress read climbs, and the cost of waiting is one or two
   * refreshes before the bar appears.
   *
   * @param {number} percent - 0-100.
   * @param {number} now - arrival time.
   * @returns {void}
   */
  candidatePercent(percent, now) {
    const value = Math.max(0, Math.min(100, percent))
    const previous = this.percentCandidate
    if (previous === null || value < previous.percent || value === previous.percent) {
      this.percentCandidate = { percent: value, rises: 0 }
      return
    }
    const rises = previous.rises + 1
    this.percentCandidate = { percent: value, rises }
    if (rises >= 2) {
      this.percentCandidate = null
      this.setLinePercent(value, now)
    }
  }

  /**
   * Accept a percentage from a trusted line and drop the previous stage's
   * fraction.
   *
   * A `git clone` moves from `Receiving objects: 100% (1000/1000)` to
   * `Resolving deltas: 10% (5/50)`. Keeping the old fraction would make
   * `snapshot()` (which prefers a fraction) stay at 100% for the new stage;
   * the new line's percentage is the current truth.
   *
   * @param {number} value - 0-100.
   * @param {number} now - arrival time.
   * @returns {void}
   */
  setLinePercent(value, now) {
    // A line may print both a fraction and a percentage (`tqdm`, git). The
    // fraction was accepted earlier in this same parseLine and describes this
    // line; only a fraction left over from a *previous* line is stale.
    if (this.fractionSerial !== this.lineSerial) {
      this.fraction = null
      this.fractionSerial = -1
    }
    this.linePercent = value
    this.notePercent(value, now)
  }

  /**
   * Accept a fraction the line labelled explicitly.
   *
   * @param {number} current - numerator.
   * @param {number} total - denominator.
   * @param {number} now - arrival time.
   * @returns {void}
   */
  acceptFraction(current, total, now) {
    this.candidate = null
    this.fraction = { current, total, explicit: true }
    this.fractionSerial = this.lineSerial
    this.notePercent(this.percentOf(current, total), now)
  }

  /**
   * Watch a bare fraction until it has risen twice with the same denominator.
   *
   * @param {number} current - numerator.
   * @param {number} total - denominator.
   * @param {number} now - arrival time.
   * @returns {void}
   */
  candidateFraction(current, total, now) {
    // An explicit stage fraction (`Step 3/10`) is only replaced by another
    // explicit line or a percentage. A run of unrelated bare fractions
    // (`Retrying (1/3)` …) must not promote over it and flash the stage away.
    if (this.fraction !== null && this.fraction.explicit === true) return
    // A different denominator on a *confirmed* (non-explicit) fraction is a
    // new stage; an explicit `Step` fraction is displaced only by another
    // explicit line or a percentage, not by an unrelated `Retrying (1/3)`.
    if (this.fraction !== null && this.fraction.total !== total && this.fraction.explicit === false) this.fraction = null
    if (this.fraction !== null && this.fraction.explicit === false && this.fraction.total === total) {
      // Once promoted, later lines of the same run keep it moving.
      if (current >= this.fraction.current) {
        this.fraction = { current, total, explicit: false }
        this.fractionSerial = this.lineSerial
        this.notePercent(this.percentOf(current, total), now)
      } else {
        this.fraction = null
        this.fractionSerial = -1
      }
      return
    }
    const previous = this.candidate
    if (previous === null || previous.total !== total || current < previous.current) {
      this.candidate = { current, total, rises: 0 }
      return
    }
    const rises = current > previous.current ? previous.rises + 1 : previous.rises
    this.candidate = { current, total, rises }
    if (rises >= MIN_FRACTION_RISES) {
      this.candidate = null
      this.fraction = { current, total, explicit: false }
      this.fractionSerial = this.lineSerial
      this.notePercent(this.percentOf(current, total), now)
    }
  }

  /**
   * The integer percentage a fraction represents.
   *
   * @param {number} current - numerator.
   * @param {number} total - denominator.
   * @returns {number} 0-100.
   */
  percentOf(current, total) {
    return Math.max(0, Math.min(100, Math.round((current / total) * 100)))
  }

  /**
   * Record one percentage reading and move the ETA's rate.
   *
   * @param {number} percent - 0-100.
   * @param {number} now - arrival time.
   * @returns {void}
   */
  notePercent(percent, now) {
    const value = Math.max(0, Math.min(100, Math.round(percent)))
    // Any accepted reading supersedes a bare-percentage observation: a stale
    // candidate must not later promote an old value over a live one.
    this.percentCandidate = null
    if (this.lastPercent === null) {
      this.lastPercent = value
      this.lastPercentAt = now
      this.rises = 0
      return
    }
    if (this.jittered === true) {
      // Several producers interleaving their own counters. The display is frozen
      // at the high-water mark: a rise moves both the high-water and the bar, a
      // drop is ignored (and recorded as the reversal clock for the exit rule).
      if (value > this.lastPercent) {
        this.jitterRises += 1
        this.lastPercent = value
        this.lastPercentAt = now
        this.linePercent = value
        if (this.jitterRises >= JITTER_CLEAR_RISES && now - this.lastJitterAt >= JITTER_WINDOW_MS) {
          this.jittered = false
          this.jitterMarks = []
          this.jitterRises = 0
          this.rises = 0
          this.rate = null
        }
      } else if (value < this.lastPercent) {
        this.jitterRises = 0
        this.lastJitterAt = now
        this.linePercent = this.lastPercent
      }
      return
    }
    if (value > this.lastPercent) {
      const deltaMs = now - this.lastPercentAt
      if (deltaMs > 0) {
        const instant = (value - this.lastPercent) / deltaMs
        this.rate = this.rate === null ? instant : ETA_RATE_ALPHA * instant + (1 - ETA_RATE_ALPHA) * this.rate
      }
      this.rises += 1
      this.lastPercent = value
      this.lastPercentAt = now
      this.lastRiseAt = now
      return
    }
    if (value < this.lastPercent) {
      // A big drop that follows a recent rise is the signature of interleaved
      // counters (two layers each printing their own 0-100). On the third
      // reversal inside the window the stream is marked jittered and the bar
      // freezes at the high-water mark — the drop that trips the guard must not
      // become the displayed value. Other drops are plain resets.
      const drop = this.lastPercent - value
      const precededByRise = this.lastRiseAt !== undefined && now - this.lastRiseAt <= JITTER_WINDOW_MS
      const marks = this.jitterMarks.filter((entry) => now - entry.at <= JITTER_WINDOW_MS)
      if (drop >= JITTER_DROP_MIN && precededByRise === true) {
        marks.push({ at: now })
        if (marks.length >= JITTER_REVERSALS) {
          this.jittered = true
          this.lastJitterAt = now
          this.jitterRises = 0
          this.jitterMarks = marks.filter((entry) => now - entry.at <= JITTER_WINDOW_MS)
          if (this.jitterMarks.length === 0) this.jitterMarks.push({ at: now })
          // Keep `lastPercent` (the high-water) and show it, not this drop.
          this.linePercent = this.lastPercent
          this.rises = 0
          this.rate = null
          return
        }
      }
      this.jitterMarks = marks
      this.lastPercent = value
      this.lastPercentAt = now
      this.rises = 0
      this.rate = null
      this.linePercent = value
      // A run of drops with no intervening rise is one reset, not three
      // reversals: clearing the rise mark keeps `40→25→10→0` from tripping.
      this.lastRiseAt = undefined
    }
  }

  /**
   * L1: take one host `progress` string.
   *
   * The field is a phase line or a fraction; it is a statement from the producer,
   * so a fraction in it is accepted at once.
   *
   * @param {string} progress - `JobView.progress`.
   * @param {number} [at] - arrival time.
   * @returns {void}
   */
  setHostProgress(progress, at) {
    if (typeof progress !== 'string' || progress.trim().length === 0) return
    const now = Number.isFinite(at) ? at : this.clockNow()
    const line = cap(progress.trim())
    this.lastActivityAt = now
    const label = this.labelOf(line)
    if (label !== null) this.label = label
    const fraction = /(\d{1,6})\s*(?:\/|／|\bof\b)\s*(\d{1,6})/i.exec(line)
    if (fraction !== null) {
      const current = Number(fraction[1])
      const total = Number(fraction[2])
      if (validFraction(current, total)) {
        this.hostMode = 'determinate'
        this.hostCurrent = current
        this.hostTotal = total
        this.hostPercent = this.percentOf(current, total)
        this.notePercent(this.hostPercent, now)
        return
      }
    }
    const percent = /(\d{1,3})\s*%/.exec(line)
    if (percent !== null) {
      const value = Number(percent[1])
      if (value >= 0 && value <= 100) {
        this.hostMode = 'determinate'
        this.hostPercent = value
        this.hostCurrent = null
        this.hostTotal = null
        this.notePercent(value, now)
        return
      }
    }
    // A phase line with no number is still useful: it names what is happening.
    this.hostMode = 'indeterminate'
    this.hostPercent = null
    this.hostCurrent = null
    this.hostTotal = null
    // The host's own progress field is the phase, so a plain sentence is a
    // label even when it matches none of the heading shapes.
    this.label = cap(line, 80)
  }

  /**
   * L1: take one OSC 9;4 frame.
   *
   * @param {number} state - 0 clear, 1 determinate, 2 error, 3 indeterminate, 4 warning.
   * @param {number | null} percent - the stated percentage, when present.
   * @param {number} now - arrival time.
   * @returns {void}
   */
  noteOsc(state, percent, now) {
    this.oscState = state
    this.lastActivityAt = now
    if (state === 0) {
      this.oscMode = null
      this.oscPercent = null
      return
    }
    if (state === 1) {
      if (percent !== null && percent >= 0 && percent <= 100) {
        this.oscMode = 'determinate'
        this.oscPercent = percent
        this.notePercent(percent, now)
      } else {
        this.oscMode = 'indeterminate'
        this.oscPercent = null
      }
      return
    }
    if (state === 3) {
      this.oscMode = 'indeterminate'
      this.oscPercent = null
      return
    }
    // States 2 and 4 are warnings/errors: they describe the job's health, not
    // its completion, so they change no percentage.
  }

  /**
   * The current answer for the card and the preview.
   *
   * @param {number} [at] - the time to answer for.
   * @returns {{ mode: 'determinate' | 'indeterminate', percent?: number, current?: number, total?: number, label?: string, etaMs?: number, silentMs: number, lastLine?: string, rateText?: string, transferredText?: string, oscState?: number, historyMedianMs?: number }} the snapshot.
   */
  snapshot(at) {
    const now = Number.isFinite(at) ? at : this.clockNow()
    let mode = 'indeterminate'
    let percent
    let current
    let total
    if (this.hostMode === 'determinate' && typeof this.hostPercent === 'number') {
      mode = 'determinate'
      percent = this.hostPercent
      if (this.hostCurrent !== null && this.hostTotal !== null) {
        current = this.hostCurrent
        total = this.hostTotal
      }
    } else if (this.oscMode === 'determinate' && typeof this.oscPercent === 'number') {
      mode = 'determinate'
      percent = this.oscPercent
    } else if (this.oscMode === 'indeterminate') {
      mode = 'indeterminate'
    } else if (this.fraction !== null) {
      mode = 'determinate'
      percent = this.percentOf(this.fraction.current, this.fraction.total)
      current = this.fraction.current
      total = this.fraction.total
    } else if (this.linePercent !== null) {
      mode = 'determinate'
      percent = this.linePercent
    }
    if (mode === 'determinate' && typeof percent === 'number') {
      percent = Math.max(0, Math.min(100, Math.round(percent)))
    }
    const silentMs = Math.max(0, now - (this.lastActivityAt > 0 ? this.lastActivityAt : this.startedAt))
    const answer = {
      mode,
      silentMs
    }
    if (mode === 'determinate') {
      answer.percent = percent
      if (typeof current === 'number') answer.current = current
      if (typeof total === 'number') answer.total = total
      // A jittered stream has no honest rate left to multiply the remainder by.
      const eta = this.jittered === true ? null : this.etaAt(percent, now)
      if (eta !== null) answer.etaMs = eta
    }
    if (this.label.length > 0) answer.label = this.label
    // The redrawn frame is the truth about "now"; the last committed line is
    // only the truth about "at the last newline".
    const visible = this.transientLine.length > 0 ? this.transientLine : this.lastLine
    if (visible.length > 0) answer.lastLine = visible
    if (this.rateText.length > 0) answer.rateText = this.rateText
    if (this.transferredText.length > 0) answer.transferredText = this.transferredText
    if (this.oscState !== null) answer.oscState = this.oscState
    const historyMedian = this.history?.median(this.signature)
    if (typeof historyMedian === 'number') answer.historyMedianMs = historyMedian
    return answer
  }

  /**
   * The ETA, or null when the reading cannot support one.
   *
   * @param {number} percent - the current percentage.
   * @param {number} now - the time to answer for.
   * @returns {number | null} milliseconds, or null.
   */
  etaAt(percent, now) {
    if (percent < 5 || percent > 95) return null
    if (now - this.startedAt < MIN_ETA_RUNTIME_MS) return null
    if (this.rises < 2) return null
    if (this.rate === null || this.rate <= 0) return null
    if (now - this.lastPercentAt > ETA_STALE_MS) return null
    return Math.max(0, Math.round((100 - percent) / this.rate))
  }

  /**
   * The cleaned tail, newest last.
   *
   * @param {number} [limit] - how many lines.
   * @returns {string[]} a copy of the tail.
   */
  tail(limit = MAX_LOG_LINES) {
    const count = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : MAX_LOG_LINES
    return this.lines.slice(-count)
  }
}

/**
 * Build a parser.
 *
 * @param {object} [options] - see `ProgressParser`.
 * @returns {ProgressParser} the parser.
 */
export function createProgressParser(options = {}) {
  return new ProgressParser(options)
}

export {
  MAX_LOG_LINES,
  MAX_LINE_CHARS,
  MAX_HISTORY_SIGNATURES,
  MAX_HISTORY_SAMPLES,
  MIN_FRACTION_RISES,
  MIN_ETA_RUNTIME_MS,
  ETA_STALE_MS,
  ETA_RATE_ALPHA,
  OSC_PROGRESS,
  stripAnsi,
  splitTrailingEscape,
  withoutNoise,
  validFraction,
  commandSignature,
  medianOf,
  bytesOf,
  secondsOf,
  JITTER_WINDOW_MS,
  JITTER_DROP_MIN,
  JITTER_REVERSALS,
  JITTER_CLEAR_RISES,
}
