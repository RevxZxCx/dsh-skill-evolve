/**
 * `@revxz/dsh-ui-evolve` — the session panel.
 *
 * What this package is: the cards in the session panel beside the conversation,
 * a dialog that reviews pending skill candidates, and the settings that control
 * both. What it is **not**: a skill detector. It never writes a skill, never
 * decides that a procedure is worth codifying, and never touches the candidate
 * queue except through the service `@revxz/dsh-skill-evolve` publishes.
 *
 * ## Why the two halves are separate packages
 *
 * The panel's content is mostly *session* news — what the last turn did, which
 * files it touched, how many calls it made. Only one of the three cards is about
 * skills. Bundling them meant a person who wanted the cards had to install a
 * detector that interrupts their sessions, and a person who wanted the detector
 * carried a web route they never opened.
 *
 * ## The optional half
 *
 * `skillEvolve` is read through `ctx.get`, not declared in `inject`:
 *
 * - Declared, a profile without the detector would refuse to load this plugin
 *   entirely — the default error for a missing cordis dependency.
 * - Read eagerly off `ctx.skillEvolve`, cordis throws on the *property read*
 *   itself, so optional chaining never runs (verified against cordis 4.0.5).
 *
 * Missing it costs exactly one button. Every candidate-related dependency is
 * already optional in `createPanelApi` — each one is guarded with
 * `typeof deps.x !== 'function'` and answers `{available:false, reason}` — so the
 * panel renders, the queue dialog says why it is empty, and the rest works.
 *
 * @module @revxz/dsh-ui-evolve
 */

import { Config } from './config.js'
import { createReportTool } from './report-tool.js'
import { createShortcutTool, shortcutHint, MAX_SAVES_PER_TURN, MAX_USER_SAVES_PER_TURN } from './quick-actions-tool.js'
import { createQuickActions, SAFE_SESSION } from './quick-actions.js'
import { createPanelPrefs, isTopCard, isSuggestSurface } from './panel-prefs.js'
import { createSubagentPreview } from './subagent-preview.js'
import { TranscriptStore, wantsShortcut } from './transcript.js'
import { Revisions } from './revision.js'
import { Summariser } from './summarise.js'
import { Suggestor } from './suggest.js'
import { createPanelApi, ROUTE_PREFIX } from './api.js'
import { createGitActions } from './git-actions.js'
import { createGitOverview } from './git-overview.js'
import { createGitReview } from './git-review.js'
import { SessionState } from './session-state.js'
import { SpeedMeter } from './speed.js'
import { SKILL_GESTURE, readSkillArgument } from '@revxz/dsh-evolve-core'

/** Cordis plugin name. */
export const name = 'ui-evolve'

/**
 * Required services.
 *
 * Only `webServer` is required. `systemPrompt` was declared here by mistake when
 * the panel was split out of the detector: the one context the plugin still
 * registers is the hint channel, and that belongs to `@revxz/dsh-skill-evolve`.
 * Declaring a service this package never touches makes it fail to load in a
 * profile that does not serve it, for no reason at all.
 *
 * Dropped: `systemPrompt` renders the style overrides that
 * keep the cards legible, and `webServer` is the only documented bridge between
 * a client half and a host half. A profile missing either cannot show a panel at
 * all, so failing at load is the honest outcome rather than a silent blank rail.
 */
export const inject = ['webServer']

export { Config }

/**
 * The time the host recorded for a message's first token.
 *
 * `assistant/message` carries the stream it was assembled from, and the host's
 * own speed calculation starts at the first of those entries rather than at
 * anything this process observed. Reading it here is what lets a step be timed
 * on the host's clock instead of on ours — a step whose deltas arrived while
 * this process was busy would otherwise be measured from the wrong start.
 *
 * @param {any} stream - `event.data.stream`, whatever shape it has.
 * @returns {number | null} the first usable timestamp, or null when there is none.
 */
function extractFirstTokenTime(stream) {
  if (Array.isArray(stream) === false) return null
  for (const entry of stream) {
    if (entry === null || typeof entry !== 'object') continue
    const time = typeof entry.time === 'number' && Number.isFinite(entry.time)
      ? entry.time
      : typeof entry.time0 === 'number' && Number.isFinite(entry.time0)
        ? entry.time0
        : null
    if (time !== null) return time
  }
  return null
}

/**
 * Mount the panel.
 *
 * @param {any} ctx - the cordis context.
 * @param {object} config - validated {@link Config} values.
 * @param {object} [options] - seams the tests use, never the host.
 * @param {Function} [options.changes] - replaces the git reading. The bracket
 *   around each turn is the only part of this package that shells out, and a
 *   test that needed a real repository to exercise it would be a test nobody
 *   runs on a machine without git.
 * @param {any} [options.gitOverview] - replaces the workspace reader the `/git`
 *   route asks. Same reason: the route's own behaviour (HEAD costs no process,
 *   a request only reads the session's own directory) is what the tests are
 *   about, and a real repository would make them depend on one.
 * @returns {void}
 */
export function apply(ctx, config, options) {
  const log = (...parts) => {
    try {
      ctx.logger?.info?.(`[ui-evolve] ${parts.join(' ')}`)
    } catch {
      /* logging must never break the plugin */
    }
  }

  /**
   * Read a service this plugin did not declare in `inject`.
   *
   * `ctx.get(name)` resolves through the same registry as `ctx.name` but returns
   * `undefined` for a name nobody provides instead of throwing.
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

  /**
   * Wrap a handler so a throw cannot escape into the host's event loop.
   *
   * The promise guard is not redundant with the try/catch: handlers are meant to
   * be synchronous, but an accidental `async` would return a rejected promise the
   * try/catch never sees, and Node treats an unhandled rejection as fatal.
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

  /**
   * Settings changed from inside the panel, honoured for this process only.
   *
   * The host owns the config file. A plugin that rewrote it could corrupt the
   * settings of every other plugin in the profile, so panel switches live here
   * rather than in the host's file.
   *
   * The ones the panel itself owns (`topCard`) are also written to
   * `panel-prefs.json` and folded back in on load -- see `createPanelPrefs` for
   * which keys and why. Anything else stays in memory until restart, because it
   * has a settings row the host writes and a second copy would be a split brain.
   *
   * @type {Record<string, unknown>}
   */
  const overrides = {}

  /**
   * The panel's own saved choices, effective before the first request.
   *
   * Read once at startup so a restart lands on the card the person left, and
   * merged into `overrides` rather than into `config`: `config` is what the host
   * resolved, and `applyOverride` must still be able to tell what it changed.
   */
  const panelPrefs = createPanelPrefs({ log })

  // Fold the saved choice back in. Synchronous-only hosts would otherwise need
  // an `await` in `apply`, and cordis does not wait for one -- the panel must be
  // mounted by the time `apply` returns. So the read starts here and the very
  // first panel request waits for it through `whenPrefs`.
  const whenPrefs = panelPrefs.read().then((saved) => {
    // A click that lands while this read is still in flight wins over the file:
    // it is newer than anything on disk by definition, and `applyOverride`
    // already queued the write that will make the file agree. The guard is per
    // key rather than one flag for the whole document -- flipping the speed
    // badge while the read is out must not also discard the saved top card.
    // A value the host config already agrees with is not an override: keeping
    // it out of `overrides` is what lets `applyOverride` tell what it changed,
    // and an identical entry would also survive a later settings change made in
    // the host dialog, which is exactly what a stale override does.
    if (overrides.topCard === undefined && isTopCard(saved.topCard) === true && saved.topCard !== config?.topCard) {
      overrides.topCard = saved.topCard
      // Any card other than the summary reserves the top slot, and the summary
      // is the only thing here that spends money per turn. Derived on the way in
      // for the same reason it is derived in `liveConfig`: a saved `git` or
      // `quick` must not warm a summary the person cannot see.
      if (saved.topCard !== 'recap') overrides.panelSummary = false
    }
    // The panel-only display preferences are saved for the same reason as the
    // top card: no host settings row exists for them, so the file is the only
    // memory. Each is compared against the host's effective default rather than
    // copied blindly -- an identical entry would survive a later change made in
    // the host dialog, which is exactly what a stale override does.
    if (overrides.showSpeedBadge === undefined && typeof saved.showSpeedBadge === 'boolean' && saved.showSpeedBadge !== (config?.showSpeedBadge !== false)) {
      overrides.showSpeedBadge = saved.showSpeedBadge
    }
    if (overrides.suggestSurface === undefined && isSuggestSurface(saved.suggestSurface) === true) {
      const hostSurface = isSuggestSurface(config?.suggestSurface) === true ? config.suggestSurface : 'both'
      if (saved.suggestSurface !== hostSurface) overrides.suggestSurface = saved.suggestSurface
    }
    if (overrides.reducedMotion === undefined && typeof saved.reducedMotion === 'boolean' && saved.reducedMotion !== (config?.reducedMotion === true)) {
      overrides.reducedMotion = saved.reducedMotion
    }
  }).catch(() => {
    /* an unreadable file means "nothing saved"; `read` already answers that */
  })

  /**
   * The live config: the host's resolved values with panel overrides on top.
   *
   * @returns {object} the effective config.
   */
  function liveConfig() {
    const merged = Object.keys(overrides).length === 0 ? config : { ...config, ...overrides }
    // Any card other than the summary owns the top slot, and the summary is the
    // only thing in this plugin that spends money per turn. Hiding it on screen
    // while still warming every turn is not "off"; the two paid paths (`warm()`
    // in `lib/summarise.js` and the on-demand read in `lib/api.js`) both read
    // `panelSummary`, so deriving it here switches both of them off at once.
    //
    // Done in `liveConfig` rather than only in `applyOverride`, because a config
    // file that says `topCard: quick` never goes through `applyOverride` at all.
    //
    // The rule is "not `recap`" rather than "is `quick`" so a third card cannot
    // arrive and quietly reintroduce the bill: the Git card hides the summary
    // for the same reason, and the next card will too.
    const reserved = typeof merged?.topCard === 'string' && merged.topCard !== 'recap'
    if (reserved === true && merged.panelSummary !== false) return { ...merged, panelSummary: false }
    return merged
  }

  /**
   * The workspace root for an agent, taken from the session header.
   *
   * Takes an agent and nothing else. It used to accept a session too, because
   * the `session/event` stream handed one over and the git bracket needed the
   * header cwd before the registry held an agent. That bracket is gone, and both
   * remaining callers look the agent up first, so the second shape had no
   * caller left. A fallback kept "just in case" reads as though the stream still
   * drives collection; it does not.
   *
   * @param {any} agent - an agent from the registry, or undefined.
   * @returns {string} absolute path, or `''` when unknown.
   */
  function workspaceFor(agent) {
    // The host's own owner of a session's effective directory, read through
    // `ctx.get` because it is not in `inject`: a profile without
    // `workingDirectory` still has a panel, and it must keep one.
    //
    // The header is the wrong answer even when it looks right. It records where
    // the session was *created*, and only at all when the creator passed
    // `meta.cwd`; the host's own `prepare()` writes the key conditionally
    // (`...meta?.cwd === void 0 ? {} : { cwd: meta.cwd }`), so a session this
    // plugin did not create has no `cwd` to read and every project-scoped
    // shortcut resolved to the empty key -- `projectKey: ""`, a project count of
    // zero, and a shortcut list that silently matched nothing. The projection
    // this reads follows a `cd` the conversation performed and answers the
    // deployment default when nothing was committed, which is the same answer
    // the model is given in its own system prompt.
    const owner = service('workingDirectory')
    if (typeof owner?.get === 'function' && agent?.session !== undefined) {
      try {
        const resolved = owner.get(agent.session)
        if (typeof resolved === 'string' && resolved.length > 0) return resolved
      } catch {
        /* an unmounted or disposed service falls through to the header */
      }
    }
    const cwd = agent?.session?.header?.cwd
    return typeof cwd === 'string' ? cwd : ''
  }

  // ------------------------------------------------------------ collection --
  //
  // Everything the three cards draw is collected here, from the same event
  // stream the detector reads. This half owns its own copy of every map: the
  // detector keeps its own, and sharing them would make two packages depend on
  // one another's internals for data that is cheap to derive twice.
  //
  // The duplication is deliberate and bounded — a few short strings per session,
  // dropped on disposal. The alternative was a service call on every event, which
  // would put the detector on the panel's critical path for no gain.

  /**
   * Per-agent transcripts, for the panel's previous-turn card.
   *
   * Populated from the live `session/event` stream, so the panel describes the
   * session this process is actually running rather than whatever the on-disk
   * log last flushed.
   */
  const transcripts = new TranscriptStore()

  /**
   * How fast each session is writing right now.
   *
   * Separate from `transcripts` because it answers a different question on a
   * different clock: the transcript wants the turn that finished, this wants the
   * last two seconds of the turn that is still arriving. Nothing is persisted —
   * a speed describes a moment, and a moment from a previous process is not a
   * speed, it is a number with no meaning.
   */
  /**
   * The prose tail for each subagent, for the native panel's hover preview.
   *
   * In memory only and deliberately outside every collection path: it is fed
   * the same host events the panel already receives, and its one reader
   * (`/subagent-preview`) is asked only while a pointer is over an official
   * subagent row. A restart has no running child to describe, which is why
   * nothing is written down and no cold list is scanned from disk.
   */
  const subagentPreview = createSubagentPreview({ log })

  const speeds = new SpeedMeter()

  /**
   * Sessions whose persisted speed has been looked up once.
   *
   * The badge asks for a reading several times a second while a reply arrives and
   * holds a long poll the rest of the time, so a read path that went back to the
   * session file on every call would be a file read per poll. The lookup is also
   * useless to repeat: the file only changes when this process writes it, and a
   * write goes through the meter first.
   *
   * @type {Set<string>}
   */
  const hydratedSpeed = new Set()

  /**
   * When the panel's payload could have changed, per session.
   *
   * Nothing in this process knew the answer before: the client asked every eight
   * seconds and read the payload to find out. This counts the events the payload
   * is actually built from, so the question can be answered without building
   * anything.
   *
   * What is counted is a deliberate subset. Measured on a real 655-hour session,
   * the host emits 0.394 events a second and 0.057 `tool/call` a second, so
   * counting everything would wake a waiting panel roughly every two and a half
   * seconds for a payload that had not changed. The lines below bump only where
   * a field the panel renders is written.
   */
  // The sink is the plugin own log, passed at construction: see the
  // constructor note on why this is an argument rather than a field assigned
  // afterwards. A listener throwing is a frame written into a socket that died
  // between the liveness check and the write -- nothing to act on, but the
  // alternative to a line is a catch that hides real defects in a stream forever.
  const revisions = new Revisions({ onError: (error, agentId) => log('stream listener failed for', agentId, '-', error?.message ?? error) })

  /**
   * Record a change that happened outside any session's event stream.
   *
   * One named writer so the panel api and the skill-half subscription below
   * share the single `revisions.bump` site instead of growing a second one:
   * candidate decisions and skill-ledger writes both move `pendingCandidates`
   * without touching a session, and both must wake a waiting panel.
   *
   * @param {string} agentId - the session.
   */
  function panelBump(agentId) {
    revisions.bump(agentId)
  }

  /**
   * What the panel remembers about each conversation.
   *
   * Three accumulators used to live here as process-wide containers: the MCP
   * tool names ever dispatched, a recency clock, and the skills each session
   * loaded. Being process-wide made them wrong before it made them slow — with
   * two conversations open, each panel listed the other's work — and it is also
   * what stood in the way of writing any of it down, since a file per session
   * needs state per session.
   *
   * They now live in `SessionState`, keyed by session id, written behind a
   * one-second coalescing delay and read back when this process has not seen the
   * conversation (a restart, a reload, a panel opened on an older session).
   * What stays in this file is only the wiring: which host event means which
   * fact.
   */
  const sessionState = new SessionState({
    ...(Number.isFinite(options?.persistDelayMs) && options.persistDelayMs >= 0
      ? { delayMs: options.persistDelayMs }
      : {}),
    snapshotOf(sessionId) {
      const view = transcripts.view(sessionId)
      if (view === undefined) return undefined
      return { turns: view.turns, previous: view.previous, interrupted: view.interrupted === true }
    },
    restore(sessionId, state) {
      // Installs the finished turn this process never saw, and the count of turns
      // before the restart. A transcript that already exists is not rejected any
      // more: it keeps its own facts and takes the stored count on top, once, which
      // is why the transcript carries a `hydrated` flag. Refusing outright was what
      // let the first event of a restarted session overwrite the whole history.
      transcripts.hydrate(sessionId, state)
    },
    log
  })

  /**
   * How many shortcuts each agent's current turn has suggested.
   *
   * Declared here rather than beside the tool because `turn/end` — the only
   * event that ends a turn — is handled further up this file. A map keyed by
   * agent id, cleared on that event: the count is a fact about a turn, and a
   * turn's end is the only thing that may reset it.
   *
   * @type {Map<string, number>}
   */
  const savesThisTurn = new Map()

  /**
   * The per-turn allowance passed to the shortcut tool.
   *
   * `MAX_SAVES_PER_TURN` lives next to the tool's own contract so a reader of
   * the tool does not have to find this file to learn the limit; the counting
   * lives here because only this file sees the turn boundary.
   */
  const shortcutBudget = {
    available(agentId) {
      return (savesThisTurn.get(typeof agentId === 'string' ? agentId : '') ?? 0) < MAX_SAVES_PER_TURN
    },
    take(agentId) {
      const key = typeof agentId === 'string' ? agentId : ''
      savesThisTurn.set(key, (savesThisTurn.get(key) ?? 0) + 1)
    },
  }

  /**
   * The same count for writes the person asked for, kept separately.
   *
   * Two maps rather than one number with two limits: the budgets answer two
   * different questions. The strip's two is about how many guesses a turn may
   * add without making the "new" mark meaningless; this one is about how many
   * requests one turn may honour, and letting a model's guesses eat into it
   * would have the reminder shrink the allowance the person's own words earned.
   *
   * @type {Map<string, number>}
   */
  const userSavesThisTurn = new Map()

  /**
   * The per-turn allowance for shortcuts the person asked for.
   *
   * Same shape as `shortcutBudget` so the tool can take either without knowing
   * which one it was given.
   */
  const userShortcutBudget = {
    available(agentId) {
      return (userSavesThisTurn.get(typeof agentId === 'string' ? agentId : '') ?? 0) < MAX_USER_SAVES_PER_TURN
    },
    take(agentId) {
      const key = typeof agentId === 'string' ? agentId : ''
      userSavesThisTurn.set(key, (userSavesThisTurn.get(key) ?? 0) + 1)
    },
  }

  /**
   * The route this session is running on.
   *
   * Read from the session's own folded `request/context` events rather than from
   * the model catalogue: the session's route is proven reachable and authorised
   * against this account, while a catalogue entry only proves an adapter
   * advertised it. Summaries borrow this so the panel cannot fail on a route the
   * conversation itself is not using.
   *
   * @param {string} agentId - the session.
   * @returns {{ provider: string, model: string } | undefined} the route.
   */
  function routeFor(agentId) {
    try {
      const session = service('agents')?.get?.(agentId)?.session
      const context = session?.requestContext?.()
      if (typeof context?.provider === 'string' && typeof context?.model === 'string') {
        return { provider: context.provider, model: context.model }
      }
    } catch {
      /* a session that has not made its first request has no route yet */
    }
    return undefined
  }

  /**
   * Record one load, and move it to the front of the recency order.
   *
   * Bounded by the number of skills this session loads, which cannot exceed the
   * size of the library.
   *
   * @param {string} agentId - the loading session.
   * @param {string} name - the skill name.
   * @param {'tool' | 'gesture'} via - the path that loaded it.
   * @returns {void}
   */
  function rememberSkillUse(agentId, name, via) {
    // The one-directional rule (gesture → tool, never back) and the delete-then-
    // set that moves a reload to the back of the recency order both live in
    // `SessionState` now, because the same rules have to hold for a state read
    // back off disk — a rule enforced only on the way in would be a rule that
    // changes depending on whether the process had restarted.
    //
    // A load is a live event from the host, not a continuation this process
    // scheduled, so it is its own evidence that the conversation is running.
    // That matters when this process attached mid-turn: it never saw the
    // `turn/start` that would otherwise lift a sweep's verdict, and without
    // this line every load in that turn would be dropped at the gate.
    sessionState.noteLive(agentId)
    sessionState.rememberSkill(agentId, name, via)
    // Both the tool path and the `/name` gesture path end here, which is why the
    // bump is here and not in either caller: a second copy would be a second
    // place to forget one of the two, and the panel's skill module would then be
    // right about half the loads.
    revisions.bump(agentId)
  }

  // ------------------------------------------------------------ live speed --
  //
  // The one number the host does not already have while a message is arriving.
  //
  // Two channels, because the host splits them: text arrives as transient
  // frames and the token count arrives as a durable event.
  //
  // `agent/assistant-stream` is where live text comes from. `assistant/chunk`
  // looks like the obvious event for this and is not: the agent loop never
  // appends one (there is no `append("assistant/chunk")` anywhere in the host),
  // it exists only in the v1→v2 session-format migration, whose retained filter
  // drops it. An earlier version of this file listened for it and was therefore
  // silent in production while every test passed, because the tests emitted the
  // event themselves.
  //
  // The provider sends no token count until `message_stop`, so during generation
  // the count has to come from the text; `usage` on the durable
  // `assistant/message` corrects the scale afterwards.
  ctx.on('agent/assistant-stream', safe('speed-stream', (payload) => {
    const agentId = payload?.agent?.session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return
    const frame = payload?.frame
    // One map lookup for every frame in the process. Only a child session this
    // module registered has an entry, so the main conversation pays nothing.
    subagentPreview.onAssistantStream(agentId, frame)
    // A new attempt starts every time the provider is asked again: the first
    // step of a turn, a retry after a failure, the second step after a tool
    // result. Whatever the previous attempt streamed is not part of this one's
    // token count, and a settle that divided by both would learn a scale a
    // quarter of the truth.
    if (frame?.type === 'start') {
      speeds.begin(agentId)
      return
    }
    // An attempt that ended without a message never settles. Without this the
    // text it streamed would still be counted when the retry's usage arrives, and
    // the badge would keep reporting a stream that stopped.
    if (frame?.type === 'end') {
      if (frame?.outcome?.kind === 'abandoned') speeds.abandon(agentId)
      return
    }
    if (frame?.type !== 'chunk') return
    const chunk = frame.chunk
    const time = frame.time
    // All three delta kinds are the model generating tokens, and the host's own
    // `isTokenDelta` counts all three. A meter blind to reasoning and tool-call
    // arguments read zero for the twenty seconds a reasoning model spends
    // thinking and for the whole time a large `write` call is assembled — which
    // is most of a coding session.
    if (chunk?.type === 'text-delta') {
      speeds.push(agentId, chunk.text, 'text', time)
      return
    }
    if (chunk?.type === 'reasoning-delta') {
      speeds.push(agentId, chunk.text, 'reasoning', time)
      return
    }
    if (chunk?.type === 'tool-call-delta') {
      const piece = `${typeof chunk.name === 'string' ? chunk.name : ''}${typeof chunk.argumentsDelta === 'string' ? chunk.argumentsDelta : ''}`
      if (piece.length > 0) speeds.push(agentId, piece, 'tool', time)
    }
  }))

  // ----------------------------------------------------- subagent preview --
  //
  // The official panel owns the subagent roster; this file only forwards the
  // events that fill a child's prose tail. The stream handler above already
  // forwards every assistant frame, because a child's prose is delivered on the
  // same bus as the parent's. `session/event` is the durable half — a committed
  // message for a child that never streamed locally — and the preview drops it
  // in one lookup when the session is not a child.
  ctx.on('session/event', safe('subagent-preview', (session, event) => {
    subagentPreview.onSessionEvent(session?.id, event)
  }))

  ctx.on('subagent/start', safe('subagent-preview-start', (info) => {
    subagentPreview.onSubagentStart(info)
  }))

  ctx.on('subagent/end', safe('subagent-preview-end', (info) => {
    subagentPreview.onSubagentEnd(info)
  }))

  ctx.on('session/event', safe('speed', (session, event) => {
    const agentId = session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return
    if (event?.type !== 'assistant/message') return
    // `usage` rides on the message rather than inside it, and a message the host
    // assembled without asking a provider (a replay, a resumed turn) carries
    // none. Settling on a missing number would divide by a total no provider
    // ever reported.
    const usage = event?.data?.usage
    if (usage === undefined || usage === null) return
    const output = usage.outputTokens
    if (typeof output !== 'number') return
    // The whole completion, reasoning and tool-call arguments included: the meter
    // now counts all three kinds of delta, so subtracting `reasoningTokens` or
    // skipping a message that called a tool would compare a full count against a
    // partial estimate and push the learned density straight to its ceiling.
    const source = event?.data?.message?.source
    const provider = typeof source?.provider === 'string' ? source.provider : ''
    const model = typeof source?.model === 'string' ? source.model : ''
    const modelKey = `${provider}/${model}`
    // The host knows when this step's first token arrived and when the message
    // was committed, and those two timestamps describe the same clock. Preferring
    // them over this process's own arithmetic is what keeps a step that streamed
    // while the host was busy from being timed against the wrong start.
    const firstTokenTime = extractFirstTokenTime(event?.data?.stream)
    const decodeMsOverride = typeof event?.time === 'number' && Number.isFinite(event.time) && firstTokenTime !== null
      ? Math.max(0, event.time - firstTokenTime)
      : undefined
    const settled = speeds.settle(agentId, output, decodeMsOverride, modelKey)
    // Only a real settled reading is written down. The file is what answers
    // "how fast was that reply" after a restart, and a refused settle (a burst
    // frame, a two-token answer with a number already on screen) must not replace
    // the reading the reader actually watched.
    if (settled !== null) sessionState.rememberSpeed(agentId, settled)
  }))

  // ------------------------------------------------------------ transcript --
  //
  // Feed the panel's per-turn record from the same event stream the detector
  // reads.
  //
  // Registered for every event type because the panel needs four different ones
  // (human message, assistant message, tool call, turn end) and the store itself
  // decides what each means. The cost is one function call per event, and the
  // store drops anything older than the last few turns — the panel only ever
  // shows the turn that just ended.
  //
  // This runs regardless of the detector's `mode`: `off` means "do not interrupt
  // the model", not "do not let the person see what happened". A panel that went
  // blank because hints were silenced would be indistinguishable from a broken
  // one — and now that the two are separate packages, a person may not even have
  // the detector installed.
  ctx.on('session/event', safe('transcript', (session, event) => {
    const agentId = session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return

    if (event?.type === 'turn/start') {
      // The directory is what turns a relative redirect target into a path that
      // The directory is what turns a relative redirect target into a path that
      // can be opened. Both brackets above get it; the transcript needs it too,
      // and for the strongest reason of the three: without it a target stays
      // relative until the card joins it to the session root, and a command that
      // did `cd` first then names a file that never existed.
      transcripts.record(agentId, event)
      // A new turn is the host saying this conversation is running, which is
      // newer testimony than a sweep that judged it gone.
      //
      // This line is now a backstop rather than the mechanism, and it is worth
      // saying so instead of letting the comment claim more than the tests can
      // show. The two writers that actually land mid-turn -- the skill load and
      // the MCP call -- lift the verdict themselves, because a host can attach
      // to a conversation while a turn is already running, and then no
      // `turn/start` ever arrives for that turn. Removing this line therefore
      // changes nothing observable today: the mutation was measured to survive
      // and was removed from the script rather than left there as a claim of
      // coverage. It stays because a future event that writes mid-turn would
      // otherwise be dropped silently at the gate, and silent data loss is a
      // worse price than one unexercised line.
      sessionState.noteLive(agentId)
      // The panel's `turn` field is read from the transcript that just moved, so
      // a fresh turn is a visible change even before anything happens inside it.
      revisions.bump(agentId)
      return
    }

    // The output card lists the session's work, not this turn's, so the paths a
    // turn touched have to outlive it. Read *before* `record` folds the turn:
    // `endTurn` either moves the paths into `previous` or — for a turn the host
    // abandoned — clears them outright, so reading afterwards names the turn
    // before this one in both cases. That read the wrong turn twice: it re-issued
    // a fresh tick for files an interrupted turn never touched, pushing stale
    // work to the top of the list, and it dropped the edits that turn did make.
    const ending = event?.type === 'turn/end' ? transcripts.view(agentId)?.current : undefined
    const ended = ending?.delivered ?? ending?.paths
    // The turn number has to come from the same read as the paths, and for the
    // same reason: `previous.turn` names the *other* turn, and an abandoned turn
    // sets no `previous` at all. Without this the card can only say "earlier"
    // after a restart, because the number never leaves this process.
    const endedTurn = ending?.turn

    transcripts.record(agentId, event)

    // A finished turn is the moment the panel has something worth writing down.
    // Mid-turn events are not: the panel describes the turn that *ended*, and
    // rewriting the file once per tool call would be a write per file read for a
    // document that had not changed.
    if (event?.type === 'turn/end') {
      // The panel describes the turn that just ended *and* the summary of it, so
      // this single event changes more of the payload than any other.
      //
      // The reader this wakes does *not* get a cached summary: listeners run
      // inside `bump`, so the frame leaves before `warm` below has started, and
      // the fetch joins the in-flight call through `summarise`'s `inflight` map
      // rather than hitting `cache`. That costs the reader the model call it
      // would have paid for anyway -- one call per turn either way -- and what
      // it buys is that the call starts at the turn boundary instead of at the
      // moment somebody looked. The landing is announced by the `.then` below.
      revisions.bump(agentId)
      sessionState.rememberTurn(agentId)
      if (ended !== undefined) sessionState.rememberPaths(agentId, ended, endedTurn)
      // A turn's allowance belongs to that turn. Cleared here rather than on
      // `turn/start` because a resumed conversation can arrive with its turn
      // already running, and then there is no start to clear it.
      savesThisTurn.delete(agentId)
      userSavesThisTurn.delete(agentId)
      // Write the summary now rather than when somebody opens the panel.
      //
      // `record` folded this turn into `previous` on the line above, so this is
      // the one moment the finished turn is readable and no longer changing —
      // and it is the last moment the panel is not waiting for it. Warmed here,
      // the first open after a turn finds the answer already made or already
      // under way, instead of paying for a model call inside its own request
      // (which is what the panel used to do, for up to the summariser's own
      // 20-second timeout). Which of the two it finds depends on the model, and
      // the paragraph above says why that is not a distinction the reader pays
      // for either way.
      //
      // Not awaited, and `warm` never rejects: it answers a failure by logging.
      // An abandoned turn needs no special case — `endTurn` clears the turn and
      // sets no `previous`, so the read below is `undefined` and `warm` is not
      // called at all.
      const finished = transcripts.view(agentId)?.previous
      if (finished !== undefined) {
        // The bump above is already on the wire, so the frame the reader got
        // describes a payload whose `summary` is still the previous turn's. The
        // call that fills it in lands tens of seconds later and nothing else
        // here announces it, so without this the new summary waited for the
        // sixty-second clock -- the one payload field the push channel was
        // supposed to cover.
        //
        // Announced only when text came back. `warm` answers a failure with a
        // value too -- "no model route", a timeout, a cancelled call -- and
        // waking the reader for each of those would repaint an unchanged card
        // on a route that is already reporting itself as broken.
        //
        // `has` before `bump` because a model call can outlive its session: the
        // disposal handler forgot this counter, and bumping here would create a
        // fresh one that nothing ever forgets again -- one retained number per
        // conversation, on a process that runs for weeks.
        void summariser
          .warm({ agentId, snapshot: finished, sessionRoute: routeFor(agentId) })
          .then((answer) => {
            if (typeof answer?.text !== 'string' || answer.text.length === 0) return
            if (revisions.has(agentId) === false) return
            revisions.bump(agentId)
          })
      }
    }

    // Remember MCP tool names as they are dispatched. Presence is proved by
    // Remember MCP tool names as they are dispatched. Presence is proved by
    // traffic: a configured server that never connected contributes no calls, and
    // the panel's job is to describe what the session actually reached.
    if (event?.type !== 'tool/call') return
    const toolName = event?.data?.name
    if (typeof toolName !== 'string' || !toolName.startsWith('mcp__')) return
    // The whole tool name, not just the server. The reader splits it, so this
    // side never has to decide what a bare string means — and it can count how
    // many tools each server actually contributed.
    //
    // The lift comes first and for the same reason as the skill path: a call
    // being dispatched right now is the host saying the conversation is
    // running. The facts that must *not* lift a verdict are the ones this
    // process scheduled for later — the git and scan callbacks, the summary
    // call — and none of them arrive through here.
    sessionState.noteLive(agentId)
    sessionState.rememberTool(agentId, toolName)
    // `rememberTool` is the only writer of the panel's MCP module, and this is
    // its only call site, so the bump belongs here rather than in a second
    // listener that would have to re-derive the same `mcp__` condition.
    revisions.bump(agentId)
  }))

  // ------------------------------------------------------ visible skill use --
  //
  // The panel's skill module answers "what has this session actually loaded", and
  // the host records a load on two paths that share nothing:
  //
  //   1. the model calls the `skill` tool -> a `tool/call` named `skill`;
  //   2. a person types `/name` -> the host matches `SKILL_GESTURE` against the
  //      text blocks of a `user/message` whose `source.kind` is `user`, and
  //      injects the body without dispatching any tool at all.
  //
  // Path 2 is why this cannot be folded into the tool/call branch above: scanning
  // the same messages the host scans, with the same boundary rules, is the only
  // way the panel agrees with what the session actually did. The rule itself is
  // imported from `core` rather than copied, because the detector keeps the same
  // answer for a different reason and the two must not drift.
  ctx.on('session/event', safe('skills-visible', (session, event) => {
    const agentId = session?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return

    if (event?.type === 'tool/call') {
      if (event?.data?.name !== 'skill') return
      const name = readSkillArgument(event?.data?.arguments)
      if (typeof name === 'string' && name.length > 0) rememberSkillUse(agentId, name, 'tool')
      return
    }

    if (event?.type !== 'user/message') return
    if (event?.data?.source?.kind !== 'user') return
    const content = event?.data?.content
    if (!Array.isArray(content)) return
    for (const block of content) {
      if (block?.type !== 'text' || typeof block.text !== 'string') continue
      for (const match of block.text.matchAll(SKILL_GESTURE)) {
        const name = match?.[2]
        if (typeof name === 'string' && name.length > 0) rememberSkillUse(agentId, name, 'gesture')
      }
    }
  }))

  // Drop everything held for a session that has closed, so the maps cannot grow
  // with host uptime.
  // The host hands this event `{ agent }`; the detector's own handler destructures
  // the same shape. Accepting both here is not defensive coding — the panel is
  // the side that has to be right, because a missed disposal leaves the last
  // session's skills and transcript on screen after the person closes it.
  ctx.on('agent/disposed', safe('agent-disposed', (payload) => {
    const agent = payload?.agent ?? payload
    const agentId = agent?.session?.id ?? agent?.session?.header?.id ?? agent?.id
    if (typeof agentId !== 'string' || agentId.length === 0) return
    // Write the session down before dropping it. Disposal is not deletion: the
    // host disposes every agent when it shuts down, so forgetting the file here
    // would empty the panel on every restart — the exact failure this work
    // removes. `release` flushes, then lets go of the memory.
    //
    // The transcript is dropped twice on purpose, and the two drops answer
    // different problems.
    //
    // Now, because the panel is read as soon as disposal returns: a closed
    // session that stays on screen until a promise settles is the bug this
    // handler exists to fix, and the read does not wait for us.
    //
    // Again when the release settles, because `release` can await a read of the
    // disk — a record that has never read must read before it writes — and that
    // read ends in `restore`, which hands the stored turn back to the transcript.
    // Dropping only afterwards would leave the closed session in memory for the
    // life of the process; dropping only now would let that same restore put it
    // back. Both paths drop it, so a failed write leaves nothing behind either.
    void sessionState
      .release(agentId)
      .then(() => { transcripts.forget(agentId) }, () => { transcripts.forget(agentId) })
    transcripts.forget(agentId)
    // A speed has no afterlife: the window is two seconds and the client stops
    // asking as soon as it reads `active: false`. Dropping the entry here is
    // about the map, not about the number — a host that runs for a week and
    // opens a thousand sessions should not hold a thousand empty windows.
    speeds.forget(agentId)
    // The prose preview is keyed by the same id and holds child buffers and
    // grace timers that would otherwise outlive a session that no longer exists.
    subagentPreview.forget(agentId)
    // The lookup guard is keyed by the same id: a session that is reopened later
    // in this process must be allowed to read its file again.
    hydratedSpeed.delete(agentId)
    // The two per-turn allowances are keyed by the same id and would otherwise
    // outlive the session they counted for: one integer per closed session, for
    // the life of the process. `turn/end` clears them in the ordinary case; this
    // is the case where no turn end ever arrives.
    savesThisTurn.delete(agentId)
    userSavesThisTurn.delete(agentId)
    // The bump comes before the forget, and it is the only notice the panel ever
    // gets that this session is gone. A browser watching a conversation that
    // ends keeps a healthy stream open -- nothing closes it, because the page is
    // still there -- so without this the column goes on describing a finished
    // session until the minute clock, which is exactly the case a push channel is
    // for. The payload is empty by now (`transcripts.forget` ran above), so the
    // read this wakes is the honest answer rather than a leftover.
    revisions.bump(agentId)
    // Same reason as the speed window: the counter is only ever read by a client
    // that is watching this session, and a host that runs for a week and opens a
    // thousand sessions should not keep a thousand numbers.
    revisions.forget(agentId)
    // The summariser keeps its own per-session record: which sessions have a
    // reader. That set gates the warm-up, and its doc is explicit that leaving
    // an entry behind changes the gate's question from "is somebody watching
    // this session" to "did anybody ever open it" — after which a host running
    // background sessions pays one model call per turn on every session whose
    // panel was opened once, however long ago.
    summariser.forget(agentId)
    // The suggested-next-step cache is keyed by session too, and a disposed
    // session will never be asked about again. Its maps are bounded by live
    // sessions only because of this line.
    suggestor.forget(agentId)
  }))

  // ------------------------------------------------------------- summariser --
  //
  // The only part of this package that spends money: one small model call per
  // completed turn. Built here rather than handed in because it belongs to the
  // panel's config, not the detector's.
  // --------------------------------------------------------- quick actions --
  //
  // No model call and no event handler: this is a file the person edits through
  // the panel. Built above the summariser so `applyOverride` (handed to the api
  // below) can reset both caches on a top-card switch without a temporal
  // dead zone.
  const quickActions = createQuickActions()

  /**
   * The workspace overview the Git top card draws.
   *
   * One reader for the whole host, not one per session: its cache and its
   * in-flight map are keyed by workspace, so two tabs watching two conversations
   * in the same repository share a single probe instead of paying five `git`
   * processes each. Nothing is persisted — a status from a previous process is
   * not a status — and nothing here runs unless the `/git` route is asked, which
   * only happens while that card is mounted.
   */
  const gitOverview = options?.gitOverview !== undefined && options.gitOverview !== null
    ? options.gitOverview
    : createGitOverview({ log })

  /**
   * The write half of the Git card.
   *
   * One engine for the whole host: its lock is keyed by repository root, so two
   * conversations in one checkout serialize against each other and two checkouts
   * do not. Nothing here runs unless a route asks — the engine has no timer.
   */
  const gitActions = options?.gitActions !== undefined && options.gitActions !== null
    ? options.gitActions
    : createGitActions({ log })

  /**
   * The independent review subagent.
   *
   * `on` is passed through so the engine can install its persona and its tool
   * restrictions on the child at `agent/created` — the only moment the child
   * exists and its context can still be shaped.
   */
  const gitReview = options?.gitReview !== undefined && options.gitReview !== null
    ? options.gitReview
    : createGitReview({
      on: (event, handler) => ctx.on(event, handler),
      log,
    })

  const summariser = new Summariser({
    config: () => liveConfig(),
    llm: () => service('llm'),
    log,
    // The stored half of a summary. Both are looked up at call time rather than
    // captured: `sessionState` is built above this line, but the session's
    // record may not exist yet — `summarySeen` answers `undefined` for a session
    // nothing has loaded, and `rememberSummary` creates the record itself.
    //
    // `rememberSummary` writes asynchronously through the store's one-second
    // coalescing timer, so the panel never waits for a disk write to draw, and a
    // process that dies within a second of a summary loses only that one.
    stored: (agentId) => sessionState.summarySeen(agentId),
    persist: (agentId, summary) => sessionState.rememberSummary(agentId, summary)
  })

  // ------------------------------------------------------------- suggestions --
  //
  // The second thing here that spends money, and the one that spends it least:
  // it has no event of its own. Where the summariser fires once per completed
  // turn whether or not anybody is looking, this fires only when the composer
  // asks, which it does for the one session in front of a person. A session
  // running in the background, or ten of them, cost nothing.
  //
  // That is also why nothing here is awaited on a turn boundary. The failure
  // this avoids is public: Qoder shipped it in 0.4.2 — "Prompt Suggestion
  // processing could block the next request; suggestion generation no longer
  // delays subsequent chat responses" — and a call that is only made from a
  // route handler cannot block a turn that is not asking for one.
  const suggestor = new Suggestor({
    config: () => liveConfig(),
    // Same reason as the summariser's: read through `service()`, never held.
    llm: () => service('llm'),
    // The two ends of the persisted ghost. Same shape as the summariser's pair
    // directly below, and for the same reason: the store owns the disk and this
    // file owns the decision, so neither has to know the other's rules.
    stored: (agentId) => sessionState.offerSeen(agentId),
    persist: (agentId, offer) => sessionState.rememberOffer(agentId, offer),
    log
  })

  // ------------------------------------------------------------- the pruner --
  //
  // A state file outlives the process that wrote it, so something has to notice
  // when its session is gone. Nothing announces that: the host emits no archive
  // or delete event, and `session/disposed` fires on an ordinary shutdown as
  // well, so listening to it would delete the file of every session on quit —
  // the opposite of the point.
  //
  // So the pruner asks the host instead of waiting to be told. Two questions,
  // both answered by the workspace registry:
  //
  //   * `archivedSessionIds` — sessions hidden from every grouping surface. The
  //     host keeps their directory on disk, so this is the only record that a
  //     person asked for them to go away.
  //   * `sessionKnown(id)` — whether the session still exists at all. Its own
  //     doc says a definite miss is the only thing that returns false, so a
  //     storage fault is never mistaken for a deleted session.
  //
  // Asked on a timer rather than once at mount: a session can be archived while
  // the host is running, and the file has to go then, not at the next restart.
  // The store gates the work itself (`PRUNE_INTERVAL_MS`), so a frequent timer
  // costs a timestamp comparison between sweeps.
  const PRUNE_TICK_MS = 60 * 1000

  /**
   * The two questions, in the shape the store takes them.
   *
   * Read through `service()` on every sweep, never held: the registry may be
   * activated after this plugin, and it is deliberately not in `inject` — an
   * optional dependency declared there stops the whole panel loading on a host
   * that does not have it, which is exactly the failure the panel's `inject`
   * list exists to avoid.
   *
   * @returns {object} the sources. Total by construction: a question the
   *   registry cannot answer yet is left out, and an unasked question removes
   *   nothing.
   */
  function pruneSources() {
    const registry = service('workspaceRegistry')
    if (registry === null || typeof registry !== 'object') return {}
    const sources = {}
    // Assigning a closure cannot throw; `service()` already swallows a lookup
    // that does. So the deletion check is always available.
    if (typeof registry.sessionKnown === 'function') {
      sources.known = (sessionId) => registry.sessionKnown(sessionId)
    }
    // This read is the one expression here that can throw. A cordis service is
    // provided before its `init` resolves, and this getter refuses to answer
    // until the registry's state is assigned — so "the service exists" does not
    // yet mean "it can answer".
    //
    // The failure is contained to this question rather than to the whole sweep.
    // Without an archive list there are no grounds to remove a file for being
    // archived; but "does this session still exist" is a different question, and
    // a session the host has deleted must not survive because a different
    // question went unanswered on the same tick.
    try {
      const archived = registry.archivedSessionIds
      if (Array.isArray(archived)) sources.archived = () => archived
    } catch {
      // Nothing to add. The deletion check above still runs.
    }
    return sources
  }

  ctx.effect(() => {
    const timer = setInterval(() => {
      // The sources are read here rather than inline as `prune`'s argument: an
      // argument is evaluated before `.catch` can be attached, so anything that
      // throws synchronously on the way in escapes the rejection guard and
      // becomes an `uncaughtException` in the host process.
      // `pruneSources` is total — it guards the one read able to throw — so this
      // needs no try of its own. `prune` is not: the deletion check it calls can
      // still fail asynchronously, and that is what the `.catch` below is for.
      const sources = pruneSources()
      // Never awaited by the tick: a slow sweep must not stack up behind itself.
      void sessionState.prune(sources).catch((error) => {
        log('session state: the sweep failed —', error instanceof Error ? error.message : String(error))
      })
    }, PRUNE_TICK_MS)
    // A pending sweep is not a reason to keep the host alive.
    if (typeof timer?.unref === 'function') timer.unref()
    return () => clearInterval(timer)
  }, 'ui-evolve: session state pruner')

  // ------------------------------------------------------------- the tool --
  //
  // Registered through `inject` rather than declared at the top: a profile that
  // does not serve `tools` cannot run a tool at all, but it can still show a
  // panel, and this plugin's job is the panel. Declaring it would turn "no tool
  // service" into "no cards", which is the wrong trade — the card works from
  // `session/event`, which every profile has.
  //
  // The tool records nothing itself. `transcript.js` reads the same arguments
  // off the `tool/call` event that feeds every other collection rule, so a turn's
  // paths all arrive on one path and a missing tool result cannot lose them.
  ctx.inject(['tools'], (toolCtx) => {
    const tools = toolCtx.tools
    if (tools === undefined || tools === null || typeof tools.register !== 'function') return
    ctx.effect(() => tools.register(createReportTool()), 'ui-evolve: report_output_files tool')
    // Off means off: the tool is not registered, so the model is never told it
    // can suggest, and no prompt sentence points at it. Checked here rather than
    // inside `execute` because a registered tool that always refuses still reads
    // as a capability in the model's catalogue.
    if (liveConfig().agentShortcuts === false) return

    // The suggestion strip is a field of this conversation's document, so the
    // tool writes through the same `SessionState` the panel reads — there is no
    // second writer and no second validation. `userHas` asks the person's own
    // card first, so a suggestion cannot duplicate a shortcut they saved by
    // hand; `budget` is the per-turn allowance, cleared on `turn/end` above.
    ctx.effect(
      () =>
        tools.register(
          createShortcutTool({
            // Registered at mount, but the panel switch must take effect now:
            // turning it off cannot unregister the tool, so `execute` refuses.
            enabled: () => liveConfig().agentShortcuts !== false,
            suggestionsFor: () => sessionState,
            // Read from the turn's opening message, not from anything the model
            // says about its intent: see `wantsShortcut` for why the host
            // decides which list a save belongs in.
            askedForShortcut: (agentId) => wantsShortcut(transcripts.view(agentId)?.asked ?? ''),
            userHas: async (draft, agent) => {
              if (quickActions === undefined || typeof quickActions.list !== 'function') return false
              try {
                const items = await quickActions.list('all', workspaceFor(agent), agent?.id)
                return items.some(item => item.kind === draft.kind && item.name === draft.name && item.value === draft.value)
              } catch {
                // A card that cannot be read is not a reason to refuse a
                // suggestion; the duplicate this was meant to prevent is one
                // grey row, which the person can dismiss.
                return false
              }
            },
            budget: shortcutBudget,
            // The person's own card, written through its store so there is one
            // validator and one cap. `scope` is fixed to `project` and the
            // workspace key comes from the session: a requested shortcut belongs
            // where it was asked for, and the model does not get to widen that
            // to every workspace.
            userSave: async (draft, agent) => {
              if (quickActions === undefined || typeof quickActions.add !== 'function') {
                return { ok: false, reason: 'the personal shortcut card is not wired up in this build' }
              }
              const sessionId = typeof agent?.session?.id === 'string' ? agent.session.id : ''
              try {
                return await quickActions.add({
                  ...draft,
                  scope: 'project',
                  cwd: workspaceFor(agent),
                  ...(SAFE_SESSION.test(sessionId) ? { sessionId } : {}),
                })
              } catch (failure) {
                return { ok: false, reason: String(failure?.message ?? failure) }
              }
            },
            userBudget: userShortcutBudget,
            onChange: (agentId) => {
              if (typeof agentId === 'string' && agentId.length > 0) revisions.bump(agentId)
            }
          })
        ),
      'ui-evolve: create_shortcut tool'
    )
  })

  // ------------------------------------------------------ shortcut hint --
  //
  // `create_shortcut` exists, but a model in the middle of a long turn does not
  // think about it. Two moments are worth a sentence, and only two: a command
  // that ran more than once, and files the turn declared. Both are evidence the
  // model already produced — neither is an instruction to save anything.
  //
  // There is no "before the final answer" hook in this host: `turn/end` fires
  // after the model has spoken, and the only channel that reaches it while it
  // is still working is this one, rendered per step. So the sentence is
  // published at the first step after the repetition and kept byte-identical to
  // the end of the turn. That is what makes "at most once per turn" true, and
  // it means the model sees it on the step where it writes its answer — the
  // part of the turn that "about to finish" actually names.
  //
  // It is deliberately not a standing instruction. A permanent reminder is read
  // on every step of every turn — `skill-evolve`'s hint module measured 79,896
  // characters of hint text over 132 snapshots on one real transcript — and it
  // would ask for a suggestion after every delivery, including the ones nobody
  // will ever reopen. The text flips at most twice in a turn: once when a
  // delivery lands, once when the turn ends.
  ctx.inject(['systemPrompt'], (promptCtx) => {
    const systemPrompt = promptCtx.systemPrompt
    if (systemPrompt === undefined || systemPrompt === null || typeof systemPrompt.context !== 'function') return
    ctx.effect(
      () =>
        systemPrompt.context({
          name: 'ui-evolve:shortcut-hint',
          order: 122,
          required: false,
          text: (assembly) => {
            if (liveConfig().agentShortcuts === false) return ''
            const agentId = assembly?.agent?.id
            if (typeof agentId !== 'string' || agentId.length === 0) return ''
            const view = transcripts.view(agentId)
            // The four facts, and the priority between them, are decided in
            // `shortcutHint` so the sentence and the tool that acts on it are
            // tested together. The declared list, not the card's chosen rows:
            // the card also draws documents the turn merely wrote, and telling
            // the model "this turn delivered x.md" when nobody was handed
            // anything would spend a slot on a file the person never received.
            return shortcutHint({
              suggested: sessionState.shortcutsSeen(agentId).length > 0,
              asked: wantsShortcut(view?.asked ?? ''),
              repeat: view?.repeats,
              declared: view?.declared ?? [],
            })
          }
        }),
      'ui-evolve shortcut hint'
    )
  })

  // ----------------------------------------------------------- panel route --
  //
  // `webServer` is declared in `inject`, so this runs only when the service is
  // really up. Reading it eagerly through `service()` was wrong: cordis hands
  // back a service whose fiber is already active, so `register` from the plugin's
  // own `apply` could see `undefined` and silently skip — the client then
  // rendered and every request 404'd.
  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer
    if (webServer === undefined || webServer === null || typeof webServer.register !== 'function') return

    /**
     * The skill half, when it is installed.
     *
     * Read on every request rather than once at mount: cordis may activate a
     * sibling plugin after this one, and caching the first answer would leave the
     * panel permanently without a candidate button depending on load order.
     *
     * @returns {object | undefined} the service.
     */
    function skillHalf() {
      const half = service('skillEvolve')
      return half !== null && typeof half === 'object' ? half : undefined
    }

    /**
     * A pass-through to one member of the skill half, or nothing.
     *
     * Returns `undefined` when the other package is not installed, so `api.js`
     * takes its own "not wired up" branch. Every route already has one: the
     * candidate dialog shows *unavailable* rather than an empty queue, and the
     * Suggest button reports a reason instead of success.
     *
     * Substituting a plausible value here — `[]`, `0`, `'unavailable'` — destroys
     * the only signal those branches have. `'unavailable'` was the worst of the
     * three: it is a string that matches none of the four refusals `api.js`
     * knows, so it fell through to `{ ok: true }` and the button reported success
     * for a hint that was never queued.
     *
     * The closure looks the service up on every call rather than capturing it
     * once, because cordis may activate the sibling plugin after this one.
     *
     * @param {string} member - method name on the `skillEvolve` service.
     * @returns {((...args: unknown[]) => unknown) | undefined} the forwarder.
     */
    function halfDependency(member) {
      return (...args) => {
        const half = skillHalf()
        if (half === undefined || typeof half[member] !== 'function') return undefined
        try {
          return half[member](...args)
        } catch (error) {
          log(`panel: ${member} failed:`, error instanceof Error ? error.message : String(error))
          return undefined
        }
      }
    }

    /**
     * The directory a Git action runs in.
     *
     * One function for the reads and the writes, so the route's `agent` and the
     * card's overview cannot disagree about which checkout is being described.
     *
     * @param {string} agentId - the session.
     * @returns {string} the workspace, or `''`.
     */
    function directoryFor(agentId) {
      return workspaceFor(service('agents')?.get?.(agentId))
    }

    /**
     * The answer every Git action gives a session with no working directory.
     *
     * A profile without a workspace service, or an agent that has not started,
     * resolves to `''`. Handing that to the engine would run git in the host
     * process's own directory, which is neither the person's repository nor one
     * the route may touch.
     *
     * @returns {{ ok: boolean, code: string, error: string }} the refusal.
     */
    function noWorkspace() {
      return { ok: false, code: 'NO_WORKSPACE', error: '这个会话还没有工作目录，无法执行 Git 操作。' }
    }

    /**
     * Run one write and drop the cached overview, whatever its outcome.
     *
     * A write that failed halfway — a stash pushed before a refused switch, a
     * commit that landed before a rejected push — has still changed the checkout,
     * so the two-second cache is describing a tree that no longer exists.
     *
     * @param {string} agentId - the session.
     * @param {(cwd: string) => Promise<any>} run - the write.
     * @returns {Promise<any>} its answer.
     */
    async function writeAndRefresh(agentId, run) {
      const cwd = directoryFor(agentId)
      // An empty workspace would run git in the host process's own directory.
      // The read half already refuses this session; the write half must too.
      if (cwd.length === 0) return noWorkspace()
      try {
        return await run(cwd)
      } finally {
        gitOverview.invalidate(cwd)
      }
    }

    // DSH 0.3.0's `connection.admit` reads `this.authentication`, and cordis
    // rewrites that read as a lookup of `connection.authentication` on the
    // *calling* context. A context that never injected the sub-service throws
    // "cannot get property ... without inject", so calling admit from this
    // plugin's own context turned every cold-start request into a fail-closed
    // 503. The child context below declares both services, so the same call
    // resolves authentication normally from the first millisecond.
    //
    // Optional on purpose: a host with no connection service, or a 0.2.x host
    // with only `requestRejection`, never satisfies the inject, and admission
    // falls back to the per-request `service('connection')` read. The effect
    // cleanup drops the reference when either service unloads or reloads, so a
    // disposed connection is never used and the reload window falls back to
    // the pending-503 guard below.
    let admittedConnection
    let lastAdmitError = ''
    if (typeof ctx.inject === 'function') {
      ctx.inject(['connection', 'connection.authentication'], (connCtx) => {
        const conn = connCtx.connection
        if (conn === undefined || conn === null || typeof conn.admit !== 'function') return
        connCtx.effect(() => {
          admittedConnection = conn
          return () => {
            if (admittedConnection === conn) admittedConnection = undefined
          }
        }, 'ui-evolve: connection admission')
      })
    }

    /**
     * Call `admit` with a deduplicated diagnostic on failure.
     *
     * The fail-closed decision stays in the anchored catch inside `admission`;
     * this wrapper only makes a throwing provider visible in the log — once per
     * distinct message, cleared on the next success — instead of a silent 503
     * nobody can diagnose. The error is rethrown so that catch still decides.
     *
     * @param {any} conn - the connection service to ask.
     * @param {any} req - the request.
     * @returns {any} the host's decision, untouched.
     */
    const admitWithLog = (conn, req) => {
      try {
        const decision = conn.admit(req)
        lastAdmitError = ''
        return decision
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message !== lastAdmitError) {
          lastAdmitError = message
          log('panel: connection.admit failed:', message)
        }
        throw error
      }
    }

    const api = createPanelApi({
      config: () => liveConfig(),
      whenReady: () => whenPrefs,

      /**
       * Whether the host will vouch for this request.
       *
       * The panel serves the person's own conversation, and a loopback listener
       * is reachable by every process on the machine, so the route has to ask the
       * same question the host's own `/api` route asks.
       *
       * DSH 0.3.0+ exposes that question as the synchronous `connection.admit(req)`,
       * which answers `{ rejection: 401 | 403 | 503 }` for a request it refuses
       * (no valid credential, untrusted host, disposed connection) and `{ peer }`
       * for one it is willing to serve. Anything else it returns — a promise, an
       * empty object, a thrown error — is fail-closed 503: a gate that cannot read
       * its answer must not serve the request.
       *
       * Older hosts exposed the same decision as `connection.requestRejection(req)`
       * (401 / 403 / `undefined`); it remains as a fallback so those hosts and the
       * unit simulations built on them keep working.
       *
       * Read through `service()` on every request rather than captured at apply
       * time: a host that installs its connection service after this plugin would
       * otherwise be permanently unauthenticated. Deliberately absent from the
       * top-level `inject` — the panel must still load, and still work, on a host
       * with no connection service at all. The optional child-context inject
       * above is the preferred source when it resolves: only a context that
       * declared `connection.authentication` may call `admit` without cordis
       * throwing on the `this.authentication` read, and its effect cleanup keeps
       * the reference from outliving the connection.
       */
      admission(req) {
        const found = admittedConnection ?? service('connection')
        // Watched rather than raw so a throwing provider is logged once per
        // distinct message; the anchored gates below are unchanged.
        const connection = found !== undefined && typeof found.admit === 'function'
          ? { admit: (req) => admitWithLog(found, req) }
          : found
        if (connection !== undefined && typeof connection.admit === 'function') {
          let decision
          try {
            decision = connection.admit(req)
          } catch {
            return 503
          }
          if (typeof decision?.rejection === 'number') return decision.rejection
          if (decision?.peer !== undefined && decision?.peer !== null) return undefined
          // A promise, null, or any malformed answer lands here: fail closed.
          return 503
        }
        if (connection !== undefined && typeof connection.requestRejection === 'function') {
          return connection.requestRejection(req)
        }
        // `undefined` has two causes and they point in opposite directions. A host
        // that has no connection service at all cannot vouch for anything, and its
        // panel must keep working -- that is the case this dep is optional for. A
        // host that has one which is merely not active yet (cordis resolves a
        // service strictly: a provider whose fiber has not settled reads as
        // absent) is a boot or reload window, and serving the panel open for its
        // duration is exactly the hole this gate exists to close.
        //
        // Asking again without the strictness separates them: something there but
        // not ready means wait, nothing there at all means there is nobody to ask.
        let pending
        try {
          pending = typeof ctx.get === 'function' ? ctx.get('connection', false) : undefined
        } catch {
          pending = undefined
        }
        if (pending !== undefined) return 503
        return undefined
      },

      /**
       * Panel switches.
       *
       * The panel-only keys are saved to `panel-prefs.json` so a restart lands
       * where the person left them; every other key is honoured for this
       * process only. The write is deliberately not awaited: the switch has
       * already taken effect in memory and the panel redraws on the reply, and
       * making the reply wait on a disk rename would put the state directory's
       * latency in front of a click.
       */
      applyOverride(next) {
        const wasReserved = liveConfig().topCard !== 'recap'
        Object.assign(overrides, next)
        if (isTopCard(next?.topCard) === true) {
          // The promise is stored on the store itself, so two quick switches
          // still write in the order they were made. The fold-in sees the
          // override already in `overrides` and leaves it alone.
          void panelPrefs.set('topCard', next.topCard)
        }
        if (typeof next?.showSpeedBadge === 'boolean') void panelPrefs.set('showSpeedBadge', next.showSpeedBadge)
        if (isSuggestSurface(next?.suggestSurface) === true) void panelPrefs.set('suggestSurface', next.suggestSurface)
        if (typeof next?.reducedMotion === 'boolean') void panelPrefs.set('reducedMotion', next.reducedMotion)
        const isReserved = liveConfig().topCard !== 'recap'
        // Keep the derived key in step with the source key. Without the delete,
        // switching back to the summary would leave `panelSummary: false` in the
        // overrides and the setting would look broken rather than derived.
        //
        // The delete must not undo an explicit value from the same patch: "切回
        // 总结" sends `{ topCard: 'recap', panelSummary: true }` in one call, and
        // a host config that says `panelSummary: false` would otherwise win --
        // the click would land on the summary card with the summary still off.
        if (isReserved === true) overrides.panelSummary = false
        else if (wasReserved === true && typeof next?.panelSummary !== 'boolean') delete overrides.panelSummary
        // Anything cached was answered for the other card. Dropping it is not
        // about the money (nothing is called here) but about not handing back a
        // summary produced under settings the person has since changed.
        if (wasReserved !== isReserved) {
          summariser.reset()
          suggestor.reset()
        }
      },

      transcripts,
      summariser,
      suggestor,
      sessionState,

      /**
       * The subagent prose preview.
       *
       * The tracker itself, not a wrapper: the `/subagent-preview` route needs
       * only its `read`, and the tracker exposes no writer a route could reach —
       * writes happen only from the host event handlers above.
       */
      subagentPreview,

      /**
       * The live speed reading for one session.
       *
       * A function rather than the meter itself so the route cannot reach
       * `push`/`settle`: the only writer to a speed is the event stream, and a
       * route that could also write one would be a second author for a number
       * whose whole meaning is "this is what arrived".
       */
      speedOf(agentId) {
        const current = speeds.read(agentId)
        // A session this process has already settled needs nothing from disk.
        if (current.last !== null) return current
        if (hydratedSpeed.has(agentId)) return current
        hydratedSpeed.add(agentId)
        // The route answers synchronously, so the session file is read through
        // the existing one-shot loader rather than a second reader: `readSpeed`
        // answers from memory at once and starts the load when the record has
        // never been read. Nothing here falls back to the host's session average
        // — the badge describes the last step or the last two seconds, never the
        // whole conversation.
        const stored = sessionState.readSpeed(agentId)
        if (stored !== null) {
          speeds.hydrateLast(agentId, stored)
          return speeds.read(agentId)
        }
        // The load `readSpeed` started has not landed yet. When it does, install
        // what it found and let `hydrateLast` move the revision, which is what
        // wakes the long poll already waiting on this session.
        void Promise.resolve(sessionState.load(agentId)).then(() => {
          const late = sessionState.readSpeed(agentId)
          if (late !== null) speeds.hydrateLast(agentId, late)
        }, () => { /* a session whose file cannot be read keeps its live reading */ })
        return current
      },

      /**
       * The counter a waiting speed request compares against.
       *
       * A number, not the reading: the long poll only has to notice that
       * something happened, and building two rounded numbers per waiting client
       * per second to throw them away is the work this avoids. It also keeps the
       * route from being able to write a speed, which `speedOf` alone already
       * guarantees for the same reason — the event stream is the only author.
       */
      speedRevision(agentId) {
        return speeds.revisionOf(agentId)
      },

      /**
       * The counter a waiting panel request compares against.
       *
       * Kept next to `speedRevision` because the two answer the same question
       * about different subjects, and keeping them apart in the deps is what
       * stops one route from being able to write the other's number.
       */
      panelRevision(agentId) {
        return revisions.read(agentId)
      },

      /**
       * Hear about a change the moment it happens, for the pushed stream.
       *
       * The wait route could ask the counter on a clock; a stream cannot, because
       * nothing would ever wake it. Handing the subscription down rather than
       * letting the api module hold the `Revisions` instance keeps the one writer
       * (this file, at the six `revisions.bump` sites in the event handlers plus
       * `panelBump` and the summary landing below) and the readers apart.
       */
      panelSubscribe(listener) {
        return revisions.subscribe(listener)
      },

      /**
       * Record a change that happened outside the session's event stream.
       *
       * Approving or discarding a candidate moves `pendingCandidates`, which is
       * part of the panel payload, and that path touches no session at all. It
       * still goes through this class rather than a counter of its own: one
       * writer, one number, one thing to reason about when a frame is late.
       */
      panelBump,

      /**
       * MCP tool names this session called.
       *
       * Per session, not per process: two conversations in one host have
       * different servers in play, and a panel that listed the union was
       * describing the host rather than the conversation it belongs to.
       */
      mcpTools(agentId) {
        return sessionState.toolsSeen(agentId)
      },

      /**
       * Recency sequence for skills and MCP servers, on one shared clock.
       *
       * Built on read rather than stored: the entry holds each thing's position,
       * and deriving the map keeps a caller from mutating the record the next
       * write will persist.
       */
      recentUse(agentId) {
        return sessionState.recency(agentId)
      },

      /**
       * Skill names this session loaded, each with the path that loaded it.
       *
       * Handed to the panel as-is: which of them the host would actually have
       * injected depends on the registry row, and `describeSkills` is the layer
       * that holds the snapshot.
       */
      skillsUsed(agentId) {
        return sessionState.skillsUsed(agentId)
      },

      /**
       * Files this session edited, newest first.
       *
       * Per session and cumulative, because the output card describes the
       * conversation's work rather than the last turn's. The list is paths
       * only: whether a file still exists, how big it is and when it was last
       * written are answered by the route that reads it, which stats each path
       * at read time instead of trusting a size remembered from a turn that has
       * long since ended.
       */
      filesSeen(agentId) {
        return sessionState.pathsSeen(agentId)
      },

      routeFor,

      /**
       * The host's own skill registry.
       *
       * Deliberately not a second discovery implementation: a separate walk of
       * the skill roots would drift from what the model can actually load, and
       * the panel's claim is "these are the skills this session has".
       */
      skills() {
        return service('skills')
      },

      /** A scope object the host's skill APIs accept for one agent. */
      execFor(agentId) {
        const agent = service('agents')?.get?.(agentId)
        return { scope: agent, cwd: workspaceFor(agent) }
      },

      cwdFor(agentId) {
        return workspaceFor(service('agents')?.get?.(agentId))
      },

      /**
       * The Git overview of one session's workspace.
       *
       * The directory comes from the same `workspaceFor` every other
       * workspace-scoped answer uses, and never from the request: a route that
       * accepted a path would let a page name any directory on the machine and
       * have this process describe it. `force` is a refresh, and it means "skip
       * the two-second cache", not "ignore the failure cooldown".
       */
      readGitOverview(agentId, force) {
        return gitOverview.read(workspaceFor(service('agents')?.get?.(agentId)), { force: force === true })
      },

      /**
       * The Git card's actions, one dependency per route.
       *
       * The directory is resolved here from `workspaceFor`, exactly like every
       * other workspace-scoped answer: a route that accepted a path would let a
       * page point a `commit` at any checkout on the machine. The model route is
       * the session's own (`routeFor`), because it is proven reachable and
       * authorised for this account — the same rule the summariser follows.
       */
      gitBranches(agentId, query) {
        const cwd = directoryFor(agentId)
        return cwd.length === 0 ? noWorkspace() : gitActions.listBranches(cwd, query)
      },

      gitCheckout(agentId, body) {
        return writeAndRefresh(agentId, (cwd) => gitActions.checkoutBranch(cwd, body))
      },

      gitCreateBranch(agentId, body) {
        return writeAndRefresh(agentId, (cwd) => gitActions.createBranch(cwd, body))
      },

      gitCommitMessage(agentId, body) {
        const cwd = directoryFor(agentId)
        if (cwd.length === 0) return noWorkspace()
        return gitActions.generateCommitMessage({
          cwd,
          includeUnstaged: body?.includeUnstaged === true,
          llm: service('llm'),
          route: routeFor(agentId),
        })
      },

      gitCommit(agentId, body) {
        return writeAndRefresh(agentId, (cwd) => gitActions.commitChanges({
          cwd,
          targetMode: body?.targetMode === 'new' ? 'new' : 'current',
          newBranch: body?.newBranch,
          message: body?.message,
          includeUnstaged: body?.includeUnstaged === true,
          push: body?.push === true,
          llm: service('llm'),
          route: routeFor(agentId),
        }))
      },

      gitPush(agentId) {
        return writeAndRefresh(agentId, (cwd) => gitActions.pushBranch(cwd))
      },

      /**
       * Start the independent Codex review.
       *
       * Every service is looked up per call: `subagents` may be activated after
       * this plugin, and a profile without it must still load the panel. The
       * engine refuses rather than degrading to a fork.
       */
      startGitReview(agentId) {
        const agent = service('agents')?.get?.(agentId)
        return gitReview.start({
          agentId,
          parent: agent,
          subagents: service('subagents'),
          tools: service('tools'),
          cwd: workspaceFor(agent),
          readOverview: (cwd, readOptions) => gitOverview.read(cwd, readOptions),
        })
      },

      /**
       * The shortcut list the panel's other top card draws.
       *
       * One instance for the whole host, not one per session or per workspace:
       * the file is a person's own list of commands they keep reaching for, and
       * a copy per workspace would mean the same shortcut has to be created
       * again in every folder. Which entries a given view shows is decided by
       * `inFilter` / `forScope`, not by which instance answered.
       */
      quickActions,

      /**
       * The suggestion strip for one conversation.
       *
       * A separate dependency from `quickActions` on purpose: they are two
       * files with two lifetimes, and the strip's owner is `session-state` —
       * the same object that writes the conversation document. Reading the
       * strip through the person's store would have made a `quick-actions.json`
       * lookup decide what is drawn in a per-conversation card.
       */
      shortcutsFor(agentId) {
        if (liveConfig().agentShortcuts === false) return []
        return sessionState.shortcutsSeen(agentId)
      },

      /** One suggestion by id, without removing it. Promotion reads it first. */
      findShortcut(agentId, id) {
        if (liveConfig().agentShortcuts === false) return undefined
        return sessionState.shortcutsSeen(agentId).find(item => item.id === id)
      },

      markShortcutSeen(agentId, id) {
        if (liveConfig().agentShortcuts === false) return false
        return sessionState.markShortcutSeen(agentId, id)
      },

      takeShortcut(agentId, id) {
        if (liveConfig().agentShortcuts === false) return undefined
        return sessionState.takeShortcut(agentId, id)
      },

      /**
       * Whether the skill half wrote a skill.
       *
       * Delegated rather than reimplemented: ownership is a marker in the file,
       * and the package that writes that marker is the one that should decide
       * what it means. Without the detector nothing is owned by it, so `false`
       * is the correct answer rather than an error.
       */
      async isOwned(skillName) {
        const half = skillHalf()
        if (typeof half?.isOwned !== 'function') return false
        try {
          return (await half.isOwned(skillName)) === true
        } catch {
          return false
        }
      },

      /**
       * Ask the model to propose a skill.
       *
       * The panel cannot file a candidate itself — only the model knows what the
       * procedure was — so the button queues a hint into the next step and the
       * model decides whether there is anything worth submitting.
       */
      requestProposal: halfDependency('requestProposal'),

      /**
       * The queue as rows, for the panel's candidate dialog.
       *
       * `listCandidates` on the far side is the annotated view: it recomputes
       * staleness, so a row whose base file changed since it was proposed arrives
       * marked. Passing the raw file through would show every row as live and let
       * the card offer an approve that `approve()` is about to refuse.
       */
      listCandidates: halfDependency('listCandidates'),

      /**
       * Approve one candidate by id, then by name.
       *
       * Delegated whole: the immutable-payload replay, the evidence gate and the
       * staleness check all live behind that call, and a second implementation
       * here would be a second set of rules for the same file.
       */
      approveCandidate: halfDependency('approveCandidate'),

      /**
       * Discard one candidate by id, then by name.
       *
       * Same rule as `approveCandidate`: a stale row and a live row can share a
       * name, and the dialog offers a ✕ on both.
       */
      discardCandidate: halfDependency('discardCandidate'),

      /**
       * Candidates waiting for approval, for the panel's badge.
       *
       * The far side annotates the queue and caches the answer for a few seconds,
       * invalidating it whenever the file it came from changes. Not a counter kept
       * in memory: a second session, a slash command and the panel all write the
       * same file, and a count read here would be wrong the moment any of them ran.
       * Not a fresh disk sweep per panel either — that was the cost this dependency
       * used to add to every refresh of every open panel.
       */
      pendingCandidates: halfDependency('pendingCandidates'),

      /**
       * The managed-skill catalog with lifecycle metadata, for the skills card.
       *
       * Same pass-through rule as the queue: the far side merges the registry,
       * the frontmatter and the ledger, so a second derivation here would be a
       * second opinion about what stage a skill is in.
       */
      listSkillsMeta: halfDependency('listSkillsMeta'),

      /** Record a person's verdict on one skill. Object arg, per the service contract. */
      recordSkillFeedback: halfDependency('recordSkillFeedback'),

      /** Pin/demote/lock one skill. Object arg, per the service contract. */
      updateSkillRank: halfDependency('updateSkillRank'),

      /** Roll one ledger entry back, fail-closed. Returns the safety entry id. */
      rollbackLedgerEntry: halfDependency('rollbackLedgerEntry'),

      /** The archived packages, for the governance dialog. */
      listArchivedSkills: halfDependency('listArchivedSkills'),

      /** Archive one owned skill (manual path). Returns `{ ok, archived, ledgerEntryId }`. */
      archiveSkill: halfDependency('archiveSkill'),

      /** Restore one archived skill, refusing a name collision. */
      restoreSkill: halfDependency('restoreSkill'),

      /** The curator's interval anchor, counts and read-only preview. */
      curatorStatus: halfDependency('curatorStatus'),

      /** Run the idle sweep on demand; `{ dryRun }` previews without changing anything. */
      runCurator: halfDependency('runCurator'),

      /**
       * The routes a summary may be built with.
       *
       * Listed from the host's model registry rather than hard-coded, because
       * which providers an account can actually call is the host's knowledge,
       * not this plugin's.
       */
      async modelCatalog() {
        const llm = service('llm')
        if (llm === undefined || typeof llm.listProviders !== 'function') return []
        try {
          const providers = llm.listProviders()
          if (!Array.isArray(providers)) return []
          const out = []
          for (const provider of providers) {
            const id = provider?.id ?? provider?.name
            if (typeof id !== 'string' || id.length === 0) continue
            // The host does not fill `provider.models`; the models of a provider
            // come from a second call. This read `provider.models ?? []`, so on
            // the live host every provider advertised an empty list and the
            // panel's model picker had nothing to offer -- which is also why a
            // route could never be pinned there. Both shapes are kept: a host
            // that does publish `models` inline still works.
            let models = []
            if (typeof llm.listModels === 'function') {
              try {
                models = await llm.listModels(id)
              } catch (error) {
                models = []
              }
            }
            if ((!Array.isArray(models) || models.length === 0) && Array.isArray(provider?.models)) models = provider.models
            out.push({
              provider: id,
              models: (Array.isArray(models) ? models : [])
                .filter((model) => typeof model?.id === 'string' && model.id.length > 0)
                .map((model) => ({ id: model.id, name: model.name ?? model.id }))
            })
          }
          return out
        } catch (error) {
          log('panel: could not list models:', error instanceof Error ? error.message : String(error))
          return []
        }
      },

      log
    })

    webCtx.effect(
      () => {
        const unregister = webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: api })
        return () => {
          // The route is about to stop existing. A browser mid-stream would hold
          // a response nothing will write to again, and `EventSource` would keep
          // retrying against a path that answers 404 from that moment on. Ending
          // the streams first is what makes the reload invisible instead of a
          // column that flickers and then reconnects on its own schedule.
          if (typeof api.closeStreams === 'function') api.closeStreams()
          unregister()
        }
      },
      'ui-evolve: panel api'
    )
  })

  // The skill half announces its own writes (queue appends, approvals,
  // feedback, rank changes, rollbacks). None of those touch a session event,
  // so without this subscription a second tab would keep the old badge until
  // the minute clock. Injected rather than read once at apply: cordis may
  // activate skill-evolve after this plugin, and the child context is what
  // makes the subscription appear then — and disappear when it unloads.
  ctx.inject(['skillEvolve'], (skillCtx) => {
    const half = skillCtx.skillEvolve
    if (half === undefined || half === null || typeof half.onChange !== 'function') return
    skillCtx.effect(
      () => {
        const detach = half.onChange(() => {
          // The change is process-wide (one queue file, one registry), so every
          // session with a counter is told. Bumping an existing key cannot grow
          // the map being iterated.
          for (const agentId of revisions.sessions.keys()) panelBump(agentId)
        })
        return () => { if (typeof detach === 'function') detach() }
      },
      'ui-evolve: skill change bump'
    )
  })

  // One teardown for every grace timer the preview owns. The plugin's dispose
  // must not leave a finished child's eviction timer armed for a panel that no
  // longer draws it.
  ctx.effect(
    () => () => { subagentPreview.dispose() },
    'ui-evolve: subagent preview'
  )

  // The workspace reader has no timer of its own, so there is nothing to stop
  // mid-flight. Disposing drops the cache and the failure windows: a reload
  // mounts a fresh reader, and a cooldown from the previous process would
  // otherwise silence a repository that has since been fixed.
  ctx.effect(
    () => () => { if (typeof gitOverview.dispose === 'function') gitOverview.dispose() },
    'ui-evolve: git overview'
  )

  // Neither engine has a timer of its own, but both can hold something: the
  // review table holds live child sessions and the action engine holds queued
  // writes. Disposing the plugin has to stop the children it started, or they
  // keep running for a panel that no longer draws them.
  ctx.effect(
    () => () => {
      if (typeof gitReview.dispose === 'function') gitReview.dispose()
      if (typeof gitActions.dispose === 'function') gitActions.dispose()
    },
    'ui-evolve: git actions'
  )

}
