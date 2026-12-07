/**
 * The panel has to describe a conversation, not a process.
 *
 * Everything here mounts the real plugin halves against the fake host from
 * `index.test.mjs`'s shape, drives real `session/event` traffic through them,
 * and then reads the answer from the real route. What is under test is the
 * promise the persistence work makes:
 *
 *   * a session that this process has not seen still gets its panel — a
 *     restart, a reload, a panel opened on a conversation from yesterday;
 *   * two conversations in one host do not see each other's work;
 *   * the state file goes away when its session is archived, because that is
 *     what "does not accumulate forever" has to mean in practice;
 *   * and it does not go away when the host merely shuts down, which disposes
 *     every agent and would otherwise empty every panel.
 *
 * The last two are the pair that makes this work: a naive implementation gets
 * one by breaking the other.
 */
import { mkdtemp, rm, writeFile, readFile, mkdir, readdir } from 'node:fs/promises'
import { existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply as applyPanel, Config as PanelConfig } from '../packages/ui-evolve/lib/index.js'
import { SessionStore, VERSION } from '../packages/ui-evolve/lib/session-store.js'
import { normalizeSpeedSample, WRITE_DELAY_MS } from '../packages/ui-evolve/lib/session-state.js'

const TEST_PERSIST_DELAY_MS = 25
function mountPanel(ctx, config, extra = {}) {
  return applyPanel(ctx, config, { persistDelayMs: TEST_PERSIST_DELAY_MS, ...extra })
}

let passed = 0
let failed = 0
const failures = []

function check(label, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failed += 1
  failures.push(detail === undefined ? label : `${label} — ${detail}`)
  if (process.env.DSH_MUTATE_FAIL_FAST === '1') {
    console.log(`\n${passed} passed, ${failed} failed`)
    for (const failure of failures) console.log(`  FAIL ${failure}`)
    process.exit(1)
  }
}

const tempRoots = []
process.on('exit', () => {
  for (const dir of tempRoots) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // A leftover directory is better than hiding the failure that explains the run.
    }
  }
})

async function makeTempRoot(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

/**
 * A fake host with only the surface the panel touches.
 *
 * Deliberately not a copy of `index.test.mjs`'s fixture: that one carries the
 * detector's tools, commands and prompt contexts, none of which the panel reads.
 * Keeping this one small means a change to the panel's dependencies shows up
 * here as a missing method rather than being shadowed by a fixture that happens
 * to provide it.
 */
function fakeHost(services = new Map()) {
  const handlers = new Map()
  const routes = new Map()
  const logs = []
  const deferred = []
  const effects = []
  const agents = new Map()

  const ctx = {
    logger: { info: (line) => logs.push(line) },
    on(event, handler) {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return () => {}
    },
    effect(register, label) {
      const result = register()
      effects.push({ dispose: result, label })
      return result
    },
    inject(names, callback) {
      const missing = names.filter((name) => ctx[name] === undefined)
      if (missing.length > 0) {
        deferred.push({ names, callback })
        return undefined
      }
      return callback(ctx)
    },
    webServer: {
      register({ kind, path, handler }) {
        routes.set(path, { kind, handler })
        return () => routes.delete(path)
      }
    },
    agents: {
      roots: () => [...agents.values()],
      get: (id) => agents.get(id)
    },
    // The host's registry. `describeSkills` filters this by what the session
    // used, so it has to actually contain the skills the tests load — an empty
    // registry lists nothing regardless of the traffic, and every skill
    // assertion below would pass for the wrong reason.
    skills: {
      async snapshot() {
        return {
          complete: true,
          skills: [
            { name: 'alpha', description: 'the first', invocation: { modelInvocable: true, userInvocable: true } },
            { name: 'beta', description: 'the second', invocation: { modelInvocable: true, userInvocable: true } }
          ]
        }
      },
      async get(name) {
        return { name, description: name, content: 'body' }
      }
    },
    services,
    get(name) {
      return services.has(name) ? services.get(name) : ctx[name]
    },
    provide(name, value) {
      services.set(name, value)
      return () => services.delete(name)
    }
  }

  return {
    ctx,
    handlers,
    routes,
    logs,
    agents,
    effects,
    /** Deliver an event to whatever is listening, the way the host does. */
    emit(event, ...payload) {
      for (const handler of handlers.get(event) ?? []) handler(...payload)
    },
    /** Answer one panel poll the way the client does. */
    async panel(agentId) {
      const route = routes.get('/api/ui-evolve')
      if (route === undefined) throw new Error('the panel route was never registered')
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
        { url: `/api/ui-evolve/panel?agent=${encodeURIComponent(agentId)}`, method: 'GET', headers: { host: '127.0.0.1:19387' } },
        res
      )
      return JSON.parse(res.body)
    },
  }
}

/** One session's worth of work: a skill load, an MCP call, a finished turn. */
function fakeSession(id, cwd = 'F:/some/project') {
  return {
    id,
    session: { id, header: { id, cwd, version: 4, createdAt: Date.now(), isSeeded: false } }
  }
}

/**
 * Drive the three facts the panel persists.
 *
 * `turn` numbers the events so two sessions can be driven independently, and
 * the turn carries a `completed` reason because an abandoned turn deliberately
 * does not write `previous` — the panel describes turns that finished.
 */
function work(host, session, { skill, tool, said, edit, turn = 1 }) {
  host.emit('session/event', session.session, {
    type: 'user/message',
    seq: turn * 10,
    time: Date.now(),
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] }
  })
  if (skill !== undefined) {
    host.emit('session/event', session.session, {
      type: 'tool/call',
      seq: turn * 10 + 1,
      time: Date.now(),
      data: { turn, step: 1, callId: `c-skill-${turn}`, name: 'skill', arguments: JSON.stringify({ name: skill }) }
    })
  }
  if (tool !== undefined) {
    host.emit('session/event', session.session, {
      type: 'tool/call',
      seq: turn * 10 + 2,
      time: Date.now(),
      data: { turn, step: 1, callId: `c-mcp-${turn}`, name: tool, arguments: '{}' }
    })
  }
  if (said !== undefined) {
    host.emit('session/event', session.session, {
      type: 'assistant/message',
      seq: turn * 10 + 3,
      time: Date.now(),
      data: { message: { role: 'assistant', content: [{ type: 'text', text: said }] } }
    })
  }
  // A delivered file. The panel's output card reads the session's list of
  // delivered paths, and the only thing that feeds it is the transcript's
  // snapshot of a turn that ended — so a turn that delivers nothing is the case
  // that shows whether the list survives, and a turn that delivers something is
  // the case that shows whether it is fed at all.
  //
  // The host announces a declaration as `deliverables/presented`; the card does
  // not read tool calls any more, so neither does this helper.
  if (edit !== undefined) {
    host.emit('session/event', session.session, {
      type: 'deliverables/presented',
      seq: turn * 10 + 5,
      time: Date.now(),
      data: { turn, callId: `c-present-${turn}`, files: [{ path: edit, description: '' }] }
    })
  }
  host.emit('session/event', session.session, {
    type: 'turn/end',
    seq: turn * 10 + 4,
    time: Date.now(),
    data: { turn, reason: { kind: 'completed' } }
  })
}

/** The panel's own state directory for a given DSH_HOME. */
function stateDir(root) {
  return join(root, 'plugin-data', 'skill-evolve', 'sessions')
}

/**
 * Wait for a write that was scheduled behind the coalescing delay.
 *
 * The delay is what keeps a burst of events from becoming a burst of writes, so
 * a test that read the file immediately would be reading it before the plugin
 * had decided to write it. Polling the file is more honest than assuming a
 * particular timer duration.
 */
async function waitForFile(path, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(path)) return true
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return false
}

console.log('persistence — the panel describes a conversation, not a process')

// ---------------------------------------------------------------------------
// A second host, on the same DSH_HOME, sees the first host's session
// ---------------------------------------------------------------------------

{
  const root = await makeTempRoot('dsse-persist-restart-')
  process.env.DSH_HOME = root

  const first = fakeHost()
  mountPanel(first.ctx, PanelConfig({ panelSummary: false }))
  check('the first host registered its route', first.routes.has('/api/ui-evolve') === true)

  const session = fakeSession('session-restart-me')
  first.agents.set(session.id, session)
  work(first, session, { skill: 'alpha', tool: 'mcp__zeta__lookup', said: 'I looked the thing up and it was fine.' })

  const path = join(stateDir(root), `${session.id}.json`)
  const written = await waitForFile(path)
  check('a finished turn writes the session down', written, `no file at ${path}`)

  // Read it with the store rather than by hand: the file's shape is the store's
  // contract, and a test that hard-codes field names would keep passing after
  // the shape and the reader had both changed.
  const store = new SessionStore({ root: stateDir(root) })
  const stored = await store.read(session.id)
  check('the stored file names the session it describes', stored?.session === session.id, JSON.stringify(stored)?.slice(0, 200))
  check('the stored file carries the finished turn', stored?.previous?.turn === 1, JSON.stringify(stored?.previous)?.slice(0, 200))
  check('the stored file carries the skill the session loaded', stored?.skills?.alpha?.via === 'tool', JSON.stringify(stored?.skills))
  check('the stored file carries the MCP server the session reached', stored?.servers?.zeta !== undefined, JSON.stringify(stored?.servers))
  check('the stored file carries the whole MCP tool name', stored?.tools?.includes('mcp__zeta__lookup') === true, JSON.stringify(stored?.tools))

  // The restart. A second plugin instance on the same home has no memory of the
  // first one's events — exactly what a host restart looks like from here.
  const second = fakeHost()
  mountPanel(second.ctx, PanelConfig({ panelSummary: false }))
  const reloaded = await second.panel(session.id)

  check('a fresh host still answers for the session', reloaded.ok === true, JSON.stringify(reloaded)?.slice(0, 200))
  check('the reloaded panel names the turn that finished', reloaded.data?.turn === 1, JSON.stringify(reloaded.data)?.slice(0, 200))
  check('the reloaded panel counts the calls the session made', reloaded.data?.calls === 2, JSON.stringify(reloaded.data?.calls))
  check(
    'the reloaded panel lists the skill the session loaded',
    reloaded.data?.skills?.skills?.some((row) => row.name === 'alpha') === true,
    JSON.stringify(reloaded.data?.skills?.skills)
  )
  check(
    'the reloaded panel lists the MCP server the session reached',
    (reloaded.data?.mcp ?? []).some((row) => row.server === 'zeta') === true,
    JSON.stringify(reloaded.data?.mcp)
  )

  // The second host answers a second time from memory, not from disk. This is
  // not a style preference: reading the file on every poll would be one read per
  // second per open panel, and the load is what the store's design assumes does
  // not happen twice.
  const again = await second.panel(session.id)
  check('a second poll agrees with the first', again.data?.turn === reloaded.data?.turn, JSON.stringify(again.data?.turn))
}

// ---------------------------------------------------------------------------
// The output card lists the session's work, not the turn's
// ---------------------------------------------------------------------------

{
  // The card used to describe the turn that had just ended: a turn that edited
  // nothing emptied it, and a turn that re-edited one file hid the other
  // nineteen. What feeds it now is the session state's own list of paths, and
  // the only thing that fills that list is the transcript's snapshot at
  // `turn/end` — so this walks a real conversation through the real handler and
  // reads the real route.
  const home = await makeTempRoot('dsse-persist-files-')
  process.env.DSH_HOME = home

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession('session-files', home)
  host.agents.set(session.id, session)

  // Two files written for real, because the route stats them: a path that does
  // not exist is dropped, and the assertions below would then be about the
  // stat call rather than about the list.
  const first = join(home, 'first.md')
  const second = join(home, 'second.md')
  await writeFile(first, 'one\n', 'utf8')
  await writeFile(second, 'two\n', 'utf8')

  work(host, session, { said: 'wrote the first one', edit: first, turn: 1 })
  const afterFirst = await host.panel(session.id)
  check(
    'a turn that wrote a file puts it on the card',
    (afterFirst.data?.files ?? []).some((row) => row.path === first),
    JSON.stringify(afterFirst.data?.files)
  )

  work(host, session, { said: 'wrote the other one', edit: second, turn: 2 })
  const afterSecond = await host.panel(session.id)
  check(
    'the file from the turn before is still there',
    (afterSecond.data?.files ?? []).some((row) => row.path === first),
    JSON.stringify(afterSecond.data?.files)
  )
  check(
    'and so is the one this turn wrote',
    (afterSecond.data?.files ?? []).some((row) => row.path === second),
    JSON.stringify(afterSecond.data?.files)
  )

  // A turn that touched no file. This is the case the old card failed: `previous`
  // describes a turn with an empty `paths`, and a card built from it went blank.
  work(host, session, { said: 'just talked this time', turn: 3 })
  const afterQuiet = await host.panel(session.id)
  check(
    'a turn that touched nothing does not empty the card',
    (afterQuiet.data?.files ?? []).length === 2,
    JSON.stringify(afterQuiet.data?.files)
  )

  // Re-editing an early file moves it to the front rather than adding a second
  // row: the card is a list of files, not of edits.
  await writeFile(first, 'three\n', 'utf8')
  work(host, session, { said: 'changed the first one again', edit: first, turn: 4 })
  const afterReedit = await host.panel(session.id)
  check(
    're-editing a file does not list it twice',
    (afterReedit.data?.files ?? []).filter((row) => row.path === first).length === 1,
    JSON.stringify(afterReedit.data?.files)
  )

  // And the list survives a restart, because it lives on disk rather than in
  // the transcript of a turn that no longer exists. The write is coalesced, so
  // the second host is only a restart once the file is actually there.
  const stored = await waitForFile(join(stateDir(home), `${session.id}.json`))
  check('the session was written down', stored, join(stateDir(home), `${session.id}.json`))
  const restarted = fakeHost()
  mountPanel(restarted.ctx, PanelConfig({ panelSummary: false }))
  const reloaded = await restarted.panel(session.id)
  check(
    'the list survives a restart',
    (reloaded.data?.files ?? []).length === 2,
    JSON.stringify(reloaded.data?.files)
  )
}

{
  // A turn the host abandoned is still a turn that touched files. The handler
  // used to read `previous.paths` *after* `record` had folded the turn, and
  // `endTurn` does not fold an interrupted turn — it clears the paths and leaves
  // `previous` describing the turn before it. That read the wrong turn twice: it
  // re-issued a fresh tick for files nobody had touched (pushing stale work to
  // the top of the list) and dropped every edit the interrupted turn did make.
  const home = await makeTempRoot('dsse-persist-interrupted-')
  process.env.DSH_HOME = home

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession('session-interrupted', home)
  host.agents.set(session.id, session)

  const old = join(home, 'old.md')
  const interrupted = join(home, 'interrupted.md')
  await writeFile(old, 'one\n', 'utf8')
  await writeFile(interrupted, 'two\n', 'utf8')

  work(host, session, { said: 'wrote the old one', edit: old, turn: 1 })

  // A second turn that delivers a different file and is then abandoned. Written
  // out by hand rather than through `work`, which always ends the turn as
  // completed.
  host.emit('session/event', session.session, {
    type: 'user/message',
    seq: 20,
    time: Date.now(),
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] }
  })
  host.emit('session/event', session.session, {
    type: 'deliverables/presented',
    seq: 25,
    time: Date.now(),
    data: { turn: 2, callId: 'c-present-2', files: [{ path: interrupted, description: '' }] }
  })
  host.emit('session/event', session.session, {
    type: 'turn/end',
    seq: 24,
    time: Date.now(),
    data: { turn: 2, reason: { kind: 'interrupted' } }
  })

  const after = await host.panel(session.id)
  const paths = (after.data?.files ?? []).map((row) => row.path)
  check('an interrupted turn does not empty the card', paths.length === 2, JSON.stringify(paths))
  check('the file it did edit is on the card', paths.includes(interrupted), JSON.stringify(paths))
  check('and the file it never touched is still there', paths.includes(old), JSON.stringify(paths))
  // Order is the point: the interrupted turn's edit is the newest thing that
  // happened, so it leads. Reading the wrong turn put `old.js` back on top.
  check('the newest edit leads even though the turn was abandoned', paths[0] === interrupted, JSON.stringify(paths))
}

// ---------------------------------------------------------------------------
// The turn a file was written in is written down with it
// ---------------------------------------------------------------------------
//
// "This turn" on the card cannot come from the transcript after a restart: the
// snapshot of a finished turn is gone by the next one, so the only durable
// source is the number stamped into session state at `turn/end`. If the handler
// stops handing that number over, nothing throws — the card simply files every
// file under "earlier", which looks like a quiet conversation.

{
  const home = await makeTempRoot('dsse-persist-turn-stamp-')
  process.env.DSH_HOME = home

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession('session-turn-stamp', home)
  host.agents.set(session.id, session)

  const early = join(home, 'early.js')
  const late = join(home, 'late.js')
  await writeFile(early, 'one\n', 'utf8')
  await writeFile(late, 'two\n', 'utf8')

  work(host, session, { said: 'wrote the early one', edit: early, turn: 1 })
  work(host, session, { said: 'wrote the late one', edit: late, turn: 2 })

  const path = join(stateDir(home), `${session.id}.json`)
  check('the session was written down before the stamp is read', await waitForFile(path), path)
  const stored = JSON.parse(await readFile(path, 'utf8'))
  check(
    'the turn a file was written in is stored beside its position',
    stored?.paths?.[late]?.turn === 2 && stored?.paths?.[early]?.turn === 1,
    JSON.stringify(stored?.paths)
  )
}

// ---------------------------------------------------------------------------
// An event that arrives before the first poll does not erase the history
// ---------------------------------------------------------------------------

{
  // The host replays a session's events before anything asks for the panel, so
  // on a restart the first thing the accumulators see is a fact — not a poll.
  // That fact creates a record, and a record that answered "already in memory,
  // nothing to read" would leave everything the file knew behind for good: the
  // next write replaces the document with the few seconds this process has seen.
  //
  // The file here is a whole conversation: seven turns, two skills, an MCP tool
  // and a finished turn to summarise. The new process sees one skill. Both have
  // to be on disk afterwards, in that order.
  const home = await makeTempRoot('dsse-persist-race-')
  process.env.DSH_HOME = home
  const root = stateDir(home)
  const seed = new SessionStore({ root })
  await seed.write('session-restarted', {
    version: VERSION,
    session: 'session-restarted',
    state: 1,
    turns: 7,
    previous: { turn: 7, calls: 3, failed: 0, paths: [], commands: [], said: 'the turn before the restart', tools: [] },
    skills: { alpha: { via: 'tool', at: 1 }, beta: { via: 'gesture', at: 2 } },
    tools: ['mcp__github__search'],
    servers: { github: 2 },
    sequence: 2,
  })

  // A fresh host, same state directory: this is the restart.
  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession('session-restarted', 'F:/work')
  const before = (await seed.inspect('session-restarted')).value
  check('the seed file describes a conversation', before?.turns === 7, JSON.stringify(before?.turns))

  // The event lands first — nothing has polled yet.
  work(host, session, { skill: 'gamma', said: 'this is the new turn', turn: 8 })

  // The file is already there, so waiting for it to exist would wait for
  // nothing. What has to arrive is the rewrite, and the write is coalesced
  // behind a delay — poll the content, not the path.
  let after = before
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    after = (await seed.inspect('session-restarted')).value
    if (after?.skills?.gamma !== undefined) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  check('the history the file already had is still there', after?.skills?.alpha?.via === 'tool' && after?.skills?.beta?.via === 'gesture', Object.keys(after?.skills ?? {}).join(','))
  check('and the tool it named is still there', Array.isArray(after?.tools) && after.tools.includes('mcp__github__search') === true, JSON.stringify(after?.tools))
  // The count is the one fact the merge cannot take from events: this process
  // began counting at zero, so a live count of 1 and a stored count of 7 are
  // two halves of the same number. Adding them is the only reading that does
  // not throw away either side, and writing the live one alone made the panel
  // announce turn 1 for a conversation that had reached turn 8.
  check('and the turn count is the whole conversation', after?.turns === 8, JSON.stringify(after?.turns))
  check('and the finished turn is the one that just finished', after?.previous?.said === 'this is the new turn', JSON.stringify(after?.previous?.said))
  check('and the skill this process saw is there too', after?.skills?.gamma !== undefined, Object.keys(after?.skills ?? {}).join(','))

  // The panel reads the same document, so it has to print the same count. This
  // is what the person sees: before the fix it said "turn 1" for a session
  // whose file said seven.
  const panel = await host.panel('session-restarted')
  check('the panel counts the turns before the restart too', panel.data?.turn === 8, JSON.stringify(panel.data?.turn))
  const listed = panel.data?.skills?.skills ?? []
  check('the panel lists the skill the previous process loaded', listed.some((row) => row.name === 'alpha') === true, JSON.stringify(listed.map((row) => row.name)))
}


// ---------------------------------------------------------------------------
// A panel polled before the turn ends still sees the history
// ---------------------------------------------------------------------------

{
  // The window this covers is the ordinary one: the host replays a session's
  // events, the person opens the panel, and nothing has finished yet. `record()`
  // builds a transcript from the first event, so a read answered from memory
  // never happened — the panel showed turn 1 for a conversation that had reached
  // seven, and kept doing it until some later turn ended.
  //
  // `load()` is what knows the disk still needs reading, and it is asked
  // unconditionally now. Nothing here waits for a write: the file is seeded and
  // only the read is under test.
  const root = await makeTempRoot('dsse-persist-early-')
  process.env.DSH_HOME = root
  const seed = new SessionStore({ root: stateDir(root) })
  await seed.write('session-early', {
    version: VERSION,
    session: 'session-early',
    state: 1,
    turns: 7,
    previous: {
      turn: 7,
      calls: 4,
      failed: 0,
      paths: [],
      commands: ['npm test'],
      said: 'the turn before the restart',
      tools: []
    },
    skills: { alpha: { via: 'tool', at: 1 } },
    tools: [],
    servers: {},
    sequence: 1
  })

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession('session-early', 'F:/work')
  host.agents.set(session.id, session)

  // One event, no finished turn, no write — this is the moment someone looks.
  host.emit('session/event', session.session, {
    type: 'user/message',
    seq: 70,
    time: Date.now(),
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'what happened so far?' }] }
  })

  const panel = await host.panel('session-early')
  // Seven from the file, plus the turn this event just opened. A count of one
  // here is the failure this test exists for.
  check('the panel counts the turns the file holds', panel.data?.turn === 8, JSON.stringify(panel.data?.turn))
  const listed = panel.data?.skills?.skills ?? []
  check('and it lists the skill loaded before the restart', listed.some((row) => row.name === 'alpha') === true, JSON.stringify(listed.map((row) => row.name)))
}

// ---------------------------------------------------------------------------
// A turn that ends is a reason to write, on its own
// ---------------------------------------------------------------------------

{
  // The panel exists to describe the turn that finished. A session that only
  // talked — no skill, no MCP tool — leaves nothing else to trigger a write, so
  // if the end of a turn is not itself a reason, that conversation comes back
  // empty after a restart. It is also the common case, not the corner one.
  const root = await makeTempRoot('dsse-persist-talk-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession('session-just-talked')
  host.agents.set(session.id, session)
  work(host, session, { said: 'I read the file and it was fine.' })

  const path = join(stateDir(root), `${session.id}.json`)
  check('a turn that finished on its own is written down', await waitForFile(path), `no file at ${path}`)

  const store = new SessionStore({ root: stateDir(root) })
  const stored = await store.read(session.id)
  check('the file carries the finished turn with nothing else in it', stored?.previous?.turn === 1, JSON.stringify(stored)?.slice(0, 200))

  const second = fakeHost()
  mountPanel(second.ctx, PanelConfig({ panelSummary: false }))
  const reloaded = await second.panel(session.id)
  check('and a restart still finds the turn', reloaded.data?.turn === 1, JSON.stringify(reloaded.data?.turn))
}

// ---------------------------------------------------------------------------
// Disposal is not deletion
// ---------------------------------------------------------------------------

{
  const root = await makeTempRoot('dsse-persist-dispose-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession('session-disposed')
  host.agents.set(session.id, session)
  work(host, session, { skill: 'beta', said: 'Done.' })

  const path = join(stateDir(root), `${session.id}.json`)
  check('the disposal fixture wrote its file', await waitForFile(path), `no file at ${path}`)

  // The host disposes every agent on shutdown. If disposal deleted the file, a
  // restart would find nothing and the panel would be empty — the failure this
  // whole change exists to remove.
  host.emit('agent/disposed', { agent: session })
  await new Promise((resolve) => setTimeout(resolve, 120))

  check('disposal leaves the session file in place', existsSync(path) === true, `the file at ${path} was removed`)
  const afterDispose = await host.panel(session.id)
  check(
    'the panel still describes the disposed session',
    afterDispose.data?.skills?.skills?.some((row) => row.name === 'beta') === true,
    JSON.stringify(afterDispose.data?.skills?.skills)
  )
}

// ---------------------------------------------------------------------------
// Disposal leaves nothing behind in this process
// ---------------------------------------------------------------------------

{
  // `release` can await a read of the disk, and that read ends by handing the
  // stored turn back to the transcript — so a handler that drops the transcript
  // only before the release settles leaves the closed session in memory for the
  // life of the process, and the maps grow with every session the host opens.
  //
  // The arrangement matters. The file has to be on disk *before* this process
  // holds any fact about the session, so that the record has never read: a
  // record that already read never reads again, and its `release` never reaches
  // `restore`. That is the shape a restart has — a file from the last host, then
  // an event from this one — and it is the only shape in which the second half
  // of the disposal handler does anything.
  const root = await makeTempRoot('dsse-persist-memory-')
  process.env.DSH_HOME = root

  const seeded = new SessionStore({ root: stateDir(root) })
  await seeded.write('session-cleared', {
    version: VERSION,
    session: 'session-cleared',
    state: 1,
    turns: 9,
    previous: { turn: 9, calls: 2, failed: 0, paths: [], commands: [], said: 'from the process before this one', tools: [] },
    skills: {}, tools: [], servers: {}, sequence: 0
  })

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession('session-cleared')
  host.agents.set(session.id, session)
  // One fact of our own, so the record exists and has something to write. It has
  // not read the disk yet: only a panel read or a write does that.
  host.emit('session/event', session.session, {
    type: 'tool/call',
    seq: 1,
    time: Date.now(),
    data: { turn: 1, step: 1, callId: 'c-own', name: 'skill', arguments: JSON.stringify({ name: 'gamma' }) }
  })

  host.emit('agent/disposed', { agent: session })
  await new Promise((resolve) => setTimeout(resolve, 200))
  await rm(join(stateDir(root), `${session.id}.json`), { force: true })

  const after = await host.panel(session.id)
  check('disposal leaves no turn in memory', after.data?.turn === 0, JSON.stringify(after.data?.turn))
  check('and no skill either', (after.data?.skills?.skills ?? []).length === 0, JSON.stringify(after.data?.skills?.skills))
  check('and no summary of the turn before this process', (after.data?.summary?.text ?? '') === '', JSON.stringify(after.data?.summary))
}

// ---------------------------------------------------------------------------
// Two conversations in one host do not see each other
// ---------------------------------------------------------------------------

{
  const root = await makeTempRoot('dsse-persist-isolation-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const one = fakeSession('session-one')
  const two = fakeSession('session-two')
  host.agents.set(one.id, one)
  host.agents.set(two.id, two)

  work(host, one, { skill: 'alpha', tool: 'mcp__zeta__lookup', said: 'first.' })
  work(host, two, { skill: 'beta', tool: 'mcp__omega__fetch', said: 'second.' })

  // Both files, then read each panel. The write is per session, so a race
  // between the two sessions must not let one overwrite the other.
  check('session one wrote a file', await waitForFile(join(stateDir(root), `${one.id}.json`)), 'missing')
  check('session two wrote a file', await waitForFile(join(stateDir(root), `${two.id}.json`)), 'missing')

  const panelOne = await host.panel(one.id)
  const panelTwo = await host.panel(two.id)

  check(
    'session one lists only its own skill',
    panelOne.data?.skills?.skills?.length === 1 && panelOne.data.skills.skills[0].name === 'alpha',
    JSON.stringify(panelOne.data?.skills?.skills)
  )
  check(
    'session two lists only its own skill',
    panelTwo.data?.skills?.skills?.length === 1 && panelTwo.data.skills.skills[0].name === 'beta',
    JSON.stringify(panelTwo.data?.skills?.skills)
  )
  check(
    'session one lists only its own MCP server',
    JSON.stringify((panelOne.data?.mcp ?? []).map((row) => row.server)) === '["zeta"]',
    JSON.stringify(panelOne.data?.mcp)
  )
  check(
    'session two lists only its own MCP server',
    JSON.stringify((panelTwo.data?.mcp ?? []).map((row) => row.server)) === '["omega"]',
    JSON.stringify(panelTwo.data?.mcp)
  )
}

// ---------------------------------------------------------------------------
// Archiving a session takes its file with it
// ---------------------------------------------------------------------------

{
  const root = await makeTempRoot('dsse-persist-archive-')
  process.env.DSH_HOME = root

  // The registry the pruner asks. `sessionKnown` answers true for both sessions
  // so the archive list is the only thing that can remove a file — otherwise a
  // passing test would not say which of the two answers did the work.
  const archived = []
  const services = new Map()
  services.set('workspaceRegistry', {
    archivedSessionIds: archived,
    async sessionKnown() {
      return true
    }
  })

  const host = fakeHost(services)
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const kept = fakeSession('session-kept')
  const gone = fakeSession('session-archived')
  host.agents.set(kept.id, kept)
  host.agents.set(gone.id, gone)

  work(host, kept, { skill: 'alpha', said: 'kept.' })
  work(host, gone, { skill: 'beta', said: 'archived.' })

  const keptPath = join(stateDir(root), `${kept.id}.json`)
  const gonePath = join(stateDir(root), `${gone.id}.json`)
  check('the kept session wrote a file', await waitForFile(keptPath), 'missing')
  check('the archived session wrote a file', await waitForFile(gonePath), 'missing')

  // The pruner runs on the plugin's own timer, not on an event, because the host
  // announces neither an archive nor a delete. Waiting for the real interval
  // would make this test a minute long, so the state's sweep is reached through
  // the route's own dependency instead: a panel poll after archiving proves the
  // file's fate and the memory's fate agree.
  archived.push(gone.id)
  const store = new SessionStore({ root: stateDir(root) })
  const removed = await store.prune({
    known: (id) => services.get('workspaceRegistry').sessionKnown(id),
    archived: () => archived
  })
  check('the sweep removed exactly the archived session', removed === 1, String(removed))
  check('the archived session file is gone', existsSync(gonePath) === false, `the file at ${gonePath} survived`)
  check('the kept session file is still there', existsSync(keptPath) === true, `the file at ${keptPath} was removed`)

  // The kept session's panel still works after a sweep that touched the same
  // directory — the sweep must not have taken the surviving file with it.
  const panelKept = await host.panel(kept.id)
  check(
    'a sweep leaves the surviving session readable',
    panelKept.data?.skills?.skills?.some((row) => row.name === 'alpha') === true,
    JSON.stringify(panelKept.data?.skills?.skills)
  )
}

// ---------------------------------------------------------------------------
// A session the host does not know is removed; a host that cannot answer is not
// ---------------------------------------------------------------------------

{
  const root = await makeTempRoot('dsse-persist-unknown-')
  process.env.DSH_HOME = root
  const store = new SessionStore({ root: stateDir(root) })
  await mkdir(stateDir(root), { recursive: true })

  // Two sessions on disk that no live agent owns.
  await store.write('session-deleted', { state: 1, skills: {}, tools: [], servers: {}, sequence: 1 })
  await store.write('session-fine', { state: 1, skills: {}, tools: [], servers: {}, sequence: 1 })

  const removed = await store.prune({ known: async (id) => id === 'session-fine' })
  check('a session the host says is gone loses its file', removed === 1, String(removed))
  check('that file is really gone', existsSync(join(stateDir(root), 'session-deleted.json')) === false, 'still there')
  check('the session the host still knows keeps its file', existsSync(join(stateDir(root), 'session-fine.json')) === true, 'was removed')

  // A host that throws is not a host that said no. Deleting on a storage fault
  // would turn a transient error into permanent data loss.
  const before = (await readdir(stateDir(root))).filter((name) => name.endsWith('.json')).sort()
  const afterFault = await store.prune({
    known: async () => {
      throw new Error('storage unavailable')
    }
  })
  const after = (await readdir(stateDir(root))).filter((name) => name.endsWith('.json')).sort()
  check('a host fault removes nothing', afterFault === 0, String(afterFault))
  check('and every file is still in place', JSON.stringify(before) === JSON.stringify(after), `${JSON.stringify(before)} vs ${JSON.stringify(after)}`)
}

// ---------------------------------------------------------------------------
// A stored file that cannot be believed is not believed
// ---------------------------------------------------------------------------

{
  const root = await makeTempRoot('dsse-persist-corrupt-')
  process.env.DSH_HOME = root
  const dir = stateDir(root)
  await mkdir(dir, { recursive: true })

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))

  // A file that names a different session is the case this guards: a rename or a
  // copy would otherwise make one conversation's panel answer for another.
  await writeFile(join(dir, 'session-wrong.json'), `${JSON.stringify({ state: 1, session: 'somebody-else', previous: { turn: 9 } })}\n`, 'utf8')
  const wrong = await host.panel('session-wrong')
  check('a file naming another session is not used', wrong.data?.turn === 0, JSON.stringify(wrong.data?.turn))

  // Truncated JSON is what a crash during an older non-atomic write looked like.
  await writeFile(join(dir, 'session-broken.json'), '{"state":1,"skills":', 'utf8')
  const broken = await host.panel('session-broken')
  check('an unreadable file does not break the panel', broken.ok === true, JSON.stringify(broken).slice(0, 200))
  check('and it answers as an empty session', broken.data?.turn === 0, JSON.stringify(broken.data?.turn))

  // The write path itself must not be able to produce that: what lands is one
  // line of JSON, so a partially written file cannot be mistaken for a document.
  const store = new SessionStore({ root: dir })
  await store.write('session-clean', { state: 1, sequence: 1 })
  const raw = await readFile(join(dir, 'session-clean.json'), 'utf8')
  check('a written file is one line of JSON', raw.trimEnd().includes('\n') === false, JSON.stringify(raw).slice(0, 200))
  check('and it parses', JSON.parse(raw).session === 'session-clean', raw.slice(0, 200))
}

// ---------------------------------------------------------------------------
// A registry that is not ready yet must not take the sweep with it
// ---------------------------------------------------------------------------

{
  const root = await makeTempRoot('dsse-persist-unready-')
  process.env.DSH_HOME = root
  const dir = stateDir(root)
  await mkdir(dir, { recursive: true })

  const store = new SessionStore({ root: dir })
  await store.write('session-kept', { state: 1, skills: {}, tools: [], servers: {}, sequence: 1 })
  await store.write('session-deleted', { state: 1, skills: {}, tools: [], servers: {}, sequence: 1 })

  // A cordis service is provided before its `init` resolves, so a plugin that
  // starts early can hold a registry that exists but cannot answer yet. This is
  // that registry: every read of the archive list throws.
  const services = new Map()
  services.set('workspaceRegistry', {
    get archivedSessionIds() {
      throw new Error('workspace registry is not started yet')
    },
    async sessionKnown(id) {
      return id !== 'session-deleted'
    }
  })

  // The sweep is a one-minute timer. Waiting for it would make this test a
  // minute long, so the interval is captured instead: what is under test is what
  // the tick does, not how often it fires.
  const ticks = []
  const realSetInterval = globalThis.setInterval
  const realSetTimeout = globalThis.setTimeout
  globalThis.setInterval = (callback, ms) => {
    ticks.push({ callback, ms })
    // The plugin unrefs its timer and clears it on dispose; this stand-in does
    // neither, so it must not keep the event loop alive on its own.
    const timer = { id: undefined }
    return timer
  }
  const rejections = []
  const onRejection = (error) => rejections.push(error)
  process.on('unhandledRejection', onRejection)
  try {
    const host = fakeHost(services)
    mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
    check('the panel registered a sweep', ticks.length === 1, String(ticks.length))
    check('and it waits a minute between sweeps', ticks[0]?.ms === 60 * 1000, String(ticks[0]?.ms))

    // A synchronous throw here is an uncaught exception in the host's main
    // process: `setInterval` callbacks have no caller to catch it.
    let threw = undefined
    try {
      ticks[0].callback()
    } catch (error) {
      threw = error
    }
    check('a registry that cannot answer does not throw out of the tick', threw === undefined, String(threw))

    // Let the sweep it started finish. The store's work here is one directory
    // listing and two unlinks, so this is a generous margin rather than a race
    // with a real deadline.
    await new Promise((resolve) => realSetTimeout(resolve, 200))
    check('and the sweep still removed the session the host says is gone', existsSync(join(dir, 'session-deleted.json')) === false, 'still there')
    check('while the one it still knows keeps its file', existsSync(join(dir, 'session-kept.json')) === true, 'was removed')
    check('and no rejection escaped the tick', rejections.length === 0, rejections.map(String).join('|'))
  } finally {
    globalThis.setInterval = realSetInterval
    process.off('unhandledRejection', onRejection)
  }
}

// ---------------------------------------------------------------------------
// A conversation the host brings back keeps what its first turn does
// ---------------------------------------------------------------------------
//
// The sweep marks a session it removed, and that mark lasts for the life of the
// process. The host may still open the conversation again, and when it does,
// `turn/start` is the only signal that says so: skills and MCP calls arrive in
// the middle of the turn, long before `turn/end`, and they look exactly like the
// late callbacks the mark exists to refuse.
//
// Two things about the shape of this test are load-bearing.
//
// It drives the plugin's *own* sweep, by firing the captured minute timer. A
// second `SessionStore` pruned out of band would delete the same file and leave
// the plugin's memory untouched — the mark would never be set, the gate would
// never engage, and the test would pass no matter what the plugin did.
//
// And the timer is captured before `apply`, on the same host that later receives
// the events. A second host would mean a second `SessionState`, with the mark in
// one instance and the resumed writes in another.
{
  const root = await makeTempRoot('dsse-persist-resume-')
  process.env.DSH_HOME = root

  const archived = []
  const services = new Map()
  services.set('workspaceRegistry', {
    archivedSessionIds: archived,
    async sessionKnown() {
      return true
    }
  })

  // The sweep is a one-minute timer, so it is captured rather than waited for.
  // This has to happen before `apply`, because that is where it is registered.
  const realSetInterval = globalThis.setInterval
  const ticks = []
  globalThis.setInterval = (callback, ms) => {
    ticks.push({ callback, ms })
    return { id: undefined }
  }
  let host
  try {
    host = fakeHost(services)
    mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  } finally {
    globalThis.setInterval = realSetInterval
  }

  const session = fakeSession('session-resumed')
  host.agents.set(session.id, session)

  // A first, ordinary life, so there is a file to take away.
  work(host, session, { skill: 'before-archive', said: 'first turn.', turn: 1 })
  const path = join(stateDir(root), `${session.id}.json`)
  check('the first turn wrote a file', await waitForFile(path), 'missing')

  // Archive it and fire the sweep the plugin registered.
  archived.push(session.id)
  const sweep = ticks.find((tick) => tick.ms === 60 * 1000)
  check('the plugin registered a one-minute sweep', sweep !== undefined, String(ticks.length))
  sweep.callback()
  // The tick starts its prune without awaiting it, so the unlink is waited for
  // rather than assumed. Polling the file is more honest than picking a delay.
  const deadline = Date.now() + 4000
  while (Date.now() < deadline && existsSync(path)) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  check('and the sweep removed the archived conversation', existsSync(path) === false, `the file at ${path} survived`)

  // The host brings it back. Nothing in this turn is unusual: it starts, loads a
  // skill, calls an MCP server, speaks, and ends.
  host.emit('session/event', session.session, {
    type: 'turn/start',
    seq: 100,
    time: Date.now(),
    data: { turn: 2 }
  })
  host.emit('session/event', session.session, {
    type: 'tool/call',
    seq: 101,
    time: Date.now(),
    data: { turn: 2, step: 1, callId: 'c-resume-skill', name: 'skill', arguments: JSON.stringify({ name: 'after-resume' }) }
  })
  host.emit('session/event', session.session, {
    type: 'tool/call',
    seq: 102,
    time: Date.now(),
    data: { turn: 2, step: 1, callId: 'c-resume-mcp', name: 'mcp__fs__read', arguments: '{}' }
  })
  host.emit('session/event', session.session, {
    type: 'assistant/message',
    seq: 103,
    time: Date.now(),
    data: { message: { role: 'assistant', content: [{ type: 'text', text: 'second life.' }] } }
  })
  host.emit('session/event', session.session, {
    type: 'turn/end',
    seq: 104,
    time: Date.now(),
    data: { turn: 2, reason: { kind: 'completed' } }
  })
  check('the resumed turn wrote a file again', await waitForFile(path), 'missing')

  const written = await new SessionStore({ root: stateDir(root) }).read(session.id)
  check(
    'the skill the resumed turn loaded is in the file',
    written?.skills?.['after-resume'] !== undefined,
    JSON.stringify(written?.skills)
  )
  check(
    'the MCP server the resumed turn called is in the file',
    Array.isArray(written?.tools) && written.tools.includes('mcp__fs__read'),
    JSON.stringify(written?.tools)
  )
}

// ---------------------------------------------------------------------------
// A conversation attached mid-turn keeps what that turn does
// ---------------------------------------------------------------------------
//
// The previous test resumes a session the ordinary way: `turn/start` arrives,
// and that is what lifts the sweep's verdict. This one covers the shape that is
// left over, and it is not hypothetical — a host can attach to a session while a
// turn is already running, and then the first thing this process ever hears
// about the conversation is a tool call. No `turn/start` will ever arrive for
// that turn, so a lift that lived only there would leave every skill and every
// MCP call in it dropped at the gate, and `turn/end` would write a file that
// describes none of them.
//
// What separates these facts from the late callbacks the verdict exists to
// refuse is where they came from, not when they arrived. A tool call is the host
// dispatching something now. The git callback, the directory scan and the
// summary call are continuations this process scheduled earlier, and they are
// the reason a verdict is permanent in the first place.
//
// There are two cases rather than one, and that is the whole point. A single
// turn that loads a skill and then calls an MCP server tests only the first
// path: the skill's lift is still standing when the MCP call arrives, so the
// MCP call rides on it, and deleting the MCP path's own lift changes nothing
// observable. The mutation survived when this was written as one case. Each path
// therefore gets a turn in which it is the *only* live event.
async function attachMidTurn(tag) {
  const root = await makeTempRoot(`dsse-persist-${tag}-`)
  process.env.DSH_HOME = root
  const archived = []
  const services = new Map()
  services.set('workspaceRegistry', {
    archivedSessionIds: archived,
    async sessionKnown() {
      return true
    }
  })
  const realSetInterval = globalThis.setInterval
  const ticks = []
  globalThis.setInterval = (callback, ms) => {
    ticks.push({ callback, ms })
    return { id: undefined }
  }
  let host
  try {
    host = fakeHost(services)
    mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  } finally {
    globalThis.setInterval = realSetInterval
  }

  const session = fakeSession(`session-${tag}`)
  host.agents.set(session.id, session)
  work(host, session, { skill: 'before-archive', said: 'first turn.', turn: 1 })
  const path = join(stateDir(root), `${session.id}.json`)
  const seeded = await waitForFile(path)

  archived.push(session.id)
  const sweep = ticks.find((tick) => tick.ms === 60 * 1000)
  if (sweep !== undefined) sweep.callback()
  const deadline = Date.now() + 4000
  while (Date.now() < deadline && existsSync(path)) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return { host, session, path, root, seeded, removed: existsSync(path) === false, swept: sweep !== undefined }
}

{
  const run = await attachMidTurn('skill-first')
  check('a file existed before the sweep', run.seeded === true, 'missing')
  check('the plugin registered a one-minute sweep', run.swept === true, 'none')
  check('and the sweep removed the archived conversation', run.removed === true, `the file at ${run.path} survived`)

  // No `turn/start`. The turn this process is attached to was already running,
  // and the first thing it hears is a skill load.
  run.host.emit('session/event', run.session.session, {
    type: 'tool/call',
    seq: 200,
    time: Date.now(),
    data: { turn: 2, step: 1, callId: 'c-mid-skill', name: 'skill', arguments: JSON.stringify({ name: 'attached-mid-turn' }) }
  })
  run.host.emit('session/event', run.session.session, {
    type: 'turn/end',
    seq: 201,
    time: Date.now(),
    data: { turn: 2, reason: { kind: 'completed' } }
  })
  check('the mid-turn attachment wrote a file', await waitForFile(run.path), 'missing')
  const written = await new SessionStore({ root: stateDir(run.root) }).read(run.session.id)
  check(
    'the skill the attached turn loaded is in the file',
    written?.skills?.['attached-mid-turn'] !== undefined,
    JSON.stringify(written?.skills)
  )
}

{
  const run = await attachMidTurn('mcp-first')
  check('a file existed before the sweep', run.seeded === true, 'missing')
  check('the plugin registered a one-minute sweep', run.swept === true, 'none')
  check('and the sweep removed the archived conversation', run.removed === true, `the file at ${run.path} survived`)

  // The same attachment, with an MCP call as the only live event.
  run.host.emit('session/event', run.session.session, {
    type: 'tool/call',
    seq: 300,
    time: Date.now(),
    data: { turn: 2, step: 1, callId: 'c-mid-mcp', name: 'mcp__fs__read', arguments: '{}' }
  })
  run.host.emit('session/event', run.session.session, {
    type: 'turn/end',
    seq: 301,
    time: Date.now(),
    data: { turn: 2, reason: { kind: 'completed' } }
  })
  check('the mid-turn attachment wrote a file', await waitForFile(run.path), 'missing')
  const written = await new SessionStore({ root: stateDir(run.root) }).read(run.session.id)
  check(
    'the MCP server the attached turn called is in the file',
    Array.isArray(written?.tools) && written.tools.includes('mcp__fs__read'),
    JSON.stringify(written?.tools)
  )
}

// ---------------------------------------------------------------------------
// A sweep that never answers must not be able to stop the turn being written
// ---------------------------------------------------------------------------
//
// `rememberTurn` looked redundant once the sweep started calling `schedule()`
// too: both write the same document, so disabling one of them changed nothing
// observable. It is not redundant. The sweep's write lives in a `.then`, and a
// `.then` on a promise that never settles never runs. The synchronous call is
// the only write the turn is guaranteed to get.
//
// The turn below is deliberately the emptiest one that still counts: it spoke
// and finished, and it loaded no skill, called no tool and edited no file. Those
// three would each schedule a write of their own and hide the one under test.
// What is left is exactly the shape `keepsDocument` calls content on the
// strength of `previous` alone — a conversation whose whole value is the
// sentence it just finished.
{
  const root = await makeTempRoot('dsse-persist-hanging-sweep-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  let hang = undefined
  const changes = () =>
    new Promise((resolve) => {
      hang = resolve
    })
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }), { changes })

  const session = fakeSession('session-hanging-sweep')
  host.agents.set(session.id, session)
  // The bracket only closes on a baseline, and a baseline only exists if the turn
  // was seen to start. Without this the sweep answers "nothing" immediately and
  // the write below would be scheduled by the sweep's own handler — the opposite
  // of what this block is for.
  host.emit('session/event', session.session, {
    type: 'turn/start',
    seq: 1,
    time: Date.now(),
    data: { turn: 1 }
  })
  work(host, session, { said: 'I looked the thing up and it was fine.' })

  const path = join(stateDir(root), `${session.id}.json`)
  check('a turn whose sweep hangs is still written down', await waitForFile(path), `no file at ${path}`)

  const store = new SessionStore({ root: stateDir(root) })
  const stored = await store.read(session.id)
  check('and it names the turn that finished', stored?.previous?.turn === 1, JSON.stringify(stored?.previous)?.slice(0, 200))
  check(
    'and it keeps what the turn said',
    JSON.stringify(stored?.previous?.said ?? '').includes('looked the thing up') === true,
    JSON.stringify(stored?.previous)?.slice(0, 300)
  )
  // Nothing else in this turn could have scheduled the write, so its presence is
  // the whole claim: the synchronous call is what wrote it.
  check('and nothing else in this turn asked for a write', (stored?.skills === undefined || Object.keys(stored.skills).length === 0) === true, JSON.stringify(stored?.skills))
  // The sweep is still out there. Releasing it here keeps the promise from being
  // garbage collected mid-test and lets the handler run against a store the test
  // is about to drop — which is the honest shape of "the panel already answered".
  if (hang !== undefined) hang({ paths: [], coverage: 'complete' })
}

// ---------------------------------------------------------------------------
// The settled speed, and what a restart does with it
// ---------------------------------------------------------------------------
//
// The live reading is a fact about the last two seconds and is never written
// down. The settled reading of the step that finished is: it is the number the
// badge shows for as long as nothing new is arriving, and after a restart nothing
// in the process can answer it. These blocks are about that one field.

/** One finished step, timed by the host, as the panel's speed handler sees it. */
function settledStep(host, session, { tokens, ms, model = 'model-a', provider = 'provider-a', turn = 1, step = 1 }) {
  const start = Date.now() - ms
  host.emit('agent/assistant-stream', {
    agent: { session: { id: session.id } },
    frame: { type: 'start', attemptId: `attempt-${turn}-${step}`, revision: 0, turn, step }
  })
  host.emit('agent/assistant-stream', {
    agent: { session: { id: session.id } },
    frame: { type: 'chunk', attemptId: `attempt-${turn}-${step}`, revision: 0, index: 0, time: start, chunk: { type: 'text-delta', text: 'x'.repeat(40) } }
  })
  host.emit('session/event', session.session, {
    type: 'assistant/message',
    seq: turn * 100 + step,
    time: start + ms,
    data: {
      turn,
      step,
      message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], source: { provider, model } },
      usage: { inputTokens: 5, outputTokens: tokens },
      stream: [{ time: start }]
    }
  })
}

{
  const root = await makeTempRoot('dsse-persist-speed-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession('session-speed-written')
  host.agents.set(session.id, session)
  work(host, session, { said: 'a turn that finished' })
  settledStep(host, session, { tokens: 240, ms: 2000 })

  const path = join(stateDir(root), `${session.id}.json`)
  check('a settled step is written down with the session', await waitForFile(path), `no file at ${path}`)
  const stored = await new SessionStore({ root: stateDir(root) }).read(session.id)
  check('and the file carries the reading', stored?.lastSpeed?.tokens === 240, JSON.stringify(stored?.lastSpeed))
  check('with the span the host measured', stored?.lastSpeed?.ms === 2000, JSON.stringify(stored?.lastSpeed))
  check('and the moment it was taken', typeof stored?.lastSpeed?.at === 'number' && stored.lastSpeed.at > 0, JSON.stringify(stored?.lastSpeed))
  check('and it keeps the state version it had', stored?.state === 4, String(stored?.state))

  // A second host on the same home is what a restart looks like from here: no
  // memory of the first one's events, and only the file to answer with.
  const second = fakeHost()
  mountPanel(second.ctx, PanelConfig({ panelSummary: false }))
  const reloaded = second.agents
  reloaded.set(session.id, session)
  const readSpeed = async () => {
    const route = second.routes.get('/api/ui-evolve')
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
      { url: `/api/ui-evolve/speed?agent=${encodeURIComponent(session.id)}`, method: 'GET', headers: { host: '127.0.0.1:19387' } },
      res
    )
    return JSON.parse(res.body)
  }
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const probe = await readSpeed()
    if (probe.data?.last !== null) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const restored = await readSpeed()
  check('a restarted host answers with the step the file remembers', restored.data?.last?.tokens === 240, JSON.stringify(restored.data?.last))
  check('at the rate those two numbers describe', restored.data?.last?.tps === 120, JSON.stringify(restored.data?.last))
  check('and it is not a live reading', restored.data?.active === false, JSON.stringify(restored.data))
}

{
  // An unusable sample is dropped rather than coerced. A torn number would put a
  // speed nobody measured beside a conversation the reader is looking at.
  const root = await makeTempRoot('dsse-persist-speed-invalid-')
  process.env.DSH_HOME = root
  const dir = stateDir(root)
  await mkdir(dir, { recursive: true })

  const cases = [
    ['a sample that is not an object', 'nonsense'],
    ['a sample with no tokens', { ms: 1000, at: 1 }],
    ['a sample with no duration', { tokens: 100, at: 1 }],
    ['a sample with a zero duration', { tokens: 100, ms: 0, at: 1 }],
    ['a sample with a negative count', { tokens: -5, ms: 1000, at: 1 }],
    ['a sample with a NaN count', { tokens: Number.NaN, ms: 1000, at: 1 }],
    ['a sample with an unusable timestamp', { tokens: 100, ms: 1000, at: 'yesterday' }]
  ]
  let index = 0
  for (const [label, lastSpeed] of cases) {
    index += 1
    const id = `session-speed-bad-${index}`
    await writeFile(join(dir, `${id}.json`), JSON.stringify({ version: VERSION, session: id, state: 4, lastSpeed }), 'utf8')
    const host = fakeHost()
    mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
    const session = fakeSession(id)
    host.agents.set(session.id, session)
    const route = host.routes.get('/api/ui-evolve')
    const read = async () => {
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
      await route.handler({ url: `/api/ui-evolve/speed?agent=${id}`, method: 'GET', headers: { host: '127.0.0.1:19387' } }, res)
      return JSON.parse(res.body)
    }
    await read()
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const answer = await read()
    check(`${label} is refused`, answer.data?.last === null, JSON.stringify(answer.data?.last))
  }

  // The positive control for the loop above. Without it those seven assertions
  // cannot fail: the meter validates the sample a second time on its own way in,
  // so a reader that stopped validating would still answer null and the loop
  // would stay green. This proves the harness can see a restore at all.
  {
    const id = 'session-speed-good'
    await writeFile(
      join(dir, `${id}.json`),
      JSON.stringify({ version: VERSION, session: id, state: 4, lastSpeed: { tokens: 120, ms: 2000, at: 1 } }),
      'utf8'
    )
    const host = fakeHost()
    mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
    const session = fakeSession(id)
    host.agents.set(session.id, session)
    const route = host.routes.get('/api/ui-evolve')
    const read = async () => {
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
      await route.handler({ url: `/api/ui-evolve/speed?agent=${id}`, method: 'GET', headers: { host: '127.0.0.1:19387' } }, res)
      return JSON.parse(res.body)
    }
    await read()
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const probe = await read()
      if (probe.data?.last !== null) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const answer = await read()
    check('and a usable sample in the same shape does come back', answer.data?.last?.tokens === 120, JSON.stringify(answer.data?.last))
  }

  // A file written before this field existed reads as "no step has settled",
  // which is what an untouched file says too.
  await writeFile(
    join(dir, 'session-speed-old.json'),
    JSON.stringify({ version: VERSION, session: 'session-speed-old', state: 3, skills: {}, tools: [], servers: {}, paths: {}, sequence: 0 }),
    'utf8'
  )
  const readOld = async (id) => {
    const host = fakeHost()
    mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
    const session = fakeSession(id)
    host.agents.set(session.id, session)
    const route = host.routes.get('/api/ui-evolve')
    const read = async () => {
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
      await route.handler({ url: `/api/ui-evolve/speed?agent=${id}`, method: 'GET', headers: { host: '127.0.0.1:19387' } }, res)
      return JSON.parse(res.body)
    }
    // The route answers synchronously and the file has not been read yet, so the
    // first answer says nothing. Waiting for the load to land is what makes the
    // assertion about the *file* rather than about the timing.
    await read()
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const probe = await read()
      if (probe.data?.last !== null) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    return read()
  }
  const oldAnswer = await readOld('session-speed-old')
  check('a file written before this field reads as no reading at all', oldAnswer.data?.last === null, JSON.stringify(oldAnswer.data?.last))

  // The control for the line above: the same v3 shape *with* the field does come
  // back, so a null there is a statement about the missing field rather than
  // about a read that never happened.
  await writeFile(
    join(dir, 'session-speed-old-with.json'),
    JSON.stringify({
      version: VERSION,
      session: 'session-speed-old-with',
      state: 3,
      skills: {},
      tools: [],
      servers: {},
      paths: {},
      sequence: 0,
      lastSpeed: { tokens: 90, ms: 1000, at: 2 }
    }),
    'utf8'
  )
  const withAnswer = await readOld('session-speed-old-with')
  check('and an old file that does carry it still restores', withAnswer.data?.last?.tokens === 90, JSON.stringify(withAnswer.data?.last))
}

{
  // Two copies of one conversation: the file's and this process's. Neither is
  // newer by where it lives, so the one that describes the later step wins —
  // compared by the moment it was taken, not by which side holds it.
  const root = await makeTempRoot('dsse-persist-speed-merge-')
  process.env.DSH_HOME = root
  const dir = stateDir(root)
  await mkdir(dir, { recursive: true })
  const id = 'session-speed-merge'

  await writeFile(
    join(dir, `${id}.json`),
    JSON.stringify({
      version: VERSION,
      session: id,
      state: 4,
      skills: {},
      tools: [],
      servers: {},
      paths: {},
      sequence: 0,
      lastSpeed: { tokens: 900, ms: 1000, at: 1_000 }
    }),
    'utf8'
  )

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession(id)
  host.agents.set(session.id, session)
  // An event arrives before anything has read the file: the ordinary
  // "events first, poll later" order, and the one the merge exists for.
  settledStep(host, session, { tokens: 100, ms: 1000 })

  const path = join(dir, `${id}.json`)
  const store = new SessionStore({ root: dir })
  // The write is behind the one-second coalescing delay, and the seeded file is
  // already there — so waiting for the file to exist proves nothing. Wait for
  // the *content* to change.
  let stored = await store.read(id)
  for (let attempt = 0; attempt < 100 && stored?.lastSpeed?.tokens !== 100; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    stored = await store.read(id)
  }
  check('a step settled before the first read wins over the file', stored?.lastSpeed?.tokens === 100, JSON.stringify(stored?.lastSpeed))
  check('and the file keeps the moment that step settled', (stored?.lastSpeed?.at ?? 0) > 1_000, JSON.stringify(stored?.lastSpeed))
}

{
  // The other direction: the file's reading is newer than anything this process
  // has settled, and the merge must not overwrite it with an older one.
  const root = await makeTempRoot('dsse-persist-speed-merge-old-')
  process.env.DSH_HOME = root
  const dir = stateDir(root)
  await mkdir(dir, { recursive: true })
  const id = 'session-speed-merge-old'

  await writeFile(
    join(dir, `${id}.json`),
    JSON.stringify({
      version: VERSION,
      session: id,
      state: 4,
      skills: {},
      tools: [],
      servers: {},
      paths: {},
      sequence: 0,
      lastSpeed: { tokens: 900, ms: 1000, at: Date.now() + 60_000 }
    }),
    'utf8'
  )

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession(id)
  host.agents.set(session.id, session)
  // The panel is read first, so the file is in memory before any event arrives.
  await host.panel(id)
  settledStep(host, session, { tokens: 100, ms: 1000 })

  const path = join(dir, `${id}.json`)
  const store = new SessionStore({ root: dir })
  // The seeded file has no `updated` stamp; the panel's own write adds one. A
  // refused sample schedules no write at all, so the honest check is to wait
  // past the test coalescing delay (8x TEST_PERSIST_DELAY_MS = 200ms) and find
  // the file untouched — waiting for a change that should never come would pass
  // for the wrong reason.
  let stored = await store.read(id)
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    stored = await store.read(id)
  }
  check("a newer reading on disk is not replaced by an older one in memory", stored?.lastSpeed?.tokens === 900, JSON.stringify(stored?.lastSpeed))
  check('and no write was scheduled to carry the older one', stored?.updated === undefined, JSON.stringify(stored)?.slice(0, 160))
}

{
  // A conversation whose only output is a measured step. Nothing was said, no
  // skill was loaded, no file was delivered — and the file still has to exist,
  // because the reading in it is the only answer the badge has after a restart.
  // The three readers of "is this worth a file" have to agree about it, or a
  // sweep deletes the document the panel needs.
  const root = await makeTempRoot('dsse-persist-speed-only-')
  process.env.DSH_HOME = root

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession('session-speed-only')
  host.agents.set(session.id, session)
  settledStep(host, session, { tokens: 90, ms: 1000 })

  const path = join(stateDir(root), `${session.id}.json`)
  check('a session whose only fact is a settled speed is still written down', await waitForFile(path), `no file at ${path}`)
  const stored = await new SessionStore({ root: stateDir(root) }).read(session.id)
  check('and the file carries the reading', stored?.lastSpeed?.tokens === 90, JSON.stringify(stored?.lastSpeed))
}

{
  // The field's own contract, asked directly. The route-level cases above cannot
  // see it: the meter refuses a sample with no duration on its own way in, so a
  // reader that stopped validating here would still show a dash and every
  // end-to-end assertion would stay green.
  check('a usable sample is normalised', JSON.stringify(normalizeSpeedSample({ tokens: 120.4, ms: 2000.6, at: 5 })) === JSON.stringify({ tokens: 120, ms: 2001, at: 5 }), JSON.stringify(normalizeSpeedSample({ tokens: 120.4, ms: 2000.6, at: 5 })))
  check('a sample with no duration is refused', normalizeSpeedSample({ tokens: 100, ms: 0, at: 1 }) === null, 'accepted')
  check('a sample with a negative duration is refused', normalizeSpeedSample({ tokens: 100, ms: -1000, at: 1 }) === null, 'accepted')
  check('a sample with a NaN duration is refused', normalizeSpeedSample({ tokens: 100, ms: Number.NaN, at: 1 }) === null, 'accepted')
  check('a sample with no token count is refused', normalizeSpeedSample({ tokens: 0, ms: 1000, at: 1 }) === null, 'accepted')
  check('a sample with a negative token count is refused', normalizeSpeedSample({ tokens: -5, ms: 1000, at: 1 }) === null, 'accepted')
  check('a sample with a NaN token count is refused', normalizeSpeedSample({ tokens: Number.NaN, ms: 1000, at: 1 }) === null, 'accepted')
  check('a sample with an unusable timestamp is refused', normalizeSpeedSample({ tokens: 100, ms: 1000, at: 'yesterday' }) === null, 'accepted')
  check('a sample with a negative timestamp is refused', normalizeSpeedSample({ tokens: 100, ms: 1000, at: -5 }) === null, 'accepted')
  check('a sample that is not an object is refused', normalizeSpeedSample('nonsense') === null && normalizeSpeedSample(null) === null && normalizeSpeedSample([1, 2]) === null, 'accepted')
}

{
  // The merge in the other direction: the file's reading is newer than the one
  // this process settled, and the read that follows the first write must not
  // overwrite it. `rememberSpeed` refuses on the write side; this is the read
  // side, where memory and disk meet for the first time.
  const root = await makeTempRoot('dsse-persist-speed-merge-disk-')
  process.env.DSH_HOME = root
  const dir = stateDir(root)
  await mkdir(dir, { recursive: true })
  const id = 'session-speed-merge-disk'

  await writeFile(
    join(dir, `${id}.json`),
    JSON.stringify({
      version: VERSION,
      session: id,
      state: 4,
      skills: {},
      tools: [],
      servers: {},
      paths: {},
      sequence: 0,
      lastSpeed: { tokens: 900, ms: 1000, at: Date.now() + 60_000 }
    }),
    'utf8'
  )

  const host = fakeHost()
  mountPanel(host.ctx, PanelConfig({ panelSummary: false }))
  const session = fakeSession(id)
  host.agents.set(session.id, session)
  // No panel read first: the event arrives, the write is scheduled, and the load
  // that precedes the write is where memory and disk meet.
  settledStep(host, session, { tokens: 100, ms: 1000 })

  const store = new SessionStore({ root: dir })
  let stored = await store.read(id)
  for (let attempt = 0; attempt < 100 && stored?.updated === undefined; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    stored = await store.read(id)
  }
  check("a newer reading on disk wins the merge", stored?.lastSpeed?.tokens === 900, JSON.stringify(stored?.lastSpeed))
}

check('the default write coalescing delay stays 1000ms', WRITE_DELAY_MS === 1000, String(WRITE_DELAY_MS))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.log(`  FAIL ${failure}`)
  process.exit(1)
}
