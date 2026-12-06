#!/usr/bin/env node
/**
 * Runtime mutex lock for `npm run gate:mutate`.
 *
 * Prevents source edits, concurrent test runs (`test/run.mjs`), or secondary
 * mutation invocations from colliding while a mutation suite temporarily
 * rewrites repository source files on disk.
 *
 * Deadlock prevention guarantees:
 *   1. Atomic exclusive creation via `writeFileSync(..., { flag: 'wx' })`.
 *   2. Automatic stale recovery on corrupted JSON, dead PID (`process.kill(pid, 0)`),
 *      or elapsed lifetime past `DEFAULT_MAX_AGE_MS` (protects against PID reuse).
 *   3. Token-checked release (`releaseMutateLock`) so a process whose lock was
 *      force-unlocked cannot delete a newer holder's lock file.
 *   4. Explicit CLI unlock (`npm run mutate:unlock` / `-- --force`) + status query.
 */

import { randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const LOCK_FILE = '.mutate.lock'
export const DEFAULT_MAX_AGE_MS = 2 * 60 * 60 * 1000
export const CHILD_ENV_KEY = 'DSH_MUTATE_CHILD'
export const LOCK_PATH_ENV_KEY = 'DSH_MUTATE_LOCK_PATH'

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Resolve the lock file path for a workspace root or explicit override.
 *
 * @param {string} [root]
 * @param {string} [explicitPath]
 * @returns {string}
 */
export function resolveLockPath(root = DEFAULT_ROOT, explicitPath) {
  if (typeof explicitPath === 'string' && explicitPath.length > 0) return explicitPath
  const fromEnv = process.env[LOCK_PATH_ENV_KEY]
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv
  return join(root, LOCK_FILE)
}

/**
 * Check whether an OS process with `pid` is currently alive.
 *
 * @param {number} pid
 * @returns {boolean}
 */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

/**
 * Read and parse an existing lock file without throwing on missing or broken files.
 *
 * @param {string} filePath
 * @returns {object}
 */
export function readLockInfo(filePath) {
  let raw
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false }
    return { exists: true, corrupted: true, readError: err?.code ?? String(err) }
  }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, corrupted: true, raw }
    }
    return { exists: true, corrupted: false, ...parsed }
  } catch {
    return { exists: true, corrupted: true, raw }
  }
}

/**
 * Determine whether an existing lock record is stale and safe to reclaim.
 *
 * @param {object} info
 * @param {object} [options]
 * @returns {{ stale: boolean, reason: string, ageMs?: number }}
 */
export function isLockStale(info, { now = Date.now(), maxAgeMs = DEFAULT_MAX_AGE_MS, pidAlive = isPidAlive } = {}) {
  if (!info?.exists) return { stale: false, reason: 'absent' }
  if (info.corrupted === true || !Number.isInteger(info.pid) || info.pid <= 0) {
    return { stale: true, reason: 'corrupted' }
  }
  if (!pidAlive(info.pid)) {
    return { stale: true, reason: 'dead-pid' }
  }
  const startedMs = Date.parse(info.startedAt)
  if (!Number.isFinite(startedMs)) {
    return { stale: true, reason: 'corrupted' }
  }
  const ageMs = now - startedMs
  if (ageMs > maxAgeMs) {
    return { stale: true, reason: 'expired', ageMs }
  }
  return { stale: false, reason: 'alive', ageMs }
}

function unlinkQuiet(filePath) {
  try {
    unlinkSync(filePath)
    return true
  } catch (err) {
    if (err?.code === 'ENOENT') return false
    throw err
  }
}

const CLEANUP_LOCK_MAX_AGE_MS = 30_000
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4))

function pauseMs(ms) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms)
}

function sameLockRecord(a, b) {
  if (!a?.exists || !b?.exists) return false
  if (a.corrupted || b.corrupted) return a.corrupted === true && b.corrupted === true && a.raw === b.raw
  return a.token !== undefined && a.token === b.token
}

/**
 * Serialize stale-lock removal behind an exclusive `.cleanup` sibling lock so
 * two concurrent processes observing the same stale lock cannot race and
 * delete a fresh active lock written by the winner.
 *
 * @param {string} filePath
 * @param {object} expectedInfo
 * @param {object} [options]
 * @returns {{ status: 'cleaned' | 'replaced-live' | 'changed' | 'cleanup-busy', removedByOther?: boolean, latest?: object, staleReason?: string }}
 */
function tryCleanStaleLock(filePath, expectedInfo, { maxAgeMs = DEFAULT_MAX_AGE_MS, now, pidAlive = isPidAlive } = {}) {
  const cleanupPath = `${filePath}.cleanup`
  const cleanupToken = randomUUID()
  const cleanupPayload = {
    pid: process.pid,
    token: cleanupToken,
    startedAt: new Date().toISOString(),
  }

  let acquiredCleanup = false
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(cleanupPath, `${JSON.stringify(cleanupPayload)}\n`, { flag: 'wx', encoding: 'utf8' })
      acquiredCleanup = true
      break
    } catch (err) {
      if (err?.code !== 'EEXIST') return { status: 'cleanup-busy' }
      const cInfo = readLockInfo(cleanupPath)
      if (!cInfo.exists) continue
      const cStale = isLockStale(cInfo, { now: Date.now(), maxAgeMs: CLEANUP_LOCK_MAX_AGE_MS, pidAlive })
      if (cStale.stale) {
        unlinkQuiet(cleanupPath)
        continue
      }
      return { status: 'cleanup-busy' }
    }
  }
  if (!acquiredCleanup) return { status: 'cleanup-busy' }

  try {
    const latest = readLockInfo(filePath)
    if (!latest.exists) return { status: 'cleaned', removedByOther: true }
    const recheck = isLockStale(latest, { now: now ?? Date.now(), maxAgeMs, pidAlive })
    if (!recheck.stale) {
      return { status: 'replaced-live', latest }
    }
    if (!sameLockRecord(expectedInfo, latest)) {
      return { status: 'changed', latest }
    }
    unlinkQuiet(filePath)
    return { status: 'cleaned', removedByOther: false, staleReason: recheck.reason }
  } finally {
    const curCleanup = readLockInfo(cleanupPath)
    if (curCleanup.exists && !curCleanup.corrupted && curCleanup.token === cleanupToken) {
      unlinkQuiet(cleanupPath)
    }
  }
}

/**
 * Atomically acquire `.mutate.lock`, automatically reclaiming stale locks.
 *
 * @param {object} [options]
 * @returns {object}
 */
export function acquireMutateLock({
  root = DEFAULT_ROOT,
  lockPath,
  suites = [],
  command = '',
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  now,
  pidAlive = isPidAlive,
} = {}) {
  const filePath = resolveLockPath(root, lockPath)
  const token = randomUUID()
  const stamp = now ?? Date.now()
  const startedAt = new Date(stamp).toISOString()
  const payload = {
    pid: process.pid,
    token,
    startedAt,
    suites: Array.isArray(suites) ? suites : [],
    command: String(command ?? ''),
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, { flag: 'wx', encoding: 'utf8' })
      return {
        ok: true,
        filePath,
        token,
        pid: process.pid,
        startedAt,
        released: false,
      }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      const existing = readLockInfo(filePath)
      if (!existing.exists) continue
      const staleCheck = isLockStale(existing, { now: now ?? Date.now(), maxAgeMs, pidAlive })
      if (staleCheck.stale) {
        const cleaned = tryCleanStaleLock(filePath, existing, { maxAgeMs, now, pidAlive })
        if (cleaned.status === 'replaced-live') {
          return {
            ok: false,
            filePath,
            holder: cleaned.latest,
            staleCheck: { stale: false, reason: 'alive' },
            reason: `mutation lock is held by live PID ${cleaned.latest.pid} (started ${cleaned.latest.startedAt}). Wait for it to finish, or if stuck run: npm run mutate:unlock -- --force`,
          }
        }
        if (cleaned.status === 'cleaned' && cleaned.removedByOther === false) {
          console.error(
            `WARN [mutate-lock] removed stale lock (${cleaned.staleReason ?? staleCheck.reason}, pid=${existing.pid ?? 'unknown'}) at ${filePath}`,
          )
        } else if (cleaned.status === 'cleanup-busy') {
          pauseMs(15)
        }
        continue
      }
      return {
        ok: false,
        filePath,
        holder: existing,
        staleCheck,
        reason: `mutation lock is held by live PID ${existing.pid} (started ${existing.startedAt}). Wait for it to finish, or if stuck run: npm run mutate:unlock -- --force`,
      }
    }
  }

  return {
    ok: false,
    filePath,
    reason: 'failed to acquire mutation lock after stale-lock cleanup retry',
  }
}

/**
 * Release a previously acquired lock handle if its token still owns the file.
 *
 * @param {object | undefined} handle
 * @returns {boolean}
 */
export function releaseMutateLock(handle) {
  if (!handle || handle.released) return false
  handle.released = true
  const current = readLockInfo(handle.filePath)
  if (!current.exists) return false
  if (current.corrupted || current.token !== handle.token) return false
  return unlinkQuiet(handle.filePath)
}

/**
 * Guard external test runs (`test/run.mjs`) against running concurrently with `gate:mutate`.
 *
 * @param {object} [options]
 * @returns {object}
 */
export function assertNoActiveMutateLock({
  root = DEFAULT_ROOT,
  lockPath,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  now,
  pidAlive = isPidAlive,
  env = process.env,
} = {}) {
  if (env?.[CHILD_ENV_KEY] === '1') {
    return { ok: true, bypassed: true }
  }
  const filePath = resolveLockPath(root, lockPath)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const info = readLockInfo(filePath)
    if (!info.exists) return { ok: true }
    const staleCheck = isLockStale(info, { now: now ?? Date.now(), maxAgeMs, pidAlive })
    if (!staleCheck.stale) {
      return {
        ok: false,
        filePath,
        holder: info,
        reason: `mutation suite is currently running (PID ${info.pid}, started ${info.startedAt}). Do not run tests in parallel with gate:mutate — wait for it to finish, or if stuck run: npm run mutate:unlock -- --force`,
      }
    }
    const cleaned = tryCleanStaleLock(filePath, info, { maxAgeMs, now, pidAlive })
    if (cleaned.status === 'cleaned') {
      return {
        ok: true,
        cleanedStale: true,
        staleReason: cleaned.staleReason ?? staleCheck.reason,
        filePath,
        holder: info,
      }
    }
    if (cleaned.status === 'replaced-live') {
      return {
        ok: false,
        filePath,
        holder: cleaned.latest,
        reason: `mutation suite is currently running (PID ${cleaned.latest.pid}, started ${cleaned.latest.startedAt}). Do not run tests in parallel with gate:mutate — wait for it to finish, or if stuck run: npm run mutate:unlock -- --force`,
      }
    }
    if (cleaned.status === 'cleanup-busy') pauseMs(15)
  }
  const latest = readLockInfo(filePath)
  if (!latest.exists) return { ok: true }
  return {
    ok: false,
    filePath,
    holder: latest,
    reason: `mutation lock cleanup is contended at ${filePath}. Wait briefly or run: npm run mutate:unlock -- --force`,
  }
}

/**
 * Unlock a stale lock (or any lock when `force: true`).
 *
 * @param {object} [options]
 * @returns {object}
 */
export function unlockMutateLock({
  root = DEFAULT_ROOT,
  lockPath,
  force = false,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  now,
  pidAlive = isPidAlive,
} = {}) {
  const filePath = resolveLockPath(root, lockPath)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const info = readLockInfo(filePath)
    if (!info.exists) {
      return { ok: true, removed: false, status: 'absent', filePath }
    }
    const staleCheck = isLockStale(info, { now: now ?? Date.now(), maxAgeMs, pidAlive })
    if (staleCheck.stale) {
      const cleaned = tryCleanStaleLock(filePath, info, { maxAgeMs, now, pidAlive })
      if (cleaned.status === 'cleaned') {
        return {
          ok: true,
          removed: !cleaned.removedByOther,
          status: cleaned.removedByOther ? 'absent' : 'removed-stale',
          staleReason: cleaned.staleReason ?? staleCheck.reason,
          filePath,
          holder: info,
        }
      }
      if (cleaned.status === 'replaced-live') {
        if (force === true) {
          unlinkQuiet(filePath)
          return {
            ok: true,
            removed: true,
            status: 'removed-forced',
            staleReason: 'alive',
            filePath,
            holder: cleaned.latest,
          }
        }
        return {
          ok: false,
          removed: false,
          status: 'alive',
          filePath,
          holder: cleaned.latest,
          reason: `PID ${cleaned.latest.pid} is still alive (started ${cleaned.latest.startedAt}). Stop that process first or pass --force.`,
        }
      }
      if (cleaned.status === 'cleanup-busy') pauseMs(15)
      continue
    }
    if (force === true) {
      unlinkQuiet(filePath)
      return {
        ok: true,
        removed: true,
        status: 'removed-forced',
        staleReason: staleCheck.reason,
        filePath,
        holder: info,
      }
    }
    return {
      ok: false,
      removed: false,
      status: 'alive',
      filePath,
      holder: info,
      reason: `PID ${info.pid} is still alive (started ${info.startedAt}). Stop that process first or pass --force.`,
    }
  }
  return {
    ok: false,
    removed: false,
    status: 'contended',
    filePath,
    reason: `mutation lock at ${filePath} remained contended during cleanup; retry or pass --force.`,
  }
}

function parseCliArgs(argv) {
  let statusOnly = false
  let force = false
  let lockPath
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--status') statusOnly = true
    else if (arg === '--unlock') statusOnly = false
    else if (arg === '--force') force = true
    else if (arg === '--lock' && i + 1 < argv.length) {
      lockPath = argv[i + 1]
      i += 1
    } else if (arg.startsWith('--lock=')) {
      lockPath = arg.slice('--lock='.length)
    }
  }
  return { statusOnly, force, lockPath }
}

function runCli() {
  const { statusOnly, force, lockPath } = parseCliArgs(process.argv.slice(2))
  if (statusOnly) {
    const filePath = resolveLockPath(DEFAULT_ROOT, lockPath)
    const info = readLockInfo(filePath)
    if (!info.exists) {
      console.log(`unlocked (${filePath})`)
      process.exit(0)
    }
    const staleCheck = isLockStale(info)
    const state = staleCheck.stale ? `stale:${staleCheck.reason}` : 'alive'
    const suites = Array.isArray(info.suites) && info.suites.length > 0 ? info.suites.join(',') : 'none'
    console.log(
      `locked (${state}, pid=${info.pid ?? 'unknown'}, started=${info.startedAt ?? 'unknown'}, suites=${suites})`,
    )
    process.exit(0)
  }

  const res = unlockMutateLock({ root: DEFAULT_ROOT, lockPath, force })
  if (res.status === 'absent') {
    console.log('OK [mutate-lock] no active lock.')
    process.exit(0)
  }
  if (res.removed) {
    const kind = res.status === 'removed-stale' ? `stale (${res.staleReason})` : 'forced'
    console.log(`OK [mutate-lock] removed ${kind} lock at ${res.filePath} (pid=${res.holder?.pid ?? 'unknown'}).`)
    console.log('若上次变异异常中断，请运行 git status 核对，必要时用 git checkout -- <file> 恢复被变异源码。')
    process.exit(0)
  }
  console.error(`FAIL [mutate-lock] ${res.reason}`)
  process.exit(1)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runCli()
}
