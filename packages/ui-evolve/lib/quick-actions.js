/**
 * The user's own shortcut list.
 *
 * A row of buttons that run one of three things: a slash command, a web page,
 * or a prompt. It sits where the previous-turn summary sits, so it is read
 * dozens of times per session — which is why the whole list is one small JSON
 * file and the panel payload carries only its counts.
 *
 * ## Two scopes, one file
 *
 * An entry belongs either to `global` (every session, every workspace) or to
 * one project. A project is identified by a key derived from the session's
 * `cwd` rather than by the path itself: `basename(cwd)` plus the first eight
 * hex characters of `sha256(cwd)`. Two workspaces with the same directory name
 * are still two keys, and the absolute path — which can name a person, a
 * client, or a machine — never reaches the file.
 *
 * ## What the reader gets is a view, not an owner
 *
 * `forScope` answers one merged list with globals first and the project's
 * entries after, each segment in `order`. "Current session" is a third thing a
 * reader can pick, but it is not a third bucket: it is the project segment
 * narrowed to the ids this session actually used, and the caller applies that
 * narrowing. Keeping it out of storage is what stops the same prompt from being
 * saved three times with three names.
 *
 * ## Writes are whole-file and deliberate
 *
 * There is no history and no rollback, exactly as `session-store.js` argues.
 * The list is short, the last write wins, and the temp-file-plus-rename rules
 * out the only failure that would matter. A file that cannot be parsed is
 * renamed aside rather than overwritten: it is the only copy of a list a person
 * typed by hand, and silently starting from zero is the one outcome that would
 * be worse than refusing to load.
 *
 * @module @revxz/dsh-ui-evolve/quick-actions
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { stateDir } from '@revxz/dsh-evolve-core'

/** Bumped when the on-disk shape changes in a way old files cannot satisfy. */
export const VERSION = 1

/** How many entries one view may draw. The twentieth cell is the "+" button. */
export const MAX_ITEMS = 20

/**
 * How many entries one scope may hold.
 *
 * Nineteen, not twenty: the view draws at most twenty cells and the last one is
 * always the "+" button, so a scope that held twenty entries would fill the
 * view and leave nowhere to add. It is also what keeps one scope from squeezing
 * the other out of a merged view -- nineteen globals still leave the project's
 * first entry visible.
 */
export const MAX_ITEMS_SCOPE = 19

/** Longest name, in characters rather than bytes: 12 fits one grid cell at 48px. */
export const MAX_NAME = 12

/** Longest command, URL, or prompt. Generous for a prompt, far below the file cap. */
export const MAX_VALUE = 2000

/** Longest icon name. The dictionary's longest key is well under this. */
export const MAX_ICON = 40

/**
 * The whole file's ceiling.
 *
 * Twenty entries of two kilobytes cannot reach it; this exists so that a file
 * something else grew cannot be loaded into a panel that redraws every 60
 * seconds. A refused load is renamed aside like a corrupt one.
 */
export const MAX_FILE_BYTES = 65536

/** The three kinds the card draws, one colour each. */
export const KINDS = Object.freeze(['command', 'web', 'prompt'])

/** Generated ids, and the only ids the store will look up. */
export const SAFE_ID = /^qa_[a-z0-9]{8,16}$/

/** A project key is `name-hex`, and both halves are produced by `projectKeyFor`. */
export const SAFE_PROJECT_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}-[0-9a-f]{8}$/

/**
 * The host's session id, as the store will record it.
 *
 * Deliberately strict. The value round-trips: it is written to the file here,
 * read back in `list`, sent in the panel payload, and drawn into `data-*`
 * attributes. A host is the only real source, but the check is what keeps a
 * hand-edited file from putting a quote or a newline on that path.
 */
export const SAFE_SESSION = /^session-[A-Za-z0-9-]{1,80}$/

/**
 * Every icon name the UI can draw, and the three per-kind pools the picker
 * opens on.
 *
 * Kept on this side so a model-created entry cannot name an icon the card
 * cannot render. The pools are the picker's default view only — an entry may
 * use any icon in `QUICK_ICONS` — which is why the check below tests the union.
 */
export const QUICK_ICONS = Object.freeze([
  'check', 'x', 'plus', 'minus', 'search', 'refresh',
  'settings', 'copy', 'trash', 'edit', 'wand', 'scissors',
  'link', 'clipboard', 'clipboard-check', 'file', 'file-plus', 'folder',
  'folder-open', 'book', 'notebook', 'save', 'download', 'upload',
  'archive', 'terminal', 'code', 'braces', 'git-branch', 'git-merge',
  'commit', 'bug', 'test-tube', 'package', 'rocket', 'wrench',
  'hammer', 'database', 'server', 'cloud', 'cpu', 'globe',
  'compass', 'map', 'location', 'home', 'building', 'monitor',
  'smartphone', 'wifi', 'shield', 'lock', 'key', 'mail',
  'chat', 'users', 'user', 'bell', 'camera', 'image',
  'music', 'video', 'mic', 'speaker', 'mic-off', 'chart-bar',
  'chart-line', 'chart-pie', 'trending', 'list', 'grid', 'layout',
  'table', 'tag', 'bookmark', 'flag', 'star', 'heart',
  'zap', 'flame', 'bulb', 'target', 'info', 'help',
  'warning', 'clock', 'calendar', 'play', 'pause', 'stop',
  'send', 'truck', 'box', 'graduation',
])

/** The picker's opening view for each kind. */
export const KIND_ICONS = Object.freeze({
  command: Object.freeze([
    'terminal', 'code', 'play', 'refresh', 'rocket', 'package', 'test-tube', 'git-branch',
    'commit', 'bug', 'wrench', 'shield', 'database', 'server', 'cpu',
  ]),
  web: Object.freeze([
    'globe', 'link', 'compass', 'map', 'location', 'monitor', 'smartphone', 'wifi', 'home',
    'building', 'send', 'download', 'upload', 'cloud',
  ]),
  prompt: Object.freeze([
    'edit', 'wand', 'notebook', 'book', 'chat', 'mail', 'clipboard', 'clipboard-check',
    'image', 'bulb', 'target', 'list', 'file', 'graduation', 'bookmark',
  ]),
})

/** A set for the hot path, built once. */
const ICON_SET = new Set(QUICK_ICONS)

/**
 * Whether a value is a plain object.
 *
 * @param {unknown} value - the value.
 * @returns {boolean} true for objects that are not arrays or null.
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The key that names one project.
 *
 * Windows hands out `F:\work\app` and `f:/work/app` for the same directory, so
 * the path is folded to forward slashes with a lowercased drive letter before
 * hashing. The hash is over the full path and the readable half is the last
 * segment, which is what a person recognises in a settings row.
 *
 * @param {string} cwd - an absolute working directory.
 * @returns {string} `name-xxxxxxxx`, or `''` when there is no usable path.
 */
export function projectKeyFor(cwd) {
  if (typeof cwd !== 'string') return ''
  // A key is not a path, and keys reach this function whenever a caller has
  // only the key to sort by. Answering the key unchanged is what keeps
  // `segment(scope, key)` and `segment(scope, cwd)` the same lookup; without it
  // a key hashed as a path found nothing, and every move silently reordered
  // nothing while still writing the file.
  if (SAFE_PROJECT_KEY.test(cwd) === true) return cwd
  if (cwd.length === 0) return ''
  const slashed = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  if (slashed.length === 0) return ''
  // The drive letter is case-folded before anything else reads the string.
  // Hashing the unfolded path was the first version’s bug: `F:/work/app` as
  // `f:/work/app` named the same directory and produced two keys, so a project
  // entered on one line of the file disappeared on the next.
  const normalized = slashed.replace(/^([A-Za-z]):/, (_, letter) => `${letter.toLowerCase()}:`)
  const name = basename(normalized).replace(/[^A-Za-z0-9._-]+/gu, '-').slice(0, 48)
  const seed = name.replace(/^[^A-Za-z0-9]+/u, '').length > 0
    ? name.replace(/^[^A-Za-z0-9]+/u, '')
    : 'project'
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 8)
  return `${seed}-${digest}`
}

/**
 * Write a JSON file so that a reader never sees half of one.
 *
 * @param {string} path - absolute path.
 * @param {unknown} value - value to serialize.
 * @returns {Promise<void>}
 */
async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(value)}\n`, 'utf8')
  await rename(temporary, path)
}

/**
 * Whether a string is a page the browser tab will accept.
 *
 * The host's own address check refuses anything but http(s) and qualified
 * hosts, so a `file:` or `javascript:` value would be stored, drawn, and then
 * silently do nothing when clicked. Rejecting it at the door is the only place
 * the person can still see why.
 *
 * @param {string} value - the candidate URL.
 * @returns {boolean} true when it parses as http or https.
 */
function isWebValue(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Trim a value and reject the one character that would break the card's layout.
 *
 * @param {unknown} value - the candidate.
 * @returns {string} the trimmed string, or `''`.
 */
function clean(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  // Every line terminator, not just the two ASCII ones. U+2028 and U+2029 are
  // legal inside a JSON string and `trim()` leaves them in the middle, so a value
  // carrying one would reach the file as two lines -- and the cell shows one line
  // while a click submits both, which is exactly the "submitted unread" case the
  // command rule keeps refusing.
  return /[\n\r\u2028\u2029]/.test(trimmed) ? '' : trimmed
}

/**
 * The user's shortcut list, one JSON file.
 */
export class QuickActions {
  /**
   * @param {object} [options] - construction options.
   * @param {string} [options.root] - directory override, for tests.
   * @param {(...parts: any[]) => void} [options.log] - logger sink.
   */
  constructor(options = {}) {
    /**
     * The file, not the directory.
     *
     * One list for every session, so the location has to be scoped to the user
     * rather than to a conversation: it lives beside the ledger, under the
     * plugin's own state directory.
     */
    this.path = typeof options.root === 'string' && options.root.length > 0
      ? join(options.root, 'quick-actions.json')
      : join(stateDir(), 'quick-actions.json')
    /** @type {(...parts: any[]) => void} */
    this.log = typeof options.log === 'function' ? options.log : () => {}
    /**
     * The parsed document, once read.
     *
     * Held so a panel that draws the card on every repaint does not stat and
     * parse the same file fifty times a session. Invalidated on every
     * successful write and on `reset`.
     *
     * @type {{ version: number, items: object[] } | undefined}
     */
    this.cached = undefined
    /**
     * Segments holding more entries than the cap allows, as `overflowing` named
     * them. Empty for every file this build writes; non-empty means the file
     * came from a build with a larger cap or was edited by hand, and every write
     * is refused until it fits.
     *
     * @type {string[]}
     */
    this.overfull = []
    /** Serializes writes so two clicks cannot interleave read-modify-write. */
    this.queue = Promise.resolve()
  }

  /**
   * The current document.
   *
   * @returns {Promise<{ version: number, items: object[] }>} the list.
   */
  async read() {
    if (this.cached !== undefined) return this.cached
    const loaded = await this.load()
    this.cached = loaded
    return loaded
  }

  /**
   * Read and repair, never throwing.
   *
   * Four ways the file can be unusable, and all four end the same way: the file
   * is renamed aside and the list starts empty. The alternative — refusing to
   * serve — would take the card down for a reason nobody can see from the
   * panel.
   *
   * @returns {Promise<{ version: number, items: object[] }>} the list.
   */
  async load() {
    const empty = { version: VERSION, items: [] }
    let size = 0
    try {
      const info = await stat(this.path)
      size = info.size
    } catch (error) {
      if (error?.code === 'ENOENT') return empty
      this.log(`the quick actions file could not be inspected: ${error?.message ?? error}`)
      return empty
    }
    if (size > MAX_FILE_BYTES) {
      this.log(`the quick actions file is ${size} bytes, over the ${MAX_FILE_BYTES} byte cap`)
      await this.quarantine('oversized')
      return empty
    }
    let parsed
    try {
      parsed = JSON.parse(await readFile(this.path, 'utf8'))
    } catch (error) {
      this.log(`the quick actions file could not be parsed: ${error?.message ?? error}`)
      await this.quarantine('corrupt')
      return empty
    }
    if (!isRecord(parsed) || parsed.version !== VERSION || !Array.isArray(parsed.items)) {
      this.log(`the quick actions file has an unknown shape (version ${String(parsed?.version)})`)
      await this.quarantine('version')
      return empty
    }
    // Entries are re-validated on the way in rather than trusted. A file can be
    // edited by hand, and one hand-edited entry that fails must not take the
    // other nineteen with it.
    const items = []
    for (const candidate of parsed.items) {
      const checked = this.check(candidate, { partial: false })
      if (checked.ok === true) items.push(checked.item)
    }
    // `order` is rewritten on read so that a hand-edited file with duplicates
    // or gaps still sorts the way a person expects after the next write, and
    // so that the number means what it means everywhere else: a position
    // inside a segment, not inside the file. Numbering the file instead was
    // the bug a hand-written entry with `order: 99` found — it was drawn after
    // every project entry because its file-wide number was the largest.
    const doc = { version: VERSION, items }
    this.renumber(doc)
    // A file from an older cap, or one edited by hand, can hold more entries in
    // one scope than the cap allows. They are NOT dropped here: dropping them
    // would mean the next write to any other entry silently deletes the extras,
    // and unlike an oversized or corrupt file the person gets no copy to
    // recover. The file is served as it is and `overfull` makes every write
    // refuse until the person removes the entries themselves.
    this.overfull = this.overflowing(doc)
    if (this.overfull.length > 0) {
      this.log(`the quick actions file holds more than ${MAX_ITEMS_SCOPE} entries in ${this.overfull.join(', ')}`)
    }
    return doc
  }

  /**
   * Which segments hold more than the cap allows.
   *
   * @param {object} doc - the document.
   * @returns {string[]} one label per overfull segment, empty when all fit.
   */
  overflowing(doc) {
    const counts = new Map()
    for (const item of doc.items) {
      const label = item.scope === 'global' ? 'global' : `project ${item.projectKey ?? ''}`
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    const over = []
    for (const [label, count] of counts) {
      if (count > MAX_ITEMS_SCOPE) over.push(`${label} (${count})`)
    }
    return over
  }

  /**
   * Move an unusable file out of the way, keeping it.
   *
   * @param {string} why - the reason, used in the new name.
   * @returns {Promise<void>}
   */
  async quarantine(why) {
    const target = `${this.path}.${why}-${Date.now()}`
    try {
      await rename(this.path, target)
      this.log(`the quick actions file was set aside as ${target}`)
    } catch (error) {
      this.log(`the quick actions file could not be set aside: ${error?.message ?? error}`)
    }
  }

  /**
   * Run one write against a fresh read of the document.
   *
   * Every mutation goes through here so that two clicks in the same tick cannot
   * both read the same list and have the second silently overwrite the first.
   *
   * @param {(doc: { version: number, items: object[] }) => object | Promise<object>} mutator - the change.
   * @returns {Promise<object>} whatever the mutator answered.
   */
  mutate(mutator) {
    const run = this.queue.then(async () => {
      this.cached = undefined
      const doc = await this.read()
      // An overfull file is refused rather than trimmed: writing it back would
      // delete the entries the card cannot draw, and a person who edited the
      // file by hand deserves to be told instead of having their lines removed.
      if (this.overfull.length > 0) {
        return { ok: false, reason: `the shortcut file holds too many entries in ${this.overfull.join(', ')}; put one back by hand, or hand the file to an older copy` }
      }
      const answer = await mutator(doc)
      return answer
    })
    // A rejected write must not poison the chain for every later click.
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Persist the document.
   *
   * @param {{ version: number, items: object[] }} doc - the list.
   * @returns {Promise<{ ok: boolean, reason?: string }>} the result.
   */
  async save(doc) {
    const text = `${JSON.stringify({ version: VERSION, items: doc.items })}\n`
    const bytes = Buffer.byteLength(text, 'utf8')
    if (bytes > MAX_FILE_BYTES) {
      return { ok: false, reason: `the file would exceed ${MAX_FILE_BYTES} bytes` }
    }
    try {
      await writeJson(this.path, { version: VERSION, items: doc.items })
    } catch (error) {
      this.log(`the quick actions file could not be written: ${error?.message ?? error}`)
      return { ok: false, reason: 'the file could not be written' }
    }
    this.cached = { version: VERSION, items: doc.items.map((item) => ({ ...item })) }
    this.overfull = this.overflowing(doc)
    return { ok: true }
  }

  /**
   * Validate one entry.
   *
   * `partial` is what `update` needs: an omitted field is left alone, so the
   * caller can send only the name. A full check (`partial: false`) is what a
   * file read and `add` use.
   *
   * @param {unknown} input - the candidate entry.
   * @param {object} [options] - checking options.
   * @param {boolean} [options.partial] - allow missing fields.
   * @returns {{ ok: boolean, item?: object, reason?: string }} the verdict.
   */
  check(input, options = {}) {
    const partial = options.partial === true
    if (!isRecord(input)) return { ok: false, reason: 'an entry must be an object' }

    const scopeInput = input.scope
    if (scopeInput !== undefined && scopeInput !== 'global' && scopeInput !== 'project') {
      return { ok: false, reason: 'scope must be "global" or "project"' }
    }
    if (scopeInput === undefined && partial === false) {
      // Missing scope means "the project this was created in". A model that
      // forgets the field is far more likely to mean that than to mean global,
      // and a stray global entry is the one mistake the card cannot hide.
      return { ok: false, reason: 'scope is required' }
    }
    const scope = scopeInput ?? 'project'

    // A caller may say which project either by key or by working directory. The
    // directory is the friendlier one to pass in (a tool call has the session's
    // cwd, not a hash of it), so it is accepted and collapsed to the key here,
    // which keeps the check and the store agreeing on one shape.
    // A global entry has no key, full stop -- and that has to be decided before
    // `keyOf` runs, because `keyOf` answers the directory's key whenever the
    // caller passed a `cwd` (which `add` always does, since the route fills it in
    // from the session). Computing the key first turned every global save into
    // "a global entry has no projectKey".
    const global = scope === 'global'
    const keyInput = global ? undefined : this.keyOf(input)
    if (scope === 'project') {
      if (typeof keyInput !== 'string' || keyInput.length === 0) {
        return { ok: false, reason: 'projectKey is required for a project entry' }
      }
      if (SAFE_PROJECT_KEY.test(keyInput) === false) {
        return { ok: false, reason: 'projectKey must be the name-hash form projectKeyFor produces' }
      }
    } else if (typeof input.projectKey === 'string' && input.projectKey.length > 0) {
      return { ok: false, reason: 'a global entry has no projectKey' }
    }

    const kindInput = input.kind
    if (kindInput === undefined) {
      if (partial === false) return { ok: false, reason: 'kind is required' }
    } else if (KINDS.includes(kindInput) === false) {
      return { ok: false, reason: `kind must be one of ${KINDS.join(', ')}` }
    }
    const kind = kindInput ?? 'prompt'

    const name = clean(input.name)
    if (name.length === 0) {
      if (partial === false) return { ok: false, reason: 'name is required' }
    } else if (name.length > MAX_NAME) {
      return { ok: false, reason: `name must be at most ${MAX_NAME} characters` }
    }

    const value = clean(input.value)
    if (value.length === 0) {
      if (partial === false) return { ok: false, reason: 'value is required' }
    } else if (value.length > MAX_VALUE) {
      return { ok: false, reason: `value must be at most ${MAX_VALUE} characters` }
    } else if (kindInput !== undefined || partial === false) {
      // A `command` may now be a slash command or a shell line (`npm test`,
      // `node tools/x.mjs`, `./run.sh`). The old rule accepted only `/`, which
      // made "keep the command I just fixed" impossible in the person's own card
      // while a model suggestion holding the same text was refused at promotion
      // by a rule the person never chose. Clicking either one submits the text to
      // the conversation, so the risk the old rule was guarding -- free text
      // submitted unread -- is unchanged by accepting a program name, and
      // `clean()` above still refuses anything that is not one line.
      if (kind === 'web' && isWebValue(value) === false) {
        return { ok: false, reason: 'a web shortcut must be an http or https address' }
      }
    }

    const iconInput = input.icon
    if (iconInput !== undefined && iconInput !== '') {
      if (typeof iconInput !== 'string' || iconInput.length > MAX_ICON) {
        return { ok: false, reason: `icon must be a name of at most ${MAX_ICON} characters` }
      }
      if (ICON_SET.has(iconInput) === false) {
        return { ok: false, reason: `icon "${iconInput}" is not in the dictionary` }
      }
    }
    const icon = typeof iconInput === 'string' && iconInput.length > 0
      ? iconInput
      : (KIND_ICONS[kind] ?? []).at(0) ?? 'star'

    const id = typeof input.id === 'string' ? input.id : ''
    if (id.length > 0 && SAFE_ID.test(id) === false) {
      return { ok: false, reason: 'id must look like qa_ followed by 8-16 lowercase characters' }
    }

    // Which conversation made the entry. Only the card's "this session" filter
    // reads it, and a file written by an older build has none -- an entry with
    // no `sessionId` belongs to no single conversation and the filter leaves it
    // out rather than guessing. Bounded by SAFE_SESSION because the value is
    // echoed back through the panel payload into the DOM.
    const sessionInput = input.sessionId
    let sessionId = ''
    if (typeof sessionInput === 'string' && sessionInput.length > 0) {
      if (SAFE_SESSION.test(sessionInput) === false) {
        return { ok: false, reason: 'sessionId must be a host session id' }
      }
      sessionId = sessionInput
    }

    const item = {
      id,
      scope,
      kind,
      name,
      value,
      icon,
      order: Number.isFinite(input.order) ? input.order : 0,
      createdAt: typeof input.createdAt === 'number' ? input.createdAt : 0,
    }
    if (scope === 'project') item.projectKey = keyInput
    if (sessionId.length > 0) item.sessionId = sessionId
    return { ok: true, item }
  }

  /**
   * Entries belonging to one scope, in order.
   *
   * @param {{ items: object[] }} doc - the document.
   * @param {'global' | 'project'} scope - which segment.
   * @param {string} [cwd] - the working directory, for the project segment.
   * @returns {object[]} the segment.
   */
  segment(doc, scope, cwd) {
    if (scope === 'global') {
      return doc.items.filter((item) => item.scope === 'global').sort((left, right) => left.order - right.order)
    }
    // Accepts either a raw working directory or a key `projectKeyFor` already
    // produced — the card asks with a cwd, `add` and `move` only ever hold the
    // key. `projectKeyFor` answers a key unchanged, so both arrive here as one.
    // Either a working directory or a key: `add` and `move` hold a key,
    // `forScope`/`list` are asked with a cwd. `projectKeyFor` answers a key
    // unchanged, and "unchanged" is the whole point -- hashing a key a second
    // time would file an entry under a project that no session can ever name.
    const key = projectKeyFor(cwd)
    return doc.items
      .filter((item) => item.scope === 'project' && item.projectKey === key)
      .sort((left, right) => left.order - right.order)
  }

  /**
   * The project key of an entry's owner.
   *
   * @param {object} entry - an entry, or anything with `projectKey`/`cwd`.
   * @returns {string} the key, or '' when neither field says which project.
   */
  keyOf(entry) {
    // The directory wins when both are present. `cwd` is what the session knows
    // first-hand; a `projectKey` alongside it came from a caller and can be
    // stale or simply wrong, and letting it win files the entry under a project
    // no session can name again. Only key-only callers (the file, `move`) fall
    // back to the key.
    if (typeof entry?.cwd === 'string' && entry.cwd.length > 0) return projectKeyFor(entry.cwd)
    if (typeof entry?.projectKey === 'string' && entry.projectKey.length > 0) return entry.projectKey
    return projectKeyFor(undefined)
  }

  /**
   * Add one entry.
   *
   * @param {object} input - the entry.
   * @returns {Promise<object>} `{ ok, item }` or `{ ok:false, reason }`.
   */
  async add(input) {
    return this.mutate(async (doc) => {
      const checked = this.check(input, { partial: false })
      if (checked.ok !== true) return checked
      const draft = checked.item
      // A project entry stores the key, never the path: the file outlives the
      // directory, and a checkout that moved would otherwise leave the entry
      // pointing at a project that no longer exists under that name.
      if (draft.scope === 'project') draft.projectKey = this.keyOf(draft)
      const segment = this.segment(doc, draft.scope, draft.projectKey)
      // The cap is checked before the duplicate is answered away. A hand-edited
      // file can already hold two entries sharing one name, and answering
      // "already saved" there would hide that the card draws two identical cells.
      if (segment.length > MAX_ITEMS_SCOPE) {
        return { ok: false, reason: `this list holds more than ${MAX_ITEMS_SCOPE} entries; remove one first` }
      }
      if (segment.length >= MAX_ITEMS_SCOPE) {
        return { ok: false, reason: `this list already holds ${MAX_ITEMS_SCOPE} entries` }
      }
      // Same scope, same kind, same name: the person meant the entry they
      // already have. Answering with it rather than a duplicate is also what
      // keeps a model from filling the list with copies of one shortcut.
      const duplicate = doc.items.find((item) => item.scope === draft.scope
        && (item.projectKey ?? '') === (draft.projectKey ?? '')
        && item.kind === draft.kind
        && item.name === draft.name)
      if (duplicate !== undefined) return { ok: true, item: duplicate, duplicate: true }
      const item = {
        ...draft,
        id: `qa_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        // Appended to its own segment rather than to the file: `order` numbers
        // the segment, and a new entry that took `doc.items.length` would sort
        // after every global no matter where it was added.
        order: segment.length === 0 ? 0 : segment[segment.length - 1].order + 1,
        createdAt: Date.now(),
      }
      doc.items.push(item)
      // The new entry's number is meaningless until the file it lives in agrees
      // with it: `save` writes what `renumber` just laid out.
      this.renumber(doc)
      const saved = await this.save(doc)
      if (saved.ok !== true) {
        doc.items.pop()
        return saved
      }
      return { ok: true, item }
    })
  }

  /**
   * Rebuild the file's sequence, then number every segment 0, 1, 2 … on its own.
   *
   * `order` is a position inside a segment, never a position in the file: the
   * card draws globals first and the project after, and those two runs are
   * sorted independently. Numbering the whole file was the first version's bug
   * — moving a project entry to index 1 sorted it above the global it had been
   * drawn after.
   *
   * The order taken is `order` (what the caller just wrote), not the array's
   * current sequence, because `Array.prototype.sort` is only required to be
   * stable — it compares the copies `renumber` has already touched, so sorting
   * *and then* numbering would number the array as it was, not as it was meant
   * to be.
   *
   * @param {{ items: object[] }} doc - the document.
   * @returns {void}
   */
  renumber(doc) {
    const globals = doc.items.filter((item) => item.scope === 'global')
    const projects = new Map()
    for (const item of doc.items) {
      if (item.scope === 'global') continue
      const key = item.projectKey ?? ''
      const bucket = projects.get(key)
      if (bucket === undefined) projects.set(key, [item])
      else bucket.push(item)
    }
    const byOrder = (left, right) => left.order - right.order
    // Each item's own number is read before any of them is overwritten: the
    // comparator below would otherwise see the numbers this loop already wrote
    // and sort by a mix of the old and the new.
    const kept = new Map()
    for (const group of [globals, ...projects.values()]) group.sort(byOrder)
    for (const group of [globals, ...projects.values()]) {
      group.forEach((item, index) => kept.set(item, index))
    }
    // Segments are laid out by name so that the file is stable across
    // processes: two runs on the same content write the same bytes.
    const keys = [...projects.keys()].sort()
    const sequence = globals.slice()
    for (const key of keys) sequence.push(...projects.get(key))
    doc.items.splice(0, doc.items.length, ...sequence)
    for (const [item, index] of kept) item.order = index
  }

  /**
   * Everything one reader may draw.
   *
   * @param {'global' | 'project'} scope - which view.
   * @param {string} [cwd] - the session's working directory.
   * @returns {Promise<{ items: object[] }>} globals first, then the project.
   */
  async forScope(scope, cwd) {
    const doc = await this.read()
    if (scope === 'global') return { items: this.segment(doc, 'global').slice(0, MAX_ITEMS) }
    // The merged view is what the card draws: global entries first, then this
    // project's. Ancestors are deliberately not included — a session started in
    // a subdirectory of a project would then inherit that project's shortcuts,
    // and the same entry would appear twice when it matched both.
    const merged = [...this.segment(doc, 'global'), ...this.segment(doc, 'project', this.viewKey(doc, cwd))]
    return { items: merged.slice(0, MAX_ITEMS) }
  }

  /**
   * The project a view is asking about.
   *
   * A caller may hold the key already (a test, a tool with an agent id) or only
   * the working directory (the route). Both are honoured, and — the part that
   * bit once — a directory that matches no stored entry still resolves to the
   * project's *own* segment, which may be empty. Asking with the `projectKey` of
   * this test's fixture is the normal path; the working directory is the lucky
   * shortcut `projectKeyFor` folds onto the same key.
   *
   * @param {{ items: object[] }} doc - the document.
   * @param {string} [cwd] - a working directory or a key.
   * @returns {string} the key, or '' when neither form names one.
   */
  viewKey(doc, cwd) {
    const key = projectKeyFor(cwd)
    if (key.length > 0) return key
    return ''
  }

  /**
   * One of the card's three views, as the wire carries it.
   *
   * The filter lives here and not in `api.js` for the reason the three views
   * exist at all: they must not be able to disagree. `workspace` and `all` are
   * the store's own segments; `session` narrows `workspace` further.
   *
   * `all` is the global segment followed by this project's — the order the card
   * draws, global first. It is deliberately not "every project's entries": this
   * plugin keeps one state directory for one user, so other projects' shortcuts
   * would only be noise, and they would make the panel's counters grow for work
   * that is not on screen.
   *
   * @param {string} [filter] - `all` (default), `workspace` or `session`.
   * @param {string} [cwd] - the session's working directory.
   * @param {string} [agentId] - the session, when `filter` is `session`.
   * @returns {Promise<object[]>} the entries, in drawing order.
   */
  async list(filter, cwd, agentId) {
    const kind = filter === 'workspace' || filter === 'session' ? filter : 'all'
    const document = await this.read()
    if (kind === 'all') {
      const merged = [...this.segment(document, 'global'), ...this.segment(document, 'project', cwd)]
      return merged.slice(0, MAX_ITEMS)
    }
    // A workspace view is what the project segment holds; a session view is that
    // segment narrowed to the entries this conversation made. `session` is a view
    // over the same stored entries, never a third bucket: a shortcut does not
    // stop being a workspace shortcut because a conversation stopped showing it.
    //
    // It used to be "what this session has *used*", read from a browser-local
    // list of clicked ids. That made the filter look broken for the most obvious
    // case there is: make a shortcut in a conversation, switch to "当前会话",
    // and it is not there -- because "making it" was never recorded, only
    // "clicking it" was. Ownership is now stored on the entry (`sessionId`, set
    // by `add`), so the filter answers the question the label asks.
    const project = this.segment(document, 'project', cwd)
    if (kind === 'workspace') return project.slice(0, MAX_ITEMS)
    const owner = typeof agentId === 'string' ? agentId : ''
    if (owner.length === 0) return []
    return project.filter((item) => item.sessionId === owner).slice(0, MAX_ITEMS)
  }

  /**
   * Counts for the panel payload.
   *
   * @param {string} [cwd] - the session's working directory.
   * @returns {Promise<{ global: number, project: number, projectKey: string }>} the counts.
   */
  async counts(cwd) {
    const doc = await this.read()
    const key = projectKeyFor(cwd)
    return {
      global: doc.items.filter((item) => item.scope === 'global').length,
      project: doc.items.filter((item) => item.scope === 'project' && item.projectKey === key).length,
      projectKey: key,
    }
  }

  /**
   * Change one entry.
   *
   * @param {string} id - the entry's id.
   * @param {object} patch - the fields to change.
   * @returns {Promise<object>} `{ ok, item }` or `{ ok:false, reason }`.
   */
  async update(id, patch) {
    return this.mutate(async (doc) => {
      const index = doc.items.findIndex((item) => item.id === id)
      if (index === -1) return { ok: false, reason: 'no entry with that id' }
      const current = doc.items[index]
      if (!isRecord(patch) || Object.keys(patch).length === 0) return { ok: false, reason: 'nothing to change' }
      // `id` is pinned back rather than accepted: the entry keeps the id every
      // other caller holds, and renaming to one's own name is not a collision
      // because the entry is compared by object, not by the id in the merge.
      // `sessionId` is pinned the same way and for the same reason as `id` and
      // `scope`: it is not part of what an edit changes. `check` re-reads the
      // merged object, and only a *changed* name, icon, kind or value is the
      // author's to send -- an edit that dropped the owner would take the entry
      // out of the card's "this session" view for good, since no later edit can
      // put it back.
      const merged = {
        ...current,
        ...patch,
        id: current.id,
        scope: current.scope,
        projectKey: current.projectKey,
        sessionId: current.sessionId,
      }
      // A kind change re-checks the value against the new kind's rules, which is
      // why the whole entry is validated rather than only the changed fields.
      const checked = this.check(merged, { partial: false })
      if (checked.ok !== true) return checked
      // The same name inside one layer and one kind is the same shortcut: that
      // is the rule `add` answers a duplicate with. Renaming into it would
      // leave two entries the card draws identically, so it is refused.
      const clash = doc.items.some((other) => other !== current
        && other.scope === current.scope
        && other.kind === checked.item.kind
        && (other.scope === 'global' || other.projectKey === current.projectKey)
        && other.name === checked.item.name)
      if (clash === true) return { ok: false, reason: `another ${checked.item.kind} shortcut is called "${checked.item.name}"` }
      const item = { ...checked.item, createdAt: current.createdAt }
      doc.items[index] = item
      // Renaming does not change the numbers, but the entry is written back in
      // place, and `renumber` has to run so the file keeps segment numbering
      // even when a hand edit left duplicates behind.
      this.renumber(doc)
      const saved = await this.save(doc)
      if (saved.ok !== true) {
        doc.items[index] = current
        return saved
      }
      return { ok: true, item }
    })
  }

  /**
   * Delete one entry.
   *
   * @param {string} id - the entry's id.
   * @returns {Promise<{ ok: boolean, reason?: string }>} the result.
   */
  async remove(id) {
    return this.mutate(async (doc) => {
      const index = doc.items.findIndex((item) => item.id === id)
      if (index === -1) return { ok: false, reason: 'no entry with that id' }
      const [removed] = doc.items.splice(index, 1)
      this.renumber(doc)
      const saved = await this.save(doc)
      if (saved.ok !== true) {
        doc.items.splice(index, 0, removed)
        this.renumber(doc)
        return saved
      }
      return { ok: true }
    })
  }

  /**
   * Move one entry to an index inside its own segment.
   *
   * The segment is a consequence of the sort — globals first, then the project
   * — so a target outside it would either reorder nothing or imply that an
   * entry can change scope by being dragged, which it cannot. The index is
   * clamped to the segment instead, which is what a drag to the edge means.
   *
   * @param {string} id - the entry's id.
   * @param {number} toIndex - the destination index inside the segment.
   * @returns {Promise<object>} `{ ok }` or `{ ok:false, reason }`.
   */
  async move(id, toIndex) {
    return this.mutate(async (doc) => {
      const item = doc.items.find((candidate) => candidate.id === id)
      if (item === undefined) return { ok: false, reason: 'no entry with that id' }
      if (Number.isFinite(toIndex) === false) return { ok: false, reason: 'toIndex must be a number' }
      const mates = doc.items
        .filter((candidate) => candidate.scope === item.scope
          && (candidate.scope === 'global' || candidate.projectKey === item.projectKey))
        .sort((left, right) => left.order - right.order)
      const from = mates.indexOf(item)
      const to = Math.max(0, Math.min(mates.length - 1, Math.trunc(toIndex)))
      // A drag that lands where it started is not a write. The panel sends one
      // of these on every pointer-up inside the same cell.
      if (from === to) return { ok: true }
      const reordered = mates.slice()
      reordered.splice(from, 1)
      reordered.splice(to, 0, item)
      // The numbers and the file's sequence are both rewritten; a failed write
      // has to put them back, exactly as `update` and `remove` do, or the cache
      // and the panel keep an order the file never received and the first
      // repaint after a reload silently shows the old one again.
      const before = {
        orders: mates.map((candidate) => candidate.order),
        sequence: doc.items.slice(),
      }
      reordered.forEach((candidate, position) => {
        candidate.order = position
      })
      // The file's own sequence is rewritten too. `renumber` sorts it, which is
      // what makes a downstream read see the new order without sorting itself.
      this.renumber(doc)
      const saved = await this.save(doc)
      if (saved.ok !== true) {
        mates.forEach((candidate, position) => {
          candidate.order = before.orders[position]
        })
        doc.items.splice(0, doc.items.length, ...before.sequence)
        return saved
      }
      return { ok: true }
    })
  }

  /**
   * Drop the cached document.
   *
   * Tests use it; nothing in the product needs it, because every write clears
   * the cache itself.
   *
   * @returns {void}
   */
  reset() {
    this.cached = undefined
  }

  /**
   * Remove the file entirely. Tests only.
   *
   * @returns {Promise<void>}
   */
  async clear() {
    this.cached = undefined
    try {
      await unlink(this.path)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
}

/**
 * Build the store.
 *
 * @param {object} [options] - construction options.
 * @param {string} [options.root] - directory override, for tests.
 * @param {(...parts: any[]) => void} [options.log] - logger sink.
 * @returns {QuickActions} the store.
 */
export function createQuickActions(options = {}) {
  return new QuickActions(options)
}
