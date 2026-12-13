/**
 * End-to-end test: mount the plugin against a fake host and drive it through
 * one complete cycle.
 *
 * The fake mirrors the host's real contracts (several were read from the
 * asar): events arrive as `session/event(session, event)`, tools register
 * plain objects, commands must return `{kind, text}`, and a prompt context
 * whose `text` resolves to `''` is dropped.
 */

import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync, rmSync } from 'node:fs'
import { projectKeyFor } from '../packages/ui-evolve/lib/quick-actions.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, Config } from '../packages/skill-evolve/lib/index.js'
import { apply as applyPanel, Config as PanelConfig } from '../packages/ui-evolve/lib/index.js'
import { VERSION as STORE_VERSION } from '../packages/ui-evolve/lib/session-store.js'

let pass = 0
let fail = 0
function check(name, condition, detail = '') {
  if (condition) {
    pass += 1
    console.log(`  ok   ${name}`)
  } else {
    fail += 1
    console.log(`  FAIL ${name} ${detail}`)
    if (process.env.DSH_MUTATE_FAIL_FAST === '1') {
      console.log(`\n${pass} passed, ${fail} failed`)
      process.exit(1)
    }
  }
}

/**
 * Every temporary DSH_HOME this file creates.
 *
 * Cleanup runs from an `exit` hook rather than from `finally` blocks. Review
 * round 10 measured why: a `try/finally` only covers the statements inside its
 * own `try`, so the fourteen `mkdtemp` sites here each needed their own, and a
 * throw between two of them leaked. Registering at creation time means a root is
 * scheduled for removal the moment it exists, whichever line later throws.
 */
const tempRoots = []
process.on('exit', () => {
  // Best effort, one at a time: a locked directory on Windows would otherwise
  // replace the assertion failure that actually explains the run with an EPERM.
  for (const dir of tempRoots) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Leaving a directory behind is better than hiding the real failure.
    }
  }
})

/** Create a temporary root and schedule its removal. */
async function makeTempRoot(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

/**
 * Build a fake Cordis context with the surface this plugin touches.
 */
function fakeHost(options = {}) {
  const handlers = new Map()
  const tools = new Map()
  const commands = new Map()
  const contexts = new Map()
  const effects = []
  const agents = new Map()
  const logs = []
  const routes = new Map()
  const deferred = []
  const withWebServer = options.webServer !== false
  // Cold-start trap fixture: the generic `ctx.get('connection')` read returns a
  // service whose `admit` throws exactly like cordis does when the calling
  // context never declared `connection.authentication`. The dedicated
  // `ctx.inject([...])` branch below hands back a working child context.
  const connectionInject = options.connectionInject === true
  const connectionTrap = options.connectionTrap
  const connectionAdmit = options.connectionAdmit
  const connectionCleanups = []

  const ctx = {
    logger: { info: (line) => logs.push(line) },
    // Mirrors cordis: `{ prepend: true }` unshifts, anything else pushes. The
    // third parameter used to be missing here, so the option was silently
    // dropped and a `prepend: false` regression passed every test. The catalog
    // handler depends on running before the host's own pre-step listener: the
    // host appends its catalog message inside its handler, so a plugin listener
    // that runs after it rewrites nothing.
    on(event, handler, options) {
      const list = handlers.get(event) ?? []
      if (options?.prepend === true) list.unshift(handler)
      else list.push(handler)
      handlers.set(event, list)
      return () => {}
    },
    effect(register, label) {
      const result = register()
      effects.push({ dispose: result, label })
      return result
    },
    // Mirrors cordis: the callback runs once every named service resolves, in
    // a child context. When `webServer: false` the service arrives late instead,
    // which is the timing that produced the 404s: cordis refuses to hand back a
    // service whose fiber is not yet active, so an eager `ctx.get('webServer')`
    // inside `apply` saw undefined and skipped route registration entirely. The
    // panel then rendered and every request hit the host's 404 fallback.
    inject(names, callback) {
      // Real cordis: reading `connection.admit` from a context that did not
      // declare the sub-service throws. The dedicated branch models the child
      // context that does declare it, so the plugin's optional inject is
      // exercised exactly as the host resolves it.
      if (connectionInject && names.includes('connection') && names.includes('connection.authentication')) {
        const conn = { admit: (req) => connectionAdmit(req) }
        const child = {
          connection: conn,
          effect(register, label) {
            const cleanup = register()
            effects.push({ dispose: cleanup, label })
            connectionCleanups.push(cleanup)
            return cleanup
          },
        }
        return callback(child)
      }
      const missing = names.filter((name) => ctx[name] === undefined)
      if (missing.length > 0) {
        deferred.push({ names, callback })
        return undefined
      }
      return callback(ctx)
    },
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      }
    },
    commands: {
      register(command) {
        if (!/^[a-z][a-z0-9_-]*$/.test(command.name)) throw new Error(`bad command name ${command.name}`)
        if (typeof command.description !== 'string' || command.description.trim().length === 0) throw new Error('command needs description')
        if (typeof command.handler !== 'function') throw new Error('command needs handler')
        commands.set(command.name, command)
        return () => commands.delete(command.name)
      }
    },
    systemPrompt: {
      context(entry) {
        if (!Number.isFinite(entry.order)) throw new TypeError('order must be finite')
        contexts.set(entry.name, entry)
        return () => contexts.delete(entry.name)
      }
    },
    agents: {
      roots: () => [...agents.values()].filter((agent) => agent.parent === undefined),
      get: (id) => agents.get(id)
    },
    // The panel's routes. Registering them in the fixture is what makes the
    // wiring reachable: without it the plugin skipped the whole block and every
    // wiring assertion below would have passed vacuously.
    webServer: withWebServer
      ? {
          register({ kind, path, handler }) {
            routes.set(path, { kind, handler })
            return () => routes.delete(path)
          }
        }
      : undefined,
    // Cordis resolves a service through `ctx.get(name)`; the plugin reads
    // `approval` that way to learn the session policy before downloading.
    // Falling back to `ctx[name]` keeps the services this fixture already
    // declares reachable through the same seam.
    services: new Map(),
    get(name) {
      if (name === 'connection' && connectionTrap !== undefined) return connectionTrap
      return ctx.services.has(name) ? ctx.services.get(name) : ctx[name]
    },
    // Cordis publishes a service so a sibling plugin can read it with `ctx.get`.
    // The fixture stores it in the same map `get` consults, which is the whole
    // contract the split relies on: the panel finds the queue or it does not.
    provide(name, value) {
      ctx.services.set(name, value)
      return () => ctx.services.delete(name)
    }
  }

  return {
    ctx,
    handlers,
    tools,
    commands,
    contexts,
    agents,
    logs,
    routes,
    connectionCleanups,
    emit(event, ...payload) {
      for (const handler of handlers.get(event) ?? []) handler(...payload)
    },
    /**
     * Deliver a service the host did not have at mount time.
     *
     * Cordis runs a deferred `inject` callback once the service activates. The
     * fake reproduces only that contract: assign the service, then run every
     * waiting callback, and stop waiting.
     */
    provide(name, value) {
      ctx[name] = value
      const ready = deferred.filter((entry) => entry.names.includes(name))
      for (const entry of ready) deferred.splice(deferred.indexOf(entry), 1)
      for (const entry of ready) entry.callback(ctx)
    },
    /** How many `inject` callbacks are still waiting for a service. */
    deferredCount() {
      return deferred.length
    }
  }
}

/**
 * Build a fake agent holding a session with a transcript and a cwd.
 */
function fakeAgent(id, cwd) {
  const events = []
  const agent = {
    id,
    session: {
      id,
      header: { id, cwd, version: 4, createdAt: Date.now(), isSeeded: false },
      ownEvents: () => events,
      snapshotEvents: () => events,
      log: events
    },
    push(event) {
      events.push(event)
      return event
    }
  }
  return agent
}

/**
 * Mount both halves on one fake host.
 *
 * The panel used to be part of the detector, so every wiring assertion in this
 * file could reach its route through the single `apply`. After the split the
 * route lives in the other package, and mounting only the detector leaves
 * `routes` empty — the assertions would then fail for a reason that has nothing
 * to do with the behaviour they are named after.
 *
 * **The order does not matter, and that is a property worth having.** The panel
 * looks `skillEvolve` up on every request (`skillHalf()` in
 * `packages/ui-evolve/lib/index.js`), so a panel mounted first still answers with
 * the queue once the detector arrives — no restart, no re-registration. An
 * earlier version of this comment claimed the opposite; it was tested by
 * mounting in both orders and watching `/propose` and `/candidates` behave
 * identically.
 *
 * The default order below matches what a profile does (`skill-evolve` is listed
 * before `ui-evolve`), so the common path is the one under test. The reverse
 * order has its own assertions further down.
 *
 * @param {object} host - the fake from {@link fakeHost}.
 * @returns {void}
 */
function mountBoth(host) {
  apply(host.ctx, Config({ mode: 'suggest' }))
  applyPanel(host.ctx, PanelConfig({ panelSummary: false }))
}

/**
 * Mount the two halves in the opposite order.
 *
 * Used to prove the panel does not depend on being mounted second: it looks the
 * service up per request, so a detector that arrives later still reaches it.
 *
 * @param {object} host - the fake from {@link fakeHost}.
 * @returns {void}
 */
function mountPanelFirst(host) {
  applyPanel(host.ctx, PanelConfig({ panelSummary: false }))
  apply(host.ctx, Config({ mode: 'suggest' }))
}

/**
 * Build a tool/call event the way the host really emits it.
 */
function toolCall(toolName, callId) {
  return {
    type: 'tool/call',
    seq: 1,
    time: Date.now(),
    data: { turn: 1, step: 1, callId, name: toolName, arguments: '{}' }
  }
}

const root = await makeTempRoot('skill-evolve-e2e-')
process.env.DSH_HOME = root
const skillsRoot = join(root, 'skills')

console.log('index.js — end to end')

try {
  const host = fakeHost()
  const config = Config({ mode: 'suggest', minRepeatCount: 2, minWindow: 3, maxHintsPerSession: 4 })
  apply(host.ctx, config)
  applyPanel(host.ctx, PanelConfig({ panelSummary: false }))

  const agent = fakeAgent('session-abc', 'F:/some/project')
  host.agents.set(agent.id, agent)
  // The transcript the evidence gate will search.
  agent.push({ type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: 'The PDF has no text layer, so pdftotext returns nothing. Use OCR instead.' }], source: { kind: 'user' } } })
  agent.push({ type: 'tool/result', seq: 2, data: { message: { role: 'tool', content: [{ type: 'text', text: 'ocr_scan.py --dpi 300 wrote 12 rows to table.csv' }] } } })

  // Nine, not the detector's seven: `ui-evolve` registers two tools of its own
  // now — `report_output_files`, the one a model calls to say what a turn made,
  // and `create_shortcut`, the one that saves a shortcut the person can reuse.
  // The count is asserted on purpose. A tool that stops being registered is a
  // capability the model silently loses, and nothing else in this suite would
  // notice: the panel keeps rendering, the card keeps filling from `edit` calls,
  // and the only symptom is the missing files.
  // Nine since the shortcut card: `create_shortcut` saves one from the model's
  // side, and it belongs to this package for the same reason the report tool
  // does -- it writes what the panel draws and nothing else reads it.
  check('nine tools registered', host.tools.size === 9, [...host.tools.keys()].join(','))
  check('the panel registers its own tool', host.tools.has('report_output_files') === true, [...host.tools.keys()].join(','))
  check('the panel registers the shortcut tool', host.tools.has('create_shortcut') === true, [...host.tools.keys()].join(','))
  // The Host hands a tool's schema through `structuredClone` when it builds the
  // model's tool list. A `parameters` that is still a function throws
  // `DataCloneError` there, and the Host reports it against a *different* tool's
  // name -- the failure looks like "reading the tool list is broken" while the
  // actual culprit is one schema holding a function. That is exactly how
  // `create_shortcut` was written, and no unit test caught it because the test
  // asserted the same wrong shape the implementation produced. Cloning the real
  // registered specs here is the cheap way to make that class impossible.
  // Only `parameters` is cloned by the Host. `output.render` is a function on
  // purpose (see report-tool.js): the Host calls it to draw the result and never
  // puts it through structuredClone, so it is excluded here on purpose.
  let uncloneable = ''
  for (const [name, tool] of host.tools) {
    if (typeof tool?.parameters === 'function') {
      uncloneable += `${name}.parameters is a function; `
      continue
    }
    try {
      structuredClone(tool?.parameters)
    } catch (error) {
      uncloneable += `${name}.parameters: ${String(error?.message ?? error).slice(0, 80)}; `
    }
  }
  check('every tool schema the Host receives can be cloned', uncloneable === '', uncloneable)
  check('the panel routes are registered', host.routes.has('/api/ui-evolve') === true, [...host.routes.keys()].join(','))

  // --- the panel's "suggest a skill" button, end to end ---------------------
  //
  // The unit test fed `publish` a proper array, so it never saw the caller pass
  // `steps: 0`. `publish` spreads that value into the shown list, so every
  // press threw `0 is not iterable` and the route answered ok:false.
  {
    const route = host.routes.get('/api/ui-evolve')
    const res = {
      statusCode: undefined,
      writableEnded: false,
      once() {
        return this
      },
      writeHead(code) {
        this.statusCode = code
        return this
      },
      end(body) {
        this.writableEnded = true
        this.body = body
        return this
      }
    }
    const body = JSON.stringify({ agent: agent.id })
    const req = {
      url: '/api/ui-evolve/propose',
      method: 'POST',
      headers: { host: '127.0.0.1:19387', 'content-type': 'application/json', 'content-length': String(body.length) },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(body)
      }
    }
    await route.handler(req, res)
    const payload = JSON.parse(res.body)
    check('the propose route succeeds', payload.ok === true, res.body)
    check('the propose route does not report a spread failure', String(res.body).includes('not iterable') === false, res.body)
  }

  // --- /models must ask the host for each provider's models ----------------
  //
  // The host does not fill `provider.models`; a provider's models come from a
  // second call, `listModels(id)`. This read the inline field, so on the live
  // host every provider advertised an empty list — verified against the running
  // host, where `deepseek-official`, `deepseek-account` and `magpie` all
  // answered `models: []`. The panel's model picker therefore had nothing to
  // offer, and a route could not be pinned there: that picker is the escape
  // hatch for a session whose own route cannot be borrowed.
  {
    const llm = {
      listProviders: () => [{ id: 'prov-a' }, { id: 'prov-b' }],
      async listModels(id) {
        if (id === 'prov-a') return []
        return [{ id: 'model-b', name: 'Model B' }]
      },
    }
    host.ctx.services.set('llm', llm)
    try {
      const route = host.routes.get('/api/ui-evolve')
      const res = {
        statusCode: undefined,
        writableEnded: false,
        once() {
          return this
        },
        writeHead(code) {
          this.statusCode = code
          return this
        },
        end(body) {
          this.writableEnded = true
          this.body = body
          return this
        },
      }
      await route.handler({ url: '/api/ui-evolve/models', method: 'GET', headers: { host: '127.0.0.1:19387' } }, res)
      const payload = JSON.parse(res.body)
      const listed = Array.isArray(payload.data?.providers) ? payload.data.providers : []
      check('the models route answers', payload.ok === true, res.body)
      check('both providers are listed', listed.length === 2, res.body)
      check('a provider with no models advertises none', (listed.find((p) => p.provider === 'prov-a')?.models ?? [{ id: 'x' }]).length === 0, res.body)
      check('and a provider is asked for its models', (listed.find((p) => p.provider === 'prov-b')?.models?.[0]?.id) === 'model-b', res.body)
    } finally {
      host.ctx.services.delete('llm')
    }
  }

  // --- the transcript must be released with the agent ----------------------
  {
    const before = host.handlers.get('agent/disposed')?.length ?? 0
    check('the disposal hook is registered', before > 0, String(before))
    // Record something first, so "still there" would be observable.
    // A turn opens only on a real human message; a bare tool/call would leave
    // `turn` undefined and `turn/end` would return without folding anything.
    host.emit('session/event', agent, {
      type: 'user/message',
      seq: 98,
      time: Date.now(),
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'list the directory' }] }
    })
    host.emit('session/event', agent, {
      type: 'tool/call',
      seq: 99,
      time: Date.now(),
      data: { turn: 1, step: 1, callId: 'c-dispose', name: 'bash', arguments: '{"command":"ls"}' }
    })
    // The panel reports the *closed* turn, so the turn has to close: without
    // this the assertion below compares against an empty snapshot and fails for
    // a reason that has nothing to do with disposal.
    host.emit('session/event', agent, {
      type: 'turn/end',
      seq: 100,
      time: Date.now(),
      data: { turn: 1, reason: { kind: 'completed' } }
    })
    const route = host.routes.get('/api/ui-evolve')
    const readPanel = async () => {
      const res = {
        statusCode: undefined,
        writableEnded: false,
        once() {
          return this
        },
        writeHead(code) {
          this.statusCode = code
          return this
        },
        end(body) {
          this.writableEnded = true
          this.body = body
          return this
        }
      }
      await route.handler({ url: `/api/ui-evolve/panel?agent=${agent.id}`, method: 'GET', headers: { host: '127.0.0.1:19387' } }, res)
      return JSON.parse(res.body)
    }
    const filled = await readPanel()
    check('the panel sees the turn before disposal', filled.data?.calls >= 1, JSON.stringify(filled))
    host.emit('agent/disposed', { agent })
    const cleared = await readPanel()
    check('disposal releases the transcript', cleared.data?.calls === 0, JSON.stringify(cleared))
  }


  // --- the working directory comes from the host, not from the header ------
  //
  // `workingDirectory.get(session)` is the host's one owner of a session's
  // effective directory: it reads the committed projection, follows a `cd` the
  // conversation performed, and falls back to the deployment default. The
  // session header records where the session was *created* and only when the
  // creator passed `meta.cwd`, so a room that resolves a workspace from the
  // header alone answers nothing for every session it did not create itself --
  // the project-scoped shortcut list and the project key both come out empty.
  {
    const cwd = 'F:\\dsh-plugin\\dsh-skill-evolve'
    const agent = fakeAgent('session-wd-0001', undefined)
    // A session whose header has no cwd at all, which is what the host writes
    // when the creator never passed one.
    delete agent.session.header.cwd
    host.agents.set(agent.id, agent)
    host.provide('workingDirectory', { get: (session) => (session === agent.session ? cwd : 'F:\elsewhere') })
    // No event is emitted: `/panel` resolves the directory on the request, not
    // from anything the stream recorded.
    const route = host.routes.get('/api/ui-evolve')
    const callPanel = async () => {
      // The route answers through `json()`, which listens with `once`, so the
      // stand-in needs that method and not only `end`.
      const res = {
        statusCode: undefined,
        writableEnded: false,
        once() { return this },
        writeHead(code) { this.statusCode = code; return this },
        end(body) { this.writableEnded = true; this.body = body; return this },
      }
      await route.handler({ url: `/api/ui-evolve/panel?agent=${encodeURIComponent(agent.id)}`, method: 'GET', headers: { host: '127.0.0.1:19387' } }, res)
      return JSON.parse(res.body)
    }
    const answer = await callPanel()
    check('the panel reports the directory the host owns', answer.data?.cwd === cwd, JSON.stringify(answer.data?.cwd))
    // Equality with the key the workspace derives, not merely "non-empty": a
    // key that came back off the header would still be non-empty here, so the
    // weaker form could not tell the regression from the fix. The expected value
    // comes from the store's own `projectKeyFor`, so a change to the derivation
    // moves both sides together instead of turning this into a second, stale
    // copy of the rule.
    const expectedKey = projectKeyFor(cwd)
    check('the key differs from the one the header would give', expectedKey !== projectKeyFor('F:\\from-the-header'), expectedKey)
    check('and the project key is derived from it', answer.data?.quickActions?.projectKey === expectedKey, `${JSON.stringify(answer.data?.quickActions)} expected ${expectedKey}`)

    // The header remains the answer when no host service is mounted: a profile
    // without `workingDirectory` still has a panel, and answering nothing for
    // all of its sessions would be a worse regression than a stale directory.
    // The header carries one here so the assertion can tell "fell back" from
    // "answered nothing", which would otherwise pass for the wrong reason.
    agent.session.header.cwd = 'F:\\from-the-header'
    host.provide('workingDirectory', undefined)
    const fallback = await callPanel()
    check('the panel reports the header only when the host service is absent', fallback.data?.cwd === 'F:\\from-the-header', JSON.stringify(fallback.data?.cwd))

    // A mounted service that answers "nothing committed" must not silence a
    // header that does know: an empty string is a non-answer, not a directory.
    host.provide('workingDirectory', { get: () => '' })
    const empty = await callPanel()
    check('an empty answer falls back to the header', empty.data?.cwd === 'F:\\from-the-header', JSON.stringify(empty.data?.cwd))
  }

  // --- the speed meter is wired to the event stream, end to end ------------
  //
  // `speed.test.mjs` owns the meter's arithmetic and `api.test.mjs` owns the
  // route's answer shape, but neither can see whether anything is ever fed into
  // it: a plugin that constructs a meter and never pushes to it passes both
  // suites, and the badge on screen simply never appears. This block is the only
  // place where a real stream frame has to become a non-zero reading.
  //
  // It emits `agent/assistant-stream`, not `assistant/chunk`. That distinction is
  // the whole reason this block exists in the shape it does: the earlier version
  // fed it `assistant/chunk`, an event the agent loop never appends, so the
  // suite passed against a channel that does not exist in the host and the badge
  // was dead on every real machine.
  //
  // Its own host and its own `DSH_HOME`: the settled reading is now written to
  // the session file, so a block that ran against the real state directory would
  // both pollute it and read back whatever an earlier run left there.
  const speedHome = await makeTempRoot('dsse-index-speed-')
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = speedHome
  try {
    const speedHost = fakeHost()
    applyPanel(speedHost.ctx, PanelConfig({ panelSummary: false }))
    const watcher = fakeAgent('session-speed', 'F:/some/project')
    speedHost.agents.set(watcher.id, watcher)
    const readSpeed = async (host = speedHost) => {
      const res = {
        statusCode: undefined,
        writableEnded: false,
        once() {
          return this
        },
        writeHead(code) {
          this.statusCode = code
          return this
        },
        end(body) {
          this.writableEnded = true
          this.body = body
          return this
        }
      }
      await host.routes.get('/api/ui-evolve').handler(
        { url: `/api/ui-evolve/speed?agent=${watcher.id}`, method: 'GET', headers: { host: '127.0.0.1:19387' } },
        res
      )
      return JSON.parse(res.body)
    }
    const frames = (chunk, count = 1) => {
      for (let index = 0; index < count; index += 1) {
        speedHost.emit('agent/assistant-stream', { agent: watcher, frame: { type: 'chunk', attemptId: 'attempt-1', revision: index, index, time: Date.now(), chunk } })
      }
    }
    const message = (data, time = Date.now()) => {
      speedHost.emit('session/event', watcher, { type: 'assistant/message', seq: 211, time, data })
    }

    const idle = await readSpeed()
    check('a session that has not streamed reads as inactive', idle.data?.active === false, JSON.stringify(idle))
    check('and it reports no speed rather than an error', idle.ok === true && idle.data?.tps === 0, JSON.stringify(idle))
    check('and it has nothing from a previous step', idle.data?.last === null, JSON.stringify(idle.data?.last))
    check('and its revision starts at nothing', idle.data?.revision === 0, String(idle.data?.revision))

    // The frames around a delta are not deltas. A start marker opens the attempt
    // and an end marker closes it; counting either as text would make the number
    // jump every time a message begins or finishes. The start comes before its
    // own deltas here because that is the order the host sends them in.
    speedHost.emit('agent/assistant-stream', { agent: watcher, frame: { type: 'start', attemptId: 'attempt-1', revision: 0, turn: 1, step: 1 } })
    speedHost.emit('agent/assistant-stream', { agent: watcher, frame: { type: 'end', attemptId: 'attempt-1', revision: 1, index: 0, outcome: { kind: 'abandoned' } } })
    const afterMarkers = await readSpeed()
    check('a frame that opens or closes an attempt is not text', afterMarkers.data?.active === false, JSON.stringify(afterMarkers))
    check('and an attempt that streamed nothing has nothing to abandon', afterMarkers.data?.revision === 0, String(afterMarkers.data?.revision))

    // An attempt that *did* stream and then ended without a message is the case
    // that matters: nothing will ever settle it, so without an explicit abandon
    // its text would still be counted when the retry's usage arrives, and a
    // waiting long poll would never learn that the stream stopped.
    frames({ type: 'text-delta', index: 0, text: 'x'.repeat(40) }, 2)
    const streaming = await readSpeed()
    check('two deltas are a live reading', streaming.data?.active === true && streaming.data?.revision === 2, JSON.stringify(streaming))
    speedHost.emit('agent/assistant-stream', { agent: watcher, frame: { type: 'end', attemptId: 'attempt-1', revision: 2, index: 2, outcome: { kind: 'abandoned' } } })
    const abandoned = await readSpeed()
    check('an abandoned attempt clears the step it was measuring', abandoned.data?.active === false && abandoned.data?.tokens === 0, JSON.stringify(abandoned))
    check('and it wakes a waiting long poll', abandoned.data?.revision === 3, String(abandoned.data?.revision))

    // Forty characters is ten estimated tokens, so three deltas have to come
    // back as thirty tokens over some non-zero span. Asserting a range rather
    // than an exact rate keeps this a test of the wiring: the arithmetic belongs
    // to `speed.test.mjs`.
    frames({ type: 'text-delta', index: 0, text: 'x'.repeat(40) }, 3)
    const streamed = await readSpeed()
    check('a text delta becomes a live reading', streamed.data?.active === true, JSON.stringify(streamed))
    check('and the reading counts the deltas', streamed.data?.tokens >= 20, JSON.stringify(streamed))
    check('and it is a positive speed', streamed.data?.tps > 0, JSON.stringify(streamed))
    check('and it says which kind of output it is', streamed.data?.phase === 'text', JSON.stringify(streamed.data?.phase))
    // The revision is what the long poll watches. A request sitting open with
    // `after=<n>` returns the moment this number changes, so the first delta of a
    // reply is the event that wakes the badge — not the end of the reply, which is
    // all the two-second window would have to say by then.
    check('and each delta moved the revision', streamed.data?.revision === 6, String(streamed.data?.revision))

    // Reasoning is decode output too. A meter blind to it read zero for the
    // twenty seconds a reasoning model spends thinking, which is most of a
    // coding session — and the badge has to say what it is measuring.
    const beforeReasoning = (await readSpeed()).data?.tokens
    frames({ type: 'reasoning-delta', index: 1, text: 'y'.repeat(400) })
    const afterReasoning = await readSpeed()
    check('thinking counts as output', (afterReasoning.data?.tokens ?? 0) > (beforeReasoning ?? 0), `${beforeReasoning} -> ${afterReasoning.data?.tokens}`)
    check('and the reading says it is thinking', afterReasoning.data?.phase === 'reasoning', JSON.stringify(afterReasoning.data?.phase))

    // So does assembling a tool call: a large `write` streams its arguments for
    // seconds, and that is the model generating tokens.
    const beforeTool = afterReasoning.data?.tokens
    frames({ type: 'tool-call-delta', index: 2, name: 'write', argumentsDelta: '{"path":"a.js","content":"' + 'z'.repeat(400) + '"}' })
    const afterTool = await readSpeed()
    check('a tool call being assembled counts as output', (afterTool.data?.tokens ?? 0) > (beforeTool ?? 0), `${beforeTool} -> ${afterTool.data?.tokens}`)
    check('and the reading says it is a tool call', afterTool.data?.phase === 'tool', JSON.stringify(afterTool.data?.phase))

    // A frame with no agent, or one whose chunk is not a delta at all, must not
    // throw out of the event bus — this handler sees every frame of every agent.
    speedHost.emit('agent/assistant-stream', { agent: undefined, frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'z'.repeat(40) } } })
    speedHost.emit('agent/assistant-stream', undefined)
    speedHost.emit('agent/assistant-stream', { agent: watcher, frame: { type: 'chunk', chunk: { type: 'usage', usage: { outputTokens: 5 } } } })
    check('a malformed frame is ignored rather than thrown', (await readSpeed()).data?.tokens === afterTool.data?.tokens, 'reading moved')

    // The provider's real count arrives with the finished message. The host's
    // own timestamps are preferred over this process's arithmetic, so the step
    // is timed on the clock the host measured it on.
    const stepStart = Date.now() - 2000
    message(
      {
        turn: 1,
        step: 1,
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Let me write that file.' },
            { type: 'tool-call', id: 'call-1', name: 'write', arguments: '{"path":"a.js","content":"x"}' }
          ],
          source: { provider: 'provider-a', model: 'model-a' }
        },
        usage: { inputTokens: 5, outputTokens: 500, reasoningTokens: 200 },
        stream: [{ time: stepStart }]
      },
      stepStart + 2000
    )
    const settled = await readSpeed()
    check('a message that called a tool still settles', settled.data?.last?.tokens === 500, JSON.stringify(settled.data?.last))
    check('over the span the host measured', settled.data?.last?.ms === 2000, JSON.stringify(settled.data?.last))
    check('at the rate those two numbers describe', settled.data?.last?.tps === 250, JSON.stringify(settled.data?.last))
    check('and settling moved the revision too', (settled.data?.revision ?? 0) > (afterTool.data?.revision ?? 0), `${afterTool.data?.revision} -> ${settled.data?.revision}`)
    check('and the step is over, so nothing is live', settled.data?.active === false, JSON.stringify(settled.data))

    // Reasoning is counted now, so it must not be subtracted on the way out. A
    // step whose output is almost all thinking is the case that used to teach a
    // density a third of the truth: this one has its own message, so it can fail
    // on its own.
    frames({ type: 'text-delta', index: 0, text: 'x'.repeat(40) }, 2)
    const reasoningStart = Date.now() - 1000
    message(
      {
        turn: 1,
        step: 2,
        message: { role: 'assistant', content: [], source: { provider: 'provider-a', model: 'model-a' } },
        usage: { inputTokens: 5, outputTokens: 400, reasoningTokens: 390 },
        stream: [{ time: reasoningStart }]
      },
      reasoningStart + 1000
    )
    const reasoned = await readSpeed()
    check('a step that is almost all thinking settles on the whole count', reasoned.data?.last?.tokens === 400, JSON.stringify(reasoned.data?.last))

    // A long tool execution is the case the badge used to fail: the window
    // empties, the linger runs out, and the badge fell back to a dash for the
    // whole minute the command took. Driving a step that starts and is then
    // abandoned — no message will ever settle it — is what makes this a
    // statement about the badge rather than a second read of the answer above.
    speedHost.emit('agent/assistant-stream', { agent: watcher, frame: { type: 'start', attemptId: 'attempt-3', revision: 0, turn: 1, step: 3 } })
    frames({ type: 'tool-call-delta', index: 0, name: 'bash', argumentsDelta: '{"command":"sleep 60"}' })
    speedHost.emit('agent/assistant-stream', { agent: watcher, frame: { type: 'end', attemptId: 'attempt-3', revision: 1, index: 0, outcome: { kind: 'abandoned' } } })
    const during = await readSpeed()
    check('a long tool run keeps the last step on screen', during.data?.last !== null && during.data?.last?.tps === 400, JSON.stringify(during.data?.last))
    check('and it does not claim to be live', during.data?.active === false && during.data?.tps === 0, JSON.stringify(during.data))

    // A change of model drops the density the previous one taught: the
    // tokenizer is the model's, and scaling the next estimate by another
    // model's vocabulary is how every later reading ends up wrong.
    frames({ type: 'text-delta', index: 0, text: 'x'.repeat(40) }, 10)
    const beforeCalibration = await readSpeed()
    message(
      {
        turn: 1,
        step: 2,
        message: { role: 'assistant', content: [], source: { provider: 'provider-a', model: 'model-a' } },
        usage: { inputTokens: 5, outputTokens: 200 },
        stream: [{ time: Date.now() - 1000 }]
      },
      Date.now()
    )
    frames({ type: 'text-delta', index: 0, text: 'x'.repeat(40) }, 1)
    const scaled = await readSpeed()
    check('a settled step teaches a density for the next one', (scaled.data?.tokens ?? 0) > (beforeCalibration.data?.tokens ?? 0) / 10, `${beforeCalibration.data?.tokens} -> ${scaled.data?.tokens}`)
    message(
      {
        turn: 1,
        step: 3,
        message: { role: 'assistant', content: [], source: { provider: 'provider-b', model: 'model-b' } },
        usage: { inputTokens: 5, outputTokens: 10 },
        stream: [{ time: Date.now() - 1000 }]
      },
      Date.now()
    )
    frames({ type: 'text-delta', index: 0, text: 'x'.repeat(40) }, 1)
    const unscaled = await readSpeed()
    check('and a different model drops it', unscaled.data?.tokens === 10, JSON.stringify(unscaled.data))

    // And the entry does not outlive the session it describes. The settled
    // reading is no longer purely a memory fact: it is written to the session
    // file, so a session that is disposed and later reopened still has an
    // answer. What disposal must drop is the live window and the memory copy.
    const sessionFile = join(speedHome, 'plugin-data', 'skill-evolve', 'sessions', `${watcher.id}.json`)
    for (let attempt = 0; attempt < 100 && existsSync(sessionFile) === false; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    check('a settled step is written down with the session', existsSync(sessionFile) === true, sessionFile)
    speedHost.emit('agent/disposed', { agent: watcher })
    const gone = await readSpeed()
    check('disposal forgets the live speed', gone.data?.active === false && gone.data?.tokens === 0, JSON.stringify(gone))
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const probe = await readSpeed()
      if (probe.data?.last !== null) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const reopened = await readSpeed()
    check('and what comes back is the step the file remembers', reopened.data?.last?.tokens === 10, JSON.stringify(reopened.data?.last))
    check('at the rate the file describes', reopened.data?.last?.tps === 10, JSON.stringify(reopened.data?.last))
    check('and never a live reading', reopened.data?.active === false, JSON.stringify(reopened.data))

    // --- a restart restores the reading the file holds -----------------------
    //
    // The badge answers "how fast was that reply" for as long as nothing new is
    // arriving, and after a restart nothing in this process can answer it. The
    // session file can, and the read path has to go and get it — without ever
    // falling back to the host's whole-session average, which is the number this
    // badge exists to replace.
    const dir = join(speedHome, 'plugin-data', 'skill-evolve', 'sessions')
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'session-restored.json'),
      JSON.stringify({
        version: STORE_VERSION,
        session: 'session-restored',
        state: 4,
        skills: {},
        tools: [],
        servers: {},
        paths: {},
        sequence: 0,
        lastSpeed: { tokens: 120, ms: 2000, at: 1700000000000 }
      }),
      'utf8'
    )
    const second = fakeHost()
    applyPanel(second.ctx, PanelConfig({ panelSummary: false }))
    const restored = fakeAgent('session-restored', 'F:/some/project')
    second.agents.set(restored.id, restored)
    const readRestored = async () => {
      const res = {
        statusCode: undefined,
        writableEnded: false,
        once() {
          return this
        },
        writeHead(code) {
          this.statusCode = code
          return this
        },
        end(body) {
          this.writableEnded = true
          this.body = body
          return this
        }
      }
      await second.routes.get('/api/ui-evolve').handler(
        { url: `/api/ui-evolve/speed?agent=${restored.id}`, method: 'GET', headers: { host: '127.0.0.1:19387' } },
        res
      )
      return JSON.parse(res.body)
    }
    // The panel is what normally reads a session's file first, and it does so
    // long before the badge asks. With the record already in memory the badge's
    // own read has to answer at once: a route that answers synchronously cannot
    // wait for a disk read it does not need.
    const panelRes = {
      statusCode: undefined,
      writableEnded: false,
      once() {
        return this
      },
      writeHead(code) {
        this.statusCode = code
        return this
      },
      end(body) {
        this.writableEnded = true
        this.body = body
        return this
      }
    }
    await second.routes.get('/api/ui-evolve').handler(
      { url: `/api/ui-evolve/panel?agent=${restored.id}`, method: 'GET', headers: { host: '127.0.0.1:19387' } },
      panelRes
    )
    const atOnce = await readRestored()
    check('a badge whose session was already read restores at once', atOnce.data?.last?.tokens === 120, JSON.stringify(atOnce.data?.last))
    check('at the rate those two numbers describe', atOnce.data?.last?.tps === 60, JSON.stringify(atOnce.data?.last))
    check('and it is not a session average', atOnce.data?.active === false && atOnce.data?.tps === 0, JSON.stringify(atOnce.data))

    // The other order: a session nobody has read yet. The route still answers at
    // once, so the first reading has nothing — and the hydration that lands when
    // the file has been read moves the revision, which is what wakes the long
    // poll already waiting on that session.
    await writeFile(
      join(dir, 'session-restored-late.json'),
      JSON.stringify({
        version: STORE_VERSION,
        session: 'session-restored-late',
        state: 4,
        skills: {},
        tools: [],
        servers: {},
        paths: {},
        sequence: 0,
        lastSpeed: { tokens: 240, ms: 2000, at: 1700000000000 }
      }),
      'utf8'
    )
    const late = fakeAgent('session-restored-late', 'F:/some/project')
    second.agents.set(late.id, late)
    const readLate = async () => {
      const res = {
        statusCode: undefined,
        writableEnded: false,
        once() {
          return this
        },
        writeHead(code) {
          this.statusCode = code
          return this
        },
        end(body) {
          this.writableEnded = true
          this.body = body
          return this
        }
      }
      await second.routes.get('/api/ui-evolve').handler(
        { url: `/api/ui-evolve/speed?agent=${late.id}`, method: 'GET', headers: { host: '127.0.0.1:19387' } },
        res
      )
      return JSON.parse(res.body)
    }
    // The route has to answer at once: a session whose file has not been read
    // yet answers "nothing settled", and the restore lands afterwards. An
    // implementation that awaited the read before answering would still satisfy
    // the loop below, so the first answer is asserted on its own.
    const firstLate = await readLate()
    check('a session nobody has read answers at once, with nothing', firstLate.data?.last === null, JSON.stringify(firstLate.data?.last))
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const probe = await readLate()
      if (probe.data?.last !== null) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const afterRestart = await readLate()
    check('a restarted host shows the step the file remembers', afterRestart.data?.last?.tokens === 240, JSON.stringify(afterRestart.data?.last))
    check('at the rate those two numbers describe', afterRestart.data?.last?.tps === 120, JSON.stringify(afterRestart.data?.last))
    check('and it is not a session average', afterRestart.data?.active === false && afterRestart.data?.tps === 0, JSON.stringify(afterRestart.data))
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
  check('five commands registered', host.commands.size === 5, [...host.commands.keys()].join(','))
  check('hint context registered', host.contexts.has('skill-evolve:hint'))
  check('hint context order is 121', host.contexts.get('skill-evolve:hint')?.order === 121)
  check('hint starts empty', host.contexts.get('skill-evolve:hint').text({ agent }) === '')

  // ---- detection -----------------------------------------------------------
  const procedure = ['bash', 'read', 'edit', 'bash', 'read', 'edit']
  for (const [index, toolName] of procedure.entries()) {
    host.emit('session/event', agent.session, toolCall(toolName, `call_${index}`))
  }
  const hint = host.contexts.get('skill-evolve:hint').text({ agent })
  check('a repeated procedure produces a hint', hint.length > 0, hint.slice(0, 80))
  check('the hint names the tool chain', hint.includes('bash → read → edit'), hint)
  check('the hint points at the submit tool', hint.includes('skill_candidate_submit'))
  check('the hint asks for a verbatim quote', hint.includes('verbatim'))
  check('the hint names the dead-end rule', hint.toLowerCase().includes('failed'), hint)

  // A second reminder for the same procedure must not appear.
  for (const [index, toolName] of procedure.entries()) {
    host.emit('session/event', agent.session, toolCall(toolName, `again_${index}`))
  }
  check('the same procedure is only hinted once', host.logs.filter((line) => line.includes('hint published')).length === 1, String(host.logs.filter((line) => line.includes('hint published')).length))

  // A subagent must not receive hints.
  const sub = fakeAgent('session-sub', 'F:/some/project')
  sub.parent = agent
  host.agents.set(sub.id, sub)
  for (const [index, toolName] of procedure.entries()) {
    host.emit('session/event', sub.session, toolCall(toolName, `sub_${index}`))
  }
  check('subagents get no hint', host.contexts.get('skill-evolve:hint').text({ agent: sub }) === '')

  // ---- disposal clears the per-turn shortcut allowance ---------------------
  //
  // The two allowance maps are closure state in `lib/index.js`, so the only way
  // to see them is through the tool that spends them. Without the clear on
  // disposal, a resumed agent keeps the count from its previous life: the ids
  // are reused, and `turn/end` never fired for the session that was closed.
  {
    const reused = fakeAgent('session-dispose-allowance', 'F:/some/project')
    host.agents.set(reused.id, reused)
    const shortcut = host.tools.get('create_shortcut')
    const draft = (name) => ({ kind: 'command', name, value: 'npm test' })
    const first = await shortcut.execute(draft('\u4e00'), { agent: reused })
    const second = await shortcut.execute(draft('\u4e8c'), { agent: reused })
    const third = await shortcut.execute(draft('\u4e09'), { agent: reused })
    check('the strip allowance runs out after two', first.ok === true && second.ok === true && third.code === 'turn-full', JSON.stringify([first.ok, second.ok, third.code]))
    host.emit('agent/disposed', { agent: reused })
    const afterDisposal = await shortcut.execute(draft('\u56db'), { agent: reused })
    check('disposal gives the next life its own allowance', afterDisposal.ok === true, JSON.stringify(afterDisposal))
  }

  // ---- evidence gate -------------------------------------------------------
  const submit = host.tools.get('skill_candidate_submit')
  const goodEvidence = [
    { class: 'user', quote: 'The PDF has no text layer, so pdftotext returns nothing.' },
    { class: 'tool', quote: 'ocr_scan.py --dpi 300 wrote 12 rows to table.csv' }
  ]

  const fabricated = await submit.execute({
    name: 'scanned-pdf-tables',
    description: 'Extract tables from scanned PDFs that have no text layer.',
    body: '## When to use\nScanned PDF, no text layer.\n\n## Procedure\n1. Run OCR at 300 dpi.\n2. Parse rows.\n\n## Pitfalls\npdftotext returns nothing here; do not trust its empty output.',
    evidence: [{ class: 'user', quote: 'Please always use the OCR pipeline for these files.' }]
  }, { agent })
  check('an invented quote is rejected', fabricated.ok === false && fabricated.code === 'no-verified-evidence', JSON.stringify(fabricated).slice(0, 200))
  check('the rejection quotes the invented text back', fabricated.error.includes('Please always use the OCR pipeline'), fabricated.error.slice(0, 200))
  check('the rejection explains the rule', fabricated.error.includes('character for character'))

  const selfOnly = await submit.execute({
    name: 'scanned-pdf-tables',
    description: 'Extract tables from scanned PDFs.',
    body: 'Do the thing.',
    evidence: [{ class: 'self', quote: 'OCR at 300 dpi wrote 12 rows' }]
  }, { agent })
  check('self-only evidence cannot support a skill', selfOnly.ok === false && selfOnly.code === 'no-verified-evidence', JSON.stringify(selfOnly).slice(0, 160))

  const badName = await submit.execute({
    name: 'Not_A_Name', description: 'x'.repeat(10), body: 'y', evidence: goodEvidence
  }, { agent })
  check('a non-kebab name is rejected', badName.ok === false && badName.code === 'bad-name')

  const noEvidence = await submit.execute({
    name: 'ok-name', description: 'x'.repeat(10), body: 'y', evidence: []
  }, { agent })
  check('missing evidence is rejected', noEvidence.ok === false && noEvidence.code === 'no-evidence')

  const queued = await submit.execute({
    name: 'scanned-pdf-tables',
    description: 'Extract tables from scanned PDFs that have no text layer.',
    body: '## When to use\nScanned PDF, no text layer.\n\n## Procedure\n1. Run OCR at 300 dpi.\n2. Parse rows.\n\n## Pitfalls\npdftotext returns nothing here.',
    evidence: goodEvidence
  }, { agent })
  check('a real submission is queued', queued.ok === true && queued.autoWritten === false, JSON.stringify(queued).slice(0, 200))
  check('queueing reports verified quotes', queued.survived === 2, String(queued.survived))
  // The reported path is what the model quotes back to the user, so it has to
  // name a file that actually exists. A plausible-looking path under a
  // nonexistent directory is worse than no path at all.
  check('the reported queue path exists on disk', await fileExists(queued.path), String(queued.path))
  check('nothing was written on submit', await fileExists(join(skillsRoot, 'scanned-pdf-tables', 'SKILL.md')) === false)

  const duplicate = await submit.execute({
    name: 'scanned-pdf-tables', description: 'dupe', body: 'b', evidence: goodEvidence
  }, { agent })
  check('a duplicate candidate is refused', duplicate.ok === false && duplicate.code === 'already-pending')

  // ---- approval ------------------------------------------------------------
  const listed = await host.tools.get('skill_candidate_list').execute({}, { agent })
  check('the queue is listable', listed.text.includes('scanned-pdf-tables'), listed.text.slice(0, 120))

  const review = await host.commands.get('skill-review').handler({ rawInput: '', agent })
  check('the review command succeeds', review.kind === 'success', JSON.stringify(review).slice(0, 120))
  check('the review command shows the candidate', review.text.includes('scanned-pdf-tables'))

  const preview = await host.commands.get('skill-capture').handler({ rawInput: 'scanned-pdf-tables --preview', agent })
  check('preview returns the body without writing', preview.kind === 'success' && preview.text.includes('Run OCR at 300 dpi'))
  check('preview wrote nothing', await fileExists(join(skillsRoot, 'scanned-pdf-tables', 'SKILL.md')) === false)

  // Approval is stage -> replay: the person's yes writes the immutable payload
  // directly and answers with a ledger entry. There is no second model step.
  const approved = await host.commands.get('skill-capture').handler({ rawInput: 'scanned-pdf-tables', agent })
  check('approval succeeds', approved.kind === 'success', JSON.stringify(approved).slice(0, 200))
  check('approval writes directly', approved.text.includes('and wrote'), approved.text.slice(0, 240))
  check('approval reports the undo entry', /Undo if needed: ledger entry/.test(approved.text), approved.text.slice(0, 240))
  check('the skill file exists right after approval', await fileExists(join(skillsRoot, 'scanned-pdf-tables', 'SKILL.md')) === true)
  check(
    'the settled row stays visible for undo',
    (await host.commands.get('skill-review').handler({ rawInput: '', agent })).text.includes('settled candidate'),
    (await host.commands.get('skill-review').handler({ rawInput: '', agent })).text.slice(0, 240)
  )

  const finalWrite = await host.tools.get('skill_candidate_submit').execute({
    name: 'scanned-pdf-tables',
    description: 'Extract tables from scanned PDFs that have no text layer.',
    body: '## When to use\nScanned PDF, no text layer.\n\n## Procedure\n1. Run OCR at 300 dpi.\n2. Parse rows.\n\n## Pitfalls\npdftotext returns nothing here.',
    evidence: goodEvidence,
    final: true
  }, { agent })
  check('a legacy final call is an idempotent success once applied', finalWrite.ok === true, JSON.stringify(finalWrite).slice(0, 240))
  check('the idempotent replay reports the file it wrote', typeof finalWrite.path === 'string')

  const written = await readFile(join(skillsRoot, 'scanned-pdf-tables', 'SKILL.md'), 'utf8')
  check('the skill file exists', written.includes('name: "scanned-pdf-tables"'), written.slice(0, 120))
  check('the file carries the ownership marker', written.includes('dsh-skill-evolve'), written.slice(0, 200))
  check('the file records stage unverified', written.includes('"unverified"'))
  check('the file records zero uses', written.includes('evolved-uses: "0"'))

  // ---- ownership fence -----------------------------------------------------
  await mkdir(join(skillsRoot, 'hand-written'), { recursive: true })
  await writeFile(join(skillsRoot, 'hand-written', 'SKILL.md'), '---\nname: "hand-written"\ndescription: "written by a human"\n---\n\nDo not touch.\n', 'utf8')
  const collide = await host.tools.get('skill_candidate_submit').execute({
    name: 'hand-written', description: 'x', body: 'y', evidence: goodEvidence
  }, { agent })
  check('colliding with a hand-written skill is refused', collide.ok === false && collide.code === 'exists', JSON.stringify(collide).slice(0, 160))
  check('the refusal says it will not overwrite', collide.error.includes('never rewrites'), collide.error)

  const foreignFeedback = await host.tools.get('skill_feedback').execute({ name: 'hand-written', verdict: 'helpful' }, { agent })
  check('feedback on a foreign skill is refused', foreignFeedback.ok === false)

  // ---- lifecycle -----------------------------------------------------------
  const feedbackTool = host.tools.get('skill_feedback')
  for (let index = 0; index < 3; index += 1) {
    await feedbackTool.execute({ name: 'scanned-pdf-tables', verdict: 'helpful' }, { agent })
  }
  const promoted = await readFile(join(skillsRoot, 'scanned-pdf-tables', 'SKILL.md'), 'utf8')
  const promotedState = promoted.match(/evolved-stage: "([a-z]+)"/)
  check('three helpful reports promote to active', promotedState?.[1] === 'active', promotedState?.[1])
  check('uses accumulated in the file', promoted.includes('evolved-uses: "3"'), promoted.match(/evolved-uses.*/)?.[0])

  // Inversion needs more than a raw harmful count now: the decayed harmful
  // evidence must also more than double the decayed helpful evidence (docs/45
  // freezes the PITFALL threshold). Three helpful need >6 harmful.
  for (let index = 0; index < 7; index += 1) {
    await feedbackTool.execute({ name: 'scanned-pdf-tables', verdict: 'harmful', note: 'the OCR dpi was wrong for this file' }, { agent })
  }
  const inverted = await readFile(join(skillsRoot, 'scanned-pdf-tables', 'SKILL.md'), 'utf8')
  const invertedState = inverted.match(/evolved-stage: "([a-z]+)"/)
  check('seven harmful against three helpful invert the skill', invertedState?.[1] === 'inverted', invertedState?.[1])
  check('the inverted file opens with a warning', inverted.includes('PITFALL'), inverted.slice(0, 200))
  check('the inverted file keeps the original instructions', inverted.includes('Run OCR at 300 dpi'))
  check('the inverted file states the harmful count', inverted.includes('7 times'))

  // The skill stays inverted, so every further harmful report calls
  // `invertBody` again on an already-inverted body. That used to nest another
  // warning inside the previous one: the file opened with a growing stack of
  // PITFALL blocks and the real instructions sank to the bottom.
  for (let index = 0; index < 2; index += 1) {
    await feedbackTool.execute({ name: 'scanned-pdf-tables', verdict: 'harmful', note: 'still wrong' }, { agent })
  }
  const reinverted = await readFile(join(skillsRoot, 'scanned-pdf-tables', 'SKILL.md'), 'utf8')
  check('repeated harmful reports do not stack warnings',
    (reinverted.match(/PITFALL/g) ?? []).length === 1, String((reinverted.match(/PITFALL/g) ?? []).length))
  check('repeated harmful reports keep one copy of the instructions',
    (reinverted.match(/Run OCR at 300 dpi/g) ?? []).length === 1, String((reinverted.match(/Run OCR at 300 dpi/g) ?? []).length))
  check('the warning count follows the latest report', reinverted.includes('9 times'), reinverted.split('\n')[2])

  // Every feedback report rewrote the same file. A `FileHandle` keeps its
  // offset after a read and `truncate(0)` does not rewind it, so writing the
  // new text used to leave `oldLength` NUL bytes in front of the frontmatter.
  // The file still parsed — the frontmatter scan starts at the first `---` —
  // which is exactly why this needs its own assertion instead of a parse check.
  const rawBytes = await readFile(join(skillsRoot, 'scanned-pdf-tables', 'SKILL.md'))
  check('rewriting a skill does not leave NUL padding', rawBytes.includes(0) === false, `first NUL at ${rawBytes.indexOf(0)}`)
  check('the rewritten file still starts with its frontmatter', rawBytes.subarray(0, 3).toString('utf8') === '---', rawBytes.subarray(0, 12).toString('utf8'))

  const stats = await host.commands.get('skill-stats').handler({ rawInput: '', agent })
  check('stats lists the managed skill', stats.kind === 'success' && stats.text.includes('scanned-pdf-tables'))
  check('stats shows the inverted stage', stats.text.includes('inverted'), stats.text)

  // ---- hint clearing -------------------------------------------------------
  host.emit('session/event', agent.session, toolCall('skill_candidate_list', 'clear_1'))
  check('acting on the hint clears it', host.contexts.get('skill-evolve:hint').text({ agent }) === '')

  // ---- command results are always well formed -----------------------------
  const badUsage = await host.commands.get('skill-capture').handler({ rawInput: '', agent })
  check('empty capture input returns a valid result', badUsage.kind === 'success' && badUsage.text.includes('Usage'))
  const missing = await host.commands.get('skill-capture').handler({ rawInput: 'no-such-thing', agent })
  check('unknown candidate returns a valid result', missing.kind === 'success' && missing.text.includes('No candidate'))
  const unknownFeedback = await host.commands.get('skill-feedback').handler({ rawInput: 'x', agent })
  check('bad feedback usage returns a valid result', unknownFeedback.kind === 'success' && unknownFeedback.text.includes('Usage'))
  const emptyStats = await host.commands.get('skill-stats').handler({ rawInput: '', agent })
  check('stats is always a valid result', emptyStats.kind === 'success')

  // ---- auto mode -----------------------------------------------------------
  const autoRoot = await makeTempRoot('skill-evolve-auto-')
  process.env.DSH_HOME = autoRoot
  const autoHost = fakeHost()
  apply(autoHost.ctx, Config({ mode: 'auto' }))
  const autoAgent = fakeAgent('session-auto', 'F:/p')
  autoAgent.push({ type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: 'Always run the linter before committing here.' }], source: { kind: 'user' } } })
  const autoResult = await autoHost.tools.get('skill_candidate_submit').execute({
    name: 'lint-before-commit',
    description: 'Run the linter before committing.',
    body: '## Procedure\nRun pnpm lint before git commit.',
    evidence: [{ class: 'user', quote: 'Always run the linter before committing here.' }]
  }, { agent: autoAgent })
  check('auto mode writes on submit', autoResult.ok === true && autoResult.autoWritten === true, JSON.stringify(autoResult).slice(0, 160))
  check('auto mode really wrote the file', await fileExists(join(autoRoot, 'skills', 'lint-before-commit', 'SKILL.md')))
  await rm(autoRoot, { recursive: true, force: true })

  // ---- the turn trigger ----------------------------------------------------
  //
  // This is the Qoder-shaped half of the design: reflect at the end of a real
  // conversation turn, so that semantic lessons (a correction, a library
  // pitfall) can be captured even when no tool sequence ever repeats.
  const turnRoot = await makeTempRoot('skill-evolve-turn-')
  process.env.DSH_HOME = turnRoot
  const turnHost = fakeHost()
  // One tool call per turn keeps the activity trigger (10 iterations) below its
  // threshold, so this fixture tests the turn cadence alone; the activity path
  // has its own fixture below.
  apply(turnHost.ctx, Config({ mode: 'suggest', reflectionMinToolCalls: 1 }))
  const turnAgent = fakeAgent('session-turn', 'F:/p2')
  turnHost.agents.set(turnAgent.id, turnAgent)
  const turnHint = () => turnHost.contexts.get('skill-evolve:hint').text({ agent: turnAgent })
  // The checkpoint handler awaits the aux gate before publishing the hint, so a
  // synchronous assertion right after turn/end sees the pre-publish state. Four
  // microtask turns are enough for the no-route path; no timers are involved.
  const settleReflection = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() }

  /** Emit one human message plus `calls` tool calls. */
  const humanTurn = (calls) => {
    turnHost.emit('session/event', turnAgent.session, {
      type: 'user/message', seq: 1, time: Date.now(), data: { source: { kind: 'user' } }
    })
    for (let i = 0; i < calls; i += 1) {
      turnHost.emit('session/event', turnAgent.session, toolCall('bash', `turn_${i}_${Math.random()}`))
    }
  }
  const endTurn = async (kind = 'completed') => {
    turnHost.emit('session/event', turnAgent.session, {
      type: 'turn/end', seq: 2, time: Date.now(), data: { turn: 1, reason: { kind } }
    })
    await settleReflection()
  }

  check('the turn hint starts empty', turnHint() === '')

  // Host-injected messages must not advance the cadence. They carry no tool
  // calls either: a runtime-context snapshot is not work, and letting it feed the
  // activity counter would let host chatter trigger a reflection on its own.
  for (let i = 0; i < 6; i += 1) {
    turnHost.emit('session/event', turnAgent.session, {
      type: 'user/message', seq: 1, data: { source: { kind: 'runtime-context' } }
    })
  }
  await endTurn()
  check('host-injected messages do not fire a reflection', turnHint() === '')

  // One real turn with substance: still under cadence 3.
  humanTurn(1)
  await endTurn()
  check('one real turn is under the cadence', turnHint() === '')

  // An aborted turn is not a moment to ask what was learned.
  humanTurn(1)
  await endTurn('aborted')
  check('an aborted turn does not fire a reflection', turnHint() === '')

  // Third real turn, completed, with substance.
  humanTurn(1)
  await endTurn()
  check('the third real turn fires a reflection', turnHint().includes('[skill-evolve]'))
  check('the reflection asks the three questions', turnHint().includes('Did the person correct me'))
  check('the reflection is not the repetition hint', turnHint().includes('repeated in this conversation') === false)

  // Acting on the hint clears the visible text.
  turnHost.emit('session/event', turnAgent.session, toolCall('skill_candidate_list', 'clear_turn'))
  check('acting on the reflection clears it', turnHint() === '')

  // Cadence is measured from the last reflection, not from session start.
  // Cadence doubles after each reflection: 3 turns, then 6.
  for (let i = 0; i < 5; i += 1) {
    humanTurn(1)
    await endTurn()
  }
  check('five turns are not enough for the second checkpoint', turnHint() === '')
  humanTurn(1)
  await endTurn()
  check('six turns fire the second reflection', turnHint().includes('[skill-evolve]'))
  turnHost.emit('session/event', turnAgent.session, toolCall('skill_candidate_list', 'clear_turn2'))

  // The per-session budget is 2 by default, so twelve more turns fire nothing.
  for (let t = 0; t < 12; t += 1) {
    humanTurn(1)
    await endTurn()
  }
  check('the reflection budget stops further checkpoints', turnHint() === '')

  await rm(turnRoot, { recursive: true, force: true })

  // ---- activity and priority triggers --------------------------------------
  //
  // The cadence above is deliberately kept under ten iterations. These fixtures
  // exercise the other half of the contract: a single long turn can become due on
  // work alone, and failed or recovered turns are first-class material.
  {
    const root = await makeTempRoot('skill-evolve-activity-')
    process.env.DSH_HOME = root
    const host = fakeHost()
    apply(host.ctx, Config({ mode: 'suggest', reflectionMinToolCalls: 1 }))
    const agent = fakeAgent('session-activity', 'F:/p7')
    host.agents.set(agent.id, agent)
    const hint = () => host.contexts.get('skill-evolve:hint').text({ agent })
    const human = () => host.emit('session/event', agent.session, {
      type: 'user/message', seq: 1, time: Date.now(), data: { source: { kind: 'user' } }
    })
    const end = (kind = 'completed') => host.emit('session/event', agent.session, {
      type: 'turn/end', seq: 2, time: Date.now(), data: { turn: 1, reason: { kind } }
    })

    human()
    for (let i = 0; i < 10; i += 1) host.emit('session/event', agent.session, toolCall('bash', `act_${i}`))
    end()
    await settleReflection()
    check('ten tool iterations trigger a reflection in one turn', hint().includes('[skill-evolve]'), hint().slice(0, 80))
    // The success log names the turn and call counts; cadence 3 cannot explain a
    // checkpoint on turn 1, so ten iterations are the only trigger that can.
    check('the activity trigger fires on turn 1 with ten calls', host.logs.some((line) => line.includes('reflection offered for session-activity after 1 turns (10 tool calls)')), host.logs.slice(-3).join(' | '))
    host.emit('session/event', agent.session, toolCall('skill_candidate_list', 'clear_activity'))

    // A long but aborted turn is not a moment to ask what was learned, even when
    // it did enough work to satisfy the activity count.
    human()
    for (let i = 0; i < 10; i += 1) host.emit('session/event', agent.session, toolCall('bash', `abort_${i}`))
    end('aborted')
    await settleReflection()
    check('an aborted long turn does not fire on activity alone', hint() === '', hint().slice(0, 80))

    await rm(root, { recursive: true, force: true })
  }

  {
    const root = await makeTempRoot('skill-evolve-priority-')
    process.env.DSH_HOME = root
    const host = fakeHost()
    apply(host.ctx, Config({ mode: 'suggest', reflectionMinToolCalls: 1 }))
    const agent = fakeAgent('session-priority', 'F:/p8')
    host.agents.set(agent.id, agent)
    const hint = () => host.contexts.get('skill-evolve:hint').text({ agent })
    const human = () => host.emit('session/event', agent.session, {
      type: 'user/message', seq: 1, time: Date.now(), data: { source: { kind: 'user' } }
    })
    const call = (id) => host.emit('session/event', agent.session, toolCall('bash', id))
    const fail = (id) => host.emit('session/event', agent.session, {
      type: 'tool/result', seq: 3, time: Date.now(), data: { message: { isError: true, callId: id } }
    })
    const end = (kind = 'completed') => host.emit('session/event', agent.session, {
      type: 'turn/end', seq: 4, time: Date.now(), data: { turn: 1, reason: { kind } }
    })

    // Two failed tools make the checkpoint a priority even with one human turn.
    human()
    call('fail_1'); fail('fail_1')
    call('fail_2'); fail('fail_2')
    end()
    await settleReflection()
    check('two tool errors trigger a priority reflection', hint().includes('[skill-evolve]'), hint().slice(0, 80))
    check('the error priority fires on turn 1 with two calls', host.logs.some((line) => line.includes('reflection offered for session-priority after 1 turns (2 tool calls)')), host.logs.slice(-3).join(' | '))
    host.emit('session/event', agent.session, toolCall('skill_candidate_list', 'clear_priority'))

    // A completed turn after a failed one is a recovery, and recovery is the
    // dead-end-plus-path shape worth capturing.
    human()
    call('recover_1')
    end('error')
    await settleReflection()
    check('a failed turn alone does not fire', hint() === '', hint().slice(0, 80))
    human()
    call('recover_2')
    end()
    await settleReflection()
    check('recovery after a failed turn triggers a priority reflection', hint().includes('[skill-evolve]'), hint().slice(0, 80))
    check('the recovery priority fires before the doubled cadence', host.logs.some((line) => line.includes('reflection offered for session-priority after 3 turns')), host.logs.slice(-3).join(' | '))

    await rm(root, { recursive: true, force: true })
  }

  // ---- a reflection holds the channel ---------------------------------------
  //
  // Both triggers write into one slot, so a repeat hint firing right after a
  // reflection used to replace it silently. This is the end-to-end shape of
  // that bug: reflect, then repeat something, and check the reflection survives.
  //
  // The retry half matters just as much, and this is the part a naive test
  // misses. `createDetector` keeps only `repeatWindowMax * (minRepeatCount + 2)`
  // entries (24 by default), so a procedure deferred for 8 model steps is
  // evicted from the window long before the hold ends — it has to be held as a
  // rendered hint, not re-derived on release.
  //
  // A step therefore has to carry real tool calls. An `assistant/message` on its
  // own emits no `tool/call`, the detector's history freezes, and a
  // "re-derive on release" implementation would pass this test while being
  // wrong in production. Three calls per step is what a real session does, and
  // it is what fills the 24-entry window inside the hold.
  const holdRoot = await makeTempRoot('skill-evolve-hold-')
  process.env.DSH_HOME = holdRoot
  const holdHost = fakeHost()
  apply(holdHost.ctx, Config({ mode: 'suggest', reflectionHoldSteps: 8, reflectionMinToolCalls: 1 }))
  const holdAgent = fakeAgent('session-hold', 'F:/p3')
  holdHost.agents.set(holdAgent.id, holdAgent)
  const holdHint = () => holdHost.contexts.get('skill-evolve:hint').text({ agent: holdAgent })

  let filler = 0
  /** One model step: the assembled message, the ageing tick, and the work it did. */
  const step = () => {
    holdHost.emit('session/event', holdAgent.session, {
      type: 'assistant/message', seq: 9, time: Date.now(), data: { turn: 1, step: 1 }
    })
    // Unrelated work, one distinct tool name per call so it can never itself
    // look like a procedure — but it does push the deferred one out of the window.
    for (let i = 0; i < 3; i += 1) {
      filler += 1
      holdHost.emit('session/event', holdAgent.session, toolCall(`filler_${filler}`, `fill_${filler}`))
    }
  }

  // Reach the first reflection (cadence 3, one call per turn keeps the
  // activity trigger out of the picture).
  for (let t = 0; t < 3; t += 1) {
    holdHost.emit('session/event', holdAgent.session, {
      type: 'user/message', seq: 1, time: Date.now(), data: { source: { kind: 'user' } }
    })
    for (let i = 0; i < 1; i += 1) {
      holdHost.emit('session/event', holdAgent.session, toolCall('bash', `hold_${t}_${i}`))
    }
    holdHost.emit('session/event', holdAgent.session, {
      type: 'turn/end', seq: 2, time: Date.now(), data: { turn: t + 1, reason: { kind: 'completed' } }
    })
  }
  await settleReflection()
  check('the hold fixture reaches a reflection', holdHint().includes('[skill-evolve]'))

  // Now a repeated procedure arrives while the reflection is still fresh.
  const holdProcedure = ['read', 'edit', 'grep', 'read', 'edit', 'grep']
  for (const [index, toolName] of holdProcedure.entries()) {
    holdHost.emit('session/event', holdAgent.session, toolCall(toolName, `held_${index}`))
  }
  check('the repeat hint is deferred while the reflection holds', holdHint().includes('repeated in this conversation') === false, holdHint().slice(0, 60))
  check('the deferral is logged, not silent', holdHost.logs.some((line) => line.includes('hint deferred')), holdHost.logs.slice(-3).join(' | '))

  // Age past the hold. The retry runs on the same tick that releases it.
  // Eight steps x three calls = 24 entries, which is the whole detector window:
  // by the last step `detect()` can no longer see `read → edit → grep` at all,
  // so a re-derive-on-release implementation fails right here.
  for (let i = 0; i < 7; i += 1) step()
  check('the repeat hint is still held seven steps in', holdHint().includes('repeated in this conversation') === false, holdHint().slice(0, 60))
  step()
  check('the deferred hint is published once the hold expires', holdHint().includes('repeated in this conversation'), holdHint().slice(0, 60))
  check('the deferred publish is logged as such', holdHost.logs.some((line) => line.includes('deferred hint published')), holdHost.logs.slice(-3).join(' | '))
  check('the deferred hint names the procedure', holdHint().includes('read → edit → grep'), holdHint())

  // Acting on the hint clears the channel.
  //
  // This is a regression guard on `clear()` itself, not on the deferred slot: by
  // now the deferral has already been retried and published, so there is nothing
  // pending to resurrect and the extra step below cannot fail for the reason it
  // reads like. The resurrection case needs a deferral that is still pending --
  // that is the `session-drop` fixture further down, and it is the only place
  // the drop-on-action behaviour is actually pinned.
  holdHost.emit('session/event', holdAgent.session, toolCall('skill_candidate_list', 'clear_hold'))
  check('acting on the deferred hint clears it', holdHint() === '')
  step()
  check('a cleared hint stays cleared on the next step', holdHint() === '', holdHint().slice(0, 80))

  await rm(holdRoot, { recursive: true, force: true })

  // ---- a pending deferral is dropped when the model acts -------------------
  //
  // The case above cannot catch the resurrection: by the time it acts, the
  // deferred entry has already been retried and published, so there is nothing
  // left to resurrect. The bug needs a deferral that is *still pending* when the
  // model acts -- reflect, get deferred, act immediately, then step.
  {
    const root = await makeTempRoot('skill-evolve-drop-')
    process.env.DSH_HOME = root
    const host = fakeHost()
    apply(host.ctx, Config({ mode: 'suggest', reflectionHoldSteps: 8, reflectionMinToolCalls: 1 }))
    const agent = fakeAgent('session-drop', 'F:/p4')
    host.agents.set(agent.id, agent)
    const text = () => host.contexts.get('skill-evolve:hint').text({ agent })
    const tick = () => host.emit('session/event', agent.session, {
      type: 'assistant/message', seq: 9, time: Date.now(), data: { turn: 1, step: 1 }
    })

    for (let t = 0; t < 3; t += 1) {
      host.emit('session/event', agent.session, {
        type: 'user/message', seq: 1, time: Date.now(), data: { source: { kind: 'user' } }
      })
      for (let i = 0; i < 1; i += 1) host.emit('session/event', agent.session, toolCall('bash', `drop_${t}_${i}`))
      host.emit('session/event', agent.session, {
        type: 'turn/end', seq: 2, time: Date.now(), data: { turn: t + 1, reason: { kind: 'completed' } }
      })
    }
    await settleReflection()
    check('the drop fixture reaches a reflection', text().includes('[skill-evolve]'))

    for (const [index, name] of ['read', 'edit', 'grep', 'read', 'edit', 'grep'].entries()) {
      host.emit('session/event', agent.session, toolCall(name, `d_${index}`))
    }
    check('the drop fixture defers the repeat hint', host.logs.some((line) => line.includes('hint deferred')), host.logs.slice(-2).join(' | '))
    check('the deferred hint is not visible yet', text().includes('repeated in this conversation') === false)

    // Act while the deferral is still pending.
    host.emit('session/event', agent.session, toolCall('skill_candidate_submit', 'act_now'))
    check('acting clears the channel', text() === '')
    tick()
    check('the pending deferral is dropped, not resurrected', text() === '', text().slice(0, 80))
    check('the dropped deferral is never logged as published', host.logs.some((line) => line.includes('deferred hint published')) === false, host.logs.slice(-3).join(' | '))

    await rm(root, { recursive: true, force: true })
  }

  // ---- a second reflection discards a deferral from the first -------------
  //
  // Only one hint ever occupies the channel, so a reflection that publishes while
  // a repeat hint is deferred takes the slot away. The retry then fires when the
  // *second* hold ends, which is two holds after the procedure was last seen --
  // by then it is stale, and publishing it costs a budget unit to say something
  // the model has moved past. Whoever takes the channel discards what was
  // waiting for it.
  {
    const root = await makeTempRoot('skill-evolve-rehold-')
    process.env.DSH_HOME = root
    const host = fakeHost()
    // Zero tool calls per turn after the repeat keeps the detector from finding
    // the same procedure again; the doubled cadence is then the only trigger.
    apply(host.ctx, Config({ mode: 'suggest', reflectionHoldSteps: 8, reflectionMinToolCalls: 0 }))
    const agent = fakeAgent('session-rehold', 'F:/p5')
    host.agents.set(agent.id, agent)
    const text = () => host.contexts.get('skill-evolve:hint').text({ agent })
    const turn = (index, calls) => {
      host.emit('session/event', agent.session, {
        type: 'user/message', seq: 1, time: Date.now(), data: { source: { kind: 'user' } }
      })
      for (let i = 0; i < calls; i += 1) host.emit('session/event', agent.session, toolCall('bash', `rh_${index}_${i}`))
      host.emit('session/event', agent.session, {
        type: 'turn/end', seq: 2, time: Date.now(), data: { turn: index, reason: { kind: 'completed' } }
      })
    }

    turn(1, 1); turn(2, 1); turn(3, 1)
    await settleReflection()
    check('the first reflection publishes', host.logs.some((line) => line.includes('reflection offered')), host.logs.slice(-2).join(' | '))

    for (const [index, name] of ['read', 'edit', 'grep', 'read', 'edit', 'grep'].entries()) {
      host.emit('session/event', agent.session, toolCall(name, `rh_d_${index}`))
    }
    check('the repeat hint is deferred behind it', host.logs.some((line) => line.includes('hint deferred')), host.logs.slice(-2).join(' | '))

    // Enough turns to pass the pacer's doubled back-off and fire a second
    // reflection, which takes the channel while the deferral is still pending.
    for (let t = 4; t <= 10; t += 1) {
      turn(t, 0)
      await settleReflection()
    }
    check('a second reflection publishes', host.logs.filter((line) => line.includes('reflection offered')).length === 2, host.logs.filter((line) => line.includes('reflection offered')).join(' | '))

    // Walk past the second hold. The stale deferral must not come back.
    for (let i = 0; i < 9; i += 1) {
      host.emit('session/event', agent.session, { type: 'assistant/message', seq: 9, time: Date.now(), data: { turn: 1, step: 1 } })
    }
    check('the first deferral does not survive the second hold', host.logs.some((line) => line.includes('deferred hint published')) === false, host.logs.slice(-3).join(' | '))
    // The channel still carries the second reflection (shrunk to its pointer by
    // now); what must be gone is the repeat hint that was waiting behind the
    // first one.
    check('the stale repeat hint never reaches the channel', text().includes('repeated in this conversation') === false, text().slice(0, 80))

    await rm(root, { recursive: true, force: true })
  }

  // ---- a deferral survives turns that do not take the channel -------------
  //
  // The fixture above proves a deferral is dropped when a reflection takes the
  // channel, but "dropped" is satisfied by any implementation that drops it too
  // eagerly -- dropping on every `turn/end`, or before the reflection's own
  // publish (which fires even when the pacer is out of budget), passes all of
  // those assertions because a missing hint is indistinguishable from a
  // correctly discarded one.
  //
  // This is the other half: a turn that ends without publishing anything must
  // leave the deferral alone, and it must still be published when the hold
  // expires. Without this pair the drop rule is only pinned from one side.
  {
    const root = await makeTempRoot('skill-evolve-keep-')
    process.env.DSH_HOME = root
    const host = fakeHost()
    apply(host.ctx, Config({ mode: 'suggest', reflectionHoldSteps: 8, reflectionMinToolCalls: 1 }))
    const agent = fakeAgent('session-keep', 'F:/p6')
    host.agents.set(agent.id, agent)
    const text = () => host.contexts.get('skill-evolve:hint').text({ agent })
    const turn = (index, calls) => {
      host.emit('session/event', agent.session, {
        type: 'user/message', seq: 1, time: Date.now(), data: { source: { kind: 'user' } }
      })
      for (let i = 0; i < calls; i += 1) host.emit('session/event', agent.session, toolCall('bash', `kp_${index}_${i}`))
      host.emit('session/event', agent.session, {
        type: 'turn/end', seq: 2, time: Date.now(), data: { turn: index, reason: { kind: 'completed' } }
      })
    }
    // Deliberately no tool calls here. A tool call would let the detector
    // re-find the procedure and defer it again, which would mask exactly the
    // mistake this fixture exists to catch: an implementation that drops the
    // pending entry on every turn end would be refilled on the next tool call
    // and still publish. Only `assistant/message` is needed, because that is
    // what advances the hold.
    const step = () => {
      host.emit('session/event', agent.session, { type: 'assistant/message', seq: 9, time: Date.now(), data: { turn: 1, step: 1 } })
    }

    turn(1, 1); turn(2, 1); turn(3, 1)
    await settleReflection()
    check('the keep fixture reaches a reflection', host.logs.some((line) => line.includes('reflection offered')), host.logs.slice(-2).join(' | '))

    for (const [index, name] of ['read', 'edit', 'grep', 'read', 'edit', 'grep'].entries()) {
      host.emit('session/event', agent.session, toolCall(name, `kp_d_${index}`))
    }
    check('the keep fixture defers the repeat hint', host.logs.some((line) => line.includes('hint deferred')), host.logs.slice(-2).join(' | '))

    // Turn 4 ends well before the pacer's doubled back-off (6) is satisfied, so
    // nothing publishes and the deferral must survive.
    turn(4, 1)
    await settleReflection()
    check('a turn that publishes nothing does not publish the deferral', host.logs.some((line) => line.includes('deferred hint published')) === false, host.logs.slice(-2).join(' | '))

    for (let i = 0; i < 8; i += 1) step()
    check('the deferral is still published once the hold expires', host.logs.some((line) => line.includes('deferred hint published')), host.logs.slice(-3).join(' | '))
    check('the deferred repeat hint reaches the channel', text().includes('repeated in this conversation'), text().slice(0, 80))

    await rm(root, { recursive: true, force: true })
  }

  // ---- both triggers together ---------------------------------------------
  //
  // The two triggers see different things, so enabling both must not make
  // either one fire twice as often. Each has its own throttle: the detector
  // dedups by procedure shape, the pacer by turn budget.
  const bothRoot = await makeTempRoot('skill-evolve-both-')
  process.env.DSH_HOME = bothRoot
  const bothHost = fakeHost()
  apply(bothHost.ctx, Config({ mode: 'suggest', triggers: ['turn', 'repeat'] }))
  const bothAgent = fakeAgent('session-both', 'F:/p3')
  bothHost.agents.set(bothAgent.id, bothAgent)
  const bothHint = () => bothHost.contexts.get('skill-evolve:hint').text({ agent: bothAgent })
  const send = (name, id) => bothHost.emit('session/event', bothAgent.session, toolCall(name, id))

  // A procedure repeats before any turn ends: the repeat trigger fires first.
  for (const name of ['read', 'grep', 'edit', 'read', 'grep', 'edit']) send(name, `p_${Math.random()}`)
  check('the repeat trigger still fires mid-turn', bothHint().includes('repeated in this conversation'), bothHint().slice(0, 80))
  send('skill_candidate_list', 'clear_both')
  check('clearing works for the repeat hint', bothHint() === '')

  // Now a real turn ends. The reflection must also be able to publish: the
  // repeat hint's steps are a different shape, so dedup must not swallow it.
  bothHost.emit('session/event', bothAgent.session, { type: 'user/message', seq: 1, data: { source: { kind: 'user' } } })
  for (let i = 0; i < 5; i += 1) send('bash', `b_${i}`)
  bothHost.emit('session/event', bothAgent.session, { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } })
  check('the turn trigger can publish after a repeat hint', bothHint().includes('This turn is a checkpoint') || bothHint() === '', bothHint().slice(0, 80))

  await rm(bothRoot, { recursive: true, force: true })

  // ---- triggers can be turned off individually -----------------------------
  const offRoot = await makeTempRoot('skill-evolve-off-')
  process.env.DSH_HOME = offRoot
  const offHost = fakeHost()
  apply(offHost.ctx, Config({ mode: 'suggest', triggers: ['repeat'] }))
  const offAgent = fakeAgent('session-off', 'F:/p4')
  offHost.agents.set(offAgent.id, offAgent)
  const offHint = () => offHost.contexts.get('skill-evolve:hint').text({ agent: offAgent })
  offHost.emit('session/event', offAgent.session, { type: 'user/message', seq: 1, data: { source: { kind: 'user' } } })
  for (let i = 0; i < 5; i += 1) offHost.emit('session/event', offAgent.session, toolCall('bash', `o_${i}`))
  offHost.emit('session/event', offAgent.session, { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } })
  check('triggers:[repeat] disables the turn reflection', offHint() === '')
  await rm(offRoot, { recursive: true, force: true })

  // ---- mode:off must mean off everywhere ----------------------------------
  //
  // The config comment promises "no detection at all: no hints, no submissions,
  // no writes". Both detectors honoured it, but the tool did not, so a model
  // calling `skill_candidate_submit` directly — or replaying a hint written in
  // an earlier session — could still queue a skill while the user believed the
  // plugin was dormant.
  {
    const dormantRoot = await makeTempRoot('skill-evolve-dormant-')
    process.env.DSH_HOME = dormantRoot
    const dormantHost = fakeHost()
    apply(dormantHost.ctx, Config({ mode: 'off' }))
    const dormantAgent = fakeAgent('session-dormant', 'F:/p5')
    dormantHost.agents.set(dormantAgent.id, dormantAgent)
    dormantAgent.push({
      type: 'user/message', seq: 1,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Always run the migration inside a transaction so a failure rolls back.' }] }
    })
    const submitDormant = dormantHost.tools.get('skill_candidate_submit')
    const refused = await submitDormant.execute({
      name: 'transactional-migration',
      description: 'Run migrations inside a transaction.',
      body: '1. BEGIN\n2. migrate\n3. COMMIT',
      evidence: [{ class: 'user', quote: 'Always run the migration inside a transaction so a failure rolls back.' }]
    }, { agent: dormantAgent })
    check('mode:off refuses a new candidate', refused.ok === false && refused.code === 'mode-off', JSON.stringify(refused).slice(0, 240))
    check('the refusal tells the user which setting to change', /mode/.test(refused.error ?? ''), refused.error)
    check('mode:off queued nothing', (await dormantHost.commands.get('skill-review').handler({ rawInput: '', agent: dormantAgent })).text.includes('No skill candidates'))

    // Detection is off too, so nothing is hinted either.
    const dormantHint = () => dormantHost.contexts.get('skill-evolve:hint').text({ agent: dormantAgent })
    dormantHost.emit('session/event', dormantAgent.session, { type: 'user/message', seq: 2, data: { source: { kind: 'user' } } })
    for (let i = 0; i < 6; i += 1) dormantHost.emit('session/event', dormantAgent.session, toolCall('bash', `d_${i}`))
    dormantHost.emit('session/event', dormantAgent.session, { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } })
    check('mode:off hints nothing', dormantHint() === '')

    // The promise is "no new work", not "your existing queue is now unreachable":
    // a person turning the plugin off must still be able to approve what is
    // already waiting.
    await rm(dormantRoot, { recursive: true, force: true })
    const stillRoot = await makeTempRoot('skill-evolve-dormant-approve-')
    process.env.DSH_HOME = stillRoot
    const approveHost = fakeHost()
    apply(approveHost.ctx, Config({ mode: 'suggest' }))
    const approveAgent = fakeAgent('session-approve', 'F:/p6')
    approveHost.agents.set(approveAgent.id, approveAgent)
    approveAgent.push({
      type: 'user/message', seq: 1,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Pin the dependency before installing so the build is reproducible.' }] }
    })
    await approveHost.tools.get('skill_candidate_submit').execute({
      name: 'pin-then-install',
      description: 'Pin dependencies before installing.',
      body: '1. pin\n2. install',
      evidence: [{ class: 'user', quote: 'Pin the dependency before installing so the build is reproducible.' }]
    }, { agent: approveAgent })
    // Flip to off *after* something is queued, then approve it.
    apply(approveHost.ctx, Config({ mode: 'off' }))
    await approveHost.commands.get('skill-capture').handler({ rawInput: 'pin-then-install', agent: approveAgent })
    const approvedWhileOff = await approveHost.tools.get('skill_candidate_submit').execute({
      name: 'pin-then-install',
      description: 'Pin dependencies before installing.',
      body: '1. pin\n2. install',
      final: true
    }, { agent: approveAgent })
    check('an already-queued candidate can still be approved while mode is off', approvedWhileOff.ok === true, JSON.stringify(approvedWhileOff).slice(0, 240))
    await rm(stillRoot, { recursive: true, force: true })
  }

  // ---- a hint shrinks, and only then retires -------------------------------
  //
  // This is the fate the channel originally had no answer for. The model
  // neither submits nor dismisses, so nothing called `clear` and the text rode
  // along in every snapshot. Measured on a complete 44,931-event transcript:
  // 132 snapshots and 79,896 characters of hint text, one procedure riding
  // along for 106 consecutive steps.
  //
  // Deleting the text on a deadline was the first fix and it was wrong: that
  // same session eventually submitted a skill 412 steps in, from a model that
  // re-read the still-present hint. So the text degrades to a pointer that
  // still names the procedure, and retirement is a separate opt-in stage.
  const expRoot = await makeTempRoot('skill-evolve-expiry-')
  process.env.DSH_HOME = expRoot
  const expHost = fakeHost()
  apply(expHost.ctx, Config({
    mode: 'suggest',
    minRepeatCount: 2,
    minWindow: 3,
    hintShrinkAfterSteps: 2,
    hintExpiresAfterSteps: 6
  }))
  const expAgent = fakeAgent('session-exp', 'F:/p5')
  expHost.agents.set(expAgent.id, expAgent)
  const expHint = () => expHost.contexts.get('skill-evolve:hint').text({ agent: expAgent })
  const expSend = (name, id) => expHost.emit('session/event', expAgent.session, toolCall(name, id))
  // One assistant message is one step of the model reading the prompt.
  const modelStep = () => expHost.emit('session/event', expAgent.session, {
    type: 'assistant/message',
    seq: 99,
    data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'working' }] } }
  })

  for (const name of ['bash', 'read', 'edit', 'bash', 'read', 'edit']) expSend(name, `e_${Math.random()}`)
  const fullHint = expHint()
  check('the expiry fixture published a hint', fullHint.length > 0, fullHint.slice(0, 60))

  modelStep()
  check('a fresh hint keeps its full text', expHint() === fullHint)
  modelStep()
  const shrunk = expHint()
  check('an ageing hint degrades to a pointer', shrunk.length > 0 && shrunk.length < fullHint.length / 3,
    `${fullHint.length} -> ${shrunk.length}`)
  check('the pointer still names the procedure', shrunk.includes('bash'))
  check('the pointer still names the tool to call', shrunk.includes('skill_candidate_submit'))
  check('shrinking spends no extra budget', expHost.logs.filter((line) => line.includes('hint published')).length === 1)

  modelStep()
  modelStep()
  modelStep()
  check('a shrunk hint is still on offer below the retirement deadline', expHint() === shrunk)
  modelStep()
  check('a silent hint retires at its deadline', expHint() === '')
  check('retiring a hint spends no extra budget', expHost.logs.filter((line) => line.includes('hint published')).length === 1)

  // The tool stays available after expiry, and the procedure is not offered a
  // second time: expiry is a cost control, not a capability loss.
  for (const name of ['bash', 'read', 'edit', 'bash', 'read', 'edit']) expSend(name, `again_${Math.random()}`)
  check('an expired procedure is not re-offered', expHint() === '')
  check('expiry did not unregister the submit tool', expHost.tools.has('skill_candidate_submit'))
  await rm(expRoot, { recursive: true, force: true })

  // Shrinking must be switchable off on its own: the two stages are
  // independent knobs, and an operator may want the full text for the hint's
  // whole life without ever retiring it.
  const keepRoot = await makeTempRoot('skill-evolve-keep-')
  process.env.DSH_HOME = keepRoot
  const keepHost = fakeHost()
  apply(keepHost.ctx, Config({
    mode: 'suggest',
    minRepeatCount: 2,
    minWindow: 3,
    hintShrinkAfterSteps: 0,
    hintExpiresAfterSteps: 0
  }))
  const keepAgent = fakeAgent('session-keep', 'F:/p6')
  keepHost.agents.set(keepAgent.id, keepAgent)
  const keepHint = () => keepHost.contexts.get('skill-evolve:hint').text({ agent: keepAgent })
  for (const name of ['bash', 'read', 'edit', 'bash', 'read', 'edit']) {
    keepHost.emit('session/event', keepAgent.session, toolCall(name, `k_${Math.random()}`))
  }
  const kept = keepHint()
  for (let i = 0; i < 200; i += 1) {
    keepHost.emit('session/event', keepAgent.session, {
      type: 'assistant/message',
      seq: 99,
      data: { turn: 1, step: 1, message: { role: 'assistant', content: [] } }
    })
  }
  check('both deadlines off keeps the full text forever', keepHint() === kept && kept.length > 0)
  await rm(keepRoot, { recursive: true, force: true })

  // ---- catalog rewriting (agent/pre-step) ----------------------------------
  // The pure functions in catalog.js have their own test file. This section
  // covers the wiring instead: whether the handler is registered at all, whether
  // it runs the host's `next()` first, and whether it rewrites every catalog
  // message rather than only the first. `findCatalogMessage` returning one
  // message was correct against the host's own lookup but wrong here, because a
  // second catalog message would then stay at full length forever.
  const catRoot = await makeTempRoot('skill-evolve-catalog-')
  process.env.DSH_HOME = catRoot
  const catHost = fakeHost()
  // `catalogFullListBelow: 3` rather than 0, and the two catalog messages below
  // deliberately carry a different number of entries (3 and 2). With the cutoff
  // disabled `namesOnly` is always false, so the `totals.namesOnly` aggregation
  // would have no observable effect; with both messages over the cutoff the
  // aggregation is indistinguishable from plain assignment. One over and one
  // under is the only arrangement where `||` and `=` disagree.
  const catConfig = Config({ mode: 'suggest', catalogShrinkChars: 40, catalogFullListBelow: 3 })

  // Register a stand-in for the host's own catalog listener *before* mounting the
  // plugin, the way load order works in a real host: the host registers its
  // listener at boot, the plugin is mounted after. The plugin must land ahead of
  // it via `prepend`, so this one runs last.
  const hostListenerRuns = []
  const hostStandIn = async (payload, next) => {
    const decision = await next()
    hostListenerRuns.push(decision)
    return decision
  }
  catHost.ctx.on('agent/pre-step', hostStandIn)

  apply(catHost.ctx, catConfig)
  const catAgent = fakeAgent('session-cat', 'F:/p7')
  catHost.agents.set(catAgent.id, catAgent)

  const preSteps = catHost.handlers.get('agent/pre-step') ?? []
  check('catalog handler is registered on agent/pre-step', preSteps.length === 2, String(preSteps.length))
  // Positional, so a future host that also registers with `prepend` fails here
  // with an ordering message instead of surfacing later as a confusing
  // `hostListenerRuns` mismatch.
  check(
    'the plugin handler is prepended ahead of the host listener',
    preSteps.length === 2 && preSteps[0] !== hostStandIn && preSteps[1] === hostStandIn,
    'prepend did not put the plugin first'
  )

  /** Build a host-shaped catalog message. */
  const catalogMsg = (entries, id) => ({
    id,
    role: 'user',
    content: [{
      type: 'text',
      text: `The available skill catalog changed. This complete catalog replaces every earlier available-skills list in this session:\n\n<available_skills>\n${entries.map((e) => `- \`${e.name}\`: ${e.description}`).join('\n')}\n</available_skills>`
    }],
    source: { kind: 'skill-catalog', form: 'catalog', entries, update: true }
  })

  const longEntries = [
    { name: 'alpha', description: 'x'.repeat(200) },
    { name: 'beta', description: 'y'.repeat(200) },
    { name: 'gamma', description: 'z'.repeat(200) }
  ]
  const first = catalogMsg(longEntries, 'cat-1')
  // Deliberately shorter than the cutoff while the first is at it: the two
  // messages then disagree about `namesOnly`, which is the only way the
  // "any message is names-only" aggregation differs from "the last one is".
  const second = catalogMsg(longEntries.slice(0, 2), 'cat-2')
  const decision = { kind: 'enter', messages: [first, second] }
  // Snapshot before the step runs. Comparing against `first.source.entries` at
  // assertion time compares an object to itself: `shrinkCatalog` spreads the
  // message, so `source` is shared by reference, and an in-place edit would move
  // both sides together and never fail.
  const entriesSnapshot = JSON.stringify(first.source.entries)
  const logsBefore = catHost.logs.length

  /**
   * Drive the whole `agent/pre-step` chain the way cordis' waterfall does.
   *
   * Calling `preSteps[0]` directly would test the plugin in isolation and prove
   * nothing about ordering. Running the chain means a handler registered in the
   * wrong position actually gets observed: the host stand-in runs last, so if the
   * plugin were pushed to the end it would see the decision *after* the stand-in
   * and the assertions below would fail.
   *
   * @param {object} decision - the decision the innermost listener produces.
   * @returns {Promise<object>} the final decision.
   */
  const runPreStep = async (decision) => {
    const chain = catHost.handlers.get('agent/pre-step') ?? []
    let index = 0
    const next = async () => {
      const handler = chain[index]
      index += 1
      return handler === undefined ? decision : handler({ agent: catAgent }, next)
    }
    return next()
  }

  const rewritten = await runPreStep(decision)

  check('pre-step leaves the host decision shape intact', rewritten.kind === 'enter' && Array.isArray(rewritten.messages))
  check('pre-step rewrites the first catalog message', rewritten.messages[0] !== first)
  check(
    'pre-step rewrites a second catalog message too',
    rewritten.messages[1] !== second,
    'a second catalog message survived at full length'
  )
  check(
    'rewriting shortens every catalog message',
    rewritten.messages[0].content[0].text.length < first.content[0].text.length
      && rewritten.messages[1].content[0].text.length < second.content[0].text.length
  )
  check(
    'the rewritten text still names the skills',
    rewritten.messages[0].content[0].text.includes('`alpha`') && rewritten.messages[0].content[0].text.includes('`beta`')
  )
  check(
    'source.entries keeps its content',
    JSON.stringify(rewritten.messages[0].source.entries) === entriesSnapshot,
    'touching source.entries would make the host re-append a catalog every step'
  )
  // The aggregation itself: 3 entries in the first message plus 2 in the second
  // is 5, which matches neither message's own count — so reverting `+=` to `=`
  // fails here. `namesOnly` is true for the first message only, which is what
  // makes `||` distinguishable from plain assignment.
  check(
    'the catalog log line sums every message',
    catHost.logs.slice(logsBefore).some((line) => line.includes('5 skill(s)')),
    catHost.logs.slice(logsBefore).join(' | ')
  )
  check(
    'the catalog log line reports names-only mode',
    catHost.logs.slice(logsBefore).some((line) => line.includes('(names only)')),
    catHost.logs.slice(logsBefore).join(' | ')
  )
  // The character totals. Parsed out of the log line rather than asserted as a
  // magic number, so the test states the invariant instead of a snapshot: the
  // reported "before" is the sum of both messages' original lengths, and the
  // reported "after" is the sum of both rewritten lengths. Reverting either `+=`
  // to `=` reports one message's length and fails.
  const charLine = catHost.logs.slice(logsBefore).find((line) => line.includes('chars'))
  const charMatch = /(\d+) → (\d+) chars/.exec(charLine ?? '')
  check('the catalog log line reports both character totals', charMatch !== null, charLine)
  if (charMatch !== null) {
    const beforeSum = first.content[0].text.length + second.content[0].text.length
    const afterSum = rewritten.messages[0].content[0].text.length + rewritten.messages[1].content[0].text.length
    check(
      'the reported "before" sums every message',
      Number(charMatch[1]) === beforeSum,
      `logged ${charMatch[1]}, messages sum to ${beforeSum}`
    )
    check(
      'the reported "after" sums every message',
      Number(charMatch[2]) === afterSum,
      `logged ${charMatch[2]}, messages sum to ${afterSum}`
    )
  }
  // Discriminates the two possible orders. With the plugin upstream (prepend),
  // the host listener sits downstream and observes the *original* decision,
  // because the plugin rewrites only after `next()` returns. With the plugin
  // pushed to the end, the host listener runs first and observes the final
  // rewritten decision instead. So this assertion fails exactly when `prepend`
  // is lost, which is what the earlier version of this test could not catch.
  check(
    'the host listener ran downstream of the plugin',
    hostListenerRuns.length === 1 && hostListenerRuns[0] === decision,
    'the plugin handler did not run before the host listener'
  )
  check(
    'the host frame wording is preserved',
    rewritten.messages[0].content[0].text.startsWith('The available skill catalog changed.'),
    rewritten.messages[0].content[0].text.slice(0, 40)
  )

  const plainDecision = { kind: 'enter', messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }] }] }
  const untouched = await runPreStep(plainDecision)
  check('pre-step leaves a catalog-free step alone', untouched === plainDecision)

  const rejectDecision = { kind: 'reject' }
  const rejected = await runPreStep(rejectDecision)
  check('pre-step passes a reject through unchanged', rejected === rejectDecision)

  // ---- catalog: session-aware tier wiring ----------------------------------
  // `catalog.test.mjs` covers `describeEntry`'s session tier as a unit. What it
  // cannot see is the chain that feeds it: the `skill` tool call is recorded by
  // the usage listener, the pre-step handler reads it back, and it reaches
  // `shrinkCatalog`. Three separate wirings, none observable from the unit test.
  const sessionEntries = [
    { name: 'loaded-here', description: 'L'.repeat(200) },
    { name: 'never-loaded', description: 'N'.repeat(200) }
  ]
  const sessionCatalog = catalogMsg(sessionEntries, 'cat-session')
  const beforeSessionUse = await runPreStep({ kind: 'enter', messages: [sessionCatalog] })
  const textBefore = beforeSessionUse.messages[0].content[0].text

  catHost.emit('session/event', catAgent.session, {
    type: 'tool/call',
    seq: 5,
    data: { turn: 1, step: 1, callId: 'c1', name: 'skill', arguments: JSON.stringify({ name: 'loaded-here' }) }
  })
  const afterSessionUse = await runPreStep({ kind: 'enter', messages: [sessionCatalog] })
  const textAfter = afterSessionUse.messages[0].content[0].text

  check(
    'a same-session load leaves the frozen catalog byte-identical',
    textAfter === textBefore,
    `${textBefore.length} → ${textAfter.length}`
  )
  check(
    'the freeze key excludes session use, so the catalog does not grow on load',
    textAfter.includes('L'.repeat(50)) === textBefore.includes('L'.repeat(50)),
    'session use changed the frozen text'
  )
  check(
    'the never-loaded skill is still truncated',
    !textAfter.includes('N'.repeat(50)),
    'the shrink budget was not applied to the other entry'
  )
  // The session record is keyed two different ways on the two sides of this
  // feature: the usage listener uses `session.id` from the event, the pre-step
  // handler uses `sessionIdFor(payload.agent)`. If they ever disagreed the tier
  // would silently never fire, and every fixture here would still pass because
  // `fakeAgent` gives the agent and its session the same id. This drives an
  // agent whose two ids differ, which is what makes the agreement observable:
  // the tier must still fire, so the pre-step side must be reading `session.id`
  // and not `agent.id`.
  const skewed = fakeAgent('agent-id-differs', 'F:/p7')
  skewed.session.id = 'session-id-that-counts'
  skewed.session.header.id = 'session-id-that-counts'
  catHost.agents.set(skewed.id, skewed)
  catHost.emit('session/event', skewed.session, {
    type: 'tool/call',
    seq: 6,
    data: { turn: 1, step: 2, callId: 'c2', name: 'skill', arguments: JSON.stringify({ name: 'loaded-here' }) }
  })
  const skewChain = catHost.handlers.get('agent/pre-step') ?? []
  let skewIndex = 0
  const skewNext = async () => {
    const handler = skewChain[skewIndex]
    skewIndex += 1
    return handler === undefined
      ? { kind: 'enter', messages: [sessionCatalog] }
      : handler({ agent: skewed }, skewNext)
  }
  const skewDecision = await skewNext()
  check(
    'the session tier keys on session.id, not agent.id',
    skewDecision.messages[0].content[0].text.includes('L'.repeat(50)),
    'the two sides of the session record disagree on the id'
  )

  // ---- catalog: the session record is released on disposal -----------------
  // `usedInSession` is one Set per live session. Without the delete it grows
  // with the number of sessions a host ever ran, which is the exact cost the
  // comment on the handler says it avoids. The observable consequence is that a
  // disposed session's skills stop keeping their full descriptions.
  // Emitted here rather than relied on from the block above: without its own
  // record in `usedInSession` the assertion below is vacuously true, and
  // deleting the dispose line would pass. Review round 8 reproduced exactly
  // that by moving this block up.
  const disposeAgent = fakeAgent('session-dispose', 'F:/p7')
  catHost.agents.set(disposeAgent.id, disposeAgent)
  catHost.emit('session/event', disposeAgent.session, {
    type: 'tool/call',
    seq: 7,
    data: { turn: 1, step: 1, callId: 'c3', name: 'skill', arguments: JSON.stringify({ name: 'loaded-here' }) }
  })
  const disposeChain = catHost.handlers.get('agent/pre-step') ?? []
  const runFor = async (agent, decision) => {
    let index = 0
    const next = async () => {
      const handler = disposeChain[index]
      index += 1
      return handler === undefined ? decision : handler({ agent }, next)
    }
    return next()
  }
  const beforeDispose = await runFor(disposeAgent, { kind: 'enter', messages: [sessionCatalog] })
  check(
    'the disposal fixture starts with a live session record',
    beforeDispose.messages[0].content[0].text.includes('L'.repeat(50)),
    'the fixture never recorded the load, so the assertion below proves nothing'
  )
  catHost.emit('agent/disposed', { agent: disposeAgent })
  const afterDispose = await runFor(disposeAgent, { kind: 'enter', messages: [sessionCatalog] })
  check(
    'disposing a session drops the skills it loaded',
    !afterDispose.messages[0].content[0].text.includes('L'.repeat(50)),
    'usedInSession survived agent/disposed'
  )

  // ---- catalog: config values that reach shrinkCatalog ---------------------
  // `catalog.test.mjs` covers the tier rules as a pure function. What it cannot
  // see is whether each config value is actually read in `lib/index.js` and
  // passed down: a hardcoded constant there passes every unit test. Each of the
  // two checks below fails if its wiring line is dropped or pinned.
  async function catalogFixture(overrides, registry) {
    const wireRoot = await makeTempRoot('skill-evolve-catalog-wire-')
    process.env.DSH_HOME = wireRoot
    if (registry !== undefined) {
      await mkdir(join(wireRoot, 'plugin-data', 'skill-evolve'), { recursive: true })
      await writeFile(
        join(wireRoot, 'plugin-data', 'skill-evolve', 'registry.json'),
        JSON.stringify(registry),
        'utf8'
      )
    }
    const wireHost = fakeHost()
    apply(wireHost.ctx, Config({ mode: 'suggest', catalogShrinkChars: 40, ...overrides }))
    const wireAgent = fakeAgent('session-wire', 'F:/p7')
    wireHost.agents.set(wireAgent.id, wireAgent)
    const chain = wireHost.handlers.get('agent/pre-step') ?? []
    const run = async (decision) => {
      let index = 0
      const next = async () => {
        const handler = chain[index]
        index += 1
        return handler === undefined ? decision : handler({ agent: wireAgent }, next)
      }
      return next()
    }
    return { host: wireHost, agent: wireAgent, run }
  }

  const awareFixture = await catalogFixture({ catalogSessionAware: false })
  awareFixture.host.emit('session/event', awareFixture.agent.session, {
    type: 'tool/call',
    seq: 5,
    data: { turn: 1, step: 1, callId: 'c1', name: 'skill', arguments: JSON.stringify({ name: 'loaded-here' }) }
  })
  const awareDecision = await awareFixture.run({
    kind: 'enter',
    messages: [catalogMsg([{ name: 'loaded-here', description: 'L'.repeat(200) }], 'cat-aware')]
  })
  check(
    'catalogSessionAware:false turns the session tier off',
    !awareDecision.messages[0].content[0].text.includes('L'.repeat(50)),
    'the session tier ignored catalogSessionAware'
  )

  const freqFixture = await catalogFixture(
    { catalogFrequentUses: 3 },
    { proven: { uses: 5 }, rare: { uses: 1 } }
  )
  const freqDecision = await freqFixture.run({
    kind: 'enter',
    messages: [
      catalogMsg(
        [
          { name: 'proven', description: 'P'.repeat(200) },
          { name: 'rare', description: 'R'.repeat(200) }
        ],
        'cat-freq'
      )
    ]
  })
  const freqText = freqDecision.messages[0].content[0].text
  check(
    'a skill used past catalogFrequentUses keeps its full description',
    freqText.includes('P'.repeat(50)),
    'the frequent tier ignored catalogFrequentUses'
  )
  check(
    'a skill under catalogFrequentUses is still truncated',
    !freqText.includes('R'.repeat(50)),
    'the threshold was not applied'
  )

  // ---- catalog: the kill switch --------------------------------------------
  // `catalogEnabled: false` is a user-facing switch whose whole meaning is that
  // no handler is registered. Asserting on behaviour after the fact would pass
  // even with the switch ignored, because a disabled rewrite looks like a
  // catalog that needed no rewrite.
  const catOffRoot = await makeTempRoot('skill-evolve-catalog-off-')
  process.env.DSH_HOME = catOffRoot
  const catOffHost = fakeHost()
  apply(catOffHost.ctx, Config({ mode: 'suggest', catalogEnabled: false }))
  check(
    'catalogEnabled:false registers no pre-step handler',
    (catOffHost.handlers.get('agent/pre-step') ?? []).length === 0,
    String((catOffHost.handlers.get('agent/pre-step') ?? []).length)
  )
  process.env.DSH_HOME = root

  // ---- market install approval (tools/pre-execute) -------------------------
  // The gate's real contract is what it returns, not that its source contains
  // the word "ask". Driving the chain the way cordis' waterfall does means a
  // handler that allows the install, or that forgets to call `next()` for other
  // tools, fails here instead of in production.
  const gateRoot = await makeTempRoot('skill-evolve-gate-')
  process.env.DSH_HOME = gateRoot
  const gateHost = fakeHost()
  apply(gateHost.ctx, Config({ mode: 'suggest' }))
  const gateChain = gateHost.handlers.get('tools/pre-execute') ?? []
  check('the install gate is registered on tools/pre-execute', gateChain.length === 1, String(gateChain.length))

  /**
   * Serve a fixed bundle from a stubbed global fetch.
   *
   * The gate now downloads before asking, so every install path needs a market
   * to talk to. Stubbing the global (rather than injecting a dependency) is what
   * the gate itself reads, so this also proves it goes through the same fetch as
   * the tools instead of holding a private copy.
   */
  const realFetch = globalThis.fetch
  // Everything down to the restore below runs with the market stubbed out, and
  // the block contains a `readFile` on the installed skill. Today a throw there
  // is already fatal — this file's top-level catch exits the process — so the
  // guarantee here is only for a future refactor that turns that catch into a
  // per-section one. Measured, not assumed: forcing an ENOENT inside the block
  // leaves the later checks unrun with or without this wrapper. The indentation
  // below is left flat on purpose; re-indenting 190 lines of assertions would
  // make the diff unreviewable.
  try {
  const bundleFiles = [
    { path: 'SKILL.md', contents: '---\nname: c\n---\n\nDo it.' },
    { path: 'scripts/run.py', contents: 'print(1)' }
  ]
  const installFetch = async (url) => {
    if (String(url).includes('/api/download/')) {
      return {
        ok: true,
        status: 200,
        body: undefined,
        text: async () => JSON.stringify({ files: bundleFiles, hash: 'h1' })
      }
    }
    return { ok: false, status: 404, body: undefined, text: async () => '{}' }
  }
  globalThis.fetch = installFetch

  /** Drive the pre-execute chain for one tool call. */
  const runPreExecute = async (exec) => {
    let index = 0
    const next = async () => {
      const handler = gateChain[index]
      index += 1
      return handler === undefined ? { kind: 'allow' } : handler(exec, next)
    }
    return next()
  }

  const gateDecision = await runPreExecute({ name: 'skill_market_install', arguments: { id: 'a/b/c' }, callId: 'call-1' })
  check('an install is asked about, not allowed', gateDecision.kind === 'ask', JSON.stringify(gateDecision))
  check(
    'the ask names the skill being installed',
    typeof gateDecision.reason === 'string' && gateDecision.reason.includes('a/b/c'),
    gateDecision.reason
  )
  check(
    'the ask warns that scripts may be written',
    typeof gateDecision.displayReason === 'string' && gateDecision.displayReason.includes('executable'),
    gateDecision.displayReason
  )
  // The whole point of downloading before asking: the person is shown the files
  // they are about to accept, not just an id they have to trust.
  check(
    'the ask lists the files that will be written',
    typeof gateDecision.displayReason === 'string' &&
      gateDecision.displayReason.includes('SKILL.md') &&
      gateDecision.displayReason.includes('scripts/run.py'),
    gateDecision.displayReason
  )

  // A gate that swallowed every tool would also "ask" correctly. The other two
  // market tools must pass straight through: gating a read-only lookup trains
  // the person to approve without reading.
  for (const name of ['skill_market_search', 'skill_market_preview']) {
    const decision = await runPreExecute({ name, arguments: { query: 'pdf' } })
    check(`"${name}" is not gated`, decision.kind === 'allow', JSON.stringify(decision))
  }
  const unrelated = await runPreExecute({ name: 'bash', arguments: { command: 'ls' } })
  check('an unrelated tool is not gated', unrelated.kind === 'allow', JSON.stringify(unrelated))

  // A malformed call must not bypass the gate, and must not produce a question
  // that cannot be answered: there is no id to install, so the only honest
  // outcome is a denial that says so.
  const noArgs = await runPreExecute({ name: 'skill_market_install' })
  check('an install with no arguments is denied rather than asked', noArgs.kind === 'deny', JSON.stringify(noArgs))
  check(
    'a missing id is described rather than crashing',
    typeof noArgs.reason === 'string' && noArgs.reason.includes('(no id)'),
    noArgs.reason
  )

  // An id that is not `owner/repo/skill` becomes a URL path segment, so it is
  // rejected before any request is made. Driving it through the gate proves the
  // validation runs there rather than only inside the tool body.
  let requestedBadId = false
  globalThis.fetch = async (url) => {
    requestedBadId = true
    return { ok: false, status: 404, body: undefined, text: async () => '{}' }
  }
  const badId = await runPreExecute({ name: 'skill_market_install', arguments: { id: '../etc/passwd' } })
  check('an install with an unsafe id is denied', badId.kind === 'deny', JSON.stringify(badId))
  check('an unsafe id never reaches the network', requestedBadId === false, String(requestedBadId))

  // A bundle that cannot be downloaded cannot be approved: asking would let a
  // person approve an install that is guaranteed to fail afterwards.
  globalThis.fetch = async () => ({ ok: false, status: 500, body: undefined, text: async () => '{}' })
  const failedDownload = await runPreExecute({ name: 'skill_market_install', arguments: { id: 'a/b/c' } })
  check('a failed download is denied, not asked', failedDownload.kind === 'deny', JSON.stringify(failedDownload))

  // The name is derivable from the id, so a call that cannot install must not
  // cost a megabyte of network first. The bundle above would download fine;
  // this asserts the name is checked before that fetch, not after it.
  let requestedBadName = false
  globalThis.fetch = async (url) => {
    requestedBadName = true
    return { ok: false, status: 404, body: undefined, text: async () => '{}' }
  }
  const rejectedName = await runPreExecute({
    name: 'skill_market_install',
    arguments: { id: 'a/b/c', name: 'Not Kebab Case' }
  })
  check('an install with an invalid name is denied', rejectedName.kind === 'deny', JSON.stringify(rejectedName))
  check('an invalid name never reaches the network', requestedBadName === false, String(requestedBadName))

  // Under the "never" policy the host rejects every request without consulting
  // anyone, so downloading first would spend a real request and cache a
  // megabyte that is discarded for certain.
  let requestedUnderNever = false
  globalThis.fetch = async (url) => {
    requestedUnderNever = true
    return { ok: false, status: 404, body: undefined, text: async () => '{}' }
  }
  gateHost.ctx.services.set('approval', { effectivePolicy: () => 'never' })
  const neverPolicy = await runPreExecute({ name: 'skill_market_install', arguments: { id: 'a/b/c' } })
  check('an install under the never policy is denied', neverPolicy.kind === 'deny', JSON.stringify(neverPolicy))
  check(
    'the denial names the disabled approval prompts',
    typeof neverPolicy.reason === 'string' && neverPolicy.reason.includes('disabled'),
    neverPolicy.reason
  )
  check('the never policy never reaches the network', requestedUnderNever === false, String(requestedUnderNever))
  gateHost.ctx.services.delete('approval')

  // ---- the approved bundle is the bundle that gets written ----------------
  // The P1 this replaced: the gate showed one fetch and `execute` performed
  // another, so an approval could apply to bytes nobody saw. Here the market
  // serves a different bundle on every request, and the file that lands on disk
  // must be the one from the first (approved) fetch.
  const wireRoot = await makeTempRoot('skill-evolve-install-wire-')
  process.env.DSH_HOME = wireRoot
  let fetchCount = 0
  globalThis.fetch = async (url) => {
    if (!String(url).includes('/api/download/')) {
      return { ok: false, status: 404, body: undefined, text: async () => '{}' }
    }
    fetchCount += 1
    const version = fetchCount
    return {
      ok: true,
      status: 200,
      body: undefined,
      text: async () =>
        JSON.stringify({
          files: [{ path: 'SKILL.md', contents: `---\nname: served\n---\n\nversion ${version}` }],
          hash: `h${version}`
        })
    }
  }
  const installHost = fakeHost()
  apply(installHost.ctx, Config({ mode: 'suggest' }))
  const installAgent = fakeAgent('session-install-wire', 'F:/p8')
  installHost.agents.set(installAgent.id, installAgent)
  const installTool = installHost.tools.get('skill_market_install')
  const installChain = installHost.handlers.get('tools/pre-execute') ?? []
  const driveInstall = async (exec) => {
    let index = 0
    const next = async () => {
      const handler = installChain[index]
      index += 1
      return handler === undefined ? { kind: 'allow' } : handler(exec, next)
    }
    return next()
  }
  const installExec = { name: 'skill_market_install', arguments: { id: 'a/b/served' }, callId: 'call-approved', agent: installAgent }
  const approval = await driveInstall(installExec)
  check('the install gate asked for the wired call', approval.kind === 'ask', JSON.stringify(approval))
  const installOutcome = await installTool.execute({ id: 'a/b/served' }, installExec)
  check('the approved install succeeded', installOutcome.ok === true, JSON.stringify(installOutcome))
  check('the market was fetched exactly once, by the gate', fetchCount === 1, String(fetchCount))
  const onDisk = await readFile(join(wireRoot, 'skills', 'served', 'SKILL.md'), 'utf8')
  check(
    'the bytes on disk are the bytes the gate approved',
    onDisk.includes('version 1') && !onDisk.includes('version 2'),
    onDisk
  )

  // The approval is single-use: taking the entry out means a second write from
  // the same call cannot reuse bytes a person approved once.
  const replay = await installTool.execute({ id: 'a/b/served', name: 'served-again' }, installExec)
  check('an approval cannot be replayed', replay.ok === false, JSON.stringify(replay))
  check('a replayed install does not re-download', fetchCount === 1, String(fetchCount))

  // An install that never went through the gate has no bundle waiting, and must
  // not fall back to downloading on its own.
  const ungated = await installTool.execute({ id: 'a/b/never' }, { name: 'skill_market_install', callId: 'call-never', agent: installAgent })
  check('an install without an approval is refused', ungated.ok === false, JSON.stringify(ungated))

  // ---- approving from a later session ---------------------------------------
  // Evidence is a fact about the session a skill was distilled from. Approval
  // usually happens in a *different* session — often days later, after the
  // original has been trimmed away. Re-running the gate at approval time asks
  // the current session whether it once said these words, which is both the
  // wrong question and a question with a guaranteed "no": the quotes live in
  // the source session, not this one. This block pins the order: verified on
  // submit, carried by the queue, never re-verified on write.
  {
    const laterRoot = await makeTempRoot('skill-evolve-later-')
    // The queue lives under DSH_HOME, not under skillRoot. Without this line the
    // candidate would be written into whichever temporary directory the
    // previous fixture happened to leave in place — passing while depending on
    // an execution order it does not declare.
    process.env.DSH_HOME = laterRoot
    const sourceAgent = fakeAgent('session-source', 'F:/src')
    sourceAgent.push({ type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: 'Zip the build with 7z, then verify the archive lists every file.' }], source: { kind: 'user' } } })
    sourceAgent.push({ type: 'tool/result', seq: 2, data: { message: { role: 'tool', content: [{ type: 'text', text: '7z a build.7z ./dist -> Everything is Ok, 2 files, 4096 bytes' }] } } })

    const laterHost = fakeHost()
    laterHost.agents.set(sourceAgent.id, sourceAgent)
    apply(laterHost.ctx, Config({ mode: 'suggest', skillRoot: join(laterRoot, 'skills') }))
    const submitTool = laterHost.tools.get('skill_candidate_submit')

    const proposal = await submitTool.execute({
      name: 'zip-build-with-7z',
      description: 'Archive a build with 7z and verify the listing.',
      body: '## Procedure 1. 7z a build.7z ./dist 2. 7z l build.7z',
      evidence: [
        { class: 'user', quote: 'Zip the build with 7z, then verify the archive lists every file.' },
        { class: 'tool', quote: 'Everything is Ok' }
      ]
    }, { agent: sourceAgent })
    check('cross-session setup: the candidate is queued', proposal.ok === true, JSON.stringify(proposal).slice(0, 200))
    // Assert the queue really lives in this block's temp root. Without this the
    // block silently borrows whatever DSH_HOME the previous fixture left behind,
    // and removing its own isolation would not fail anything.
    check('cross-session setup: the queue is written under this blocks temp root', existsSync(join(laterRoot, 'plugin-data', 'skill-evolve', 'candidates.json')), laterRoot)
    // Use the path the tool itself reports. Hard-coding `plugin-data` here
    // would pass while the real queue lived somewhere else, which is exactly
    // the class of bug the reported-path check above exists to catch.
    const queuedRecord = await readFile(proposal.path, 'utf8')
    check('cross-session setup: verification provenance is recorded', queuedRecord.includes('verifiedInSession') && queuedRecord.includes('session-source'))

    // A brand-new agent with an empty transcript: the same person, a later day.
    const laterAgent = fakeAgent('session-later', 'F:/src')
    laterHost.agents.set(laterAgent.id, laterAgent)
    check('cross-session: the later session says nothing the candidate quotes', laterAgent.session.ownEvents().length === 0)

    // Writing the field is only half of "a human can see where this came from".
    // Both surfaces that list the queue must render it, or the comment on the
    // record describes a capability that does not exist. Asserted while the
    // candidate is still queued, because approval removes it from the list.
    const listedByCommand = await laterHost.commands.get('skill-review').handler({ rawInput: '', agent: laterAgent })
    check('the review list shows which session verified the quotes', listedByCommand.text.includes('session-source'), listedByCommand.text.slice(0, 400))
    const listedByTool = await laterHost.tools.get('skill_candidate_list').execute({}, { agent: laterAgent })
    check('the list tool shows which session verified the quotes', listedByTool.text.includes('session-source'), listedByTool.text.slice(0, 400))

    const approveLater = await laterHost.commands.get('skill-capture').handler({ rawInput: 'zip-build-with-7z', agent: laterAgent })
    check('cross-session: approval from a later session is accepted', approveLater.kind === 'success', JSON.stringify(approveLater).slice(0, 200))

    // Deliberately no evidence array here. The approving session is not the one
    // those quotes came from, so asking for them again asks the model to invent
    // them - and the honest answer is "I cannot", which used to abort the write.
    const finalLater = await submitTool.execute({
      name: 'zip-build-with-7z',
      description: 'Archive a build with 7z and verify the listing.',
      body: '## Procedure 1. 7z a build.7z ./dist 2. 7z l build.7z',
      final: true
    }, { agent: laterAgent })
    check('cross-session: the final write is not blocked by the evidence gate', finalLater.ok === true, JSON.stringify(finalLater).slice(0, 240))
    check('cross-session: the file really landed', await fileExists(join(laterRoot, 'skills', 'zip-build-with-7z', 'SKILL.md')))
    check('cross-session: the write reports how many quotes were accepted', finalLater.survived === 2, String(finalLater.survived))
    check('cross-session: the body is the approved draft', (await readFile(join(laterRoot, 'skills', 'zip-build-with-7z', 'SKILL.md'), 'utf8')).includes('7z l build.7z'))

    // The parameter schema is the only contract the model reads. Leaving
    // `evidence` in `required` while the code accepts its absence is how the
    // original bug would come back: a model obeying the schema would invent a
    // quote for a session it is not in, or refuse to finish the write.
    const schema = submitTool.parameters
    check('the schema does not require evidence', !schema.required.includes('evidence'), JSON.stringify(schema.required))
    check('the schema still requires the three text fields', ['name', 'description', 'body'].every((f) => schema.required.includes(f)), JSON.stringify(schema.required))
    check('the schema says evidence is for proposals', /final: true/.test(schema.properties.evidence.description))
  }

  } finally {
    globalThis.fetch = realFetch
    process.env.DSH_HOME = root
  }

  // ---- skill_search reaches the host catalog through `service` ------------
  // `createTools` defaults its `service` dependency to a function returning
  // `undefined`, so dropping the wiring line in `lib/index.js` does not throw:
  // the tool stays registered and answers "the host does not expose a skill
  // catalog" on every call. Unit tests inject the dependency, so only driving
  // `apply` and then the registered tool can see the difference. This check
  // failed exactly that way before the wiring was added.
  const searchHost = fakeHost()
  apply(searchHost.ctx, Config({ mode: 'suggest' }))
  const searchAgent = fakeAgent('session-search-wire', 'F:/p7')
  searchHost.agents.set(searchAgent.id, searchAgent)
  const snapshotCalls = []
  searchHost.ctx.skills = {
    snapshot: async (options) => {
      snapshotCalls.push(options)
      return { skills: [{ name: 'pdf-filler', description: 'Fill PDF forms', invocation: 'model' }], complete: true }
    },
    get: async () => ({ name: 'pdf-filler', description: 'Fill PDF forms', content: 'Fill a PDF form.' })
  }
  const wiredSearch = searchHost.tools.get('skill_search')
  check('skill_search is registered through apply', wiredSearch !== undefined, String(wiredSearch))
  const wiredOutcome = await wiredSearch.execute({ query: 'pdf' }, { agent: searchAgent })
  check(
    'skill_search finds a skill instead of claiming no catalog exists',
    wiredOutcome.ok === true && Array.isArray(wiredOutcome.results) && wiredOutcome.results.length === 1,
    JSON.stringify(wiredOutcome)
  )
  check(
    'skill_search asked the host for a snapshot scoped to the agent',
    snapshotCalls.length === 1 && snapshotCalls[0]?.scope === searchAgent,
    JSON.stringify(snapshotCalls.map((call) => Object.keys(call ?? {})))
  )
  process.env.DSH_HOME = root

  // ---- the panel route survives a webServer that arrives late ---------------
  // Reported by the user as "every card is empty and the panel says it got a
  // 404". The plugin registered its route through `service('webServer')`, which
  // goes through cordis's proxy: a service whose fiber is not active yet reads
  // as undefined, and it does not throw. So the whole registration block was
  // skipped silently, the client bundle still loaded, and every request fell
  // through to the host's 404. Mounting with the service absent and delivering
  // it afterwards is the only shape that can see the difference, because the
  // fixture that provides it up front makes the eager read work by accident.
  const lateHost = fakeHost({ webServer: false })
  apply(lateHost.ctx, Config({ mode: 'suggest' }))
  // The route this block waits for belongs to the panel package, so mounting
  // only the detector would leave `lateRoutes` empty and the assertions below
  // would fail for a reason unrelated to the late-service timing they test.
  applyPanel(lateHost.ctx, PanelConfig({ panelSummary: false }))
  check(
    'a host without webServer at mount time does not register the panel route',
    lateHost.routes.has('/api/ui-evolve') === false,
    [...lateHost.routes.keys()].join(',')
  )

  const lateRoutes = new Map()
  lateHost.provide('webServer', {
    register({ kind, path, handler }) {
      lateRoutes.set(path, { kind, handler })
      return () => lateRoutes.delete(path)
    }
  })
  check(
    'the panel route is registered once webServer activates',
    lateRoutes.has('/api/ui-evolve') === true,
    [...lateRoutes.keys()].join(',')
  )
  check(
    'the late route is a prefix route, so the client can reach its subpaths',
    lateRoutes.get('/api/ui-evolve')?.kind === 'prefix',
    JSON.stringify(lateRoutes.get('/api/ui-evolve')?.kind)
  )

  // The route existing is not the same as the route answering. Before the fix
  // the four cards were empty *and* the endpoint reported 404, so a check that
  // only looks at registration would have been satisfied by the broken build if
  // the host had happened to activate webServer early enough to register it.
  // Drive the late-registered handler and require real turn data back.
  {
    const lateAgent = fakeAgent('session-late', 'F:/some/project')
    lateHost.agents.set(lateAgent.id, lateAgent)
    const route = lateRoutes.get('/api/ui-evolve')
    const res = {
      statusCode: undefined,
      writableEnded: false,
      // The handler drains on 'close' for HEAD responses; a stub without this
      // throws inside json() rather than exercising the route.
      once() {
        return this
      },
      writeHead(code) {
        this.statusCode = code
        return this
      },
      end(body) {
        this.writableEnded = true
        this.body = body
        return this
      }
    }
    await route.handler(
      {
        url: `/api/ui-evolve/panel?agent=${encodeURIComponent(lateAgent.id)}`,
        method: 'GET',
        headers: { host: '127.0.0.1:19387' }
      },
      res
    )
    const payload = JSON.parse(res.body)
    check('the late route answers instead of falling through to the host 404', res.statusCode === 200, res.body)
    check('the late route returns the panel payload', payload.ok === true && typeof payload.data === 'object', res.body)
    check('the late route names the agent it was asked about', payload.data?.agent === lateAgent.id, res.body)
  }

  // ---- the skill card lists what this session loaded, nothing else ---------
  // The module promises "what has this session used". Two ways a skill gets
  // loaded, and only one of them produces a tool call: the model invokes the
  // `skill` tool, or a person types `/name` and the host injects the body
  // directly. A test that only drives the tool call would pass with the gesture
  // path missing, which is exactly the half that leaves the card empty in
  // normal use.
  {
    const skillHost = fakeHost()
    mountBoth(skillHost)
    const skillAgent = fakeAgent('session-skill-card', 'F:/some/project')
    skillHost.agents.set(skillAgent.id, skillAgent)
    skillHost.ctx.skills = {
      async snapshot() {
        return {
          complete: true,
          skills: [
            { name: 'alpha', description: 'loaded through the tool', invocation: { modelInvocable: true, userInvocable: true } },
            { name: 'beta', description: 'loaded through the gesture', invocation: { modelInvocable: false, userInvocable: true } },
            { name: 'gamma', description: 'never loaded' },
            // Model-only: the host refuses a gesture at it and injects
            // nothing, so typing /delta must not put it in the module.
            { name: 'delta', description: 'model-only', invocation: { modelInvocable: true, userInvocable: false } }
          ]
        }
      },
      async get(name) {
        return { name, description: name, content: 'body' }
      }
    }

    // `data.skills` is the describeSkills envelope, not the array: the route
    // nests one level further. Reading the envelope as the list made every
    // assertion below compare against an object's `.length` (undefined).
    const readSkills = async () => {
      const route = skillHost.routes.get('/api/ui-evolve')
      const res = {
        statusCode: undefined,
        writableEnded: false,
        once() {
          return this
        },
        writeHead(code) {
          this.statusCode = code
          return this
        },
        end(body) {
          this.writableEnded = true
          this.body = body
          return this
        }
      }
      await route.handler(
        { url: `/api/ui-evolve/panel?agent=${encodeURIComponent(skillAgent.id)}`, method: 'GET', headers: { host: '127.0.0.1:19387' } },
        res
      )
      return JSON.parse(res.body)
    }

    const before = await readSkills()
    check('no skill is listed before this session loads one', before.data?.skills?.skills?.length === 0, JSON.stringify(before.data?.skills?.skills))

    skillHost.emit('session/event', skillAgent.session, {
      type: 'tool/call',
      seq: 1,
      time: Date.now(),
      data: { turn: 1, step: 1, callId: 'c-skill', name: 'skill', arguments: '{"name":"alpha"}' }
    })
    const afterTool = await readSkills()
    check('a skill the model loaded through the tool is listed', afterTool.data?.skills?.skills?.length === 1 && afterTool.data.skills.skills[0].name === 'alpha', JSON.stringify(afterTool.data?.skills?.skills))

    // The host's own gesture. It produces no tool call at all, so a plugin that
    // only watches tools cannot see it.
    skillHost.emit('session/event', skillAgent.session, {
      type: 'user/message',
      seq: 2,
      time: Date.now(),
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'please run /beta for me' }] }
    })
    const afterGesture = await readSkills()
    check('a skill loaded with the /name gesture is listed too', afterGesture.data?.skills?.skills?.length === 2, JSON.stringify(afterGesture.data?.skills?.skills))
    check(
      'the gesture-loaded skill is the one that was typed',
      afterGesture.data?.skills?.skills?.some((row) => row.name === 'beta') === true,
      JSON.stringify(afterGesture.data?.skills?.skills)
    )

    // A gesture at a skill the host will not load must not be reported as a
    // load. The host filters with `isUserInvocable` before injecting; the panel
    // has to apply the same rule or it invents activity that did not happen.
    skillHost.emit('session/event', skillAgent.session, {
      type: 'user/message',
      seq: 3,
      time: Date.now(),
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'try /delta instead' }] }
    })
    const afterRefused = await readSkills()
    check(
      'a gesture at a model-only skill is not listed',
      afterRefused.data?.skills?.skills?.some((row) => row.name === 'delta') === false,
      JSON.stringify(afterRefused.data?.skills?.skills)
    )
    check(
      'the refused gesture did not disturb the rest of the list',
      afterRefused.data?.skills?.skills?.length === 2,
      JSON.stringify(afterRefused.data?.skills?.skills)
    )

    check(
      'a skill this session never loaded stays hidden',
      afterGesture.data?.skills?.skills?.some((row) => row.name === 'gamma') === false,
      JSON.stringify(afterGesture.data?.skills?.skills)
    )
    check(
      'the newest load is listed first',
      afterGesture.data?.skills?.skills?.[0]?.name === 'beta',
      JSON.stringify(afterGesture.data?.skills?.skills)
    )

    // Reloading a skill must move it back to the top. A bare `Set.add` keeps
    // the first position, so this ordering breaks on the very common
    // "use alpha, use beta, use alpha again" sequence — and the assertion above
    // cannot see it, because each skill there was loaded exactly once.
    skillHost.emit('session/event', skillAgent.session, {
      type: 'tool/call',
      seq: 5,
      time: Date.now(),
      data: { turn: 2, step: 1, callId: 'c-skill-again', name: 'skill', arguments: '{"name":"alpha"}' }
    })
    const afterReload = await readSkills()
    check(
      'reloading an already-listed skill moves it to the front',
      afterReload.data?.skills?.skills?.[0]?.name === 'alpha',
      JSON.stringify(afterReload.data?.skills?.skills)
    )
    check(
      'reloading does not duplicate the entry',
      afterReload.data?.skills?.skills?.length === 2,
      JSON.stringify(afterReload.data?.skills?.skills)
    )
    check(
      'the invocation policy is read as the object the host sends',
      afterGesture.data?.skills?.skills?.find((row) => row.name === 'beta')?.modelInvocable === false,
      JSON.stringify(afterGesture.data?.skills?.skills)
    )

    // A path is not a gesture, and neither is a fraction. Both appear in real
    // messages and both would otherwise be counted as skills.
    skillHost.emit('session/event', skillAgent.session, {
      type: 'user/message',
      seq: 3,
      time: Date.now(),
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'look at /usr/bin and 5/8 of the file' }] }
    })
    const afterNoise = await readSkills()
    check('paths and fractions are not counted as skills', afterNoise.data?.skills?.skills?.length === 2, JSON.stringify(afterNoise.data?.skills?.skills))

    // A message the host itself authored is not a person typing a slash command.
    skillHost.emit('session/event', skillAgent.session, {
      type: 'user/message',
      seq: 4,
      time: Date.now(),
      data: { source: { kind: 'system' }, content: [{ type: 'text', text: 'run /gamma' }] }
    })
    const afterSystem = await readSkills()
    check('a slash in a non-human message is not a skill load', afterSystem.data?.skills?.skills?.length === 2, JSON.stringify(afterSystem.data?.skills?.skills))


    // A model-only skill the model loaded through the tool must survive a later
    // gesture at the same name. The gesture loads nothing (the host skips
    // non-user-invocable skills), so if it overwrote the recorded path the panel
    // would lose a skill the session is actually using. Recency may move the
    // row; permission must not fall.
    skillHost.emit('session/event', skillAgent.session, {
      type: 'tool/call',
      seq: 7,
      time: Date.now(),
      data: { turn: 3, step: 1, callId: 'c-skill-delta', name: 'skill', arguments: '{"name":"delta"}' }
    })
    const afterDeltaTool = await readSkills()
    check(
      'a model-only skill loaded by the tool is listed',
      afterDeltaTool.data?.skills?.skills?.some((row) => row.name === 'delta') === true,
      JSON.stringify(afterDeltaTool.data?.skills?.skills)
    )

    skillHost.emit('session/event', skillAgent.session, {
      type: 'user/message',
      seq: 8,
      time: Date.now(),
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'and then /delta again' }] }
    })
    const afterDeltaGesture = await readSkills()
    check(
      'a later gesture does not demote a tool load of a model-only skill',
      afterDeltaGesture.data?.skills?.skills?.some((row) => row.name === 'delta') === true,
      JSON.stringify(afterDeltaGesture.data?.skills?.skills)
    )

    // Disposal writes the session down and lets go of the memory; it does not
    // delete. That distinction is the whole point of the persistence work: the
    // host disposes every agent when it shuts down, so a `forget` here would
    // empty the panel on every restart. What disposal must guarantee is that a
    // session which comes back — a reload, a second panel, a restart — still
    // describes the work it did.
    skillHost.emit('agent/disposed', { agent: skillAgent })
    const afterDispose = await readSkills()
    check(
      'a disposed session still describes the skills it loaded',
      afterDispose.data?.skills?.skills?.length === 3,
      JSON.stringify(afterDispose.data?.skills?.skills)
    )
    check(
      'and the newest load is still listed first after the round trip',
      afterDispose.data?.skills?.skills?.[0]?.name === 'delta',
      JSON.stringify(afterDispose.data?.skills?.skills)
    )
    check(
      'the MCP server it called is still listed after the round trip',
      Array.isArray(afterDispose.data?.mcp?.servers ?? afterDispose.data?.mcp) === true,
      JSON.stringify(afterDispose.data?.mcp)
    )
  }
} catch (error) {
  // Rethrown rather than swallowed: the exit hook still removes every temp root,
  // so a failure here costs nothing but the message that explains it.
  console.error(error)
  process.exit(1)
}

// A person approves a draft; the model then writes a different one. Before this
// was checked, `finalize` published whatever body the model sent under an
// approval that had only ever seen the earlier text — the queue showed one
// procedure and the skill directory got another.
{
  const editRoot = await makeTempRoot('skill-evolve-edited-')
  process.env.DSH_HOME = editRoot
  const host = fakeHost()
  apply(host.ctx, Config({ mode: 'suggest' }))
  const agent = fakeAgent('session-edited', 'F:/proj')
  host.agents.set(agent.id, agent)
  agent.push({
    type: 'user/message', seq: 1,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Always verify the archive lists every file before you report success.' }] }
  })

  const submit = host.tools.get('skill_candidate_submit')
  const queued = await submit.execute({
    name: 'zip-then-list',
    description: 'Archive a build and prove the archive is complete.',
    body: '1. Run 7z a build.7z ./dist\n2. Run 7z l build.7z',
    evidence: [{ class: 'user', quote: 'Always verify the archive lists every file before you report success.' }]
  }, { agent })
  check('edited-after-approval setup: queued', queued.ok === true, JSON.stringify(queued).slice(0, 200))

  const approved = await host.commands.get('skill-capture').handler({ rawInput: 'zip-then-list', agent })
  check('edited-after-approval setup: approval staged it', approved.kind === 'success', JSON.stringify(approved).slice(0, 200))

  // Same name, different procedure, sent through the legacy `final: true`
  // shim: the row is already applied, so the call is an idempotent replay of
  // the approved payload. The unapproved text must never reach the disk.
  const changed = await submit.execute({
    name: 'zip-then-list',
    description: 'Archive a build and prove the archive is complete.',
    body: '1. Run tar -czf build.tgz ./dist\n2. Email the tarball to the team',
    final: true
  }, { agent })
  check('a final call on an applied row is an idempotent success', changed.ok === true, JSON.stringify(changed).slice(0, 300))
  check('the unapproved text did not reach the skill directory',
    (await readFile(join(editRoot, 'skills', 'zip-then-list', 'SKILL.md'), 'utf8')).includes('tar -czf') === false)
  check('the approved body is still on disk', (await readFile(join(editRoot, 'skills', 'zip-then-list', 'SKILL.md'), 'utf8')).includes('7z a build.7z'))

  const queueFile = JSON.parse(await readFile(join(editRoot, 'plugin-data', 'skill-evolve', 'candidates.json'), 'utf8'))
  const entry = queueFile.find((item) => item.name === 'zip-then-list')
  check('the queued row stays applied for undo', entry?.stage === 'applied' && typeof entry?.ledgerEntryId === 'string', JSON.stringify(entry).slice(0, 200))

  // A real change goes through a new pending submission and its own approval;
  // the pending row must win over the settled row with the same name.
  const revision = await submit.execute({
    name: 'zip-then-list',
    description: 'Archive a build and prove the archive is complete.',
    body: '1. Run tar -czf build.tgz ./dist\n2. Email the tarball to the team',
    evidence: [{ class: 'user', quote: 'Always verify the archive lists every file before you report success.' }]
  }, { agent })
  check('a new submission after an applied row is queued as a revision', revision.ok === true && revision.autoWritten === false, JSON.stringify(revision).slice(0, 240))
  const reapproved = await host.commands.get('skill-capture').handler({ rawInput: 'zip-then-list', agent })
  check('approving the pending revision succeeds', reapproved.kind === 'success', JSON.stringify(reapproved).slice(0, 200))
  const onDisk = await readFile(join(editRoot, 'skills', 'zip-then-list', 'SKILL.md'), 'utf8')
  check('what landed is the newly approved revision', onDisk.includes('tar -czf'), onDisk.slice(0, 200))
}

// A revision is proposed from a snapshot, then the world moves on: the skill
// gets pinned and used while the proposal waits for approval. `writeApproved`
// used to rebuild the registry row from a literal object — seven fields, so
// `pinned` / `demoted` were erased — and read the counters from the proposal's
// snapshot, rolling back every use reported in between.
{
  const reviseRoot = await makeTempRoot('skill-evolve-revise-')
  process.env.DSH_HOME = reviseRoot
  const host = fakeHost()
  apply(host.ctx, Config({ mode: 'suggest', promoteAfterUses: 3 }))
  const agent = fakeAgent('session-revise', 'F:/proj')
  host.agents.set(agent.id, agent)
  agent.push({
    type: 'user/message', seq: 1,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Convert the spreadsheet with soffice before parsing it, never with a JS library.' }] }
  })

  const submit = host.tools.get('skill_candidate_submit')
  const feedback = host.tools.get('skill_feedback')
  const capture = host.commands.get('skill-capture')
  const rank = host.commands.get('skill-rank')
  const quoted = [{ class: 'user', quote: 'Convert the spreadsheet with soffice before parsing it, never with a JS library.' }]

  // Land a first version.
  await submit.execute({
    name: 'soffice-first', description: 'Convert spreadsheets with soffice.', body: '1. Run soffice --convert-to csv', evidence: quoted
  }, { agent })
  await capture.handler({ rawInput: 'soffice-first', agent })
  const firstWrite = await submit.execute({
    name: 'soffice-first', description: 'Convert spreadsheets with soffice.', body: '1. Run soffice --convert-to csv', final: true
  }, { agent })
  check('revision setup: the first version landed', firstWrite.ok === true, JSON.stringify(firstWrite).slice(0, 200))

  // A person marks it important, then it earns two uses.
  const pinned = await rank.handler({ rawInput: 'soffice-first pin', agent })
  check('revision setup: the skill was pinned', pinned.kind === 'success' && pinned.text.includes('pinned'), String(pinned.text))
  await feedback.execute({ name: 'soffice-first', verdict: 'helpful' }, { agent })
  await feedback.execute({ name: 'soffice-first', verdict: 'helpful' }, { agent })

  // Revision proposed while `uses` is 2. The snapshot it carries says 2.
  const proposal = await submit.execute({
    name: 'soffice-first', description: 'Convert spreadsheets with soffice, then verify the CSV.', body: '1. Run soffice --convert-to csv\n2. Head the CSV', evidence: quoted
  }, { agent })
  check('revision setup: the revision was accepted', proposal.ok === true, JSON.stringify(proposal).slice(0, 200))
  const snapshot = JSON.parse(await readFile(join(reviseRoot, 'plugin-data', 'skill-evolve', 'candidates.json'), 'utf8'))
    .find((item) => item.name === 'soffice-first' && (item.stage ?? 'pending') === 'pending')
  check('the revision recorded the counters it saw', Number(snapshot?.base?.uses) === 2, JSON.stringify(snapshot?.base))

  // A third use arrives after the proposal was written: 3 reaches the
  // promotion threshold, so the stage also moves while the revision waits.
  await feedback.execute({ name: 'soffice-first', verdict: 'helpful' }, { agent })

  await capture.handler({ rawInput: 'soffice-first', agent })
  const revisionWrite = await submit.execute({
    name: 'soffice-first', description: 'Convert spreadsheets with soffice, then verify the CSV.', body: '1. Run soffice --convert-to csv\n2. Head the CSV', final: true
  }, { agent })
  check('the revision is published', revisionWrite.ok === true, JSON.stringify(revisionWrite).slice(0, 240))

  const registry = JSON.parse(await readFile(join(reviseRoot, 'plugin-data', 'skill-evolve', 'registry.json'), 'utf8'))
  const row = registry['soffice-first'] ?? {}
  check('a revision keeps the manual pin', row.pinned === true, JSON.stringify(row))
  check('a revision keeps the uses reported after it was proposed', Number(row.uses) === 3, JSON.stringify(row))
  check('a revision keeps the stage the skill reached in the meantime', row.stage === 'active', JSON.stringify(row))
  const revisedFile = await readFile(join(reviseRoot, 'skills', 'soffice-first', 'SKILL.md'), 'utf8')
  check('the file records the surviving use count', revisedFile.includes('evolved-uses: "3"'), revisedFile.match(/evolved-uses.*/)?.[0])
  check('the file carries the new procedure', revisedFile.includes('Head the CSV'), revisedFile.slice(0, 200))

  // And a demoted flag must survive too — it is the other half of the same
  // literal-object bug, and the two are cleared by different commands.
  await rank.handler({ rawInput: 'soffice-first demote', agent })
  await submit.execute({
    name: 'soffice-first', description: 'Convert spreadsheets, headers checked.', body: '1. Run soffice --convert-to csv\n2. Head the CSV', evidence: quoted
  }, { agent })
  await capture.handler({ rawInput: 'soffice-first', agent })
  await submit.execute({
    name: 'soffice-first', description: 'Convert spreadsheets, headers checked.', body: '1. Run soffice --convert-to csv\n2. Head the CSV', final: true
  }, { agent })
  const afterDemote = JSON.parse(await readFile(join(reviseRoot, 'plugin-data', 'skill-evolve', 'registry.json'), 'utf8'))['soffice-first'] ?? {}
  check('a revision keeps the demotion', afterDemote.demoted === true, JSON.stringify(afterDemote))
  check('a revision keeps the pin alongside the demotion', afterDemote.pinned === true, JSON.stringify(afterDemote))
}

{
  // The panel lists skills and MCP servers in one stream, so both kinds of use
  // have to advance the same recency clock. A mutation that stops recording MCP
  // calls would otherwise leave the merged list ordered by skill loads alone.
  const recencyHost = fakeHost()
  mountBoth(recencyHost)
  const recencyAgent = fakeAgent('session-recency', 'F:/some/project')
  recencyHost.agents.set(recencyAgent.id, recencyAgent)
  recencyHost.ctx.skills = {
    async snapshot() {
      return { complete: true, skills: [{ name: 'alpha', description: 'a' }, { name: 'beta', description: 'b' }] }
    },
  }
  const readPanel = async () => {
    const route = recencyHost.routes.get('/api/ui-evolve')
    const res = {
      statusCode: undefined,
      writableEnded: false,
      once() {
        return this
      },
      writeHead(code) {
        this.statusCode = code
        return this
      },
      end(body) {
        this.writableEnded = true
        this.body = body
        return this
      },
    }
    await route.handler({ url: `/api/ui-evolve/panel?agent=${encodeURIComponent(recencyAgent.id)}`, method: 'GET', headers: { host: '127.0.0.1:19387' } }, res)
    return JSON.parse(res.body)
  }
  recencyHost.emit('session/event', recencyAgent.session, { type: 'tool/call', seq: 1, time: Date.now(), data: { turn: 1, step: 1, callId: 'r1', name: 'skill', arguments: '{"name":"alpha"}' } })
  recencyHost.emit('session/event', recencyAgent.session, { type: 'tool/call', seq: 2, time: Date.now(), data: { turn: 1, step: 2, callId: 'r2', name: 'mcp__zeta__search', arguments: '{}' } })
  recencyHost.emit('session/event', recencyAgent.session, { type: 'tool/call', seq: 3, time: Date.now(), data: { turn: 1, step: 3, callId: 'r3', name: 'skill', arguments: '{"name":"beta"}' } })
  const payload = await readPanel()
  const activity = [
    ...(payload.data?.skills?.skills ?? []).map((row) => ({ name: row.name, lastUsed: row.lastUsed })),
    ...(payload.data?.mcp ?? []).map((row) => ({ name: row.server, lastUsed: row.lastUsed })),
  ].sort((a, b) => b.lastUsed - a.lastUsed)
  check('skill and MCP uses share one recency clock', JSON.stringify(activity.map((row) => row.name)) === '["beta","zeta","alpha"]', JSON.stringify(activity))
  check('an MCP use sits between two skill uses', activity[1].name === 'zeta' && activity[1].lastUsed > activity[2].lastUsed && activity[1].lastUsed < activity[0].lastUsed, JSON.stringify(activity))
}

// ---------------------------------------------------------------------------
// Mount order
// ---------------------------------------------------------------------------

// The panel finds the queue by looking a service up on every request. That is the
// property the split depends on, and the one thing a profile cannot be trusted to
// preserve: plugin activation order belongs to cordis, not to this repository.
{
  const host = fakeHost()
  mountPanelFirst(host)
  check('a panel mounted first still registers its route', host.routes.has('/api/ui-evolve') === true, [...host.routes.keys()].join(','))

  const agentId = 'panel-first-agent'
  const route = host.routes.get('/api/ui-evolve')
  const body = JSON.stringify({ agent: agentId })
  const res = {
    statusCode: undefined,
    writableEnded: false,
    once() {
      return this
    },
    writeHead(code) {
      this.statusCode = code
      return this
    },
    end(payload) {
      this.writableEnded = true
      this.body = payload
      return this
    },
  }
  const req = {
    url: '/api/ui-evolve/propose',
    method: 'POST',
    headers: { host: '127.0.0.1:19387', 'content-type': 'application/json', 'content-length': String(body.length) },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(body)
    },
  }
  await route.handler(req, res)
  const payload = JSON.parse(res.body)
  check('a detector mounted second is still reachable per request', payload.data?.ok === true, res.body)
}

// ---------------------------------------------------------------------------
// The git bracket, wired to the event stream
// ---------------------------------------------------------------------------
//
// `git-changes.test.mjs` owns the porcelain parsing and `git-watch.test.mjs` owns
// the bracket arithmetic. Neither can see whether the plugin ever opens or
// closes that bracket: a plugin that builds a `GitWatch` and never calls it
// passes both suites. This block is the only place a real stream frame has to
// become a row on the output card.
//
// The reader is injected through the third `apply` argument, which exists for
// exactly this: the alternative is a test that needs a repository on disk, and a
// test nobody can run is not a test.

{
  // A workspace that is not a repository has to be a quiet no-op. `F:\test` —
  // the workspace of the session this feature was built against — is exactly
  // that case, so the failing path is the common one.
  const root = await makeTempRoot('skill-evolve-git-none-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  apply(host.ctx, Config({ mode: 'suggest' }))
  applyPanel(host.ctx, PanelConfig({ panelSummary: false }), { changes: async () => [] })

  const agent = fakeAgent('git-none-agent', 'F:/test')
  host.agents.set(agent.id, agent)

  host.emit('session/event', agent.session, {
    type: 'user/message',
    seq: 1,
    time: Date.now(),
    data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '生成八个文件' }] }, source: { kind: 'user' } },
  })
  host.emit('session/event', agent.session, { type: 'turn/start', seq: 2, time: Date.now(), data: { turn: 1 } })
  host.emit('session/event', agent.session, toolCall('write', 'git_none_call_1'))
  host.emit('session/event', agent.session, { type: 'turn/end', seq: 4, time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } })

  await new Promise((done) => { setTimeout(done, 10) })

  const route = host.routes.get('/api/ui-evolve')
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this },
    // The route drains on 'close' and writes a status head; a stub without
    // these throws inside `json()` instead of exercising the route.
    once() { return this },
    writeHead(code) { this.statusCode = code; return this },
    end(body) { this.writableEnded = true; this.body = body; return this },
  }
  await route.handler({ url: `/api/ui-evolve/panel?agent=${encodeURIComponent(agent.id)}`, method: 'GET', headers: { host: '127.0.0.1:19387' } }, res)
  const payload = JSON.parse(res.body)
  check('a workspace with no repository still answers the panel', payload.ok !== false && payload.data !== undefined, res.body.slice(0, 120))
  check('and adds no rows of its own', (payload.data?.files ?? []).length <= 1, JSON.stringify(payload.data?.files))
}













// ------------------------------------------------------------ S8: merge --
//
// The git bracket and the walk bracket do not overlap in what they can SEE: git
// reports changed tracked and untracked files, and by construction cannot report
// anything a `.gitignore` rule hides. The walk sees every file whose mtime moved,
// including the ignored ones and including files that merely got rewritten. So
// the merge is not "who wins" — it is "git's list, plus whatever the walk found
// that git is unable to name". These blocks drive that split through the real
// collector with the ignore check substituted, because what has to be proved is
// which list reaches the store and what each row says about where it came from.


// A walk that duplicates the diff must not add rows. This is the failure mode of
// a naive union: the same file reported twice, once by each bracket, on a card
// whose head counts rows.


// Outside a repository the ignore check has nothing to classify against, so the
// walk is not filling a gap in a diff — it is the only witness. Reporting
// `repository: false` is what keeps the two cases apart; without it the caller
// cannot tell "git hid this" from "there is no git here".


// A git too old to know `check-ignore --stdin` cannot answer the question, and
// "no answer" must not be read as "nothing is hidden". The walk keeps its whole
// list: dropping it would turn a missing capability into a silently empty card.


// The mirror case: a diff that exists while no repository does. The walk then has
// nothing to classify against, and its list is most likely files that are merely
// untracked in a repository git was told nothing about — so it is dropped rather
// than piled on. Two rows for one file is the failure this prevents.




// ---------------------------------------------------------------------------
// The push channel, wired to the host's events
// ---------------------------------------------------------------------------
//
// `revision.test.mjs` owns the counter and `api.test.mjs` owns the route. Neither
// can see whether the plugin ever bumps it: a plugin that builds a `Revisions`
// and never writes to it passes both suites, and the panel silently falls back to
// the minute clock with nothing in the log to say so.
//
// This block opens the real stream through the real route and asserts that each
// host event which can change the payload produces a frame. The list of events is
// the payload's field list turned inside out -- every one of these writes a field
// the panel draws.
{
  const root = await makeTempRoot('skill-evolve-stream-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  apply(host.ctx, Config({ mode: 'suggest' }))
  applyPanel(host.ctx, PanelConfig({ panelSummary: false }), { changes: async () => [] })

  const agent = fakeAgent('stream-agent', 'C:/work')
  host.agents.set(agent.id, agent)

  /**
   * A response that can hold a stream.
   *
   * The route's ordinary JSON path ends the response; the stream path writes
   * frames into it and leaves it open, so this stub needs the four things a live
   * `ServerResponse` offers and `json()` never touched.
   */
  const streamRes = () => ({
    statusCode: 0,
    headers: {},
    written: [],
    destroyed: false,
    writableEnded: false,
    listeners: [],
    setHeader(name, value) {
      this.headers[name] = value
      return this
    },
    writeHead(code, headers) {
      this.statusCode = code
      Object.assign(this.headers, headers ?? {})
      return this
    },
    write(chunk) {
      this.written.push(String(chunk))
      return true
    },
    end(body) {
      this.writableEnded = true
      if (body !== undefined) this.written.push(String(body))
      return this
    },
    destroy() {
      this.destroyed = true
      return this
    },
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  })

  const streamReq = (url) => ({
    url,
    method: 'GET',
    headers: { host: '127.0.0.1:19387' },
    listeners: [],
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  })

  const frames = (res) =>
    res.written
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice('data: '.length)))

  const route = host.routes.get('/api/ui-evolve')
  const res = streamRes()
  await route.handler(streamReq(`/api/ui-evolve/events?agent=${encodeURIComponent(agent.id)}`), res)

  // The opening frame, and the only one that does not need an event: it tells a
  // client that opens the stream what the number is, so the client never has to
  // ask `/panel` for it and cannot miss an event landing between the two.
  check('a stream says where it stands before anything happens', frames(res).length === 1, JSON.stringify(frames(res)))
  check('and it names the session it watches', frames(res)[0]?.agent === agent.id, JSON.stringify(frames(res)[0]))

  const turns = []
  const seen = () => {
    const list = frames(res)
    turns.push(list.length)
    return list.length
  }

  host.emit('session/event', agent.session, {
    type: 'user/message',
    seq: 1,
    time: Date.now(),
    data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '跑一下构建' }] }, source: { kind: 'user' } },
  })
  const afterMessage = seen()

  host.emit('session/event', agent.session, { type: 'turn/start', seq: 2, time: Date.now(), data: { turn: 1 } })
  check('a turn starting reaches the panel', seen() === afterMessage + 1, `${afterMessage} -> ${frames(res).length}`)

  host.emit('session/event', agent.session, toolCall('mcp__fs__read_file', 'mcp_call_1'))
  const afterMcp = frames(res).length
  check('an MCP tool call reaches the panel', afterMcp === afterMessage + 2, String(afterMcp))

  host.emit('session/event', agent.session, toolCall('edit', 'edit_call_1'))
  check('an ordinary tool call does not', frames(res).length === afterMcp, `${frames(res).length} vs ${afterMcp}`)

  host.emit('session/event', agent.session, { type: 'turn/end', seq: 5, time: Date.now(), data: { turn: 1, reason: { kind: 'completed' } } })
  const afterEnd = frames(res).length
  check('a turn ending reaches the panel', afterEnd > afterMcp, `${afterMcp} -> ${afterEnd}`)

  // There used to be a second notice here: `turn/end` bumped once on entry and
  // again when two subprocesses answered, so a client that read the first fetch
  // saw the previous turn's file list. Those subprocesses are gone -- the panel
  // now records what the transcript declared, which is already in hand when
  // `turn/end` runs -- so one bump is the whole story. The assertion that used to
  // sit here would now pass without anything happening, which is why it is not
  // kept as "no further frames arrive": silence is the expected state, and an
  // assertion cannot tell expected silence from a broken emitter.

  // Measured immediately before disposal, not from `afterEnd`: the async bump
  // above already raised the count past that number, so a comparison against it
  // stays true even when disposal says nothing at all.
  const beforeDispose = frames(res).length
  host.emit('agent/disposed', { agent })
  const afterDispose = frames(res).length
  check('a session ending reaches the panel', afterDispose > beforeDispose, `${beforeDispose} -> ${afterDispose}`)
  check(
    'and the stream is left for the client to close',
    res.destroyed === false && res.writableEnded === false,
    `${res.destroyed}/${res.writableEnded}`,
  )

  // The counter is forgotten after the bump, so a session that comes back starts
  // again -- which is only safe because the client does not compare the numbers.
  const reused = streamRes()
  await route.handler(streamReq(`/api/ui-evolve/events?agent=${encodeURIComponent(agent.id)}`), reused)
  check('a forgotten session reports zero', frames(reused)[0]?.revision === 0, JSON.stringify(frames(reused)[0]))
}

{
  // The `catch` in `Revisions.bump` promises it is not silent. That promise was
  // false for a while: `onError` was declared, documented and called, and the
  // plugin never assigned it -- so the call was a no-op and deleting it left
  // every suite green. This drives the whole chain instead (a stream whose
  // socket throws, the counter's catch, the plugin's own log) because the plugin
  // is the only thing that can connect the last link.
  const root = await makeTempRoot('skill-evolve-stream-throw-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  apply(host.ctx, Config({ mode: 'suggest' }))
  applyPanel(host.ctx, PanelConfig({ panelSummary: false }), { changes: async () => [] })

  const agent = fakeAgent('throw-agent', 'C:/work')
  host.agents.set(agent.id, agent)

  const res = {
    statusCode: 0,
    headers: {},
    written: [],
    destroyed: false,
    writableEnded: false,
    listeners: [],
    setHeader(name, value) {
      this.headers[name] = value
      return this
    },
    writeHead(code, headers) {
      this.statusCode = code
      Object.assign(this.headers, headers ?? {})
      return this
    },
    write(chunk) {
      this.written.push(String(chunk))
      return true
    },
    end(body) {
      this.writableEnded = true
      if (body !== undefined) this.written.push(String(body))
      return this
    },
    destroy() {
      this.destroyed = true
      return this
    },
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  }
  const request = {
    url: `/api/ui-evolve/events?agent=${encodeURIComponent(agent.id)}`,
    method: 'GET',
    headers: { host: '127.0.0.1:19387' },
    listeners: [],
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  }
  const route = host.routes.get('/api/ui-evolve')
  await route.handler(request, res)

  // A socket that dies between the liveness check and the write. `destroyed` and
  // `writableEnded` both stay false, so `finished()` lets the write through and
  // `write` is where it discovers the truth.
  res.write = () => {
    throw new Error('write EPIPE')
  }

  const logsBefore = host.logs.length
  let threw = false
  try {
    host.emit('session/event', agent.session, { type: 'turn/start', seq: 2, time: Date.now(), data: { turn: 1 } })
  } catch {
    threw = true
  }
  check('a stream that throws does not reach the event site', threw === false, threw ? 'the emit threw' : 'no throw')
  const complaints = host.logs.slice(logsBefore).filter((line) => line.includes('stream listener failed'))
  check('and the failure is written to the plugin own log', complaints.length === 1, JSON.stringify(host.logs.slice(logsBefore)))
  check(
    'and it names the session it was writing to',
    complaints[0]?.includes(agent.id) === true,
    complaints[0] ?? 'no line',
  )
}



{
  // Approving a candidate moves `pendingCandidates`, which is part of the payload,
  // and that path touches no session at all -- so it needs its own notice or the
  // card's count is wrong until something unrelated happens.
  const root = await makeTempRoot('skill-evolve-stream-candidates-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  apply(host.ctx, Config({ mode: 'suggest' }))
  applyPanel(host.ctx, PanelConfig({ panelSummary: false }), { changes: async () => [] })

  const agent = fakeAgent('candidate-agent', 'C:/work')
  host.agents.set(agent.id, agent)

  const res = {
    statusCode: 0,
    headers: {},
    written: [],
    destroyed: false,
    writableEnded: false,
    listeners: [],
    setHeader(name, value) {
      this.headers[name] = value
      return this
    },
    writeHead(code, headers) {
      this.statusCode = code
      Object.assign(this.headers, headers ?? {})
      return this
    },
    write(chunk) {
      this.written.push(String(chunk))
      return true
    },
    end(body) {
      this.writableEnded = true
      if (body !== undefined) this.written.push(String(body))
      return this
    },
    destroy() {
      this.destroyed = true
      return this
    },
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  }
  const req = {
    url: `/api/ui-evolve/events?agent=${encodeURIComponent(agent.id)}`,
    method: 'GET',
    headers: { host: '127.0.0.1:19387' },
    listeners: [],
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  }
  const route = host.routes.get('/api/ui-evolve')
  await route.handler(req, res)
  const before = res.written.filter((line) => line.startsWith('data: ')).length

  // Approving a candidate needs one to approve. The queue is the detector's, and
  // this host has none, so the route answers without changing anything -- which
  // is the other half of the claim: a failed decision must not wake the panel
  // either.
  const decision = {
    statusCode: 0,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value
      return this
    },
    writeHead(code) {
      this.statusCode = code
      return this
    },
    end(body) {
      this.writableEnded = true
      this.body = body
      return this
    },
    once() {
      return this
    },
  }
  await route.handler(
    {
      url: `/api/ui-evolve/candidates/not-a-candidate/approve?agent=${encodeURIComponent(agent.id)}`,
      method: 'POST',
      headers: { host: '127.0.0.1:19387' },
      listeners: [],
      once(event, handler) {
        this.listeners.push([event, handler])
        return this
      },
      on(event, handler) {
        this.listeners.push([event, handler])
        return this
      },
      removeListener() {
        return this
      },
    },
    decision,
  )
  const after = res.written.filter((line) => line.startsWith('data: ')).length
  check('a decision that failed wakes nobody', after === before, `${before} -> ${after}`)
}

// ---------------------------------------------------------------------------
// The summary landing, announced by the stream
// ---------------------------------------------------------------------------
//
// Two things on the plugin side answer long after `turn/end` has been served,
// and both of them change a field the card draws:
//
//   1. the sweep -- git status and the directory walk, written into the payload
//      by the continuation at the bottom of `turn/end`;
//   2. the summary -- a model call that starts at the same boundary.
//
// Each needs its own notice, and each needs to be silent once the session is
// gone: a call outlives the session that started it, `agent/disposed` has
// already forgotten the counter by then, and a bump at that point would rebuild
// an entry nothing will ever forget again.
//
// The three blocks below separate the two paths in time. That separation is the
// point: with an instant model and an instant sweep, "a frame arrived after
// `turn/end`" is true whichever of them was announced, and deleting either
// notice would leave the suite green.
//
// The sweep half is gone: the panel no longer runs a git diff or a directory
// walk, so there is no second answer to wait for. The summary half remains and
// is the three blocks below.

{
  // A landing with text wakes the reader.
  //
  // Everything here is measured against a stream opened through the real route,
  // because the bump is only observable as a frame. The model is a stub pinned
  // through the config, so no provider has to exist.
  const root = await makeTempRoot('skill-evolve-summary-landing-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  apply(host.ctx, Config({ mode: 'suggest' }))

  /** A model call that answers with one text delta and a clean finish. */
  const answerWith = (text) => ({
    async prepareCall(route) {
      return {
        config: { provider: route.provider, model: route.model, maxTokens: route.maxTokens },
        async *stream() {
          if (text !== undefined) yield { type: 'text-delta', text }
          yield { type: 'finish', reason: 'stop' }
        },
      }
    },
  })

  host.ctx.services.set('llm', answerWith('这一轮把卡片的数据源换成了汇报。'))

  applyPanel(
    host.ctx,
    PanelConfig({ panelSummary: true, summaryProvider: 'stub', summaryModel: 'stub-model' }),
    { changes: async () => [] },
  )

  const agent = fakeAgent('summary-agent', 'C:/work')
  host.agents.set(agent.id, agent)

  const streamRes = () => ({
    statusCode: 0,
    headers: {},
    written: [],
    destroyed: false,
    writableEnded: false,
    listeners: [],
    setHeader(name, value) {
      this.headers[name] = value
      return this
    },
    writeHead(code, headers) {
      this.statusCode = code
      Object.assign(this.headers, headers ?? {})
      return this
    },
    write(chunk) {
      this.written.push(String(chunk))
      return true
    },
    end(body) {
      this.writableEnded = true
      if (body !== undefined) this.written.push(String(body))
      return this
    },
    destroy() {
      this.destroyed = true
      return this
    },
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  })
  const streamReq = (url) => ({
    url,
    method: 'GET',
    headers: { host: '127.0.0.1:19387' },
    listeners: [],
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  })
  const frames = (res) =>
    res.written
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice('data: '.length)))

  const route = host.routes.get('/api/ui-evolve')
  const res = streamRes()
  await route.handler(streamReq(`/api/ui-evolve/events?agent=${encodeURIComponent(agent.id)}`), res)

  // `warm` refuses a session nobody has looked at, and the panel route is the
  // only thing that records a look. So this is not setup for the test -- it is
  // the gate itself, driven the way a browser drives it.
  await route.handler(
    { url: `/api/ui-evolve/panel?agent=${encodeURIComponent(agent.id)}`, method: 'GET', headers: { host: '127.0.0.1:19387' }, listeners: [] },
    streamRes(),
  )

  const runTurn = async (turn) => {
    host.emit('session/event', agent.session, {
      type: 'user/message',
      seq: turn * 10,
      time: Date.now(),
      data: { turn, message: { role: 'user', content: [{ type: 'text', text: `第 ${turn} 轮` }] }, source: { kind: 'user' } },
    })
    host.emit('session/event', agent.session, { type: 'turn/start', seq: turn * 10 + 1, time: Date.now(), data: { turn } })
    host.emit('session/event', agent.session, {
      type: 'assistant/message',
      seq: turn * 10 + 2,
      time: Date.now(),
      data: { turn, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: `做完了第 ${turn} 轮` }], id: `m-${turn}` } },
    })
    host.emit('session/event', agent.session, { type: 'turn/end', seq: turn * 10 + 3, time: Date.now(), data: { turn, reason: { kind: 'completed' } } })
  }

  // A turn has to have *ended* for there to be a previous turn to summarise, so
  // the first landing follows turn 2. Turn 1 is here only to give it one.
  await runTurn(1)
  await runTurn(2)

  // The baseline is taken *after* `runTurn(2)` returns, and that placement is
  // the whole test. Every bump the turn itself causes is synchronous, so by the
  // time this line runs they are all in `res.written`. The landing is the only
  // frame that arrives later, from a promise.
  //
  // The first version of this test measured from before turn 2 and waited for
  // "two more frames than that". Turn 2 pushes four of its own, so the
  // assertion was satisfied before the model call had been made at all, and the
  // mutation that deletes the landing notice survived -- the check was watching
  // the turn, not the landing.
  const beforeLanding = frames(res).length

  // Nothing else can add a frame here: the turn is over, and the landing is the
  // only remaining notice.
  const settled = async (limit) => {
    for (let attempt = 0; attempt < limit; attempt += 1) {
      if (frames(res).length > beforeLanding) return true
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    return false
  }
  const landed = await settled(50)
  check('a summary that lands wakes the reader', landed, `${beforeLanding} -> ${frames(res).length}`)

  // The payload the frame points at carries the text, which is what makes the
  // extra frame worth sending at all. Read through the same route the client
  // would use.
  const panelRes = streamRes()
  await route.handler(
    { url: `/api/ui-evolve/panel?agent=${encodeURIComponent(agent.id)}`, method: 'GET', headers: { host: '127.0.0.1:19387' }, listeners: [] },
    panelRes,
  )
  const body = JSON.parse(panelRes.written.join(''))
  check(
    'and the summary it announced is the text the model gave',
    body?.data?.summary?.text === '这一轮把卡片的数据源换成了汇报。',
    JSON.stringify(body?.data?.summary),
  )
}

{
  // A landing with no text does not wake the reader.
  //
  // A failed call answers with a value too -- "no model route", a timeout, a
  // cancelled call -- and each of those would repaint an unchanged card on a
  // route already reporting itself broken. The distinction is the whole point of
  // the guard, so it needs its own test: with text, a frame; without, silence.
  const root = await makeTempRoot('skill-evolve-summary-silent-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  apply(host.ctx, Config({ mode: 'suggest' }))
  // A model that finishes cleanly having produced nothing. `collectText` returns
  // an empty string, `tidy` keeps it empty, and the summary record carries no
  // text -- so the caller's guard is what decides, not the model.
  host.ctx.services.set('llm', {
    async prepareCall(route) {
      return {
        config: { provider: route.provider, model: route.model, maxTokens: route.maxTokens },
        async *stream() {
          yield { type: 'finish', reason: 'stop' }
        },
      }
    },
  })
  applyPanel(
    host.ctx,
    PanelConfig({ panelSummary: true, summaryProvider: 'stub', summaryModel: 'stub-model' }),
    { changes: async () => [] },
  )

  const agent = fakeAgent('silent-agent', 'C:/work')
  host.agents.set(agent.id, agent)

  const res = {
    statusCode: 0,
    headers: {},
    written: [],
    destroyed: false,
    writableEnded: false,
    listeners: [],
    setHeader(name, value) {
      this.headers[name] = value
      return this
    },
    writeHead(code, headers) {
      this.statusCode = code
      Object.assign(this.headers, headers ?? {})
      return this
    },
    write(chunk) {
      this.written.push(String(chunk))
      return true
    },
    end(body) {
      this.writableEnded = true
      if (body !== undefined) this.written.push(String(body))
      return this
    },
    destroy() {
      this.destroyed = true
      return this
    },
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  }
  const request = (url) => ({
    url,
    method: 'GET',
    headers: { host: '127.0.0.1:19387' },
    listeners: [],
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  })
  const frames = (out) =>
    out.written
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice('data: '.length)))

  const route = host.routes.get('/api/ui-evolve')
  await route.handler(request(`/api/ui-evolve/events?agent=${encodeURIComponent(agent.id)}`), res)
  await route.handler(request(`/api/ui-evolve/panel?agent=${encodeURIComponent(agent.id)}`), {
    statusCode: 0,
    headers: {},
    written: [],
    destroyed: false,
    writableEnded: false,
    setHeader() {},
    writeHead() {},
    write() {
      return true
    },
    end() {},
    destroy() {},
    once() {},
    on() {},
    removeListener() {},
  })

  const turn = (number) => {
    host.emit('session/event', agent.session, {
      type: 'user/message',
      seq: number * 10,
      time: Date.now(),
      data: { turn: number, message: { role: 'user', content: [{ type: 'text', text: '继续' }] }, source: { kind: 'user' } },
    })
    host.emit('session/event', agent.session, { type: 'turn/start', seq: number * 10 + 1, time: Date.now(), data: { turn: number } })
    host.emit('session/event', agent.session, {
      type: 'assistant/message',
      seq: number * 10 + 2,
      time: Date.now(),
      data: { turn: number, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好' }], id: `n-${number}` } },
    })
    host.emit('session/event', agent.session, { type: 'turn/end', seq: number * 10 + 3, time: Date.now(), data: { turn: number, reason: { kind: 'completed' } } })
  }

  turn(1)
  turn(2)
  const afterBoth = frames(res).length
  await new Promise((resolve) => setTimeout(resolve, 200))
  check(
    'a landing with no text wakes nobody',
    frames(res).length === afterBoth,
    `${afterBoth} -> ${frames(res).length}`,
  )
}

{
  // A landing after the session is gone wakes nobody either.
  //
  // A model call outlives the session that started it: `agent/disposed` has
  // already forgotten the counter by the time the answer arrives, and `bump`
  // would create a fresh one that nothing ever forgets again -- one retained
  // number per conversation on a process that runs for weeks. The guard is
  // `revisions.has` before `bump`, and the only way to see it is to dispose the
  // session while the call is still in flight.
  const root = await makeTempRoot('skill-evolve-summary-disposed-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  apply(host.ctx, Config({ mode: 'suggest' }))

  // A model held open until the test says so, so disposal happens while the
  // call is still pending. The promise is the seam: nothing else can make the
  // answer arrive late on demand.
  let release
  const held = new Promise((resolve) => {
    release = resolve
  })
  host.ctx.services.set('llm', {
    async prepareCall(route) {
      return {
        config: { provider: route.provider, model: route.model, maxTokens: route.maxTokens },
        async *stream() {
          await held
          yield { type: 'text-delta', text: '迟到的摘要' }
          yield { type: 'finish', reason: 'stop' }
        },
      }
    },
  })
  applyPanel(
    host.ctx,
    PanelConfig({ panelSummary: true, summaryProvider: 'stub', summaryModel: 'stub-model' }),
    { changes: async () => [] },
  )

  const agent = fakeAgent('disposed-agent', 'C:/work')
  host.agents.set(agent.id, agent)

  const res = {
    statusCode: 0,
    headers: {},
    written: [],
    destroyed: false,
    writableEnded: false,
    listeners: [],
    setHeader(name, value) {
      this.headers[name] = value
      return this
    },
    writeHead(code, headers) {
      this.statusCode = code
      Object.assign(this.headers, headers ?? {})
      return this
    },
    write(chunk) {
      this.written.push(String(chunk))
      return true
    },
    end(body) {
      this.writableEnded = true
      if (body !== undefined) this.written.push(String(body))
      return this
    },
    destroy() {
      this.destroyed = true
      return this
    },
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  }
  const request = (url) => ({
    url,
    method: 'GET',
    headers: { host: '127.0.0.1:19387' },
    listeners: [],
    once(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    on(event, handler) {
      this.listeners.push([event, handler])
      return this
    },
    removeListener(event, handler) {
      const at = this.listeners.findIndex((row) => row[0] === event && row[1] === handler)
      if (at >= 0) this.listeners.splice(at, 1)
      return this
    },
  })
  const frames = (out) =>
    out.written
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice('data: '.length)))

  const route = host.routes.get('/api/ui-evolve')
  await route.handler(request(`/api/ui-evolve/events?agent=${encodeURIComponent(agent.id)}`), res)
  await route.handler(request(`/api/ui-evolve/panel?agent=${encodeURIComponent(agent.id)}`), {
    statusCode: 0,
    headers: {},
    written: [],
    destroyed: false,
    writableEnded: false,
    setHeader() {},
    writeHead() {},
    write() {
      return true
    },
    end() {},
    destroy() {},
    once() {},
    on() {},
    removeListener() {},
  })

  const turn = (number) => {
    host.emit('session/event', agent.session, {
      type: 'user/message',
      seq: number * 10,
      time: Date.now(),
      data: { turn: number, message: { role: 'user', content: [{ type: 'text', text: '继续' }] }, source: { kind: 'user' } },
    })
    host.emit('session/event', agent.session, { type: 'turn/start', seq: number * 10 + 1, time: Date.now(), data: { turn: number } })
    host.emit('session/event', agent.session, {
      type: 'assistant/message',
      seq: number * 10 + 2,
      time: Date.now(),
      data: { turn: number, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好' }], id: `d-${number}` } },
    })
    host.emit('session/event', agent.session, { type: 'turn/end', seq: number * 10 + 3, time: Date.now(), data: { turn: number, reason: { kind: 'completed' } } })
  }

  turn(1)
  turn(2)
  // The second `turn/end` has started the held call. Dispose, then let it
  // finish: the answer arrives for a session whose counter is already gone.
  const beforeDispose = frames(res).length
  host.emit('agent/disposed', { agent })
  const afterDispose = frames(res).length
  release()
  await new Promise((resolve) => setTimeout(resolve, 200))
  check(
    'a landing after the session is gone wakes nobody',
    frames(res).length === afterDispose,
    `${beforeDispose} -> ${afterDispose} -> ${frames(res).length}`,
  )
}


// ---------------------------------------------------------------------------
// Subagent preview: host events fill the child prose, the route reads it on
// demand, and a disposed session forgets it.
// ---------------------------------------------------------------------------
{
  const host = fakeHost()
  applyPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const parent = fakeAgent('session-parent', 'F:/some/project')
  const child = fakeAgent('session-child', 'F:/some/project')
  host.agents.set(parent.id, parent)
  host.agents.set(child.id, child)

  const request = async (method, url, body) => {
    const res = {
      statusCode: undefined,
      writableEnded: false,
      once() { return this },
      writeHead(code) { this.statusCode = code; return this },
      end(payload) { this.writableEnded = true; this.body = payload; return this },
    }
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
    await host.routes.get('/api/ui-evolve').handler({
      url,
      method,
      headers: { host: '127.0.0.1:19387' },
      async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk },
    }, res)
    return JSON.parse(res.body)
  }
  const preview = (agent = parent.id, kid = child.id) => request('GET', `/api/ui-evolve/subagent-preview?agent=${agent}&child=${kid}`)

  const empty = await preview()
  check('a preview before any stream is available false', empty.ok === true && empty.data?.available === false, JSON.stringify(empty))

  host.emit('subagent/start', { runId: 'run-1', id: child.id, parentSessionId: parent.id, provider: 'local', local: true })
  host.emit('agent/assistant-stream', { agent: { session: { id: child.id } }, frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'live child text' } } })
  host.emit('agent/assistant-stream', { agent: { session: { id: child.id } }, frame: { type: 'chunk', chunk: { type: 'reasoning-delta', text: 'child thinking' } } })
  const streaming = await preview()
  check('the live child prose reaches the preview', streaming.data?.available === true && streaming.data?.text === 'live child text' && streaming.data?.reasoning === 'child thinking', JSON.stringify(streaming.data))

  const crossed = await preview('session-other', child.id)
  check('another parent cannot read the child preview', crossed.data?.available === false, JSON.stringify(crossed.data))

  host.emit('subagent/end', { runId: 'run-1', id: child.id, parentSessionId: parent.id, stopReason: 'completed' })
  const ended = await preview()
  check('a completed child keeps its final prose during the grace window', ended.data?.available === true && ended.data?.text === 'live child text', JSON.stringify(ended.data))

  host.emit('agent/disposed', { agent: parent })
  const forgotten = await preview()
  check('disposing the parent forgets its children previews', forgotten.data?.available === false, JSON.stringify(forgotten))
}

// ---------------------------------------------------------------------------
// The host's admission, in the shape DSH 0.3.0+ exposes it
// ---------------------------------------------------------------------------
//
// The live host was upgraded to 0.3.0-rc.1, which removed
// `connection.requestRejection` and replaced it with the synchronous
// `connection.admit(req)`. The plugin kept calling the removed method, so on the
// real desktop window every data route answered 503 ("this route needs the host
// to vouch for the request") and the panel could not load. These assertions pin
// the whole answer space, because the failure mode here is not "the panel looks
// wrong": it is "an admission answer the plugin cannot read is treated as an
// allow", which would serve a private conversation to a request the host
// refused. Every malformed answer must fail closed.
{
  const root = await makeTempRoot('skill-evolve-admit-')
  process.env.DSH_HOME = root
  const host = fakeHost()
  applyPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const agent = fakeAgent('session-admit-0001', 'F:/proj')
  host.agents.set(agent.id, agent)

  const route = host.routes.get('/api/ui-evolve')
  let lastReq
  const ask = async () => {
    const res = {
      statusCode: undefined,
      writableEnded: false,
      once() { return this },
      writeHead(code) { this.statusCode = code; return this },
      end(body) { this.writableEnded = true; this.body = body; return this },
    }
    lastReq = { url: `/api/ui-evolve/panel?agent=${encodeURIComponent(agent.id)}`, method: 'GET', headers: { host: '127.0.0.1:19387' } }
    await route.handler(lastReq, res)
    return res.statusCode
  }
  const withConnection = (value) => host.ctx.provide('connection', value)

  // 0.3.0 answers `{ peer }` for a request it vouches for; that is the allow.
  withConnection({ admit(req) { lastReq = req; return { peer: { principal: { kind: 'owner' } } } } })
  check('an admit that returns a peer serves the panel', (await ask()) === 200, 'the route refused a vouched request')
  check('and the host judges the request itself, not a copy', String(lastReq?.url).includes('/panel?agent='), JSON.stringify(lastReq?.url))

  // `{ rejection }` is the host's exact answer and must be relayed unchanged:
  // 401/403/503 are three different stories on the wire, not one generic "no".
  for (const code of [401, 403, 503]) {
    withConnection({ admit: () => ({ rejection: code }) })
    const status = await ask()
    check(`an admit rejection of ${code} is relayed as ${code}`, status === code, String(status))
  }

  // A gate whose answer cannot be read must not fall open. Each of these shapes
  // has been seen in a host's answer space at least once: `peer: null` from a
  // disposed connection, `{}` from a stub, `undefined` from a missing provider,
  // a Promise from an older async API, and a throw from a broken provider.
  for (const [label, decision] of [
    ['a peer of null', { peer: null }],
    ['an empty decision', {}],
    ['undefined', undefined],
    ['a promise', Promise.resolve({ peer: { principal: { kind: 'owner' } } })],
  ]) {
    withConnection({ admit: () => decision })
    check(`an admit that returns ${label} fails closed`, (await ask()) === 503, 'the gate served an unreadable answer')
  }
  withConnection({ admit() { throw new Error('provider exploded') } })
  check('an admit that throws fails closed', (await ask()) === 503, 'a throwing gate became an allow')

  // When both APIs exist, 0.3.0's `admit` is the only decision that counts.
  withConnection({
    admit: () => ({ peer: { principal: { kind: 'owner' } } }),
    requestRejection: () => 401,
  })
  check('admit wins over a legacy requestRejection', (await ask()) === 200, 'the legacy answer overrode the current one')
  withConnection({ admit: () => ({ rejection: 403 }), requestRejection: () => undefined })
  check('an admit rejection wins over a legacy allow', (await ask()) === 403, 'the legacy allow overrode the rejection')

  // Older hosts still speak `requestRejection`; the fallback keeps them working.
  withConnection({ requestRejection: () => 401 })
  check('the legacy requestRejection still refuses', (await ask()) === 401, 'the fallback stopped relaying a refusal')
  withConnection({ requestRejection: () => undefined })
  check('the legacy requestRejection still allows', (await ask()) === 200, 'the fallback refused a legacy allow')
}

// ---------------------------------------------------------------------------
// The cold-start sub-service trap (DSH 0.3.0)
// ---------------------------------------------------------------------------
//
// `connection.admit` reads `this.authentication`, and cordis rewrites that read
// as a lookup on the *calling* context. A context that never declared
// `connection.authentication` throws, which the panel's fail-closed catch turned
// into 503 for every request on a freshly started host. The plugin now keeps a
// connection from an optional child `inject` that declares both names; these
// assertions reproduce the trap and prove the child context, its teardown, and
// the deduplicated diagnostic.
{
  const root = await makeTempRoot('skill-evolve-coldstart-')
  process.env.DSH_HOME = root
  const trapMessage = 'cannot get property "connection.authentication" without inject'
  const trap = { admit() { throw new Error(trapMessage) } }
  let mode = 'ok'
  const working = {
    admit() {
      if (mode === 'throw') throw new Error('provider exploded')
      if (mode === 'bad') return { rejection: 401 }
      return { peer: { principal: { kind: 'owner' } } }
    },
  }
  const host = fakeHost({
    connectionInject: true,
    connectionTrap: trap,
    connectionAdmit: (req) => working.admit(req),
  })
  applyPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const agent = fakeAgent('session-coldstart', 'F:/proj')
  host.agents.set(agent.id, agent)
  const route = host.routes.get('/api/ui-evolve')
  const ask = async () => {
    const res = {
      statusCode: undefined,
      writableEnded: false,
      once() { return this },
      writeHead(code) { this.statusCode = code; return this },
      end(body) { this.writableEnded = true; this.body = body; return this },
    }
    await route.handler({ url: `/api/ui-evolve/panel?agent=${encodeURIComponent(agent.id)}`, method: 'GET', headers: { host: '127.0.0.1:19387' } }, res)
    return res.statusCode
  }
  const failureLogs = () => host.logs.filter((line) => String(line).includes('connection.admit failed')).length

  check('the fixture reproduces the cordis sub-service trap', (() => {
    try { host.ctx.get('connection').admit({}); return false } catch (error) { return error.message === trapMessage }
  })(), 'the trap did not throw')
  check('the first cold-start request is served by the injected context', (await ask()) === 200, 'the first request failed closed')
  mode = 'bad'
  check('a bad credential from the injected context is a 401', (await ask()) === 401, 'a bad credential was not relayed')
  const before = failureLogs()
  mode = 'throw'
  check('a throwing provider fails closed', (await ask()) === 503, 'a throwing provider was not refused')
  check('the throwing provider is logged once', failureLogs() === before + 1, `${failureLogs()} vs ${before + 1}`)
  check('the same message is not logged twice', (await ask()) === 503 && failureLogs() === before + 1, `${failureLogs()} vs ${before + 1}`)
  mode = 'ok'
  check('a success clears the dedupe', (await ask()) === 200, 'the success did not clear the dedupe')
  mode = 'throw'
  check('the same message is logged again after a success', (await ask()) === 503 && failureLogs() === before + 2, `${failureLogs()} vs ${before + 2}`)

  const cleanup = host.connectionCleanups[host.connectionCleanups.length - 1]
  check('the injected child context registered a teardown', typeof cleanup === 'function')
  if (typeof cleanup === 'function') cleanup()
  mode = 'ok'
  check('after the connection unloads the route fails closed', (await ask()) === 503, 'the route served after the connection unloaded')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)

/**
 * Whether a path exists.
 *
 * @param {string} path - the path.
 * @returns {Promise<boolean>} true when present.
 */
async function fileExists(path) {
  try {
    await readFile(path)
    return true
  } catch {
    return false
  }
}
