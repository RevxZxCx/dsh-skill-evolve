/**
 * The in-memory activity tracker.
 *
 * These blocks pin the rules a card depends on and a stream cannot: running
 * items are never evicted, stopped items are kept six-deep with no TTL,
 * a `bash` command that lives 400ms was foreground noise, subagent text is a
 * capped tail rather than an unbounded string, and a long poll wakes on the
 * event that changed the list.
 */
import {
  ActivityTracker,
  FOREGROUND_DEBOUNCE_MS,
  MAX_SETTLED_FIFO,
  MAX_WAIT_MS,
  SETTLED_TTL_MS,
  SUBAGENT_TEXT_CAP_BYTES,
  createActivityTracker,
  tailBytes,
} from '../packages/ui-evolve/lib/activity.js'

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

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function fakeJobs() {
  const listeners = new Set()
  const outputs = new Map()
  return {
    events: {
      subscribe(filter, listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    },
    emit(event) {
      for (const listener of [...listeners]) listener(event)
    },
    append(id, text) {
      outputs.set(id, `${outputs.get(id) ?? ''}${text}`)
    },
    readAt(id, from) {
      const whole = outputs.get(id) ?? ''
      const text = whole.slice(from)
      return {
        chunks: text.length > 0 ? [{ at: from, text }] : [],
        next: whole.length,
        lossy: false
      }
    }
  }
}

function job(overrides) {
  return {
    id: 'job-1',
    kind: 'workflow',
    label: 'npm run gate:mutate',
    owner: 'session-a',
    status: 'running',
    startedAt: 0,
    output: { total: 0, earliest: 0 },
    ...overrides
  }
}

// ---- subagents ------------------------------------------------------------

{
  let now = 1000
  const tracker = createActivityTracker({ now: () => now })
  tracker.onSubagentStart({ id: 'child-1', parentSessionId: 'session-a', provider: 'local', local: true })
  const first = tracker.list('session-a', now)
  check('a started subagent is listed', first.items.length === 1, JSON.stringify(first.items))
  check('and is live', first.items[0].live === true && first.items[0].status === 'running', JSON.stringify(first.items[0]))
  check('with a phase', first.items[0].phase === 'thinking', JSON.stringify(first.items[0]))
  check('and a stream, because it is local', first.items[0].streamAvailable === true, JSON.stringify(first.items[0]))

  now = 1100
  tracker.onAssistantStream('child-1', { type: 'chunk', chunk: { type: 'reasoning-delta', text: 'thinking about it' } })
  check('a reasoning delta moves the phase', tracker.list('session-a', now).items[0].phase === 'thinking', JSON.stringify(tracker.list('session-a', now).items[0]))
  now = 1200
  tracker.onAssistantStream('child-1', { type: 'chunk', chunk: { type: 'text-delta', text: 'first line\nsecond line' } })
  const writing = tracker.list('session-a', now).items[0]
  check('a text delta moves the phase to writing', writing.phase === 'writing', JSON.stringify(writing))
  check('and the summary is the latest line', writing.summary === 'second line', JSON.stringify(writing))
  now = 1300
  tracker.onAssistantStream('child-1', { type: 'chunk', chunk: { type: 'tool-call-delta', name: 'read_file', argumentsDelta: '{"path":"lib/api.js"}' } })
  const tool = tracker.list('session-a', now).items[0]
  check('a tool delta names the tool and its first argument', tool.phase === 'tool' && tool.activeTool === 'read_file(lib/api.js)', JSON.stringify(tool))

  const stream = tracker.readStream('session-a', 'subagent', 'child-1', now)
  check('the stream route returns the reasoning', stream.stream.reasoning === 'thinking about it', JSON.stringify(stream))
  check('and the prose', stream.stream.text === 'first line\nsecond line', JSON.stringify(stream))
  check('but the list item did not carry the prose', tool.text === undefined, JSON.stringify(tool))

  now = 2000
  tracker.onSubagentEnd({
    id: 'child-1',
    parentSessionId: 'session-a',
    stopReason: 'completed'
  })
  const ended = tracker.list('session-a', now).items[0]
  check('an ended subagent is stopped and dated', ended.live === false && ended.status === 'completed' && ended.finishedAt === 2000, JSON.stringify(ended))
}

{
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  tracker.onSubagentStart({ id: 'child-final', parentSessionId: 'session-a', local: true })
  now = 10
  tracker.onSubagentEnd({
    id: 'child-final',
    parentSessionId: 'session-a',
    stopReason: 'completed',
    lastAssistantMessage: [{ text: 'done' }]
  })
  check('the final message is kept when the stream had none', tracker.readStream('session-a', 'subagent', 'child-final', now).stream.text === 'done', JSON.stringify(tracker.readStream('session-a', 'subagent', 'child-final', now).stream.text))
}

{
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  tracker.onSubagentStart({ id: 'child-ext', parentSessionId: 'session-a', provider: 'acp', local: false })
  const item = tracker.list('session-a', now).items[0]
  check('an external subagent is marked external', item.external === true, JSON.stringify(item))
  check('and its mode is the host-safe unknown rather than a made-up local', item.mode === 'unknown', JSON.stringify(item.mode))
  check('and has no local stream', item.streamAvailable === false, JSON.stringify(item))
  now = 10
  tracker.onSubagentEnd({ id: 'child-ext', parentSessionId: 'session-a', stopReason: 'aborted' })
  check('aborted is reported as inactive', tracker.list('session-a', now).items[0].status === 'inactive', JSON.stringify(tracker.list('session-a', now).items[0]))
  now = 20
  tracker.onSubagentStart({ id: 'child-fail', parentSessionId: 'session-a', local: true })
  now = 30
  tracker.onSubagentEnd({ id: 'child-fail', parentSessionId: 'session-a', stopReason: 'error' })
  check('error is reported as failed', tracker.list('session-a', now).items[0].status === 'failed', JSON.stringify(tracker.list('session-a', now).items[0]))
}

{
  const tracker = createActivityTracker({ now: () => 0 })
  tracker.onSubagentStart({ id: 'child-huge', parentSessionId: 'session-a', local: true })
  tracker.onAssistantStream('child-huge', { type: 'chunk', chunk: { type: 'text-delta', text: 'x'.repeat(SUBAGENT_TEXT_CAP_BYTES + 5000) } })
  tracker.onAssistantStream('child-huge', { type: 'chunk', chunk: { type: 'text-delta', text: 'TAIL' } })
  const text = tracker.readStream('session-a', 'subagent', 'child-huge', 0).stream.text
  check('the subagent prose is byte-capped', Buffer.byteLength(text, 'utf8') <= SUBAGENT_TEXT_CAP_BYTES, String(Buffer.byteLength(text, 'utf8')))
  check('and it keeps the tail rather than the head', text.endsWith('TAIL'), text.slice(-8))
  check('tailBytes handles a multi-byte tail', tailBytes('汉字'.repeat(2000), 10).endsWith('字'), tailBytes('汉字'.repeat(2000), 10))
  check('tailBytes never leaves half of a surrogate pair', tailBytes('😀😀😀', 5) === '😀', JSON.stringify(tailBytes('😀😀😀', 5)))
  check('and drops a pair that cannot fit', tailBytes('😀😀😀', 3) === '', JSON.stringify(tailBytes('😀😀😀', 3)))
}

// ---- ordering and FIFO ----------------------------------------------------

{
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  tracker.onSubagentStart({ id: 'active', parentSessionId: 'session-a', local: true })
  for (let index = 0; index < 8; index += 1) {
    now = 100 + index
    tracker.onSubagentStart({ id: `done-${index}`, parentSessionId: 'session-a', local: true })
    now = 200 + index
    tracker.onSubagentEnd({ id: `done-${index}`, parentSessionId: 'session-a', stopReason: 'completed' })
  }
  now = 300
  const items = tracker.list('session-a', now).items
  const settled = items.filter((item) => item.live === false)
  check('stopped items are capped at the FIFO size', settled.length === MAX_SETTLED_FIFO, String(settled.length))
  check('the running item is never evicted', items.some((item) => item.id === 'active'), JSON.stringify(items.map((item) => item.id)))
  check('the oldest stopped items went first', items.some((item) => item.id === 'done-0') === false && items.some((item) => item.id === 'done-7') === true, JSON.stringify(items.map((item) => item.id)))
  check('the running item is first', items[0].id === 'active', items[0]?.id)
  check('stopped items are newest first', items[1].id === 'done-7' && items[items.length - 1].id === 'done-2', JSON.stringify(items.map((item) => item.id)))
}

{
  // The TTL is gone: a stopped row stays until the seventh stops. A person
  // returning after twenty minutes should still see the last six, and the
  // card's own fold control keeps the list bounded on screen.
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  tracker.onSubagentStart({ id: 'old', parentSessionId: 'session-a', local: true })
  now = 10
  tracker.onSubagentEnd({ id: 'old', parentSessionId: 'session-a', stopReason: 'completed' })
  now = 10 + SETTLED_TTL_MS + 1
  check('a stopped item survives long past the old TTL', tracker.list('session-a', now).items.length === 1, JSON.stringify(tracker.list('session-a', now).items))
  for (let index = 0; index < 7; index += 1) {
    now += 1000
    tracker.onSubagentStart({ id: `filler-${index}`, parentSessionId: 'session-a', local: true })
    now += 1000
    tracker.onSubagentEnd({ id: `filler-${index}`, parentSessionId: 'session-a', stopReason: 'completed' })
  }
  const after = tracker.list('session-a', now)
  check('and the FIFO alone bounds the list', after.items.length === MAX_SETTLED_FIFO, String(after.items.length))
  check('with the oldest dropped first', after.items.some((item) => item.id === 'old') === false, JSON.stringify(after.items.map((item) => item.id)))
}

// ---- jobs: debounce, progress, output, ownership --------------------------

{
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  const jobs = fakeJobs()
  const detach = tracker.attachJobs(jobs)
  jobs.emit({ type: 'registered', job: job({ id: 'foreground', kind: 'bash', label: 'ls -la', startedAt: 0 }) })
  check('a foreground bash job is hidden at first', tracker.list('session-a', now).items.length === 0, JSON.stringify(tracker.list('session-a', now).items))
  now = 400
  jobs.emit({ type: 'settled', job: job({ id: 'foreground', kind: 'bash', label: 'ls -la', status: 'completed', finishedAt: 400 }) })
  // Settlement alone must already discard it: the host's `removed` event is a
  // second chance to clean up, not the rule that keeps the card clean.
  check('and settlement inside the debounce retains nothing', (tracker.buckets.get('session-a')?.items.size ?? 0) === 0, String(tracker.buckets.get('session-a')?.items.size))
  jobs.emit({ type: 'removed', job: job({ id: 'foreground', kind: 'bash', label: 'ls -la', status: 'completed', finishedAt: 400 }) })
  check('a foreground command that ends inside the debounce leaves no history', tracker.list('session-a', now).items.length === 0, JSON.stringify(tracker.list('session-a', now).items))
  check('and nothing is retained in the bucket', (tracker.buckets.get('session-a')?.items.size ?? 0) === 0, String(tracker.buckets.get('session-a')?.items.size))
  detach()
}

{
  // The task outlived the debounce but its reveal timer had not run yet (the
  // event loop was busy, or a test moved the clock). Settlement must still put
  // it on the card rather than leaving an invisible row that occupies a FIFO
  // slot nobody can see.
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  const jobs = fakeJobs()
  tracker.attachJobs(jobs)
  jobs.emit({ type: 'registered', job: job({ id: 'slow-foreground', kind: 'bash', label: 'node slow.js', startedAt: 0 }) })
  check('a shell job is hidden before its reveal', tracker.list('session-a', now).items.length === 0, JSON.stringify(tracker.list('session-a', now).items))
  now = 1600
  jobs.emit({ type: 'settled', job: job({ id: 'slow-foreground', kind: 'bash', label: 'node slow.js', status: 'completed', finishedAt: 1600 }) })
  const items = tracker.list('session-a', now).items
  check('a job that outlived the debounce becomes visible at settlement', items.length === 1 && items[0].status === 'completed', JSON.stringify(items))
  check('and its record is no longer hidden', tracker.buckets.get('session-a')?.items.get('slow-foreground')?.visible === true, JSON.stringify(tracker.buckets.get('session-a')?.items.get('slow-foreground')))
  // The host's `removed` event follows `settled` immediately for a completed
  // foreground command. A settled background record must survive it: removing
  // it there made every >1.5s command vanish the moment it finished.
  jobs.emit({ type: 'removed', job: job({ id: 'slow-foreground', kind: 'bash', label: 'node slow.js', status: 'completed', finishedAt: 1600 }) })
  check('a settled job survives the host removed event', tracker.list('session-a', now).items.length === 1, JSON.stringify(tracker.list('session-a', now).items))
}

{
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  const jobs = fakeJobs()
  tracker.attachJobs(jobs)
  jobs.emit({ type: 'registered', job: job({ id: 'workflow', kind: 'workflow', label: 'gate:mutate', startedAt: 0 }) })
  check('a non-shell job is visible at once', tracker.list('session-a', now).items.length === 1, JSON.stringify(tracker.list('session-a', now).items))
  jobs.emit({ type: 'progress', job: job({ id: 'workflow', kind: 'workflow', label: 'gate:mutate', progress: '3/10', startedAt: 0 }) })
  const progress = tracker.list('session-a', now).items[0].progress
  check('the host progress line reaches the item', progress.mode === 'determinate' && progress.current === 3 && progress.total === 10, JSON.stringify(progress))
  jobs.append('workflow', 'progress: 20%\nsecond line\n')
  jobs.emit({ type: 'output', id: 'workflow', owner: 'session-a', total: 30 })
  await delay(320)
  const item = tracker.list('session-a', now).items[0]
  check('the host progress remains the authority over stdout', item?.progress.mode === 'determinate' && item?.progress.percent === 30, JSON.stringify(item?.progress))
  check('and the latest cleaned line is on the item', item?.latestLine === 'second line', JSON.stringify(item?.latestLine))
  now = 5000
  jobs.emit({ type: 'settled', job: job({ id: 'workflow', kind: 'workflow', label: 'gate:mutate', status: 'completed', finishedAt: 5000 }) })
  const settled = tracker.list('session-a', now).items[0]
  check('a settled job stays as history', settled?.live === false && settled?.status === 'completed', JSON.stringify(settled))
}

{
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  const jobs = fakeJobs()
  tracker.attachJobs(jobs)
  jobs.emit({ type: 'registered', job: job({ id: 'unowned', kind: 'workflow', label: 'shared', owner: undefined, startedAt: 0 }) })
  check('an unowned job is visible from the owning session', tracker.list('session-a', now).items.some((item) => item.id === 'unowned'), JSON.stringify(tracker.list('session-a', now).items))
  check('and from every other session', tracker.list('session-b', now).items.some((item) => item.id === 'unowned'), JSON.stringify(tracker.list('session-b', now).items))
}

// ---- long polling ---------------------------------------------------------

{
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  const revision = tracker.revisionOf('session-a')
  let woke = false
  const wait = tracker.waitAfter('session-a', revision, 1000).then(() => { woke = true })
  check('a wait with the current revision is held', woke === false)
  tracker.onSubagentStart({ id: 'child', parentSessionId: 'session-a', local: true })
  const resolved = await Promise.race([wait.then(() => true), delay(100).then(() => false)])
  check('the next change wakes the wait', resolved === true, String(resolved))
}

{
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  const revision = tracker.revisionOf('session-a')
  // The deadline timer is unref'd on purpose (a long poll must not hold the
  // process open), so a test that awaits it alone can be exited by Node before
  // it fires. The ref'd `delay` is the witness that the wait lost.
  const outcome = await Promise.race([
    tracker.waitAfter('session-a', revision, 20).then(() => 'deadline'),
    delay(200).then(() => 'still-waiting'),
  ])
  check('a wait never outlives its deadline', outcome === 'deadline', outcome)
}

{
  let now = 0
  const tracker = createActivityTracker({ now: () => now })
  tracker.onSubagentStart({ id: 'child', parentSessionId: 'session-a', local: true })
  const revision = tracker.revisionOf('session-a')
  let woke = false
  const wait = tracker.waitAfter('session-a', revision, 1000).then(() => { woke = true })
  tracker.forget('session-a')
  await Promise.race([wait, delay(100)])
  check('forget resolves the waiters it can no longer answer', woke === true, String(woke))
  check('and drops the session list', tracker.list('session-a', now).items.length === 0, JSON.stringify(tracker.list('session-a', now).items))
}

// ---- read isolation -------------------------------------------------------

{
  const tracker = new ActivityTracker({ now: () => 0 })
  tracker.onSubagentStart({ id: 'child', parentSessionId: 'session-a', local: true })
  const other = tracker.readStream('session-b', 'subagent', 'child', 0)
  check('one session cannot read another session stream', other.ok === false, JSON.stringify(other))
  const wrongKind = tracker.readStream('session-a', 'job', 'child', 0)
  check('the route refuses the wrong item kind', wrongKind.ok === false, JSON.stringify(wrongKind))
  check('an unknown id is refused', tracker.readStream('session-a', 'subagent', 'nope', 0).ok === false)
}

// ---- hydration from persisted session events ------------------------------

{
  let now = 0
  const tracker = createActivityTracker({
    now: () => now,
    readSessionEvents: async () => [
      { type: 'subagent/catalog', data: { version: 3, childId: 'child-old', childCreatedAt: 100, mode: 'continuable', label: '调研子代理', name: 'research' } },
      { type: 'job/settled', data: { jobId: 'job-old', kind: 'bash', label: 'npm run gate:fast', startedAt: 0, finishedAt: 20000, status: 'completed' } },
      { type: 'job/settled', data: { jobId: 'job-quick', kind: 'bash', label: 'echo hi', startedAt: 0, finishedAt: 400, status: 'completed' } },
      { type: 'turn/end', data: {} },
    ],
  })
  await tracker.hydrate('session-a')
  now = 30000
  const items = tracker.list('session-a', now).items
  check('catalog and settled jobs are folded in', items.length === 2, JSON.stringify(items.map((item) => item.id)))
  check('the subagent is a stopped row with its label', items.some((item) => item.id === 'child-old' && item.title === '调研子代理' && item.live === false), JSON.stringify(items))
  check('the long shell job is history', items.some((item) => item.id === 'job-old' && item.status === 'completed'), JSON.stringify(items))
  check('a foreground-shaped shell job is still skipped', items.some((item) => item.id === 'job-quick') === false, JSON.stringify(items.map((item) => item.id)))
  check('and the session is marked hydrated', tracker.hydratedSessions.has('session-a') === true)
}

{
  // A live record wins over the durable one-liner.
  let now = 0
  const tracker = createActivityTracker({
    now: () => now,
    readSessionEvents: async () => [
      { type: 'subagent/catalog', data: { version: 3, childId: 'child-live', childCreatedAt: 100, mode: 'one-shot', label: '旧标题' } },
    ],
  })
  tracker.onSubagentStart({ id: 'child-live', parentSessionId: 'session-a', provider: 'local', local: true, title: '新标题' })
  await tracker.hydrate('session-a')
  check('a live child is not replaced by the catalog row', tracker.list('session-a', now).items[0].title === '新标题', JSON.stringify(tracker.list('session-a', now).items))
}

{
  // One caller's abort must only end that caller's wait: the shared read keeps
  // going for the other request, and the reader's signal is not the caller's.
  let now = 0
  let calls = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const tracker = createActivityTracker({
    now: () => now,
    readSessionEvents: async (id, signal) => {
      calls += 1
      await gate
      if (signal?.aborted === true) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      return [{ type: 'job/settled', data: { jobId: 'job-old', kind: 'workflow', label: 'w', startedAt: 0, finishedAt: 5000, status: 'completed' } }]
    },
  })
  const controller = new AbortController()
  const first = tracker.hydrate('session-a', controller.signal).then(() => 'ok', (error) => error.name)
  const second = tracker.hydrate('session-a')
  controller.abort()
  release()
  check('an aborted caller gets an AbortError', (await first) === 'AbortError', String(await first))
  await second
  check('the other caller still gets its hydration', tracker.hydratedSessions.has('session-a') === true && tracker.list('session-a', now).items.length === 1, JSON.stringify(tracker.list('session-a', now).items))
  check('and the shared read ran once', calls === 1, String(calls))
}

{
  // `forget` aborts the shared read: a disposed session is not recreated by a
  // late hydration, and the waiting request sees an AbortError.
  let now = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const tracker = createActivityTracker({
    now: () => now,
    readSessionEvents: async (id, signal) => {
      await gate
      if (signal?.aborted === true) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      return [{ type: 'job/settled', data: { jobId: 'job-old', kind: 'workflow', label: 'w', startedAt: 0, finishedAt: 5000, status: 'completed' } }]
    },
  })
  const waiting = tracker.hydrate('session-a').then(() => 'ok', (error) => error.name)
  tracker.forget('session-a')
  release()
  check('forget cancels an in-flight hydration', (await waiting) === 'AbortError', String(await waiting))
  check('and the session is not marked hydrated', tracker.hydratedSessions.has('session-a') === false)
  check('and no bucket is recreated', tracker.buckets.has('session-a') === false)
  check('and the abandoned marker is cleared', tracker.abandonedHydrations.has('session-a') === false)
}

{
  // The read can resolve just before `forget`; the post-read abort path must
  // also clear the abandoned marker so a reopened session folds on its first
  // request instead of skipping one.
  let now = 0
  let calls = 0
  const tracker = createActivityTracker({
    now: () => now,
    readSessionEvents: async () => {
      calls += 1
      return [{ type: 'job/settled', data: { jobId: 'job-old', kind: 'workflow', label: 'w', startedAt: 0, finishedAt: 5000, status: 'completed' } }]
    },
  })
  const waiting = tracker.hydrate('session-a').then(() => 'ok', (error) => error.name)
  tracker.forget('session-a')
  check('a post-read forget still rejects with AbortError', (await waiting) === 'AbortError', String(await waiting))
  await tracker.hydrate('session-a')
  check('a reopened session folds on its first request', tracker.list('session-a', now).items.length === 1 && calls === 2, JSON.stringify({ calls, items: tracker.list('session-a', now).items.length }))
}

{
  // Concurrent requests share one read.
  let now = 0
  let calls = 0
  const tracker = createActivityTracker({
    now: () => now,
    readSessionEvents: async () => {
      calls += 1
      await delay(5)
      return [{ type: 'job/settled', data: { jobId: 'job-old', kind: 'workflow', label: 'w', startedAt: 0, finishedAt: 5000, status: 'completed' } }]
    },
  })
  await Promise.all([tracker.hydrate('session-a'), tracker.hydrate('session-a')])
  check('concurrent hydrations read once', calls === 1, String(calls))
}

{
  // `forget` clears the hydration state: a reopened session folds again.
  let now = 0
  let calls = 0
  const tracker = createActivityTracker({
    now: () => now,
    readSessionEvents: async () => {
      calls += 1
      return [{ type: 'job/settled', data: { jobId: 'job-old', kind: 'workflow', label: 'w', startedAt: 0, finishedAt: 5000, status: 'completed' } }]
    },
  })
  await tracker.hydrate('session-a')
  tracker.forget('session-a')
  check('forget clears the hydration mark', tracker.hydratedSessions.has('session-a') === false)
  await tracker.hydrate('session-a')
  check('and the reopened session reads again', calls === 2, String(calls))
}

check('the published limits are the product limits', MAX_SETTLED_FIFO === 6 && SETTLED_TTL_MS === 600000 && FOREGROUND_DEBOUNCE_MS === 1500 && MAX_WAIT_MS === 25000)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}
