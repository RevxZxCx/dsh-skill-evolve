/**
 * The deterministic curator: a skill library that only grows becomes a set of
 * unverified lenses, so something has to retire the ones nobody reaches for.
 * This module is that something, and it is deliberately **pure and zero-LLM** —
 * every decision is a timestamp comparison against a registry row, never a
 * model call. The LLM "umbrella" consolidation stays off.
 *
 * Five guardrails fence every action, in this order:
 *
 * 1. **owned only** — a file without `evolved-by: dsh-skill-evolve` belongs to a
 *    person or another plugin and is never touched (`not-owned`);
 * 2. **pinned / locked are permanently exempt** — a person's explicit decision
 *    that no automatic judgement may overrule (`pinned` / `locked`);
 * 3. **zero-use grace** — a skill nobody has used yet and that is younger than
 *    {@link STALE_AFTER_DAYS} is never marked stale or archived (`young`);
 * 4. **full-package, ledger-backed move** — archiving moves the whole
 *    `<skillRoot>/<name>/` directory to `<skillRoot>/.archive/<name>/` and
 *    records both sides in the {@link SkillLedger}, so a single-entry rollback
 *    restores the exact bytes; symlink traversal is refused;
 * 5. **restore refuses a name collision** — a live directory of the same name
 *    is never overwritten (`conflict`).
 *
 * The idle sweep is time-gated: the first install only anchors `lastRunAt` and
 * defers a whole {@link CURATOR_INTERVAL_HOURS} cycle, so installing the plugin
 * never archives anything immediately. {@link Curator.maybeRunAuto} is an O(1)
 * in-memory timestamp compare on the turn-end hot path — zero disk IO on the
 * overwhelming majority of turns.
 *
 * @module dsh-skill-evolve/curator
 */

import { lstat, mkdir, readdir, rename, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ageInDays,
  isMissing,
  listOwnedSkills,
  readPaths,
  readSkillFile,
  readState,
  SKILL_FILE,
  SKILL_NAME,
  stateToFrontmatter
} from '@revxz/dsh-evolve-core'

/** Validation age (days) after which an idle owned skill is marked `stale`. */
export const STALE_AFTER_DAYS = 14

/** Idle age (days) after which an owned skill is moved to `.archive/`. */
export const ARCHIVE_AFTER_DAYS = 30

/** Hours between automatic idle sweeps; also the first-install delay. */
export const CURATOR_INTERVAL_HOURS = 168

/** Directory segments never captured or moved: transient, not skill content. */
const TRANSIENT_SEGMENTS = new Set(['node_modules', '.git', 'venv', '.venv'])

/** Milliseconds in one curator interval. */
const INTERVAL_MS = CURATOR_INTERVAL_HOURS * 3_600_000

/**
 * Decide what the curator should do with one owned skill. Pure: it reads the
 * lifecycle state plus a first-seen anchor and returns a verdict, so every
 * branch is testable without a filesystem.
 *
 * Age basis: a zero-use skill ages from its `created` stamp (or the curator's
 * first-seen anchor when the file carries none); a used skill ages from its
 * most recent activity. The zero-use grace short-circuits before any age
 * threshold, so a brand-new skill nobody has loaded yet is never retired.
 *
 * @param {object} input - decision input.
 * @param {object} input.state - merged lifecycle state (frontmatter + registry).
 * @param {string} input.firstSeenAt - the curator's first-seen anchor for this skill.
 * @param {Date} input.now - reference clock.
 * @returns {{action: 'skip'|'stale'|'archive', reason: string}} the verdict.
 */
export function decideCuratorAction(input) {
  const state = input.state ?? {}
  const now = input.now ?? new Date()
  const uses = Number(state.uses ?? 0)
  const created = typeof state.created === 'string' ? state.created : ''
  const lastActivity = state.lastActivityAt || state.lastUsedAt || state.validated || ''
  const anchor = uses === 0
    ? (created || input.firstSeenAt || '')
    : (lastActivity || created || input.firstSeenAt || '')
  const age = ageInDays(anchor, now)
  if (Number.isFinite(age) === false) return { action: 'skip', reason: 'unknown-age' }
  if (uses === 0 && age < STALE_AFTER_DAYS) return { action: 'skip', reason: 'young' }
  if (age >= ARCHIVE_AFTER_DAYS) return { action: 'archive', reason: 'idle' }
  if (age >= STALE_AFTER_DAYS) return { action: 'stale', reason: 'idle' }
  return { action: 'skip', reason: 'fresh' }
}

/**
 * Whether a path exists (any kind). Absence is the only swallowed error.
 *
 * @param {string} path - absolute path.
 * @returns {Promise<boolean>} true when something is there.
 */
async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}

/**
 * Whether a path is a real directory, not a symlink. The move refuses a
 * symlinked source or archive root: following one could relocate a package
 * outside the skill root, or move somebody else's directory.
 *
 * @param {string} path - absolute path.
 * @returns {Promise<boolean>} true for a non-symlink directory.
 */
async function isRealDir(path) {
  try {
    const info = await lstat(path)
    return info.isDirectory() && info.isSymbolicLink() === false
  } catch {
    return false
  }
}

/**
 * Collect every regular file under a skill package, as root-relative POSIX
 * paths. Symlinks and transient segments are skipped, mirroring the ledger's
 * own capture rules so a snapshot never names a path the ledger would refuse.
 *
 * @param {string} root - absolute skill root.
 * @param {string} relDir - root-relative directory (forward slashes).
 * @returns {Promise<string[]>} file paths like `name/SKILL.md`.
 */
async function packageFiles(root, relDir) {
  /** @type {string[]} */
  const out = []
  const walk = async (rel) => {
    let entries
    try {
      entries = await readdir(join(root, rel), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || TRANSIENT_SEGMENTS.has(entry.name)) continue
      const childRel = `${rel}/${entry.name}`
      if (entry.isDirectory()) await walk(childRel)
      else if (entry.isFile()) out.push(childRel)
    }
  }
  await walk(relDir)
  return out
}

/**
 * The curator, rooted at one skill root and sharing the plugin's store and
 * content-addressed ledger.
 */
export class Curator {
  /**
   * @param {object} deps - collaborators.
   * @param {import('@revxz/dsh-evolve-core').Store} deps.store - the serialized state store.
   * @param {import('@revxz/dsh-evolve-core').SkillLedger} deps.skillLedger - the undo ledger.
   * @param {string} deps.skillRoot - absolute skill root.
   * @param {(input: object) => Promise<void>} deps.writeSkill - the ownership-guarded SKILL.md writer.
   * @param {() => void} [deps.invalidatePathRules] - drop cached path-rule indexes after a move.
   * @param {() => void} [deps.emitChange] - notify the panel of a durable change.
   * @param {(...parts: string[]) => void} [deps.log] - logger sink.
   * @param {() => Date} [deps.now] - reference clock (tests inject a fixed one).
   */
  constructor(deps) {
    this.store = deps.store
    this.skillLedger = deps.skillLedger
    this.skillRoot = deps.skillRoot
    this.writeSkill = deps.writeSkill
    this.invalidatePathRules = deps.invalidatePathRules ?? (() => {})
    this.emitChange = deps.emitChange ?? (() => {})
    this.log = deps.log ?? (() => {})
    this.now = deps.now ?? (() => new Date())
    // Anchor the interval at construction so a first install defers a full
    // cycle even before `init` reconciles with persisted state.
    this.#lastRunAtMs = this.now().getTime()
  }

  /** @type {number} */
  #lastRunAtMs

  /** @type {boolean} */
  #autoBusy = false

  /**
   * Reconcile the in-memory interval anchor with persisted state, anchoring
   * `lastRunAt` on first install. Called once during plugin apply.
   *
   * @returns {Promise<void>}
   */
  async init() {
    const state = await this.store.loadCuratorState()
    const parsed = Date.parse(state.lastRunAt)
    if (Number.isFinite(parsed)) {
      this.#lastRunAtMs = parsed
      return
    }
    const now = this.now()
    this.#lastRunAtMs = now.getTime()
    await this.store.mutateCuratorState(async (current) => ({
      state: { ...current, lastRunAt: now.toISOString() },
      result: undefined
    }))
  }

  /**
   * The turn-end idle gate. O(1) in-memory compare; only touches disk when a
   * whole interval has elapsed. Never throws.
   *
   * @returns {Promise<{ran: boolean, reason?: string}>} whether a sweep ran.
   */
  async maybeRunAuto() {
    if (this.#autoBusy) return { ran: false, reason: 'busy' }
    const nowMs = this.now().getTime()
    if (nowMs - this.#lastRunAtMs < INTERVAL_MS) return { ran: false, reason: 'not-due' }
    this.#autoBusy = true
    try {
      const result = await this.run({ dryRun: false })
      return { ran: true, ...result }
    } catch (error) {
      this.log(`curator: auto sweep failed: ${error?.message ?? error}`)
      // Advance the in-memory anchor even on a failed sweep so a broken root
      // is retried next interval, not on every turn/end.
      this.#lastRunAtMs = this.now().getTime()
      return { ran: false, reason: 'error' }
    } finally {
      this.#autoBusy = false
    }
  }

  /**
   * Sweep every owned skill, marking idle ones stale and archiving the long
   * idle. `dryRun` is strictly read-only: no file moves, no registry writes, no
   * `lastRunAt` anchor. The returned names are the same either way, so the
   * panel can preview exactly what a real run would do.
   *
   * @param {object} [options] - sweep options.
   * @param {boolean} [options.dryRun] - preview only, change nothing.
   * @returns {Promise<{dryRun: boolean, movedToStale: string[], archived: string[], skipped: Array<{name: string, reason: string}>, counts: {scanned: number, stale: number, archived: number, skipped: number}, governance: {active: number, stale: number, pinned: number, locked: number}}>} the sweep result.
   */
  async run(options = {}) {
    const dryRun = options.dryRun === true
    const root = this.skillRoot
    const owned = await listOwnedSkills(root)
    const registry = await this.store.loadRegistry().catch(() => ({}))
    const curatorState = await this.store.loadCuratorState()
    const now = this.now()
    const nowISO = now.toISOString()
    /** @type {string[]} */
    const movedToStale = []
    /** @type {string[]} */
    const archived = []
    /** @type {Array<{name: string, reason: string}>} */
    const skipped = []
    /** @type {Record<string, string>} */
    const firstSeenNext = {}
    /** Pre-sweep governance tally for the status view. */
    const governance = { active: 0, stale: 0, pinned: 0, locked: 0 }
    for (const skill of owned) {
      const name = skill.name
      const row = registry[name] ?? {}
      if (row.locked === true) governance.locked += 1
      if (row.pinned === true) governance.pinned += 1
      const parsed = await readSkillFile(skill.path).catch(() => undefined)
      if (parsed === undefined || parsed.owned !== true) {
        skipped.push({ name, reason: 'not-owned' })
        continue
      }
      const onFile = readState(parsed.data)
      const stage = String(row.stage ?? onFile.stage ?? '')
      if (stage === 'active') governance.active += 1
      else if (stage === 'stale') governance.stale += 1
      firstSeenNext[name] = curatorState.firstSeenBySkill[name] ?? nowISO
      if (row.locked === true) {
        skipped.push({ name, reason: 'locked' })
        continue
      }
      if (row.pinned === true) {
        skipped.push({ name, reason: 'pinned' })
        continue
      }
      const state = { ...onFile, ...row }
      const firstSeen = curatorState.firstSeenBySkill[name] ?? onFile.created ?? nowISO
      const decision = decideCuratorAction({ state, firstSeenAt: firstSeen, now })
      if (decision.action === 'skip') {
        skipped.push({ name, reason: decision.reason })
        continue
      }
      if (decision.action === 'stale') {
        if (String(state.stage ?? '') === 'stale') {
          skipped.push({ name, reason: 'already-stale' })
          continue
        }
        movedToStale.push(name)
        if (dryRun === false) {
          try {
            await this.#markStale(name, parsed)
          } catch (error) {
            // One broken skill must not abort the sweep nor stop the anchor
            // from advancing, or every later turn would rescan the whole root.
            movedToStale.pop()
            skipped.push({ name, reason: 'error' })
            this.log(`curator: stale mark failed for ${name}: ${error?.message ?? error}`)
          }
        }
        continue
      }
      archived.push(name)
      if (dryRun === false) {
        try {
          const result = await this.archive(name, 'curator: idle ≥ 30d', 'system')
          if (result.ok !== true) {
            archived.pop()
            skipped.push({ name, reason: result.code ?? 'refused' })
          }
        } catch (error) {
          archived.pop()
          skipped.push({ name, reason: 'error' })
          this.log(`curator: archive failed for ${name}: ${error?.message ?? error}`)
        }
      }
    }
    if (dryRun === false) {
      await this.store.mutateCuratorState(async () => ({
        state: { lastRunAt: nowISO, firstSeenBySkill: firstSeenNext },
        result: undefined
      }))
      this.#lastRunAtMs = now.getTime()
      this.emitChange()
    }
    return {
      dryRun,
      movedToStale,
      archived,
      skipped,
      counts: { scanned: owned.length, stale: movedToStale.length, archived: archived.length, skipped: skipped.length },
      governance
    }
  }

  /**
   * Force one owned skill to `stale` in both the file and the registry. Unlike
   * the feedback-driven lifecycle this is the curator's own 14-day judgement,
   * so it does not re-run `decideStage` (whose 90-day threshold would disagree).
   *
   * @param {string} name - the skill name.
   * @param {object} parsed - the already-read skill file.
   * @returns {Promise<void>}
   */
  async #markStale(name, parsed) {
    await this.store.serialize(async () => {
      const registry = await this.store.loadRegistry().catch(() => ({}))
      const live = registry[name] ?? {}
      const next = { ...readState(parsed.data), ...live, stage: 'stale' }
      await this.writeSkill({
        path: join(this.skillRoot, name, SKILL_FILE),
        name,
        description: parsed.data.description ?? name,
        whenToUse: parsed.data['when-to-use'],
        body: parsed.body,
        paths: readPaths(parsed.data),
        state: stateToFrontmatter(next)
      })
      await this.store.mutateRegistryWithin(async (current) => {
        const known = current[name] ?? {}
        current[name] = { ...known, name, stage: 'stale' }
        return { registry: current, result: undefined }
      })
      await this.store.recordWithin({
        at: this.now().toISOString(),
        actor: 'curator',
        action: 'stale',
        skill: name,
        evidence: 'curator: idle ≥ 14d'
      })
      this.invalidatePathRules()
    })
  }

  /**
   * Move one owned skill package into `.archive/`, ledger-backed so a single
   * entry rollback restores the exact bytes. Manual archiving ignores the age
   * grace (a person may retire a young skill) but keeps the owned / pinned /
   * locked guardrails.
   *
   * @param {string} name - the skill name.
   * @param {string} [reason] - human-readable cause.
   * @param {'user'|'system'} [actor] - who asked (default `user`).
   * @returns {Promise<{ok: boolean, archived?: boolean, name?: string, ledgerEntryId?: string, code?: string, error?: string}>} the outcome.
   */
  async archive(name, reason, actor = 'user') {
    if (typeof name !== 'string' || SKILL_NAME.test(name) === false) {
      return { ok: false, code: 'refused', error: 'archive needs a kebab-case skill name' }
    }
    return this.store.serialize(async () => {
      const root = this.skillRoot
      const srcDir = join(root, name)
      const parsed = await readSkillFile(join(srcDir, SKILL_FILE)).catch(() => undefined)
      if (parsed === undefined) return { ok: false, code: 'not-found', error: `"${name}" is not a skill in the root` }
      if (parsed.owned !== true) return { ok: false, code: 'not-owned', error: `"${name}" was not written by this plugin` }
      const registry = await this.store.loadRegistry().catch(() => ({}))
      const row = registry[name] ?? {}
      if (row.locked === true) return { ok: false, code: 'locked', error: `"${name}" is locked; unlock it before archiving` }
      if (row.pinned === true) return { ok: false, code: 'pinned', error: `"${name}" is pinned; unpin it before archiving` }
      if (await isRealDir(srcDir) === false) return { ok: false, code: 'refused', error: `"${name}" is not a regular directory` }
      const archiveRoot = join(root, '.archive')
      const destDir = join(archiveRoot, name)
      if (await exists(destDir)) return { ok: false, code: 'conflict', error: `an archived "${name}" already exists` }
      if (await exists(archiveRoot) && await isRealDir(archiveRoot) === false) {
        return { ok: false, code: 'refused', error: '.archive is not a regular directory' }
      }
      const files = await packageFiles(root, name)
      const before = await this.skillLedger.snapshot(root, files)
      await mkdir(archiveRoot, { recursive: true })
      await rename(srcDir, destDir)
      const after = await this.skillLedger.snapshot(root, files.map((file) => `.archive/${file}`))
      const cause = reason ?? 'manual archive'
      const entry = await this.skillLedger.append({ actor, action: 'archive', skill: name, reason: cause, before, after })
      const at = this.now().toISOString()
      await this.store.mutateRegistryWithin(async (current) => {
        const known = current[name] ?? {}
        current[name] = { ...known, name, archived: true, archivedAt: at, archiveReason: cause }
        return { registry: current, result: undefined }
      })
      await this.store.recordWithin({ at, actor, action: 'archive', skill: name, reason: cause })
      this.invalidatePathRules()
      this.emitChange()
      this.log(`curator: archived ${name} (${cause})`)
      return { ok: true, archived: true, name, ledgerEntryId: entry.id }
    })
  }

  /**
   * Move one archived package back into the skill root, refusing a live name
   * collision so a restore never overwrites a directory a person created.
   *
   * @param {string} name - the skill name.
   * @returns {Promise<{ok: boolean, restored?: boolean, name?: string, ledgerEntryId?: string, code?: string, error?: string}>} the outcome.
   */
  async restore(name) {
    if (typeof name !== 'string' || SKILL_NAME.test(name) === false) {
      return { ok: false, code: 'refused', error: 'restore needs a kebab-case skill name' }
    }
    return this.store.serialize(async () => {
      const root = this.skillRoot
      const srcDir = join(root, '.archive', name)
      if (await isRealDir(srcDir) === false) return { ok: false, code: 'not-found', error: `"${name}" is not archived` }
      const destDir = join(root, name)
      if (await exists(destDir)) return { ok: false, code: 'conflict', error: `a live "${name}" already exists; refusing to overwrite it` }
      const prefix = `.archive/${name}/`
      const files = await packageFiles(root, `.archive/${name}`)
      const before = await this.skillLedger.snapshot(root, files)
      await rename(srcDir, destDir)
      const after = await this.skillLedger.snapshot(root, files.map((file) => `${name}/${file.slice(prefix.length)}`))
      const entry = await this.skillLedger.append({ actor: 'user', action: 'restore', skill: name, reason: 'restore from archive', before, after })
      const at = this.now().toISOString()
      await this.store.mutateRegistryWithin(async (current) => {
        const known = current[name]
        if (known !== undefined) {
          const next = { ...known }
          delete next.archived
          delete next.archivedAt
          delete next.archiveReason
          current[name] = next
        }
        return { registry: current, result: undefined }
      })
      await this.store.recordWithin({ at, actor: 'user', action: 'restore', skill: name })
      this.invalidatePathRules()
      this.emitChange()
      this.log(`curator: restored ${name}`)
      return { ok: true, restored: true, name, ledgerEntryId: entry.id }
    })
  }

  /**
   * List the archived packages, newest metadata first by name. Description
   * comes from the archived file; the archive stamp, reason and counters come
   * from the registry row (falling back to the file when the registry was lost).
   *
   * @returns {Promise<Array<{name: string, description: string, archivedAt: string, reason: string, uses: number, lastActivityAt: string}>>} archived rows.
   */
  async listArchived() {
    const archiveRoot = join(this.skillRoot, '.archive')
    let entries
    try {
      entries = await readdir(archiveRoot, { withFileTypes: true })
    } catch {
      return []
    }
    const registry = await this.store.loadRegistry().catch(() => ({}))
    /** @type {Array<{name: string, description: string, archivedAt: string, reason: string, uses: number, lastActivityAt: string}>} */
    const rows = []
    for (const entry of entries) {
      if (entry.isDirectory() === false || entry.isSymbolicLink() || TRANSIENT_SEGMENTS.has(entry.name)) continue
      const parsed = await readSkillFile(join(archiveRoot, entry.name, SKILL_FILE)).catch(() => undefined)
      if (parsed === undefined) continue
      const row = registry[entry.name] ?? {}
      const onFile = readState(parsed.data)
      rows.push({
        name: parsed.data.name ?? entry.name,
        description: String(parsed.data.description ?? ''),
        archivedAt: typeof row.archivedAt === 'string' ? row.archivedAt : '',
        reason: typeof row.archiveReason === 'string' ? row.archiveReason : '',
        uses: Number(row.uses ?? onFile.uses ?? 0),
        lastActivityAt: typeof row.lastActivityAt === 'string' ? row.lastActivityAt : ''
      })
    }
    return rows.sort((left, right) => left.name.localeCompare(right.name))
  }

  /**
   * The governance view for `GET /skills`: the interval anchor, the next due
   * time, headline counts and a read-only preview of the next sweep.
   *
   * @returns {Promise<{lastRunAt: string, nextRunAt: string, counts: object, preview: object}>} the status.
   */
  async status() {
    const state = await this.store.loadCuratorState()
    const lastRunAt = state.lastRunAt ?? ''
    const parsed = Date.parse(lastRunAt)
    const nextRunAt = Number.isFinite(parsed) ? new Date(parsed + INTERVAL_MS).toISOString() : ''
    const preview = await this.run({ dryRun: true })
    const archivedRows = await this.listArchived()
    return {
      lastRunAt,
      nextRunAt,
      counts: {
        archived: archivedRows.length,
        scanned: preview.counts.scanned,
        movedToStale: preview.counts.stale,
        wouldArchive: preview.counts.archived,
        skipped: preview.counts.skipped,
        active: preview.governance.active,
        stale: preview.governance.stale,
        pinned: preview.governance.pinned,
        locked: preview.governance.locked
      },
      preview: { movedToStale: preview.movedToStale, archived: preview.archived, skipped: preview.skipped }
    }
  }

  /**
   * Remove a directory tree bottom-up, but only while it is empty: nested
   * empty subdirectories are pruned first, then the parent. Any real file,
   * symlink or unreadable entry stops the removal, so nothing with content is
   * ever deleted.
   *
   * @param {string} dir - absolute directory path.
   * @returns {Promise<boolean>} true when the directory itself was removed.
   */
  async #pruneEmptyTree(dir) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return false
    }
    let empty = true
    for (const entry of entries) {
      if (entry.isDirectory() && entry.isSymbolicLink() === false) {
        const removed = await this.#pruneEmptyTree(join(dir, entry.name))
        if (removed === false) empty = false
      } else {
        empty = false
      }
    }
    if (empty === false) return false
    try {
      await rmdir(dir)
      return true
    } catch {
      return false
    }
  }

  /**
   * Remove now-empty `.archive/<name>/` trees left behind by a file-level
   * ledger rollback (the undo restores bytes but does not prune directories).
   * Recurses bottom-up so nested package subdirectories do not pin a name in
   * `conflict` forever.
   *
   * @returns {Promise<void>}
   */
  async pruneEmptyArchiveDirs() {
    const archiveRoot = join(this.skillRoot, '.archive')
    let entries
    try {
      entries = await readdir(archiveRoot, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory() === false || entry.isSymbolicLink()) continue
      await this.#pruneEmptyTree(join(archiveRoot, entry.name))
    }
  }

  /**
   * Remove a live skill directory when a rollback emptied it, so a later
   * restore of the same name does not collide with an empty shell. Only an
   * entirely empty tree is removed; any content keeps the directory.
   *
   * @param {string} name - the skill name.
   * @returns {Promise<boolean>} true when the directory was removed.
   */
  async pruneEmptySkillDir(name) {
    if (typeof name !== 'string' || SKILL_NAME.test(name) === false) return false
    return this.#pruneEmptyTree(join(this.skillRoot, name))
  }
}