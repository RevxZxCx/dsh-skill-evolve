/**
 * What the panel remembers about one conversation, and when it writes it down.
 *
 * `session-store.js` knows how to put a document on disk and take it off again.
 * This is the layer above it: the three accumulators the panel actually reads
 * from — the skills a session loaded, the MCP servers it reached, and the single
 * recency clock those two share — plus the transcript's finished turn, gathered
 * into one document and written as one.
 *
 * ## Why one document rather than three
 *
 * All of it describes the same conversation at the same moment, and the panel
 * reads all of it in one `GET /panel`. Writing three files would mean three
 * renames per update, three chances to be half-written, and three chances for
 * the halves to disagree about which turn they describe. One file, one rename,
 * one answer.
 *
 * ## Why the accumulators became per-session
 *
 * They used to be process-wide, which was wrong before it was slow: a Set of MCP
 * tool names and a Map of skill recency shared by every conversation in the host
 * meant the panel showed one conversation's work under another's name. The
 * panel's promise is "this conversation", so the state is keyed by session, and
 * the old process-wide shape is gone rather than kept beside it.
 *
 * ## When it writes
 *
 * Not on every event. A turn produces a tool call per file read, and rewriting
 * the document per call would put a file write inside the event loop for work
 * nobody has asked to see yet. Writes are therefore coalesced: an event marks
 * the session dirty and schedules one write, and everything that must be on disk
 * before the process goes away — the end of a turn, an agent being disposed, the
 * panel being read — flushes immediately.
 *
 * The timer is unref'd. A panel that kept the host process alive for a
 * pending write would be a worse bug than the one it was written to fix.
 *
 * @module @revxz/dsh-ui-evolve/session-state
 */

import { randomUUID } from 'node:crypto'
import { SessionStore } from './session-store.js'
// The suggestion strip is a view of the same three kinds and the same two length
// limits the person's own list uses. Importing them rather than restating them
// is what keeps a suggestion from becoming a row the card cannot draw: a name
// that fits here must fit there.
import { KINDS, MAX_NAME, MAX_VALUE, QUICK_ICONS } from './quick-actions.js'

/**
 * How long an event may sit in memory before it is written.
 *
 * One second: long enough that a burst of tool calls is one write, short enough
 * that a person who restarts the host right after reading the panel loses at
 * most the last second of a turn they were watching happen anyway.
 */
const WRITE_DELAY_MS = 1000

/**
 * The shape written to disk is a version of its own.
 *
 * Separate from the store's version, which describes the envelope. This one
 * describes the fields inside it: adding a field does not need a bump, but
 * changing what an existing field means does, because an old file would then be
 * read as if its values meant what they say now.
 *
 * v3 → v4 adds `shortcuts`, the model's own suggestions for this conversation.
 * Nothing already written changed meaning, so a v3 document stays fully
 * readable. That is why v3 is named explicitly in `READABLE_VERSIONS` below and
 * why `paths` is gated on `PATH_VERSIONS` rather than on this number.
 */
const STATE_VERSION = 4

/**
 * The versions this build can read.
 *
 * v1 stored `paths` as `{ [file]: position }`. v2 stores
 * `{ [file]: { seq, turn, at } }`, because a number cannot say which turn edited
 * the file or when. v3 adds `description` and, more importantly, changes what a
 * `paths` entry *means*: v1 and v2 were written by four collectors that inferred
 * files from edit calls, shell redirections and a diff of the worktree, so a row
 * meant "this session touched this file". v3 records only what the model handed
 * over, so a row means "this session delivered this document".
 *
 * Those are different claims, and that is why this bump drops the paths instead
 * of normalising them. A v2 file cannot tell a delivered document from a file a
 * build script rewrote in the same turn — every entry it holds has an empty
 * `description`, which is exactly what a `report_output_files` call also
 * produces. Carrying them forward would put files the model never offered in
 * front of a reader under a heading that promises it did. Skills, tools and the
 * summary are read as before: those fields did not change meaning.
 *
 * Going backwards is deliberately unsupported: a build that only knows v2 reads
 * a v3 file as "not mine" and starts from empty, which looks the same as a
 * session that has not delivered anything yet. Losing history to a downgrade is
 * cheaper than holding the format back for it.
 *
 * v3 is named explicitly for a different reason: v4 only *adds* `shortcuts`, so
 * everything a v3 file holds still means what it said. Reading one is not a
 * downgrade, and refusing it would throw away every delivered-file list written
 * before this release. `PATH_VERSIONS` is the narrower question "may I read
 * `paths` from this version", and it is what keeps v1/v2 out.
 */
const READABLE_VERSIONS = new Set([1, 2, 3, STATE_VERSION])

/**
 * The versions whose `paths` mean "delivered", not "touched".
 *
 * v1 and v2 were written by four collectors that inferred files from edit calls
 * and shell redirections. v3 and later record only what the model handed over.
 * This set answers the read gate on its own because `READABLE_VERSIONS` now
 * holds a version that must be readable but whose `paths` must not be used.
 */
const PATH_VERSIONS = new Set([3, STATE_VERSION])

/**
 * How many edited files a session remembers.
 *
 * Enough for the "all files" view of a long session without turning every panel
 * read into a directory walk. The transcript's own cap is 40 per turn; this one
 * is per session, so it is larger.
 */
const MAX_PATHS = 200

/**
 * How many shortcut suggestions one conversation may hold.
 *
 * Five is the whole point of this feature: the model writes into a small,
 * disposable strip, and the person promotes what survives. The cap is per
 * conversation rather than per workspace, because the strip describes "what
 * this conversation produced", and a per-workspace cap would make one chat's
 * suggestions crowd out another's.
 */
const MAX_AGENT_SHORTCUTS = 5

/**
 * A row id for the suggestion strip.
 *
 * Short on purpose: these ids travel in `/quick-actions` responses and in a
 * `POST` body, and a full UUID there costs bytes that say nothing a six-hex
 * suffix does not. Collisions inside one conversation's five rows are not a
 * concern; a collision across conversations is impossible to observe, because
 * nothing looks a row up without its session.
 *
 * @returns {string} the id.
 */
function shortcutId() {
  return `s_${randomUUID().replace(/-/g, '').slice(0, 6)}`
}

/**
 * @param {any} value - anything.
 * @returns {boolean} true for a plain object, false for arrays and null.
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read one session's remembered state, or an empty one.
 *
 * Every field is validated rather than trusted: this document was written by an
 * older build of this plugin, or by a newer one, or by a partial write that the
 * store's own guards let through because its envelope was intact. A field that
 * is not the shape this build expects is dropped, not coerced — a name that is
 * not a string is not a skill name, and keeping it would put an invented row in
 * front of the person reading the panel.
 *
 * @param {any} stored - what `SessionStore.read` returned.
 * @returns {{ skills: Map<string, { via: string, at: number }>, tools: Set<string>, servers: Map<string, number>, paths: Map<string, object>, summary: object | undefined, sequence: number } | undefined}
 */
function readState(stored) {
  if (!isRecord(stored)) return undefined
  if (READABLE_VERSIONS.has(stored.state) === false) return undefined
  const skills = new Map()
  if (isRecord(stored.skills)) {
    for (const [name, entry] of Object.entries(stored.skills)) {
      if (!isRecord(entry)) continue
      if (typeof entry.at !== 'number' || !Number.isFinite(entry.at)) continue
      const via = entry.via === 'tool' ? 'tool' : entry.via === 'gesture' ? 'gesture' : undefined
      if (via === undefined) continue
      skills.set(name, { via, at: entry.at })
    }
  }
  const tools = new Set()
  if (Array.isArray(stored.tools)) {
    for (const name of stored.tools) if (typeof name === 'string' && name.length > 0) tools.add(name)
  }
  const servers = new Map()
  if (isRecord(stored.servers)) {
    for (const [server, at] of Object.entries(stored.servers)) {
      if (typeof at !== 'number' || !Number.isFinite(at)) continue
      servers.set(server, at)
    }
  }
  const sequence = typeof stored.sequence === 'number' && Number.isFinite(stored.sequence) && stored.sequence > 0 ? stored.sequence : 0
  // Absent in every file written before the output card became cumulative, and
  // that is a readable state, not a broken one: an older session simply has no
  // remembered paths and starts accumulating from its next turn.
  //
  // Two shapes arrive here. v2 writes an object per file; v1 wrote a bare
  // number, which says where the file sits in recency order and nothing else.
  // Both are normalised to the object shape so nothing downstream has to ask
  // which version it is reading — a bare number becomes
  // `{ seq, turn: undefined, at: undefined }`, and `undefined` is the honest
  // value for two facts a v1 file never recorded. The card treats an unknown
  // turn as "earlier" and an unknown time as "no timestamp to show", which is
  // what a session from before this change should look like.
  // Read only from a file this build wrote. A v1 or v2 file's paths were inferred
  // by the collectors that used to exist, and the claim they carry — "this
  // session touched this file" — is not the claim the card makes now. See the
  // note on `READABLE_VERSIONS`.
  const paths = new Map()
  if (PATH_VERSIONS.has(stored.state) && isRecord(stored.paths)) {
    for (const [file, raw] of Object.entries(stored.paths)) {
      const entry = readPathEntry(raw)
      if (entry !== undefined) paths.set(file, entry)
    }
  }
  // A file written by an older build that had no cap, or by the merge path
  // before it trimmed, can hold more than this version would ever write. Keeping
  // it whole would carry the excess through every read: `pathsSeen` is what the
  // panel asks for, and each entry is one `fs.stat` on every poll. Trim to the
  // newest `MAX_PATHS` on the way in, so the file shrinks on the next write
  // instead of staying large forever.
  if (paths.size > MAX_PATHS) {
    const newest = [...paths.entries()].sort((a, b) => b[1].seq - a[1].seq).slice(0, MAX_PATHS)
    paths.clear()
    for (const [file, entry] of newest) paths.set(file, entry)
  }
  // The suggestion strip. v3 has no such field, which reads as "this conversation
  // has not suggested anything yet" — the same answer an untouched v4 file gives.
  // Trimmed on the way in for the same reason `paths` is: a hand-edited file (or
  // a future build with a larger cap) must not carry more rows than this one
  // would draw, and the oldest are the ones to lose.
  const shortcuts = []
  if (stored.state === STATE_VERSION && Array.isArray(stored.shortcuts)) {
    for (const raw of stored.shortcuts) {
      const entry = readShortcutEntry(raw)
      if (entry !== undefined) shortcuts.push(entry)
    }
    // Insertion order, never `at`. The file holds the rows oldest first, so the
    // front is what to drop; sorting by a wall clock instead makes "oldest" a
    // function of the system clock, and a clock that steps back (a resume, a
    // laptop waking, a timezone change on a shared machine) then evicts the row
    // that was just written.
    if (shortcuts.length > MAX_AGENT_SHORTCUTS) {
      shortcuts.splice(0, shortcuts.length - MAX_AGENT_SHORTCUTS)
    }
  }
  return { skills, tools, servers, paths, shortcuts, summary: readSummary(stored.summary), offer: readOffer(stored.offer), lastSpeed: normalizeSpeedSample(stored.lastSpeed), sequence }
}

/**
 * One persisted settled speed reading.
 *
 * The badge answers "how fast was that reply" for as long as nothing new is
 * arriving, and after a restart the only thing that can answer it is this file.
 * So the sample is validated exactly as strictly as every other field here: a
 * torn number would put a speed nobody measured beside a conversation the reader
 * is looking at.
 *
 * `tokens` and `ms` must be finite and positive — a zero duration has no rate,
 * and a zero count is not a reading — and `at` must be a finite non-negative
 * timestamp, because it is what decides which of two copies is newer when memory
 * and disk disagree.
 *
 * @param {any} raw - the stored value.
 * @returns {{ tokens: number, ms: number, at: number } | null} the sample, or null when unusable.
 */
function normalizeSpeedSample(raw) {
  if (isRecord(raw) === false) return null
  const tokens = raw.tokens
  const ms = raw.ms
  const at = raw.at
  if (typeof tokens !== 'number' || Number.isFinite(tokens) === false || tokens <= 0) return null
  if (typeof ms !== 'number' || Number.isFinite(ms) === false || ms <= 0) return null
  if (typeof at !== 'number' || Number.isFinite(at) === false || at < 0) return null
  return { tokens: Math.round(tokens), ms: Math.round(ms), at }
}

/**
 * One shortcut suggestion, in the shape the strip draws.
 *
 * Every field is checked because this list is written by a model: a `value` that
 * is not a string would be handed to the store on promotion and refused there,
 * under a name nobody can trace; a `kind` outside the three the card knows would
 * be drawn as an unknown cell with no behavior. Dropping the row is the honest
 * outcome — a suggestion that cannot be drawn is not a suggestion.
 *
 * @param {any} raw - one entry of `stored.shortcuts`.
 * @returns {{ id: string, kind: string, name: string, value: string, icon?: string, at: number, seen: boolean } | undefined} the row, or undefined when it says nothing usable.
 */
function readShortcutEntry(raw) {
  if (isRecord(raw) === false) return undefined
  if (typeof raw.id !== 'string' || raw.id.length === 0) return undefined
  if (KINDS.includes(raw.kind) === false) return undefined
  // Trimmed on the way in. The write side already trims, so the only rows this
  // can meet are hand-edited or written by an older build -- and a name of three
  // spaces would draw a blank cell that passes every other check.
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (name.length === 0 || name.length > MAX_NAME) return undefined
  const value = typeof raw.value === 'string' ? raw.value.trim() : ''
  if (value.length === 0 || value.length > MAX_VALUE) return undefined
  if (typeof raw.at !== 'number' || Number.isFinite(raw.at) === false) return undefined
  const icon = typeof raw.icon === 'string' && QUICK_ICONS.includes(raw.icon) ? raw.icon : undefined
  return {
    id: raw.id,
    kind: raw.kind,
    name,
    value,
    ...(icon === undefined ? {} : { icon }),
    at: raw.at,
    seen: raw.seen === true,
  }
}

/**
 * One remembered file, in whichever shape the file on disk used.
 *
 * @param {any} raw - a `{ seq, turn, at, description? }` object (v2) or a bare position (v1).
 * @returns {{ seq: number, turn: number | undefined, at: number | undefined, description: string } | undefined} the entry, or undefined when the value says nothing usable.
 */
function readPathEntry(raw) {
  const finite = value => typeof value === 'number' && Number.isFinite(value)
  // `description` is absent from the v1 shape, and that is honest: a document
  // written before the card had descriptions cannot say what a model called the
  // file. Empty means "nothing was said about it", which is also what a
  // `report_output_files` call produces, so the two are the same row.
  if (finite(raw)) return { seq: raw, turn: undefined, at: undefined, description: '' }
  if (isRecord(raw) === false) return undefined
  if (finite(raw.seq) === false) return undefined
  // A wrong-typed `turn` or `at` is dropped to undefined rather than clamped: a
  // turn of `"3"` is not turn 3, and inventing one would move a file into this
  // turn's group on the strength of a value the writer never meant as a number.
  //
  // `description` is the one field read as text, because it is the only one that
  // is text. A wrong-typed one becomes `''` rather than being carried: a row
  // quoting `[object Object]` under a filename is worse than a row with one line.
  return {
    seq: raw.seq,
    turn: finite(raw.turn) ? raw.turn : undefined,
    at: finite(raw.at) ? raw.at : undefined,
    description: typeof raw.description === 'string' ? raw.description : '',
  }
}

/**
 * The last summary this session was given, in whichever shape the file used.
 *
 * Stored so that a restart does not pay for it again. A summary key is
 * `${agentId}:${turn}:${bodyHash}`, so the key alone says which turn it
 * describes and whether the prompt text is the same one: a stored key that is
 * not the key being asked for is a summary of something else, and returning it
 * would put the previous turn's words under this turn's heading. That is why
 * this is a single record rather than a list — only the newest turn is ever
 * asked about, and a list would persist an unbounded history to answer a
 * question that has one answer.
 *
 * Everything is validated rather than trusted, like every other field here. A
 * summary is one of the few things in this file that cost money to produce, but
 * a torn copy is worth discarding rather than salvaging: half a sentence shown
 * as the turn's summary is worse than a missing one, and a missing one only
 * costs the next call.
 *
 * @param {any} raw - the stored value.
 * @returns {{ key: string, text: string, at: number, model: string | undefined, routeKey: string | undefined } | undefined} the entry, or undefined when unusable.
 */
function readSummary(raw) {
  if (isRecord(raw) === false) return undefined
  if (typeof raw.key !== 'string' || raw.key.length === 0) return undefined
  if (typeof raw.text !== 'string' || raw.text.length === 0) return undefined
  if (typeof raw.at !== 'number' || Number.isFinite(raw.at) === false) return undefined
  return normaliseSummary(raw)
}

/**
 * One persisted next-step offer: the text the composer draws as ghost text.
 *
 * One, not three, and on purpose. The chips describe a turn and are only worth
 * drawing under the turn they describe; the ghost is a single line waiting in
 * the composer, and a stored list of three would either come back as a list the
 * reader never asked for again or need a rule for "which of the three is the
 * ghost now". Neither is a question this module should be able to answer, so it
 * stores the shape the one caller needs.
 *
 * `turn` is part of the value because the offer is only usable for the turn it
 * describes: a restart that restores a sentence about turn 4 while the
 * conversation sits at turn 9 has restored a lie.
 *
 * @param {any} raw - the stored value.
 * @returns {{ text: string, at: number, turn: number } | undefined} the offer, or undefined when unusable.
 */
function readOffer(raw) {
  if (isRecord(raw) === false) return undefined
  if (typeof raw.text !== 'string' || raw.text.length === 0) return undefined
  if (typeof raw.at !== 'number' || Number.isFinite(raw.at) === false) return undefined
  if (typeof raw.turn !== 'number' || Number.isFinite(raw.turn) === false) return undefined
  return { text: raw.text, at: raw.at, turn: raw.turn }
}

/**
 * The five facts a summary carries, built in exactly one place.
 *
 * Three callers need this shape: the reader that validates a file, the writer
 * that records what a model just said, and `document`, which puts it back on
 * disk. Written as three field lists they drift — one gains a field the others
 * drop, and the field survives a restart only if all three agree. The `sweep`
 * field this file used to carry was written the other way and its merge was
 * forgotten completely, which is the same failure in a different field; that
 * field is gone now that nothing measures a sweep.
 *
 * Both identities are allowed to be absent, and absent means "no claim" rather
 * than "mismatch". `model` is the resolved route the text came from, and
 * `routeKey` is the identity of the route that would be used now; when the
 * plugin is unconfigured they are resolved per session and can genuinely be
 * unknown. A reader that treated two absences as a miss would throw away a
 * usable summary every time it could not name the model.
 *
 * @param {object} raw - any object claiming to be a summary.
 * @returns {{ key: string, text: string, at: number, model: string | undefined, routeKey: string | undefined }} the five fields.
 */
function normaliseSummary(raw) {
  return {
    key: raw.key,
    text: raw.text,
    at: raw.at,
    model: typeof raw.model === 'string' && raw.model.length > 0 ? raw.model : undefined,
    routeKey: typeof raw.routeKey === 'string' && raw.routeKey.length > 0 ? raw.routeKey : undefined,
  }
}

/**
 * A record for a session, holding nothing yet.
 *
 * Every field a record needs is here and in one place. There are four callers —
 * first use, a load that found nothing, a load that found a file this build
 * refuses, and a load whose body it could not use — and they all want the same
 * shape. Writing the literal out four times is how one of them ends up missing
 * the field that was added last.
 *
 * `loaded` is false: nothing has read the disk for this id yet. `flush` awaits a
 * load before writing, so a record made here cannot be the one that overwrites a
 * file nobody has read. See `load`.
 *
 * @returns {object} the empty record.
 */
function blankRecord() {
  return {
    skills: new Map(),
    tools: new Set(),
    servers: new Map(),
    /**
     * Files this session edited, each with the tick of its last edit.
     *
     * The output card used to describe the turn that just ended, which meant a
     * turn that changed nothing emptied the card and a turn that re-edited one
     * file left the others looking untouched. The card is now a list of the
     * session's work in recency order, so the fact to keep is per file and
     * survives the turn ending. Same clock as `skills` and `servers`: the map
     * holds a position, `sequence` hands out the next one.
     */
    paths: new Map(),
    /**
     * The model's shortcut suggestions for this conversation.
     *
     * An array rather than a Map: there are five at most, order is by `at`
     * (oldest first, which is the order to evict in), and nothing looks one up
     * by a key other than `id`. Kept here rather than in `quick-actions.json`
     * because it is per-conversation fact — the file that describes this
     * conversation is the file that should disappear with it.
     */
    shortcuts: [],
    summary: undefined,
    /**
     * The one next-step sentence to restore into the composer.
     *
     * Counted by `keepsDocument` like every other fact. The first version of this
     * field reasoned that an offer can only exist after a finished turn, so
     * `previous` already kept the file -- and the suite produced the case that
     * reasoning said could not happen (a record holding an offer and nothing
     * else), which is how a "cannot be reached" argument usually ends.
     */
    offer: undefined,
    /**
     * The settled speed of the last step that finished.
     *
     * Kept for the same reason `offer` is: the badge is the one widget in the
     * panel that has to answer a question about a reply that is already over, and
     * after a restart nothing but this file can answer it. `null` means "no step
     * has settled", which is what an untouched file says too.
     */
    lastSpeed: null,
    sequence: 0,
    snapshot: undefined,
    timer: undefined,
    writing: undefined,
    dirty: false,
    loaded: false,
  }
}

/**
 * Whether a set of facts is worth a file.
 *
 * This is one test with three readers. `document()` asks it about a record
 * before returning a document; `load()` asks it before marking a record `empty`;
 * `dropIfOrphan()` asks it about a file on disk before unlinking it. They have to
 * agree, and they only agree because they call this.
 *
 * They have disagreed twice. The first time, a session that had only talked was
 * judged empty by one reader and populated by the other, and the file it wrote
 * was deleted by the write that followed. The second time, a conversation whose
 * turns had all been abandoned was content by one reader and an orphan by the
 * other, so the file was deleted on the way out. Both times the fix is the same
 * and in the same place.
 *
 * `previous` is the half that keeps getting forgotten: `rememberTurn` records no
 * skill and calls no tool, it only saves the turn that just ended. A conversation
 * whose whole value is the sentence it just finished looks like an empty record
 * to every counter-based test. `turns` is the other: a conversation whose turns
 * were all abandoned has no sentence at all, only a count, and the count cannot
 * be rebuilt from live events after a restart.
 *
 * @param {object} facts - the four things a document can carry.
 * @param {Map<string, object>} facts.skills - skills seen, by name.
 * @param {Set<string>} facts.tools - MCP tool names seen.
 * @param {object} [facts.previous] - the finished turn, if one finished.
 * @param {number} [facts.turns] - how many turns the conversation has had.
 * @returns {boolean} true when a document would not be empty.
 */
function keepsDocument(facts) {
  if (facts.skills.size > 0 || facts.tools.size > 0) return true
  // A session whose only output is files it wrote is a session with something to
  // show, and it is exactly the shape a conversation leaves behind when all it
  // did was edit code: no skill loaded, no MCP tool called, the summary turned
  // off in settings. Leaving paths out of this answer would make `document()`
  // refuse the file that holds the one card the person is reading.
  if (facts.paths instanceof Map && facts.paths.size > 0) return true
  // A suggestion is a card this conversation is showing, and it is the only fact
  // here the person has not acted on yet. Leaving it out would have the strip
  // empty itself the first time the process restarted — and surviving a restart
  // is the whole reason it is written down.
  if (Array.isArray(facts.shortcuts) && facts.shortcuts.length > 0) return true
  // A summary on its own is a file worth keeping. In practice a summary always
  // arrives with the finished turn it describes, so this changes no ordinary
  // case — which is exactly why it belongs here rather than being left implicit:
  // the three readers of this test must agree even in the case that never
  // happens, or the one time it does the file is judged an orphan and deleted.
  if (facts.summary !== undefined && facts.summary !== null) return true
  // The sentence in the composer is a card the person can still read, and it is
  // reachable without a summary or a finished turn in memory -- a restart that
  // opens a conversation and asks before any event arrives is the ordinary
  // shape of it. Leaving it out of this answer would let a sweep delete the file
  // that holds the only copy.
  if (facts.offer !== undefined && facts.offer !== null) return true
  // A settled speed is a number the badge still has to show: a conversation that
  // was opened after a restart, with no live event yet, is exactly the case the
  // persistence exists for. Leaving it out would let a sweep delete the file that
  // holds the only copy of the answer.
  if (facts.lastSpeed !== undefined && facts.lastSpeed !== null) return true
  // A turn that was stopped is the fact that explains why the panel says
  // nothing about the next step. It cannot be rebuilt from live events after a
  // restart -- no event says "the last thing you did was stop me" -- so a file
  // holding only this is a file with something to say.
  if (facts.interrupted === true) return true
  if (facts.previous !== undefined && facts.previous !== null) return true
  // A count on its own is still something the panel prints, and the one field
  // that cannot be rebuilt from live events after a restart. Leaving it out of
  // this answer meant a conversation whose turns had all been abandoned never
  // wrote again: the file kept the count it had when the process started, so
  // every restart lost the turns since.
  return Number.isFinite(facts.turns) && facts.turns > 0
}

/**
 * Does a record hold anything worth a file?
 *
 * Memory and disk answer the same question about the same four facts, so they
 * share one answer: `keepsDocument`. This function only maps a record's shape
 * onto it. There used to be a third copy of the test, in `dropIfOrphan`, and it
 * went on saying "a count is not content" for a whole round after this one
 * started saying it was — which turned a file the panel needed into an orphan
 * and deleted it.
 *
 * @param {object} entry - the record.
 * @returns {boolean} true when a document would not be empty.
 */
function hasFacts(entry) {
  return keepsDocument({
    skills: entry.skills,
    tools: entry.tools,
    paths: entry.paths,
    shortcuts: entry.shortcuts,
    summary: entry.summary,
    offer: entry.offer,
    lastSpeed: entry.lastSpeed,
    previous: entry.snapshot?.previous,
    turns: entry.snapshot?.turns,
    interrupted: entry.snapshot?.interrupted,
  })
}

/**
 * The persisted half of the panel's per-session memory.
 */
class SessionState {
  /**
   * @param {object} options - the dependencies.
   * @param {SessionStore} [options.store] - the on-disk store.
   * @param {(sessionId: string) => { turn?: number, turns?: number, previous?: object } | undefined} [options.snapshotOf] - reads a session's finished turn from the transcript.
   * @param {(sessionId: string, state: object) => void} [options.restore] - hands a stored turn back to the transcript.
   * @param {(message: string, ...rest: any[]) => void} [options.log] - where problems go.
   * @param {() => number} [options.now] - the clock, for tests.
   * @param {number} [options.delayMs] - how long a write may wait; 0 writes at once.
   */
  constructor(options = {}) {
    this.store = options.store ?? new SessionStore()
    this.snapshotOf = options.snapshotOf
    this.restore = options.restore
    this.log = options.log ?? (() => {})
    this.now = options.now ?? (() => Date.now())
    this.delayMs = Number.isFinite(options.delayMs) ? options.delayMs : WRITE_DELAY_MS
    /** @type {Map<string, { skills: Map<string, { via: string, at: number }>, tools: Set<string>, servers: Map<string, number>, sequence: number, timer: any, writing: Promise<void> | undefined }>} */
    this.bySession = new Map()
    /** @type {Map<string, Promise<boolean>>} the read in flight per id, if any. */
    this.loading = new Map()
    /**
     * Ids a sweep has judged gone, for the rest of this process's life.
     *
     * A sweep can run while a write for the same id is parked inside the store,
     * and that write lands after the sweep and recreates the file it deleted. The
     * record that started the write is gone by then, so the only thing that can
     * take the file back down is a note that a decision was made — the file
     * cannot say so itself, because after the write lands it holds facts.
     *
     * That is why this is separate from `entry.empty`: `empty` means "I looked
     * and found nothing", which says nothing about a second process's file, and
     * deleting on it destroyed work (see `dropIfOrphan`). This set means "the
     * host said this session is archived or gone", which is a decision about the
     * session rather than an observation about a file, and it stands.
     *
     * @type {Set<string>}
     */
    this.condemned = new Set()
  }

  /**
   * The in-memory record for a session, created empty on first use.
   *
   * @param {string} sessionId - the session.
   * @returns {object | undefined} the record, or undefined for an id that cannot be stored.
   */
  entry(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
    const known = this.bySession.get(sessionId)
    // The sweep decided this session is over and deleted its file. Nothing that
    // merely *arrives late* may put that file back. Every writer funnels through
    // here — skills, tools, paths, turns, sweeps and summaries — so this is the
    // one place that has to know, and the reason it cannot be a check inside
    // `rememberSummary`: the other five were resurrecting the file too, with
    // content, on exactly the same late callbacks.
    //
    // "Late" is not the same question as "is there a record". `readInto`
    // installs an `empty: true` record for a session with nothing on disk so
    // that the next tick does not go back to the file, and the panel polls
    // through `load` on every refresh. So a second after any sweep there is
    // always a record, and testing for its absence would let every writer
    // through on the ordinary order "prune, the panel refreshes, the answer
    // lands". `empty` is cleared by `schedule` the moment a real fact arrives,
    // which makes it the same question `document` and `dropIfOrphan` ask: has
    // anything claimed this id since the sweep.
    //
    // The exception is a session the host resumes: `rememberTurn` clears the
    // mark, because a turn ending is the host saying this conversation just did
    // work, which is newer testimony than the sweep's.
    //
    // The test is `hasFacts`, not `empty`. `empty` is written by exactly one
    // reader — `readInto`'s "nothing on disk" branch — and left undefined by the
    // other two, which install a record for a file this build cannot read at all
    // (`foreign`) or can read the envelope of but not the body. Both of those
    // records hold nothing, and both used to slip past a test for `empty ===
    // true`, so a late write replaced a file another build owns with a document
    // holding only what arrived after the sweep. Asking "does this record hold
    // anything" is the question the gate actually means, and it is the same
    // question `document`, `flush` and `dropIfOrphan` ask.
    //
    // The record test and the fact test are one question asked once. Written as
    // two branches — "return a record that has facts", then "return any record"
    // — the first is unreachable with a different answer, because a record that
    // has facts is also a record. A branch no input can take is a branch no test
    // can hold, so it is not written here.
    if (this.condemned.has(sessionId) && (known === undefined || hasFacts(known) === false)) return undefined
    if (known !== undefined) return known
    let entry
    // An id the store will not turn into a path is an id whose state could never
    // be read back. Keeping it in memory would make the panel show, for this
    // process only, work that vanishes on restart — the exact asymmetry this
    // module exists to remove. So it is refused outright, visibly: one log line.
    if (this.store.pathFor(sessionId) === undefined) {
      this.log('session state: ignoring an id that cannot be stored', sessionId)
      return undefined
    }
    entry = blankRecord()
    this.bySession.set(sessionId, entry)
    return entry
  }

  /**
   * Bring a session's stored state into memory, once.
   *
   * Safe to call on every read and on every write. A record that has already read
   * the disk is left alone, and a read that is already in flight is joined rather
   * than repeated. Neither a second read nor a late one may overwrite what arrived
   * while the first was in flight: live events are always more current than a
   * file, so the read merges into whatever is there now.
   *
   * @param {string} sessionId - the session.
   * @returns {Promise<boolean>} true when something was read and installed.
   */
  async load(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return false
    // The same allowlist `entry()` applies. A session id arrives here from a
    // query parameter; an id that cannot become a file name must not become a
    // memory entry either, or a caller can mint as many as it likes and none of
    // them can ever be written or pruned.
    if (this.store.pathFor(sessionId) === undefined) return false
    const before = this.bySession.get(sessionId)
    // A record that has already read the disk is left alone: live events are
    // newer than the file, and a second read would hand back what the file said
    // before them.
    if (before !== undefined && before.loaded === true) return false
    // One read per id, not one per caller. Every guard above is checked before any
    // await, so two callers that arrive in the same tick both pass them; both
    // would then merge the same file into the same record and shift its counters
    // twice. That doubles every `at` and `sequence`, hands the transcript two
    // copies of the same turn, and makes the second caller believe it read
    // something when the first one did. A panel read -- on a pushed frame, or on
    // the floor behind them -- and a `flush` that loads before it writes are
    // enough to overlap.
    const pending = this.loading.get(sessionId)
    if (pending !== undefined) return pending
    const attempt = this.readInto(sessionId)
    this.loading.set(sessionId, attempt)
    try {
      return await attempt
    } finally {
      // Only the read that registered may unregister: a later read may already
      // have replaced this one in the map.
      if (this.loading.get(sessionId) === attempt) this.loading.delete(sessionId)
    }
  }

  /**
   * The read itself: inspect the file, then merge it into the record.
   *
   * Split from `load` so that the single-flight guard has one place to live and
   * this has one job. Not to be called directly — it does no de-duplication.
   *
   * @param {string} sessionId - the session, already validated.
   * @returns {Promise<boolean>} true when the file had something to install.
   */
  async readInto(sessionId) {
    const before = this.bySession.get(sessionId)
    const found = await this.store.inspect(sessionId)
    // Anything that arrived while the read was in flight is newer than the file.
    // `entry()` may have created a record during the await — and it may already
    // hold facts. Merge into whatever is there now, never replace it.
    const current = this.bySession.get(sessionId) ?? before
    if (found.kind === 'absent') {
      // Nothing is on disk. If memory already has facts, they are the whole
      // truth and the record is a normal one; if not, this is the empty record
      // that must never become a file and must be reclaimable by a sweep.
      if (current === undefined) {
        const record = blankRecord()
        record.empty = true
        record.loaded = true
        this.bySession.set(sessionId, record)
        return false
      }
      // A record that existed before the read is memory-only; it has no facts to
      // lose and marking it `empty` is what lets a sweep reclaim it. Facts that
      // arrived during the read already cleared the flag via `schedule`.
      //
      // The question has to be the one `document` asks. Counting skills, tools and
      // sequence but not the snapshot marked a turn-only record empty; the write
      // that followed then went out from a record the sweeper believed nobody
      // owned, and its landing branch deleted the file it had just written.
      if (hasFacts(current) === false) current.empty = true
      current.loaded = true
      // No re-install here. If the id is no longer in `bySession`, a sweep removed
      // it while this read was in flight, and that decision stands: putting the
      // record back would let the write it guards recreate a file the host has
      // already said is not wanted. `flush` re-reads the map after this await and
      // bails on undefined, which is exactly what should happen.
      return false
    }
    if (found.kind === 'foreign') {
      // A file is there and this build refuses it (another state version, a
      // newer envelope, a torn body, a body naming a different session, or a
      // real read error that is not ENOENT). It may belong to a build the user
      // can go back to, so this record is given no authority over it: it carries
      // no `empty` flag, and that flag is the only thing that licenses `flush`
      // to delete a file. Load, then shut down, and the bytes are untouched.
      //
      // What the record does not get is a veto. Once this process has facts of
      // its own, the next write replaces the file — that is the last-write-wins
      // rule the panel was built on (see `docs/handover/02-decisions.md`, the
      // entry on storing state per session). The alternative was tried and is
      // worse: a record forbidden to write would hold this conversation's skills
      // and tools in memory for as long as a file it cannot read sits under the
      // same name, which is the one thing this module exists to stop.
      //
      // A record that already holds facts is not replaced by this read: those
      // facts are this process's and the file is somebody else's, so the read
      // has nothing to add. Marking it loaded is all that is needed to stop the
      // read from repeating.
      if (current === undefined) {
        const record = blankRecord()
        record.loaded = true
        this.bySession.set(sessionId, record)
        return false
      }
      current.loaded = true
      return false
    }

    const stored = found.value
    const state = readState(stored)
    if (state === undefined) {
      // The envelope is ours but the body is not — a field this version cannot
      // use. Same rule as `foreign`: no authority over the file, so a shutdown
      // leaves it alone, and facts of our own eventually replace it.
      if (current === undefined) {
        const record = blankRecord()
        record.loaded = true
        this.bySession.set(sessionId, record)
        return false
      }
      current.loaded = true
      return false
    }

    // What goes back on disk has to describe the same conversation the file did.
    // The restore below hands `previous` and `turns` to the transcript so live
    // readers see them, but a write no longer asks the transcript — it uses
    // `entry.snapshot`. Leaving that undefined means "load, then shut down"
    // writes an empty turn over a finished one, which is the whole failure this
    // module exists to prevent. So the snapshot is installed here, from the same
    // bytes, and the next `schedule()` replaces it with a newer one.
    // `turns` is worth keeping on its own: a session whose last turn was
    // abandoned has no `previous` — an abandoned turn is deliberately not
    // summarised — but it still reached turn N, and the panel counts turns. A
    // snapshot built only when `previous` exists would drop that count on the
    // next write, so the number would go backwards for no reason the user could
    // see.
    // A v1 or v2 file's `previous.paths` were inferred by the collectors that
    // used to exist -- "this session touched this file" -- and the panel falls
    // back to that list whenever the remembered one is empty, which for an old
    // file is always. `readState` above refuses those paths; handing `previous`
    // over whole would let the same records back in through the other door, and
    // every read would `stat` them to find the few documents among them. Measured
    // on this machine: 74 files carry such a list, 608 entries, 39 of them
    // documents.
    //
    // Dropped rather than re-judged, for the reason given at `readState`: the
    // list cannot say which of its entries were handed over. The other fields of
    // `previous` are counted facts, not path claims, and stay.
    const restorable = isRecord(stored.previous) && PATH_VERSIONS.has(stored.state) === false
      ? { ...stored.previous, paths: [] }
      : stored.previous
    const snapshot = Number.isFinite(stored.turns) || isRecord(stored.previous) || stored.interrupted === true
      ? { turns: stored.turns, previous: restorable, interrupted: stored.interrupted === true ? true : undefined }
      : undefined

    if (current === undefined) {
      this.bySession.set(sessionId, { ...state, snapshot, timer: undefined, writing: undefined, dirty: false, loaded: true })
    } else {
      // The file is what this conversation knew before this process started;
      // memory is what has happened since. Neither replaces the other, and
      // dropping either is data loss: replacing memory forgets the last minute,
      // and skipping the merge forgets every turn before the restart — the
      // record in memory makes `load` answer "already read" from then on, so
      // the history would never be read again.
      //
      // The two `at` counters cannot be compared: each started at zero in its
      // own process. Everything the file knew is shifted below everything that
      // has happened since, keeping each group's own order, so recency still
      // means what it says.
      const shift = state.sequence
      for (const [name, skill] of current.skills) current.skills.set(name, { ...skill, at: skill.at + shift })
      for (const [server, at] of current.servers) current.servers.set(server, at + shift)
      // Only the position moves. `turn` and `at` are facts about the work, not
      // about this process's counter, and shifting them would invent a turn
      // number and a timestamp the transcript never produced.
      for (const [file, entry] of current.paths) current.paths.set(file, { ...entry, seq: entry.seq + shift })
      // A skill both sides know keeps `tool` if either of them saw it. The two
      // routes are not equal evidence: `tool` means the model chose to load the
      // skill, `gesture` means a person typed its name. Letting memory's
      // `gesture` win would downgrade a `tool` the file recorded, and the panel
      // filters gesture-loaded skills by `userInvocable` — so a model-only skill
      // would vanish from the panel because someone had reloaded by hand.
      for (const [name, skill] of state.skills) {
        const mine = current.skills.get(name)
        if (mine === undefined) {
          current.skills.set(name, skill)
          continue
        }
        if (mine.via === 'gesture' && skill.via === 'tool') current.skills.set(name, { ...mine, via: 'tool' })
      }
      for (const tool of state.tools) current.tools.add(tool)
      for (const [server, at] of state.servers) if (current.servers.has(server) === false) current.servers.set(server, at)
      // A file both sides know keeps the newer position, which after the shift
      // above is always memory's: memory is what happened since the file was
      // written. The one thing not to do is add the file's entry under a fresh
      // tick, because that would claim this process saw an edit it did not.
      for (const [file, at] of state.paths) if (current.paths.has(file) === false) current.paths.set(file, at)
      // The cap has to be enforced here as well, not only in `rememberPaths`. A
      // process that records paths before its first `load` — the ordinary "event
      // arrives first, poll comes later" order — would otherwise hold the file's
      // list plus its own, and nothing downstream would bring the sum back down:
      // the document written on shutdown is the merged one, so the next restart
      // starts from a larger file. Three restarts of that shape measured 400,
      // 600, then 800 remembered paths against a cap of 200.
      //
      // Trimming is correct here because the shift above has already put every
      // file entry below every memory entry: ascending order deletes the file's
      // oldest first, which is exactly the order to lose them in.
      this.trimPaths(current)
      // Shortcuts merge by `id`, and their `at` is a wall-clock time on both
      // sides — not a per-process counter like `seq` — so nothing is shifted
      // here. Memory wins for an id both sides hold, because the only thing that
      // can differ about one id is its `seen` flag, and memory is the newer
      // answer to "has the person looked at it".
      // File rows first (they are older), then the ones this process added; an
      // id both sides hold keeps memory's copy at memory's position. Merged by
      // id rather than concatenated so one row cannot appear twice, and kept in
      // insertion order for the same reason the read path is: `at` is a clock,
      // not a sequence.
      const inMemory = new Set(current.shortcuts.map(item => item.id))
      current.shortcuts = [
        ...state.shortcuts.filter(item => inMemory.has(item.id) === false),
        ...current.shortcuts,
      ].slice(-MAX_AGENT_SHORTCUTS)
      current.sequence = shift + current.sequence
      // A snapshot already in memory is left alone here. It came from the
      // transcript, and the transcript is the only thing that may add a stored
      // count to a live one: it does so once, guarded by `hydrated`. Adding here
      // as well counted the same file twice whenever this record outlived its
      // transcript — a release clears this map but not that store, so the second
      // read of one file wrote twice the turns it held. The snapshot is taken
      // again from the transcript below, after `restore` has had its say.
      if (current.snapshot === undefined) current.snapshot = snapshot
      // The summary merges the way `snapshot` does, and for the same reason: the
      // file's copy is the only thing that survives a restart, so dropping it
      // here would have the first write after a restart erase a summary that was
      // already paid for. Memory wins when it has one — it was produced by this
      // process and is therefore newer — and the file's is taken only when
      // memory has nothing, which is the ordinary "events arrived before the
      // panel's first read" order that `flush` exists to handle.
      if (current.summary === undefined) current.summary = state.summary
      // Same rule, same reason: the file's offer is what the conversation knew
      // before this process started, and memory's offer -- if it has one -- was
      // bought since. Memory wins because it describes the turn the reader is
      // actually looking at.
      if (current.offer === undefined) current.offer = state.offer
      // The settled speed merges by `at`, not by "memory wins". Both copies are
      // wall-clock samples of a step that finished, and the only honest question
      // is which one describes the later step: a process that restarted and read
      // the file before any event arrived has the file's copy as the newest fact
      // it owns, and a process that settled a step before its first read has its
      // own. Neither side can be assumed newer by where it lives.
      const mine = current.lastSpeed
      const theirs = state.lastSpeed
      if (mine === null || mine === undefined) current.lastSpeed = theirs ?? null
      else if (theirs !== null && theirs !== undefined && theirs.at > mine.at) current.lastSpeed = theirs
      current.empty = false
      current.loaded = true
    }
    // A finished turn is worth handing to the transcript, and so is a bare turn
    // count after a restart: the count is the only record that the conversation
    // had happened at all, and the panel prints it. Skipped when the record is
    // gone: the sweep said this session is not one the panel describes, and
    // handing its turn to the transcript would install the conversation the
    // sweep just dismissed.
    if ((isRecord(stored.previous) || Number.isFinite(stored.turns)) && typeof this.restore === 'function' && this.bySession.has(sessionId) === true) {
      this.restore(sessionId, { turns: stored.turns, previous: restorable, interrupted: stored.interrupted === true })
    }
    // Now that the transcript has taken the stored count, its answer is the
    // whole conversation — what this process saw plus what the file remembered,
    // added once by whoever is allowed to add it. Asking it here keeps the next
    // write and the panel's count from ever disagreeing.
    const record = this.bySession.get(sessionId)
    const counted = typeof this.snapshotOf === 'function' ? this.snapshotOf(sessionId) : undefined
    if (record !== undefined && counted !== undefined) record.snapshot = counted
    return true
  }

  /**
   * A skill this session loaded, by either route.
   *
   * @param {string} sessionId - the session.
   * @param {string} name - the skill name.
   * @param {'tool' | 'gesture'} via - how it was loaded.
   * @returns {void}
   */
  rememberSkill(sessionId, name, via) {
    if (typeof name !== 'string' || name.length === 0) return
    const entry = this.entry(sessionId)
    if (entry === undefined) return
    const previous = entry.skills.get(name)
    // Delete before set so a reload moves to the end of the insertion order, and
    // keep `tool` once seen: a skill that has been called by name and also
    // gestured at is still a skill this session used as a tool, and letting a
    // later gesture demote it would hide it from a panel that filters gestures.
    entry.skills.delete(name)
    entry.skills.set(name, { via: previous?.via === 'tool' ? 'tool' : via, at: ++entry.sequence })
    this.schedule(sessionId)
  }

  /**
   * An MCP tool this session called.
   *
   * Presence is proved by traffic: a configured server that never connected
   * contributes no calls, and the panel describes what is available. The server
   * name is taken from the tool name the host uses, `mcp__<server>__<tool>`.
   *
   * @param {string} sessionId - the session.
   * @param {string} toolName - the tool name from the call.
   * @returns {void}
   */
  rememberTool(sessionId, toolName) {
    if (typeof toolName !== 'string' || !toolName.startsWith('mcp__')) return
    const entry = this.entry(sessionId)
    if (entry === undefined) return
    entry.tools.add(toolName)
    const cut = toolName.indexOf('__', 'mcp__'.length)
    const server = cut === -1 ? toolName.slice('mcp__'.length) : toolName.slice('mcp__'.length, cut)
    if (server.length > 0) entry.servers.set(server, ++entry.sequence)
    this.schedule(sessionId)
  }

  /**
   * Files a turn edited, folded into the session's running list.
   *
   * Called when a turn ends, because that is the only moment the transcript's
   * own path list is complete. Each file gets a fresh position: re-editing a
   * file already in the list moves it to the front rather than leaving it where
   * it was on first touch, which is what "the work I just did" means to someone
   * reading the card.
   *
   * `turn` is the number of the turn that just ended. It is written down rather
   * than recomputed, because the only other source is the transcript's previous
   * snapshot — which the panel can still see for the newest turn but not for any
   * turn after the next one ends. Without it, a restart turned every file into
   * "earlier" and the card quietly forgot which work was the latest.
   *
   * @param {string} sessionId - the session.
   * @param {Array<string | { path: string, description?: string }>} paths - the files the finished turn delivered.
   * @param {number | undefined} [turn] - the turn that delivered them, when known.
   * @returns {void}
   */
  rememberPaths(sessionId, paths, turn) {
    if (!Array.isArray(paths) || paths.length === 0) return
    const entry = this.entry(sessionId)
    if (entry === undefined) return
    const stamp = Number.isFinite(turn) ? turn : undefined
    // Through the injected clock, like every other timestamp this module writes.
    // Reading `Date.now()` directly let one document carry two contradictory
    // times — the paths' `at` in real wall-clock time while `updated` followed the
    // clock the tests (and any future caller) supply.
    const at = this.now()
    let touched = false
    for (const raw of paths) {
      // Two shapes, like the reader in `api.js`: an object carrying a
      // description, and a bare string from a caller that has only paths. A bare
      // string means exactly what an object with no description means.
      const file = typeof raw === 'string' ? raw : raw?.path
      if (typeof file !== 'string' || file.length === 0) continue
      const said = typeof raw === 'object' && raw !== null && typeof raw.description === 'string' ? raw.description : ''
      // A re-record that carries no description is not evidence the previous one
      // was wrong: `turn/end` re-records the whole turn, and the second visit to
      // a file usually comes from a call that says nothing about it. Writing
      // `''` here would erase what the model wrote on the first visit — which is
      // the only reason the card has a second line at all. A non-empty
      // description does replace the old one: the newest thing said about a file
      // is the true answer.
      //
      // No delete-before-set here, unlike `rememberSkill`: order in this list
      // comes from `seq` (`pathsSeen` sorts by it), not from the Map's insertion
      // order, so dropping the old entry would change nothing. A mutation that
      // removed it changed no assertion, which is how this was noticed.
      const previous = entry.paths.get(file)
      const kept = said.length === 0 && previous !== undefined ? previous.description : said
      entry.paths.set(file, { seq: ++entry.sequence, turn: stamp, at, description: kept })
      touched = true
    }
    if (touched === true) {
      this.trimPaths(entry)
      this.schedule(sessionId)
    }
  }

  /**
   * Keep the path list down to the size the card can use.
   *
   * The transcript caps its own per-turn list at 40 and the client draws five;
   * this list had no cap at all, so it grew for the life of the session. That is
   * not a display problem — it is one `fs.stat` per entry on every panel read,
   * and a JSON object in the state file that never stops growing. Dropping the
   * oldest edits costs nothing visible: the card shows the newest five, and
   * "all" is a scroll through a session's work rather than an archive of it.
   *
   * @param {object} entry - the record to trim in place.
   * @returns {void}
   */
  trimPaths(entry) {
    if (entry.paths.size <= MAX_PATHS) return
    const ordered = [...entry.paths.entries()].sort((a, b) => a[1].seq - b[1].seq)
    const excess = entry.paths.size - MAX_PATHS
    for (let index = 0; index < excess; index += 1) {
      const oldest = ordered[index]
      if (oldest !== undefined) entry.paths.delete(oldest[0])
    }
  }

  /**
   * The files this session edited, newest first.
   *
   * The order is the record's own positions, descending — the panel sorts by
   * mtime when it can and falls back to this, so the two agree.
   *
   * Each entry carries the turn that last wrote the file and when that happened,
   * because the panel cannot reconstruct either: `turn` is what puts a file in
   * "this turn" after a restart, and `at` is when the file was produced rather
   * than when it was last written to disk, which is what `mtimeMs` reports.
   *
   * @param {string} sessionId - the session.
   * @returns {Array<{ path: string, turn: number | undefined, at: number | undefined, description: string }>} the files, or an empty list.
   */
  pathsSeen(sessionId) {
    const entry = this.bySession.get(sessionId)
    if (entry === undefined || entry.paths.size === 0) return []
    return [...entry.paths.entries()]
      .sort((a, b) => b[1].seq - a[1].seq)
      .map(([file, at]) => ({ path: file, turn: at.turn, at: at.at, description: at.description }))
  }

  /**
   * The model's shortcut suggestions for this conversation, newest first.
   *
   * Newest first because that is the order the strip draws and the order "which
   * one did I just see appear" reads in. The stored order is oldest first, which
   * is the order to evict in — the two are reversed here rather than stored
   * twice, so there is one answer to "which end is old".
   *
   * @param {string} sessionId - the session.
   * @returns {Array<object>} a copy of each row, or an empty list.
   */
  shortcutsSeen(sessionId) {
    const entry = this.bySession.get(sessionId)
    if (entry === undefined || entry.shortcuts.length === 0) return []
    // Newest first by position: the stored order is oldest first, so reversing
    // it is the whole answer. Sorting by `at` would hand the strip's order to
    // the system clock.
    return [...entry.shortcuts].reverse().map(item => ({ ...item }))
  }

  /**
   * Record one shortcut the model suggested.
   *
   * Not `store.add`: these rows never reach the person's own list until they
   * promote one. The validation here is deliberately the same shape as the
   * store's, but the two checks answer different questions — the store asks "may
   * this enter the person's card", this one asks "may this be drawn in the
   * strip" — and a row that fails this one must never reach the store, or the
   * refusal would name a shortcut the person never saw.
   *
   * A repeated suggestion refreshes the row it already has instead of adding a
   * sixth: the model re-proposing the same command is agreement, not volume.
   *
   * @param {string} sessionId - the session.
   * @param {{ kind: string, name: string, value: string, icon?: string }} draft - what the model asked to keep.
   * @returns {{ ok: true, duplicate: boolean, item: object } | { ok: false, reason: string }} the row, or why it was refused.
   */
  rememberShortcut(sessionId, draft) {
    const entry = this.entry(sessionId)
    if (entry === undefined) return { ok: false, reason: 'this conversation is no longer described by the panel' }
    const kind = draft?.kind
    if (KINDS.includes(kind) === false) return { ok: false, reason: `kind must be one of ${KINDS.join(', ')}` }
    const name = typeof draft?.name === 'string' ? draft.name.trim() : ''
    if (name.length === 0) return { ok: false, reason: 'name is required' }
    if (name.length > MAX_NAME) return { ok: false, reason: `name must be at most ${MAX_NAME} characters` }
    const value = typeof draft?.value === 'string' ? draft.value.trim() : ''
    if (value.length === 0) return { ok: false, reason: 'value is required' }
    if (value.length > MAX_VALUE) return { ok: false, reason: `value must be at most ${MAX_VALUE} characters` }
    const icon = typeof draft?.icon === 'string' && QUICK_ICONS.includes(draft.icon) ? draft.icon : undefined
    if (Array.isArray(entry.shortcuts) === false) entry.shortcuts = []
    const seen = entry.shortcuts.find(item => item.kind === kind && item.name === name && item.value === value)
    if (seen !== undefined) {
      // Re-suggested, so it becomes the newest row -- by position, because the
      // strip's order is arrival order. Left in place it would be evicted before
      // rows it is now newer than, and the person would lose a suggestion the
      // model had just made again.
      entry.shortcuts.splice(entry.shortcuts.indexOf(seen), 1)
      seen.at = this.now()
      seen.seen = false
      entry.shortcuts.push(seen)
      this.schedule(sessionId)
      return { ok: true, duplicate: true, item: { ...seen } }
    }
    const item = {
      id: shortcutId(),
      kind,
      name,
      value,
      ...(icon === undefined ? {} : { icon }),
      at: this.now(),
      seen: false,
    }
    entry.shortcuts.push(item)
    // Trim after the push, so the row that just arrived is never the one dropped.
    if (entry.shortcuts.length > MAX_AGENT_SHORTCUTS) {
      entry.shortcuts.splice(0, entry.shortcuts.length - MAX_AGENT_SHORTCUTS)
    }
    this.schedule(sessionId)
    return { ok: true, duplicate: false, item: { ...item } }
  }

  /**
   * Mark one suggestion as looked at.
   *
   * Idempotent, and silent when the id is gone: the strip can be redrawn between
   * the pointer arriving and the request landing, and a `seen` for a row the
   * model already replaced is not an error the person needs to read.
   *
   * @param {string} sessionId - the session.
   * @param {string} id - the row.
   * @returns {boolean} true when a row changed.
   */
  markShortcutSeen(sessionId, id) {
    const entry = this.bySession.get(sessionId)
    if (entry === undefined || typeof id !== 'string') return false
    const item = entry.shortcuts.find(row => row.id === id)
    if (item === undefined || item.seen === true) return false
    item.seen = true
    this.schedule(sessionId)
    return true
  }

  /**
   * Drop one suggestion without promoting it.
   *
   * @param {string} sessionId - the session.
   * @param {string} id - the row.
   * @returns {boolean} true when a row was removed.
   */
  dropShortcut(sessionId, id) {
    return this.takeShortcut(sessionId, id) !== undefined
  }

  /**
   * Take one suggestion out of the strip, with its content.
   *
   * The caller promotes it (writes the person's own list) *before* calling this,
   * because the other order loses the row if the write fails. The removal is the
   * second half of a promotion, and it is also the whole of a dismissal.
   *
   * @param {string} sessionId - the session.
   * @param {string} id - the row.
   * @returns {object | undefined} the row, or undefined when it was not there.
   */
  takeShortcut(sessionId, id) {
    const entry = this.bySession.get(sessionId)
    if (entry === undefined || typeof id !== 'string') return undefined
    const index = entry.shortcuts.findIndex(row => row.id === id)
    if (index < 0) return undefined
    const [item] = entry.shortcuts.splice(index, 1)
    this.schedule(sessionId)
    return { ...item }
  }

  /**
   * The host says this conversation is alive.
   *
   * The only thing this does is lift a sweep's verdict, and it exists as its own
   * method because that lift belongs to a moment, not to a writer. `condemned`
   * is permanent for the life of the process, and the host genuinely changes its
   * mind: an archived conversation can be opened again and run a new turn. That
   * turn is newer testimony than the sweep, so the verdict has to go — otherwise
   * the session writes nothing for as long as this process lives, and the panel
   * shows an empty turn for every one of them.
   *
   * It has to happen at `turn/start` rather than at `turn/end`. Skills and MCP
   * servers are recorded in the middle of a turn, and a resumed session's first
   * turn would have had every one of those writes refused by the gate before the
   * end of the turn ever arrived — the facts would be gone by the time the
   * verdict lifted, and only an empty document would be left to write.
   *
   * Lifting on a turn boundary does not reopen the hole the gate closes: a late
   * callback — a summary that took twenty seconds, a git sweep that reported
   * after the session was archived — has no turn of its own, and a turn that
   * starts after the sweep is the host saying the conversation is running again.
   *
   * @param {string} sessionId - the session.
   * @returns {void}
   */
  noteLive(sessionId) {
    this.condemned.delete(sessionId)
  }

  /**
   * A turn finished, so the snapshot is worth writing down.
   *
   * The other accumulators record a fact when it arrives. This one records
   * nothing: it exists because the panel describes the turn that *ended*, and
   * until that turn ends there is no snapshot to save. Writing only when a fact
   * arrived would leave the file a turn behind — a refreshed panel would show
   * the skills and MCP servers of the current turn beside the summary of the
   * previous one.
   *
   * Mid-turn events deliberately do not write. The panel is not a log, and
   * rewriting the document once per tool call would be a write per poll for a
   * document whose interesting half had not changed.
   *
   * @param {string} sessionId - the session.
   * @returns {void}
   */
  rememberTurn(sessionId) {
    this.noteLive(sessionId)
    const entry = this.entry(sessionId)
    if (entry === undefined) return
    this.schedule(sessionId)
  }

  /**
   * The last summary this session was given, for the panel to skip a paid call.
   *
   * Returned whole rather than filtered to the caller's key: the caller is the
   * only thing that knows what it is about to ask for, and a filter here would
   * put the matching rule in two places. `matchesStored` in `summarise.js` does
   * the comparing, so there is one answer to "does this stored text describe the
   * turn I am drawing".
   *
   * @param {string} sessionId - the session.
   * @returns {{ key: string, text: string, at: number, model: string | undefined, routeKey: string | undefined } | undefined} the summary, or undefined when none was stored.
   */
  summarySeen(sessionId) {
    const entry = this.bySession.get(sessionId)
    return entry === undefined ? undefined : entry.summary
  }

  /**
   * The next-step sentence remembered for a session, if any.
   *
   * @param {string} sessionId - the session.
   * @returns {{ text: string, at: number, turn: number } | undefined} the offer, or undefined when none was stored.
   */
  offerSeen(sessionId) {
    const entry = this.bySession.get(sessionId)
    return entry === undefined ? undefined : entry.offer
  }

  /**
   * Remember the one sentence the composer can offer next.
   *
   * Replaces rather than accumulates, for the reason `readOffer` gives: there is
   * exactly one ghost, so there is exactly one thing to remember.
   *
   * A write that lands after the host has disposed the session is dropped rather
   * than resurrecting the file -- the same trap `rememberSummary` documents. The
   * model call it follows can take twenty seconds, which is long enough for the
   * session to end and a sweep to delete the document underneath it.
   *
   * @param {string} sessionId - the session.
   * @param {{ text: string, at: number, turn: number }} offer - what to store.
   * @returns {void}
   */
  rememberOffer(sessionId, offer) {
    const clean = readOffer(offer)
    if (clean === undefined) return
    // `entry()`, not `bySession.get`: the sentence arrives *after* the model
    // call that produced it, and the session's record may not exist in this
    // process yet -- a restart that opens a conversation and asks for a
    // suggestion before any event has been recorded is the ordinary case, not
    // an edge one. `entry()` also refuses a condemned id, which is the question
    // every writer has to ask; asking it twice here would be a second copy of a
    // rule that already has one home.
    const entry = this.entry(sessionId)
    if (entry === undefined) return
    entry.offer = clean
    this.schedule(sessionId)
  }

  /**
   * Record the summary a turn was given.
   *
   * Replaces rather than accumulates: the panel describes the newest turn and a
   * stored list would grow with the conversation to answer a question about one
   * entry.
   *
   * Deliberately *not* gated on the key changing. The same turn can be
   * summarised twice with the same key — a cache eviction, a route switch back to
   * the model that produced it — and the second answer is the one the user is
   * looking at. Keeping the first would mean a repaint showed text that no longer
   * exists in memory.
   *
   * @param {string} sessionId - the session.
   * @param {{ key: string, text: string, at: number, model?: string, routeKey?: string }} summary - what to store.
   * @returns {void}
   */
  rememberSummary(sessionId, summary) {
    if (isRecord(summary) === false) return
    if (typeof summary.key !== 'string' || summary.key.length === 0) return
    if (typeof summary.text !== 'string' || summary.text.length === 0) return
    if (typeof summary.at !== 'number' || Number.isFinite(summary.at) === false) return
    // A summary is the slowest fact this module ever receives: `warm` is not
    // awaited and the model call may take twenty seconds, so it can arrive after
    // the host has already said the session is over and a sweep has deleted the
    // file. Reaching `entry()` in that state would build a fresh record, the
    // write would land, and the file would come back as a document whose only
    // content is a summary of a conversation nobody can open.
    //
    // Both halves are needed, and neither alone is the question. `condemned` is
    // permanent for the process, so refusing on it alone would also refuse a
    // session the host later resumed — the next event would rebuild that record
    // and write its facts while this one path stayed silent, which is an
    // inconsistency nobody watching the panel could explain. "No record in
    // memory" alone is too wide the other way: `release` drops the record for
    // every agent the host disposes, and a summary that arrives afterwards is
    // writing about a session whose file is still there and still wanted.
    //
    // Together they name exactly the state after a sweep: the decision was made
    // *and* nothing has claimed the id since. `flush`'s own comment treats a
    // record appearing after a sweep as "the session came back", and it is
    // right to — a live event is evidence. A summary is not evidence of
    // anything, so it may not be the thing that brings the file back.
    //
    // `entry` refuses a condemned id, which is where the question belongs: every
    // writer asks it, not just this one. Keeping a second copy of the rule here
    // would be a branch whose only job is to agree with the other one.
    const entry = this.entry(sessionId)
    if (entry === undefined) return
    entry.summary = normaliseSummary(summary)
    this.schedule(sessionId)
  }

  /**
   * Remember the settled speed of the step that just finished.
   *
   * Written for the badge and nothing else: the live reading is a fact about the
   * last two seconds and is never persisted, but "how fast was that reply" is a
   * fact about a reply that is over, and it is the one the reader looks for
   * exactly when the host has nothing left to stream. Nothing else in the panel
   * consumes it, so this write deliberately does not bump the panel revision —
   * it rides the existing one-second coalescing write instead.
   *
   * @param {string} sessionId - the session.
   * @param {{ tokens: number, ms: number, at: number } | null} sample - what the meter settled.
   * @returns {void}
   */
  rememberSpeed(sessionId, sample) {
    const clean = normalizeSpeedSample(sample)
    if (clean === null) return
    const entry = this.entry(sessionId)
    if (entry === undefined) return
    // An identical sample is not a change: a settle that produced the same
    // numbers twice in a row would otherwise keep a session dirty forever.
    const current = entry.lastSpeed
    if (current !== null && current !== undefined && current.tokens === clean.tokens && current.ms === clean.ms && current.at === clean.at) return
    // The newest reading wins, wherever it lives — the same rule `readInto`
    // applies when memory and disk disagree. A settle whose timestamp is older
    // than what is already remembered describes an earlier step, and writing it
    // would put a stale speed beside the conversation the reader is looking at.
    if (current !== null && current !== undefined && current.at > clean.at) return
    entry.lastSpeed = clean
    this.schedule(sessionId)
  }

  /**
   * The settled speed remembered for a session, if any.
   *
   * Synchronous and side-effect free: the speed route answers inside one call
   * and cannot await a disk read, so this answers from memory only. Starting the
   * one-shot `load` is the caller's job — it needs the promise, because the
   * route has already answered by the time the file has been read and the
   * reading has to be installed afterwards.
   *
   * @param {string} sessionId - the session.
   * @returns {{ tokens: number, ms: number, at: number } | null} the sample, or null when none is in memory.
   */
  readSpeed(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return null
    const entry = this.bySession.get(sessionId)
    if (entry === undefined) return null
    const stored = entry.lastSpeed
    return stored === null || stored === undefined ? null : { tokens: stored.tokens, ms: stored.ms, at: stored.at }
  }

  /**
   * The skills a session loaded, as `describeSkills` wants them.
   *
   * @param {string} sessionId - the session.
   * @returns {Map<string, 'tool' | 'gesture'> | undefined} name to route, or undefined when nothing is known.
   */
  skillsUsed(sessionId) {
    const entry = this.bySession.get(sessionId)
    if (entry === undefined) return undefined
    const used = new Map()
    for (const [name, skill] of entry.skills) used.set(name, skill.via)
    return used
  }

  /**
   * The MCP tool names a session called.
   *
   * @param {string} sessionId - the session.
   * @returns {Set<string>} the tool names, possibly empty.
   */
  toolsSeen(sessionId) {
    const entry = this.bySession.get(sessionId)
    return entry === undefined ? new Set() : new Set(entry.tools)
  }

  /**
   * The recency clock, as one map over both lists.
   *
   * Built on read rather than maintained, so the map cannot drift from the
   * entries it describes: there is one number per entry and it is the entry's
   * own `at`.
   *
   * @param {string} sessionId - the session.
   * @returns {Map<string, number>} key to position, newest last.
   */
  recency(sessionId) {
    const entry = this.bySession.get(sessionId)
    if (entry === undefined) return new Map()
    const clock = new Map()
    for (const [name, skill] of entry.skills) clock.set(`skill:${name}`, skill.at)
    for (const [server, at] of entry.servers) clock.set(`mcp:${server}`, at)
    return clock
  }

  /**
   * The document to write for a session.
   *
   * @param {string} sessionId - the session.
   * @returns {object | undefined} the document, or undefined when there is nothing worth writing.
   */
  document(sessionId) {
    const entry = this.bySession.get(sessionId)
    if (entry === undefined) return undefined
    // Captured when the session became dirty, not asked again here. A write can
    // be in flight while the next fact arrives; asking the transcript now would
    // let a transcript dropped in the meantime turn a finished turn into "no
    // turn yet" and overwrite a good snapshot. See `schedule`.
    const snapshot = entry.snapshot
    // A session that has loaded nothing, called no MCP tool and finished no turn
    // has nothing to say. Writing an empty document would create a file for every
    // conversation that was ever opened, which the pruner would then have to
    // carry — so absence is recorded as absence.
    //
    // `hasFacts` rather than a second copy of the test: the same question is asked
    // by `load` when it decides whether a record may be marked `empty`, and two
    // copies of it drifted apart once already.
    if (hasFacts(entry) === false) return undefined
    const skills = {}
    for (const [name, skill] of entry.skills) skills[name] = { via: skill.via, at: skill.at }
    const servers = {}
    for (const [server, at] of entry.servers) servers[server] = at
    const paths = {}
    for (const [file, remembered] of entry.paths) paths[file] = { seq: remembered.seq, turn: remembered.turn, at: remembered.at, description: remembered.description }
    return {
      state: STATE_VERSION,
      turns: snapshot?.turns,
      previous: snapshot?.previous,
      interrupted: snapshot?.interrupted === true ? true : undefined,
      skills,
      tools: [...entry.tools],
      servers,
      paths,
      // Absent when empty, so a conversation that never suggested anything does
      // not carry the field in every write. `readState` cannot tell absent from
      // empty and does not need to: both read as "no suggestions yet".
      ...(entry.shortcuts.length === 0 ? {} : { shortcuts: entry.shortcuts }),
      // Handed over as it stands, because `entry.summary` cannot be anything but
      // normalised: it is written in exactly two places and both of them are the
      // reader — `rememberSummary` and the `readInto` merge, which takes the
      // value `readSummary` already rebuilt. Running the same five-field
      // projection again here was defensive code with no input that could reach
      // it, and a second copy of a shape is how the two copies drift. The
      // invariant is worth stating instead of re-checking: nothing else assigns
      // this field.
      summary: entry.summary,
      offer: entry.offer,
      lastSpeed: entry.lastSpeed ?? null,
      sequence: entry.sequence,
    }
  }

  /**
   * Mark a session dirty and schedule one write.
   *
   * @param {string} sessionId - the session.
   * @returns {void}
   */
  schedule(sessionId) {
    const entry = this.bySession.get(sessionId)
    if (entry === undefined) return
    // Read the transcript here, while the fact that made this session dirty is
    // still true of it. `document()` must not ask again: it may run a second
    // time after this one, long after the caller dropped the transcript.
    const snapshot = typeof this.snapshotOf === 'function' ? this.snapshotOf(sessionId) : undefined
    if (snapshot !== undefined) entry.snapshot = snapshot
    // It has facts now, so it is no longer one of the records that can never be
    // written and therefore never be pruned.
    entry.empty = false
    entry.dirty = true
    if (this.delayMs <= 0) {
      this.flush(sessionId)
      return
    }
    if (entry.timer !== undefined || entry.writing !== undefined) return
    entry.timer = setTimeout(() => {
      entry.timer = undefined
      this.flush(sessionId)
    }, this.delayMs)
    // A pending write is not a reason to keep the host alive.
    if (typeof entry.timer?.unref === 'function') entry.timer.unref()
  }

  /**
   * Write a session's document now.
   *
   * Concurrent calls share one write rather than queueing two: the second would
   * write the same document and could finish first, leaving the older of two
   * identical writes in place and the newer one discarded by rename order.
   *
   * @param {string} sessionId - the session.
   * @returns {Promise<void>} resolves when the write settled, never rejects.
   */
  async flush(sessionId) {
    let entry = this.bySession.get(sessionId)
    if (entry === undefined) return
    // A record that has never read the disk must read it before it writes. The
    // events that made it dirty can arrive before the panel's first poll — the
    // host replays a turn before anything asks for the panel — and a record made
    // by the first event knows nothing about the turns and skills already on
    // disk under this id. Writing that record as-is replaces somebody's history
    // with the last few seconds of it, and because the record then counts as
    // read, nothing ever goes back for the rest.
    //
    // The merge happens in `load`, which keeps what is in memory and adds what
    // was on disk; it is a no-op for a record that has already read.
    //
    // This runs before the timer is cleared and before `writing` is claimed,
    // then both are re-read: the await can hand the id to a different record
    // (a sweep, a `release`, a newer event), and a claim taken on the old one
    // would guard the wrong object — two flushes would then both write.
    if (entry.loaded !== true) {
      await this.load(sessionId)
      entry = this.bySession.get(sessionId)
      if (entry === undefined) return
    }
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer)
      entry.timer = undefined
    }
    if (entry.writing !== undefined) return entry.writing
    entry.dirty = false
    const document = this.document(sessionId)
    if (document === undefined) {
      // An `empty` record is the panel's own note that it looked and found
      // nothing. A file under this id is then either the leftover of a write by
      // a record the sweep already deleted, or something this process never
      // wrote at all. Deleting the first keeps the file from outliving the
      // session by a whole prune interval — a window in which `load` reads it
      // back and describes a conversation that is gone. Deleting the second
      // destroys another process's work: `empty` was recorded before that
      // process wrote, and says nothing about the file as it stands now. So ask
      // the file instead of the flag.
      if (entry.empty === true) await this.dropIfOrphan(sessionId)
      return
    }
    // A record that holds facts can still be a record about a file that is gone.
    // The order is ordinary, not exotic: a sweep condemns the id, another
    // process writes facts under the same name, this process's poll merges them
    // in — which is required, they are real facts — and then that process's own
    // cleanup removes the file. The gate above lets this write through, because
    // the record does hold facts. Without the check below, the write recreates a
    // file both sweeps had agreed to remove.
    //
    // Asked only for a condemned id: for any other, the write is the point and
    // an extra `stat` on every flush would be a per-write cost for no answer.
    // `condemned` is the only thing that can say "somebody decided against this
    // file" after the fact, and it is exactly what the sweep left behind.
    if (this.condemned.has(sessionId)) {
      const still = await this.store.inspect(sessionId)
      // Only `absent` stops the write. A file that is still there, or one this
      // build cannot read, is not ours to decide about: the first means the
      // sweep's unlink has not landed yet and the write is about to be the
      // survivor, the second belongs to another build and the last-write-wins
      // rule still applies to it.
      if (still.kind === 'absent') return
    }
    entry.writing = this.store
      // One `updated` format across both writers. `SessionStore.write` stamps an
      // ISO string of its own when the caller does not; this side's clock is
      // milliseconds because that is what a clock is, and handing the number
      // through meant a file's `updated` was a string or a number depending on
      // which layer wrote it last. Anything reading the field would have to
      // handle both, and nothing did.
      .write(sessionId, { ...document, updated: new Date(this.now()).toISOString() })
      .then(undefined, (error) => this.log('session state: could not write', sessionId, error?.message ?? error))
      .then(async () => {
        entry.writing = undefined
        // Three things can be true of this id now, and they are not the same
        // thing. Treating them as one is what turned a fix into a deletion.
        const current = this.bySession.get(sessionId)
        if (current === undefined) {
          // Nothing owns the id any more. A sweep deleted it while this write
          // was in flight, so the file this write just created is one the sweep
          // decided against: it goes with the decision, and the deferred
          // "something changed" pass is not run for an entry nobody has.
          await this.store.forget(sessionId)
          return
        }
        if (current !== entry) {
          // A *newer* record took the same id over while this write was in
          // flight — the session came back after the sweep, or `release` dropped
          // the record and the next event rebuilt it. Deleting the file here
          // would destroy what it just saved, which is the opposite of cleaning
          // up after a deleted session.
          //
          // But this write did land, and it carried the older record's facts. So
          // the file now describes the conversation as it was before it came
          // back. Hand the write to whoever owns the id now: one more pass puts
          // what the panel is actually showing on disk.
          current.dirty = true
          return this.flush(sessionId)
        }
        // Something changed while the file was being replaced. Writing it now
        // rather than waiting for the next event is what makes "the last write
        // wins" describe the last change instead of the last-but-one.
        if (entry.dirty === true) return this.flush(sessionId)
      })
    return entry.writing
  }

  /**
   * Delete a file under an id this process has decided it owns nothing of.
   *
   * `empty` is a statement about the past: this process looked at the disk and
   * found nothing. It is not a statement about the file as it stands now, and
   * the two come apart as soon as a second host process is running — which it
   * can be, since the `sequence` shift in `load` exists precisely so two
   * processes' counters can be compared. One process records "nothing stored",
   * the other writes a document, and only then does the first shut down. The
   * flag still says empty; the file says otherwise.
   *
   * So the delete asks the file, not the flag. It goes only when the file is
   * gone already or is recognisably a document with nothing in it — the two
   * cases where removing it destroys nothing.
   *
   * @param {string} sessionId - the session.
   * @returns {Promise<void>} resolves when the question settled.
   */
  async dropIfOrphan(sessionId) {
    // A sweep already answered this question about the session, and its answer
    // was no. The file cannot override it: whatever is on disk now was put there
    // by a write that was already in flight when the sweep ran, and letting the
    // file speak for itself would reverse a decision the host made.
    if (this.condemned.has(sessionId)) {
      await this.store.forget(sessionId)
      return
    }
    const found = await this.store.inspect(sessionId)
    if (found.kind === 'absent') {
      // Nothing is there; the unlink is a no-op that also clears any directory
      // entry left behind by a partial write.
      await this.store.forget(sessionId)
      return
    }
    // A file this build will not read is not an orphan. It may belong to a build
    // the user can go back to, and nothing here can tell whether it holds facts.
    if (found.kind !== 'present') return
    const stored = readState(found.value)
    if (stored === undefined) return
    // A document with no skills, no tools, no finished turn and no turn count
    // says exactly what the `empty` record said, only about the file. That is
    // the leftover worth removing.
    //
    // The turn and its count are read from the document itself rather than from
    // `readState`: that function answers "what may this build use", and both are
    // kept at the top level, outside the shape it returns. Reading
    // `stored.previous` would be undefined for every file and make this function
    // delete documents it should keep.
    //
    // The decision itself is `keepsDocument` — the same one memory uses. Asking
    // it in two places is how the file this module exists to protect ended up
    // being deleted as an orphan.
    const keep = keepsDocument({
      skills: stored.skills,
      tools: stored.tools,
      paths: stored.paths,
      // The third reader of the same question. A v4 document whose only content
      // is a suggestion is a document worth keeping -- `keepsDocument` says so and
      // `document()` writes it -- so leaving this out would have this sweep delete
      // the file the strip was written to survive a restart in.
      shortcuts: stored.shortcuts,
      summary: stored.summary,
      // The fourth reader of the same question, and the one that was missing:
      // a document whose only content is a settled speed is a document worth
      // keeping, and this sweep would otherwise delete the file the badge reads
      // after a restart. The three readers have to agree even in the case that
      // never happens, or the one time it does the file is judged an orphan.
      lastSpeed: stored.lastSpeed,
      previous: found.value.previous,
      turns: found.value.turns,
    })
    if (keep === true) return
    await this.store.forget(sessionId)
  }

  /**
   * Write a session down and drop it from memory.
   *
   * Dropping is not forgetting: the file stays. Disposal is not deletion — the
   * host disposes every agent when it shuts down, so a `forget` here would empty
   * the panel on every restart, which is the bug this module was written to fix.
   *
   * @param {string} sessionId - the session.
   * @returns {Promise<void>} resolves when the write settled.
   */
  async release(sessionId) {
    await this.flush(sessionId)
    this.bySession.delete(sessionId)
  }

  /**
   * Remove a session's file and its memory.
   *
   * @param {string} sessionId - the session.
   * @returns {Promise<void>} resolves when the file is gone.
   */
  async forget(sessionId) {
    const entry = this.bySession.get(sessionId)
    if (entry !== undefined) {
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      this.bySession.delete(sessionId)
    }
    await this.store.forget(sessionId)
  }

  /**
   * Remove the files whose sessions the host says are gone.
   *
   * Only files are removed here; memory follows the agent's own lifetime. A
   * session removed while this process is still holding its transcript is left
   * to `release` — the panel is describing a conversation that exists.
   *
   * @param {object} sources - what the host can say about its sessions.
   * @param {() => string[] | undefined} [sources.archived] - session ids hidden from every surface.
   * @param {(sessionId: string) => Promise<boolean>} [sources.known] - whether a session still exists.
   * @returns {Promise<number>} how many files were removed.
   */
  async prune(sources = {}) {
    // Records that never had a fact are dropped on every sweep, before the store
    // is asked anything. They are the one kind of entry with no file behind it:
    // a panel poll for a well-formed id that was never a session installs one so
    // the next tick does not re-read the disk, and nothing else would ever
    // remove it. Leaving them to the "removed > 0" branch below would let them
    // outlive their own file forever.
    for (const [sessionId, entry] of [...this.bySession.entries()]) {
      if (entry.empty === true) this.bySession.delete(sessionId)
    }

    // Deletions are reported one at a time rather than as a list read
    // afterwards. The store awaits the host between ids; a write landing in that
    // gap would find the entry still in memory, take it for "still wanted" and
    // leave its file behind — an orphan this sweep had already decided against.
    const swept = {
      ...sources,
      onRemoved: (sessionId, reason) => {
        // Only one of the two ways a file goes away says anything about the
        // session. `gone` is the host's judgement that this conversation is
        // over: the record goes with it, and the id is marked condemned so a
        // write still in flight cannot put the file back. `cap` is about the
        // directory having grown, not about any conversation — the session may
        // be running right now, and clearing its memory would throw away facts
        // it is still producing and make the next write spell a fragment of the
        // truth. So the file goes and the record stays.
        if (reason === 'cap') return
        this.bySession.delete(sessionId)
        this.condemned.add(sessionId)
      },
    }
    const removed = await this.store.pruneIfDue(swept)
    // No sweep ran: the interval had not elapsed. `considered` is the store's
    // own way of saying so, because a skipped call judges nothing — and asking
    // the host now would turn every panel poll into a round-trip, which is the
    // throttle this whole path exists to avoid.
    if (this.store.considered === undefined) return 0

    // The store works from the directory listing, so it cannot see an entry
    // whose write is still in flight — there is no file to find yet. Such an
    // entry would recreate its file as soon as the write lands, reversing the
    // sweep's decision. So the host is asked about these directly: a session the
    // host says is archived or gone is not one the panel should still be
    // describing, written or not.
    //
    // Only entries this sweep has no opinion about are asked about. Everything
    // the store judged was already settled through `onRemoved`, and asking again
    // would double the host round-trips per sweep for the same answer.
    const judged = new Set(this.store.considered ?? [])
    const archived = new Set(typeof sources.archived === 'function' ? sources.archived() ?? [] : [])
    const known = typeof sources.known === 'function' ? sources.known : undefined
    for (const sessionId of [...this.bySession.keys()]) {
      if (judged.has(sessionId)) continue
      if (archived.has(sessionId)) {
        this.bySession.delete(sessionId)
        this.condemned.add(sessionId)
        continue
      }
      if (known === undefined) continue
      let alive
      try {
        alive = await known(sessionId)
      } catch (error) {
        // Same contract the store honours: a host that cannot answer is not a
        // host that said no. Stop asking and keep what is left.
        this.log('session state: keeping the rest, the host could not answer', error?.message ?? error)
        return removed
      }
      if (alive === false) {
        this.bySession.delete(sessionId)
        this.condemned.add(sessionId)
      }
    }

    return removed
  }
}

export { SessionState, STATE_VERSION, MAX_AGENT_SHORTCUTS, WRITE_DELAY_MS, readState, normalizeSpeedSample }
