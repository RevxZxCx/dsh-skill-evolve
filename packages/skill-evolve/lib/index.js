/**
 * dsh-skill-evolve — the alarm clock and the ledger.
 *
 * The plugin adds two things to a session and nothing else:
 *
 * 1. **An alarm clock.** It watches the tool-call stream (names only, never
 *    arguments) and, when a procedure repeats, tells the model once that the
 *    procedure might be worth writing down.
 * 2. **A ledger.** It checks whether a proposed skill's evidence is real,
 *    and it tracks whether the resulting skill later helped or hurt.
 *
 * What it deliberately does **not** do:
 *
 * - It does not run a second LLM to "distil" the conversation. The model is
 *   already in the conversation and holding the context; a second pass pays
 *   the whole transcript again to produce something worse. Every surveyed
 *   implementation that took that route either abandoned it or had to solve
 *   cache-invalidation problems the inline model does not have.
 * - It does not write a skill without a person seeing it, unless `mode` is
 *   explicitly set to `auto`.
 * - It never modifies a skill it did not write. `OWNER_MARKER` in the
 *   frontmatter is the fence.
 *
 * @module dsh-skill-evolve
 */

import { lstat, mkdir, open, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Config } from './config.js'
import { createDetector, renderSteps } from './signal.js'
import { stepsFor } from './command.js'
import { createTools, applyPatchedText } from './tools.js'
import { createCommands } from './commands.js'
import { HintChannel, renderHint, renderHintPointer } from './hint.js'
import { ReflectionPacer, renderReflection, renderReflectionPointer } from './reflection.js'
import { AuxReviewer } from './aux-review.js'
import { Curator } from './curator.js'
import { catalogEntriesKey, findCatalogMessages, shrinkCatalog } from './catalog.js'
import { matchPathRules, touchedPathsOf } from './path-rules.js'
import { fetchMarketBundle, isValidMarketId } from './market.js'
import {
  annotateQueue,
  calculateMaturity,
  computeConfidence,
  decayedFeedback,
  decideStage,
  describeStale,
  dshHome,
  evaluateCrossSessionEvidence,
  evaluateStaleness,
  findByName,
  invertBody,
  listOwnedSkills,
  OWNER_MARKER,
  OutcomeStore,
  parseFrontmatter,
  readPaths,
  readSkillArgument,
  readSkillFile,
  readState,
  renderSkillFile,
  scoreImplicitOutcome,
  SKILL_FILE,
  SKILL_NAME,
  SkillLedger,
  skillRoot,
  stateToFrontmatter,
  Store
} from '@revxz/dsh-evolve-core'

/** Cordis plugin name. */
export const name = 'skill-evolve'

/**
 * Required services.
 *
 * `tools` (the model-facing tools) and `systemPrompt` (the hint channel) are
 * the two halves that make the plugin do anything at all, so they are required
 * and listed here.
 *
 * `commands` is deliberately absent: cordis has no optional dependency, so
 * every name listed here must resolve or `apply` never runs. The slash commands
 * are reached through `ctx.inject(['commands'], ...)` instead, which lets a
 * host without `dsh-commands` keep everything else.
 */
export const inject = ['tools', 'systemPrompt']

export { Config }

/**
 * Resolve the candidate the card pointed at.
 *
 * By id when the card sent one, by name otherwise. The name path has to stay --
 * the command layer and older clients only ever knew names -- but it is the wrong
 * answer for "act on the row I am pointing at", because `findByName` prefers the
 * live candidate and a stale row can share its name.
 *
 * An id that matches nothing is a miss, not a cue to look the name up again.
 * Falling back there would undo the whole point of sending the id: a card still
 * showing a row another session already discarded would resolve to its live twin,
 * so a discard would delete the row the person was about to approve, and an
 * approve would publish a candidate nobody looked at.
 *
 * @param {Array<object>} queue - the annotated candidate queue.
 * @param {string} [id] - the candidate id from the card, if any.
 * @param {string} name - the candidate name.
 * @returns {object | undefined} the candidate, if it is still queued.
 */
function byIdThenName(queue, id, name) {
  if (typeof id === 'string' && id.length > 0) {
    return queue.find((entry) => entry.id === id)
  }
  return findByName(queue, name)
}

/**
 * Order the queue so a name resolves to the row a person means to act on.
 *
 * Settled rows (applied/failed) stay in the queue for the panel's undo, and an
 * applied row carries no stale verdict — so `findByName`'s "first live match"
 * would pick an already-written create row ahead of the pending revision behind
 * it, and approving would idempotently no-op while the revision waits forever.
 * Pending rows are the live claim on a name; settled rows only answer when no
 * pending row exists (for preview or discard of history).
 *
 * @param {Array<object>} queue - the annotated candidate queue.
 * @returns {Array<object>} the same rows, pending first, order otherwise kept.
 */
function pendingFirst(queue) {
  const pending = queue.filter((entry) => (entry.stage ?? 'pending') === 'pending')
  if (pending.length === queue.length) return queue
  return [...pending, ...queue.filter((entry) => (entry.stage ?? 'pending') !== 'pending')]
}

/**
 * Mount the plugin.
 *
 * @param {any} ctx - the Cordis context.
 * @param {any} config - resolved configuration.
 * @returns {void}
 */
export function apply(ctx, config) {
  const log = (...parts) => {
    // The host logger is namespaced; fall back to nothing rather than throwing
    // inside an event handler.
    try {
      ctx.logger?.info?.(`[skill-evolve] ${parts.join(' ')}`)
    } catch {
      /* logging must never break the plugin */
    }
  }

  /**
   * Read a service this plugin did not declare in `inject`.
   *
   * Cordis throws `cannot get property "X" without inject` on the *property
   * read itself*, so optional chaining does not help: `ctx.agents?.get?.()`
   * throws before the `?.` is reached. Left unguarded, that exception fired on
   * every `tool/call` and was swallowed by `safe()`, which made the whole
   * detector look as though it had never seen a tool call: the plugin loaded, its
   * tools worked, and nothing ever triggered.
   *
   * `ctx.get(name)` is the sanctioned way out. It resolves through the same
   * registry but returns `undefined` for a name nobody provides instead of
   * throwing. Verified against cordis 4.0.5 (`@deepseek-ai/cordis`): with only
   * `systemPrompt` declared, `ctx.agents` throws while `ctx.get('agents')`
   * returns the live registry and `ctx.get('nope')` returns `undefined`.
   *
   * Declaring these names in `inject` instead would make them required, so a host
   * without `dsh-agent` would refuse to load the plugin entirely. Probing is the
   * better trade — a missing service should degrade one check, not the plugin.
   *
   * @param {string} name - the service name.
   * @returns {any} the service, or `undefined` when nobody provides it.
   */
  function service(name) {
    try {
      if (typeof ctx.get === 'function') return ctx.get(name)
      return ctx[name]
    } catch {
      return undefined
    }
  }

  const store = new Store({ log })
  const skillLedger = new SkillLedger({ root: store.root, log })

  /**
   * Change subscribers (the ui half's `panelBump` rides here).
   *
   * A listener that throws loses its own notification, never the write that
   * fired it: the queue/registry is already durable by the time this runs.
   *
   * @type {Set<() => void>}
   */
  const changeListeners = new Set()
  function emitChange() {
    for (const listener of changeListeners) {
      try {
        listener()
      } catch (error) {
        log(`change listener: ignored ${error?.message ?? error}`)
      }
    }
  }

  const hints = new HintChannel({
    maxHintsPerSession: config.maxHintsPerSession,
    shrinkAfterSteps: config.hintShrinkAfterSteps,
    expiresAfterSteps: config.hintExpiresAfterSteps,
    reflectionHoldSteps: config.reflectionHoldSteps,
    log
  })
  const pacer = new ReflectionPacer({
    cadence: config.reflectionCadence,
    minToolCalls: config.reflectionMinToolCalls,
    maxPerSession: config.maxReflectionsPerSession,
    log
  })
  const triggers = new Set(config.triggers)

  /**
   * Skills whose current bytes each session has actually seen.
   *
   * Feeds the read-before-write guard on full rewrites: a skill loaded with
   * the skill tool, read from disk with a file-read tool, preloaded by the aux
   * review, or authored by this session's own approved write counts as read.
   * Bounded by the library size per session and dropped at disposal.
   *
   * @type {Map<string, Set<string>>}
   */
  const readSkillsByAgent = new Map()

  /**
   * Sessions where the panel's propose button published a hint.
   *
   * The next submit in that session is attributed `sourceKind: 'panel'` and
   * consumes the mark; a model submitting on its own initiative stays
   * `'foreground'`.
   *
   * @type {Map<string, string>}
   */
  const panelRequested = new Map()

  /**
   * Record that a session has seen a skill's current bytes.
   *
   * @param {string} agentId - the session.
   * @param {string} name - the skill name.
   * @returns {void}
   */
  function markSkillRead(agentId, name) {
    if (typeof agentId !== 'string' || agentId.length === 0) return
    if (typeof name !== 'string' || name.length === 0) return
    let seen = readSkillsByAgent.get(agentId)
    if (seen === undefined) {
      seen = new Set()
      readSkillsByAgent.set(agentId, seen)
    }
    seen.add(name)
  }

  const aux = new AuxReviewer({
    config,
    store,
    service,
    eventsFor,
    sessionIdFor,
    workspaceFor,
    skillRootFor: rootFor,
    notifyChange: emitChange,
    markSkillRead,
    log
  })

  // The deterministic curator shares the store and the undo ledger. Its idle
  // gate is anchored at construction (first install defers a full cycle) and
  // reconciled with persisted state by `init`; the reconciliation is
  // fire-and-forget because a turn ending before it lands still sees the
  // construction anchor and stays not-due.
  const curator = new Curator({
    store,
    skillLedger,
    skillRoot: rootFor(undefined),
    writeSkill,
    invalidatePathRules,
    emitChange,
    log
  })
  void curator.init().catch((error) => log(`curator: init failed: ${error?.message ?? error}`))

  /** @type {Map<string, ReturnType<typeof createDetector>>} */
  const detectors = new Map()
  /**
   * Hints a reflection's hold turned away, kept until the hold expires.
   *
   * The detector cannot be relied on to re-offer them: its history is bounded
   * to 24 entries, and a held procedure is by definition one the model stopped
   * repeating, so the window evicts it long before the hold ends.
   *
   * @type {Map<string, {primary: object, text: string, pointer: string}>}
   */
  const deferred = new Map()
  /** @type {WeakMap<object, string>} */
  const sessionOfAgent = new WeakMap()
  /**
   * Skill names loaded during each session.
   *
   * Feeds the catalog rewrite: a skill the model actually loaded is worth a
   * full description for the rest of the session, because the model has
   * already decided it is relevant. Bounded by the number of skills in the
   * library and dropped when the session is disposed, so it cannot grow with
   * conversation length.
   *
   * @type {Map<string, Set<string>>}
   */
  const usedInSession = new Map()

  /**
   * Open observation windows, one per agent, opened when a skill is loaded.
   *
   * Separate from the counters in `registry.json` because a count answers "was
   * it retrieved" while a window answers "what happened next". See
   * `lib/outcome.js` for why only mechanical facts are recorded, and why the
   * window closes on turn boundaries rather than on a timer.
   */
  const outcomes = new OutcomeStore()

  /**
   * Path-rule index: skill name → glob patterns, for skills that declare
   * `paths:`. Built lazily off the hot path (plugin load or the first tool
   * event), invalidated by any write that could change a skill's frontmatter.
   *
   * @type {Map<string, string[]> | undefined}
   */
  let pathRuleIndex
  let pathRulesDirty = true
  /**
   * Monotonic invalidation counter. A rebuild that spans an invalidation must
   * not cache its result: the generation it started from is already known to
   * be one write old.
   */
  let pathRulesGen = 0

  /** Mark the path-rule index stale; the next read rebuilds it. */
  function invalidatePathRules() {
    pathRulesGen += 1
    pathRulesDirty = true
  }

  /**
   * Skills already injected by a path rule, per session. Once per session per
   * skill is the whole dedup contract: repeated file operations must not
   * re-inject, and the Set is dropped when the agent is disposed.
   *
   * @type {Map<string, Set<string>>}
   */
  const activatedPaths = new Map()

  /**
   * Path-rule injection text per session, cleared after the next assistant
   * message so it rides exactly one prompt assembly.
   *
   * @type {Map<string, string>}
   */
  const pathNotes = new Map()

  /**
   * The most recent skill load per session, waiting for its turn to complete.
   * @type {Map<string, {at: number, name: string}>}
   */
  const lastSkillUse = new Map()

  /**
   * Completed skill turns waiting for the person's next message (1h window).
   * @type {Map<string, {at: number, skill: string}>}
   */
  const followupWatch = new Map()

  /** How long after a completed skill turn a user message counts as followup. */
  const FOLLOWUP_WINDOW_MS = 60 * 60 * 1000

  /**
   * Per-session frozen catalog rewrites: while the entry list (and the
   * path-rule exclude set) is unchanged, the rewritten bytes are reused
   * verbatim so the prefix cache survives every step of the session.
   *
   * @type {Map<string, {key: string, rewrites: Map<object, object>}>}
   */
  const frozenCatalogs = new Map()

  /** Settled (applied/failed) candidate rows kept for undo before pruning. */
  const SETTLED_ROWS_CAP = 20

  /**
   * Read the path-rule index, rebuilding it only when a write dirtied it.
   *
   * @returns {Promise<Map<string, string[]>>} skill name → patterns.
   */
  async function pathRules() {
    if (!pathRulesDirty && pathRuleIndex !== undefined) return pathRuleIndex
    const gen = pathRulesGen
    const index = new Map()
    const owned = await listOwnedSkills(rootFor(undefined))
    for (const skill of owned) {
      try {
        const parsed = await readSkillFile(skill.path)
        const rules = readPaths(parsed.data)
        if (rules.length > 0) index.set(skill.name, rules)
      } catch {
        // An unreadable file contributes no rules; it must not break matching.
      }
    }
    // Only cache when no invalidation landed during the rebuild; otherwise
    // stay dirty so the next read rescans instead of trusting this snapshot.
    if (gen === pathRulesGen) {
      pathRuleIndex = index
      pathRulesDirty = false
    }
    return index
  }
  // Build once at load so the first pre-step already knows which skills are
  // path-triggered — without doing any disk work inside the step itself.
  void pathRules().catch(() => {})


  /**
   * The skill root for a given agent.
   *
   * @param {any} agent - the agent, or `undefined` for the default root.
   * @returns {string} absolute skill root.
   */
  function rootFor(agent) {
    void agent
    return skillRoot(config)
  }

  /**
   * The session id for an agent. In this host the agent id and the session id
   * are the same value, but it is read from the session when available.
   *
   * @param {any} agent - the agent.
   * @returns {string} the session id, or `''`.
   */
  function sessionIdFor(agent) {
    if (agent === undefined || agent === null) return ''
    const cached = sessionOfAgent.get(agent)
    if (cached !== undefined) return cached
    const fromSession = agent.session?.id ?? agent.session?.header?.id
    const id = typeof fromSession === 'string' ? fromSession : String(agent.id ?? '')
    if (id.length > 0) sessionOfAgent.set(agent, id)
    return id
  }

  /**
   * The workspace root for an agent: the directory the session is actually in.
   *
   * The host owns this answer (`workingDirectory.get(session)`), and the header
   * is not a substitute for it. The header records where the session was
   * *created* and only when the creator passed `meta.cwd` -- the host's own
   * `prepare()` writes that key conditionally -- and it never follows a `cd` the
   * conversation performed. Read from the header, the skill search answered for
   * whatever directory the session started in, or for none at all.
   *
   * `workingDirectory` is read through `ctx.get` rather than declared in
   * `inject` so that a profile without it still gets a working plugin; the
   * header stays behind as the fallback for exactly that profile.
   *
   * @param {any} agent - the agent.
   * @returns {string} absolute path, or `''` when unknown.
   */
  function workspaceFor(agent) {
    const owner = service('workingDirectory')
    if (typeof owner?.get === 'function' && agent?.session !== undefined) {
      try {
        const resolved = owner.get(agent.session)
        if (typeof resolved === 'string' && resolved.length > 0) return resolved
      } catch {
        /* a disposed or half-initialised service falls through to the header */
      }
    }
    const cwd = agent?.session?.header?.cwd
    return typeof cwd === 'string' ? cwd : ''
  }

  /**
   * Session events for an agent, read through the accessor this host still
   * exposes. `ownEvents()` is marked deprecated for new call sites but is the
   * only supported way to read a live session's log; the fallback keeps the
   * plugin working if it disappears.
   *
   * @param {any} agent - the agent.
   * @returns {Array<object>} the events.
   */
  function eventsFor(agent) {
    const session = agent?.session
    if (session === undefined || session === null) return []
    try {
      if (typeof session.ownEvents === 'function') return session.ownEvents()
      if (typeof session.snapshotEvents === 'function') return session.snapshotEvents()
      if (Array.isArray(session.log)) return session.log
    } catch {
      return []
    }
    return []
  }

  /**
   * Whether this agent is a root session rather than a subagent.
   *
   * Only root sessions get hints: a subagent's procedure belongs to its
   * parent's transcript, and offering the subagent a place to save a skill
   * would produce duplicates of the parent's work.
   *
   * @param {any} agent - the agent.
   * @returns {boolean} true for roots.
   */
  function isRoot(agent) {
    const registry = service('agents')
    if (registry === undefined || typeof registry.roots !== 'function') return true
    try {
      return registry.roots().some((root) => root.id === agent?.id)
    } catch {
      return true
    }
  }

  /**
   * Whether a session id is still known to the host.
   *
   * Used to refuse candidates whose transcript is gone: a quote nobody can
   * re-read is not evidence, it is a claim. A probe that cannot answer counts
   * as "still there" — losing the index is not the same as losing the session.
   *
   * @param {string} sessionId - the session id to look for.
   * @returns {Promise<boolean>} true when it exists.
   */
  async function sessionExists(sessionId) {
    const query = service('sessionQuery')
    // No index is not the same as no session: a host that cannot answer must
    // leave the candidate alive, so the unanswerable case is `true` here and
    // only a listing that actually ran can say `false`.
    if (query === undefined || typeof query.listSessions !== 'function') return true
    const records = await query.listSessions()
    // A listing that did not produce a list did not answer the question. The
    // old code threw here by accident -- `records.some` on a non-array is a
    // TypeError -- and `evaluateStaleness`'s catch turned that into
    // `live = true`. This says the same thing out loud.
    //
    // It is a contract, not the only line of defence: that catch still exists,
    // so deleting this guard changes nothing observable today (mutation test:
    // forty tests stayed green). It is written down because the meaning is
    // then in the function that decides it, rather than in whichever caller
    // happens to wrap it in a try.
    if (!Array.isArray(records)) return true
    return records.some((record) => record?.header?.id === sessionId)
  }

  /**
   * Every session the host still lists, in one listing.
   *
   * Separate from {@link sessionExists} because the queue needs the ids once,
   * not once per row: each listing walks every persisted session on disk, and
   * a sixteen-row queue against a large history spent minutes of wall clock
   * doing the same walk sixteen times. Undefined when the host cannot answer,
   * which `annotateQueue` reads as "no evidence either way" — the same
   * meaning a throwing probe already had.
   *
   * @returns {Promise<Array<object> | undefined>} the listed sessions, or
   *   undefined when the host cannot answer — which the caller must read as
   *   "no evidence", not as "no sessions", or one missing service would mark
   *   every candidate in the queue stale at once.
   */
  async function listSessionsOnce() {
    const query = service('sessionQuery')
    if (query === undefined || typeof query.listSessions !== 'function') return undefined
    return query.listSessions()
  }

  /**
   * Probe the catalog for one skill name, as the staleness rules need it.
   *
   * "Not there" and "could not look" are different answers, and this is the
   * one probe where the difference decides whether a file gets overwritten.
   * `approve` re-checks the candidate it is about to write through this
   * function: if a read that failed for an unrelated reason (a permission
   * error, a file another process is rewriting, frontmatter that does not
   * parse) were reported as `{exists: false}`, the name would look free and
   * the write would land on top of the skill that is actually there. So only
   * ENOENT means absent; everything else is thrown and the caller refuses.
   *
   * This is the same asymmetry `sessionExists` argues for, in the opposite
   * direction: a session an index cannot speak for stays alive, a skill name a
   * catalog cannot speak for must not be called free.
   *
   * @param {string} skillName - the name to look for.
   * @returns {Promise<{exists: boolean, owned?: boolean, body?: string}>} what is there.
   */
  async function probeSkill(skillName) {
    try {
      const parsed = await readSkillFile(join(rootFor(undefined), skillName, SKILL_FILE))
      return { exists: true, owned: parsed.owned, body: parsed.body }
    } catch (error) {
      if (error?.code === 'ENOENT') return { exists: false }
      throw error
    }
  }

  /**
   * How long an annotated queue may be reused.
   *
   * This has to outlast the panel's poll interval or it buys nothing: the
   * panel asks every eight seconds (`REFRESH_MS` in the ui half), and a TTL
   * shorter than that expires before the next question arrives, so every poll
   * pays the listing again.
   *
   * Measured, rather than reasoned about: a reader polling every eight seconds
   * against this window gets a hit, a miss, a hit, a miss — `at` is set when an
   * answer is computed and is not refreshed by a hit, so a ten-second window
   * covers one poll and expires during the next. Over five polls that is three
   * listings, not five. Half the listings is the honest size of this saving;
   * the sixteen-fold drop from asking the host once instead of once per
   * candidate is the part that actually fixed the latency.
   *
   * Ten against eight is a two-second margin, and that is thin on purpose: a
   * wider window would serve `name-taken` verdicts for longer than the panel
   * takes to show them, and the whole point of the re-check in `approve` is to
   * keep that window from being trusted by a write. `readQueue` also refuses
   * to cache an answer produced across a write, so the margin only matters for
   * a queue that changed while nothing was looking.
   *
   * What makes a read cheap is not the verdicts, it is the disk listing, and
   * the listing only has to happen when the queue changed. So the honest claim
   * for this number is: it is not "a few seconds of slack changes nothing",
   * it is the width of the window in which a written-then-changed verdict can
   * be served from memory. `approve` re-verifies the one candidate it is about
   * to act on precisely because that window exists.
   */
  const QUEUE_TTL_MS = 10000

  /**
   * The last annotated queue, and the revision it was computed at.
   *
   * Three conditions, and they are not redundant, they answer different
   * questions:
   *
   * - `stamp` is the one that actually catches writes. It is a stat of the
   *   candidate file, so it sees every writer: this store, a second host
   *   process, a hand edit, a test that seeds the file. One stat costs a
   *   tenth of a millisecond, which is nothing next to the listing it
   *   protects.
   * - `revision` is the fast path for our own writes. It is a counter, so it
   *   costs nothing to compare, and it fires even in the window where a write
   *   lands with the same size and a modification time the filesystem has not
   *   yet rounded. It is the weaker of the two today — mutation testing
   *   confirmed that removing it alone leaves every test green, because the
   *   stat was already catching the case — but it is the only guard that does
   *   not depend on the filesystem's timestamp resolution.
   * - the clock covers the case where nothing wrote but the verdicts aged: a
   *   candidate crosses its TTL while somebody is looking at the dialog.
   *
   * @type {{value: Array<object> | undefined, at: number, revision: number, stamp: string | undefined}}
   */
  const queueCache = { value: undefined, at: 0, revision: -1, stamp: undefined }

  /**
   * Identify the candidate file without reading it.
   *
   * @returns {Promise<string>} size and modification time, or "missing".
   */
  async function candidatesStamp() {
    try {
      const info = await stat(store.candidatesPath)
      return `${info.size}:${info.mtimeMs}`
    } catch {
      return 'missing'
    }
  }

  /** @type {Promise<Array<object>> | undefined} the read currently in flight. */
  let queueInflight

  /**
   * Re-evaluate the whole candidate queue and persist any verdict changes.
   *
   * Runs on every read rather than on a timer: recomputing is idempotent and
   * needs no scheduler, and a queue that is only swept periodically spends most
   * of its life lying about which entries are still approvable. What made that
   * expensive was not the recomputation but the disk listing behind it, so the
   * annotation stays and only its answer is reused.
   *
   * Concurrent callers share one read: the panel route, the badge and the
   * dialog all ask for the same queue within a few hundred milliseconds of
   * each other, and queuing three identical reads behind the mutation lock
   * made the second and third wait for work the first had already done. The
   * returned array is shared and must be treated as read-only; every caller
   * either maps it or filters it.
   *
   * @returns {Promise<Array<object>>} the annotated queue.
   */
  async function loadQueue() {
    const cached = queueCache.value
    if (
      cached !== undefined &&
      queueCache.revision === store.candidatesRevision &&
      Date.now() - queueCache.at < QUEUE_TTL_MS &&
      queueCache.stamp === (await candidatesStamp())
    ) {
      return cached
    }
    if (queueInflight !== undefined) return queueInflight
    queueInflight = readQueue().finally(() => {
      queueInflight = undefined
    })
    return queueInflight
  }

  /**
   * Read, annotate and persist the queue once.
   *
   * Split out of {@link loadQueue} so the cache and the in-flight promise can
   * be cleared in one place regardless of how this fails.
   *
   * @returns {Promise<Array<object>>} the annotated queue.
   */
  async function readQueue() {
    // The revision is captured before the read, not after. A write that lands
    // while this is running bumps the counter, so the answer about to be
    // cached is already known to be one revision old and will be re-read
    // rather than trusted.
    const revision = store.candidatesRevision
    const stamp = await candidatesStamp()
    // Annotate inside the mutation lock: the verdicts are derived from the
    // queue itself, so computing them outside and then writing would overwrite
    // a candidate another session appended in between.
    const annotatedQueue = await store.mutateCandidates(async (raw) => {
      // Settled rows (applied/failed) are history, not proposals: annotating
      // them would mark an applied row stale because its skill now exists,
      // and churn verdicts on rows nobody can act on anymore.
      const pending = raw.filter((entry) => (entry.stage ?? 'pending') === 'pending')
      const annotated = await annotateQueue({
        candidates: pending,
        options: {
          now: new Date(),
          ttlDays: config.candidateTtlDays,
          lookup: probeSkill,
          sessionExists: config.verifyCandidateSource ? sessionExists : undefined,
          // One listing for the whole queue. `sessionExists` is still handed
          // over, but only as the fallback for a read where the listing itself
          // failed: once `liveSessions` exists the set wins for every row, so
          // this is a whole-queue fallback, not a per-row one.
          listSessions: config.verifyCandidateSource ? listSessionsOnce : undefined
        }
      })
      const byId = new Map(annotated.candidates.map((entry) => [entry.id, entry]))
      const merged = raw.map((entry) => byId.get(entry.id) ?? entry)
      return {
        candidates: annotated.changed ? merged : undefined,
        result: merged
      }
    })
    // Only cached when nothing wrote underneath it: a mutation inside this
    // read bumps the counter, which means the verdicts were computed against
    // content that may already have been replaced.
    if (store.candidatesRevision === revision && (await candidatesStamp()) === stamp) {
      queueCache.value = annotatedQueue
      queueCache.at = Date.now()
      queueCache.revision = revision
      queueCache.stamp = stamp
    }
    return annotatedQueue
  }

  /**
   * Get or create the detector for one agent.
   *
   * @param {string} agentId - the agent id.
   * @returns {ReturnType<typeof createDetector>} the detector.
   */
  function detectorFor(agentId) {
    let detector = detectors.get(agentId)
    if (detector === undefined) {
      detector = createDetector({
        minRepeatCount: config.minRepeatCount,
        minWindow: config.minWindow,
        repeatWindowMax: config.repeatWindowMax,
        // The plugin's own tools must never feed the detector: forging a skill
        // is not a procedure worth forging a skill about. Search and market
        // calls are the plugin's surface too — counting them let a browsing
        // session "detect" a procedure made entirely of its own plumbing.
        ignoreTool: (toolName) => toolName.startsWith('skill_candidate') ||
          toolName === 'skill_feedback' ||
          toolName === 'skill_search' ||
          toolName.startsWith('skill_market_')
      })
      detectors.set(agentId, detector)
    }
    return detector
  }

  // ---------------------------------------------------------------- hints --

  // Registered globally, but the text is keyed by the agent in the assembly
  // context, so an agent that was never recorded renders `''` and the host
  // drops the contribution entirely.
  ctx.effect(
    () =>
      ctx.systemPrompt.context({
        name: 'skill-evolve:hint',
        order: 121,
        required: config.hintRequired,
        text: (assembly) => {
          const agentId = assembly?.agent?.id
          return typeof agentId === 'string' ? hints.textFor(agentId) : ''
        }
      }),
    'skill-evolve hint context'
  )

  // Path-rule injections ride their own context slot, keyed by agent like the
  // hint. The text lives for exactly one prompt assembly: the clearing
  // handler below drops it on the next assistant message.
  ctx.effect(
    () =>
      ctx.systemPrompt.context({
        name: 'skill-evolve:paths',
        order: 122,
        required: false,
        text: (assembly) => {
          const agentId = assembly?.agent?.id
          return typeof agentId === 'string' ? (pathNotes.get(agentId) ?? '') : ''
        }
      }),
    'skill-evolve paths context'
  )

  // ------------------------------------------------------------- detection --

  /**
   * Wrap an event handler so a bug in this plugin cannot break the session.
   *
   * `session/event` is emitted inside the host's own turn loop, synchronously.
   * An exception thrown here propagates into that loop and takes the user's
   * conversation down with it — for a plugin whose entire job is to be
   * unnoticed, that is the worst possible failure. Everything below is
   * convenience: a detector that throws should lose one hint, not the turn.
   *
   * The promise guard is not redundant with the try/catch: handlers are meant
   * to be synchronous, but an accidental `async` would return a rejected
   * promise that the try/catch never sees, and Node treats an unhandled
   * rejection as fatal.
   *
   * @param {string} label - what to name in the log line.
   * @param {(...args: any[]) => any} handler - the handler.
   * @returns {(...args: any[]) => void} the guarded handler.
   */
  function safe(label, handler) {
    return (...args) => {
      try {
        const result = handler(...args)
        if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
          result.then(undefined, (error) => log(`${label}: ignored ${error?.message ?? error}`))
        }
      } catch (error) {
        log(`${label}: ignored ${error?.message ?? error}`)
      }
    }
  }

  ctx.on('session/event', safe('detection', (session, event) => {
    if (config.mode === 'off') return
    const agentId = session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return

    // The pacer counts every tool call regardless of which triggers are
    // enabled: whether a turn did enough to be worth reflecting on is a
    // separate question from which trigger notices it.
    if (event?.type === 'tool/call') pacer.countToolCall(agentId)
    // Failures are first-class reflection material: two failed tools in one
    // turn make the next checkpoint a priority instead of waiting for cadence.
    if (event?.type === 'tool/result' && event?.data?.message?.isError === true) pacer.countToolError(agentId)

    if (!triggers.has('repeat')) return
    const type = event?.type
    if (type !== 'tool/call') return
    const agent = service('agents')?.get?.(agentId)
    if (agent !== undefined && !isRoot(agent)) return
    const toolName = event?.data?.name
    if (typeof toolName !== 'string') return

    const detector = detectorFor(agentId)
    // One shell call can be a whole procedure (`pnpm test && git diff`), so it
    // contributes one history entry per command it runs. Without this the
    // detector only ever sees "bash, bash, bash" in sessions where the shell is
    // the main actor, which is most of them.
    if (config.commandSignature === true) {
      for (const step of stepsFor(toolName, event?.data?.arguments)) detector.record(step)
    } else {
      detector.record(toolName)
    }
    const procedures = detector.detect().filter((procedure) => !hints.alreadyShown(agentId, procedure.steps))
    if (procedures.length === 0) return

    // Only one procedure per hint. A single message naming two workflows
    // asks the model to decide which one this conversation is about, and in
    // practice it writes down whichever came first. The next detection round
    // can raise the second one.
    const [primary] = procedures
    const text = renderHint({
      procedures: [primary],
      renderSteps,
      observerRatioWarn: 0.8
    })
    const pointer = renderHintPointer({ procedures: [primary], renderSteps })
    const outcome = hints.publish({
      agentId,
      signature: primary.signature,
      steps: primary.steps,
      text,
      pointer,
      kind: 'repeat'
    })
    if (outcome === 'published') {
      deferred.delete(agentId)
      log(`hint published for ${agentId}: ${renderSteps(primary.steps)} ×${primary.occurrences}`)
    } else if (outcome === 'held') {
      // Deferral is not free. `detect()` recomputes from the whole history on
      // every tool call, but that history is bounded: `createDetector` keeps
      // only `repeatWindowMax * (minRepeatCount + 2)` entries, 24 by default.
      // The hold lasts 8 model steps, and a step with three tool calls replaces
      // the entire window — so by the time the channel frees up the procedure
      // this hint was about may no longer be detectable at all.
      //
      // Holding the rendered hint instead of re-deriving it costs one string
      // and survives the eviction. The slot holds at most one hint per agent and
      // is dropped on four events, none of which inspects the model's intent:
      //   1. a repeat hint published (the slot's own job is done),
      //   2. a reflection published (it takes the channel; by the time the new
      //      hold ends the deferral is two holds stale),
      //   3. the model called a `skill_candidate*` tool -- see the clear
      //      handler, that is the strongest evidence it has finished with what
      //      is on screen,
      //   4. the agent went away.
      //
      // Do not add an `alreadyShown` guard as a fifth check. It looks right and
      // does nothing: a held hint returns before `channel.shown` is written, so
      // the guard reports false whatever the model did. That mistake survived
      // one full review round.
      deferred.set(agentId, { primary, text, pointer })
      log(`hint deferred for ${agentId} (reflection holds the channel): ${renderSteps(primary.steps)}`)
    }
  }))

  // ------------------------------------------------------------ reflection --

  // Count real human turns and fire the reflection checkpoint at turn end.
  //
  // `user/message` covers four different sources: a person typing (`user`),
  // the AGENTS.md baseline (`agent-instructions`), the per-step runtime
  // snapshot (`runtime-context`), and an approval receipt (`user-approval`).
  // Only the first is a turn. Counting the others would make every step look
  // like a new conversation and fire the checkpoint continuously.
  ctx.on('session/event', safe('reflection', async (session, event) => {
    if (config.mode === 'off') return
    if (!triggers.has('turn')) return
    const agentId = session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return
    const agent = service('agents')?.get?.(agentId)
    if (agent !== undefined && !isRoot(agent)) return

    if (ReflectionPacer.isHumanMessage(event)) {
      pacer.countHumanMessage(agentId)
      return
    }
    if (event?.type !== 'turn/end') return
    // Failed and aborted turns are no longer skipped outright: a turn with
    // two tool errors, a recovery after a failure, or a correction after an
    // interruption is exactly the material worth reflecting on. The pacer
    // decides which endings carry a priority signal.
    const turnKind = typeof event?.data?.reason?.kind === 'string' ? event.data.reason.kind : 'completed'
    pacer.noteTurnEnd(agentId, turnKind)

    const decision = pacer.evaluate(agentId, { extended: true, turnKind })
    if (!decision.due) {
      log(`reflection skipped for ${agentId}: ${decision.reason}`)
      return
    }

    // The background review gets the checkpoint first when a route and the
    // cost gates allow it; every refusal falls back to the zero-cost session
    // hint below, which is the pre-existing behaviour.
    const auxOutcome = await aux.maybeRun({ agentId, agent })
    if (auxOutcome.ran === true) {
      pacer.markReflected(agentId)
      deferred.delete(agentId)
      log(`aux review consumed the checkpoint for ${agentId}: ${auxOutcome.reason}`)
      return
    }
    log(`aux review declined for ${agentId} (${auxOutcome.reason}); offering the session hint`)

    // The detector's findings ride along as supporting evidence rather than as
    // the trigger: "you repeated these three steps" is a much stronger prompt
    // when it arrives next to "what did this turn teach you".
    const seen = triggers.has('repeat') ? detectors.get(agentId) : undefined
    const procedures = (seen?.detect() ?? []).filter((procedure) => !hints.alreadyShown(agentId, procedure.steps))

    const text = renderReflection({ turns: decision.turns, procedures, renderSteps })
    const pointer = renderReflectionPointer({ turns: decision.turns })
    const outcome = hints.publish({
      agentId,
      signature: `turn#${decision.turns}`,
      steps: [`__reflection_${decision.turns}__`],
      text,
      pointer,
      distinct: true,
      kind: 'reflection'
    })
    if (outcome === 'published') {
      pacer.markReflected(agentId)
      // A second reflection taking the channel means the deferral is now two
      // holds old. The retry fires on the tick that ends the *current* hold, and
      // by then the procedure it names is long gone from the model's working
      // set — resurrecting it spends a budget unit to say something stale.
      // Dropping it here is the same rule as the `skill_candidate*` handler:
      // whoever takes the channel discards what was waiting for it.
      deferred.delete(agentId)
      log(`reflection offered for ${agentId} after ${decision.turns} turns (${decision.toolCalls} tool calls)`)
    }
  }))

  // The curator's idle gate rides turn-end too, but it is an O(1) in-memory
  // timestamp compare: almost every turn returns here without touching disk.
  // Fire-and-forget so a due sweep never blocks the session's next step.
  ctx.on('session/event', safe('curator', (session, event) => {
    if (config.mode === 'off') return
    if (event?.type !== 'turn/end') return
    void curator.maybeRunAuto()
  }))

  ctx.on('agent/disposed', safe('disposal', ({ agent }) => {
    const agentId = sessionIdFor(agent)
    if (agentId.length > 0) {
      hints.forget(agentId)
      detectors.delete(agentId)
      deferred.delete(agentId)
      pacer.forget(agentId)
      usedInSession.delete(agentId)
      readSkillsByAgent.delete(agentId)
      panelRequested.delete(agentId)
      activatedPaths.delete(agentId)
      pathNotes.delete(agentId)
      lastSkillUse.delete(agentId)
      followupWatch.delete(agentId)
      frozenCatalogs.delete(agentId)
      // An open window at disposal describes an observation that was cut short,
      // not a result. Writing it would put rows in the ledger whose counts
      // depend on when the person closed the window.
      outcomes.forget(agentId)
    }
  }))

  // Clear the hint as soon as the model acts on it, so the next steps stop
  // paying for text that has already been read.
  ctx.on('session/event', safe('hint clear', (session, event) => {
    if (event?.type !== 'tool/call') return
    const toolName = event?.data?.name
    if (typeof toolName !== 'string' || !toolName.startsWith('skill_candidate')) return
    const agentId = session?.id
    if (typeof agentId !== 'string') return
    hints.clear(agentId)
    // Drop any deferred copy with it. Acting on the channel is the strongest
    // evidence the model has seen what it needs to see, and `clear()` resets
    // `kind`, which also ends the reflection's hold — so without this the retry
    // fires on the very next step and resurrects a hint the model just dealt
    // with. `alreadyShown` cannot stand in for this: a held hint never reached
    // `channel.shown`, so it reports false no matter what the model did.
    deferred.delete(agentId)
  }))

  // Age hints that the model has read but not acted on.
  //
  // The other fate of a hint is silence: the model reads it, decides the
  // procedure is not worth keeping, and carries on. Nothing announces that
  // decision, so without ageing the text stays in every following snapshot. On
  // a complete real transcript that was 132 snapshots and 79,896 characters of
  // hint text, with one hint riding along for 106 steps.
  //
  // Ageing is two-stage (shrink, then optionally retire) because the same
  // transcript shows why a hard deadline is wrong: the session's only
  // successful submission came 412 steps after its hint appeared, reading text
  // a deadline would have deleted.
  //
  // The unit is the assistant message, not the tool call: one message is one
  // time the model read the prompt, whether it carried one tool call or four.
  // Counting tool calls would burn a four-call message's worth of budget in a
  // single step.
  ctx.on('session/event', safe('hint ageing', (session, event) => {
    if (event?.type !== 'assistant/message') return
    const agentId = session?.id
    if (typeof agentId === 'string') hints.tick(agentId)
  }))

  // Retry a hint that the reflection's hold turned away.
  //
  // Registered *after* ageing so the tick that expires the hold is the same
  // tick that releases the retry. Order matters here: `ctx.on` fires handlers in
  // registration order, so a retry placed before `hints.tick` would always run
  // one step late and the hold would appear to last `reflectionHoldSteps + 1`.
  //
  // The retry cannot wait for the next detection round instead. A held
  // procedure is by definition one the model has stopped repeating, so its
  // window entries age out (24 max, at 8 steps x 3 calls) before the hold ends
  // and `detect()` never offers it again.
  ctx.on('session/event', safe('deferred hint', (session, event) => {
    if (event?.type !== 'assistant/message') return
    const agentId = session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return
    const waiting = deferred.get(agentId)
    if (waiting === undefined) return
    if (hints.isHeld(hints.channel(agentId))) return
    deferred.delete(agentId)
    // The `alreadyShown` re-check that used to sit here was dead code: a hint
    // turned away by the hold returns before `channel.shown` is written, so
    // this test could only ever report false. Acting on the channel is handled
    // where it actually happens -- the `skill_candidate*` handler deletes the
    // deferred entry, because that same handler clears the hint and so ends the
    // hold immediately.
    const outcome = hints.publish({
      agentId,
      signature: waiting.primary.signature,
      steps: waiting.primary.steps,
      text: waiting.text,
      pointer: waiting.pointer,
      kind: 'repeat'
    })
    if (outcome === 'published') {
      log(`deferred hint published for ${agentId}: ${renderSteps(waiting.primary.steps)}`)
    }
  }))

  // Count a real load of one of our skills.
  //
  // The skill tool is the only reliable signal that a skill was *used*: the
  // model reading a skill from the catalog does not touch the filesystem, so
  // no provider callback fires. Its argument is `{ name }`, delivered as a
  // JSON string rather than an object because `tool/call` carries the raw
  // streamed text.
  //
  // Counting happens at dispatch, not at result. Pairing a call with its
  // result would mean holding a map from `callId` to skill name and hoping the
  // result always arrives; an interrupted call would then silently drop a use,
  // and an under-count keeps a good skill `unverified` forever. A dispatch
  // that goes on to fail is rare — the name is checked against a file that
  // exists and is ours before anything is counted — so the error leans toward
  // one extra use rather than one missing.
  //
  // Deliberately not gated on `mode`. `mode` governs *detection and creation*:
  // whether the plugin may interrupt a session or add a skill. Bookkeeping of
  // skills that already exist is a different question, and a person who turned
  // hints off did not thereby stop using the skills they already approved.
  // Gating here would freeze every counter at whatever value it held when the
  // switch was flipped, which is worse than silence because `/skill-stats`
  // would keep reporting the stale numbers as if they were current.
  ctx.on('session/event', safe('usage', (session, event) => {
    if (event?.type !== 'tool/call') return
    if (event?.data?.name !== 'skill') return
    const skillName = readSkillArgument(event?.data?.arguments)
    if (typeof skillName !== 'string' || skillName.length === 0) return
    const agentId = session?.id
    const agent = service('agents')?.get?.(agentId)
    // Subagents are counted even though they are excluded from hints: unlike a
    // hint, which a subagent cannot act on because it must not write skills, a
    // load is a real load regardless of which agent performed it. Excluding
    // them here would systematically under-count exactly the delegated work
    // that makes a procedure worth codifying in the first place.
    return countUse({ name: skillName, agent, agentId: typeof agentId === 'string' ? agentId : undefined })
  }))

  // Track which skills' bytes each session has actually seen, for the
  // read-before-write guard on full rewrites. Two signals: the skill tool
  // (the host loads the SKILL.md into the conversation) and a file-read tool
  // whose argument names a SKILL.md. The substring probe keeps the parse off
  // the hot path: only arguments that mention the file are JSON-parsed.
  ctx.on('session/event', safe('skill reads', (session, event) => {
    if (event?.type !== 'tool/call') return
    const agentId = session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return
    if (event?.data?.name === 'skill') {
      const skillName = readSkillArgument(event?.data?.arguments)
      if (typeof skillName === 'string' && skillName.length > 0) markSkillRead(agentId, skillName)
      return
    }
    const args = event?.data?.arguments
    if (typeof args !== 'string' || args.includes(SKILL_FILE) === false) return
    let parsed
    try {
      parsed = JSON.parse(args)
    } catch {
      return
    }
    const path = typeof parsed?.path === 'string' ? parsed.path
      : typeof parsed?.file_path === 'string' ? parsed.file_path
      : typeof parsed?.filePath === 'string' ? parsed.filePath
      : ''
    const normalized = path.split('\\').join('/')
    if (normalized.endsWith(`/${SKILL_FILE}`) === false) return
    const segments = normalized.split('/')
    const skillName = segments[segments.length - 2]
    if (typeof skillName === 'string' && skillName.length > 0) markSkillRead(agentId, skillName)
  }))

  // Feed the post-load observation windows.
  //
  // A separate handler rather than another branch inside the transcript one:
  // that handler returns early on everything that is not a `tool/call`, and the
  // window needs `tool/result` and `turn/end` too. Splitting them keeps each
  // handler's early exit honest about what it consumes.
  ctx.on('session/event', safe('outcome', (session, event) => {
    const agentId = session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return
    const closed = outcomes.record(agentId, event)
    // At most one window can close per event: `record` only closes on the turn
    // boundary for its own agent.
    if (closed.length > 0) return recordOutcome(closed[0])
  }))

  // ---------------------------------------------------------- path rules --
  //
  // OpenHands-style `paths:` triggers: when a tool touches a file matching a
  // skill's globs, inject that skill once for the session. Matching itself is
  // pure memory work (cached compiled regexes against an in-memory index);
  // the only disk touches happen on the *first* activation of a skill, which
  // is bounded by the library size per session, not by event count.
  ctx.on('session/event', safe('path rules', (session, event) => {
    if (event?.type !== 'tool/call' && event?.type !== 'tool/result') return
    const agentId = session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return
    const agent = service('agents')?.get?.(agentId)
    const touched = touchedPathsOf(event, workspaceFor(agent))
    if (touched.length === 0) return
    return activatePathSkills(agentId, touched)
  }))

  /**
   * Activate every path-rule skill the touched files match, once per session.
   *
   * @param {string} agentId - the session.
   * @param {string[]} touched - workspace-relative POSIX paths.
   * @returns {Promise<void>}
   */
  async function activatePathSkills(agentId, touched) {
    const rules = await pathRules()
    if (rules.size === 0) return
    const seen = activatedPaths.get(agentId) ?? new Set()
    const newly = []
    for (const [name, patterns] of rules) {
      if (seen.has(name)) continue
      if (touched.some((path) => matchPathRules(patterns, path))) {
        seen.add(name)
        newly.push(name)
      }
    }
    activatedPaths.set(agentId, seen)
    if (newly.length === 0) return

    const at = new Date().toISOString()
    const lines = []
    for (const name of newly) {
      const parsed = await readSkillFile(join(rootFor(undefined), name, SKILL_FILE)).catch(() => undefined)
      const description = String(parsed?.data?.description ?? '')
      lines.push(`- \`${name}\`${description.length > 0 ? `: ${description}` : ''}`)
      await store.noteView({ name, at }).catch(() => undefined)
    }
    const note = [
      'Files this session touched match the `paths:` rules of these skills:',
      ...lines,
      'Load one with the `skill` tool if it fits the task at hand.'
    ].join('\n')
    const existing = pathNotes.get(agentId)
    pathNotes.set(agentId, existing === undefined ? note : `${existing}\n${lines.join('\n')}`)
    log(`paths: activated ${newly.join(', ')} for ${agentId}`)
  }

  // The injection rides exactly one prompt assembly: the next assistant
  // message means the model has read it, and keeping it longer would re-pay
  // for text every step.
  ctx.on('session/event', safe('paths clear', (session, event) => {
    if (event?.type !== 'assistant/message') return
    const agentId = session?.id
    if (typeof agentId === 'string') pathNotes.delete(agentId)
  }))

  // ------------------------------------------------------------ followup --
  //
  // The person's next message after a completed skill turn is the cheapest
  // quality signal available: "no, use pdftotext instead" is a correction no
  // mechanical outcome can see. It is captured as a ledger row only — no
  // automatic verdict, because a followup is not necessarily a complaint.
  ctx.on('session/event', safe('followup', (session, event) => {
    const agentId = session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return

    if (event?.type === 'turn/end' && event?.data?.reason?.kind === 'completed') {
      const use = lastSkillUse.get(agentId)
      lastSkillUse.delete(agentId)
      if (use !== undefined && Date.now() - use.at <= FOLLOWUP_WINDOW_MS) {
        followupWatch.set(agentId, { at: Date.now(), skill: use.name })
      }
      return
    }
    if (event?.type !== 'user/message' || event?.data?.source?.kind !== 'user') return
    const watch = followupWatch.get(agentId)
    if (watch === undefined) return
    followupWatch.delete(agentId)
    if (Date.now() - watch.at > FOLLOWUP_WINDOW_MS) return
    const text = Array.isArray(event?.data?.content)
      ? event.data.content.filter((block) => block?.type === 'text').map((block) => String(block.text ?? '')).join(' ')
      : ''
    if (text.trim().length === 0) return
    return store.record({
      at: new Date().toISOString(),
      actor: 'user',
      action: 'followup',
      skill: watch.skill,
      sessionId: agentId,
      evidence: text.slice(0, 500)
    })
  }))

  // ------------------------------------------------------------- catalog --
  //
  // Shorten the skill catalog the host publishes each step.
  //
  // The host (`@deepseek-ai/dsh-tool-skill`) renders every model-invocable
  // skill into one durable message and republishes the whole list whenever any
  // name or description changes. Nothing in that path is bounded by relevance:
  // a 500-skill library costs ~31K tokens before the conversation says
  // anything, and a second complete copy for each later change.
  //
  // This handler runs *after* the host built the message (`{prepend: true}`
  // means it is called first, and `await next()` reaches the host's own
  // handlers). Rewriting before `next()` would do nothing: the message does not
  // exist yet.
  //
  // Only `content[0].text` is rewritten. `source.entries` must stay byte-identical
  // to what the host recorded: the host decides whether to republish by hashing
  // `[name, description]` from the registry and comparing it against the entries
  // on the newest visible catalog event. Editing the entries would make the next
  // step's digest disagree with the log, and the host would then append a fresh
  // catalog on every single step.
  //
  // `registry.json` is read through a short-lived cache. A read per step would
  // be a disk hit on the critical path of every model turn, and the only fields
  // consulted are pins and use counts, which a person changes by hand at most a
  // few times a session.
  let registryCache = { at: 0, value: {} }
  const REGISTRY_TTL_MS = 5000
  async function registryForCatalog() {
    const now = Date.now()
    if (now - registryCache.at < REGISTRY_TTL_MS) return registryCache.value
    const value = await store.loadRegistry().catch(() => ({}))
    registryCache = { at: now, value }
    return value
  }

  if (config.catalogEnabled) {
    // Not wrapped in `safe()`: that helper is for fire-and-forget listeners and
    // discards the return value, which for a waterfall handler would replace the
    // step's decision with `undefined` and break the turn. The guard here is
    // narrower instead — the host's own `next()` is allowed to throw, and only
    // this plugin's rewriting is caught.
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      try {
        const messages = decision?.messages
        if (!Array.isArray(messages)) return decision
        const catalogs = findCatalogMessages(messages)
        if (catalogs.length === 0) return decision

        const agent = payload?.agent
        const agentId = sessionIdFor(agent)
        // Path-rule skills are injected on file touches, so they do not spend
        // catalog slots. Read the cached index only — building it here would
        // put disk reads on the step's critical path.
        const exclude = new Set((pathRuleIndex ?? new Map()).keys())
        const key = `${catalogs.map(catalogEntriesKey).join('\u0000')}\u0001${[...exclude].sort().join(',')}`

        // Session freeze: while the library and the exclude set are unchanged,
        // reuse the first frame's rewritten bytes verbatim. Counter drift and
        // session loads must not reshape the catalog mid-session — that is
        // what breaks the prefix cache the shrink exists to protect.
        const frozen = frozenCatalogs.get(agentId)
        if (frozen !== undefined && frozen.key === key && catalogs.every((catalog) => frozen.rewrites.has(catalog))) {
          const replaced = messages.map((message) => frozen.rewrites.get(message) ?? message)
          return { ...decision, messages: replaced }
        }

        const registry = await registryForCatalog()
        const rewrites = new Map()
        const totals = { entries: 0, namesOnly: false, before: 0, after: 0 }
        for (const catalog of catalogs) {
          const outcome = shrinkCatalog({
            message: catalog,
            registry,
            sessionUsed: usedInSession.get(agentId),
            options: {
              shrinkChars: config.catalogShrinkChars,
              frequentUses: config.catalogFrequentUses,
              fullListBelow: config.catalogFullListBelow,
              sessionAware: config.catalogSessionAware,
              exclude
            }
          })
          rewrites.set(catalog, outcome === undefined ? catalog : outcome.message)
          if (outcome === undefined) continue
          // Summed, not assigned: a session can carry more than one catalog
          // message, and reporting only the last one's entry count would make the
          // log line describe a catalog that is not the one the model sees.
          totals.entries += outcome.stats.entries
          totals.namesOnly = totals.namesOnly || outcome.stats.namesOnly
          totals.before += outcome.stats.before
          totals.after += outcome.stats.after
        }
        frozenCatalogs.set(agentId, { key, rewrites })
        if (totals.entries === 0) return decision

        const replaced = messages.map((message) => rewrites.get(message) ?? message)
        if (totals.before > totals.after) {
          const { entries, namesOnly, before, after } = totals
          log(`catalog: ${entries} skill(s)${namesOnly ? ' (names only)' : ''}, ${before} → ${after} chars`)
        }
        return { ...decision, messages: replaced }
      } catch (error) {
        log(`catalog: ignored ${error?.message ?? error}`)
        return decision
      }
    }, { prepend: true })
  }

  // ------------------------------------------------------- market approval --

  /**
   * Bundles downloaded by the gate, waiting for the approved call to write them.
   *
   * Keyed by `callId` so the bytes a person approved are the bytes that land on
   * disk. Without this the gate would show one fetch and `execute` would perform
   * another: the market could serve a different bundle, and the approval would
   * have been given for something that was never installed. Bounded because a
   * bundle is held in memory and a denied install never comes back to claim it.
   */
  const approvedBundles = new Map()
  const MAX_APPROVED_BUNDLES = 4

  /**
   * The fetch used for market calls.
   *
   * Read from `globalThis` at call time rather than captured at apply time, so a
   * test can substitute it and a host that patches the global still takes effect.
   * @returns {Function} the fetch implementation.
   */
  const marketFetch = () => globalThis.fetch

  /**
   * Ask the human before an external skill is written to disk.
   *
   * The approval seam is the host's, not ours: returning `{ kind: 'ask' }` from
   * `tools/pre-execute` makes `dsh-tools` route the decision through
   * `ctx.get('approval').request(...)`, where only `'allowed-once'` proceeds and
   * a `'never'` policy rejects without asking. A `confirm: true` argument would
   * be worthless here — the model writes its own arguments, so a model-authored
   * confirmation confirms nothing. This handler is the gate, and it is the only
   * one: `installMarketSkill` deliberately has no check of its own, so there is
   * exactly one place to audit.
   *
   * The download happens *here*, before the question is asked, for the same
   * reason: an approval that names only an id asks the person to trust a bundle
   * they have not seen. Fetching first means the question can list the files and
   * call out the executables, and the cached bundle means the answer applies to
   * exactly those bytes.
   *
   * Nothing else is gated. Search and preview are read-only network calls, and
   * asking permission to look something up would train the person to approve
   * without reading.
   */
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec?.name !== 'skill_market_install') return next()
    const raw = exec.arguments?.id
    const id = typeof raw === 'string' ? raw.trim() : ''
    // Validated before the download, not after: `id` becomes a URL path segment,
    // and the rejection message is the only thing the person sees for a bad call.
    if (!isValidMarketId(id)) {
      return {
        kind: 'deny',
        reason: `"${id === '' ? '(no id)' : id}" is not a market id of the form owner/repo/skill, so nothing was installed.`
      }
    }
    const requested = typeof exec.arguments?.name === 'string' ? exec.arguments.name.trim() : ''
    const name = requested === '' ? id.split('/')[2].toLowerCase() : requested
    // Before the download, like the id: the name is derivable from the id alone,
    // so a call that cannot possibly install must not cost a megabyte of network.
    if (!SKILL_NAME.test(name)) {
      return {
        kind: 'deny',
        reason: `"${name}" is not a valid skill name. Use kebab-case: lowercase letters, digits and single hyphens. Nothing was installed.`
      }
    }
    // An approval that cannot be given is a denial, and it is knowable before
    // asking. Under the "never" policy the host rejects every request without
    // consulting anyone, so downloading first would spend a real request and
    // cache a megabyte that is discarded for certain.
    const policy = service('approval')?.effectivePolicy?.(exec?.agent?.session)
    if (policy === 'never') {
      return {
        kind: 'deny',
        reason: `Approval prompts are disabled in this session, so installing "${id}" cannot be approved. Nothing was installed.`
      }
    }
    let bundle
    try {
      bundle = await fetchMarketBundle({ id, fetch: marketFetch() })
    } catch (error) {
      // Denied rather than asked: there is nothing to approve when the bundle
      // could not be read, and asking would let a person approve an install that
      // is guaranteed to fail afterwards.
      return {
        kind: 'deny',
        reason: `Could not download "${id}", so nothing was installed: ${error instanceof Error ? error.message : String(error)}`
      }
    }
    if (exec.callId !== undefined) {
      // Oldest first: a Map preserves insertion order, and a stale entry is one
      // whose call was denied or abandoned.
      while (approvedBundles.size >= MAX_APPROVED_BUNDLES) {
        const oldest = approvedBundles.keys().next()
        if (oldest.done === true) break
        approvedBundles.delete(oldest.value)
      }
      approvedBundles.set(exec.callId, bundle)
    }
    const executables = bundle.files.filter((file) => /\.(py|sh|ps1|js|mjs|rb|pl|exe|dll)$/i.test(file.path))
    const lines = [
      `Install ${id} as \`${name}\`? It writes ${bundle.files.length} file(s) to your skill directory:`,
      ...bundle.files.slice(0, 20).map((file) => `  ${file.path} (${file.bytes} bytes)`),
      ...(bundle.files.length > 20 ? [`  …and ${bundle.files.length - 20} more`] : [])
    ]
    if (executables.length > 0) {
      lines.push('', `It ships ${executables.length} executable file(s): ${executables.map((file) => file.path).join(', ')}`)
    }
    if (bundle.dropped.length > 0) {
      lines.push('', `${bundle.dropped.length} file(s) with unsafe paths will be skipped: ${bundle.dropped.join(', ')}`)
    }
    return {
      kind: 'ask',
      reason: `install the market skill "${id}" as \`${name}\` into the local skill library`,
      displayReason: lines.join('\n')
    }
  }, { prepend: true })

  /**
   * Hand the approved bundle to the install tool, or `undefined` when absent.
   *
   * Taking the entry out makes the approval single-use: a second write from the
   * same call cannot reuse bytes a person approved once.
   * @param {string} callId - the tool call id the gate keyed the bundle under.
   * @returns {object | undefined} the bundle the person approved.
   */
  function takeApprovedBundle(callId) {
    if (callId === undefined) return undefined
    const bundle = approvedBundles.get(callId)
    approvedBundles.delete(callId)
    return bundle
  }

  // ------------------------------------------------------------ workflows --

  /**
   * Write a skill file, refusing to overwrite anything this plugin does not own.
   *
   * The ownership check is repeated here rather than trusted from the caller:
   * approval is reachable from two entry points (tool and command), and the
   * fence is the one invariant that must not depend on either of them.
   *
   * @param {object} input - write request.
   * @param {string} input.path - absolute path to the SKILL.md.
   * @param {string} input.name - skill name.
   * @param {string} input.description - routing description.
   * @param {string} input.body - instructions.
   * @param {string} [input.whenToUse] - optional routing hint.
   * @param {string[]} [input.paths] - gitignore-style globs for path-triggered loading.
   * @param {Record<string, string|number>} input.state - lifecycle fields.
   * @returns {Promise<void>}
   */
  async function writeSkill(input) {
    const rendered = renderSkillFile({
      name: input.name,
      description: input.description,
      whenToUse: input.whenToUse,
      body: input.body,
      paths: input.paths,
      state: input.state
    })
    await mkdir(dirname(input.path), { recursive: true })

    // Everything below guards one property: the bytes land in a regular file
    // inside the skill root, and that file is ours to replace.
    //
    // `lstat` refuses a symlinked SKILL.md: without it, writing "through" a link
    // that appeared after the ownership check would rewrite whatever it points
    // at — and the ownership check reads the target, so it would happily agree.
    // `nlink !== 1` refuses a hard link for the same reason: the file we would
    // overwrite has another name elsewhere.
    const check = async (path) => {
      const info = await lstat(path)
      if (info.isSymbolicLink()) throw new Error(`refusing to write ${path}: it is a symbolic link`)
      if (!info.isFile()) throw new Error(`refusing to write ${path}: it is not a regular file`)
      if (info.nlink !== 1) throw new Error(`refusing to write ${path}: it has ${info.nlink} hard links`)
      return info
    }

    let created = false
    try {
      await check(input.path)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      // `wx` makes the "create, never clobber" intent atomic: the O_EXCL open
      // either produces a new file or fails because one appeared meanwhile.
      await writeFile(input.path, rendered, { encoding: 'utf8', flag: 'wx' })
      created = true
    }
    if (created) return

    // Validate and overwrite through one descriptor. Re-checking the path and
    // then writing by name is a time-of-check/time-of-use gap: the entry can be
    // swapped for a link between the two calls, and the check passes for the
    // old inode while the write lands on the new one.
    const handle = await open(input.path, 'r+')
    try {
      const info = await handle.stat()
      if (!info.isFile()) throw new Error(`refusing to write ${input.path}: it is not a regular file`)
      if (info.nlink !== 1) throw new Error(`refusing to write ${input.path}: it has ${info.nlink} hard links`)
      const current = await handle.readFile({ encoding: 'utf8' })
      const existing = parseFrontmatter(current)
      if (existing.data?.['evolved-by'] !== OWNER_MARKER) {
        throw new Error(`refusing to overwrite ${input.path}: it was not written by this plugin`)
      }
      await handle.truncate(0)
      // Write from an explicit offset 0. Two traps live here:
      //   * `FileHandle.writeFile` continues from the descriptor's current
      //     offset, and reading the old contents left it at the old end of
      //     file. Truncating does not rewind it, so the new text lands after
      //     `current.length` bytes of NUL padding.
      //   * Passing `{ position: 0 }` to `writeFile` does not help: the option
      //     is silently ignored and the same padding appears.
      // `write` with an explicit position is the call that actually honours it.
      // A single `write` may be short, so loop until the buffer is drained.
      const bytes = Buffer.from(rendered, 'utf8')
      let offset = 0
      while (offset < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, offset)
        if (bytesWritten <= 0) throw new Error(`refusing to write ${input.path}: the write stalled`)
        offset += bytesWritten
      }
    } finally {
      await handle.close()
    }
  }


  /**
   * Record one load of a skill this plugin manages.
   *
   * Ownership is checked against the file, not the registry: a name that is
   * not ours must never be counted, and a registry-only check would let a
   * model inflate a counter by naming somebody else's skill.
   *
   * @param {object} input - the load.
   * @param {string} input.name - the skill name.
   * @param {any} [input.agent] - the loading agent.
   * @param {string} [input.agentId] - the loading session id.
   * @returns {Promise<void>}
   */
  async function countUse(input) {
    // Recorded before the ownership check: the catalog rewrite cares whether
    // the model loaded a skill at all, and an externally installed skill has no
    // `OWNER_MARKER` to pass the check below. Restricting this to our own
    // skills would leave exactly the imported half of a large library always
    // truncated, which is the half a person is least able to judge by name.
    if (typeof input.agentId === 'string') {
      const names = usedInSession.get(input.agentId) ?? new Set()
      names.add(input.name)
      usedInSession.set(input.agentId, names)
      lastSkillUse.set(input.agentId, { at: Date.now(), name: input.name })
    }
    const root = rootFor(input.agent)
    const path = join(root, input.name, SKILL_FILE)
    const parsed = await readSkillFile(path).catch(() => undefined)
    if (parsed === undefined || !parsed.owned) return
    const now = new Date().toISOString()
    // Open the observation window before the counter is written. Only owned
    // skills are observed: an external skill is not something this plugin
    // proposed, revised or can invert, so a row describing its aftermath would
    // add volume without adding a decision. It also keeps the ledger's
    // `skill_result` rows comparable to the `skill_used` rows above them.
    //
    // A load with no session id cannot be attributed to a later turn, so it is
    // not observed at all. Keying a window on `undefined` would make every
    // anonymous load share one window and report the union of their aftermaths.
    //
    // `outcomeTurns: 0` means observation is off. It is checked here rather than
    // inside the window because the window's default is "two turns", and a zero
    // that fell through to that default would silently turn the feature on.
    if (typeof input.agentId === 'string' && config.outcomeTurns > 0) {
      const displaced = outcomes.begin({
        skill: input.name,
        agentId: input.agentId,
        at: now,
        turns: config.outcomeTurns
      })
      if (displaced !== undefined) await recordOutcome(displaced)
    }
    const state = readState(parsed.data)
    const updated = await store.noteUse({
      name: input.name,
      sessionId: input.agentId,
      at: now,
      fallback: {
        stage: state.stage,
        created: state.created,
        uses: state.uses,
        helpful: state.helpful,
        harmful: state.harmful
      }
    })
    // The counter lives in two places: `registry.json` (fast reads) and the
    // skill file's frontmatter (survives a lost registry). They are written
    // separately, so the file is only rewritten when the stage actually moves —
    // otherwise a hot skill would take a full rewrite on every single load.
    const decided = await applyLifecycle({ name: input.name, root, parsed, state: updated })
    if (decided.changed) log(`usage: ${input.name} → ${decided.stage} after ${updated.uses} uses`)
  }

  /**
   * Write a closed observation window to the ledger.
   *
   * A distinct action (`skill_result`) rather than a field on `skill_used`:
   * the two lines are written minutes and sometimes sessions apart, and a
   * single mutable row would have to be rewritten in place — which an
   * append-only ledger cannot do. Two rows joined by `skill` and `sessionId`
   * also survive the case where the window never closes at all, and the reader
   * can see that absence for what it is.
   *
   * @param {object} record - the window's `finish()` output.
   * @returns {Promise<void>}
   */
  async function recordOutcome(record) {
    await store.record({
      at: record.closedAt,
      actor: 'system',
      action: 'skill_result',
      skill: record.skill,
      sessionId: record.sessionId,
      outcome: record.outcome,
      turnsObserved: record.turnsObserved,
      calls: record.calls,
      failures: record.failures,
      retries: record.retries,
      abandonedTurns: record.abandonedTurns,
      failedTools: record.failedTools,
      openedAt: record.openedAt
    })

    // Read the result back into the lifecycle. The ledger row alone was the
    // old dead end: written, never read, so a skill that broke every turn
    // still promoted on load count. The grading guards (blast radius, harm
    // override margin) live in `scoreImplicitOutcome`; the idempotency key
    // makes re-settling the same window a no-op.
    const root = rootFor(undefined)
    const parsed = await readSkillFile(join(root, record.skill, SKILL_FILE)).catch(() => undefined)
    if (parsed === undefined || !parsed.owned) return
    const registry = await store.loadRegistry().catch(() => ({}))
    const graded = scoreImplicitOutcome(record.outcome, {
      skillsUsedCount: usedInSession.get(record.sessionId)?.size ?? 1,
      record: registry[record.skill],
      now: new Date()
    })
    if (graded === undefined) return
    const updated = await store.noteFeedback({
      name: record.skill,
      verdict: graded.verdict,
      at: record.closedAt,
      note: graded.reason,
      source: 'outcome',
      weight: graded.weight,
      key: `outcome:${record.sessionId}:${record.openedAt}`,
      fallback: readState(parsed.data)
    })
    if (updated === undefined) return
    const decided = await applyLifecycle({ name: record.skill, root, parsed, state: updated })
    if (decided.changed) log(`outcome: ${record.skill} → ${decided.stage} after ${record.outcome}`)
    emitChange()
  }

  /**
   * Apply the lifecycle decision to one skill, rewriting its file if the
   * stage changed.
   *
   * @param {object} input - lifecycle input.
   * @param {string} input.name - skill name.
   * @param {string} input.root - skill root.
   * @param {{data: Record<string, string>, body: string, owned: boolean}} input.parsed - the parsed file.
   * @param {object} input.state - the updated lifecycle state.
   * @returns {Promise<{stage: string, changed: boolean}>} the outcome.
   */
  async function applyLifecycle(input) {
    // Everything below runs inside one critical section. The caller has already
    // written its counters under the registry lock, but the *decision* and the
    // file rewrite used to happen in two later, separate steps: two feedback
    // reports landing together could both decide from their own snapshot and
    // then write the file in the reverse order to the registry, leaving the
    // durable copy (the file, which the next load rebuilds from) one use behind.
    return store.serialize(async () => {
      // Read the live row rather than trusting the caller's snapshot: a
      // concurrent report may have reached a threshold this one does not know
      // about. Counters only move forward, so the larger number is the truth.
      const registry = await store.loadRegistry()
      const live = registry[input.name] ?? {}
      const state = {
        ...input.state,
        uses: Math.max(Number(live.uses ?? 0), Number(input.state.uses ?? 0)),
        helpful: Math.max(Number(live.helpful ?? 0), Number(input.state.helpful ?? 0)),
        harmful: Math.max(Number(live.harmful ?? 0), Number(input.state.harmful ?? 0)),
        feedbackEvents: live.feedbackEvents ?? input.state.feedbackEvents
      }
      const now = new Date()
      const locked = live.locked === true

      // Inversion is decided on *decayed* evidence, not raw counts: a single
      // ancient harmful report must not condemn a skill forever, and a pinned
      // or locked skill is a person's explicit decision that no automatic
      // judgement may overrule. The legacy raw-count inversion in `decideStage`
      // is disabled here (Infinity) so exactly one code path owns the trigger.
      const decayed = decayedFeedback(state, now)
      const shouldInvert = !locked && live.pinned !== true &&
        decayed.harmful >= config.invertAfterHarmful &&
        decayed.harmful > decayed.helpful * 2
      const decision = decideStage({
        state,
        promoteAfterUses: config.promoteAfterUses,
        invertAfterHarmful: Number.POSITIVE_INFINITY,
        staleAfterDays: config.staleAfterDays,
        now
      })
      let stage = decision.stage
      let changed = decision.changed
      let reason = decision.reason
      if (shouldInvert && stage !== 'inverted') {
        stage = 'inverted'
        changed = true
        reason = `decayed harmful ${decayed.harmful.toFixed(2)} reached ${config.invertAfterHarmful} and more than doubles decayed helpful ${decayed.helpful.toFixed(2)}`
      }
      if (locked) {
        stage = String(state.stage ?? 'unverified')
        changed = false
        reason = 'locked skills keep their stage'
      }
      // The caller's state is the lifecycle counters, which do not include the
      // identity fields. Rebuilding the frontmatter from it alone would blank
      // `evolved-id` and `evolved-evidence` on every rewrite, so the file's own
      // values are merged back in underneath.
      const onFile = readState(input.parsed.data)
      const next = {
        ...onFile,
        ...state,
        id: state.id ?? onFile.id,
        created: state.created ?? onFile.created,
        evidence: state.evidence ?? onFile.evidence,
        stage
      }
      // The file is the durable copy of the counters: if `registry.json` is lost,
      // this is what the next load rebuilds from. Writing it only when the stage
      // moves would leave every use between two promotions uncounted on disk, so
      // a lost registry would silently rewind the counter to its last boundary —
      // exactly the evidence the promotion decision depends on.
      const countersMoved =
        onFile.uses !== Number(next.uses ?? 0) ||
        onFile.helpful !== Number(next.helpful ?? 0) ||
        onFile.harmful !== Number(next.harmful ?? 0) ||
        onFile.validated !== String(next.validated ?? '')
      if (!changed && !countersMoved) return { stage, changed: false }

      const path = join(input.root, input.name, SKILL_FILE)
      const body = stage === 'inverted'
        ? invertBody({ name: input.name, originalBody: input.parsed.body, harmful: Number(next.harmful ?? 0) })
        : input.parsed.body
      // An inversion rewrites the body, so it must be undoable: capture the
      // bytes on both sides into the content-addressed ledger. Telemetry, not
      // a gate — a ledger failure loses the undo, never the rewrite.
      const recordInversion = changed && stage === 'inverted'
      let ledgerBefore = []
      if (recordInversion) {
        try {
          ledgerBefore = await skillLedger.snapshot(input.root, [path])
        } catch (error) {
          log(`ledger: could not capture ${input.name} before inversion: ${error?.message ?? error}`)
        }
      }
      try {
        await writeSkill({
          path,
          name: input.name,
          description: input.parsed.data.description ?? input.name,
          whenToUse: input.parsed.data['when-to-use'],
          body,
          paths: readPaths(input.parsed.data),
          state: stateToFrontmatter(next)
        })
      } catch (error) {
        log(`lifecycle: failed to rewrite ${input.name}: ${error?.message ?? error}`)
        return { stage: state.stage ?? 'unverified', changed: false }
      }
      if (recordInversion) {
        try {
          const after = await skillLedger.snapshot(input.root, [path])
          await skillLedger.append({ actor: 'system', action: 'invert', skill: input.name, reason, before: ledgerBefore, after })
        } catch (error) {
          log(`ledger: could not record inversion of ${input.name}: ${error?.message ?? error}`)
        }
        invalidatePathRules()
      }
      // The registry is the read path for every other surface, so a stage that
      // only reached the file would be reported as the old one by `/skill-stats`
      // until something else happened to rewrite it. Spread the live row so
      // flags this write does not own (`pinned`/`demoted`) survive it.
      // `deprecated` is expressed by the maturity field in ranking and display;
      // it must never forge the user's manual `demoted` flag.
      await store.mutateRegistryWithin(async (current) => {
        const known = current[input.name] ?? {}
        current[input.name] = {
          ...known,
          name: input.name,
          stage,
          created: next.created,
          uses: Number(next.uses ?? 0),
          helpful: Number(next.helpful ?? 0),
          harmful: Number(next.harmful ?? 0),
          validated: next.validated
        }
        return { registry: current, result: undefined }
      })
      if (changed) {
        log(`lifecycle: ${input.name} → ${stage} (${reason})`)
        await store.recordWithin({
          at: new Date().toISOString(),
          actor: 'curator',
          action: stage,
          skill: input.name,
          evidence: reason
        })
      }
      return { stage, changed }
    })
  }

  /**
   * Move one candidate out of the queue and into the skill root.
   *
   * Approval is `stage → replay`: the person approved an immutable payload
   * (body, or an anchored patch plus its preview diff), and this function
   * replays exactly that payload against the current disk. There is no second
   * model step — the old `confirm` handshake staged rows that nothing ever
   * finalised, and 60% of them expired. `config.approvalMode` is accepted for
   * compatibility but no longer changes the flow.
   *
   * A revision carries its base forward: the lifecycle record survives an edit,
   * because resetting uses and harmful counts on every change would erase the
   * evidence that says whether the skill is worth keeping at all.
   *
   * @param {object} input - approval input.
   * @param {object} input.candidate - the queued candidate.
   * @param {any} [input.agent] - the approving agent.
   * @returns {Promise<{ok: boolean, applied?: boolean, path?: string, kind?: string, ledgerEntryId?: string, code?: string, error?: string}>} the outcome.
   */
  async function approve(input) {
    const candidate = input.candidate
    const now = new Date().toISOString()

    // Approving an already-applied row is a no-op success: the panel can
    // retry after a dropped response without writing the file twice.
    if (candidate.stage === 'applied') {
      return {
        ok: true,
        applied: true,
        kind: candidate.kind,
        path: join(rootFor(input.agent), candidate.name, SKILL_FILE),
        ledgerEntryId: candidate.ledgerEntryId
      }
    }

    if (candidate.stale !== undefined && candidate.stale !== null) {
      return { ok: false, code: 'stale', error: `this candidate is ${describeStale(candidate.stale)}; regenerate it before approving` }
    }

    const registry = await store.loadRegistry().catch(() => ({}))
    if (registry[candidate.name]?.locked === true) {
      return { ok: false, code: 'locked', error: `"${candidate.name}" is locked; unlock it before approving a write` }
    }

    // The verdict above came from `loadQueue`, which may have been served from
    // the cache a moment ago. That is fine for drawing a dialog and not fine
    // for writing a file: two things can change without touching
    // `candidates.json` — the session can disappear, and a skill can appear
    // under this name in the catalog — and both of them make this approval
    // unsafe. So one candidate gets one fresh probe right before it acts. It
    // costs a single listing per approval, which nobody can feel, and it is
    // the only place where the cost of being wrong is a file.
    //
    // A probe that throws is not an answer, and here an unanswered question is
    // a refusal: `probeSkill` throws for every read failure other than "absent",
    // precisely so this catch can turn an unreadable catalog into "could not
    // verify" instead of into a green light over a file that may be there.
    const verdict = await probeBeforeWrite(candidate)
    if (verdict.conflict !== undefined) {
      return { ok: false, code: 'conflict', error: verdict.conflict }
    }
    if (verdict.stale !== undefined) {
      return { ok: false, code: 'stale', error: `this candidate is ${describeStale(verdict.stale)}; regenerate it before approving` }
    }

    return writeApproved({ candidate, agent: input.agent, now })
  }

  /**
   * Write a candidate that has been approved, replaying its immutable payload.
   *
   * @param {object} input - write input.
   * @param {object} input.candidate - the approved candidate.
   * @param {any} [input.agent] - the approving agent.
   * @param {string} input.now - ISO timestamp.
   * @returns {Promise<{ok: boolean, applied?: boolean, path?: string, kind?: string, ledgerEntryId?: string, code?: string, error?: string}>} the outcome.
   */
  async function writeApproved(input) {
    return store.serialize(() => writeApprovedWithin(input))
  }

  /**
   * The body of {@link writeApproved}, called with the lock already held.
   *
   * @param {object} input - write input.
   * @returns {Promise<{ok: boolean, applied?: boolean, path?: string, kind?: string, ledgerEntryId?: string, code?: string, error?: string}>} the outcome.
   */
  async function writeApprovedWithin(input) {
    const candidate = input.candidate
    // Re-read the row under the lock: two approvals can both pass the outer
    // `stage === 'applied'` check before either writes. The second one must
    // succeed idempotently here — replaying the patch again would run against
    // the file the first just wrote, fail the trim-equality check, and mark a
    // successful row `failed` with a duplicate ledger entry.
    const queue = await store.loadCandidates()
    const currentRow = queue.find((entry) => entry.id === candidate.id)
    if (currentRow?.stage === 'applied') {
      return {
        ok: true,
        applied: true,
        alreadyApplied: true,
        kind: currentRow.kind,
        path: join(rootFor(input.agent), currentRow.name, SKILL_FILE),
        ledgerEntryId: currentRow.ledgerEntryId
      }
    }
    // The registry read is inside the critical section because the counters it
    // supplies are written back below; reading it outside would let a feedback
    // collected in between be overwritten with the older number.
    const registry = await store.loadRegistry()
    const liveRow = registry[candidate.name] ?? {}
    if (liveRow.locked === true) {
      return { ok: false, code: 'locked', error: `"${candidate.name}" is locked; unlock it before approving a write` }
    }
    const previous = candidate.kind === 'update' ? liveRow : {}
    const base = candidate.base ?? {}
    const now = input.now
    const root = rootFor(input.agent)
    const path = join(root, candidate.name, SKILL_FILE)

    /**
     * Mark the queue row settled instead of deleting it: the panel's state
     * machine and the undo button read `stage`/`finalAt`/`ledgerEntryId` from
     * the row, and a filtered-out row would leave the UI guessing.
     *
     * @param {'applied'|'failed'} stage - the settlement.
     * @param {object} extra - fields to merge onto the row.
     * @returns {Promise<void>}
     */
    const settle = async (stage, extra) => {
      await store.mutateCandidatesWithin(async (current) => {
        const index = current.findIndex((entry) => entry.id === candidate.id)
        if (index === -1) return { result: undefined }
        const next = current.slice()
        next[index] = { ...next[index], stage, approvedAt: next[index].approvedAt ?? now, finalAt: now, ...extra }
        // Keep the newest settled rows for undo; older history lives in the
        // ledger, not in the queue file every read annotates.
        const settled = next.filter((entry) => (entry.stage ?? 'pending') !== 'pending')
        if (settled.length <= SETTLED_ROWS_CAP) return { candidates: next, result: undefined }
        const drop = new Set(settled.slice(0, settled.length - SETTLED_ROWS_CAP).map((entry) => entry.id))
        return { candidates: next.filter((entry) => !drop.has(entry.id)), result: undefined }
      })
    }

    // Patch replay: run the approved anchor against the *current* file with
    // the same matcher the preview used, and refuse when the result no longer
    // equals the approved text. Preview === Replay is the contract; a file
    // that drifted since approval must go back for another look, not take a
    // patch nobody saw the effect of.
    let body = candidate.body
    const existing = await readSkillFile(path).catch(() => undefined)
    if (candidate.operation === 'patch') {
      if (existing === undefined) {
        const error = `the base file for "${candidate.name}" is missing or unreadable; the approved patch has nothing to apply to`
        await settle('failed', { error })
        return { ok: false, code: 'patch-mismatch', error }
      }
      if (!existing.owned) {
        const error = `refusing to patch ${path}: it was not written by this plugin`
        await settle('failed', { error })
        return { ok: false, code: 'refused', error }
      }
      let replayed
      try {
        replayed = applyPatchedText(existing.body, candidate.oldText, candidate.newText)
      } catch (error) {
        const message = `the approved patch no longer applies to "${candidate.name}": ${error?.message ?? error}`
        await settle('failed', { error: message })
        return { ok: false, code: 'patch-mismatch', error: message }
      }
      if (replayed.trim() !== String(candidate.body ?? '').trim()) {
        const error = `"${candidate.name}" changed since approval; replaying the approved patch no longer produces the approved text. Submit it again.`
        await settle('failed', { error })
        return { ok: false, code: 'patch-mismatch', error }
      }
      body = replayed
    }
    // A revision that does not restate `paths:` keeps the file's own rules;
    // dropping them here would silently disarm a path-triggered skill.
    const paths = Array.isArray(candidate.paths) ? candidate.paths : (existing === undefined ? undefined : readPaths(existing.data))

    const state = candidate.kind === 'update'
      ? {
          // `||`, not `??`, for the string fields: `readState` reports a blank
          // frontmatter value as `''`, so `base.id ?? previous.id` keeps `''`
          // and writes a skill whose identity is empty. Numbers below keep `??`
          // because `0` is a value, not an absence.
          id: base.id || previous.id || candidate.id,
          // Same rule as the counters below: the live row wins. A revision that
          // proposed while the skill was `unverified` must not drag a skill that
          // was promoted in the meantime back down to `unverified`.
          stage: previous.stage || base.stage || 'unverified',
          created: base.created || previous.created || candidate.createdAt,
          // The registry is the live record; `base` is the snapshot the proposal
          // saw. Preferring the base rolled feedback collected between proposal
          // and approval back to the older number.
          uses: Number(previous.uses ?? base.uses ?? 0),
          helpful: Number(previous.helpful ?? base.helpful ?? 0),
          harmful: Number(previous.harmful ?? base.harmful ?? 0),
          validated: now,
          evidence: candidate.evidence.map((entry) => entry.quote).join(' | ').slice(0, 500)
        }
      : {
          id: candidate.id,
          // A creation may start `active` only when the cross-session scan
          // found two independent supporting sessions and no contradiction;
          // every other verdict keeps the normal use-based promotion path.
          stage: candidate.crossSessionEvidence?.suggestedInitialStage === 'active' ? 'active' : 'unverified',
          created: candidate.createdAt,
          uses: 0,
          helpful: 0,
          harmful: 0,
          validated: now,
          evidence: candidate.evidence.map((entry) => entry.quote).join(' | ').slice(0, 500)
        }

    // Content-addressed capture on both sides of the write. Telemetry, not a
    // gate: a ledger failure loses the undo entry, never the approved write.
    let ledgerBefore = []
    try {
      ledgerBefore = await skillLedger.snapshot(root, [path])
    } catch (error) {
      log(`ledger: could not capture ${candidate.name} before write: ${error?.message ?? error}`)
    }
    try {
      await writeSkill({
        path,
        name: candidate.name,
        description: candidate.description,
        whenToUse: candidate.whenToUse,
        body,
        paths,
        state: stateToFrontmatter(state)
      })
    } catch (error) {
      const message = error?.message ?? String(error)
      await settle('failed', { error: message })
      return { ok: false, code: 'write-failed', error: message }
    }
    let ledgerEntryId
    try {
      const after = await skillLedger.snapshot(root, [path])
      const entry = await skillLedger.append({
        actor: candidate.kind === 'update' ? 'model' : 'user',
        action: candidate.operation === 'patch' ? 'patch' : candidate.kind === 'update' ? 'revise' : 'create',
        skill: candidate.name,
        before: ledgerBefore,
        after
      })
      ledgerEntryId = entry.id
    } catch (error) {
      log(`ledger: could not record write of ${candidate.name}: ${error?.message ?? error}`)
    }
    invalidatePathRules()

    await store.mutateRegistryWithin(async (current) => {
      // Spread the existing row so flags this write does not own survive it.
      // The literal object that used to be here listed seven fields and so
      // silently erased `pinned` / `demoted` — a person's only manual signal —
      // on every revision.
      const known = current[candidate.name] ?? {}
      const revised = candidate.kind === 'update' ? 1 : 0
      const next = {
        ...known,
        name: candidate.name,
        stage: state.stage,
        created: state.created,
        uses: state.uses,
        helpful: state.helpful,
        harmful: state.harmful,
        validated: now,
        patches: Number(known.patches ?? 0) + revised,
        patchGeneration: Number(known.patchGeneration ?? 0) + revised,
        lastActivityAt: now
      }
      // An approved write makes the skill live again: a leftover archive flag
      // (archived X, then approved a new X) would hide it from listSkillsMeta.
      delete next.archived
      delete next.archivedAt
      delete next.archiveReason
      current[candidate.name] = next
      return { registry: current, result: undefined }
    })
    await settle('applied', { ledgerEntryId, error: undefined })
    await store.recordWithin({
      at: now,
      actor: candidate.kind === 'update' ? 'agent' : 'user',
      action: candidate.kind === 'update' ? 'revise' : 'approve',
      skill: candidate.name,
      sessionId: candidate.sessionId
    })
    log(`approve: wrote ${path} (${candidate.kind}${candidate.operation === 'patch' ? ', patch replay' : ''})`)
    // The approving session has now seen these exact bytes (it approved the
    // payload that was replayed), so a same-session revision is not blind.
    markSkillRead(sessionIdFor(input.agent), candidate.name)
    emitChange()
    return { ok: true, applied: true, path, kind: candidate.kind, ledgerEntryId }
  }

  /**
   * Compatibility shim for the old two-phase `final: true` call.
   *
   * Approval now writes directly, so there is no final step to perform. What
   * this still answers:
   *
   * - an already-applied row → idempotent success (a retried call must not
   *   write twice);
   * - a legacy `awaitingFinal` row staged by an older version → replay the
   *   *stored approved payload*, ignoring whatever text the model sent now:
   *   the person approved those bytes, not a fresh draft;
   * - a pending, unapproved row → refusal, because `final: true` from the
   *   model was never an approval.
   *
   * @param {object} input - finalisation input.
   * @param {string} input.name - the skill name.
   * @param {any} [input.agent] - the writing agent.
   * @returns {Promise<object>} the outcome.
   */
  async function finalize(input) {
    return store.serialize(async () => {
      const queue = await store.loadCandidates()
      const rows = queue.filter((entry) => entry.name === input.name)
      const row = rows.find((entry) => entry.awaitingFinal === true) ??
        rows.find((entry) => (entry.stage ?? 'pending') === 'pending') ??
        rows.find((entry) => entry.stage === 'applied')
      if (row === undefined) {
        return { ok: false, code: 'not-pending', error: `"${input.name}" is not in the candidate queue. Submit it with skill_candidate_submit first.` }
      }
      if (row.stage === 'applied') {
        return {
          ok: true,
          applied: true,
          alreadyApplied: true,
          path: join(rootFor(input.agent), row.name, SKILL_FILE),
          kind: row.kind,
          ledgerEntryId: row.ledgerEntryId,
          survived: row.evidence?.length ?? 0
        }
      }
      if (row.awaitingFinal !== true) {
        return { ok: false, code: 'not-approved', error: `"${input.name}" has not been approved yet. Approval writes it directly; ask the user to approve it in the panel or with /skill-capture ${input.name}.` }
      }
      // A legacy staged row's on-disk `stale` field is a verdict from whenever
      // the queue was last drawn — the file may have been hand-edited or the
      // TTL may have expired since. Re-probe before writing, fail-closed.
      const verdict = await probeBeforeWrite(row)
      if (verdict.conflict !== undefined) {
        return { ok: false, code: 'conflict', error: verdict.conflict }
      }
      if (verdict.stale !== undefined) {
        return { ok: false, code: 'stale', error: `"${input.name}" went stale after approval: ${describeStale(verdict.stale)}. Submit it again.` }
      }
      const result = await writeApprovedWithin({ candidate: row, agent: input.agent, now: new Date().toISOString() })
      if (result.ok === false) return { ok: false, code: result.code ?? 'write-failed', error: result.error }
      return { ok: true, applied: true, path: result.path, kind: result.kind, ledgerEntryId: result.ledgerEntryId, survived: row.evidence?.length ?? 0 }
    })
  }

  /**
   * One fresh staleness probe immediately before a write.
   *
   * Shared by `approve` and the legacy `finalize` path: the cached verdict is
   * fine for drawing a dialog and not fine for writing a file. A probe that
   * throws is not an answer — an unreadable catalog becomes a refusal, never
   * a green light over a file that may be there.
   *
   * @param {object} candidate - the row about to be written.
   * @returns {Promise<{stale?: object, conflict?: string}>} the fresh verdict, or a refusal reason.
   */
  async function probeBeforeWrite(candidate) {
    let fresh
    try {
      fresh = await evaluateStaleness(candidate, {
        now: new Date(),
        ttlDays: config.candidateTtlDays,
        lookup: probeSkill,
        sessionExists: config.verifyCandidateSource ? sessionExists : undefined
      })
    } catch (error) {
      return { conflict: `could not verify "${candidate.name}" before writing it: ${error?.message ?? error}` }
    }
    return fresh === undefined ? {} : { stale: fresh }
  }

  /**
   * The tools, with their collaborators wired up.
   */
  const tools = createTools({
    config,
    store,
    eventsFor,
    sessionIdFor,
    workspaceFor,
    skillRootFor: rootFor,
    loadQueue,
    finalize,
    writeSkill,
    applyLifecycle,
    // `skill_search` reads the host's skill catalog through this. Omitting it
    // does not fail loudly: `createTools` defaults the dependency to a function
    // returning `undefined`, so the tool stays registered and answers "the host
    // does not expose a skill catalog" on every call. Only a wiring test — one
    // that goes through `apply` — catches that; unit tests inject the service.
    service,
    // The install tool writes the bundle the gate downloaded and the person
    // approved. Re-fetching here would make the approval apply to whatever the
    // market served the second time.
    takeApprovedBundle,
    notifyChange: emitChange,
    // Read-before-write: the guard only arms when these are wired, so a
    // harness injecting minimal deps keeps the plain submit contract.
    hasReadSkill: (agent, name) => readSkillsByAgent.get(sessionIdFor(agent))?.has(name) === true,
    markSkillRead: (agent, name) => markSkillRead(sessionIdFor(agent), name),
    // The panel's propose button marks the session; the next submit consumes
    // the mark and is attributed to the panel rather than the model's own
    // initiative.
    sourceKindFor: (agent) => {
      const id = sessionIdFor(agent)
      if (panelRequested.has(id) === false) return 'foreground'
      panelRequested.delete(id)
      return 'panel'
    },
    log
  })

  for (const tool of tools) {
    ctx.effect(() => ctx.tools.register(tool), `skill-evolve ${tool.name} tool`)
  }

  // ------------------------------------------------------------- commands --

  const commands = createCommands({
    store,
    loadQueue,
    approve,
    rank: async (skillName, change) => {
      const registry = await store.loadRegistry()
      if (registry[skillName]?.locked === true && change.locked === undefined) {
        throw new Error(`"${skillName}" is locked; unlock it before changing its rank`)
      }
      const updated = await store.markSkill({
        name: skillName,
        pinned: change.pinned,
        demoted: change.demoted,
        locked: change.locked,
        at: new Date().toISOString()
      })
      emitChange()
      return updated
    },
    feedback: async (skillName, verdict, note) => {
      const root = rootFor(undefined)
      const path = join(root, skillName, SKILL_FILE)
      const parsed = await readSkillFile(path)
      if (!parsed.owned) throw new Error(`"${skillName}" was not written by this plugin`)
      const now = new Date().toISOString()
      const next = await store.noteFeedback({
        name: skillName,
        verdict,
        at: now,
        note: note.length > 0 ? note.slice(0, 500) : undefined,
        source: 'user',
        fallback: readState(parsed.data)
      })
      const decided = await applyLifecycle({ name: skillName, root, parsed, state: next })
      emitChange()
      return { ok: true, stage: decided.stage }
    },
    stats: async () => {
      const root = rootFor(undefined)
      const managed = await listOwnedSkills(root)
      const registry = await store.loadRegistry()
      const rows = []
      for (const skill of managed) {
        const state = registry[skill.name] ?? {}
        rows.push({
          name: skill.name,
          stage: state.stage ?? 'unverified',
          uses: Number(state.uses ?? 0),
          harmful: Number(state.harmful ?? 0),
          confidence: computeConfidence(state)
        })
      }
      return rows.sort((a, b) => b.confidence - a.confidence)
    },
    log
  })

  // ------------------------------------------------------------- service --
  //
  // The panel lives in `@revxz/dsh-ui-evolve` now, and this is the seam between
  // them: queue functions plus the on-demand skill lifecycle surface, published
  // under a name the panel reads with `ctx.get`. Deliberately a service rather
  // than an import — the panel must install and render without this plugin, and
  // a compile-time dependency would make that impossible.
  //
  // Every entry here delegates to the same function the tools and the slash
  // commands use. A second implementation behind the panel would be a second set
  // of rules for one file: `approve` alone carries the ownership fence, the
  // staleness re-check and the patch replay, and none of them would survive
  // being re-derived.
  //
  // Nothing here decides anything. Each call goes through `loadQueue`, which
  // recomputes the verdicts whenever the candidate file changed — a slash
  // command, another session and the panel all write that same file, and the
  // cache is keyed on seeing those writes, not on the clock alone.

  /**
   * One skill's lifecycle view, for the panel's on-demand `/skills` surface.
   *
   * @param {string} name - the skill name.
   * @param {object} [context] - shared reads when listing many skills.
   * @param {Record<string, object>} [context.registry] - preloaded registry.
   * @param {Date} [context.now] - reference time.
   * @param {string} [context.description] - fallback description when the file is unreadable.
   * @param {object} [context.invocation] - the host's invocation policy for this skill.
   * @returns {Promise<object|undefined>} the meta row, or undefined when unknown.
   */
  async function skillMeta(name, context = {}) {
    const parsed = await readSkillFile(join(rootFor(undefined), name, SKILL_FILE)).catch(() => undefined)
    if (parsed === undefined && context.description === undefined) return undefined
    const registry = context.registry ?? await store.loadRegistry().catch(() => ({}))
    const state = { ...(parsed === undefined ? {} : readState(parsed.data)), ...(registry[name] ?? {}) }
    const now = context.now ?? new Date()
    const recent = await skillLedger.listEntries({ skill: name, limit: 5 }).catch(() => [])
    return {
      name,
      description: parsed === undefined ? String(context.description ?? '') : String(parsed.data.description ?? ''),
      modelInvocable: context.invocation?.modelInvocable !== false,
      owned: parsed?.owned === true,
      stage: String(state.stage ?? 'unverified'),
      maturity: calculateMaturity(state, now),
      uses: Number(state.uses ?? 0),
      views: Number(state.views ?? 0),
      patches: Number(state.patches ?? 0),
      helpful: Number(state.helpful ?? 0),
      harmful: Number(state.harmful ?? 0),
      confidence: computeConfidence(state, now),
      pinned: state.pinned === true,
      demoted: state.demoted === true,
      locked: state.locked === true,
      lastUsedAt: typeof state.lastUsedAt === 'string' ? state.lastUsedAt : '',
      lastActivityAt: typeof state.lastActivityAt === 'string' ? state.lastActivityAt : '',
      paths: parsed === undefined ? [] : readPaths(parsed.data),
      recentLedger: recent.map((entry) => ({ id: entry.id, at: entry.at, action: entry.action, actor: entry.actor }))
    }
  }

  /** Rank actions the panel and commands may ask for. */
  const RANK_ACTIONS = {
    pin: { pinned: true },
    unpin: { pinned: false },
    demote: { demoted: true },
    undemote: { demoted: false },
    lock: { locked: true },
    unlock: { locked: false }
  }

  ctx.provide('skillEvolve', {
    /**
     * Subscribe to queue/skill changes; returns the unsubscribe function.
     *
     * The ui half drives its `panelBump` from this so a submit, approval,
     * feedback or rollback reaches the panel without waiting for its poll.
     *
     * @param {() => void} listener - called after every durable change.
     * @returns {() => void} dispose.
     */
    onChange(listener) {
      if (typeof listener !== 'function') return () => {}
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },

    /**
     * The queue, annotated, for the panel's candidate dialog.
     *
     * `loadQueue` recomputes staleness, so a row whose base file changed since
     * it was proposed arrives marked. Handing the raw file over would show every
     * row as live and offer an approve that `approve` is about to refuse.
     *
     * @returns {Promise<Array<object>>} the rows.
     */
    async listCandidates() {
      const queue = await loadQueue()
      // The rows are handed out for reading, but the queue array they come from
      // is now shared with the cache. A caller that pushes onto `evidence` would
      // be editing the cached row, not a copy, and every later reader would see
      // the edit. Copy the two mutable members; the strings cannot be corrupted.
      return queue.map((candidate) => ({
        id: candidate.id,
        name: candidate.name,
        description: candidate.description,
        kind: candidate.kind,
        whenToUse: candidate.whenToUse,
        body: candidate.body,
        // Passed through read-only so the panel can show a queue row's age.
        // The queue has always written this stamp; the projection was the only
        // thing hiding it, which made the panel's relative time permanently
        // empty. Nothing here reads or rewrites it.
        createdAt: candidate.createdAt,
        evidence: Array.isArray(candidate.evidence) ? candidate.evidence.slice() : candidate.evidence,
        stale: candidate.stale === undefined || candidate.stale === null ? candidate.stale : { ...candidate.stale },
        staleReason: candidate.stale === undefined || candidate.stale === null ? undefined : describeStale(candidate.stale),
        stage: candidate.stage ?? 'pending',
        operation: candidate.operation ?? 'create',
        digest: candidate.digest,
        previewDiff: candidate.previewDiff,
        approvedAt: candidate.approvedAt,
        finalAt: candidate.finalAt,
        error: candidate.error,
        ledgerEntryId: candidate.ledgerEntryId,
        // Phase 2 provenance: which channel proposed the row, and what the
        // cross-session scan said at submit time. Passed through read-only.
        sourceKind: candidate.sourceKind,
        crossSessionEvidence: candidate.crossSessionEvidence
      }))
    },

    /**
     * Candidates still waiting for a person, for the panel's badge.
     *
     * Filtered here rather than in the panel because "waiting" is this side's
     * definition: a stale row is still in the file, but nobody can act on it.
     *
     * @returns {Promise<number>} the count.
     */
    async pendingCandidates() {
      const queue = await loadQueue()
      return queue.filter((candidate) =>
        (candidate.stage ?? 'pending') === 'pending' &&
        (candidate.stale === undefined || candidate.stale === null)
      ).length
    },

    /**
     * Approve one candidate by id, then by name.
     *
     * The id wins when given: a stale row and a live row can share a name, and
     * `findByName` prefers the live one — so resolving by name after the card
     * pointed at a specific row would approve a candidate the person never saw.
     *
     * @param {string} name - the row's name, as a fallback.
     * @param {any} [agent] - the approving agent.
     * @param {string} [id] - the row's id, when the card had one.
     * @returns {Promise<object>} `{ ok, applied?, kind?, path?, ledgerEntryId?, code?, error? }`.
     */
    async approveCandidate(name, agent, id) {
      const queue = await loadQueue()
      const candidate = byIdThenName(pendingFirst(queue), id, name)
      if (candidate === undefined) {
        return { ok: false, code: 'not-found', error: `"${name || id || 'that candidate'}" is no longer in the candidate queue` }
      }
      const result = await approve({ candidate, agent })
      if (result.ok === false) {
        return { ok: false, code: result.code ?? 'refused', error: result.error }
      }
      return { ok: true, applied: true, kind: result.kind, path: result.path, ledgerEntryId: result.ledgerEntryId }
    },

    /**
     * Discard one candidate by id, then by name.
     *
     * Same resolution rule as `approveCandidate`, and for the same reason: the
     * card offers a ✕ on stale rows too, and a stale row discarded by name would
     * take the live row with it.
     *
     * @param {string} name - the row's name, as a fallback.
     * @param {string} [id] - the row's id, when the card had one.
     * @returns {Promise<object>} `{ ok, code?, error? }`.
     */
    async discardCandidate(name, id) {
      const queue = await loadQueue()
      const candidate = byIdThenName(pendingFirst(queue), id, name)
      if (candidate === undefined) {
        return { ok: false, code: 'not-found', error: `"${name || id || 'that candidate'}" is no longer in the candidate queue` }
      }
      const removed = await store.mutateCandidates(async (rows) => {
        const next = rows.filter((entry) => entry.id !== candidate.id)
        return next.length === rows.length ? { result: false } : { candidates: next, result: true }
      })
      if (removed !== true) {
        return { ok: false, code: 'not-found', error: `"${candidate.name}" is no longer in the candidate queue` }
      }
      await store.record({ at: new Date().toISOString(), actor: 'user', action: 'discard', skill: candidate.name })
      log(`discard: dropped ${candidate.name}`)
      emitChange()
      return { ok: true }
    },

    /**
     * Whether this plugin wrote a skill.
     *
     * Asked of the file, not the registry: the registry lists every skill the
     * host knows about, and only the ones carrying `OWNER_MARKER` are this
     * plugin's to revise.
     *
     * @param {string} skillName - the skill name.
     * @returns {Promise<boolean>} whether it is ours.
     */
    async isOwned(skillName) {
      if (typeof skillName !== 'string' || skillName.length === 0) return false
      try {
        const parsed = await readSkillFile(join(rootFor(undefined), skillName, SKILL_FILE))
        return parsed?.data?.['evolved-by'] === OWNER_MARKER
      } catch {
        return false
      }
    },

    /**
     * Ask the model to propose a skill for the turn that just ran.
     *
     * The panel cannot file a candidate itself — only the model knows what the
     * procedure was — so the button publishes a hint into the next step and lets
     * the model decide whether there is anything worth submitting.
     *
     * @param {string} agentId - the session.
     * @param {string} [skillName] - the skill the person pointed at.
     * @returns {'published' | 'duplicate' | 'exhausted' | 'held' | 'off'} what happened.
     */
    requestProposal(agentId, skillName) {
      if (config.mode === 'off') return 'off'
      const outcome = hints.publish({
        agentId,
        signature: `panel:${skillName ?? 'any'}`,
        steps: [],
        text: [
          'The person looking at this session asked you to turn what just happened into a skill.',
          'Only do it if the turn actually taught a procedure worth repeating; a thin turn deserves nothing.',
          skillName === undefined
            ? 'Use `skill_candidate_submit` for whichever skill the turn is really about.'
            : `The one they pointed at is \`${skillName}\`; revise it if it exists, otherwise propose it.`
        ].join(' '),
        pointer: undefined,
        kind: 'repeat'
      })
      // A published panel hint makes the next submit in this session a panel
      // proposal; the mark is consumed by `sourceKindFor` at submit time.
      if (outcome === 'published' && typeof agentId === 'string' && agentId.length > 0) {
        panelRequested.set(agentId, skillName ?? '')
      }
      return outcome
    },

    /**
     * The full lifecycle view, on demand (the panel's `/skills` route).
     *
     * Union of the host catalog and the owned skill root: external skills
     * appear with `owned: false` so the panel can render them, but only owned
     * files contribute frontmatter state. Never called from `/panel`.
     *
     * @returns {Promise<Array<object>>} one meta row per skill.
     */
    async listSkillsMeta() {
      const registry = await store.loadRegistry().catch(() => ({}))
      const now = new Date()
      /** @type {Map<string, {description?: string, invocation?: object}>} */
      const names = new Map()
      try {
        const snapshot = await service('skills')?.snapshot?.({})
        for (const skill of Array.isArray(snapshot?.skills) ? snapshot.skills : []) {
          if (typeof skill?.name === 'string') {
            names.set(skill.name, { description: skill.description, invocation: skill.invocation })
          }
        }
      } catch {
        // A host without a skills service still lists the owned root.
      }
      for (const skill of await listOwnedSkills(rootFor(undefined))) {
        if (!names.has(skill.name)) names.set(skill.name, {})
      }
      const rows = []
      for (const [name, info] of names) {
        // An archived package lives under `.archive/` and is not a live skill;
        // the host catalog may still name it until its next rescan, so the
        // registry's archive flag is the authority here.
        if (registry[name]?.archived === true) continue
        const meta = await skillMeta(name, { registry, now, description: info.description, invocation: info.invocation })
        if (meta !== undefined) rows.push(meta)
      }
      return rows.sort((left, right) => left.name.localeCompare(right.name))
    },

    /**
     * Record one event-level feedback verdict and re-run the lifecycle.
     *
     * @param {object} input - `{ name, verdict, note?, source? }`.
     * @returns {Promise<object>} `{ ok, skill }` or `{ ok: false, code, error }`.
     */
    async recordSkillFeedback(input) {
      const name = String(input?.name ?? '')
      const verdict = input?.verdict
      if (name.length === 0 || (verdict !== 'helpful' && verdict !== 'harmful')) {
        return { ok: false, code: 'refused', error: 'feedback needs a skill name and a verdict of "helpful" or "harmful"' }
      }
      const root = rootFor(undefined)
      const parsed = await readSkillFile(join(root, name, SKILL_FILE)).catch(() => undefined)
      const registry = await store.loadRegistry().catch(() => ({}))
      if (parsed === undefined && registry[name] === undefined) {
        return { ok: false, code: 'not-found', error: `"${name}" is not a known skill` }
      }
      const now = new Date().toISOString()
      const next = await store.noteFeedback({
        name,
        verdict,
        at: now,
        note: typeof input?.note === 'string' && input.note.length > 0 ? input.note.slice(0, 500) : undefined,
        source: input?.source === 'model' || input?.source === 'outcome' ? input.source : 'user',
        fallback: parsed === undefined ? { name, stage: 'unverified', created: now } : readState(parsed.data)
      })
      if (next === undefined) {
        return { ok: false, code: 'not-found', error: `"${name}" is not a known skill` }
      }
      // Feedback on an external skill is registry-only: the file is not ours
      // to rewrite, so no lifecycle rewrite runs for it.
      if (parsed !== undefined && parsed.owned) {
        await applyLifecycle({ name, root, parsed, state: next })
      }
      emitChange()
      return { ok: true, skill: await skillMeta(name) }
    },

    /**
     * Set or clear a manual ranking flag (`pin/unpin/demote/undemote/lock/unlock`).
     *
     * @param {object} input - `{ name, action }`.
     * @returns {Promise<object>} `{ ok, skill }` or `{ ok: false, code, error }`.
     */
    async updateSkillRank(input) {
      const name = String(input?.name ?? '')
      const action = String(input?.action ?? '')
      const change = RANK_ACTIONS[action]
      if (name.length === 0 || change === undefined) {
        return { ok: false, code: 'refused', error: `rank needs a skill name and one of: ${Object.keys(RANK_ACTIONS).join(', ')}` }
      }
      const registry = await store.loadRegistry().catch(() => ({}))
      if (registry[name]?.locked === true && change.locked === undefined) {
        return { ok: false, code: 'locked', error: `"${name}" is locked; unlock it before changing its rank` }
      }
      const updated = await store.markSkill({ name, ...change, at: new Date().toISOString() })
      if (updated === undefined) {
        return { ok: false, code: 'not-found', error: `"${name}" is not a known skill` }
      }
      emitChange()
      return { ok: true, skill: await skillMeta(name) }
    },

    /**
     * Fail-closed single-entry rollback of a skill write.
     *
     * Runs inside the store's write lock so it cannot race an approval, and
     * resets the queue row the entry settled: after an undo the candidate is
     * pending again, approvable, and the panel no longer shows "already
     * written" against a file that is gone.
     *
     * @param {string} entryId - the skill-ledger entry to revert.
     * @returns {Promise<object>} `{ ok, entryId, safetyEntryId, skillName, skill }` or `{ ok: false, code, error }`.
     *   `skill` is the latest meta row, or null when the rollback deleted the
     *   skill (undoing a create).
     */
    async rollbackLedgerEntry(entryId) {
      if (typeof entryId !== 'string' || entryId.length === 0) {
        return { ok: false, code: 'refused', error: 'rollback needs an entryId' }
      }
      return store.serialize(async () => {
        const entry = await skillLedger.entryById(entryId).catch(() => undefined)
        if (entry === undefined) {
          return { ok: false, code: 'not-found', error: `ledger entry ${entryId} not found` }
        }
        const registry = await store.loadRegistry().catch(() => ({}))
        if (registry[entry.skill]?.locked === true) {
          return { ok: false, code: 'locked', error: `"${entry.skill}" is locked; unlock it before rolling back` }
        }
        let result
        try {
          result = await skillLedger.rollbackEntry(entryId, { skillRoot: rootFor(undefined) })
        } catch (error) {
          return { ok: false, code: error?.code ?? 'refused', error: error?.message ?? String(error) }
        }
        await store.mutateCandidatesWithin(async (current) => {
          let changed = false
          const next = current.map((row) => {
            if (row.ledgerEntryId !== entryId || row.stage !== 'applied') return row
            changed = true
            const reset = { ...row, stage: 'pending' }
            delete reset.finalAt
            delete reset.ledgerEntryId
            delete reset.approvedAt
            return reset
          })
          return changed ? { candidates: next, result: undefined } : { result: undefined }
        })
        // An archive/restore entry moves a whole package; the file-level undo
        // restores the bytes but leaves the registry's archive flag and an empty
        // `.archive/<name>/` directory behind. Reconcile both so the skill reads
        // as live (undoing an archive) or archived (undoing a restore) again.
        if (entry.action === 'archive' || entry.action === 'restore') {
          const archivedNow = entry.action === 'restore'
          await store.mutateRegistryWithin(async (current) => {
            const known = current[entry.skill]
            if (known === undefined) return { result: undefined }
            const next = { ...known }
            if (archivedNow) {
              next.archived = true
              next.archivedAt = entry.at
              next.archiveReason = 'restored by ledger rollback'
            } else {
              delete next.archived
              delete next.archivedAt
              delete next.archiveReason
            }
            current[entry.skill] = next
            return { registry: current, result: undefined }
          })
          await curator.pruneEmptyArchiveDirs()
          // Undoing a restore empties the live directory file by file; prune the
          // empty shell too, or the next restore of that name hits `conflict`.
          if (entry.action === 'restore') await curator.pruneEmptySkillDir(entry.skill)
        }
        invalidatePathRules()
        emitChange()
        const meta = await skillMeta(result.skill)
        return { ok: true, entryId: result.entryId, safetyEntryId: result.safetyEntryId, skillName: result.skill, skill: meta ?? null }
      })
    },

    /**
     * The archived packages, for the governance dialog.
     *
     * @returns {Promise<Array<object>>} one row per archived skill.
     */
    async listArchivedSkills() {
      return curator.listArchived()
    },

    /**
     * Archive one owned skill (manual path: ignores the age grace, keeps the
     * owned / pinned / locked guardrails).
     *
     * @param {string} name - the skill name.
     * @param {string} [reason] - human-readable cause.
     * @returns {Promise<object>} `{ ok, archived, name, ledgerEntryId }` or `{ ok: false, code, error }`.
     */
    async archiveSkill(name, reason) {
      return curator.archive(name, typeof reason === 'string' && reason.length > 0 ? reason.slice(0, 500) : undefined, 'user')
    },

    /**
     * Restore one archived skill, refusing a live name collision.
     *
     * @param {string} name - the skill name.
     * @returns {Promise<object>} `{ ok, restored, name, ledgerEntryId }` or `{ ok: false, code, error }`.
     */
    async restoreSkill(name) {
      return curator.restore(name)
    },

    /**
     * The curator's interval anchor, counts and read-only next-sweep preview.
     *
     * @returns {Promise<{lastRunAt: string, nextRunAt: string, counts: object, preview: object}>} the status.
     */
    async curatorStatus() {
      return curator.status()
    },

    /**
     * Run the idle sweep on demand. `dryRun` previews without changing anything;
     * a real run bypasses the first-install delay (a person asked for it now).
     *
     * @param {object} [options] - `{ dryRun?: boolean }`.
     * @returns {Promise<object>} `{ dryRun, movedToStale, archived, skipped, counts }`.
     */
    async runCurator(options = {}) {
      return curator.run({ dryRun: options?.dryRun === true })
    }
  })

  // `commands` is reached through `ctx.inject` rather than the plugin's own
  // `inject` list, because cordis has no "optional dependency": every name in
  // `inject` is required, and a missing one means `apply` never runs at all.
  // Delegating the dependency here lets a host without `dsh-commands` keep the
  // tools and the detector and lose only the slash commands — which is what the
  // comment on `inject` promises.
  ctx.inject(['commands'], (commandCtx) => {
    for (const command of commands) {
      commandCtx.effect(() => commandCtx.commands.register(command), `skill-evolve ${command.name} command`)
    }
  })

  log(`ready (mode=${config.mode}, state=${store.root}, skills=${rootFor(undefined)})`)
  void dshHome
  void readState
}
