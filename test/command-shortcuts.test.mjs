/**
 * Repeating commands, and where a saved shortcut lands.
 *
 * Two claims are under test, and each fails in a way that is invisible from the
 * outside — which is why they need assertions rather than a manual walk-through.
 *
 *   * **A repeated command is spotted in any host, not just this one.** The old
 *     detection was a hardcoded list of tool names (`bash`, `ops_bash`, ...),
 *     and a list always ends one host short. The tests below include names this
 *     workspace has never seen (`run_shell_command`, `execute_script`) carrying
 *     the same argument shapes, and names that look like shells but are not
 *     file tools (`read`, `edit`, `write`) which must stay out.
 *   * **A save lands where the person pointed it, not where the model says.**
 *     A request writes to their card and spends a budget of three; a guess
 *     writes to the conversation's strip and spends a budget of two. Swapping
 *     either destination passes a naive "it was saved" test, so every case
 *     below checks the other list moved by zero.
 *
 * The reminder text itself is tested here too. It is a prompt, so its failure
 * mode is quiet: a sentence that says "you must" turns a judgement into an
 * instruction and nothing in the build complains. The assertions pin the
 * wording, the priority between the two reminders, and the fact that it never
 * grows past its token budget.
 *
 * Every block drives the real classes; none of them reads a private field to
 * confirm what a public one already answers.
 */
import {
  REPEAT_THRESHOLD,
  TranscriptStore,
  isCommandCall,
  normalizeCommand,
  scriptNameOf,
  wantsShortcut,
} from '../packages/ui-evolve/lib/transcript.js'
import {
  MAX_SAVES_PER_TURN,
  MAX_USER_SAVES_PER_TURN,
  createShortcutTool,
  shortcutHint,
} from '../packages/ui-evolve/lib/quick-actions-tool.js'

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

/** A human message, as the host shapes it: the text hangs off `data.content`. */
const human = (text) => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })

/** A tool call, with its arguments serialised the way a session file holds them. */
const call = (name, args, id) => ({ type: 'tool/call', data: { name, arguments: JSON.stringify(args), callId: id } })

/** A turn end. `kind` is what the host says happened to the turn. */
const endTurn = (kind) => ({ type: 'turn/end', data: { reason: { kind: kind ?? 'completed' } } })

/**
 * A store with one open turn and the given calls in it.
 *
 * The calls are numbered here rather than at each call site so a test that
 * forgets an id still produces a valid event sequence.
 */
function running(calls, asked = 'fix the build') {
  const store = new TranscriptStore()
  store.record('a', human(asked))
  calls.forEach(([name, args], index) => store.record('a', call(name, args, `c${index}`)))
  return store
}

// ---------------------------------------------------------------------------
// Is this a command call at all?
// ---------------------------------------------------------------------------

// Argument shape first, name second. The first four rows are hosts this
// workspace does not run on; they exist so a future build cannot quietly fall
// back to "we only recognise bash".
{
  const rows = [
    ['bash', { command: 'npm test' }, true],
    ['ops_bash', { command: 'ls -la' }, true],
    ['run_shell_command', { command: 'make all' }, true],
    ['execute_script', { script: 'build.mjs' }, true],
    ['run_command', { cmd: 'git status' }, true],
    // A bare string instead of an object: the name is the only signal here.
    ['pwsh', 'Get-ChildItem', true],
    ['shell', { command: 'echo hi' }, true],
    // File tools, which share no argument key with a command and no name token.
    ['write', { path: 'a.md', content: 'x' }, false],
    ['edit', { path: 'a.md', old_string: 'x', new_string: 'y' }, false],
    ['read', { path: 'a.md' }, false],
    ['present', { files: [{ path: 'a.md' }] }, false],
    ['create_shortcut', { kind: 'command', name: 'Gate', value: 'npm test' }, false],
    // A tool whose name says nothing about shells. This is the row that proves
    // the decision is made from the arguments: with the name alone, both of
    // these would be invisible, and a host that names its tool freely is the
    // case the whole shape-first rule exists for.
    ['do_it', { command: 'make all' }, true],
    ['apply', { cmd: 'git status' }, true]
  ]
  for (const [name, args, expected] of rows) {
    const raw = typeof args === 'string' ? args : JSON.stringify(args)
    check(
      `${name} is ${expected ? '' : 'not '}a command call`,
      isCommandCall(name, raw) === expected,
      `got ${isCommandCall(name, raw)}`,
    )
  }
  // The name is only the fallback, so a shell-named call whose arguments carry
  // no command is still a command call -- it simply contributes no command, and
  // therefore no repetition. That is the property `noteCall` relies on.
  check('a shell-named call with no readable command is still a command call', isCommandCall('bash', '{}') === true)
  check('and a file tool with no arguments is not', isCommandCall('write', undefined) === false)
}

// ---------------------------------------------------------------------------
// Two runs of one command have to produce one key
// ---------------------------------------------------------------------------

{
  check('whitespace is folded', normalizeCommand('npm   run\tgate:fast') === 'npm run gate:fast', normalizeCommand('npm   run\tgate:fast'))
  check('outer whitespace is dropped', normalizeCommand('  npm test  ') === 'npm test', normalizeCommand('  npm test  '))
  check('a trailing semicolon is punctuation', normalizeCommand('npm test;') === 'npm test', normalizeCommand('npm test;'))
  check('a trailing and-chain is punctuation too', normalizeCommand('npm test &&') === 'npm test', normalizeCommand('npm test &&'))
  check('both trailing at once still folds', normalizeCommand('npm test && ;') === 'npm test', normalizeCommand('npm test && ;'))
  // `&` alone backgrounds the command; it is not punctuation and must survive,
  // or `sleep 1 &` and `sleep 1` would be counted as one command.
  check('a background ampersand is not stripped', normalizeCommand('sleep 1 &') === 'sleep 1 &', normalizeCommand('sleep 1 &'))
  // A wrapped line and a single line are the same command; a different package
  // manager verb is not, and the tests say so rather than leaving it to chance.
  check('an alias is a different command', normalizeCommand('npm run test') !== normalizeCommand('npm test'))
}

// ---------------------------------------------------------------------------
// The script a command runs
// ---------------------------------------------------------------------------

{
  check('a script is found behind its runner', scriptNameOf('node tools/build.mjs --a') === 'build.mjs', String(scriptNameOf('node tools/build.mjs --a')))
  check('a relative script is found', scriptNameOf('./run.sh -x') === 'run.sh', String(scriptNameOf('./run.sh -x')))
  check('a python file counts', scriptNameOf('python scripts/check.py') === 'check.py', String(scriptNameOf('python scripts/check.py')))
  check('a package script is not a file', scriptNameOf('npm run build') === undefined, String(scriptNameOf('npm run build')))
  // `node -e '...'` runs an expression, not a file: counting it would make
  // every one-liner look like a repeat of the same script.
  check('an inline expression is not a script', scriptNameOf('node -e 1') === undefined, String(scriptNameOf('node -e 1')))
}

// ---------------------------------------------------------------------------
// The threshold, and the one sentence it feeds
// ---------------------------------------------------------------------------

{
  const once = running([['bash', { command: 'npm test' }]])
  check('one run is not a repetition', once.view('a').repeats === undefined, JSON.stringify(once.view('a').repeats))

  const twice = running([['bash', { command: 'npm test' }], ['bash', { command: 'npm  test;' }]])
  const repeat = twice.view('a').repeats
  check('two runs of one command are', repeat !== undefined && repeat.kind === 'command', JSON.stringify(repeat))
  check('and the count is the count', repeat?.count === 2, String(repeat?.count))
  check('and the text is the normalized command', repeat?.text === 'npm test', String(repeat?.text))
  check('the threshold is two', REPEAT_THRESHOLD === 2, String(REPEAT_THRESHOLD))
}

{
  // Same script, different arguments: the command key differs, the script key
  // does not, and the script is what the model is told about.
  const store = running([
    ['bash', { command: 'node tools/build.mjs --watch' }],
    ['bash', { command: 'node tools/build.mjs --once' }],
  ])
  const repeat = store.view('a').repeats
  check('a script run with two argument sets is a repetition', repeat?.kind === 'script', JSON.stringify(repeat))
  check('and it is named by its basename', repeat?.text === 'build.mjs', String(repeat?.text))
  check('and the count is the runs', repeat?.count === 2, String(repeat?.count))
}

{
  // The command is the more specific claim, so it wins over the script even
  // when the script has more runs behind it.
  const store = running([
    ['bash', { command: 'node a.mjs --x' }],
    ['bash', { command: 'node a.mjs --x' }],
    ['bash', { command: 'node a.mjs --y' }],
  ])
  check('a repeated command outranks a repeated script', store.view('a').repeats?.kind === 'command', JSON.stringify(store.view('a').repeats))
}

// ---------------------------------------------------------------------------
// Long commands are still two commands
// ---------------------------------------------------------------------------

{
  // The key used to be cut at 120 characters. Two different commands sharing
  // that prefix then counted as one run twice, and the reminder quoted a
  // command cut mid-token. The flags here name no script, so the only thing
  // under test is the command key itself.
  const longPrefix = 'run ' + '--flag '.repeat(20)
  const store = running([
    ['bash', { command: `${longPrefix}--suite=a` }],
    ['bash', { command: `${longPrefix}--suite=b` }],
  ])
  check('the fixture really is past the old cut', longPrefix.length > 120, String(longPrefix.length))
  check('two long commands sharing a prefix are not one repetition', store.view('a').repeats === undefined, JSON.stringify(store.view('a').repeats))

  // The other half of the same defect: a script whose path sat past the cut was
  // invisible, so a real repetition was reported as nothing at all.
  const build = (arg) => `cd /f/repo && node --experimental-vm-modules --no-warnings --trace-warnings --trace-gc --max-old-space-size=4096 --trace-deprecation tools/build.mjs --${arg}`
  check('the fixture puts the script past the old cut', build('one').indexOf('build.mjs') > 120, String(build('one').indexOf('build.mjs')))
  const scripts = running([['bash', { command: build('one') }], ['bash', { command: build('two') }]])
  const repeat = scripts.view('a').repeats
  check('a script past the old cut is still seen', repeat?.kind === 'script' && repeat?.text === 'build.mjs', JSON.stringify(repeat))
}

// ---------------------------------------------------------------------------
// One reminder per turn, and it says the same thing every time it is asked
// ---------------------------------------------------------------------------

{
  const store = running([
    ['bash', { command: 'npm test' }],
    ['bash', { command: 'npm test' }],
  ])
  const view = store.view('a')
  const first = shortcutHint({ repeat: view.repeats, declared: [] })
  // A third run must not change a single byte: the text is rendered on every
  // step, so a count that keeps climbing would rewrite the prompt each time and
  // break the host's prefix cache along with the "at most once" promise.
  store.record('a', call('bash', { command: 'npm test' }, 'c9'))
  const third = shortcutHint({ repeat: store.view('a').repeats, declared: [] })
  check('the reminder is byte-identical after a third run', first === third, `\n${first}\n---\n${third}`)
  check('and it still reports the count the counter saw', first.includes('more than once'), first)
}

{
  // The same property for the script branch, which is the one that could drift:
  // every extra run raises the counter behind the sentence.
  const store = running([
    ['bash', { command: 'node a.mjs --one' }],
    ['bash', { command: 'node a.mjs --two' }],
  ])
  const second = shortcutHint({ repeat: store.view('a').repeats, declared: [] })
  store.record('a', call('bash', { command: 'node a.mjs --three' }, 'c7'))
  const third = shortcutHint({ repeat: store.view('a').repeats, declared: [] })
  check('a script reminder is byte-identical after a third run', second === third, `\n${second}\n---\n${third}`)
}

{
  // A finished turn keeps its counts beside its commands: `view().current` still
  // describes the turn that just ended, and a `repeats` that forgot them would
  // disagree with the command list next to it. The next turn clears both.
  const store = running([['bash', { command: 'npm test' }], ['bash', { command: 'npm test' }]])
  store.record('a', endTurn())
  store.record('a', human('next thing'))
  check('a new turn starts with no repetition', store.view('a').repeats === undefined, JSON.stringify(store.view('a').repeats))

  // An interrupted turn is the other case, and the one worth pinning: the host
  // abandoned it, so nothing it ran is evidence for anything. Its commands go,
  // and its counts have to go with them -- a `repeats` left behind would point
  // the next reminder at a command this conversation never finished running.
  const aborted = running([['bash', { command: 'npm test' }], ['bash', { command: 'npm test' }]])
  aborted.record('a', endTurn('aborted'))
  check('an interrupted turn leaves no repetition', aborted.view('a').repeats === undefined, JSON.stringify(aborted.view('a').repeats))
  check('and no commands either', aborted.view('a').current.commands.length === 0, JSON.stringify(aborted.view('a').current.commands))
}

// ---------------------------------------------------------------------------
// What the reminder says
// ---------------------------------------------------------------------------

{
  const repeat = { kind: 'command', text: 'npm run gate:fast', count: 2 }
  const text = shortcutHint({ repeat, declared: [] })
  check('a command reminder quotes the command', text.includes('`npm run gate:fast`'), text)
  check('and says it ran more than once', text.includes('more than once'), text)
  check('and names the strip as the destination', text.includes("conversation's grey strip"), text)

  const scripted = shortcutHint({ repeat: { kind: 'script', text: 'build.mjs', count: 3 }, declared: [] })
  check('a script reminder names the script', scripted.includes('`build.mjs`'), scripted)
  // No number in the sentence, for both kinds. It is re-rendered on every step,
  // so a count that climbs would rewrite the prompt mid-turn and break the one
  // property the sentence has to have. "more than once" stays true however many
  // times the script runs.
  check('and states no count', /[0-9]+ times/.test(scripted) === false, scripted)

  // The wording constraints, pinned because they are the whole design: the
  // reminder is evidence, not an instruction, and the default it recommends is
  // to save nothing.
  for (const sample of [text, scripted]) {
    check('no imperative appears', /\b(?:must|always|mandatory|required to)\b/i.test(sample) === false, sample)
    check('the default is "not worth keeping"', sample.includes('most of them are not worth keeping'), sample)
    check('the decision is left to the model', sample.includes('only if the person would plausibly reach for it again'), sample)
    // ~4 characters per token is a deliberate over-estimate for English prose,
    // so 480 characters is a ceiling any honest reading of "120 tokens" agrees
    // with. The sentence sits near 330.
    check('the reminder fits its token budget', sample.length <= 480, `${sample.length} chars`)
  }
}

{
  // Priority. Each earlier condition silences the later ones, and the ordering
  // is the difference between one reminder and a paragraph.
  const repeat = { kind: 'command', text: 'npm test', count: 2 }
  check('a strip that already has a row says nothing', shortcutHint({ suggested: true, repeat, declared: ['a.md'] }) === '')
  check('a person who already asked says nothing', shortcutHint({ asked: true, repeat, declared: ['a.md'] }) === '')
  check('a repetition outranks a delivery', shortcutHint({ repeat, declared: ['a.md'] }).includes('more than once'))
  check('with neither, the delivery reminder stands', shortcutHint({ declared: ['a.md'] }).includes('This turn delivered a.md'))
  check('and an empty turn says nothing', shortcutHint({}) === '')
}

{
  const one = shortcutHint({ declared: ['F:/repo/a.md'] })
  check('a delivery reminder names the file, not the path', one.includes('delivered a.md'), one)
  // The paths stored in a session document are canonicalised to backslashes on
  // Windows, so a `/`-only split leaks the whole absolute path into the prompt
  // on the platform this repository is developed on.
  // Built from a character code on purpose: a literal backslash has to
  // survive three layers of tooling (shell, this file, the assertion) and
  // the first attempt at it did not.
  const sep = String.fromCharCode(92)
  const windows = shortcutHint({ declared: [`F:${sep}repo${sep}docs${sep}a.md`] })
  check('a Windows path is reduced to its file name', windows.includes('delivered a.md'), windows)
  const many = shortcutHint({ declared: ['a.md', 'b.md', 'c.md', 'd.md'] })
  check('four declared files are summarised', many.includes('a.md, b.md and 2 more'), many)
  const two = shortcutHint({ declared: ['a.md', 'b.md'] })
  check('two are joined with "and"', two.includes('delivered a.md and b.md'), two)
}

// ---------------------------------------------------------------------------
// Did the person ask for a shortcut?
// ---------------------------------------------------------------------------

{
  const rows = [
    ['把这个存成快捷方式', true],
    ['帮我加个快捷方式', true],
    ['把这条命令做成快捷方式', true],
    ['save this as a shortcut', true],
    ['create a quick action for the gate', true],
    // Questions and refusals: the same verb and object, and the opposite
    // meaning. These are the rows that keep the person's own list clean.
    ['不要加快捷方式', false],
    ['这个怎么加快捷方式', false],
    ['how do I add a shortcut', false],
    ['不用存成快捷方式', false],
    ['打开快捷方式', false],
    // A how-question that names the command it asks about. The old 10-char
    // window let it through because the command itself sat between the
    // interrogative and the verb.
    ['怎么把 npm test 存成快捷方式', false],
    // ... and the other side of the same coin: a refusal in an earlier
    // clause must not veto a request in this one. The comma ends the clause.
    ['不用查了，把 npm test 存成快捷方式', true],
    ['随便看看', false],
    ['', false]
  ]
  for (const [text, expected] of rows) {
    check(`"${text}" ${expected ? 'asks' : "doesn't ask"} for a shortcut`, wantsShortcut(text) === expected, `got ${wantsShortcut(text)}`)
  }
}

// ---------------------------------------------------------------------------
// Where the save lands
// ---------------------------------------------------------------------------

/** A strip that records what reached it. */
function stripRecorder(answer) {
  const written = []
  const strip = {
    async rememberShortcut(sessionId, draft) {
      written.push({ sessionId, draft })
      return answer === undefined ? { ok: true, item: { id: `s_${written.length}`, ...draft } } : answer
    }
  }
  return { written, strip }
}

/** A per-turn allowance with the same contract the plugin passes in. */
function allowance(cap) {
  const counts = new Map()
  return {
    counts,
    api: {
      available(agentId) {
        return (counts.get(agentId) ?? 0) < cap
      },
      take(agentId) {
        counts.set(agentId, (counts.get(agentId) ?? 0) + 1)
      }
    }
  }
}

const agent = { id: 'ag-1', session: { id: 'session-abc' } }
const draft = { kind: 'command', name: 'Gate', value: 'npm run gate:fast' }

function toolFor({ asked, strip, userSave, budget, userBudget }) {
  return createShortcutTool({
    suggestionsFor: strip === undefined ? () => undefined : () => strip,
    userHas: () => false,
    budget: budget ?? allowance(MAX_SAVES_PER_TURN).api,
    userBudget: userBudget ?? allowance(MAX_USER_SAVES_PER_TURN).api,
    askedForShortcut: () => asked === true,
    userSave: userSave ?? (async () => ({ ok: true, item: { id: 'qa_1', ...draft } })),
    onChange: () => {}
  })
}

async function main() {
  {
    // Asked for: their card, and the strip is not touched.
    const { written, strip } = stripRecorder()
    const saves = []
    const budget = allowance(MAX_SAVES_PER_TURN)
    const userBudget = allowance(MAX_USER_SAVES_PER_TURN)
    const tool = toolFor({
      asked: true,
      strip,
      budget: budget.api,
      userBudget: userBudget.api,
      userSave: async (input) => {
        saves.push(input)
        return { ok: true, item: { id: 'qa_1', ...input } }
      }
    })
    const answer = await tool.execute(draft, { agent })
    check('an asked-for shortcut is saved', answer.ok === true, JSON.stringify(answer))
    check('and it says so', answer.target === 'user', String(answer.target))
    check('and it reached the person\'s card', saves.length === 1, String(saves.length))
    check('and the strip did not move', written.length === 0, String(written.length))
    check('and it spent the request budget', (userBudget.counts.get('ag-1') ?? 0) === 1, String(userBudget.counts.get('ag-1')))
    check('and not the suggestion budget', (budget.counts.get('ag-1') ?? 0) === 0, String(budget.counts.get('ag-1')))
  }

  {
    // Not asked for: the strip, and their card is not touched.
    const { written, strip } = stripRecorder()
    const saves = []
    const budget = allowance(MAX_SAVES_PER_TURN)
    const userBudget = allowance(MAX_USER_SAVES_PER_TURN)
    const tool = toolFor({
      asked: false,
      strip,
      budget: budget.api,
      userBudget: userBudget.api,
      userSave: async (input) => {
        saves.push(input)
        return { ok: true, item: input }
      }
    })
    const answer = await tool.execute(draft, { agent })
    check('an unasked suggestion goes to the strip', answer.target === 'strip', String(answer.target))
    check('and it reached the strip', written.length === 1, String(written.length))
    check('and the person\'s card did not move', saves.length === 0, String(saves.length))
    check('and it spent the suggestion budget', (budget.counts.get('ag-1') ?? 0) === 1, String(budget.counts.get('ag-1')))
    check('and not the request budget', (userBudget.counts.get('ag-1') ?? 0) === 0, String(userBudget.counts.get('ag-1')))
  }

  {
    // The two allowances are independent: a turn can spend both.
    const { strip } = stripRecorder()
    const budget = allowance(MAX_SAVES_PER_TURN)
    const userBudget = allowance(MAX_USER_SAVES_PER_TURN)
    const tool = toolFor({ asked: true, strip, budget: budget.api, userBudget: userBudget.api })
    await tool.execute(draft, { agent })
    const unasked = toolFor({ asked: false, strip, budget: budget.api, userBudget: userBudget.api })
    const answer = await unasked.execute({ ...draft, name: 'Other' }, { agent })
    check('one turn can fill both budgets', answer.ok === true, JSON.stringify(answer))
    check('and each was spent once', (budget.counts.get('ag-1') ?? 0) === 1 && (userBudget.counts.get('ag-1') ?? 0) === 1, JSON.stringify([...budget.counts, ...userBudget.counts]))
  }

  {
    // The caps themselves, as literals as well as behaviour: a test that loops
    // `MAX + 1` times follows the constant wherever it goes, so it would pass
    // with both budgets set to one.
    check('the strip allowance is two', MAX_SAVES_PER_TURN === 2, String(MAX_SAVES_PER_TURN))
    check('the request allowance is three', MAX_USER_SAVES_PER_TURN === 3, String(MAX_USER_SAVES_PER_TURN))
  }

  {
    // The caps themselves: three requests, two suggestions.
    const { strip } = stripRecorder()
    const tool = toolFor({ asked: true, strip })
    const answers = []
    for (let index = 0; index < MAX_USER_SAVES_PER_TURN + 1; index += 1) {
      answers.push(await tool.execute({ ...draft, name: `N${index}` }, { agent }))
    }
    check('the request allowance holds three', answers.slice(0, MAX_USER_SAVES_PER_TURN).every((answer) => answer.ok === true), JSON.stringify(answers.map((answer) => answer.ok)))
    check('and refuses the fourth', answers[MAX_USER_SAVES_PER_TURN]?.code === 'user-turn-full', JSON.stringify(answers[MAX_USER_SAVES_PER_TURN]))

    const stripBudget = allowance(MAX_SAVES_PER_TURN)
    const requestBudget = allowance(MAX_USER_SAVES_PER_TURN)
    const stripTool = toolFor({ asked: false, strip, budget: stripBudget.api, userBudget: requestBudget.api })
    const stripAnswers = []
    for (let index = 0; index < MAX_SAVES_PER_TURN + 1; index += 1) {
      stripAnswers.push(await stripTool.execute({ ...draft, name: `S${index}` }, { agent }))
    }
    check('the suggestion allowance holds two', stripAnswers.slice(0, MAX_SAVES_PER_TURN).every((answer) => answer.ok === true), JSON.stringify(stripAnswers.map((answer) => answer.ok)))
    check('and refuses the third', stripAnswers[MAX_SAVES_PER_TURN]?.code === 'turn-full', JSON.stringify(stripAnswers[MAX_SAVES_PER_TURN]))
    check('and each accepted one went to the strip', stripAnswers.slice(0, MAX_SAVES_PER_TURN).every((answer) => answer.target === 'strip'), JSON.stringify(stripAnswers.map((answer) => answer.target)))
    // The one assertion this block was missing: a strip save must not touch the
    // request allowance. It reads zero here because the tool that ran above
    // spent its own two, and these counters are separate objects.
    check('and none of them spent the request allowance', (requestBudget.counts.get('ag-1') ?? 0) === 0, String(requestBudget.counts.get('ag-1')))
  }

  {
    // A duplicate is answered with the row that already exists: nothing was
    // added, so nothing may be charged. Charging would let a model burn its
    // whole turn by repeating one suggestion.
    const { strip } = stripRecorder({ ok: true, duplicate: true, item: { id: 's_old', ...draft } })
    const budget = allowance(MAX_SAVES_PER_TURN)
    const tool = toolFor({ asked: false, strip, budget: budget.api })
    const answer = await tool.execute(draft, { agent })
    check('a duplicate suggestion is reported as one', answer.duplicate === true, JSON.stringify(answer))
    check('and costs no allowance', (budget.counts.get('ag-1') ?? 0) === 0, String(budget.counts.get('ag-1')))

    const userBudget = allowance(MAX_USER_SAVES_PER_TURN)
    const userTool = toolFor({
      asked: true,
      strip,
      userBudget: userBudget.api,
      userSave: async () => ({ ok: true, duplicate: true, item: { id: 'qa_old', ...draft } })
    })
    const userAnswer = await userTool.execute(draft, { agent })
    check('a duplicate request is reported as one', userAnswer.duplicate === true, JSON.stringify(userAnswer))
    check('and costs no request allowance', (userBudget.counts.get('ag-1') ?? 0) === 0, String(userBudget.counts.get('ag-1')))
  }

  {
    // A refusal from their card is a refusal, not a silent success: the render
    // below says where it went, so "went nowhere" has to be a different answer.
    const { strip } = stripRecorder()
    const tool = toolFor({ asked: true, strip, userSave: async () => ({ ok: false, reason: 'this list already holds 19 entries' }) })
    const answer = await tool.execute(draft, { agent })
    check('a refused request fails', answer.ok === false, JSON.stringify(answer))
    check('and says why', answer.code === 'user-refused' && answer.error.includes('19 entries'), JSON.stringify(answer))
  }

  {
    // The render is what the person reads, so it has to name the list the
    // shortcut actually landed in.
    const tool = toolFor({ asked: true, strip: stripRecorder().strip })
    const toUser = tool.output.render({}, { ok: true, target: 'user', name: 'Gate', kind: 'command' })[0].text
    check('a saved-to-card answer says so', toUser.includes("person's own shortcut card"), toUser)
    const toStrip = tool.output.render({}, { ok: true, target: 'strip', name: 'Gate', kind: 'command' })[0].text
    check('a suggested answer names the grey strip', toStrip.includes('grey strip'), toStrip)
    const already = tool.output.render({}, { ok: true, target: 'user', duplicate: true, name: 'Gate' })[0].text
    check('and a duplicate says nothing was added', already.includes('already in the person\'s shortcut card'), already)
    check('the description states the rule', tool.description.includes('whether the person asked for it in their own words'), tool.description)
    check('and it mentions both destinations', tool.description.includes('own shortcut card') && tool.description.includes('grey strip'), tool.description)
  }
}

await main()

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`  ✗ ${failure}`)
  process.exit(1)
}
