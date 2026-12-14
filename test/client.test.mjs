/**
 * Tests for the client half.
 *
 * The client bundle is not a module the host imports — it is a script the
 * browser evaluates, which registers two slots through `window.__ModuleLoader__`.
 * Node cannot evaluate it as ESM, and the component tree it produces is made by
 * the host's own React. So this file runs the real bundle body under a fake
 * loader, with a React stand-in that actually re-renders, a fake DOM that answers
 * the one measurement the cards need, and a `fetch` that returns the plugin's own
 * envelopes.
 *
 * What that cannot cover: whether the styles read well, whether the host's React
 * accepts the element shapes, whether the geometry lines up on a real window.
 * Those are browser facts. What it does cover is everything that fails silently:
 * a component that throws on an empty payload, a slot name the host does not
 * publish, a `require` the shared table does not carry, a response whose envelope
 * is unwrapped wrongly, a switch that looks saved but never posts.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
// The server's own deadline, so the client's can be asserted to outwait it
// rather than merely to be a number.
import { SUGGEST_TIMEOUT_MS } from '../packages/ui-evolve/lib/suggest.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const repo = join(here, '..')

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
    report()
    process.exit(1)
  }
}

// A crash is not a failure to anything that greps output for failures. Before
// this, a TypeError anywhere in this file exited with code 1 and no tally line,
// and the mutation runner -- which decides KILLED by looking for a failing suite
// -- read that as SURVIVED. Silently. Five separately-recorded defects (DEF-122,
// DEF-134, DEF-139, DEF-145, DEF-146) all have that same shape: "did not run"
// reported as "ran and found nothing".
//
// The tally is the contract with the runner, so print it however the run ends,
// and name the throw. Exiting is deliberate: after an uncaught throw the blocks
// below have lost their state, and carrying on would report assertions that
// never had a chance to run as though they had passed.
let reported = false

function report(extra) {
  if (reported === true) return
  reported = true
  if (extra !== undefined) {
    failed += 1
    failures.push(extra)
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  for (const failure of failures) console.log(`  FAIL ${failure}`)
}

/**
 * Click the header toggle only when the panel is not already showing.
 *
 * The panel opens by default now, so an unconditional click *closes* it. Every
 * fixture that wanted the cards on screen used to say "click the toggle", and
 * after the default flipped that sentence meant the opposite of what it read.
 * The intent was always "make sure the panel is showing", so the helper states
 * the intent and the read-then-click guard makes it true regardless of default.
 */
function pressToggle(button) {
  if (button === undefined || button === null) return
  if (button.props?.['data-active'] === 'true') return
  if (typeof button.props?.onClick === 'function') button.props.onClick()
}

process.on('uncaughtException', (error) => {
  if (process.env.DS_SE_TRACE === '1') console.error(error.stack)
  report(`the suite threw before it finished — ${error === undefined || error === null ? 'unknown' : error.message ?? String(error)}`)
  if (process.env.DSHE_TRACE === '1' && error?.stack !== undefined) console.log(error.stack)
  process.exit(1)
})

process.on('unhandledRejection', (error) => {
  report(`the suite rejected before it finished — ${error === undefined || error === null ? 'unknown' : error.message ?? String(error)}`)
  process.exit(1)
})

/**
 * Element stub for the jsx runtime.
 *
 * @param {any} type - the element type.
 * @param {object} [props] - its props.
 * @returns {object} a plain object a test can walk.
 */
function element(type, props) {
  const component = typeof type === 'function' ? type : undefined
  return {
    // React identifies elements by this marker, not by their shape. Carrying it
    // lets `isValidElement` below make the same judgement the real runtime does
    // instead of accepting anything that happens to have `type` and `props`.
    $$typeof: Symbol.for('react.element'),
    type: component === undefined ? type : component.name || 'anonymous',
    component,
    props: props ?? {},
  }
}

/**
 * The fake DOM node a ref resolves to.
 *
 * Only the overlay wrapper carries a ref, and the only thing read off it is
 * `getBoundingClientRect`. Returning a node that spans the frame is what makes
 * the coordinate conversion in `measure` testable at all — without it the
 * harness exercised the zero-origin fallback on every assertion.
 *
 * @param {{ left: number, top: number, width: number, height: number }} frame - the overlay's rect.
 * @returns {object} the node.
 */
function fakeNode(frame) {
  // `contains` is part of the real node's surface that the bundle actually uses:
  // a focus move that stays inside the card must not close it. Without it here,
  // every `onBlur` took the "focus left" branch no matter where focus went, which
  // made the behaviour untestable rather than merely untested.
  const inside = frame.contains ?? []
  const focusable = frame.focusable ?? []
  return {
    getBoundingClientRect: () => ({ left: frame.left, top: frame.top, right: frame.left + frame.width, bottom: frame.top + frame.height, width: frame.width, height: frame.height }),
    offsetWidth: frame.width,
    // `Clip` reads these two to decide whether there is hidden text. Defaulting to
    // equality means "nothing hidden", which is the common case; a test that wants
    // the fade says so with `overflowHeight`.
    scrollHeight: frame.overflowHeight ?? frame.height,
    clientHeight: frame.height,
    contains: (node) => inside.includes(node),
    querySelector: () => focusable[0] ?? null,
    // A fixture that stages a laid-out grid says how many cells fit on one row;
    // every cell then reports the row it lands on, which is the one layout fact the
    // fold reads. Without it every cell would report no row at all and the card would
    // take its no-layout fallback, leaving the measured branch untested.
    querySelectorAll: (selector) => {
      // Three questions, not two. "No grid" is a card with no cells at all;
      // "a grid with no layout" is a renderer that reports every cell at top 0,
      // which is what a browser-less environment (this harness, a prerender)
      // really looks like. Both must be stageable: the fold has an answer for
      // each, and the answer for the second one is the one that keeps the card
      // from guessing.
      if (frame.gridCells === undefined) return focusable
      if (String(selector).indexOf("data-qa-") === -1) return focusable
      // Only a count is needed: the measurement reads `offsetTop` and nothing else,
      // and handing back real elements would mean staging every cell of the card.
      const cells = frame.gridCells ?? 0
      return Array.from({ length: cells }, (_, index) => ({ offsetTop: Math.floor(index / frame.gridPerRow) * 52 }))
    },
    focus: () => frame.onFocus?.(),
    // A real node has this; a double only has it when the test says so, which is
    // what separates "the panel asked to be scrolled into view" from "the panel
    // called a method on layout that does not exist here".
    scrollIntoView: (options) => frame.onScrollIntoView?.(options),
    // The fold re-measures when the grid changes size. The harness has no
    // ResizeObserver, so a fixture that wants to prove the re-measure happens
    // hands one over and fires it by hand after restaging the cells.
    resizeObserver: frame.resizeObserver,
  }
}

/**
 * Walk a tree, calling `visit` on every element node.
 *
 * @param {any} node - the root.
 * @param {(node: any) => void} visit - the callback.
 */
function walk(node, visit) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node !== 'object') return
  visit(node)
  walk(node.props?.children, visit)
}

/**
 * Collect the text of every string child in a tree.
 *
 * @param {any} node - the root.
 * @returns {string} all text joined.
 */
// A nav stub whose `style` behaves like the real thing. In a browser,
// `element.style` is a proxy over the CSSOM: it has no own `display` property,
// so `delete node.style.display` returns true and removes nothing -- measured on
// the live page, where a nav carried `display:block` after exactly that call and
// the rail stayed on after the column closed. A plain object cannot fail that
// way, which is why the first version of this file passed the very regression it
// was meant to pin. `removeProperty` replicates the mapping a real declaration
// applies between the CSS name and the JS field.
function navStub(label) {
  const fields = { display: 'display', 'z-index': 'zIndex', visibility: 'visibility', 'pointer-events': 'pointerEvents' }
  const style = {
    removeProperty(name) {
      const field = fields[name]
      if (field !== undefined) style[field] = ''
    },
  }
  // Non-configurable, exactly like the CSSOM's own accessors. `delete
  // element.style.display` on a real element returns false and removes nothing;
  // on a plain object it returns true and the field really is gone, which is why
  // a stub made of literals passed the very regression this file exists to pin.
  for (const field of Object.values(fields)) {
    Object.defineProperty(style, field, { value: '', writable: true, enumerable: true, configurable: false })
  }
  return { style, getAttribute: (n) => (n === 'aria-label' ? label : null) }
}

function textOf(node) {
  const out = []
  walk(node, (row) => {
    const children = row.props?.children
    for (const child of Array.isArray(children) ? children : [children]) {
      if (typeof child === 'string' || typeof child === 'number') out.push(String(child))
    }
  })
  return out.join(' ')
}

/**
 * All nodes whose `className` contains the given class.
 *
 * @param {any} node - the root.
 * @param {string} className - the class to look for.
 * @returns {object[]} the matches.
 */
function byClass(node, className) {
  const out = []
  walk(node, (row) => {
    const value = row.props?.className
    if (typeof value === 'string' && value.split(/\s+/).includes(className)) out.push(row)
  })
  return out
}

/**
 * The first node whose `className` contains the given class.
 *
 * @param {any} node - the root.
 * @param {string} className - the class to look for.
 * @returns {object | undefined} the match.
 */
function firstByClass(node, className) {
  return byClass(node, className)[0]
}

/**
 * All element nodes of one tag.
 *
 * @param {any} node - the root.
 * @param {string} tag - the element type (`button`, `span`, ...).
 * @returns {object[]} the matches.
 */
function byTag(node, tag) {
  const out = []
  walk(node, (row) => {
    if (row.type === tag) out.push(row)
  })
  return out
}

/**
 * A React stand-in that keeps hook state across renders and runs effects.
 *
 * The previous version returned initial state and no-op setters, so every
 * assertion described the first render — the pass least likely to be wrong. The
 * interesting behaviour (data arriving, an error replacing an empty card, a
 * refilling catalogue) only exists after an effect resolves, and that is what
 * this drives.
 *
 * @returns {object} `{ hooks, render, unmount }`.
 */
function createRenderer() {
  // Hook state belongs to a component, not to the renderer: a parent and a child
  // both start their hooks at index 0 and would otherwise share slots.
  const perComponent = new WeakMap()
  const pending = []
  const cleanups = []
  let hookIndex = 0
  let rerenderNeeded = false

  /**
   * The state buckets for one component.
   *
   * @param {any} Component - the component function.
   * @returns {{ slots: Map<number, any>, deps: Map<number, any> }} its buckets.
   */
  function bucketsFor(Component) {
    if (typeof Component !== 'function') {
      throw new Error('this harness can only render function components')
    }
    let bucket = perComponent.get(Component)
    if (bucket === undefined) {
      bucket = { slots: new Map(), deps: new Map() }
      perComponent.set(Component, bucket)
    }
    return bucket
  }

  let slots = new Map()
  let deps = new Map()
  // How many times a setter actually replaced its slot. React compares state by
  // identity and does nothing when the value is the same object, so this counts
  // the updates React would have acted on -- which is the thing a poll that
  // changes nothing must not produce.
  let stateChanges = 0

  const hooks = {
    useState(initial) {
      const key = hookIndex++
      if (!slots.has(key)) slots.set(key, { value: typeof initial === 'function' ? initial() : initial })
      const slot = slots.get(key)
      const setter = (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next
        if (Object.is(value, slot.value)) return
        slot.value = value
        rerenderNeeded = true
        stateChanges += 1
      }
      return [slot.value, setter]
    },
    useEffect(effect, list) {
      const key = hookIndex++
      const prior = deps.get(key)
      const changed =
        prior === undefined ||
        list === undefined ||
        prior.deps === undefined ||
        list.length !== prior.deps.length ||
        list.some((value, index) => !Object.is(value, prior.deps[index]))
      if (!changed) return
      // React tears down the previous effect before running the new one. Without
      // this, an effect with non-empty deps that subscribes to something leaks its
      // first subscription — and a leak is exactly what the tooltip assertions
      // are trying to detect.
      if (prior !== undefined && typeof prior.cleanup === 'function') prior.cleanup()
      const record = { deps: list, cleanup: undefined }
      deps.set(key, record)
      pending.push(() => {
        const cleanup = effect()
        record.cleanup = typeof cleanup === 'function' ? cleanup : undefined
        // Return it so the renderer can collect it. Without this the renderer's
        // own `typeof cleanup === 'function'` check sees undefined, `cleanups`
        // stays empty, and `unmount()` quietly does nothing.
        return record.cleanup
      })
    },
    /**
     * Layout effects, run in the same phase as passive ones.
     *
     * The harness has no paint step, so "before paint" and "after paint" are the
     * same moment here. Providing the hook keeps the bundle on its real path rather
     * than its no-layout fallback, which would leave the pre-paint branch untested.
     */
    useLayoutEffect(effect, list) {
      return hooks.useEffect(effect, list)
    },
    useMemo(factory, list) {
      const key = hookIndex++
      const prior = deps.get(key)
      const changed =
        prior === undefined ||
        list === undefined ||
        prior.deps === undefined ||
        list.length !== prior.deps.length ||
        list.some((value, index) => !Object.is(value, prior.deps[index]))
      if (!changed) return prior.value
      const value = factory()
      deps.set(key, { deps: list, value })
      return value
    },
    useCallback(callback, list) {
      return hooks.useMemo(() => callback, list)
    },
    useRef(initial) {
      const key = hookIndex++
      if (!slots.has(key)) slots.set(key, { value: { current: initial } })
      return slots.get(key).value
    },
    createElement: element,
    /**
     * Merge props into an existing element.
     *
     * Only the shallow merge of object props that this bundle relies on; a real
     * React also remounts on a changed key and re-resolves refs, neither of which
     * is observable here.
     *
     * @param {object} node - the element to copy.
     * @param {object} props - the props to merge in.
     * @returns {object} the new element.
     */
    cloneElement(node, props) {
      return { ...node, props: { ...node.props, ...props } }
    },
    /**
     * Tell an element literal from a string or null.
     *
     * The test is `$$typeof`, not the shape: an earlier version recognised an
     * element by having `type` and `props`, which accepted plain objects that were
     * never rendered and rejected nothing a real element needs. React itself keys
     * off this symbol, so the double does too.
     *
     * @param {unknown} value - the candidate.
     * @returns {boolean} whether it is an element.
     */
    isValidElement(value) {
      return typeof value === 'object' && value !== null && value.$$typeof === Symbol.for('react.element')
    },
  }

  /**
   * Render a component, running queued effects until it settles.
   *
   * @param {any} Component - the component.
   * @param {object} [props] - its props.
   * @param {number} [rounds] - how many settle passes to allow.
   * @returns {Promise<object>} the last rendered tree.
   */
  async function render(Component, props, rounds = 6) {
    const bucket = bucketsFor(Component)
    const outerSlots = slots
    const outerDeps = deps
    slots = bucket.slots
    deps = bucket.deps
    let tree
    for (let round = 0; round < rounds; round += 1) {
      hookIndex = 0
      rerenderNeeded = false
      tree = Component(props ?? {})
      // React attaches refs during the commit, before effects run. Doing it after
      // the effect phase instead meant the overlay's mount effect always measured
      // with a null host and took the zero-origin fallback path.
      attachRefs(tree)
      const queued = pending.splice(0, pending.length)
      for (const effect of queued) {
        const cleanup = effect()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
      }
      // Let promises started by those effects land before deciding to stop.
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
      if (rerenderNeeded === false && pending.length === 0) break
    }
    slots = outerSlots
    deps = outerDeps
    return tree
  }

  /**
   * Resolve every `ref` prop in a tree to the fake node.
   *
   * React attaches refs after the commit; this does the same, which is what makes
   * the second render see a non-null `hostRef.current`. Without it, `measure`
   * always took the fallback path and the geometry assertions were vacuous.
   *
   * @param {any} node - the tree.
   */
  function attachRefs(node) {
    walk(node, (row) => {
      const ref = row.props?.ref
      if (ref !== null && typeof ref === 'object' && 'current' in ref && ref.current === null) {
        // The tooltip trigger has its own node when a test supplies one: the
        // clamp only differs from a lower bound once the button sits near the
        // right edge, so the trigger's position has to be settable.
        const isTrigger = String(row.props?.className ?? '').includes('dsse-tip-anchor')
        ref.current = isTrigger && nodeForTrigger !== null ? nodeForTrigger : nodeForRef
      }
    })
  }

  let nodeForRef = null
  let nodeForTrigger = null

  /**
   * Give every tooltip trigger a node at a fixed screen position.
   *
   * @param {object | null} node - the fake DOM node, or null to share the frame.
   */
  function setTriggerForRef(node) {
    nodeForTrigger = node
  }

  /**
   * Tell the renderer what a ref should resolve to.
   *
   * @param {object} node - the fake DOM node.
   */
  function setNodeForRef(node) {
    nodeForRef = node
  }

  /** Run every recorded cleanup, as an unmount would. */
  function unmount() {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop()
      try {
        cleanup()
      } catch {
        // A failing cleanup is the host's to report; here it must not mask the
        // assertion that follows it.
      }
    }
  }

  /**
   * Render a component and everything it composes.
   *
   * React expands function components during render; this harness has to do it
   * by hand because its jsx is a plain object. Children marked with a
   * `component` field are rendered here and their output spliced in, so an
   * assertion about a grandchild sees the tree React would have produced.
   *
   * @param {any} Component - the seat component.
   * @param {object} [props] - its props.
   * @returns {Promise<any>} the fully expanded tree.
   */
  async function deepRender(Component, props) {
    for (let pass = 0; pass < 4; pass += 1) {
      const before = stateChanges
      const tree = await render(Component, props)
      const out = await expand(tree)
      if (stateChanges === before) return out
    }
    throw new Error('deepRender did not settle after 4 passes')
  }

  /**
   * Expand every function component in place.
   *
   * @param {any} node - the tree.
   * @returns {Promise<any>} the same shape with components replaced by their output.
   */
  async function expand(node) {
    if (node === null || node === undefined) return node
    if (Array.isArray(node)) {
      const out = []
      for (const child of node) out.push(await expand(child))
      return out
    }
    if (typeof node !== 'object') return node
    if (typeof node.component === 'function') {
      const inner = await render(node.component, node.props)
      return expand(inner)
    }
    if (node.props !== undefined && node.props.children !== undefined) {
      return { ...node, props: { ...node.props, children: await expand(node.props.children) } }
    }
    return node
  }

  let stagedGrid
  let gridResize
  let stubbedResizeObserver = undefined
  return {
    hooks,
    render,
    deepRender,
    unmount,
    setNodeForRef,
    /**
     * Install the ResizeObserver the bundle will construct for the rest of this
     * boot, and only for this boot.
     *
     * @param {Function} Stub - the stand-in constructor.
     */
    setResizeObserver(Stub) { stubbedResizeObserver = Stub },
    /**
     * The stand-in this boot installed, or undefined when the boot stages no grid.
     *
     * @returns {Function | undefined} the constructor.
     */
    get stagedResizeObserver() { return stubbedResizeObserver },
    // Installed by boot below; read through here because the helper that stages
    // a grid lives in boot and the observer is only reachable from there.
    // Hung here rather than returned from boot: the observer the component builds
    // is installed by boot, which holds the renderer this closure lives in, so a
    // suite that wants to fire a re-measure needs both handles together.
    setStagedGrid(grid, resize) { stagedGrid = grid; gridResize = resize },
    setTriggerForRef,
    /** @returns {number} state replacements so far, the ones React would act on. */
    stateChanges: () => stateChanges,
  }
}

/**
 * Boot the bundle in a fake browser.
 *
 * @param {object} [options] - request.
 * @param {object | null} [options.rect] - the conversation body's rect; null for no conversation.
 * @param {string} [options.proseWidth] - the value of `--dsh-chat-content-width`.
 * @param {object} [options.routes] - path prefix → payload, or → Error.
 * @returns {object} the booted state.
 */
function boot(options) {
  const settings = options ?? {}
  const registrations = []
  const effects = []
  // What `ctx.effect` handed back. Nothing ran these before, so the plugin's own
  // teardown was dead code in every test.
  const ctxCleanups = []
  const injectedNames = []
  // Which optional service groups `apply` asked for. Recorded even when the
  // service is missing, so "the plugin asks and copes" can be told apart from
  // "the plugin never asked".
  const injectedServices = []
  const styles = []
  const requested = []
  const calls = []
  const mutationObservers = []
  // ---------------------------------------------------------------------------
  // `EventSource`, which is how the panel learns that something changed
  // ---------------------------------------------------------------------------
  //
  // The plugin opens one stream per watched session and fetches on each frame.
  // A suite with no `EventSource` at all would take the "this environment cannot
  // stream" branch and quietly test only the sixty-second fallback, which is the
  // path the feature exists to avoid.
  //
  // Records rather than a live server: the interesting question is never "did
  // the bytes arrive" but "did the component ask again when the host said
  // something changed", and only a suite can stage that ordering.
  const eventSources = []

  class EventSourceStub {
    constructor(url) {
      this.url = String(url)
      this.listeners = new Map()
      this.closed = false
      this.readyState = 0
      eventSources.push(this)
    }
    addEventListener(type, handler) {
      if (this.closed === true) return
      const list = this.listeners.get(type) ?? []
      list.push(handler)
      this.listeners.set(type, list)
    }
    removeEventListener(type, handler) {
      const list = this.listeners.get(type)
      if (list === undefined) return
      const at = list.indexOf(handler)
      if (at >= 0) list.splice(at, 1)
    }
    close() {
      this.closed = true
      this.readyState = 2
    }
    // Stands in for the host writing one frame. Only a suite can decide when.
    emit(payload) {
      if (this.closed === true) return
      const list = this.listeners.get('message') ?? []
      for (const handler of list.slice()) handler({ data: JSON.stringify(payload) })
    }
    // Stands in for the browser reporting that the connection dropped. Nothing
    // may happen here: `EventSource` retries by itself, and a plugin that closed
    // the source on error would never learn about the next change.
    fail() {
      if (this.closed === true) return
      const list = this.listeners.get('error') ?? []
      for (const handler of list.slice()) handler({})
    }
    // Stands in for a failure the browser will not retry: a 404 from a host that
    // does not serve the route, or a response that is not
    // `text/event-stream`. `EventSource` reports `error` with `readyState`
    // CLOSED and never comes back -- which is the half the client has to act on.
    //
    // `closed` is left false so a suite can tell the two apart: the browser
    // giving up (`readyState === 2`, still open from the plugin's side) versus
    // the plugin having closed it. Without that distinction this stub could only
    // ever reach the CONNECTING branch, which is why the fatal branch shipped
    // with no test that could fail.
    failFatal() {
      if (this.closed === true) return
      this.readyState = 2
      const list = this.listeners.get('error') ?? []
      for (const handler of list.slice()) handler({})
    }

    // An `error` that was already on its way when the plugin closed this source.
    // `close()` does not cancel a queued event, and this is the only shape in
    // which a handler can run against a source that is no longer the current
    // one -- so it is the only shape that can catch a handler closing the wrong
    // stream. `failFatal` deliberately returns early on a closed source and
    // therefore cannot.
    failFatalQueued() {
      this.readyState = 2
      const list = this.listeners.get('error') ?? []
      for (const handler of list.slice()) handler({})
    }
  }

  const hostStyle = new Map()
  const hostWrites = []
  // The default fixture has a 280px left sidebar, so the conversation column and
  // the overlay do not share an origin. A fixture with `left: 0` is the single
  // layout where a coordinate-space mistake is invisible, which is how the
  // viewport-width bug survived the first suite.
  const rect =
    settings.rect === undefined
      ? { left: 280, top: 120, right: 1920, bottom: 420, width: 1640, height: 300 }
      : settings.rect

  const renderer = createRenderer()
  const React = renderer.hooks

  // A clock the fixture can move. `Date` is injected rather than left global for
  // the same reason the timers are: the speed badge keeps its last number for
  // four seconds, and with the real clock the only way to observe the number
  // expiring is to sleep through those four seconds — in every case. A boot with
  // no `now` keeps the real clock, so nothing that does not ask for time travel
  // is affected.
  const clock = { at: settings.now ?? 0, real: settings.now === undefined }
  if (clock.real === false) clock.at = settings.now
  // `now()` is what the bundle reads for ages and grace periods, and freezing it
  // is why this stub exists. It also needs a constructor: the card formats a
  // summary's timestamp with `new Date(at).toLocaleString()` for its tooltip, and
  // a bare `{ now }` makes that throw at render time. The real `Date` is the right
  // thing to build — the point of the stub is a fixed clock, not a fake calendar.
  const DateStub = function DateStub(...args) {
    return args.length === 0 ? new Date(clock.real === true ? Date.now() : clock.at) : new Date(...args)
  }
  DateStub.now = () => (clock.real === true ? Date.now() : clock.at)
  DateStub.parse = Date.parse
  DateStub.UTC = Date.UTC
  DateStub.prototype = Date.prototype

  const moduleTable = (id) => {
    requested.push(id)
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return { jsx: element, jsxs: element, Fragment: 'Fragment' }
    throw new Error(`the bundle required "${id}", which the shared module table does not carry`)
  }

  const code = rect === null ? null : {}
  // A host changes page in place, without a navigation: the launcher sends its
  // first message and the same document becomes a conversation. So the phase is
  // mutable here and `setPhase` flips it, rather than being baked in at boot —
  // a constant could only ever describe the first moment of the page's life.
  let phaseValue = settings.phase
  // The host also publishes *which* conversation is on screen, on the same
  // element. That attribute is the column's authority for "what am I looking
  // at", so a fixture that cannot move it independently of the header button's
  // prop cannot describe the bug it guards: the whole failure is those two
  // disagreeing for one render. `null` means a page that publishes nothing,
  // which is what every suite that does not ask for it should keep seeing.
  let sessionValue = settings.conversationSession ?? null
  // The host does not edit the conversation element when the person switches
  // sessions: it unmounts the whole tree and mounts a fresh one inside the slot
  // that owns it. Measured on the live page — the old node reports
  // `isConnected === false` and no attribute record is delivered anywhere. A
  // fixture that only moved the attribute described a host that does not exist,
  // which is exactly how a fix that could never fire on the real page passed
  // its own suite.
  //
  // So the node itself is replaceable here, and `swapConversation` below models
  // the swap: new object, new identity, one childList record on the slot.
  // Two slots, because the live host has two and the difference is the whole
  // page-change signal: the outer `main` slot survives a page swap, while the
  // conversation slot inside it does not. An observer parked on the inner one
  // is disconnected along with the page it was watching.
  const mainSlot = { hasAttribute: (name) => name === 'data-slot', parentElement: null, children: [] }
  const slot = { hasAttribute: (name) => name === 'data-slot', parentElement: mainSlot, children: [] }
  mainSlot.children = [slot]
  // How many nodes sit between the slot and the content. The live page has two
  // -- `[data-slot="main.conversation"] > .root > .body > [data-conversation-content]`,
  // measured on the running host -- and the difference is not cosmetic: a host
  // that replaces only the content writes a `childList` record on the content's
  // parent and *nothing* on the slot, so an observer parked on the slot alone
  // never hears about the switch.
  //
  // The fixture used to put the content directly under the slot, which is a
  // host that does not exist, and that is why a switch could go unnoticed on
  // the real page while every assertion here stayed green.
  let contentParent = slot
  const wrappers = []
  const wrapperCount = settings.conversationDepth ?? 2
  for (let level = 0; level < wrapperCount; level += 1) {
    const wrapper = { hasAttribute: () => false, parentElement: contentParent, children: [] }
    contentParent.children = [wrapper]
    contentParent = wrapper
    wrappers.push(wrapper)
  }
  let conversation =
    rect === null ? null : {
      getBoundingClientRect: () => ({ ...rect }),
      offsetWidth: rect.width,
      // The host publishes which of its three pages this is on the conversation
      // body. The fixture defaults to a real conversation, which is what most
      // suites are describing; a suite that cares about the launcher passes
      // `phase: 'hero'` or `phase: 'settling'`, and `phase: null` is a host that
      // does not publish the attribute at all.
      getAttribute: (name) => {
        if (name === 'data-content-phase') return phaseValue === null ? null : (phaseValue ?? 'active')
        if (name === 'data-conversation-session') return sessionValue
        return null
      },
      // The column climbs from here to `data-slot`. This node is not the slot,
      // and a stub that answered `true` would stop the climb at the conversation
      // and leave the fixture watching a node the host throws away.
      hasAttribute: () => false,
      setPhase: (next) => { phaseValue = next },
      setSession: (next) => { sessionValue = next },
      querySelector: (selector) => (selector === 'code, pre' ? code : null),
      // The parent is where the host writes the replacement: it unmounts this
      // node and mounts a new one in its place. The slot further up is kept, so
      // a replacement here is invisible from there.
      parentElement: contentParent,
    }
  if (conversation !== null) contentParent.children = [conversation]

  // One session switch, the way the page performs it: throw the node away and
  // put a different one in its place. Every observer parked on the slot hears
  // about it; nothing edits an attribute.
  //
  // The shape is captured once, because a page can be left (no node at all) and
  // entered again; building the replacement from the current `conversation`
  // would answer `null` forever after the first departure.
  const conversationShape = conversation === null ? null : { ...conversation }
  const makeConversation = (session) =>
    conversationShape === null ? null : {
      ...conversationShape,
      getAttribute: (name) => {
        if (name === 'data-content-phase') return phaseValue === null ? null : (phaseValue ?? 'active')
        if (name === 'data-conversation-session') return session
        return null
      },
      parentElement: contentParent,
    }
  // The swap the live page performs: a new content node in the parent it lived
  // in, and one `childList` record **on that parent**. The slot above keeps its
  // child -- the wrapper is not replaced -- so a suite can tell an observer that
  // watches the right node from one that only watches an ancestor.
  const swapConversation = (session) => {
    sessionValue = session
    const next = makeConversation(session)
    const previous = conversation
    conversation = next
    contentParent.children = next === null ? [] : [next]
    for (const observer of mutationObservers) {
      const watching = observer.targets.some((row) => row.target === contentParent && row.options?.childList === true)
      if (watching) {
        observer.trigger([{ type: 'childList', target: contentParent, addedNodes: next === null ? [] : [next], removedNodes: previous === null ? [] : [previous] }])
      }
    }
    return next
  }
  // A page change, as the live host performs it: the whole conversation subtree
  // underneath the stable main slot is replaced, and the main slot itself
  // survives. Everything inside the old subtree — the conversation slot, the
  // content parent and every observer parked on them — is gone, so only the
  // observer on the stable main slot is delivered a record. That asymmetry is
  // the fixture's whole point: a code path that watched the inner slot alone
  // would go silent here. `mounted: false` leaves the page with no conversation
  // body at all (plugins, the MCP manager); `mounted: true` puts one back.
  const pageNode = { hasAttribute: () => false, parentElement: mainSlot, children: [] }
  const setConversationPage = (mounted, session = sessionValue) => {
    conversation = mounted === true ? makeConversation(session) : null
    sessionValue = mounted === true ? session : null
    if (conversation !== null) {
      contentParent.children = [conversation]
      slot.children = [wrappers[0] ?? contentParent]
      mainSlot.children = [slot]
    } else {
      contentParent.children = []
      slot.children = []
      mainSlot.children = [pageNode]
    }
    for (const observer of mutationObservers) {
      const onMain = observer.targets.some((row) => row.target === mainSlot && row.options?.childList === true)
      if (onMain === false) continue
      observer.trigger([{
        type: 'childList',
        target: mainSlot,
        addedNodes: mounted === true ? [slot] : [pageNode],
        removedNodes: mounted === true ? [pageNode] : [slot],
      }])
    }
    return conversation
  }

  // The scrolling area is the box the prose is centred in *and* the box the
  // monitor column's reservation is a margin on, so the fixture models the one
  // fact that matters about it: reserving width shrinks its client width. A stub
  // that reported a constant width would describe a world where the column costs
  // nothing, and the rail test could never fail there.
  //
  // Opt-in through `settings.scrollWidth`: suites that do not care about the rail
  // keep the previous behaviour (no scrolling area), so nothing that already
  // passed is re-measured against a new number.
  // The composer's stop button, present only when `settings.stop` says a turn is
  // running. It has no other job in the harness: the plugin reads nothing else
  // off it, and `document.querySelector` returning it is the whole signal.
  const stopButton = { attributes: new Map() }

  const scrollArea = settings.scrollWidth === undefined ? null : {    getBoundingClientRect: () => {
      const reserved = Number.parseFloat(hostStyle.get('--dsse-monitor-reserve') ?? '0') || 0
      const width = Math.max(0, settings.scrollWidth - reserved)
      return { left: rect.left, top: rect.top, right: rect.left + width, bottom: rect.bottom, width, height: rect.height }
    },
    get clientWidth() {
      const reserved = Number.parseFloat(hostStyle.get('--dsse-monitor-reserve') ?? '0') || 0
      return Math.max(0, Math.round(settings.scrollWidth - reserved - (settings.scrollbar ?? 0)))
    },
  }

  // The host's turn rail is a <nav> inside the conversation scroll body. The
  // plugin finds it with querySelectorAll and pins an inline style on it, so the
  // fixture exposes an opt-in list of nav nodes for suites that care about the
  // rail. Nodes are plain objects with the two things forceTurnRail touches.
  const navNodes = settings.navNodes ?? []

  // The shell frame is what publishes whether the host's RIGHT column is open:
  // React writes `data-rightbar-collapsed` only while it is closed, so the
  // presence of the attribute *is* the closed state. The plugin reads it to get
  // out of the way, and the fixture models it as two plain objects so a suite
  // can flip the column without a DOM.
  //
  // It must be the right column and not the left one. `data-sidebar-collapsed`
  // describes the session list, which is open in the default layout -- binding
  // to it answered "open" on every ordinary screen and skipped this column on
  // every render, which is how the panel disappeared everywhere at once.
  //
  // `settings.sidebar === false` is a host that never renders the overlay at
  // all; that has to read as "the column is not open", because a panel that
  // closed itself over an unknown page would be hiding for a reason nobody can
  // see.
  const sidebarOpen = settings.sidebarOpen
  const shellFrame = {
    hasAttribute: (name) => {
      if (name === 'data-rightbar-collapsed') return settings.rightbarCollapsed ?? (sidebarOpen === true ? false : true)
      // The newer host also publishes its own open flag. A build that leaves
      // `data-rightbar-collapsed` in place while the column is open would read
      // as "closed" from that attribute alone, which is the squeeze the second
      // signal exists to prevent.
      if (name === 'data-dsh-header-rightbar-open') return settings.rightbarOpenFlag === true
      return false
    },
    getAttribute: (name) => (name === 'data-rightbar-collapsed' ? (sidebarOpen === true ? null : '') : null),
    parentElement: null,
  }
  const shellOverlay = settings.sidebar === false ? null : { parentElement: shellFrame }
  // The live tree has one more slot *above* the app frame (`[data-slot="root"]`).
  // It must not be chosen as the page observer's target: its direct children
  // never change. The frame is the boundary that keeps the climb on the slots
  // the page actually swaps.
  const rootSlot = { hasAttribute: (name) => name === 'data-slot', parentElement: null, children: [shellFrame], getAttribute: () => 'root' }
  shellFrame.parentElement = rootSlot
  mainSlot.parentElement = shellFrame

  const rootAttributes = new Map()
  const documentStub = {
    // The GUI can be served under a path prefix, and every request the plugin
    // makes has to resolve against the page rather than the origin. A fixture
    // without a prefix cannot tell those apart: with `baseURI` at the root,
    // `/api/x` and `api/x` resolve to the same string.
    baseURI: settings.baseURI ?? 'http://127.0.0.1:19387/',
    head: { appendChild: (node) => styles.push(node) },
    body: { attributes: new Map() },
    documentElement: {
      lang: settings.lang ?? '',
      attributes: rootAttributes,
      // `applyMonitorReserve` publishes two switches on <html>, and the CSS that
      // reads them is what makes the rail visible or not. A document element
      // without these methods makes that path dead code, which is exactly how the
      // double-subtracted reservation survived: nothing could observe the answer.
      setAttribute: (name, value) => { rootAttributes.set(name, String(value)) },
      getAttribute: (name) => rootAttributes.get(name) ?? null,
      style: {
        getPropertyValue: (name) => hostStyle.get(name) ?? '',
        setProperty: (name, value) => { hostWrites.push([name, String(value)]); hostStyle.set(name, String(value)) },
        removeProperty: (name) => hostStyle.delete(name),
      },
    },
    activeElement: null,
    // A backgrounded page is a real state the panel has to behave differently in,
    // and a stub without these made that path unreachable: the code guards on
    // `document.hidden`, so a document object lacking the field was
    // indistinguishable from a visible one and no assertion could be written.
    hidden: settings.hidden === true,
    // The badge pauses on `visibilityState === 'hidden'` rather than on
    // `hidden`, and deliberately treats "no such field" as visible: a stub or
    // an older host that never reports the state must keep its badge, not lose
    // it. Fixtures that describe a background tab set this explicitly.
    visibilityState: settings.visibilityState,
    visibilityListeners: [],
    // Every document-level listener, by type. `visibilitychange` keeps its own
    // list because existing suites drive the page state through it; the other
    // types (keydown/pointerdown) are how the card's Escape/click-away pair can
    // be exercised at all.
    listeners: {},
    addEventListener: (type, handler) => {
      const list = documentStub.listeners[type] ?? []
      list.push(handler)
      documentStub.listeners[type] = list
      if (type === 'visibilitychange') documentStub.visibilityListeners.push(handler)
    },
    removeEventListener: (type, handler) => {
      if (type === 'visibilitychange') {
        documentStub.visibilityListeners = documentStub.visibilityListeners.filter((entry) => entry !== handler)
      }
      const list = documentStub.listeners[type]
      if (list !== undefined) documentStub.listeners[type] = list.filter((entry) => entry !== handler)
    },
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    querySelector: (selector) => {
      if (selector === '[data-conversation-content]') return conversation
      if (selector === '[data-conversation-scroll]') return scrollArea
      // The stable page slot. On the live page the conversation slot is nested
      // inside it, and a page change replaces the child without touching this
      // node; the overlay uses it to notice that the conversation is gone.
      if (selector === '[data-slot="main"]') return mainSlot
      if (selector === '[data-shell-overlay]') return shellOverlay
      // The column reads the live session off the page rather than off the
      // header button's prop, so the selector has to resolve to the same
      // element the host would use. A stub that answered `null` here would
      // silently make every suite fall back to the value under test.
      if (selector === '[data-conversation-session]') return conversation
      // The composer's primary button is the only thing on the page that knows a
      // turn is running: the host swaps this attribute from `send` to `stop`
      // within half a second, while every route on our own API takes seconds to
      // answer during a turn. A stub that never answered `stop` made the whole
      // gate unreachable, which is how it shipped broken.
      if (selector === '[data-dsh-claude-control="stop"]') return settings.stop === true ? stopButton : null
      return null
    },
    querySelectorAll: (selector) => {
      if (selector === '[data-conversation-scroll] nav') return navNodes
      return []
    },
  }

  const openedResources = []
  const openedResourceOptions = []
  const openedTabs = []
  const sidebarStub = settings.sidebar === false
    ? undefined
    : {
        openResource: (address, options) => {
          if (settings.sidebarThrows === true) throw new Error('sidebarRight: nothing is on screen')
          // A host that registers no `forge-changes` type refuses the address the
          // only way it can: the open throws. That is the path the card's fallback
          // exists for, so the fixture has to be able to stage it.
          if (settings.diffThrows === true && String(address).startsWith('dsh-resource://forge-changes/') === true) {
            throw new Error('sidebarRight: unknown resource type forge-changes')
          }
          openedResources.push(address)
          openedResourceOptions.push(options)
        },
        // The browser tab is a separate capability from file preview, and it is
        // what a `web` shortcut opens. Without it the whole second injection is
        // skipped and `openBrowserTab` never binds, so a teardown that forgets
        // to release it looks identical to one that does.
        openTab: (kind, options) => {
          if (settings.sidebarThrows === true) throw new Error('sidebarRight: nothing is on screen')
          openedTabs.push({ kind, options })
        },
      }

  const ctx = {
    effect(register, label) {
      effects.push(label)
      const cleanup = register()
      // Kept, so `disposePlugin()` really runs the plugin's teardown. Discarding
      // it left the whole teardown path unexecuted by every test in this file --
      // which is how a listener that is never removed stayed invisible.
      if (typeof cleanup === 'function') ctxCleanups.push(cleanup)
      return cleanup
    },
    // Optional services only. A child context exists when the service does, and
    // its absence is what a Host without a right sidebar looks like — the plugin
    // has to load either way, which is the whole reason this is not in `inject`.
    inject(names, register) {
      injectedServices.push(names.slice())
      // Optional services only. A child context is built from whatever this
      // boot provided; a boot that provides none keeps the plugin on its
      // fallback paths, which is the shape a host without the service has.
      const child = {
        effect(inner, label) {
          effects.push(label)
          const cleanup = inner()
          // A child effect is a teardown of its own: the preview and browser-tab
          // channels are released here, not through `ctx.effect`. Returning the
          // cleanup without recording it made `disposePlugin()` look clean while
          // the injected channel stayed bound, and the mutation that drops the
          // release survived every assertion in this file.
          if (typeof cleanup === 'function') ctxCleanups.push(cleanup)
          return cleanup
        },
      }
      let provided = false
      if (names.includes('sidebarRight') && sidebarStub !== undefined) {
        child.sidebarRight = sidebarStub
        provided = true
      }
      if (names.includes('uiWorkspace') && settings.uiWorkspace !== undefined) {
        child.uiWorkspace = settings.uiWorkspace
        provided = true
      }
      // The tab registry is its own optional service: a host can preview a file
      // and register no tab types. `settings.sidebarTabs` is the registry stub; a
      // boot that omits it leaves `hasSidebarTab` undefined, which is the "no
      // registry to ask" branch (attempt the diff, fall back on a refusal).
      if (names.includes('sidebarRightTabs') && settings.sidebarTabs !== undefined) {
        child.sidebarRightTabs = settings.sidebarTabs
        provided = true
      }
      if (names.includes('jobs') && settings.jobs !== undefined) {
        child.jobs = settings.jobs
        provided = true
      }
      // The whole `uiSession` service is injected by the jobs section (for
      // `whenAccess`), not just its status child. A fixture that provides both
      // is the shape the host has: one service, two declarations.
      if (names.includes('uiSession') && settings.uiSession !== undefined) {
        child.uiSession = settings.uiSession
        provided = true
      }
      if (names.includes('uiSession.sessionStatus')) {
        const status = settings.sessionStatus ?? settings.uiSession?.sessionStatus
        if (status !== undefined) {
          child.uiSession = { ...(child.uiSession ?? {}), sessionStatus: status }
          provided = true
        }
      }
      // The session catalog carries the host's own subagent projections; the
      // section reads `child.sessions.list`, so the fixture nests it the same way.
      if (names.includes('sessions') && settings.sessions !== undefined) {
        child.sessions = settings.sessions
        provided = true
      }
      if (provided === false) return () => {}
      const dispose = register(child)
      return typeof dispose === 'function' ? dispose : () => {}
    },
    slots: {
      inject(name, register) {
        injectedNames.push(name)
        return register()
      },
      register(spec, Component) {
        registrations.push({ spec, Component })
        return () => {}
      },
    },
  }

  let captured
  // Recorded so a test can assert that every listener added is also removed.
  // A no-op stub cannot express a leak, which is why the review found the
  // resize/scroll pair untested rather than merely unasserted.
  const listeners = []
  const windowStub = {
    __ModuleLoader__: {
      load(entry) {
        captured = entry
      },
    },
    // Absent by default, exactly as in the test double the review used: the
    // clamp branch must behave when the viewport cannot be measured, and tests
    // that describe a narrow window set it explicitly.
    innerWidth: settings.innerWidth,
    // Set explicitly by the fixtures that exercise the vertical clamp. Left
    // undefined elsewhere so the "viewport cannot be measured" branch keeps being
    // exercised by everything that does not care about it.
    innerHeight: settings.innerHeight,
    addEventListener(type, handler, options) {
      listeners.push({ type, handler, options })
    },
    removeEventListener(type, handler, options) {
      const at = listeners.findIndex(
        (row) => row.type === type && row.handler === handler && row.options === options,
      )
      if (at >= 0) listeners.splice(at, 1)
    },
    // Absent unless a fixture supplies one, which is the state of a Host served
    // over plain http: navigator.clipboard lives in secure contexts only, so
    // the copy buttons must not be drawn at all. Tests that describe a clipboard
    // set this explicitly.
    navigator: settings.navigator,
  }
  // The rail observer coalesces to one pass per frame. A window without
  // `requestAnimationFrame` is a window the observer can never attach to, so the
  // suite would pass while the mechanism stayed dead: that is how a timing bug
  // survives six rounds of "fixed". The fixture drives frames by hand.
  const rafQueue = []
  let rafSeq = 0
  if (settings.requestAnimationFrame !== false) {
    windowStub.requestAnimationFrame = (callback) => {
      rafSeq += 1
      rafQueue.push({ id: rafSeq, callback })
      return rafSeq
    }
    windowStub.cancelAnimationFrame = (id) => {
      const at = rafQueue.findIndex((row) => row.id === id)
      if (at >= 0) rafQueue.splice(at, 1)
    }
  }

  const timers = []
  const routes = settings.routes ?? {}
  const fetchStub = async (url, init) => {
    const target = String(url)
    calls.push({ url: target, init })
    const path = target.replace('http://127.0.0.1:19387', '')
    // Longest prefix first: `/activity` is a prefix of `/activity-stream`, and
    // the real server matches exact paths. Insertion order would hand the
    // stream request the list payload.
    for (const [prefix, answer] of Object.entries(routes).sort((a, b) => b[0].length - a[0].length)) {
      if (path.startsWith(prefix) === false) continue
      if (answer instanceof Error) throw answer
      const payload = typeof answer === 'function' ? answer(init, target) : answer
      // A held request takes time, and the client measures that time with the
      // injected clock — `schedule()` runs after the answer arrives, so "how
      // long was the request held" is the whole input to the next delay. Making
      // the fixture advance the clock is how a test can say "this host held it
      // for the full window" without real waiting; a suite that slept 25
      // seconds per case would be neither fast nor deterministic.
      if (settings.latency !== undefined) {
        clock.at += typeof settings.latency === 'function' ? settings.latency(path) : settings.latency
      }
      return { ok: true, status: 200, json: async () => payload }
    }
    throw new Error(`no route for ${path}`)
  }

  const computed = (node) => ({
    // The default body is wide enough to leave a real gutter: 1920 body, 920
    // prose, 500 either side. A fixture with no gutter would exercise the handle
    // branch in every test and quietly never test the cards at all.
    getPropertyValue: () => settings.proseWidth ?? '920px',
    fontFamily: node === code ? settings.monoFontFamily ?? 'Host Mono' : settings.fontFamily ?? 'Host Sans',
    fontSize: settings.fontSize ?? '14px',
    lineHeight: settings.lineHeight ?? '21px',
  })

  class MutationObserverStub {
    constructor(callback) {
      this.callback = callback
      this.targets = []
      this.disconnected = false
      mutationObservers.push(this)
    }
    observe(target, options) {
      this.targets.push({ target, options })
    }
    disconnect() {
      this.disconnected = true
      this.targets = []
    }
    // Stands in for the browser delivering a mutation record. The rail observer
    // exists to react to a nav that mounts after the first measurement, and only
    // a suite can stage that ordering — nothing about a static DOM is late.
    trigger() {
      if (this.disconnected === true) return
      this.callback([], this)
    }
  }

  // The overlay spans the frame, so its width is the window's — not the
  // conversation column's. Tests that describe a narrow window must narrow both.
  const frame = settings.frame ?? { left: 0, top: 0, width: 1920, height: 1000 }
  // The frame is the default ref target. A fixture that stages a laid-out grid
  // overrides it: the grid then answers "how many rows" while every other ref
  // keeps the window-wide frame. `rect: null` already covers the one test that
  // wants no node at all, so this hook only ever adds layout facts.
  // One object, kept alive across renders, so a test can restage the cells on it
  // and fire the observer the component registered. A fresh node per boot would
  // leave the observer pointing at cells nobody can reach.
  const stagedGrid = settings.gridLayout === false ? { gridLayout: false } : { gridPerRow: settings.gridPerRow, gridCells: settings.gridCells }
  const gridNode = fakeNode({ ...frame, get gridPerRow() { return stagedGrid.gridPerRow },
    get gridCells() { return stagedGrid.gridCells }, get gridLayout() { return stagedGrid.gridLayout } })
  // The observer the component constructs, captured so a test can drive it.
  // Fresh per boot. A boot that mounts the card twice (rail and turn tail) drives
  // the same collector from both, so a suite reads "did *a* fold watcher observe
  // a grid" rather than "did exactly one".
  const gridResize = { callbacks: [], targets: [], owners: [], seen: 0, remeasured: 0, grid: undefined }
  // Swapped in by the renderer for the length of this boot. Leaving it on the
  // global would make every later boot hand its observer to this boot's
  // collector, and a suite that fired 'the' observer would fire a stranger's.
  const gridStaged = settings.gridCells !== undefined || settings.gridLayout === false
  if (gridStaged) {
    renderer.setResizeObserver(class {
      // The bundle builds four observers of this constructor (three elsewhere in the
      // plugin), so a suite that counts every construction counts strangers. The fold's
      // own re-measure is the one named callback.
      constructor(callback) {
        gridResize.seen += 1
        const own = callback.name === 'measureRows'
        gridResize.callbacks.push((entries) => {
          if (own === true) gridResize.remeasured += 1
          callback(entries)
        })
        gridResize.owners.push(own)
      }
      observe(target) { if (gridResize.owners[gridResize.owners.length - 1] === true) gridResize.targets.push(target) }
      unobserve() {}
      disconnect() {}
    })
  }
  // The overlay's geometry observer is a separate construction from the fold's.
  // Most suites never provide one, which leaves that path untested: a host that
  // replaces the conversation body is exactly where it matters, and a fixture
  // without a ResizeObserver cannot tell "re-pointed at the new node" from
  // "still watching the one the host threw away".
  const stageGeometry = settings.stageResize === true && gridStaged === false
  const geometryResize = { observers: [], targets: [], callbacks: [] }
  if (stageGeometry) {
    renderer.setResizeObserver(class {
      constructor(callback) {
        this.callback = callback
        this.targets = []
        this.disconnected = false
        geometryResize.observers.push(this)
        geometryResize.callbacks.push(callback)
      }
      observe(target) {
        this.targets.push(target)
        geometryResize.targets.push(target)
      }
      unobserve() {}
      disconnect() {
        this.disconnected = true
      }
    })
  }
  renderer.setNodeForRef(
    settings.gridCells === undefined && settings.gridLayout === undefined ? fakeNode(frame) : gridNode
  )
  // Handed to boot's return so a suite can re-lay the cells out and fire the
  // re-measure, which is the only path a width change takes.
  renderer.setStagedGrid(stagedGrid, gridResize)
  if (gridStaged) gridResize.grid = gridNode
  // Default: the trigger shares the frame node, so its rect starts at the
  // frame's left edge. Tests that care about placement set this. `triggerTop` is
  // separate because the vertical clamp only decides anything once the trigger is
  // close enough to the bottom edge that the bubble below it would overflow.
  renderer.setTriggerForRef(
    settings.triggerLeft === undefined
      ? null
      : fakeNode({ left: settings.triggerLeft, top: settings.triggerTop ?? 300, width: 40, height: 20, contains: settings.triggerContains ?? [] }),
  )


  const source = readFileSync(join(repo, 'packages', 'ui-evolve', 'lib', 'client.js'), 'utf8')
  const evaluate = new Function(
    'window',
    'document',
    'fetch',
    'getComputedStyle',
    'setInterval',
    'clearInterval',
    'setTimeout',
    'clearTimeout',
    'MutationObserver',
    'Date',
    'EventSource',
    'ResizeObserver',
    source,
  )
  // `setTimeout` is injected rather than left global because the hover grace
  // period is a real close delay: with the global timer and assertions that only
  // await microtasks, the deferred close never runs and every assertion about it
  // passes whether or not the code schedules anything. Fixtures either drive
  // these by hand or wait on the real clock.
  //
  // `setInterval` gets the same treatment for a smaller reason: a fixture that
  // wants to assert the panel's delay has to see the handle it asked for, and a
  // stub returning a constant shows the delay to nobody.
  evaluate(
    windowStub,
    documentStub,
    fetchStub,
    computed,
    (fn, ms) => {
      const handle = (settings.setInterval ?? setInterval)(fn, ms)
      timers.push({ fn, ms, handle, cleared: false })
      return handle
    },
    (handle) => {
      const row = timers.find((entry) => entry.handle === handle)
      if (row !== undefined) row.cleared = true
      ;(settings.clearInterval ?? clearInterval)(handle)
    },
    (fn, ms) => {
      // Recorded so a fixture can assert on the delay the bundle asked for, and
      // so a test can fire the callback itself instead of waiting on the clock.
      const handle = (settings.setTimeout ?? setTimeout)(fn, ms)
      timers.push({ fn, ms, handle, cleared: false })
      return handle
    },
    (handle) => {
      const row = timers.find((entry) => entry.handle === handle)
      if (row !== undefined) row.cleared = true
      ;(settings.clearTimeout ?? clearTimeout)(handle)
    },
    MutationObserverStub,
    DateStub,
    // `settings.EventSource` lets a suite boot in an environment that has no
    // `EventSource` at all. Without that switch the guard in `startStream` is
    // unobservable: every suite would hand the bundle a working stub and the
    // fallback would never be exercised, which is exactly how a guard that
    // throws on the way to the timer survives a whole mutation run.
    settings.EventSource === undefined ? EventSourceStub : settings.EventSource,
    // Only a boot that stages a grid gets a stand-in: every other suite should see
    // the environment it really has, where a card that measures nothing must not
    // start watching anything.
    gridStaged || stageGeometry ? renderer.stagedResizeObserver : undefined,
  )

  const module = captured.factory(moduleTable)

  return {
    module,
    ctx,
    // The staged grid and the observer the component built. A suite re-lays the
    // cells out on the first and fires the second, which is what a drag does.
    stagedGrid,
    gridResize,
    // The switches this boot was built with, exposed so a suite can move a
    // fact the page reports (a turn starting or ending) and re-render. Without
    // it every gate that reads the page would be fixed for the whole boot and
    // only its "on" or "off" half could ever be asserted.
    settings,
    listeners,
    registrations,
    effects,
    injectedNames,
    injectedServices,
    openedResources,
    openedResourceOptions,
    requested,
    calls,
    styles,
    timers,
    hostStyle,
    hostWrites,
    mutationObservers,
    eventSources,
    // The stream this session is watching, if the panel has opened one. Suites
    // that want to prove the panel reacts to a push rather than to a clock need
    // a handle on it, and "whichever one is open for this id" is the only stable
    // way to name it -- the panel closes and reopens as sessions change.
    streamFor(session) {
      return eventSources.find((row) => row.closed === false && row.url.includes(encodeURIComponent(session)) === true)
    },
    clock,
    document: documentStub,
    // The two switches the plugin publishes on <html>. The turn-rail one is the
    // whole answer to "is the host's rail allowed to draw", so a suite that
    // cannot read it can only test the pure function and never the wiring.
    rootAttributes,
    navNodes,
    conversation,
    // `conversation` is a snapshot of the node at boot; after a swap the page
    // holds a different object, so suites that need the current one read this.
    get liveConversation() { return conversation },
    swapConversation,
    // Mount or unmount the conversation body inside the stable page slot. The
    // page the host shows is a different question from which session is in it,
    // and only this moves the former.
    setConversationPage,
    // The conversation slot, the stable page slot above it, and the node the
    // host actually replaces inside. They are three different nodes on purpose
    // -- see the comment where they are built.
    slot,
    mainSlot,
    get contentParent() { return contentParent },
    // Present only for a boot that staged a ResizeObserver (`stageResize`).
    geometryResize,
    scrollArea,
    rafQueue,
    // One frame's worth of work: the observer schedules into this queue, so a
    // suite that never flushes it observes nothing.
    flushRaf() {
      const pending = rafQueue.splice(0, rafQueue.length)
      for (const row of pending) row.callback(0)
    },
    captured,
    renderer,
    // What the sidebar stub saw. A teardown test needs the log, not just the
    // fact that the stub existed: "no tab was ever opened" and "the channel was
    // released" are the same observation unless you can open one first.
    openedResources,
    openedTabs,
    /**
     * Run the plugin's own effect cleanup, as unloading it would.
     *
     * @returns {void}
     */
    disposePlugin() {
      while (ctxCleanups.length > 0) {
        const cleanup = ctxCleanups.pop()
        try {
          cleanup()
        } catch {
          // The host reports a failing cleanup; here it must not mask the assertion.
        }
      }
    },
    seat(name) {
      return registrations.find((row) => typeof row.spec.id === 'string' && row.spec.id.endsWith(`:${name}`))?.Component
    },
  }
}

/**
 * The routes the cards read, with envelopes shaped like the real ones.
 *
 * @returns {object} path prefix → payload.
 */
function panelRoutes() {
  return {
    '/api/ui-evolve/panel': {
      ok: true,
      data: {
        turn: 7,
        calls: 12,
        failed: 1,
        // Deliberately different from `files.length` below. The row of three
        // numbers beside the title describes the turn that ended, and `files` is
        // the whole session's work since the output card became cumulative; a
        // fixture where the two agree cannot tell the two apart.
        turnFiles: 1,
        summary: { text: 'Read three files and edited one.', model: 'p/m' },
        pendingCandidates: 2,
        skills: {
          available: true,
          skills: [
            { name: 'pdf-tools', description: 'work with pdfs', owned: true },
            { name: 'office', description: 'office files', owned: false },
          ],
        },
        mcp: [{ server: 'github', tools: 3 }],
        // Two files, one turn-file. The row beside the title describes the turn
        // that ended, so its file count must come from `turnFiles`; the output
        // card below lists the whole session's work. A fixture where the two
        // numbers agree cannot tell an implementation that reads the cumulative
        // length apart from one that reads the turn's, which is the exact
        // substitution that shipped once already.
        files: [
          { path: '/tmp/out/report.md', deliverable: true, bytes: 2048, mtimeMs: 20 },
          { path: '/tmp/out/older.md', deliverable: true, bytes: 1024, mtimeMs: 10 },
        ],
      },
    },
    // The monitor column is the only layout there is. Fixtures that want cards
    // rendered ask for it by leaving `monitorColumn` on; one block near the end
    // of this file turns it off to pin what a closed column looks like.
    '/api/ui-evolve/config': {
      ok: true,
      data: { panelSummary: true, monitorColumn: true },
    },
    '/api/ui-evolve/models': { ok: true, data: { providers: [{ provider: 'p', models: [{ id: 'm', name: 'M' }] }] } },
    '/api/ui-evolve/propose': { ok: true, data: { hinted: true } },
    '/api/ui-evolve/candidates': { ok: true, data: { candidates: [] } },
    // The activity card is mounted beside the others, so every fixture that
    // turns the column on asks this route once. An empty answer keeps the card
    // absent, which is the same rule the other cards follow.
    '/api/ui-evolve/activity': { ok: true, data: { revision: 0, items: [] } },
    '/api/ui-evolve/activity-stream': { ok: true, data: { item: {}, stream: {} } },
  }
}


// ---------------------------------------------------------------------------
// Native DSH 0.3.0+ surface (docs/47)
// ---------------------------------------------------------------------------

async function settle(turns = 12) {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve()
}

const booted = boot()
check('the bundle registers under the plugin id', booted.captured.id === '@revxz/dsh-ui-evolve', String(booted.captured.id))
check('apply is the native entry point', typeof booted.module.apply === 'function' && Array.isArray(booted.module.inject) && booted.module.inject.length === 1 && booted.module.inject[0] === 'slots', JSON.stringify(booted.module.inject))
check('the new pure helpers are exported', typeof booted.module.parseJobProgress === 'function' && typeof booted.module.jobCommandPreview === 'function' && typeof booted.module.fileBucket === 'function' && booted.module.FILE_MARKS !== undefined)
check('the old overlay helpers are gone', booted.module.panelLayout === undefined && booted.module.TOGGLE_ID === undefined && booted.module.Overlay === undefined)

{
  const M = booted.module.SLOT_MANIFEST
  check('environment rows are the five overlapping local rows at priority -10', JSON.stringify(M.environmentRows) === '["project","forge.checkout","forge.local","claude-style-computer","claude-style-preset"]' && M.environmentRowPriority === -10, JSON.stringify(M))
  check('the environment shim never hides execution or connection', M.environmentRows.includes('exec-host.execution') === false && M.environmentRows.includes('forge.connection') === false, JSON.stringify(M.environmentRows))
  check('the header capsule sits immediately right of the island', M.headerQueue.id === '@revxz/dsh-ui-evolve:queue' && M.headerQueue.order === -5, JSON.stringify(M.headerQueue))
  check('five sections lead with the workbench, keep the host activity in the middle and put files/skills after it', JSON.stringify(M.sections.map((s) => [s.id, s.order, s.label])) === '[["ui-evolve.workbench",-10,"进化工作台"],["subagents",200,"子智能体"],["background-jobs",300,"后台任务"],["ui-evolve.files",320,"产出文件"],["ui-evolve.skills",340,"技能与 MCP"]]', JSON.stringify(M.sections))
  check('the two native activity sections order between the workbench and the two lists', M.sections[0].order < 200 && M.sections[1].order < M.sections[2].order && M.sections[2].order < M.sections[3].order && M.sections[3].order < M.sections[4].order, JSON.stringify(M.sections.map((s) => s.order)))
  // The host's `activity.item.details` seats are gone: both sections now draw
  // the host's own catalog, so there is no second HoverCard overlay to keep.
  check('no activity.item.details seats remain', JSON.stringify(M.activityDetails) === '[]', JSON.stringify(M.activityDetails))
  check('turn tail, ghost and modals keep their orders', M.turnTail.order === 30 && M.inputOverlay.order === 10 && M.modals.order === 60 && M.modals.id === '@revxz/dsh-ui-evolve:modals', JSON.stringify({ turnTail: M.turnTail, inputOverlay: M.inputOverlay, modals: M.modals }))
}

{
  const instance = boot({ routes: panelRoutes(), jobs: { observe: () => {}, state: {} } })
  instance.module.apply(instance.ctx)
  const regs = instance.registrations
  const env = regs.filter((r) => r.spec.name === 'conversation.session.panel.environment.row')
  const queue = regs.find((r) => r.spec.name === 'conversation.session.header.utilities')
  const sections = regs.filter((r) => r.spec.name === 'conversation.session.panel.section')
  const details = regs.filter((r) => r.spec.name === 'conversation.session.panel.activity.item.details')
  check('the five environment rows are shadowed at priority -10', env.length === 5 && env.every((r) => r.spec.priority === -10) && JSON.stringify(env.map((r) => r.spec.id)) === '["project","forge.checkout","forge.local","claude-style-computer","claude-style-preset"]', JSON.stringify(env.map((r) => r.spec)))
  check('the header capsule is queue: order -5 and no old toggle', queue?.spec.id === '@revxz/dsh-ui-evolve:queue' && queue?.spec.order === -5 && regs.every((r) => r.spec.id !== '@revxz/dsh-ui-evolve:toggle'), JSON.stringify(queue?.spec))
  check('five native sections are registered in order', JSON.stringify(sections.map((r) => [r.spec.id, r.spec.order])) === '[["ui-evolve.workbench",-10],["subagents",200],["background-jobs",300],["ui-evolve.files",320],["ui-evolve.skills",340]]', JSON.stringify(sections.map((r) => r.spec)))
  check('the host activity detail slots are no longer registered', details.length === 0, JSON.stringify(details.map((r) => r.spec)))
  check('the modal layer is the only shell.overlay seat', regs.filter((r) => r.spec.name === 'shell.overlay').length === 1 && regs.find((r) => r.spec.name === 'shell.overlay')?.spec.id === '@revxz/dsh-ui-evolve:modals', JSON.stringify(regs.filter((r) => r.spec.name === 'shell.overlay').map((r) => r.spec)))
  check('the old panel/toggle overlay is not registered', regs.every((r) => !String(r.spec.id ?? '').includes('toggle') && r.spec.name !== 'shell.overlay.sidebar'), JSON.stringify(regs.map((r) => r.spec.id)))
}

// The first-run section order is a default, not a policy: it may run once, and
// it must never undo a reader's own drag. These pin that distinction directly
// against the exported function, because a manifest assertion cannot see it.
{
  const seed = booted.module.seedDefaultSectionOrder
  const recommended = booted.module.RECOMMENDED_SECTION_ORDER
  const mem = (init = {}) => {
    const map = new Map(Object.entries(init))
    return {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, String(value)),
      read: (key) => map.get(key),
    }
  }
  check('the recommended order is workbench, activity, lists, then context', JSON.stringify(recommended) === '["ui-evolve.workbench","subagents","shared-tasks","background-jobs","ui-evolve.files","ui-evolve.skills","change-requests","cua","dsh-context","claude-style-context","claude-style-stats","claude-style-tokens","claude-style-outputs"]', JSON.stringify(recommended))
  const empty = mem()
  check('a first run seeds the recommended order and the flag', seed(empty) === true && empty.read('dsh.sessionPanel.sectionOrder') === JSON.stringify(recommended) && empty.read('dsse.panelOrder.seeded.v1') === 'true', JSON.stringify({ order: empty.read('dsh.sessionPanel.sectionOrder'), flag: empty.read('dsse.panelOrder.seeded.v1') }))
  check('a second run is idempotent', seed(empty) === false && empty.read('dsh.sessionPanel.sectionOrder') === JSON.stringify(recommended), JSON.stringify(empty.read('dsh.sessionPanel.sectionOrder')))
  const dragged = mem({ 'dsh.sessionPanel.sectionOrder': JSON.stringify(['ui-evolve.files', 'ui-evolve.workbench']), 'dsse.panelOrder.seeded.v1': 'true' })
  check('a reader order is never overwritten after seeding', seed(dragged) === false && JSON.parse(dragged.read('dsh.sessionPanel.sectionOrder'))[0] === 'ui-evolve.files', dragged.read('dsh.sessionPanel.sectionOrder'))
  const draggedNoWorkbench = mem({ 'dsh.sessionPanel.sectionOrder': JSON.stringify(['ui-evolve.files', 'dsh-context']), 'dsse.panelOrder.seeded.v1': 'true' })
  check('the seed flag preserves an order that no longer names the workbench', seed(draggedNoWorkbench) === false && draggedNoWorkbench.read('dsh.sessionPanel.sectionOrder') === JSON.stringify(['ui-evolve.files', 'dsh-context']), draggedNoWorkbench.read('dsh.sessionPanel.sectionOrder'))
  const existing = mem({ 'dsh.sessionPanel.sectionOrder': JSON.stringify(['ui-evolve.files', 'ui-evolve.workbench']) })
  check('an existing order that contains the workbench is kept on first seed', seed(existing) === false && JSON.parse(existing.read('dsh.sessionPanel.sectionOrder'))[0] === 'ui-evolve.files' && existing.read('dsse.panelOrder.seeded.v1') === 'true', JSON.stringify({ order: existing.read('dsh.sessionPanel.sectionOrder'), flag: existing.read('dsse.panelOrder.seeded.v1') }))
  const corrupt = mem({ 'dsh.sessionPanel.sectionOrder': '{not json' })
  check('corrupt JSON self-heals to the recommended order', seed(corrupt) === true && corrupt.read('dsh.sessionPanel.sectionOrder') === JSON.stringify(recommended) && corrupt.read('dsse.panelOrder.seeded.v1') === 'true', String(corrupt.read('dsh.sessionPanel.sectionOrder')).slice(0, 80))
  check('no storage is a quiet no-op', seed(undefined) === false && seed(null) === false)
  const refusing = { getItem: () => null, setItem: () => { throw new Error('private mode') } }
  check('a storage that refuses writes is not a crash', seed(refusing) === false)
}

// The host hides `.section.actions` on title hover (`SessionPanel.module.css:419-421`),
// so no clickable control may live there. The manifest and CSS checks below pin the
// fixes that are invisible to a component render.
{
  const source = readFileSync(join(repo, 'packages', 'ui-evolve', 'lib', 'client.js'), 'utf8')
  const cssStart = source.indexOf('const CSS = `')
  const cssEnd = source.indexOf('\n`\n', cssStart)
  const css = cssStart === -1 || cssEnd < cssStart ? '' : source.slice(cssStart, cssEnd)
  const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const cap = /\.dsse-cap\{([^}]*)\}/.exec(strippedCss)?.[1] ?? ''
  check('the capsule clips its sheen inside a 28px pill', cap.includes('overflow:hidden') && cap.includes('height:28px'), cap.slice(0, 180))
  const speed = /\.dsse-speed\{([^}]*)\}/.exec(strippedCss)?.[1] ?? ''
  check('the speed badge owns its full pill style without the old row prefix', speed.includes('font-variant-numeric:tabular-nums') && speed.includes('height:18px') && strippedCss.includes('.dsse-top-row .dsse-speed') === false, speed.slice(0, 180))
  check('the speed badge draws its pulse dot', strippedCss.includes('.dsse-speed::before{content:""') && strippedCss.includes('@keyframes dsse-speed-pulse{'), 'pulse rule missing')
  check('third-party context bodies are capped and scrollable', /\[data-session-panel-section="dsh-context"\] > div:last-child,\s*\[data-session-panel-section\^="claude-style-"\] > div:last-child\s*\{[^}]*max-height: 180px[^}]*overflow-y: auto[^}]*\}/.test(strippedCss), 'context guard missing')
  const dead = ['.dsse-col-card', '.dsse-col-top', '.dsse-top-switch', '.dsse-head-toggle', '.dsse-expand-action', '.dsse-card-meta', '.dsse-top-row']
  check('the replaced card, title and action classes are gone', dead.every((name) => strippedCss.includes(name) === false), JSON.stringify(dead.filter((name) => strippedCss.includes(name))))

  // An unclosed CSS comment silently swallows every rule after it: the parser
  // stops at the marker and the browser drops the rest of the sheet. These pin
  // the comment balance and the three rules a real regression ate.
  check('the CSS block has a comment for every opening', cssStart !== -1 && cssEnd > cssStart && (css.match(/\/\*/g) || []).length === (css.match(/\*\//g) || []).length, `${(css.match(/\/\*/g) || []).length} open vs ${(css.match(/\*\//g) || []).length} close`)
  check('stripping comments leaves the surviving rules and the removed propose selector stays gone', ['.dsse-skill-pop', '.dsse-diff'].every((selector) => strippedCss.includes(selector)) && strippedCss.includes('.dsse-top-propose') === false && strippedCss.includes('.dsse-git-refresh') === false, JSON.stringify([...['.dsse-skill-pop', '.dsse-diff'].filter((selector) => strippedCss.includes(selector) === false), ...['.dsse-top-propose', '.dsse-git-refresh'].filter((selector) => strippedCss.includes(selector) === true)]))
  check('the collapsed file list reserves seven 28px rows', /\.dsse-files\[data-open="false"\]\{[^}]*calc\(7 \* 28px \+ 6 \* 3px \+ 6px\)/.test(strippedCss), '7-row height missing')
  // Round 4: the workbench surface is a bare content container inside the
  // native section card. An inner padding box with a border, radius or shadow
  // is exactly the nested-card regression this round removes.
  check('the workbench surface is a bare, borderless content container', /\.dsse-wb-surface\{[^}]*padding:0[^}]*background:transparent[^}]*border:0[^}]*box-shadow:none[^}]*border-radius:0/.test(strippedCss) && strippedCss.includes('@keyframes dsse-act-pop-in{'), 'surface or pop-in missing')
  check('the workbench bar and section foot declare their flex floors', /\.dsse-wb-bar\{[^}]*min-height:28px[^}]*min-width:0/.test(strippedCss) && /\.dsse-sec-foot\{[^}]*min-width:0/.test(strippedCss), 'flex floor missing')

  // Round 3: the native activity rows draw their own motion. A running
  // subagent orbits, a job rings, and a determinate job fills and shimmers;
  // the workbench keeps a three-segment bar with no refresh/propose control.
  check('the activity row draws the subagent orbit and job radar ring', strippedCss.includes('animation:dsse-act-orbit 1.4s linear infinite') && strippedCss.includes('animation:dsse-act-ring 1.8s') && strippedCss.includes('@keyframes dsse-act-ring{'), 'orbit/ring missing')
  check('the determinate job fill and its shimmer are present', /\.dsse-act-bg-fill\{[^}]*transition:width/.test(strippedCss) && /\.dsse-act-bg-fill\[data-live="true"\]::before\{[^}]*animation:dsse-act-bg-shimmer 2.2s/.test(strippedCss), 'bg fill/shimmer missing')
  // Both switches are asserted separately. A single "somewhere in the sheet"
  // match let the media block pass on the strength of the attribute block's
  // rules (and vice versa), which is exactly how one of the two stops could be
  // deleted without any test noticing.
  const mediaStop = /@media \(prefers-reduced-motion: reduce\)\{\s*\.dsse-act-ico\[data-live="true"\]::after,[^\n]*\.dsse-act-bg-fill::before[^\n]*animation:none!important/.test(strippedCss)
  const attributeStop = /html\[data-dsse-reduced-motion="true"\] \.dsse-act-ico\[data-live="true"\]::after,[\s\S]*?html\[data-dsse-reduced-motion="true"\] \.dsse-act-bg-fill::before\{animation:none!important[\s\S]*?html\[data-dsse-reduced-motion="true"\] \[data-session-panel\] > \[data-session-panel-section\]\{animation:none!important/.test(strippedCss)
  check('the media query stops the orbit, ring and shimmer', mediaStop, 'media-query reduced-motion stop missing')
  check('the attribute switch stops the orbit, ring and shimmer', attributeStop, 'attribute reduced-motion stop missing')
  // Round 4: the host's own `<section data-session-panel-section>` is the card,
  // ours and every third-party one alike. These pin the exact CSS contract the
  // generation depends on: the transparent docked rail, the frosted 280px
  // overlay, one 11px surface, the section's own spotlight ::before, the drop
  // line guard, the collapsed divider and the double reduced-motion stop.
  const sectionBase = /\[data-session-panel\] > \[data-session-panel-section\]\{([^}]*)\}/.exec(strippedCss)?.[1] ?? ''
  check('the native section is the only card surface and keeps the host display', sectionBase.includes('display:') === false && sectionBase.includes('border-radius:11px') && sectionBase.includes('border:1px solid') && sectionBase.includes('background:var(--dsw-alias-bg-layer-1') && sectionBase.includes('overflow:hidden') && sectionBase.includes('position:relative'), sectionBase.slice(0, 240))
  const docked = /\[data-session-panel="docked"\]\{([^}]*)\}/.exec(strippedCss)?.[1] ?? ''
  check('the docked rail is a transparent 8px card flow', docked.includes('background:transparent') && docked.includes('box-shadow:none') && /\[data-session-panel\]\{[^}]*gap:8px/.test(strippedCss), docked.slice(0, 180))
  const overlay = /\[data-session-panel="overlay"\]\{([^}]*)\}/.exec(strippedCss)?.[1] ?? ''
  check('the 280px overlay keeps its frosted plate', overlay.includes('backdrop-filter:blur(12px)') && overlay.includes('background:color-mix('), overlay.slice(0, 220))
  const spot = /\[data-session-panel\] > \[data-session-panel-section\]::before\{([^}]*)\}/.exec(strippedCss)?.[1] ?? ''
  check('the section paints a 240px radial spotlight on its own ::before', spot.includes('radial-gradient(240px circle at var(--dsse-mx,50%) var(--dsse-my,50%)') && spot.includes('opacity:0') && spot.includes('border-radius:inherit') && strippedCss.includes('[data-session-panel] > [data-session-panel-section]:hover::before{opacity:1}'), spot.slice(0, 240))
  check('the header and body share the one rounded card', /\[data-session-panel\] > \[data-session-panel-section\] > div:first-child\{[^}]*padding:6px 10px[^}]*min-height:30px[^}]*border-bottom:1px solid/.test(strippedCss) && /\[data-session-panel\] > \[data-session-panel-section\] > div:last-child\{[^}]*padding:6px 8px/.test(strippedCss), 'header/body card split missing')
  check('the drop line survives the clipped card', strippedCss.includes('[data-session-panel] > [data-session-panel-section][data-drop-target]{overflow:visible}'), 'drop-target guard missing')
  check('a collapsed card hides its divider and keeps its radius', strippedCss.includes('[data-session-panel] > [data-session-panel-section][data-section-collapsed] > div:first-child{border-bottom-color:transparent;border-radius:10px}'), 'collapsed divider missing')
  check('a mounted git dialog drops every fixed-position containing block', strippedCss.includes('[data-session-panel="overlay"]:has(.dsse-git-layer){backdrop-filter:none}') && strippedCss.includes('[data-session-panel] > [data-session-panel-section]:has(.dsse-git-layer):hover{transform:none}'), 'git-layer guard missing')
  // The unhovered guard is the one that cancels the base 200ms transform
  // transition, so the fixed dialog is released in 0ms. Without the whole
  // declaration the transform interpolates and the dialog flashes clipped.
  check('a mounted git dialog releases the containing block at once', strippedCss.includes('[data-session-panel] > [data-session-panel-section]:has(.dsse-git-layer){overflow:visible;transform:none;transition:none}'), 'git-layer instant release missing')
  const sectionMediaStop = /@media \(prefers-reduced-motion: reduce\)\{\s*\[data-session-panel\] > \[data-session-panel-section\]\{animation:none!important;transform:none!important;transition:none!important\}\s*\[data-session-panel\] > \[data-session-panel-section\]::before\{display:none!important\}/.test(strippedCss)
  const sectionAttrStop = strippedCss.includes('html[data-dsse-reduced-motion="true"] [data-session-panel] > [data-session-panel-section]{animation:none!important;transform:none!important;transition:none!important}') && strippedCss.includes('html[data-dsse-reduced-motion="true"] [data-session-panel] > [data-session-panel-section]::before{display:none!important}')
  check('both reduced-motion switches stop the section entrance, lift and spotlight', sectionMediaStop && sectionAttrStop, JSON.stringify({ sectionMediaStop, sectionAttrStop }))

  // Round 2b: the sweep ring animates a registered angle property inside the
  // border box. A transform/rotate or an outset inset would paint outside the
  // button and drag a drop-shadow through the title row.
  check('the sweep animates an angle property, not a rotated filter', strippedCss.includes('@property --dsse-sweep-angle{') && /@keyframes dsse-qa-sweep\{to\{--dsse-sweep-angle:360deg\}\}/.test(strippedCss) && !/@keyframes dsse-qa-sweep\{[^}]*transform:rotate/.test(strippedCss) && !/dsse-qa-sweep[^}]*filter:drop-shadow/.test(strippedCss), 'sweep drift')
  const sweep = /\.dsse-qa-expand\[data-sweep="true"\]::before\{([^}]*)\}/.exec(strippedCss)?.[1] ?? ''
  check('the sweep ring is inset on the border box', sweep.includes('inset:0') && sweep.includes('inset:-2px') === false && sweep.includes('animation:dsse-qa-sweep'), sweep.slice(0, 160))
  check('reduced motion keeps a static ring', /@media \(prefers-reduced-motion: reduce\)\{\.dsse-qa-expand\[data-sweep="true"\]::before\{animation:none\}\}/.test(strippedCss) && strippedCss.includes('html[data-dsse-reduced-motion="true"] .dsse-qa-expand[data-sweep="true"]::before{animation:none}'), 'reduced-motion stop missing')
  check('the git menu is icon-sized with no heavy border', /\.dsse-git-menu\{[^}]*margin-left:0/.test(strippedCss) && /\.dsse-git-menu button\{[^}]*border-color:transparent/.test(strippedCss) && strippedCss.includes('.dsse-wb-surface .dsse-git-pill[data-tone="neutral"]{background:'), 'git menu styling')
  check('the git body starts tight and the row menu fits its content', /\.dsse-wb-surface \.dsse-git\{[^}]*margin-top:0[^}]*padding-top:6px/.test(strippedCss) && /\.dsse-row-menu\{[^}]*width:fit-content/.test(strippedCss), 'git/row menu spacing')
}

{
  // The delegated spotlight: one document-level pointermove listener has to
  // reach the host's own sections, including third-party ones we never render.
  // These exercise the exported function directly so the two lifecycle guards
  // (reduced-motion short circuit and teardown) have a test that fails without
  // them, rather than only a CSS assertion.
  const attach = booted.module.attachPanelSpotlight
  const makeDoc = (initial = {}) => {
    const attributes = new Map(Object.entries(initial))
    const listeners = {}
    const doc = {
      listeners,
      documentElement: {
        getAttribute: (name) => attributes.get(name) ?? null,
        setAttribute: (name, value) => attributes.set(name, String(value)),
      },
      addEventListener(type, handler) {
       ;(listeners[type] ??= []).push(handler)
      },
      removeEventListener(type, handler) {
        listeners[type] = (listeners[type] ?? []).filter((entry) => entry !== handler)
      },
    }
    const emit = (target, clientX = 0, clientY = 0) => {
      for (const handler of (listeners.pointermove ?? []).slice()) handler({ target, clientX, clientY })
    }
    return { doc, attributes, emit }
  }
  const makeSection = (id, left, top) => ({
    id,
    writes: [],
    style: {
      setProperty(name, value) {
        this.owner.writes.push([name, value])
      },
    },
    getBoundingClientRect: () => ({ left, top, width: 300, height: 120 }),
  })
  // Wire the writer back to its own record. Keeping the array off `style`
  // makes the assertion read as [property, value] pairs only.
  const section = (id, left, top) => {
    const node = makeSection(id, left, top)
    node.style.owner = node
    return node
  }
  const hit = (node) => ({ closest: (selector) => (selector === '[data-session-panel] > [data-session-panel-section]' ? node : null) })

  const live = makeDoc()
  const off = attach(live.doc)
  check('one delegated pointermove listener is installed', (live.doc.listeners.pointermove ?? []).length === 1, JSON.stringify(live.doc.listeners))
  const ours = section('ui-evolve.workbench', 10, 20)
  live.emit(hit(ours), 42, 55)
  const thirdParty = section('dsh-context', 100, 200)
  live.emit(hit(thirdParty), 130, 260)
  check('the spotlight writes integer section pixels for our and third-party sections', JSON.stringify(ours.writes) === '[["--dsse-mx","32px"],["--dsse-my","35px"]]' && JSON.stringify(thirdParty.writes) === '[["--dsse-mx","30px"],["--dsse-my","60px"]]', JSON.stringify({ ours: ours.writes, thirdParty: thirdParty.writes }))

  const before = ours.writes.length + thirdParty.writes.length
  live.emit({ closest: () => null }, 42, 55)
  live.emit(null, 42, 55)
  check('a pointer outside every section writes nothing', ours.writes.length + thirdParty.writes.length === before, JSON.stringify({ ours: ours.writes.length, thirdParty: thirdParty.writes.length }))

  // Anchor A: this is the reduced-motion guard inside the handler. Attaching
  // while quiet never installs a listener at all, so only a switch flipped
  // after attach can tell the handler-level guard from the attach-level one.
  live.attributes.set('data-dsse-reduced-motion', 'true')
  live.emit(hit(ours), 200, 200)
  check('the reduced-motion switch stops the handler from writing', ours.writes.length + thirdParty.writes.length === before, JSON.stringify(ours.writes))

  // Anchor B: the teardown has to remove the listener, not just return.
  off()
  check('the returned teardown removes the delegated listener', (live.doc.listeners.pointermove ?? []).length === 0, JSON.stringify(live.doc.listeners))
  live.emit(hit(ours), 250, 250)
  check('a removed listener no longer writes', ours.writes.length + thirdParty.writes.length === before, JSON.stringify(ours.writes))

  const preQuiet = makeDoc({ 'data-dsse-reduced-motion': 'true' })
  attach(preQuiet.doc)
  check('a quiet document never installs the listener', (preQuiet.doc.listeners.pointermove ?? []).length === 0, JSON.stringify(preQuiet.doc.listeners))
}

{
  // The plugin's own effect cleanup must release the spotlight. This runs the
  // real `apply()` path, not just the exported function, because the wiring is
  // what a forgotten `ctx.effect` return would break.
  const instance = boot({ routes: panelRoutes(), jobs: { observe: () => {}, state: {} } })
  instance.module.apply(instance.ctx)
  const installed = (instance.document.listeners.pointermove ?? []).length
  check('apply installs exactly one delegated spotlight listener', installed === 1, String(installed))
  instance.disposePlugin()
  const remaining = (instance.document.listeners.pointermove ?? []).length
  check('the plugin teardown releases the delegated spotlight listener', remaining === 0, String(remaining))
}

{
  const bucket = booted.module.fileBucket
  check('fileBucket maps the seven buckets', bucket('a.md') === 'doc' && bucket('a.xlsx') === 'sheet' && bucket('a.pptx') === 'slide' && bucket('a.html') === 'markup' && bucket('a.png') === 'image' && bucket('a.mp4') === 'video' && bucket('a.bin') === 'file', JSON.stringify(['md','xlsx','pptx','html','png','mp4','bin'].map((ext) => [ext, bucket(`a.${ext}`)])))
  check('fileBucket is case-insensitive and safe on odd names', bucket('A.PDF') === 'doc' && bucket('') === 'file' && bucket('noext') === 'file' && bucket(undefined) === 'file', JSON.stringify([bucket('A.PDF'), bucket(''), bucket('noext'), bucket(undefined)]))
  check('FILE_MARKS has one outline for every bucket', JSON.stringify(Object.keys(booted.module.FILE_MARKS).sort()) === '["doc","file","image","markup","sheet","slide","video"]', JSON.stringify(Object.keys(booted.module.FILE_MARKS)))
}

{
  const preview = booted.module.jobCommandPreview
  const long = 'x'.repeat(240)
  check('jobCommandPreview keeps a short command whole', preview('npm test') === 'npm test', preview('npm test'))
  check('jobCommandPreview truncates at 200 characters plus an ellipsis', preview(long).length === 201 && preview(long).endsWith('…') && preview(long).slice(0, 200) === long.slice(0, 200), String(preview(long).length))
  check('jobCommandPreview tolerates non-strings', preview(undefined) === '' && preview(null) === '', JSON.stringify([preview(undefined), preview(null)]))
}

{
  const parse = booted.module.parseJobProgress
  const host = parse('', '45%', 0, 1000)
  check('L1 host progress wins and carries percent', host.level === 1 && host.fraction === 0.45 && host.detail === '45%', JSON.stringify(host))
  check('L1 host progress computes an ETA from the elapsed time', host.etaMs === 1222, String(host.etaMs))
  const osc = parse('\u001b]9;4;1;50\u0007copying', '', undefined, undefined)
  check('L1 OSC 9;4 progress is parsed from the raw stream', osc.level === 1 && osc.fraction === 0.5 && osc.detail === '50%', JSON.stringify(osc))
  const fraction = parse('step 3/4 done', '', undefined, undefined)
  check('L2 fraction is parsed when there is a denominator', fraction.level === 2 && fraction.fraction === 0.75 && fraction.detail === '3/4' && fraction.label === 'step', JSON.stringify(fraction))
  const percent = parse('progress 40%', '', undefined, undefined)
  check('L2 percentage is parsed', percent.level === 2 && percent.fraction === 0.4, JSON.stringify(percent))
  const noise = parse('version v1.2.3 https://example.com 2026-12-13 HTTP 404', '', undefined, undefined)
  check('L2 noise is not mistaken for a fraction', noise.level === 3 && noise.fraction === null, JSON.stringify(noise))
  const urlNoise = parse('see https://example.com 3/4', '', undefined, undefined)
  check('a fraction inside a URL line is not progress', urlNoise.level === 3 && urlNoise.fraction === null, JSON.stringify(urlNoise))
  const noDenominator = parse('still working', '', undefined, undefined)
  check('L3 never invents a fraction', noDenominator.level === 3 && noDenominator.fraction === null && noDenominator.detail === '' && noDenominator.tail === 'still working', JSON.stringify(noDenominator))
  check('ANSI and carriage returns are stripped from the tail', parse('\u001b[31mred\u001b[0m\rlast', '', undefined, undefined).tail === 'last', JSON.stringify(parse('\u001b[31mred\u001b[0m\rlast', '', undefined, undefined)))
}


const sectionOf = (instance, id) => instance.registrations.find((row) => row.spec.id === id)?.Component

{
  const instance = boot({ routes: panelRoutes() })
  instance.module.apply(instance.ctx)
  const Workbench = sectionOf(instance, 'ui-evolve.workbench')
  check('the workbench section is registered', typeof Workbench === 'function')
  const tree = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  await settle()
  const settled = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  check('the workbench draws the turn summary from the shared store', textOf(settled).includes('Read three files and edited one'), textOf(settled).slice(0, 160))
  check('the workbench draws the three segments', textOf(settled).includes('总结') && textOf(settled).includes('快捷') && textOf(settled).includes('Git'), textOf(settled).slice(0, 200))
  check('the workbench does not draw a monitor column', firstByClass(settled, 'dsse-monitor') === undefined && firstByClass(settled, 'dsse-rail') === undefined)
}

{
  const routes = panelRoutes()
  routes['/api/ui-evolve/panel'] = {
    ok: true,
    data: {
      ...routes['/api/ui-evolve/panel'].data,
      files: [
        { path: '/work/a.md', deliverable: true, bytes: 1, mtimeMs: 1, turn: true, address: 'dsh-resource://file/session/session-a/work/a.md' },
        { path: '/work/b.xlsx', deliverable: true, bytes: 2, mtimeMs: 2, turn: true, address: 'dsh-resource://file/session/session-a/work/b.xlsx' },
        { path: '/work/c.pptx', deliverable: true, bytes: 3, mtimeMs: 3, turn: true, address: 'dsh-resource://file/session/session-a/work/c.pptx' },
        { path: '/work/d.html', deliverable: true, bytes: 4, mtimeMs: 4, turn: true, address: 'dsh-resource://file/session/session-a/work/d.html' },
        { path: '/work/e.png', deliverable: true, bytes: 5, mtimeMs: 5, turn: true, address: 'dsh-resource://file/session/session-a/work/e.png' },
        { path: '/work/f.mp4', deliverable: true, bytes: 6, mtimeMs: 6, turn: true, address: 'dsh-resource://file/session/session-a/work/f.mp4' },
        { path: '/work/g.bin', deliverable: true, bytes: 7, mtimeMs: 7, turn: true, address: 'dsh-resource://file/session/session-a/work/g.bin' },
        { path: '/work/h.csv', deliverable: true, bytes: 8, mtimeMs: 8, turn: true, address: 'dsh-resource://file/session/session-a/work/h.csv' },
      ],
    },
  }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const Files = sectionOf(instance, 'ui-evolve.files')
  const tree = await instance.renderer.deepRender(Files, { sessionId: 'session-a' })
  await settle()
  const settled = await instance.renderer.deepRender(Files, { sessionId: 'session-a' })
  check('the file section keeps the compact fold affordance at the list bottom', firstByClass(settled, 'dsse-fold-bar') !== undefined && firstByClass(settled, 'dsse-head-toggle') === undefined, textOf(settled).slice(0, 120))
  firstByClass(settled, 'dsse-fold-bar')?.props?.onClick?.()
  const opened = await instance.renderer.deepRender(Files, { sessionId: 'session-a' })
  const buckets = byClass(opened, 'dsse-fileicon').map((node) => node.props?.['data-bucket'])
  check('the file section renders all seven buckets', JSON.stringify(buckets.slice(0, 7)) === '["doc","sheet","slide","markup","image","video","file"]' && buckets.length === 8, JSON.stringify(buckets))
  check('the file section shows the this-turn group', firstByClass(opened, 'dsse-group')?.props?.['data-group'] === 'fresh', JSON.stringify(firstByClass(opened, 'dsse-group')?.props))
}

{
  const routes = panelRoutes()
  routes['/api/ui-evolve/panel'] = {
    ok: true,
    data: { turn: 0, calls: 0, failed: 0, summary: { reason: 'none' }, pendingCandidates: 0, skills: { available: true, skills: [] }, mcp: [], files: [], commands: [] },
  }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const Files = sectionOf(instance, 'ui-evolve.files')
  const tree = await instance.renderer.deepRender(Files, { sessionId: 'session-a' })
  await settle()
  check('a section with nothing delivered renders nothing for the host to hide', tree === null || tree === undefined, JSON.stringify(tree))
}

{
  const routes = panelRoutes()
  routes['/api/ui-evolve/panel'] = {
    ok: true,
    data: { turn: 0, calls: 0, failed: 0, summary: { reason: 'none' }, pendingCandidates: 0, skills: { available: true, skills: [] }, mcp: [], files: [], commands: [] },
  }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const Skills = sectionOf(instance, 'ui-evolve.skills')
  const tree = await instance.renderer.deepRender(Skills, { sessionId: 'session-a' })
  await settle()
  const settled = await instance.renderer.deepRender(Skills, { sessionId: 'session-a' })
  check('empty skills keep the archive row reachable', firstByClass(settled, 'dsse-skills-empty') !== undefined && textOf(settled).includes('暂无活跃技能 · 打开归档箱'), textOf(settled).slice(0, 160))
  check('empty skills ask for /skills zero times before the archive is opened', instance.calls.filter((row) => String(row.url).includes('/api/ui-evolve/skills') && row.init?.method !== 'POST').length === 0, JSON.stringify(instance.calls.map((row) => row.url).filter((url) => url.includes('/skills'))))
}

{
  const instance = boot({ routes: panelRoutes() })
  instance.module.apply(instance.ctx)
  const Modals = instance.seat('modals')
  const tree = await instance.renderer.deepRender(Modals, {})
  check('the modal layer renders nothing until a modal opens', tree === null || tree === undefined, JSON.stringify(tree))
  check('the modal layer is the only shell overlay seat and has no visible sidebar', firstByClass(tree, 'dsse-monitor') === undefined && firstByClass(tree, 'dsse-rail') === undefined)
}

{
  const instance = boot({ routes: panelRoutes() })
  instance.module.apply(instance.ctx)
  const Workbench = sectionOf(instance, 'ui-evolve.workbench')
  const Files = sectionOf(instance, 'ui-evolve.files')
  const Skills = sectionOf(instance, 'ui-evolve.skills')
  const AllSections = () => element('div', { children: [
    element(Workbench, { sessionId: 'session-a' }),
    element(Files, { sessionId: 'session-a' }),
    element(Skills, { sessionId: 'session-a' }),
  ] })
  await instance.renderer.deepRender(AllSections, {})
  await settle()
  check('three sections share one SSE stream for one session', instance.eventSources.filter((row) => row.closed === false).length === 1, JSON.stringify(instance.eventSources.map((row) => row.url)))
  const panelReads = instance.calls.filter((row) => String(row.url).includes('/api/ui-evolve/panel')).length
  check('three sections share one panel read', panelReads === 1, String(panelReads))
}

// ---------------------------------------------------------------------------
// Retained components: Git, skill governance, speed, error retry, queue
// ---------------------------------------------------------------------------

{
  const routes = panelRoutes()
  const base = routes['/api/ui-evolve/panel'].data
  routes['/api/ui-evolve/panel'] = { ok: true, data: { ...base, topCard: 'git' } }
  routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true, topCard: 'git', showSpeedBadge: false } }
  routes['/api/ui-evolve/git'] = { ok: true, data: {
    isRepo: true, repoName: 'demo', cwd: '/work/demo', worktree: true,
    branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1,
    counts: { dirty: 1, unstaged: 1 }, additions: 3, deletions: 1,
    files: [{ path: 'a.md', status: 'M', additions: 3, deletions: 1, address: 'dsh-resource://file/session/session-a/work/a.md', diffAddress: 'dsh-resource://forge-changes/session-a/local' }],
    commits: [{ sha: 'abc1234', subject: 'test commit', at: 1 }],
  } }
  routes['/api/ui-evolve/git/branches'] = { ok: true, data: { branches: [{ name: 'main', kind: 'local', current: true }], remotes: [] } }
  const status = { getSnapshot: () => ({ get: () => undefined }), subscribe: () => () => {} }
  const instance = boot({ routes, sessionStatus: status })
  instance.module.apply(instance.ctx)
  check('the git card declares the uiSession parent and sessionStatus together', instance.injectedServices.some((names) => JSON.stringify(names) === '["uiSession","uiSession.sessionStatus"]'), JSON.stringify(instance.injectedServices))
  const Workbench = sectionOf(instance, 'ui-evolve.workbench')
  const tree = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  await settle()
  const settled = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  check('the git card draws the repo, branch and worktree lines', firstByClass(settled, 'dsse-git') !== undefined && textOf(settled).includes('demo') && textOf(settled).includes('main') && textOf(settled).includes('Worktree') && byClass(settled, 'dsse-git-row').length >= 2, textOf(settled).slice(0, 240))
  check('the git card shows the upstream distance and change stats', textOf(settled).includes('↑2') && textOf(settled).includes('↓1') && textOf(settled).includes('+3') && textOf(settled).includes('-1'), textOf(settled).slice(0, 240))
  const branchBtn = firstByClass(settled, 'dsse-git-branch-btn')
  check('the branch name is a real control', branchBtn?.type === 'button', String(branchBtn?.type))
  for (const row of instance.timers.filter((entry) => entry.ms === 0 && entry.cleared === false)) row.fn?.()
  await settle()
  const branchesBefore = instance.calls.filter((row) => String(row.url).includes('/git/branches')).length
  check('the branch list is not read until the picker opens', branchesBefore === 0, String(branchesBefore))
  branchBtn?.props?.onClick?.()
  await settle()
  await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  const zeroTimer = instance.timers.find((row) => row.ms === 0 && row.cleared === false)
  zeroTimer?.fn?.()
  await settle()
  check('opening the branch picker reads the branch list on demand', instance.calls.some((row) => String(row.url).includes('/api/ui-evolve/git/branches')), JSON.stringify(instance.calls.map((row) => row.url).filter((url) => url.includes('/git'))))
}

{
  const routes = panelRoutes()
  const base = routes['/api/ui-evolve/panel'].data
  routes['/api/ui-evolve/panel'] = { ok: true, data: { ...base, topCard: 'git' } }
  routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true, topCard: 'git' } }
  routes['/api/ui-evolve/git'] = { ok: true, data: { isRepo: false, cwd: '/work/not-a-repo' } }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const Workbench = sectionOf(instance, 'ui-evolve.workbench')
  const tree = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  await settle()
  const settled = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  check('a non-git directory keeps its workspace name and says why', textOf(settled).includes('not-a-repo') && textOf(settled).includes('当前目录未关联 Git 仓库'), textOf(settled).slice(0, 220))
}

{
  const routes = panelRoutes()
  const base = routes['/api/ui-evolve/panel'].data
  routes['/api/ui-evolve/panel'] = { ok: true, data: { ...base, skills: { available: true, skills: [{ name: 'demo-skill', owned: true, lastUsed: 2 }] }, mcp: [] } }
  routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true } }
  routes['/api/ui-evolve/skills'] = { ok: true, data: { available: true, skills: [{ name: 'demo-skill', owned: true, description: 'demo', stage: 'active' }], archived: [], curator: null } }
  routes['/api/ui-evolve/skills/feedback'] = { ok: true, data: { ok: true } }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const Skills = sectionOf(instance, 'ui-evolve.skills')
  await instance.renderer.deepRender(Skills, { sessionId: 'session-a' })
  await settle()
  const skillTree = await instance.renderer.deepRender(Skills, { sessionId: 'session-a' })
  const pill = firstByClass(skillTree, 'dsse-pill')
  check('a skill pill is a clickable control', pill?.props?.['data-clickable'] === 'true' && typeof pill?.props?.onClick === 'function', JSON.stringify(pill?.props))
  pill?.props?.onClick?.({ currentTarget: null })
  await settle()
  const Modals = instance.seat('modals')
  const modalShell = await instance.renderer.render(Modals, {})
  let popoverNode
  walk(modalShell, (node) => {
    if (node?.component !== undefined && String(node.type).includes('SkillPopover')) popoverNode = node
  })
  const modalTree = popoverNode === undefined ? modalShell : await instance.renderer.deepRender(popoverNode.component, popoverNode.props)
  await settle()
  const pop = firstByClass(modalTree, 'dsse-skill-pop')
  check('clicking a skill opens the governance popover', pop !== undefined, textOf(modalTree).slice(0, 220))
  const useful = byClass(pop, 'dsse-skill-pop-btn').find((node) => textOf(node).includes('👍'))
  check('the popover offers useful and harmful feedback', useful !== undefined && byClass(pop, 'dsse-skill-pop-btn').some((node) => textOf(node).includes('👎')), textOf(pop).slice(0, 260))
  check('the popover offers rank, lock and archive controls', byClass(pop, 'dsse-skill-pop-btn').some((node) => textOf(node).includes('置顶')) && byClass(pop, 'dsse-skill-pop-btn').some((node) => textOf(node).includes('降权')) && byClass(pop, 'dsse-skill-pop-btn').some((node) => textOf(node).includes('锁定')) && byClass(pop, 'dsse-skill-pop-btn').some((node) => textOf(node).includes('归档')), textOf(pop).slice(0, 320))
  useful?.props?.onClick?.()
  await settle()
  check('useful feedback posts to the skill route', instance.calls.some((row) => String(row.url).includes('/skills/feedback') && row.init?.method === 'POST'), JSON.stringify(instance.calls.map((row) => `${row.init?.method ?? 'GET'} ${row.url}`).filter((line) => line.includes('/skills'))))
}

{
  const routes = panelRoutes()
  routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true, showSpeedBadge: true } }
  routes['/api/ui-evolve/speed'] = { ok: true, data: { tokens: 100, ms: 1000, tps: 100, active: true } }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const Actions = instance.registrations.find((row) => row.spec.name === 'conversation.session.panel.section.actions' && row.spec.key === 'ui-evolve.workbench')?.Component
  const tree = await instance.renderer.deepRender(Actions, { sessionId: 'session-a' })
  await settle()
  const settled = await instance.renderer.deepRender(Actions, { sessionId: 'session-a' })
  const titleButtons = byTag(settled, 'button')
  check('the workbench title actions carry the read-only speed badge and zero buttons', firstByClass(settled, 'dsse-speed') !== undefined && firstByClass(settled, 'dsse-top-propose') === undefined && firstByClass(settled, 'dsse-settings-open') === undefined && titleButtons.length === 0, `${titleButtons.length} button(s): ${textOf(settled).slice(0, 180)}`)
  check('the live speed reading schedules the fast cadence', instance.calls.some((row) => String(row.url).includes('/speed')) && instance.timers.some((row) => row.ms === 500 && row.cleared === false), JSON.stringify(instance.timers.map((row) => row.ms)))
}

// The official `.head:hover` rule hides `.actions` while the grip is visible, so
// every clickable control moved into the body. A render-level assertion on each
// of the three registered action slots is what keeps that from regressing.
{
  const routes = panelRoutes()
  routes['/api/ui-evolve/panel'] = {
    ok: true,
    data: {
      ...routes['/api/ui-evolve/panel'].data,
      files: [{ path: '/work/a.md', deliverable: true, bytes: 1, mtimeMs: 1, turn: true, address: 'dsh-resource://file/session/session-a/work/a.md' }],
    },
  }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const component = (key) => instance.registrations.find((row) => row.spec.name === 'conversation.session.panel.section.actions' && row.spec.key === key)?.Component
  const render = async (key) => {
    const Actions = component(key)
    check(`the ${key} title action slot is registered`, typeof Actions === 'function')
    await instance.renderer.deepRender(Actions, { sessionId: 'session-a' })
    await settle()
    return instance.renderer.deepRender(Actions, { sessionId: 'session-a' })
  }
  const wb = await render('ui-evolve.workbench')
  const files = await render('ui-evolve.files')
  const skills = await render('ui-evolve.skills')
  const buttons = [...byTag(wb, 'button'), ...byTag(files, 'button'), ...byTag(skills, 'button')]
  check('all three title action slots render zero buttons', buttons.length === 0, `${buttons.length} button(s)`)
  check('the file and skill title slots are read-only count pills', firstByClass(files, 'dsse-sec-badge') !== undefined && firstByClass(skills, 'dsse-sec-badge') !== undefined && firstByClass(files, 'dsse-archive-open') === undefined && firstByClass(skills, 'dsse-archive-open') === undefined, textOf(files).slice(0, 80))
}

{
  let reads = 0
  const routes = panelRoutes()
  const good = routes['/api/ui-evolve/panel']
  routes['/api/ui-evolve/panel'] = () => {
    reads += 1
    if (reads === 1) throw new Error('panel offline')
    return good
  }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const Workbench = sectionOf(instance, 'ui-evolve.workbench')
  await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  await settle()
  const failed = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  const retry = firstByClass(failed, 'dsse-error-retry')
  check('a failed workbench read offers an inline retry', retry !== undefined && textOf(retry) === '重试', textOf(failed).slice(0, 180))
  const before = reads
  retry?.props?.onClick?.()
  await settle()
  check('the inline retry asks again', reads === before + 1, `${before} -> ${reads}`)
}

{
  const instance = boot({ routes: panelRoutes() })
  instance.module.apply(instance.ctx)
  const Queue = instance.seat('queue')
  const tree = await instance.renderer.deepRender(Queue, { sessionId: 'session-a' })
  await settle()
  const settled = await instance.renderer.deepRender(Queue, { sessionId: 'session-a' })
  check('the header capsule is the candidate queue', firstByClass(settled, 'dsse-cap') !== undefined && textOf(settled).includes('建议'), textOf(settled).slice(0, 100))
  check('the queue capsule carries the pending badge', firstByClass(settled, 'dsse-count') !== undefined && textOf(firstByClass(settled, 'dsse-count')) === '2', textOf(settled).slice(0, 100))
}

// ---------------------------------------------------------------------------
// D2: suggestions, ghost adoption gate, speed visibility, git write/review
// ---------------------------------------------------------------------------

{
  const routes = panelRoutes()
  routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true, panelSuggestions: true, suggestSurface: 'both' } }
  routes['/api/ui-evolve/suggestions'] = { ok: true, data: { enabled: true, busy: false, items: ['first prompt', 'second prompt'] } }
  const inputActions = { setDraft: (text) => { inputActions.draft = text }, persistDraft: () => { inputActions.persisted = true }, submit: () => { inputActions.submitted = true } }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const Chips = instance.seat('suggestions')
  const props = { sessionId: 'session-a', useInput: () => ({ draft: '', phase: 'plain', attachmentIds: [] }), inputActions }
  await instance.renderer.deepRender(Chips, props)
  await settle(20)
  const tree = await instance.renderer.deepRender(Chips, props)
  const row = firstByClass(tree, 'dsse-suggest')
  check('the suggestion row loads and draws the offers', row?.props?.['data-shown'] === 'true' && byClass(tree, 'dsse-suggest-item').length === 2, textOf(tree).slice(0, 160))
  const chip = byClass(tree, 'dsse-suggest-item')[0]
  check('a chip is armed on an empty resting composer', chip?.props?.['data-armed'] === 'true', JSON.stringify(chip?.props))
  chip?.props?.onClick?.({ currentTarget: null })
  await settle()
  check('clicking a chip seeds and submits the prompt', inputActions.draft === 'first prompt' && inputActions.persisted === true && inputActions.submitted === true, JSON.stringify(inputActions))
  inputActions.draft = ''
  inputActions.submitted = false
  const typedProps = { ...props, useInput: () => ({ draft: 'half written', phase: 'plain', attachmentIds: [] }) }
  const typedTree = await instance.renderer.deepRender(Chips, typedProps)
  const typedChip = byClass(typedTree, 'dsse-suggest-item')[0]
  check('a chip is not armed over a non-empty draft', typedChip?.props?.['data-armed'] === 'false', JSON.stringify(typedChip?.props))
  typedChip?.props?.onClick?.({ currentTarget: null })
  await settle()
  check('a click on a blocked chip writes nothing', inputActions.draft === '', JSON.stringify(inputActions))
}

{
  const routes = panelRoutes()
  routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true, panelSuggestions: true, suggestSurface: 'both' } }
  routes['/api/ui-evolve/suggestions'] = { ok: true, data: { enabled: true, busy: false, items: ['ghost prompt'] } }
  const inputActions = { setDraft: (text) => { inputActions.draft = text }, persistDraft: () => {}, submit: () => { inputActions.submitted = true } }
  const placeholder = { getBoundingClientRect: () => ({ left: 10, top: 20, right: 200, bottom: 40, width: 190, height: 20 }), setAttribute: () => {} }
  const keyListeners = []
  const card = {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 80, width: 400, height: 80 }),
    querySelector: () => placeholder,
    addEventListener: (type, handler) => { if (type === 'keydown') keyListeners.push(handler) },
    removeEventListener: () => {},
  }
  const overlay = { parentElement: card }
  const node = { ...fakeNode({ left: 0, top: 0, width: 400, height: 80 }), closest: () => overlay }
  for (const draft of ['', 'half written']) {
    const instance = boot({ routes })
    instance.module.apply(instance.ctx)
    instance.renderer.setNodeForRef(node)
    const Ghost = instance.seat('ghost')
    const props = { sessionId: 'session-a', useInput: () => ({ draft, phase: 'plain', attachmentIds: [] }), inputActions }
    await instance.renderer.deepRender(Ghost, props)
    await settle(20)
    const tree = await instance.renderer.deepRender(Ghost, props)
    if (draft === '') {
      check('the ghost appears over an empty resting composer', firstByClass(tree, 'dsse-ghost')?.props?.['data-shown'] === 'true', textOf(tree).slice(0, 120))
      const handler = keyListeners[keyListeners.length - 1]
      let prevented = false
      handler?.({ key: 'Tab', shiftKey: false, defaultPrevented: false, preventDefault: () => { prevented = true }, stopPropagation: () => {} })
      check('Tab adopts the ghost into the draft', inputActions.draft === 'ghost prompt' && prevented === true, JSON.stringify(inputActions))
      inputActions.draft = ''
      handler?.({ key: 'ArrowRight', shiftKey: false, defaultPrevented: false, preventDefault: () => { prevented = true }, stopPropagation: () => {} })
      check('ArrowRight adopts the ghost too', inputActions.draft === 'ghost prompt', JSON.stringify(inputActions))
    } else {
      check('a non-empty draft suppresses the ghost', firstByClass(tree, 'dsse-ghost')?.props?.['data-shown'] === 'false', textOf(tree).slice(0, 120))
      const handler = keyListeners[keyListeners.length - 1]
      inputActions.draft = ''
      handler?.({ key: 'Tab', shiftKey: false, defaultPrevented: false, preventDefault: () => {}, stopPropagation: () => {} })
      check('a suppressed ghost does not steal Tab', inputActions.draft === '', JSON.stringify(inputActions))
    }
  }
}

{
  const routes = panelRoutes()
  routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true, showSpeedBadge: true } }
  routes['/api/ui-evolve/speed'] = { ok: true, data: { tokens: 100, ms: 1000, tps: 100, active: true } }
  const instance = boot({ routes, visibilityState: 'hidden' })
  instance.module.apply(instance.ctx)
  const Actions = instance.registrations.find((row) => row.spec.name === 'conversation.session.panel.section.actions' && row.spec.key === 'ui-evolve.workbench')?.Component
  await instance.renderer.deepRender(Actions, { sessionId: 'session-a' })
  await settle()
  check('a hidden page does not poll /speed on mount', instance.calls.some((row) => String(row.url).includes('/speed')) === false, JSON.stringify(instance.calls.map((row) => row.url)))
  instance.document.visibilityState = 'visible'
  for (const handler of instance.document.visibilityListeners.slice()) handler()
  await settle()
  check('coming back to the page resumes the speed read', instance.calls.some((row) => String(row.url).includes('/speed')) === true, JSON.stringify(instance.calls.map((row) => row.url)))
}

{
  const routes = panelRoutes()
  const base = routes['/api/ui-evolve/panel'].data
  routes['/api/ui-evolve/panel'] = { ok: true, data: { ...base, topCard: 'git' } }
  routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true, topCard: 'git' } }
  routes['/api/ui-evolve/git'] = { ok: true, data: { isRepo: true, repoName: 'demo', cwd: '/work/demo', branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0, counts: { dirty: 1 }, additions: 1, deletions: 0, files: [], commits: [] } }
  routes['/api/ui-evolve/git/review'] = { ok: true, data: { childId: 'session-child', uri: 'dsh://child', address: 'dsh://child' } }
  const statusCalls = []
  const status = {
    getSnapshot: () => ({ get: (id) => { statusCalls.push(['get', id]); return undefined } }),
    subscribe: (listener) => { statusCalls.push(['subscribe', typeof listener]); return () => {} },
  }
  const instance = boot({ routes, sessionStatus: status })
  instance.module.apply(instance.ctx)
  const Workbench = sectionOf(instance, 'ui-evolve.workbench')
  await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  await settle()
  const tree = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  const reviewButton = byClass(tree, 'dsse-git-act').find((node) => textOf(node).includes('AI 自审'))
  check('the git card offers AI self-review', reviewButton !== undefined, textOf(tree).slice(0, 240))
  reviewButton?.props?.onClick?.()
  await settle()
  const panelTree = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  const confirm = byClass(panelTree, 'dsse-git-primary')[0]
  check('AI self-review asks for confirmation before spending tokens', confirm !== undefined && textOf(panelTree).includes('确认并派发'), textOf(panelTree).slice(0, 260))
  confirm?.props?.onClick?.()
  await settle()
  await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  await settle()
  check('confirming AI self-review posts the review route', instance.calls.some((row) => String(row.url).includes('/git/review') && row.init?.method === 'POST'), JSON.stringify(instance.calls.map((row) => `${row.init?.method ?? 'GET'} ${row.url}`).filter((line) => line.includes('/git'))))
  const reviewTimer = instance.timers.find((row) => row.ms === 1200 && row.cleared === false)
  reviewTimer?.fn?.()
  await settle()
  check('the review child is tracked through uiSession.sessionStatus', statusCalls.some((row) => row[0] === 'get' && row[1] === 'session-child') && statusCalls.some((row) => row[0] === 'subscribe'), JSON.stringify(statusCalls))
}

{
  const routes = panelRoutes()
  const base = routes['/api/ui-evolve/panel'].data
  routes['/api/ui-evolve/panel'] = { ok: true, data: { ...base, topCard: 'git' } }
  routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true, topCard: 'git' } }
  routes['/api/ui-evolve/git'] = { ok: true, data: { isRepo: true, repoName: 'demo', cwd: '/work/demo', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, counts: { dirty: 2 }, additions: 2, deletions: 1, files: [], commits: [] } }
  routes['/api/ui-evolve/git/branches'] = { ok: true, data: { locals: [{ name: 'main', current: true }, { name: 'feature', current: false }], remotes: [] } }
  const checkouts = []
  routes['/api/ui-evolve/git/checkout'] = (init) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    checkouts.push(body)
    return checkouts.length === 1 ? { ok: true, data: { ok: false, code: 'DIRTY_WORKTREE', error: 'dirty worktree' } } : { ok: true, data: { ok: true, branch: 'feature' } }
  }
  routes['/api/ui-evolve/git/commit'] = { ok: true, data: { ok: true } }
  routes['/api/ui-evolve/git/push'] = { ok: true, data: { ok: true } }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const Workbench = sectionOf(instance, 'ui-evolve.workbench')
  await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  await settle()
  let tree = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  firstByClass(tree, 'dsse-git-branch-btn')?.props?.onClick?.()
  await settle()
  await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  const zero = instance.timers.find((row) => row.ms === 0 && row.cleared === false)
  zero?.fn?.()
  await settle()
  tree = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  const row = byClass(tree, 'dsse-git-branch-row').find((node) => textOf(node).includes('feature'))
  check('the branch picker lists a non-current branch', row !== undefined, textOf(tree).slice(0, 240))
  row?.props?.onClick?.()
  await settle()
  tree = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  check('a dirty worktree asks before switching', textOf(tree).includes('工作区有未提交的改动') || byClass(tree, 'dsse-git-primary').length > 0, textOf(tree).slice(0, 260))
  const confirm = byClass(tree, 'dsse-git-primary')[0]
  confirm?.props?.onClick?.()
  await settle()
  check('the confirmed switch preserves the dirty worktree', checkouts.length === 2 && checkouts[1]?.preserveChanges === true && checkouts[1]?.name === 'feature', JSON.stringify(checkouts))

  const commitButton = byClass(tree, 'dsse-git-act').find((node) => textOf(node).includes('提交或推送'))
  commitButton?.props?.onClick?.()
  await settle()
  tree = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  const commitPrimary = byClass(tree, 'dsse-git-primary').find((node) => textOf(node).trim() === '提交')
  commitPrimary?.props?.onClick?.()
  await settle()
  check('confirming a commit posts /git/commit', instance.calls.some((row) => String(row.url).includes('/git/commit') && row.init?.method === 'POST'), JSON.stringify(instance.calls.map((row) => `${row.init?.method ?? 'GET'} ${row.url}`).filter((line) => line.includes('/git'))))
}

{
  const routes = panelRoutes()
  const base = routes['/api/ui-evolve/panel'].data
  routes['/api/ui-evolve/panel'] = { ok: true, data: { ...base, topCard: 'git' } }
  routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true, topCard: 'git' } }
  routes['/api/ui-evolve/git'] = { ok: true, data: { isRepo: true, repoName: 'demo', cwd: '/work/demo', branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0, counts: { dirty: 0 }, files: [], commits: [] } }
  routes['/api/ui-evolve/git/push'] = { ok: true, data: { ok: true } }
  const instance = boot({ routes })
  instance.module.apply(instance.ctx)
  const Workbench = sectionOf(instance, 'ui-evolve.workbench')
  await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  await settle()
  const tree = await instance.renderer.deepRender(Workbench, { sessionId: 'session-a' })
  const pushButton = byClass(tree, 'dsse-git-act').find((node) => textOf(node).includes('推送 1 个提交'))
  check('a clean branch ahead offers push', pushButton !== undefined, textOf(tree).slice(0, 220))
  pushButton?.props?.onClick?.()
  await settle()
  check('pushing posts /git/push', instance.calls.some((row) => String(row.url).includes('/git/push') && row.init?.method === 'POST'), JSON.stringify(instance.calls.map((row) => `${row.init?.method ?? 'GET'} ${row.url}`).filter((line) => line.includes('/git'))))
}

// ---------------------------------------------------------------------------
// Round 3: the native activity sections read the host's own catalogs
// ---------------------------------------------------------------------------

/**
 * The host's session catalog, shaped the way the official subagent client reads
 * it: every direct child is a projection under its parent id, and the summary
 * carries its timing and format status.
 *
 * @param {number} now - epoch milliseconds.
 * @param {object[]} [entries] - the parent's catalog; empty by default.
 * @param {object} [summaries] - summaries by child id.
 * @returns {object} the snapshot.
 */
function sessionSnapshot(now, entries = [], summaries = {}) {
  return {
    projectionsBySession: { 'session-a': { values: { subagentCatalog: entries } } },
    byId: summaries,
  }
}

/**
 * A `sessions` service whose `list` answers one snapshot.
 *
 * @param {object} snapshot - the snapshot.
 * @returns {object} the service.
 */
function sessionsService(snapshot) {
  return { list: { getSnapshot: () => snapshot, subscribe: () => () => {} } }
}

/**
 * A `jobs` service with one roster, recording observations and kills.
 *
 * @param {object} state - `{ rows, observed }`.
 * @param {object[]} log - the mutation log: `['watch'|'observe'|'release'|'kill', id]`.
 * @param {object} [hooks] - `onSubscribe(notify)`, so a fixture can push a
 *   roster change the way the host's own store does.
 * @returns {object} the service.
 */
function jobsService(state, log, hooks = {}) {
  return {
    state: {
      getSnapshot: () => state,
      subscribe: (notify) => {
        hooks.onSubscribe?.(notify)
        return () => {}
      },
    },
    watchRows: (sessionId) => {
      log.push(['watch', sessionId])
      return () => log.push(['release', 'watch'])
    },
    observe: (sessionId, id) => {
      log.push(['observe', id])
      return () => log.push(['release', id])
    },
    kill: (sessionId, id) => {
      log.push(['kill', id])
      return Promise.resolve({ ok: true })
    },
  }
}

{
  const now = Date.now()
  const entry = { id: 'child-1', mode: 'continuable', name: 'helper', label: 'Helper', createdAt: now - 5000 }
  const summary = {
    title: 'Helper',
    projectionValues: { subagentTiming: { lastTurnCompleted: false, active: { since: now - 5000 } } },
  }
  const snapshot = sessionSnapshot(now, [entry], { 'child-1': summary })
  const statuses = { getSnapshot: () => ({ get: (id) => (id === 'child-1' ? { running: true } : undefined) }) }
  const opened = []
  const instance = boot({
    routes: {
      ...panelRoutes(),
      '/api/ui-evolve/subagent-preview': { ok: true, data: { available: false, live: false, text: '' } },
    },
    sessions: sessionsService(snapshot),
    uiSession: { sessionStatus: statuses },
    uiWorkspace: { openSession: (address) => opened.push(address) },
  })
  instance.module.apply(instance.ctx)
  const Subagents = sectionOf(instance, 'subagents')
  let tree = await instance.renderer.deepRender(Subagents, { sessionId: 'session-a' })

  check('the subagent section draws one row from the host catalog', byClass(tree, 'dsse-act-row').length === 1 && textOf(tree).includes('Helper'), textOf(tree).slice(0, 160))
  check('the subagent section draws no inner card or spotlight wrapper', byClass(tree, 'dsse-card').length === 0 && byClass(tree, 'dsse-spot').length === 0, JSON.stringify({ card: byClass(tree, 'dsse-card').length, spot: byClass(tree, 'dsse-spot').length }))
  check('an idle subagent row issues no preview request', instance.calls.filter((row) => String(row.url).includes('/subagent-preview')).length === 0, JSON.stringify(instance.calls.map((row) => row.url).filter((url) => url.includes('/subagent-preview'))))

  const row = firstByClass(tree, 'dsse-act-row')
  row?.props?.onClick?.({ currentTarget: row })
  check('clicking a subagent row opens the workspace session', opened.length === 1 && opened[0]?.childSessionId === 'child-1' && opened[0]?.parentSessionId === 'session-a' && opened[0]?.mode === 'continuable', JSON.stringify(opened))

  const aside = firstByClass(tree, 'dsse-act-aside-btn')
  aside?.props?.onClick?.({ stopPropagation: () => {} })
  check('the aside button opens the subagent chat resource', instance.openedResources.some((address) => address === 'dsh-resource://subagentchat/session/child-1?parent=session-a&mode=continuable'), JSON.stringify(instance.openedResources))

  row?.props?.onPointerEnter?.({ pointerType: 'mouse' })
  await new Promise((resolve) => setTimeout(resolve, 220))
  await settle()
  const Modals = sectionOf(instance, '@revxz/dsh-ui-evolve:modals')
  let popoverTree = await instance.renderer.deepRender(Modals, {})
  const previews = () => instance.calls.filter((callRow) => String(callRow.url).includes('/subagent-preview'))
  check('hovering a subagent row draws its popover with exactly one preview request', byClass(popoverTree, 'dsse-act-popover').length === 1 && previews().length === 1, `${byClass(popoverTree, 'dsse-act-popover').length} popovers, ${previews().length} previews`)

  const pin = byClass(popoverTree, 'dsse-act-pop-ico').find((node) => node.props?.title === '钉住')
  pin?.props?.onClick?.()
  row?.props?.onPointerLeave?.({ pointerType: 'mouse' })
  await new Promise((resolve) => setTimeout(resolve, 220))
  await settle()
  popoverTree = await instance.renderer.deepRender(Modals, {})
  check('a pinned popover survives the pointer leaving and does not ask again', byClass(popoverTree, 'dsse-act-popover').length === 1 && previews().length === 1, `${byClass(popoverTree, 'dsse-act-popover').length} popovers, ${previews().length} previews`)
}

{
  // Nothing to show is nothing to draw — the host hides an empty section body,
  // so returning a zero-row card would leave a blank native seat on screen.
  const instance = boot({
    routes: panelRoutes(),
    sessions: sessionsService(sessionSnapshot(Date.now())),
    jobs: jobsService({ rows: {}, observed: {} }, []),
    uiSession: { sessionStatus: { getSnapshot: () => ({ get: () => undefined }) } },
  })
  instance.module.apply(instance.ctx)
  const subagents = sectionOf(instance, 'subagents')
  const jobs = sectionOf(instance, 'background-jobs')
  const emptySubagents = await instance.renderer.deepRender(subagents, { sessionId: 'session-a' })
  const emptyJobs = await instance.renderer.deepRender(jobs, { sessionId: 'session-a' })
  check('zero subagents and zero jobs render no card at all', emptySubagents === null && emptyJobs === null, JSON.stringify({ subagents: emptySubagents === null, jobs: emptyJobs === null }))
}

{
  const now = Date.now()
  const log = []
  const state = {
    rows: {
      'session-a': [
        { id: 'job-1', label: 'npm test', status: 'running', startedAt: now - 4000 },
        { id: 'job-2', label: 'build', status: 'succeeded', startedAt: now - 9000, finishedAt: now - 5000 },
      ],
    },
    observed: { 'job-1': { text: 'step 3/4' } },
  }
  // The host pushes a roster change through the store's subscribe callback.
  // Keeping that handle lets the fixture settle the job *without unmounting*,
  // which is the only shape in which the live-key effect cleanup can be told
  // apart from the unmount cleanup.
  let repaint = null
  const instance = boot({
    routes: panelRoutes(),
    jobs: jobsService(state, log, { onSubscribe: (notify) => { repaint = notify } }),
    uiSession: {
      sessionStatus: { getSnapshot: () => ({ get: () => undefined }) },
      whenAccess: (sessionId, permission, register) => {
        const off = register()
        return typeof off === 'function' ? off : () => {}
      },
    },
  })
  instance.module.apply(instance.ctx)
  const Jobs = sectionOf(instance, 'background-jobs')
  let tree = await instance.renderer.deepRender(Jobs, { sessionId: 'session-a' })

  check('the jobs section draws both host rows', byClass(tree, 'dsse-act-row').length === 2 && textOf(tree).includes('npm test') && textOf(tree).includes('build'), textOf(tree).slice(0, 200))
  check('the jobs section watches the roster and observes only the running job', log.filter((row) => row[0] === 'watch').length === 1 && JSON.stringify(log.filter((row) => row[0] === 'observe')) === '[["observe","job-1"]]', JSON.stringify(log))
  check('a determinate job draws the fill bar', byClass(tree, 'dsse-act-bg-fill').length === 1 && byClass(tree, 'dsse-act-bg-fill')[0]?.props?.style?.width === '75%', JSON.stringify(byClass(tree, 'dsse-act-bg-fill').map((node) => node.props.style)))
  const metric = textOf(firstByClass(tree, 'dsse-act-row'))
  check('the running metric pairs a rate with an ETA and never repeats the percentage', /\/s · ~\d/.test(metric) && metric.includes('%') === false, metric.slice(0, 200))

  const kill = firstByClass(tree, 'dsse-act-kill')
  kill?.props?.onClick?.({ stopPropagation: () => {} })
  await settle()
  tree = await instance.renderer.deepRender(Jobs, { sessionId: 'session-a' })
  const armed = firstByClass(tree, 'dsse-act-kill')
  check('the first stop press only arms and asks the host nothing', armed?.props?.['data-armed'] === 'true' && log.filter((row) => row[0] === 'kill').length === 0, JSON.stringify({ armed: armed?.props?.['data-armed'], log }))
  armed?.props?.onClick?.({ stopPropagation: () => {} })
  await settle()
  tree = await instance.renderer.deepRender(Jobs, { sessionId: 'session-a' })
  check('the second stop press asks the host jobs service to kill the row once', JSON.stringify(log.filter((row) => row[0] === 'kill')) === '[["kill","job-1"]]', JSON.stringify(log))

  // Settle the same job in place. The section stays mounted; only the live key
  // changes, so the observation stream must be released by the effect cleanup
  // the moment the row stops moving — not later at unmount.
  state.rows['session-a'][0] = { ...state.rows['session-a'][0], status: 'completed', finishedAt: Date.now() }
  repaint?.()
  await settle()
  tree = await instance.renderer.deepRender(Jobs, { sessionId: 'session-a' })
  check('settling a job releases its observation stream while the section stays mounted', log.filter((row) => row[0] === 'release' && row[1] === 'job-1').length === 1 && log.filter((row) => row[0] === 'observe').length === 1 && log.some((row) => row[0] === 'watch'), JSON.stringify(log))

  // The harness re-runs every cleanup it ever collected, including ones React
  // already ran when a dependency changed, so a second `release job-1` here is
  // the double's doing. The behaviour under test is the roster release, and
  // the settle assertion above is the one that pins the stream release.
  instance.renderer.unmount()
  check('unmount releases the roster watch', log.filter((row) => row[0] === 'release' && row[1] === 'watch').length === 1, JSON.stringify(log))
}

{
  // docs/47 Round 3b: a finished job has nothing left to wait for. Its subline
  // carries the fixed wall-clock span the host recorded, never a count that
  // keeps growing against the render clock, and it draws no pulse. The old
  // timestamps make that distinction observable: `now - startedAt` would print
  // decades here, while the settled span stays exactly 4s.
  const startedAt = 1_000_000
  const finishedAt = startedAt + 4000
  const state = {
    rows: {
      'session-a': [
        { id: 'job-exit', label: 'npm test', status: 'completed', detail: 'exit code: 0', startedAt, finishedAt },
        { id: 'job-plain', label: 'build', status: 'completed', startedAt, finishedAt },
      ],
    },
    observed: {},
  }
  const instance = boot({ routes: panelRoutes(), jobs: jobsService(state, []) })
  instance.module.apply(instance.ctx)
  const Jobs = sectionOf(instance, 'background-jobs')
  const tree = await instance.renderer.deepRender(Jobs, { sessionId: 'session-a' })
  const [withDetail, withoutDetail] = byClass(tree, 'dsse-act-row')
  const detailSub = withDetail === undefined ? undefined : firstByClass(withDetail, 'dsse-act-sub')
  check('a finished job keeps its detail on the main row and only its fixed duration below', textOf(firstByClass(withDetail, 'dsse-act-metric')) === 'exit code: 0' && detailSub !== undefined && textOf(detailSub) === '4s', JSON.stringify({ metric: textOf(firstByClass(withDetail, 'dsse-act-metric')), sub: textOf(detailSub) }))
  check('a finished job with a detail draws no pulse', byClass(withDetail, 'dsse-act-pulse').length === 0, JSON.stringify(byClass(withDetail, 'dsse-act-pulse').length))
  check('a finished job with no detail draws no subline and no pulse', byClass(withoutDetail, 'dsse-act-sub').length === 0 && byClass(withoutDetail, 'dsse-act-pulse').length === 0, JSON.stringify({ sub: byClass(withoutDetail, 'dsse-act-sub').map((node) => textOf(node)), pulse: byClass(withoutDetail, 'dsse-act-pulse').length }))
}

{
  // Five sections, five title seats, no button in any of them: the host hides
  // `.section.actions` while the title is hovered, so a control there is
  // unclickable exactly when the pointer arrives.
  const instance = boot({
    routes: panelRoutes(),
    sessions: sessionsService(sessionSnapshot(Date.now(), [{ id: 'child-1', mode: 'one-shot', name: 'helper', createdAt: Date.now() - 2000 }], {
      'child-1': { title: 'Helper', projectionValues: { subagentTiming: { lastTurnCompleted: false, active: { since: Date.now() - 2000 } } } },
    })),
    jobs: jobsService({ rows: { 'session-a': [{ id: 'job-1', label: 'run', status: 'running', startedAt: Date.now() - 2000 }] }, observed: {} }, []),
  })
  instance.module.apply(instance.ctx)
  const actions = instance.registrations.filter((row) => row.spec.name === 'conversation.session.panel.section.actions')
  const buttons = []
  for (const row of actions) {
    const tree = await instance.renderer.deepRender(row.Component, { sessionId: 'session-a' })
    buttons.push(...byTag(tree, 'button').map((node) => row.spec.key))
  }
  check('five section action seats are registered', actions.length === 5 && JSON.stringify(actions.map((row) => row.spec.key).sort()) === '["background-jobs","subagents","ui-evolve.files","ui-evolve.skills","ui-evolve.workbench"]', JSON.stringify(actions.map((row) => row.spec.key)))
  check('no section action seat contains a button', buttons.length === 0, JSON.stringify(buttons))
}

{
  const instance = boot({
    routes: panelRoutes(),
    sessions: sessionsService(sessionSnapshot(Date.now(), [{ id: 'child-1', mode: 'one-shot', name: 'helper', createdAt: Date.now() - 2000 }], {
      'child-1': { title: 'Helper', projectionValues: { subagentTiming: { lastTurnCompleted: false, active: { since: Date.now() - 2000 } } } },
    })),
    jobs: jobsService({ rows: { 'session-a': [{ id: 'job-1', label: 'run', status: 'running', startedAt: Date.now() - 2000 }] }, observed: {} }, []),
  })
  instance.module.apply(instance.ctx)
  const ids = ['ui-evolve.workbench', 'subagents', 'background-jobs', 'ui-evolve.files', 'ui-evolve.skills']
  const nested = []
  const surfaces = []
  for (const id of ids) {
    const tree = await instance.renderer.deepRender(sectionOf(instance, id), { sessionId: 'session-a' })
    if (byClass(tree, 'dsse-card').length > 0 || byClass(tree, 'dsse-spot').length > 0) nested.push(id)
    if (byClass(tree, 'dsse-wb-surface').length > 0) surfaces.push(id)
  }
  check('no section component draws an inner card or spotlight wrapper', nested.length === 0, JSON.stringify({ nested, ids }))
  check('the workbench still renders its bare surface', JSON.stringify(surfaces) === '["ui-evolve.workbench"]', JSON.stringify(surfaces))
}

{
  // The workbench body's bar has three modes. The store's answer picks the
  // active segment; the CSS check above proves no refresh/propose button came
  // back into it.
  const modes = []
  for (const topCard of ['recap', 'quick', 'git']) {
    const routes = panelRoutes()
    const base = routes['/api/ui-evolve/panel'].data
    routes['/api/ui-evolve/panel'] = { ok: true, data: { ...base, topCard } }
    routes['/api/ui-evolve/config'] = { ok: true, data: { panelSummary: true, topCard } }
    const instance = boot({ routes })
    instance.module.apply(instance.ctx)
    const tree = await instance.renderer.deepRender(sectionOf(instance, 'ui-evolve.workbench'), { sessionId: 'session-a' })
    const seg = firstByClass(tree, 'dsse-top-seg')
    const pressed = byTag(tree, 'button').filter((node) => node.props?.['data-top'] !== undefined && node.props?.['aria-pressed'] === 'true').map((node) => node.props['data-top'])
    modes.push({ topCard, index: seg?.props?.['data-index'], pressed })
  }
  check('the workbench bar selects each of its three modes', JSON.stringify(modes) === JSON.stringify([
    { topCard: 'recap', index: '0', pressed: ['recap'] },
    { topCard: 'quick', index: '1', pressed: ['quick'] },
    { topCard: 'git', index: '2', pressed: ['git'] },
  ]), JSON.stringify(modes))
}

{
  // The pure helpers behind the rows. These boundaries are the difference
  // between "no ETA" and "0s", between a version string and 3-of-4 progress,
  // and between a log tail and the whole stream.
  const M = booted.module
  check('activityDuration keeps its scale boundaries', M.activityDuration(0) === '0s' && M.activityDuration(999) === '0s' && M.activityDuration(1000) === '1s' && M.activityDuration(61000) === '1m01s' && M.activityDuration(3661000) === '1h01m' && M.activityDuration(Number.NaN) === '0s', JSON.stringify([0, 999, 1000, 61000, 3661000, Number.NaN].map((ms) => M.activityDuration(ms))))
  check('jobLogTail strips ANSI, splits carriage returns and keeps the newest 60 lines', JSON.stringify(M.jobLogTail('\u001b[31mred\u001b[0m\rnext\n\nlast')) === '["red","next","last"]' && M.jobLogTail(Array.from({ length: 70 }, (_, index) => `line-${index}`).join('\n')).length === 60 && M.jobLogTail(undefined).length === 0, JSON.stringify(M.jobLogTail('\u001b[31mred\u001b[0m\rnext\n\nlast')))
  const counted = { level: 2, fraction: 0.75, label: 'step', detail: '3/4', etaMs: 1300, tail: '' }
  const percent = { level: 2, fraction: 0.4, label: 'progress 40%', detail: '40%', etaMs: null, tail: '' }
  check('progressWords removes the bar percentage from the words', M.progressWords(counted).left === 'step · 3/4' && M.progressWords(percent).left === 'progress' && M.progressWords(counted).right === '~1s' && M.progressWords(percent).mono === true, JSON.stringify([M.progressWords(counted), M.progressWords(percent)]))
  check('progressRate only derives a rate from a counted fraction over a real second', M.progressRate(counted, 1000, 5000) === '0.8/s' && M.progressRate(counted, 1000, 1900) === '' && M.progressRate(percent, 1000, 5000) === '' && M.progressRate({ ...counted, fraction: null }, 1000, 5000) === '', JSON.stringify([M.progressRate(counted, 1000, 5000), M.progressRate(counted, 1000, 1900), M.progressRate(percent, 1000, 5000)]))

  const instance = boot({
    routes: panelRoutes(),
    sessions: sessionsService(sessionSnapshot(Date.now(), [{ id: 'child-1', mode: 'one-shot', name: 'helper', createdAt: 1000 }], {
      'child-1': { title: 'Helper', projectionValues: { subagentTiming: { lastTurnCompleted: true, lastTurnEndedAt: 4000 } } },
    })),
  })
  instance.module.apply(instance.ctx)
  const rows = instance.module.subagentRows('session-a')
  check('subagentRows walks the host projection into one row', rows.length === 1 && rows[0].id === 'child-1' && rows[0].status === 'completed' && rows[0].modeLabel === '一次性' && rows[0].startedAt === 1000, JSON.stringify(rows))
  check('subagentRows answers empty for an unknown parent or a missing catalog', instance.module.subagentRows('session-unknown').length === 0 && booted.module.subagentRows('session-a').length === 0, JSON.stringify([instance.module.subagentRows('session-unknown'), booted.module.subagentRows('session-a')]))
}

// ---------------------------------------------------------------------------
// U1 regression: the popover's lifetime, its live clock and keyboard routing
// ---------------------------------------------------------------------------

/**
 * Boot one subagent section with a single child, open its popover by hand and
 * return the boot plus the Modals seat.
 *
 * @param {object} options - `{ now, live, startedAt, durationMs }`.
 * @returns {Promise<object>} the fixture.
 */
async function popoverFixture(options = {}) {
  const now = options.now ?? Date.now()
  const startedAt = options.startedAt ?? now - 5000
  const live = options.live !== false
  const instance = boot({
    now,
    routes: {
      ...panelRoutes(),
      '/api/ui-evolve/subagent-preview': { ok: true, data: { available: false, live: false, text: '' } },
    },
    sessions: sessionsService(sessionSnapshot(now, [{ id: 'child-1', mode: 'continuable', name: 'helper', label: 'Helper', createdAt: startedAt }], {
      'child-1': {
        title: 'Helper',
        projectionValues: {
          subagentTiming: live === true
            ? { lastTurnCompleted: false, active: { since: startedAt } }
            : { lastTurnCompleted: true, lastTurnEndedAt: now - 1000, settledMs: options.durationMs ?? 0 },
        },
      },
    })),
    uiSession: { sessionStatus: { getSnapshot: () => ({ get: (id) => (id === 'child-1' && live === true ? { running: true } : undefined) }) } },
    uiWorkspace: { openSession: () => {} },
  })
  instance.module.apply(instance.ctx)
  const Section = sectionOf(instance, 'subagents')
  let tree = await instance.renderer.deepRender(Section, { sessionId: 'session-a' })
  const row = firstByClass(tree, 'dsse-act-row')
  row?.props?.onPointerEnter?.({ pointerType: 'mouse' })
  instance.timers.find((timer) => timer.ms === 150 && timer.cleared === false)?.fn()
  await settle()
  const Modals = sectionOf(instance, '@revxz/dsh-ui-evolve:modals')
  const popover = await instance.renderer.deepRender(Modals, {})
  return { instance, Section, Modals, row, popover }
}

{
  // U1 P1 — a section that leaves, or changes session, closes the popover it
  // owns. A different kind leaving the same session must not.
  const { instance, Section, Modals } = await popoverFixture()
  let popover = await instance.renderer.deepRender(Modals, {})
  check('the U1 fixture opens one popover', byClass(popover, 'dsse-act-popover').length === 1, 'popover missing')

  const Jobs = sectionOf(instance, 'background-jobs')
  await instance.renderer.deepRender(Jobs, { sessionId: 'session-a' })
  await instance.renderer.deepRender(Jobs, { sessionId: 'session-b' })
  popover = await instance.renderer.deepRender(Modals, {})
  check('a different kind leaving the same session does not close the popover', byClass(popover, 'dsse-act-popover').length === 1, 'the job section closed a subagent preview')

  await instance.renderer.deepRender(Section, { sessionId: 'session-b' })
  popover = await instance.renderer.deepRender(Modals, {})
  check('the owning section changing session closes the popover immediately', popover === null || byClass(popover, 'dsse-act-popover').length === 0, 'popover survived the session switch')
}

{
  // U1 P1 — unmounting the owning section closes it too.
  const { instance, Modals } = await popoverFixture()
  instance.renderer.unmount()
  const popover = await instance.renderer.deepRender(Modals, {})
  check('unmounting the owning section closes the popover', popover === null || byClass(popover, 'dsse-act-popover').length === 0, 'popover survived unmount')
}

{
  // U1 P2-1 — a live popover counts from `startedAt`, and the 1s tick moves the
  // displayed duration. Fixed clock, no sleep: advancing the clock and firing
  // the interval is the whole passage of time.
  const now = 1_000_000
  const { instance, Modals } = await popoverFixture({ now, startedAt: now - 5000 })
  let popover = await instance.renderer.deepRender(Modals, {})
  let foot = textOf(firstByClass(popover, 'dsse-act-pop-foot'))
  check('a live popover starts its duration from the row startedAt', foot.includes('5s'), foot)
  instance.clock.at = now + 3000
  for (const timer of instance.timers.filter((row) => row.ms === 1000 && row.cleared === false)) timer.fn()
  await settle()
  popover = await instance.renderer.deepRender(Modals, {})
  foot = textOf(firstByClass(popover, 'dsse-act-pop-foot'))
  check('the live popover 1s tick advances the duration without a new snapshot', foot.includes('8s') && foot.includes('5s') === false, foot)
}

{
  // U1 P2-1 — a settled popover draws the finished span and arms no 1s timer.
  const now = 1_000_000
  const { instance, Modals } = await popoverFixture({ now, startedAt: now - 5000, live: false })
  const popover = await instance.renderer.deepRender(Modals, {})
  const foot = textOf(firstByClass(popover, 'dsse-act-pop-foot'))
  check('a settled popover draws the finished span and arms no live clock', foot.includes('4s') && instance.timers.filter((row) => row.ms === 1000).length === 0, JSON.stringify({ foot, timers: instance.timers.map((row) => [row.ms, row.cleared]) }))
}

{
  // U1 P2-2 — a key event that bubbled from a nested button belongs to that
  // button. The row may not swallow it or open itself.
  const now = Date.now()
  const opened = []
  const instance = boot({
    routes: panelRoutes(),
    sessions: sessionsService(sessionSnapshot(now, [{ id: 'child-1', mode: 'continuable', name: 'helper', createdAt: now - 2000 }], {
      'child-1': { title: 'Helper', projectionValues: { subagentTiming: { lastTurnCompleted: false, active: { since: now - 2000 } } } },
    })),
    uiSession: { sessionStatus: { getSnapshot: () => ({ get: () => ({ running: true }) }) } },
    uiWorkspace: { openSession: (address) => opened.push(address) },
  })
  instance.module.apply(instance.ctx)
  const tree = await instance.renderer.deepRender(sectionOf(instance, 'subagents'), { sessionId: 'session-a' })
  const row = firstByClass(tree, 'dsse-act-row')
  const nested = { tagName: 'BUTTON' }
  let prevented = 0
  row?.props?.onKeyDown?.({ key: 'Enter', target: nested, currentTarget: row, preventDefault: () => { prevented += 1 } })
  row?.props?.onKeyDown?.({ key: ' ', target: nested, currentTarget: row, preventDefault: () => { prevented += 1 } })
  check('a nested button keeps Enter and Space for itself', prevented === 0 && opened.length === 0, JSON.stringify({ prevented, opened }))
  row?.props?.onKeyDown?.({ key: 'Enter', target: row, currentTarget: row, preventDefault: () => { prevented += 1 } })
  row?.props?.onKeyDown?.({ key: 'Spacebar', target: row, currentTarget: row, preventDefault: () => { prevented += 1 } })
  check('the row itself consumes Enter and Space and opens once each', prevented === 2 && opened.length === 2 && opened.every((address) => address.childSessionId === 'child-1'), JSON.stringify({ prevented, opened }))
}

console.log(`
${passed} passed, ${failed} failed`)
for (const failure of failures) console.log(`  FAIL ${failure}`)
process.exit(failed === 0 ? 0 : 1)
