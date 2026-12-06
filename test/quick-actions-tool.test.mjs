/**
 * `create_shortcut` — the tool the model uses to suggest a shortcut.
 *
 * The contract changed shape in the suggestion-strip work, and every assertion
 * here is about the half that changed: a suggestion goes into **this
 * conversation's strip**, never into the person's own card. The failures that
 * matter are the ones that would tell the model "saved" about something that is
 * not in any file, so the refusals are tested first and the happy path second.
 *
 * What is deliberately absent from this suite: a `scope` parameter, and any
 * dependency on the user's store. Both were true of the previous version, and
 * both would now be a wrong guess written somewhere it cannot be undone.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SessionState } from '../packages/ui-evolve/lib/session-state.js'
import { SessionStore } from '../packages/ui-evolve/lib/session-store.js'
import { KIND_ICONS, KINDS, MAX_NAME, MAX_VALUE } from '../packages/ui-evolve/lib/quick-actions.js'
import { MAX_SAVES_PER_TURN, createShortcutTool } from '../packages/ui-evolve/lib/quick-actions-tool.js'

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
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'quick-tool-'))
  roots.push(root)
  return join(root, 'plugin-data', 'skill-evolve', 'sessions')
}

/** A real conversation state, so "where the row lands" is not simulated. */
function stripIn(root) {
  return new SessionState({ store: new SessionStore({ root }), delayMs: 0, log: () => {} })
}

const SESSION = 'session-4f2a9c1e-0000-4a00-8000-000000000001'

function agentFor(sessionId = SESSION, id = 'agent-1') {
  return { id, session: { id: sessionId } }
}

function build(overrides = {}) {
  const calls = []
  const tool = createShortcutTool({
    enabled: overrides.enabled,
    suggestionsFor: () => overrides.strip,
    userHas: overrides.userHas,
    budget: overrides.budget,
    onChange: (agentId) => calls.push(agentId),
  })
  return { tool, calls }
}

const draft = { kind: 'command', name: '跑测试', value: 'npm test' }

async function main() {
  // ---- the schema the model reads -------------------------------------
  {
    const { tool } = build()
    const schema = tool.parameters
    check('the tool is named create_shortcut', tool.name === 'create_shortcut', tool.name)
    check('every kind is offered in the schema', Array.isArray(schema.properties.kind?.enum) && schema.properties.kind.enum.join(',') === KINDS.join(','), JSON.stringify(schema.properties.kind?.enum))
    check('name is capped in the schema, not only in execute', schema.properties.name?.maxLength === MAX_NAME, String(schema.properties.name?.maxLength))
    check('value is capped in the schema too', schema.properties.value?.maxLength === MAX_VALUE, String(schema.properties.value?.maxLength))
    check('kind, name and value are required', schema.required?.join(',') === 'kind,name,value', schema.required?.join(','))
    check('the model cannot smuggle extra fields in', schema.additionalProperties === false)
    // The whole point of this release: the model does not choose a scope.
    check('there is no scope parameter any more', Object.hasOwn(schema.properties, 'scope') === false, JSON.stringify(Object.keys(schema.properties)))
  }

  // ---- the panel switch, read at execute time ---------------------------
  {
    // The tool is registered at mount. Turning the panel switch off cannot
    // unregister it, so the switch has to be consulted on every call; otherwise
    // "off" still writes into the strip until the host restarts.
    const root = sandbox()
    const strip = stripIn(root)
    const { tool } = build({ strip, enabled: () => false })
    const result = await tool.execute(draft, { agent: agentFor() })
    check('a switched-off feature refuses the call', result.ok === false && result.code === 'disabled', JSON.stringify(result))
    check('and writes nothing into the strip', strip.shortcutsSeen(SESSION).length === 0, JSON.stringify(strip.shortcutsSeen(SESSION)))
  }

  // ---- a suggestion lands in the conversation's strip ------------------
  {
    const root = sandbox()
    const strip = stripIn(root)
    const { tool, calls } = build({ strip })
    const result = await tool.execute(draft, { agent: agentFor() })
    check('a suggestion is accepted', result.ok === true, JSON.stringify(result))
    check('the answer names the row', typeof result.id === 'string' && result.id.length > 0, JSON.stringify(result))
    check('and is not a duplicate', result.duplicate === false, JSON.stringify(result))
    check('the strip holds it', strip.shortcutsSeen(SESSION).length === 1, JSON.stringify(strip.shortcutsSeen(SESSION)))
    await strip.flush(SESSION)
    const stored = await new SessionStore({ root }).read(SESSION)
    check('and the conversation file carries it', stored?.shortcuts?.[0]?.value === 'npm test', JSON.stringify(stored?.shortcuts))
    // The person's own list is a different file, and nothing here may create it.
    const userFile = join(root, '..', 'quick-actions.json')
    check('the person\'s own shortcut file is untouched', existsSync(userFile) === false, userFile)
    check('the panel is woken', calls.length === 1 && calls[0] === 'agent-1', JSON.stringify(calls))
  }

  // ---- the strip answers a repeat as the row it already has ------------
  {
    const root = sandbox()
    const strip = stripIn(root)
    const tool = createShortcutTool({ suggestionsFor: () => strip, onChange: () => {} })
    await tool.execute(draft, { agent: agentFor() })
    const again = await tool.execute(draft, { agent: agentFor() })
    check('a repeated suggestion is not a second row', again.duplicate === true, JSON.stringify(again))
    check('and the strip still holds one', strip.shortcutsSeen(SESSION).length === 1, JSON.stringify(strip.shortcutsSeen(SESSION)))
  }

  // ---- refusals that must not touch the strip --------------------------
  {
    const root = sandbox()
    const strip = stripIn(root)
    const { tool } = build({ strip })
    for (const [label, args, code] of [
      ['an unknown kind', { ...draft, kind: 'shell' }, 'bad-kind'],
      ['an empty name', { ...draft, name: '   ' }, 'no-name'],
      ['an empty value', { ...draft, value: '  ' }, 'no-value'],
    ]) {
      const refused = await tool.execute(args, { agent: agentFor() })
      check(`a suggestion with ${label} is refused`, refused.ok === false && refused.code === code, JSON.stringify(refused))
    }
    check('none of the refusals wrote a row', strip.shortcutsSeen(SESSION).length === 0, JSON.stringify(strip.shortcutsSeen(SESSION)))
  }

  // ---- the person already owns it --------------------------------------
  {
    const root = sandbox()
    const strip = stripIn(root)
    const { tool } = build({ strip, userHas: async () => true })
    const result = await tool.execute(draft, { agent: agentFor() })
    check('a shortcut already in the person\'s card is not suggested again', result.ok === false && result.inUserBar === true, JSON.stringify(result))
    check('and nothing was written', strip.shortcutsSeen(SESSION).length === 0)
  }

  // ---- the per-turn allowance ------------------------------------------
  {
    const root = sandbox()
    const strip = stripIn(root)
    const budget = { available: () => false, take: () => { throw new Error('take must not be called when the budget is spent') } }
    const { tool } = build({ strip, budget })
    const result = await tool.execute(draft, { agent: agentFor() })
    check('a spent allowance is refused', result.ok === false && result.code === 'turn-full', JSON.stringify(result))
    check('and the strip is untouched', strip.shortcutsSeen(SESSION).length === 0)

    // The real budget object, driven end to end: two are accepted, the third is
    // not, and `take` only ever runs on a successful write.
    let used = 0
    const liveBudget = { available: () => used < MAX_SAVES_PER_TURN, take: () => { used += 1 } }
    const live = createShortcutTool({ suggestionsFor: () => strip, budget: liveBudget })
    const first = await live.execute({ ...draft, name: 'a' }, { agent: agentFor() })
    const second = await live.execute({ ...draft, name: 'b' }, { agent: agentFor() })
    const third = await live.execute({ ...draft, name: 'c' }, { agent: agentFor() })
    check('two suggestions in one turn are accepted', first.ok === true && second.ok === true, JSON.stringify([first, second]))
    check('the third is refused', third.ok === false && third.code === 'turn-full', JSON.stringify(third))
    check('and exactly two rows exist', strip.shortcutsSeen(SESSION).length === 2, JSON.stringify(strip.shortcutsSeen(SESSION).map(row => row.name)))
  }

  // ---- a strip that is not wired, or that fails -------------------------
  {
    const { tool } = build({ strip: undefined })
    const missing = await tool.execute(draft, { agent: agentFor() })
    check('no strip answers no-strip rather than pretending', missing.ok === false && missing.code === 'no-strip', JSON.stringify(missing))
  }
  {
    const { tool } = build({ strip: { rememberShortcut: () => ({ ok: false, reason: 'the cap is 5' }) } })
    const refused = await tool.execute(draft, { agent: agentFor() })
    check('a strip refusal is reported with its reason', refused.ok === false && refused.code === 'refused' && String(refused.error).includes('cap is 5'), JSON.stringify(refused))
  }
  {
    const { tool } = build({ strip: { rememberShortcut: () => { throw new Error('disk on fire') } } })
    const failedWrite = await tool.execute(draft, { agent: agentFor() })
    check('a throwing strip is a write failure, not a crash', failedWrite.ok === false && failedWrite.code === 'write-failed' && String(failedWrite.error).includes('disk on fire'), JSON.stringify(failedWrite))
  }

  // ---- icons: offered, validated, dropped when unknown ------------------
  {
    const root = sandbox()
    const strip = stripIn(root)
    const tool = createShortcutTool({ suggestionsFor: () => strip })
    await tool.execute({ ...draft, name: 'with-icon', icon: 'search' }, { agent: agentFor() })
    await tool.execute({ ...draft, name: 'bad-icon', icon: 'not-a-real-icon' }, { agent: agentFor() })
    const rows = strip.shortcutsSeen(SESSION)
    const listed = rows.find(row => row.name === 'with-icon')
    const unknown = rows.find(row => row.name === 'bad-icon')
    check('a listed icon is kept', listed?.icon === 'search', JSON.stringify(listed))
    // Dropped, not refused -- and replaced by the kind's default, so the grey
    // cell and the entry it becomes on promotion draw the same glyph. Leaving
    // the field out made the strip draw its fallback and the promoted row draw
    // the kind's icon: the cell changed shape when the person kept it.
    check(
      'an unknown icon is replaced by the kind default',
      unknown !== undefined && unknown.icon === KIND_ICONS.command[0],
      JSON.stringify(unknown),
    )
  }

  // ---- an omitted icon is decided once, not twice -----------------------
  {
    const strip = stripIn(sandbox())
    const tool = createShortcutTool({ suggestionsFor: () => strip })
    await tool.execute({ ...draft, name: 'default-icon' }, { agent: agentFor() })
    const row = strip.shortcutsSeen(SESSION).find(item => item.name === 'default-icon')
    // Left out, the strip draws its fallback and the promoted row draws the
    // kind's icon, so the cell changes glyph at the moment the person keeps it.
    check('an omitted icon is written as the kind default', row?.icon === KIND_ICONS.command[0], JSON.stringify(row))
  }

  // ---- two different reasons for having nowhere to write -----------------
  {
    const tool = createShortcutTool({ userHas: () => false })
    const noSession = await tool.execute(draft, { agent: { id: 'agent-1' } })
    check('an agent without a session id is its own refusal', noSession.code === 'no-session', JSON.stringify(noSession))
    check('and it does not say the strip is missing', noSession.error.includes('no conversation'), noSession.error)
    const unwired = await tool.execute(draft, { agent: agentFor() })
    check('an unwired strip still says the strip is missing', unwired.code === 'no-strip', JSON.stringify(unwired))
  }

  // ---- render text says where the row went ------------------------------
  {
    const { tool } = build()
    const saved = tool.output.render({}, { ok: true, name: '跑测试', kind: 'command', id: 's_1' })[0].text
    check('the saved answer says it is in the grey strip', saved.includes('grey strip'), saved)
    const duplicate = tool.output.render({}, { ok: true, duplicate: true, name: '跑测试', kind: 'command' })[0].text
    check('a duplicate says it was not added twice', duplicate.includes('not added twice'), duplicate)
    const owned = tool.output.render({}, { ok: false, inUserBar: true, name: '跑测试', kind: 'command' })[0].text
    check('an already-owned shortcut names the person\'s card', owned.includes('shortcut card'), owned)
  }
}

await main()

for (const root of roots) rmSync(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}
