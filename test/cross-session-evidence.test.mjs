#!/usr/bin/env node
/**
 * Cross-session evidence: keyword extraction, the source-session exclusion, the
 * scan/read budgets and the five verdicts. Flat transcript fixtures keep this
 * read-only path deterministic; no real host sessions are touched.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MAX_SESSIONS_SCAN,
  evaluateCrossSessionEvidence,
  extractEvidenceKeywords,
} from '../packages/core/lib/cross-session-evidence.js'

let passed = 0
let failed = 0
const failures = []
function check(label, ok, detail) {
  if (ok === true) { passed += 1; return }
  failed += 1
  failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

const NOW = new Date('2026-12-12T00:00:00Z')
const PROPOSAL = {
  name: 'pdf-tools',
  description: 'Extract tables from PDF files.',
  whenToUse: 'Use when a PDF table must be read.',
  paths: ['docs/**/*.pdf'],
}

function lines(events) {
  return events.map((event) => JSON.stringify(event)).join('\n') + '\n'
}

function hit(text, kind = 'completed') {
  return [
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } },
    { type: 'turn/end', data: { reason: { kind } } },
  ]
}

async function makeSessions() {
  const dir = await mkdtemp(join(tmpdir(), 'skill-v2-xsession-'))
  const write = async (id, events) => writeFile(join(dir, `${id}.jsonl`), lines(events), 'utf8')
  return { dir, write }
}

// ---------------------------------------------------------------- keywords --
{
  const keywords = extractEvidenceKeywords(PROPOSAL)
  check('the kebab name contributes its words', keywords.includes('pdf') && keywords.includes('tools'), JSON.stringify(keywords))
  check('the description contributes English words', keywords.includes('extract') && keywords.includes('tables'), JSON.stringify(keywords))
  check('CJK text contributes 2-grams', extractEvidenceKeywords({ description: '表格提取' }).includes('表格') && extractEvidenceKeywords({ description: '表格提取' }).includes('格提'))
  check('stopwords are excluded', extractEvidenceKeywords({ description: 'the and for use when' }).length === 0, JSON.stringify(extractEvidenceKeywords({ description: 'the and for use when' })))
  check('nothing to match reports unavailable', (await evaluateCrossSessionEvidence({ ...PROPOSAL, description: 'the a of', name: 'a', sourceSession: 's', sessionsDir: '/nonexistent' })).verdict === 'unavailable')
}

// ------------------------------------------------------- source + verdicts --
{
  const ctx = await makeSessions()
  await ctx.write('session-src', hit('Use the pdf-tools table extraction guard here.'))
  await ctx.write('session-a', hit('The pdf-tools guard avoids broken table extraction.'))
  await ctx.write('session-b', hit('pdf-tools worked for the table extraction again.'))
  const strong = await evaluateCrossSessionEvidence({ ...PROPOSAL, sourceSession: 'session-src', sessionsDir: ctx.dir, now: NOW })
  check('the proposing session is excluded', strong.snippets.every((row) => row.sessionId !== 'session-src'), JSON.stringify(strong.snippets))
  check('two independent supporters make the verdict strong', strong.verdict === 'strong' && strong.supportingSessions === 2, JSON.stringify(strong))
  check('a strong verdict suggests the active stage', strong.suggestedInitialStage === 'active')
  check('the scan count excludes the source session', strong.sessionsScanned === 2, String(strong.sessionsScanned))
  check('checkedAt uses the injected clock', strong.checkedAt === NOW.toISOString())
  check('one snippet per supporting session', strong.snippets.length === 2 && new Set(strong.snippets.map((row) => row.sessionId)).size === 2, JSON.stringify(strong.snippets))
  check('the snippet carries an outcome', strong.snippets.every((row) => ['success', 'failure', 'neutral'].includes(row.outcome)), JSON.stringify(strong.snippets))
  await rm(ctx.dir, { recursive: true, force: true })
}

{
  const ctx = await makeSessions()
  await ctx.write('session-one', hit('pdf-tools table extraction succeeded.'))
  const moderate = await evaluateCrossSessionEvidence({ ...PROPOSAL, sourceSession: 'session-src', sessionsDir: ctx.dir, now: NOW })
  check('one supporter is moderate', moderate.verdict === 'moderate' && moderate.suggestedInitialStage === 'unverified', JSON.stringify(moderate))
  await rm(ctx.dir, { recursive: true, force: true })
}

{
  const ctx = await makeSessions()
  await ctx.write('session-ok', hit('pdf-tools table extraction succeeded.'))
  await ctx.write('session-fail', hit('pdf-tools table extraction broke the file.', 'error'))
  const contradicted = await evaluateCrossSessionEvidence({ ...PROPOSAL, sourceSession: 'session-src', sessionsDir: ctx.dir, now: NOW })
  check('a contradiction at parity wins the verdict', contradicted.verdict === 'contradicted' && contradicted.contradictingSessions === 1, JSON.stringify(contradicted))
  check('a contradiction never suggests active', contradicted.suggestedInitialStage === 'unverified')
  await rm(ctx.dir, { recursive: true, force: true })
}

{
  const ctx = await makeSessions()
  await ctx.write('session-neutral', [
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'pdf-tools table extraction mention only.' }] } },
  ])
  const single = await evaluateCrossSessionEvidence({ ...PROPOSAL, sourceSession: 'session-src', sessionsDir: ctx.dir, now: NOW })
  check('a scanned session with no outcome is single-session', single.verdict === 'single-session' && single.sessionsScanned === 1, JSON.stringify(single))
  await rm(ctx.dir, { recursive: true, force: true })
}

{
  const missing = await evaluateCrossSessionEvidence({ ...PROPOSAL, sourceSession: 'session-src', sessionsDir: join(tmpdir(), 'skill-v2-does-not-exist-xyz'), now: NOW })
  check('an unreadable sessions directory degrades to unavailable', missing.verdict === 'unavailable' && missing.sessionsScanned === 0, JSON.stringify(missing))
}

// ------------------------------------------------------------- scan budget --
{
  // Small sessions so the 50KB read budget cannot bind: only the 30-session cap
  // can explain a lower count here.
  const ctx = await makeSessions()
  for (let index = 0; index < 35; index += 1) {
    await ctx.write(`session-${String(index).padStart(2, '0')}`, hit(`pdf-tools table extraction ${index}`))
  }
  const capped = await evaluateCrossSessionEvidence({ ...PROPOSAL, sourceSession: 'session-src', sessionsDir: ctx.dir, now: NOW })
  check('never scans more than 30 sessions', capped.sessionsScanned === MAX_SESSIONS_SCAN, String(capped.sessionsScanned))
  check('snippets stay bounded at 20', capped.snippets.length <= 20, String(capped.snippets.length))
  await rm(ctx.dir, { recursive: true, force: true })
}

{
  const ctx = await makeSessions()
  const events = [
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: `pdf-tools table extraction ${'x'.repeat(9000)}` }] } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ]
  for (let index = 0; index < 35; index += 1) await ctx.write(`session-${String(index).padStart(2, '0')}`, events)
  const capped = await evaluateCrossSessionEvidence({ ...PROPOSAL, sourceSession: 'session-src', sessionsDir: ctx.dir, now: NOW })
  check('the read budget stops before 50KB', capped.sessionsScanned <= 7, String(capped.sessionsScanned))
  await rm(ctx.dir, { recursive: true, force: true })
}

// ----------------------------------------- nested zstd: no 8KB head truncation --
{
  const { randomBytes } = await import('node:crypto')
  const zlib = await import('node:zlib')
  if (typeof zlib.zstdCompressSync === 'function') {
    const root = await mkdtemp(join(tmpdir(), 'skill-v2-zstd-'))
    const sessionDir = join(root, 'session-deep')
    await mkdir(sessionDir, { recursive: true })
    // Hex, not base64: base64 can contain "pdf" by chance and would win the
    // first-hit race before the deep target frame. Hex cannot match a keyword.
    const noisy = randomBytes(24_000).toString('hex')
    const head = [
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: noisy }] } },
      { type: 'tool/call', data: { name: 'bash', arguments: 'noise' } },
    ].map((event) => JSON.stringify(event)).join('\n') + '\n'
    const tail = [
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '把安装的默认表格提取流程记下来' }] } },
      { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ].map((event) => JSON.stringify(event)).join('\n') + '\n'
    const frameA = zlib.zstdCompressSync(Buffer.from(head, 'utf8'))
    const frameB = zlib.zstdCompressSync(Buffer.from(tail, 'utf8'))
    const archive = Buffer.concat([frameA, frameB])
    await writeFile(join(sessionDir, 'session.v4.jsonl.zstd'), archive)
    const secondMagic = archive.indexOf(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), 4)
    check('the fixture puts the target frame beyond the old 8KB head', secondMagic > 16 * 1024 && archive.length > secondMagic, `${secondMagic}/${archive.length}`)
    const nested = await evaluateCrossSessionEvidence({
      name: 'pdf-tools', description: '表格提取', sourceSession: 'session-other', sessionsDir: root, now: NOW,
    })
    check('a nested multi-frame zstd transcript is scanned', nested.sessionsScanned === 1, JSON.stringify(nested))
    check('a CJK hit past 16KB compressed is found', nested.snippets.some((row) => row.excerpt.includes('表格提取')), JSON.stringify(nested.snippets))
    check('the deep hit counts as a supporter', nested.verdict === 'moderate' && nested.supportingSessions === 1, nested.verdict)
    check('the deep outcome is success', nested.snippets[0]?.outcome === 'success', JSON.stringify(nested.snippets))
    await rm(root, { recursive: true, force: true })
  } else {
    check('the runtime supports zstd fixtures or the suite is skipped', true)
  }
}

{
  // A corrupt frame must be skipped deterministically, never thrown out of the
  // submit path.
  const root = await mkdtemp(join(tmpdir(), 'skill-v2-zstd-bad-'))
  const sessionDir = join(root, 'session-bad')
  await mkdir(sessionDir, { recursive: true })
  await writeFile(join(sessionDir, 'session.v4.jsonl.zstd'), Buffer.concat([
    Buffer.from([0x28, 0xb5, 0x2f, 0xfd]),
    Buffer.from('not a zstd frame at all', 'utf8'),
  ]))
  let outcome
  try {
    outcome = await evaluateCrossSessionEvidence({ name: 'pdf-tools', description: '表格提取', sourceSession: 'x', sessionsDir: root, now: NOW })
  } catch (error) {
    outcome = { error: String(error) }
  }
  check('a corrupt zstd frame degrades instead of throwing', outcome.error === undefined && ['single-session', 'unavailable'].includes(outcome.verdict), JSON.stringify(outcome))
  await rm(root, { recursive: true, force: true })
}

{
  const source = await readFile(new URL('../packages/core/lib/cross-session-evidence.js', import.meta.url), 'utf8')
  check('the zstd import is namespace-only for Node >= 20', /import\s+\{[^}]*\bzstd(?:DecompressSync|CompressSync|createZstdDecompress)?\b[^}]*\}\s+from\s+['"]node:zlib['"]/u.test(source) === false && source.includes("import * as zlib from 'node:zlib'"), 'static zstd named import found')
  check('the zstd runtime probe exists', source.includes('createZstdDecompress === \'function\'') || source.includes('typeof zlib.createZstdDecompress === \'function\''))
  check('the scanner decodes UTF-8 across chunk boundaries', source.includes("StringDecoder('utf8')") && source.includes('MAX_LINE_CHARS'))
}

// ------------------------------------------------------------- robustness --
{
  const ctx = await makeSessions()
  await writeFile(join(ctx.dir, 'bad.jsonl'), 'not json\n{}\n', 'utf8')
  await ctx.write('session-good', hit('pdf-tools table extraction good.'))
  const robust = await evaluateCrossSessionEvidence({ ...PROPOSAL, sourceSession: 'session-src', sessionsDir: ctx.dir, now: NOW })
  check('a torn transcript does not fail the scan', robust.verdict === 'moderate', JSON.stringify(robust))
  await rm(ctx.dir, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  FAIL ${failure}`)
  process.exit(1)
}
