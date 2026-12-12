/**
 * On-demand prose preview for the native SessionPanel's subagent rows.
 *
 * ## What this is
 *
 * The official `SessionPanel` already owns the subagent roster, its counts and
 * its zero-polling push stream. This module adds exactly one thing the official
 * row does not carry: the child's own prose — the streaming answer and the
 * thinking tail — so a hover card can show a safe Markdown preview. It is fed
 * the same host events the panel already receives and keeps a bounded, in-memory
 * tail per child. Nothing is persisted, nothing is scanned from disk, and no
 * request is held open: the one reader (`/subagent-preview`) is asked only while
 * a pointer is over a row, so an idle panel costs this module nothing.
 *
 * ## What it deliberately is not
 *
 * The old `activity.js` tracker kept a job table, inferred run modes, backfilled
 * a cold list from the persisted log and held a 25s long poll. All of that is
 * gone. There is no job tracking, no disk hydration, no waiter and no list
 * route here — only the prose tail for a child the host told us about.
 *
 * ## Where the prose comes from
 *
 * In this host a child's tokens arrive on `agent/assistant-stream` (transient
 * frames), not on the durable `session/event` bus — the same split `index.js`
 * documents for the speed meter. `onAssistantStream` is therefore the live feed.
 * `onSessionEvent` covers the durable half: a non-local child that never streams
 * locally still commits an `assistant/message`, and a host that delivers deltas
 * as durable `assistant/delta` events is honoured too. `onSubagentEnd` backfills
 * the final message when nothing streamed, so a finished child still has prose.
 *
 * @module @revxz/dsh-ui-evolve/lib/subagent-preview
 */

/** How many bytes of a child's answer are kept. */
export const SUBAGENT_TEXT_CAP_BYTES = 8192
/** How many bytes of a child's reasoning are kept. */
export const SUBAGENT_REASONING_CAP_BYTES = 2048
/** The most children one parent session may hold before the oldest is dropped. */
export const MAX_CHILDREN_PER_PARENT = 64
/** How long a finished child's tail is kept before it is evicted. */
export const ENDED_GRACE_MS = 5 * 60_000

/**
 * Keep the tail of a string inside a UTF-8 byte budget.
 *
 * Walking from the end rather than slicing the buffer keeps multi-byte
 * characters whole: a preview that starts with a replacement glyph is not a
 * preview. The stored tail is already within the budget, so the combined string
 * this trims is at most one delta over it — the walk never grows with the stream.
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
      const high = value.charCodeAt(start - 2)
      const paired = high >= 0xD800 && high <= 0xDBFF
      size = paired ? 4 : 3
      width = paired ? 2 : 1
    } else if (previous >= 0xD800 && previous <= 0xDBFF) {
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
 * The text inside a content-block list.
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
 * The first argument that is a non-empty string.
 *
 * @param {...any} values - candidates, in priority order.
 * @returns {string} the first string, or `''`.
 */
function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return ''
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
 * The bounded prose tail for every child this process has been told about.
 *
 * One instance lives for the whole plugin. It knows nothing about HTTP and
 * nothing about React, which is what lets its rules be tested without a host.
 */
export class SubagentPreview {
  /**
   * @param {object} [options] - construction options.
   * @param {() => number} [options.now] - clock, injectable for tests.
   * @param {(callback: () => void, ms: number) => any} [options.later] - scheduler, injectable for tests.
   * @param {(...parts: any[]) => void} [options.log] - logger sink.
   */
  constructor(options = {}) {
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.later = typeof options.later === 'function' ? options.later : later
    this.log = typeof options.log === 'function' ? options.log : () => {}
    /** @type {Map<string, object>} child session id → its prose record. */
    this.children = new Map()
    /** @type {Map<string, string>} child session id → parent session id (O(1) routing and isolation). */
    this.childToParent = new Map()
    /** @type {Map<string, string>} subagent run id → child session id. */
    this.runToChild = new Map()
    /** @type {Map<string, Set<string>>} parent session id → its children, in arrival order. */
    this.parentChildren = new Map()
    /** Every timer this module owns, so `dispose` can clear them all. */
    this.timers = new Set()
  }

  /**
   * A subagent began: register the child → parent routing the read path needs.
   *
   * The host's run info names the child `id` and the parent `parentSessionId`;
   * `childSessionId`/`agentId` and `sessionId` are accepted as aliases so a
   * projection that spells them differently still routes. No mode is inferred
   * and no directory is looked up — the preview is prose only.
   *
   * @param {object} info - the host's `subagent/start` info.
   * @returns {void}
   */
  onSubagentStart(info) {
    const childId = firstString(info?.id, info?.childSessionId, info?.agentId)
    if (childId.length === 0) return
    const parent = firstString(info?.parentSessionId, info?.sessionId)
    const existing = this.children.get(childId)
    if (existing !== undefined) {
      // A continuable child reused its session: it is live again, its grace
      // timer is cancelled, and it follows whichever parent now owns it.
      this.#cancelCleanup(existing)
      existing.live = true
      existing.endedAt = null
      if (existing.parentSessionId !== parent) {
        this.parentChildren.get(existing.parentSessionId)?.delete(childId)
        existing.parentSessionId = parent
        this.#addToParent(parent, childId)
      }
      this.childToParent.set(childId, parent)
    } else {
      const record = {
        childId,
        parentSessionId: parent,
        text: '',
        reasoning: '',
        live: true,
        truncated: false,
        streamed: false,
        endedAt: null,
        cleanupTimer: null
      }
      this.children.set(childId, record)
      this.childToParent.set(childId, parent)
      this.#addToParent(parent, childId)
    }
    if (typeof info?.runId === 'string' && info.runId.length > 0) this.runToChild.set(info.runId, childId)
  }

  /**
   * A subagent ended: mark it finished and backfill prose nothing streamed.
   *
   * @param {object} info - the host's `subagent/end` info.
   * @returns {void}
   */
  onSubagentEnd(info) {
    let childId = firstString(info?.id, info?.childSessionId, info?.agentId)
    if (childId.length === 0 && typeof info?.runId === 'string') childId = this.runToChild.get(info.runId) ?? ''
    if (childId.length === 0) return
    const record = this.children.get(childId)
    if (record === undefined) return
    record.live = false
    record.endedAt = this.now()
    if (record.text.length === 0) {
      const finalText = firstString(textOfBlocks(info?.lastAssistantMessage), info?.finalText, info?.output, info?.text)
      if (finalText.length > 0) {
        record.truncated = Buffer.byteLength(finalText, 'utf8') > SUBAGENT_TEXT_CAP_BYTES
        record.text = tailBytes(finalText, SUBAGENT_TEXT_CAP_BYTES)
      }
    }
    if (typeof info?.runId === 'string') this.runToChild.delete(info.runId)
    this.#scheduleCleanup(record)
  }

  /**
   * One transient stream frame from a child agent — the live prose feed.
   *
   * Most frames in the process are for the main conversation; `childToParent`
   * answers "not a subagent" in one lookup and nothing else runs, so the parent
   * conversation pays exactly one map probe per token.
   *
   * @param {string} agentId - the session the frame came from.
   * @param {object} frame - the `agent/assistant-stream` frame.
   * @returns {void}
   */
  onAssistantStream(agentId, frame) {
    if (this.childToParent.has(agentId) === false) return
    const record = this.children.get(agentId)
    if (record === undefined || record.live === false) return
    if (frame?.type !== 'chunk') return
    const chunk = frame.chunk
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
      record.streamed = true
      this.#appendText(record, chunk.text)
    } else if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
      record.streamed = true
      this.#appendReasoning(record, chunk.text)
    }
  }

  /**
   * A durable session event from a tracked child.
   *
   * Same one-lookup guard as the stream handler: every event in the process
   * reaches this function and only a tracked child has a routing entry. A
   * non-local child that never streamed locally still commits an
   * `assistant/message`, which is its prose; a host that delivers deltas as
   * durable `assistant/delta` events is honoured too. A child that already
   * streamed is left alone here so the committed message does not duplicate the
   * tail the stream built.
   *
   * @param {string} agentId - the session the event belongs to.
   * @param {object} event - the durable session event.
   * @returns {void}
   */
  onSessionEvent(agentId, event) {
    if (this.childToParent.has(agentId) === false) return
    const record = this.children.get(agentId)
    if (record === undefined || record.live === false) return
    const type = event?.type
    if (type === 'assistant/delta') {
      const data = event?.data ?? {}
      if (typeof data.text === 'string') this.#appendText(record, data.text)
      if (typeof data.reasoning === 'string') this.#appendReasoning(record, data.reasoning)
      return
    }
    if (type === 'assistant/message' && record.streamed === false) {
      const text = textOfBlocks(event?.data?.message?.content)
      if (text.length > 0) {
        record.truncated = Buffer.byteLength(text, 'utf8') > SUBAGENT_TEXT_CAP_BYTES
        record.text = tailBytes(text, SUBAGENT_TEXT_CAP_BYTES)
      }
    }
  }

  /**
   * The prose tail for one hovered child, isolated to its own parent.
   *
   * The cross-session red line: a child is readable only by the session that
   * owns it. A child registered to another parent — or to no parent — answers
   * `available: false` rather than leaking its prose across conversations.
   *
   * @param {string} agentId - the parent session asking.
   * @param {string} childId - the child session being hovered.
   * @returns {{ available: true, text: string, reasoning: string, live: boolean, truncated: boolean } | { available: false, reason: string }} the answer.
   */
  read(agentId, childId) {
    if (typeof childId !== 'string' || childId.length === 0) {
      return { available: false, reason: 'no subagent id was given' }
    }
    const parent = this.childToParent.get(childId)
    if (parent === undefined) return { available: false, reason: 'this subagent is not tracked' }
    if (parent !== agentId) return { available: false, reason: 'that subagent belongs to another session' }
    const record = this.children.get(childId)
    if (record === undefined) return { available: false, reason: 'this subagent is not tracked' }
    return {
      available: true,
      text: record.text,
      reasoning: record.reasoning,
      live: record.live,
      truncated: record.truncated
    }
  }

  /**
   * Drop every child a closed parent session owned.
   *
   * The grace timer would eventually evict a finished child, but a parent that
   * closes while a child is still marked live has no end event to start that
   * timer; this is the path that keeps a closed session from holding its
   * children for the life of the process.
   *
   * @param {string} agentId - the parent session that closed.
   * @returns {void}
   */
  forget(agentId) {
    const children = this.parentChildren.get(agentId)
    if (children === undefined) return
    for (const childId of [...children]) this.#removeChild(childId)
    this.parentChildren.delete(agentId)
  }

  /**
   * Release every timer and record.
   *
   * @returns {void}
   */
  dispose() {
    for (const timer of [...this.timers]) clearTimeout(timer)
    this.timers.clear()
    this.children.clear()
    this.childToParent.clear()
    this.runToChild.clear()
    this.parentChildren.clear()
  }

  /**
   * Append a text delta, keeping the tail within the byte budget.
   *
   * @param {object} record - the child record.
   * @param {string} delta - the new prose.
   * @returns {void}
   */
  #appendText(record, delta) {
    if (delta.length === 0) return
    const combined = record.text + delta
    if (Buffer.byteLength(combined, 'utf8') > SUBAGENT_TEXT_CAP_BYTES) record.truncated = true
    record.text = tailBytes(combined, SUBAGENT_TEXT_CAP_BYTES)
  }

  /**
   * Append a reasoning delta, keeping the tail within the byte budget.
   *
   * @param {object} record - the child record.
   * @param {string} delta - the new thinking.
   * @returns {void}
   */
  #appendReasoning(record, delta) {
    if (delta.length === 0) return
    const combined = record.reasoning + delta
    if (Buffer.byteLength(combined, 'utf8') > SUBAGENT_REASONING_CAP_BYTES) record.truncated = true
    record.reasoning = tailBytes(combined, SUBAGENT_REASONING_CAP_BYTES)
  }

  /**
   * Add a child to its parent's bounded set, evicting the oldest over the cap.
   *
   * @param {string} parent - the parent session id (may be `''` when unowned).
   * @param {string} childId - the child session id.
   * @returns {void}
   */
  #addToParent(parent, childId) {
    let set = this.parentChildren.get(parent)
    if (set === undefined) {
      set = new Set()
      this.parentChildren.set(parent, set)
    }
    set.add(childId)
    while (set.size > MAX_CHILDREN_PER_PARENT) {
      const oldest = set.values().next().value
      if (oldest === undefined) break
      this.#removeChild(oldest)
    }
  }

  /**
   * Arm the post-end grace timer that evicts a finished child.
   *
   * @param {object} record - the child record.
   * @returns {void}
   */
  #scheduleCleanup(record) {
    this.#cancelCleanup(record)
    const timer = this.later(() => {
      this.timers.delete(timer)
      record.cleanupTimer = null
      this.#removeChild(record.childId)
    }, ENDED_GRACE_MS)
    record.cleanupTimer = timer
    this.timers.add(timer)
  }

  /**
   * Cancel a child's pending grace timer, if any.
   *
   * @param {object} record - the child record.
   * @returns {void}
   */
  #cancelCleanup(record) {
    if (record.cleanupTimer === null) return
    clearTimeout(record.cleanupTimer)
    this.timers.delete(record.cleanupTimer)
    record.cleanupTimer = null
  }

  /**
   * Remove a child from every map and cancel its timer.
   *
   * @param {string} childId - the child session id.
   * @returns {void}
   */
  #removeChild(childId) {
    const record = this.children.get(childId)
    if (record !== undefined) this.#cancelCleanup(record)
    this.children.delete(childId)
    const parent = this.childToParent.get(childId)
    this.childToParent.delete(childId)
    if (parent !== undefined) {
      const set = this.parentChildren.get(parent)
      if (set !== undefined) {
        set.delete(childId)
        if (set.size === 0) this.parentChildren.delete(parent)
      }
    }
    for (const [runId, child] of [...this.runToChild.entries()]) {
      if (child === childId) this.runToChild.delete(runId)
    }
  }
}

/**
 * Build a preview tracker.
 *
 * @param {object} [options] - see `SubagentPreview`.
 * @returns {SubagentPreview} the tracker.
 */
export function createSubagentPreview(options = {}) {
  return new SubagentPreview(options)
}