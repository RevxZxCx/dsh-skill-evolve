/**
 * The live list of subagents and background jobs, kept in memory.
 *
 * The host already knows both facts, but each is published somewhere the panel
 * cannot use without touching the hot path: `agent/assistant-stream` for every
 * token of a child, `jobs.events` for every chunk of a background command. This
 * module is the one subscriber that folds them into small, renderable records,
 * per parent session, with no disk I/O and nothing in the `/panel` payload.
 *
 * Three rules make it cheap enough to leave mounted:
 *
 *   1. nothing is written down — the list describes this process, and a restart
 *      has no running child or job to describe;
 *   2. child stream text goes into a byte-capped tail, not an unbounded string,
 *      and a list read returns summaries only (the full tail is a second route
 *      asked for by a hover);
 *   3. every event that changes the list wakes a long poll, but a stream delta
 *      is coalesced to one wake per 300ms — a token is not a card update.
 *
 * The FIFO rule is the product decision: a running thing is never evicted, and
 * six stopped things are enough memory for "what just finished". A foreground
 * `bash` command registers and unregisters in the same second, so a deleted
 * record inside 1.5s is treated as the foreground noise it is, not as history.
 *
 * @module @revxz/dsh-ui-evolve/activity
 */

import { CommandDurationHistory, commandSignature, createProgressParser } from './job-progress.js'

/** How many stopped items are kept per session. */
const MAX_SETTLED_FIFO = 6
/** How long a stopped item is kept before it is pruned. */
const SETTLED_TTL_MS = 10 * 60_000
/** A job that lives shorter than this was probably a foreground command. */
const FOREGROUND_DEBOUNCE_MS = 1500
/** How often output events are folded into one read. */
const JOB_OUTPUT_THROTTLE_MS = 250
/** How many bytes of a subagent's prose are kept. */
const SUBAGENT_TEXT_CAP_BYTES = 8192
/** How many bytes of a subagent's reasoning are kept. */
const SUBAGENT_REASONING_CAP_BYTES = 2048
/** The longest a list read may be held open. */
const MAX_WAIT_MS = 25_000
/** Stream deltas coalesce to at most one wake per this interval. */
const SUBAGENT_BUMP_THROTTLE_MS = 300
/** The bucket key for jobs with no owner. Session ids never look like this. */
const UNOWNED_KEY = '\u0000unowned'

const LIVE_STATUSES = new Set(['running', 'stopping'])

/**
 * Keep the tail of a string inside a UTF-8 byte budget.
 *
 * Walking from the end rather than slicing the buffer keeps multi-byte
 * characters whole: a preview that starts with `�` is not a preview.
 *
 * @param {string} text - the text to trim.
 * @param {number} maxBytes - the budget.
 * @returns {string} the tail, at most `maxBytes` bytes.
 */
function tailBytes(text, maxBytes) {
  const value = typeof text === 'string' ? text : ''
  if (value.length === 0) return ''
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value
  let bytes = 0
  let start = value.length
  while (start > 0) {
    const previous = value.charCodeAt(start - 1)
    let size
    let width
    if (previous >= 0xDC00 && previous <= 0xDFFF && start >= 2) {
      // A low surrogate only means a pair when the code unit before it is the
      // matching high surrogate. Cutting between them would leave a lone low
      // half, which renders as `�` — the exact corruption this function is
      // supposed to avoid.
      const high = value.charCodeAt(start - 2)
      const paired = high >= 0xD800 && high <= 0xDBFF
      size = paired ? 4 : 3
      width = paired ? 2 : 1
    } else if (previous >= 0xD800 && previous <= 0xDBFF) {
      // An unpaired high surrogate is not a character; count it as its UTF-8
      // replacement width rather than pretending it is a code point.
      size = 3
      width = 1
    } else {
      const code = value.codePointAt(start - 1)
      size = code > 0x7ff ? 3 : code > 0x7f ? 2 : 1
      width = 1
    }
    if (bytes + size > maxBytes) break
    bytes += size
    start -= width
  }
  return value.slice(start)
}

/**
 * Truncate a string for a list payload.
 *
 * @param {string} text - the text.
 * @param {number} limit - maximum characters.
 * @returns {string} the text, cut if longer.
 */
function capText(text, limit) {
  const value = typeof text === 'string' ? text : ''
  return value.length <= limit ? value : value.slice(0, limit)
}

/**
 * The last non-empty line of a block of text.
 *
 * @param {string} text - multi-line text.
 * @returns {string} the last line, trimmed.
 */
function lastLineOf(text) {
  if (typeof text !== 'string' || text.length === 0) return ''
  const lines = text.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim()
    if (line.length > 0) return line
  }
  return ''
}

/**
 * The text inside a `lastAssistantMessage` content-block list.
 *
 * @param {any} blocks - the host's content blocks.
 * @returns {string} concatenated text.
 */
function textOfBlocks(blocks) {
  if (Array.isArray(blocks) === false) return ''
  let out = ''
  for (const block of blocks) {
    if (typeof block === 'string') {
      out += block
      continue
    }
    if (typeof block?.text === 'string') out += block.text
  }
  return out
}

/**
 * A single timer that never keeps the process alive.
 *
 * @param {() => void} callback - what to run.
 * @param {number} ms - delay.
 * @returns {any} the timer handle.
 */
function later(callback, ms) {
  const timer = setTimeout(callback, Math.max(0, ms))
  if (typeof timer?.unref === 'function') timer.unref()
  return timer
}

/**
 * A fresh bucket for one parent session.
 *
 * @returns {{ revision: number, waiters: Set<() => void>, items: Map<string, object> }} the bucket.
 */
function blankBucket() {
  return { revision: 0, waiters: new Set(), items: new Map() }
}

/**
 * Track subagents and background jobs for every session this process serves.
 *
 * One instance lives for the whole plugin. It is fed by `lib/index.js` (the
 * host events) and read by the two activity routes; it knows nothing about HTTP
 * and nothing about React, which is what lets its rules be tested without a
 * host.
 */
export class ActivityTracker {
  /**
   * @param {object} [options] - construction options.
   * @param {() => number} [options.now] - clock, injectable for tests.
   * @param {(...parts: any[]) => void} [options.log] - logger sink.
   * @param {(id: string) => any} [options.getSession] - optional session lookup.
   */
  constructor(options = {}) {
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.log = typeof options.log === 'function' ? options.log : () => {}
    this.getSession = typeof options.getSession === 'function' ? options.getSession : undefined
    /** @type {Map<string, { revision: number, waiters: Set<() => void>, items: Map<string, object> }>} */
    this.buckets = new Map()
    /** @type {Map<string, string>} child session id → parent session id */
    this.childToParent = new Map()
    /** @type {Map<string, string>} subagent run id → child session id */
    this.runToChild = new Map()
    /** Duration memory for background commands. */
    this.history = new CommandDurationHistory()
    /** The unsubscribe function for `jobs.events`, when attached. */
    this.jobsDetach = undefined
    /** The jobs service, kept for `readAt` on output events. */
    this.jobs = undefined
    /** Every timer this tracker owns, so `dispose` can clear them all. */
    this.timers = new Set()
  }

  /**
   * One bucket, created on first use when asked.
   *
   * @param {string} sessionId - the parent session or `UNOWNED_KEY`.
   * @param {boolean} [create] - whether a missing bucket may be made.
   * @returns {object | undefined} the bucket.
   */
  bucketOf(sessionId, create = false) {
    const key = typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : UNOWNED_KEY
    const existing = this.buckets.get(key)
    if (existing !== undefined) return existing
    if (create !== true) return undefined
    const created = blankBucket()
    this.buckets.set(key, created)
    return created
  }

  /**
   * Wake the long polls waiting on one session.
   *
   * An unowned job is visible from every session, so its change wakes every
   * bucket this process knows about. That is the only fan-out in this file.
   *
   * @param {string} sessionId - the parent session, or the unowned key.
   * @returns {void}
   */
  bump(sessionId) {
    const keys = sessionId === UNOWNED_KEY ? [...this.buckets.keys()] : [sessionId]
    for (const key of keys) {
      const bucket = this.buckets.get(key)
      if (bucket === undefined) continue
      bucket.revision += 1
      for (const wake of [...bucket.waiters]) wake()
    }
  }

  /**
   * Forget one record's timers and routing.
   *
   * @param {object} record - the record.
   * @returns {void}
   */
  releaseRecord(record) {
    if (record.outputTimer !== null) {
      clearTimeout(record.outputTimer)
      this.timers.delete(record.outputTimer)
      record.outputTimer = null
    }
    if (record.revealTimer !== null) {
      clearTimeout(record.revealTimer)
      this.timers.delete(record.revealTimer)
      record.revealTimer = null
    }
    if (record.bumpTimer !== null) {
      clearTimeout(record.bumpTimer)
      this.timers.delete(record.bumpTimer)
      record.bumpTimer = null
    }
    if (typeof record.id === 'string') {
      this.childToParent.delete(record.id)
    }
  }

  /**
   * A record by id, looked up through the routing map first.
   *
   * @param {string} id - child session id or job id.
   * @returns {{ record: object, bucket: object } | undefined} the record and its bucket.
   */
  recordOf(id) {
    if (typeof id !== 'string' || id.length === 0) return undefined
    const parent = this.childToParent.get(id)
    if (parent !== undefined) {
      const bucket = this.buckets.get(parent)
      const record = bucket?.items.get(id)
      if (record !== undefined) return { record, bucket }
    }
    for (const bucket of this.buckets.values()) {
      const record = bucket.items.get(id)
      if (record !== undefined) return { record, bucket }
    }
    return undefined
  }

  /**
   * The parent a child session belongs to, if it is tracked.
   *
   * @param {string} childId - the child session id.
   * @returns {string | undefined} the parent id.
   */
  parentOf(childId) {
    return this.childToParent.get(childId)
  }

  /**
   * A subagent began.
   *
   * The host's `subagent/start` info carries identity and locality but not a
   * human title or mode, so those are looked up when a session reader exists
   * and degrade to the provider and the id when it does not.
   *
   * @param {object} info - `{ runId, provider, parentSessionId, id, local }`.
   * @returns {void}
   */
  onSubagentStart(info) {
    const id = typeof info?.id === 'string' ? info.id : ''
    const parentSessionId = typeof info?.parentSessionId === 'string' ? info.parentSessionId : ''
    if (id.length === 0) return
    const parent = parentSessionId.length > 0 ? parentSessionId : UNOWNED_KEY
    const now = this.now()
    const session = this.sessionInfo(id)
    const title = capText(
      String(info?.title ?? info?.label ?? session?.title ?? session?.header?.title ?? info?.provider ?? id),
      160
    )
    const local = info?.local === true
    // The host's sidebar chat address accepts exactly `one-shot`,
    // `continuable` and `unknown`. `SubagentRunInfo` carries no mode and a
    // session projection may not either, so the honest fallback is `unknown`
    // (the session view fills in the real mode from its own projection). A
    // made-up `local` is rejected by `parseSubagentChatAddress` and takes the
    // side-panel button down with it.
    const mode = typeof info?.mode === 'string' && (info.mode === 'one-shot' || info.mode === 'continuable')
      ? info.mode
      : typeof session?.mode === 'string' && (session.mode === 'one-shot' || session.mode === 'continuable')
        ? session.mode
        : 'unknown'
    // Whether the row can be opened at all is `local`, not the mode string.
    const external = local === false
    const bucket = this.bucketOf(parent, true)
    const record = {
      // `external` is the fact that decides whether a row can be opened; the
      // mode string is a wire value with a narrow host-side whitelist.
      kind: 'subagent',
      id,
      parentSessionId: parent,
      title,
      mode,
      external,
      provider: typeof info?.provider === 'string' ? info.provider : '',
      status: 'running',
      startedAt: Number.isFinite(info?.startedAt) ? info.startedAt : now,
      finishedAt: null,
      lastActivityAt: now,
      phase: 'thinking',
      streamAvailable: local,
      activeTool: '',
      reasoning: '',
      text: '',
      outputTimer: null,
      revealTimer: null,
      bumpTimer: null,
      lastBumpAt: 0,
      visible: true
    }
    bucket.items.set(id, record)
    this.childToParent.set(id, parent)
    if (typeof info?.runId === 'string') this.runToChild.set(info.runId, id)
    this.bump(parent)
  }

  /**
   * A subagent ended.
   *
   * @param {object} info - `SubagentRunEndInfo`.
   * @returns {void}
   */
  onSubagentEnd(info) {
    const id = typeof info?.id === 'string'
      ? info.id
      : typeof info?.runId === 'string' ? this.runToChild.get(info.runId) : undefined
    if (typeof id !== 'string' || id.length === 0) return
    const found = this.recordOf(id)
    if (found === undefined || found.record.kind !== 'subagent') return
    const { record, bucket } = found
    const now = this.now()
    const reason = info?.stopReason
    record.status = reason === 'completed'
      ? 'completed'
      : reason === 'aborted'
        ? 'inactive'
        : reason === 'error' || reason === 'max-tokens' || reason === 'refusal'
          ? 'failed'
          : record.streamAvailable === true ? 'completed' : 'inactive'
    record.finishedAt = now
    record.lastActivityAt = now
    record.phase = 'idle'
    record.activeTool = ''
    const finalText = textOfBlocks(info?.lastAssistantMessage)
    if (record.text.length === 0 && finalText.length > 0) record.text = tailBytes(finalText, SUBAGENT_TEXT_CAP_BYTES)
    this.releaseRecord(record)
    if (typeof info?.runId === 'string') this.runToChild.delete(info.runId)
    this.evictSettled(bucket, now)
    this.bump(record.parentSessionId)
  }

  /**
   * One stream frame from a child agent.
   *
   * Most frames in the process are for the main conversation; the routing map
   * answers "not a subagent" in one lookup, and nothing else runs.
   *
   * @param {string} agentId - the agent the frame came from.
   * @param {object} frame - `agent/assistant-stream` frame.
   * @returns {void}
   */
  onAssistantStream(agentId, frame) {
    // The main conversation's every token arrives here. `childToParent` is the
    // one map lookup that keeps this path O(1); falling through to the full
    // record scan for a parent session would make every token pay for every
    // other session's rows.
    if (this.childToParent.has(agentId) === false) return
    const parent = this.childToParent.get(agentId)
    const record = this.buckets.get(parent)?.items.get(agentId)
    if (record === undefined || record.kind !== 'subagent') return
    if (record.status !== 'running' && record.status !== 'stopping') return
    const now = this.now()
    if (frame?.type === 'start') {
      record.phase = 'thinking'
      record.activeTool = ''
      record.lastActivityAt = now
      this.bumpSoon(record)
      return
    }
    if (frame?.type === 'end') {
      record.phase = 'idle'
      record.lastActivityAt = now
      this.bumpSoon(record)
      return
    }
    if (frame?.type !== 'chunk') return
    const chunk = frame.chunk
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
      record.phase = 'writing'
      record.text = tailBytes(`${record.text}${chunk.text}`, SUBAGENT_TEXT_CAP_BYTES)
    } else if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
      record.phase = 'thinking'
      record.reasoning = tailBytes(`${record.reasoning}${chunk.text}`, SUBAGENT_REASONING_CAP_BYTES)
    } else if (chunk?.type === 'tool-call-delta') {
      record.phase = 'tool'
      if (typeof chunk.name === 'string' && chunk.name.length > 0) {
        const argument = this.firstArgument(chunk.argumentsDelta)
        record.activeTool = capText(argument.length > 0 ? `${chunk.name}(${argument})` : chunk.name, 140)
      }
    } else {
      return
    }
    record.lastActivityAt = now
    this.bumpSoon(record)
  }

  /**
   * The first argument of a tool call, as a short preview.
   *
   * @param {string} delta - the `argumentsDelta` string.
   * @returns {string} a trimmed, capped preview.
   */
  firstArgument(delta) {
    if (typeof delta !== 'string' || delta.length === 0) return ''
    // A value, not a key: the string immediately before a colon in
    // `{"path":"lib/api.js"}` is `path`, and showing that is worse than showing
    // nothing. A JSON-shaped delta is read with the colon anchored; anything
    // else falls back to the first quoted string.
    const match = /:\s*"([^"\\]{1,120})"/.exec(delta) ?? /"([^"\\]{1,120})"/.exec(delta)
    return match === null ? '' : capText(match[1].replace(/\s+/g, ' ').trim(), 80)
  }

  /**
   * A durable session event from a tracked child.
   *
   * @param {string} agentId - the session id.
   * @param {object} event - the session event.
   * @returns {void}
   */
  onSessionEvent(agentId, event) {
    // Same rule as the stream handler: every event in the process reaches this
    // function, and only a tracked child has a routing entry.
    if (this.childToParent.has(agentId) === false) return
    const parent = this.childToParent.get(agentId)
    const record = this.buckets.get(parent)?.items.get(agentId)
    if (record === undefined || record.kind !== 'subagent') return
    const type = event?.type
    if (type !== 'turn/start' && type !== 'turn/end' && type !== 'tool/call') return
    const now = this.now()
    if (type === 'turn/start') record.phase = 'thinking'
    else if (type === 'turn/end') record.phase = 'idle'
    else {
      record.phase = 'tool'
      const data = event?.data ?? {}
      const name = typeof data.name === 'string'
        ? data.name
        : typeof data.tool === 'string' ? data.tool : typeof data.call?.name === 'string' ? data.call.name : ''
      if (name.length > 0) {
        const argument = this.firstArgument(typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? ''))
        record.activeTool = capText(argument.length > 0 ? `${name}(${argument})` : name, 140)
      }
    }
    record.lastActivityAt = now
    this.bumpSoon(record)
  }

  /**
   * Coalesce a subagent stream delta into one wake per 300ms.
   *
   * A card's second line does not need to repaint for every token, and a long
   * poll answered per token would be a request per token.
   *
   * @param {object} record - the subagent record.
   * @returns {void}
   */
  bumpSoon(record) {
    const now = this.now()
    const wait = SUBAGENT_BUMP_THROTTLE_MS - (now - record.lastBumpAt)
    if (wait <= 0) {
      record.lastBumpAt = now
      this.bump(record.parentSessionId)
      return
    }
    if (record.bumpTimer !== null) return
    const timer = later(() => {
      this.timers.delete(timer)
      record.bumpTimer = null
      record.lastBumpAt = this.now()
      this.bump(record.parentSessionId)
    }, wait)
    record.bumpTimer = timer
    this.timers.add(timer)
  }

  /**
   * Subscribe to the host's job events.
   *
   * `owners: 'all'` rather than the subscribing scope: this tracker serves the
   * whole process, and a root-scope subscription still receives every composed
   * owner. Jobs with no owner are visible from every session and are put in
   * their own bucket.
   *
   * @param {object} jobs - `ctx.jobs`.
   * @returns {() => void} a detach function, safe to call twice.
   */
  attachJobs(jobs) {
    if (jobs === null || typeof jobs !== 'object' || typeof jobs.events?.subscribe !== 'function') return () => {}
    this.jobs = jobs
    let detach
    try {
      detach = jobs.events.subscribe({ owners: 'all' }, (event) => this.onJobEvent(event))
    } catch (error) {
      this.log('activity: could not subscribe to jobs:', error?.message ?? error)
      return () => {}
    }
    const stop = typeof detach === 'function' ? detach : () => {}
    this.jobsDetach = () => {
      stop()
      this.jobsDetach = undefined
      this.jobs = undefined
    }
    return this.jobsDetach
  }

  /**
   * One job event from the host.
   *
   * @param {object} event - `JobEvent`.
   * @returns {void}
   */
  /**
   * A job record by id, using the owner carried by the event when there is one.
   *
   * `recordOf` scans every bucket, which is the right fallback for a subagent
   * id but the wrong cost on the output path: a job event fires for every
   * throttled chunk of every job. The owner narrows it to one map.
   *
   * @param {string} id - job id.
   * @param {string | undefined} owner - owning session from the event.
   * @returns {{ record: object, bucket: object } | undefined} the record.
   */
  jobRecord(id, owner) {
    if (typeof id !== 'string' || id.length === 0) return undefined
    if (typeof owner === 'string' && owner.length > 0) {
      const bucket = this.buckets.get(owner)
      const record = bucket?.items.get(id)
      if (record !== undefined) return { record, bucket }
    }
    const unowned = this.buckets.get(UNOWNED_KEY)
    const orphan = unowned?.items.get(id)
    if (orphan !== undefined) return { record: orphan, bucket: unowned }
    return this.recordOf(id)
  }

  onJobEvent(event) {
    if (event === null || typeof event !== 'object') return
    const job = event.job
    if (event.type === 'output') {
      const found = this.jobRecord(event.id, event.owner)
      if (found !== undefined) this.scheduleOutput(found.record)
      return
    }
    if (job === null || typeof job !== 'object' || typeof job.id !== 'string') return
    const now = this.now()
    if (event.type === 'registered') {
      this.registerJob(job, now)
      return
    }
    const found = this.jobRecord(job.id, job.owner)
    if (found === undefined) return
    const { record, bucket } = found
    if (event.type === 'progress') {
      this.applyJobView(record, job, now)
      if (typeof job.progress === 'string') record.parser.setHostProgress(job.progress, now)
      if (record.visible === true) this.bump(record.parentSessionId)
      return
    }
    if (event.type === 'stopping') {
      record.status = 'stopping'
      record.lastActivityAt = now
      this.applyJobView(record, job, now)
      if (record.visible === true) this.bump(record.parentSessionId)
      return
    }
    if (event.type === 'settled') {
      this.settleJob(record, bucket, job, now)
      return
    }
    if (event.type === 'removed') {
      this.removeJob(record, bucket, now)
    }
  }

  /**
   * Create a job record, with the foreground debounce.
   *
   * @param {object} job - `JobView`.
   * @param {number} now - registration time.
   * @returns {void}
   */
  registerJob(job, now) {
    const owner = typeof job.owner === 'string' && job.owner.length > 0 ? job.owner : UNOWNED_KEY
    const bucket = this.bucketOf(owner, true)
    const startedAt = Number.isFinite(job.startedAt) ? job.startedAt : now
    const debounced = job.kind === 'bash' || job.kind === 'pwsh'
    const hiddenUntil = debounced ? startedAt + FOREGROUND_DEBOUNCE_MS : startedAt
    const visible = debounced === false || now >= hiddenUntil
    const record = {
      kind: 'job',
      id: job.id,
      parentSessionId: owner,
      title: capText(String(job.label ?? job.kind ?? job.id), 160),
      jobKind: typeof job.kind === 'string' ? job.kind : 'job',
      status: typeof job.status === 'string' ? job.status : 'running',
      startedAt,
      finishedAt: null,
      lastActivityAt: now,
      detail: typeof job.detail === 'string' ? job.detail : '',
      visible,
      hiddenUntil,
      debounced,
      cursor: 0,
      outputTimer: null,
      revealTimer: null,
      bumpTimer: null,
      lastBumpAt: 0,
      signature: commandSignature(job.label ?? ''),
      parser: createProgressParser({ startedAt, now: this.now, history: this.history, signature: commandSignature(job.label ?? '') })
    }
    if (typeof job.progress === 'string') record.parser.setHostProgress(job.progress, now)
    bucket.items.set(job.id, record)
    if (visible === true) {
      this.bump(owner)
    } else {
      const delay = Math.max(0, hiddenUntil - now)
      const timer = later(() => {
        this.timers.delete(timer)
        record.revealTimer = null
        record.visible = true
        this.bump(record.parentSessionId)
      }, delay)
      record.revealTimer = timer
      this.timers.add(timer)
    }
    // A registered event may already carry output the ring buffered before we
    // subscribed; the output event may have been missed.
    this.scheduleOutput(record)
  }

  /**
   * Copy the parts of a live `JobView` the card uses.
   *
   * @param {object} record - the record.
   * @param {object} job - `JobView`.
   * @param {number} now - arrival time.
   * @returns {void}
   */
  applyJobView(record, job, now) {
    if (typeof job.status === 'string' && LIVE_STATUSES.has(job.status) === true) record.status = job.status
    if (typeof job.label === 'string' && job.label.length > 0) record.title = capText(job.label, 160)
    if (typeof job.detail === 'string' && job.detail.length > 0) record.detail = job.detail
    record.lastActivityAt = now
  }

  /**
   * Schedule the throttled output read.
   *
   * @param {object} record - the job record.
   * @returns {void}
   */
  scheduleOutput(record) {
    if (record.outputTimer !== null) return
    const timer = later(() => {
      this.timers.delete(timer)
      record.outputTimer = null
      this.readJobOutput(record)
    }, JOB_OUTPUT_THROTTLE_MS)
    record.outputTimer = timer
    this.timers.add(timer)
  }

  /**
   * Read everything the job's output ring holds since the last cursor.
   *
   * `readAt` is non-destructive: it does not move the model's cursor, which is
   * what makes an observer safe to add.
   *
   * @param {object} record - the job record.
   * @returns {void}
   */
  readJobOutput(record) {
    if (this.jobs === undefined || typeof this.jobs.readAt !== 'function') return
    let read
    try {
      read = this.jobs.readAt(record.id, record.cursor, record.parentSessionId === UNOWNED_KEY ? undefined : record.parentSessionId)
    } catch {
      return
    }
    if (read === null || typeof read !== 'object') return
    const chunks = Array.isArray(read.chunks) ? read.chunks : []
    let text = ''
    for (const chunk of chunks) {
      if (typeof chunk?.text === 'string') text += chunk.text
    }
    if (Number.isFinite(read.next)) record.cursor = read.next
    if (text.length === 0) return
    const now = this.now()
    record.parser.feed(text, now)
    record.lastActivityAt = now
    if (record.visible === true) this.bump(record.parentSessionId)
  }

  /**
   * A job reached a terminal state.
   *
   * A debounced job that settled inside the foreground window is deleted
   * outright: a `bash` command that lived 400ms was an ordinary tool call, and
   * listing it as history is exactly the noise the debounce exists to remove.
   *
   * @param {object} record - the record.
   * @param {object} bucket - the owning bucket.
   * @param {object} job - the terminal `JobView`.
   * @param {number} now - settlement time.
   * @returns {void}
   */
  settleJob(record, bucket, job, now) {
    if (record.debounced === true && now - record.startedAt < FOREGROUND_DEBOUNCE_MS) {
      this.releaseRecord(record)
      bucket.items.delete(record.id)
      return
    }
    // It outlived the debounce, so it is a background task and belongs on the
    // card. The reveal timer may not have run yet (the event loop was busy, or
    // a test drove the clock past the boundary); releasing the record would
    // otherwise leave a `visible: false` row that no card can see but that
    // still occupies one of the six FIFO slots.
    record.visible = true
    this.readJobOutput(record)
    record.status = typeof job.status === 'string' ? job.status : 'completed'
    record.finishedAt = Number.isFinite(job.finishedAt) ? job.finishedAt : now
    record.detail = typeof job.detail === 'string' ? job.detail : record.detail
    record.lastActivityAt = now
    if (record.status === 'completed') {
      this.history.record(record.signature, record.finishedAt - record.startedAt)
    }
    this.releaseRecord(record)
    this.evictSettled(bucket, now)
    if (record.visible === true) this.bump(record.parentSessionId)
  }

  /**
   * A job was removed from the host's visible set.
   *
   * @param {object} record - the record.
   * @param {object} bucket - the owning bucket.
   * @param {number} now - removal time.
   * @returns {void}
   */
  removeJob(record, bucket, now) {
    const foreground = record.debounced === true && now - record.startedAt < FOREGROUND_DEBOUNCE_MS
    const visible = record.visible === true
    this.releaseRecord(record)
    bucket.items.delete(record.id)
    // The host removes a foreground command as soon as it settles. There is no
    // stopped row to show, so there is nothing to announce either.
    if (foreground === false && visible === true) this.bump(record.parentSessionId)
  }

  /**
   * Drop stopped records beyond the FIFO or the TTL.
   *
   * Running and stopping records are never candidates. The sort is by
   * `finishedAt`, newest first, and everything after the sixth slot goes.
   *
   * @param {object} bucket - one session's bucket.
   * @param {number} now - the time to prune for.
   * @returns {number} how many were dropped.
   */
  evictSettled(bucket, now) {
    const settled = []
    for (const record of bucket.items.values()) {
      if (LIVE_STATUSES.has(record.status) === true) continue
      const finishedAt = Number.isFinite(record.finishedAt) ? record.finishedAt : record.startedAt
      if (now - finishedAt > SETTLED_TTL_MS) {
        this.releaseRecord(record)
        bucket.items.delete(record.id)
        continue
      }
      settled.push(record)
    }
    settled.sort((a, b) => {
      const aAt = Number.isFinite(a.finishedAt) ? a.finishedAt : a.startedAt
      const bAt = Number.isFinite(b.finishedAt) ? b.finishedAt : b.startedAt
      return bAt - aAt
    })
    let dropped = 0
    for (const record of settled.slice(MAX_SETTLED_FIFO)) {
      this.releaseRecord(record)
      bucket.items.delete(record.id)
      dropped += 1
    }
    return dropped
  }

  /**
   * The visible records for one session, newest activity last.
   *
   * @param {string} sessionId - the parent session.
   * @param {number} [at] - the time to describe.
   * @returns {object[]} the records (internal shape).
   */
  visibleRecords(sessionId, at) {
    const now = Number.isFinite(at) ? at : this.now()
    const own = this.buckets.get(sessionId)
    const unowned = this.buckets.get(UNOWNED_KEY)
    if (own !== undefined) this.evictSettled(own, now)
    if (unowned !== undefined) this.evictSettled(unowned, now)
    const byId = new Map()
    if (own !== undefined) {
      for (const record of own.items.values()) if (record.visible === true) byId.set(record.id, record)
    }
    if (unowned !== undefined) {
      for (const record of unowned.items.values()) if (record.visible === true && byId.has(record.id) === false) byId.set(record.id, record)
    }
    const records = [...byId.values()]
    records.sort((a, b) => {
      const aLive = LIVE_STATUSES.has(a.status) === true
      const bLive = LIVE_STATUSES.has(b.status) === true
      if (aLive !== bLive) return aLive ? -1 : 1
      if (aLive) return a.startedAt - b.startedAt
      const aAt = Number.isFinite(a.finishedAt) ? a.finishedAt : a.startedAt
      const bAt = Number.isFinite(b.finishedAt) ? b.finishedAt : b.startedAt
      return bAt - aAt
    })
    return records
  }

  /**
   * One record, shaped for the card.
   *
   * @param {object} record - the internal record.
   * @param {number} now - the time to describe.
   * @returns {object} the list item.
   */
  itemFor(record, now) {
    const live = LIVE_STATUSES.has(record.status) === true
    const item = {
      id: record.id,
      kind: record.kind,
      title: record.title,
      status: record.status,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      lastActivityAt: record.lastActivityAt,
      live
    }
    if (record.kind === 'subagent') {
      if (record.parentSessionId !== UNOWNED_KEY) item.parentSessionId = record.parentSessionId
      item.mode = record.mode
      item.external = record.external === true
      item.streamAvailable = record.streamAvailable === true
      item.phase = record.phase
      if (record.activeTool.length > 0) item.activeTool = capText(record.activeTool, 140)
      item.summary = capText(this.summaryOf(record), 180)
      return item
    }
    item.jobKind = record.jobKind
    if (record.detail.length > 0) item.detail = capText(record.detail, 160)
    const progress = record.parser.snapshot(now)
    item.progress = progress
    if (typeof progress.lastLine === 'string' && progress.lastLine.length > 0) {
      item.latestLine = capText(progress.lastLine, 180)
    }
    item.summary = item.latestLine ?? progress.label ?? ''
    return item
  }

  /**
   * The one line a card shows under a subagent's title.
   *
   * @param {object} record - the subagent record.
   * @returns {string} the summary.
   */
  summaryOf(record) {
    if (record.phase === 'tool' && record.activeTool.length > 0) return `▸ ${record.activeTool}`
    if (record.phase === 'thinking' && record.reasoning.length > 0) return lastLineOf(record.reasoning) || '…'
    if (record.text.length > 0) return lastLineOf(record.text) || '…'
    if (record.reasoning.length > 0) return lastLineOf(record.reasoning) || '…'
    return '…'
  }

  /**
   * The list route's answer.
   *
   * @param {string} sessionId - the parent session.
   * @param {number} [at] - the time to describe.
   * @returns {{ ok: true, revision: number, items: object[] }} the payload.
   */
  list(sessionId, at) {
    const now = Number.isFinite(at) ? at : this.now()
    const records = this.visibleRecords(sessionId, now)
    const bucket = this.buckets.get(sessionId)
    return {
      ok: true,
      revision: bucket?.revision ?? 0,
      items: records.map((record) => this.itemFor(record, now))
    }
  }

  /**
   * The stream route's answer: the full tail for one hovered item.
   *
   * @param {string} sessionId - the parent session.
   * @param {string} kind - `subagent` or `job`.
   * @param {string} id - the item id.
   * @param {number} [at] - the time to describe.
   * @returns {{ ok: true, item: object, stream: object } | { ok: false, reason: string }} the payload.
   */
  readStream(sessionId, kind, id, at) {
    const now = Number.isFinite(at) ? at : this.now()
    if (typeof id !== 'string' || id.length === 0) return { ok: false, reason: 'the stream route needs an item id' }
    const found = this.recordOf(id)
    if (found === undefined) return { ok: false, reason: 'there is no item with that id' }
    const record = found.record
    if (record.parentSessionId !== sessionId && record.parentSessionId !== UNOWNED_KEY) {
      return { ok: false, reason: 'that item belongs to another session' }
    }
    if (typeof kind === 'string' && kind.length > 0 && kind !== record.kind) {
      return { ok: false, reason: 'that item is not the kind this route was asked for' }
    }
    if (record.visible !== true) return { ok: false, reason: 'that item is not on screen yet' }
    if (record.kind === 'subagent') {
      return {
        ok: true,
        item: this.itemFor(record, now),
        stream: {
          reasoning: record.reasoning,
          text: record.text,
          activeTool: record.activeTool,
          phase: record.phase,
          streamAvailable: record.streamAvailable === true
        }
      }
    }
    return {
      ok: true,
      item: this.itemFor(record, now),
      stream: {
        lines: record.parser.tail(60),
        progress: record.parser.snapshot(now)
      }
    }
  }

  /**
   * The counter a long poll compares against.
   *
   * @param {string} sessionId - the parent session.
   * @returns {number} the revision, 0 for a session never seen.
   */
  revisionOf(sessionId) {
    return this.buckets.get(sessionId)?.revision ?? 0
  }

  /**
   * Hold a read open until the list moves.
   *
   * Same contract as `SpeedMeter.waitAfter`: no `after` means "answer now",
   * the deadline is capped, and an aborted request leaves no waiter behind.
   *
   * @param {string} sessionId - the parent session.
   * @param {number} after - the revision the caller holds.
   * @param {number} [timeoutMs] - how long to hold at most.
   * @param {AbortSignal} [signal] - cancellation.
   * @returns {Promise<void>} resolves when it is time to answer.
   */
  waitAfter(sessionId, after, timeoutMs, signal) {
    if (typeof after !== 'number' || Number.isFinite(after) === false) return Promise.resolve()
    const bucket = this.bucketOf(sessionId, true)
    if (bucket.revision !== after) return Promise.resolve()
    const limit = Number.isFinite(timeoutMs) ? Math.max(0, Math.min(MAX_WAIT_MS, timeoutMs)) : MAX_WAIT_MS
    return new Promise((resolve) => {
      let done = false
      let timer = null
      const finish = () => {
        if (done === true) return
        done = true
        if (timer !== null) {
          clearTimeout(timer)
          this.timers.delete(timer)
        }
        bucket.waiters.delete(finish)
        if (signal?.removeEventListener !== undefined) signal.removeEventListener('abort', finish)
        resolve()
      }
      if (signal?.aborted === true) {
        finish()
        return
      }
      bucket.waiters.add(finish)
      if (signal?.addEventListener !== undefined) signal.addEventListener('abort', finish, { once: true })
      timer = later(finish, limit)
      this.timers.add(timer)
    })
  }

  /**
   * The title/mode lookup, when the host can answer it.
   *
   * @param {string} id - the child session id.
   * @returns {any} the session description, or undefined.
   */
  sessionInfo(id) {
    if (this.getSession === undefined) return undefined
    try {
      return this.getSession(id)
    } catch {
      return undefined
    }
  }

  /**
   * Drop everything held for a session.
   *
   * @param {string} sessionId - the session that closed.
   * @returns {void}
   */
  forget(sessionId) {
    const bucket = this.buckets.get(sessionId)
    if (bucket === undefined) return
    for (const record of bucket.items.values()) this.releaseRecord(record)
    bucket.items.clear()
    for (const wake of [...bucket.waiters]) wake()
    bucket.waiters.clear()
    this.buckets.delete(sessionId)
    for (const [child, parent] of [...this.childToParent.entries()]) {
      if (parent === sessionId) this.childToParent.delete(child)
    }
    // Run ids point at child sessions; one whose child is no longer routed is
    // a key that can never be resolved again.
    for (const [runId, child] of [...this.runToChild.entries()]) {
      if (this.childToParent.has(child) === false) this.runToChild.delete(runId)
    }
  }

  /**
   * Release every timer, waiter and subscription.
   *
   * @returns {void}
   */
  dispose() {
    if (typeof this.jobsDetach === 'function') {
      try {
        this.jobsDetach()
      } catch {
        /* the host may already have torn the service down */
      }
    }
    this.jobsDetach = undefined
    this.jobs = undefined
    for (const bucket of this.buckets.values()) {
      for (const record of bucket.items.values()) this.releaseRecord(record)
      for (const wake of [...bucket.waiters]) wake()
      bucket.waiters.clear()
    }
    for (const timer of [...this.timers]) clearTimeout(timer)
    this.timers.clear()
    this.buckets.clear()
    this.childToParent.clear()
    this.runToChild.clear()
  }
}

/**
 * Build a tracker.
 *
 * @param {object} [options] - see `ActivityTracker`.
 * @returns {ActivityTracker} the tracker.
 */
export function createActivityTracker(options = {}) {
  return new ActivityTracker(options)
}

export {
  MAX_SETTLED_FIFO,
  SETTLED_TTL_MS,
  FOREGROUND_DEBOUNCE_MS,
  JOB_OUTPUT_THROTTLE_MS,
  SUBAGENT_TEXT_CAP_BYTES,
  SUBAGENT_REASONING_CAP_BYTES,
  MAX_WAIT_MS,
  SUBAGENT_BUMP_THROTTLE_MS,
  UNOWNED_KEY,
  LIVE_STATUSES,
  tailBytes,
  capText,
  lastLineOf,
  textOfBlocks,
}
