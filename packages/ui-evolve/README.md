# @revxz/dsh-ui-evolve

A DeepSeek Harness plugin that puts five sections in the host's own session
panel, showing the state of **this conversation**: a summary of the last
finished turn, the subagents it is running, the background jobs it started, the
files it changed, and the skills and MCP servers it touched.

That state survives a restart. It is written to
`$DSH_HOME/plugin-data/skill-evolve/sessions/<sessionId>.json`, one file per
conversation, and read back when the panel is opened in a conversation this
process has not seen before. The file is deleted when the conversation is
archived or deleted from the host, so what the plugin keeps never outlives what
it describes. See **What the panel remembers** below for the shape and the
cleanup rules.

It is the presentation half of the `dsh-evolve` suite. It reads the session and
never writes to the skill directory; when the skill half is installed it also
draws the **建议** entry in its header, which opens the candidate queue, because
`@revxz/dsh-skill-evolve` publishes that queue as a service and this package only
consumes it. Without that service the entry is absent, not broken.

**Changing this package:** read [`docs/27-开发与集成手册.md`](../../docs/27-开发与集成手册.md) first,
[`docs/35-ui-evolve-UI设计与扩展规范手册.md`](../../docs/35-ui-evolve-UI设计与扩展规范手册.md) before changing panel UI/layout/effects or adding a card widget, and
[`docs/28-性能审查手册.md`](../../docs/28-性能审查手册.md) before touching the panel's
assembly path — one `/panel` call has a measured budget and a command that enforces it.

## Install

```bash
dsh plugin --profile desktop add @revxz/dsh-ui-evolve
```

Or from a checkout of this repository:

```bash
dsh plugin --profile desktop add F:/dsh-plugin/dsh-skill-evolve/packages/ui-evolve
```

The package ships its own `cordis.patch.yml`, so the bundle registers itself.
**Do not also insert it manually into the profile's `cordis.patch.yml`** — a
duplicate loader entry id prevents the host from starting.

The client half is loaded by the host's own module loader: `lib/client.js` is a
hand-written bundle that registers itself as `@revxz/dsh-ui-evolve`. That id has to
equal the package name, because the host refuses a bundle whose registration id
does not match, and throws on a duplicate. A new or renamed client bundle needs a
**host restart** to be scanned; a `package.json` change alone does not trigger it.

## DSH `0.3.0+` 原生会话面板接入（`docs/47`）

The panel is no longer a column this bundle positions for itself. It is a set of
first-class entries in the host's own `SessionPanel`
(`@deepseek-ai/dsh-client-ui-session-panel`), which lays them out, folds them and
lets the reader drag them into another order:

| Host slot | Entry | What it draws |
| --- | --- | --- |
| `conversation.session.panel.environment.row` | `id: project` / `forge.checkout` / `forge.local` / `claude-style-computer` / `claude-style-preset`, `priority: -10` | Nothing — these five rows repeat the Git top bar (two of them come from `dsh-claude-style`), and the host's own CSS hides the Environment section once no row renders. `exec-host.execution` and `forge.connection` are left alone |
| `conversation.session.header.utilities` | `@revxz/dsh-ui-evolve:queue`, `order: -5` | The compact 「建议 N」 capsule beside the host's island toggle: `height: 28px` level with the host's own toggle, `overflow: hidden` so the `dsse-btn-sheen` sweep can never leave the pill, `dsse-ping` on the count while something is pending |
| `conversation.session.panel.section` + `.section.actions` | `ui-evolve.workbench` (`order: -10`), `subagents` (`200`), `background-jobs` (`300`), `ui-evolve.files` (`320`), `ui-evolve.skills` (`340`) | Five sections of our own, and **no inner card any more**: the host's native `<section data-session-panel-section>` is the card (11px radius, hairline border, layer-1 background, hover lift, whole-card spotlight), so `[data-session-panel-section] .dsse-card` is always 0. Our bodies are borderless content containers (`.dsse-wb-surface`, `.dsse-act-card`, `.dsse-sec`). 进化工作台 (its own control bar `.dsse-wb-bar` in the body: `总结 | 快捷 | Git` spring switch, and a minimal tool strip — `git`/`recap` carry only the expand chevron with its in-place `@property` sweep ring plus the settings gear, `quick` adds the edit pencil; **no refresh button and no propose button**, error banner with retry), 子智能体 / 后台任务 (see **The activity sections** below), 产出文件 (7-bucket `FileIcon`, row micro-motions, a fold bar under the list, `null` when nothing was delivered so the host hides the section), 技能与 MCP (pill flow plus a body footer with the fold bar and the 归档箱 button, and a 28px archive row when nothing is active). **`.section.actions` carries read-only badges only — no `<button>` ever**, because the host hides that slot while the title row is hovered and the drag handle takes its place |
| ~~`conversation.session.panel.activity.item.details`~~ | **no registration** (`SLOT_MANIFEST.activityDetails === []`) | Both hover enrichments are gone: subagents and background jobs are first-class sections now, and the host's `projectSections` `seen` set skips its own lists for those ids so nothing is drawn twice |
| `conversation.chat.turnTail` / `conversation.input.overlay` | `suggestions` (`order: 30`) / `ghost` (`order: 10`) | Unchanged next-step chips and ghost completion |
| `shell.overlay` | `@revxz/dsh-ui-evolve:modals`, `order: 60` | Only what is open: a row's left-hand preview `.dsse-act-popover` and a dialog (candidate review, settings, quick-edit, archive, skill popover) may be open at once and neither hides the other — the wrapper `.dsse-review-root` is `display: contents`, so it generates no box and can never become the containing block of the fixed layers inside it. **Zero DOM while nothing is open** |

One store per session feeds the three data-driven sections, the header capsule and
the modal layer. It is reference-counted by session id
and owns the single `/api/ui-evolve/events` stream, the single `/panel` read, the
60 s fallback clock, the 15 s `AbortController` ceiling, the deferred in-flight
retry and the `visibilitychange` pause — so five mounted sections cost one
connection and one read, not three.

**Slimmed for DSH `0.3.0+`:** `lib/gutter.js`, `scripts/sync-gutter.mjs`,
`lib/activity.js` and `lib/job-progress.js` are gone, together with the inlined
gutter geometry, the drag grip, `applyMonitorReserve`, `--dsse-monitor-reserve`,
`forceTurnRail`, the host `ResizeObserver`, the standalone `Overlay` column, the
old `panelLayout` weight table, the duplicate `@revxz/dsh-ui-evolve:toggle`, and
both hover-card details registrations. The workbench tool strip lost its refresh
button (`.dsse-git-refresh`, `gitSpin`, the `dsse-spin-once` keyframes) and its
propose button (`.dsse-top-propose`, `proposeNow` / `proposeNote`, the
`.dsse-propose-wrap` styles and `proposeNoteStore`) — `POST /propose` stays part
of the service contract, and the quick card's edit-mode upgrade is its only caller.
Settings lost `monitorWidth` and `showActivityCard`; the host's own docking and
folding own that geometry now. Round 4 removed the last inner card: the host's
native `<section data-session-panel-section>` is the card for our five sections
and for every third-party one, `.dsse-card` / `.dsse-spot` / `.dsse-card-body` /
`.dsse-card-head` / `.dsse-card-title` / `.dsse-card-actions` and `trackSpotlight`
are gone, and one delegated `attachPanelSpotlight(doc)` listener paints the
whole-card spotlight on all of them. The bundle still requires only `react` and
`react/jsx-runtime`; every host service is optional and reached through
`ctx.slots.inject` / `ctx.inject`.

**First-run section order.** `apply()` calls `seedDefaultSectionOrder()` once: it
writes `RECOMMENDED_SECTION_ORDER` (workbench → our subagents and background jobs → our two
lists → third-party context sections) into `dsh.sessionPanel.sectionOrder` only
while the separate `dsse.panelOrder.seeded.v1` flag is unset and the stored order
is missing, `'[]'`, invalid JSON, or does not contain `ui-evolve.workbench`. Once
flagged it never overwrites what the reader dragged. Third-party context sections
(`dsh-context`, `claude-style-*`) get a compact `max-height: 180px` scroll guard —
never hidden.

Helpers and constants exported for unit tests: pure helpers & constants `SLOT_MANIFEST`,
`RECOMMENDED_SECTION_ORDER`, `seedDefaultSectionOrder`, `parseJobProgress`,
`jobCommandPreview`, `progressWords`, `progressRate`, `subagentRows`,
`subagentElapsed`, `activityDuration`, `jobLogTail`, `fileBucket`, `FILE_MARKS`;
and DOM lifecycle helper `attachPanelSpotlight`.

### `lib/client.js` structural map

`packages/ui-evolve/lib/client.js` is a zero-build hand-written bundle (~12,100 lines). Use
this map to jump directly to the owning region before editing:

| Region (approx.) | Responsibility |
| --- | --- |
| L1–105 | Header notes, plugin bundle id (`@revxz/dsh-ui-evolve`), shared constants |
| L106–750 | Config store, actions, spotlight/ripple/spark primitives, URL/format helpers |
| L751–2025 | Inlined CSS (~1,275 lines; unified native section cards + dual reduced-motion) |
| L2026–2187 | Font observer, style injection, panel subscriptions |
| L2188–2444 | `Recap`, `Clip`, shared icons |
| L2445–3445 | `QuickIcon`, `QuickDialog`, `QuickCard`, drag reorder |
| L3456–4190 | `Modal`, `SettingsDialog`, `ModelCombobox`, safe `renderMarkdownNodes` (zero links/`innerHTML`) |
| L4105–5303 | `GitDialog`, `GitTopCard` (branches, commit/push, AI self-review) |
| L5304–5587 | `SpeedBadge` |
| L5588–7591 | Candidate review `Checklist`, `SkillPopover`, `ArchiveDialog` |
| L7592–8537 | Next-turn suggestion store, `SuggestChips`, `SuggestGhost`, `turnTail` |
| L8538–9820 | `SLOT_MANIFEST`, ref-counted session store (`SESSION_STORES`), job progress parser |
| L9821–11795 | Native section bodies (`Workbench`, `Subagents`, `BackgroundJobs`, `Files`, `Skills`) & `ActivityPopover` |
| L11796–12122 | `apply(ctx)` slot registrations, optional service injections & teardowns |

## Configuration

Ten keys, all optional. They are the panel's own; the detection settings
live in `@revxz/dsh-skill-evolve`.

| Key | Default | Meaning |
|---|---|---|
| `panelSummary` | `true` | Summarise the previous turn in the cards. Turning this off stops the panel from spending any model call |
| `summaryProvider` | `""` | Provider for the model shared by the panel summary and the next-step offer. Empty means borrow the session's own route — the one already proven to work for this account |
| `summaryModel` | `""` | Model for that shared call. Only read together with `summaryProvider`; setting one alone pins nothing |
| `panelSuggestions` | `true` | Offer the next step after a turn ends: chips above the composer, and one line of ghost text inside an empty one. Default on because the offer only costs a call when a composer asks for it |
| `suggestionCount` | `3` | How many offers to ask for. Clamped to 2–3 in `lib/suggest.js` — one chip is a button, not a choice |
| `topCard` | `"recap"` | Which card owns the top slot: `"recap"` (the previous-turn summary), `"quick"` (your own shortcuts), or `"git"` (workspace Git overview with branch switching, commit/push, and AI self-review). Not a display switch — **any value other than `"recap"`** also derives `panelSummary: false` in `lib/index.js`, so the per-turn warm-up and the on-demand summary read both stop instead of running unseen. The rule is "not recap" rather than "is quick" so a fourth card cannot quietly bring the bill back |
| `agentShortcuts` | `true` | Let the model suggest shortcuts into **this conversation's** grey strip: five rows, oldest replaced first, never counted against your own nineteen. Off means `create_shortcut` is not registered, the one-sentence prompt reminder stays empty, and the strip is neither read nor written; suggestions already stored are kept |
| `showSpeedBadge` | `true` | Draw the tok/s capsule in the panel's top row. Off unmounts the badge, so `/speed` stops receiving requests entirely — no timer is left polling a number nobody draws. No host settings row; saved in `panel-prefs.json` |
| `suggestSurface` | `"both"` | Where the next-step offer appears: `"both"` (chips under the answer and the ghost in an empty composer), `"chips"`, or `"ghost"`. A display choice only — `panelSuggestions` is the switch that stops the paid call. No host settings row; saved in `panel-prefs.json` |
| `reducedMotion` | `false` | Cut the panel's animations to near-zero without changing the system preference. The CSS root attribute and the JS `reducedMotion()` helper both read it, and both still honour `prefers-reduced-motion`. No host settings row; saved in `panel-prefs.json` |

## The routes

The panel talks to the host over a prefix route registered at
`/api/ui-evolve`: `GET|HEAD /panel`, `GET|HEAD /speed`, `GET /models`,
`GET|POST /config`, `GET|POST /candidates`, `POST /propose`,
`GET|HEAD /git` (the top card's workspace overview; read only, and only while
that card is mounted — see **The Git card** below),
`GET /git/branches` and `POST /git/{checkout,branch,commit-message,commit,push,review}`
(the Git card's click-only branch, commit/push, and isolated self-review actions,
always resolved through `workspaceFor(agent)` and never from a path in the body),
`GET|HEAD /subagent-preview` (`?agent=<sessionId>&child=<childId>`; the light
read behind a subagent row's left-hand preview, asked only while that preview
is mounted — zero disk scan, zero background tracking, zero requests at rest),
`GET|HEAD /suggestions`, `GET|HEAD /skills` plus `POST /skills/{feedback,rank,rollback}`
(the skill lifecycle family: read on demand when a skill popover is opened, never
on a timer and never as a field of `/panel`; the three writes are a verdict, a
governance switch and a single-entry rollback),
`GET|HEAD /quick-actions` (the shortcut card;
`?filter=all|workspace|session&agent=<id>`; its answer also carries `agent:
{ items, cap }` for the five suggestions this conversation holds), `POST
/quick-actions` (the only route that writes something the person owns: `add`,
`update`, `remove`, `move`, ending in `stateDir()/quick-actions.json`; plus
`promote`, `seen` and `drop` for the suggestion strip, where `promote` writes the
person's file first and takes the row out of the strip only after that
succeeded), and `GET /events` (the event stream the panel subscribes to; it
answers `text/event-stream`).

`POST /config` is the second route that writes. The panel-only keys — `topCard`,
`showSpeedBadge`, `suggestSurface`, `reducedMotion` — go to
`stateDir()/panel-prefs.json` (see **What the panel remembers** below). Every
other key stays the host's, which is why the reply to a config write says either
"this is remembered after a restart" or "this applies until the host restarts" —
the difference is whether every key you changed has a home of its own.

Every route answers `HEAD` with a body-less 200. `/suggestions` is the exception
to one habit: it is the only read that spends a model call, so it refuses
anything that is not `GET` or `HEAD`, and its `HEAD` answers without generating
anything. A `POST` here would be buying a set of chips for a caller that is not
the composer.

The browser side and the host side cannot share a constant — `lib/client.js` is a
hand-written bundle with no `import` and no build step — so the prefix appears as a
literal in both files. `test/route-prefix.test.mjs` is what keeps them equal, and it
exists because a mismatch is the quietest failure this plugin can have: the client
mounts, renders, and gets a 404 on every request, which looks exactly like a session
with nothing to show.

### The Git card

The third value of `topCard` answers three questions about the directory the
conversation is working in — which branch and worktree am I on, how dirty is the
tree, what did I just commit — without becoming a Git GUI. The reading lives in
`lib/git-overview.js`; the card is `GitTopCard` in `lib/client.js`.

- **What it reads.** `git rev-parse` (repository root, git dir, common dir, inside
  a work tree), `git status --porcelain=v2 --branch -uall`, `git diff --numstat`
  twice (index and worktree) and `git log -n 5`. Every command runs with
  `shell: false`, an explicit argument array, `GIT_OPTIONAL_LOCKS=0` (so a panel
  read never wins `.git/index.lock` from the agent working in the same folder),
  `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`, `-c core.quotepath=false`, a 2.5 s timeout
  and a 512 KB output cap. Nothing is staged, discarded, committed, pushed or
  fetched.
- **What it costs.** Five processes on the first read, none while another card
  owns the slot: `GitTopCard` is *unmounted*, not hidden, so switching to the
  summary or the shortcuts stops the route at the source. While it is mounted:
  one read on mount, one on every `/events` frame (non-forced — a burst is
  absorbed by the server's two-second cache), one forced read (`?refresh=1`)
  after a write this card itself just made — a branch switch, a commit or a push
  has to be answered with what the repository now says, and the forced read is
  what skips the server's two-second cache — one when the tab comes back, and a
  fifteen-second fallback. There is **no refresh button**: the card gives a reader
  no way to ask for a re-read by hand, and the workbench error banner's 重试 is
  the only forced read a person can press. The
  server holds a two-second cache per workspace, merges concurrent reads into one
  probe, and stops probing for fifteen seconds after a failure — a cooldown or
  timeout answer keeps the last good snapshot on screen with the reason in a
  note, instead of blanking the card.
- **What it refuses.** A directory from the request (`?agent=` only; the path
  comes from `workspaceFor(agent)`), a file row whose address would escape the
  repository root, an absolute path from a hand-edited payload, and a preview for
  a deleted file.
- **What a click does.** A file row opens the host's **changes view** first —
  `dsh-resource://forge-changes/<session>/local` with `{ params: { path } }`, the
  tab the forge bundle registers — because a diff is what "what changed" means;
  a deletion and a binary edit open there too. On a host without that tab the
  open throws and the row falls back to the plain file preview
  (`dsh-resource://file/session/…`), and a row that has neither is a label, not a
  dead button. A commit row copies its short hash.
- **Branch switching, committing, and pushing (`lib/git-actions.js`).** Clicking
  the branch name opens a searchable local/remote branch picker and a "+ 新建分支…"
  dialog (client and server share `git check-ref-format` validation). A dirty tree
  requires explicit confirmation to run `git stash push -u → switch → pop`, and
  a conflicting pop preserves the stash (`STASH_RECOVERY_REQUIRED`) instead of
  dropping work. The footer's "提交或推送" (and "推送 N 个提交") opens a modal
  supporting target branch selection, optional "包含未暂存变更", hand-written
  messages or blank-to-auto-generate via `llm.prepareCall` (`400 → 800` token
  retry on empty output, `60s` timeout), `git commit -F -` over stdin, auto
  `push -u` when upstream is absent, and explicit partial-outcome reporting when
  a local commit lands before a rejected push. All writes queue under a per-repo
  `withRepoLock` with `shell: false`, `GIT_TERMINAL_PROMPT=0`, and invalidate the
  overview cache.
- **AI self-review (`lib/git-review.js`, `assets/codex-review-rubric.md`).**
  Clicking "AI 自审" opens a confirmation dialog warning about token spend, then
  starts a one-shot isolated `spawn` subagent (`!inheritsParentContext`,
  `maxDepth: 1`, `delivery: 'parent'`, seeded with the pinned OpenAI Codex
  review rubric `sha256: ec60e7f3…` and host-registered read-only tool
  restrictions). It runs silently in the background without navigating away from
  the conversation and delivers its settlement summary back to the leader when
  finished, while the **子智能体** section tracks its live progress from the
  host's own session-status table.
- **Narrow.** The three rows never wrap, and the host's `SessionPanel` owns the
  width: there is no `data-narrow` attribute and nothing of ours measures the
  column. What stays true is the reason that attribute used to exist — a
  `container-type` on this subtree would make the card the containing block for
  every `position: fixed` descendant, and the Git dialogs, the skill popover and
  the activity popover are all rendered inside it without a portal. The switcher
  is its own compact `.dsse-top-seg` (≈104 px) rather than the settings dialog's
  162 px `.dsse-seg-3`, because at the narrowest panel width the card has under
  200 px inside it.

### The activity sections

Two first-class sections, `subagents` (`order: 200`, 「子智能体」) and
`background-jobs` (`order: 300`, 「后台任务」). They deliberately take the ids the
host's own activity sources use, so `projectSections`' `seen` set skips the
official list for those ids and exactly one section of each name is drawn. An
empty section returns `null` and the host hides it; `SLOT_MANIFEST.activityDetails`
is `[]` and nothing is layered over the official rows any more.

**Everything they draw is pushed by the host; nothing is polled.** `apply(ctx)`
takes each service through an optional child injection, with parent and child
names declared together, and a host without one of them quietly renders nothing:
`sessions` (the list and its projections), `uiSession` + `uiSession.sessionStatus`
(the running table), `jobs` + `uiSession` (`state`, `watchRows`, `observe`,
`kill`, `whenAccess`), `uiWorkspace` (`openSession`) and `sidebarRight`
(`openResource`). Each injection has an `effect` teardown that clears the
module-level reference, and every subscription goes through one `notifyHost`
re-render. `client.js` contains no `/activity` literal and the two routes are
gone; the only request either section can make is
`GET /api/ui-evolve/subagent-preview`, and only while a row's preview is open —
zero requests at rest.

- **Subagents.** The traversal mirrors `dsh-client-ui-subagent`: pre-order over
  `subagentCatalog` with a `visited` guard, `running` from the status table
  falling back to the session-list row, `completed` only for a local child whose
  last turn closed normally, and an `external` entry is always a static leaf.
  The row's elapsed time is the host's cumulative active-turn time
  (`subagentTiming.settledMs` plus the open turn), not the wall clock since
  creation, and precision drops as the scale grows (`s` → `m00s` → `h00m` →
  `d00h` → `mo00d` → `y00mo`) so a long-running child cannot spill out of the
  column. A settled row under a second draws no time at all.
- **Background jobs.** `jobs.watchRows(sessionId)` is subscribed only while the
  section is mounted; `jobs.observe(sessionId, job.id)` exists only for rows that
  are `running` or `stopping`, keyed by the set of live ids, and is released the
  moment a job settles or the section unmounts. The observed text feeds
  `parseJobProgress(text, job.progress, job.startedAt, now)`.
- **The whole row is the progress bar.** A determinate, still-running row gets
  `data-determinate="true"` and a `.dsse-act-bg-fill` that washes the entire row
  from the left, with a `1.5px` leading edge and a running shimmer; the right-hand
  reading is `rate · ~ETA` and **never a second copy of the percentage**. A rate
  is derived only from a counted fraction (`current/total`) that has been running
  for at least a second — a bare percentage names no unit, so no "per second" is
  invented for one. A job with no denominator draws no bar at all: it shows the
  live elapsed time and a `.dsse-act-pulse` dot that turns amber after
  `STALL_MS = 60000`.
- **Motion.** A running subagent icon carries an orbiting ring
  (`dsse-act-orbit 1.4s linear`), a running job icon a radar ring
  (`dsse-act-ring 1.8s ease-out`); a one-second clock runs only while something is
  running. There is no inner card: the host's own `<section>` is the card for our
  five sections and for every third-party one, and one delegated document
  listener (`attachPanelSpotlight`) writes `--dsse-mx` / `--dsse-my` onto that
  element, so the title row and the body light up together. Under
  `prefers-reduced-motion` **and** `html[data-dsse-reduced-motion="true"]` the
  orbit, the radar ring, the shimmer, the caret and the popover entrance all
  stop, and so does the whole-card entrance, the hover lift and the spotlight
  (`::before` is `display: none`), while the running icon keeps a static ring so
  "this one is still running" survives.
- **The left-hand preview.** Hovering a row opens `.dsse-act-popover` after
  `HOVER_OPEN_MS = 150` and closes it after `HOVER_CLOSE_MS = 180`; it is
  `position: fixed` to the **left** of the panel, clamped to the viewport, and
  never clipped. A subagent shows its title, status, mode, usage, the safe
  zero-`innerHTML` Markdown body with a blinking caret and the reasoning block; a
  job shows the monospace command, the progress detail and the tail of its live
  output. The preview and a dialog may be open at once and neither hides the
  other.
- **Navigation.** Clicking a subagent row calls
  `uiWorkspace.openSession({ parentSessionId, childSessionId, mode })`; the
  icon that appears on hover calls
  `sidebarRight.openResource('dsh-resource://subagentchat/session/…', { kind: 'subagentchat', preferNewPane: true })`.
  Both addresses are built the way the host's own subagent client builds them,
  and an external subagent offers neither.
- **Stopping a job takes two presses.** The button exists only while
  `status === 'running'` and `uiSession.whenAccess(sessionId, 'job/kill', …)` has
  granted permission. The first press arms it — `停止` becomes `确认停止` for
  `KILL_ARM_MS = 4000` — and the second calls `jobs.kill(sessionId, job.id)`. A
  host without the `jobs` service disarms silently; there is no fallback route.

### The activity card（已随 `docs/47` 删除，历史归档）

> 本节描述的是 `docs/47` 之前的自建活动卡：`lib/activity.js`、`/activity` 与
> `/activity-stream` 路由均已删除，`ActivityCard` 外壳也已删除。子智能体与后台任务
> 现在是本插件自己的两个原生分栏（见下文 **The activity sections**），数据全部来自宿主
> 推送状态，仍然零轮询。以下内容仅供历史参考。

The "代理与任务" card lists the subagents and background jobs that belong to
this conversation. It is fed from host events only — `subagent/start`,
`subagent/end`, the child's own `agent/assistant-stream` frames and the
`jobs.events` registry — into the purely in-memory tracker in
`lib/activity.js`. On a session's first `GET /activity`, it lazily backfills up
to ten recent stopped `subagent/catalog` and `job/settled` entries from the
host's read-only `sessionPersistence` service so a restarted or reopened
conversation keeps its history. Nothing is written to disk, and nothing is
added to the `/panel` payload or its revision counter.

- **Running never hides, stopped is short.** Running and stopping rows stay at
  the top in start order; at most ten stopped rows are kept, newest first, with
  no time-based expiry. The card mirrors the host's own `JobListAction`: an
  ordinary `bash`/`pwsh` call appears after a 1.5s foreground debounce and is
  removed the moment the host's `removed` event arrives — it never becomes
  history. Only a real background job (`run_in_background: true`, a `promoted`
  timeout job, `workflow`, `pty-send`) or a subagent stays in the FIFO. The
  explicit flag also skips the debounce, so a background command is visible
  from its first millisecond. Cold backfill follows the same rule: a
  `job/settled` row comes back only when the persisted log carries a
  `run_in_background: true` call or a `started`/`moved to background job`
  result. A foreground shell command is never backfilled, however long it ran.
  The marker requirement applies to shell rows only: `workflow` and `pty-send`
  are background kinds by definition and are restored without one.
- **The list is a summary.** `/activity` returns a title, a phase/status, a
  timestamp and a progress snapshot per row. `/activity-stream` returns the
  capped stream (8 KB prose, 2 KB reasoning, 60 cleaned log lines) and is only
  asked while the pointer is over a row or the reader pinned it (once for
  stopped rows, 500ms polling for live rows, aborted on hide/close).
- **Progress is layered, never invented.** L1 is the host's `progress` line and
  OSC 9;4 (with states 2/4 colouring the row wash danger/warning); L2 parses
  per-channel streams (`stdout`/`stderr`/`log` with `gapBefore` resets and
  in-place `\r` transient frames kept out of the 60-line log) across six CLI
  families with anti-noise, statistics-blacklist, monotonic-confirmation and
  multi-layer jitter guards; L3 is an honest indeterminate pulse. A determinate
  job paints that fraction as a brand-blue wash behind the whole row
  (`.dsse-act-bg-fill`, 11%→19% `color-mix` over the row, 1.5px leading edge)
  rather than a 2px underline; a subagent, a stopped row and an L3 job keep a
  transparent row, because a fill that cannot mean a fraction is a lie. The
  hover/pinned preview keeps its own 3px bar. When the wash is shown, the card
  drops the redundant `%` and puts the throughput rate and ETA beside the row.
  An ETA requires a determinate reading, five seconds of runtime, two real rises
  and a rise in the last 15s.
- **Interaction.** Clicking a subagent opens its session through
  `uiWorkspace.openSession` (the small side icon uses
  `sidebarRight.openResource`); clicking a job pins its preview. A running job
  can be stopped with `■`, then `■ 确认` within 2.5s, which calls
  `jobs.kill(sessionId, jobId)` or falls back to `POST /activity { op: "kill" }`.
- **Text is text.** Subagent prose is rendered through the zero-`innerHTML` JSX
  Markdown renderer (headings, lists, emphasis, inline/fenced code, quotes),
  while reasoning, logs, and chips remain plain JSX text nodes; this card never
  uses `innerHTML`. Cold-backfilled records whose real end time is unknown carry
  `finishedAt: null` (sorted by `lastActivityAt`), and settled rows/footers omit
  missing or `<1s` durations instead of showing a misleading `0s`.

## What the panel remembers

Three kinds of fact, all describing one conversation, all in one file:

| Fact | Why it is kept |
|---|---|
| The skills this session loaded, and by which path | the second card; a "load" is either the `skill` tool or a `/name` gesture |
| The MCP tool names this session called | the second card; server names are parsed out of `mcp__<server>__<tool>` |
| The last finished turn's snapshot | the first and third cards; counts, commands, paths, the prose source |
| The model's shortcut suggestions (v4) | the grey strip; five at most, oldest replaced first, and gone with the conversation — they are not the person's list and never count against its nineteen |

The file also carries the shared recency clock those rows sort by, so the order a
person saw is the order they see again.

**One file per conversation**, at
`$DSH_HOME/plugin-data/skill-evolve/sessions/<sessionId>.json` — beside
`candidates.json` and `ledger.jsonl`, which the core package already writes
there. The name is the host's own session id, checked against an allowlist
before it is used as a path: an id that cannot be stored safely is refused rather
than escaped, which costs that one conversation's panel state and cannot write
outside the directory.

**A file this build cannot read is left alone.** `read` answering "nothing" covers
two different facts: there is no file, and there is a file this build refuses —
a newer `state` version, a torn body, a name inside that is not this session. The
two must not be merged, because the delete that follows an empty read is only
authorised by the first one. A build that treats "I cannot read it" as "it is
not there" erases every session the first time a user rolls back to it, one
shutdown at a time. So the loader asks the filesystem separately whether
something is there, and when it is, the record it installs owns the id without
owning the file: it writes nothing over it, and the shutdown delete does not
apply.

**Written by overwrite, not by journal.** There is one copy of the state and it
is replaced whole on each write: write a temporary file, rename it over the old
one. No `.bak`, no version directory, no history. The panel shows a state, not a
ledger, and the cost of that choice is stated plainly — a process killed mid-write
loses the last change to that turn, not "the last known good version".

Writes are coalesced rather than issued per event. A turn produces a tool call
per file read; writing per call would put a disk write inside the event loop for
work nobody has asked to see yet. An event marks the session dirty and schedules
one write a second later; the two moments that must be on disk before the
process goes away — a turn ending and an agent being disposed — flush
immediately. A panel read is *not* one of them: it loads the stored state into
memory and answers from there, so a poll every few seconds would otherwise be a
write every few seconds. The timer is `unref`'d, so a pending write never keeps
the host alive.

**Deleted when the conversation is archived or deleted.** The host does not emit
an archive or delete event, and `session/disposed` is *not* a delete signal — it
also fires on a normal host shutdown, so using it would clear the panel on every
restart. The two real signals are `workspaceRegistry.archivedSessionIds` and
`workspaceRegistry.sessionKnown(id)`, read every minute through `ctx.effect` and
throttled to one sweep per five minutes. `sessionKnown` reports `false` only on a
*definite* miss — the host's own contract says a storage fault propagates rather
than masquerading as an unknown session — so a fault keeps everything. Two more
rules follow from that: if neither signal can be obtained, nothing is deleted at
all; and a cap of 500 files, applied independently of the host answers, drops the
oldest so the directory cannot grow with every conversation ever held.

Disposal is not deletion. When an agent is disposed the in-memory entry is
released and flushed but the **file stays** — the host disposes every agent on
shutdown, so deleting there would wipe the panel on each restart, which is the
whole thing this is meant to prevent.

**The strip is a field of that same document, not a third file.** `shortcuts`
(v4) holds at most five model suggestions, each with a kind, a name, a value and
a `seen` flag; the cap is per conversation, the oldest is replaced first, and
archiving the conversation removes them with it. They are deliberately not in
`quick-actions.json`: that file is the person's own list, and one chat's guesses
would grow it forever with nothing to prune them.

**Where a suggestion lands is decided by the person's words, not by the model.**
`create_shortcut` is handed the turn's opening message by `lib/index.js`; if the
person asked for a shortcut in their own words (`wantsShortcut` in `lib/transcript.js`
— a negation or a question in front of the verb means they did not), the entry goes
straight into their own card as a `project` entry, and otherwise it goes to the strip.
Two separate per-turn allowances follow from that: two strip rows, three requested
ones, and neither spends the other. A duplicate is answered with the row that already
exists and costs nothing. The refusal codes name their own cause —
`no-session` means the host did not say which conversation this is, `no-strip` means
this build has no strip at all.

**The prompt reminds the model at most once per turn.** When this turn ran one
command more than once, or declared files, `ui-evolve:shortcut-hint` contributes one
sentence, re-rendered on every step but byte-identical for the same facts: the wording
reports the evidence and says most repetitions are not worth keeping, so the default
is to save nothing. It goes quiet as soon as the strip has a row, and it goes quiet
when the person already asked — both sentences it could say name the strip, which is
not where a requested shortcut lands.

**Two more files live in the same directory, and neither is per-conversation.**
`quick-actions.json` holds the shortcut card's entries; `panel-prefs.json` holds
the keys with no row in the plugin settings dialog: `topCard`, `showSpeedBadge`,
`suggestSurface` and `reducedMotion` (`PANEL_PREFS_VERSION = 1`; the document
shape is still `{ version, prefs }`; legacy `showActivityCard` was retired in `docs/47`). They exist here because the panel is their
only control: kept in memory alone they reverted on every restart, which read as
a broken setting rather than a temporary one. The file is written atomically
(`mkdir`, then `.tmp`, then `rename`) and its `set()` chains onto the previous
promise, so flipping several switches quickly cannot interleave two writes.
Adding another key here is the wrong move unless that key also has no settings
row — a copy of a value the host already owns is a split brain the moment the
two disagree.

## Theme contract

Every colour comes from the host's own `--dsw-*` tokens. This package ships no
palette of its own, so light and dark follow the host without a second source of
truth. `scripts/extract-host-tokens.mjs` writes the host's 403 defined token names
to `test/host-tokens.txt`, and `test/tokens.test.mjs` fails if the bundle ever names
a token the host does not define. That test exists because four invented aliases
once shipped: they resolved to nothing, fell back to a hard-coded light colour, and
only looked correct until someone switched the theme.

---

### The cards beside the conversation（已随 `docs/47` 删除，历史归档）

> 本节描述的是 `docs/47` 之前的独立监视列：`gutter.js`、`placeMonitor()`、
> `--dsse-monitor-reserve`、拖拽调宽手柄与 `.dsse-cards-region` 均已删除，面板现在
> 是官方 `SessionPanel` 的原生分栏。以下内容仅供历史参考。

This package is that client half. It is a real panel built from the host's own
components — not a drawn mock — in a reserved strip on the right of the conversation
column, so it moves with the column instead of covering it.

**Why cards and not a sidebar tab.** The host exposes a right-hand sidebar, but it
is already the place file previews open, and taking it would mean the panel and a
preview cannot be on screen together. A tab would also page the cards out of sight,
and this panel is meant to be watched, not visited.

**So the column is reserved rather than overlaid.** The panel is still mounted in
`shell.overlay`, but it no longer floats in whatever gap is left over. The
conversation body hands over a strip on its right — `margin-right` on the host's
own scroll container, sized by `--dsse-monitor-reserve` — and the cards draw inside
that strip. `placeMonitor()` in `lib/gutter.js` decides the geometry from the
measured column rectangle; nothing is hard-coded, because a fixed offset is wrong
the next time the window resizes. There is no fallback layout: if the column does
not fit, the prose reflows instead. An earlier version degraded to the old floating
cards below a threshold, and because the degraded width had been saved to the
config, dragging the grip narrow once left the panel stuck in that layout with no
way back.

Five consequences worth knowing, because each one is a deliberate choice:

- **It never covers the top bar.** The column spans the conversation body's own
  band, not the frame's full height.
- **It borrows width instead of covering it.** The prose is a centred
  `max-width` box, so narrowing the container by W narrows the text by exactly W
  and re-centres it. That is why the reserve is a plain `margin-right` and not
  padding: padding would have moved the text by half and left the scrollbar under
  the column.
- **It gives the width back.** Closing the column, tearing the plugin down, and
  every path that draws nothing all set the reserve to `0px`. Forgetting that on
  any one path means a user who merely tried the switch gets a permanently
  narrower conversation — this was a real defect, caught by an assertion.
- **The host's own right width handle is hidden while the column is on.** It is
  positioned from `--dsh-chat-content-width` against the frame centre, so it would
  drift on top of the cards. The host already does the same thing when a composer
  overlay is present.
- **The column draws no edges at all.** It used to rule its left and top sides and cast a
  shadow leftwards over the gutter. The verdict was that the ruling makes the panel read as a
  separate window rather than part of the conversation, so both borders and the shadow are
  gone; the column is told apart by its own surface and the cards' outlines. It keeps a
  `border-radius` on the two corners that face the conversation, and deliberately keeps
  `overflow` visible so the grab strip that hangs 12px outside the left edge is not clipped.
- **The last turn is in the header card, not in a card of its own.** It used to be the first
  card, with a title and three counters beside it (calls, commands, files). It is now the
  second line of the column's sticky header card: the queue row is the first line, a
  `border-top` divides them, and the summary is a quiet "written when" line followed by the
  text — five lines of it, which is five times the line height and no magic number.
  The header and the card list share one scroll container, and the header is its first child
  with `position:sticky; top:0`, so it stays put while the cards scroll under it — and there
  is still only one scrollbar.
  The surface sits on an **inner** box, not on the sticky wrapper. The wrapper carries the
  column's own background so it can cover the cards sliding beneath it, and that background
  has to reach the column's edges; a border and a radius on the same element would draw a
  band of card floating over a strip of page. So the wrapper is edge to edge and the card is
  inside it, which is what makes its width match the cards below it instead of being 20px
  wider than them.
- **A shared header bar for the top slot (`总结 | 快捷`) and unified fold controls.** The top card switches between the previous-turn recap and quick actions via `.dsse-top-switch` (`总结 | 快捷`), with right-side `.dsse-top-actions` holding quick count/edit when in quick mode and a shared `.dsse-qa-expand` control whose `data-sweep="true"` conic-gradient halo lights up whenever the active top view (`总结` `.dsse-recap-expand` or `快捷`) is folded. Lower cards (`技能与 MCP` and `产出文件`) place permanent `.dsse-head-toggle` expand buttons in their card headers so clicks stay at fixed coordinates and never cover list rows.
- **Full-bleed fades and compact density.** Both `.dsse-pill-wrap` (`SKILLS_FOLD_COUNT = 6` compact `.dsse-pill-flow` pills) and `.dsse-files` (`FOLDED_FILES = 7` rows at 24 px with 2 px gap) render inside `data-flush="true"` card bodies with padding inside the scroller wrapper so folded bottom fades span flush to the card border. Rows expose a single `.dsse-row-copy` button that opens an inline `.dsse-row-menu` dropdown for absolute or relative paths.
- **A folded card says nothing about a partial directory listing.** The note about the
  directory not being read to the end is about a list the reader cannot see yet, so it is
  drawn only while the card is open — or when the folded card really does have rows left over.
- **The host's turn rail rides on the column, not on a measurement.** The rail is hidden by
  `@container (width<=900px)`, a query on the scroll *area* — which is a different number from
  the *gutter* the rail actually needs (40px). On a 1440px window with the sidebar open, the
  area is 1160px and the prose 742px, so 209px a side stands empty and the host hides the rail
  anyway. Measuring that area to decide "is there room" answered the wrong question and kept
  the rail invisible through two fixes; it is gone. Instead `placeMonitor()` spends the rail's
  80px out of the column's width budget up front, and a drawn column *is* the promise that the
  rail has its room. `applyMonitorReserve()` writes `html[data-dsse-turn-rail]` from the same
  number as the column's own flag, so the two can never disagree. With the column off we took
  no width, so the attribute drops and the host's own threshold applies.
  (Qoder calls the same feature "message anchors": `hidden md:flex` on viewport width alone,
  never a width measurement — which is why a right-hand column never crowds it there.)
  **The attribute-driven CSS rule alone was not enough.** Three selectors keyed on a CSS
  module hash (`SNx2jG_frame`) and two locale translations; all matched in an isolated Chrome
  but none matched the running build, so the rail stayed hidden until the column narrowed.
  Two drift-proof backstops now carry it: a structural CSS selector
  (`[data-conversation-scroll] nav` — TurnNavigator is the only nav in the scroll body; the
  breadcrumb nav lives in the header) and a `forceTurnRail()` JS pass that sets inline
  `display:block` on that nav while the column is open. Inline style beats the host's
  non-important container query regardless of hashing or locale, and the inline hold is
  released again when the column closes.
  **The rail also mounts later than the first measurement.** The host gates it behind
  `scroll.initialized && items.length >= 2`, and a nav appearing changes neither the
  conversation body nor the overlay's size — so `ResizeObserver` never saw it, the inline hold
  was never written, and the rail only showed up after some unrelated resize. A
  `MutationObserver` on `[data-conversation-scroll]` (`childList`, `subtree`) now replays the
  pass, coalesced to one `requestAnimationFrame` per frame so a streaming conversation costs a
  variable check per token rather than a layout read. It attaches lazily — the overlay mounts
  before the conversation does — and is disconnected on teardown.
  **The rail also has to declare its own `visibility`.** In the desktop app the nav was
  present with a real 28×192 box, 19 marks and correct `::before` colours, yet
  `elementFromPoint` fell straight through it: an ancestor held the conversation subtree at
  `visibility:hidden`, which inherits down and that `display` and `z-index` cannot override.
  Both the structural CSS rule and the inline hold now set `visibility:visible`, which beats
  the inherited value without touching an ancestor that may be hiding other things on purpose.
  (A `z-index` bump on the nav's slot was tried and removed: it rested on a probe where the
  column had been resized by hand without moving the reservation, which manufactured an
  overlap. Measured cleanly the two never overlap — `scroll 280..475`, `rail 425..453`,
  `column 475..695`.)
  **A theme's stand-in rail is retired, not realigned.** The claude-style theme can hide the
  host nav and paint its own `.dsh-claude-turn-rail` into the same slot. Re-showing the host
  nav leaves two rails drawn on top of each other, and they disagree: measured together they
  shared x `1263..1291` but ran y `281..543` against `292..532` — an 11px offset that reads as
  the rail being misaligned. The stand-in also carries its own `@container (width<=900px)`, so
  the doubling appeared exactly when the column was dragged narrow (slot 978 − 64 padding =
  914, just over its threshold) and vanished when it went under. The stand-in is retired
  unconditionally, leaving exactly one rail at every width and in every column state; its
  markup is `aria-hidden`, so nothing is lost for screen readers. Scoping the rule to our
  column was the bug: closing the column widens the scroll area from 764px back to ~984px,
  over the stand-in's own 900px query, so the moment the rule went inert the theme drew its
  rail beside the host's again.
  **When the right sidebar opens, the column steps aside.** The host frame carries
  `data-rightbar-collapsed` only while *that* column is collapsed (React drops a
  `false`/`undefined` attribute), so its absence means "open". `data-sidebar-collapsed` is the
  left session list and is absent on an ordinary screen, so reading it pinned the answer to
  "open" forever. While the right sidebar is open the column is not drawn at all and
  the width goes back to the conversation: the prose is already at its 560px floor, and a
  half-width panel would have to be re-learned every time. Reading the attribute needs the frame
  element, which is found through its `[data-shell-overlay]` child — the layer this overlay
  lives in. If that fails, the plugin assumes the sidebar is closed and keeps drawing, because a
  blank column with no visible reason is worse than one that occupies space.
  **And it has to take the mouse back.** The host's slot is `pointer-events:none` on purpose
  — it spans the whole scroll area and must not swallow clicks meant for the conversation —
  and the nav only becomes clickable because the host stylesheet sets `auto` on it. On the
  desktop build that computed to `none` anyway: the rail measured 28×222, `elementFromPoint`
  fell through to the scroll body, and hover previews appeared only for synthesized events.
  Both the structural rule and the inline hold now declare `pointer-events:auto` on the nav
  itself, which is the element that should be clickable — raising it on the slot instead
  would make the full-width transparent layer eat the conversation's clicks.
- **The column scrolls its own body, and the resize strip is wider than it looks.**
  **Releasing the inline styles takes `removeProperty`, not `delete`.** Closing the column
  hands the nav back to the host, and the first version of that release was `delete
  node.style.display`. It returns `true` and removes nothing: `element.style` is a proxy over
  the CSSOM and `display` is never one of its own properties. Measured on the live page, the
  nav still carried `display: block; z-index: 21` after the delete and stayed on screen with
  the column closed, while the theme's stand-in came back — two rails. `style.removeProperty`
  is the call that actually clears a declaration.
  `.dsse-monitor-body` owns `overflow-y:auto` and the leftover height, and the embedded rail
  goes back to `position:static` inside it — otherwise the column's own `overflow:hidden`
  clips the cards and the rail inherits the old overlay's absolute positioning. The grab strip
  reaches 12px outside the edge and is 20px wide, with the visible 3px line drawn by `::after`;
  at 8px it sat under the 1px border and was nearly impossible to hit.
- **One switch, and it is in the session header.** A 24×24 glyph (monitor screen
  plus a trace) sits in the header's `utilities` run, the right-aligned group whose
  slot contract calls it "session utilities in ascending order". After that run
  comes the corner seat the sidebar-right package took for its expand button, and
  after that the native window buttons — which are drawn by Electron's
  `titleBarOverlay` and are not elements in the document, so no renderer-side
  plugin can get between them. `utilities` is the closest seat that exists.
- **The column has no header of its own.** Its top row of cards starts flush at the
  top: a title saying "monitor" over the monitor, in a 220px column, costs a card's
  height to state the obvious, and closing does not need a control in there when
  the switch is already in the session header. Turning `monitorColumn` off leaves
  no panel at all — there is no second layout behind this one.

Three modules, top to bottom:

1. **Last turn.** What the previous turn actually did: the tool calls, the
   commands, the files touched, and a summary in prose. The summary is generated
   by a model call, so it costs money and can be switched off entirely
   (`panelSummary: false`); the next-step offer is the other paid call, and it
   has its own switch (`panelSuggestions`). Both read the same
   `summaryProvider`/`summaryModel` pair. By
   default it runs on **the route this session is already using**, read from the
   session's own folded `request/context` events. That route is known to be
   reachable and authorised for this account; a catalogue entry only proves some
   adapter advertised it. An earlier version picked the first model the first
   provider listed and failed on the user's machine with "no model route is
   available", which is the failure mode of trusting a catalogue over a running
   session. Setting both `summaryProvider` and `summaryModel` overrides it, and
   only that pair pins anything.

   The call carries no `system` message. The host renders one as the `developer`
   role on the wire, and some providers reject that outright — the panel showed
   `400 unsupported message role: developer` on a model it had just chosen
   correctly. Instead the instruction is the opening of the single `user`
   message, which every wire protocol accepts. The instruction also names its own
   delimiters (`<transcript>`), and the body is scrubbed of any such tag before
   it goes in: a tool output that happened to contain `</transcript>` would
   otherwise end the block early and let the rest of it read as instructions.
   The scrub is case-insensitive and tolerates whitespace inside the tag, because
   `</TRANSCRIPT >` closes a block just as well as `</transcript>`.

   **The language comes from what the user wrote.** The instruction asks for the
   summary in the language of *the user's own words*, not the assistant's prose
   and not the commands — a Chinese speaker working with an English-speaking
   model still wants a Chinese summary, and tool output is English regardless of
   who is reading. The transcript therefore carries the question itself: the
   prompt body opens with `What the user asked:` (see `renderPromptBody`), which
   is also the only line in there that says what the turn was *for* rather than
   what it produced. The block is omitted entirely when the ask is empty — an
   empty `What the user asked:` reads as "they said nothing", which is an
   assertion, not an absence.

   Nothing about the reader's interface language is sent. There used to be a
   `?lang=` parameter fed from `document.documentElement.lang`, with a
   closed table of eleven language names, a script split for `zh`, and a cache
   key built from the rendered sentence. All of it is gone, and it should not be
   reintroduced: the interface language is what a reader *reads*, while the
   summary has to match what they *wrote*, and those differ often enough to
   matter. Keeping the language out of the prompt also means the language never
   enters the cache key, so a warm-up started at turn end and a later panel
   request compute the same key without needing to agree on anything.

   **The result is written down.** A summary is the one thing here that costs
   money, and it used to live only in the summariser's memory: every host
   restart bought the same turn again, 2.8 seconds a time. It is now stored in
   the session's own document beside the skills and the file list
   (`summary: { key, text, at, model, routeKey }`), read back on the next
   process, and reused when the key matches. The key carries the turn number and
   a hash of the prompt body, so "the same key" means "the same question" — a new
   turn, or the same turn with a different transcript, is a miss. `routeKey` is
   what makes a model switch invalidate it, and **two absent route keys count as
   a match**: a plugin that never pinned `summaryProvider`/`summaryModel` resolves
   its route per session and may honestly have nothing to compare, and refusing
   those would take the stored text away from exactly the people who paid for it.

   Only the most recent summary is kept, because only the most recent turn is
   ever asked about — `readPanel` renders `previous`. Going back to an older turn
   of a session still costs a model call; what this fixes is one specific bill,
   the same turn being bought again after a restart. A failure to write is logged
   and nothing else: the text is already in memory and already paid for, so an
   unwritable disk must not turn a served answer into a failed one.

   Facts can arrive **after** the conversation they describe has been deleted.
   The summary is the case in hand — the pre-warm is not awaited and the model
   call may take twenty seconds, long enough for the host to archive the session
   and for a sweep to remove its file. So the refusal lives in `entry()`,
   the one funnel every writer goes through, rather than in the one writer that
   was noticed first.

   The question that funnel asks is not "is this id still valid" but "does the
   record I am about to overwrite hold anything worth keeping". That is the same
   question `document()`, `flush()` and `dropIfOrphan()` already ask, and it is
   the one that survives the awkward case: a file written by a different build,
   or one whose body we cannot parse, still produces a record — an empty one —
   and an empty record must not be read as permission to replace somebody else's
   file. The mirror image is also true: a record that *does* hold facts proves
   the conversation was alive recently, so a write carrying new facts is allowed
   even while the verdict stands.

   Facts in memory, though, cannot tell you what is on the disk now. A file the
   other process wrote can be swept away again after we read it, and then our
   late write would rebuild it out of our half of the story alone. So before a
   dropped-id write is flushed, the file itself is inspected one more time, and
   an absent file ends the write. Only that verdict stops it: a file that is
   still there, or one we cannot read, is not ours to decide about.

   That last clause is the whole difficulty, and getting it wrong was a bug in
   two directions. The verdict has to be lifted *while a turn is running*, not
   when it ends: skills and MCP calls are written during the turn, so a resumed
   conversation used to lose every one of them to a verdict that would not be
   lifted until the turn was already over. And "lifted" cannot mean "any write
   from a live session" — the late git and scan callbacks are live too, they
   just belong to a turn that has ended.

   What separates the two is not a moment but a source. A skill load and an MCP
   call are the host saying "this conversation is running right now"; a late
   summary, a late git reading and a late scan are continuations this process
   scheduled itself, and a continuation has no claim to being current. So the
   lift is attached to those two host-dispatched events, which also covers the
   case that first broke it: a host may hand the plugin a conversation whose
   turn is *already* running, and then there is no `turn/start` to lift
   anything. `turn/start` is still there as a backstop for a future writer that
   arrives mid-turn by some other route — it is not what makes the current ones
   work, and a mutation that deletes it survives, which is why it is described
   here as a backstop rather than counted as covered.

   The merge that runs when an event arrives before the first read used to carry
   the file's skills, files and snapshot into memory but not its `summary` — so
   the *first write after a restart* erased what the previous process had paid
   for. It is carried now, and the rule is the one a summary admits: it replaces
   the whole value and has no ordering, so memory wins when it holds one.
   (The record also used to carry a second such field, the `sweep` a directory
   scan had managed to see, with a turn-ordered merge and a coverage comparison
   for two claims about the same turn. That collector is gone, so the field is
   gone from the document as well.)
2. **Skills and MCP.** The skills **this session has loaded**, newest first, and
   which MCP servers have been called. What is installed is not what was used:
   the library can hold dozens of skills, and listing them all answers a question
   nobody asked while burying the one that matters. A load is counted on either
   path the host supports — the model calling the `skill` tool, and a person
   typing `/name` — but the two paths are not interchangeable. The host refuses
   a gesture at a skill whose `userInvocable` is false and injects nothing, so
   that gesture is not a load and is not listed. Rows are read-only: a skill row
   used to carry a **propose** action that opened a new conversation pre-filled
   with the steps, and it was removed along with the header's propose button —
   drafting the next turn is not what a person is doing while reading the card.
   The route it called (`POST /propose`) remains part of the service contract.
3. **Produced files.** The work of the **whole session**, in the order the
   conversation edited it, most recent first, with each file's size on the right.
   This is the one of the three that used to
   describe a single turn: the list came from the turn that had just ended, so a
   quiet turn emptied the card and re-editing one file hid the other nineteen.
   The list now lives in the stored session state (`paths`, a `Map` from file to
   the same `sequence` tick the skills and MCP rows use), survives restarts, and
   is capped at 200 entries — the transcript caps a turn at 40, this is per
   session, so it is larger, but it is still capped because every panel read is
   one `fs.stat` per entry — and that read now happens on every pushed frame, not
   only on a clock.

   The cap has to hold on three paths, not one: `rememberPaths`, the merge in
   `load` (a process that records a path before its first read would otherwise
   keep the file's list *and* its own, and the next shutdown would write the sum
   back), and `readState` (a file written by a build without the cap must shrink
   on the way in). An interrupted turn counts too, and its paths are read
   **before** `transcripts.record()` folds the turn — reading `previous` after
   the record returns the turn before it, because an abandoned turn is not
   folded into `previous` at all.

   **Order comes from the source, not from the filesystem.** The card is titled
   after what this conversation produced, so its order is "most recently edited
   by this session first" — the session state's tick, reversed. `fs.stat`'s
   `mtimeMs` still travels with each row but decides nothing: a build step, a
   `touch`, or another tool rewriting a file would hoist it to the top of a list
   that is supposed to describe the conversation. The fallback source needs one
   adjustment: `filesSeen` walks the path map backwards and is already newest
   first, while `previous.paths` is appended in call order (oldest first), so
   `newestFirstOf(paths, false)` reverses exactly that one.

   **Two lists in one: this turn, then everything before it.** Recency alone
   answers "what has this conversation worked on", but the question a reader
   actually asks at the end of a reply is narrower — "what did *this* one touch".
   So every row carries a `turn` flag, and the folded card draws the this-turn
   files first, then fills the remaining rows from the earlier ones. The Host
   computes the flag, not the Client, because the two lists live on different
   sides: the card's rows come from the session's accumulated path map (which
   outlives the turn), while the turn's own paths are on the transcript. Only the
   Host holds both, and only the Host knows the session `cwd` — without which a
   relative path in `previous.paths` compares unequal to the absolute path in the
   map and every file reads as "not touched this turn".

   **Seven rows, header toggle, and dropdown copy menu.** `FOLDED_FILES = 7` at
   24 px row height (`FILE_LIST_MAX_PX = 12 * 24 + 11 * 2 = 310` when expanded).
   Every row's main area is an opener `<button class="dsse-row-open">`, paired
   with a sibling `.dsse-row-copy` button that opens `.dsse-row-menu` for
   choosing absolute or relative paths. The permanent header `.dsse-head-toggle`
   control (`.dsse-expand-action`, `显示其余 N 个` / `收起`) expands `.dsse-files`
   with a full-bleed `data-flush="true"` fade over the folded foot.

   Once open, the list is two groups rather than one: this turn, then 更早, each
   with its own small heading and none drawn when empty. The 更早 heading only
   appears where there is something to contrast — a first reply that touched
   everything has no earlier group to label.

   **The list is documents, not files that changed.** A card whose first four
   rows are `node_modules` entries or the scripts the turn ran describes the
   build, not the work. So the Host decides which rows may appear at all:
   `lib/deliverable.js` keeps the whitelist of formats a person opens —
   documents, sheets, decks, images, video — and refuses everything else, plus
   any path inside `node_modules`, `__pycache__` or another program's private
   state (`.git`, `.ssh`, `.aws`, `.qoder`, `.qoder-cn`, `.lingma`). Temporary directories
   are deliberately **not** on that list: a report or a screenshot written to
   `/tmp` or `%TEMP%` is a document, and an agent puts a throwaway one there on
   purpose. Source code therefore never reaches the list — there is no fold to
   open for it and no count of what was set aside, because a row that is not a
   document is not the work being hidden, it is something else entirely.

   Within that, a turn's list has two sources, and a declaration outranks a
   write: what the turn said it handed over (`report_output_files`, the Host's
   `present`), and what it wrote (`write`/`edit`, taken from the Host-resolved
   absolute path in `meta.path`). A turn that only wrote a document still gets a
   card; a turn whose declaration is nothing but scripts falls back to what it
   wrote rather than drawing an empty one. Rows keep their order and their
   one-line description — `this turn` first, then `更早` — and anything past
   `FOLDED_FILES` sits behind `显示其余 N 个`. That fold is the reason this is
   not the `DEF-51` mistake in reverse: the filter decides what is in the list,
   and the one thing withheld from view is a row count the reader can open.

   **A row opens the file in the right sidebar.** The panel asks for
   `sidebarRight` through `ctx.inject(["sidebarRight"], ...)` — an *optional*
   injection, not an entry in `module.exports.inject`, because a declared-but-
   missing service makes the whole plugin refuse to load on a Host without a
   right sidebar. When it is there, `openResource` is published to a module-level
   `openResource` and each row becomes a `<button>`; when it is not, the row is a
   plain `<div>` with no handler at all rather than a control that does nothing.
   The address is built on the Host side (`resourceAddress`) from the session's
   `cwd` and the absolute path, in the form `dsh-resource://file/session/<id>/
   <relative path>` — the same five branches as the Host's own `fileAddressFor`.
   A click is wrapped in `try/catch`: `openResource` throws while no session is
   adopted, which is normal in the instant between sessions, and a failed preview
   must not take the whole rail down with it.

   The row beside the "Last turn" title still describes **one** turn, so its
   file count comes from `turnFiles`, not from the length of this list. Three
   numbers sitting together read as one set; one of them describing the whole
   session while the other two describe the last turn is a thing the reader has
   no way to notice.

Reading the panel may touch the disk: `GET /panel` falls back to the stored
session state when this process holds nothing for that conversation yet, so the
first open after a restart answers from the file rather than from an empty
transcript. The read is per conversation and happens once — the loaded document
is installed into the in-memory store, so a polled panel does not re-read.

The panel can write, but only through the routes that already had a gate behind
them. It calls `GET /api/ui-evolve/panel?agent=<id>` to read the
three modules — that is the whole query string; there is no language parameter
because the summary's language comes from the user's own words rather than from
the interface —
`GET /api/ui-evolve/candidates` to read the queue, `POST /config` for its own
switches, and `POST /candidates` to approve or discard one candidate. The panel
itself no longer calls `POST /propose` — the button that did is gone, because a
hint into the next turn is not something a person reaches for while reading the
card. The route stays: it is part of the service contract and other callers may
use it. `POST /candidates` does not
implement approval either: it calls the same `approve()` the `/skill-capture`
command calls, so the evidence gate and the confirm handshake are not
re-implemented behind a second entrance. A route that wrote the skill file itself would be a way
in that skips both.

### Candidate review and panel settings

The sections that read from the shared store stay visible together: **Last turn**, **Skills and MCP**, and
**Produced files**. A card with no content is hidden rather than drawn empty, and
if none of them has anything to say the host hides each one — there is no rail
of our own any more, and an empty section with buttons on it still looks like a panel. The
one thing that counts as content without being one of those sections is a
non-empty candidate queue: a session whose cards are all empty but whose queue
holds work still draws the header, because that button is the panel's only way
into the review dialog.
Skills and MCP servers share one list ordered by most recent use on a single
recency clock, with a different icon per type.

There is one exception to that hiding, and it is a line rather than a column: while
the first answer for a session has not arrived, the rail draws **正在加载…**. The
history here is worth keeping. An earlier version drew a full column of empty cards
plus a "reading…" label and then replaced all of it, which reads as a flicker; the
correction after that drew *nothing at all* until the data landed, which goes too
far in the other direction — the panel simply is not there, and a person cannot tell
loading from empty. The narrow version keeps the answer honest: one line, only in
the slot where an empty panel would otherwise be, and gone the moment the answer
arrives. The distinction it relies on is `data === undefined` versus a data object
with nothing in it: "has not answered" and "answered, and the answer is empty" are
different states and must not share a rendering.

The header row is ordered **review, speed, settings**, reading from what you look at
to what you press. There is no refresh button and no propose button: the panel
re-reads on open, on every frame the stream pushes and on a 60-second timer, and the
review dialog has its own retry — so the one place a reader can force a read is
where something went wrong: the error banner carries a **重试** button
（`.dsse-error-retry` → `load(false, true)`）and draws nothing when there is no error.
The review entry is labelled with the word 建议 rather than an icon, and it carries
the pending count as a badge; it is the only way into the queue from the panel, so a
session whose sections are all empty but whose queue holds work still draws the
header. Its accessible name starts with the visible word (`建议 技能候选`) and its
tooltip says 技能候选, because a name that replaces the label rather than containing
it fails WCAG's label-in-name rule, and because the shortcut strip also calls its
rows "suggestions" — the two must not read as the same thing.

Between settings and review sits the **output-speed readout**. It answers one
question at a time and always answers it about something the reader just watched.
While output is arriving it shows the last two seconds, smoothed — "how fast is
this going right now". Once the step stops, the same badge becomes **the rate of
the step that just finished**, and stays there until the next one starts. Nothing
is averaged across earlier steps: a reader who just watched one answer wants that
answer's number, and a mean over five replies describes a history they did not
read. It also differs from the host's own capsule, which averages the whole
conversation: by the twentieth turn that mostly describes the first nineteen, and
this badge deliberately never falls back to it.

It reads from the `speed` route, which is a route of its own rather than a field on
`/panel`: the panel changes at turn boundaries, the speed changes while a turn
is running, and one refresh cadence cannot serve both. Nothing in the event stream
carries a token count during generation — the `usage` block arrives once, after
`message_stop` — so the live number is an estimate over a two-second window,
rescaled by a density learned from the provider's real count each time a step
settles. Four properties of that estimate are load-bearing:

* **It is linear in characters.** CJK runs about 0.75 tokens per character, ASCII
  words and spaces 0.25, punctuation 0.4. Rounding each chunk up on its own made
  the same text estimate four times as many tokens when it arrived one character
  at a time, so the number moved with how the network sliced the stream.
* **All three delta kinds count.** `text-delta`, `reasoning-delta` and
  `tool-call-delta` are the model generating tokens, and the host's own
  `isTokenDelta` counts all three. A meter blind to two of them read zero for the
  twenty seconds a reasoning model spends thinking and for the whole time a large
  `write` call is assembled — which is most of a coding session.
* **The divisor cannot collapse.** It is measured from the step's first token and
  capped at the window, never from "how far back the oldest surviving mark is":
  that older divisor fell from two seconds to the floor the moment one mark slid
  out, and turned 25 tok/s into 100 between two reads twenty milliseconds apart.
  A pause freezes the reading rather than stretching the divisor into a fake
  slowdown.
* **The density is learned slowly and dropped on a change of model.** It lives in
  0.4..2.5, moves 30% of the way towards each new sample rather than being
  overwritten, is only learned from a step of at least 20 tokens over 500ms, and
  is reset when `provider/model` changes — the tokenizer is the model's. A step
  that arrives in one frame (a cached reply flushed at once) settles nothing and
  teaches nothing, and a reply under four tokens may not replace a reading the
  reader actually watched.

**How the badge learns that something happened.** Polling on a fixed clock was the
first version, and it failed for a reason worth writing down: a reply takes three to
eight seconds, an idle timer fires every ten, so the badge was usually asked after
the thing it measures had already ended. A readout that only exists while a reply is
arriving is one nobody can find. The route therefore takes an `after=<revision>`
parameter and **holds the request open** until the meter moves or twenty-five
seconds pass — one request instead of thirty, and the answer arrives when the fact
does, not up to a period later. The revision moves on the first delta, again when
the step settles, and again when a reading is restored from disk. The client's
first request carries no `after` and comes back immediately, so the badge draws on
the first frame; every later one carries the revision it last saw. While the window
still holds output the client polls at 500ms instead: two readings a second still
reads as a rate, and over a remote tunnel it is half the requests for a number
that moves at the same cadence.

**What decides the next delay is the last answer's duration, not a constant.** Every
scheduling call happens after the response has arrived, so a number chosen there is
not a margin around the server's deadline — it is dead time in which nothing is
listening. A reply that lands in that gap is one the badge never sees, which is the
original symptom. So the client times each request: one that took about the full
window really was held, meaning this host honours `after`, and the next request goes
out at once so the next change is caught the instant it happens. One that came back
instantly was answered without waiting, and asking again at once would spin — that
host gets the idle spacing. A failed request retries after ten seconds: a missing
route or a restarting host is worth knocking on again, but not at either of the other
two rates.

The number is held for two seconds past the end of the window, and only while the
settled reading for that step has not arrived: the linger is a bridge across the gap
between the last delta and the settle, and the moment the settle is here the badge
switches to it rather than pulsing blue for a reply that is over. That repaint is
armed for every reading, live ones included: a reply goes quiet between paragraphs
and while a tool call is being assembled, and with a held request the next answer
can be half a minute away, so without it the last live number would sit there in
the live style long after it stopped being true. The settled rate is drawn in a
slightly quieter style, so it reads as a description of the step rather than of
this instant, and its tooltip carries the two numbers behind it (`120 tok / 2.0s`).
While output is arriving the tooltip and the label say *what* is being measured —
thinking, or generating a tool call — because the body has room for a number and a
unit only. A dash appears only when no step has ever settled: a zero is a
measurement, and the honest statement about a session that has produced nothing yet
is that there is no number. The badge stays in the header for the life of the
session. Only a host that has never once answered draws nothing: no `/speed` route
at all, a first request that failed, or a `200` carrying `ok: false` because that
host cannot measure. Switching conversations keeps the badge — whether a host can
measure is a fact about the host — but clears the number, and aborts the request
still in flight so an abandoned conversation does not keep a connection open until
the hold expires. It is deliberately not a `role="status"`: a value that changes
twice a second would be read aloud over the answer itself, so it is
`aria-live="off"` with the number in `aria-label` for anyone who wants it.

**The settled reading survives a restart.** The live number is a fact about the
last two seconds and is never written down; the settled reading of the last step
is, in the session file's `lastSpeed` field (`{ tokens, ms, at }`, `null` when
nothing has settled). It is written behind the existing one-second coalescing
write — the speed is not part of the `/panel` payload, so this never bumps the
panel revision — and read back through the same one-shot `load` the panel uses, so
a restart, a reload or a conversation reopened from last week still answers "how
fast was that reply" instead of falling back to a dash. When memory and disk
disagree, the reading with the later `at` wins. A backgrounded tab asks nothing at
all: `document.visibilityState === 'hidden'` clears the timers and aborts the
request in flight, and coming back asks at once.

The last-turn card carries its counts in the header, not in a strip below the
text: calls, commands, and files as labelled numbers, aligned on the title's
baseline so the row reads as one line rather than two that happen to sit at the
same height. The stats sit against the right edge — they are a readout about the
card, not a continuation of its title, and pushing them out leaves the title free
to use the width it has. This reverses an earlier version that kept them beside
the title; seeing the card in use settled it in favour of the edge. The header
carries no action button. It used to hold a **propose** button that wrote a hint
into the conversation; it was removed because the hint is not something a person
reaches for while reading the card, and a button nobody presses is a button that
steals width from the counts.

The header has no fixed height. It had one once, `min-height: 42px`, sized for
that propose button; when the button went the height stayed, and the title row —
which is one line of text — sat above roughly 40px of nothing. Three cards share
one `Card` component, so the leftover was in all three at once. Height now comes
from the content: one line plus 7px of padding on each side.

The summary below the header is capped at six lines (9.3em, against a 1.55em line
box) at 0.86em, and fades out when — and only when — there is more text than the
cap shows. The cap has been three lines, then five; five was still cutting
mid-thought often enough to matter, and six fits a typical turn's closing
paragraph. Smaller type is what pays for the extra line: the card sits beside the
conversation and should read as annotation, not as a second column of prose.

The cap lifts for exactly one reason: a click. Hovering does not open the card —
it reveals a round badge on the card's bottom edge, centred, with a chevron
pointing down, and clicking anywhere on the card opens it until it is clicked
again. Once open the badge stays put, whatever the pointer is doing, and points up
(`点击收起全文`): closing has to remain reachable at the moment the reader is
looking for it. The hint is not a button of its own: it is a `div` with
`pointer-events: none`, so a click on the hint is a click on the card beneath it,
and the whole card is the target. Making it a real button would have meant a
second thing to focus, a second click handler, and a second accessible name for
what is really just a line of text explaining the card.

The badge is positioned against the card (`position: absolute` inside a
`position: relative` card) rather than laid out under the summary, so revealing it
on hover costs no layout at all — the card does not grow, and the text below it in
the column does not move. The one case that reserved room was the open card: the inner
`.dsse-card-body` got `padding-bottom: 44px`, which cleared the 26px badge and its
8px offset with 10px to spare. **That badge and its reserved room went with the
inner card in round 4** — the host's `<section>` is the card now, and a click
anywhere on it still toggles the summary through the workbench's own chevron in
the tool strip.

There is no `title` on the badge. It has `pointer-events: none`, so it is never a
hit target and a native tooltip could not appear on it; `aria-label` carries the
same words for anyone reading the card with a screen reader.

A card with nothing hidden does not offer the interaction at all: no pointer
cursor, no hint, no tab stop, no `role="button"`.

The fade is measured, not assumed. A `Clip` component compares `scrollHeight`
against `clientHeight` in a layout effect and sets `data-clipped` on the result;
the stylesheet draws the gradient only for `data-clipped="true"` and, now, only
while the card is collapsed. Two things go wrong when the flag is hard-coded
instead: a one-line summary shorter than the 34px mask gets washed out by a fade
covering text that was never truncated, and a long summary is cut with no
indication that anything follows. A layout effect rather than a passive one,
because a passive effect runs after the browser has painted — every first render
would show one frame with clipped text and no fade.

The measurement stops while the card is open, deliberately. Lifting the cap is a
CSS change, so `scrollHeight` and `clientHeight` agree the moment the card opens;
a clip that measured there would read "nothing is hidden" and overwrite the one
fact that makes the card a toggle. The card would stay open but stop being
clickable, stop taking focus, and stop reporting `aria-expanded` — the keyboard
user who just opened it could no longer close it.

Candidate review is a click-open modal, not a pair of hover cards. The queue is on
the left and the selected candidate's description, body, `whenToUse`, and evidence
are on the right. It supports search, explicit approval and discard, and a second
confirmation before a discard removes a queue entry. Stale entries stay readable
but cannot be approved.

With `approvalMode: 'confirm'` the default, approving does not write a file — it
marks the candidate as awaiting a final draft. The row therefore stays visible
with a waiting notice and cannot be approved twice. Only a direct write or a
discard removes it, and removal is always by `id`: two candidates can share a name
once an older one goes stale.

The modal traps Tab focus while it is open, closes on Escape or the backdrop, and
returns focus to the review button. Its close transition leaves the controls
unreachable while it is fading out. Panel settings use the same modal pattern and
hold the summary switch, model picker, and side preference instead of interrupting
the cards themselves.

Typography follows the host rather than naming a platform font. The client reads
`fontFamily`, `fontSize`, and `lineHeight` from the conversation's computed style,
reads the code font from a host `code` or `pre` element when one exists, and watches
host class and inline-style mutations so a live font or size change reaches the
cards and both modals. Code labels use the host code font; everything else uses the
host conversation font.

**It needs a host restart.** The host discovers client bundles when its plugin
graph is rebuilt, and editing `package.json` does not trigger that. If the panel
does not appear after restarting, the Plugins page names the reason per entry.

**The cards below the header share one column（历史归档）.** `.dsse-cards-region` is the only
scroller; every fixed layer (skill popover, archive dialog, review and settings
dialogs) stays outside it so nothing can clip them. The three core cards are drawn
in priority order — **代理与任务 → 产出文件 → 技能与 MCP** — and each takes its
height from a density derived from the data, not from the viewport: a card with
something running gets `grow: 3` and no cap, a settled one drops to `grow: 1` and
its old fold cap, and an empty one keeps a 29px title row (`hideWhenEmpty: false`,
so the column keeps its shape and the 归档 entry stays reachable) — a future
secondary card can opt out with `hideWhenEmpty: true`. The weights live in one
table (`CORE_CARDS`, exported as `panelLayout` for tests) and reach the stylesheet
as inline custom properties, so there is no `ResizeObserver` and no measured
height anywhere in the layout. Opening a card by hand outranks the data until it
is folded back.

**What it cannot do, on purpose.** Every number in the cards comes from the host
route. The client holds no copy of the transcript; it re-reads `/panel` when the
panel opens, on every frame the stream pushes, and on a 60-second timer behind
those. A failed background refresh keeps the last good cards visible beside the
error instead of replacing them with an empty panel — and the error banner's own
**重试** keeps them too: the loading state belongs to a session whose answer has
never arrived, not to a reload of an answer already on screen. Dropping the payload there emptied
the whole rail for the length of the request, and an open settings dialog went with
it. The rail still uses measured geometry: `measure()` falls back to the documented
clamp formula when the host does not publish a width, and the placement function
reports `no-room` rather than overlapping the text. On a narrow window the cards
disappear and the handle remains, because a panel that cannot fit should not
squeeze the thing it is annotating.

### Skill evolution v2 (docs/45 Phase 1)

Five interaction changes, all on the frozen contract in `docs/45` §4.1.

**Ask for a skill, from the panel.** An icon-only button next to the review entry
posts `POST /propose { agent }`. The route only queues a hint for the next step —
a button that filed a candidate itself would produce an empty skill — so the answer
is a two-second inline note (`published` / `duplicate` / `exhausted` / `held` /
`off`, each one short Chinese line), never a dialog. The shortcut strip's edit mode
carries the same action with `{ agent, skill }`, which is the upgrade path from a
shortcut to a skill.

**Review without a black hole.** A row's state is the server's `stage`
(`pending` / `applied` / `failed`), never a client-only flag, so a refresh or a
second tab shows the same thing. Pressing approve replays the staged payload and
writes in one step: the answer carries `applied`, `path` and `ledgerEntryId`, and
the row then offers **撤销本次写入** (`POST /skills/rollback`) and **存为快捷方式**.
A refusal marks the row `failed` with the frozen code mapped to one sentence and a
retry. Rows are locked through a `pendingIds` Set and unlocked in `finally`, so no
failure can leave a button spinning. The detail pane has three tabs — 规程, Diff,
证据 — and the diff is drawn as React text nodes (`+`/`-`/`@@` classified by
`data-kind`), never as HTML.

**See which skill is doing what.** A skill pill is a button; clicking it opens a
fixed popover that reuses the activity popover's geometry (260–360px, left of the
column, viewport-clamped) and reads `GET /skills` **only when it is opened**, with
a 30-second client cache that every write invalidates. Nothing about the lifecycle
is added to `/panel`. The popover shows ownership, `stage`, `maturity`, the
description, the invocation policy, `paths` triggers, and the `uses / views /
patches`, `helpful / harmful`, `confidence` counters.

**Judge it, and govern it.** The same popover carries 👍 / 👎 (👎 opens three
preset reasons plus an optional note, all inside the popover — nothing is written
into the composer or the transcript), three governance switches (置顶 / 降权 /
锁定, optimistic with rollback through `POST /skills/rank`), and a two-step
**撤销上次变更** for an owned skill with a ledger entry. `Esc` closes and returns
focus to the pill that opened it; a click outside closes it too.

**Archive it, and clean up (v2 Phase 2).** An owned, unlocked skill can be
archived from the popover: **归档** arms into
「确认归档（移入 .archive/，可恢复）」 and disarms by itself after 2.5s; confirming
posts `POST /skills/archive { name }`, invalidates the `/skills` cache and re-reads,
and says where the skill went. An external or locked skill gets a disabled button
whose `title` says why, because neither is this plugin's to move. The
技能与 MCP card head carries a **归档** entry (`data-action="open-archive"`,
icon-only in a narrow column) that opens **技能归档与治理** — the only place that
reads the governance half of `/skills`, and only when opened. That dialog shows
the curator counts and the last sweep, offers a deterministic **预览清理（dry-run）**
and a two-step **执行清理** (`POST /skills/curator-run`, no model call either way),
and lists the archive box with a **恢复** button per row
(`POST /skills/restore`, re-entrancy guarded, and a refused restore keeps its row).

**Where a candidate came from, and whether it holds elsewhere (v2 Phase 2).** The
review dialog tags each candidate with its source (自动复盘 / 主动沉淀 / 对话提炼)
and leads the 证据 tab with a cross-session card: what the gate concluded
(证实 / 相关 / 矛盾 / 仅当前会话 / 未检索到), how many historical sessions were
scanned, and up to five excerpts with an outcome badge. Excerpts from other
conversations are drawn as React text nodes like everything else in this file.

**Terms.** The review entry's tooltip says 技能候选 and the shortcut strip says
快捷方式建议, so "建议" no longer names two different things.

### The offer at the end of a turn

Two surfaces read one answer and mean two different things.

**The chips** sit in `conversation.input.dock`, the row immediately above the
composer (`order: 30` — after the queue panel, because the queue describes what
was submitted and these describe what to do next). They appear once a turn has
finished and the input machine is back to its resting phase, and they stay while
you type: a reader halfway through a sentence still wants the other two offers.

**The ghost** is one line of italic text inside an empty composer, in the host's
own placeholder position, with the key drawn as a separate keycap so "Tab" is not
read as part of the sentence. `Tab` — or the right arrow — seeds the draft and
stops there. `Escape` is deliberately not ours: the host binds it to stopping the
running turn, and taking it to dismiss an offer would trade a real control for a
cosmetic one.

**A chip is a decision; a key is a start.** Clicking a chip seeds the draft and
then sends it, one microtask later, because `inputActions.submit()` reads the
*published* input snapshot rather than the editor and a synchronous send would
post whatever was in the box before the seed. Hitting Tab only seeds. That
difference is the whole point of having both, and it is why the two verbs are
tested separately in `test/client.test.mjs`.

Both surfaces walk through the host's public action face
(`inputActions.setDraft` / `persistDraft` / `submit`) rather than reaching into
the editor: the composer is Lexical, so assigning to a textarea's value is not a
gesture that exists here.

**An answer with nothing in it is not an answer.** The frame that announces the end
of a turn can arrive while the transcript is still settling, and the route then
reports nothing to go on — a second later the same session returns three good
steps. So an empty answer arms **one** retry, fifteen seconds later. One, not a
loop: the settlement race is over in seconds, and a session that genuinely has
nothing more to say must not become a poll, because every ask past the server's
one-minute failure memory is a call somebody pays for.

**It costs one call, and only when someone is looking.** `/suggestions` is asked
for by the composer, not by a turn-end handler, so a conversation nobody has open
costs nothing. At most one call per identical transcript (`suggest.js` keys the
answer on the turn plus the prompt body), a 60-second cooldown after a failure, a
15-minute expiry, and a 20-second timeout that is deliberately shorter than the
client's own 25-second patience (the thinking this model does is the budget here:
one 700-token call measured 12.6 s on the gateway the host uses) — an answer that lands after the reader has
started typing is worse than no answer. Nothing on this path is `await`ed by the
event loop, which is the defect Qoder shipped and fixed in 0.4.2.


**Only where there is a conversation body.** The host renders
`[data-conversation-content]` for a conversation, a settling one, and the
new-session page — and the column belongs on all three. A new session is exactly
where the quick card and the pending queue are worth seeing, so the overlay draws
there too. What it does *not* draw on is a page with no conversation body at all:
the plugin list, the MCP manager, and the other settings surfaces. That is the
question the layout can answer, and it is the rule the overlay follows.

It used to read `data-content-phase` and hide on `hero`, which conflated the
launcher with a new session and removed the panel from the page a person starts
on. The attribute is still watched — a phase change can restyle the body without
resizing it — but it no longer decides visibility. A host that publishes no
attribute is unaffected.

**Leaving the conversation is a subtree swap.** The host replaces everything
below its stable `[data-slot="main"]` node when the page changes: the conversation
slot, the content body, and every observer parked inside them are gone at once.
The overlay therefore watches that stable slot's direct children (never the
subtree — that would fire on every streamed token). When the body disappears the
next measurement finds nothing, hides the column, and hands the reserved width
back; when a body appears again the same record re-attaches the observers and
draws it.

Sizes are watched with a `ResizeObserver` that is **re-pointed at whatever body
exists now** on every measurement. A host that swaps the body leaves the old
observer attached to a detached node, and the column then keeps the box it had
before the swap — which is the "opened the sidebar and the column stayed in the
middle, closing it did not bring it back" report. The right column's open state is
read from either `data-rightbar-collapsed` (older hosts, absent while open) or
`data-dsh-header-rightbar-open` (newer hosts, present while open); either one
makes the column step aside.

**How it learns: a pushed stream, with a slow timer behind it.** The client holds
one `EventSource` open on `GET /api/ui-evolve/events?agent=…` and calls
`GET /api/ui-evolve/panel` whenever a frame arrives (`D-216`). A frame carries an
agent id and a counter and nothing else — it says only *that* this conversation may
have changed — so `/panel` is still the single place that decides what the panel
looks like. `REFRESH_MS` in `lib/client.js` is 60 seconds and is a
floor, not the mechanism: it covers three things no event in this process can
report — the pending-candidate count (read from a **global** queue that another
session's detector writes), touched-file sizes (a `stat` taken at read time, so a
file changed by another process produces no event at all), and the skill
*catalog* — a skill appearing, disappearing or being shadowed on disk. A skill
being **used** is a session event and does push; what the timer covers is the
registry those uses are described against.

An earlier stream is worth knowing about (`D-70` → `D-73` → `D-74`). It reported
the same thing and was removed: back then it *was* the fast path, so the only
channel that saw those three things had to be slowed from 8 seconds to 60, and
nothing else got faster to make up for it — a narrower view of the world, not a
fresher one.

The trade here has the same shape, and it is worth stating rather than hiding:
those three blind spots are still on a 60-second timer, so a change to the global
candidate queue can now take up to a minute to appear where it used to take eight
seconds. What the stream buys is the session-driven changes — a turn starting or
ending, a skill use, an MCP call, a summary landing — which now arrive within a
round trip instead of within eight seconds. The interval could have stayed at 8
seconds and the blind spots would have kept their old latency for free; it did not
because paying a request every 8 seconds forever to catch something rare is the
cost this whole change exists to remove. `D-219` records why this is not a re-run
of that decision.
