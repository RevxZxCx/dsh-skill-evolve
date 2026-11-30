/**
 * `create_shortcut` — the tool the model uses to save a shortcut.
 *
 * Three things are worth testing here and they are all about what the tool
 * refuses, not what it saves: every refusal is a place where the model would
 * otherwise be told "saved" about something that is not in the file.
 *
 * 1. The schema the model reads. A `kind` enum is not decoration — it is the
 *    difference between a model choosing "shell" and being refused afterwards.
 * 2. The scope decision. "project" with no workspace must fail loudly; the
 *    alternative is a shortcut saved into a bucket nothing will ever read.
 * 3. The store is the only writer. A tool that validated on its own would be a
 *    second copy of the rules, and the copy that is wrong is always the second.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createQuickActions, KINDS, MAX_NAME } from '../packages/ui-evolve/lib/quick-actions.js'
import { createShortcutTool } from '../packages/ui-evolve/lib/quick-actions-tool.js'

let passed = 0
let failed = 0

function check(label, condition, detail) {
  if (condition === true) {
    passed += 1
    return
  }
  failed += 1
  console.log(`FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

const roots = []

function makeRoot(prefix) {
  const root = mkdtempSync(join(tmpdir(), `${prefix}-`))
  roots.push(root)
  return root
}

function build(overrides = {}) {
  const root = overrides.root ?? makeRoot('quick-tool')
  const store = createQuickActions({ root })
  const calls = []
  const tool = createShortcutTool({
    store: () => (overrides.noStore === true ? undefined : store),
    cwdFor: (agent) => agent?.session?.header?.cwd ?? '',
    onChange: (agentId) => calls.push(agentId),
    ...overrides.tool
  })
  return { root, store, tool, calls }
}

/** The `exec` the host hands a tool: an agent whose session carries the cwd. */
function agentAt(cwd, id = 'a', sessionId = 'session-4f2a9c1e-0000-4a00-8000-000000000001') {
  return { id, session: { id: sessionId, header: { cwd } } }
}

async function main() {
  // ---- the schema the model reads -------------------------------------
  {
    const { tool } = build()
    const schema = tool.parameters
    check('the tool is named create_shortcut', tool.name === 'create_shortcut', tool.name)
    check(
      'every kind is offered in the schema',
      Array.isArray(schema.properties.kind.enum) && schema.properties.kind.enum.join(',') === KINDS.join(','),
      JSON.stringify(schema.properties.kind.enum)
    )
    check(
      'name is capped in the schema, not only in execute',
      schema.properties.name.maxLength === MAX_NAME,
      String(schema.properties.name.maxLength)
    )
    check(
      'value, kind and name are required',
      schema.required.join(',') === 'kind,name,value',
      schema.required.join(',')
    )
    check(
      'scope offers exactly the two buckets',
      schema.properties.scope.enum.join(',') === 'global,project',
      JSON.stringify(schema.properties.scope.enum)
    )
  }

  // ---- the happy path --------------------------------------------------
  {
    const { store, tool, calls } = build()
    const answer = await tool.execute(
      { kind: 'command', name: '全量门禁', value: '/gate', scope: 'project', icon: 'shield' },
      { agent: agentAt('F:/work/app') }
    )
    check('a valid project shortcut is saved', answer.ok === true, JSON.stringify(answer))
    check('the answer names the shortcut', answer.name === '全量门禁', answer.name)
    check('the answer says which scope it landed in', answer.scope === 'project', answer.scope)
    check('the panel is told to redraw', calls.length === 1 && calls[0] === 'a', JSON.stringify(calls))
    const document = await store.read()
    check('it is really in the file', document.items.length === 1, String(document.items.length))
    check('with the icon the model asked for', document.items[0].icon === 'shield', document.items[0].icon)
    check('and the workspace key of the asking session', typeof document.items[0].projectKey === 'string' && document.items[0].projectKey.length > 0, String(document.items[0].projectKey))
  }

  // ---- a global shortcut -------------------------------------------------
  {
    const { store, tool } = build()
    const answer = await tool.execute(
      { kind: 'prompt', name: '写周报', value: '把这周的提交整理成周报', scope: 'global' },
      { agent: agentAt('F:/work/app') }
    )
    check('a global shortcut is saved', answer.ok === true, JSON.stringify(answer))
    const document = await store.read()
    check('it carries no workspace key', document.items[0].projectKey === undefined, String(document.items[0].projectKey))
    check(
      'and it is visible from any workspace',
      (await store.list('all', 'F:/elsewhere/x', 'b')).length === 1,
      String((await store.list('all', 'F:/elsewhere/x', 'b')).length)
    )
  }

  // ---- what it refuses ---------------------------------------------------
  {
    const { store, tool } = build()
    const before = (await store.read()).items.length

    const noStore = await createShortcutTool({ store: () => undefined }).execute(
      { kind: 'command', name: 'x', value: '/x', scope: 'global' },
      { agent: agentAt('F:/work/app') }
    )
    check('no store is a refusal, not a crash', noStore.ok === false && noStore.code === 'no-store', JSON.stringify(noStore))

    const badKind = await tool.execute(
      { kind: 'shell', name: 'x', value: 'ls', scope: 'global' },
      { agent: agentAt('F:/work/app') }
    )
    check('an unknown kind is refused before the store sees it', badKind.ok === false && badKind.code === 'bad-kind', JSON.stringify(badKind))

    const noName = await tool.execute(
      { kind: 'command', name: '   ', value: '/x', scope: 'global' },
      { agent: agentAt('F:/work/app') }
    )
    check('a whitespace-only name is refused', noName.ok === false && noName.code === 'no-name', JSON.stringify(noName))

    const noValue = await tool.execute(
      { kind: 'command', name: 'x', scope: 'global' },
      { agent: agentAt('F:/work/app') }
    )
    check('a missing value is refused', noValue.ok === false && noValue.code === 'no-value', JSON.stringify(noValue))

    const noWorkspace = await tool.execute(
      { kind: 'command', name: 'x', value: '/x', scope: 'project' },
      { agent: { id: 'a' } }
    )
    check(
      'a project shortcut with no workspace is refused',
      noWorkspace.ok === false && noWorkspace.code === 'no-workspace',
      JSON.stringify(noWorkspace)
    )

    // The store's own rules still fire through the tool: a command that does not
    // start with "/" is the store's business, and the tool must carry its reason
    // through rather than invent one.
    const refusedByStore = await tool.execute(
      { kind: 'web', name: 'x', value: '不是网址', scope: 'global' },
      { agent: agentAt('F:/work/app') }
    )
    check(
      'a store refusal comes back as refused with the store reason',
      refusedByStore.ok === false && refusedByStore.code === 'refused' && /http/i.test(String(refusedByStore.error)),
      JSON.stringify(refusedByStore)
    )

    const after = (await store.read()).items.length
    check('nothing was written by any of the refusals', after === before, `${before} -> ${after}`)
  }

  // ---- saving the same thing twice -------------------------------------
  {
    const { store, tool } = build()
    const first = await tool.execute(
      { kind: 'command', name: '测试', value: '/test', scope: 'global' },
      { agent: agentAt('F:/work/app') }
    )
    const second = await tool.execute(
      { kind: 'command', name: '测试', value: '/test-all', scope: 'global' },
      { agent: agentAt('F:/work/app') }
    )
    check('the first save is not a duplicate', first.duplicate === false, String(first.duplicate))
    check('the second save is reported as a duplicate', second.duplicate === true, JSON.stringify(second))
    const document = await store.read()
    check('and the existing entry was not overwritten', document.items.length === 1 && document.items[0].value === '/test', JSON.stringify(document.items))
  }

  // ---- the rendered text tells the model what happened -------------------
  {
    const { tool } = build()
    const okText = tool.output.render({}, { ok: true, duplicate: false, name: '全量门禁', kind: 'command', scope: 'project' })
    check('a save is described as a save', /Saved/.test(okText[0].text) && /全量门禁/.test(okText[0].text), okText[0].text)
    const dupText = tool.output.render({}, { ok: true, duplicate: true, name: '测试', kind: 'command', scope: 'global' })
    check('a duplicate says nothing changed', /already saved/.test(dupText[0].text) && /nothing was changed/.test(dupText[0].text), dupText[0].text)
    const failText = tool.output.render({}, { ok: false, code: 'refused', error: 'a web shortcut must be an http or https address' })
    check('a refusal carries the code and the reason', /refused/.test(failText[0].text) && /http/.test(failText[0].text), failText[0].text)
  }

  // ---- the owner the card's "this session" filter asks with --------------
  {
    const { root, tool, store } = build()
    const owner = 'session-7c1e3b40-1111-4b22-9333-444455556666'
    const saved = await tool.execute(
      { kind: 'prompt', name: 'owner', value: '把这次的重构图写成一份交接', scope: 'project' },
      { agent: agentAt('F:/work/app', 'a', owner) }
    )
    check('a shortcut saved by the model is accepted', saved?.ok === true, JSON.stringify(saved))
    const mine = await store.list('session', 'F:/work/app', owner)
    check('and it belongs to the conversation that made it', mine.length === 1 && mine[0]?.name === 'owner', JSON.stringify(mine.map((item) => item.name)))
    const other = await store.list('session', 'F:/work/app', 'session-7c1e3b40-9999-4b22-9333-444455556666')
    check('while a different conversation does not see it', other.length === 0, JSON.stringify(other.map((item) => item.name)))
    // A resumed conversation can hand the tool an agent whose session id is
    // missing. The shortcut still saves; it simply belongs to no conversation.
    const loose = await tool.execute(
      { kind: 'prompt', name: 'loose', value: '这条没有会话归属，只应出现在工作区视图', scope: 'project' },
      { agent: { id: 'a', session: { header: { cwd: 'F:/work/app' } } } }
    )
    check('a tool call without a session id still saves', loose?.ok === true, JSON.stringify(loose))
    const afterLoose = await store.list('session', 'F:/work/app', owner)
    check('and it is not filed under anyone else', afterLoose.length === 1 && afterLoose[0]?.name === 'owner', JSON.stringify(afterLoose.map((item) => item.name)))
    check('a session id that is not a host session id is dropped, not stored', loose?.item?.sessionId === undefined, JSON.stringify(loose?.item?.sessionId))
    rmSync(root, { recursive: true, force: true })
  }

  for (const root of roots) rmSync(root, { recursive: true, force: true })
  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

await main()
