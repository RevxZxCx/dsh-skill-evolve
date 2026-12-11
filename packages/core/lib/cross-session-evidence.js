/**
 * Cross-session evidence: does any *other* session on this machine corroborate
 * a proposed skill, or contradict it?
 *
 * A skill distilled from one conversation is a hypothesis. The cheapest
 * independent check available locally is the host's own session transcripts:
 * if two other sessions tried the same procedure and succeeded, the skill
 * deserves to start `active`; if another session tried it and failed, starting
 * `active` would advertise a trap. This module answers that question with a
 * read-only scan and a deterministic verdict.
 *
 * Hard limits, all of which exist so the check can never become a cost centre:
 *
 * - at most {@link MAX_SESSIONS_SCAN} recent sessions, and never the session
 *   the proposal came from (a session cannot corroborate itself);
 * - at most one snippet per session, twenty snippets in total;
 * - plain `.jsonl`: 8 KB per file, 50 KB across the scan; `.zstd`: 512 KB
 *   compressed per session, 2 MB across the scan, 8 MB decompressed per
 *   session, and a 2 s wall-clock guard over the whole scan;
 * - any IO or decode failure degrades to `unavailable`, never an exception.
 *
 * The host persists each session as `session.v4.jsonl.zstd`: a JSONL event log
 * appended as *concatenated zstd frames*, one frame per write batch. Neither
 * `zstdDecompressSync` nor the streaming decoder advances past the first frame
 * on its own, so the scan walks frame boundaries by magic offset over streamed
 * chunks and decodes each frame slice independently. A truncated tail frame
 * (the read budget cut it) is skipped, not fatal.
 *
 * Reading only a file head is not enough: on real transcripts the first
 * `turn/end` lands well past the first compressed kilobytes, so the scan
 * streams line by line until it holds one hit snippet plus an outcome signal
 * (or a budget binds). Lines are assembled with `StringDecoder` so a CJK
 * character split across chunk boundaries survives, and oversized lines (giant
 * tool outputs) are never JSON-parsed — only cheap outcome signals are read
 * from them.
 *
 * zstd support is probed at runtime (`node:zlib` gained it in Node 22.15); on
 * older runtimes `.zstd` transcripts are skipped deterministically rather than
 * crashing the import.
 *
 * Pure with respect to the plugin: no store, no queue, no hint channel. The
 * caller computes this at submit time and persists the result on the candidate
 * row; it is never recomputed on the `/panel` hot path.
 *
 * @module dsh-skill-evolve/cross-session-evidence
 */

import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import * as zlib from 'node:zlib'
import { StringDecoder } from 'node:string_decoder'
import { dshHome } from './paths.js'

/** Most recent sessions one scan may look at. */
export const MAX_SESSIONS_SCAN = 30

/** Total snippets one scan may return, across all sessions. */
const MAX_SNIPPETS = 20

/** Total plain-`.jsonl` bytes one scan may read. */
const MAX_READ_BYTES = 50 * 1024

/** Per-file cap for plain `.jsonl`, so one huge transcript cannot spend the budget. */
const PER_FILE_BYTES = 8 * 1024

/** Total compressed bytes one scan may read across `.zstd` transcripts. */
const MAX_COMPRESSED_READ_BYTES = 2 * 1024 * 1024

/** Per-session compressed read cap for `.zstd` transcripts. */
const PER_SESSION_COMPRESSED_BYTES = 512 * 1024

/** Per-session decompressed byte cap, bounding CPU and line memory. */
const MAX_DECOMPRESSED_SESSION_BYTES = 8 * 1024 * 1024

/** Wall-clock guard for the whole scan. */
const SCAN_TIME_BUDGET_MS = 2000

/** Compressed bytes read per IO call. */
const READ_CHUNK_BYTES = 64 * 1024

/** Lines longer than this are giant tool outputs: signals only, never parsed. */
const MAX_LINE_CHARS = 32 * 1024

/** Longest excerpt kept per snippet. */
const MAX_SNIPPET_CHARS = 400

/** The zstd frame magic: `0xFD2FB528` little-endian on disk. */
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/** Runtime probe: static named zstd imports would crash Node 20–22.14. */
function zstdSupported() {
  return typeof zlib.createZstdDecompress === 'function'
}

/** Latin tokens too common to identify a procedure. */
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'when', 'use',
  'used', 'using', 'skill', 'skills', 'procedure', 'step', 'steps', 'then',
  'than', 'are', 'was', 'were', 'will', 'shall', 'should', 'would', 'can',
  'could', 'not', 'but', 'all', 'any', 'has', 'have', 'had', 'its', 'you',
  'your', 'our', 'their', 'they', 'them', 'how', 'what', 'why', 'which'
])

/**
 * Extract the matching vocabulary for one proposal: Latin keywords plus CJK
 * 2-grams, from the name, description, `whenToUse` and `paths` together.
 *
 * CJK has no word boundaries, so single characters match almost anything and
 * whole sentences match nothing; the 2-gram is the same compromise the search
 * index makes. Latin tokens are lowercased and split on hyphens so a kebab
 * name contributes its words rather than one unmatchable compound.
 *
 * @param {object} input - proposal fields.
 * @param {string} [input.name] - the skill name.
 * @param {string} [input.description] - one-line description.
 * @param {string} [input.whenToUse] - usage hint.
 * @param {string[]} [input.paths] - path globs the skill declares.
 * @returns {string[]} distinct keywords, longest first.
 */
export function extractEvidenceKeywords(input) {
  const parts = [input?.name, input?.description, input?.whenToUse]
  if (Array.isArray(input?.paths)) parts.push(...input.paths)
  const text = parts.filter((part) => typeof part === 'string').join(' ').toLowerCase()
  const keywords = new Set()
  for (const match of text.matchAll(/[a-z0-9][a-z0-9._]{2,}/g)) {
    if (STOPWORDS.has(match[0]) === false) keywords.add(match[0])
  }
  for (const run of text.matchAll(/[一-鿿]+/g)) {
    const segment = run[0]
    for (let index = 0; index + 2 <= segment.length; index += 1) {
      keywords.add(segment.slice(index, index + 2))
    }
  }
  return [...keywords].sort((left, right) => right.length - left.length)
}

/**
 * Decode one frame slice into the line scanner, keeping whatever a truncated
 * frame already yielded.
 *
 * The read budget cuts files mid-frame, and a big frame (a request header with
 * the whole tool catalogue can be 25 KB compressed) would otherwise contribute
 * nothing at all. The streaming decoder emits blocks as they complete, so the
 * events before the cut are still readable; the error at the cut is expected
 * and ends the frame rather than failing the scan.
 *
 * @param {Buffer} slice - one frame's compressed bytes (possibly truncated).
 * @param {object} scanner - the line scanner to feed.
 * @param {object} budget - `{decompressed, expired()}` shared per session.
 * @returns {Promise<void>} resolves when the frame is decoded, cut, or capped.
 */
function decodeFrameLines(slice, scanner, budget) {
  return new Promise((resolve) => {
    let decoder
    try {
      decoder = zlib.createZstdDecompress()
    } catch {
      resolve()
      return
    }
    let settled = false
    const finish = () => {
      if (settled === true) return
      settled = true
      try { decoder.destroy() } catch { /* already gone */ }
      resolve()
    }
    decoder.on('data', (chunk) => {
      budget.decompressed += chunk.length
      scanner.pushChunk(chunk)
      if (budget.decompressed >= MAX_DECOMPRESSED_SESSION_BYTES || scanner.done() === true || budget.expired() === true) finish()
    })
    decoder.on('error', finish)
    decoder.on('end', finish)
    decoder.on('close', finish)
    try {
      decoder.end(slice)
    } catch {
      finish()
    }
  })
}

/**
 * Stream a `.zstd` transcript frame by frame, feeding decoded lines to the
 * scanner until it is done or a budget binds.
 *
 * Frame boundaries are found by magic offset over the streamed chunks; a
 * candidate boundary that is really a magic-looking byte inside compressed
 * payload produces a truncated slice whose partial output is kept while the
 * next candidate is tried. The final frame is decoded against the remainder
 * at EOF or at the compressed cap, tolerating a budget-cut tail.
 *
 * @param {string} path - absolute transcript path.
 * @param {number} cap - compressed bytes this session may read.
 * @param {object} scanner - the line scanner to feed.
 * @param {object} budget - `{decompressed, expired()}` shared per session.
 * @returns {Promise<number>} compressed bytes actually read.
 */
async function scanZstdFile(path, cap, scanner, budget) {
  const handle = await open(path, 'r')
  let compressedRead = 0
  try {
    let pending = Buffer.alloc(0)
    let position = 0
    let eof = false
    while (eof === false && compressedRead < cap && scanner.done() === false && budget.expired() === false) {
      const want = Math.min(READ_CHUNK_BYTES, cap - compressedRead)
      const chunk = Buffer.alloc(want)
      const { bytesRead } = await handle.read(chunk, 0, want, position)
      position += bytesRead
      compressedRead += bytesRead
      eof = bytesRead < want
      const fresh = chunk.subarray(0, bytesRead)
      pending = pending.length === 0 ? fresh : Buffer.concat([pending, fresh])
      while (scanner.done() === false && budget.expired() === false && budget.decompressed < MAX_DECOMPRESSED_SESSION_BYTES) {
        const first = pending.indexOf(ZSTD_MAGIC)
        if (first === -1) {
          // No frame start here; keep only a tail that could still become one.
          pending = pending.subarray(Math.max(0, pending.length - 3))
          break
        }
        const next = pending.indexOf(ZSTD_MAGIC, first + 4)
        if (next === -1) {
          if (eof === false) {
            pending = pending.subarray(first)
            break
          }
          await decodeFrameLines(pending.subarray(first), scanner, budget)
          pending = Buffer.alloc(0)
          break
        }
        await decodeFrameLines(pending.subarray(first, next), scanner, budget)
        pending = pending.subarray(next)
      }
    }
    return compressedRead
  } finally {
    await handle.close()
  }
}

/**
 * Stream a plain `.jsonl` transcript head into the line scanner.
 *
 * @param {string} path - absolute transcript path.
 * @param {number} cap - bytes this file may read.
 * @param {object} scanner - the line scanner to feed.
 * @param {object} budget - `{expired()}` shared deadline.
 * @returns {Promise<number>} bytes actually read.
 */
async function scanPlainFile(path, cap, scanner, budget) {
  const handle = await open(path, 'r')
  let read = 0
  try {
    let position = 0
    while (read < cap && scanner.done() === false && budget.expired() === false) {
      const want = Math.min(READ_CHUNK_BYTES, cap - read)
      const chunk = Buffer.alloc(want)
      const { bytesRead } = await handle.read(chunk, 0, want, position)
      position += bytesRead
      read += bytesRead
      scanner.pushChunk(chunk.subarray(0, bytesRead))
      if (bytesRead < want) break
    }
    return read
  } finally {
    await handle.close()
  }
}

/**
 * Pull the plain text out of one transcript event, or `''` for events that
 * carry nothing a keyword could match.
 *
 * @param {object} event - one parsed JSONL event.
 * @returns {string} the searchable text.
 */
function eventText(event) {
  const data = event?.data
  if (data === undefined || data === null) return ''
  const contentText = (content) => Array.isArray(content)
    ? content.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n')
    : ''
  switch (event.type) {
    case 'user/message':
      return contentText(data.content)
    case 'assistant/message':
      return contentText(data.message?.content)
    case 'tool/call':
      return `${data.name ?? ''} ${typeof data.arguments === 'string' ? data.arguments : ''}`
    case 'tool/result':
      return contentText(data.message?.content)
    case 'command/done':
      return typeof data.text === 'string' ? data.text : ''
    case 'agent/inbox/spliced':
      return Array.isArray(data.inserted)
        ? data.inserted.map((message) => contentText(message?.content)).join('\n')
        : ''
    default:
      return ''
  }
}

/**
 * Build the incremental line scanner for one session.
 *
 * Chunks are decoded with `StringDecoder` so multi-byte characters split across
 * chunk boundaries survive. Lines up to {@link MAX_LINE_CHARS} are JSON-parsed
 * and matched; longer lines are giant tool outputs and contribute only cheap
 * outcome signals (`turn/end` reason kind, `"isError":true`), never a parse.
 * The scanner is `done()` once it holds a hit snippet and an outcome signal,
 * which lets the caller stop reading early.
 *
 * @param {string[]} keywords - vocabulary to match.
 * @returns {{state: object, pushChunk: Function, finish: Function, done: Function}} the scanner.
 */
function createLineScanner(keywords) {
  const state = { hits: 0, snippet: '', lastTurnKind: '', sawToolError: false }
  const utf8 = new StringDecoder('utf8')
  let line = ''
  let overflow = false

  const considerEvent = (event) => {
    if (event?.type === 'turn/end') {
      const kind = event?.data?.reason?.kind
      if (typeof kind === 'string') state.lastTurnKind = kind
      return
    }
    if (event?.type === 'tool/result' && event?.data?.message?.isError === true) state.sawToolError = true
    if (state.snippet.length > 0 || keywords.length === 0) return
    const body = eventText(event)
    if (body.length === 0) return
    const lower = body.toLowerCase()
    const matched = keywords.filter((keyword) => lower.includes(keyword))
    if (matched.length === 0) return
    state.hits = matched.length
    const at = lower.indexOf(matched[0])
    const from = Math.max(0, at - 80)
    state.snippet = body.slice(from, from + MAX_SNIPPET_CHARS).replace(/\s+/g, ' ').trim()
  }

  const rawSignals = (text) => {
    if (text.includes('"isError":true')) state.sawToolError = true
    if (text.includes('"type":"turn/end"')) {
      const kind = text.match(/"kind"\s*:\s*"([^"]+)"/)
      if (kind !== null) state.lastTurnKind = kind[1]
    }
  }

  const flush = () => {
    if (line.length > 0) {
      if (overflow === true) rawSignals(line)
      else {
        try {
          considerEvent(JSON.parse(line))
        } catch {
          // A torn line is skipped, not fatal.
        }
      }
    }
    line = ''
    overflow = false
  }

  const push = (text) => {
    let start = 0
    for (;;) {
      const nl = text.indexOf('\n', start)
      const part = nl === -1 ? text.slice(start) : text.slice(start, nl)
      if (overflow === true) {
        if (part.length > 0) rawSignals(part)
      } else if (line.length + part.length > MAX_LINE_CHARS) {
        const keep = Math.max(0, MAX_LINE_CHARS - line.length)
        line += part.slice(0, keep)
        overflow = true
        if (part.length > keep) rawSignals(part.slice(keep))
      } else {
        line += part
      }
      if (nl === -1) break
      flush()
      start = nl + 1
    }
  }

  return {
    state,
    pushChunk: (buffer) => push(utf8.write(buffer)),
    finish: () => {
      push(utf8.end())
      flush()
    },
    done: () => state.snippet.length > 0 && state.lastTurnKind !== ''
  }
}

/**
 * Enumerate session transcript files under a sessions directory, newest first.
 *
 * Handles the host layout (`sessions/<workspace>/session-<uuid>/…`) and a flat
 * directory of transcripts, which is what tests inject.
 *
 * @param {string} sessionsDir - absolute directory.
 * @returns {Promise<Array<{sessionId: string, path: string, mtimeMs: number}>>} candidates.
 */
async function listSessionFiles(sessionsDir) {
  const found = []
  const consider = async (path, sessionId) => {
    try {
      const info = await stat(path)
      if (info.isFile()) found.push({ sessionId, path, mtimeMs: info.mtimeMs })
    } catch {
      // Unreadable entries are skipped, not fatal.
    }
  }
  const entries = await readdir(sessionsDir, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(sessionsDir, entry.name)
    if (entry.isFile() && (entry.name.endsWith('.jsonl') || entry.name.endsWith('.jsonl.zstd'))) {
      await consider(full, entry.name.replace(/\.jsonl(\.zstd)?$/, ''))
      continue
    }
    if (entry.isDirectory() === false) continue
    // A session directory holds the transcript directly; a workspace directory
    // holds session directories one level down.
    const direct = join(full, 'session.v4.jsonl.zstd')
    try {
      const info = await stat(direct)
      if (info.isFile()) {
        found.push({ sessionId: entry.name, path: direct, mtimeMs: info.mtimeMs })
        continue
      }
    } catch {
      // Not a session directory; fall through to the workspace shape.
    }
    let nested
    try {
      nested = await readdir(full, { withFileTypes: true })
    } catch {
      continue
    }
    for (const child of nested) {
      if (child.isDirectory() === false) continue
      await consider(join(full, child.name, 'session.v4.jsonl.zstd'), child.name)
    }
  }
  return found.sort((left, right) => right.mtimeMs - left.mtimeMs)
}

/**
 * Evaluate cross-session evidence for one proposal. Never throws.
 *
 * Verdict rules (deterministic, in order):
 *
 * 1. nothing scanned → `unavailable` / `unverified`;
 * 2. contradictions at least as many as supporters → `contradicted` / `unverified`;
 * 3. two or more supporters and no contradiction → `strong` / `active`;
 * 4. one supporter → `moderate` / `unverified`;
 * 5. otherwise → `single-session` / `unverified`.
 *
 * Only `strong` suggests starting `active`; every other verdict keeps the
 * normal promotion path. The result is advisory: it never blocks a submit.
 *
 * @param {object} input - proposal and scan options.
 * @param {string} input.name - the skill name.
 * @param {string} [input.description] - one-line description.
 * @param {string} [input.whenToUse] - usage hint.
 * @param {string[]} [input.paths] - declared path globs.
 * @param {string} input.sourceSession - the proposing session, excluded from the scan.
 * @param {string} [input.sessionsDir] - override for the host sessions directory.
 * @param {Date} [input.now] - reference clock for `checkedAt`.
 * @returns {Promise<{checkedAt: string, sessionsScanned: number, supportingSessions: number, contradictingSessions: number, snippets: Array<{sessionId: string, excerpt: string, outcome: string}>, verdict: string, suggestedInitialStage: string}>} the evidence record.
 */
export async function evaluateCrossSessionEvidence(input) {
  const checkedAt = (input?.now ?? new Date()).toISOString()
  const unavailable = {
    checkedAt,
    sessionsScanned: 0,
    supportingSessions: 0,
    contradictingSessions: 0,
    snippets: [],
    verdict: 'unavailable',
    suggestedInitialStage: 'unverified'
  }
  const keywords = extractEvidenceKeywords(input)
  if (keywords.length === 0) return unavailable
  const sessionsDir = typeof input?.sessionsDir === 'string' && input.sessionsDir.length > 0
    ? input.sessionsDir
    : join(dshHome(), 'sessions')
  const source = String(input?.sourceSession ?? '')
  const sourceBare = source.replace(/^session-/, '')

  let candidates
  try {
    candidates = await listSessionFiles(sessionsDir)
  } catch {
    return unavailable
  }

  let plainBudget = MAX_READ_BYTES
  let compressedBudget = MAX_COMPRESSED_READ_BYTES
  const deadline = Date.now() + SCAN_TIME_BUDGET_MS
  let scanned = 0
  let supporting = 0
  let contradicting = 0
  const snippets = []
  for (const candidate of candidates.slice(0, MAX_SESSIONS_SCAN)) {
    if (Date.now() > deadline) break
    if (plainBudget <= 0 && compressedBudget <= 0) break
    if (candidate.sessionId === source || candidate.sessionId.replace(/^session-/, '') === sourceBare) continue
    const compressed = candidate.path.endsWith('.zstd')
    if (compressed === true && zstdSupported() === false) continue
    const mediaBudget = compressed === true ? compressedBudget : plainBudget
    if (mediaBudget <= 0) continue
    const scanner = createLineScanner(keywords)
    const budget = { decompressed: 0, expired: () => Date.now() > deadline }
    let read = 0
    try {
      read = compressed === true
        ? await scanZstdFile(candidate.path, Math.min(mediaBudget, PER_SESSION_COMPRESSED_BYTES), scanner, budget)
        : await scanPlainFile(candidate.path, Math.min(mediaBudget, PER_FILE_BYTES), scanner, budget)
    } catch {
      continue
    }
    scanner.finish()
    if (compressed === true) compressedBudget -= read
    else plainBudget -= read
    scanned += 1
    const { hits, snippet, lastTurnKind, sawToolError } = scanner.state
    if (hits === 0) continue
    const outcome = lastTurnKind === 'completed' ? 'success'
      : lastTurnKind !== '' ? 'failure'
      : sawToolError ? 'failure'
      : 'neutral'
    if (outcome === 'success') supporting += 1
    else if (outcome === 'failure') contradicting += 1
    if (snippets.length < MAX_SNIPPETS && snippet.length > 0) {
      snippets.push({ sessionId: candidate.sessionId, excerpt: snippet, outcome })
    }
  }

  let verdict
  if (scanned === 0) verdict = 'unavailable'
  else if (contradicting > 0 && contradicting >= supporting) verdict = 'contradicted'
  else if (supporting >= 2 && contradicting === 0) verdict = 'strong'
  else if (supporting >= 1) verdict = 'moderate'
  else verdict = 'single-session'
  return {
    checkedAt,
    sessionsScanned: scanned,
    supportingSessions: supporting,
    contradictingSessions: contradicting,
    snippets,
    verdict,
    suggestedInitialStage: verdict === 'strong' ? 'active' : 'unverified'
  }
}