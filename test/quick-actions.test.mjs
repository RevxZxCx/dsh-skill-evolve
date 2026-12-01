/**
 * The user's own shortcut list.
 *
 * A shortcut is three facts and a position: which list it belongs to (everyone's
 * or this project's), what clicking it does, and what it is called. Everything
 * this suite asserts is about the boundary between "what the file says" and
 * "what the card may draw", because that boundary is where a list of personal
 * data goes wrong:
 *
 * - the file is hand-editable, so every entry is re-checked on read and one bad
 *   entry costs only itself;
 * - `order` is a position inside a segment, because the card draws globals and
 *   then the project, and a single file-wide number let a project entry sort
 *   itself above the global it had been drawn after;
 * - a project is named by `basename + hash`, never by its absolute path, so the
 *   file that travels between machines carries no directory names.
 */

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  KIND_ICONS,
  KINDS,
  MAX_FILE_BYTES,
  MAX_ITEMS,
  MAX_ITEMS_SCOPE,
  MAX_NAME,
  MAX_VALUE,
  QUICK_ICONS,
  SAFE_ID,
  SAFE_PROJECT_KEY,
  VERSION,
  createQuickActions,
  projectKeyFor,
} from '../packages/ui-evolve/lib/quick-actions.js'

let passed = 0
let failed = 0
const failures = []

function check(label, condition, detail) {
  if (condition) {
    passed += 1
    return
  }
  failed += 1
  failures.push(detail === undefined ? label : `${label} — ${detail}`)
}

const roots = []

/**
 * A store on a directory of its own.
 *
 * @returns {{ store: ReturnType<typeof createQuickActions>, root: string }} the store and its directory.
 */
function sandbox() {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'qa-'))
  roots.push(root)
  return { store: createQuickActions({ root }), root }
}

const CWD = 'F:/work/app'
const KEY = projectKeyFor(CWD)

/**
 * One project entry.
 *
 * @param {number} number - its name.
 * @param {object} [extra] - overrides.
 * @returns {object} the input.
 */
function prompt(number, extra = {}) {
  return { scope: 'project', projectKey: KEY, kind: 'prompt', name: `p${number}`, value: `v${number}`, ...extra }
}

// `add` answers `{ ok, item }` while `list` answers an array of entries, so the
// helper accepts either shape: a suite that took only one of them would read the
// wrong field and report "undefined" as a name.
const names = (result) => (Array.isArray(result) ? result : result.items).map((item) => item.name).join(',')

// ---- what the module promises ----

check('the file format is version one', VERSION === 1, String(VERSION))
check('a view holds twenty entries', MAX_ITEMS === 20, String(MAX_ITEMS))
check('a name is twelve characters', MAX_NAME === 12, String(MAX_NAME))
check('a value is two thousand', MAX_VALUE === 2000, String(MAX_VALUE))
check('the kinds are the three the card draws', KINDS.join(',') === 'command,web,prompt', KINDS.join(','))
check('there are ninety-four icons', QUICK_ICONS.length === 94, String(QUICK_ICONS.length))
check('the icon list has no duplicates', new Set(QUICK_ICONS).size === QUICK_ICONS.length, String(QUICK_ICONS.length))
check(
  'every recommended icon is a real icon',
  KINDS.every((kind) => KIND_ICONS[kind].every((icon) => QUICK_ICONS.includes(icon))),
  KINDS.map((kind) => `${kind}:${KIND_ICONS[kind].length}`).join(' '),
)
check('an id is prefixed so it cannot be confused with a path', SAFE_ID.test('qa_abcdefgh') === true)
check('and a bare word is not one', SAFE_ID.test('abcdefgh') === false)

// ---- naming a project ----

{
  const a = projectKeyFor('F:\\work\\app')
  const b = projectKeyFor('F:/work/app')
  const c = projectKeyFor('f:/work/app')
  check('the same directory names the same project however it is spelled', a === b && b === c, `${a} ${b} ${c}`)
  check('a project key is not a path', a.includes('/') === false && a.includes('\\') === false, a)
  check('the key keeps the directory\'s name', a.startsWith('app-') === true, a)
  check('the key carries eight hex digits of hash', /-([0-9a-f]{8})$/u.test(a) === true, a)
  check('a key is its own key', projectKeyFor(a) === a, projectKeyFor(a))
  check('two directories with one name differ', projectKeyFor('F:/one/app') !== projectKeyFor('F:/two/app'))
  check('a missing cwd names no project', projectKeyFor('') === '' && projectKeyFor(undefined) === '')
  check('a key matches what the store accepts', SAFE_PROJECT_KEY.test(a) === true, a)
}

// ---- an empty store ----

{
  const { store } = sandbox()
  const empty = await store.read()
  check('nothing on disk is an empty list', empty.items.length === 0, String(empty.items.length))
  check('and it says which version it would write', empty.version === VERSION, String(empty.version))
  check('an empty global view is empty', names(await store.forScope('global')) === '')
  check('an empty project view is empty', names(await store.forScope('project', CWD)) === '')
  check('counting an empty store answers zero', JSON.stringify(await store.counts(CWD)) === '{"global":0,"project":0,"projectKey":"' + KEY + '"}', JSON.stringify(await store.counts(CWD)))
}

// ---- adding ----

{
  const { store } = sandbox()
  const added = await store.add({ scope: 'global', kind: 'command', name: '部署', value: '/deploy' })
  check('a global command is accepted', added.ok === true, JSON.stringify(added))
  check('it is given an id the card can carry', SAFE_ID.test(added.item.id) === true, added.item.id)
  check('it is given an icon of its kind when none was chosen', added.item.icon === KIND_ICONS.command[0], added.item.icon)
  check('it starts at position zero', added.item.order === 0, String(added.item.order))
  const again = await store.add({ scope: 'global', kind: 'command', name: '部署', value: '/deploy-again' })
  check('the same name in the same list is the same shortcut', again.duplicate === true && again.item.id === added.item.id, JSON.stringify(again))
  check('and its value is not overwritten by the repeat', again.item.value === '/deploy', again.item.value)
}

// ---- what is refused ----

{
  const { store } = sandbox()
  const refused = async (input) => {
    const result = await store.add(input)
    return result.ok === false && typeof result.reason === 'string' && result.reason.length > 0
  }
  check('a shortcut belongs to a layer', await refused({ kind: 'prompt', name: 'x', value: 'x' }))
  check('and the layer is one of the two', await refused({ scope: 'session', kind: 'prompt', name: 'x', value: 'x' }))
  check('the kind is one of the three', await refused(prompt(1, { kind: 'macro' })))
  check('a name is required', await refused(prompt(1, { name: '' })))
  check('a name is not twelve characters of anything', await refused(prompt(1, { name: 'x'.repeat(MAX_NAME + 1) })))
  check('a name keeps to one line', await refused(prompt(1, { name: 'two\nlines' })))
  check('a name of exactly the limit is allowed', (await store.add(prompt(1, { name: 'x'.repeat(MAX_NAME) }))).ok === true)
  check('a value is required', await refused(prompt(2, { value: '' })))
  check('a value stops at two thousand', await refused(prompt(2, { value: 'x'.repeat(MAX_VALUE + 1) })))
  // A command may now be a slash command or a shell line. The old rule accepted
  // only `/`, which made a model suggestion holding `npm test` unpromotable --
  // refused at promotion by a rule the person never chose. Both shapes are
  // submitted the same way, so both are commands; the one thing that stays
  // refused is a value that is not a single line, which `clean()` already drops.
  check('a command of one slash is allowed', (await store.add(prompt(3, { kind: 'command', value: '/' }))).ok === true)
  check('a shell line is a command too', (await store.add(prompt(6, { kind: 'command', name: 'shell', value: 'npm test' }))).ok === true)
  check('and it is stored with its arguments', (await store.read()).items.some((item) => item.name === 'shell' && item.value === 'npm test') === true)
  check('a command stays one line', await refused(prompt(7, { kind: 'command', name: 'multi', value: 'npm test\nnpm run build' })))
  // A Unicode line separator is a line too: JSON allows it, `trim()` keeps it in
  // the middle, and the cell would show one line while a click submits two.
  check('a Unicode line separator is a line too', await refused(prompt(8, { kind: 'command', name: 'sep', value: `npm test${String.fromCharCode(0x2028)}npm run build` })))
  check('a page is an address', await refused(prompt(4, { kind: 'web', value: 'example.com' })))
  check('a page is not a local file', await refused(prompt(4, { kind: 'web', value: 'file:///F:/secret.txt' })))
  check('a page is not a script', await refused(prompt(4, { kind: 'web', value: 'javascript:alert(1)' })))
  check('an https page is stored as written', (await store.add(prompt(4, { kind: 'web', value: 'https://example.com/x' }))).ok === true)
  check('a project entry carries its project', await refused({ scope: 'project', kind: 'prompt', name: 'x', value: 'x' }))
  check('a global entry carries no project', await refused({ scope: 'global', projectKey: KEY, kind: 'prompt', name: 'x', value: 'x' }))
  // `check` reads the promise, not the value, if the await is inside the
  // argument list: the failing assertion then reports "undefined" and passes.
  // The dictionary is closed on purpose — a made-up name is refused rather than
  // silently swapped, because a person who picked `git-branhc` would otherwise
  // save it and find a different icon next time the dialog opened.
  const unknown = await store.add(prompt(5, { name: 'unknown', icon: 'not-an-icon' }))
  check('an icon outside the dictionary is refused, not swapped', unknown.ok === false && unknown.reason.includes('not-an-icon'), JSON.stringify(unknown))
  check('and nothing was stored for it', (await store.read()).items.some((item) => item.name === 'unknown') === false)
}

// ---- one segment, two segments ----

const seed = async (store) => {
  await store.add({ scope: 'global', kind: 'command', name: 'g1', value: '/g1' })
  await store.add({ scope: 'global', kind: 'command', name: 'g2', value: '/g2' })
  await store.add(prompt(1))
  await store.add(prompt(2))
  await store.add(prompt(3))
}

{
  const { store } = sandbox()
  await seed(store)
  check('the card draws globals first, then the project', names(await store.forScope('project', CWD)) === 'g1,g2,p1,p2,p3', names(await store.forScope('project', CWD)))
  check('the global view is only globals', names(await store.forScope('global')) === 'g1,g2', names(await store.forScope('global')))
  check('another project sees the globals and nothing else', names(await store.forScope('project', 'F:/work/other')) === 'g1,g2', names(await store.forScope('project', 'F:/work/other')))
  check('the counts agree with the views', JSON.stringify(await store.counts(CWD)) === '{"global":2,"project":3,"projectKey":"' + KEY + '"}', JSON.stringify(await store.counts(CWD)))
}

// ---- moving ----

{
  const { store } = sandbox()
  await seed(store)
  const doc = await store.read()
  const byName = (name) => doc.items.find((item) => item.name === name)
  check('a project entry moves to the head of its own segment', (await store.move(byName('p3').id, 0)).ok === true)
  check('and the globals stay in front of it', names(await store.forScope('project', CWD)) === 'g1,g2,p3,p1,p2', names(await store.forScope('project', CWD)))
  check('a global entry moves to the head of the globals', (await store.move(byName('g2').id, 0)).ok === true)
  check('and does not jump the project segment', names(await store.forScope('project', CWD)) === 'g2,g1,p3,p1,p2', names(await store.forScope('project', CWD)))
  check('a move past the end lands at the end', (await store.move(byName('p1').id, 99)).ok === true)
  check('nothing is out of place', names(await store.forScope('project', CWD)) === 'g2,g1,p3,p2,p1', names(await store.forScope('project', CWD)))
  check('a move past the start lands at the start', (await store.move(byName('p1').id, -5)).ok === true)
  check('it is first in its segment', names(await store.forScope('project', CWD)) === 'g2,g1,p1,p3,p2', names(await store.forScope('project', CWD)))
  check('a move onto itself is fine', (await store.move(byName('p1').id, 0)).ok === true)
  check('an unknown id is refused, not crashed', (await store.move('qa_unknown01', 0)).ok === false)
  check('a non-numeric target is refused', (await store.move(byName('p1').id, 'x')).ok === false)

  // The numbers are per segment: p1 has to read 0 even though two globals exist.
  const after = await store.read()
  check('a segment numbers itself from zero', after.items.filter((item) => item.scope !== 'global').sort((a, b) => a.order - b.order)[0].name === 'p1', JSON.stringify(after.items.map((item) => `${item.name}@${item.order}`)))
  check('the file is written in draw order', names(after) === 'g2,g1,p1,p3,p2', names(after))
}

// ---- editing ----

{
  const { store } = sandbox()
  await seed(store)
  const doc = await store.read()
  const p1 = doc.items.find((item) => item.name === 'p1')
  const p2 = doc.items.find((item) => item.name === 'p2')
  const p3 = doc.items.find((item) => item.name === 'p3')
  // Asked first, while every name is still what `seed` left behind. A name is
  // unique inside scope *and* kind: the card draws a command and a prompt
  // differently, so those two may share one, and p1 is the only other prompt.
  const clash = await store.update(p2.id, { name: 'p1' })
  check('a rename to another entry\'s name is refused', clash.ok === false && clash.reason.includes('p1'), JSON.stringify(clash))
  check('a rename is stored', (await store.update(p2.id, { name: 'renamed' })).item.name === 'renamed')
  check('changing the kind without a new value is refused', (await store.update(p2.id, { kind: 'web' })).ok === false)
  check('changing the kind with a value that fits is accepted', (await store.update(p2.id, { kind: 'web', value: 'https://example.com' })).ok === true)
  check('renaming to its own name is not a collision', (await store.update(p2.id, { name: 'renamed' })).ok === true)
  check('an unknown id is refused', (await store.update('qa_unknown01', { name: 'x' })).ok === false)
  check('an empty patch is refused', (await store.update(p2.id, {})).ok === false)
}

// ---- adding is idempotent, renaming is not ----

{
  const { store } = sandbox()
  await seed(store)
  const doc = await store.read()
  const p2 = doc.items.find((item) => item.name === 'p2')
  await store.update(p2.id, { name: 'renamed' })

  // A model that asks for a shortcut it already made gets that shortcut back
  // instead of a second copy: this is what keeps a list from filling with one
  // name under five ids.
  const again = await store.add(prompt(1, { name: 'renamed' }))
  check('adding a name that exists answers the entry that exists', again.duplicate === true && again.item.id === p2.id, JSON.stringify(again))
  check('and no second copy is written', (await store.read()).items.filter((item) => item.name === 'renamed').length === 1)
  check('and its stored value is not overwritten', (await store.read()).items.find((item) => item.id === p2.id).value === 'v2')

  // A different kind is a different shortcut, and may share the name.
  const command = await store.add({ scope: 'project', projectKey: KEY, kind: 'command', name: 'renamed', value: '/renamed' })
  check('the same name under another kind is allowed', command.ok === true && command.duplicate !== true, JSON.stringify(command))

  // Renaming is a change to an entry that already exists, so it has nothing to
  // fall back to: a name another entry holds is refused rather than merged.
  const p1 = doc.items.find((item) => item.name === 'p1')
  const moved = await store.update(p1.id, { name: 'renamed' })
  check('a second entry cannot be renamed onto a name already held', moved.ok === false, JSON.stringify(moved))
  const p3 = doc.items.find((item) => item.name === 'p3')
  check('and the refused rename changed nothing', (await store.read()).items.find((item) => item.id === p3.id).name === 'p3')
}

// ---- removing ----

{
  const { store } = sandbox()
  await seed(store)
  const doc = await store.read()
  check('a removal reports success', (await store.remove(doc.items.find((item) => item.name === 'p1').id)).ok === true)
  check('the card no longer draws it', names(await store.forScope('project', CWD)) === 'g1,g2,p2,p3', names(await store.forScope('project', CWD)))
  check('the segment is renumbered so a new entry lands at the end', (await store.add(prompt(4))).item.order === 2, String((await store.read()).items.filter((item) => item.scope !== 'global').length))
  check('the unknown id is refused', (await store.remove('qa_unknown01')).ok === false)
}

// ---- the per-segment limit ----

{
  // A separate store so the cap is measured against an empty list. The doors are
  // nineteen, not twenty: the card draws twenty cells and the last one is the
  // "+" button, so a segment holding twenty would leave the view with nowhere to
  // add. The first version asserted twenty in the constant *and* in the test, so
  // the test agreed with the bug; both numbers are asserted here.
  const { store } = sandbox()
  check('one segment holds nineteen', MAX_ITEMS_SCOPE === 19, String(MAX_ITEMS_SCOPE))
  for (let number = 1; number <= MAX_ITEMS_SCOPE; number += 1) await store.add(prompt(number))
  const over = await store.add(prompt(99))
  check('the twentieth entry is refused', over.ok === false, JSON.stringify(over))
  check('and says why', typeof over.reason === 'string' && over.reason.includes('19'), over.reason)
  const globalLayer = await store.add({ scope: 'global', kind: 'command', name: 'g', value: '/g' })
  check('the global layer has its own nineteen', globalLayer.ok === true && globalLayer.item.scope === 'global', JSON.stringify(globalLayer))
  check('both layers stay at nineteen', (await store.read()).items.length === 20, String((await store.read()).items.length))
  // Nineteen globals already fill all but one cell, so a merged view still has
  // room for the project's first entry. A cap of twenty per layer would have put
  // twenty globals in front of every project entry and made them unreachable.
  // Asked with the fixture's own key: `prompt()` files entries under KEY, and a
  // raw cwd only resolves to the same segment when it is the one that key came
  // from.
  const merged = (await store.forScope('project', KEY)).items
  // This block holds one global and nineteen project entries, so what the merged
  // view can prove here is that the global is drawn first and the cut lands on
  // twenty cells -- not that nineteen globals leave room for a project entry
  // (that needs a store full of globals, and it is what `MAX_ITEMS_SCOPE = 19`
  // guarantees by arithmetic).
  check(
    'a merged view draws the global first and cuts at twenty',
    merged.length === MAX_ITEMS
      && merged[0].scope === 'global'
      && merged.filter((item) => item.scope === 'global').length === 1
      && merged.at(-1).scope === 'project',
    merged.map((item) => item.scope).join(','),
  )
}

// ---- a file with too many entries is refused, never trimmed ----

{
  const { store, root } = sandbox()
  await seed(store)
  const file = store.path
  // A build with a larger cap, or a person editing by hand, can leave a
  // segment over the limit. Dropping the extras on read would delete them on
  // the next unrelated write, with no copy anywhere -- the very thing
  // `quarantine` exists to prevent for a corrupt file. So the file is served
  // whole and writes are refused until a person removes an entry.
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  for (let number = 0; number < 25; number += 1) {
    raw.items.push({
      id: `qa_bulk${String(number).padStart(8, '0')}`,
      scope: 'global',
      kind: 'command',
      name: `x${number}`,
      value: '/x',
      icon: 'terminal',
      order: 100 + number,
      createdAt: Date.now(),
    })
  }
  writeFileSync(file, `${JSON.stringify(raw)}\n`, 'utf8')
  const reopened = createQuickActions({ root, log: () => {} })
  const doc = await reopened.read()
  // seed() leaves one global entry of its own ("g"), so 25 + 4 + 1.
  check('an overfull file keeps every entry it had', doc.items.length === 30, String(doc.items.length))
  const refused = await reopened.add({ scope: 'global', kind: 'command', name: 'new', value: '/new' })
  check('a write to an overfull file is refused', refused.ok === false, JSON.stringify(refused))
  check('and the refusal names the overfull segment', typeof refused.reason === 'string' && refused.reason.includes('global'), refused.reason)
  check('the file on disk is untouched', JSON.parse(readFileSync(file, 'utf8')).items.length === 30, String(JSON.parse(readFileSync(file, 'utf8')).items.length))
  // Removing the extras makes the file writable again without a restart.
  const trimmed = JSON.parse(readFileSync(file, 'utf8'))
  trimmed.items = trimmed.items.slice(0, 4)
  writeFileSync(file, `${JSON.stringify(trimmed)}\n`, 'utf8')
  const fresh = createQuickActions({ root, log: () => {} })
  check('a trimmed file is writable again', (await fresh.add({ scope: 'global', kind: 'command', name: 'new', value: '/new' })).ok === true)
}

// ---- a file somebody edited by hand ----

{
  const { store, root } = sandbox()
  await seed(store)
  const file = store.path
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  raw.items.push({ id: 'qa_bogus0001', scope: 'global', kind: 'nope', name: 'bad-kind', value: '/x', icon: 'star', order: 9 })
  raw.items.push({ id: 'qa_bogus0002', scope: 'project', projectKey: KEY, kind: 'prompt', name: 'dup-order', value: 'ok', icon: 'star', order: 0 })
  raw.items.push({ id: 'not-an-id', scope: 'global', kind: 'command', name: 'bad-id', value: '/x', icon: 'star', order: 5 })
  writeFileSync(file, JSON.stringify(raw))
  store.reset()
  const reread = await store.read()
  check('an entry with an unknown kind is dropped', reread.items.some((item) => item.name === 'bad-kind') === false)
  check('an entry with a forged id is dropped', reread.items.some((item) => item.name === 'bad-id') === false)
  check('an entry a person added by hand is kept', reread.items.some((item) => item.name === 'dup-order') === true)
  check('the good entries all survive', reread.items.length === 6, String(reread.items.length))
  check('the file is not rewritten just by reading it', JSON.parse(readFileSync(file, 'utf8')).items.length === 8)
  check('a hand-written entry is drawn where its number says', names(await store.forScope('project', CWD)) === 'g1,g2,p1,dup-order,p2,p3', names(await store.forScope('project', CWD)))
  check('the directory has no stray temporary file', readdirSync(root).every((name) => name.includes('.tmp') === false), readdirSync(root).join(','))
}

// ---- a file that cannot be trusted at all ----

{
  const { store, root } = sandbox()
  await seed(store)
  const file = store.path
  writeFileSync(file, '{ this is not json')
  store.reset()
  check('a broken file reads as an empty list', (await store.read()).items.length === 0)
  check('and is kept aside rather than deleted', readdirSync(root).some((name) => name.includes('corrupt')) === true, readdirSync(root).join(','))
  check('the store still works afterwards', (await store.add({ scope: 'global', kind: 'command', name: 'after', value: '/after' })).ok === true)

  const { store: big, root: bigRoot } = sandbox()
  mkdirSync(bigRoot, { recursive: true })
  writeFileSync(big.path, 'x'.repeat(MAX_FILE_BYTES + 1))
  check('an oversized file reads as an empty list', (await big.read()).items.length === 0)
  check('and is kept aside too', readdirSync(bigRoot).some((name) => name.includes('oversized')) === true, readdirSync(bigRoot).join(','))

  const { store: wrong, root: wrongRoot } = sandbox()
  writeFileSync(wrong.path, JSON.stringify({ version: 99, items: [] }))
  check('a file from another version reads as an empty list', (await wrong.read()).items.length === 0)
  check('and is kept aside as well', readdirSync(wrongRoot).some((name) => name.includes('version')) === true, readdirSync(wrongRoot).join(','))
}

// ---- two writers ----

{
  const { store } = sandbox()
  const results = await Promise.all([1, 2, 3, 4, 5].map((number) => store.add(prompt(number))))
  check('five adds at once all land', results.every((result) => result.ok === true), JSON.stringify(results.map((result) => result.ok)))
  const doc = await store.read()
  check('and none of them overwrote another', doc.items.length === 5, String(doc.items.length))
  check('each has its own position', new Set(doc.items.map((item) => item.order)).size === 5, doc.items.map((item) => item.order).join(','))
}

// ---- what "this conversation" means ----

{
  // A session view is the entries this conversation *made*, not the ones it
  // pressed. The list used to be built from a browser-local press log, so the
  // shortcut somebody had just saved was missing from the only filter that
  // should have shown it -- and a filter that hides your own save reads as a
  // broken save.
  const { store } = sandbox()
  const mine = await store.add(prompt(1, { sessionId: 'session-11111111-2222-3333-4444-555555555555' }))
  check('an entry remembers the conversation that made it', mine.ok === true && mine.item.sessionId === 'session-11111111-2222-3333-4444-555555555555', JSON.stringify(mine.item?.sessionId))
  await store.add(prompt(2, { sessionId: 'session-99999999-8888-7777-6666-555555555555' }))
  await store.add(prompt(3))
  const seen = await store.list('session', CWD, 'session-11111111-2222-3333-4444-555555555555')
  check('the session view holds this conversation’s entries', names(seen) === 'p1', names(seen))
  const other = await store.list('session', CWD, 'session-00000000-0000-0000-0000-000000000000')
  check('and nothing from another conversation', other.length === 0, names(other))
  // `list` answers an array for every filter, and an empty one for a request
  // that names no conversation -- never the whole project, which is what an
  // unknown owner would otherwise degenerate into.
  const none = await store.list('session', CWD, undefined)
  check('a request that names no conversation sees nothing rather than everything', none.length === 0, names(none))
  // The filter is a view, not a bucket: the same entries must still be in the
  // workspace view, or filtering would look like data loss.
  const workspace = await store.list('workspace', CWD)
  check('and the workspace view still holds all three', workspace.length === 3, names(workspace))
}

{
  // An owner id that could escape the file, or that no host would ever mint, is
  // refused at the write rather than stored and cleaned up later.
  const { store } = sandbox()
  const bad = await store.add(prompt(1, { sessionId: '../../etc/passwd' }))
  check('an owner that is not a session id is refused', bad.ok === false, JSON.stringify(bad))
  check('and the refusal says what it wanted', typeof bad.reason === 'string' && bad.reason.includes('sessionId'), bad.reason)
}

for (const root of roots) rmSync(root, { recursive: true, force: true })

console.log(`${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}
