/**
 * Persistent state: the candidate queue, the lifecycle registry, and the
 * append-only ledger.
 *
 * All three live under `$DSH_HOME/plugin-data/skill-evolve/`, deliberately
 * outside the skill root: an unapproved candidate must never be discoverable
 * as a loadable skill, and the ledger must survive a user deleting a skill.
 *
 * Writes are atomic (temp file + rename) because a half-written JSON file
 * would take the whole plugin offline on the next start, and this plugin is
 * supposed to be invisible when it fails.
 *
 * Atomicity is not consistency. `writeJson` guarantees the file is never
 * half-written, but a read-modify-write cycle that spans two awaits still
 * loses one writer's work when two sessions interleave — the later rename
 * publishes a snapshot that predates the other writer's change. The host runs
 * every session in one process, so serialising on a promise chain
 * (`#serialize`) is enough to make the queue and the registry consistent;
 * every mutation below goes through it rather than exposing a load/save pair.
 *
 * Not covered: two DSH hosts sharing one `DSH_HOME` at the same time. That is
 * out of scope for a single-user plugin, and the failure mode is a lost
 * candidate (recoverable) rather than a corrupt skill (not recoverable).
 *
 * @module dsh-skill-evolve/store
 */

import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { stateDir } from './paths.js'
import { isMissing } from './skillfile.js'
import { feedbackEventsOf } from './lifecycle.js'

/** Upper bound on ledger size before the oldest entries are dropped. */
const LEDGER_MAX_BYTES = 5 * 1024 * 1024

/** Upper bound on stored feedback events per skill; oldest are dropped first. */
const FEEDBACK_EVENTS_CAP = 200

/**
 * Read and parse a JSON file, returning `undefined` when it is absent or
 * corrupt.
 *
 * A corrupt file is not repaired: silently discarding a bad ledger is a data
 * loss, so the caller decides. In practice both callers log and continue with
 * an empty value, which is the safe direction — the plugin forgets history,
 * but it never invents it.
 *
 * @template T
 * @param {string} path - absolute path.
 * @returns {Promise<T | undefined>} parsed value.
 */
async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (isMissing(error)) return undefined
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

/**
 * Write a JSON file atomically.
 *
 * The temp name carries a random component: `pid` plus a millisecond clock is
 * not unique when two writes land in the same tick, and the loser would rename
 * a file the winner was still filling.
 *
 * @param {string} path - absolute path.
 * @param {unknown} value - value to serialize.
 * @returns {Promise<void>}
 */
async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}

/**
 * Append one line to a JSONL ledger, dropping the oldest lines past the cap.
 *
 * The normal path is a real append (`O_APPEND`), not "read everything, add a
 * line, rename over the original". The previous shape silently lost entries:
 * two concurrent writers both read the same original bytes, and the later
 * rename erased the earlier entry from an audit trail that claims to be
 * append-only.
 *
 * The cap is generous precisely because falling over it needs the one
 * read-modify-write that is not concurrency-safe; it is rare enough that the
 * serialised `Store.record` is sufficient cover.
 *
 * @param {string} path - absolute path to the ledger.
 * @param {object} entry - the entry to append.
 * @param {number} [maxBytes] - size cap.
 * @returns {Promise<void>}
 */
export async function appendLedger(path, entry, maxBytes = LEDGER_MAX_BYTES) {
  await mkdir(dirname(path), { recursive: true })
  const line = `${JSON.stringify(entry)}\n`

  // Measure first, append second, so the common case never reads the file.
  let size = 0
  try {
    size = (await stat(path)).size
  } catch (error) {
    if (!isMissing(error)) throw error
  }

  if (size + Buffer.byteLength(line, 'utf8') <= maxBytes) {
    // O_APPEND: the kernel positions each write at the current end of file, so
    // concurrent appends interleave whole lines instead of clobbering.
    await appendFile(path, line, 'utf8')
    return
  }

  // Over the cap. Keep the tail rather than the head: recent history is what
  // rollback needs, and the newest entry is always the most informative.
  let existing = ''
  try {
    existing = await readFile(path, 'utf8')
  } catch (error) {
    if (!isMissing(error)) throw error
  }
  const lines = `${existing}${line}`.split('\n').filter((item) => item.length > 0)
  const kept = []
  let total = 0
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const bytes = Buffer.byteLength(lines[index], 'utf8') + 1
    if (total + bytes > maxBytes) break
    kept.unshift(lines[index])
    total += bytes
  }
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporary, kept.length > 0 ? `${kept.join('\n')}\n` : '', 'utf8')
  await rename(temporary, path)
}

/**
 * The plugin's persistent state, rooted at one directory.
 */
export class Store {
  /**
   * @param {object} [options] - construction options.
   * @param {string} [options.root] - override for the state root.
   * @param {(...parts: string[]) => void} [options.log] - logger sink.
   */
  constructor(options = {}) {
    this.root = options.root ?? stateDir()
    this.log = options.log ?? (() => {})
    this.candidatesPath = join(this.root, 'candidates.json')
    this.registryPath = join(this.root, 'registry.json')
    this.ledgerPath = join(this.root, 'ledger.jsonl')
    this.curatorStatePath = join(this.root, 'curator-state.json')
    /**
     * Bumped on every write to the candidate file.
     *
     * A reader that caches the queue cannot tell a fresh answer from a stale
     * one by looking at the clock alone: a slash command or a second panel can
     * append a row a millisecond after a read. Comparing this counter instead
     * of the timestamp makes the invalidation exact, and it costs the writer
     * one integer increment.
     *
     * @type {number}
     */
    this.candidatesRevision = 0
    /** @type {Promise<unknown>} tail of the mutation queue. */
    this.#queue = Promise.resolve()
  }

  /** @type {Promise<unknown>} */
  #queue

  /**
   * Run one mutation after every mutation queued before it.
   *
   * Read-modify-write cycles must be queued as a whole, so callers pass a
   * function rather than a load/save pair. A failure rejects only its own
   * `run`; the chain continues so one bad mutation cannot wedge the plugin.
   *
   * @template T
   * @param {() => Promise<T>} run - the critical section.
   * @returns {Promise<T>} whatever `run` returned.
   */
  serialize(run) {
    const started = this.#queue.then(run, run)
    this.#queue = started.catch(() => {})
    return started
  }

  /**
   * Load the pending candidate queue.
   *
   * Callers that intend to write the queue back must do so inside
   * {@link Store.mutateCandidates} instead: a bare load cannot participate in
   * the serialisation, so a save built on it can erase concurrent work.
   *
   * @returns {Promise<Array<object>>} candidates, newest last.
   */
  async loadCandidates() {
    const value = await readJson(this.candidatesPath)
    if (!Array.isArray(value)) {
      if (value !== undefined) this.log('store: candidates.json was not an array, starting empty')
      return []
    }
    return value
  }

  /**
   * Replace the pending candidate queue.
   *
   * Prefer {@link Store.mutateCandidates}; this exists for the one caller that
   * already holds the critical section.
   *
   * @param {Array<object>} candidates - the new queue.
   * @returns {Promise<void>}
   */
  async saveCandidates(candidates) {
    await writeJson(this.candidatesPath, candidates)
    this.candidatesRevision += 1
  }

  /**
   * Read, transform and write the queue as one atomic step.
   *
   * @template T
   * @param {(candidates: Array<object>) => Promise<{candidates?: Array<object>, result: T}>} transform - receives a fresh copy of the queue; return new contents plus the caller's result.
   * @returns {Promise<T>} the caller's result.
   */
  async mutateCandidates(transform) {
    return this.serialize(async () => {
      const current = await this.loadCandidates()
      const outcome = await transform(current)
      if (outcome.candidates !== undefined) {
        await writeJson(this.candidatesPath, outcome.candidates)
        this.candidatesRevision += 1
      }
      return outcome.result
    })
  }

  /**
   * Same as {@link Store.mutateCandidates}, for callers that already hold
   * the lock.
   *
   * The queue is not reentrant: a `run` that awaits `serialize` again waits
   * for the very mutation it is running inside, and both hang. A caller
   * whose whole critical section must span the queue, the registry and the
   * ledger therefore needs this unlocked variant instead of the public one.
   *
   * @template T
   * @param {(candidates: Array<object>) => Promise<{candidates?: Array<object>, result: T}>} transform - receives the current queue.
   * @returns {Promise<T>} the caller's result.
   */
  async mutateCandidatesWithin(transform) {
    const current = await this.loadCandidates()
    const outcome = await transform(current)
    if (outcome.candidates !== undefined) {
      await writeJson(this.candidatesPath, outcome.candidates)
      this.candidatesRevision += 1
    }
    return outcome.result
  }

  /**
   * Load the lifecycle registry.
   *
   * @returns {Promise<Record<string, object>>} registry keyed by skill name.
   */
  async loadRegistry() {
    const value = await readJson(this.registryPath)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      if (value !== undefined) this.log('store: registry.json was not an object, starting empty')
      return {}
    }
    return /** @type {Record<string, object>} */ (value)
  }

  /**
   * Replace the lifecycle registry.
   *
   * @param {Record<string, object>} registry - the new registry.
   * @returns {Promise<void>}
   */
  async saveRegistry(registry) {
    await writeJson(this.registryPath, registry)
  }

  /**
   * Read, transform and write the registry as one atomic step.
   *
   * @template T
   * @param {(registry: Record<string, object>) => Promise<{registry?: Record<string, object>, result: T}>} transform - receives the current registry.
   * @returns {Promise<T>} the caller's result.
   */
  async mutateRegistry(transform) {
    return this.serialize(async () => {
      const current = await this.loadRegistry()
      const outcome = await transform(current)
      if (outcome.registry !== undefined) await writeJson(this.registryPath, outcome.registry)
      return outcome.result
    })
  }

  /**
   * Same as {@link Store.mutateRegistry}, for callers that already hold the lock.
   *
   * The queue is not reentrant: a `run` that awaits `serialize` again waits for
   * the very mutation it is running inside, and both hang. A caller whose whole
   * critical section must include a registry write therefore needs this
   * unlocked variant instead of the public one.
   *
   * @template T
   * @param {(registry: Record<string, object>) => Promise<{registry?: Record<string, object>, result: T}>} transform - receives the current registry.
   * @returns {Promise<T>} the caller's result.
   */
  async mutateRegistryWithin(transform) {
    const current = await this.loadRegistry()
    const outcome = await transform(current)
    if (outcome.registry !== undefined) await writeJson(this.registryPath, outcome.registry)
    return outcome.result
  }

  /**
   * Same as {@link Store.record}, for callers that already hold the lock.
   *
   * @param {object} entry - the audit record.
   * @returns {Promise<void>}
   */
  async recordWithin(entry) {
    await appendLedger(this.ledgerPath, entry)
  }

  /**
   * Append one audit entry.
   *
   * Serialised with the mutations above so that a truncation rewrite cannot
   * race an append and drop the line that was being added.
   *
   * @param {object} entry - the audit record.
   * @returns {Promise<void>}
   */
  async record(entry) {
    await this.serialize(() => appendLedger(this.ledgerPath, entry))
  }

  /**
   * Count one load of a skill and note it in the ledger.
   *
   * The counter and the audit line are written inside one critical section on
   * purpose: a use that is counted but not logged makes the ledger lie about
   * where the count came from, and a use that is logged twice inflates the
   * promotion evidence. Both writes therefore share the same lock even though
   * they touch different files.
   *
   * `validated` is refreshed here because a load *is* a validation: the model
   * read the skill and chose to follow it. Without this, a well-used skill
   * would still drift to `stale` after {@link Config.staleAfterDays} and then
   * revive on the next use, flipping stage on every call.
   *
   * @param {object} input - use record.
   * @param {string} input.name - the skill name.
   * @param {string} [input.sessionId] - the session that used it.
   * @param {string} input.at - ISO timestamp.
   * @param {object} [input.fallback] - state to use when the registry has no
   *   entry (e.g. `registry.json` was lost but the skill file survived).
   * @returns {Promise<object>} the updated registry entry.
   */
  async noteUse(input) {
    return this.serialize(async () => {
      const registry = await this.loadRegistry()
      const known = registry[input.name]
      const state = known ?? input.fallback ?? {}
      const updated = {
        ...state,
        name: input.name,
        stage: state.stage ?? 'unverified',
        created: state.created ?? input.at,
        uses: Number(state.uses ?? 0) + 1,
        helpful: Number(state.helpful ?? 0),
        harmful: Number(state.harmful ?? 0),
        validated: input.at,
        lastUsedAt: input.at
      }
      // A load after a patch is the reuse signal: it says the patched version
      // was actually chosen again, which is what the patchGeneration pair is for.
      if (Number(state.patchGeneration ?? 0) > Number(state.lastReusedPatchGeneration ?? 0)) {
        updated.lastReusedPatchGeneration = Number(state.patchGeneration ?? 0)
      }
      registry[input.name] = updated
      await writeJson(this.registryPath, registry)
      await appendLedger(this.ledgerPath, {
        at: input.at,
        actor: 'system',
        action: 'skill_used',
        skill: input.name,
        sessionId: input.sessionId
      })
      return updated
    })
  }

  /**
   * Count one *view* of a skill (catalog injection, path-rule hit, search
   * render) without touching `uses` or `validated`.
   *
   * Views are exposure, not endorsement. Keeping them separate from uses is
   * what lets the lifecycle say "shown forty times, never chosen" instead of
   * promoting a skill for merely being visible. No ledger row: views are
   * high-frequency and the audit trail only needs decisions.
   *
   * @param {object} input - view record.
   * @param {string} input.name - the skill name.
   * @param {string} input.at - ISO timestamp.
   * @returns {Promise<object|undefined>} the updated entry, or undefined when unknown.
   */
  async noteView(input) {
    return this.serialize(async () => {
      const registry = await this.loadRegistry()
      const known = registry[input.name]
      if (known === undefined) return undefined
      const updated = { ...known, views: Number(known.views ?? 0) + 1, lastActivityAt: input.at }
      registry[input.name] = updated
      await writeJson(this.registryPath, registry)
      return updated
    })
  }

  /**
   * Append one timestamped feedback event and keep the legacy counters in
   * step for frontmatter rendering.
   *
   * The first event on a legacy record seeds the event list from the old
   * integer counters (stamped at the last validation), so history is carried
   * forward instead of silently dropped when the format upgrades.
   *
   * `key` makes machine-attributed events idempotent: re-settling the same
   * observation window must not double-count.
   *
   * @param {object} input - feedback record.
   * @param {string} input.name - the skill name.
   * @param {'helpful'|'harmful'} input.verdict - the judgement.
   * @param {string} input.at - ISO timestamp.
   * @param {string} [input.note] - human note.
   * @param {'user'|'model'|'outcome'} [input.source] - who judged (default `user`).
   * @param {number} [input.weight] - event weight (default 1; implicit outcomes use 0.5).
   * @param {string} [input.key] - idempotency key.
   * @param {object} [input.fallback] - state to seed from when the registry has
   *   no entry (e.g. the registry was lost but the skill file survived).
   * @returns {Promise<object|undefined>} the updated entry, or undefined when unknown.
   */
  async noteFeedback(input) {
    return this.serialize(async () => {
      const registry = await this.loadRegistry()
      const known = registry[input.name] ?? input.fallback
      if (known === undefined) return undefined
      const events = Array.isArray(known.feedbackEvents)
        ? [...known.feedbackEvents]
        : feedbackEventsOf(known).map((event) => ({ ...event, id: randomUUID() }))
      if (input.key !== undefined && events.some((event) => event.key === input.key)) return known
      events.push({
        id: randomUUID(),
        at: input.at,
        verdict: input.verdict,
        source: input.source ?? 'user',
        weight: Number.isFinite(Number(input.weight)) ? Number(input.weight) : 1,
        ...(input.note === undefined || input.note === '' ? {} : { note: input.note }),
        ...(input.key === undefined ? {} : { key: input.key })
      })
      const updated = {
        ...known,
        name: input.name,
        stage: known.stage ?? 'unverified',
        created: known.created ?? input.at,
        feedbackEvents: events.slice(-FEEDBACK_EVENTS_CAP),
        // An explicit helpful report is a successful use: it is the signal that
        // promotes `unverified` → `active` (promoteAfterUses). Implicit outcome
        // feedback is excluded — the load that opened the observation window
        // already counted as a use, so counting it again would double-count.
        uses: Number(known.uses ?? 0) + (input.verdict === 'helpful' && input.source !== 'outcome' ? 1 : 0),
        // An explicit helpful report is also a validation: without this, an
        // active skill that keeps earning praise still ages into `stale`
        // because only loads refreshed the timestamp.
        validated: input.verdict === 'helpful' ? input.at : known.validated,
        helpful: Number(known.helpful ?? 0) + (input.verdict === 'helpful' ? 1 : 0),
        harmful: Number(known.harmful ?? 0) + (input.verdict === 'harmful' ? 1 : 0),
        lastActivityAt: input.at
      }
      registry[input.name] = updated
      await writeJson(this.registryPath, registry)
      await appendLedger(this.ledgerPath, {
        at: input.at,
        actor: input.source === 'outcome' ? 'system' : input.source === 'model' ? 'model' : 'user',
        action: 'skill_feedback',
        skill: input.name,
        verdict: input.verdict,
        source: input.source ?? 'user'
      })
      return updated
    })
  }

  /**
   * Set or clear a manual ranking flag on one skill.
   *
   * These flags are the only signal in this plugin that comes from a person
   * rather than from history, and they exist because history cannot answer the
   * question they answer: a skill's most valuable moment is the one before its
   * first use, and a skill that has been used a hundred times can still be one
   * the user never wants to see again.
   *
   * `pinned` and `demoted` are independent rather than a single enum so that
   * clearing one does not silently clear the other. When both are set, the
   * catalog renders `pinned`, so "I marked this important" never has the
   * surprise effect of suppressing it.
   *
   * The entry is created when absent: an external skill that arrived without a
   * registry row is exactly the case where a person most needs to pin it.
   *
   * @param {object} input - flag change.
   * @param {string} input.name - the skill name.
   * @param {boolean} [input.pinned] - set or clear the pin.
   * @param {boolean} [input.demoted] - set or clear the demotion.
   * @param {boolean} [input.locked] - set or clear the write lock.
   * @param {string} input.at - ISO timestamp.
   * @returns {Promise<object|undefined>} the updated entry, or `undefined` when nothing changed.
   */
  async markSkill(input) {
    return this.serialize(async () => {
      const registry = await this.loadRegistry()
      const known = registry[input.name]
      if (known === undefined && input.pinned !== true && input.demoted !== true && input.locked !== true) return undefined

      const state = known ?? {
        name: input.name,
        stage: 'unverified',
        created: input.at,
        uses: 0,
        helpful: 0,
        harmful: 0
      }
      const updated = { ...state }
      if (input.pinned !== undefined) {
        if (input.pinned) updated.pinned = true
        else delete updated.pinned
      }
      if (input.demoted !== undefined) {
        if (input.demoted) updated.demoted = true
        else delete updated.demoted
      }
      if (input.locked !== undefined) {
        if (input.locked) updated.locked = true
        else delete updated.locked
      }
      registry[input.name] = updated
      await writeJson(this.registryPath, registry)
      await appendLedger(this.ledgerPath, {
        at: input.at,
        actor: 'user',
        action: input.pinned === true ? 'skill_pinned'
          : input.pinned === false ? 'skill_unpinned'
          : input.demoted === true ? 'skill_demoted'
          : input.demoted === false ? 'skill_undemoted'
          : input.locked === true ? 'skill_locked'
          : 'skill_unlocked',
        skill: input.name
      })
      return updated
    })
  }

  /**
   * Load the curator's sidecar state.
   *
   * Two fields, both load-bearing for the deterministic archive sweep:
   * `lastRunAt` anchors the 168-hour idle interval (and the first-install
   * delay), and `firstSeenBySkill` gives a zero-use skill an age basis when its
   * frontmatter carries no `created` stamp. An absent or corrupt file degrades
   * to the empty shape, never an exception — the curator must stay invisible
   * when its state is unreadable.
   *
   * @returns {Promise<{lastRunAt: string, firstSeenBySkill: Record<string, string>}>} the state.
   */
  async loadCuratorState() {
    const value = await readJson(this.curatorStatePath)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return { lastRunAt: '', firstSeenBySkill: {} }
    }
    const firstSeen = value.firstSeenBySkill
    return {
      lastRunAt: typeof value.lastRunAt === 'string' ? value.lastRunAt : '',
      firstSeenBySkill: typeof firstSeen === 'object' && firstSeen !== null && !Array.isArray(firstSeen)
        ? /** @type {Record<string, string>} */ (firstSeen)
        : {}
    }
  }

  /**
   * Read, transform and write the curator state as one atomic step.
   *
   * Serialised with the queue and registry so a sweep that anchors `firstSeen`
   * cannot race an approval that creates the same skill.
   *
   * @template T
   * @param {(state: {lastRunAt: string, firstSeenBySkill: Record<string, string>}) => Promise<{state?: {lastRunAt: string, firstSeenBySkill: Record<string, string>}, result: T}>} transform - receives the current state; return new contents plus the caller's result.
   * @returns {Promise<T>} the caller's result.
   */
  async mutateCuratorState(transform) {
    return this.serialize(async () => {
      const current = await this.loadCuratorState()
      const outcome = await transform(current)
      if (outcome.state !== undefined) await writeJson(this.curatorStatePath, outcome.state)
      return outcome.result
    })
  }
}

/**
 * Build a compact, stable identity for a detected procedure.
 *
 * Two sessions that hit the same tool sequence should land on the same
 * candidate slot; the signature is deliberately derived from the tool names
 * alone so that a rename of the model's own prose does not fork it.
 *
 * @param {string[]} steps - tool names.
 * @returns {string} a short hex signature.
 */
export function procedureSignature(steps) {
  // FNV-1a: enough to avoid collisions between a handful of procedures, and
  // it keeps the candidate file readable without pulling in crypto.
  let hash = 0x811c9dc5
  const input = steps.join('\u0000')
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}
