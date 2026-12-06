/**
 * Write a source file, retrying while the platform holds it.
 *
 * The mutation suites rewrite the file under test and then restore it. Windows
 * returns `EBUSY`/`UNKNOWN` (`errno -4094`) when a watcher, an indexer, or a
 * browser process has the file open for a moment. A plain `writeFileSync`
 * throws, and the throw on the **restore** path is the dangerous one: the
 * mutated source stays on disk and the next run bakes it in. A failed mutate is
 * a skipped mutation; a failed restore is a corrupted checkout.
 *
 * Four suites had grown their own copy of this loop, with different attempt
 * counts and delays. One shared helper is what keeps the next suite from
 * skipping it — the speed suite had no copy at all, which is exactly where a
 * transient lock left `speed.js` mutated during this repository's own work.
 *
 * The wait is a synchronous spin because every caller is synchronous. The
 * delays are short and the retry count is small: this is a transient OS lock,
 * not an excuse to wait forever.
 *
 * @module scripts/write-with-retry
 */

import { writeFileSync } from 'node:fs'

/**
 * Errors that mean "somebody else holds the file for a moment".
 *
 * `UNKNOWN` is what Windows reports for the errno the repository has actually
 * seen (`-4094`); the others are the usual sharing/antivirus outcomes. A
 * different error — a missing directory, a full disk — is not retried: waiting
 * cannot fix it, and failing immediately keeps the real cause visible.
 */
const TRANSIENT = new Set(['EBUSY', 'UNKNOWN', 'EPERM', 'EACCES', 'EAGAIN', 'EMFILE'])

/**
 * Wait without yielding, matching the synchronous callers.
 *
 * @param {number} ms - how long to wait.
 */
function spin(ms) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    /* wait out the transient lock */
  }
}

/**
 * Write a file, retrying only while the OS says it is transiently busy.
 *
 * @param {string} path - the file to write.
 * @param {string} content - the exact bytes to write.
 * @param {object} [options] - test seams, never used by the suites.
 * @param {number} [options.attempts] - total attempts, including the first.
 * @param {number} [options.baseDelayMs] - first delay; later delays grow.
 * @param {((path: string, content: string, encoding: string) => void)} [options.write] - the writer.
 * @param {((ms: number) => void)} [options.wait] - the sleeper.
 * @returns {void}
 */
export function writeWithRetry(path, content, options = {}) {
  const attempts = Number.isInteger(options.attempts) && options.attempts > 0 ? options.attempts : 6
  const baseDelayMs = Number.isFinite(options.baseDelayMs) && options.baseDelayMs >= 0 ? options.baseDelayMs : 60
  const write = typeof options.write === 'function' ? options.write : writeFileSync
  const wait = typeof options.wait === 'function' ? options.wait : spin
  let last
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      write(path, content, 'utf8')
      return
    } catch (error) {
      last = error
      const transient = TRANSIENT.has(String(error?.code ?? ''))
      if (attempt === attempts - 1 || transient === false) throw error
      wait(baseDelayMs * (attempt + 1))
    }
  }
  // The loop either returned or threw; this keeps a zero-attempt misconfiguration
  // from silently succeeding without writing anything.
  throw last ?? new Error(`could not write ${path}`)
}

export { TRANSIENT }
