/**
 * The write path every mutation suite restores its target through.
 *
 * The failure this pins is the one that corrupted a checkout during the
 * monitor-column work: Windows answered a restore with `UNKNOWN` (`errno
 * -4094`) while another process held the file, and a plain `writeFileSync`
 * left the mutated source on disk. The retry has to cover the transient codes
 * and must NOT swallow a real filesystem error — waiting cannot fix a full disk,
 * and a hidden `ENOSPC` is worse than a loud one.
 */

import { writeWithRetry, TRANSIENT } from '../scripts/write-with-retry.mjs'

let passed = 0
let failed = 0

function check(label, condition, detail) {
  if (condition) passed += 1
  else {
    failed += 1
    console.error(`FAIL ${label}${detail === undefined ? '' : ` -- ${detail}`}`)
  }
}

const noWait = () => {}

{
  const calls = []
  const writes = [
    Object.assign(new Error('busy'), { code: 'EBUSY' }),
    Object.assign(new Error('unknown'), { code: 'UNKNOWN', errno: -4094 }),
  ]
  writeWithRetry('C:/fake/target.js', 'const a = 1', {
    attempts: 6,
    baseDelayMs: 0,
    wait: noWait,
    write: (path, content, encoding) => {
      calls.push({ path, content, encoding })
      const failure = writes.shift()
      if (failure !== undefined) throw failure
    },
  })
  check('a transient lock is retried until the write lands', calls.length === 3, JSON.stringify(calls.length))
  check('the retry writes the exact content', calls[2]?.content === 'const a = 1', JSON.stringify(calls[2]?.content))
  check('the retry writes UTF-8', calls[2]?.encoding === 'utf8', String(calls[2]?.encoding))
}

{
  let calls = 0
  let thrown
  try {
    writeWithRetry('C:/fake/full.js', 'x', {
      attempts: 6,
      baseDelayMs: 0,
      wait: noWait,
      write: () => {
        calls += 1
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      },
    })
  } catch (error) {
    thrown = error
  }
  check('a full disk is not retried', calls === 1, String(calls))
  check('and its own error is what surfaces', thrown?.code === 'ENOSPC', String(thrown?.code))
}

{
  let calls = 0
  let thrown
  try {
    writeWithRetry('C:/fake/locked.js', 'x', {
      attempts: 3,
      baseDelayMs: 0,
      wait: noWait,
      write: () => {
        calls += 1
        throw Object.assign(new Error('locked'), { code: 'EPERM' })
      },
    })
  } catch (error) {
    thrown = error
  }
  check('a permanently locked file gets the configured attempts', calls === 3, String(calls))
  check('then the last lock error is thrown', thrown?.code === 'EPERM', String(thrown?.code))
}

check('the transient set names the Windows lock code', TRANSIENT.has('UNKNOWN') && TRANSIENT.has('EBUSY') && TRANSIENT.has('EPERM'), JSON.stringify([...TRANSIENT]))

// The caller-facing shape the suites rely on: no options at all is a valid call
// to the real writer. A throw is fine (the path does not exist), but it must be
// the filesystem error, not a TypeError from the helper.
{
  let thrown
  try {
    writeWithRetry('C:/definitely-not-a-real-directory/does-not-exist.js', 'x', { attempts: 1, baseDelayMs: 0 })
  } catch (error) {
    thrown = error
  }
  check('the real writer is the default and its error reaches the caller', thrown !== undefined && typeof thrown.code === 'string', String(thrown?.code))
}

console.log(`${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
