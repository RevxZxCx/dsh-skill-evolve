/**
 * Tests for `scripts/mutation-lock.mjs` and its integration with `scripts/gate-mutate.mjs`
 * and `test/run.mjs`.
 *
 * Uses isolated temporary lock files and `DSH_MUTATE_LOCK_PATH` so the repository's
 * own `.mutate.lock` is never touched.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  acquireMutateLock,
  assertNoActiveMutateLock,
  CHILD_ENV_KEY,
  isLockStale,
  LOCK_PATH_ENV_KEY,
  readLockInfo,
  releaseMutateLock,
  unlockMutateLock,
} from '../scripts/mutation-lock.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..')
const lockScript = join(repoRoot, 'scripts', 'mutation-lock.mjs')
const gateMutateScript = join(repoRoot, 'scripts', 'gate-mutate.mjs')
const runnerScript = join(here, 'run.mjs')

let pass = 0
let fail = 0
function check(name, condition, detail = '') {
  if (condition) {
    pass += 1
    console.log(`  ok   ${name}`)
  } else {
    fail += 1
    console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`)
  }
}

const root = mkdtempSync(join(tmpdir(), 'dsh-mutate-lock-'))
try {
  // 1. Acquire & idempotent release
  {
    const lockPath = join(root, '1-basic.lock')
    const handle = acquireMutateLock({ lockPath, suites: ['scripts/mutate-speed.mjs'], command: 'test' })
    check('acquire creates lock file and returns ok handle', handle.ok === true && existsSync(lockPath))
    const info = readLockInfo(lockPath)
    check(
      'lock payload records pid, token, startedAt, and suites',
      info.exists && info.corrupted === false && info.pid === process.pid && info.token === handle.token && Array.isArray(info.suites) && info.suites[0] === 'scripts/mutate-speed.mjs',
      JSON.stringify(info),
    )
    check('release removes owned lock file', releaseMutateLock(handle) === true && !existsSync(lockPath))
    check('second release is an idempotent no-op', releaseMutateLock(handle) === false)
  }

  // 2. Contention against live holder
  {
    const lockPath = join(root, '2-contention.lock')
    const first = acquireMutateLock({ lockPath, suites: ['a'] })
    const second = acquireMutateLock({ lockPath, suites: ['b'] })
    check(
      'second acquire fails while live PID holds lock and prints unlock command',
      first.ok === true && second.ok === false && second.reason.includes(String(process.pid)) && second.reason.includes('mutate:unlock'),
      second.reason,
    )
    releaseMutateLock(first)
  }

  // 3. Token safety after forced replacement
  {
    const lockPath = join(root, '3-token.lock')
    const oldHandle = acquireMutateLock({ lockPath, suites: ['old'] })
    const forced = unlockMutateLock({ lockPath, force: true })
    const newHandle = acquireMutateLock({ lockPath, suites: ['new'] })
    check('forced unlock + re-acquire succeeds', forced.ok === true && forced.status === 'removed-forced' && newHandle.ok === true)
    const oldReleased = releaseMutateLock(oldHandle)
    check(
      'releasing stale handle after force-unlock cannot delete newer owner lock',
      oldReleased === false && existsSync(lockPath) && readLockInfo(lockPath).token === newHandle.token,
    )
    releaseMutateLock(newHandle)
  }

  // 4. Dead-PID auto-recovery
  {
    const lockPath = join(root, '4-dead-pid.lock')
    const deadChild = spawnSync(process.execPath, ['-e', ''])
    const deadPid = deadChild.pid
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: deadPid, token: 'dead-token', startedAt: new Date().toISOString(), suites: ['s'] }),
      'utf8',
    )
    const staleUnlock = unlockMutateLock({ lockPath, force: false })
    check('unlock without --force cleans dead-PID lock', staleUnlock.ok === true && staleUnlock.status === 'removed-stale' && !existsSync(lockPath), JSON.stringify(staleUnlock))

    writeFileSync(
      lockPath,
      JSON.stringify({ pid: deadPid, token: 'dead-token-2', startedAt: new Date().toISOString(), suites: ['s'] }),
      'utf8',
    )
    const reacquired = acquireMutateLock({ lockPath, suites: ['fresh'] })
    check('acquire automatically reclaims dead-PID lock', reacquired.ok === true && existsSync(lockPath))
    releaseMutateLock(reacquired)

    writeFileSync(
      lockPath,
      JSON.stringify({ pid: deadPid, token: 'dead-token-3', startedAt: new Date().toISOString(), suites: ['s'] }),
      'utf8',
    )
    const guard = assertNoActiveMutateLock({ lockPath, env: {} })
    check('runner guard auto-cleans dead-PID lock without failing', guard.ok === true && guard.cleanedStale === true && guard.staleReason === 'dead-pid' && !existsSync(lockPath), JSON.stringify(guard))
  }

  // 5. Expired TTL auto-recovery (protects against OS PID reuse)
  {
    const lockPath = join(root, '5-expired.lock')
    const oldStart = new Date(Date.now() - 20_000).toISOString()
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, token: 'old-token', startedAt: oldStart, suites: ['s'] }),
      'utf8',
    )
    const stale = isLockStale(readLockInfo(lockPath), { maxAgeMs: 1_000 })
    check('lock older than maxAgeMs is classified expired even if PID is alive', stale.stale === true && stale.reason === 'expired', JSON.stringify(stale))
    const handle = acquireMutateLock({ lockPath, maxAgeMs: 1_000, suites: ['fresh'] })
    check('acquire reclaims expired lock even when PID matches live process', handle.ok === true && handle.token !== 'old-token')
    releaseMutateLock(handle)
  }

  // 6. Corrupted lock recovery
  {
    const lockPath = join(root, '6-corrupted.lock')
    writeFileSync(lockPath, '{broken json', 'utf8')
    const guard = assertNoActiveMutateLock({ lockPath, env: {} })
    check('runner guard cleans corrupted lock file', guard.ok === true && guard.cleanedStale === true && guard.staleReason === 'corrupted' && !existsSync(lockPath))
    writeFileSync(lockPath, '{broken json', 'utf8')
    const handle = acquireMutateLock({ lockPath, suites: ['clean'] })
    check('acquire cleans corrupted lock file', handle.ok === true)
    releaseMutateLock(handle)
  }

  // 7. CLI tests (--status, --unlock, --force)
  {
    const lockPath = join(root, '7-cli.lock')
    const s0 = spawnSync(process.execPath, [lockScript, '--status', '--lock', lockPath], { encoding: 'utf8' })
    check('CLI --status reports unlocked when absent', s0.status === 0 && /unlocked/.test(s0.stdout), s0.stdout)

    const u0 = spawnSync(process.execPath, [lockScript, '--unlock', '--lock', lockPath], { encoding: 'utf8' })
    check('CLI --unlock is idempotent when absent', u0.status === 0 && /no active lock/.test(u0.stdout), u0.stdout)

    const live = acquireMutateLock({ lockPath, suites: ['mutate-speed'] })
    const s1 = spawnSync(process.execPath, [lockScript, '--status', '--lock', lockPath], { encoding: 'utf8' })
    check('CLI --status reports locked alive PID', s1.status === 0 && /locked \(alive/.test(s1.stdout) && s1.stdout.includes(String(process.pid)), s1.stdout)

    const u1 = spawnSync(process.execPath, [lockScript, '--unlock', '--lock', lockPath], { encoding: 'utf8' })
    check('CLI --unlock refuses live PID without --force', u1.status === 1 && /still alive/.test(u1.stderr) && existsSync(lockPath), u1.stderr)

    const u2 = spawnSync(process.execPath, [lockScript, '--unlock', '--force', '--lock', lockPath], { encoding: 'utf8' })
    check('CLI --unlock --force removes live lock and exits 0', u2.status === 0 && /removed forced lock/.test(u2.stdout) && !existsSync(lockPath), u2.stdout)
    releaseMutateLock(live)
  }

  // 8. test/run.mjs integration
  {
    const suitesDir = join(root, 'suites')
    mkdirSync(suitesDir, { recursive: true })
    writeFileSync(join(suitesDir, 'ok.test.mjs'), `console.log('1 passed, 0 failed')\nprocess.exit(0)\n`, 'utf8')
    const lockPath = join(root, '8-runner.lock')

    const baseEnv = { ...process.env, SKILL_EVOLVE_TEST_DIR: suitesDir, [LOCK_PATH_ENV_KEY]: lockPath }
    delete baseEnv[CHILD_ENV_KEY]

    const live = acquireMutateLock({ lockPath, suites: ['scripts/mutate-bundle.mjs'] })
    const blocked = spawnSync(process.execPath, [runnerScript], { encoding: 'utf8', env: baseEnv })
    check(
      'test/run.mjs exits 1 fast when live .mutate.lock is present',
      blocked.status === 1 && /FAIL \[test\/run\.mjs\]/.test(blocked.stderr) && /mutate:unlock/.test(blocked.stderr),
      blocked.stderr,
    )

    const childAllowed = spawnSync(process.execPath, [runnerScript], {
      encoding: 'utf8',
      env: { ...baseEnv, [CHILD_ENV_KEY]: '1' },
    })
    check(
      'test/run.mjs proceeds when DSH_MUTATE_CHILD=1 (child of gate:mutate)',
      childAllowed.status === 0 && /1 passed, 0 failed/.test(childAllowed.stdout),
      childAllowed.stdout + childAllowed.stderr,
    )
    releaseMutateLock(live)

    const deadChild = spawnSync(process.execPath, ['-e', ''])
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: deadChild.pid, token: 'dead-runner', startedAt: new Date().toISOString(), suites: [] }),
      'utf8',
    )
    const stalePass = spawnSync(process.execPath, [runnerScript], { encoding: 'utf8', env: baseEnv })
    check(
      'test/run.mjs auto-cleans stale lock and runs normally',
      stalePass.status === 0 && /1 passed, 0 failed/.test(stalePass.stdout) && !existsSync(lockPath),
      stalePass.stdout + stalePass.stderr,
    )
  }

  // 9. scripts/gate-mutate.mjs integration
  {
    const lockPath = join(root, '9-gate.lock')
    const live = acquireMutateLock({ lockPath, suites: ['scripts/mutate-native-panel.mjs'] })
    const gateEnv = { ...process.env, [LOCK_PATH_ENV_KEY]: lockPath }

    const listRes = spawnSync(process.execPath, [gateMutateScript, '--list'], { encoding: 'utf8', env: gateEnv })
    check('gate-mutate --list ignores lock and exits 0', listRes.status === 0 && existsSync(lockPath), listRes.stderr)

    const dryRes = spawnSync(process.execPath, [gateMutateScript, 'native-panel', '--dry-run'], { encoding: 'utf8', env: gateEnv })
    check('gate-mutate --dry-run ignores lock and exits 0', dryRes.status === 0 && existsSync(lockPath), dryRes.stderr)

    const blockedGate = spawnSync(process.execPath, [gateMutateScript, 'native-panel'], { encoding: 'utf8', env: gateEnv })
    check(
      'gate-mutate refuses to start while another live lock is held',
      blockedGate.status === 1 && /FAIL \[gate:mutate\]/.test(blockedGate.stderr),
      blockedGate.stderr,
    )
    releaseMutateLock(live)
  }

  // 10. TOCTOU race during stale-lock cleanup never unlinks a winner's fresh live lock
  {
    const deadChild = spawnSync(process.execPath, ['-e', ''])
    const deadPid = deadChild.pid

    // Scenario A: assertNoActiveMutateLock sees stale lock, concurrent winner replaces it before cleanup enters critical section
    const lockA = join(root, '10a-race-guard.lock')
    writeFileSync(
      lockA,
      JSON.stringify({ pid: deadPid, token: 'stale-a', startedAt: new Date().toISOString(), suites: ['old'] }),
      'utf8',
    )
    let winnerA = null
    const guardRace = assertNoActiveMutateLock({
      lockPath: lockA,
      env: {},
      pidAlive(pid) {
        if (pid === deadPid) {
          if (winnerA === null) {
            unlinkSync(lockA)
            winnerA = acquireMutateLock({ lockPath: lockA, suites: ['winner'] })
          }
          return false
        }
        return pid === process.pid
      },
    })
    check(
      'assertNoActiveMutateLock does not unlink a live lock created during stale-cleanup race',
      guardRace.ok === false && existsSync(lockA) && readLockInfo(lockA).token === winnerA?.token && !existsSync(`${lockA}.cleanup`),
      JSON.stringify({ guardRace, onDisk: readLockInfo(lockA) }),
    )
    releaseMutateLock(winnerA)

    // Scenario B: acquireMutateLock sees stale lock, concurrent winner replaces it before cleanup enters critical section
    const lockB = join(root, '10b-race-acquire.lock')
    writeFileSync(
      lockB,
      JSON.stringify({ pid: deadPid, token: 'stale-b', startedAt: new Date().toISOString(), suites: ['old'] }),
      'utf8',
    )
    let winnerB = null
    const acquireRace = acquireMutateLock({
      lockPath: lockB,
      suites: ['loser'],
      pidAlive(pid) {
        if (pid === deadPid) {
          if (winnerB === null) {
            unlinkSync(lockB)
            winnerB = acquireMutateLock({ lockPath: lockB, suites: ['winner'] })
          }
          return false
        }
        return pid === process.pid
      },
    })
    check(
      'acquireMutateLock refuses instead of deleting winner lock created during stale-cleanup race',
      acquireRace.ok === false && existsSync(lockB) && readLockInfo(lockB).token === winnerB?.token && !existsSync(`${lockB}.cleanup`),
      JSON.stringify({ acquireRace, onDisk: readLockInfo(lockB) }),
    )
    releaseMutateLock(winnerB)
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
