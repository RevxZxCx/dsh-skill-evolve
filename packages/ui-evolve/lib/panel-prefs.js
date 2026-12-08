/**
 * The panel's own choices, kept across restarts.
 *
 * ## Why this file exists
 *
 * A switch made inside the panel used to live in memory: `applyOverride` put it
 * in a plain object, `liveConfig()` layered that over the host config, and the
 * reply carried the note "this applies until the host restarts". For the
 * top-card switch that note was wrong in the most visible way there is — the
 * person moved the card from the summary to the shortcuts, restarted, and found
 * the summary back, so the setting read as broken rather than as temporary.
 *
 * ## Why not the host config
 *
 * The host owns its own config file, and a plugin that rewrites another
 * plugin's or the host's file can corrupt settings it does not understand.
 * That reasoning still holds: what is written here is the *plugin's* file, in
 * the plugin's own state directory, holding only keys this plugin reads. It is
 * layered exactly where the in-memory overrides were, so the host file stays
 * untouched and the effective config is still "host values plus this plugin's
 * choices".
 *
 * ## What is deliberately not here
 *
 * Only keys with no row of their own in the host's plugin settings dialog.
 * `topCard` and the three panel-only display preferences (`showSpeedBadge`,
 * `suggestSurface`, `reducedMotion`) are changed nowhere else, so the panel is
 * their only control and losing them on restart reads as a broken switch. Every
 * other panel setting has a real host row; a second copy here would be a split
 * brain the moment the two disagreed, and there is no way to tell which one the
 * person meant.
 *
 * The document shape did not change when the three keys were added, so the
 * version stays at 1: a file written by the older build holds only `topCard`,
 * which this build still accepts.
 *
 * @module @revxz/dsh-ui-evolve/lib/panel-prefs
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { stateDir } from '@revxz/dsh-evolve-core'

/** Bumped when the shape changes; a file of another version is ignored. */
export const PANEL_PREFS_VERSION = 1

/** The only keys this file may hold. A file with others is filtered on read. */
export const PREFERRED_KEYS = Object.freeze(['topCard', 'showSpeedBadge', 'showActivityCard', 'suggestSurface', 'reducedMotion'])

/** The values `topCard` may take, mirroring `config.js`. */
export const TOP_CARDS = Object.freeze(['recap', 'quick', 'git'])

/** The values `suggestSurface` may take, mirroring `config.js`. */
export const SUGGEST_SURFACES = Object.freeze(['both', 'chips', 'ghost'])

/**
 * Whether a value is one the panel would draw a card for.
 *
 * @param {unknown} value - the candidate.
 * @returns {boolean} true for a known top card.
 */
export function isTopCard(value) {
  return typeof value === 'string' && TOP_CARDS.includes(value)
}

/**
 * Whether a value is a surface the next-step offer can use.
 *
 * @param {unknown} value - the candidate.
 * @returns {boolean} true for a known surface.
 */
export function isSuggestSurface(value) {
  return typeof value === 'string' && SUGGEST_SURFACES.includes(value)
}

/**
 * Whether a key/value pair is one this build can apply.
 *
 * The type is per key, not "any JSON": a hand-edited `"showSpeedBadge": "no"` is
 * truthy in JavaScript, and letting it through would make the switch read as on
 * while the badge's own `!== false` guard also read it as on -- two answers to
 * one question.
 *
 * @param {string} key - one of `PREFERRED_KEYS`.
 * @param {unknown} value - the candidate.
 * @returns {boolean} true when the pair is valid.
 */
export function isValidPref(key, value) {
  if (key === 'topCard') return isTopCard(value)
  if (key === 'suggestSurface') return isSuggestSurface(value)
  if (key === 'showSpeedBadge' || key === 'showActivityCard' || key === 'reducedMotion') return typeof value === 'boolean'
  return false
}

/**
 * Write a JSON file so that a reader never sees half of one.
 *
 * The same temporary-then-rename as `quick-actions.js`; kept local rather than
 * shared because the two files are written by unrelated code paths and a
 * shared helper in `core` would be a dependency this file does not otherwise
 * need.
 *
 * @param {string} path - absolute path.
 * @param {unknown} value - value to serialize.
 * @returns {Promise<void>}
 */
async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value)}\n`, 'utf8')
    await rename(temporary, path)
  } catch (failure) {
    // Each attempt names its temporary file with a fresh uuid, so a leftover is
    // not overwritten by the next save -- it accumulates. Windows makes this
    // reachable rather than theoretical: a rename onto a file an indexer or a
    // virus scanner has open answers EPERM/EBUSY.
    await rm(temporary, { force: true }).catch(() => {})
    throw failure
  }
}

/**
 * The panel's saved choices.
 */
export class PanelPrefs {
  /**
   * @param {object} [options] - construction options.
   * @param {string} [options.root] - directory override, for tests.
   * @param {(...parts: any[]) => void} [options.log] - logger sink.
   */
  constructor(options = {}) {
    /** The file, not the directory. Beside the ledger and the shortcut list. */
    this.path = typeof options.root === 'string' && options.root.length > 0
      ? join(options.root, 'panel-prefs.json')
      : join(stateDir(), 'panel-prefs.json')
    /** @type {(...parts: any[]) => void} */
    this.log = typeof options.log === 'function' ? options.log : () => {}
    /**
     * The parsed document, or `undefined` before the first read.
     *
     * @type {{ version: number, prefs: Record<string, unknown> } | undefined}
     */
    this.cached = undefined
    /**
     * Serializes writes. Two switches pressed quickly would otherwise race on
     * the same temporary file name space and the last rename would win with
     * whichever document was built first.
     *
     * @type {Promise<unknown>}
     */
    this.writing = Promise.resolve()
  }

  /**
   * The saved choices, reading the file once.
   *
   * Every failure answers `{}` rather than throwing. This file is a
   * convenience: a corrupt or unreadable one must cost the person a default
   * card, not a panel that refuses to draw and an error on every repaint.
   *
   * @returns {Promise<Record<string, unknown>>} the saved keys.
   */
  async read() {
    if (this.cached !== undefined) return this.cached.prefs
    let parsed
    try {
      parsed = JSON.parse(await readFile(this.path, 'utf8'))
    } catch {
      // Missing is the normal first run; unreadable JSON is a hand edit or a
      // half-written file from an older build. Both mean "nothing saved".
      this.cached = { version: PANEL_PREFS_VERSION, prefs: {} }
      return this.cached.prefs
    }
    const prefs = {}
    const source = parsed?.version === PANEL_PREFS_VERSION && typeof parsed?.prefs === 'object' && parsed.prefs !== null
      ? parsed.prefs
      : {}
    for (const key of PREFERRED_KEYS) {
      // Only a value this build can apply is accepted. A file naming a card or
      // surface that was removed in a later version would otherwise put the
      // panel in a state it cannot draw.
      if (isValidPref(key, source[key]) === true) prefs[key] = source[key]
    }
    this.cached = { version: PANEL_PREFS_VERSION, prefs }
    return prefs
  }

  /**
   * Save one choice.
   *
   * A rejected value is not an error: it means the caller asked for a card this
   * build does not have, and there is nothing to keep.
   *
   * @param {string} key - one of `PREFERRED_KEYS`.
   * @param {unknown} value - the value.
   * @returns {Promise<{ok: boolean, reason?: string}>} whether it was written.
   */
  async set(key, value) {
    if (PREFERRED_KEYS.includes(key) === false) return { ok: false, reason: `"${key}" is not a saved preference` }
    if (isValidPref(key, value) === false) {
      const allowed = key === 'topCard'
        ? TOP_CARDS.join(', ')
        : key === 'suggestSurface'
          ? SUGGEST_SURFACES.join(', ')
          : 'a boolean'
      return { ok: false, reason: `${key} must be ${allowed}` }
    }
    // Queued behind the previous write, not run beside it. Two switches pressed
    // in the same frame would otherwise both read the old document, both build
    // their own, and leave whichever rename landed last on disk -- with the
    // other person's key gone. The chain is kept on `writing` so a caller that
    // never awaits still leaves the file consistent.
    const saved = this.writing.then(async () => {
      const prefs = { ...(await this.read()), [key]: value }
      await writeJson(this.path, { version: PANEL_PREFS_VERSION, prefs })
      this.cached = { version: PANEL_PREFS_VERSION, prefs }
      return { ok: true }
    }).catch((error) => {
      // A read-only state directory must not take the panel down with it. The
      // switch still applies for this process; only the restart memory is lost.
      this.log('panel prefs: could not save', String(error?.message ?? error))
      return { ok: false, reason: String(error?.message ?? error) }
    })
    this.writing = saved
    return saved
  }

  /** Forget what was read, so the next `read` hits the file again. */
  reset() {
    this.cached = undefined
  }
}

/**
 * Build the store.
 *
 * @param {object} [options] - see `PanelPrefs`.
 * @returns {PanelPrefs} the store.
 */
export function createPanelPrefs(options = {}) {
  return new PanelPrefs(options)
}
