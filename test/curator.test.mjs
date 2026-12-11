#!/usr/bin/env node
/**
 * Deterministic curator: the pure decision matrix, the move/restore guards, the
 * ledger-backed archive, and the interval gate. Fixed clock, temp roots, no
 * real waits: the 168h interval is advanced by moving the injected clock.
 */
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  SkillLedger,
  Store,
  renderSkillFile,
} from '../packages/core/lib/index.js'
import {
  ARCHIVE_AFTER_DAYS,
  CURATOR_INTERVAL_HOURS,
  Curator,
  STALE_AFTER_DAYS,
  decideCuratorAction,
} from '../packages/skill-evolve/lib/curator.js'

let passed = 0
let failed = 0
const failures = []
function check(label, ok, detail) {
  if (ok === true) { passed += 1; return }
  failed += 1
  failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

const NOW = new Date('2026-12-12T00:00:00Z')
const at = (daysAgo) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString()

// ---------------------------------------------------------- decision matrix --
{
  const decide = (state, firstSeenAt = '') => decideCuratorAction({ state, firstSeenAt, now: NOW })
  check('a fresh zero-use skill is in its grace window', decide({ uses: 0, created: at(2) }).action === 'skip' && decide({ uses: 0, created: at(2) }).reason === 'young')
  check('a zero-use skill at 14 days becomes stale', decide({ uses: 0, created: at(STALE_AFTER_DAYS) }).action === 'stale')
  check('a zero-use skill at 30 days archives', decide({ uses: 0, created: at(ARCHIVE_AFTER_DAYS) }).action === 'archive')
  check('a zero-use skill with no stamp falls back to firstSeen', decide({ uses: 0, created: '' }, at(15)).action === 'stale')
  check('a zero-use skill with no stamp and no anchor is skipped', decide({ uses: 0, created: '' }, '').reason === 'unknown-age')
  check('a used skill ages from lastActivity', decide({ uses: 2, created: at(40), lastActivityAt: at(3) }).action === 'skip')
  check('a used skill at 15 idle days is stale', decide({ uses: 1, lastActivityAt: at(15) }).action === 'stale')
  check('a used skill at 31 idle days archives', decide({ uses: 1, lastActivityAt: at(31) }).action === 'archive')
  check('validated is accepted when no activity stamp exists', decide({ uses: 1, validated: at(31) }).action === 'archive')
  check('a just-fresh used skill skips', decide({ uses: 3, lastActivityAt: at(1) }).reason === 'fresh')
}

// ------------------------------------------------------------------- helper --
async function makeCurator(clock = { now: NOW.getTime() }) {
  const root = await mkdtemp(join(tmpdir(), 'skill-v2-curator-'))
  const skillRoot = join(root, 'skills')
  await mkdir(skillRoot, { recursive: true })
  const store = new Store({ root })
  const skillLedger = new SkillLedger({ root })
  const writes = []
  const writeSkill = async (input) => {
    writes.push(input.path)
    await mkdir(dirname(input.path), { recursive: true })
    await writeFile(input.path, renderSkillFile({
      name: input.name,
      description: input.description,
      whenToUse: input.whenToUse,
      body: input.body,
      paths: input.paths,
      state: input.state,
    }), 'utf8')
  }
  const curator = new Curator({
    store, skillLedger, skillRoot, writeSkill,
    now: () => new Date(clock.now),
  })
  await curator.init()
  return { root, skillRoot, store, skillLedger, curator, writes, clock }
}

async function addSkill(ctx, name, options = {}) {
  const dir = join(ctx.skillRoot, name)
  await mkdir(dir, { recursive: true })
  if (options.handwritten === true) {
    await writeFile(join(dir, 'SKILL.md'), ['---', `name: "${name}"`, 'description: "hand written"', '---', '', 'Body.'].join('\n'), 'utf8')
  } else {
    await writeFile(join(dir, 'SKILL.md'), renderSkillFile({
      name,
      description: `${name} description`,
      body: 'Step one.',
      state: {
        'evolved-id': name,
        'evolved-stage': options.stage ?? 'active',
        'evolved-created': options.created ?? at(1),
        'evolved-uses': 0,
        'evolved-helpful': 0,
        'evolved-harmful': 0,
        'evolved-validated': options.lastActivityAt ?? at(1),
        'evolved-evidence': '',
      },
    }), 'utf8')
  }
  await ctx.store.mutateRegistry(async (registry) => {
    registry[name] = {
      name,
      stage: options.stage ?? 'active',
      created: options.created ?? at(1),
      uses: options.uses ?? 0,
      ...(options.lastActivityAt === undefined ? {} : { lastActivityAt: options.lastActivityAt }),
      ...(options.pinned === true ? { pinned: true } : {}),
      ...(options.locked === true ? { locked: true } : {}),
    }
    return { registry, result: undefined }
  })
  return dir
}

const exists = async (path) => { try { await stat(path); return true } catch { return false } }
const bytes = async (path) => readFile(path, 'utf8')
const hashOf = async (path) => (await import('node:crypto')).createHash('sha256').update(await readFile(path)).digest('hex')

// ------------------------------------------------------- dry-run vs real run --
{
  const ctx = await makeCurator()
  await addSkill(ctx, 'young-zero', { created: at(2) })
  await addSkill(ctx, 'stale-one', { created: at(15) })
  await addSkill(ctx, 'archive-one', { created: at(31) })
  await addSkill(ctx, 'pinned-one', { created: at(31), pinned: true })
  await addSkill(ctx, 'locked-one', { created: at(31), locked: true })
  await addSkill(ctx, 'hand-one', { created: at(31), handwritten: true })
  const before = new Map()
  for (const name of ['young-zero', 'stale-one', 'archive-one', 'pinned-one', 'locked-one', 'hand-one']) {
    before.set(name, await hashOf(join(ctx.skillRoot, name, 'SKILL.md')))
  }

  const dry = await ctx.curator.run({ dryRun: true })
  check('dry-run reports the stale candidate', JSON.stringify(dry.movedToStale) === '["stale-one"]', JSON.stringify(dry.movedToStale))
  check('dry-run reports the archive candidate', JSON.stringify(dry.archived) === '["archive-one"]', JSON.stringify(dry.archived))
  check('dry-run reports every guardrail it can see', ['pinned', 'locked', 'young'].every((reason) => dry.skipped.some((row) => row.reason === reason)), JSON.stringify(dry.skipped))
  check('dry-run moves nothing on disk', await exists(join(ctx.skillRoot, '.archive')) === false)
  for (const [name, hash] of before) check(`dry-run leaves ${name} byte-identical`, await hashOf(join(ctx.skillRoot, name, 'SKILL.md')) === hash)
  check('dry-run does not touch the curator anchor', (await ctx.store.loadCuratorState()).lastRunAt === NOW.toISOString())

  const real = await ctx.curator.run({ dryRun: false })
  check('the real run reports the same plan', JSON.stringify(real.archived) === '["archive-one"]' && JSON.stringify(real.movedToStale) === '["stale-one"]')
  check('the stale skill file says stale', (await bytes(join(ctx.skillRoot, 'stale-one', 'SKILL.md'))).includes('evolved-stage: "stale"'))
  check('the archived skill left the live root', await exists(join(ctx.skillRoot, 'archive-one', 'SKILL.md')) === false)
  check('the archived skill is complete under .archive', await exists(join(ctx.skillRoot, '.archive', 'archive-one', 'SKILL.md')) === true)
  check('the archive ledger entry records both sides', (await ctx.skillLedger.listEntries()).some((entry) => entry.action === 'archive' && entry.skill === 'archive-one' && entry.before.length === 1 && entry.after.length === 1))
  const registry = await ctx.store.loadRegistry()
  check('the registry marks the skill archived', registry['archive-one'].archived === true && typeof registry['archive-one'].archivedAt === 'string')
  check('the registry marks the stale skill stale', registry['stale-one'].stage === 'stale')
  check('hand-written and guarded rows are untouched', registry['hand-one'].archived !== true && registry['pinned-one'].archived !== true && registry['locked-one'].archived !== true)
  check('the run anchors lastRunAt', (await ctx.store.loadCuratorState()).lastRunAt === NOW.toISOString())
  const second = await ctx.curator.run({ dryRun: false })
  check('a second run is idempotent', second.archived.length === 0 && second.movedToStale.length === 0, JSON.stringify(second))
  check('the second run records already-stale rather than re-writing', second.skipped.some((row) => row.name === 'stale-one' && row.reason === 'already-stale'), JSON.stringify(second.skipped))
  await rm(ctx.root, { recursive: true, force: true })
}

// ------------------------------------------------------- archive / restore --
{
  const ctx = await makeCurator()
  await addSkill(ctx, 'manual-one', { created: at(1) })
  await addSkill(ctx, 'locked-one', { created: at(1), locked: true })
  await addSkill(ctx, 'pinned-one', { created: at(1), pinned: true })
  await addSkill(ctx, 'hand-one', { created: at(1), handwritten: true })
  const original = await hashOf(join(ctx.skillRoot, 'manual-one', 'SKILL.md'))

  const archived = await ctx.curator.archive('manual-one', 'user asked')
  check('manual archive succeeds on a young owned skill', archived.ok === true && archived.archived === true && typeof archived.ledgerEntryId === 'string', JSON.stringify(archived))
  check('manual archive moves the whole package', await exists(join(ctx.skillRoot, '.archive', 'manual-one', 'SKILL.md')) === true)
  check('the moved package is byte-identical', await hashOf(join(ctx.skillRoot, '.archive', 'manual-one', 'SKILL.md')) === original)
  check('the archive is ledger-backed', (await ctx.skillLedger.entryById(archived.ledgerEntryId)).action === 'archive')

  for (const [name, code] of [['locked-one', 'locked'], ['pinned-one', 'pinned'], ['hand-one', 'not-owned'], ['missing-one', 'not-found'], ['Bad_Name', 'refused']]) {
    const refused = await ctx.curator.archive(name, 'test')
    check(`archive refuses ${name} with ${code}`, refused.ok === false && refused.code === code, JSON.stringify(refused))
  }
  check('a refused archive moves nothing', await exists(join(ctx.skillRoot, '.archive', 'locked-one')) === false)
  check('an existing destination is a conflict', (await ctx.curator.archive('manual-one'))?.ok === false)
  // Archiving the same live name twice can only be attempted after a restore;
  // create a fresh live copy while the archive also exists to pin that branch.
  await addSkill(ctx, 'twin', { created: at(1) })
  await ctx.curator.archive('twin', 'first')
  await writeFile(join(ctx.skillRoot, 'twin', 'SKILL.md'), renderSkillFile({ name: 'twin', description: 'live twin', body: 'Body.', state: {} }), 'utf8').catch(async () => {
    await mkdir(join(ctx.skillRoot, 'twin'), { recursive: true })
    await writeFile(join(ctx.skillRoot, 'twin', 'SKILL.md'), renderSkillFile({ name: 'twin', description: 'live twin', body: 'Body.', state: {} }), 'utf8')
  })
  const conflict = await ctx.curator.archive('twin', 'second')
  check('archiving onto an existing archive is conflict', conflict.ok === false && conflict.code === 'conflict', JSON.stringify(conflict))

  const restored = await ctx.curator.restore('manual-one')
  check('restore succeeds', restored.ok === true && restored.restored === true && typeof restored.ledgerEntryId === 'string', JSON.stringify(restored))
  check('restore returns the exact bytes', await hashOf(join(ctx.skillRoot, 'manual-one', 'SKILL.md')) === original)
  check('restore removes the archive copy', await exists(join(ctx.skillRoot, '.archive', 'manual-one', 'SKILL.md')) === false)
  const registry = await ctx.store.loadRegistry()
  check('restore clears the archived flag', registry['manual-one'].archived === undefined && registry['manual-one'].archivedAt === undefined)
  check('restore is ledger-backed', (await ctx.skillLedger.entryById(restored.ledgerEntryId)).action === 'restore')
  check('restoring a missing archive is not-found', (await ctx.curator.restore('never-archived')).code === 'not-found')

  // A live directory at the destination refuses the restore and leaves the
  // archived package in place.
  await addSkill(ctx, 'collide', { created: at(1) })
  await ctx.curator.archive('collide', 'park')
  await mkdir(join(ctx.skillRoot, 'collide'), { recursive: true })
  await writeFile(join(ctx.skillRoot, 'collide', 'SKILL.md'), 'live placeholder\n', 'utf8')
  const collision = await ctx.curator.restore('collide')
  check('restore refuses a name collision', collision.ok === false && collision.code === 'conflict', JSON.stringify(collision))
  check('the collision leaves the live placeholder alone', (await bytes(join(ctx.skillRoot, 'collide', 'SKILL.md'))) === 'live placeholder\n')
  check('the collision keeps the archived copy', await exists(join(ctx.skillRoot, '.archive', 'collide', 'SKILL.md')) === true)
  await rm(ctx.root, { recursive: true, force: true })
}

// --------------------------------------- prune + ledger rollback of archive --
{
  const ctx = await makeCurator()
  await addSkill(ctx, 'rollback-me', { created: at(1) })
  const original = await hashOf(join(ctx.skillRoot, 'rollback-me', 'SKILL.md'))
  const archived = await ctx.curator.archive('rollback-me', 'test')
  await ctx.skillLedger.rollbackEntry(archived.ledgerEntryId, { skillRoot: ctx.skillRoot })
  await ctx.curator.pruneEmptyArchiveDirs()
  check('ledger rollback restores the live bytes', await hashOf(join(ctx.skillRoot, 'rollback-me', 'SKILL.md')) === original)
  check('the empty archive directory is pruned', await exists(join(ctx.skillRoot, '.archive', 'rollback-me')) === false)
  await mkdir(join(ctx.skillRoot, '.archive', 'kept'), { recursive: true })
  await writeFile(join(ctx.skillRoot, '.archive', 'kept', 'file.txt'), 'x', 'utf8')
  await ctx.curator.pruneEmptyArchiveDirs()
  check('a non-empty archive directory is kept', await exists(join(ctx.skillRoot, '.archive', 'kept', 'file.txt')) === true)
  const empty = await ctx.curator.listArchived()
  check('listArchived ignores directories without a SKILL.md', empty.length === 0, JSON.stringify(empty))
  await rm(ctx.root, { recursive: true, force: true })
}

// ---------------------------------------------------- auto interval + status --
{
  const clock = { now: NOW.getTime() }
  const ctx = await makeCurator(clock)
  await addSkill(ctx, 'old-one', { created: at(31) })
  let loads = 0
  const originalLoad = ctx.store.loadCuratorState.bind(ctx.store)
  ctx.store.loadCuratorState = async (...args) => { loads += 1; return originalLoad(...args) }

  const first = await ctx.curator.maybeRunAuto()
  check('a first install does not sweep immediately', first.ran === false && first.reason === 'not-due', JSON.stringify(first))
  check('the not-due gate reads no state', loads === 0, String(loads))

  clock.now += CURATOR_INTERVAL_HOURS * 3_600_000 - 1
  const almost = await ctx.curator.maybeRunAuto()
  check('one millisecond early is still not due', almost.ran === false && almost.reason === 'not-due')
  clock.now += 1
  const due = await ctx.curator.maybeRunAuto()
  check('a full interval runs the sweep', due.ran === true && due.archived.includes('old-one'), JSON.stringify(due))
  check('the auto sweep anchors lastRunAt', (await ctx.store.loadCuratorState()).lastRunAt === new Date(clock.now).toISOString())

  const status = await ctx.curator.status()
  check('status reports the archived count', status.counts.archived === 1, JSON.stringify(status.counts))
  check('status previews the next sweep read-only', Array.isArray(status.preview.archived) && status.preview.archived.length === 0, JSON.stringify(status.preview))
  check('status has a next run time', Number.isFinite(Date.parse(status.nextRunAt)))
  await rm(ctx.root, { recursive: true, force: true })
}

// ---------------------------------------- recursive prune + sweep isolation --
{
  const ctx = await makeCurator()
  await mkdir(join(ctx.skillRoot, '.archive', 'nested', 'references', 'deep'), { recursive: true })
  await writeFile(join(ctx.skillRoot, '.archive', 'nested', 'SKILL.md'), '---\nname: "nested"\ndescription: "n"\n---\n', 'utf8')
  await ctx.curator.pruneEmptyArchiveDirs()
  check('nested empty subdirectories are pruned bottom-up', await exists(join(ctx.skillRoot, '.archive', 'nested', 'references')) === false)
  check('a non-empty archive package keeps its file', await exists(join(ctx.skillRoot, '.archive', 'nested', 'SKILL.md')) === true)

  await mkdir(join(ctx.skillRoot, 'empty-live', 'references', 'deep'), { recursive: true })
  check('an empty live directory is pruned recursively', (await ctx.curator.pruneEmptySkillDir('empty-live')) === true && await exists(join(ctx.skillRoot, 'empty-live')) === false)
  await addSkill(ctx, 'full-live', { created: at(1) })
  check('a live directory with content is kept', (await ctx.curator.pruneEmptySkillDir('full-live')) === false && await exists(join(ctx.skillRoot, 'full-live', 'SKILL.md')) === true)
  await rm(ctx.root, { recursive: true, force: true })
}

{
  const ctx = await makeCurator()
  await addSkill(ctx, 'bad-stale', { created: at(15) })
  await addSkill(ctx, 'good-stale', { created: at(15) })
  await addSkill(ctx, 'bad-archive', { created: at(31) })
  await addSkill(ctx, 'good-archive', { created: at(31) })
  await mkdir(join(ctx.skillRoot, '.archive', 'bad-archive'), { recursive: true })
  const write = ctx.curator.writeSkill
  ctx.curator.writeSkill = async (input) => {
    if (input.name === 'bad-stale') throw new Error('disk refused')
    return write(input)
  }
  const result = await ctx.curator.run({ dryRun: false })
  check('one failing stale mark does not abort the sweep', result.movedToStale.includes('good-stale') && result.skipped.some((row) => row.name === 'bad-stale' && row.reason === 'error'), JSON.stringify(result))
  check('one archive conflict does not abort the sweep', result.archived.includes('good-archive') && result.skipped.some((row) => row.name === 'bad-archive' && row.reason === 'conflict'), JSON.stringify(result))
  check('the sweep anchor still advances after failures', (await ctx.store.loadCuratorState()).lastRunAt === NOW.toISOString())
  await rm(ctx.root, { recursive: true, force: true })
}

{
  const ctx = await makeCurator()
  await addSkill(ctx, 'live-active', { created: at(1), stage: 'active' })
  await addSkill(ctx, 'live-stale', { created: at(20), stage: 'stale' })
  await addSkill(ctx, 'live-pinned', { created: at(1), pinned: true })
  await addSkill(ctx, 'live-locked', { created: at(1), locked: true })
  const status = await ctx.curator.status()
  check('status reports the four governance counts', status.counts.active >= 2 && status.counts.stale >= 1 && status.counts.pinned >= 1 && status.counts.locked >= 1, JSON.stringify(status.counts))
  check('status still reports the archive counts', ['archived', 'scanned', 'movedToStale', 'wouldArchive', 'skipped'].every((key) => Number.isFinite(status.counts[key])), JSON.stringify(status.counts))
  await rm(ctx.root, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  FAIL ${failure}`)
  process.exit(1)
}
