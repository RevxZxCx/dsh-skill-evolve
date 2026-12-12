import {
  createSubagentPreview,
  SUBAGENT_TEXT_CAP_BYTES,
  SUBAGENT_REASONING_CAP_BYTES,
  MAX_CHILDREN_PER_PARENT,
  ENDED_GRACE_MS,
} from '../packages/ui-evolve/lib/subagent-preview.js'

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

function harness(start = 0) {
  let now = start
  const timers = []
  const tracker = createSubagentPreview({
    now: () => now,
    later: (callback, ms) => {
      const timer = { callback, ms, cleared: false }
      timers.push(timer)
      return timer
    },
  })
  return {
    tracker,
    timers,
    advance(ms) { now += ms },
    fire(timer) { if (timer.cleared !== true) timer.callback() },
  }
}

{
  const { tracker } = harness()
  tracker.onSubagentStart({ id: 'child-1', parentSessionId: 'parent-1' })
  tracker.onAssistantStream('child-1', { type: 'chunk', chunk: { type: 'text-delta', text: 'hello ' } })
  tracker.onAssistantStream('child-1', { type: 'chunk', chunk: { type: 'text-delta', text: 'world' } })
  tracker.onAssistantStream('child-1', { type: 'chunk', chunk: { type: 'reasoning-delta', text: 'thinking' } })
  const reading = tracker.read('parent-1', 'child-1')
  check('a live child keeps its text and reasoning', reading.available === true && reading.text === 'hello world' && reading.reasoning === 'thinking' && reading.live === true, JSON.stringify(reading))
  const other = tracker.read('parent-2', 'child-1')
  check('another parent cannot read the child', other.available === false && /another session/.test(other.reason), JSON.stringify(other))
  const unknown = tracker.read('parent-1', 'nope')
  check('an unknown child is unavailable', unknown.available === false && /not tracked/.test(unknown.reason), JSON.stringify(unknown))
}

{
  const { tracker } = harness()
  tracker.onSubagentStart({ id: 'child-1', parentSessionId: 'parent-1' })
  tracker.onAssistantStream('child-1', { type: 'chunk', chunk: { type: 'text-delta', text: 'old'.repeat(Math.ceil(SUBAGENT_TEXT_CAP_BYTES / 3) + 40) + 'NEWEST' } })
  tracker.onAssistantStream('child-1', { type: 'chunk', chunk: { type: 'reasoning-delta', text: 'reason-old'.repeat(Math.ceil(SUBAGENT_REASONING_CAP_BYTES / 10) + 40) + 'THINK-NEWEST' } })
  const reading = tracker.read('parent-1', 'child-1')
  check('the text tail is bounded by its byte cap', Buffer.byteLength(reading.text, 'utf8') <= SUBAGENT_TEXT_CAP_BYTES, String(Buffer.byteLength(reading.text, 'utf8')))
  check('the reasoning tail is bounded by its byte cap', Buffer.byteLength(reading.reasoning, 'utf8') <= SUBAGENT_REASONING_CAP_BYTES, String(Buffer.byteLength(reading.reasoning, 'utf8')))
  check('an over-cap stream is marked truncated', reading.truncated === true, JSON.stringify(reading))
  check('the tail keeps the newest bytes, not the oldest', reading.text.endsWith('NEWEST') && reading.reasoning.endsWith('THINK-NEWEST'), `${reading.text.slice(-12)} / ${reading.reasoning.slice(-14)}`)
}

{
  const { tracker } = harness()
  for (let index = 0; index < MAX_CHILDREN_PER_PARENT + 1; index += 1) {
    tracker.onSubagentStart({ id: `child-${index}`, parentSessionId: 'parent-1' })
  }
  check('the oldest child is evicted at the per-parent cap', tracker.read('parent-1', 'child-0').available === false, JSON.stringify(tracker.read('parent-1', 'child-0')))
  check('the newest child survives the cap', tracker.read('parent-1', `child-${MAX_CHILDREN_PER_PARENT}`).available === true)
  check('the cap constant is 64', MAX_CHILDREN_PER_PARENT === 64, String(MAX_CHILDREN_PER_PARENT))
}

{
  const { tracker } = harness()
  tracker.onSubagentStart({ id: 'child-1', parentSessionId: 'parent-1' })
  tracker.onSessionEvent('child-1', { type: 'assistant/message', data: { message: { content: [{ text: 'durable text' }] } } })
  check('a durable assistant message backfills a child that never streamed', tracker.read('parent-1', 'child-1').text === 'durable text', JSON.stringify(tracker.read('parent-1', 'child-1')))
  tracker.onSessionEvent('child-1', { type: 'assistant/message', data: { message: { content: [{ text: 'newer durable text' }] } } })
  check('the newest durable message is the backfill while nothing streamed', tracker.read('parent-1', 'child-1').text === 'newer durable text', JSON.stringify(tracker.read('parent-1', 'child-1')))
  tracker.onAssistantStream('child-1', { type: 'chunk', chunk: { type: 'text-delta', text: 'live' } })
  tracker.onSessionEvent('child-1', { type: 'assistant/message', data: { message: { content: [{ text: 'duplicate' }] } } })
  check('a streamed child is not duplicated by the durable message', tracker.read('parent-1', 'child-1').text === 'newer durable textlive', JSON.stringify(tracker.read('parent-1', 'child-1')))
}

{
  const { tracker, timers, advance, fire } = harness(1_000)
  tracker.onSubagentStart({ id: 'child-1', parentSessionId: 'parent-1' })
  tracker.onSubagentEnd({ id: 'child-1', parentSessionId: 'parent-1', finalText: 'final answer' })
  check('the end message backfills a child that never streamed', tracker.read('parent-1', 'child-1').text === 'final answer', JSON.stringify(tracker.read('parent-1', 'child-1')))
  const grace = timers.find((timer) => timer.ms === ENDED_GRACE_MS)
  check('a finished child is scheduled for the five-minute grace cleanup', grace !== undefined && ENDED_GRACE_MS === 300000, String(grace?.ms))
  if (grace !== undefined) {
    advance(ENDED_GRACE_MS)
    fire(grace)
  }
  check('the grace timer evicts the child', tracker.read('parent-1', 'child-1').available === false, JSON.stringify(tracker.read('parent-1', 'child-1')))
}

{
  const { tracker } = harness()
  tracker.onSubagentStart({ id: 'child-1', parentSessionId: 'parent-1' })
  tracker.onSubagentStart({ id: 'child-2', parentSessionId: 'parent-1' })
  tracker.forget('parent-1')
  check('forget drops every child of the parent', tracker.read('parent-1', 'child-1').available === false && tracker.read('parent-1', 'child-2').available === false)
  tracker.onSubagentStart({ id: 'child-3', parentSessionId: 'parent-1' })
  tracker.dispose()
  check('dispose clears every record', tracker.read('parent-1', 'child-3').available === false && tracker.children.size === 0)
}

{
  const { tracker } = harness()
  tracker.onSubagentStart({ id: 'child-1', parentSessionId: 'parent-1' })
  tracker.onAssistantStream('parent-1', { type: 'chunk', chunk: { type: 'text-delta', text: 'parent text' } })
  check('a parent stream is not stored as a child', tracker.read('parent-1', 'child-1').text === '', JSON.stringify(tracker.read('parent-1', 'child-1')))
}

console.log(`\n${passed} passed, ${failed} failed`)
for (const failure of failures) console.log(`  FAIL ${failure}`)
process.exit(failed === 0 ? 0 : 1)
