// Prove the persistence wiring is wired to something.
//
// `mutate-session-store.mjs` covers the file layer: ids, versions, atomic
// writes, the pruner's answers. What it cannot see is whether anything in the
// plugin uses any of it — a store that is written and never read passes every
// test in that suite. The failures here are all of the quiet kind:
//
//   * the panel answers from memory only, so a restart shows an empty card and
//     the store is a write-only diary;
//   * disposal forgets the file, so every shutdown erases every panel — which
//     looks like working software right up until someone reloads;
//   * the MCP and recency lookups ignore the session id, so two conversations
//     in one host list each other's work;
//   * a load that installs nothing, or an install that overwrites live
//     evidence, leaves the fallback present but useless.
//
// Each one is broken on purpose and the persistence suite is asked whether it
// noticed. A run where nothing failed means nothing was tested.
//
// The two failure modes this repo's mutation scripts have hit are handled the
// same way as in `mutate-session-store.mjs`: an anchor that no longer matches is
// its own outcome (fatal), and a missing tally is a crash rather than a
// surviving mutation — a suite that throws prints no `FAIL` row, so counting
// rows would call it a survivor.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))

/**
 * Write a file, retrying while the platform holds it.
 *
 * Windows returns `EBUSY`/`UNKNOWN` (`errno -4094`) when a watcher or indexer
 * has the file open for a moment. A plain `writeFileSync` throws, and that throw
 * lands inside the `finally` that restores the original — so the mutated source
 * stays on disk and the next run reads a file that is already wrong. A failed
 * mutate is a skipped mutation; a failed restore is a corrupted checkout.
 *
 * @param {string} path - the file to write.
 * @param {string} content - the exact bytes to write.
 */
function writeWithRetry(path, content) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.writeFileSync(path, content, 'utf8')
      return
    } catch (error) {
      if (attempt === 5) throw error
      const until = Date.now() + 60 * (attempt + 1)
      while (Date.now() < until) { /* wait out the transient lock */ }
    }
  }
}

function failures(output) {
  // Every suite has to have reported. A run that names several suites and reads
  // only the first tally would count a suite that crashed as one that passed —
  // the crash prints no tally, so the next suite's line answers for it. That is
  // the same masking this script already guards against for a single suite,
  // one level up.
  let failed = 0
  for (const suite of output.split('\u0000')) {
    const match = /(\d+) passed, (\d+) failed/.exec(suite)
    if (match === null) return -1
    failed += Number(match[2])
  }
  return failed
}

function run(suites) {
  const outputs = []
  for (const suite of suites) {
    try {
      outputs.push(execFileSync('node', [suite], { cwd: repo, encoding: 'utf8', stdio: 'pipe' }))
    } catch (error) {
      // The suite exits non-zero when assertions fail, so its output is the
      // report either way. Only a missing tally (see `failures`) means it never
      // got there.
      outputs.push(`${error.stdout ?? ''}${error.stderr ?? ''}`)
    }
  }
  return outputs.join('\u0000')
}

const api = path.join(repo, 'packages', 'ui-evolve', 'lib', 'api.js')
const index = path.join(repo, 'packages', 'ui-evolve', 'lib', 'index.js')
const transcript = path.join(repo, 'packages', 'ui-evolve', 'lib', 'transcript.js')
const state = path.join(repo, 'packages', 'ui-evolve', 'lib', 'session-state.js')
const summarise = path.join(repo, 'packages', 'ui-evolve', 'lib', 'summarise.js')
const store = path.join(repo, 'packages', 'ui-evolve', 'lib', 'session-store.js')

const mutations = [
  {
    file: api,
    label: 'a restart finds nothing, because the panel never reads the disk',
    suites: ['test/persistence.test.mjs'],
    from: '  if (state === undefined || typeof state.load !== \'function\') return deps.transcripts.view(agentId)',
    to: '  if (state === undefined || typeof state.load !== \'function\') return deps.transcripts.view(agentId)\n  const inMemory = deps.transcripts.view(agentId)\n  if (inMemory !== undefined) return inMemory',
    why: 'The fallback is the feature. Without it the store is written and never read, and a panel opened after a restart answers "no completed turn yet" for a conversation with twenty. Answering from memory looks like a shortcut and is a hole: `record()` builds a transcript from the first event, so the read is skipped for the rest of the process.',
  },
  {
    file: api,
    label: 'the session is loaded but what it found is ignored',
    suites: ['test/persistence.test.mjs'],
    from: '  try {\n    await state.load(agentId)\n  } catch (error) {',
    to: '  await state.load(agentId)\n  return undefined\n  try {\n    await state.load(agentId)\n  } catch (error) {',
    why: '`load` installs the stored turn into the transcript store, so the view has to be read after it, not before and not skipped.',
  },
  {
    file: api,
    label: 'a storage fault takes the panel down with it',
    // Measured: only this suite fails under the mutation. The ones this
    // replaces passed with it in place, so they were paying for a run and
    // covering nothing.
    suites: ['test/api.test.mjs'],
    from: "  } catch (error) {\n    if (typeof deps.log === 'function') deps.log(`panel: could not read the stored state — ${error?.message ?? error}`)\n  }",
    to: "  } catch (error) {\n    throw error\n  }",
    why: 'A conversation that exists is not a failed panel because its cache could not be read. The route has to answer.',
  },
  {
    file: api,
    label: 'the MCP servers are read for no session in particular',
    suites: ['test/persistence.test.mjs'],
    from: "    mcp: describeMcp(typeof deps.mcpTools === 'function' ? deps.mcpTools(id) : new Set(), recency),",
    to: "    mcp: describeMcp(typeof deps.mcpTools === 'function' ? deps.mcpTools('') : new Set(), recency),",
    why: 'Before this work the lookup was process-wide; two conversations in one host listed each other\'s servers. The id is the fix.',
  },
  {
    file: api,
    label: 'the recency clock is read for no session in particular',
    // Measured: only this suite fails under the mutation. The ones this
    // replaces passed with it in place, so they were paying for a run and
    // covering nothing.
    suites: ['test/api.test.mjs'],
    from: "  const recency = typeof deps.recentUse === 'function' ? deps.recentUse(id) : undefined",
    to: "  const recency = typeof deps.recentUse === 'function' ? deps.recentUse('') : undefined",
    why: 'Recency is how the panel orders skills against MCP servers. Sharing one clock across sessions reorders one conversation by another\'s traffic.',
  },
  {
    file: index,
    label: 'a shutdown wipes every panel',
    suites: ['test/persistence.test.mjs'],
    from: '    void sessionState\n      .release(agentId)\n      .then(() => { transcripts.forget(agentId) }, () => { transcripts.forget(agentId) })',
    to: '    void sessionState.forget(agentId)',
    why: 'The host disposes every agent when it quits. Forgetting here deletes the file of every session on every exit — the exact failure the persistence work removes, wearing the shape of a cleanup.',
  },
  {
    file: index,
    label: 'the tool names are copied into the panel from nowhere',
    suites: ['test/persistence.test.mjs'],
    from: '      mcpTools(agentId) {\n        return sessionState.toolsSeen(agentId)\n      },',
    to: "      mcpTools(agentId) {\n        void agentId\n        return sessionState.toolsSeen('')\n      },",
    why: 'Per session is the whole point: a configured server that this conversation never reached must not appear in its card.',
  },
  {
    file: index,
    label: 'the skills a session loaded are read for no session in particular',
    suites: ['test/persistence.test.mjs'],
    from: '      skillsUsed(agentId) {\n        return sessionState.skillsUsed(agentId)\n      },',
    to: "      skillsUsed(agentId) {\n        void agentId\n        return sessionState.skillsUsed('')\n      },",
    why: '`describeSkills` filters the host registry by this map, so the wrong map lists the wrong conversation\'s skills.',
  },
  {
    file: index,
    label: 'a finished turn is not worth writing down',
    suites: ['test/persistence.test.mjs'],
    from: "      revisions.bump(agentId)\n      sessionState.rememberTurn(agentId)",
    to: "      revisions.bump(agentId)\n      if (false) sessionState.rememberTurn(agentId)",
    why: 'Skills and MCP calls alone leave the file a turn behind: the panel describes the turn that ended, and until it is written the card shows yesterday\'s summary beside today\'s traffic.',
  },
  {
    file: index,
    label: 'a skill load never reaches the session that loaded it',
    suites: ['test/persistence.test.mjs'],
    from: '    sessionState.rememberSkill(agentId, name, via)',
    to: '    if (false) sessionState.rememberSkill(agentId, name, via)',
    why: 'The gesture path and the tool path both funnel through here. A no-op here makes the skill card permanently empty while every other assertion still passes.',
  },
  {
    file: transcript,
    label: 'a stored turn is refused because this process has already seen events',
    // Measured: both suites fail under this mutation. They are not
    // alternates for the same behaviour -- one reads the write, the other
    // reads the read-back -- so neither one can be dropped.
    suites: ['test/transcript.test.mjs', 'test/persistence.test.mjs'],
    from: '    if (existing.hydrated === true) return false\n    existing.hydrated = true\n    existing.turns += turns',
    to: '    if (existing.hydrated === true) return false\n    return false\n    existing.hydrated = true\n    existing.turns += turns',
    why: 'A file read takes milliseconds, and events arrive during it. Refusing the file because memory is no longer empty throws away the only fact memory cannot reconstruct — how many turns came before this process started — so the panel announces turn 1 for a conversation that had reached turn 8.',
  },
  {
    file: transcript,
    label: 'the turn that opened before the file was read keeps the number it invented',
    suites: ['test/transcript.test.mjs'],
    from: '    if (existing.turn !== undefined) existing.turn = existing.turns',
    to: '    if (false) existing.turn = existing.turns',
    why: 'The count and the open turn disagree after a restart unless the open turn is moved with it. Adding the stored turns without renumbering leaves `turns: 2` beside an open turn of `1`, and every later consumer of that number — `previous.turn`, the sweep record, each path window — files this turn under the one that had already finished. Nothing crashes and the card still draws; it just puts the work that just happened under the wrong turn.',
  },
  {
    file: transcript,
    label: 'the stored turn is dropped on the way in',
    // Measured: both suites fail under this mutation. They are not
    // alternates for the same behaviour -- one reads the write, the other
    // reads the read-back -- so neither one can be dropped.
    suites: ['test/transcript.test.mjs', 'test/persistence.test.mjs'],
    from: '    transcript.previous = previous',
    to: '    transcript.previous = undefined',
    why: 'Installing a transcript with no `previous` gives `view()` a record that answers exactly like a session with no history — the fallback runs and proves nothing.',
  },
  {
    file: state,
    label: 'the recency clock forgets which session it belongs to',
    suites: ['test/session-state.test.mjs'],
    from: '  recency(sessionId) {\n    const entry = this.bySession.get(sessionId)',
    to: "  recency(sessionId) {\n    void sessionId\n    const entry = this.bySession.get('')",
    why: 'Recency is per session like everything else; one global clock orders two conversations against each other.',
  },
  {
    file: state,
    label: 'a session with nothing to say still gets a file',
    suites: ['test/session-state.test.mjs'],
    from: '    if (hasFacts(entry) === false) return undefined',
    to: '    if (false) return undefined',
    why: 'Every conversation that was ever opened would leave a file, and the pruner would carry them. Absence has to be recorded as absence.',
  },
  // ---- the three the first review found -------------------------------------
  {
    file: state,
    label: 'a write asks the transcript for its snapshot when it lands, not when the fact arrived',
    suites: ['test/session-state.test.mjs'],
    from: '    if (snapshot !== undefined) entry.snapshot = snapshot\n    // It has facts now, so it is no longer one of the records that can never be\n    // written and therefore never be pruned.\n    entry.empty = false',
    to: '    // It has facts now, so it is no longer one of the records that can never be\n    // written and therefore never be pruned.\n    entry.empty = false',
    why: 'Shutdown disposes the agent and drops the transcript before the in-flight write finishes, so asking again at write time turns a finished turn into "no turn yet" and replaces a good file with an empty one — silently, because an empty document is a legal document.',
  },
  {
    file: state,
    label: 'a session id that cannot be stored is loaded into memory anyway',
    suites: ['test/session-state.test.mjs'],
    from: '    if (this.store.pathFor(sessionId) === undefined) return false',
    to: '    if (false) return false',
    why: 'The panel route takes the session id from a query parameter. Each unsafe one becomes an entry that can never be written and never be pruned — `prune` only drops memory for ids the host calls archived — so any local process can grow that map without bound.',
  },
  {
    file: index,
    label: 'an archive list that cannot be read takes the whole sweep with it',
    suites: ['test/persistence.test.mjs'],
    from: '    try {\n      const archived = registry.archivedSessionIds\n      if (Array.isArray(archived)) sources.archived = () => archived\n    } catch {\n      // Nothing to add. The deletion check above still runs.\n    }',
    to: '    const archived = registry.archivedSessionIds\n    if (Array.isArray(archived)) sources.archived = () => archived',
    why: 'A cordis service is provided before its `init` resolves, so this getter can throw on a tick that otherwise works. Unguarded it escapes `setInterval` as an `uncaughtException`, and the session the host says it deleted keeps its file.',
  },
  // ---- the three the second review found ------------------------------------
  {
    file: state,
    label: 'a session read back from disk forgets the turn it just read',
    suites: ['test/session-state.test.mjs'],
    from: '      this.bySession.set(sessionId, { ...state, snapshot, timer: undefined, writing: undefined, dirty: false, loaded: true })',
    to: '      this.bySession.set(sessionId, { ...state, snapshot: undefined, timer: undefined, writing: undefined, dirty: false, loaded: true })',
    why: 'The write path no longer asks the transcript, it uses the captured snapshot. So a load that leaves it undefined means "open the panel, then shut down" writes an empty turn over a finished one — the panel describes the conversation as never having had a turn, and the poll that caused it looks like a read.',
  },
  {
    file: state,
    label: 'a well-formed id that was never a session lives in memory forever',
    suites: ['test/session-state.test.mjs'],
    from: '      if (entry.empty === true) this.bySession.delete(sessionId)',
    to: '      if (false) this.bySession.delete(sessionId)',
    why: 'A panel poll for a plausible id with no file installs an empty record so the next tick does not re-read the disk. That record has no facts, so it is never written and the store never sees it; without the sweep reclaiming it, any caller can grow that map without bound.',
  },
  // ---- the three the third review found ------------------------------------
  {
    file: state,
    label: 'a write that lands after its session was swept puts the file back',
    suites: ['test/session-state.test.mjs'],
    from: '        if (current === undefined) {',
    to: '        if (current === undefined) {\n          return',
    why: 'The sweep decides from the directory listing, so a write already in flight has no file for it to judge. Without the entry check the rename lands afterwards and recreates the file the sweep just deleted, and the recreated file outlives the next five minutes because the sweep is throttled.',
  },
  {
    file: state,
    label: 'a stored turn count is dropped unless a finished turn came with it',
    suites: ['test/session-state.test.mjs'],
    from: '    const snapshot = Number.isFinite(stored.turns) || isRecord(stored.previous)',
    to: '    const snapshot = isRecord(stored.previous)',
    why: 'An abandoned turn records a count and no previous. Reading it back with an undefined snapshot makes the next write drop the count, so a restart reports turn 0 for a conversation that had run several, and nothing anywhere says a field went missing.',
  },
  {
    file: state,
    label: 'a record that has just been given a fact is still treated as empty',
    suites: ['test/session-state.test.mjs'],
    from: '    entry.empty = false\n',
    to: '',
    why: 'Records made by a poll for an unknown id are reclaimed by every sweep. A fact arriving before that sweep has to make the record worth keeping, or the sweep discards a change that has not been written yet.',
  },
  {
    file: state,
    label: 'every entry is asked about, including the ones the sweep already judged',
    suites: ['test/session-state.test.mjs'],
    from: '      if (judged.has(sessionId)) continue\n',
    to: '',
    why: 'The store already asked the host about every id it found a file for. Asking again for those doubles the host round-trips per sweep and can contradict the answer the store acted on.',
  },
  {
    file: state,
    label: 'a sweep that never ran still asks the host about every entry',
    suites: ['test/session-state.test.mjs'],
    from: '    if (this.store.considered === undefined) return 0\n',
    to: '',
    why: 'The interval exists so a sweep is not run on every poll. Without this gate each poll would still consult the host once per in-memory session, which is the round-trip the throttle was there to avoid.',
  },
  // ---- the two the fourth review found -------------------------------------
  {
    file: state,
    label: 'a write that finds a newer record deletes what that record saved',
    suites: ['test/session-state.test.mjs'],
    from: '          current.dirty = true\n          return this.flush(sessionId)',
    to: '          await this.store.forget(sessionId)\n          return',
    why: 'An id that was swept and then reopened is not an id nobody owns. The older record lands, finds a different record in its place and deletes that record\'s file — the panel keeps showing facts the disk no longer has, and nothing makes it dirty again.',
  },
  {
    file: state,
    label: 'an empty record deletes a file that holds only a turn count',
    from: '      turns: found.value.turns,',
    to: '      turns: undefined,',
    suites: ['test/session-state.test.mjs'],
    why: 'A conversation whose turns were all abandoned has no finished turn, no skill and no tool — only a count. The orphan check used to judge emptiness by counters alone and unlinked that file on the way out, so every restart lost the turns since. The count is read from the document top level because `readState` keeps it outside the shape it returns.',
  },
  {
    file: state,
    label: 'an empty record deletes a file that holds a finished turn',
    from: '      previous: found.value.previous,',
    to: '      previous: undefined,',
    suites: ['test/session-state.test.mjs'],
    why: 'The record remembers an empty disk; the file may have gained a finished turn from another process since. Reading the turn from `readState` rather than from the document would make this guard undefined for every file — `readState` answers "what may this build use" and the turn sits at the top level with `turns` — so the guard would never fire and a session with work in it would be unlinked by a process that merely looked at it once.',
  },
  {
    file: state,
    label: 'a deletion is recorded at the end of the sweep instead of when it happens',
    suites: ['test/session-state.test.mjs'],
    from: '      onRemoved: (sessionId, reason) => {\n        // Only one of the two ways a file goes away says anything about the\n        // session.',
    to: '      onRemoved: (sessionId, reason) => {\n        return\n        // Only one of the two ways a file goes away says anything about the\n        // session.',
    why: 'The sweep awaits the host between ids. A write landing in that gap finds its record still in memory, takes it for still wanted and leaves the file the sweep already deleted — an orphan the next restart reads back as a live session.',
  },
  {
    file: state,
    label: 'a load installs its record over one that arrived while it read',
    suites: ['test/session-state.test.mjs'],
    from: '    const current = this.bySession.get(sessionId) ?? before',
    to: '    const current = before',
    why: 'The load awaits the disk, and an event landing in that window has already been recorded. Reading the record again after the await and merging into it is what keeps that fact; taking the pre-await value replaces the live record with a stale one, and with an empty one when the file was gone, so the next flush deletes the file the fact was just written to.',
  },
  {
    file: store,
    label: 'a file that cannot be opened is taken for an empty directory',
    from: "      if (error?.code === 'ENOENT') return { kind: 'absent' }\n      return { kind: 'foreign' }",
    to: "      return { kind: 'absent' }",
    suites: ['test/session-store.test.mjs'],
    why: 'ENOENT is the only answer that means nothing is stored. EACCES, EPERM, EBUSY, EISDIR all mean something is there and could not be read — which, for a caller about to delete, is the same answer as a foreign file. Reading them as absence deletes a file that merely could not be opened at that moment.',
  },
  {
    file: state,
    label: 'an empty record lets an in-flight write keep a pruned file alive',
    from: '      if (entry.empty === true) await this.dropIfOrphan(sessionId)',
    to: '      if (false) await this.dropIfOrphan(sessionId)',
    suites: ['test/session-state.test.mjs'],
    why: 'The panel polls with no interval of its own, so an empty record sitting in the gap between a sweep and a landing write is ordinary. Without the delete the file survives until the next sweep — up to a full prune interval — and every poll in that window reads a conversation that is gone back off disk.',
  },
  {
    file: store,
    label: 'the store deletes files without telling anyone',
    // Measured: only this suite fails under the mutation. The ones this
    // replaces passed with it in place, so they were paying for a run and
    // covering nothing.
    suites: ['test/session-state.test.mjs'],
    from: "      if (typeof sources.onRemoved === 'function') sources.onRemoved(id, reason)",
    to: '',
    why: 'Deleting the file is only half the decision. The caller keeps memory, and memory is what a landing write consults; with no notification the two disagree for a whole interval.',
  },
  {
    file: state,
    label: 'a record that has never read the disk writes over what is on it',
    // Measured: both suites fail under this mutation. They are not
    // alternates for the same behaviour -- one reads the write, the other
    // reads the read-back -- so neither one can be dropped.
    suites: ['test/session-state.test.mjs', 'test/persistence.test.mjs'],
    from: '    if (entry.loaded !== true) {\n      await this.load(sessionId)',
    to: '    if (false) {\n      await this.load(sessionId)',
    why: 'Events arrive before the first poll after a restart, so the record that writes first is one that has never read. Skipping the read replaces every turn, skill and MCP server the file knew with the few seconds this process has seen, and nothing ever goes back for the rest.',
  },
  {
    file: state,
    label: 'a read of the disk throws away the facts that arrived while it read',
    suites: ['test/session-state.test.mjs'],
    from: '    if (before !== undefined && before.loaded === true) return false',
    to: '    if (before !== undefined) return false',
    why: 'A record made by the first event is not a reason to skip the disk; it is the case where the disk still knows more. Answering that it is already in memory leaves the history behind for good, which is what the merge exists to prevent.',
  },
  {
    file: state,
    label: 'a missing file is not allowed to be reclaimed by a sweep',
    suites: ['test/session-state.test.mjs'],
    from: '        const record = blankRecord()\n        record.empty = true\n        record.loaded = true',
    to: '        const record = blankRecord()\n        record.loaded = true',
    why: 'The empty flag is what lets a sweep reclaim a record that never became a file, and what licenses flush to delete one left behind by a record the sweep removed. Without it, every polled session id that was never a conversation stays in memory for the life of the process.',
  },
  {
    file: state,
    label: 'a session whose only fact is a finished turn is written and then deleted',
    suites: ['test/session-state.test.mjs'],
    from: '      if (hasFacts(current) === false) current.empty = true',
    to: '      if (current.skills.size === 0 && current.tools.size === 0 && current.sequence === 0) current.empty = true',
    why: 'This is the shape the bug had: `document` decides emptiness by whether there is a snapshot to write, while this decides it by counting skills and tools. A conversation that only talked has neither, so the record is marked empty, the sweeper evicts it, and the write that is already in flight finds no owner for the id and deletes the file it just saved.',
  },
  {
    file: state,
    label: 'two reads in the same tick each merge the file in',
    suites: ['test/session-state.test.mjs'],
    from: '    const pending = this.loading.get(sessionId)\n    if (pending !== undefined) return pending',
    to: '    const pending = this.loading.get(sessionId)\n    if (pending !== undefined && false) return pending',
    why: 'Every guard before this point is checked before an await, so both callers pass them. Without a shared promise each one merges the same file into the same record and shifts every counter again — the recency clock and `sequence` double, and the transcript is handed the same turn twice.',
  },
  {
    file: state,
    label: 'a load puts back the record a sweep removed',
    suites: ['test/session-state.test.mjs'],
    from: '      current.loaded = true\n      // No re-install here.',
    to: '      current.loaded = true\n      if (this.bySession.has(sessionId) === false) this.bySession.set(sessionId, current)\n      // No re-install here.',
    why: 'The sweep deletes the record while the read it is waiting behind is in flight. Re-installing it undoes the decision: `flush` re-reads the map, finds the record back, and writes the file the host said should not exist.',
  },
  {
    file: store,
    label: 'a cap counts the names it could date instead of the files it keeps',
    suites: ['test/session-store.test.mjs'],
    from: '    const excess = dated.length - this.maxFiles',
    to: '    const excess = survivors.length - this.maxFiles',
    why: 'The listing is what the cap measures, but only the stat-able names can be ordered, so the dated list is the shorter one. Subtracting the cap from that shorter list makes the count larger than the list itself, and `slice(0, excess)` past the end is the whole list — every conversation that could be dated is deleted, including the ones under the cap. It looks like a smaller number and acts like "delete everything".',
  },
  {
    file: state,
    label: 'a record that saw an empty disk deletes what another process wrote',
    suites: ['test/session-state.test.mjs'],
    from: '      if (entry.empty === true) await this.dropIfOrphan(sessionId)',
    to: '      if (entry.empty === true) await this.store.forget(sessionId)',
    why: '`empty` is a memory of what this process read, not a claim about the file as it stands now. Two hosts share the `plugin-data` directory, so the departure of the one that read nothing must not be the thing that decides the file is unwanted — that deletes the other process\'s work, and the panel it was written for.',
  },
  {
    file: state,
    label: 'the sweep decision is overruled by a file that a late write put there',
    suites: ['test/session-state.test.mjs'],
    from: '    if (this.condemned.has(sessionId)) {\n      await this.store.forget(sessionId)\n      return\n    }',
    to: '    if (false) {\n      await this.store.forget(sessionId)\n      return\n    }',
    why: 'The host said the session is gone; the file on disk was written by a write that was already in flight when it said so. Asking the file instead of remembering the decision lets that write speak for a session the host has already answered about, and the file comes back.',
  },
  {
    file: index,
    label: 'disposal drops the transcript only before the release it can lose',
    suites: ['test/persistence.test.mjs'],
    from: '      .then(() => { transcripts.forget(agentId) }, () => { transcripts.forget(agentId) })',
    to: '      .then(() => {}, () => {})',
    why: '`release` can await a read of the disk, and that read ends by handing the stored turn back to the transcript. Dropping only before it settles means the restore puts the closed session back, and it stays in memory for the life of the process — one entry per session the host ever opened.',
  },
  {
    file: state,
    label: 'a conversation that only counted turns never touches its file again',
    suites: ['test/session-state.test.mjs'],
    from: '  return Number.isFinite(facts.turns) && facts.turns > 0',
    to: '  return false',
    why: 'A count is the one fact that cannot be rebuilt from live events after a restart, and the panel prints it. Answering "nothing worth writing" for it means a session whose turns all ended early keeps the count it had when the process started and loses every turn since on the next restart — while the panel goes on showing a number, which is what makes it invisible.',
  },
  {
    file: state,
    label: 'the count written back is the one the record grabbed before the read',
    suites: ['test/session-state.test.mjs'],
    from: `    const record = this.bySession.get(sessionId)
    const counted = typeof this.snapshotOf === 'function' ? this.snapshotOf(sessionId) : undefined
    if (record !== undefined && counted !== undefined) record.snapshot = counted
`,
    to: '',
    why: 'The record takes a snapshot when a fact arrives, which is before the read that brings the turns from before the restart. Writing that one back moves the count backwards: the file says three turns for a conversation the panel shows eight of, and the next restart loses the difference.',
  },
  // ---- the summary that outlives the process ----------------------------------
  {
    file: summarise,
    label: 'the stored summary is never looked for, so every restart buys it again',
    suites: ['test/summarise.test.mjs'],
    from: '    const stored = this.stored(agentId)\n',
    to: '    const stored = undefined\n',
    why: 'This is the whole change: the text was paid for and died with the process, measured at 2.8-4.0 seconds of model call per session after every restart. A summariser that still caches in memory passes every older test in the suite, because the loss only shows up across a restart and no in-process test has one.',
  },
  {
    file: summarise,
    label: 'a stored summary of another turn is served as the current turn',
    suites: ['test/summarise.test.mjs'],
    from: '  if (stored.key !== key) return false\n',
    to: '',
    why: 'The key carries the turn number and a hash of the prompt body, so it is the entire test for whether this is the same question. Without it the panel draws an older conclusion beside the current traffic: fluent, in the right voice, and about work that is finished.',
  },
  {
    file: summarise,
    label: 'two absent routes are read as a route mismatch',
    suites: ['test/summarise.test.mjs'],
    from: '  if (routeKey === undefined || stored.routeKey === undefined) return true\n',
    to: '',
    why: 'An unconfigured plugin resolves its summary route per session and can honestly have no identity to compare. Treating two absences as a miss throws away the stored text for everyone who never pinned a model, and those are the people who paid for it most often.',
  },
  {
    file: summarise,
    label: 'a route switch still serves text the old model wrote',
    suites: ['test/summarise.test.mjs'],
    from: '  return stored.routeKey === routeKey\n',
    to: '  return true\n',
    why: 'The reset call says a model switch means the old answers are not mine. A disk record that outlived that call undoes it silently: the panel keeps showing text the new model never wrote and nothing ever asks again.',
  },
  {
    file: summarise,
    label: 'a stored summary is served but never cached, so every repaint re-reads the file',
    suites: ['test/summarise.test.mjs'],
    from: '      this.cache.set(key, { text: stored.text, at: stored.at })\n',
    to: '',
    why: 'Without the write-back every repaint after a restart re-reads the session document and repeats the same two comparisons to reach the same answer. Not wrong, only unbounded, which is the one class of regression a correctness assertion cannot see.',
  },
  {
    file: summarise,
    label: 'a summary that was paid for is not written down',
    suites: ['test/summarise.test.mjs'],
    from: '        this.persist(agentId, { key, text: trimmed, at, model: `${route.provider}/${route.model}`, routeKey })\n',
    to: '',
    why: 'The read half is worthless without the write half, and the read half has its own tests, so deleting only the write leaves the feature looking present while every restart still buys the turn again.',
  },
  {
    file: summarise,
    label: 'a store that cannot write loses the answer with no explanation',
    suites: ['test/summarise.test.mjs'],
    from: '        this.log(`the summary could not be stored: ${error?.message ?? error}`)\n',
    to: '',
    why: 'The text still comes back, so nothing is broken for the person reading the panel. What disappears is the only record that the write failed, and the next restart buys the same turn again with no evidence of where the money went.',
  },
  {
    file: summarise,
    label: 'a text that came from the disk is reported as freshly bought',
    suites: ['test/summarise.test.mjs'],
    from: '      return { enabled: true, text: stored.text, at: stored.at, model: stored.model, cached: true }\n',
    to: '      return { enabled: true, text: stored.text, at: stored.at, model: stored.model, cached: false }\n',
    why: 'The flag is the only thing that tells a reader where a sentence came from. Flipped, every restart looks like it paid for a turn it did not, which is the measurement this whole change exists to make possible.',
  },
  {
    file: state,
    label: 'a stored summary is written to the file but refused on the way back in',
    suites: ['test/session-state.test.mjs'],
    from: 'summary: readSummary(stored.summary),',
    to: 'summary: undefined,',
    why: 'The write half and the read half are in different modules and neither one alone proves the other. A file that carries the text and a reader that ignores it is indistinguishable from no change at all, except that the disk grows and never pays anything back.',
  },
  {
    file: state,
    label: 'a summary on its own is not a reason to keep the session file',
    suites: ['test/session-state.test.mjs'],
    from: '  if (facts.summary !== undefined && facts.summary !== null) return true\n',
    to: '',
    why: 'A turn that edited no file and loaded no skill still produces a summary, and the summary is then the only thing in the document. Without this line such a session is never written, and its stored summary is the one fact worth keeping across a restart.',
  },




  {
    file: state,
    label: 'the first write after a restart erases the summary the file held',
    suites: ['test/session-state.test.mjs'],
    from: '      if (current.summary === undefined) current.summary = state.summary\n',
    to: '',
    why: 'A restart usually reaches this module through an event, not through the panel: the record is built empty, and the merge is the only thing that carries the file\'s summary into the document the next write puts back. Without the line the first write deletes a summary that was already paid for, and every test that opens the panel first still passes because that path copies the field for free.',
  },
  {
    file: state,
    label: 'a summary produced by this process loses to the one on disk',
    suites: ['test/session-state.test.mjs'],
    from: '      if (current.summary === undefined) current.summary = state.summary\n',
    to: '      current.summary = state.summary\n',
    why: 'The merge has to have a direction: memory is what happened since the file was written, so it wins. Unconditional assignment makes the file\'s stale text the newest fact on every load, and the panel keeps showing a summary of a turn that has since been superseded.',
  },
  {
    file: state,
    label: 'an orphan check that does not know about summaries deletes their file',
    suites: ['test/session-state.test.mjs'],
    from: '      summary: stored.summary,\n',
    to: '',
    why: 'The same shape as the paths bug this repository already fixed once: the orphan check only judges the fields it is handed, so a file whose only fact is the summary is deletable by a process that merely opened the session and left.',
  },
  {
    file: state,
    label: 'a summary with a field this build cannot use is kept anyway',
    suites: ['test/session-state.test.mjs'],
    from: '  if (typeof raw.at !== \'number\' || Number.isFinite(raw.at) === false) return undefined\n  return normaliseSummary(raw)\n',
    to: '',
    why: 'The at field is what the panel renders as a relative time. A non-finite at reaches the renderer and the card states that the turn finished at a time that never was, on every repaint, from a file nobody audits.',
  },
  {
    file: index,
    label: 'the summariser is wired to nothing, so the disk stays empty',
    suites: ['test/warm.test.mjs'],
    from: '    stored: (agentId) => sessionState.summarySeen(agentId),\n    persist: (agentId, summary) => sessionState.rememberSummary(agentId, summary)\n',
    to: '',
    why: 'Both halves of this feature are optional dependencies, and every test of the summariser passes without them because they default to nothing stored. The wiring is the only place that can be missing while everything else stays green, which is what makes it worth a mutation rather than an assertion.',
  },
  {
    file: state,
    label: 'a write revives a file the sweep deleted',
    suites: ['test/session-state.test.mjs'],
    from: '    if (this.condemned.has(sessionId) && (known === undefined || hasFacts(known) === false)) return undefined\n',
    to: '',
    why: 'Every writer funnels through here, and several of them produce their fact long after the event that started them: a summary is a model call that can run for twenty seconds, and the git and scan callbacks are not awaited at all. Without the gate the first one to land after a prune writes the file back, and the sweep it was deleted by never runs again.',
  },
  {
    file: state,
    label: 'the gate only notices an id that has no record yet',
    suites: ['test/session-state.test.mjs'],
    from: '    if (this.condemned.has(sessionId) && (known === undefined || hasFacts(known) === false)) return undefined\n',
    to: '    if (this.condemned.has(sessionId) && known === undefined) return undefined\n',
    why: 'This is the shape the review found: the panel polls the session it is showing, and reading a deleted session installs an empty record. A gate that asks ``is there a record`` is therefore already open by the time the twenty-second summary arrives, and the file comes back with nothing in it but the summary.',
  },
  {
    file: state,
    label: 'the gate refuses a session that came back with facts',
    suites: ['test/session-state.test.mjs'],
    from: '    if (this.condemned.has(sessionId) && (known === undefined || hasFacts(known) === false)) return undefined\n',
    to: '    if (this.condemned.has(sessionId)) return undefined\n',
    why: 'A condemned id is not necessarily an empty one: another process that had not heard about the archive can write the file, and the panel poll reads it back. Refusing on the verdict alone discards the work already in the record and leaves the file frozen at whatever that other process wrote.',
  },
  {
    file: state,
    label: 'the gate trusts any record at all',
    suites: ['test/session-state.test.mjs'],
    from: '    if (this.condemned.has(sessionId) && (known === undefined || hasFacts(known) === false)) return undefined\n',
    to: '    if (this.condemned.has(sessionId) && known === undefined) return undefined\n    if (known !== undefined) return known\n',
    why: 'The empty record is the thing that must stay reclaimable. Handing it back as if it were claimed makes the gate depend on whether the panel happened to poll, which is the ordering the whole fix exists to survive.',
  },
  {
    file: state,
    label: 'a write recreates a file somebody else has since removed',
    suites: ['test/session-state.test.mjs'],
    from: '    if (this.condemned.has(sessionId)) {\n      const still = await this.store.inspect(sessionId)\n',
    to: '    if (false) {\n      const still = await this.store.inspect(sessionId)\n',
    why: 'The gate asks whether the record holds facts, and a record that merged another process\'s facts does. That other process can then remove its own file — its sweep, its cleanup, a person with `rm` — and the facts in memory become facts about a file nobody wants. Only the disk can say it is gone, which is why the answer is not in the gate. Measured: without this, the file comes back holding a summary of a conversation both sweeps had agreed to delete.',
  },

  {
    file: index,
    label: 'a skill loaded mid-turn never lifts a sweep verdict',
    // Measured: without this line the plugin-level suite loses exactly the
    // assertion about the skill an attached turn loaded, and nothing else moves.
    // Both lines carry the same call, so the anchor includes the line below it:
    // `noteLive(agentId)` on its own appears twice in this file.
    suites: ['test/persistence.test.mjs'],
    from: '    sessionState.noteLive(agentId)\n    sessionState.rememberSkill(agentId, name, via)\n',
    to: '    sessionState.rememberSkill(agentId, name, via)\n',
    why: 'A host can attach to a conversation while its turn is already running, so the first thing this process hears is a tool call and no `turn/start` will ever arrive for that turn. A lift only at `turn/start` therefore drops every skill loaded in a turn this process joined late.',
  },
  {
    file: index,
    label: 'an MCP call mid-turn never lifts a sweep verdict',
    // A separate case, and separate on purpose: in one turn that loads a skill
    // and then calls a server, the skill's lift is still standing when the server
    // call arrives, so deleting this line changes nothing observable. The
    // mutation survived when the test was written as a single turn.
    suites: ['test/persistence.test.mjs'],
    from: '    sessionState.noteLive(agentId)\n    sessionState.rememberTool(agentId, toolName)\n',
    to: '    sessionState.rememberTool(agentId, toolName)\n',
    why: 'Same shape as the skill path and the same reason: an MCP call is the host dispatching something now, not a continuation this process scheduled. Without the lift, a conversation attached mid-turn records the server it reached only if something else happened to lift the verdict first.',
  },
  {
    file: state,
    label: 'a session the host resumed never gets its summary back',
    suites: ['test/session-state.test.mjs'],
    from: '    this.condemned.delete(sessionId)\n',
    to: '',
    why: 'The verdict is permanent for the process and the host can change its mind: an archived conversation that is opened again starts a turn. That turn is a newer testimony than the sweep, and without lifting the verdict the resumed session records skills and files while silently dropping every summary.',
  },
  {
    file: state,
    label: 'a collector row is read as a delivery',
    // Measured: all three fail, and they fail on different data -- a written
    // file, a fixture, and a copy of this machine's real history. The last one
    // matters most: the fixtures were built for the old rule and could be made
    // to agree with a wrong one, while the real file cannot.
    suites: ['test/session-state.test.mjs', 'test/fixture-data.test.mjs', 'test/real-data.test.mjs'],
    from: '  if (PATH_VERSIONS.has(stored.state) && isRecord(stored.paths)) {',
    to: '  if (isRecord(stored.paths)) {',
    why: 'v1 and v2 recorded "this session touched this file", inferred by four collectors that no longer exist; v3 records "this session delivered this document". Reading the old rows under the new heading puts files the model never offered in front of a reader who was promised it had, which is the whole reason the version was bumped rather than the rows normalised.',
  },
  {
    file: state,
    label: 'an old file keeps the paths the version bump refused',
    // The other door. `readState` refuses a v1/v2 file's `paths`, and the
    // `restorable` guard refuses the same list a second time on its way out
    // through `previous.paths` -- which the panel falls back to whenever the
    // remembered list is empty, and for an old file it always is. Without this
    // entry the guard had no coverage in any script: the door was bolted and
    // nobody ever tried the handle.
    suites: ['test/session-state.test.mjs'],
    // The three lines together, because the guard's answer is the ternary, not
    // the condition: a `to:` that only touched the condition could make the
    // clearing unconditional (killing the v3 control) rather than removing it
    // (killing the v2 case this entry is named after).
    from: "    const restorable = isRecord(stored.previous) && PATH_VERSIONS.has(stored.state) === false\n      ? { ...stored.previous, paths: [] }\n      : stored.previous\n",
    to: "    const restorable = isRecord(stored.previous) && PATH_VERSIONS.has(stored.state) === false\n      ? { ...stored.previous }\n      : stored.previous\n",
    why: 'The version bump exists because v1 and v2 recorded "this session touched this file" while v3 records "this session delivered this document". `readState` refuses the old rows; handing `previous` over whole lets the same records back in through the other door, and every read would `stat` them to find the few documents among them -- on this machine 74 files, 608 entries, 39 of them documents.',
  },
  {
    file: state,
    label: 'the read path puts the clock back in charge of eviction',
    suites: ['test/agent-shortcuts.test.mjs'],
    from: `    if (shortcuts.length > MAX_AGENT_SHORTCUTS) {
      shortcuts.splice(0, shortcuts.length - MAX_AGENT_SHORTCUTS)
    }`,
    to: `    if (shortcuts.length > MAX_AGENT_SHORTCUTS) {
      shortcuts.sort((a, b) => a.at - b.at)
      shortcuts.splice(0, shortcuts.length - MAX_AGENT_SHORTCUTS)
    }`,
    why: 'this is the shape before the fix, and it only shows up on an over-full file: the row dropped is the one with the smallest clock reading, which on a machine whose clock stepped back is the row that arrived last',
  },
  {
    file: state,
    label: 'a hand-edited name keeps the spaces it was written with',
    suites: ['test/agent-shortcuts.test.mjs'],
    from: "  const name = typeof raw.name === 'string' ? raw.name.trim() : ''",
    to: "  const name = typeof raw.name === 'string' ? raw.name : ''",
    why: 'the write side trims, so the only rows a read can meet are hand-edited ones; a name of three spaces passes every other check and draws a blank cell',
  },
  {
    file: state,
    label: 'the strip is ordered by the system clock',
    suites: ['test/agent-shortcuts.test.mjs'],
    from: '    return [...entry.shortcuts].reverse().map(item => ({ ...item }))',
    to: '    return [...entry.shortcuts].sort((a, b) => b.at - a.at).map(item => ({ ...item }))',
    why: 'a clock that steps back puts the newest arrival at the front of the eviction queue, so the row the model just suggested is the first one dropped',
  },
  {
    file: state,
    label: 'a re-suggested row keeps its old place',
    suites: ['test/agent-shortcuts.test.mjs'],
    from: `      entry.shortcuts.splice(entry.shortcuts.indexOf(seen), 1)
      seen.at = this.now()
      seen.seen = false
      entry.shortcuts.push(seen)`,
    to: `      seen.at = this.now()
      seen.seen = false`,
    why: 'this is the shape before the fix: the row is refreshed in place, so it keeps a slot older than rows it is now newer than and is evicted before them',
  },

  // ---------------------------------------------------------------------
  // The settled speed: the one field the badge reads after a restart
  // ---------------------------------------------------------------------
  {
    file: state,
    label: 'a stored speed with no duration is accepted',
    suites: ['test/persistence.test.mjs'],
    from: '  if (typeof ms !== \'number\' || Number.isFinite(ms) === false || ms <= 0) return null',
    to: '  if (typeof ms !== \'number\' || Number.isFinite(ms) === false) return null',
    why: 'a zero duration has no rate, and installing one would put a speed nobody measured beside a conversation the reader is looking at',
  },
  {
    file: state,
    label: 'a stored speed with no token count is accepted',
    suites: ['test/persistence.test.mjs'],
    from: '  if (typeof tokens !== \'number\' || Number.isFinite(tokens) === false || tokens <= 0) return null',
    to: '  if (typeof tokens !== \'number\' || Number.isFinite(tokens) === false) return null',
    why: 'a negative or zero count is not a reading, and the badge would print a rate computed from it',
  },
  {
    file: state,
    label: 'a stored speed with an unusable timestamp is accepted',
    suites: ['test/persistence.test.mjs'],
    from: '  if (typeof at !== \'number\' || Number.isFinite(at) === false || at < 0) return null',
    to: '  if (typeof at !== \'number\') return null',
    why: '`at` is what decides which of two copies is newer; a string in that field makes the merge compare a string with a number and silently keep the wrong one',
  },
  {
    file: state,
    label: 'a stored speed is never read back',
    suites: ['test/persistence.test.mjs'],
    from: 'lastSpeed: normalizeSpeedSample(stored.lastSpeed), sequence }',
    to: 'lastSpeed: null, sequence }',
    why: 'the file would carry a reading the reader never sees, and after a restart the badge would show a dash for a conversation that has already produced a step',
  },
  {
    file: state,
    label: 'a settled speed is never written down',
    suites: ['test/persistence.test.mjs'],
    from: '      lastSpeed: entry.lastSpeed ?? null,',
    to: '      lastSpeed: null,',
    why: 'nothing survives a restart, which is the one thing this field exists for',
  },
  {
    file: state,
    label: 'the file never wins a merge',
    suites: ['test/persistence.test.mjs'],
    from: '      else if (theirs !== null && theirs !== undefined && theirs.at > mine.at) current.lastSpeed = theirs',
    to: '      // the file never wins',
    why: 'a process that restarted and read the file before any event arrived would then lose the newer reading on disk to an older one in memory, and the badge would go backwards',
  },
  {
    file: state,
    label: 'memory never wins a merge',
    suites: ['test/persistence.test.mjs'],
    from: '      if (mine === null || mine === undefined) current.lastSpeed = theirs ?? null\n      else if (theirs !== null && theirs !== undefined && theirs.at > mine.at) current.lastSpeed = theirs',
    to: '      current.lastSpeed = theirs ?? null',
    why: 'a step settled before the first read would be overwritten by the file, and the reading the reader just watched would be replaced by an older one',
  },
  {
    file: state,
    label: 'a settle overwrites a newer stored reading',
    suites: ['test/persistence.test.mjs'],
    from: '    if (current !== null && current !== undefined && current.at > clean.at) return',
    to: '    // a newer sample is replaced anyway',
    why: 'the same rule the merge applies, broken on the write side: a stale in-memory settle would then clobber a newer reading that is already on disk',
  },
  {
    file: state,
    label: 'a settled speed is not a fact worth a file',
    suites: ['test/persistence.test.mjs'],
    from: '  if (facts.lastSpeed !== undefined && facts.lastSpeed !== null) return true',
    to: '  // a settled speed is not a fact',
    why: 'a conversation whose only output is a measured step would be judged empty by one reader and populated by another, and the sweep would delete the file that holds the only answer the badge has',
  },
  {
    file: state,
    label: 'a speed read always answers nothing',
    suites: ['test/persistence.test.mjs'],
    from: '    return stored === null || stored === undefined ? null : { tokens: stored.tokens, ms: stored.ms, at: stored.at }',
    to: '    return null',
    why: 'the whole restore path would then be dead code: the field would be written, read from disk, merged, and never handed to the meter',
  },
]

// The originals, read once per file, so the interrupt path can restore from
// memory even if the loop never got the chance to.
const backups = new Map()
for (const file of new Set(mutations.map((mutation) => mutation.file))) {
  backups.set(file, fs.readFileSync(file, 'utf8'))
}

let killed = 0
const survived = []
const notApplied = []
const crashed = []

try {
  for (const mutation of mutations) {
    const original = fs.readFileSync(mutation.file, 'utf8')
    if (original.split(mutation.from).length - 1 !== 1) {
      notApplied.push(mutation.label)
      continue
    }
    try {
      writeWithRetry(mutation.file, original.replace(mutation.from, mutation.to))
      const failed = failures(run(mutation.suites))
      if (failed > 0) {
        killed += 1
        console.log(`KILLED      ${mutation.label}  (${failed} failed)`)
      } else if (failed === 0) {
        survived.push(mutation.label)
        console.log(`SURVIVED    ${mutation.label}`)
      } else {
        crashed.push(mutation.label)
        console.log(`CRASHED     ${mutation.label}`)
      }
    } finally {
      // Restored per mutation, not per run: a later anchor is read from disk, and
      // leaving one mutation in place would make every following run meaningless.
      writeWithRetry(mutation.file, original)
    }
  }
} finally {
  // Belt and braces. The per-mutation restore above covers the loop; this covers
  // an interrupt landing between the write and that restore.
  for (const file of new Set(mutations.map((mutation) => mutation.file))) {
    const backup = backups.get(file)
    if (backup !== undefined) writeWithRetry(file, backup)
  }
}

for (const mutation of mutations) {
  if (notApplied.includes(mutation.label)) console.log(`\nANCHOR MISSING  ${mutation.label}\n  ${mutation.why}`)
  if (survived.includes(mutation.label)) console.log(`\nUNCOVERED       ${mutation.label}\n  ${mutation.why}`)
  if (crashed.includes(mutation.label)) console.log(`\nCRASHED         ${mutation.label}\n  ${mutation.why}`)
}

const total = mutations.length
console.log(`\n${killed} killed, ${survived.length} survived, ${notApplied.length} not applied, ${crashed.length} crashed  (of ${total})`)
if (survived.length > 0 || notApplied.length > 0 || crashed.length > 0) process.exit(1)
