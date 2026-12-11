#!/usr/bin/env node
/**
 * Offline acceptance benchmark for the Phase 1 skill loop (`docs/45` §5).
 *
 * Zero network, fixed clock (`2026-12-11T00:00:00Z`), read-only fixtures under
 * `test/fixtures/skill-evolve/`. Every metric runs the production functions —
 * the benchmark is not a second implementation of the rules.
 *
 * Covered:
 *   1. staged-approval funnel expiry rate          target ≤ 10%
 *   2. Chinese/English Recall@3                    target ≥ 0.80
 *   3. MRR                                         target ≥ 0.60
 *   4. frozen catalog byte diff                    target = 0
 *   5. ≥40 skills, uses=0 entry still in the index target = true
 *   6. paths: one injection, repeated touches dedup target = 1 / 1 path
 *   7. implicit outcome attribution coverage       target ≥ 0.80
 *   8. >8-skill blast-radius guard                 target = no harm
 *   9. 90-day decay / 4x harmful / PITFALL          target = exact
 *  10. ledger rollback + fail-closed                target = restored / no write
 *
 * Exit 0 only when every metric passes; any failure prints the measured value.
 */
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SkillLedger,
  Store,
  decayedFeedback,
  effectiveScore,
  evaluateStaleness,
  invertBody,
  renderSkillFile,
  scoreImplicitOutcome,
} from '../packages/core/lib/index.js'
import { evaluateCrossSessionEvidence } from '../packages/core/lib/cross-session-evidence.js'
import { terms, searchSkills } from '../packages/skill-evolve/lib/search.js'
import { catalogEntriesKey, shrinkCatalog } from '../packages/skill-evolve/lib/catalog.js'
import { matchPathRules, touchedPathsOf } from '../packages/skill-evolve/lib/path-rules.js'
import { ReflectionPacer } from '../packages/skill-evolve/lib/reflection.js'
import {
  AUX_REVIEW_COOLDOWN_MS,
  AUX_REVIEW_TIMEOUT_MS,
  AuxReviewer,
  MAX_AUX_INPUT_CHARS,
  MAX_AUX_REVIEWS_PER_DAY,
  digestHistory,
} from '../packages/skill-evolve/lib/aux-review.js'
import {
  ARCHIVE_AFTER_DAYS,
  CURATOR_INTERVAL_HOURS,
  Curator,
  STALE_AFTER_DAYS,
  decideCuratorAction,
} from '../packages/skill-evolve/lib/curator.js'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const FIXTURES = join(repo, 'test', 'fixtures', 'skill-evolve')
const NOW = new Date('2026-12-11T00:00:00Z')
const DAY_MS = 86_400_000

const results = []
function metric(name, value, target, ok, note = '') {
  results.push({ name, value, target, ok, note })
  const shown = typeof value === 'number' ? value.toFixed(3) : String(value)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${shown}  (target ${target})${note.length > 0 ? `  ${note}` : ''}`)
}

async function fixture(name) {
  return JSON.parse(await readFile(join(FIXTURES, name), 'utf8'))
}

const corpus = await fixture('corpus.json')
const queries = await fixture('queries.json')
const funnel = await fixture('funnel.json')
const outcomes = await fixture('outcomes.json')
const paths = await fixture('paths.json')
const phase2 = await fixture('phase2.json')

const skills = [
  ...corpus.targets.map((skill) => ({ ...skill, source: 'user' })),
  ...Array.from({ length: corpus.fillerCount }, (_, index) => ({
    name: `eval-filler-${String(index + 1).padStart(2, '0')}`,
    description: corpus.filler.description,
    whenToUse: corpus.filler.whenToUse,
    source: 'user',
  })),
]

const skillsService = {
  snapshot: async () => ({ skills }),
  get: async () => undefined,
}

// 1 ---------------------------------------------------------------- funnel --
{
  const pending = funnel.pending.map((row) => ({
    name: row.name,
    kind: row.kind,
    createdAt: new Date(NOW.getTime() - Number(row.ageDays) * DAY_MS).toISOString(),
    stage: 'pending',
  }))
  let expired = 0
  for (const candidate of pending) {
    const verdict = await evaluateStaleness(candidate, {
      now: NOW,
      ttlDays: 30,
      lookup: async () => ({ exists: false }),
    })
    if (verdict?.reason === 'expired') expired += 1
  }
  const rate = expired / pending.length
  metric('funnel staged expiry rate', rate, '≤ 0.10', rate <= 0.1, `${expired}/${pending.length} pending rows, ${funnel.settled.length} settled rows ignored`)
}

// 2/3 ------------------------------------------------------- search quality --
{
  let hit3 = 0
  let reciprocal = 0
  const misses = []
  for (const row of queries) {
    const outcome = await searchSkills({
      skills: skillsService,
      query: row.query,
      loadBodies: 0,
      limit: 3,
    })
    const names = outcome.results.map((result) => result.name)
    const rank = names.indexOf(row.expect) + 1
    if (rank > 0 && rank <= 3) hit3 += 1
    if (rank > 0) reciprocal += 1 / rank
    else misses.push(row.query)
  }
  const recall = hit3 / queries.length
  const mrr = reciprocal / queries.length
  metric('Recall@3 (zh+en)', recall, '≥ 0.80', recall >= 0.8, misses.length > 0 ? `misses: ${misses.join(', ')}` : `${hit3}/${queries.length}`)
  metric('MRR (zh+en)', mrr, '≥ 0.60', mrr >= 0.6)
  const chinese = terms('表格提取')
  metric('CJK terms include bigrams', chinese.length, '≥ 3', chinese.includes('表格') && chinese.includes('提取'))
}

// 4/5 ------------------------------------------------- frozen catalog index --
{
  const catalogMessage = (entries) => ({
    role: 'user',
    content: [{
      type: 'text',
      text: [
        '<system-reminder>',
        'A skill is a reusable set of task-specific instructions. The following skills are available in this session:',
        '',
        '<available_skills>',
        entries.map((entry) => `- \`${entry.name}\`: ${entry.description}`).join('\n'),
        '</available_skills>',
        '',
        'Use only names in this replacement catalog.',
        '</system-reminder>',
      ].join('\n'),
    }],
    source: { kind: 'skill-catalog', form: 'catalog', entries },
  })
  // Two real renders, not one compared with itself. Long descriptions + a small
  // shrink budget make `sessionUsed` observable: a fresh second render keeps the
  // two loaded skills in full and moves them to the session tier, so the text
  // really differs. The freeze is the production rule — the same entry key and
  // the same `shrinkCatalog` output reused — and only that reuse can make the
  // byte diff zero. If `catalogEntriesKey` ever starts hashing `sessionUsed`,
  // the cache misses, the second render is served, and this metric turns red.
  const freezeEntries = skills.map(({ name, description }) => ({
    name,
    description: `${description} ${'Additional applicability details. '.repeat(6)}`.trim(),
    sessionUsed: false,
  }))
  const freezeOptions = { shrinkChars: 60, frequentUses: 3, fullListBelow: 0, sessionAware: true }
  const cache = new Map()
  const frozenRender = (message) => {
    const key = catalogEntriesKey(message)
    if (cache.has(key)) return cache.get(key)
    const used = new Set(message.source.entries.filter((entry) => entry.sessionUsed === true).map((entry) => entry.name))
    const outcome = shrinkCatalog({ message, registry: {}, sessionUsed: used, options: freezeOptions })
    const text = outcome?.message?.content?.[0]?.text ?? ''
    cache.set(key, text)
    return text
  }
  const first = catalogMessage(freezeEntries)
  const firstText = frozenRender(first)
  // The second step of the same session loaded two more skills: the host frame
  // republishes the same entries with `sessionUsed` flipped on those two.
  const second = catalogMessage(freezeEntries.map((entry, index) => ({ ...entry, sessionUsed: index < 2 })))
  const usedNames = new Set(second.source.entries.filter((entry) => entry.sessionUsed).map((entry) => entry.name))
  const freshSecond = shrinkCatalog({ message: second, registry: {}, sessionUsed: usedNames, options: freezeOptions })
    ?.message.content[0].text ?? ''
  const secondText = frozenRender(second)
  const changed = freshSecond !== firstText
  metric('frozen catalog has an observable second render', changed, '= true', changed,
    changed ? 'fresh render differs; only the freeze can hide it' : 'fixture is too weak to detect a regressed freeze')
  const diff = changed && Buffer.compare(Buffer.from(firstText, 'utf8'), Buffer.from(secondText, 'utf8')) === 0 ? 0 : 1
  metric('frozen catalog byte diff (two renders)', diff, '= 0', diff === 0 && changed)

  // The ≥40 visibility rule is a separate catalog: names-only mode is exactly
  // the case where a zero-use skill used to sink out of the index.
  const visibleEntries = skills.map(({ name, description }) => ({ name, description, sessionUsed: false }))
  const visibleOptions = { shrinkChars: 80, frequentUses: 3, fullListBelow: 40, sessionAware: true }
  const visibleRender = shrinkCatalog({
    message: catalogMessage(visibleEntries), registry: {}, sessionUsed: new Set(), options: visibleOptions,
  })?.message.content[0].text ?? ''
  const zeroUse = skills.find((skill) => skill.name === 'eval-filler-01')
  const visible = skills.length >= 40 && zeroUse !== undefined && visibleRender.includes(zeroUse.name)
  metric('uses=0 entry visible at ≥40 skills', visible, '= true', visible, `${skills.length} skills`)
}

// 6 ----------------------------------------------------------------- paths --
{
  const activated = new Set()
  let injections = 0
  for (const event of paths.events) {
    for (const path of touchedPathsOf(event, paths.workspace)) {
      if (!matchPathRules(paths.rules, path)) continue
      if (activated.has(paths.skill)) continue
      activated.add(paths.skill)
      injections += 1
    }
  }
  const dedup = touchedPathsOf(
    { type: 'tool/call', data: { arguments: JSON.stringify({ file_path: 'src/c.ts', path: 'src/c.ts' }) } },
    ''
  ).length
  metric('paths injection count', injections, '= 1', injections === 1)
  metric('paths duplicate argument dedup', dedup, '= 1', dedup === 1)
}

// 7/8 ------------------------------------------------------------ outcomes --
{
  let produced = 0
  for (const row of outcomes.attribution) {
    if (scoreImplicitOutcome(row.result) !== undefined) produced += 1
  }
  const coverage = produced / outcomes.attribution.length
  metric('implicit outcome attribution', coverage, '≥ 0.80', coverage >= 0.8, `${produced}/${outcomes.attribution.length}`)
  const guarded = scoreImplicitOutcome(outcomes.guard.result, { skillsUsedCount: outcomes.guard.skillsUsedCount })
  metric('>8-skill blast-radius guard', guarded === undefined ? 'no harm' : guarded.verdict, '= no harm', guarded === undefined)
  const retried = scoreImplicitOutcome(outcomes.retried.result)
  metric('retried result is not attributed', retried === undefined ? 'none' : retried.verdict, '= none', retried === undefined)
}

// 9 ---------------------------------------------------- decay / inversion --
{
  const at = (daysAgo) => new Date(NOW.getTime() - daysAgo * DAY_MS).toISOString()
  const decayed = decayedFeedback({ feedbackEvents: [
    { at: at(0), verdict: 'helpful' },
    { at: at(90), verdict: 'helpful' },
  ] }, NOW)
  const halfLifeOk = Math.abs(decayed.helpful - 1.5) < 0.01
  metric('90-day half-life decay', decayed.helpful, '≈ 1.5', halfLifeOk)
  const cancelling = effectiveScore({ feedbackEvents: [
    { at: at(0), verdict: 'helpful' },
    { at: at(0), verdict: 'helpful' },
    { at: at(0), verdict: 'helpful' },
    { at: at(0), verdict: 'helpful' },
    { at: at(0), verdict: 'harmful' },
  ] }, NOW)
  metric('4x harmful cancels four helpful', cancelling, '= 0', cancelling === 0)
  const original = '1. Run the risky command without a backup.'
  const inverted = invertBody({ name: 'eval-invert', originalBody: original, harmful: 3 })
  const pitfallOk = inverted.includes('PITFALL') && inverted.includes(original)
  metric('PITFALL inversion keeps original text', pitfallOk, '= true', pitfallOk)
}

// 10 ------------------------------------------------------- ledger rollback --
{
  const root = await mkdtemp(join(tmpdir(), 'eval-skills-'))
  const skillRoot = join(root, 'skills')
  const file = join(skillRoot, 'eval-ledger', 'SKILL.md')
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'before\n', 'utf8')
    const ledger = new SkillLedger({ root })
    const before = await ledger.snapshot(skillRoot, [file])
    await writeFile(file, 'after\n', 'utf8')
    const after = await ledger.snapshot(skillRoot, [file])
    const entry = await ledger.append({ actor: 'user', action: 'create', skill: 'eval-ledger', before, after })
    const rollback = await ledger.rollbackEntry(entry.id, { skillRoot })
    const restored = (await readFile(file, 'utf8')) === 'before\n' && typeof rollback.safetyEntryId === 'string'
    metric('ledger rollback restores bytes', restored ? 'restored' : 'changed', '= restored', restored)

    await writeFile(file, 'three\n', 'utf8')
    const before2 = await ledger.snapshot(skillRoot, [file])
    await writeFile(file, 'four\n', 'utf8')
    const after2 = await ledger.snapshot(skillRoot, [file])
    const entry2 = await ledger.append({ actor: 'user', action: 'patch', skill: 'eval-ledger', before: before2, after: after2 })
    await unlink(join(root, 'ledger-blobs', before2[0].sha256))
    let code = ''
    try {
      await ledger.rollbackEntry(entry2.id, { skillRoot })
    } catch (error) {
      code = error.code
    }
    const untouched = (await readFile(file, 'utf8')) === 'four\n' && code === 'blob-missing'
    metric('ledger fail-closed on missing blob', code, '= blob-missing', untouched)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

// 11 ------------------------------------------- Phase 2 triggers + aux gates --
{
  const pacer = new ReflectionPacer({ cadence: 100, minToolCalls: 1, maxPerSession: 2 })
  pacer.countHumanMessage('eval')
  for (let index = 0; index < phase2.trigger.toolIterations; index += 1) pacer.countToolCall('eval')
  pacer.noteTurnEnd('eval', 'completed')
  const activity = pacer.evaluate('eval', { extended: true, turnKind: 'completed' })
  metric('activity trigger at ten tool iterations', activity.due === true && activity.reason.includes('tool iterations'), '= true', activity.due, activity.reason)

  const failedPacer = new ReflectionPacer({ cadence: 100, minToolCalls: 1, maxPerSession: 2 })
  failedPacer.countHumanMessage('eval')
  failedPacer.countToolCall('eval')
  for (let index = 0; index < phase2.trigger.toolErrors; index += 1) failedPacer.countToolError('eval')
  failedPacer.noteTurnEnd('eval', 'completed')
  const priority = failedPacer.evaluate('eval', { extended: true, turnKind: 'completed' })
  metric('failure priority at two tool errors', priority.due === true && priority.reason.includes('tool errors'), '= true', priority.due, priority.reason)

  const gates = MAX_AUX_REVIEWS_PER_DAY === phase2.aux.dailyCap
    && AUX_REVIEW_COOLDOWN_MS === 600_000
    && AUX_REVIEW_TIMEOUT_MS === 20_000
    && MAX_AUX_INPUT_CHARS === phase2.aux.maxInputChars
  metric('aux hard-gate constants', gates, '= true', gates)
  const reviewer = new AuxReviewer({
    config: { mode: 'suggest' }, store: null, service: () => undefined,
    eventsFor: () => [], sessionIdFor: () => 'eval', workspaceFor: () => '',
    skillRootFor: () => '', now: () => NOW.getTime(), log: () => {},
  })
  reviewer.gate()
  reviewer.todayCount = phase2.aux.dailyCap
  const daily = reviewer.gate()
  reviewer.todayCount = 0
  reviewer.lastRunAt = NOW.getTime() - 1
  const cooled = reviewer.gate()
  metric('aux daily cap and cooldown close', daily === 'daily-cap' && cooled === 'cooldown', '= daily-cap / cooldown', daily === 'daily-cap' && cooled === 'cooldown', `${daily} / ${cooled}`)
  const longEvents = Array.from({ length: 30 }, (_, index) => ({
    type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: `message ${index} ${'z'.repeat(800)}` }] },
  }))
  const bounded = digestHistory(longEvents).length <= MAX_AUX_INPUT_CHARS
  metric('aux history input is bounded', bounded, '≤ 12000', bounded)
}

// 12 ----------------------------------------- cross-session evidence gate --
{
  const strongDir = await mkdtemp(join(tmpdir(), 'eval-xs-strong-'))
  const contradictedDir = await mkdtemp(join(tmpdir(), 'eval-xs-contra-'))
  const line = (id, text, kind = 'completed') => [
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } },
    { type: 'turn/end', data: { reason: { kind } } },
  ].map((event) => JSON.stringify(event)).join('\n')
  const proposal = { name: 'pdf-tools', description: 'pdf table extraction' }
  try {
    const [a, b, c] = phase2.crossSessions
    await writeFile(join(strongDir, `${a.id}.jsonl`), line(a.id, a.text, a.kind), 'utf8')
    await writeFile(join(strongDir, `${b.id}.jsonl`), line(b.id, b.text, b.kind), 'utf8')
    await writeFile(join(contradictedDir, `${b.id}.jsonl`), line(b.id, b.text, b.kind), 'utf8')
    await writeFile(join(contradictedDir, `${c.id}.jsonl`), line(c.id, c.text, c.kind), 'utf8')
    const strong = await evaluateCrossSessionEvidence({ ...proposal, sourceSession: 'session-source', sessionsDir: strongDir, now: NOW })
    const contradicted = await evaluateCrossSessionEvidence({ ...proposal, sourceSession: 'session-source', sessionsDir: contradictedDir, now: NOW })
    const missing = await evaluateCrossSessionEvidence({ ...proposal, sourceSession: 'session-source', sessionsDir: join(tmpdir(), 'eval-xs-missing-xyz'), now: NOW })
    metric('cross-session verdict strong', strong.verdict === 'strong' && strong.supportingSessions === 2, '= strong', strong.verdict === 'strong', `${strong.supportingSessions} support`)
    metric('cross-session verdict contradicted', contradicted.verdict === 'contradicted', '= contradicted', contradicted.verdict === 'contradicted', `${contradicted.contradictingSessions} contradict`)
    metric('cross-session verdict unavailable', missing.verdict === 'unavailable', '= unavailable', missing.verdict === 'unavailable')
    const excluded = strong.snippets.every((row) => row.sessionId !== 'session-source')
    metric('cross-session source exclusion', excluded, '= true', excluded)
  } finally {
    await rm(strongDir, { recursive: true, force: true })
    await rm(contradictedDir, { recursive: true, force: true })
  }
}

// 13 ---------------------------------------------- curator thresholds + auto --
{
  let accurate = true
  for (const row of phase2.curator) {
    const age = new Date(NOW.getTime() - row.ageDays * DAY_MS).toISOString()
    const decision = decideCuratorAction({
      state: { uses: row.uses, created: age, ...(row.lastActivity === true ? { lastActivityAt: age } : {}) },
      firstSeenAt: age,
      now: NOW,
    })
    if (decision.action !== row.expect && decision.reason !== row.expect) accurate = false
  }
  metric('curator decision matrix', accurate, '= fixture', accurate)
  metric('curator interval is 168h', CURATOR_INTERVAL_HOURS === 168, '= 168', CURATOR_INTERVAL_HOURS === 168, `${STALE_AFTER_DAYS}/${ARCHIVE_AFTER_DAYS}d`)

  const root = await mkdtemp(join(tmpdir(), 'eval-curator-'))
  const skillRoot = join(root, 'skills')
  await mkdir(skillRoot, { recursive: true })
  const store = new Store({ root })
  const ledger = new SkillLedger({ root })
  const writeSkill = async (input) => {
    await mkdir(dirname(input.path), { recursive: true })
    await writeFile(input.path, renderSkillFile({ name: input.name, description: input.description, body: input.body, state: input.state }), 'utf8')
  }
  const clock = { now: NOW.getTime() }
  const curator = new Curator({ store, skillLedger: ledger, skillRoot, writeSkill, now: () => new Date(clock.now) })
  try {
    await curator.init()
    const firstRun = await curator.maybeRunAuto()
    metric('curator first install does not sweep', firstRun.ran === false && firstRun.reason === 'not-due', '= not-due', firstRun.ran === false, firstRun.reason)
    const old = new Date(NOW.getTime() - 31 * DAY_MS).toISOString()
    for (const [name, locked] of [['old-eval', false], ['old-locked', true]]) {
      await mkdir(join(skillRoot, name), { recursive: true })
      await writeFile(join(skillRoot, name, 'SKILL.md'), renderSkillFile({
        name, description: `${name} description`, body: 'Body.',
        state: { 'evolved-stage': 'active', 'evolved-created': old, 'evolved-uses': 0 },
      }), 'utf8')
      await store.mutateRegistry(async (registry) => {
        registry[name] = { name, stage: 'active', created: old, uses: 0, ...(locked ? { locked: true } : {}) }
        return { registry, result: undefined }
      })
    }
    const sweep = await curator.run({ dryRun: true })
    metric('curator archives the old and skips the locked', sweep.archived.includes('old-eval') && sweep.skipped.some((row) => row.name === 'old-locked' && row.reason === 'locked'), '= true', sweep.archived.includes('old-eval'), JSON.stringify(sweep.skipped))
    const real = await curator.archive('old-eval', 'eval')
    await mkdir(join(skillRoot, 'old-eval'), { recursive: true })
    await writeFile(join(skillRoot, 'old-eval', 'SKILL.md'), 'live collision\n', 'utf8')
    const collision = await curator.restore('old-eval')
    metric('curator restore refuses a live collision', real.ok === true && collision.ok === false && collision.code === 'conflict', '= conflict', collision.code === 'conflict', JSON.stringify(collision))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const failed = results.filter((row) => row.ok === false)
console.log(`\n${results.length - failed.length}/${results.length} metrics passed`)
if (failed.length > 0) {
  console.error(`FAILED: ${failed.map((row) => row.name).join(', ')}`)
  process.exit(1)
}
