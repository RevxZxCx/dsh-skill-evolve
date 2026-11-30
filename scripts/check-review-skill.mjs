#!/usr/bin/env node
/**
 * Drift check for the review prompt that lives OUTSIDE the repository.
 *
 * `~/.dsh/skills/bounded-diff-code-review/SKILL.md` carries the whole Codex
 * review rubric inline, so a reviewer subagent needs nothing but that file.
 * The skill is not version-controlled here, which is exactly why it drifts:
 * an edit "just to soften one rule" leaves the reviewer grading against a
 * rubric nobody upstream wrote.
 *
 * This script recomputes the sha256 of the rubric block embedded in the skill
 * and compares it with the upstream digest that docs/31 pins. It reads only —
 * nothing is rewritten.
 *
 * Exit codes:
 *   0  embedded rubric is byte-identical to upstream
 *   1  drift: the skill is reachable but its rubric no longer matches
 *   3  the skill is not installed on this machine (nothing to check)
 *
 * Flags:
 *   --skill <path>    check a different SKILL.md
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Pinned in docs/31-代码审查提示词模板.md; `test/docs.test.mjs` asserts the repo
// copy still hashes to this value, so a change here without a docs/31 change
// fails the fast gate.
const UPSTREAM_SHA256 = 'ec60e7f36a1d1c2679ce095c0205ecc56f7dd8fb57707a13ef362072390f219f'
const RUBRIC_TITLE = '# Review guidelines:'

function argValue(flag) {
  const i = process.argv.indexOf(flag)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const skillPath = argValue('--skill') ??
  join(homedir(), '.dsh', 'skills', 'bounded-diff-code-review', 'SKILL.md')

if (!existsSync(skillPath)) {
  console.log(`SKIP [review-skill] no skill at ${skillPath} (nothing to check here)`)
  process.exit(3)
}

const text = readFileSync(skillPath, 'utf8')
const start = text.indexOf(RUBRIC_TITLE)
if (start < 0) {
  console.error(`FAIL [review-skill] ${skillPath} has no embedded rubric ` +
    `(missing a line starting with "${RUBRIC_TITLE}").`)
  process.exit(1)
}

// The rubric itself contains ```json fences, so its host block must use four
// backticks. Search for that longer fence only: a three-backtick one would cut
// the rubric short at its first inner fence and hash a fragment.
const FENCE = '````'
// Close first, then take the last opening fence BEFORE the heading. Searching
// backwards from the heading with no floor would land on the closing fence that
// sits just above it, yielding an empty slice that hashes to a false drift.
const fenceClose = text.indexOf('\n' + FENCE, start)
const fenceOpen = text.lastIndexOf('\n' + FENCE, fenceClose - 1)
if (fenceOpen <= 0 || fenceClose < 0) {
  console.error(`FAIL [review-skill] cannot find the ${FENCE} fences around the rubric in ` +
    `${skillPath}; the rubric has inner triple-backtick fences, so the host block needs four.`)
  process.exit(1)
}

// Opening fence is "FENCE" + an optional info string on the same line; skip to
// the next newline. Closing fence is followed by the newline this slice keeps.
const bodyStart = text.indexOf('\n', fenceOpen + 1 + FENCE.length) + 1
const embedded = text.slice(bodyStart, fenceClose + 1)
const digest = createHash('sha256').update(embedded, 'utf8').digest('hex')

if (digest !== UPSTREAM_SHA256) {
  console.error(`FAIL [review-skill] the rubric embedded in ${skillPath} has drifted ` +
    `from upstream.\n  expected ${UPSTREAM_SHA256}\n  actual   ${digest}\n` +
    'Re-paste the upstream rubric whole rather than editing it.')
  process.exit(1)
}

const lines = embedded.split('\n').length
console.log(`OK   [review-skill] embedded rubric matches upstream (${lines} lines, ${digest.slice(0, 8)}…)`)
process.exit(0)
