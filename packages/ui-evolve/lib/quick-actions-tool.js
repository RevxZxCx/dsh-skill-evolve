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
 * ## Why the suggestion strip, not the person's card
 *
 * A shortcut the model saves is a guess, and a guess does not belong in a list
 * somebody curated by hand. It lands in this conversation's own strip — five
 * rows, oldest replaced first — drawn in grey with a "new" mark. The person
 * promotes the ones worth keeping; the strip disappears with the conversation.
 * The alternative was tried in the design and rejected: writing straight into
 * `quick-actions.json` spends the person's nineteen slots on a model's opinion,
 * and a wrong guess then costs them a manual delete.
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
          'What the shortcut does when clicked. "command" is typed into the composer and submitted — the shortcut card only accepts a slash command, so the value must start with "/" or promoting the suggestion will be refused. For a shell line (a build, a script, a test run) use "prompt" instead: it is typed into the composer and Enter sends it, which is the same gesture without claiming a form the card cannot keep. "web" opens an http(s) address in the side browser. "prompt" is typed into the composer but NOT sent, so the person can finish it.'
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
          'For "command": the text to run, starting with "/" for a slash command. For "web": an absolute http or https address. For "prompt": the prompt text itself.'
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
 * @param {(agentId: string) => void} [options.onChange] called after a successful
 *   write, so the panel redraws instead of waiting for its next poll.
 * @returns {object} a definition for `ctx.tools.register`.
 */
export function createShortcutTool(options = {}) {
  const suggestionsOf = typeof options.suggestionsFor === 'function' ? options.suggestionsFor : () => undefined
  const userHas = typeof options.userHas === 'function' ? options.userHas : () => false
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {}
  const budget = options.budget ?? { available: () => true, take: () => {} }

  return {
    name: 'create_shortcut',
    description:
      'Suggest a reusable shortcut for this conversation\'s panel strip. Use it when a turn produced something the person will plausibly want again: a command that took a few tries to get right, a web address they keep asking you to open, or a prompt they keep rewording the same way. The suggestion appears in a small grey strip beside the conversation, not in their own shortcut card — pressing the edit button and then the row lets them keep it (and choose a scope), and until then it is replaced by a newer one. Ask nothing first — save it and say what you saved. Do not save one-off commands that only made sense for this turn, and do not save anything that spends money or is destructive without the person having asked for exactly that. This tool only saves; it never runs the shortcut.',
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
        if (value?.duplicate === true) {
          return [{ type: 'text', text: `${labelOf(value.name)} is already suggested in this conversation's strip; it was not added twice.` }]
        }
        return [{
          type: 'text',
          text: `Suggested ${labelOf(value?.name)} as a ${value?.kind} shortcut. It is in this conversation's grey strip now. In edit mode the person can keep it by clicking it and choosing where it belongs; clicked outside edit mode it just runs.`
        }]
      }
    },
    async execute(args, exec) {
      // The host hands the tool `exec.agent`, the same object every other tool in
      // this workspace reads. The strip is keyed by the session, not the agent:
      // an agent id can be reused across a resumed conversation, the session id
      // is what the conversation document is filed under.
      const agent = exec?.agent
      const agentId = typeof agent?.id === 'string' ? agent.id : ''
      const sessionId = typeof agent?.session?.id === 'string' ? agent.session.id : ''
      const strip = sessionId.length === 0 ? undefined : suggestionsOf(agent)
      if (strip === undefined) {
        return {
          ok: false,
          code: 'no-strip',
          error: 'The suggestion strip is not wired up in this build, so nothing can be suggested. Tell the person instead of retrying.'
        }
      }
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
      const icon = typeof args?.icon === 'string' && QUICK_ICONS.includes(args.icon) ? args.icon : undefined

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
      budget.take(agentId)
      onChange(agentId)
      return {
        ok: true,
        duplicate: answer.duplicate === true,
        name: answer.item?.name ?? name,
        kind,
        id: answer.item?.id
      }
    }
  }
}
