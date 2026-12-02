/**
 * The suggestion strip: the model's five rows, per conversation.
 *
 * What is under test is the three claims the design makes, each of which fails
 * differently:
 *
 *   * **Per conversation, not per workspace.** The row lives in
 *     `sessions/<id>.json`, so another conversation cannot see it and the file
 *     goes away with the session. A row in `quick-actions.json` would pass a
 *     naive "it was saved" test and fail this one.
 *   * **Five, oldest first to go.** A model that suggests six times must leave
 *     five, and the one it loses must be the oldest — not the newest, which is
 *     what a `slice(0, 5)` after an unsorted push would do.
 *   * **v3 files still read.** `paths` means "delivered" from v3 onward, so a
 *     v4 build that gates paths on `state === STATE_VERSION` silently empties
 *     every delivered-file list written before this release. The v3 case below
 *     is the assertion that catches that.
 *
 * Every block either writes a file first or drives the real class; none of them
 * passes by watching a cache.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MAX_AGENT_SHORTCUTS,
  SessionState,
  STATE_VERSION,
  readState,
} from '../packages/ui-evolve/lib/session-state.js'
import { SessionStore, VERSION as STORE_VERSION } from '../packages/ui-evolve/lib/session-store.js'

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

const roots = []
process.on('exit', () => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // A leftover directory is better than hiding the failure that explains it.
    }
  }
})

function sandbox() {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'agent-shortcuts-'))
  roots.push(root)
  return join(root, 'plugin-data', 'skill-evolve', 'sessions')
}

/** A clock that moves one millisecond per call, so `at` order is a fact. */
function steppingClock(start = 1_700_000_000_000) {
  let now = start
  return () => {
    now += 1
    return now
  }
}

function instance(root, clock) {
  return new SessionState({
    store: new SessionStore({ root }),
    delayMs: 0,
    now: clock,
    log: () => {},
  })
}

const ID = 'session-agent-shortcuts'

// ---------------------------------------------------------------- constants --

check('the state version is the one that carries the strip', STATE_VERSION === 4, String(STATE_VERSION))
check('five rows is the whole strip', MAX_AGENT_SHORTCUTS === 5, String(MAX_AGENT_SHORTCUTS))

// ------------------------------------------------------------------- writes --

{
  const root = sandbox()
  const clock = steppingClock()
  const state = instance(root, clock)

  const first = state.rememberShortcut(ID, { kind: 'command', name: '跑测试', value: 'npm test' })
  check('a suggestion is accepted', first.ok === true, JSON.stringify(first))
  check('and gets an id of its own', typeof first.item?.id === 'string' && first.item.id.startsWith('s_'), String(first.item?.id))
  check('unseen until the person looks', first.item?.seen === false, JSON.stringify(first.item))
  check('a row without an icon carries none', Object.hasOwn(first.item ?? {}, 'icon') === false, JSON.stringify(first.item))

  const second = state.rememberShortcut(ID, { kind: 'prompt', name: '审查', value: '审一下这次改动', icon: 'search' })
  check('a second one is accepted', second.ok === true, JSON.stringify(second))
  check('a listed icon is kept', second.item?.icon === 'search', JSON.stringify(second.item))
  check('an unknown icon is dropped rather than stored', state.rememberShortcut(ID, { kind: 'prompt', name: '无图标', value: 'x', icon: 'not-a-real-icon' }).item?.icon === undefined)

  const listed = state.shortcutsSeen(ID)
  check('the list is newest first', listed[0]?.name === '无图标' && listed[1]?.name === '审查', JSON.stringify(listed.map(row => row.name)))

  // A repeated suggestion is agreement, not volume: same kind + name + value.
  const again = state.rememberShortcut(ID, { kind: 'command', name: '跑测试', value: 'npm test' })
  check('a repeat is answered with the row it already has', again.duplicate === true && again.item?.id === first.item.id, JSON.stringify(again))
  check('and does not grow the strip', state.shortcutsSeen(ID).length === 3, String(state.shortcutsSeen(ID).length))
  // The key is kind + name + value, and this is the assertion that says so: the
  // same name with a different value is a different action, and a dedupe that
  // used the name alone would absorb it while every other check stayed green.
  const sameName = state.rememberShortcut(ID, { kind: 'command', name: '跑测试', value: 'npm run test' })
  check('the same name with another value is a new suggestion', sameName.ok === true && sameName.duplicate === false, JSON.stringify(sameName))
  check('and it does grow the strip', state.shortcutsSeen(ID).length === 4, String(state.shortcutsSeen(ID).length))
  check('a repeat moves ahead of the rows it was older than', state.shortcutsSeen(ID)[1]?.id === first.item.id, JSON.stringify(state.shortcutsSeen(ID).map(row => row.value)))

  // Validation: a row that cannot be drawn must not be stored.
  for (const [label, draft] of [
    ['an unknown kind', { kind: 'shell', name: 'n', value: 'v' }],
    ['an empty name', { kind: 'prompt', name: '   ', value: 'v' }],
    ['an empty value', { kind: 'prompt', name: 'n', value: '  ' }],
    ['a name past the cell width', { kind: 'prompt', name: 'x'.repeat(13), value: 'v' }],
    ['a value past the limit', { kind: 'prompt', name: 'n', value: 'x'.repeat(2001) }],
  ]) {
    const refused = state.rememberShortcut(ID, draft)
    check(`a suggestion with ${label} is refused`, refused.ok === false, JSON.stringify(refused))
  }
}

// -------------------------------------------------------------- the five cap --

{
  const root = sandbox()
  const clock = steppingClock()
  const state = instance(root, clock)
  for (let index = 0; index < MAX_AGENT_SHORTCUTS; index += 1) {
    state.rememberShortcut(ID, { kind: 'command', name: `c${index}`, value: `run ${index}` })
  }
  const sixth = state.rememberShortcut(ID, { kind: 'command', name: 'c5', value: 'run 5' })
  check('the sixth is accepted', sixth.ok === true, JSON.stringify(sixth))
  const names = state.shortcutsSeen(ID).map(row => row.name)
  check('the strip holds five', names.length === MAX_AGENT_SHORTCUTS, JSON.stringify(names))
  check('the oldest one is the one that went', names.includes('c0') === false, JSON.stringify(names))
  check('the newest one stayed', names.includes('c5') === true, JSON.stringify(names))
  check('and the order is newest first', names[0] === 'c5', JSON.stringify(names))
}

// -------------------------------------------------------- seen, drop, promote --

{
  const root = sandbox()
  const clock = steppingClock()
  const state = instance(root, clock)
  const row = state.rememberShortcut(ID, { kind: 'web', name: '面板', value: 'http://127.0.0.1:19387' }).item

  check('a fresh row is unseen', state.shortcutsSeen(ID)[0].seen === false)
  check('marking it seen answers true', state.markShortcutSeen(ID, row.id) === true)
  check('and the row remembers', state.shortcutsSeen(ID)[0].seen === true)
  check('marking it again changes nothing', state.markShortcutSeen(ID, row.id) === false)
  check('marking a stranger answers false', state.markShortcutSeen(ID, 's_nope') === false)

  const kept = state.rememberShortcut(ID, { kind: 'prompt', name: '留一条', value: 'keep' }).item
  const taken = state.takeShortcut(ID, kept.id)
  check('promotion takes the row out with its content', taken?.value === 'keep' && taken?.name === '留一条', JSON.stringify(taken))
  check('and it is gone from the strip', state.shortcutsSeen(ID).some(item => item.id === kept.id) === false)
  check('taking it twice answers nothing', state.takeShortcut(ID, kept.id) === undefined)
  check('dropping a stranger answers false', state.dropShortcut(ID, 's_nope') === false)
}

// ------------------------------------------------------------- disk, restart --

{
  const root = sandbox()
  const state = instance(root, steppingClock())
  state.rememberShortcut(ID, { kind: 'command', name: '开机', value: 'start-all' })
  await state.flush(ID)

  const store = new SessionStore({ root })
  const stored = await store.read(ID)
  check('the file carries the strip', Array.isArray(stored?.shortcuts) && stored.shortcuts.length === 1, JSON.stringify(stored?.shortcuts))
  check('with its kind and value', stored?.shortcuts?.[0]?.kind === 'command' && stored?.shortcuts?.[0]?.value === 'start-all', JSON.stringify(stored?.shortcuts?.[0]))
  check('and a version a future build can read', stored?.state === STATE_VERSION, String(stored?.state))
  check('the seen flag is written too', stored?.shortcuts?.[0]?.seen === false, JSON.stringify(stored?.shortcuts?.[0]))

  // A second process, which is what a restart is. Nothing in memory crosses.
  const restarted = instance(root, steppingClock(1_800_000_000_000))
  await restarted.load(ID)
  const rows = restarted.shortcutsSeen(ID)
  check('a restart reads the strip back', rows.length === 1 && rows[0].name === '开机', JSON.stringify(rows))
  check('including the seen flag', rows[0].seen === false)
}

// ------------------------------------------------ merge: event before the poll --

{
  const root = sandbox()
  const seed = instance(root, steppingClock(1_700_000_000_000))
  seed.rememberShortcut(ID, { kind: 'prompt', name: '旧的', value: 'from disk' })
  await seed.flush(ID)

  // The order that used to lose data: a suggestion arrives before the panel's
  // first read, so memory holds a row the file does not.
  const state = instance(root, steppingClock(1_900_000_000_000))
  state.rememberShortcut(ID, { kind: 'prompt', name: '新的', value: 'before load' })
  await state.load(ID)
  const names = state.shortcutsSeen(ID).map(row => row.name)
  check('the merge keeps what the file knew', names.includes('旧的') === true, JSON.stringify(names))
  check('and what arrived first in this process', names.includes('新的') === true, JSON.stringify(names))
  check('with memory newest', names[0] === '新的', JSON.stringify(names))
}

// ------------------------------------------------------- reading old versions --

{
  // v3 is a document this build must still read whole: only v4 *adds* a field.
  const v3 = readState({
    state: 3,
    paths: { 'C:/work/report.docx': { seq: 4, turn: 2, at: 1_700_000_000_000, description: '报告' } },
    skills: { alpha: { via: 'tool', at: 3 } },
    sequence: 5,
  })
  check('a v3 file is still readable', v3 !== undefined)
  check('and its delivered paths survive', v3?.paths?.get('C:/work/report.docx')?.description === '报告', JSON.stringify([...(v3?.paths ?? [])]))
  check('it has no strip, which reads as none', Array.isArray(v3?.shortcuts) && v3.shortcuts.length === 0, JSON.stringify(v3?.shortcuts))

  // v1/v2 paths are inferred facts and stay refused, strip or no strip.
  const v2 = readState({ state: 2, paths: { 'C:/work/build.log': 1 } })
  check('a v2 file reads, but its paths do not', v2 !== undefined && v2.paths.size === 0, JSON.stringify(v2?.paths?.size))
  check('and it has no strip either', v2?.shortcuts?.length === 0)

  const future = readState({ state: 99, paths: {} })
  check('a file from a newer build is refused whole', future === undefined)
}

// ------------------------------------------------- bad rows in a hand-edited file --

{
  const state = readState({
    state: STATE_VERSION,
    shortcuts: [
      { id: 's_good', kind: 'command', name: '好', value: 'npm test', at: 5, seen: false },
      { id: 's_badkind', kind: 'shell', name: '坏', value: 'x', at: 4, seen: false },
      { id: 's_badname', kind: 'prompt', name: '', value: 'x', at: 3, seen: false },
      { id: 's_badvalue', kind: 'prompt', name: 'n', value: '', at: 2, seen: false },
      { id: 's_noat', kind: 'prompt', name: 'n', value: 'x', seen: false },
      { kind: 'prompt', name: 'noid', value: 'x', at: 1, seen: false },
      'not an object',
    ],
  })
  check('only the usable row survives', state?.shortcuts?.length === 1, JSON.stringify(state?.shortcuts))
  check('and it is the good one', state?.shortcuts?.[0]?.id === 's_good')

  // A file written by a build with a larger cap shrinks on the way in.
  const many = readState({
    state: STATE_VERSION,
    shortcuts: Array.from({ length: 9 }, (_, index) => ({ id: `s_${index}`, kind: 'command', name: `n${index}`, value: `v${index}`, at: index, seen: false })),
  })
  check('an over-full file is trimmed to five', many?.shortcuts?.length === MAX_AGENT_SHORTCUTS, String(many?.shortcuts?.length))
  check('keeping the newest', many?.shortcuts?.some(row => row.id === 's_8') === true, JSON.stringify(many?.shortcuts?.map(row => row.id)))
}

// ------------------------------------- what a hand-edited file gets read as --

{
  // The write side trims, so the only rows this can meet are hand-edited ones or
  // rows from a build that did not. A name of three spaces draws a blank cell
  // that passes every other check.
  const state = readState({
    state: STATE_VERSION,
    shortcuts: [
      { id: 's_pad', kind: 'command', name: '  padded  ', value: '  npm test  ', at: 1, seen: false },
      { id: 's_blank', kind: 'command', name: '   ', value: 'npm test', at: 2, seen: false },
    ],
  })
  check('a padded name is trimmed on the way in', state?.shortcuts?.[0]?.name === 'padded', JSON.stringify(state?.shortcuts?.[0]))
  check('and so is its value', state?.shortcuts?.[0]?.value === 'npm test', JSON.stringify(state?.shortcuts?.[0]))
  check('a name of nothing but spaces is dropped', state?.shortcuts?.length === 1, JSON.stringify(state?.shortcuts?.length))

  // The file's order is the arrival order, and the ORDERING ONLY MATTERS when
  // the cap trims: that is the one branch that used to sort. Two rows never
  // reach it, so the fixture is over-full and its `at` values run backwards
  // against the file order -- the row the old sort would have dropped is the
  // last one, and the row it must drop now is the first.
  const ordered = readState({
    state: STATE_VERSION,
    shortcuts: Array.from({ length: 6 }, (_, index) => ({
      id: `s_${index}`,
      kind: 'command',
      name: `n${index}`,
      value: `v${index}`,
      // File order is oldest-first; the clock says the opposite.
      at: 100 - index,
      seen: false,
    })),
  })
  check('the file order is kept, not the clock', ordered?.shortcuts?.map(row => row.id).join(',') === 's_1,s_2,s_3,s_4,s_5', JSON.stringify(ordered?.shortcuts?.map(row => row.id)))
}

// ------------------------------------------- a clock that goes backwards --

{
  // Every row here is written with a smaller `at` than the one before it. Under
  // the old ordering the row written last looked like the oldest and was evicted
  // first, which is the one outcome a strip must never produce.
  const root = sandbox()
  let now = 1_700_000_000_000
  const state = instance(root, () => { now -= 1; return now })
  for (let index = 0; index < MAX_AGENT_SHORTCUTS + 1; index += 1) {
    state.rememberShortcut(ID, { kind: 'command', name: `N${index}`, value: `v${index}` })
  }
  const rows = state.shortcutsSeen(ID)
  check('a clock that steps back does not evict the newest row', rows[0]?.name === `N${MAX_AGENT_SHORTCUTS}`, JSON.stringify(rows.map(row => row.name)))
  check('and the row that arrived first is the one gone', rows.some(row => row.name === 'N0') === false, JSON.stringify(rows.map(row => row.name)))
}

// ------------------------------------------------ a strip alone is worth a file --

{
  const root = sandbox()
  const clock = steppingClock()
  const state = instance(root, clock)
  // No skills, no MCP tool, no finished turn: only a suggestion. The document
  // must still exist, or the strip empties itself on the next restart.
  state.rememberShortcut(ID, { kind: 'prompt', name: '只此一条', value: 'only' })
  const document = state.document(ID)
  check('a strip with no other fact still writes a file', document !== undefined, JSON.stringify(document))
  check('and the document carries it', document?.shortcuts?.length === 1, JSON.stringify(document?.shortcuts))
  await state.flush(ID)
  const onDisk = await new SessionStore({ root }).read(ID)
  check('the file on disk is the one a restart reads', onDisk?.shortcuts?.[0]?.name === '只此一条', JSON.stringify(onDisk?.shortcuts))
}

// ------------------------------------------------------------ store envelope --

{
  const root = sandbox()
  const state = instance(root, steppingClock())
  state.rememberShortcut(ID, { kind: 'command', name: 'x', value: 'y' })
  await state.flush(ID)
  const stored = await new SessionStore({ root }).read(ID)
  check('the envelope is the store own version', stored?.version === STORE_VERSION, String(stored?.version))
  check('and names the session it describes', stored?.session === ID, String(stored?.session))
}

for (const root of roots) rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}
