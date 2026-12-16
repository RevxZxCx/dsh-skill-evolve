/**
 * Anti-drift tests for living documentation links, symbol citations, mutation
 * router metadata, and package release readiness (`docs/49` OPT-03 / OPT-04).
 *
 * Zero third-party dependencies — uses only Node built-ins so it stays fast
 * and portable across environments.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MUTATION_ROUTES } from '../scripts/gate-mutate.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0
let failed = 0
const failures = []

function check(label, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failed += 1
  failures.push({ label, detail })
}

const read = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : '')

/** Remove fenced code blocks so illustrative snippets are not parsed as links. */
function stripFences(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const out = []
  let fence = null
  for (const line of lines) {
    const m = line.match(/^\s*(`{3,}|~{3,})/)
    if (m) {
      if (fence === null) {
        fence = m[1][0]
      } else if (m[1][0] === fence) {
        fence = null
      }
      continue
    }
    if (fence === null) out.push(line)
  }
  return out.join('\n')
}

/** Extract all relative markdown link targets from a document. */
function extractRelativeLinks(markdown) {
  const clean = stripFences(markdown)
  const links = []
  const re = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  let m
  while ((m = re.exec(clean)) !== null) {
    const raw = m[1].trim()
    if (
      raw === '' ||
      raw.startsWith('#') ||
      /^(?:https?|mailto|file|conversation):/i.test(raw)
    ) {
      continue
    }
    links.push(raw)
  }
  return links
}

/** Resolve a relative link against its owning markdown file and verify existence. */
function verifyDocLinks(relDoc) {
  const fullDoc = join(root, relDoc)
  check(`${relDoc} exists`, existsSync(fullDoc), relDoc)
  if (!existsSync(fullDoc)) return
  const baseDir = dirname(fullDoc)
  const links = extractRelativeLinks(readFileSync(fullDoc, 'utf8'))
  check(`${relDoc} has relative links to check`, links.length > 0, relDoc)
  const missing = []
  for (const raw of links) {
    const [pathPart] = raw.split('#')
    if (!pathPart) continue
    let decoded = pathPart
    try {
      decoded = decodeURIComponent(pathPart)
    } catch {
      // Keep raw if malformed percent-encoding; existsSync will fail cleanly.
    }
    const target = resolve(baseDir, decoded)
    if (!existsSync(target)) {
      missing.push(`${raw} -> ${target}`)
    }
  }
  check(
    `${relDoc}: every relative markdown link exists on disk (${links.length} checked)`,
    missing.length === 0,
    missing.join('; '),
  )
}

// --- 1. Relative markdown links across living docs --------------------------

const LINK_CHECKED_DOCS = [
  'AGENTS.md',
  'README.md',
  'docs/00-文档索引.md',
  'docs/27-开发与集成手册.md',
  'docs/28-性能审查手册.md',
  'docs/48-项目全面检查报告.md',
  'docs/49-全面优化方案.md',
]

for (const doc of LINK_CHECKED_DOCS) {
  verifyDocLinks(doc)
}

// --- 2. docs/27 §4 symbol citations & zero brittle :line citations ----------

{
  const manual = read('docs/27-开发与集成手册.md').replace(/\r\n/g, '\n')
  const sec4Start = manual.search(/^## 4 · /m)
  const sec4End = sec4Start === -1 ? -1 : manual.indexOf('\n## ', sec4Start + 1)
  const sec4 = sec4Start === -1 ? '' : sec4End === -1 ? manual.slice(sec4Start) : manual.slice(sec4Start, sec4End)
  check('docs/27 §4 section found', sec4.length > 0, 'docs/27-开发与集成手册.md')

  // Parse markdown table rows in §4 and inspect column 3 ("出处").
  const rows = sec4
    .split('\n')
    .filter((line) => /^\|\s*\d+\s*\|/.test(line))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()))

  check('docs/27 §4 has constraint rows', rows.length >= 15, `found ${rows.length}`)

  const lineNumberRefs = []
  for (const cols of rows) {
    const sourceCol = cols[2] ?? ''
    const bad = sourceCol.match(/[A-Za-z0-9_.-]+\.(?:js|mjs|md):\d+/g)
    if (bad) lineNumberRefs.push(`#${cols[0]}: ${bad.join(', ')}`)
  }
  check(
    'docs/27 §4 "出处" column uses symbol names instead of brittle file:line numbers',
    lineNumberRefs.length === 0,
    lineNumberRefs.join('; '),
  )

  // Dynamically parse every `packages/.../*.js` + its following backticked symbol
  // citations from §4's "出处" column so future doc edits cannot silently drift.
  const parsedCitations = []
  for (const cols of rows) {
    const sourceCol = cols[2] ?? ''
    const chunks = sourceCol.split(/[；;]/).map((s) => s.trim()).filter(Boolean)
    for (const chunk of chunks) {
      // A chunk may list multiple `packages/.../*.js` clauses separated by "、".
      const fileRe = /`(packages\/[A-Za-z0-9_./-]+\.js)`/g
      const fileMatches = [...chunk.matchAll(fileRe)]
      for (let i = 0; i < fileMatches.length; i++) {
        const relFile = fileMatches[i][1]
        const start = fileMatches[i].index + fileMatches[i][0].length
        const end = i + 1 < fileMatches.length ? fileMatches[i + 1].index : chunk.length
        const slice = chunk.slice(start, end)
        const syms = [...slice.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)`/g)].map((m) => m[1])
        parsedCitations.push({ row: cols[0], relFile, syms })
      }
    }
  }
  check('docs/27 §4 dynamically parsed package symbol citations (>= 8 files)', parsedCitations.length >= 8, `parsed=${parsedCitations.length}`)
  const totalSymbols = parsedCitations.reduce((sum, item) => sum + item.syms.length, 0)
  check('docs/27 §4 dynamically parsed >= 18 symbol names', totalSymbols >= 18, `symbols=${totalSymbols}`)

  for (const { row, relFile, syms } of parsedCitations) {
    const abs = join(root, relFile)
    const exists = existsSync(abs)
    check(`docs/27 §4 #${row} cited source exists: ${relFile}`, exists, relFile)
    if (!exists || syms.length === 0) continue
    const content = readFileSync(abs, 'utf8')
    const missingSyms = syms.filter((sym) => !new RegExp(`\\b${sym}\\b`).test(content))
    check(
      `docs/27 §4 #${row} symbols exist in ${relFile} (${syms.join(', ')})`,
      missingSyms.length === 0,
      missingSyms.join(', '),
    )
  }

  // Also ensure docs/27 Step 5 & §3 do not carry stale mutations.test.mjs:line citations.
  const staleMutLine = manual.match(/test\/mutations\.test\.mjs:\d+/g) ?? []
  check(
    'docs/27 has no brittle test/mutations.test.mjs:line citations',
    staleMutLine.length === 0,
    staleMutLine.join(', '),
  )
}

// --- 3. docs/28 SSE frame citation has no brittle line numbers --------------

{
  const perf = read('docs/28-性能审查手册.md')
  const staleApiLine = perf.match(/test\/api\.test\.mjs:\d+/g) ?? []
  check(
    'docs/28 has no brittle test/api.test.mjs:line citations',
    staleApiLine.length === 0,
    staleApiLine.join(', '),
  )
  check('docs/28 still names test/api.test.mjs for sse-frame-bytes', perf.includes('test/api.test.mjs'), 'docs/28')
}

// --- 4. scripts/gate-mutate.mjs count & CLI consistency ---------------------

{
  const gateMutateSrc = read('scripts/gate-mutate.mjs')

  // No hardcoded numeric suite count anywhere in the router source (comments or code):
  // counts must come from MUTATION_ROUTES.length.
  const hardcodedSuites = gateMutateSrc.match(/\b\d+\s+(?:mutation\s+)?suites\b/gi) ?? []
  check(
    'scripts/gate-mutate.mjs has no hardcoded numeric suite count',
    hardcodedSuites.length === 0,
    hardcodedSuites.join(', '),
  )

  // Parse CLI substring-filter examples from the Usage block and `e.g.` hints, then
  // prove every example token still selects at least one registered route.
  const usageBlock = gateMutateSrc.match(/\/\*\*[\s\S]*?\*\//)?.[0] ?? ''
  const exampleFilters = []
  for (const line of usageBlock.split(/\r?\n/)) {
    const m = line.match(/gate-mutate\.mjs\s+(.+)$/)
    if (!m) continue
    const tokens = m[1]
      .replace(/#.*$/, '')
      .trim()
      .split(/\s+/)
      .filter((token) => token.length > 0 && !token.startsWith('--'))
    if (tokens.length > 0) exampleFilters.push({ where: 'Usage', tokens })
  }
  for (const m of gateMutateSrc.matchAll(/e\.g\.\s*`([^`]+)`/g)) {
    const tokens = m[1]
      .trim()
      .split(/\s+/)
      .filter((token) => token.length > 0 && !token.startsWith('--'))
    if (tokens.length > 0) exampleFilters.push({ where: 'e.g.', tokens })
  }
  const usageExamples = exampleFilters.filter((e) => e.where === 'Usage')
  const egExamples = exampleFilters.filter((e) => e.where === 'e.g.')
  check('gate-mutate Usage block has a substring-filter example', usageExamples.length > 0, `found ${usageExamples.length}`)
  check('gate-mutate has an e.g. substring-filter example', egExamples.length > 0, `found ${egExamples.length}`)

  const exampleTokens = [...new Set(exampleFilters.flatMap((e) => e.tokens))]
  for (const token of exampleTokens) {
    const matched = MUTATION_ROUTES.filter((route) => route.script.includes(token)).map((route) => route.script)
    check(
      `gate-mutate example filter "${token}" matches >= 1 registered route`,
      matched.length > 0,
      `no route script includes "${token}"`,
    )
  }

  for (const route of MUTATION_ROUTES) {
    check(`mutation route script exists: ${route.script}`, existsSync(join(root, route.script)), route.script)
  }

  const listRes = spawnSync(process.execPath, [join(root, 'scripts', 'gate-mutate.mjs'), '--list'], {
    cwd: root,
    encoding: 'utf8',
  })
  check('scripts/gate-mutate.mjs --list exits 0', listRes.status === 0, `status=${listRes.status}`)
  const out = listRes.stdout ?? ''
  check(
    `gate-mutate --list prints exact count (${MUTATION_ROUTES.length})`,
    out.includes(`Registered mutation suites (${MUTATION_ROUTES.length}):`),
    out.split('\n')[0] ?? '',
  )
  const missingListed = MUTATION_ROUTES.filter((r) => !out.includes(r.script)).map((r) => r.script)
  check('gate-mutate --list prints every registered route', missingListed.length === 0, missingListed.join(', '))

  // Cross-check MUTATION_ROUTES.length against independent external sources so
  // adding/removing a harness cannot leave docs or disk counts stale.
  const manualDoc = read('docs/27-开发与集成手册.md')
  const manualCountMatch = manualDoc.match(/查看全部\s*(\d+)\s*套变异脚本/)
  check(
    'docs/27 states the mutation suite count in "查看全部 N 套变异脚本"',
    manualCountMatch !== null,
    'pattern not found',
  )
  if (manualCountMatch) {
    check(
      `docs/27 "查看全部 ${manualCountMatch[1]} 套变异脚本" matches MUTATION_ROUTES.length (${MUTATION_ROUTES.length})`,
      Number(manualCountMatch[1]) === MUTATION_ROUTES.length,
      `docs=${manualCountMatch[1]} routes=${MUTATION_ROUTES.length}`,
    )
  }

  const readmeDoc = read('README.md')
  const readmeCountMatch = readmeDoc.match(/list of\s+(\d+)\s+mutation harnesses/i)
  check(
    'README.md states the mutation harness count in "list of N mutation harnesses"',
    readmeCountMatch !== null,
    'pattern not found',
  )
  if (readmeCountMatch) {
    check(
      `README.md "list of ${readmeCountMatch[1]} mutation harnesses" matches MUTATION_ROUTES.length (${MUTATION_ROUTES.length})`,
      Number(readmeCountMatch[1]) === MUTATION_ROUTES.length,
      `readme=${readmeCountMatch[1]} routes=${MUTATION_ROUTES.length}`,
    )
  }

  const mutationFiles = ['scripts', 'test']
    .flatMap((dir) => {
      const abs = join(root, dir)
      if (!existsSync(abs)) return []
      return readdirSync(abs)
        .filter((name) => /^mutate-.*\.mjs$/.test(name))
        .map((name) => `${dir}/${name}`)
    })
    .sort()
  check(
    `disk mutation scripts (${mutationFiles.length}) match MUTATION_ROUTES.length (${MUTATION_ROUTES.length})`,
    mutationFiles.length === MUTATION_ROUTES.length,
    `disk=[${mutationFiles.join(', ')}]`,
  )
  const registered = [...new Set(MUTATION_ROUTES.map((r) => r.script))].sort()
  const unregistered = mutationFiles.filter((f) => !registered.includes(f))
  const missingOnDisk = registered.filter((f) => !mutationFiles.includes(f))
  check(
    'disk mutation scripts and MUTATION_ROUTES.script set are identical',
    unregistered.length === 0 && missingOnDisk.length === 0,
    `unregistered=[${unregistered.join(', ')}] missingOnDisk=[${missingOnDisk.join(', ')}]`,
  )
}

// --- 5. Publish readiness: MIT LICENSE files & prepack hooks ----------------

{
  const licensePaths = [
    'LICENSE',
    'packages/core/LICENSE',
    'packages/skill-evolve/LICENSE',
    'packages/ui-evolve/LICENSE',
    'packages/mcp-evolve/LICENSE',
  ]
  for (const rel of licensePaths) {
    const text = read(rel)
    check(`${rel} exists with MIT License text`, text.includes('MIT License'), rel)
  }

  const publishablePackages = [
    'packages/core/package.json',
    'packages/skill-evolve/package.json',
    'packages/ui-evolve/package.json',
  ]
  for (const rel of publishablePackages) {
    const pkg = JSON.parse(read(rel) || '{}')
    const prepack = pkg.scripts?.prepack ?? ''
    check(
      `${rel} defines prepack gate`,
      typeof prepack === 'string' && prepack.includes('gate-fast.mjs'),
      `prepack=${JSON.stringify(prepack)}`,
    )
  }
}

if (failed > 0) {
  for (const f of failures) console.log(`FAIL ${f.label} -- ${f.detail ?? ''}`)
}
console.log(`${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
