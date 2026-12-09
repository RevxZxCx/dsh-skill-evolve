/**
 * The independent Codex review subagent: one read-only child, its own context.
 *
 * ## Why a subagent and not the main conversation
 *
 * The person clicking "AI 自审" asked for a review of the working tree, not for a
 * review to be read inside the conversation that is busy with something else. A
 * review is a long, read-heavy turn whose whole output is about the diff. So this
 * module starts a **spawn** subagent — a fresh context that does not inherit the
 * parent's — and settles back into the leader only through the host's own
 * settlement notice (`delivery: 'parent'`): a short summary plus the child's
 * closing message. The `subagentchat` view and the plugin's `ActivityCard` can
 * still show the full turn, but the leader is never navigated away.
 *
 * ## The rubric is an asset, not prose in this file
 *
 * `assets/codex-review-rubric.md` is the OpenAI Codex review rubric, byte for
 * byte (`sha256 ec60e7f3…190f219f`, 95 lines). It is copied rather than
 * re-typed because the entire point of a fixed rubric is that it does not drift;
 * `test/git-review.test.mjs` asserts the digest, so a well-meaning edit fails a
 * gate instead of quietly changing what "a bug" means.
 *
 * ## What it refuses
 *
 * - No `spawn` provider that reports `inheritsParentContext !== true`: a fork
 *   would put the review back in the parent's context, which is the one thing
 *   this feature exists to avoid. It refuses instead of degrading.
 * - A clean working tree: there is nothing to review, and starting a child to
 *   discover that costs a model turn.
 * - A second concurrent review for the same conversation: the running one is
 *   returned, so a double click focuses the existing view rather than paying
 *   twice.
 *
 * @module @revxz/dsh-ui-evolve/lib/git-review
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

/** How long a review may run before its child is aborted. */
export const REVIEW_TIMEOUT_MS = 180000

/** The label every view and the activity card shows. */
export const REVIEW_LABEL = 'AI 自审'

/** The short task, verbatim from `codex-rs`'s `worktree` request template. */
export const SHORT_WORKTREE_REVIEW_PROMPT = 'Review the current code changes (staged, unstaged, and untracked files) and provide prioritized findings.'

/**
 * What the review has to look like, in the language the person reads.
 *
 * Appended to the rubric rather than mixed into it: the rubric decides *what
 * counts as a bug*, this decides *how the answer is written*. The pair is the
 * two-layer structure `docs/31` §1 describes.
 */
export const OUTPUT_LANGUAGE_ZH = [
  'Write user-facing review content in Simplified Chinese as GitHub Flavored Markdown. The guidelines above decide which issues qualify, but ignore their JSON output schema.',
  'This review runs in DeepSeek Harness, which renders that Markdown in the session. Reply with the review itself: one to three sentences for the overall verdict, then each finding as a level-3 heading, a Markdown file link, and one paragraph. Start a heading with [P0] through [P3] when you assign a priority. Write a known location as [path:start–end](path#Lstart) or [path:start–end](path#Lstart-Lend).',
  'Do not output JSON, markdown fences, or field names such as findings, overall_correctness, overall_explanation, or code_location.',
  'If there are no findings, say so. Strictly stay read-only: never modify, stage, commit, checkout, or revert repository files. For a change review, distinguish inspecting the diff from reading current files; if tests or git diff could not run, say so explicitly.',
].join('\n')

/**
 * Tools a review must not have.
 *
 * A reviewer that can write is a reviewer that can "fix" what it is reviewing,
 * which makes the diff being judged different from the diff that was read. The
 * delegation tools are refused for the same reason: a review that starts its own
 * children is no longer one bounded read.
 */
export const DENY_TOOLS = Object.freeze([
  'write',
  'edit',
  'apply_patch',
  'str_replace_editor',
  'summon_expert',
  'summon_experts',
  'list_experts',
  'list_expert_teams',
  'get_expert_team',
  'summon_expert_team',
  'subagent',
  'list_subagent_models',
  'report_turn',
  'save_shortcut',
  'propose_skill',
])

/**
 * The subset of {@link DENY_TOOLS} this host actually has registered.
 *
 * `tools.restrict({ deny })` validates every name against the host's registry and
 * throws on the first unknown one — all or nothing. Sending the full list on a
 * host that does not ship the expert / skill / delegation tools therefore
 * disabled **nothing**, leaving `write`, `edit` and `apply_patch` open. Probing
 * the child's own registry first (then the root service) keeps the list to names
 * the host knows, so the restriction actually lands.
 *
 * @param {any} scoped - the child's `agent.ctx.tools`, if any.
 * @param {any} root - the host's root `tools` service, if the route could read it.
 * @param {any} agent - the child, passed through to scoped lookups.
 * @returns {string[]|null} the deny list to send, or `null` when the host offers
 *   no way to ask which tools exist.
 */
export function restrictableDeny(scoped, root, agent) {
  let asked = false
  const known = (source, name) => {
    if (source === undefined || source === null) return undefined
    try {
      if (typeof source.registered === 'function') {
        asked = true
        return source.registered(name, agent) === true
      }
      if (typeof source.get === 'function') {
        asked = true
        const found = source.get(name, agent)
        return found !== undefined && found !== null
      }
    } catch {
      return undefined
    }
    return undefined
  }
  const deny = []
  for (const name of DENY_TOOLS) {
    const inChild = known(scoped, name)
    const inRoot = inChild === undefined ? known(root, name) : undefined
    if (inChild === true || inRoot === true) deny.push(name)
  }
  return asked === true ? deny : null
}

/** The persona section the Host's own prompt assembly reads first. */
const PERSONA_SECTION = 'deployment:persona-prefix'
const PERSONA_ORDER_NAME = 'DEPLOYMENT_PERSONA_PREFIX'

/**
 * The rubric text, from the asset.
 *
 * Read once and cached: it is a constant of the build, and a review that starts
 * while the file is momentarily unreadable (an install in progress) should not
 * produce a child with an empty rubric.
 *
 * @returns {string} the rubric.
 */
export function loadRubric() {
  return readFileSync(new URL('../assets/codex-review-rubric.md', import.meta.url), 'utf8')
}

/**
 * The change one review is asked about, at the level the guard cares about.
 *
 * @param {object} overview - what `gitOverview.read` answered.
 * @returns {boolean} whether there is something to review.
 */
export function hasSomethingToReview(overview) {
  if (overview === null || typeof overview !== 'object') return false
  if (overview.available === false || overview.isRepo !== true) return false
  return (Number(overview.counts?.dirty) || 0) > 0
}

/**
 * The address of the child conversation in the right sidebar.
 *
 * Mirrors the Host's own subagent address, which is what makes the existing
 * `openResource(uri, { kind: 'subagentchat' })` path work unchanged.
 *
 * @param {string} childId - the child session id.
 * @param {string} parentSessionId - the conversation that asked.
 * @returns {string} the address.
 */
export function reviewUri(childId, parentSessionId) {
  return `dsh-resource://subagentchat/session/${encodeURIComponent(childId)}?parent=${encodeURIComponent(parentSessionId)}&mode=spawn`
}

/**
 * The API the routes and the wiring talk to.
 */
export class GitReview {
  /**
   * @param {object} [options] - construction options.
   * @param {(...args: any[]) => any} [options.on] - the host's `ctx.on`, for the
   *   `agent/created` hook that installs the persona and the tool restrictions.
   * @param {(message: string, detail?: unknown) => void} [options.log] - diagnostics.
   * @param {() => string} [options.rubric] - rubric override, for tests.
   * @param {() => string} [options.newId] - id factory, for tests.
   * @param {number} [options.timeoutMs] - how long one review may run.
   */
  constructor(options = {}) {
    this.on = typeof options.on === 'function' ? options.on : undefined
    this.log = typeof options.log === 'function' ? options.log : () => {}
    this.rubric = typeof options.rubric === 'function' ? options.rubric : loadRubric
    this.newId = typeof options.newId === 'function' ? options.newId : () => randomUUID()
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : REVIEW_TIMEOUT_MS
    /** @type {Map<string, object>} the running review per parent conversation. */
    this.active = new Map()
  }

  /**
   * The persona the child is given: rubric first, output contract second.
   *
   * @returns {string} the persona text.
   */
  persona() {
    return `${this.rubric()}\n\n${OUTPUT_LANGUAGE_ZH}`
  }

  /**
   * Start one review, or hand back the one already running.
   *
   * @param {object} request - the start request.
   * @param {string} request.agentId - the conversation asking.
   * @param {any} request.parent - the parent agent, from `agents.get`.
   * @param {any} request.subagents - the host's `subagents` service.
   * @param {any} [request.tools] - the host's `tools` service.
   * @param {string} request.cwd - the workspace.
   * @param {(cwd: string, options: object) => Promise<object>} request.readOverview - the Git reader.
   * @param {(message: string) => void} [request.log] - diagnostics for one call.
   * @returns {Promise<object>} the result.
   */
  async start({ agentId, parent, subagents, tools, cwd, readOverview } = {}) {
    const running = this.active.get(agentId)
    if (running !== undefined) {
      // A second click is a request to look at the running review, not a request
      // to pay for a second one.
      return {
        ok: true,
        alreadyRunning: true,
        childId: running.childId,
        parentSessionId: agentId,
        mode: 'spawn',
        label: REVIEW_LABEL,
        address: running.address,
        uri: running.uri,
      }
    }
    if (typeof subagents?.startActivation !== 'function') {
      return { ok: false, code: 'SUBAGENT_UNAVAILABLE', error: '当前宿主不支持独立子代理启动接口，无法脱离主对话审查。' }
    }
    const provider = typeof subagents.getProvider === 'function' ? subagents.getProvider('spawn') : undefined
    if (provider === undefined || provider === null || typeof provider !== 'object') {
      return { ok: false, code: 'SPAWN_PROVIDER_REQUIRED', error: '宿主没有提供独立的 spawn 子代理类型，无法保证审查不占用当前上下文。' }
    }
    if (provider.inheritsParentContext === true) {
      // Refuse rather than fall back to a fork: a fork *is* the parent's context.
      return { ok: false, code: 'SPAWN_PROVIDER_REQUIRED', error: '当前 spawn 子代理会继承父上下文，已拒绝以保护主对话上下文。' }
    }
    if (parent === undefined || parent === null) {
      return { ok: false, code: 'PARENT_REQUIRED', error: '找不到当前会话的代理对象。' }
    }
    if (typeof readOverview !== 'function') {
      return { ok: false, code: 'OVERVIEW_UNAVAILABLE', error: '当前面板无法读取工作区状态。' }
    }
    let overview
    // Reserve the conversation's slot *before* the read. The read is an await,
    // and without the reservation two clicks that land during it both pass the
    // `running` check above: they pay for two children, and the second one
    // overwrites the first's record so `dispose` never sees it.
    const childId = this.newId()
    const uri = reviewUri(childId, agentId)
    const address = { parentSessionId: agentId, childSessionId: childId, mode: 'spawn' }
    const controller = new AbortController()
    // The signal only cancels the *pre-publication* phase. Once the child exists,
    // the host stops it through `activation.dispose()`; a timeout or a plugin
    // teardown that only aborts the signal leaves a review running (and billing)
    // with nobody watching it.
    let activationDispose = undefined
    // The record currently owning the slot. `kill` frees the slot as well as
    // stopping the child, so a timeout does not leave a running review that the
    // next click answers with `alreadyRunning` for ever.
    let current = null
    const kill = () => {
      clearTimeout(timer)
      try {
        controller.abort()
      } catch {
        /* already aborted */
      }
      if (current !== null && this.active.get(agentId) === current) this.active.delete(agentId)
      if (typeof activationDispose === 'function') {
        const dispose = activationDispose
        activationDispose = undefined
        try {
          Promise.resolve(dispose()).catch(() => {})
        } catch {
          /* the host's own cleanup is best effort */
        }
      }
    }
    const timer = setTimeout(kill, this.timeoutMs)
    if (typeof timer?.unref === 'function') timer.unref()
    const reserved = {
      childId,
      uri,
      address,
      startedAt: Date.now(),
      controller,
      starting: true,
      dispose: kill,
    }
    current = reserved
    this.active.set(agentId, reserved)
    const release = () => {
      if (this.active.get(agentId) === reserved) this.active.delete(agentId)
      clearTimeout(timer)
    }
    try {
      overview = await readOverview(cwd, { force: true })
    } catch (error) {
      release()
      return { ok: false, code: 'OVERVIEW_UNAVAILABLE', error: `读取工作区状态失败：${error?.message ?? error}` }
    }
    if (hasSomethingToReview(overview) === false) {
      release()
      return {
        ok: false,
        code: overview?.isRepo === false ? 'NOT_A_REPO' : 'NOTHING_TO_REVIEW',
        error: overview?.isRepo === false ? '当前目录不是 Git 仓库。' : '当前工作区没有未提交的变更可供审查。',
      }
    }

    // The rubric is read from disk. A missing or unreadable asset must be an
    // answer the card can show, not a rejected promise from the route.
    let persona = ''
    if (this.on !== undefined) {
      try {
        persona = this.persona()
      } catch (error) {
        release()
        this.log('git-review: could not load the rubric:', error?.message ?? error)
        return { ok: false, code: 'RUBRIC_UNAVAILABLE', error: `无法加载审查准则：${error?.message ?? error}` }
      }
    }
    /** @type {Array<() => void>} */
    const hookStops = []

    const stopHooks = () => {
      while (hookStops.length > 0) {
        const stop = hookStops.pop()
        try {
          stop?.()
        } catch {
          /* a hook that cannot be removed is not a reason to fail the start */
        }
      }
    }

    // The child is created *inside* `startActivation`, so the hook has to be
    // registered before the call and removed after it returns.
    if (this.on !== undefined) {
      let stop
      try {
        stop = this.on('agent/created', ({ agent } = {}) => {
          if (agent === undefined || agent === null || agent.id !== childId) return
          this.installPersona(agent, persona)
          this.restrictTools(agent, tools)
        })
      } catch (error) {
        this.log('git-review: could not watch agent/created:', error?.message ?? error)
      }
      if (typeof stop === 'function') hookStops.push(stop)
    }

    // The reservation becomes the live record: same child, same abort handle, so
    // the slot never has to be released and retaken (which would reopen the race).
    const record = {
      childId,
      uri,
      address,
      startedAt: Date.now(),
      controller,
      dispose: reserved.dispose,
    }
    this.active.set(agentId, record)
    current = record

    try {
      const isFlatSpec = typeof subagents.rootOf === 'function'
      const baseTask = {
        parent,
        prompt: [{ type: 'text', text: SHORT_WORKTREE_REVIEW_PROMPT }],
      }
      const activation = await subagents.startActivation({
        provider: 'spawn',
        label: REVIEW_LABEL,
        childId,
        signal: controller.signal,
        // The host's own settlement notice is what brings the report back to the
        // leader after the review ends: `delivery: 'parent'` makes the manager
        // inject a `subagent-settled` message (summary + the child's closing
        // text) into this conversation. `caller` would return the result only to
        // the code that started it, which is why nothing ever came back before.
        delivery: 'parent',
        // The child itself is depth 1, so a limit of 0 rejects the review before
        // it exists ("subagent depth 1 exceeds max"). One allows exactly this
        // child and still blocks any grandchild it might try to start.
        ...(provider.capabilities?.depthLimit === true ? { maxDepth: 1 } : {}),
        ...(isFlatSpec ? baseTask : { request: baseTask }),
      })
      stopHooks()
      // The child is published now, so only the host's own handle can stop it.
      // `kill` reads this binding, which is what makes the timeout and the plugin
      // teardown reach a running review instead of only the request that started it.
      activationDispose = typeof activation?.dispose === 'function' ? activation.dispose : undefined
      if (controller.signal.aborted === true) kill()
      // Not awaited: the HTTP answer must not wait for a review to finish. The
      // table is cleaned when the child settles, which is also when the activity
      // card's row reaches its own terminal state.
      Promise.resolve(activation?.result)
        .catch((error) => this.log(`git-review ${childId}:`, error?.message ?? error))
        .finally(() => {
          if (this.active.get(agentId) === record) this.active.delete(agentId)
          kill()
        })
      return {
        ok: true,
        alreadyRunning: false,
        childId,
        parentSessionId: agentId,
        mode: 'spawn',
        label: REVIEW_LABEL,
        address,
        uri,
      }
    } catch (error) {
      stopHooks()
      kill()
      if (this.active.get(agentId) === record) this.active.delete(agentId)
      this.log('git-review: startActivation failed:', error?.message ?? error)
      return { ok: false, code: 'START_FAILED', error: `启动审查子代理失败：${error?.message ?? error}` }
    }
  }

  /**
   * Install the rubric as the child's persona section.
   *
   * @param {any} agent - the freshly created child agent.
   * @param {string} persona - the text.
   * @returns {void}
   */
  installPersona(agent, persona) {
    const prompt = agent?.ctx?.systemPrompt
    if (prompt === undefined || prompt === null || typeof prompt.section !== 'function') return
    try {
      const order = typeof prompt.getSectionOrder === 'function'
        ? (prompt.getSectionOrder(PERSONA_ORDER_NAME) ?? 0)
        : 0
      prompt.section({ name: PERSONA_SECTION, order, text: persona })
    } catch (error) {
      // A Host that already owns this section refuses a second one. The review
      // still runs; it just reads the deployment's own persona.
      this.log('git-review: could not install the persona section:', error?.message ?? error)
    }
  }

  /**
   * Take away the tools that could change what is being reviewed.
   *
   * @param {any} agent - the child agent.
   * @param {any} tools - the host's `tools` service, when the route could read it.
   * @returns {void}
   */
  restrictTools(agent, tools) {
    const scoped = agent?.ctx?.tools
    // Only the child's own service. The root `tools` service may be host-wide,
    // and a review must never be the reason `write` disappears from the
    // conversation that asked for it.
    const target = scoped !== undefined && scoped !== null && typeof scoped.restrict === 'function' ? scoped : undefined
    if (target === undefined) {
      if (tools !== undefined) this.log('git-review: the child has no scoped tools service; the persona carries the read-only rule')
      return
    }
    const probed = restrictableDeny(target, tools, agent)
    if (probed !== null && probed.length === 0) {
      // A strict host and an empty registry: sending a name it does not know
      // would throw and disable nothing, so the persona is the only guard left.
      this.log('git-review: no restictable tool was found; the persona carries the read-only rule')
      return
    }
    try {
      // `null` means the host offers no way to ask which tools exist; the full
      // list is the only attempt available there, and a host that rejects it says
      // so in the catch rather than silently running unguarded.
      target.restrict({ deny: probed === null ? [...DENY_TOOLS] : probed })
    } catch (error) {
      this.log('git-review: could not restrict tools:', error?.message ?? error)
    }
  }

  /**
   * Stop every running review. Called from the plugin's own teardown.
   *
   * @returns {void}
   */
  dispose() {
    for (const record of this.active.values()) {
      try {
        record.dispose()
      } catch {
        /* best effort */
      }
    }
    this.active.clear()
  }

  /**
   * Whether a review is running for a conversation.
   *
   * @param {string} agentId - the conversation.
   * @returns {boolean} true when one is in flight.
   */
  isRunning(agentId) {
    return this.active.has(agentId)
  }
}

/**
 * Build the review engine.
 *
 * @param {object} [options] - see `GitReview`.
 * @returns {GitReview} the engine.
 */
export function createGitReview(options = {}) {
  return new GitReview(options)
}
