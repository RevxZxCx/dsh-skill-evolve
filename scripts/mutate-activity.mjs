// Prove the activity tracker and the job-progress parser actually guard
// something.
//
// The feature's central promise is "never invent a percentage", and its second
// is "a foreground command is not history". Both are rules made of small
// conditions; each mutation below removes one and expects the unit suites to
// notice. A mutation that changes behaviour and kills no assertion is reported
// as SURVIVED and fails the run.
//
// Restoration is in-memory: the original text is kept in this process and
// written back after every mutation. Never `git checkout` here — an uncommitted
// working tree is the normal state while iterating.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeWithRetry } from './write-with-retry.mjs'
import { clearProgress, progressPrefix, reportProgress } from './mutation-progress.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const progress = path.join(repo, 'packages', 'ui-evolve', 'lib', 'job-progress.js')
const activity = path.join(repo, 'packages', 'ui-evolve', 'lib', 'activity.js')

const SUITES = ['test/job-progress.test.mjs', 'test/activity.test.mjs']

function run(suites) {
  let failed = 0
  for (const suite of suites) {
    try {
      const output = execFileSync('node', [suite], { cwd: repo, encoding: 'utf8', stdio: 'pipe' })
      const tally = /(\d+) passed, (\d+) failed/.exec(output)
      if (tally === null) return -1
      failed += Number(tally[2])
    } catch (error) {
      const output = `${error.stdout ?? ''}${error.stderr ?? ''}`
      const tally = /(\d+) passed, (\d+) failed/.exec(output)
      if (tally === null) return -1
      failed += Number(tally[2])
    }
  }
  return failed
}

const mutations = [
  {
    label: 'OSC state 1 is read as state 2',
    file: progress,
    from: '    if (state === 1) {',
    to: '    if (state === 2) {',
    suites: ['test/job-progress.test.mjs'],
    why: 'state 1 carries the determinate percentage; reading it as a warning loses the number',
  },
  {
    label: 'the ANSI stripper leaves CSI codes in place',
    file: progress,
    from: "    .replace(CSI_SEQUENCE, '')\n",
    to: '',
    suites: ['test/job-progress.test.mjs'],
    why: 'colour codes become part of the "cleaned" line and every card shows escape soup',
  },
  {
    label: 'a carriage-return redraw keeps the old tail',
    file: progress,
    from: `            state.column = 0
            if (carriage[part + 1].length > 0) state.partial = ''`,
    to: '            state.column = 0',
    suites: ['test/job-progress.test.mjs'],
    why: "a shorter redraw leaves the previous frame's tail on screen (`40%...30%...`)",
  },
  {
    label: 'validFraction accepts a numerator above the denominator',
    file: progress,
    from: '  return Number.isInteger(current) && Number.isInteger(total) &&\n    current >= 0 && total >= 2 && current <= total',
    to: '  return Number.isInteger(current) && Number.isInteger(total) && current >= 0',
    suites: ['test/job-progress.test.mjs'],
    why: '11/10 is not 110%, it is a counter moving backwards or a different denominator',
  },
  {
    label: 'a bare fraction is believed after one rise',
    file: progress,
    from: '    if (rises >= MIN_FRACTION_RISES) {',
    to: '    if (rises >= 1) {',
    suites: ['test/job-progress.test.mjs'],
    why: 'one match can be a date, a ratio or a version; two rises on the same denominator cannot',
  },
  {
    label: 'a bare fraction is never promoted',
    file: progress,
    from: '      const bare = bracket ?? PAREN_FRACTION.exec(cleaned) ?? BARE_FRACTION.exec(cleaned)',
    to: '      const bare = null',
    suites: ['test/job-progress.test.mjs'],
    why: 'the card would stay indeterminate through a run that prints `[48/74]` every line',
  },
  {
    label: 'a Step fraction is only a candidate',
    file: progress,
    from: '      if (validFraction(current, total)) this.acceptFraction(current, total, now)',
    to: '      if (validFraction(current, total)) this.candidateFraction(current, total, now)',
    suites: ['test/job-progress.test.mjs'],
    why: 'an explicit `Step 2/5` is a statement, not a number that has to earn trust',
  },
  {
    label: 'a percentage on a trusted line is stored but never shown',
    file: progress,
    from: '    } else if (this.linePercent !== null) {\n      mode = \'determinate\'\n      percent = this.linePercent\n    }',
    to: '    }',
    suites: ['test/job-progress.test.mjs'],
    why: '`progress: 65%` would be parsed and then ignored by the snapshot',
  },
  {
    label: 'the host progress line loses its phase-only label',
    file: progress,
    from: '    this.label = cap(line, 80)',
    to: '    this.label = \'\'',
    suites: ['test/job-progress.test.mjs'],
    why: 'a workflow that reports "compiling" has no number but still has a phase worth showing',
  },
  {
    label: 'the ETA ignores the number of observed rises',
    file: progress,
    from: '    if (this.rises < 2) return null',
    to: '    if (this.rises < 0) return null',
    suites: ['test/job-progress.test.mjs'],
    why: 'one rise is not a rate; an ETA from it is a guess dressed as a measurement',
  },
  {
    label: 'a frozen percentage keeps counting down',
    file: progress,
    from: '    if (now - this.lastPercentAt > ETA_STALE_MS) return null',
    to: '    if (false) return null',
    suites: ['test/job-progress.test.mjs'],
    why: 'a job that stopped emitting progress would show a countdown that never ends',
  },
  {
    label: 'pure separator lines fill the log window',
    file: progress,
    from: '    const separator = SEPARATOR_ONLY.test(line.trim())',
    to: '    const separator = false',
    suites: ['test/job-progress.test.mjs'],
    why: 'a command that prints a rule every step pushes the useful lines out',
  },
  {
    label: 'a bracketed banner loses its label',
    file: progress,
    from: `      const bracketed = /\\[([^\\]]+)\\]/.exec(text)
      if (bracketed !== null) {
        const inside = bracketed[1].trim()
        if (inside.length > 0) return cap(inside, 80)
      }`,
    to: '',
    suites: ['test/job-progress.test.mjs'],
    why: '`=== [gate:mutate] ... ===` is the phase name the card shows',
  },
  {
    label: 'one log line is not capped',
    file: progress,
    from: '  return value.length <= limit ? value : value.slice(0, limit)',
    to: '  return value',
    suites: ['test/job-progress.test.mjs'],
    why: 'one minified line would push every useful line out of the preview',
  },
  {
    label: 'the log window is unbounded',
    file: progress,
    from: '      if (this.lines.length > MAX_LOG_LINES) this.lines.splice(0, this.lines.length - MAX_LOG_LINES)',
    to: '      void 0',
    suites: ['test/job-progress.test.mjs'],
    why: 'a long build would hold every line in memory for the process lifetime',
  },
  {
    label: 'commandSignature keeps a trailing directory argument',
    file: progress,
    from: '    if (pathLike && scriptLike === false) continue',
    to: '    if (false) continue',
    suites: ['test/job-progress.test.mjs'],
    why: 'the same command run on different paths must share a duration history',
  },
  {
    label: 'the running item is eligible for FIFO eviction',
    file: activity,
    from: '      if (LIVE_STATUSES.has(record.status) === true) continue',
    to: '      if (false) continue',
    suites: ['test/activity.test.mjs'],
    why: 'a running job must never be pushed out by stopped history',
  },
  {
    label: 'the FIFO keeps one row too many',
    file: activity,
    from: '    for (const record of settled.slice(MAX_SETTLED_FIFO)) {',
    to: '    for (const record of settled.slice(MAX_SETTLED_FIFO + 1)) {',
    suites: ['test/activity.test.mjs'],
    why: 'ten stopped rows is the product decision, and eleven is a card that grows',
  },
  {
    label: 'the FIFO keeps the oldest settled items instead of the newest',
    file: activity,
    from: `    settled.sort((a, b) => {
      const aAt = Number.isFinite(a.finishedAt) ? a.finishedAt : Number.isFinite(a.lastActivityAt) ? a.lastActivityAt : a.startedAt
      const bAt = Number.isFinite(b.finishedAt) ? b.finishedAt : Number.isFinite(b.lastActivityAt) ? b.lastActivityAt : b.startedAt
      return bAt - aAt
    })`,
    to: `    settled.sort((a, b) => {
      const aAt = Number.isFinite(a.finishedAt) ? a.finishedAt : Number.isFinite(a.lastActivityAt) ? a.lastActivityAt : a.startedAt
      const bAt = Number.isFinite(b.finishedAt) ? b.finishedAt : Number.isFinite(b.lastActivityAt) ? b.lastActivityAt : b.startedAt
      return aAt - bAt
    })`,
    suites: ['test/activity.test.mjs'],
    why: 'the newest ten stay and the oldest ten go; reversing the sort keeps the wrong ten',
  },
  {
    label: 'the FIFO forgets lastActivityAt when choosing what to drop',
    file: activity,
    from: `    settled.sort((a, b) => {
      const aAt = Number.isFinite(a.finishedAt) ? a.finishedAt : Number.isFinite(a.lastActivityAt) ? a.lastActivityAt : a.startedAt
      const bAt = Number.isFinite(b.finishedAt) ? b.finishedAt : Number.isFinite(b.lastActivityAt) ? b.lastActivityAt : b.startedAt`,
    to: `    settled.sort((a, b) => {
      const aAt = Number.isFinite(a.finishedAt) ? a.finishedAt : a.startedAt
      const bAt = Number.isFinite(b.finishedAt) ? b.finishedAt : b.startedAt`,
    suites: ['test/activity.test.mjs'],
    why: 'a cold-refilled row has no finish time; sorting on startedAt keeps the wrong ten',
  },
  {
    label: 'settled records are never evicted at all',
    file: activity,
    from: '    for (const record of settled.slice(MAX_SETTLED_FIFO)) {',
    to: '    for (const record of []) {',
    suites: ['test/activity.test.mjs'],
    why: 'a card left open all day would list every command it ever finished',
  },
  {
    label: 'stopped items are sorted oldest first',
    file: activity,
    from: `    records.sort((a, b) => {
      const aLive = LIVE_STATUSES.has(a.status) === true
      const bLive = LIVE_STATUSES.has(b.status) === true
      if (aLive !== bLive) return aLive ? -1 : 1
      if (aLive) return a.startedAt - b.startedAt
      const aAt = Number.isFinite(a.finishedAt) ? a.finishedAt : Number.isFinite(a.lastActivityAt) ? a.lastActivityAt : a.startedAt
      const bAt = Number.isFinite(b.finishedAt) ? b.finishedAt : Number.isFinite(b.lastActivityAt) ? b.lastActivityAt : b.startedAt
      return bAt - aAt
    })`,
    to: `    records.sort((a, b) => {
      const aLive = LIVE_STATUSES.has(a.status) === true
      const bLive = LIVE_STATUSES.has(b.status) === true
      if (aLive !== bLive) return aLive ? -1 : 1
      if (aLive) return a.startedAt - b.startedAt
      const aAt = Number.isFinite(a.finishedAt) ? a.finishedAt : Number.isFinite(a.lastActivityAt) ? a.lastActivityAt : a.startedAt
      const bAt = Number.isFinite(b.finishedAt) ? b.finishedAt : Number.isFinite(b.lastActivityAt) ? b.lastActivityAt : b.startedAt
      return aAt - bAt
    })`,
    suites: ['test/activity.test.mjs'],
    why: 'the card answers "what just finished", so newest must lead',
  },
  {
    label: 'the list forgets lastActivityAt when ordering',
    file: activity,
    from: `    records.sort((a, b) => {
      const aLive = LIVE_STATUSES.has(a.status) === true
      const bLive = LIVE_STATUSES.has(b.status) === true
      if (aLive !== bLive) return aLive ? -1 : 1
      if (aLive) return a.startedAt - b.startedAt
      const aAt = Number.isFinite(a.finishedAt) ? a.finishedAt : Number.isFinite(a.lastActivityAt) ? a.lastActivityAt : a.startedAt
      const bAt = Number.isFinite(b.finishedAt) ? b.finishedAt : Number.isFinite(b.lastActivityAt) ? b.lastActivityAt : b.startedAt`,
    to: `    records.sort((a, b) => {
      const aLive = LIVE_STATUSES.has(a.status) === true
      const bLive = LIVE_STATUSES.has(b.status) === true
      if (aLive !== bLive) return aLive ? -1 : 1
      if (aLive) return a.startedAt - b.startedAt
      const aAt = Number.isFinite(a.finishedAt) ? a.finishedAt : a.startedAt
      const bAt = Number.isFinite(b.finishedAt) ? b.finishedAt : b.startedAt`,
    suites: ['test/activity.test.mjs'],
    why: 'a cold-refilled row has no finish time; listing by startedAt puts the wrong row first',
  },
  {
    label: 'a foreground shell command is shown before its debounce',
    file: activity,
    from: '    const visible = debounced === false || now >= hiddenUntil',
    to: '    const visible = true',
    suites: ['test/activity.test.mjs'],
    why: 'every ordinary `ls` would flash into the card for a few hundred milliseconds',
  },
  {
    label: 'a foreground shell command settles into history',
    file: activity,
    from: '    if (record.debounced === true && now - record.startedAt < FOREGROUND_DEBOUNCE_MS) {',
    to: '    if (false) {',
    suites: ['test/activity.test.mjs'],
    why: 'the card would fill with one-row commands the person never asked to watch',
  },
  {
    label: 'an aborted subagent reads as completed',
    file: activity,
    from: "    record.status = reason === 'completed'",
    to: "    record.status = reason === 'aborted'",
    suites: ['test/activity.test.mjs'],
    why: 'a cancelled child must not show the success dot',
  },
  {
    label: 'the subagent prose is not byte-capped',
    file: activity,
    from: '      record.text = tailBytes(`${record.text}${chunk.text}`, SUBAGENT_TEXT_CAP_BYTES)',
    to: '      record.text = `${record.text}${chunk.text}`',
    suites: ['test/activity.test.mjs'],
    why: 'a long child reply would grow the process with every token',
  },
  {
    label: 'a tool delta loses its argument preview',
    file: activity,
    from: "    const match = /:\\s*\"([^\"\\\\]{1,120})\"/.exec(delta) ?? /\"([^\"\\\\]{1,120})\"/.exec(delta)",
    to: '    const match = null',
    suites: ['test/activity.test.mjs'],
    why: 'the chip should say what the child opened, not only which tool it used',
  },
  {
    label: 'a change wakes no waiter',
    file: activity,
    from: '      bucket.waiters.add(finish)',
    to: '      void finish',
    suites: ['test/activity.test.mjs'],
    why: 'the long poll would sit out its whole deadline after the event it was waiting for',
  },
  {
    label: 'an unowned job is visible from no session',
    file: activity,
    from: '      for (const record of unowned.items.values()) if (record.visible === true && byId.has(record.id) === false) byId.set(record.id, record)',
    to: '      void 0',
    suites: ['test/activity.test.mjs'],
    why: 'a job without an owner is visible to every conversation on the host',
  },
  {
    label: 'another session may read a child stream',
    file: activity,
    from: '    if (record.parentSessionId !== sessionId && record.parentSessionId !== UNOWNED_KEY) {',
    to: '    if (false) {',
    suites: ['test/activity.test.mjs'],
    why: 'a card in one conversation must not read another conversation\'s stream',
  },
  {
    label: 'a stopped item is drawn as live',
    file: activity,
    from: '    const live = LIVE_STATUSES.has(record.status) === true',
    to: '    const live = true',
    suites: ['test/activity.test.mjs'],
    why: 'a finished job would keep the animated ring and the live metric',
  },
  {
    label: 'a job that outlived the debounce settles while still hidden',
    file: activity,
    from: `    record.visible = true
    this.readJobOutput(record)`,
    to: `    record.visible = false
    this.readJobOutput(record)`,
    suites: ['test/activity.test.mjs'],
    why: 'an invisible settled row occupies a FIFO slot no card can see',
  },
  {
    label: 'a text-only host progress line vetoes OSC progress',
    file: progress,
    from: `    } else if (this.oscMode === 'determinate' && typeof this.oscPercent === 'number') {`,
    to: `    } else if (this.hostMode === null && this.oscMode === 'determinate' && typeof this.oscPercent === 'number') {`,
    suites: ['test/job-progress.test.mjs'],
    why: 'a workflow that reports a phase label must not hide the number its own stdout/OSC carries',
  },
  {
    label: 'a removed foreground job is left on the card',
    file: activity,
    from: `    this.releaseRecord(record)
    bucket.items.delete(record.id)
    // A short foreground command was never shown`,
    to: `    this.releaseRecord(record)
    // A short foreground command was never shown`,
    suites: ['test/activity.test.mjs'],
    why: 'the host removes a completed foreground command immediately; the card must mirror it',
  },
  {
    label: 'an aborted hydration marks the session as read',
    file: activity,
    from: `      if (signal?.aborted === true || String(error?.name ?? '') === 'AbortError') {
        this.abandonedHydrations.delete(sessionId)
        throw abortError()
      }`,
    to: `      if (false) {
        throw abortError()
      }`,
    suites: ['test/activity.test.mjs'],
    why: 'an aborted read must leave the session unmarked so the next request retries',
  },
  {
    label: 'gapBefore keeps the dropped channel state',
    file: progress,
    from: '      if (chunk.gapBefore === true) this.resetChannel(channel)',
    to: '      if (false) this.resetChannel(channel)',
    suites: ['test/job-progress.test.mjs'],
    why: 'the bytes the last reading came from were dropped; keeping the line and percentage puts an old number on a new bar',
  },
  {
    label: 'the jitter trip displays the drop it counted',
    file: progress,
    from: `          // Keep \`lastPercent\` (the high-water) and show it, not this drop.
          this.linePercent = this.lastPercent`,
    to: `          // Keep \`lastPercent\` (the high-water) and show it, not this drop.
          this.linePercent = value`,
    suites: ['test/job-progress.test.mjs'],
    why: 'the bar would snap backwards to another layer\'s counter the moment the guard trips',
  },
  {
    label: 'a statistics line enters the bare-percentage channel',
    file: progress,
    from: '    if (NON_PROGRESS_WORD.test(cleaned) === true) return',
    to: '    if (false) return',
    suites: ['test/job-progress.test.mjs'],
    why: 'three rising coverage readings are still coverage, not a progress bar',
  },
  {
    label: 'a frame ended by carriage return is kept as the next line prefix',
    file: progress,
    from: `      if (rest.endsWith('\\r') === true) {
        state.partial = ''
        state.column = 0
      }
    }`,
    to: `      void 0
    }`,
    suites: ['test/job-progress.test.mjs'],
    why: 'the next read redraws from column zero; keeping the buffer appends the summary to the bar and commits both',
  },
  {
    label: 'a banner of passed tests is read as a progress bar',
    file: progress,
    from: '    if (BAR_GLYPHS.test(line) === true && NON_PROGRESS_WORD.test(cleaned) === false) {',
    to: '    if (BAR_GLYPHS.test(line) === true) {',
    suites: ['test/job-progress.test.mjs'],
    why: 'a rule drawn around coverage/pass counts is still a statistic, not progress',
  },
  {
    label: 'a log line clears another channel\'s partial line',
    file: progress,
    from: '    if (this.transientChannel === channel) {',
    to: '    if (true) {',
    suites: ['test/job-progress.test.mjs'],
    why: 'the streams are independent buffers; committing a log line must not discard the progress bar\'s unfinished line',
  },
  {
    label: 'a run of drops counts as repeated reversals',
    file: progress,
    from: `      // A run of drops with no intervening rise is one reset, not three
      // reversals: clearing the rise mark keeps \`40→25→10→0\` from tripping.
      this.lastRiseAt = undefined`,
    to: '      void 0',
    suites: ['test/job-progress.test.mjs'],
    why: 'one rise followed by consecutive drops is a single reset, not interleaved counters',
  },
  {
    label: 'a new percentage keeps the previous stage fraction',
    file: progress,
    from: `    if (this.fractionSerial !== this.lineSerial) {
      this.fraction = null
      this.fractionSerial = -1
    }`,
    to: `    if (this.fractionSerial !== this.lineSerial) {
      this.fractionSerial = -1
    }`,
    suites: ['test/job-progress.test.mjs'],
    why: 'git clone would stay at the previous stage\'s 100% through the next phase',
  },
  {
    label: 'a wget dot line does not read its rate column',
    file: progress,
    from: "      const dots = /(\\d+(?:\\.\\d+)?[KMG])\\s+(?:\\d+(?:\\.\\d+)?[smh]|--:--:--)\\b/i.exec(line)\n      if (dots !== null) {\n        this.noteRateText(`${dots[1]}/s`)\n        return true\n      }",
    to: '      void 0',
    suites: ['test/job-progress.test.mjs'],
    why: 'the non-TTY wget progress line prints its speed without /s',
  },
  {
    label: 'forget leaves an in-flight hydration running',
    file: activity,
    from: `      const controller = this.hydrationControllers.get(sessionId)
      if (controller !== undefined) controller.abort()`,
    to: '      void 0',
    suites: ['test/activity.test.mjs'],
    why: 'a disposed session must not be recreated by a late hydration',
  },
  {
    label: 'a same-line percentage drops the fraction it just accepted',
    file: progress,
    from: '    if (this.fractionSerial !== this.lineSerial) {',
    to: '    if (true) {',
    suites: ['test/job-progress.test.mjs'],
    why: 'tqdm and git print the fraction and the percentage on the same line; the subline loses the fraction',
  },
  {
    label: 'a promoted bare run replaces an explicit stage fraction',
    file: progress,
    from: '    if (this.fraction !== null && this.fraction.explicit === true) return',
    to: '    void 0',
    suites: ['test/job-progress.test.mjs'],
    why: 'a run of `Retrying (1/3)…` must not promote over `Step 3/10`',
  },
  {
    label: 'the post-read abort leaves the abandoned marker behind',
    file: activity,
    from: `      this.abandonedHydrations.delete(sessionId)
      throw abortError()`,
    to: `      throw abortError()`,
    suites: ['test/activity.test.mjs'],
    why: 'a reopened session would skip its first hydration after an in-flight forget',
  },
  {
    label: 'an explicit background shell job is debounced like a foreground one',
    file: activity,
    from: '    const debounced = isShell === true && explicitBackground === false',
    to: '    const debounced = isShell === true',
    suites: ['test/activity.test.mjs'],
    why: 'run_in_background is meant to be visible from the first millisecond',
  },
  {
    label: 'a foreground shell job is backfilled without a background marker',
    file: activity,
    from: '    if (isShell === true && hasBackgroundMark === false) return false',
    to: '    if (false) return false',
    suites: ['test/activity.test.mjs'],
    why: 'the host persists every shell call; duration is not evidence and a 20s foreground command is not a background job',
  },
  {
    label: 'an explicit background call is never bound to its job',
    file: activity,
    from: '    if (calls === undefined || calls.has(callId) === false) return',
    to: '    if (true) return',
    suites: ['test/activity.test.mjs'],
    why: 'without the binding the job cannot skip the foreground debounce',
  },
  {
    label: 'a foreground command never reveals after the debounce',
    file: activity,
    from: '      const delay = Math.max(0, hiddenUntil - now)',
    to: '      const delay = 0',
    suites: ['test/activity.test.mjs'],
    why: 'a command running longer than 1.5s must appear while it is still running',
  },
  {
    label: 'an awaited promoted settlement never wakes the list',
    file: activity,
    from: `    const timer = this.later(() => {
      this.timers.delete(timer)
      record.settleBumpTimer = null
      this.bump(record.parentSessionId)
    }, 0)
    record.settleBumpTimer = timer
    this.timers.add(timer)`,
    to: '    void 0',
    suites: ['test/activity.test.mjs'],
    why: 'a promoted job collected by job_output(wait) receives no removed event; without the deferred wake it stays running for the long-poll deadline',
  },
  {
    label: 'a cold catalog row invents a finish time',
    file: activity,
    from: `      startedAt,
      finishedAt: null,
      lastActivityAt: hasCreatedAt === true ? startedAt : this.now(),`,
    to: `      startedAt,
      finishedAt: startedAt,
      lastActivityAt: hasCreatedAt === true ? startedAt : this.now(),`,
    suites: ['test/activity.test.mjs'],
    why: 'the catalog carries no finish time; fabricating one draws a real "0s" for a run nobody timed',
  },
  {
    label: 'a cold settled job invents a finish time',
    file: activity,
    from: `    const finishedAt = Number.isFinite(data.finishedAt) && data.finishedAt > 0 && startedAt > 0 && data.finishedAt >= startedAt
      ? data.finishedAt
      : null`,
    to: '    const finishedAt = Number.isFinite(data.finishedAt) ? data.finishedAt : startedAt',
    suites: ['test/activity.test.mjs'],
    why: 'a zero, negative or reversed timestamp must read as "unknown", not as a duration',
  },
]

const backups = new Map()
let killed = 0
const survived = []
const notApplied = []
const crashed = []

let progressIndex = 0
try {
  for (const mutation of mutations) {
    progressIndex += 1
    reportProgress(progressIndex, mutations.length)
    const tag = progressPrefix(progressIndex, mutations.length)
    if (backups.has(mutation.file) === false) backups.set(mutation.file, fs.readFileSync(mutation.file, 'utf8'))
    const original = backups.get(mutation.file)
    if (original.includes(mutation.from) === false) {
      notApplied.push(mutation.label)
      console.log(`${tag}NOT APPLIED  ${mutation.label}`)
      continue
    }
    if (original.split(mutation.from).length - 1 !== 1) {
      notApplied.push(mutation.label)
      console.log(`${tag}NOT APPLIED  ${mutation.label} — anchor is not unique`)
      continue
    }
    const mutated = original.split(mutation.from).join(mutation.to)
    try {
      writeWithRetry(mutation.file, mutated)
      const failed = run(mutation.suites)
      if (failed > 0) {
        killed += 1
        console.log(`${tag}KILLED      ${mutation.label} — ${failed} failed`)
      } else if (failed === 0) {
        survived.push(mutation.label)
        console.log(`${tag}SURVIVED    ${mutation.label}`)
      } else {
        crashed.push(mutation.label)
        console.log(`${tag}CRASHED     ${mutation.label}`)
      }
    } finally {
      writeWithRetry(mutation.file, original)
      if (fs.readFileSync(mutation.file, 'utf8') !== original) {
        crashed.push(`${mutation.label} (file was not restored)`)
        console.log(`${tag}CRASHED     ${mutation.label} (file was not restored)`)
      }
    }
  }
} finally {
  for (const [file, backup] of backups) writeWithRetry(file, backup)
}

clearProgress()
for (const mutation of mutations) {
  if (survived.includes(mutation.label)) console.log(`\nUNCOVERED  ${mutation.label}\n  ${mutation.why}`)
  if (crashed.includes(mutation.label)) console.log(`\nCRASHED    ${mutation.label}\n  ${mutation.why}`)
}

const total = mutations.length
console.log(`\n${killed} killed, ${survived.length} survived, ${notApplied.length} not applied, ${crashed.length} crashed  (of ${total})`)
if (survived.length > 0 || notApplied.length > 0 || crashed.length > 0) process.exit(1)
