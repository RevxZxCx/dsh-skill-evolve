#!/usr/bin/env node
/**
 * Phase 1 core tests: ledger, lifecycle, feedback, catalog freeze, paths,
 * search, /skills routes and the stage -> replay approval path.
 *
 * The fixtures are deterministic (fixed clock, temp roots); no real sleep or
 * network is used. The old large suites still cover the surrounding plugin
 * wiring; this file is the focused regression net for the new contract.
 */
import { readFileSync } from 'node:fs'
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply as applyPlugin, Config } from '../packages/skill-evolve/lib/index.js'
import {
  SkillLedger,
  Store,
  calculateMaturity,
  computeConfidence,
  decayedFeedback,
  digest,
  effectiveScore,
  feedbackMultiplier,
  scoreImplicitOutcome,
  invertBody,
  readSkillFile,
  unwrapInverted,
} from '../packages/core/lib/index.js'
import { terms, searchSkills } from '../packages/skill-evolve/lib/search.js'
import { catalogEntriesKey, shrinkCatalog } from '../packages/skill-evolve/lib/catalog.js'
import { compilePathRule, matchPathRules, touchedPathsOf } from '../packages/skill-evolve/lib/path-rules.js'
import { createPanelApi, ROUTE_PREFIX } from '../packages/ui-evolve/lib/api.js'

let passed = 0
let failed = 0
const failures = []

function check(label, ok, detail) {
  if (ok === true) {
    passed += 1
    return
  }
  failed += 1
  failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

const makeRoot = async (prefix) => {
  const root = await mkdtemp(join(tmpdir(), prefix))
  process.env.DSH_HOME = root
  return root
}

function fakeAgent(id, cwd) {
  const events = []
  return {
    id,
    session: {
      id,
      header: { id, cwd, version: 4, createdAt: Date.now(), isSeeded: false },
      ownEvents: () => events,
      snapshotEvents: () => events,
      log: events
    },
    push(event) { events.push(event); return event }
  }
}

function fakeHost() {
  const tools = new Map()
  const commands = new Map()
  const provided = new Map()
  const agents = new Map()
  const handlers = new Map()
  const ctx = {
    tools: { register: (tool) => (tools.set(tool.name, tool), () => tools.delete(tool.name)) },
    commands: { register: (command) => (commands.set(command.name, command), () => commands.delete(command.name)) },
    systemPrompt: { context: () => () => {} },
    webServer: { register: () => () => {} },
    provide(name, value) { provided.set(name, value); return () => provided.delete(name) },
    get: (name) => name === 'agents' ? { get: (id) => agents.get(id) } : provided.get(name),
    inject(names, callback) {
      const missing = names.filter((name) => ctx[name] === undefined)
      if (missing.length > 0) return undefined
      return callback(ctx)
    },
    on: (event, handler) => {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return () => {}
    },
    effect: (fn) => {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    logger: () => ({ debug() {}, info() {}, warn() {}, error() {} })
  }
  return { ctx, tools, commands, agents, handlers, emit: (event, session, payload) => { for (const h of handlers.get(event) ?? []) h(session, payload) } }
}

async function runPlugin(root, body, evidenceText = 'Use the guarded path for this step.', options = {}) {
  const host = fakeHost()
  applyPlugin(host.ctx, Config({ mode: 'suggest' }))
  const agent = fakeAgent('session-v2', 'F:/proj')
  host.agents.set(agent.id, agent)
  agent.push({ type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: evidenceText }] } })
  const created = await host.tools.get('skill_candidate_submit').execute({
    name: 'qa-evolve-probe',
    description: 'A disposable probe skill.',
    body,
    ...(options.whenToUse === undefined ? {} : { whenToUse: options.whenToUse }),
    evidence: [{ class: 'user', quote: evidenceText }]
  }, { agent })
  const approved = options.approve === false
    ? undefined
    : await host.commands.get('skill-capture').handler({ rawInput: 'qa-evolve-probe', agent })
  return { host, agent, created, approved, skillPath: join(root, 'skills', 'qa-evolve-probe', 'SKILL.md') }
}

/** Read the plugin state file for the fake DSH home. */
function statePath(root, name) {
  return join(root, 'plugin-data', 'skill-evolve', name)
}

// ---------------------------------------------------------------- lifecycle --
{
  const now = new Date('2026-12-11T00:00:00Z')
  const at = (daysAgo) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString()
  const record = {
    helpful: 0, harmful: 0, stage: 'unverified',
    feedbackEvents: [
      { at: at(0), verdict: 'helpful', weight: 1 },
      { at: at(90), verdict: 'helpful', weight: 1 }
    ]
  }
  const decayed = decayedFeedback(record, now)
  check('the half-life applies to each event, not one lump', Math.abs(decayed.helpful - 1.5) < 0.01, JSON.stringify(decayed))
  check('a candidate tier halves the raw score', Math.abs(effectiveScore(record, now) - 0.75) < 0.01, String(effectiveScore(record, now)))
  const negative = { feedbackEvents: [{ at: at(0), verdict: 'harmful' }] }
  check('a harmful-only skill has a negative raw score', effectiveScore(negative, now) < 0, String(effectiveScore(negative, now)))
  check('the display confidence is floored at zero on a negative score', computeConfidence(negative, now) === 0, String(computeConfidence(negative, now)))
  check('three fresh helpful reports reach proven', calculateMaturity({ feedbackEvents: [
    { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }
  ] }, now) === 'proven')
  check('an old helpful sample is established, not proven', calculateMaturity({ feedbackEvents: [
    { at: at(90), verdict: 'helpful' }, { at: at(90), verdict: 'helpful' }, { at: at(90), verdict: 'helpful' }
  ] }, now) === 'established')
  check('a harmful majority deprecates only after three reports', calculateMaturity({ feedbackEvents: [
    { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'harmful' }, { at: at(0), verdict: 'harmful' }
  ] }, now) === 'deprecated')
  check('two harmful reports cannot deprecate', calculateMaturity({ feedbackEvents: [
    { at: at(0), verdict: 'harmful' }, { at: at(0), verdict: 'harmful' }
  ] }, now) === 'candidate', calculateMaturity({ feedbackEvents: [
    { at: at(0), verdict: 'harmful' }, { at: at(0), verdict: 'harmful' }
  ] }, now))
  check('four helpful reports exactly cancel one harmful', effectiveScore({ feedbackEvents: [
    { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' },
    { at: at(0), verdict: 'harmful' }
  ] }, now) === 0, String(effectiveScore({ feedbackEvents: [
    { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' },
    { at: at(0), verdict: 'harmful' }
  ] }, now)))
  check('one harmful cancels four helpful in the raw score', decayedFeedback({ feedbackEvents: [
    { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' },
    { at: at(0), verdict: 'harmful' }
  ] }, now).helpful === 4)
  check('feedback multiplier stays bounded around 1', (() => {
    const m = feedbackMultiplier({ feedbackEvents: [{ at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }] }, now)
    return m >= 0.9 && m <= 1.1
  })())
  check('a pinned skill gets at least the full positive multiplier', feedbackMultiplier({ pinned: true, feedbackEvents: [] }, now) >= 1.1)
  check('no-error is weak helpful evidence', scoreImplicitOutcome('no-error')?.verdict === 'helpful' && scoreImplicitOutcome('no-error').weight === 0.5)
  check('errors is weak harmful evidence', scoreImplicitOutcome('errors')?.verdict === 'harmful' && scoreImplicitOutcome('errors').weight === 0.5)
  check('retried and unobserved produce no event', scoreImplicitOutcome('retried') === undefined && scoreImplicitOutcome('unobserved') === undefined)
  check('a blast radius of exactly eight still attributes harm', scoreImplicitOutcome('errors', { skillsUsedCount: 8 })?.verdict === 'harmful')
  check('a blast radius above eight refuses harm', scoreImplicitOutcome('errors', { skillsUsedCount: 9 }) === undefined)
  check('an explicit helpful margin overrides implicit harm', scoreImplicitOutcome('errors', {
    record: { feedbackEvents: [{ at: at(0), verdict: 'helpful' }, { at: at(0), verdict: 'helpful' }] }, now
  }) === undefined)
  const original = '1. Do the risky thing'
  const inverted = invertBody({ name: 'demo', originalBody: original, harmful: 3 })
  check('inversion keeps the original instructions under one PITFALL', (inverted.match(/PITFALL/g) ?? []).length === 1 && inverted.includes('Do the risky thing'))
  check('unwrapping an inverted body returns the original instructions', unwrapInverted(inverted) === original, unwrapInverted(inverted))
  const reinverted = invertBody({ name: 'demo', originalBody: inverted, harmful: 4 })
  check('a second inversion does not stack a second PITFALL', (reinverted.match(/PITFALL/g) ?? []).length === 1 && reinverted.includes('reported harmful 4 times'))
  check('the second inversion still unwraps to the same original', unwrapInverted(reinverted) === original, unwrapInverted(reinverted))
}

// ------------------------------------------------------------------- ledger --
{
  const root = await makeRoot('skill-v2-ledger-')
  const skillRoot = join(root, 'skills')
  const file = join(skillRoot, 'demo', 'SKILL.md')
  await mkdir(join(skillRoot, 'demo'), { recursive: true })
  await writeFile(file, 'one\n', 'utf8')
  const ledger = new SkillLedger({ root })
  const before = await ledger.snapshot(skillRoot, [file])
  await writeFile(file, 'two\n', 'utf8')
  const after = await ledger.snapshot(skillRoot, [file])
  const entry = await ledger.append({ actor: 'user', action: 'create', skill: 'demo', before, after })
  check('the ledger dedups identical content by sha256', before[0].sha256 !== after[0].sha256 && (await ledger.rollbackEntry(entry.id, { skillRoot })).safetyEntryId.length > 0)
  check('rollback restores the pre-write bytes', (await readFile(file, 'utf8')) === 'one\n')
  const entries = await ledger.listEntries()
  check('rollback appends a pre-rollback safety entry', entries[0].action === 'pre-rollback' && entries[0].rolledBackEntryId === entry.id, JSON.stringify(entries[0]).slice(0, 160))
  check('the safety entry is itself undoable', Array.isArray(entries[0].before) && entries[0].before.length === 1)

  // Fail-closed: a missing before-blob refuses before changing the disk.
  await writeFile(file, 'three\n', 'utf8')
  const before2 = await ledger.snapshot(skillRoot, [file])
  await writeFile(file, 'four\n', 'utf8')
  const after2 = await ledger.snapshot(skillRoot, [file])
  const entry2 = await ledger.append({ actor: 'user', action: 'patch', skill: 'demo', before: before2, after: after2 })
  await rm(join(root, 'ledger-blobs', before2[0].sha256))
  let code = ''
  try { await ledger.rollbackEntry(entry2.id, { skillRoot }) } catch (error) { code = error.code }
  check('a missing blob fails closed with blob-missing', code === 'blob-missing', code)
  check('the failed rollback leaves the file untouched', (await readFile(file, 'utf8')) === 'four\n')
  const afterFailure = await ledger.listEntries()
  check('the failed rollback writes no safety entry', afterFailure.filter((row) => row.rolledBackEntryId === entry2.id).length === 0, JSON.stringify(afterFailure.map((row) => row.action)))

  // A blob whose bytes no longer hash to its name is refused too: a writable
  // ledger directory must not be able to restore corrupted content.
  await writeFile(file, 'five\n', 'utf8')
  const before3 = await ledger.snapshot(skillRoot, [file])
  await writeFile(file, 'six\n', 'utf8')
  const after3 = await ledger.snapshot(skillRoot, [file])
  const entry3 = await ledger.append({ actor: 'user', action: 'patch', skill: 'demo', before: before3, after: after3 })
  await writeFile(join(root, 'ledger-blobs', before3[0].sha256), 'tampered\n', 'utf8')
  let corruptCode = ''
  try { await ledger.rollbackEntry(entry3.id, { skillRoot }) } catch (error) { corruptCode = error.code }
  check('a corrupt blob fails closed with blob-missing', corruptCode === 'blob-missing', corruptCode)
  check('the corrupt-blob rollback leaves the file untouched', (await readFile(file, 'utf8')) === 'six\n')

  // A digest from a hand-edited ledger is not a path segment: reject anything
  // that is not lowercase 64-hex before joining it into the blob directory.
  const forged = await ledger.append({
    actor: 'user', action: 'patch', skill: 'demo',
    before: [{ path: 'demo/SKILL.md', sha256: '../../escape' }], after: []
  })
  let unsafeCode = ''
  try { await ledger.rollbackEntry(forged.id, { skillRoot }) } catch (error) { unsafeCode = error.code }
  check('a non-sha256 digest fails closed with unsafe-path', unsafeCode === 'unsafe-path', unsafeCode)
  check('the forged-digest rollback leaves the file untouched', (await readFile(file, 'utf8')) === 'six\n')
  const uppercase = await ledger.append({
    actor: 'user', action: 'patch', skill: 'demo',
    before: [{ path: 'demo/SKILL.md', sha256: 'A'.repeat(64) }], after: []
  })
  let uppercaseCode = ''
  try { await ledger.rollbackEntry(uppercase.id, { skillRoot }) } catch (error) { uppercaseCode = error.code }
  check('an uppercase or non-hex 64-char digest is refused', uppercaseCode === 'unsafe-path', uppercaseCode)

  // Blob writes are temp+rename and content-addressed: concurrent captures of
  // the same bytes leave one complete blob and no temp debris.
  await writeFile(file, 'seven\n', 'utf8')
  const [left, right] = await Promise.all([
    ledger.snapshot(skillRoot, [file]),
    ledger.snapshot(skillRoot, [file]),
  ])
  const blobNames = await readdir(join(root, 'ledger-blobs'))
  const digestName = left[0].sha256
  const expected = createHash('sha256').update(await readFile(file)).digest('hex')
  check('concurrent captures agree on one digest', left[0].sha256 === right[0].sha256 && digestName === expected)
  check('the blob is stored once under its digest', blobNames.filter((name) => name === digestName).length === 1)
  check('the stored blob hashes back to its name', createHash('sha256').update(await readFile(join(root, 'ledger-blobs', digestName))).digest('hex') === digestName)
  check('no temp blob survives a completed write', blobNames.some((name) => name.includes('.tmp-')) === false, blobNames.filter((name) => name.includes('.tmp-')).join(', '))
}

// ------------------------------------------------------------ store feedback --
{
  const root = await makeRoot('skill-v2-feedback-')
  const store = new Store({ root })
  await writeFile(join(root, 'registry.json'), JSON.stringify({ demo: { name: 'demo', stage: 'unverified', uses: 0, helpful: 0, harmful: 0 } }), 'utf8')
  const first = await store.noteFeedback({ name: 'demo', verdict: 'helpful', at: '2026-12-11T00:00:00.000Z', key: 'k1' })
  check('an explicit helpful report also counts as a use', first.uses === 1 && first.helpful === 1, JSON.stringify(first))
  const replay = await store.noteFeedback({ name: 'demo', verdict: 'helpful', at: '2026-12-11T00:00:01.000Z', key: 'k1' })
  check('a replayed feedback key is idempotent', replay.feedbackEvents.length === 1 && replay.uses === 1, JSON.stringify(replay))
  const outcome = await store.noteFeedback({ name: 'demo', verdict: 'helpful', at: '2026-12-11T00:00:02.000Z', key: 'o1', source: 'outcome' })
  check('outcome feedback does not double-count a use', outcome.uses === 1 && outcome.helpful === 2, JSON.stringify(outcome))
  check('an explicit helpful report refreshes validated', outcome.validated === '2026-12-11T00:00:02.000Z', String(outcome.validated))
  const harmed = await store.noteFeedback({ name: 'demo', verdict: 'harmful', at: '2026-12-11T00:00:04.000Z', key: 'h1' })
  check('a harmful report leaves the last validation time alone', harmed.validated === '2026-12-11T00:00:02.000Z', String(harmed.validated))
  const helpedAgain = await store.noteFeedback({ name: 'demo', verdict: 'helpful', at: '2026-12-11T00:00:05.000Z', key: 'h2' })
  check('a later helpful report moves validated forward', helpedAgain.validated === '2026-12-11T00:00:05.000Z', String(helpedAgain.validated))
  for (let index = 0; index < 205; index += 1) {
    await store.noteFeedback({ name: 'demo', verdict: 'helpful', at: '2026-12-11T00:00:03.000Z', key: `bulk-${index}` })
  }
  const capped = (await store.loadRegistry()).demo
  check('the event list is capped at 200', capped.feedbackEvents.length === 200, String(capped.feedbackEvents.length))
}

// ---------------------------------------------------------------- catalog --
{
  // The host's real frame; shrinkCatalog refuses to rewrite a message that does
  // not carry an <available_skills> block, so a synthetic one would silently
  // return undefined and make these checks vacuous.
  const catalogMessage = (entries) => ({
    role: 'user',
    content: [{ type: 'text', text: [
      '<system-reminder>',
      'A skill is a reusable set of task-specific instructions. The following skills are available in this session:',
      '',
      '<available_skills>',
      entries.map((entry) => `- \`${entry.name}\`: ${entry.description}`).join('\n'),
      '</available_skills>',
      '',
      'Use only names in this replacement catalog.',
      '</system-reminder>'
    ].join('\n') }],
    source: { kind: 'skill-catalog', form: 'catalog', entries }
  })
  const entries = [
    { name: 'a', description: 'alpha', sessionUsed: false },
    { name: 'b', description: 'beta', sessionUsed: true }
  ]
  const message = catalogMessage(entries)
  const keyA = catalogEntriesKey(message)
  const keyB = catalogEntriesKey({ ...message, source: { ...message.source, entries: entries.map((entry) => ({ ...entry, sessionUsed: !entry.sessionUsed })) } })
  check('the freeze key ignores session-use state', keyA === keyB, `${keyA} vs ${keyB}`)
  const options = { shrinkChars: 80, frequentUses: 5, fullListBelow: 0, sessionAware: true }
  const excluded = shrinkCatalog({ message, registry: {}, options: { ...options, exclude: new Set(['b']) } })
  check('a path-rule skill is hidden from the rendered catalog', excluded !== undefined && !excluded.message.content[0].text.includes('`b`'), excluded?.message.content[0].text)
  check('excluding a row leaves source entries untouched', message.source.entries.length === 2)
  const many = Array.from({ length: 40 }, (_, index) => ({ name: `s-${index}`, description: 'd'.repeat(120) }))
  const manyMessage = catalogMessage([{ name: 'fresh-zero', description: 'brand new' }, ...many])
  const shrunk = shrinkCatalog({ message: manyMessage, registry: {}, options: { ...options, fullListBelow: 40 } })
  check('at forty skills a uses=0 entry is still named in the index', shrunk !== undefined && shrunk.message.content[0].text.includes('fresh-zero'), shrunk?.message.content[0].text.slice(0, 160))
}

// ------------------------------------------------------------------- paths --
{
  check('a **/ glob matches zero and deeper directories', matchPathRules(['src/**/*.ts'], 'src/a.ts') && matchPathRules(['src/**/*.ts'], 'src/x/y.ts'))
  check('a bare basename glob matches at any depth', matchPathRules(['*.md'], 'docs/a.md') && matchPathRules(['*.md'], 'a.md'))
  check('a ? glob matches exactly one character', matchPathRules(['src/?.ts'], 'src/a.ts') && !matchPathRules(['src/?.ts'], 'src/ab.ts'))
  check('a malformed pattern degrades to no match', matchPathRules(['[bad'], 'anything') === false)
  for (let index = 0; index < 520; index += 1) compilePathRule(`src/p-${index}/*.ts`)
  check('more than 512 patterns still compile and match', matchPathRules(['src/p-519/*.ts'], 'src/p-519/a.ts'))
  const touched = touchedPathsOf({ type: 'tool/call', data: { arguments: JSON.stringify({ file_path: 'F:/proj/src/a.ts' }) } }, 'F:/proj')
  check('a tool call yields one workspace-relative path', JSON.stringify(touched) === JSON.stringify(['src/a.ts']), JSON.stringify(touched))
  check('a path outside the workspace is refused', touchedPathsOf({ type: 'tool/call', data: { arguments: JSON.stringify({ file_path: 'F:/other/a.ts' }) } }, 'F:/proj').length === 0)
  check('a parent segment is refused', touchedPathsOf({ type: 'tool/call', data: { arguments: JSON.stringify({ file_path: 'src/../x.ts' }) } }, 'F:/proj').length === 0)
  check('a malformed argument payload contributes nothing', touchedPathsOf({ type: 'tool/call', data: { arguments: '{bad' } }, 'F:/proj').length === 0)
  // The host records what the tool actually produced in `meta`; a call whose
  // streamed arguments never parsed still gets its second chance there.
  const metaOnly = touchedPathsOf({ type: 'tool/result', data: { meta: { path: 'F:/proj/src/meta.ts' } } }, 'F:/proj')
  check('a tool result reads its produced path from meta', JSON.stringify(metaOnly) === JSON.stringify(['src/meta.ts']), JSON.stringify(metaOnly))
  const metaList = touchedPathsOf({ type: 'tool/result', data: { meta: { paths: ['src/a.ts', 'src/a.ts', 'F:/proj/src/b.ts'] } } }, 'F:/proj')
  check('meta.paths is read and deduplicated', JSON.stringify(metaList) === JSON.stringify(['src/a.ts', 'src/b.ts']), JSON.stringify(metaList))
  check('a leading ./ is stripped before matching', matchPathRules(['src/**/*.ts'], touchedPathsOf({ type: 'tool/call', data: { arguments: { file_path: './src/a.ts' } } }, '')[0] ?? 'x'))
  const dotted = touchedPathsOf({ type: 'tool/call', data: { arguments: { file_path: 'src/./a.ts' } } }, '')
  check('a mid-path ./ is stripped to the same relative path', JSON.stringify(dotted) === JSON.stringify(['src/a.ts']), JSON.stringify(dotted))
  check('a dotted parent segment is still refused', touchedPathsOf({ type: 'tool/call', data: { arguments: { file_path: 'src/./../x.ts' } } }, '').length === 0)
  const source = await readFile(new URL('../packages/skill-evolve/lib/path-rules.js', import.meta.url), 'utf8')
  check('path matching does no filesystem IO', source.includes("from 'node:fs'") === false && source.includes('readFile') === false)
  // The rebuild race has no staging hook in the public surface; the generation
  // counter is the guard, so pin its shape and its single invalidation point.
  const indexSource = await readFile(new URL('../packages/skill-evolve/lib/index.js', import.meta.url), 'utf8')
  check('the path-rule rebuild is generation-guarded', indexSource.includes('let pathRulesGen = 0') && indexSource.includes('const gen = pathRulesGen') && indexSource.includes('if (gen === pathRulesGen)'), 'guard missing')
  check('every path-rule invalidation goes through invalidatePathRules', (indexSource.match(/invalidatePathRules\(\)/gu) ?? []).length >= 4, String((indexSource.match(/invalidatePathRules\(\)/gu) ?? []).length))
}

// ------------------------------------------------------------------ search --
{
  check('CJK queries split into the whole run and 2-grams', terms('表格提取').includes('表格提取') && terms('表格提取').includes('表格') && terms('表格提取').includes('格提'))
  const skills = {
    snapshot: async () => ({ skills: [
      { name: 'pdf-a', description: 'pdf 表格提取', whenToUse: 'pdf form' },
      { name: 'pdf-b', description: 'pdf 表格提取', whenToUse: 'pdf form' }
    ] }),
    get: async () => undefined
  }
  const without = await searchSkills({ skills, query: '表格提取', loadBodies: 0 })
  const withFeedback = await searchSkills({
    skills, query: '表格提取', loadBodies: 0,
    feedback: { 'pdf-b': { feedbackEvents: [
      { at: '2026-12-11T00:00:00.000Z', verdict: 'helpful' },
      { at: '2026-12-11T00:00:00.000Z', verdict: 'helpful' }
    ] } }
  })
  check('a Chinese query returns both equally relevant skills', without.results.length === 2, JSON.stringify(without.results.map((row) => row.name)))
  check('feedback breaks an exact relevance tie', withFeedback.results[0]?.name === 'pdf-b', JSON.stringify(withFeedback.results.map((row) => row.name)))
}

// ------------------------------------------------------------- /skills routes --
{
  const fakeRes = () => {
    const res = { statusCode: undefined, body: undefined, writableEnded: false, destroyed: false, listeners: [], once(event, handler) { res.listeners.push([event, handler]); return res }, on() { return res }, removeListener() { return res }, writeHead(code) { res.statusCode = code; return res }, end(body) { res.body = body === undefined ? undefined : JSON.parse(body); res.writableEnded = true; return res }, destroy() { res.destroyed = true } }
    return res
  }
  const fakeReq = ({ url, method = 'GET', body }) => {
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
    return { url, method, headers: { host: '127.0.0.1:19387', 'content-type': 'application/json', 'content-length': String(chunks[0]?.length ?? 0) }, once() { return this }, on() { return this }, removeListener() { return this }, async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk } }
  }
  const baseDeps = () => ({ config: () => ({}), transcripts: { view: () => undefined }, summariser: { summarise: async () => ({ enabled: false }), reset: () => {} }, execFor: () => ({}), skills: () => undefined, isOwned: () => false, cwdFor: () => process.cwd(), requestProposal: () => {}, mcpTools: () => new Set(), modelCatalog: () => [], pendingCandidates: async () => 0, log: () => {} })
  const run = async (deps, req) => { const handler = createPanelApi({ ...baseDeps(), ...deps }); const res = fakeRes(); await handler(req, res); return res }
  const list = await run({ listSkillsMeta: async () => [{ name: 'a' }] }, fakeReq({ url: `${ROUTE_PREFIX}/skills` }))
  check('/skills GET answers available rows', list.statusCode === 200 && list.body?.data.available === true && list.body.data.skills.length === 1)
  const head = await run({ listSkillsMeta: async () => [{ name: 'a' }] }, fakeReq({ url: `${ROUTE_PREFIX}/skills`, method: 'HEAD' }))
  check('/skills HEAD answers 200 without listing', head.statusCode === 200 && head.body === undefined && head.writableEnded === true)
  const post = await run({ listSkillsMeta: async () => [] }, fakeReq({ url: `${ROUTE_PREFIX}/skills`, method: 'POST', body: {} }))
  check('/skills POST is a 405', post.statusCode === 405, String(post.statusCode))
  let bumped = 0
  const feedback = await run({ recordSkillFeedback: async (input) => ({ ok: true, skill: { name: input.name }, echoed: input }), panelBump: () => { bumped += 1 } }, fakeReq({ url: `${ROUTE_PREFIX}/skills/feedback`, method: 'POST', body: { name: 'a', verdict: 'helpful', note: 'n' } }))
  const feedbackData = feedback.body?.data
  check('feedback reaches the service with source=user', feedbackData.ok === true && feedbackData.echoed.verdict === 'helpful' && feedbackData.echoed.source === 'user')
  check('a successful feedback bumps the panel', bumped === 1, String(bumped))
  const rank = await run({ updateSkillRank: async (input) => ({ ok: true, action: input.action }), panelBump: () => {} }, fakeReq({ url: `${ROUTE_PREFIX}/skills/rank`, method: 'POST', body: { name: 'a', action: 'lock' } }))
  check('rank reaches the service', rank.body?.data.action === 'lock')
  const rollback = await run({ rollbackLedgerEntry: async (entryId) => ({ ok: true, entryId }) }, fakeReq({ url: `${ROUTE_PREFIX}/skills/rollback`, method: 'POST', body: { entryId: 'e1' } }))
  check('rollback reaches the service', rollback.body?.data.entryId === 'e1')
  const unknown = await run({}, fakeReq({ url: `${ROUTE_PREFIX}/skills/nope`, method: 'POST', body: {} }))
  check('an unknown skill action is a 404', unknown.statusCode === 404, String(unknown.statusCode))
}

// ------------------------------------------------- stage -> replay: patch/lock --
{
  const root = await makeRoot('skill-v2-patch-')
  const { host, agent, approved, skillPath } = await runPlugin(root, 'alpha\nbeta\n')
  check('the create approval wrote directly', approved.kind === 'success' && (await readFile(skillPath, 'utf8')).includes('alpha'))
  const submit = host.tools.get('skill_candidate_submit')
  const capture = host.commands.get('skill-capture')

  const patch = await submit.execute({
    name: 'qa-evolve-probe', description: 'A disposable probe skill.', body: 'gamma\nbeta\n',
    operation: 'patch', oldText: 'alpha', newText: 'gamma',
    evidence: [{ class: 'user', quote: 'Use the guarded path for this step.' }]
  }, { agent })
  const queue = JSON.parse(await readFile(patch.path, 'utf8'))
  const patchRow = queue.find((row) => row.name === 'qa-evolve-probe' && row.operation === 'patch')
  check('a patch candidate carries a preview diff', patch.ok === true && typeof patchRow?.previewDiff === 'string' && patchRow.previewDiff.includes('gamma'), JSON.stringify(patchRow).slice(0, 200))

  const mismatched = await submit.execute({
    name: 'qa-evolve-probe', description: 'A disposable probe skill.', body: 'not the patched text\n',
    operation: 'patch', oldText: 'alpha', newText: 'gamma',
    evidence: [{ class: 'user', quote: 'Use the guarded path for this step.' }]
  }, { agent })
  check('a submitted body that disagrees with its anchor is refused', mismatched.ok === false && mismatched.code === 'patch-mismatch', JSON.stringify(mismatched).slice(0, 200))

  // Drift after the preview: the replay must refuse and leave the hand edit.
  const drifted = (await readFile(skillPath, 'utf8')).replace('alpha', 'alpha changed')
  await writeFile(skillPath, drifted, 'utf8')
  const driftResult = await capture.handler({ rawInput: 'qa-evolve-probe', agent })
  check('a patch whose base moved is refused', /base changed|no longer applies|patch-mismatch/.test(driftResult.text) && !/^Approved/.test(driftResult.text), driftResult.text)
  check('the drifted file is not overwritten', (await readFile(skillPath, 'utf8')).includes('alpha changed'))

  const freshPatch = await submit.execute({
    name: 'qa-evolve-probe', description: 'A disposable probe skill.', body: 'gamma\nbeta\n',
    operation: 'patch', oldText: 'alpha changed', newText: 'gamma',
    evidence: [{ class: 'user', quote: 'Use the guarded path for this step.' }]
  }, { agent })
  check('a fresh patch against the current file is accepted', freshPatch.ok === true, JSON.stringify(freshPatch).slice(0, 200))
  await capture.handler({ rawInput: 'qa-evolve-probe', agent })
  check('the replayed patch lands the approved text', (await readFile(skillPath, 'utf8')).includes('gamma'))

  // Locked skills refuse every automatic write. Lock through the panel service:
  // the command and the panel both end at the same gate, and this path pins the
  // RANK_ACTIONS table the panel uses.
  const rank = await host.ctx.get('skillEvolve').updateSkillRank({ name: 'qa-evolve-probe', action: 'lock' })
  check('the service can lock a skill', rank.ok === true, JSON.stringify(rank).slice(0, 160))
  const lockedPatch = await submit.execute({
    name: 'qa-evolve-probe', description: 'A disposable probe skill.', body: 'delta\nbeta\n',
    operation: 'patch', oldText: 'gamma', newText: 'delta',
    evidence: [{ class: 'user', quote: 'Use the guarded path for this step.' }]
  }, { agent })
  const lockResult = await capture.handler({ rawInput: 'qa-evolve-probe', agent })
  check('a locked skill refuses approval', lockResult.kind === 'error' && /locked/.test(lockResult.text), lockResult.text)
  check('and its file is unchanged', (await readFile(skillPath, 'utf8')).includes('gamma') && !(await readFile(skillPath, 'utf8')).includes('delta'))
}

// ---------------------------------------------------------- pendingFirst row --
{
  const root = await makeRoot('skill-v2-pending-first-')
  const { host, agent, skillPath } = await runPlugin(root, 'first\n')
  const submit = host.tools.get('skill_candidate_submit')
  const revision = await submit.execute({
    name: 'qa-evolve-probe', description: 'A disposable probe skill.', body: 'second\n',
    evidence: [{ class: 'user', quote: 'Use the guarded path for this step.' }]
  }, { agent })
  check('a revision over an applied row is a pending update', revision.ok === true && revision.kind === 'update', JSON.stringify(revision).slice(0, 200))
  // The panel/service resolves by name through pendingFirst; the command has its
  // own pending preference, so this call is what pins the shared resolver.
  const service = host.ctx.get('skillEvolve')
  const applied = await service.approveCandidate('qa-evolve-probe')
  check('the pending revision wins over the settled row', applied.ok === true && (await readFile(skillPath, 'utf8')).includes('second'), JSON.stringify(applied).slice(0, 200))
}

// ------------------------------------------------- patch inherits whenToUse --
{
  const root = await makeRoot('skill-v2-hint-')
  const { host, agent, skillPath } = await runPlugin(root, 'alpha\n', 'Use the guarded path for this step.', { whenToUse: 'Use when alpha work is needed.' })
  const withHint = await readFile(skillPath, 'utf8')
  check('create writes the when-to-use hint', withHint.includes('Use when alpha work is needed.'), withHint.slice(0, 180))
  const submit = host.tools.get('skill_candidate_submit')
  const capture = host.commands.get('skill-capture')

  const noHint = await submit.execute({
    name: 'qa-evolve-probe', description: 'A disposable probe skill.', body: 'beta\n',
    operation: 'patch', oldText: 'alpha', newText: 'beta',
    evidence: [{ class: 'user', quote: 'Use the guarded path for this step.' }]
  }, { agent })
  check('a patch that omits whenToUse is accepted', noHint.ok === true, JSON.stringify(noHint).slice(0, 160))
  await capture.handler({ rawInput: 'qa-evolve-probe', agent })
  const inherited = await readFile(skillPath, 'utf8')
  check('a patch without whenToUse inherits the existing hint', inherited.includes('beta') && inherited.includes('Use when alpha work is needed.'), inherited.slice(0, 240))

  const explicit = await submit.execute({
    name: 'qa-evolve-probe', description: 'A disposable probe skill.', body: 'gamma\n',
    operation: 'patch', oldText: 'beta', newText: 'gamma', whenToUse: 'Use when beta work is needed.',
    evidence: [{ class: 'user', quote: 'Use the guarded path for this step.' }]
  }, { agent })
  check('a patch that states whenToUse is accepted', explicit.ok === true, JSON.stringify(explicit).slice(0, 160))
  await capture.handler({ rawInput: 'qa-evolve-probe', agent })
  const overwritten = await readFile(skillPath, 'utf8')
  check('an explicit whenToUse replaces the inherited hint', overwritten.includes('Use when beta work is needed.') && !overwritten.includes('Use when alpha work is needed.'), overwritten.slice(0, 240))
}

// ------------------------------------------- replay-era patch-mismatch guard --
{
  const root = await makeRoot('skill-v2-replay-mismatch-')
  const { host, agent, skillPath } = await runPlugin(root, 'alpha\nbeta\n')
  const submit = host.tools.get('skill_candidate_submit')
  const patch = await submit.execute({
    name: 'qa-evolve-probe', description: 'A disposable probe skill.', body: 'gamma\nbeta\n',
    operation: 'patch', oldText: 'alpha', newText: 'gamma',
    evidence: [{ class: 'user', quote: 'Use the guarded path for this step.' }]
  }, { agent })
  check('a valid patch candidate is queued for the replay check', patch.ok === true, JSON.stringify(patch).slice(0, 160))
  // Sabotage only the replay anchor. The base digest still matches the file, so
  // the staleness probe passes; the mismatch has to be caught at replay time.
  const queuePath = statePath(root, 'candidates.json')
  const queue = JSON.parse(await readFile(queuePath, 'utf8'))
  const row = queue.find((entry) => entry.name === 'qa-evolve-probe' && entry.operation === 'patch' && entry.stage === 'pending')
  const sabotaged = queue.map((entry) => entry.id === row.id ? { ...entry, oldText: 'anchor-that-does-not-exist' } : entry)
  await writeFile(queuePath, JSON.stringify(sabotaged), 'utf8')
  const outcome = await host.ctx.get('skillEvolve').approveCandidate('qa-evolve-probe', agent, row.id)
  check('replay catches a missing anchor as patch-mismatch', outcome.ok === false && outcome.code === 'patch-mismatch', JSON.stringify(outcome).slice(0, 240))
  check('the replay refusal leaves the file untouched', (await readFile(skillPath, 'utf8')).includes('alpha\nbeta'))
}

// --------------------------------------------- concurrent approval + rollback --
{
  const root = await makeRoot('skill-v2-concurrent-')
  const { host, agent, skillPath } = await runPlugin(root, 'one\n', 'Use the guarded path for this step.', { approve: false })
  const queuePath = statePath(root, 'candidates.json')
  const pending = JSON.parse(await readFile(queuePath, 'utf8')).find((entry) => entry.name === 'qa-evolve-probe')
  const service = host.ctx.get('skillEvolve')
  const [first, second] = await Promise.all([
    service.approveCandidate('qa-evolve-probe', agent, pending.id),
    service.approveCandidate('qa-evolve-probe', agent, pending.id),
  ])
  check('two concurrent approvals both succeed', first.ok === true && second.ok === true, JSON.stringify([first.code, second.code]))
  check('exactly one create is written to the ledger', (() => {
    const raw = readFileSync(statePath(root, 'skill-ledger.jsonl'), 'utf8')
    return raw.split('\n').filter((line) => line.includes('"action":"create"')).length === 1
  })(), readFileSync(statePath(root, 'skill-ledger.jsonl'), 'utf8').slice(-240))
  check('the file is written once with the approved body', (await readFile(skillPath, 'utf8')).includes('one'))
  const applied = JSON.parse(await readFile(queuePath, 'utf8')).find((entry) => entry.id === pending.id)
  check('the queue row settles applied exactly once', applied.stage === 'applied' && typeof applied.ledgerEntryId === 'string', JSON.stringify(applied).slice(0, 200))

  const rolled = await service.rollbackLedgerEntry(applied.ledgerEntryId)
  check('rollback returns one consistent metadata shape', rolled.ok === true && rolled.entryId === applied.ledgerEntryId && typeof rolled.safetyEntryId === 'string' && rolled.skillName === 'qa-evolve-probe' && rolled.skill === null, JSON.stringify(rolled).slice(0, 240))
  const reset = JSON.parse(await readFile(queuePath, 'utf8')).find((entry) => entry.id === pending.id)
  check('rollback resets the queue row to pending', reset.stage === 'pending' && reset.ledgerEntryId === undefined && reset.approvedAt === undefined && reset.finalAt === undefined, JSON.stringify(reset).slice(0, 240))
  check('rollback removed the created file', await readFile(skillPath, 'utf8').then(() => false).catch(() => true))
  const again = await service.approveCandidate('qa-evolve-probe', agent, pending.id)
  check('the reset row can be approved again', again.ok === true && (await readFile(skillPath, 'utf8')).includes('one'), JSON.stringify(again).slice(0, 200))
}

// -------------------------------------------- auto lifecycle keeps demotion --
{
  const root = await makeRoot('skill-v2-demote-')
  const { host } = await runPlugin(root, 'stable\n')
  const service = host.ctx.get('skillEvolve')
  const demoted = await service.updateSkillRank({ name: 'qa-evolve-probe', action: 'demote' })
  check('a skill can be manually demoted', demoted.ok === true && demoted.skill.demoted === true, JSON.stringify(demoted).slice(0, 160))
  let latest
  for (let index = 0; index < 3; index += 1) {
    latest = await service.recordSkillFeedback({ name: 'qa-evolve-probe', verdict: 'harmful', note: `report ${index}` })
  }
  check('deprecated maturity does not forge the manual demoted flag', latest.ok === true && latest.skill.maturity === 'deprecated' && latest.skill.demoted === true, JSON.stringify(latest.skill).slice(0, 240))
  const undemoted = await service.updateSkillRank({ name: 'qa-evolve-probe', action: 'undemote' })
  check('undemote removes the manual flag cleanly', undemoted.ok === true && undemoted.skill.demoted !== true, JSON.stringify(undemoted.skill).slice(0, 200))
}

// ------------------------------------------------ legacy finalize re-probes --
{
  const root = await makeRoot('skill-v2-legacy-final-')
  const { host, agent, skillPath } = await runPlugin(root, 'stable\n')
  const parsed = await readSkillFile(skillPath)
  const queuePath = statePath(root, 'candidates.json')
  const queue = JSON.parse(await readFile(queuePath, 'utf8'))
  const legacy = {
    id: 'legacy-1',
    name: 'qa-evolve-probe',
    kind: 'update',
    operation: 'patch',
    description: 'A disposable probe skill.',
    body: 'legacy\n',
    oldText: 'stable',
    newText: 'legacy',
    evidence: [{ class: 'user', quote: 'Use the guarded path for this step.' }],
    sessionId: 'session-v2',
    createdAt: new Date().toISOString(),
    stage: 'pending',
    awaitingFinal: true,
    base: { digest: digest(parsed.body), body: parsed.body },
  }
  await writeFile(queuePath, JSON.stringify([...queue, legacy]), 'utf8')
  const raw = await readFile(skillPath, 'utf8')
  await writeFile(skillPath, raw.replace(parsed.body, 'hand edited\n'), 'utf8')
  const submit = host.tools.get('skill_candidate_submit')
  const refused = await submit.execute({ name: 'qa-evolve-probe', final: true, description: 'A disposable probe skill.', body: 'legacy\n' }, { agent })
  check('a legacy awaitingFinal row is re-probed before writing', refused.ok === false && refused.code === 'stale', JSON.stringify(refused).slice(0, 240))
  check('the stale legacy finalize does not overwrite the hand edit', (await readFile(skillPath, 'utf8')).includes('hand edited'))

  // The same legacy row with a current base is finalized normally.
  const root2 = await makeRoot('skill-v2-legacy-final-ok-')
  const second = await runPlugin(root2, 'stable\n')
  const parsed2 = await readSkillFile(second.skillPath)
  const queue2Path = statePath(root2, 'candidates.json')
  const queue2 = JSON.parse(await readFile(queue2Path, 'utf8'))
  const valid = { ...legacy, id: 'legacy-ok', base: { digest: digest(parsed2.body), body: parsed2.body } }
  await writeFile(queue2Path, JSON.stringify([...queue2, valid]), 'utf8')
  const written = await second.host.tools.get('skill_candidate_submit').execute({ name: 'qa-evolve-probe', final: true, description: 'A disposable probe skill.', body: 'legacy\n' }, { agent: second.agent })
  check('a current legacy row finalizes successfully', written.ok === true && written.final === true, JSON.stringify(written).slice(0, 200))
  check('the finalized legacy row writes its body', (await readFile(second.skillPath, 'utf8')).includes('legacy'))
}

// -------------------------- archive/restore with a recursive empty live tree --
{
  const root = await makeRoot('skill-v2-archive-restore-')
  const { host, agent, skillPath } = await runPlugin(root, 'alpha\n')
  const service = host.ctx.get('skillEvolve')
  const skillDir = join(root, 'skills', 'qa-evolve-probe')
  await mkdir(join(skillDir, 'references', 'deep', 'empty'), { recursive: true })
  const archived = await service.archiveSkill('qa-evolve-probe', 'test')
  check('the service archives an owned skill', archived.ok === true && typeof archived.ledgerEntryId === 'string', JSON.stringify(archived))
  const restored = await service.restoreSkill('qa-evolve-probe')
  check('the service restores it', restored.ok === true && typeof restored.ledgerEntryId === 'string', JSON.stringify(restored))
  check('restore brought the nested tree back', await readdir(join(skillDir, 'references', 'deep', 'empty')).then(() => true).catch(() => false))
  const undone = await service.rollbackLedgerEntry(restored.ledgerEntryId)
  check('undoing the restore succeeds', undone.ok === true, JSON.stringify(undone).slice(0, 200))
  check('the emptied live tree is pruned recursively', await readdir(skillDir).then(() => false).catch(() => true))
  const again = await service.restoreSkill('qa-evolve-probe')
  check('the same skill can be restored again without conflict', again.ok === true, JSON.stringify(again).slice(0, 200))
  check('the restored file exists again', (await readFile(skillPath, 'utf8')).includes('alpha'))
}

// ------------------------------- archive then recreate must clear archived --
{
  const root = await makeRoot('skill-v2-archive-recreate-')
  const { host, agent, skillPath } = await runPlugin(root, 'alpha\n')
  const service = host.ctx.get('skillEvolve')
  const archived = await service.archiveSkill('qa-evolve-probe', 'test')
  check('the first skill is archived before recreation', archived.ok === true)
  const hidden = await service.listSkillsMeta()
  check('an archived skill is hidden from the live catalog', hidden.some((row) => row.name === 'qa-evolve-probe') === false, JSON.stringify(hidden.map((row) => row.name)))
  const submit = host.tools.get('skill_candidate_submit')
  const created = await submit.execute({
    name: 'qa-evolve-probe', description: 'A disposable probe skill.', body: 'reborn\n',
    evidence: [{ class: 'user', quote: 'Use the guarded path for this step.' }]
  }, { agent })
  check('a same-name create can be queued after archiving', created.ok === true && created.kind === 'create', JSON.stringify(created).slice(0, 200))
  const approved = await service.approveCandidate('qa-evolve-probe', agent)
  check('the recreated skill is approved', approved.ok === true, JSON.stringify(approved).slice(0, 200))
  check('the recreated file exists', (await readFile(skillPath, 'utf8')).includes('reborn'))
  const visible = await service.listSkillsMeta()
  check('the recreated skill is visible again', visible.some((row) => row.name === 'qa-evolve-probe') === true, JSON.stringify(visible.map((row) => row.name)))
  const registry = await service.listSkillsMeta()
  const row = registry.find((entry) => entry.name === 'qa-evolve-probe')
  check('the archived flags are cleared on the live row', row?.archived !== true, JSON.stringify(row).slice(0, 200))
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  FAIL ${failure}`)
  process.exit(1)
}
