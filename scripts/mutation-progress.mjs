/**
 * `[i/N]` and OSC 9;4 progress for the mutation scripts.
 *
 * A long mutation run used to print one line per *outcome* and nothing while a
 * slow suite ran, so "the terminal is quiet" and "the run is wedged" looked
 * identical. This adds a numbered prefix to every step and, when the output is a
 * terminal that understands it (or `DSH_OSC_PROGRESS=1` asks for it), the
 * taskbar-progress sequence the new activity card reads.
 *
 * Nothing is written when stdout is captured: a CI log does not want raw escape
 * bytes, and `test/mutations.test.mjs` reads these scripts as text rather than
 * running them, so its expectations are unaffected.
 */

/** Whether escape sequences may be written. */
function oscEnabled() {
  return Boolean(process.stdout?.isTTY) || process.env.DSH_OSC_PROGRESS === '1'
}

/**
 * The prefix every step carries.
 *
 * @param {number} index - one-based step number.
 * @param {number} total - total steps.
 * @returns {string} `[i/N] `.
 */
export function progressPrefix(index, total) {
  return `[${index}/${total}] `
}

/**
 * Write one OSC 9;4 determinate frame.
 *
 * @param {number} index - one-based step number.
 * @param {number} total - total steps.
 * @returns {void}
 */
export function reportProgress(index, total) {
  if (oscEnabled() === false) return
  if (typeof total !== 'number' || total <= 0) return
  const percent = Math.max(0, Math.min(100, Math.round((index / total) * 100)))
  process.stdout.write(`\x1b]9;4;1;${percent}\x07`)
}

/** Clear the taskbar progress at the end of a run. */
export function clearProgress() {
  if (oscEnabled() === false) return
  process.stdout.write('\x1b]9;4;0\x07')
}
