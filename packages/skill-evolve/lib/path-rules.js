/**
 * `paths:` frontmatter rules — gitignore-style globs, matched in memory.
 *
 * A skill that declares `paths: ["src/**\/*.ts"]` is about files, not about
 * being browsed: it should reach the model when the session touches a matching
 * file, and it should not spend a catalog slot waiting for that moment. This
 * module is the matching half; the injection half lives in `index.js`.
 *
 * Two constraints shape everything here:
 *
 * 1. **Zero disk IO per event.** Matching runs on `tool/call` / `tool/result`
 *    inside the host's turn loop. Compiled regexes are cached (LRU, capped),
 *    and the caller holds the rule index in memory — a match is pure CPU.
 * 2. **A bad pattern degrades to "no match", never to a throw.** The rules
 *    come from frontmatter a person or a model wrote; one malformed glob must
 *    not take the turn down.
 *
 * Glob semantics follow the OpenHands `PathTrigger` subset the design froze:
 * `**\/` → any depth (including none), `**` → anything, `*` → one segment
 * (no `/`), `?` → one character. A pattern without a slash matches the
 * basename at any depth, like gitignore.
 *
 * @module dsh-skill-evolve/path-rules
 */

/** Compiled patterns kept before the least-recently-used one is evicted. */
const COMPILE_CACHE_CAP = 512

/** @type {Map<string, RegExp|null>} pattern → compiled regex (null = invalid). */
const compiled = new Map()

/** Argument keys that carry a file path across the host's tool surface. */
const PATH_KEYS = ['file_path', 'filePath', 'path', 'notebook_path', 'notebookPath', 'filename']

/**
 * Translate one glob into a regex source string.
 *
 * @param {string} pattern - the glob.
 * @returns {string} regex source.
 */
function globToSource(pattern) {
  let out = ''
  let index = 0
  while (index < pattern.length) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        if (pattern[index + 2] === '/') {
          out += '(?:.*/)?'
          index += 3
          continue
        }
        out += '.*'
        index += 2
        continue
      }
      out += '[^/]*'
      index += 1
      continue
    }
    if (char === '?') {
      out += '[^/]'
      index += 1
      continue
    }
    out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    index += 1
  }
  return out
}

/**
 * Compile one glob, with an LRU cache so repeated events stay allocation-free.
 *
 * @param {string} pattern - the glob from frontmatter.
 * @returns {RegExp|null} anchored regex, or null for an unusable pattern.
 */
export function compilePathRule(pattern) {
  if (typeof pattern !== 'string' || pattern.trim().length === 0) return null
  const cached = compiled.get(pattern)
  if (cached !== undefined) {
    // Refresh recency: delete + set moves the key to the newest position.
    compiled.delete(pattern)
    compiled.set(pattern, cached)
    return cached
  }
  let regex = null
  try {
    const trimmed = pattern.trim().replace(/^\.\//, '')
    const source = globToSource(trimmed)
    regex = trimmed.includes('/') ? new RegExp(`^${source}$`) : new RegExp(`^(?:.*/)?${source}$`)
  } catch {
    regex = null
  }
  if (compiled.size >= COMPILE_CACHE_CAP) {
    const oldest = compiled.keys().next()
    if (oldest.done !== true) compiled.delete(oldest.value)
  }
  compiled.set(pattern, regex)
  return regex
}

/**
 * Whether a workspace-relative POSIX path matches any of a skill's rules.
 *
 * @param {string[]} rules - the skill's glob patterns.
 * @param {string} path - workspace-relative POSIX path.
 * @returns {boolean} true on the first matching rule.
 */
export function matchPathRules(rules, path) {
  if (!Array.isArray(rules) || typeof path !== 'string' || path.length === 0) return false
  return rules.some((rule) => compilePathRule(rule)?.test(path) === true)
}

/**
 * Extract workspace-relative POSIX file paths from a tool event.
 *
 * Reads only well-known argument keys — never the raw command text — so a
 * shell invocation that merely mentions a path in prose does not fire a rule.
 * `tool/call` arguments arrive as streamed JSON text and may be incomplete;
 * an unparsable payload simply contributes nothing, and the paired
 * `tool/result` gets another chance.
 *
 * @param {object} event - the host session event.
 * @param {string} workspace - absolute workspace root ('' when unknown).
 * @returns {string[]} unique relative POSIX paths, possibly empty.
 */
export function touchedPathsOf(event, workspace) {
  const type = event?.type
  if (type !== 'tool/call' && type !== 'tool/result') return []

  /** @type {string[]} */
  const raw = []
  const collect = (value) => {
    if (value === null || typeof value !== 'object') return
    for (const key of PATH_KEYS) {
      const item = value[key]
      if (typeof item === 'string' && item.length > 0) raw.push(item)
    }
    if (Array.isArray(value.paths)) {
      for (const item of value.paths) {
        if (typeof item === 'string' && item.length > 0) raw.push(item)
      }
    }
  }
  if (type === 'tool/call') {
    let args = event?.data?.arguments
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args)
      } catch {
        args = undefined
      }
    }
    collect(args)
  } else {
    collect(event?.data)
    collect(event?.data?.result)
    // The host records what a tool actually produced in `meta` (meta.path /
    // meta.paths / meta.filePath) — the paired second chance for a call whose
    // streamed arguments never parsed. Same shape the transcript card reads.
    collect(event?.data?.meta)
  }
  if (raw.length === 0) return []

  const root = String(workspace ?? '').replaceAll('\\', '/').replace(/\/+$/, '')
  /** @type {string[]} */
  const out = []
  for (const item of raw) {
    let path = item.replaceAll('\\', '/')
    const absolute = path.startsWith('/') || /^[a-zA-Z]:\//.test(path)
    if (absolute) {
      if (root.length === 0) continue
      // Windows paths are case-insensitive; a drive-letter case difference
      // must not make a file inside the workspace look foreign.
      if (!path.toLowerCase().startsWith(`${root.toLowerCase()}/`)) continue
      path = path.slice(root.length + 1)
    }
    if (path.length === 0 || path.startsWith('/')) continue
    const segments = path.split('/')
    if (segments.includes('..')) continue
    // Strip `.` segments the way `compilePathRule` strips a leading `./`, so a
    // tool reporting `./src/a.ts` still hits the rule `src/**/*.ts`.
    path = segments.filter((segment) => segment.length > 0 && segment !== '.').join('/')
    if (path.length === 0) continue
    out.push(path)
  }
  return [...new Set(out)]
}