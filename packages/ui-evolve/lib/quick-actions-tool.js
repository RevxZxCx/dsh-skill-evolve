/**
 * `create_shortcut` — let the model save a reusable shortcut for the person.
 *
 * ## Why this is a tool and not a button
 *
 * The card holds what the person decided to keep. Only the model knows when a
 * turn produced something worth keeping twice: a command that took three tries
 * to get right, an address the person keeps pasting, a prompt they rewrote in
 * the same way twice. Asking them to retype it into a dialog is exactly the work
 * the shortcut was supposed to remove.
 *
 * ## Why it writes through the store and not through HTTP
 *
 * The store is the one place that owns the file, the validation and the
 * per-scope cap. A tool that posted to its own route would be a second writer
 * with its own copy of the rules, and the two would drift. It takes the same
 * `store` the route takes, so a shortcut saved by the model and one saved by the
 * dialog are indistinguishable afterwards.
 *
 * ## What it deliberately is not
 *
 * Not `run_shortcut`: `command` shortcuts, when the person clicks one in the
 * card, are typed into the composer and submitted. A model-initiated run would
 * start a shell command nothing asked for. This only saves.
 *
 * @module @revxz/dsh-ui-evolve/quick-actions-tool
 */

import { KINDS, MAX_NAME, MAX_VALUE, QUICK_ICONS, KIND_ICONS } from './quick-actions.js'

/**
 * The JSON schema the model sees.
 *
 * `enum` on `kind` and `scope` rather than free strings: a model that guesses
 * "shell" or "workspace-global" would otherwise be told "refused" after spending
 * a round trip, while the enum says the answer in the schema it reads first.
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
          'What the shortcut does when clicked. "command" is typed into the composer and submitted (a slash command or a shell command line). "web" opens an http(s) address in the side browser. "prompt" is typed into the composer but NOT sent, so the person can finish it.'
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
      scope: {
        type: 'string',
        enum: ['global', 'project'],
        description:
          'Where it belongs. "project" (the default) shows it only in this workspace; "global" shows it everywhere and is drawn in colour. Choose "global" for anything that is not about this repository — a habit, a preference, a site the person visits from any project.'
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
 * @param {object} options
 * @param {() => object | undefined} options.store returns the shared store, or
 *   undefined when the store has not been wired up yet. A function because the
 *   store is created at assembly time and the tool is registered a moment later.
 * @param {(agent: any) => string} [options.cwdFor] the workspace of the session
 *   that is asking, so a project shortcut lands in the right scope.
 * @param {(agentId: string) => void} [options.onChange] called after a successful
 *   write, so the panel redraws instead of waiting for its next poll.
 * @returns {object} a definition for `ctx.tools.register`.
 */
export function createShortcutTool(options = {}) {
  const storeOf = typeof options.store === 'function' ? options.store : () => undefined
  const cwdFor = typeof options.cwdFor === 'function' ? options.cwdFor : () => ''
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {}

  return {
    name: 'create_shortcut',
    description:
      'Save a reusable shortcut to the person\'s shortcut card in the session panel. Use it when a turn produced something they will plausibly want again: a command that took a few tries to get right, a web address they keep asking you to open, or a prompt they keep rewording the same way. Ask nothing first — save it, and say what you saved; they can rename or delete it from the card. Do not save one-off commands that only made sense for this turn, and do not save anything that spends money or is destructive without the person having asked for exactly that. This tool only saves; it never runs the shortcut.',
    parameters: shortcutParameters(),
    output: {
      schema: { type: 'object' },
      render(_args, value) {
        if (value && value.ok === false) {
          return [{ type: 'text', text: `Not saved (${value.code}).\n\n${value.error}` }]
        }
        if (value?.duplicate === true) {
          return [{ type: 'text', text: `${labelOf(value.name)} is already saved as a ${value.kind} shortcut; nothing was changed.` }]
        }
        return [{
          type: 'text',
          text: `Saved ${labelOf(value?.name)} as a ${value?.kind} shortcut (${value?.scope}). It is in the shortcut card now.`
        }]
      }
    },
    async execute(args, exec) {
      // The host hands the tool `exec.agent`, the same object every other tool in
      // this workspace reads. There is no `agentId` on the context: the id lives
      // on `agent.id` (and on `agent.session.id`), which `cwdFor` already knows.
      const store = storeOf()
      if (store === undefined) {
        return {
          ok: false,
          code: 'no-store',
          error: 'The shortcut store is not wired up in this build, so nothing can be saved. Tell the person instead of retrying.'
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
        return { ok: false, code: 'no-name', error: '`name` is required: a short label of at most 12 characters.' }
      }
      const value = typeof args?.value === 'string' ? args.value.trim() : ''
      if (value.length === 0) {
        return { ok: false, code: 'no-value', error: '`value` is required: what the shortcut runs or opens.' }
      }
      const scope = args?.scope === 'global' ? 'global' : 'project'
      const icon = typeof args?.icon === 'string' && QUICK_ICONS.includes(args.icon) ? args.icon : undefined
      const agent = exec?.agent
      const agentId = typeof agent?.id === 'string' ? agent.id : ''
      const cwd = agent === undefined || agent === null ? '' : cwdFor(agent)

      if (scope === 'project' && cwd === '') {
        return {
          ok: false,
          code: 'no-workspace',
          error: 'There is no workspace for this session, so a project shortcut has nowhere to live. Save it with scope "global" instead, or tell the person.'
        }
      }

      // The owner is the session, not the agent: `agent.id` can be reused across
      // a resumed conversation while the session id is the one the card's "this
      // session" filter asks with. A shortcut saved by the model has to show up
      // there too, otherwise the model's save and the dialog's save would not be
      // "indistinguishable afterwards" the way this file promises. `store.add`
      // re-checks it against `SAFE_SESSION` and drops it when it does not hold.
      const sessionId = typeof agent?.session?.id === 'string' ? agent.session.id : ''

      let answer
      try {
        answer = await store.add({
          kind,
          name,
          value,
          scope,
          icon,
          cwd: scope === 'project' ? cwd : undefined,
          ...(sessionId.length === 0 ? {} : { sessionId }),
        })
      } catch (failure) {
        return { ok: false, code: 'write-failed', error: String(failure?.message ?? failure) }
      }
      if (answer?.ok !== true) {
        return {
          ok: false,
          code: 'refused',
          error: String(answer?.reason ?? 'the store refused the shortcut without saying why')
        }
      }
      onChange(agentId)
      return {
        ok: true,
        duplicate: answer.duplicate === true,
        name: answer.item?.name ?? name,
        kind,
        scope,
        id: answer.item?.id
      }
    }
  }
}
