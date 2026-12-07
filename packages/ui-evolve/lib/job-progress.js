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
/** `progress: 65%`, `完成 65%`, `▸ 65%`. */
const KNOWN_PERCENT = /(?:\bprogress\b|\bpercent\b|\bpct\b|阶段|进度|完成|▸)\s*[:\-]?\s*(\d{1,3})\s*%/i
/** `[65%]`, a percentage a program printed as a progress field. */
const BRACKET_PERCENT = /\[\s*(\d{1,3})\s*%\s*\]/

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
    /** Percentage plumbing for the ETA. */
    this.lastPercent = null
    this.lastPercentAt = 0
    this.rises = 0
    this.rate = null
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
  feed(chunkText, at) {
    const now = Number.isFinite(at) ? at : this.clockNow()
    if (typeof chunkText !== 'string' || chunkText.length === 0) return { changed: false }
    let changed = false
    let newestLine
    // A sequence split by the previous read is stitched back on before any
    // parsing: stripping the head of a CSI code is not the same as removing it.
    const stitched = `${this.escapeTail}${chunkText}`
    this.escapeTail = ''
    const split = splitTrailingEscape(stitched)
    this.escapeTail = split.tail
    // OSC frames are extracted before any stripping, because stripping removes
    // the sequence that carries the number.
    let rest = split.body.replace(OSC_PROGRESS, (match, state, percent) => {
      this.noteOsc(Number(state), percent === undefined ? null : Number(percent), now)
      changed = true
      return ''
    })
    rest = stripAnsi(rest).replace(/\r\n/g, '\n')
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
          this.partial = ''
          this.column = 0
        }
        for (let part = 0; part < carriage.length; part += 1) {
          const segment = carriage[part]
          if (segment.length > 0) {
            const before = this.partial.slice(0, this.column)
            const after = this.partial.slice(this.column + segment.length)
            this.partial = `${before}${segment}${after}`
            this.column += segment.length
          }
          if (part < carriage.length - 1) this.column = 0
        }
        const isLast = index === pieces.length - 1
        if (isLast) {
          // The partial line and the cursor survive into the next read.
          continue
        }
        const line = this.partial
        this.partial = ''
        this.column = 0
        if (this.commitLine(line, now) === true) {
          changed = true
          newestLine = this.lastLine
        }
      }
    }
    return newestLine === undefined ? { changed } : { changed, line: newestLine }
  }

  /**
   * Take one finished line through suppression, storage and L2 parsing.
   *
   * @param {string} raw - the line as it was written.
   * @param {number} now - arrival time.
   * @returns {boolean} whether anything visible was found.
   */
  commitLine(raw, now) {
    const clean = String(raw).replace(/\s+$/, '')
    if (clean.length === 0) return false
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
    const cleaned = withoutNoise(line)
    const known = KNOWN_FRACTION.exec(cleaned)
    if (known !== null) {
      const current = Number(known[1])
      const total = Number(known[2])
      if (validFraction(current, total)) this.acceptFraction(current, total, now)
    } else {
      const bracket = BRACKET_FRACTION.exec(cleaned)
      const bare = bracket ?? BARE_FRACTION.exec(cleaned)
      if (bare !== null) {
        const current = Number(bare[1])
        const total = Number(bare[2])
        if (validFraction(current, total)) this.candidateFraction(current, total, now)
      }
    }
    const percent = KNOWN_PERCENT.exec(cleaned)
    if (percent !== null) {
      const value = Number(percent[1])
      if (value >= 0 && value <= 100) {
        this.linePercent = value
        this.notePercent(value, now)
      }
      return
    }
    const bracketPercent = BRACKET_PERCENT.exec(cleaned)
    if (bracketPercent !== null) {
      const value = Number(bracketPercent[1])
      if (value >= 0 && value <= 100) {
        this.linePercent = value
        this.notePercent(value, now)
      }
    }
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
    if (this.fraction !== null && this.fraction.explicit === false && this.fraction.total === total) {
      // Once promoted, later lines of the same run keep it moving.
      if (current >= this.fraction.current) {
        this.fraction = { current, total, explicit: false }
        this.notePercent(this.percentOf(current, total), now)
      } else {
        this.fraction = null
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
    if (this.lastPercent === null) {
      this.lastPercent = value
      this.lastPercentAt = now
      this.rises = 0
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
      return
    }
    if (value < this.lastPercent) {
      // A restart or a retry: the old estimate describes work that will not be
      // done, so it is dropped rather than allowed to look like a setback.
      this.lastPercent = value
      this.lastPercentAt = now
      this.rises = 0
      this.rate = null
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
   * @returns {{ mode: 'determinate' | 'indeterminate', percent?: number, current?: number, total?: number, label?: string, etaMs?: number, silentMs: number, lastLine?: string, oscState?: number, historyMedianMs?: number }} the snapshot.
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
      const eta = this.etaAt(percent, now)
      if (eta !== null) answer.etaMs = eta
    }
    if (this.label.length > 0) answer.label = this.label
    if (this.lastLine.length > 0) answer.lastLine = this.lastLine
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
}
