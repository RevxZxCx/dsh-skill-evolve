/**
 * Validated configuration for `@revxz/dsh-ui-evolve`.
 *
 * These switches describe a card, not a candidate: how the previous-turn
 * summary is produced, which gutter the cards float in, whether they start
 * collapsed, whether a finished turn offers a next step, and which card owns
 * the top slot. They lived in
 * `@revxz/dsh-skill-evolve` before the split, where a profile that only wanted
 * the panel still had to install the whole detector to change them.
 *
 * Every field is optional so the bundle patch can mount the plugin with no
 * `config:` block at all.
 *
 * The summary route is borrowed from the session by default, because that route
 * is proven callable for this account; the catalogue is only a last resort.
 * See the `summaryProvider` doc below, and `lib/summarise.js` — which is the
 * file that actually decides this — before changing either one.
 *
 * @module @revxz/dsh-ui-evolve/config
 */

import z from '@deepseek-ai/schemastery'

export const Config = z.object({
  /**
   * Show the "previous turn" summary in the session panel.
   *
   * This is the only feature in this plugin that spends money on its own: every
   * completed turn becomes one small model call. It is on by default because the
   * summary is the panel's main reason to exist, but the switch is here so a
   * person who objects to the cost is not forced to uninstall the plugin to stop
   * it.
   */
  panelSummary: z.boolean().default(true),

  /**
   * Provider for the model both the panel summary and the next-step offer call.
   * Set together with `summaryModel`.
   *
   * One pair of keys for two features, because both want the same thing: a
   * cheap model that answers fast, on a short prompt, out of band from the
   * conversation. Splitting them would mean two settings nobody could tell
   * apart, and two places to fix when the pinned pair stops working.
   *
   * Left empty, both borrow the route this session is already using, read from
   * its own folded `request/context` events. That route is known to be
   * reachable and authorised for this account, while a catalogue entry only
   * proves some adapter advertised it. The catalogue is still consulted as a
   * last resort — a session that has not made its first request has no route to
   * borrow — and it walks every provider rather than the first one, because a
   * provider is registered as soon as its adapter activates regardless of
   * whether it has a model this account may call.
   *
   * Setting only one of this pair pins nothing: both are required.
   */
  summaryProvider: z.string().default(''),

  /**
   * Model for that shared call. Set together with `summaryProvider`.
   *
   * Named after the summary because it came first; the next-step offer reads
   * the same pair (`lib/suggest.js`, `resolveRoute`).
   */
  summaryModel: z.string().default(''),

  /**
   * Draw the monitor column.
   *
   * The monitor column is a reserved strip inside the conversation region: the
   * prose gives up width so the column can sit beside it, and the column stays
   * put for as long as the conversation is open. That is the arrangement this
   * panel was asked to match — something to glance at while working, not a
   * drawer that covers what is underneath.
   *
   * On by default. The gutter layout it replaces only appeared when the window
   * was wide enough to have empty space beside the prose, which on a 1440px
   * window with the sidebar open left 209px — narrower than the cards, so the
   * panel was squeezed or absent exactly where it was most wanted.
   *
   * This is the only layout there is: the gutter cards it replaced were removed,
   * because a panel that changes shape when a window is dragged has to be
   * learned twice. Turning the column off leaves no panel, which is what the
   * switch in the session header already means.
   */
  monitorColumn: z.boolean().default(true),

  /**
   * Width of the monitor column, in pixels.
   *
   * 300 is the width the column was designed at: enough for a file path plus
   * its state, and enough for the two-line summaries, without reading as a
   * second conversation. The drag handle beside it writes back here, so this is
   * both the starting width and the value a person last landed on.
   *
   * Clamped at both ends when used: below `MONITOR_MIN_WIDTH` the cards wrap to
   * unreadable, and past `MONITOR_MAX_WIDTH` the column stops being something
   * glanced at. The clamp lives in `gutter.js` beside the arithmetic that
   * depends on it, not here, so the two cannot drift.
   */
  monitorWidth: z.number().default(300),

  /**
   * Offer what to do next, once a turn has finished.
   *
   * Three chips under the answer and one grey line in an empty composer —
   * `lib/suggest.js` explains what they are and how they are produced. On by
   * default for the same reason `panelSummary` is: this is the feature, and a
   * switch nobody turns on is a feature nobody has.
   *
   * It is the second switch that spends money (the `SUGGEST` budget in
   * `docs/28`), and it spends it only while somebody is looking: the call is
   * made by the route the composer asks, never by a turn event, so a session in
   * the background costs nothing. The two spending switches are independent on
   * purpose — one buys a description of the past, the other a proposal about
   * the future, and a person may want either without the other.
   */
  panelSuggestions: z.boolean().default(true),

  /**
   * How many chips a finished turn offers.
   *
   * Three is what the row was designed at, and the ceiling: a fourth chip is a
   * fourth decision in a place a person wants to glance at and stop. Clamped
   * into `[2, 3]` where it is used (`lib/suggest.js`), not here, for the same
   * reason `monitorWidth` is clamped beside its arithmetic — the constraint and
   * the code that depends on it must not be able to drift apart.
   */
  suggestionCount: z.number().default(3),

  /**
   * What occupies the top card of the panel: the previous-turn summary, the
   * quick actions a person arranged themselves, or a read-only overview of the
   * Git working tree the conversation is running in.
   *
   * One key, three owners, because the three cards are the same slot: the top of
   * a `position: sticky` column, where a second row costs the first screen of
   * the answer rather than spare whitespace (`lib/client.js`, the sticky rule).
   * Showing more than one is not a layout the column can afford, so this is a
   * choice rather than a toggle per card.
   *
   * Anything other than `'recap'` also turns the summary off at the source, not
   * just on screen. The two paid paths — the per-turn warm in `lib/index.js` and
   * the on-demand read in `lib/api.js` — both read `panelSummary`, so
   * `lib/index.js` derives `panelSummary = false` while this key is not
   * `'recap'` and re-derives it when it changes back. That is why there is no
   * second switch here: two switches for one spend is two ways for them to
   * disagree, and the disagreement would be a bill nobody can see.
   *
   * `'git'` costs no model call and no background work either: the Git overview
   * is fetched only while that card is mounted, from its own route, so a person
   * on the summary or the shortcuts never pays for a `git` process.
   *
   * Declared last so a config file written before this key existed still loads:
   * schemastery fills the default, and the default is the card that was there
   * before.
   */
  topCard: z.union([z.const('recap'), z.const('quick'), z.const('git')]).default('recap'),

  /**
   * Let the model suggest shortcuts into this conversation's strip.
   *
   * Three effects from one key, because they are one feature: the
   * `create_shortcut` tool is not registered, the hint that reminds the model
   * after a delivery is empty, and the panel neither reads nor writes the
   * strip. The suggestions already stored are kept — a switch that also deleted
   * them would make turning it off feel like a loss.
   *
   * On by default: a suggestion costs no model call (the tool runs inside a turn
   * the person already paid for), the strip is five rows in a corner, and a
   * feature nobody switches on is a feature nobody has.
   */
  agentShortcuts: z.boolean().default(true),

  /**
   * Draw the speed capsule in the panel's top row.
   *
   * The capsule keeps a request open for most of a second while a reply arrives,
   * and an idle one holds a long poll on the server. That is the right price for
   * a number a person glances at, but not for someone who never looks: turning
   * this off unmounts the badge, so the `/speed` route stops receiving requests
   * altogether (there is no timer left to turn off).
   *
   * No host settings row, like `topCard`: the panel is its only control, so it is
   * one of the keys `lib/panel-prefs.js` remembers across restarts.
   */
  showSpeedBadge: z.boolean().default(true),

  /**
   * Draw the subagent/job card ("代理与任务") in the monitor column.
   *
   * The card holds a request open while it is empty and while something is
   * running, so a person who never looks at it should stop paying for the
   * polling as well as the pixels. Off unmounts the card, which is what stops
   * `/activity` at the source; the hover stream route is already on demand and
   * stops with the card.
   *
   * No host settings row: the panel's own settings dialog is its only control,
   * so `lib/panel-prefs.js` remembers it across restarts.
   */
  showActivityCard: z.boolean().default(true),

  /**
   * Which surface the next-step offer appears on.
   *
   * `both` keeps the three chips under a finished answer and the ghost line in
   * an empty composer. `chips` and `ghost` keep one and drop the other, for a
   * person who likes the offer but not one of the places it lands.
   *
   * A display choice only: `panelSuggestions` is the switch that stops the paid
   * call, and it stays independent on purpose.
   */
  suggestSurface: z.union([z.const('both'), z.const('chips'), z.const('ghost')]).default('both'),

  /**
   * Shorten every animation the panel draws.
   *
   * The host's `prefers-reduced-motion` remains the system-level answer; this is
   * the same choice made per panel, for a person who wants the animations gone
   * without changing it for every application. CSS gets a root attribute and the
   * JS primitives (`reducedMotion()`) read this before they spawn anything.
   */
  reducedMotion: z.boolean().default(false)
})
