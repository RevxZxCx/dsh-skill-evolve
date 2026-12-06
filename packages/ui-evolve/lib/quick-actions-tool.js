/**
 * `create_shortcut` — let the model suggest a reusable shortcut for the person.
 *
 * ## Why this is a tool and not a button
 *
 * The card holds what the person decided to keep. Only the model knows when a
 * turn produced something worth keeping twice: a command that took three tries
 * to get right, an address the person keeps pasting, a prompt they rewrote in
 * the same way twice. Asking them to retype it into a dialog is exactly the work
 * the shortcut was supposed to remove.
 *
 * ## Why a guess goes to the strip, not the person's card
 *
 * A shortcut nobody asked for is a guess, and a guess does not belong in a list
 * somebody curated by hand. It lands in this conversation's own strip — five
 * rows, oldest replaced first — drawn in grey with a "new" mark. The person
 * promotes the ones worth keeping; the strip disappears with the conversation.
 * The alternative was tried in the design and rejected: writing straight into
 * `quick-actions.json` spends the person's nineteen slots on a model's opinion,
 * and a wrong guess then costs them a manual delete.
 *
 * ## Two destinations, and who picks
 *
 * A shortcut the model saves on its own is a guess, and a guess does not
 * belong in a list somebody curated by hand. But a shortcut the person *asked*
 * for is not a guess, and making them click "promote" to accept their own
 * request is the work the shortcut was supposed to remove.
 *
 * So the destination is decided by the person's words, read by the host from
 * the turn's opening message — never by the model, which would choose the
 * person's card every time because that is the one that outlives the
 * conversation. A missed request costs one click on the strip; a false one
 * spends a slot in a list that only nineteen entries wide.
 *
 * ## Why it writes through `session-state` and not through HTTP
 *
 * The strip is a field of this conversation's document, and `session-state.js`
 * is the one place that owns that file, its version gate and its cap. A tool
 * that posted to a route would be a second writer, and the two would drift.
 *
 * ## What it deliberately is not
 *
 * Not `run_shortcut`: `command` shortcuts, when the person clicks one in the
 * card, are typed into the composer and submitted. A model-initiated run would
 * start a shell command nothing asked for. Not `present` either: that one
 * declares files for the conversation, this one saves an action.
 *
 * @module @revxz/dsh-ui-evolve/quick-actions-tool
 */

import { KINDS, MAX_NAME, MAX_VALUE, QUICK_ICONS, KIND_ICONS } from './quick-actions.js'

/**
 * How many suggestions one turn may add.
 *
 * Two, because the strip holds five: a model that spends its whole budget in
 * one turn makes the "new" mark meaningless (everything is new) and pushes
 * yesterday's still-useful suggestion out for no reason the person can see.
 *
 * @type {number}
 */
export const MAX_SAVES_PER_TURN = 2

/**
 * How many shortcuts one turn may add straight to the person's own card.
 *
 * Three, and bigger than the strip's two on purpose: this budget is only spent
 * when the person asked for the shortcut in their own words, and a turn where
 * they asked for four of them is a turn where they are cleaning up, not one
 * where the model guessed.
 *
 * @type {number}
 */
export const MAX_USER_SAVES_PER_TURN = 3

/**
 * The JSON schema the model sees.
 *
 * `enum` on `kind` rather than a free string: a model that guesses "shell" would
 * otherwise be told "refused" after spending a round trip, while the enum says
 * the answer in the schema it reads first. There is deliberately no `scope`
 * here: the model does not get to decide whether a suggestion belongs to every
 * workspace, because it is not writing to the person's card at all.
 *
 * @returns {object} the parameter schema.
 */
function shortcutParameters() {
  return {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: [...KINDS],
        description:
          'What the shortcut does when clicked. "command" is typed into the composer and submitted: a slash command ("/gate:fast") or a shell line ("npm test", "node tools/check.mjs", "./run.sh"), on one line. "web" opens an http(s) address in the side browser. "prompt" is typed into the composer but NOT sent, so the person can finish it.',
      },
      name: {
        type: 'string',
        maxLength: MAX_NAME,
        description: `Short label under the icon, at most ${MAX_NAME} characters — the grid cell is 48px wide, so a longer name is cut mid-word. Name it as the person would say it, in their language.`
      },
      value: {
        type: 'string',
        maxLength: MAX_VALUE,
        description:
          'For "command": the text to run on one line — a slash command ("/gate:fast") or a shell line ("npm test", "./run.sh"). For "web": an absolute http or https address. For "prompt": the prompt text itself.'
      },
      icon: {
        type: 'string',
        description: `One name from the shortcut icon set, e.g. ${KIND_ICONS.command.slice(0, 4).join(', ')}. Omit it and the first icon recommended for the kind is used.`
      }
    },
    required: ['kind', 'name', 'value'],
    additionalProperties: false
  }
}

/**
 * The one sentence that reminds the model, or nothing.
 *
 * This lives next to the tool rather than in `index.js` because the two have to
 * agree: a sentence that promises one destination for a save that lands in the
 * other is worse than no sentence, and the only way to keep them agreeing is to
 * keep them in one file with one test.
 *
 * ## The priority, and why it is this order
 *
 * 1. **Already suggested** — the strip is the record. A second sentence after
 *    the model saved something reads as "save more" on every following step.
 * 2. **The person asked** — they said it louder than any reminder could, and
 *    both texts below name the grey strip, which is not where their request
 *    lands.
 * 3. **A repeated command** — evidence the turn produced by itself.
 * 4. **Declared files** — evidence the turn announced.
 *
 * Each condition is a fact of the turn, and none of them changes between steps,
 * so the answer is byte-identical on every step it is true. That is what makes
 * "at most one reminder per turn" a property of the code rather than a hope.
 *
 * ## What the sentences deliberately are not
 *
 * Not instructions. No "you must", no "always", no "remember to": whether a
 * repeated command is worth keeping is a judgement about the person's habits,
 * and this plugin knows the count, not the habit. The wording leads with the
 * count, says that most repetitions are noise, and leaves the decision alone.
 *
 * @param {object} [state] - the turn's facts.
 * @param {boolean} [state.suggested] - the strip already has a row.
 * @param {boolean} [state.asked] - the person asked for a shortcut this turn.
 * @param {{ kind: string, text: string, count: number }} [state.repeat] - the repeated command.
 * @param {string[]} [state.declared] - paths the turn declared, in order.
 * @returns {string} the sentence, or '' when there is nothing to say.
 */
export function shortcutHint(state = {}) {
  if (state.suggested === true) return ''
  if (state.asked === true) return ''
  if (state.repeat !== undefined) return repeatSentence(state.repeat)
  return deliverySentence(state.declared ?? [])
}

/**
 * The sentence for a command that ran more than once.
 *
 * `{cmd}` takes two shapes because the two keys count different things: the
 * whole command is either repeated or it is not, while a script has a count
 * worth stating (`node build.mjs` with three different argument sets is three
 * runs of one script, and "3 times" is the fact the model can judge).
 *
 * @param {{ kind: string, text: string, count: number }} repeat - the evidence.
 * @returns {string} the sentence.
 */
function repeatSentence(repeat) {
  // "more than once" for both kinds, and deliberately no count. The text is
  // re-rendered on every step of the turn, so a number that climbs -- the third
  // run of the same script, the fourth -- rewrites the prompt mid-turn and
  // breaks the one property this sentence has to have: that it does not change
  // once it has appeared. A frozen count would be a lie the moment it moved.
  const ran = `\`${repeat.text}\` more than once`
  return `This turn ran ${ran}. Repeats are usually just this turn's loop, so most of them are not worth keeping — save one with create_shortcut only if the person would plausibly reach for it again, and skip it otherwise. Anything saved here goes to this conversation's grey strip, not their shortcut card.`
}

/**
 * The sentence for a turn that declared files.
 *
 * Three names at most, and the count is stated rather than the whole list: the
 * reminder is about whether anything here will be reopened, and a list of ten
 * paths answers that question no better than a list of three.
 *
 * @param {string[]} declared - the declared paths.
 * @returns {string} the sentence, or '' when nothing was declared.
 */
function deliverySentence(declared) {
  const all = declared
    .map((path) => (typeof path === 'string' ? path.split(/[\\/]/).pop() : undefined))
    .filter((name) => typeof name === 'string' && name.length > 0)
  if (all.length === 0) return ''
  const names = all.slice(0, 3)
  // "and N more" counts what was declared, not what is listed: naming two of
  // four and claiming one more left the model short by one file.
  const listed = names.length <= 2
    ? names.join(' and ')
    : `${names.slice(0, 2).join(', ')} and ${all.length - 2} more`
  return `This turn delivered ${listed}. If one of them is something the person will reopen, call create_shortcut once — it lands in this conversation's grey strip, not in their shortcut card. Do not save a file that only made sense for this turn.`
}

function labelOf(value) {
  if (typeof value !== 'string') return 'the shortcut'
  const trimmed = value.trim()
  return trimmed.length === 0 ? 'the shortcut' : `“${trimmed}”`
}

/**
 * Build the tool definition.
 *
 * @param {object} options - the dependencies.
 * @param {(agent: any) => { rememberShortcut: Function } | undefined} options.suggestionsFor
 *   the conversation's suggestion strip, or undefined when it is not wired up.
 * @param {(draft: { kind: string, name: string, value: string }) => boolean} [options.userHas]
 *   whether the person's own card already holds this shortcut, so a suggestion
 *   cannot duplicate something they saved by hand.
 * @param {{ available: (agentId: string) => boolean, take: (agentId: string) => void }} [options.budget]
 *   the per-turn allowance, owned by the caller because only it sees `turn/end`.
 * @param {(agentId: string) => boolean} [options.askedForShortcut]
 *   whether the person asked for a shortcut in this turn, read from their own
 *   words rather than from anything the model says about its intent.
 * @param {(draft: object, agent: any) => Promise<{ ok: boolean, item?: object, duplicate?: boolean, reason?: string }>} [options.userSave]
 *   writes to the person's own card. A dependency rather than an import: the
 *   card's store, its validation and its cap live in `quick-actions.js`, and
 *   this tool must not become a second writer to that file.
 * @param {{ available: (agentId: string) => boolean, take: (agentId: string) => void }} [options.userBudget]
 *   the separate per-turn allowance for writes the person asked for.
 * @param {(agentId: string) => void} [options.onChange] called after a successful
 *   write, so the panel redraws instead of waiting for its next poll.
 * @returns {object} a definition for `ctx.tools.register`.
 */
export function createShortcutTool(options = {}) {
  const suggestionsOf = typeof options.suggestionsFor === 'function' ? options.suggestionsFor : () => undefined
  const userHas = typeof options.userHas === 'function' ? options.userHas : () => false
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {}
  const budget = options.budget ?? { available: () => true, take: () => {} }
  const askedForShortcut = typeof options.askedForShortcut === 'function' ? options.askedForShortcut : () => false
  const userSave = typeof options.userSave === 'function'
    ? options.userSave
    : async () => ({ ok: false, reason: 'the personal shortcut card is not wired up in this build' })
  const userBudget = options.userBudget ?? { available: () => true, take: () => {} }
  // The panel can turn the feature off while this process is running. The tool
  // was registered at mount and cannot be unregistered without a restart, so the
  // same switch has to be read at execute time: otherwise "off" still lets the
  // model write into the strip, which is exactly the half of the feature the
  // person meant to stop.
  const enabled = typeof options.enabled === 'function' ? options.enabled : () => true

  return {
    name: 'create_shortcut',
    description:
      'Suggest a reusable shortcut. Use it when a turn produced something the person will plausibly want again: a command that repeated, a web address they keep asking you to open, or a prompt they keep rewording the same way. Where it lands is decided by whether the person asked for it in their own words: if they did, it goes straight into their own shortcut card; if not, it appears in this conversation\'s grey strip, where pressing the edit button and then the row lets them keep it (and choose a scope). Ask nothing first — save it and say what you saved. Do not save one-off commands that only made sense for this turn, and do not save anything that spends money or is destructive without the person having asked for exactly that. This tool only saves; it never runs the shortcut.',
    parameters: shortcutParameters(),
    output: {
      schema: { type: 'object' },
      render(_args, value) {
        if (value?.inUserBar === true) {
          return [{ type: 'text', text: `${labelOf(value.name)} is already in the person's shortcut card; nothing was added.` }]
        }
        if (value && value.ok === false) {
          return [{ type: 'text', text: `Not saved (${value.code}).\n\n${value.error}` }]
        }
        if (value?.duplicate === true && value?.target === 'user') {
          return [{ type: 'text', text: `${labelOf(value.name)} is already in the person's shortcut card; nothing was added.` }]
        }
        if (value?.duplicate === true) {
          return [{ type: 'text', text: `${labelOf(value.name)} is already suggested in this conversation's strip; it was not added twice.` }]
        }
        if (value?.target === 'user') {
          return [{ type: 'text', text: `Saved ${labelOf(value.name)} to the person's own shortcut card, in this workspace.` }]
        }
        return [{
          type: 'text',
          text: `Suggested ${labelOf(value?.name)} as a ${value?.kind} shortcut. It is in this conversation's grey strip now. In edit mode the person can keep it by clicking it and choosing where it belongs; clicked outside edit mode it just runs.`
        }]
      }
    },
    async execute(args, exec) {
      if (enabled() === false) {
        return { ok: false, code: 'disabled', error: 'shortcut suggestions are turned off in the panel settings' }
      }
      // The host hands the tool `exec.agent`, the same object every other tool in
      // this workspace reads. The strip is keyed by the session, not the agent:
      // an agent id can be reused across a resumed conversation, the session id
      // is what the conversation document is filed under.
      const agent = exec?.agent
      const agentId = typeof agent?.id === 'string' ? agent.id : ''
      const sessionId = typeof agent?.session?.id === 'string' ? agent.session.id : ''
      const kind = args?.kind
      if (!KINDS.includes(kind)) {
        return {
          ok: false,
          code: 'bad-kind',
          error: `\`kind\` must be one of ${KINDS.join(', ')}.`
        }
      }
      const name = typeof args?.name === 'string' ? args.name.trim() : ''
      if (name.length === 0) {
        return { ok: false, code: 'no-name', error: `\`name\` is required: a short label of at most ${MAX_NAME} characters.` }
      }
      const value = typeof args?.value === 'string' ? args.value.trim() : ''
      if (value.length === 0) {
        return { ok: false, code: 'no-value', error: '`value` is required: what the shortcut runs or opens.' }
      }
      // Resolved now rather than at draw time, and defaulted rather than left
      // out: a row that omits its icon is drawn with the strip's fallback and
      // then takes the kind's default once promoted, so the cell changes glyph
      // when the person keeps it. One answer, written once.
      const icon = typeof args?.icon === 'string' && QUICK_ICONS.includes(args.icon)
        ? args.icon
        : KIND_ICONS[kind]?.[0]

      // Which of the two lists this lands in is decided from the person's own
      // words, and never from what the model says about its intent: see the
      // module note. A request writes to their card; everything else is a
      // suggestion and keeps using the strip.
      if (askedForShortcut(agentId) === true) {
        if (userBudget.available(agentId) === false) {
          return {
            ok: false,
            code: 'user-turn-full',
            error: `This turn already saved ${MAX_USER_SAVES_PER_TURN} shortcuts to the person's card. Do not retry in this turn.`
          }
        }
        let saved
        try {
          saved = await userSave({ kind, name, value, ...(icon === undefined ? {} : { icon }) }, agent)
        } catch (failure) {
          return { ok: false, code: 'write-failed', error: String(failure?.message ?? failure) }
        }
        if (saved?.ok !== true) {
          return {
            ok: false,
            code: 'user-refused',
            error: String(saved?.reason ?? 'their shortcut card refused it without saying why')
          }
        }
        // The card answers a duplicate with the entry the person already has,
        // so nothing was added and nothing should be spent.
        if (saved.duplicate !== true) userBudget.take(agentId)
        onChange(agentId)
        return {
          ok: true,
          target: 'user',
          duplicate: saved.duplicate === true,
          name: saved.item?.name ?? name,
          kind,
          id: saved.item?.id
        }
      }

      if (sessionId.length === 0) {
        return {
          ok: false,
          code: 'no-session',
          error: 'This agent carries no session id, so there is no conversation to suggest into. Tell the person instead of retrying.'
        }
      }
      const strip = suggestionsOf(agent)
      if (strip === undefined) {
        return {
          ok: false,
          code: 'no-strip',
          error: 'The suggestion strip is not wired up in this build, so nothing can be suggested. Tell the person instead of retrying.'
        }
      }

      // Answered before the strip is touched: the person already owns this exact
      // shortcut, and a grey row saying the same thing would read as a second,
      // weaker copy of their own entry.
      if (await userHas({ kind, name, value }, agent) === true) {
        return { ok: false, code: 'in-user-bar', inUserBar: true, name, kind }
      }
      if (budget.available(agentId) === false) {
        return {
          ok: false,
          code: 'turn-full',
          error: `This turn already added ${MAX_SAVES_PER_TURN} shortcuts to the strip. Do not retry in this turn; the rest can wait for the next one.`
        }
      }

      let answer
      try {
        answer = await strip.rememberShortcut(sessionId, { kind, name, value, ...(icon === undefined ? {} : { icon }) })
      } catch (failure) {
        return { ok: false, code: 'write-failed', error: String(failure?.message ?? failure) }
      }
      if (answer?.ok !== true) {
        return {
          ok: false,
          code: 'refused',
          error: String(answer?.reason ?? 'the strip refused the shortcut without saying why')
        }
      }
      // A duplicate is answered with the row already there, so the strip did
      // not grow and the allowance should not shrink: charging for it would let
      // a model spend the turn's budget by repeating itself.
      if (answer.duplicate !== true) budget.take(agentId)
      onChange(agentId)
      return {
        ok: true,
        target: 'strip',
        duplicate: answer.duplicate === true,
        name: answer.item?.name ?? name,
        kind,
        id: answer.item?.id
      }
    }
  }
}
