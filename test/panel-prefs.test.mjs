/**
 * The one panel switch that has no settings row, kept across restarts.
 *
 * The top card lived in a plain object that was dropped on unload, so pressing
 * "shortcuts" and restarting put the summary back. This suite pins the two
 * halves of the fix that a component test cannot see: that the choice reaches
 * the disk, and that a fresh process folds it back into the effective config.
 *
 * Every block that reads a file writes it first, so none of this passes by
 * watching a cache: a suite that only asserted "the new instance agrees" would
 * stay green with the write deleted.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PANEL_PREFS_VERSION,
  PREFERRED_KEYS,
  SUGGEST_SURFACES,
  TOP_CARDS,
  createPanelPrefs,
  isSuggestSurface,
  isTopCard,
  isValidPref,
} from '../packages/ui-evolve/lib/panel-prefs.js'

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
function sandbox() {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'prefs-'))
  roots.push(root)
  return root
}

check('the file has a version', Number.isInteger(PANEL_PREFS_VERSION) && PANEL_PREFS_VERSION >= 1, String(PANEL_PREFS_VERSION))
check(
  'and holds exactly the keys the panel owns alone',
  JSON.stringify(PREFERRED_KEYS) === '["topCard","showSpeedBadge","suggestSurface","reducedMotion"]',
  JSON.stringify(PREFERRED_KEYS),
)
// The set has to match what the panel would draw. A card added to the stylesheet
// but not here would be refused on the way back in.
check('the known cards are the three the panel draws', JSON.stringify(TOP_CARDS) === '["recap","quick","git"]', JSON.stringify(TOP_CARDS))
check('the known surfaces are the three the panel draws', JSON.stringify(SUGGEST_SURFACES) === '["both","chips","ghost"]', JSON.stringify(SUGGEST_SURFACES))

{
  const root = sandbox()
  const first = createPanelPrefs({ root })
  check('a fresh directory reads as no choices', JSON.stringify(await first.read()) === '{}', JSON.stringify(await first.read()))
  const saved = await first.set('topCard', 'quick')
  check('a card can be saved', saved.ok === true, JSON.stringify(saved))
  // The file, not the cache: this is the fact a restart depends on.
  const onDisk = JSON.parse(readFileSync(join(root, 'panel-prefs.json'), 'utf8'))
  check('the save reached the disk', onDisk.prefs?.topCard === 'quick', JSON.stringify(onDisk))
  check('and carries the version', onDisk.version === PANEL_PREFS_VERSION, String(onDisk.version))
  // A second process, which is what a restart is.
  const second = createPanelPrefs({ root })
  check('a new instance reads the saved card back', (await second.read()).topCard === 'quick', JSON.stringify(await second.read()))
}

{
  // The Git card is the third value of one key, not a second key: it has to
  // survive a restart exactly like the other two, or a person who chose it lands
  // back on the summary with no way to tell whether they pressed anything.
  const root = sandbox()
  const first = createPanelPrefs({ root })
  const saved = await first.set('topCard', 'git')
  check('the git card can be saved', saved.ok === true, JSON.stringify(saved))
  const onDisk = JSON.parse(readFileSync(join(root, 'panel-prefs.json'), 'utf8'))
  check('the git card reached the disk', onDisk.prefs?.topCard === 'git', JSON.stringify(onDisk))
  const second = createPanelPrefs({ root })
  check('a new instance reads the git card back', (await second.read()).topCard === 'git', JSON.stringify(await second.read()))
}

{
  // The three panel-only display preferences are saved exactly like the card:
  // each is written to disk, each is read back by a fresh instance, and a value
  // of the wrong type is refused rather than coerced.
  const root = sandbox()
  const first = createPanelPrefs({ root })
  for (const [key, value] of [
    ['showSpeedBadge', false],
    ['suggestSurface', 'ghost'],
    ['reducedMotion', true],
  ]) {
    const saved = await first.set(key, value)
    check(`${key} can be saved`, saved.ok === true, JSON.stringify(saved))
  }
  const onDisk = JSON.parse(readFileSync(join(root, 'panel-prefs.json'), 'utf8'))
  check('all three reached the disk beside the card', onDisk.prefs?.showSpeedBadge === false && onDisk.prefs?.suggestSurface === 'ghost' && onDisk.prefs?.reducedMotion === true, JSON.stringify(onDisk))
  const second = createPanelPrefs({ root })
  const read = await second.read()
  check('a new instance reads all three back', read.showSpeedBadge === false && read.suggestSurface === 'ghost' && read.reducedMotion === true, JSON.stringify(read))
  const wrongType = await second.set('showSpeedBadge', 'no')
  check('a non-boolean switch is refused', wrongType.ok === false, JSON.stringify(wrongType))
  const removedActivity = await second.set('showActivityCard', false)
  check('the removed activity key is refused', removedActivity.ok === false && String(removedActivity.reason ?? '').includes('showActivityCard'), JSON.stringify(removedActivity))
  const wrongSurface = await second.set('suggestSurface', 'popover')
  check('an unknown surface is refused', wrongSurface.ok === false, JSON.stringify(wrongSurface))
  check('the validators agree with the refusals', isValidPref('suggestSurface', 'chips') === true && isValidPref('suggestSurface', 'popover') === false && isValidPref('reducedMotion', 1) === false)
}

{
  const root = sandbox()
  const prefs = createPanelPrefs({ root })
  const bad = await prefs.set('topCard', 'recap-is-not-a-card')
  check('a value the panel cannot draw is refused', bad.ok === false, JSON.stringify(bad))
  const badKey = await prefs.set('monitorWidth', 300)
  check('a key this file does not own is refused', badKey.ok === false, JSON.stringify(badKey))
  check('and the refusal names the key it was given', String(badKey.reason ?? '').includes('monitorWidth'), badKey.reason)
  // A refused write must not create the file, or the next read would fold a
  // half-understood document into the effective config.
  let created = true
  try {
    readFileSync(join(root, 'panel-prefs.json'), 'utf8')
  } catch {
    created = false
  }
  check('a refusal writes nothing', created === false, 'the file exists after a refused write')
}

{
  // A hand-edited file is the normal case: these files are plain JSON in a
  // directory the person can open. One unknown key must cost only itself.
  const root = sandbox()
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'panel-prefs.json'), JSON.stringify({ version: PANEL_PREFS_VERSION, prefs: { topCard: 'quick', monitorWidth: 900, showActivityCard: false, evil: '<script>' } }), 'utf8')
  const prefs = createPanelPrefs({ root })
  const read = await prefs.read()
  // `read` has to filter too, not just the loop in the branch above it: a file
  // from this build's own version would otherwise carry any key a hand edit
  // added, and the next `set` would write it back forever.
  check('an unknown key is fenced out of the object itself', Object.keys(read).every((key) => PREFERRED_KEYS.includes(key)), JSON.stringify(Object.keys(read)))
  check('an unknown key and the removed activity key are dropped on read', read.monitorWidth === undefined && read.showActivityCard === undefined && read.evil === undefined, JSON.stringify(read))
  check('and the known one survives beside it', read.topCard === 'quick', JSON.stringify(read))
}

{
  for (const [label, body] of [
    ['a file from another version', JSON.stringify({ version: 99, prefs: { topCard: 'quick' } })],
    ['a file that is not JSON', '{not json'],
    ['a file that is not an object', '"quick"'],
    ['a file with no prefs object', JSON.stringify({ version: PANEL_PREFS_VERSION })],
  ]) {
    const root = sandbox()
    writeFileSync(join(root, 'panel-prefs.json'), body, 'utf8')
    const prefs = createPanelPrefs({ root })
    const logged = []
    prefs.log = (...parts) => logged.push(parts.join(' '))
    const read = await prefs.read()
    check(`${label} reads as no choices`, typeof read === 'object' && read !== null && Object.keys(read).length === 0, JSON.stringify(read))
  }
}

{
  // Five switches pressed at once: the last one to finish must be the one on
  // disk, and none of them may leave a temporary file behind.
  const root = sandbox()
  const prefs = createPanelPrefs({ root })
  const results = await Promise.all([1, 2, 3, 4, 5].map((number) => prefs.set('topCard', number % 2 === 0 ? 'quick' : 'recap')))
  check('five saves at once all succeed', results.every((result) => result.ok === true), JSON.stringify(results.map((result) => result.ok)))
  const onDisk = JSON.parse(readFileSync(join(root, 'panel-prefs.json'), 'utf8'))
  check('and the file is one whole document', isTopCard(onDisk.prefs?.topCard) === true, JSON.stringify(onDisk))
  const { readdirSync } = await import('node:fs')
  const leftovers = readdirSync(root).filter((name) => name.includes('.tmp'))
  check('and no temporary file is left behind', leftovers.length === 0, leftovers.join(','))
}

{
  // Reading twice must not read twice: the panel repaints on every frame, and a
  // file read per repaint is the cost this cache exists to avoid.
  const root = sandbox()
  writeFileSync(join(root, 'panel-prefs.json'), JSON.stringify({ version: PANEL_PREFS_VERSION, prefs: { topCard: 'quick' } }), 'utf8')
  const prefs = createPanelPrefs({ root })
  const first = await prefs.read()
  // Change the file underneath the cache. A second read that returns the old
  // value proves the cache is the answer path.
  writeFileSync(join(root, 'panel-prefs.json'), JSON.stringify({ version: PANEL_PREFS_VERSION, prefs: { topCard: 'recap' } }), 'utf8')
  const second = await prefs.read()
  check('a second read answers from the cache', second.topCard === first.topCard && second.topCard === 'quick', JSON.stringify(second))
  check('and the file really did change underneath it', JSON.parse(readFileSync(join(root, 'panel-prefs.json'), 'utf8')).prefs.topCard === 'recap', 'the file was not rewritten')
}

{
  // `isTopCard` is the gate every reader goes through, so it has to be strict:
  // a card nobody draws must not reach the effective config.
  check('isTopCard accepts the drawn cards', isTopCard('recap') === true && isTopCard('quick') === true && isTopCard('git') === true)
  check('and nothing else', ['', undefined, null, 'Quick', 'recap ', 0, {}, []].every((value) => isTopCard(value) === false))
  check('isSuggestSurface accepts the drawn surfaces', isSuggestSurface('both') === true && isSuggestSurface('chips') === true && isSuggestSurface('ghost') === true)
  check('and nothing else', ['', undefined, null, 'Both', 'both ', 0, {}, []].every((value) => isSuggestSurface(value) === false))
}

for (const root of roots) rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}
