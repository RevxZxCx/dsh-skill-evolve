/**
 * Content-addressed skill audit ledger with fail-closed single-entry rollback.
 *
 * The existing `ledger.jsonl` (store.js) is an activity log: who did what,
 * when. This ledger is the *undo* log: every write to a skill file records the
 * exact bytes before and after, addressed by sha256, so any single entry can
 * be reverted without touching anything else.
 *
 * Layout under the state root:
 *
 * ```
 * skill-ledger.jsonl      one JSON entry per line, append-only
 * ledger-blobs/<sha256>   raw file contents, written once per distinct digest
 * ```
 *
 * Blob dedup is the whole cost story: a skill patched twenty times stores
 * twenty-one blobs, not twenty copies of an unchanged 8 KB body — identical
 * content hashes to the same name and is never written twice.
 *
 * **Telemetry, not a gate.** On the normal write path a ledger failure must
 * never block the skill write itself; callers catch and log. The one place
 * that *is* fail-closed is {@link SkillLedger.rollbackEntry}: it validates
 * every path, prechecks every blob, and appends a `pre-rollback` safety entry
 * before changing a single file. If any of those steps fails, the disk is
 * untouched.
 *
 * @module dsh-skill-evolve/skill-ledger
 */

import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { appendLedger } from './store.js'
import { isMissing } from './skillfile.js'

/** Directory segments never captured or restored: transient, not skill content. */
const TRANSIENT_SEGMENTS = new Set(['node_modules', '.git', 'venv', '.venv'])

/** Build an Error carrying a machine-readable code. */
function ledgerError(code, message) {
  return Object.assign(new Error(message), { code })
}

/**
 * The content-addressed ledger, rooted at the plugin state directory.
 */
export class SkillLedger {
  /**
   * @param {object} [options] - construction options.
   * @param {string} options.root - the state root (same root as `Store`).
   * @param {(...parts: string[]) => void} [options.log] - logger sink.
   */
  constructor(options) {
    this.root = options.root
    this.log = options.log ?? (() => {})
    this.ledgerPath = join(this.root, 'skill-ledger.jsonl')
    this.blobsDir = join(this.root, 'ledger-blobs')
  }

  /**
   * Validate one stored path against a skill root and return its POSIX form.
   *
   * Rollback writes files named by ledger entries, so a stored `../` or an
   * absolute path is an escape attempt, not a quirk to normalise away.
   *
   * @param {string} skillRoot - absolute skill root.
   * @param {string} path - root-relative path from an entry.
   * @returns {string} the validated relative POSIX path.
   * @throws {Error} code `unsafe-path` when the path escapes or is transient.
   */
  #safePath(skillRoot, path) {
    if (typeof path !== 'string' || path.length === 0 || isAbsolute(path)) {
      throw ledgerError('unsafe-path', `ledger path ${JSON.stringify(path)} is not a relative path`)
    }
    const root = resolve(skillRoot)
    const target = resolve(root, path)
    const rel = relative(root, target)
    if (rel.length === 0 || rel === '..' || rel.startsWith(`..${'\\'}`) || rel.startsWith('../') || isAbsolute(rel)) {
      throw ledgerError('unsafe-path', `ledger path ${JSON.stringify(path)} escapes the skill root`)
    }
    const posix = rel.split('\\').join('/')
    if (posix.split('/').some((segment) => TRANSIENT_SEGMENTS.has(segment))) {
      throw ledgerError('unsafe-path', `ledger path ${JSON.stringify(path)} names a transient directory`)
    }
    return posix
  }

  /**
   * Store one blob unless its digest already exists (delta dedup).
   *
   * The bytes land through a temp file + rename, never directly at the final
   * digest path: a crash mid-write would otherwise leave a truncated blob
   * that every later dedup hit trusts forever.
   *
   * @param {Buffer} content - raw bytes.
   * @returns {Promise<string>} the sha256 hex digest.
   */
  async #storeBlob(content) {
    const sha256 = createHash('sha256').update(content).digest('hex')
    const blobPath = join(this.blobsDir, sha256)
    try {
      await stat(blobPath)
      return sha256
    } catch (error) {
      if (!isMissing(error)) throw error
    }
    await mkdir(this.blobsDir, { recursive: true })
    const temporary = join(this.blobsDir, `${sha256}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`)
    try {
      await writeFile(temporary, content, { flag: 'wx' })
      await rename(temporary, blobPath)
    } catch (error) {
      await unlink(temporary).catch(() => {})
      // A concurrent writer storing the same digest is a success, not a race.
      // Windows refuses rename onto an existing target, so confirm the digest
      // really is there before shrugging; anything else is a real failure.
      try {
        await stat(blobPath)
      } catch {
        throw error
      }
    }
    return sha256
  }

  /**
   * Capture the current on-disk contents of the given paths.
   *
   * Absent files are simply omitted: an entry whose `before` lacks a path
   * that its `after` has records a creation, and rollback deletes it again.
   * Transient directories are skipped silently.
   *
   * @param {string} skillRoot - absolute skill root.
   * @param {string[]} paths - absolute paths, or paths relative to the root.
   * @returns {Promise<Array<{path: string, sha256: string}>>} captured files.
   */
  async snapshot(skillRoot, paths) {
    /** @type {Array<{path: string, sha256: string}>} */
    const captured = []
    for (const item of paths) {
      const absolute = isAbsolute(item) ? item : resolve(skillRoot, item)
      let posix
      try {
        posix = this.#safePath(skillRoot, relative(resolve(skillRoot), absolute))
      } catch {
        continue
      }
      let content
      try {
        content = await readFile(absolute)
      } catch (error) {
        if (isMissing(error)) continue
        throw error
      }
      const sha256 = await this.#storeBlob(content)
      captured.push({ path: posix, sha256 })
    }
    return captured
  }

  /**
   * Append one entry. Throws on IO failure — normal-path callers catch and
   * log (telemetry, not a gate); rollback treats a throw as abort.
   *
   * @param {object} input - entry fields.
   * @param {string} input.actor - `user`, `model` or `system`.
   * @param {string} input.action - e.g. `create`, `patch`, `invert`, `pre-rollback`.
   * @param {string} input.skill - skill name.
   * @param {string} [input.reason] - human-readable cause.
   * @param {Array<{path: string, sha256: string}>} [input.before] - pre-write capture.
   * @param {Array<{path: string, sha256: string}>} [input.after] - post-write capture.
   * @param {string} [input.rolledBackEntryId] - the entry a rollback reverts.
   * @returns {Promise<object>} the appended entry.
   */
  async append(input) {
    const entry = {
      id: randomUUID(),
      at: new Date().toISOString(),
      actor: input.actor,
      action: input.action,
      skill: input.skill,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      before: input.before ?? [],
      after: input.after ?? [],
      ...(input.rolledBackEntryId === undefined ? {} : { rolledBackEntryId: input.rolledBackEntryId })
    }
    await appendLedger(this.ledgerPath, entry)
    return entry
  }

  /**
   * Read every parsable entry, oldest first. Bad lines are skipped: a torn
   * tail line must not take the whole history offline.
   *
   * @returns {Promise<Array<object>>} entries.
   */
  async #readAll() {
    let raw
    try {
      raw = await readFile(this.ledgerPath, 'utf8')
    } catch (error) {
      if (isMissing(error)) return []
      throw error
    }
    const entries = []
    for (const line of raw.split('\n')) {
      if (line.length === 0) continue
      try {
        const parsed = JSON.parse(line)
        if (typeof parsed === 'object' && parsed !== null && typeof parsed.id === 'string') entries.push(parsed)
      } catch {
        continue
      }
    }
    return entries
  }

  /**
   * List entries newest-first, optionally filtered to one skill.
   *
   * @param {object} [filter] - listing filter.
   * @param {string} [filter.skill] - keep only this skill's entries.
   * @param {number} [filter.limit] - maximum entries returned (default 50).
   * @returns {Promise<Array<object>>} entries, newest first.
   */
  async listEntries(filter = {}) {
    const limit = Number.isFinite(filter.limit) && filter.limit > 0 ? filter.limit : 50
    const all = await this.#readAll()
    const kept = filter.skill === undefined ? all : all.filter((entry) => entry.skill === filter.skill)
    return kept.slice(-limit).reverse()
  }

  /**
   * Find one entry by id.
   *
   * @param {string} entryId - entry id.
   * @returns {Promise<object|undefined>} the entry.
   */
  async entryById(entryId) {
    const all = await this.#readAll()
    return all.find((entry) => entry.id === entryId)
  }

  /**
   * Revert one entry, fail-closed.
   *
   * Order matters and is the safety argument: validate paths → precheck every
   * `before` blob → append the `pre-rollback` safety entry (which itself
   * captures the current bytes, so the rollback is itself rollbackable) →
   * only then touch files. Any failure before the restore leaves the disk
   * exactly as it was.
   *
   * @param {string} entryId - the entry to revert.
   * @param {object} options - rollback options.
   * @param {string} options.skillRoot - absolute skill root the paths live under.
   * @returns {Promise<{entryId: string, safetyEntryId: string, skill: string}>} outcome.
   * @throws {Error} codes `not-found`, `empty-entry`, `unsafe-path`, `blob-missing`, `write-failed`.
   */
  async rollbackEntry(entryId, options) {
    const entry = await this.entryById(entryId)
    if (entry === undefined) throw ledgerError('not-found', `ledger entry ${entryId} not found`)
    const before = Array.isArray(entry.before) ? entry.before : []
    const after = Array.isArray(entry.after) ? entry.after : []
    if (before.length === 0 && after.length === 0) {
      throw ledgerError('empty-entry', `ledger entry ${entryId} records no file changes`)
    }

    const skillRoot = resolve(options.skillRoot)
    const beforePaths = before.map((item) => this.#safePath(skillRoot, item.path))
    const afterPaths = after.map((item) => this.#safePath(skillRoot, item.path))

    // Precheck every blob before writing anything, including the safety entry.
    // The digest comes from a file a person could have edited: validate its
    // shape before it becomes a path segment, and re-hash the bytes so a
    // truncated or swapped blob is refused rather than restored.
    const contents = new Map()
    for (const item of before) {
      if (typeof item.sha256 !== 'string' || /^[0-9a-f]{64}$/.test(item.sha256) === false) {
        throw ledgerError('unsafe-path', `ledger digest ${JSON.stringify(item.sha256)} for ${item.path} is not a sha256 hex digest`)
      }
      let content
      try {
        content = await readFile(join(this.blobsDir, item.sha256))
      } catch (error) {
        if (isMissing(error)) {
          throw ledgerError('blob-missing', `blob ${item.sha256} for ${item.path} is missing; refusing to roll back`)
        }
        throw error
      }
      const actual = createHash('sha256').update(content).digest('hex')
      if (actual !== item.sha256) {
        throw ledgerError('blob-missing', `blob ${item.sha256} for ${item.path} is corrupt (content hashes to ${actual}); refusing to roll back`)
      }
      contents.set(item.path, content)
    }

    const touched = [...new Set([...beforePaths, ...afterPaths])]
    const current = await this.snapshot(skillRoot, touched)
    const safety = await this.append({
      actor: 'user',
      action: 'pre-rollback',
      skill: entry.skill,
      reason: `rollback of ${entryId}`,
      before: current,
      after: before,
      rolledBackEntryId: entryId
    })

    try {
      for (const item of before) {
        const target = join(skillRoot, this.#safePath(skillRoot, item.path))
        await mkdir(dirname(target), { recursive: true })
        const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
        await writeFile(temporary, contents.get(item.path))
        await rename(temporary, target)
      }
      const beforeSet = new Set(beforePaths)
      for (const path of afterPaths) {
        if (beforeSet.has(path)) continue
        try {
          await unlink(join(skillRoot, path))
        } catch (error) {
          if (!isMissing(error)) throw error
        }
      }
    } catch (error) {
      throw ledgerError('write-failed', `rollback of ${entryId} failed mid-restore: ${/** @type {Error} */ (error).message}`)
    }

    return { entryId, safetyEntryId: safety.id, skill: entry.skill }
  }
}