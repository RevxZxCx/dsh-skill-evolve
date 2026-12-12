// Prove the checklist assertions can fail.
//
// Each mutation is applied to an in-memory copy, the relevant suites are run, and
// the file is restored from the bytes that were on disk. `git checkout` is never
// used: an earlier review lost a whole round of uncommitted work that way.
//
// Two things in this script exist because they bit me:
//   * anchors are written with LF, so both sides are normalised before matching
//     and each file's own endings are put back afterwards. The tree is all-LF
//     today, but a checkout with core.autocrlf on is not.
//   * a mutation whose anchor does not match is reported as NOT APPLIED and counts
//     as a failure. Otherwise "survived" (a real coverage gap) and "never ran"
//     (a broken script) look identical in the output.

import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeWithRetry } from './write-with-retry.mjs'
import { clearProgress, progressPrefix, reportProgress } from './mutation-progress.mjs'

// Resolved from this file, not hard-coded: a fixed path makes the script patch one
// checkout while running another checkout's tests, which reports a genuinely
// killed mutation as SURVIVED.
const repo = fileURLToPath(new URL('..', import.meta.url))

const mutations = [
  {
    label: 'the first answer never says it is loading',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          stillLoading === true && error === ''`,
    to: `          false && stillLoading === true && error === ''`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'loading counts as content again',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'const showTurn = turnHasContent',
    to: "const showTurn = state.status === 'loading' || turnHasContent",
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the header stats fall back to the old title-only metadata',
    file: 'packages/ui-evolve/lib/client.js',
    from: "                      className: 'dsse-head-stats',\n                      children: [\n                        jsxs('span', { className: 'dsse-head-stat', children: [jsx('b', { children: String(delivered.length) }), jsx('span', { children: '个文件' })] }),",
    to: "                      className: 'dsse-head-stats-gone',\n                      children: [\n                        jsxs('span', { className: 'dsse-head-stat', children: [jsx('b', { children: String(delivered.length) }), jsx('span', { children: '个文件' })] }),",
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the candidates button loses its label',
    file: 'packages/ui-evolve/lib/client.js',
    from: "jsx('span', { children: '建议' }),",
    to: "jsx('span', { children: '' }),",
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a staged approval deletes its row anyway',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'if (outcome?.staged === true) {',
    to: 'if (false) {',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'deciding a row filters by name instead of id',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'list: previous.list.filter((entry) => entry.id !== id)',
    to: 'list: previous.list.filter((entry) => entry.name !== name)',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the decide request forgets the session',
    file: 'packages/ui-evolve/lib/client.js',
    from: "const path = props.sessionId === undefined ? '/candidates' : `/candidates?agent=${encodeURIComponent(props.sessionId)}`",
    to: "const path = '/candidates'",
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the dialog close transition collapses to nothing',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'closeTimer.current = setTimeout(props.onClose, 180)',
    to: 'closeTimer.current = setTimeout(props.onClose, 0)',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'candidate search no longer filters the queue',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'toLowerCase().includes(needle) === false) return false',
    to: 'toLowerCase().includes(needle) === false) return true',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the trigger stops announcing that the dialog expanded',
    file: 'packages/ui-evolve/lib/client.js',
    from: "'aria-expanded': open,",
    to: "'aria-expanded': false,",
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a stale row becomes approvable again',
    file: 'packages/ui-evolve/lib/client.js',
    // Two approve branches share the class and the action name; the disabled
    // line beside the action is what makes this the stale one.
    from: `                        'data-action': 'approve',
                        disabled: true,`,
    to: `                        'data-action': 'approve',
                        disabled: busy !== '',`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the decide route accepts any content type',
    file: 'packages/ui-evolve/lib/api.js',
    from: 'if (declaredType.length > 0 && !isJson) {',
    to: 'if (false) {',
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'a nameless decision is allowed through',
    file: 'packages/ui-evolve/lib/api.js',
    from: 'if (name.length === 0 && id === undefined) {',
    to: 'if (false) {',
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'the description is sent untruncated',
    file: 'packages/ui-evolve/lib/api.js',
    from: 'description: clampText(row.description, 160),',
    to: "description: String(row.description ?? ''),",
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'the body is sent untruncated',
    file: 'packages/ui-evolve/lib/api.js',
    from: 'body: clampText(row.body, 4000),',
    to: "body: String(row.body ?? ''),",
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'the evidence list stops being capped',
    file: 'packages/ui-evolve/lib/api.js',
    from: '? row.evidence.slice(0, 6).map((entry) => ({',
    to: '? row.evidence.map((entry) => ({',
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'Escape no longer closes the dialog',
    file: 'packages/ui-evolve/lib/client.js',
    // Three Escape handlers exist now (the modal, the queue search, the model
    // search). The comment is what names the modal's own guard.
    from: `if (event?.key === 'Escape') {
            // A search box inside the dialog owns Escape first`,
    to: `if (false) {
            // A search box inside the dialog owns Escape first`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'selecting another candidate stops switching the detail',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'onClick: () => onSelect(row.id),',
    to: 'onClick: () => {},',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the panel stops reading the host font family',
    file: 'packages/ui-evolve/lib/client.js',
    from: "publish('--dsse-font-family', style.fontFamily)",
    to: "publish('--dsse-font-family', '')",
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a refresh failure discards the last good cards',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'setState((prior) => ({ status: "ready", data: prior.data }))',
    to: 'setState({ status: "ready", data: undefined })',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'Tab can escape when focus is outside the dialog',
    file: 'packages/ui-evolve/lib/client.js',
    from: "if (typeof node.contains === 'function' && !node.contains(document.activeElement)) {",
    to: 'if (false) {',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'an older panel response overwrites the newer session',
    file: 'packages/ui-evolve/lib/client.js',
    // This guard stands at both ends of the same loader — the try arm keeps a
    // stale reply from landing, the catch arm keeps a stale failure from landing.
    // The anchor carries the session check and the first line of the comment
    // below it so that it names the try arm alone; the bare guard lines match
    // twice and `split/join` would disable both while claiming to test one.
    from: `if (request !== panelRequest.current) return
            if ((liveSessionId() || bridge.sessionId) !== target) return
            // A sanity assert, not the cross-session guard — that is the check`,
    to: `if (false) return
            if ((liveSessionId() || bridge.sessionId) !== target) return
            // A sanity assert, not the cross-session guard — that is the check`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'an older candidate response replaces the latest queue',
    file: 'packages/ui-evolve/lib/client.js',
    // Matched twice for the same reason as the panel loader above.
    from: `if (request !== loadRequest.current) return
          if (payload?.available === false) {`,
    to: `if (false) return
          if (payload?.available === false) {`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'an older config response rolls back the latest choice',
    file: 'packages/ui-evolve/lib/client.js',
    // Matched twice for the same reason as the panel loader above.
    from: `          if (request !== configRequest.current) {
            if (topReq !== 0 && topReq === topCardRequest.current) load(true, true)
            return undefined
          }`,
    to: `          if (false) {
            if (topReq !== 0 && topReq === topCardRequest.current) load(true, true)
            return undefined
          }`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'identical typography is written back and re-triggers the observer',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'if (value && rootStyle.getPropertyValue(name) !== value) rootStyle.setProperty(name, value)',
    to: 'if (value) rootStyle.setProperty(name, value)',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'code element mutations no longer refresh typography',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'if (typographyChanged(mutations)) syncHostTypography()',
    to: 'if (false) syncHostTypography()',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'plugin teardown leaves typography observers and variables behind',
    file: 'packages/ui-evolve/lib/client.js',
    from: '          stopHostTypography()\n',
    to: '',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'MCP servers ignore the shared recency clock',
    file: 'packages/ui-evolve/lib/api.js',
    from: '.sort((a, b) => (b.lastUsed - a.lastUsed) || a.server.localeCompare(b.server))',
    to: '.sort((a, b) => a.server.localeCompare(b.server))',
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'MCP tool calls stop updating recency',
    // The server-name parsing and the recency stamp moved into
    // `lib/session-state.js`; `lib/index.js` now just hands over the full tool
    // name. The anchor moved with the code rather than being loosened.
    file: 'packages/ui-evolve/lib/session-state.js',
    from: '    if (server.length > 0) entry.servers.set(server, ++entry.sequence)',
    to: '    if (false) entry.servers.set(server, ++entry.sequence)',
    suites: ['test/index.test.mjs'],
  },
  {
    label: 'the merged activity list stops sorting by recency',
    file: 'packages/ui-evolve/lib/client.js',
    from: '].sort((a, b) => b.lastUsed - a.lastUsed)',
    to: '].sort(() => 0)',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'an empty activity list claims to be live',
    file: 'packages/ui-evolve/lib/client.js',
    from: `      if (list.length === 0) return 'empty'`,
    to: `      if (list.length === 0) return 'live'`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'switching the activity card off still asks the route',
    file: 'packages/ui-evolve/lib/client.js',
    from: `        enabled: config !== undefined && config?.showActivityCard !== false,`,
    to: `        enabled: true,`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the error banner retry does nothing',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                    onClick: () => { void load(false, true) },`,
    to: `                    onClick: () => {},`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the top row drops below the segment switch',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-col-top .dsse-top-row{z-index:3}`,
    to: `.dsse-col-top .dsse-top-row{z-index:2}`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a narrow column keeps the controls it cannot fit',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-monitor[data-narrow="true"] .dsse-propose-wrap,.dsse-monitor[data-narrow="true"] .dsse-settings-open{display:none}`,
    to: `.dsse-monitor[data-narrow="true"] .dsse-propose-wrap,.dsse-monitor[data-narrow="true"] .dsse-settings-open{display:flex}`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'an empty card still draws its hidden body',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-cards-region > .dsse-card[data-density="empty"] > .dsse-card-body{display:none}`,
    to: `.dsse-cards-region > .dsse-card[data-density="empty"] > .dsse-card-body{display:block}`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the decide request forgets which row it came from',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'body: JSON.stringify({ id, name, action }),',
    to: 'body: JSON.stringify({ name, action }),',
    suites: ['test/client.test.mjs'],
  },
  {
    // Two candidates can share a name, and `findByName` prefers the live one, so
    // dropping the id lookup makes a discard aimed at a stale row hit its twin.
    label: 'the decision resolves by name and ignores the id',
    file: 'packages/skill-evolve/lib/index.js',
    from: `    return queue.find((entry) => entry.id === id)
  }
  return findByName(queue, name)`,
    to: `    const exact = queue.find((entry) => entry.id === id)
    if (exact !== undefined) return exact
  }
  return findByName(queue, name)`,
    suites: ['test/review-fixes.test.mjs'],
  },
  // P1 from the review: a manual refresh must not drop the payload it already has.
  {
    label: 'a manual refresh empties the rail while the new answer is in flight',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'if (quiet !== true) setState((prior) => (prior.status === "ready" ? prior : { ...prior, status: "loading" }))',
    to: 'if (quiet !== true) setState((prior) => ({ ...prior, status: "loading" }))',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the queue button is named by something other than the word on it',
    file: 'packages/ui-evolve/lib/client.js',
    from: "'aria-label': '建议 技能候选',",
    to: "'aria-label': '候选审核',",
    suites: ['test/client.test.mjs'],
  },
  // Round two: the fade is a measurement, not a constant, and hidden chrome must
  // not take the settings dialog down with it.
  {
    label: 'the fade is drawn whether or not anything is hidden',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'const hidden = node.scrollHeight > node.clientHeight + 1',
    to: 'const hidden = true',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the fade is never drawn, so clipped text just stops',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'const hidden = node.scrollHeight > node.clientHeight + 1',
    to: 'const hidden = false',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the card region loses its priority order',
    file: 'packages/ui-evolve/lib/client.js',
    from: '            children: [activityCard, filesCard, skillsCard],',
    to: '            children: [skillsCard, filesCard, activityCard],',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a manual card expansion no longer outranks the data',
    file: 'packages/ui-evolve/lib/client.js',
    from: `      if (expanded === true) return { grow: 3, floor: base.floor, cap: 'none' }`,
    to: `      if (false) return { grow: 3, floor: base.floor, cap: 'none' }`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the file count is reported as the folded count',
    file: 'packages/ui-evolve/lib/client.js',
    from: "jsx('b', { children: String(delivered.length) })",
    to: "jsx('b', { children: String(ordered.length) })",
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'an absent skill half is reported as an empty queue',
    file: 'packages/ui-evolve/lib/api.js',
    from: '    if (Array.isArray(rows) === false) {',
    to: '    if (false) {',
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'a propose with no skill half reports success again',
    file: 'packages/ui-evolve/lib/api.js',
    from: '    if (outcome === undefined) return { ok: false, reason: THE_SKILL_HALF_IS_ABSENT }',
    to: '    if (false) return { ok: false, reason: THE_SKILL_HALF_IS_ABSENT }',
    suites: ['test/api.test.mjs'],
  },
  // Round: the output card became the session's list of edited files, folded at
  // four rows with the way out on the card, and every row opens a preview.
  {
    label: 'the output card folds at five rows again',
    file: 'packages/ui-evolve/lib/client.js',
    from: '        : [{ key: \'folded\', label: \'\', files: fresh.concat(earlier).slice(0, FOLDED_FILES) }]',
    to: '        : [{ key: \'folded\', label: \'\', files: fresh.concat(earlier).slice(0, 5) }]',
    suites: ['test/client.test.mjs'],
  },
  {
    // Replacing the folded branch outright is not a mutation, it is a syntax
    // error: the ternary keeps a `?` arm and loses its `:`. A suite that cannot
    // parse prints no tally, and the runner records that as "not testable" —
    // which reads exactly like "nothing noticed". So the mutant keeps both arms
    // and simply never takes the open one.
    label: 'the output card is folded even once it is open',
    file: 'packages/ui-evolve/lib/client.js',
    from: '      const groups = filesExpanded === true',
    to: '      const groups = false',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the rows are re-sorted by modification time',
    file: 'packages/ui-evolve/lib/client.js',
    from: '      const ordered = files\n',
    to: '      const ordered = files.slice().sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0))\n',
    suites: ['test/client.test.mjs'],
  },
  {
    // The list keeps claiming to be open, so a folded card gets a scroll box it
    // does not need and the CSS rule stops matching the state it describes.
    label: 'a folded list claims to be open',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                    className: 'dsse-list dsse-files',
                    'data-open': filesExpanded === true ? 'true' : 'false',`,
    to: `                    className: 'dsse-list dsse-files',
                    'data-open': 'true',`,
    suites: ['test/client.test.mjs'],
  },
  {
    // The control disappears. This is the shape DEF-51 described: the header still
    // says how many there are, the list shows seven, and nothing says the rest exist.
    label: 'the way out is never drawn at all',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                headAction: hiddenFiles > 0 || filesExpanded`,
    to: `                headAction: false`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a card that already fits still offers to expand',
    file: 'packages/ui-evolve/lib/client.js',
    from: '                headAction: hiddenFiles > 0 || filesExpanded',
    to: '                headAction: ordered.length > 0 || filesExpanded',
    suites: ['test/client.test.mjs'],
  },
  {
    // A button that does nothing when pressed promises what the Host cannot do.
    label: 'every row is a button, whether or not it can open anything',
    file: 'packages/ui-evolve/lib/client.js',
    from: '                          const openable = gone === false && canPreview === true && typeof file.address === \'string\' && file.address.length > 0',
    to: '                          const openable = gone === false && typeof file.address === \'string\' && file.address.length > 0',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the rows are never clickable at all',
    file: 'packages/ui-evolve/lib/client.js',
    from: '                          const openable = gone === false && canPreview === true && typeof file.address === \'string\' && file.address.length > 0',
    to: '                          const openable = false',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a row opens the first file instead of its own',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                                    onClick: (event) => {
                                      spawnRipple(event?.currentTarget?.parentElement, event)
                                      openFile(file.address)
                                    },`,
    to: `                                    onClick: (event) => {
                                      spawnRipple(event?.currentTarget?.parentElement, event)
                                      openFile(ordered[0].address)
                                    },`,
    suites: ['test/client.test.mjs'],
  },
  {
    // The sidebar throws whenever no conversation is adopted, which happens on
    // every session switch. Without the guard the throw escapes into the render.
    label: 'a preview that fails takes the cards with it',
    file: 'packages/ui-evolve/lib/client.js',
    from: `        try {
          openResource(address)
        } catch {}`,
    to: `        openResource(address)`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the rows advertise a preview they cannot open',
    file: 'packages/ui-evolve/lib/client.js',
    from: '      const canPreview = typeof openResource === \'function\'',
    to: '      const canPreview = true',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the panel never asks whether this host has a sidebar',
    file: 'packages/ui-evolve/lib/client.js',
    // Two `sidebarRight` injections now exist -- file preview and the browser tab
    // -- so the anchor has to include the line that tells them apart. A bare
    // `ctx.inject(["sidebarRight"]` matched both and the suite refused to run,
    // which is the right failure: a mutation that silently hit the wrong block
    // would report the feature as covered when it had been broken somewhere else.
    from: `      ctx.inject(["sidebarRight"], (child) => {
        const sidebar = child.sidebarRight
        if (sidebar === undefined || typeof sidebar.openResource !== "function") return`,
    to: `      ctx.inject(["nothingAtAll"], (child) => {
        const sidebar = child.sidebarRight
        if (sidebar === undefined || typeof sidebar.openResource !== "function") return`,
    suites: ['test/client.test.mjs'],
  },
  {
    // Two resets, one channel. `apply` clears it on the plugin's own teardown and
    // the injected effect clears it on the sidebar's; losing either one leaves the
    // channel bound to a service the Host has already taken away, so a later click
    // reaches an interface that is no longer there. Neither was covered before:
    // the old assertion counted an empty log, which is the same shape as "nothing
    // was ever opened".
    label: 'a torn-down panel keeps its preview channel',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          bridge.open = false
          bridge.listeners.clear()
          openResource = undefined`,
    to: `          bridge.open = false
          bridge.listeners.clear()`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the sidebar effect gives back nothing on teardown',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          () => () => {
            // See the preview injection above for why this is guarded.
            if (openBrowserTab === mine) openBrowserTab = undefined
          },`,
    to: `          () => () => {},`,
    suites: ['test/client.test.mjs'],
  },
  {
    // The card is allowed to hide generated files only because it says so and
    // keeps a way to show them. Each of the three parts is load-bearing: without
    // the flag nothing is classified, without the count the header claims a list
    // it is not showing, and without the gate on the badge a session whose only
    // files are generated would show "0 个文件" with no way in.
    label: 'a dependency is listed as the reader\'s own work',
    file: 'packages/ui-evolve/lib/deliverable.js',
    from: `    if (UNDELIVERABLE_DIRS.has(folded) === true) return false`,
    to: `    if (false) return false`,
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'a lockfile is listed as the reader\'s own work',
    file: 'packages/ui-evolve/lib/deliverable.js',
    from: `  return DELIVERABLE_SUFFIXES.has(name.slice(dot + 1).toLowerCase())`,
    to: `  return true`,
    suites: ['test/api.test.mjs'],
  },




  {
    label: 'every file counts as written this turn',
    file: 'packages/ui-evolve/lib/api.js',
    from: `    const turn =
      turnPaths !== undefined
        ? turnPaths.has(absolute)
        : Number.isFinite(recordedTurn) && Number.isFinite(turnNow)
          ? recordedTurn === turnNow
          : false`,
    to: `    const turn = true`,
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'a relative path is compared without being resolved',
    file: 'packages/ui-evolve/lib/api.js',
    from: `    turnPaths.add(raw.startsWith('/') || /^[A-Za-z]:[\\\\/]/.test(raw) ? raw : join(cwd ?? process.cwd(), raw))`,
    to: `    turnPaths.add(raw)`,
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'the folded card keeps the list order instead of this turn first',
    file: 'packages/ui-evolve/lib/client.js',
    from: `        : [{ key: 'folded', label: '', files: fresh.concat(earlier).slice(0, FOLDED_FILES) }]`,
    to: `        : [{ key: 'folded', label: '', files: ordered.slice(0, FOLDED_FILES) }]`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the generated files are mixed in with the reader\'s work',
    file: 'packages/ui-evolve/lib/client.js',
    from: `      const delivered = ordered.filter((file) => file.deliverable === true)`,
    to: `      const delivered = ordered`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a card holding only generated files offers no way in',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                headAction: hiddenFiles > 0 || filesExpanded`,
    to: `                headAction: ordered.length > FOLDED_FILES || filesExpanded`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the card never opens into groups',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                      'data-group': group.key,`,
    to: `                      'data-group': 'folded',`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the older files are dropped instead of grouped',
    file: 'packages/ui-evolve/lib/client.js',
    from: `            { key: 'earlier', label: earlier.length > 0 && fresh.length > 0 ? '更早' : '', files: earlier },`,
    to: `            { key: 'earlier', label: earlier.length > 0 && fresh.length > 0 ? '更早' : '', files: [] },`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the older group has no heading at all',
    file: 'packages/ui-evolve/lib/client.js',
    from: `            { key: 'earlier', label: earlier.length > 0 && fresh.length > 0 ? '更早' : '', files: earlier },`,
    to: `            { key: 'earlier', label: '', files: earlier },`,
    suites: ['test/client.test.mjs'],
  },

  {
    label: 'the group heading is styled as loud as a row',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-group-label{margin:0;padding:2px 6px 0;color:var(--dsw-alias-label-tertiary,#8b92a1);`,
    to: `.dsse-group-label{margin:0;padding:2px 6px 0;color:red;`,
    suites: ['test/client.test.mjs'],
  },

  {
    label: 'the groups run together with no gap',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-group + .dsse-group{margin-top:6px}`,
    to: ``,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'an orphaned file is listed with no address',
    file: 'packages/ui-evolve/lib/api.js',
    from: 'address: resourceAddress(sessionId ?? \'\', cwd, absolute),',
    to: 'address: \'\',',
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'a path outside the workspace keeps its absolute form with the separators intact',
    file: 'packages/ui-evolve/lib/api.js',
    // Double-quoted on purpose: the anchor has to contain two literal
    // backslashes, and in a single-quoted literal each pair would already have
    // collapsed to one by the time the anchor is built.
    from: "  const normalized = path.replace(/\\\\/g, '/')",
    to: '  const normalized = path',
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'the session id goes into the address unencoded',
    file: 'packages/ui-evolve/lib/api.js',
    from: '  return `dsh-resource://file/session/${encodeSegment(sessionId)}/${encoded}`',
    to: '  return `dsh-resource://file/session/${sessionId}/${encoded}`',
    suites: ['test/api.test.mjs'],
  },
  {
    label: 'the turn fallback is listed oldest first',
    file: 'packages/ui-evolve/lib/api.js',
    from: '  const fallback = newestFirstOf(previous === undefined ? [] : (previous.paths ?? []), false)',
    to: '  const fallback = newestFirstOf(previous === undefined ? [] : (previous.paths ?? []), true)',
    suites: ['test/api.test.mjs'],
  },
  // Round three: the 上一轮 card grew two reasons to open, the header lost its
  // button, and the cap moved from three lines to five.
  //
  // What decides the column's life moved with the host: whether a page has a
  // conversation body, whether the stable page slot saw it replaced, and which
  // of the host's two right-column flags says "open". Each of these has a test
  // that fails when the anchor is mutated, which is the reason they are here.
  {
    label: 'the newer right-column open flag is ignored',
    file: 'packages/ui-evolve/lib/client.js',
    from: '      if (frame.hasAttribute("data-dsh-header-rightbar-open") === true) return true',
    to: '      if (frame.hasAttribute("data-dsh-header-rightbar-open") === false) return true',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the page observer watches the conversation slot instead of the stable one',
    file: 'packages/ui-evolve/lib/client.js',
    from: '            if (node.hasAttribute("data-slot") === true) highest = node',
    to: '            if (node.hasAttribute("data-slot") === true && highest === null) highest = node',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the page slot climb ignores the frame boundary and lands on the root slot',
    file: 'packages/ui-evolve/lib/client.js',
    from: '          if (frame !== null && fromContent !== null) return fromContent',
    to: '          if (fromContent !== null) return fromContent',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the page observer watches whole subtrees, one record per streamed token',
    file: 'packages/ui-evolve/lib/client.js',
    from: '          pageObserver.observe(pageSlot, { childList: true })',
    to: '          pageObserver.observe(pageSlot, { childList: true, subtree: true })',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the size observer keeps watching the conversation body the host replaced',
    file: 'packages/ui-evolve/lib/client.js',
    from: '          if (content === observedContent && observer !== null) return',
    to: '          if (observer !== null) return',
    suites: ['test/client.test.mjs'],
  },
  {
    // The badge is the only visual cue that a summary is folded away. Its words
    // moved onto `aria-label` when it became an icon, so a build that dropped that
    // label would still look right and would announce nothing.
    label: 'the expand button carries no words for a screen reader',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                            'aria-label': expanded === true ? '点击收起全文' : '点击展开全文',`,
    to: `                            'aria-label': '',`,
    suites: ['test/client.test.mjs'],
  },
  {
    // The turn's badge moved into the header switch row, so the chevron whose
    // direction says "open" or "closed" lives on .dsse-recap-expand now.
    label: 'the expand button is a line of text again',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                            children: jsx(Icon, { name: 'chevron', up: expanded === true }),`,
    to: `                            children: '展开',`,
    suites: ['test/client.test.mjs'],
  },
  {
    // The row is centred under the list it belongs to. Left-aligned it reads as
    // another row of the list — a file with no name.
    label: 'a folded card floats the badge off-centre',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-card[data-open="false"] .dsse-expand{position:absolute;left:50%;bottom:6px;transform:translateX(-50%)}`,
    to: `.dsse-card[data-open="false"] .dsse-expand{position:absolute;left:8px;bottom:6px}`,
    suites: ['test/client.test.mjs'],
  },
  {
    // Floating is where it started, and where it drew a circle on top of a file
    // name. Any state that puts it back over the content is the defect again.
    label: 'a folded card takes a line away from its list to park the badge',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-card[data-open="false"] .dsse-expand{position:absolute;left:50%;bottom:6px;transform:translateX(-50%)}`,
    to: `.dsse-card[data-open="false"] .dsse-expand{position:static;margin:6px auto 0}`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the expand button is a square',
    file: 'packages/ui-evolve/lib/client.js',
    from: `width:26px;height:26px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.12));border-radius:999px;`,
    to: `width:26px;height:26px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.12));border-radius:4px;`,
    suites: ['test/client.test.mjs'],
  },
  {
    // `pointer-events:none` is what makes a click on the badge a click on the card.
    // Without it the badge is a dead patch inside the one target the card offers.
    label: 'a click on the expand button lands on nothing',
    file: 'packages/ui-evolve/lib/client.js',
    from: `user-select:none;pointer-events:none;opacity:0`,
    to: `user-select:none;opacity:0`,
    suites: ['test/client.test.mjs'],
  },
  {
    // The two badges are different elements — a `div` and a `button` — and the
    // browser gives a button `border-box` but a div `content-box`. Without this
    // declaration the same `width:26px` renders 26px in one card and 28px in the
    // other, which is exactly the mismatch this round was asked to remove.
    label: 'the two badges stop measuring the box the same way',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-expand{box-sizing:border-box;`,
    to: `.dsse-expand{`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the badge stops being a control at all',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                      className: 'dsse-head-toggle dsse-expand-action',`,
    to: `                      className: 'dsse-head-toggle',`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the badge never turns its chevron over',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                        jsx(Icon, { name: 'chevron', up: filesExpanded === true }),`,
    to: `                        jsx(Icon, { name: 'chevron', up: false }),`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the badge says the same thing open and closed',
    file: 'packages/ui-evolve/lib/client.js',
    from: "                      'aria-label': filesExpanded ? '收起文件' : `显示其余 ${hiddenFiles} 个`,",
    to: "                      'aria-label': '展开',",
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the badge forgets whether it is open',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                      'aria-expanded': filesExpanded === true,`,
    to: `                      'aria-expanded': false,`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the badge answers no click',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                      onClick: () => setFilesOpen(filesExpanded === false),`,
    to: `                      onClick: undefined,`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'folded file list hides data-has-more marker',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                    'data-has-more': hiddenFiles > 0 && filesExpanded === false ? 'true' : 'false',`,
    to: `                    'data-has-more': 'false',`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the header toggle loses pointer events',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-expand-action{pointer-events:auto;font:inherit}`,
    to: `.dsse-expand-action{pointer-events:none;font:inherit}`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the header toggle does not look pressable',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-head-toggle{margin-left:auto;display:inline-flex;align-items:center;gap:3px;padding:2px 6px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:max(.78em,10.5px);cursor:pointer;white-space:nowrap;pointer-events:auto;transition:background-color 140ms var(--dsse-ease-smooth,ease),color 140ms var(--dsse-ease-smooth,ease),transform 120ms var(--dsse-ease-spring,ease)}`,
    to: `.dsse-head-toggle{margin-left:auto;display:inline-flex;align-items:center;gap:3px;padding:2px 6px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:max(.78em,10.5px);white-space:nowrap;pointer-events:auto;transition:background-color 140ms var(--dsse-ease-smooth,ease),color 140ms var(--dsse-ease-smooth,ease),transform 120ms var(--dsse-ease-spring,ease)}`,
    suites: ['test/client.test.mjs'],
  },
  {
    // An open recap is the one place the badge must stay on screen without the
    // pointer: the way back out is not something a reader should have to hunt for.
    label: 'an open recap hides the way out until the pointer comes back',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-recap[data-expanded="true"] .dsse-expand,\n/* The summary`,
    to: `/* The summary`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a folded file list stops without saying so',
    file: 'packages/ui-evolve/lib/client.js',
    from: `.dsse-files[data-open="false"]{max-height:calc(7 * 26px + 16px);overflow:hidden}`,
    to: `.dsse-files[data-open="false"]{max-height:calc(7 * 26px + 16px)}`,
    suites: ['test/client.test.mjs'],
  },
  {
    // Closing has to stay reachable. Gating the badge on the pointer while the card
    // is open hides the way out at the moment the reader is looking for it.
    label: 'an open card hides the way out while the pointer is elsewhere',
    file: 'packages/ui-evolve/lib/client.js',
    from: `      const turnHinted = turnExpandable === true && (turnPinned === true || turnHovered === true)`,
    to: `      const turnHinted = turnExpandable === true && turnHovered === true`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'an open card offers to open itself again',
    file: 'packages/ui-evolve/lib/client.js',
    from: `                    hint: turnHinted === true ? (expanded === true ? '点击收起全文' : '点击展开全文') : undefined,`,
    to: `                    hint: turnHinted === true ? '点击展开全文' : undefined,`,
    suites: ['test/client.test.mjs'],
  },
  {
    // A chevron that points the same way in both states is decoration; the direction
    // is the only thing saying whether the next click opens or closes.
    label: 'the chevron points down even when the card is open',
    file: 'packages/ui-evolve/lib/client.js',
    from: `children: jsx('path', { d: props.up === true ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6' })`,
    to: `children: jsx('path', { d: 'M6 9l6 6 6-6' })`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the summary is capped at three lines again',
    file: 'packages/ui-evolve/lib/client.js',
    from: '.dsse-clip .dsse-text{max-height:9.3em;overflow:hidden}',
    to: '.dsse-clip .dsse-text{max-height:5.2em;overflow:hidden}',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'expanding no longer lifts the cap',
    file: 'packages/ui-evolve/lib/client.js',
    from: '.dsse-clip[data-expanded="true"] .dsse-text{max-height:none}',
    to: '.dsse-clip[data-expanded="true"] .dsse-text{max-height:7.75em}',
    suites: ['test/client.test.mjs'],
  },
  {
    // The regression this pair exists to kill. Before the split the summary badge
    // carried one unconditional margin rule, so every summary was a line taller
    // than the text it held -- the same empty band the file card had just been rid
    // of, reintroduced on the element the card rules do not reach.
    label: 'the summary badge goes back to one placement for both states',
    file: 'packages/ui-evolve/lib/client.js',
    from: '.dsse-recap[data-expanded="false"] .dsse-expand{position:absolute;left:50%;bottom:6px;transform:translateX(-50%)}',
    to: '.dsse-recap .dsse-expand{margin:6px auto 0}',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'an open summary keeps the badge floating on its last line',
    file: 'packages/ui-evolve/lib/client.js',
    from: '.dsse-recap[data-expanded="true"] .dsse-expand{position:static;left:auto;bottom:auto;transform:none;margin:6px auto 0}',
    to: '.dsse-recap[data-expanded="true"] .dsse-expand{position:absolute;left:50%;bottom:6px;transform:translateX(-50%)}',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the fade is drawn over an expanded summary too',
    file: 'packages/ui-evolve/lib/client.js',
    from: '.dsse-recap .dsse-clip[data-clipped="true"][data-expanded="false"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:30px;',
    to: '.dsse-recap .dsse-clip[data-clipped="true"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:30px;',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the click writes the pointer tag, so moving away unpins the card',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'onClick: () => setPinnedTurn(turnPinned === true ? "" : turnId),',
    to: 'onClick: () => setHoverTurn(turnPinned === false ? "" : turnId),',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'hovering no longer expands the card',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'onMouseEnter: () => setHoverTurn(turnId),',
    to: 'onMouseEnter: () => undefined,',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'leaving the card leaves it expanded',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'onMouseLeave: () => setHoverTurn(""),',
    to: 'onMouseLeave: () => undefined,',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a card with nothing hidden still invites a click',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'clickable: turnExpandable,',
    to: 'clickable: true,',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the clip reports its measurement to nobody',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'if (props.onClipped !== undefined) props.onClipped(hidden)',
    to: 'if (false) props.onClipped(hidden)',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'an expanded summary is measured anyway and forgets it was clipped',
    file: 'packages/ui-evolve/lib/client.js',
    from: '        if (expanded === false && node !== null) {',
    to: '        if (node !== null) {',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the keyboard cannot reach the last turn',
    file: 'packages/ui-evolve/lib/client.js',
    from: "        onMouseLeave: typeof props.onMouseLeave === 'function' ? props.onMouseLeave : undefined,\n        onClick: interactive === true ? props.onClick : undefined,\n        onKeyDown: interactive === false\n          ? undefined\n          : (event) => {\n              if (event === null || event === undefined) return\n              if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return",
    to: "        onMouseLeave: typeof props.onMouseLeave === 'function' ? props.onMouseLeave : undefined,\n        onClick: interactive === true ? props.onClick : undefined,\n        onKeyDown: interactive === false\n          ? undefined\n          : (event) => {\n              if (event === null || event === undefined) return\n              return",
    suites: ['test/client.test.mjs'],
  },
  // Round three: what the first review found. A control that looks inert has to be
  // inert, and the click's reason for being open has to belong to one turn.
  {
    label: 'an inert last-turn block still swallows the click and flips a pin nobody can see',
    file: 'packages/ui-evolve/lib/client.js',
    from: "        onMouseLeave: typeof props.onMouseLeave === 'function' ? props.onMouseLeave : undefined,\n        onClick: interactive === true ? props.onClick : undefined,",
    to: "        onMouseLeave: typeof props.onMouseLeave === 'function' ? props.onMouseLeave : undefined,\n        onClick: props.onClick,",
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the pin outlives the turn it was set on',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'const turnPinned = turnId !== "" && pinnedTurn === turnId',
    to: 'const turnPinned = pinnedTurn !== ""',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the pin is never recorded, so a click cannot hold the card open',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'onClick: () => setPinnedTurn(turnPinned === true ? "" : turnId),',
    to: 'onClick: () => setPinnedTurn(""),',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a measurement of the old summary decides the new card is expandable',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'const turnExpandable = turnId !== "" && clippedTurn === turnId',
    to: 'const turnExpandable = turnId !== ""',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a measurement of nothing hidden never clears, so the card stays clickable',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'setClippedTurn(hidden === true ? turnId : "")',
    to: 'setClippedTurn(turnId)',
    suites: ['test/client.test.mjs'],
  },
  // Round four: what the second review found. The pointer needed the same turn tag
  // the click got, and being open had to depend on the measurement rather than only
  // on a reason for wanting it open.
  {
    label: 'a hover outlives its turn and opens a card nobody is pointing at',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'const turnHovered = turnId !== "" && hoverTurn === turnId',
    to: 'const turnHovered = hoverTurn !== ""',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'hovering records no turn, so the tag can never match',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'onMouseEnter: () => setHoverTurn(turnId),',
    to: 'onMouseEnter: () => setHoverTurn(""),',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a stale reason to open survives because being open ignores the measurement',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'const expanded = turnExpandable === true && turnPinned === true',
    to: 'const expanded = turnHovered === true || turnPinned',
    suites: ['test/client.test.mjs'],
  },
  {
    // The right column and this one want the same width. When the host opens
    // its right column this column has to step aside, and the signal the page
    // offers is the frame's `data-rightbar-collapsed` — written while closed,
    // absent while open. Dropping the check keeps the panel on screen on top of
    // a preview that now owns the space.
    label: 'the column ignores whether the sidebar is open',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'const on = bridge.open === true && column.visible === true && sidebarOpen() === false',
    to: 'const on = bridge.open === true && column.visible === true',
    suites: ['test/client.test.mjs'],
  },
  {
    // A host whose shell we cannot find is not a host with an open sidebar.
    // Returning true here would hide the column everywhere the overlay is named
    // differently, with nothing on screen to explain the absence.
    label: 'a shell the plugin cannot read counts as an open sidebar',
    file: 'packages/ui-evolve/lib/client.js',
    from: '      if (overlay === null || overlay === undefined) return false',
    to: '      if (overlay === null || overlay === undefined) return true',
    suites: ['test/client.test.mjs'],
  },
  {
    // The header only behaves as a header while it is stuck to the scroller's
    // top. `position:static` puts it back in the flow, where it scrolls away with
    // the cards and the recap stops being a standing answer to "what happened
    // last turn".
    label: 'the header scrolls away with the cards',
    file: 'packages/ui-evolve/lib/client.js',
    from: '.dsse-col-top{position:sticky;top:0;z-index:2',
    to: '.dsse-col-top{position:static;top:0;z-index:2',
    suites: ['test/client.test.mjs'],
  },
  {
    // The watchdog for the defect the two cards above keep coming back to: a card
    // that renders open has to be closable. It reached the point of passing for a
    // round while checking nothing at all, because the pairs it compared were both
    // closed once hover stopped opening cards. The assertion now states its own
    // premise, so removing the way out has to fail rather than skip.
    label: 'an open card renders without the click that would close it',
    file: 'packages/ui-evolve/lib/client.js',
    from: "        onMouseLeave: typeof props.onMouseLeave === 'function' ? props.onMouseLeave : undefined,\n        onClick: interactive === true ? props.onClick : undefined,",
    to: "        onMouseLeave: typeof props.onMouseLeave === 'function' ? props.onMouseLeave : undefined,\n        onClick: undefined,",
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a pin ignores which turn it was set on',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'const turnPinned = turnId !== "" && pinnedTurn === turnId',
    to: 'const turnPinned = turnId !== "" && pinnedTurn !== ""',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the measurement is reported without the turn it measured',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'setClippedTurn(hidden === true ? turnId : "")',
    to: 'setClippedTurn("")',
    suites: ['test/client.test.mjs'],
  },
  {
    // A turn number is only unique inside its own session. Without the clear, a tag
    // from one conversation matches the same-numbered turn in the next, and because
    // an open card skips the measurement, nothing ever measures the stale tag away.
    label: 'a turn tag survives into the next conversation',
    file: 'packages/ui-evolve/lib/client.js',
    from: `        setHoverTurn("")
        setPinnedTurn("")
        setClippedTurn("")`,
    to: '',
    suites: ['test/client.test.mjs'],
  },
  {
    // The timer is the panel's only source of news. Shortening the delay turns a
    // glanceable column into a request every tenth of a second, and nothing else
    // in the suite can tell the difference between 8000 and 100.
    label: 'the panel asks again ten times a second',
    file: 'packages/ui-evolve/lib/client.js',
    from: 'const REFRESH_MS = 60000',
    to: 'const REFRESH_MS = 100',
    suites: ['test/client.test.mjs'],
  },
  {
    // A timer that nobody clears keeps polling the session the reader left.
    label: 'the timer outlives the panel that started it',
    file: 'packages/ui-evolve/lib/client.js',
    from: `        return () => {
          clearInterval(timer)
          stopStream()`,
    to: `        return () => {
          void timer`,
    suites: ['test/client.test.mjs'],
  },
  {
    // The turn rail's visibility rides on the column's own number. Wiring it to
    // a second, independent answer is how it went hidden for three rounds: every
    // measured verdict said "no room" at the default column width, and the rail
    // stayed invisible while 59px of gutter stood empty beside the prose.
    label: 'the rail stops riding on the column and answers alone',
    file: 'packages/ui-evolve/lib/client.js',
    from: `        if (typeof root.getAttribute !== "function" || root.getAttribute("data-dsse-turn-rail") !== wanted) {
          root.setAttribute("data-dsse-turn-rail", wanted)
        }`,
    to: `        if (typeof root.getAttribute !== "function" || root.getAttribute("data-dsse-turn-rail") !== "0") {
          root.setAttribute("data-dsse-turn-rail", "0")
        }`,
    suites: ['test/client.test.mjs'],
  },
  {
    // Closing the column is the only time these declarations are released, and
    // they were released with `delete` -- which returns true and removes
    // nothing, because `element.style` is a proxy over the CSSOM with no own
    // `display` key. Measured on the live page: after `delete`, the nav still
    // carried display:block and stayed on screen after the column closed, while
    // the theme's stand-in rail came back -- two rails, one of them the one we
    // were supposed to have turned off.
    label: 'closing the column releases the rail with a delete that does nothing',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          if (node.style.display === "block") node.style.removeProperty("display")`,
    to: `          if (node.style.display === "block") delete node.style.display`,
    suites: ['test/client.test.mjs'],
  },
  {
    // "One rail, not two" is an invariant of the page, not of our column. Scoped
    // to the column being open, the rule went inert the moment the column
    // closed -- and closing the column widens the scroll area back over the
    // stand-in's own 900px threshold, which is exactly when it reappears.
    label: 'the stand-in rail is retired only while the column is on',
    file: 'packages/ui-evolve/lib/client.js',
    from: `[data-conversation-scroll] .dsh-claude-turn-rail{display:none !important}`,
    to: `html[data-dsse-turn-rail="1"] [data-conversation-scroll] .dsh-claude-turn-rail{display:none !important}`,
    suites: ['test/client.test.mjs'],
  },
  {
    // Both rules were deleted whole by the pass that removed the old gutter
    // layout, and the derived rules that survived kept the stylesheet looking
    // right. Without the body rule the column clips its own content at the first
    // screenful; without the rail rule every card collapses into the corner.
    label: 'the column body goes back to clipping instead of scrolling',
    file: 'packages/ui-evolve/lib/client.js',
    from: '.dsse-monitor-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow-y:auto;',
    to: '.dsse-monitor-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow-y:hidden;',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the embedded rail keeps the old overlay positioning',
    file: 'packages/ui-evolve/lib/client.js',
    from: '.dsse-rail[data-embedded="true"]{position:static;',
    to: '.dsse-rail[data-embedded="true"]{position:absolute;',
    suites: ['test/client.test.mjs'],
  },
  {
    // The grab strip is the only way to resize the column. At its old 8px it sat
    // under the column's own border: finding it meant landing the pointer on a
    // 1px line, which is the "hard to drag" report this pins.
    label: 'the grab strip shrinks back under the border',
    file: 'packages/ui-evolve/lib/client.js',
    from: '.dsse-monitor-grip{position:absolute;left:-12px;top:0;bottom:0;width:20px;',
    to: '.dsse-monitor-grip{position:absolute;left:-4px;top:0;bottom:0;width:8px;',
    suites: ['test/client.test.mjs'],
  },
  {
    // The frame is the only reason the stream exists. A listener that ignores it
    // leaves a column that looks connected, passes every timer assertion, and
    // never updates -- which is strictly worse than the poll it replaced.
    label: 'a frame on the stream is received and dropped',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          opened.addEventListener('message', () => {
            load(true, true)`,
    to: `          opened.addEventListener('message', () => {
            if (false) load(true, true)`,
    suites: ['test/client.test.mjs'],
  },
  {
    // A hidden tab holding an open stream keeps a server response writing frames
    // to a page nobody is looking at, and every hidden tab is another one.
    label: 'a hidden page keeps its stream open',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          if (typeof document !== 'undefined' && document.hidden === true) {
            // Going away: close the stream rather than leave a server slot
            // writing frames to a page nobody is looking at. Coming back reopens
            // it, and the first read on the way back catches up.
            stopStream()
            return
          }`,
    to: `          if (typeof document !== 'undefined' && document.hidden === true) {
            return
          }`,
    suites: ['test/client.test.mjs'],
  },
  {
    // An environment without `EventSource` (a headless renderer, an older
    // browser) must fall back to the clock, not throw on the way to it.
    label: 'a stream is opened in an environment that has none',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          if (typeof EventSource !== 'function') return`,
    to: '',
    suites: ['test/client.test.mjs'],
  },
  {
    // The switch happens, the observer above the replaced node sees nothing, and
    // `bridge.sessionId` keeps saying the old session. Every render of the
    // column reads the host attribute for itself, which is the rescue this
    // drops. Without it the column renders the conversation the reader left
    // until something else moves `bridge`.
    label: 'a column renders the session it was told about, not the one on screen',
    file: 'packages/ui-evolve/lib/client.js',
    from: `      const liveId = liveSessionId()
      // \`""\` means the host is between conversations -- it removed the node and
      // has not mounted the next one yet. Falling back to \`bridge\` keeps this
      // render a no-op instead of a flicker to a third state, and the render
      // that follows the mount reads the new id for itself.
      const sessionId = liveId === "" ? bridge.sessionId : liveId`,
    to: `      const sessionId = bridge.sessionId`,
    suites: ['test/client.test.mjs'],
  },
  {
    // The host replaces `[data-conversation-content]`, which sits three levels
    // below the `data-slot` ancestor the observer used to watch on its own. A
    // `childList` observer does not see inside its subtree, so watching only the
    // slot means the swap can land with no record at all -- which is what made
    // this bug intermittent rather than constant.
    label: 'nothing watches the node the conversation is replaced in',
    file: 'packages/ui-evolve/lib/client.js',
    from: `        if (parent !== null && parent !== slot) slotObserver.observe(parent, { childList: true })`,
    to: '',
    suites: ['test/client.test.mjs'],
  },
  {
    // The stream is bound to a session when it opens and never asked again. If
    // the switch arrives while it is open -- no observer record, no re-render --
    // `stream === null` stays false, so the rebind never runs and the fast path
    // keeps writing frames about the conversation the reader left. Only the
    // slow clock rescues it.
    label: 'a stream stays bound to the session it was opened on',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          if (stream === null || streamFor !== watchTarget()) startStream()
        }, REFRESH_MS)`,
    to: `          if (stream === null) startStream()
        }, REFRESH_MS)`,
    suites: ['test/client.test.mjs'],
  },
  {
    // The same rebind on the way back to the page, and it is a different path:
    // `visibilitychange` also fires for a window that was merely uncovered, when
    // `document.hidden` is already false and the stream is open, healthy, and
    // bound to a session the reader has left. The `stream === null` half does
    // not cover that case; only the comparison does.
    label: 'coming back to the page keeps a stream bound to the old session',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          if (stream === null || streamFor !== watchTarget()) startStream()
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {`,
    to: `          if (stream === null) startStream()
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {`,
    suites: ['test/client.test.mjs'],
  },
  {
    // A handler fires on its own source, but by the time it runs that source may
    // no longer be the open one: the visibility path reopens the stream without
    // re-running the effect, so the same closure sees a new `stream`. Without
    // the guard the stale handler calls `stopStream()` and closes the healthy
    // replacement -- the panel drops back to the minute clock, which is the
    // symptom this whole change exists to remove.
    label: 'a failure on a replaced stream closes its replacement',
    file: 'packages/ui-evolve/lib/client.js',
    from: `            if (stream !== opened) return
            // Given up for good`,
    to: `            // Given up for good`,
    suites: ['test/client.test.mjs'],
  },
  {
    // The half of `error` that shipped untested. A dropped connection leaves
    // `readyState` CONNECTING and the browser retries; a fatal one leaves it
    // CLOSED and it never comes back. Treating the second like the first is the
    // original bug: the fast path dies silently and the panel looks healthy.
    label: 'a stream that gave up is waited on forever',
    file: 'packages/ui-evolve/lib/client.js',
    from: `            if (opened.readyState !== 2) return`,
    to: `            if (opened.readyState !== 3) return`,
    suites: ['test/client.test.mjs'],
  },
  {
    // Taking the slot back is half of it. `EventSource` does not retry a fatal
    // failure, so without the clock the stream is gone for the rest of the
    // session -- strictly worse than having never opened it.
    label: 'and nothing ever opens another one',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          // session, which is exactly the outcome \`error\` was written to avoid.
          if (stream === null || streamFor !== watchTarget()) startStream()
        }, REFRESH_MS)`,
    to: `          // session, which is exactly the outcome \`error\` was written to avoid.
          if (false) startStream()
        }, REFRESH_MS)`,
    suites: ['test/client.test.mjs'],
  },
  {
    // `visibilitychange` also fires for a window that is merely uncovered. Tearing
    // down a healthy stream for one of those costs the frame it was about to
    // deliver, and the reopen has to re-ask for a number it already had.
    label: 'coming back throws away a stream that is still good',
    file: 'packages/ui-evolve/lib/client.js',
    from: `          // to the right session is left alone either way: tearing it down would
          // cost the frame it was about to deliver.
          if (stream === null || streamFor !== watchTarget()) startStream()`,
    to: `          // those would cost the frame it was about to deliver.
          startStream()`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'a settled activity row keeps polling its stream',
    file: 'packages/ui-evolve/lib/client.js',
    from: '          if (target.live === false) return',
    to: '          if (false) return',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the activity stream request is sent without its abort signal',
    file: 'packages/ui-evolve/lib/client.js',
    from: `              { signal: controller.signal },
            )`,
    to: `              {},
            )`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the activity preview does not consume Escape',
    file: 'packages/ui-evolve/lib/client.js',
    from: `        const onKeyDown = (event) => {
          if (event?.key !== 'Escape') return`,
    to: `        const onKeyDown = (event) => {
          if (false) return`,
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the activity preview leaves its document listeners behind',
    file: 'packages/ui-evolve/lib/client.js',
    from: `            document.removeEventListener('keydown', onKeyDown)
            document.removeEventListener('pointerdown', onPointerDown)`,
    to: '            void 0',
    suites: ['test/client.test.mjs'],
  },
  {
    label: 'the activity subline drops the phase label',
    file: 'packages/ui-evolve/lib/client.js',
    from: '          ? (label.length > 0 ? `${label} · ${detail}` : detail)',
    to: '          ? detail',
    suites: ['test/client.test.mjs'],
  },
]

function failures(output) {
  return output.split('\n').filter((line) => line.trimStart().startsWith('FAIL ')).length
}

function run(files) {
  let total = 0
  let crashed = 0
  const detail = []
  for (const file of files) {
    let output = ''
    try {
      output = execFileSync(process.execPath, [join(repo, file)], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 })
    } catch (error) {
      output = `${error.stdout ?? ''}${error.stderr ?? ''}`
    }
    const count = failures(output)
    // A suite that printed no tally proved nothing. Counting its `FAIL ` lines
    // gives zero — it died before printing any — and zero reads as "no failures",
    // so the mutation would be reported SURVIVED. That is the same shape that
    // masked three genuinely killed mutations in `mutate-guards.mjs`; a missing
    // tally is its own outcome here too.
    if (/(\d+) passed, (\d+) failed/.test(output) === false) {
      crashed += 1
      detail.push(`${file}: no tally`)
      continue
    }
    total += count
    if (count > 0) detail.push(`${file}: ${count}`)
  }
  return { total, crashed, detail: detail.join(' ') }
}

let killed = 0
let survived = 0
// `failed` is an anchor problem (missing or ambiguous), which the summary reports
// as "not applied". A suite that printed no tally is a different thing entirely —
// the run proved nothing — so it gets its own counter rather than being counted
// as a drifting anchor, which would send the next reader hunting for one.
let crashed = 0
let failed = 0
const notes = []

let progressIndex = 0
for (const mutation of mutations) {
  progressIndex += 1
  reportProgress(progressIndex, mutations.length)
  const tag = progressPrefix(progressIndex, mutations.length)
  const path = join(repo, mutation.file)
  const onDisk = readFileSync(path, 'utf8')
  const windows = onDisk.includes('\r\n')
  const original = windows ? onDisk.split('\r\n').join('\n') : onDisk
  if (original.includes(mutation.from) === false) {
    notes.push(`${tag}NOT APPLIED  ${mutation.label} — anchor not found in ${mutation.file}`)
    failed += 1
    continue
  }
  const mutated = original.split(mutation.from).join(mutation.to)
  if (mutated === original) {
    notes.push(`${tag}NOT APPLIED  ${mutation.label} — replacement produced identical text`)
    failed += 1
    continue
  }
  try {
    writeWithRetry(path, windows ? mutated.split('\n').join('\r\n') : mutated)
    const result = run(mutation.suites)
    if (result.crashed > 0) {
      crashed += 1
      notes.push(`${tag}CRASHED      ${mutation.label} — ${result.detail}`)
    } else if (result.total > 0) {
      killed += 1
      notes.push(`${tag}KILLED       ${mutation.label} — ${result.detail}`)
    } else {
      survived += 1
      notes.push(`${tag}SURVIVED     ${mutation.label}`)
    }
  } finally {
    writeWithRetry(path, onDisk)
  }
}

clearProgress()
for (const note of notes) console.log(note)
console.log(`\n${killed} killed, ${survived} survived, ${crashed} crashed, ${failed} not applied`)
process.exit(survived === 0 && crashed === 0 && failed === 0 ? 0 : 1)
