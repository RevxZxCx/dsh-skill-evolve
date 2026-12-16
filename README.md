# dsh-evolve

A suite of DeepSeek Harness plugins that watch a session and explain it back: one
that learns skills from what the session did, and one that shows the person what
just happened. They are separate plugins on purpose — either one works alone, and
the pair is better than either.

| Package | What it is | npm |
|---|---|---|
| [`packages/core`](packages/core) | Shared machinery: the candidate queue, the evidence gate, the skill file format, the lifecycle counters, the ledger. No host plugin, no `apply()`. | `@revxz/dsh-evolve-core` |
| [`packages/skill-evolve`](packages/skill-evolve) | Detects a repeated procedure or a finished turn worth remembering, proposes a skill, verifies the evidence, ages it out when it stops helping. | `@revxz/dsh-skill-evolve` |
| [`packages/ui-evolve`](packages/ui-evolve) | Five unified native `SessionPanel` spotlight sections (workbench, subagents, background jobs, files, skills & MCP), the candidate review dialog, and panel settings. | `@revxz/dsh-ui-evolve` |
| [`packages/mcp-evolve`](packages/mcp-evolve) | A reserved placeholder. `apply()` throws on purpose — see below. | `@revxz/dsh-mcp-evolve` |

## Why they are separate

The panel started inside the skill plugin, because the first thing it showed was
the candidate queue. Then the cards grew into a general "what just happened"
surface — files changed, MCP tools touched, the previous turn summarised — and
that has nothing to do with skill evolution. Keeping them in one package meant a
person who wanted the cards had to install a skill-learning engine, and a person
who wanted the engine got a bundled client bundle they never asked for.

The split is by **feature, not by layer**. `ui-evolve` is not the "front end" of
`skill-evolve`: it reads the host's own session events, owns its own transcript
bookkeeping and its own ten configuration keys, and renders from data it collected
itself. The only thing it borrows is the candidate queue, and it borrows that at
runtime.

That borrow is a cordis service, published and consumed without a compile-time
dependency:

```js
// packages/skill-evolve/lib/index.js
ctx.provide('skillEvolve', { listCandidates, pendingCandidates, approveCandidate,
                             discardCandidate, isOwned, requestProposal })

// packages/ui-evolve/lib/index.js
function skillHalf() {
  const half = service('skillEvolve')   // service() goes through ctx.get
  return half !== null && typeof half === 'object' ? half : undefined
}
```

Every route that needs the queue treats its absence as `unavailable` rather than
as an error, which is why the panel's **Suggest** button is *absent* rather than
*broken* when the skill half is not installed. The lookup happens per request and
is never cached, because cordis may activate the sibling plugin after this one.

`core` exists because both halves need the same definition of what a candidate *is*
and what makes an edited file safe to write. Duplicating those would let the two
packages disagree about a queue row, and the disagreement would only surface as a
corrupted `SKILL.md`.

## Install

The two plugins are installed separately, and each ships its own
`cordis.patch.yml`:

```bash
dsh plugin --profile desktop add @revxz/dsh-skill-evolve
dsh plugin --profile desktop add @revxz/dsh-ui-evolve
```

`@revxz/dsh-evolve-core` is a library, not a plugin — it has no `dsh` block and no
`apply()`, and installing it on its own does nothing.

From a checkout, install the workspace links first, then point the profile at the
two package directories:

```bash
npm install                        # links packages/* under node_modules/@revxz
dsh plugin --profile desktop add F:/dsh-plugin/dsh-skill-evolve/packages/skill-evolve
dsh plugin --profile desktop add F:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve
```

`npm install` is not optional for a checkout: `packages/skill-evolve` imports
`@revxz/dsh-evolve-core` by name, and without the workspace link the import fails
at load time.

Then restart the host and confirm both loaded:

```bash
dsh plugin --profile desktop list --depth=0
```

## Repository layout

```
packages/core/            shared library, no plugin entry
packages/skill-evolve/    plugin: detection, tools, commands, ledger
packages/ui-evolve/       plugin: cards, dialog, settings, client bundle
packages/mcp-evolve/      placeholder that refuses to load
test/                     every suite, across packages
scripts/                  generators and mutation harnesses
docs/                     research, design, reviews — start at docs/00-文档索引.md
docs/handover/            state, decisions, defects, review log — append only
docs/prototypes/          zero-dependency HTML prototypes used to settle the panel's layout
```

Each package carries its own `README.md`: what it owns, how to configure it, and
what it deliberately does not do. Start with the package you are changing.

- [`packages/core/README.md`](packages/core/README.md) — the shared engine, and
  the two `ageInDays` that must stay separate
- [`packages/skill-evolve/README.md`](packages/skill-evolve/README.md) — detection,
  the hint channel, the evidence gate, lifecycle, 28 config keys
- [`packages/ui-evolve/README.md`](packages/ui-evolve/README.md) — the native panel
  sections, the panel routes, the theme contract, 10 config keys
- [`packages/mcp-evolve/README.md`](packages/mcp-evolve/README.md) — why the
  placeholder is empty and what it would take to fill it

[`docs/00-文档索引.md`](docs/00-文档索引.md) maps the numbered documents by
purpose and marks which ones predate the split, so nobody reads a `lib/index.js`
path as current.

Tests live at the root rather than inside each package because a large share of them
cross package boundaries: they boot both plugins against one fake host and drive a
candidate from detection through approval to a written `SKILL.md`. Inside a package
those would become fragile cross-repository tests the day the halves were published
separately.

## Working on it

**AI agents start at [`AGENTS.md`](AGENTS.md); everyone reads [`docs/27-开发与集成手册.md`](docs/27-开发与集成手册.md) first.** It is the
one entry point for a change: how the two plugins get into the host, the ten steps a
change has to walk (tests, mutation, review, handover, push, restart, verify), the full
list of 13 mutation harnesses, and the fifteen numbers that are not negotiable.
[`docs/28-性能审查手册.md`](docs/28-性能审查手册.md) holds the performance budgets
and the command that enforces them. Multi-agent in-flight tasks live in [`docs/tasks/`](docs/tasks/README.md),
and the auto-generated handover snapshot is [`docs/handover/ACTIVE-STATE.md`](docs/handover/ACTIVE-STATE.md).

```bash
npm install                       # required before anything imports core by name
npm run gate:fast                 # full tests + doc/registration/view checks + perf budget
npm run gate:mutate -- --changed  # run mutation suites affected by current git diff
npm run handover:build            # rebuild ACTIVE-STATE.md & ACTIVE-DECISIONS.md
npm run verify:live               # sign local cookie and probe running host
node test/run.mjs signal          # one suite
```

One generator keeps the host theme token contract honest, and is safe to re-run:

```bash
node scripts/extract-host-tokens.mjs  # refresh test/host-tokens.txt from the installed theme
```

`lib/client.js` is a hand-written bundle with no build step; on DSH `0.3.0+`, panel
docking, width, collapse, and section ordering are owned natively by the host's
`SessionPanel` (legacy `lib/gutter.js` and `scripts/sync-gutter.mjs` were retired in
`docs/47`).

Thirteen mutation harnesses prove the tests can fail at all — one per area, each
re-introducing a defect a review found. The full list, with which suites a change has to
run to zero, is in [`docs/27-开发与集成手册.md`](docs/27-开发与集成手册.md) §3; in daily work, let
`gate:mutate` pick and run every affected suite serially under `.mutate.lock`:

```bash
npm run gate:mutate -- --changed      # auto-selects affected suites (e.g. mutate-native-panel, mutate-subagent-preview, mutate-panel)
node scripts/mutate-native-panel.mjs  # native SessionPanel slots, spotlight & card guards
node test/mutate-panel.mjs            # server panel payload & SSE invariants
```

Each harness re-introduces a defect a review found and fails if the suite stays green,
and restores every mutated file on exit (releasing `.mutate.lock`; see `npm run mutate:unlock`
if an interrupted run leaves a lock behind).

## The placeholder

`@revxz/dsh-mcp-evolve` reserves the name and the slot for MCP evolution. Its
`apply()` throws. That is deliberate: a plugin that loads and silently does nothing
leaves a permanently inert line in the profile's config, which reads as "installed
and working". Failing at load time says what it is.

## License

MIT
