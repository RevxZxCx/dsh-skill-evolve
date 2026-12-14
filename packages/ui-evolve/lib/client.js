window.__ModuleLoader__.load({
  id: "@revxz/dsh-ui-evolve",
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require("react")
    const { jsx, jsxs } = require("react/jsx-runtime")

    /**
     * Client half of @revxz/dsh-ui-evolve.
     *
     * The panel is a set of first-class entries in the host's own Session panel
     * (`@deepseek-ai/dsh-client-ui-session-panel`, DSH `0.3.0+`): five custom
     * sections (`conversation.session.panel.section`) — the workbench, the
     * subagents, the background jobs, the delivered files and the skills — their
     * trailing controls (`...section.actions`), a candidate capsule in the
     * session header, and a modal layer in `shell.overlay` that renders nothing
     * until something opens.
     *
     * One store per session feeds all of them: a reference-counted object that
     * owns the single `/api/ui-evolve/events` stream and the single `/panel`
     * read, so mounting three sections costs one connection, not three.
     *
     * ## What it may require
     *
     * Only the baseline the shared module table carries: `react` and
     * `react/jsx-runtime`. Every host service is optional and reached through
     * `ctx.slots.inject` / `ctx.inject`; a host that lacks one loses one
     * affordance, never the panel.
     */

    const NS = "@revxz/dsh-ui-evolve"
    const SUGGEST_ID = "@revxz/dsh-ui-evolve:suggestions"
    const GHOST_ID = "@revxz/dsh-ui-evolve:ghost"
    /**
     * How often the panel asks when nothing has told it to.
     *
     * This used to be eight seconds and was the panel's only clock. It is now a
     * fallback: an open `EventSource` on `/events` answers the moment the payload
     * could have changed, so the ordinary case is a frame within a round trip of
     * the thing happening rather than up to eight seconds after it.
     *
     * What the fallback is still for is the part no session event can announce,
     * and it is a short list: the global candidate queue (another conversation
     * or a slash command writes it), file sizes (read with `stat` at request
     * time, so another process editing a file raises no event here), and the
     * skill directory (whether a name is taken is a directory read). Sixty
     * seconds is slow enough to be nearly free, and the price it charges is
     * that one of those three can now be up to a minute stale -- that is the
     * trade, not an oversight.
     */
    const REFRESH_MS = 60000

    /**
     * How long one panel request may stay out before it is abandoned.
     *
     * The refresh is skipped while a request is in flight, so a request that
     * never settles would stop the column from ever updating again — and the
     * things that make a request hang (a half-open socket, a proxy that swallowed
     * the answer, a host that is wedged) all leave `fetch` pending forever rather
     * than rejecting. This is the ceiling that turns "in flight" back into "over".
     *
     * Generous compared with a healthy answer (the route is served from memory and
     * a cold one measured under a second after the queue cache landed) and short
     * compared with what a person would call stuck. Deliberately shorter than the
     * summariser's own 20-second ceiling, because this one has to give up before
     * the person concludes the column is broken.
     */
    const PANEL_TIMEOUT_MS = 15000


    /**
     * How many output files the card lists before the fold.
     *
     * Seven rows at 24px row height keep typical sessions unclipped without
     * pushing the panel off-screen.
     */
    const FOLDED_FILES = 7

    /**
     * The tallest the expanded file list may get before it scrolls.
     *
     * Twelve rows of 24px with a 2px gap is 12 × 24 + 11 × 2 = 310px.
     */
    const FILE_LIST_MAX_PX = 12 * 24 + 11 * 2

    /**
     * How many skills/MCP pills show before offering a header toggle.
     */
    const SKILLS_FOLD_COUNT = 6

    /**
     * The last config the panel read, shared by components in different slots.
     *
     * The settings dialog is not the only reader: the speed badge and the two
     * suggestion surfaces live in their own host seats and have no prop path
     * from the cards. Fetching `/config` from each of them would add a request
     * per turn tail; a small module-level store lets the one loader publish and
     * everyone else subscribe, without a second source of truth.
     *
     * @type {{ value: object | undefined, listeners: Set<() => void> }}
     */
    const panelConfigStore = { value: undefined, listeners: new Set() }

    function readPanelConfig() {
      return panelConfigStore.value
    }

    function subscribePanelConfig(listener) {
      panelConfigStore.listeners.add(listener)
      return () => panelConfigStore.listeners.delete(listener)
    }

    /**
     * Publish a config to everything that reads it.
     *
     * The root attribute is the CSS half of the panel's own reduced-motion
     * switch: the media query covers the system preference, and this covers the
     * preference set inside the panel. Both selectors use the same rules, so a
     * person never has to know which one to use.
     *
     * @param {object | undefined} next - the config just read or written.
     */
    function publishPanelConfig(next) {
      panelConfigStore.value = next !== null && typeof next === "object" ? next : undefined
      // `setAttribute`, not `dataset`: the same fact, and it is the shape every
      // other root switch in this bundle uses. A document stub without
      // `dataset` also made the
      // flag unwritable, which is how a broken preference could look applied.
      try {
        const root = typeof document === "undefined" ? undefined : document.documentElement
        if (root !== null && root !== undefined && typeof root.setAttribute === "function") {
          root.setAttribute("data-dsse-reduced-motion", next?.reducedMotion === true ? "true" : "false")
        }
      } catch {
        // A document stub without a root element is a test harness, not a bug.
      }
      for (const listener of Array.from(panelConfigStore.listeners)) {
        try {
          listener()
        } catch {
          // One stale subscriber must not stop the rest of the panel updating.
        }
      }
      if (typeof notify === "function") notify()
    }

    function reducedMotion() {
      try {
        if (panelConfigStore.value?.reducedMotion === true) return true
        return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)")?.matches === true
      } catch {
        return false
      }
    }

    /**
     * One delegated listener that drives the spotlight on every native section
     * card: our five sections and the third-party ones alike.
     *
     * The card is the host's own `<section data-session-panel-section>`, so the
     * coordinates have to be written onto that element. A per-card listener
     * could only ever reach our own sections and would leave every other card
     * dark, so this listens once on the document and resolves the section from
     * the event target.
     *
     * @param {any} doc - the document to listen on.
     * @returns {() => void} the teardown that removes the listener.
     */
    function attachPanelSpotlight(doc) {
      const off = () => {}
      if (doc === null || doc === undefined || typeof doc.addEventListener !== "function") return off
      const quiet = () => doc.documentElement?.getAttribute?.("data-dsse-reduced-motion") === "true"
      if (quiet() === true) return off
      const onMove = (event) => {
        if (quiet() === true) return
        const target = event?.target
        const section = typeof target?.closest === "function"
          ? target.closest("[data-session-panel] > [data-session-panel-section]")
          : null
        if (section === null || section === undefined) return
        if (typeof section.getBoundingClientRect !== "function" || typeof section.style?.setProperty !== "function") return
        const rect = section.getBoundingClientRect()
        const cx = event?.clientX
        const cy = event?.clientY
        if (rect === null || rect === undefined || !Number.isFinite(cx) || !Number.isFinite(cy)) return
        section.style.setProperty("--dsse-mx", `${Math.round(cx - rect.left)}px`)
        section.style.setProperty("--dsse-my", `${Math.round(cy - rect.top)}px`)
      }
      doc.addEventListener("pointermove", onMove, { passive: true })
      return () => {
        if (typeof doc.removeEventListener === "function") doc.removeEventListener("pointermove", onMove)
      }
    }

    function spawnRipple(container, event) {
      if (reducedMotion() === true || typeof document === "undefined") return
      if (!container || typeof container.getBoundingClientRect !== "function" || typeof container.appendChild !== "function") return
      if (!Number.isFinite(event?.clientX) || !Number.isFinite(event?.clientY)) return
      const rect = container.getBoundingClientRect()
      const size = Math.max(rect.width, rect.height) * 1.45
      if (!(size > 0)) return
      const dot = document.createElement("span")
      dot.className = "dsse-ripple"
      dot.style.width = `${size}px`
      dot.style.height = `${size}px`
      dot.style.left = `${event.clientX - rect.left}px`
      dot.style.top = `${event.clientY - rect.top}px`
      container.appendChild(dot)
      const timer = setTimeout(() => {
        if (typeof dot.remove === "function") dot.remove()
      }, 460)
      if (typeof timer?.unref === "function") timer.unref()
    }

    function spawnSparks(anchorEl) {
      if (reducedMotion() === true || typeof document === "undefined") return
      if (!anchorEl || typeof anchorEl.getBoundingClientRect !== "function" || !document.body?.appendChild) return
      const rect = anchorEl.getBoundingClientRect()
      if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)) return
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      for (let i = 0; i < 6; i += 1) {
        const angle = (Math.PI * 2 * i) / 6 + (i % 2 === 0 ? 0.14 : -0.14)
        const dist = 16 + (i % 3) * 5
        const spark = document.createElement("span")
        spark.className = "dsse-spark"
        spark.dataset.tone = i % 2 === 0 ? "success" : "brand"
        spark.style.left = `${cx}px`
        spark.style.top = `${cy}px`
        spark.style.setProperty("--dsse-dx", `${Math.round(Math.cos(angle) * dist)}px`)
        spark.style.setProperty("--dsse-dy", `${Math.round(Math.sin(angle) * dist)}px`)
        document.body.appendChild(spark)
        const timer = setTimeout(() => {
          if (typeof spark.remove === "function") spark.remove()
        }, 400)
        if (typeof timer?.unref === "function") timer.unref()
      }
    }

    /**
     * How often the speed badge asks while the model is writing.
     *
     * Half a second. Two updates a second still reads as a rate rather than as a
     * series of guesses, and it halves the requests this badge makes over a
     * remote tunnel — which, for a panel that is open all day, is the difference
     * between roughly 1.4 MB and 0.7 MB an hour of ordinary work.
     */
    const SPEED_FAST_MS = 500

    /**
     * How often it asks back while a reply is arriving but no text is.
     *
     * A reply pauses between paragraphs and while a tool call is assembled, so
     * the window empties for a second or two in the middle of a turn. Asking
     * again after two seconds is quick enough to catch the next paragraph and
     * slow enough not to be the reason a quiet second is expensive.
     */
    const SPEED_SLOW_MS = 2000

    /**
     * How long the server is willing to hold a speed request open.
     *
     * The client has to agree with the server on this, or one of them gives up
     * on a request the other is still deliberately not answering. Matching the
     * server's `SPEED_WAIT_MS` is the whole of the contract, and it is also the
     * signal read back off a response: an answer that took about this long
     * means the request really was held, so the host honours `after` and the
     * next one can be sent at once. An answer that came back immediately means
     * this host answered without waiting, and asking again at once would spin.
     *
     * It is not a poll interval. An idle badge holds one request open rather
     * than making thirty small ones, which is what makes it free to be late
     * never rather than late by up to a poll interval: the server answers the
     * moment the meter moves.
     */
    const SPEED_WAIT_MS = 25000

    /**
     * How often it asks after a failure.
     *
     * A failed request means the route is missing (an older host half) or the
     * host is restarting. Knocking on either at the live rate is a waste, and
     * knocking at the idle rate would still be a request every ten seconds
     * forever for an answer that is never coming — but stopping is worse,
     * because a restart is temporary and the badge has to come back on its own.
     *
     * Deliberately not `REFRESH_MS`: two timers on the same beat are one timer
     * you cannot reason about. Anything that later has to tell "the panel
     * polled" from "the badge polled" — a test filtering recorded timers by
     * delay, a profile of who is asking — has only the number to go on.
     */
    const SPEED_IDLE_MS = 10000

    /**
     * How long the last real number stays on screen after the window empties.
     *
     * The moment a person most wants to read the speed is the moment the reply
     * stops, and clearing it on the last delta takes it away exactly then. Two
     * seconds is enough for that — and it is only a bridge: the moment the
     * server's settled reading for that step arrives it takes over, so the badge
     * stops showing a live-styled number for a reply that is already over.
     */
    const SPEED_LINGER_MS = 2000

    /**
     * Resolve a plugin route against the page's own base.
     *
     * The GUI can be mounted under a path prefix, so `/api/...` is not
     * necessarily rooted at the origin. `document.baseURI` is the host's own
     * answer to "where am I served from", which is why the round-trip below
     * strips the leading slash before resolving: `new URL("/api", base)` would
     * throw the prefix away, `new URL("api", base)` keeps it.
     *
     * @param {string} path - an absolute-looking route, e.g. `/api/ui-evolve/panel`.
     * @returns {string} a URL usable from this page.
     */
    function resolveUrl(path) {
      if (typeof document === "undefined") return path
      const base = document.baseURI
      if (typeof base !== "string" || base === "") return path
      try {
        return new URL(path.replace(/^\/+/, ""), base).href
      } catch {
        return path
      }
    }

    /**
     * Unwrap the plugin's response envelope.
     *
     * The handler answers `{ ok: true, data }` or `{ ok: false, code, error }`,
     * and answers 200 even for a failure it produced itself (the route was
     * reached, the work failed). Both layers are checked here so a caller only
     * ever sees data or an exception.
     *
     * @param {Response} response - the fetch result.
     * @returns {Promise<any>} the payload inside the envelope.
     */
    async function unwrap(response) {
      let body
      try {
        body = await response.json()
      } catch {
        throw new Error(`the panel endpoint answered ${response.status} without JSON`)
      }
      if (!response.ok || body?.ok === false) {
        throw new Error(body?.error ?? `the panel endpoint answered ${response.status}`)
      }
      return body?.data
    }

    /**
     * Call one of the plugin's routes.
     *
     * @param {string} path - the route below `/api/ui-evolve`.
     * @param {object} [options] - fetch options.
     * @returns {Promise<any>} the payload.
     */
    async function call(path, options) {
      const response = await fetch(resolveUrl(`/api/ui-evolve${path}`), {
        credentials: "same-origin",
        ...options,
      })
      return unwrap(response)
    }

    /**
     * A comparable string for a `/panel` payload, or null when it is not worth
     * comparing.
     *
     * The point is to notice that a poll changed nothing, so the column can keep
     * the object it is already rendering. React compares state by identity, and
     * every answer used to be a fresh object even when its contents were
     * byte-identical -- so the whole column re-rendered every eight seconds to
     * produce the same output.
     *
     * `JSON.stringify` is not a canonical form: two objects with the same pairs in
     * a different order produce different strings. That is accepted rather than
     * fought. It only ever errs towards rendering, never towards skipping a
     * change, and the payloads compared here are built by one function on the
     * server, so their key order is stable in practice.
     *
     * @param {any} data - the payload.
     * @returns {string | null} the signature, or null if it could not be built.
     */
    function panelSignature(data) {
      try {
        // The payload is not the only thing on screen. `formatAgo` turns an
        // absolute `at` into "3 分钟前", and that string is derived from the clock
        // at render time -- the payload itself never changes as the minutes pass.
        // Left out of the signature, an unchanged poll would keep the object
        // identity and the label would freeze at whatever it read the first time,
        // which is the opposite of what the label is for.
        //
        // So the rendered label goes into the signature: it changes exactly when
        // the text on screen would change, and not more often.
        return JSON.stringify(data) + "\u0000" + formatAgo(data?.summary?.at)
      } catch {
        // A payload with a cycle or a BigInt cannot be serialised. Returning null
        // means "always render", which is the behaviour before this existed --
        // the safe answer, not an optimisation that silently stops updating.
        return null
      }
    }

    /**
     * Format a tokens-per-second reading for the badge.
     *
     * Two significant-ish digits under ten, whole numbers above it, matching
     * what the host's own pill does — a live number that flickers between `47.3`
     * and `47` is noise, and one that reads `3` instead of `2.7` is a worse
     * answer to "is it moving".
     *
     * @param {number} tps - tokens per second.
     * @returns {string} e.g. `47`, `2.7`.
     */
    function formatSpeed(tps) {
      const value = Math.max(0, tps)
      if (value >= 10) return String(Math.round(value))
      return String(Math.round(value * 10) / 10)
    }

    /**
     * Turn a summary's failure reason into something the reader can act on.
     *
     * The reasons come from `summarise.js` and are English prose written for a
     * log: "no model route is available", "the summary call failed: 401". Shown
     * verbatim in a Chinese card they read as a crash, so the card says what to
     * do instead and keeps the original in the row's title, where it costs no
     * space and is still reachable.
     *
     * Prefix matching, not equality, and that is the whole reason this is a
     * function rather than a lookup table: the failure path interpolates the
     * provider's message (`the summary call failed: ${message}`), so an exact
     * match would miss every real failure and silently fall through to the
     * generic line. The generic line is a floor, not an answer.
     *
     * @param {string} reason - the reason from the panel payload.
     * @returns {{ text: string, detail: string }} what to show, and the original.
     */
    function summaryReasonText(reason) {
      const raw = typeof reason === "string" ? reason.trim() : ""
      const detail = raw === "" ? "" : raw
      if (raw === "") return { text: "暂无摘要", detail }
      if (raw.startsWith("turned off")) return { text: "摘要已在设置中关闭", detail }
      if (raw.startsWith("no completed turn")) return { text: "还没有完成的回合", detail }
      if (raw.startsWith("the turn left nothing")) return { text: "这一轮没有可总结的内容", detail }
      if (raw.startsWith("no model service")) return { text: "宿主没有可用的模型服务", detail }
      if (raw.startsWith("no model route")) return { text: "没有可用的模型路由，请先在设置里指定摘要模型", detail }
      if (raw.startsWith("the summary call timed out")) return { text: "摘要生成超时，稍后会自动重试", detail }
      if (raw.startsWith("the summary call was cancelled")) return { text: "摘要生成已取消", detail }
      if (raw.startsWith("the model returned nothing")) return { text: "模型没有返回内容", detail }
      if (raw.startsWith("the summary call failed")) return { text: "摘要生成失败", detail }
      if (raw.startsWith("the model call failed")) return { text: "摘要生成失败", detail }
      if (raw === "open a conversation first") return { text: "先打开一个会话", detail: "" }
      return { text: "暂无摘要", detail }
    }

    /**
     * Render a timestamp as how long ago it was.
     *
     * Relative rather than absolute because the only question the card answers
     * is whether the summary still describes the work in front of you — "3 分钟
     * 前" answers it, "14:32" makes the reader do arithmetic against a clock
     * they then have to find.
     *
     * `Intl.RelativeTimeFormat` is used when the host has it and a plain floor
     * of minutes otherwise; an unknown `at` yields `""` so the caller can drop
     * the whole line rather than print a placeholder.
     *
     * @param {number | undefined} at - epoch milliseconds.
     * @returns {string} e.g. `刚刚`, or `""`.
     */
    /**
     * A queue row's age, in the shortest form that still means something.
     *
     * The left column is a triage list: the age is there to separate "just
     * proposed" from "has been sitting for a month", not to state a date. One
     * number and one unit is enough, and a missing or unparseable stamp draws
     * nothing rather than a made-up time.
     *
     * @param {string | number | undefined} createdAt - ISO string or epoch ms.
     * @returns {string} e.g. `12m`, `2h`, `3d`, or `""`.
     */
    function formatShortAge(createdAt) {
      if (createdAt === undefined || createdAt === null || createdAt === "") return ""
      const at = typeof createdAt === "number" ? createdAt : Date.parse(String(createdAt))
      if (Number.isFinite(at) === false || at <= 0) return ""
      const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
      if (seconds < 60) return "<1m"
      if (seconds < 3600) return `${Math.round(seconds / 60)}m`
      if (seconds < 86400) return `${Math.round(seconds / 3600)}h`
      return `${Math.round(seconds / 86400)}d`
    }

    function formatAgo(at) {
      if (typeof at !== "number" || Number.isFinite(at) === false || at <= 0) return ""
      const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
      if (seconds < 45) return "刚刚"
      const steps = [
        { limit: 45 * 60, divisor: 60, unit: "minute" },
        { limit: 22 * 3600, divisor: 3600, unit: "hour" },
        { limit: 26 * 86400, divisor: 86400, unit: "day" },
      ]
      for (const step of steps) {
        if (seconds < step.limit) {
          const value = -Math.round(seconds / step.divisor)
          try {
            if (typeof Intl === "object" && typeof Intl.RelativeTimeFormat === "function") {
              return new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" }).format(value, step.unit)
            }
          } catch {
            // A host whose Intl lacks the unit data is not a reason to lose the
            // line; fall through to the arithmetic below.
          }
          const unitText = step.unit === "minute" ? "分钟前" : step.unit === "hour" ? "小时前" : "天前"
          return `${Math.abs(value)} ${unitText}`
        }
      }
      const days = Math.round(seconds / 86400)
      return `${days} 天前`
    }

    /**
     * Format a byte count for a file row.
     *
     * @param {number} bytes - the size.
     * @returns {string} e.g. `1.2 kB`.
     */
    function formatBytes(bytes) {
      if (typeof bytes !== "number" || Number.isFinite(bytes) === false) return ""
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    }

    /**
     * Split a path into the name to show and the directory that disambiguates it.
     *
     * Two files called `index.js` from different folders must not look identical,
     * so the tail of the directory travels with the name.
     *
     * @param {string} path - an absolute path.
     * @returns {{ name: string, where: string }} the two halves.
     */
    function splitPath(path) {
      if (typeof path !== "string" || path.length === 0) return { name: "", where: "" }
      const parts = path.split(/[\\/]/).filter((part) => part.length > 0)
      if (parts.length === 0) return { name: path, where: "" }
      const name = parts[parts.length - 1]
      const where = parts.slice(Math.max(0, parts.length - 3), parts.length - 1).join("/")
      return { name, where }
    }

    /**
     * The name of a file and the directory it sits in, as the row shows them.
     *
     * Same question as `splitPath`, with one more thing to answer it from: the
     * session's workspace. When the file is inside it, the directory is the one
     * the reader would type — `src/lib`, not `Users/me/projects/app/src/lib`.
     * Three tail segments are a guess at what disambiguates; the workspace is the
     * answer. A file at the workspace root has no directory to show, so the row
     * spends that width on the name instead.
     *
     * Falling back to `splitPath` matters: `cwd` is a field a newer server sends,
     * and a client talking to an older one still has to draw something sane.
     *
     * @param {string} path - an absolute path.
     * @param {string} cwd - the workspace root, or `""` when it is unknown.
     * @returns {{ name: string, where: string }} the two halves.
     */
    function fileParts(path, cwd) {
      if (typeof path !== "string" || path.length === 0) return { name: "", where: "" }
      const normal = path.split("\\").join("/")
      const root = typeof cwd === "string" && cwd.length > 0 ? cwd.split("\\").join("/").replace(/\/+$/u, "") : ""
      if (root !== "") {
        const prefix = root + "/"
        // Compared without case, sliced with it. Windows paths are
        // case-insensitive and the two halves arrive from different places: the
        // workspace from the session header, the file from whatever a tool was
        // handed. A turn that writes `C:/Work/src/a.ts` into a session whose
        // header says `c:\work` means the same file, and would otherwise show its
        // whole absolute path as the directory — beside rows showing `src`.
        if (normal.toLowerCase().startsWith(prefix.toLowerCase()) === true) {
          const inside = normal.slice(prefix.length).split("/").filter((part) => part.length > 0)
          if (inside.length > 0) {
            return { name: inside[inside.length - 1], where: inside.slice(0, inside.length - 1).join("/") }
          }
        }
      }
      return splitPath(path)
    }

    /**
     * The path as the workspace sees it, or `undefined` when it is not inside.
     *
     * Separate from `fileParts` on purpose: that one answers "how do I show this
     * path", so it falls back to the last few directory segments when the file is
     * outside the workspace. A relative path is a claim about where the file *is*,
     * and a file outside the workspace has no such answer — inventing one would
     * copy `../../elsewhere.ts` onto a clipboard for a file the conversation never
     * had a workspace-relative name for. `undefined` is what makes the second copy
     * button disappear instead.
     *
     * Forward slashes, because that is what the thing being pasted into wants:
     * backslashes are a Windows path, not a path in source code.
     *
     * @param {string} path - the absolute path.
     * @param {string} cwd - the workspace root.
     * @returns {string | undefined} the path relative to `cwd`.
     */
    function relativePath(path, cwd) {
      if (typeof path !== "string" || path.length === 0) return undefined
      if (typeof cwd !== "string" || cwd.length === 0) return undefined
      const normal = path.split("\\").join("/")
      const root = cwd.split("\\").join("/").replace(/\/+$/u, "")
      if (root === "") return undefined
      // Compared without case — the workspace and the path come from different
      // parts of the Host and Windows does not care which case either used.
      //
      // But the cut cannot be taken by the prefix's length alone. `toLowerCase()`
      // is not length-preserving: `İ` (U+0130) is one code unit and folds to two,
      // and it is the only code point that does. Cut the original by the folded
      // prefix's length and a path under `F:/İst` loses its first character. Same
      // trap `isNoisePath` documents in `api.js` — which is where I should have
      // looked before writing this line again.
      const folded = normal.toLowerCase()
      const foldedRoot = root.toLowerCase()
      if (folded.startsWith(foldedRoot + "/") === false) return undefined
      // Where the fold kept the length, slice the original and keep its case: a
      // relative path pasted into a `require` has to match the file on a
      // case-sensitive disk. Where it did not, the case of the remainder is
      // already gone — return the folded form rather than a slice that is off by
      // a character. Only macOS normalisation can hand us the second case.
      const inside = folded.length === normal.length
        ? normal.slice(root.length + 1)
        : folded.slice(foldedRoot.length + 1)
      const parts = inside.split("/").filter((part) => part.length > 0)
      return parts.length > 0 ? parts.join("/") : undefined
    }

    /**
     * Which glyph a file gets, by extension.
     *
     * Six buckets, not sixty: the row is 28 pixels tall and the icon answers "what
     * kind of document is this" at a glance. The buckets are the distinctions a
     * reader of a delivery list actually makes -- prose, a spreadsheet, a deck, a
     * web page, a picture, a recording -- and everything else lands on the blank
     * page rather than on a guess. A wrong icon is worse than a generic one: it
     * tells the reader something false about a document they are about to open.
     *
     * There is no `code` bucket any more. The card lists delivered documents, and
     * no source file is one, so the braces outline and the four other language
     * buckets described a card that no longer exists.
     *
     * @param {string} name - the file name, extension included.
     * @returns {string} one of `doc`, `sheet`, `slide`, `markup`, `image`,
     *   `video`, `file`.
     */
    function fileBucket(name) {
      if (typeof name !== "string") return "file"
      const dot = name.lastIndexOf(".")
      if (dot <= 0 || dot === name.length - 1) return "file"
      const ext = name.slice(dot + 1).toLowerCase()
      if (DOC_EXTENSIONS.has(ext) === true) return "doc"
      if (SHEET_EXTENSIONS.has(ext) === true) return "sheet"
      if (SLIDE_EXTENSIONS.has(ext) === true) return "slide"
      if (MARKUP_EXTENSIONS.has(ext) === true) return "markup"
      if (IMAGE_EXTENSIONS.has(ext) === true) return "image"
      if (VIDEO_EXTENSIONS.has(ext) === true) return "video"
      return "file"
    }

    // Extensions are the only evidence a row has, so these lists are the whole
    // classifier. Every one of them is a subset of the delivery whitelist in
    // `api.js` -- a row that reaches this function is a delivered document, so an
    // extension outside that whitelist is unreachable here and listing it would be
    // a table nobody can enter. `test/client.test.mjs` asserts the coverage: each
    // whitelisted suffix has to land on a bucket that is not the blank page, and
    // the blank page is what an unlisted suffix gets.
    //
    // The buckets answer "what kind of document is this", which is the question the
    // card raises. A spreadsheet, a slide deck and a recording are not variations
    // on prose -- a reader scanning for the deck they asked for should not have to
    // open three rows to find it.
    const DOC_EXTENSIONS = new Set(["md", "markdown", "txt", "pdf", "doc", "docx"])
    const SHEET_EXTENSIONS = new Set(["xls", "xlsx", "xlsm", "csv", "tsv"])
    const SLIDE_EXTENSIONS = new Set(["ppt", "pptx"])
    const MARKUP_EXTENSIONS = new Set(["html", "htm"])
    const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"])
    const VIDEO_EXTENSIONS = new Set(["mp4", "webm"])

    /**
     * One outline per bucket, on the same 24-unit grid as `Icon`.
     *
     * These used to share a page silhouette and differ only in a small mark on
     * it. At fourteen pixels that mark was under four pixels wide — the buckets
     * were, in practice, one page. So the silhouettes themselves differ now:
     * ruled lines for prose, a grid for spreadsheets, a screen with a stand for
     * slide decks, angle brackets for markup, a hill and a sun for pictures, a
     * frame with a play mark for recordings, and the page kept for the bucket that
     * knows nothing.
     *
     * @type {Record<string, string[]>}
     */
    const FILE_MARKS = {
      doc: ['M5 3.5h14v17H5zM8.5 8h7M8.5 12h7M8.5 16h4'],
      sheet: ['M3.5 5h17v14h-17zM3.5 10h17M3.5 14.5h17M9.2 5v14M14.8 5v14'],
      slide: ['M3.5 4.5h17v12h-17zM12 16.5v3M8.5 19.5h7'],
      markup: ['M9.5 4.5L3.5 12l6 7.5M14.5 4.5l6 7.5-6 7.5'],
      image: ['M3.5 18.5l4.8-6.2 3.7 4.4 2.9-3.5 5.6 5.3z'],
      video: ['M3.5 5.5h17v13h-17z', 'M10.2 9.4l4.6 2.6-4.6 2.6z'],
      file: ['M5 3.5h10l4 4v13H5zM15 3.5v4h4'],
    }

    /**
     * The glyph for one file row.
     *
     * Kept apart from `Icon` on purpose. `Icon` is the panel's own vocabulary —
     * close, refresh, settings — and it is a chain of `if`s that returns one of a
     * dozen marks. Eight file types spliced into that chain would turn one list of
     * controls into two unrelated ones and make every future lookup slower.
     *
     * Drawn in the same grammar as `Icon` — a 24-unit grid, no fill, `currentColor`
     * inherited from the row, round caps and joins — but one step bolder: a sixth
     * of a pixel more stroke, at sixteen rather than fourteen. The bucket also
     * picks a colour, which is the one place this card stops being monochrome.
     * `doc` and `file` deliberately carry no colour: one is the commonest row and
     * the other is the admission that nothing is known, so neither is claiming a
     * kind.
     * Colour is carried by the class name's sibling attribute rather than by the
     * `stroke` attribute so a missing row can drop it back to grey in CSS; an
     * inline attribute would win the cascade and leave a bright icon beside
     * struck-through grey text.
     *
     * @param {{ name: string }} props - the file name, extension included.
     * @returns {any} the svg.
     */
    function FileIcon(props) {
      const bucket = fileBucket(props?.name)
      const marks = Object.prototype.hasOwnProperty.call(FILE_MARKS, bucket) === true ? FILE_MARKS[bucket] : FILE_MARKS.file
      const children = marks.map((d, index) => jsx('path', { key: `mark${index}`, d }))
      if (bucket === 'image') {
        children.push(jsx('circle', { key: 'sun', cx: '7.8', cy: '7.4', r: '2.2' }))
      }
      return jsxs('svg', { className: 'dsse-fileicon', 'data-bucket': bucket, viewBox: '0 0 24 24', 'aria-hidden': 'true', children })
    }

    const CSS = `
.dsse-speed{flex:0 0 auto;display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 6px;border-radius:999px;color:var(--dsw-alias-label-secondary,#5b6270);font-size:11px;font-variant-numeric:tabular-nums;font-feature-settings:"tnum" 1;user-select:none;white-space:nowrap;transition:background-color 180ms ease,color 180ms ease}
.dsse-speed[data-live="true"]{background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.10));color:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-speed::before{content:"";width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#8b92a1);opacity:.45;transition:background-color 180ms ease,opacity 180ms ease,transform 180ms ease}
.dsse-speed[data-live="true"]::before{background:var(--dsw-alias-state-business-primary,#2f4bd8);opacity:1;animation:dsse-speed-pulse 1.2s ease-out infinite}
.dsse-speed-idle{color:var(--dsw-alias-label-tertiary,#8b92a1);opacity:.7}
.dsse-speed-previous{opacity:.85}
.dsse-speed-unit{color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:9px}
/* Motion timing tokens (GPU-composited curves) */
.dsse-sec,.dsse-sec-actions,.dsse-cap,.dsse-layer,.dsse-suggest,.dsse-ghost{--dsse-ease-out:cubic-bezier(0.22,1,0.36,1);--dsse-ease-spring:cubic-bezier(0.34,1.52,0.64,1);--dsse-ease-smooth:cubic-bezier(0.4,0,0.2,1)}
@keyframes dsse-card-enter{from{opacity:0;transform:translateY(10px) scale(0.975)}to{opacity:1;transform:translateY(0) scale(1)}}
.dsse-candidates::-webkit-scrollbar,.dsse-detail-body::-webkit-scrollbar{width:6px}
.dsse-candidates::-webkit-scrollbar-thumb,.dsse-detail-body::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2,rgba(15,17,21,.16));border-radius:3px}
/* The queue is first in the row, so it takes the left edge; the auto margin on
   the speed badge is what pushes the three controls to the right as one group. */
@keyframes dsse-speed-pulse{0%{box-shadow:0 0 0 0 var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.35))}70%,100%{box-shadow:0 0 0 5px transparent}}
.dsse-icon-btn{width:28px;height:28px;display:inline-grid;place-items:center;flex:0 0 auto;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);cursor:pointer;transition:background-color 140ms var(--dsse-ease-smooth,ease),color 140ms var(--dsse-ease-smooth,ease),transform 140ms var(--dsse-ease-spring,ease)}
.dsse-icon-btn:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-icon-btn:active{transform:scale(0.90)}
.dsse-icon{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.dsse-queue{position:relative;overflow:hidden;flex:0 0 auto;min-height:44px;display:flex;align-items:center;gap:8px;width:100%;padding:8px 11px;border:1px solid var(--dsw-alias-state-business-primary,rgba(77,107,254,.25));border-radius:10px;background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.07));color:var(--dsw-alias-label-primary,#0f1115);font:inherit;font-weight:500;text-align:left;cursor:pointer;transition:background-color 160ms var(--dsse-ease-smooth,ease),border-color 160ms var(--dsse-ease-smooth,ease),transform 140ms var(--dsse-ease-spring,ease),box-shadow 180ms ease}
.dsse-queue[data-pending="true"]::after{content:"";position:absolute;inset:-4px;width:44%;background:linear-gradient(105deg,transparent,var(--dsw-alias-bg-layer-1,rgba(255,255,255,.55)),transparent);opacity:.45;transform:translateX(-180%) skewX(-18deg);animation:dsse-btn-sheen 4.8s ease-in-out infinite;pointer-events:none}
@keyframes dsse-btn-sheen{0%,72%{transform:translateX(-180%) skewX(-18deg)}100%{transform:translateX(360%) skewX(-18deg)}}
.dsse-queue:hover{background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.13));border-color:var(--dsw-alias-state-business-primary,rgba(77,107,254,.5));box-shadow:0 2px 10px var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.12))}
.dsse-queue:active{transform:scale(0.95)}
.dsse-review-root{display:contents}
.dsse-count{position:relative;display:inline-block;min-width:22px;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.14));color:var(--dsw-alias-state-business-primary,#2f4bd8);font-size:max(.85em,11px);text-align:center}
.dsse-queue[data-pending="true"] .dsse-count::after{content:"";position:absolute;inset:0;border-radius:inherit;border:1px solid var(--dsw-alias-state-business-primary,#2f4bd8);opacity:0;animation:dsse-ping 2.8s cubic-bezier(0,0,.2,1) infinite}
@keyframes dsse-ping{0%{transform:scale(1);opacity:.55}70%,100%{transform:scale(1.55);opacity:0}}
.dsse-top-actions{margin-left:auto;display:flex;align-items:center;gap:2px;flex:0 0 auto}
.dsse-seg{position:relative;display:inline-grid;grid-template-columns:1fr 1fr;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-seg-thumb{position:absolute;top:2px;left:2px;bottom:2px;width:calc(50% - 2px);border-radius:6px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 1px 4px rgba(15,17,21,.10);transform:translateX(0);transition:transform 260ms var(--dsse-ease-spring,ease);pointer-events:none}
.dsse-seg[data-index="1"] .dsse-seg-thumb{transform:translateX(100%)}
.dsse-seg button{position:relative;z-index:1;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#8b92a1);padding:2px 9px;border-radius:6px;font:inherit;font-size:max(.78em,11px);line-height:1.45;cursor:pointer;white-space:nowrap;transition:color 160ms var(--dsse-ease-smooth,ease)}
.dsse-seg button:hover{color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-seg button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-1px}
.dsse-seg button[aria-pressed="true"]{color:var(--dsw-alias-label-primary,#0f1115);font-weight:600}
@keyframes dsse-morph-in{from{opacity:0;transform:translateY(5px) scale(0.985)}to{opacity:1;transform:translateY(0) scale(1)}}
@keyframes dsse-expand-reveal{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:translateY(0)}}
.dsse-morph{animation:dsse-morph-in 220ms var(--dsse-ease-out,ease-out) backwards}
.dsse-head-stats{display:flex;align-items:baseline;gap:8px;margin-left:auto;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:max(.85em,11px);white-space:nowrap;min-width:0;overflow:hidden}
.dsse-head-stat{display:inline-flex;align-items:baseline;gap:3px;flex:0 0 auto}
.dsse-head-stat b{color:var(--dsw-alias-label-primary,#0f1115);font-weight:600;font-variant-numeric:tabular-nums}
.dsse-head-ago{color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:max(.78em,10px);white-space:nowrap;flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dsse-clip{position:relative;overflow:hidden}
.dsse-clip[data-clipped="true"][data-expanded="false"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:34px;pointer-events:none;background:linear-gradient(to bottom,transparent,var(--dsw-alias-bg-layer-1,#fff))}
.dsse-clip .dsse-text{max-height:9.3em;overflow:hidden}
.dsse-clip[data-expanded="true"] .dsse-text{max-height:none}
.dsse-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.dsse-summary-title{margin:0 0 6px;font-size:1em;line-height:1.45;font-weight:500}
.dsse-muted{color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-tiny{font-size:.86em;line-height:1.55}
/* Two states, two placements -- they are not the same gesture and they do not get
   the same box.
   Folded, the badge is a hint that there is more to see: it floats on the fade at
   the list's foot, because a folded list has no room to give it a line of its own.
   Open, there is nothing left to hint at and the list is not clipped any more, so
   the badge becomes a plain row under the content -- floating there would park the
   circle on the last file name, and a row that shifts down when you open it reads
   as the list having gained an item.
   The float is what the folded state needs; the row is what the open state needs.
   One rule for both is what kept putting the circle on top of a file name. */
.dsse-expand{box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:26px;height:26px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.12));border-radius:999px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#5b6270);box-shadow:0 1px 3px rgba(15,17,21,.10);user-select:none;pointer-events:none;opacity:0;transition:opacity 160ms ease}
/* The badge is a hint, not furniture: it fades in when the pointer reaches the
   card and leaves when it goes. Two cards learnt one shape for one gesture, so
   both follow it — and the fade also means a folded list no longer carries a
   permanent circle over the last row it is hiding.
   It stays on screen while the card is open. The open state is the one place a
   reader needs the way back out without hunting for it with the pointer, and
   aria-expanded already says the card is in that state for a screen reader. */
.dsse-recap:hover .dsse-expand,
.dsse-recap:focus-visible .dsse-expand,
.dsse-recap[data-expanded="true"] .dsse-expand,
/* The summary and the queue row are one card now, so the pointer reaching any
   part of it has to reveal the summary's badge. Without this the badge only
   answers a pointer that lands on the summary text itself, which reads as a
   card that has nothing to offer. Same for keyboard focus. */
.dsse-expand .dsse-icon{width:15px;height:15px}
/* The summary gets the same two placements as the file card, and for the same
   reason. A cut-off summary is a folded list of lines: it already owns a fade
   over its last visible line, and there is no spare row under the text to park
   a circle in. Giving it a static row made every summary one line taller than
   the text it held, which is exactly the empty band this card was just rid of. */
.dsse-recap[data-expanded="false"] .dsse-expand{position:absolute;left:50%;bottom:6px;transform:translateX(-50%)}
/* Open, the text is no longer clipped, so the badge steps out of the fade and
   becomes a row under what it revealed. */
.dsse-recap[data-expanded="true"] .dsse-expand{position:static;left:auto;bottom:auto;transform:none;margin:6px auto 0}
.dsse-loading{margin:0;padding:8px 4px;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:max(.85em,11px)}
.dsse-list{display:grid;gap:2px}
.dsse-name{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:max(.9em,12px)}
.dsse-pill-wrap{position:relative;padding:2px 0;box-sizing:border-box;max-height:480px;overflow-y:auto;overscroll-behavior:contain;transition:max-height 280ms var(--dsse-ease-out,ease-out)}
.dsse-pill-wrap[data-open="false"]{max-height:66px;overflow:hidden}
.dsse-pill-wrap[data-open="false"][data-has-more="true"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:30px;pointer-events:none;background:linear-gradient(to bottom,color-mix(in srgb,var(--dsw-alias-bg-layer-1,#fff) 0%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-bg-layer-1,#fff) 58%,transparent) 52%,var(--dsw-alias-bg-layer-1,#fff) 96%)}
.dsse-pill-flow{display:flex;flex-wrap:wrap;gap:4px}
.dsse-pill{position:relative;overflow:hidden;display:inline-flex;align-items:center;gap:5px;max-width:100%;min-height:24px;padding:2px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.1));border-radius:999px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115);font-size:max(.85em,11px);box-sizing:border-box;cursor:default;transition:transform 180ms var(--dsse-ease-spring,ease),border-color 160ms var(--dsse-ease-smooth,ease),background-color 160ms var(--dsse-ease-smooth,ease),box-shadow 180ms var(--dsse-ease-smooth,ease)}
.dsse-pill::after{content:"";position:absolute;inset:0;width:50%;background:linear-gradient(105deg,transparent,color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 20%,rgba(255,255,255,.52)),transparent);transform:translateX(-160%) skewX(-18deg);transition:transform 460ms var(--dsse-ease-out,ease-out);pointer-events:none}
.dsse-pill:hover{z-index:1;border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 42%,transparent);transform:translateY(-1.5px) scale(1.03);box-shadow:0 3px 8px color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 14%,transparent)}
.dsse-pill:hover::after{transform:translateX(280%) skewX(-18deg)}
.dsse-pill .dsse-row-icon{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;opacity:.82;transition:transform 180ms var(--dsse-ease-spring,ease),color 160ms var(--dsse-ease-smooth,ease)}
.dsse-pill .dsse-row-icon .dsse-icon{width:12px;height:12px}
.dsse-pill:hover .dsse-row-icon{transform:rotate(-8deg) scale(1.12);color:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-pill[data-own="true"]{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 28%,transparent);background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.12))}
.dsse-pill .dsse-name{font-size:max(.85em,11px);min-width:0}
.dsse-pill .dsse-badge{padding:1px 5px;font-size:10px;border-radius:999px}
.dsse-row{position:relative;overflow:hidden;display:flex;align-items:center;gap:6px;min-width:0;min-height:28px;padding:3px 6px 3px 8px;border-radius:7px;box-sizing:border-box;transition:background-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-row::before{content:"";position:absolute;left:1px;top:4px;bottom:4px;width:2.5px;border-radius:99px;background:var(--dsw-alias-state-business-primary,#2f4bd8);transform:scaleY(0);opacity:0;pointer-events:none;transition:transform 200ms var(--dsse-ease-spring,ease),opacity 140ms var(--dsse-ease-smooth,ease)}
.dsse-row:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-row:hover::before{transform:scaleY(1);opacity:1}
.dsse-ripple{position:absolute;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f4bd8) 18%,transparent);pointer-events:none;transform:translate(-50%,-50%) scale(0);opacity:.65;animation:dsse-ripple-kf 440ms var(--dsse-ease-out,ease-out) forwards}
@keyframes dsse-ripple-kf{to{transform:translate(-50%,-50%) scale(1);opacity:0}}
.dsse-fileicon{width:15px;height:15px;flex:0 0 auto;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;color:var(--dsw-alias-label-tertiary,#8b92a1);transition:transform 200ms var(--dsse-ease-spring,ease)}
.dsse-row:hover .dsse-fileicon{transform:rotate(-6deg) scale(1.12)}
.dsse-fileicon[data-bucket="markup"]{color:#b06a4a}
.dsse-fileicon[data-bucket="sheet"]{color:#2f8a72}
.dsse-fileicon[data-bucket="image"]{color:#a8654f}
.dsse-fileicon[data-bucket="slide"]{color:#b08a3e}
.dsse-fileicon[data-bucket="video"]{color:#8a6aa8}
.dsse-row[data-status="missing"] .dsse-fileicon,.dsse-row[data-status="invalid"] .dsse-fileicon{color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-row-main{flex:1;min-width:0}
.dsse-where{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.dsse-size{flex:0 0 auto;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:max(.85em,11px);white-space:nowrap;transition:opacity 120ms var(--dsse-ease-out,ease-out)}
.dsse-files{display:grid;gap:2px;position:relative;padding:2px 0;box-sizing:border-box;transition:max-height 280ms var(--dsse-ease-out,ease-out)}
.dsse-files[data-open="false"]{max-height:calc(7 * 28px + 6 * 3px + 6px);overflow:hidden}
.dsse-files[data-open="false"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:36px;pointer-events:none;background:linear-gradient(to bottom,color-mix(in srgb,var(--dsw-alias-bg-layer-1,#fff) 0%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-bg-layer-1,#fff) 58%,transparent) 52%,var(--dsw-alias-bg-layer-1,#fff) 96%)}
.dsse-files[data-open="false"][data-has-more="false"]::after{display:none}
.dsse-files[data-open="true"]{max-height:${FILE_LIST_MAX_PX}px;overflow-y:auto;overscroll-behavior:contain}
.dsse-files[data-open="true"] .dsse-group[data-group="earlier"],.dsse-files[data-open="true"] .dsse-group[data-group="gone"]{animation:dsse-expand-reveal 200ms var(--dsse-ease-out,ease-out) both}
.dsse-row-open{display:flex;align-items:center;gap:6px;flex:1;min-width:0;margin:-1px -6px -1px -8px;padding:1px 6px 1px 8px;align-self:stretch;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:transform 120ms var(--dsse-ease-spring,ease)}
.dsse-row-open:active{transform:scale(0.985)}
.dsse-row-open:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}
.dsse-row-body{display:flex;align-items:center;gap:6px;flex:1;min-width:0}
.dsse-row-actions{position:absolute;right:4px;top:50%;transform:translateY(-50%) translateX(4px);display:inline-flex;align-items:center;gap:2px;padding-left:14px;background:linear-gradient(to right,transparent,var(--dsw-alias-bg-layer-2,#f6f7f9) 34%);opacity:0;pointer-events:none;transition:opacity 140ms var(--dsse-ease-out,ease-out),transform 160ms var(--dsse-ease-spring,ease)}
.dsse-row[data-actions="true"]:hover .dsse-row-actions,.dsse-row[data-actions="true"]:focus-within .dsse-row-actions,.dsse-row[data-menu="true"] .dsse-row-actions,.dsse-row[data-copied="true"] .dsse-row-actions{opacity:1;transform:translateY(-50%) translateX(0);pointer-events:auto}
.dsse-row[data-actions="true"]:hover .dsse-size,.dsse-row[data-menu="true"] .dsse-size,.dsse-row[data-copied="true"] .dsse-size{opacity:0}
.dsse-row-copy{position:relative;width:22px;height:22px;display:inline-grid;place-items:center;flex:0 0 auto;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);font-size:10px;line-height:1;cursor:pointer;transition:transform 140ms var(--dsse-ease-spring,ease),color 140ms var(--dsse-ease-out,ease-out),border-color 140ms var(--dsse-ease-out,ease-out),background-color 140ms var(--dsse-ease-out,ease-out)}
.dsse-row[data-actions="true"]:focus-within .dsse-row-copy:not([aria-expanded="true"]){background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-row-copy .dsse-icon{width:13px;height:13px;stroke-width:2}
.dsse-row-copy:hover{color:var(--dsw-alias-state-business-primary,#2f4bd8);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 38%,transparent);background:var(--dsw-alias-bg-layer-1,#fff)}
.dsse-row-copy:active{transform:scale(.9)}
.dsse-row-copy[aria-expanded="true"]{border-color:var(--dsw-alias-border-l2,rgba(15,17,21,.12));background:var(--dsw-alias-bg-overlay,#fff);color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-row-copy:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}
.dsse-row-copy[data-ok="true"]{color:var(--dsw-alias-state-success-primary,#1f7a4d);border-color:var(--dsw-alias-state-success-primary,#1f7a4d);background:var(--dsw-alias-state-success-tertiary,rgba(31,122,77,.1));transform:scale(1.08)}
.dsse-row-copy[data-ok="false"]{color:var(--dsw-alias-state-error-primary,#b4232c);border-color:var(--dsw-alias-state-error-primary,#b4232c)}
@keyframes dsse-menu-in{from{opacity:0;transform:translateY(-4px) scale(0.97)}to{opacity:1;transform:translateY(0) scale(1)}}
.dsse-row-menu{display:grid;gap:1px;margin:2px 0 2px auto;width:fit-content;min-width:116px;max-width:calc(100% - 22px);padding:3px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.1));border-radius:9px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 2px 8px rgba(15,17,21,.08);transform-origin:top right;animation:dsse-menu-in 160ms var(--dsse-ease-out,ease-out) both}
.dsse-row-menuitem{display:flex;align-items:baseline;gap:8px;width:100%;padding:4px 7px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background-color 120ms ease}
.dsse-row-menuitem:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-row-menuitem:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}
.dsse-row-menuitem-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:max(.85em,11px)}
.dsse-spark{position:fixed;width:5px;height:5px;margin:-2.5px 0 0 -2.5px;border-radius:999px;background:var(--dsw-alias-state-success-primary,#1f7a4d);pointer-events:none;z-index:60;animation:dsse-spark-kf 380ms var(--dsse-ease-out,cubic-bezier(0.22,1,0.36,1)) forwards}
.dsse-spark[data-tone="brand"]{background:var(--dsw-alias-brand-primary,#2f4bd8)}
@keyframes dsse-spark-kf{from{opacity:1;transform:translate(0,0) scale(1)}to{opacity:0;transform:translate(var(--dsse-dx,0px),var(--dsse-dy,-14px)) scale(.2)}}
.dsse-group{display:grid;gap:3px}
.dsse-group + .dsse-group{margin-top:6px}
.dsse-group-label{margin:0;padding:2px 6px 0;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:max(.8em,10px);letter-spacing:.02em}
.dsse-row[data-status="missing"] .dsse-name,.dsse-row[data-status="invalid"] .dsse-name{color:var(--dsw-alias-label-tertiary,#8b92a1);text-decoration:line-through}
.dsse-row[data-status="unresolved"] .dsse-name,.dsse-row[data-status="folder"] .dsse-name{color:var(--dsw-alias-label-tertiary,#8b92a1)}

.dsse-row[data-status="missing"],.dsse-row[data-status="invalid"],.dsse-row[data-status="unresolved"],.dsse-row[data-status="folder"]{cursor:default}
.dsse-row[data-status="missing"]:hover,.dsse-row[data-status="invalid"]:hover,.dsse-row[data-status="unresolved"]:hover,.dsse-row[data-status="folder"]:hover{background:transparent}
.dsse-row[data-status="missing"]:hover::before,.dsse-row[data-status="invalid"]:hover::before,.dsse-row[data-status="unresolved"]:hover::before,.dsse-row[data-status="folder"]:hover::before{opacity:0;transform:scaleY(0)}
.dsse-row[data-status="missing"]:hover .dsse-fileicon,.dsse-row[data-status="invalid"]:hover .dsse-fileicon,.dsse-row[data-status="unresolved"]:hover .dsse-fileicon,.dsse-row[data-status="folder"]:hover .dsse-fileicon{transform:none}
.dsse-size-gone{font-style:italic}
.dsse-badge{display:inline-block;flex:0 0 auto;padding:2px 6px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,#f2f4f8);color:var(--dsw-alias-label-secondary,#5b6270);font-size:max(.85em,11px)}
.dsse-badge-own{background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.14));color:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-btn{min-height:36px;display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:7px 11px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.12));border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#0f1115);font:inherit;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color 160ms var(--dsse-ease-out,ease-out),opacity 160ms var(--dsse-ease-out,ease-out),transform 120ms var(--dsse-ease-spring,ease)}
.dsse-btn:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-btn:active{transform:scale(.97)}
.dsse-btn-primary{border-color:var(--dsw-alias-brand-primary,#2f4bd8);background:var(--dsw-alias-brand-primary,#2f4bd8);color:var(--dsw-alias-label-primary-foreground,#fff)}
.dsse-btn-primary:hover{background:var(--dsw-alias-brand-primary,#2f4bd8);opacity:.9}
.dsse-btn:disabled{opacity:.5;cursor:default;transform:none}
.dsse-note{margin:7px 0 0;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:max(.85em,11px);text-align:center}
.dsse-empty{margin:0;padding:12px 4px;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:.9em;text-align:center}
.dsse-err{flex:0 0 auto;margin:0;padding:9px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.12));border-radius:9px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115);overflow-wrap:anywhere;font-size:.9em}
.dsse-layer{position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:20px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#0f1115) 22%,transparent);opacity:1;transition:opacity 180ms var(--dsse-ease-out,ease-out);animation:dsse-fade-in 180ms var(--dsse-ease-out,ease-out) both}
.dsse-layer[data-closing="true"]{opacity:0;pointer-events:none}
@keyframes dsse-fade-in{from{opacity:0}to{opacity:1}}
.dsse-dialog{width:min(860px,100%);max-height:min(720px,calc(100vh - 40px));display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.14));border-radius:15px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#0f1115);box-shadow:0 24px 70px rgba(15,17,21,.2);font-family:var(--dsse-font-family,inherit);font-size:var(--dsse-font-size,inherit);line-height:var(--dsse-line-height,inherit);opacity:1;transform:translateY(0) scale(1);transition:opacity 180ms var(--dsse-ease-out,ease-out),transform 220ms var(--dsse-ease-spring,ease);animation:dsse-dialog-in 260ms var(--dsse-ease-spring,ease) both}
.dsse-layer[data-closing="true"] .dsse-dialog{opacity:0;transform:translateY(10px) scale(.97)}
@keyframes dsse-dialog-in{from{opacity:0;transform:translateY(12px) scale(.96)}to{opacity:1;transform:translateY(0) scale(1)}}
.dsse-settings-dialog{width:min(440px,100%)}
.dsse-dialog-head{display:flex;align-items:flex-start;gap:12px;padding:15px 16px 13px 20px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.08))}
.dsse-dialog-heading{flex:1;min-width:0}
.dsse-dialog-title{margin:0;font-size:1.08em;font-weight:600}
.dsse-dialog-subtitle{margin:3px 0 0;color:var(--dsw-alias-label-secondary,#5b6270);font-size:max(.85em,11px)}
.dsse-review-grid{display:grid;grid-template-columns:280px minmax(0,1fr);flex:1;height:min(620px,calc(100vh - 140px));min-height:0;overflow:hidden}
.dsse-candidates{min-width:0;padding:12px;overflow-y:auto;border-right:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.08));background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-search{width:100%;min-height:38px;margin-bottom:10px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.12));border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#0f1115);font:inherit}
.dsse-candidate-list{display:grid;gap:5px}
.dsse-candidate{width:100%;min-height:64px;padding:9px 10px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--dsw-alias-label-primary,#0f1115);font:inherit;text-align:left;cursor:pointer;transition:background-color 140ms var(--dsse-ease-out,ease-out),border-color 140ms var(--dsse-ease-out,ease-out),transform 140ms var(--dsse-ease-out,ease-out)}
.dsse-candidate:hover{background:var(--dsw-alias-bg-layer-1,#fff)}
.dsse-candidate[aria-pressed="true"]{border-color:var(--dsw-alias-state-business-primary,rgba(77,107,254,.4));background:var(--dsw-alias-bg-layer-1,#fff)}
.dsse-candidate-name{display:block;overflow-wrap:anywhere;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:max(.9em,12px);font-weight:500}
.dsse-candidate-desc{display:-webkit-box;overflow:hidden;margin-top:3px;color:var(--dsw-alias-label-secondary,#5b6270);font-size:max(.85em,11px);-webkit-line-clamp:2;-webkit-box-orient:vertical}
.dsse-candidate-status{display:inline-block;margin-top:5px;padding:1px 6px;border-radius:5px;background:var(--dsw-alias-bg-layer-2,#eceef2);color:var(--dsw-alias-label-secondary,#5b6270);font-size:max(.85em,11px)}
.dsse-detail{min-width:0;min-height:0;display:flex;flex-direction:column}
.dsse-detail-body{flex:1;min-height:0;overflow-y:auto;padding:18px 20px 14px}
.dsse-detail-title{margin:0 0 7px;overflow-wrap:anywhere;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:1em;font-weight:600}
.dsse-detail-desc{margin:0 0 14px;color:var(--dsw-alias-label-secondary,#5b6270);font-size:.9em}
.dsse-detail-badges{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
.dsse-field{margin-top:13px}
.dsse-field-label{margin:0 0 5px;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:max(.85em,11px);font-weight:500}
.dsse-field-copy{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:.9em}
.dsse-quote{margin:6px 0 0;padding:7px 9px;border-left:2px solid var(--dsw-alias-state-business-primary,rgba(77,107,254,.4));border-radius:0 7px 7px 0;background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-secondary,#5b6270);overflow-wrap:anywhere;font-size:max(.85em,11px)}
.dsse-detail-foot{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:11px 16px 11px 20px;border-top:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.08));background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-detail-note{flex:1;min-width:150px;color:var(--dsw-alias-label-secondary,#5b6270);font-size:max(.85em,11px)}
.dsse-settings-body{display:grid;gap:2px;padding:10px 20px 16px;overflow-y:auto}
.dsse-setting{display:flex;align-items:center;gap:14px;min-height:54px;padding:9px 0;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.07));animation:dsse-card-enter 240ms var(--dsse-ease-out,ease-out) both}
.dsse-setting:nth-child(1){animation-delay:20ms}
.dsse-setting:nth-child(2){animation-delay:45ms}
.dsse-setting:nth-child(3){animation-delay:70ms}
.dsse-setting:nth-child(4){animation-delay:95ms}
.dsse-setting:nth-child(5){animation-delay:120ms}
.dsse-setting-copy{flex:1;min-width:0}
.dsse-setting-label{display:block;font-weight:500}
.dsse-setting-desc{display:block;margin-top:2px;color:var(--dsw-alias-label-secondary,#5b6270);font-size:max(.85em,11px)}
.dsse-switch{position:relative;display:inline-flex;align-items:center;width:36px;height:20px;flex:0 0 auto;cursor:pointer}
.dsse-check{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer;z-index:2}
.dsse-switch-track{position:relative;width:36px;height:20px;border-radius:999px;background:var(--dsw-alias-border-l3,rgba(15,17,21,.18));transition:background-color 180ms var(--dsse-ease-out,ease-out)}
.dsse-switch-thumb{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:999px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 1px 2px rgba(15,17,21,.22);transition:transform 220ms var(--dsse-ease-spring,ease);pointer-events:none}
.dsse-check:checked + .dsse-switch-track{background:var(--dsw-alias-brand-primary,#2f4bd8)}
.dsse-check:checked + .dsse-switch-track + .dsse-switch-thumb{transform:translateX(16px)}
.dsse-check:focus-visible + .dsse-switch-track{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:2px}
.dsse-select{max-width:180px;min-height:36px;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.12));border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#0f1115);font:inherit}

/* ── Settings dialog: two columns, one screen, no decorative chrome ───────── */
.dsse-settings-dialog{width:min(560px,100%);height:min(440px,calc(100% - 16px));max-height:none}
.dsse-settings-shell{flex:1;min-height:0;display:flex;flex-direction:column}
.dsse-settings-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px 11px 18px}
.dsse-head-right{display:flex;align-items:center;justify-content:flex-end;gap:10px;min-width:0}
.dsse-status{font-size:max(.82em,11px);color:var(--dsw-alias-state-success-primary,#1f7a4d);opacity:0;transform:translateY(2px);transition:opacity 150ms var(--dsse-ease-out,ease),transform 170ms var(--dsse-ease-out,ease);pointer-events:none;white-space:nowrap}
.dsse-status[data-tone="error"]{color:var(--dsw-alias-state-error-primary,#b4232c)}
.dsse-status[data-tone="amber"]{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dsse-status[data-tone="muted"]{color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-status[data-show="true"]{opacity:1;transform:translateY(0)}
.dsse-settings-grid{flex:1;min-height:0;display:grid;grid-template-columns:144px minmax(0,1fr);overflow:hidden}
.dsse-nav{border-right:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));background:var(--dsw-alias-bg-layer-2,#f6f7f9);padding:10px 8px}
.dsse-nav-list{position:relative;display:flex;flex-direction:column;gap:2px}
.dsse-nav-pill{position:absolute;left:0;right:0;top:0;height:32px;border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));box-shadow:0 1px 3px rgba(15,17,21,.05);transition:transform 200ms var(--dsse-ease-spring,ease);pointer-events:none;z-index:0}
.dsse-nav-pill[data-index="1"]{transform:translateY(34px)}
.dsse-nav-pill[data-index="2"]{transform:translateY(68px)}
.dsse-nav-pill::before{content:"";position:absolute;left:0;top:7px;bottom:7px;width:2.5px;border-radius:0 2px 2px 0;background:var(--dsw-alias-brand-primary,#2f4bd8)}
.dsse-nav-btn{position:relative;z-index:1;height:32px;padding:0 10px 0 11px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:max(.9em,12.5px);font-weight:500;display:flex;align-items:center;gap:8px;cursor:pointer;text-align:left;transition:color 140ms var(--dsse-ease-smooth,ease)}
.dsse-nav-btn:hover{color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-nav-btn[aria-selected="true"]{color:var(--dsw-alias-label-primary,#0f1115);font-weight:600}
.dsse-nav-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-1px}
.dsse-pane{min-width:0;min-height:0;overflow-y:auto;padding:16px 20px;scrollbar-width:thin}
.dsse-pane::-webkit-scrollbar{width:4px}
.dsse-pane::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l3,rgba(15,17,21,.18));border-radius:2px}
@keyframes dsse-tab-in{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:translateY(0)}}
.dsse-tabpanel{display:flex;flex-direction:column;animation:dsse-tab-in 170ms var(--dsse-ease-out,ease-out) backwards}
.dsse-tabpanel[hidden]{display:none}
.dsse-sec-title{margin:0 0 8px;font-size:max(.8em,11px);font-weight:600;letter-spacing:.03em;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-card-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:16px}
/* 顶部主卡现在是三选一，两列网格会把第三张甩到下一行、留一个空格子。 */
.dsse-card-grid.dsse-card-grid-3{grid-template-columns:repeat(3,minmax(0,1fr))}
.dsse-vcard{position:relative;text-align:left;padding:9px 10px 10px;border:1.5px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:10px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115);font:inherit;cursor:pointer;transition:border-color 150ms var(--dsse-ease-smooth,ease),background-color 150ms var(--dsse-ease-smooth,ease),transform 130ms var(--dsse-ease-out,ease)}
.dsse-vcard:hover{border-color:var(--dsw-alias-border-l3,rgba(15,17,21,.18));background:var(--dsw-alias-bg-layer-1,#fff)}
.dsse-vcard:active{transform:scale(.985)}
.dsse-vcard[aria-pressed="true"]{border-color:var(--dsw-alias-brand-primary,#2f4bd8);background:var(--dsw-alias-bg-layer-1,#fff)}
.dsse-vcard:disabled{opacity:.55;cursor:default}
.dsse-wire{height:40px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));background:var(--dsw-alias-bg-base,#fff);padding:6px 8px;margin-bottom:7px;display:flex;flex-direction:column;justify-content:center;gap:4px}
.dsse-wire-bar{height:4px;border-radius:99px;background:var(--dsw-alias-border-l2,rgba(15,17,21,.11));transition:background-color 180ms var(--dsse-ease-out,ease)}
.dsse-vcard[aria-pressed="true"] .dsse-wire-lead{background:var(--dsw-alias-brand-primary,#2f4bd8)}
.dsse-wire-tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:4px}
.dsse-wire-tile{height:18px;border-radius:4px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07))}
.dsse-vcard[aria-pressed="true"] .dsse-wire-tile:nth-child(1),.dsse-vcard[aria-pressed="true"] .dsse-wire-tile:nth-child(2){background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f4bd8) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f4bd8) 36%,transparent)}
.dsse-vcard-name{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:max(.9em,12.5px);font-weight:500}
.dsse-vcard-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary,#2f4bd8);opacity:0;transform:scale(.4);transition:opacity 150ms var(--dsse-ease-out,ease),transform 190ms var(--dsse-ease-spring,ease)}
.dsse-vcard[aria-pressed="true"] .dsse-vcard-dot{opacity:1;transform:scale(1)}
.dsse-srow{display:flex;align-items:center;justify-content:space-between;gap:14px;min-height:44px;padding:8px 0}
.dsse-srow + .dsse-srow{border-top:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07))}
.dsse-srow[data-disabled="true"]{opacity:.48}
@keyframes dsse-row-shake{0%,100%{transform:translateX(0)}25%{transform:translateX(-3px)}60%{transform:translateX(3px)}85%{transform:translateX(-1.5px)}}
.dsse-srow[data-shake="true"]{animation:dsse-row-shake 240ms var(--dsse-ease-out,ease)}
.dsse-row-text{min-width:0;flex:1}
.dsse-label{display:block;font-size:max(.95em,13px);font-weight:500;color:var(--dsw-alias-label-primary,#0f1115);line-height:1.35}
.dsse-sub{display:block;margin-top:2px;font-size:max(.82em,11px);color:var(--dsw-alias-label-tertiary,#8b92a1);line-height:1.35}
.dsse-switch[data-disabled="true"]{cursor:not-allowed;opacity:.55}
.dsse-switch:not([data-disabled="true"]):active .dsse-switch-thumb{width:19px}
.dsse-switch:not([data-disabled="true"]):active .dsse-check:checked + .dsse-switch-track + .dsse-switch-thumb{transform:translateX(13px)}
.dsse-seg-2{grid-template-columns:repeat(2,minmax(0,1fr));min-width:112px}
.dsse-seg-3{grid-template-columns:repeat(3,minmax(0,1fr));min-width:162px}
.dsse-seg-3 .dsse-seg-thumb{width:calc(33.333% - 1.5px)}
/* 顶栏专用的紧凑三段分段器（总结 | 快捷 | Git）。不复用 .dsse-seg-3：那一条
   的 min-width 是 162px，为 560px 宽的设置弹窗写的；而 220px 最窄监视列扣掉
   面板内边距 10×2、卡片内边距 10×2 与边线 2px 之后，顶卡内部净宽只有 178px。
   这里 min-width:0、padding 2px 7px，三段合计约 104px，右侧的刷新/展开按钮
   仍有充足余量，单行排满且永不折行。滑块用 transform 百分比位移，三档只差
   一个 data-index，不需要第二条动画规则。 */
.dsse-top-seg{position:relative;display:inline-grid;grid-template-columns:repeat(3,minmax(0,1fr));min-width:0;flex:0 1 auto;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-top-seg .dsse-seg-thumb{position:absolute;top:2px;bottom:2px;left:2px;width:calc((100% - 4px) / 3);border-radius:6px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 1px 3px rgba(15,17,21,.10);pointer-events:none;transform:translateX(0);transition:transform 240ms var(--dsse-ease-spring,ease)}
.dsse-top-seg[data-index="1"] .dsse-seg-thumb{transform:translateX(100%)}
.dsse-top-seg[data-index="2"] .dsse-seg-thumb{transform:translateX(200%)}
.dsse-top-seg button{position:relative;z-index:1;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#8b92a1);padding:2px 7px;border-radius:6px;font:inherit;font-size:max(.78em,11px);line-height:1.4;cursor:pointer;white-space:nowrap;text-align:center;transition:color 140ms var(--dsse-ease-smooth,ease)}
.dsse-top-seg button:hover{color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-top-seg button[aria-pressed="true"]{color:var(--dsw-alias-label-primary,#0f1115);font-weight:600}
.dsse-top-seg button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-1px}
.dsse-seg[data-index="2"] .dsse-seg-thumb{transform:translateX(200%)}
.dsse-seg .dsse-seg-btn{position:relative;z-index:1;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);padding:4px 8px;font:inherit;font-size:max(.82em,11.5px);font-weight:500;cursor:pointer;white-space:nowrap;transition:color 140ms var(--dsse-ease-smooth,ease)}
.dsse-seg .dsse-seg-btn[aria-pressed="true"]{color:var(--dsw-alias-label-primary,#0f1115);font-weight:600}
.dsse-seg .dsse-seg-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-1px}
.dsse-seg[data-disabled="true"]{opacity:.5}
.dsse-seg .dsse-seg-btn:disabled{cursor:default}
.dsse-fold{display:grid;grid-template-rows:1fr;opacity:1;transition:grid-template-rows 200ms var(--dsse-ease-out,ease),opacity 150ms var(--dsse-ease-out,ease)}
.dsse-fold[data-open="false"]{grid-template-rows:0fr;opacity:0}
.dsse-fold-inner{overflow:hidden}
.dsse-sublist{margin:2px 0 6px 6px;padding-left:12px;border-left:1.5px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11))}
.dsse-sublist .dsse-srow{min-height:38px;padding:6px 0;border-top:0}
.dsse-inline-action{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:5px 10px;margin-bottom:6px;border-radius:7px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);font-size:max(.82em,11px);color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-text-link{border:0;background:transparent;color:var(--dsw-alias-state-business-primary,#2f4bd8);font:inherit;font-size:max(.82em,11px);font-weight:500;cursor:pointer;padding:2px 4px;border-radius:5px}
.dsse-text-link:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f4bd8) 9%,transparent)}
.dsse-hint{margin:14px 0 0;font-size:max(.82em,11px);color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-combo{position:relative;width:184px;flex:0 0 auto}
.dsse-combo-btn{width:100%;height:32px;padding:0 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#0f1115);font:inherit;font-size:max(.85em,12px);display:flex;align-items:center;justify-content:space-between;gap:6px;cursor:pointer;transition:border-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-combo-btn:hover{border-color:var(--dsw-alias-border-l3,rgba(15,17,21,.18))}
.dsse-combo[data-open="true"] .dsse-combo-btn{border-color:var(--dsw-alias-brand-primary,#2f4bd8)}
.dsse-combo-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* The popover is mounted, not toggled: it is null while closed, so it has no
   starting frame for a transition and the spring would never play. An animation
   runs on mount, which is the frame that actually exists. */
@keyframes dsse-combo-in{from{opacity:0;transform:translateY(4px) scale(.95)}to{opacity:1;transform:translateY(0) scale(1)}}
.dsse-combo-pop{position:absolute;right:0;bottom:calc(100% + 5px);width:244px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 12px 32px rgba(15,17,21,.13),0 1px 4px rgba(15,17,21,.06);z-index:40;overflow:hidden;transform-origin:bottom right;animation:dsse-combo-in 170ms var(--dsse-ease-spring,ease) both}
.dsse-combo-search{width:100%;padding:7px 10px;border:0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115);font:inherit;font-size:max(.85em,12px);outline:none}
.dsse-combo-list{max-height:176px;overflow-y:auto;padding:4px}
.dsse-combo-group{padding:5px 8px 2px;font-size:max(.75em,10.5px);font-weight:600;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-combo-opt{width:100%;padding:5px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary,#0f1115);font:inherit;font-size:max(.85em,12px);text-align:left;display:flex;align-items:center;justify-content:space-between;cursor:pointer}
.dsse-combo-opt:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-combo-opt[aria-selected="true"]{color:var(--dsw-alias-state-business-primary,#2f4bd8);font-weight:600;background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f4bd8) 9%,transparent)}
.dsse-combo-empty{padding:12px;text-align:center;font-size:max(.82em,11.5px);color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-settings-foot{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;border-top:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-settings-note{font-size:max(.8em,11px);color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-foot-btns{display:flex;align-items:center;gap:6px}
.dsse-settings-foot .dsse-btn,.dsse-foot .dsse-btn{min-height:30px;padding:0 12px;border-radius:7px;font-size:max(.85em,12px)}
.dsse-btn-ghost{border-color:var(--dsw-alias-border-l2,rgba(15,17,21,.11));background:transparent;color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-btn-ghost[data-confirm="true"]{border-color:var(--dsw-alias-state-error-primary,#b4232c);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#b4232c) 9%,transparent);color:var(--dsw-alias-state-error-primary,#b4232c);font-weight:600}
@media (max-width:560px){
  .dsse-settings-dialog{width:min(400px,100%);height:min(480px,calc(100% - 16px))}
  .dsse-settings-grid{grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr)}
  .dsse-nav{border-right:0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));padding:7px 12px}
  .dsse-nav-list{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
  .dsse-nav-pill{display:none}
  .dsse-nav-btn{justify-content:center;padding:0 6px;height:30px}
  .dsse-nav-btn[aria-selected="true"]{background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11))}
}

/* ── Candidate triage: queue on the left, one document on the right ───────── */
.dsse-review-dialog{width:min(820px,100%);height:min(560px,calc(100% - 12px));max-height:none}
.dsse-review-head{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:12px;padding:11px 14px 11px 18px}
.dsse-head-left{display:flex;align-items:center;gap:8px;min-width:0}
.dsse-count-pill{font-size:max(.8em,11px);font-weight:600;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-secondary,#5b6270);font-variant-numeric:tabular-nums;white-space:nowrap}
.dsse-review-head .dsse-head-right{justify-content:flex-end}
.dsse-review-grid{display:grid;grid-template-columns:256px minmax(0,1fr);flex:1;height:auto;min-height:0;overflow:hidden}
.dsse-candidates{display:flex;flex-direction:column;gap:8px;padding:10px;overflow-y:auto;border-right:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-search-box{position:relative;display:flex;align-items:center;flex:0 0 auto}
.dsse-search{width:100%;height:32px;min-height:32px;margin-bottom:0;padding:0 28px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#0f1115);font:inherit;font-size:max(.85em,12px);outline:none;transition:border-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-search:focus{border-color:var(--dsw-alias-brand-primary,#2f4bd8)}
.dsse-search-kbd{position:absolute;right:8px;padding:0 5px;border-radius:4px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));font-size:max(.72em,10px);color:var(--dsw-alias-label-tertiary,#8b92a1);pointer-events:none}
.dsse-candidate-list{display:flex;flex-direction:column;gap:2px;flex:1;min-height:0;overflow-y:auto;scrollbar-width:thin}
.dsse-cand-wrap{display:grid;grid-template-rows:1fr;opacity:1;transform:translateX(0);transition:grid-template-rows 190ms var(--dsse-ease-out,ease),opacity 150ms var(--dsse-ease-out,ease),transform 170ms var(--dsse-ease-out,ease)}
.dsse-cand-wrap[data-leaving="true"]{grid-template-rows:0fr;opacity:0;transform:translateX(-10px);pointer-events:none}
.dsse-cand-inner{overflow:hidden}
.dsse-candidate{position:relative;display:flex;flex-direction:column;gap:3px;width:100%;min-height:0;padding:8px 9px 8px 11px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary,#0f1115);font:inherit;text-align:left;cursor:pointer;transition:background-color 130ms var(--dsse-ease-smooth,ease),border-color 130ms var(--dsse-ease-smooth,ease),opacity 130ms var(--dsse-ease-out,ease)}
.dsse-candidate::before{content:"";position:absolute;left:0;top:8px;bottom:8px;width:2.5px;border-radius:0 2px 2px 0;background:var(--dsw-alias-brand-primary,#2f4bd8);opacity:0;transform:scaleY(.4);transition:opacity 150ms var(--dsse-ease-out,ease),transform 180ms var(--dsse-ease-spring,ease)}
.dsse-candidate:hover{background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#fff) 60%,transparent)}
.dsse-candidate[aria-pressed="true"]{background:var(--dsw-alias-bg-layer-1,#fff);border-color:var(--dsw-alias-border-l2,rgba(15,17,21,.11))}
.dsse-candidate[aria-pressed="true"]::before{opacity:1;transform:scaleY(1)}
.dsse-candidate[data-stale="true"]{opacity:.56}
.dsse-candidate[data-stale="true"][aria-pressed="true"]{opacity:.86}
.dsse-cand-top{display:flex;align-items:center;gap:7px;min-width:0}
.dsse-dot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-brand-primary,#2f4bd8)}
.dsse-dot[data-kind="update"]{background:transparent;border:1.5px solid var(--dsw-alias-brand-primary,#2f4bd8);width:7px;height:7px}
.dsse-dot[data-kind="staged"]{background:var(--dsw-alias-state-warn-primary,#b45309);box-shadow:0 0 0 2px var(--dsw-alias-state-warn-tertiary,rgba(180,83,9,.12))}
.dsse-dot[data-kind="stale"]{background:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-candidate-name{flex:1;min-width:0;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:max(.88em,12px);font-weight:500}
.dsse-cand-age{flex:0 0 auto;font-size:max(.76em,10.5px);color:var(--dsw-alias-label-tertiary,#8b92a1);font-variant-numeric:tabular-nums}
.dsse-candidate-desc{display:block;padding-left:13px;margin-top:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,#5b6270);font-size:max(.84em,11.5px)}
.dsse-candidate-status{display:none}
.dsse-detail{background:var(--dsw-alias-bg-layer-1,#fff)}
.dsse-doc-head{flex:0 0 auto;padding:16px 22px 0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07))}
.dsse-doc-meta{display:flex;align-items:center;gap:8px;font-size:max(.82em,11.5px);color:var(--dsw-alias-label-tertiary,#8b92a1);margin-bottom:5px;min-width:0;flex-wrap:wrap}
.dsse-doc-state[data-tone="danger"]{color:var(--dsw-alias-state-error-primary,#b4232c)}
.dsse-doc-state[data-tone="amber"]{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dsse-detail-title{margin:0 0 4px;overflow-wrap:anywhere;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:max(1.05em,14.5px);font-weight:600;letter-spacing:-.01em}
.dsse-detail-desc{margin:0 0 12px;color:var(--dsw-alias-label-secondary,#5b6270);font-size:max(.92em,12.5px);line-height:1.45}
.dsse-subtabs{display:flex;gap:18px}
.dsse-subtab{position:relative;border:0;background:transparent;padding:6px 2px 9px;font:inherit;font-size:max(.9em,12.5px);font-weight:500;color:var(--dsw-alias-label-secondary,#5b6270);cursor:pointer;display:inline-flex;align-items:center;gap:5px;transition:color 140ms var(--dsse-ease-smooth,ease)}
.dsse-subtab:hover{color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-subtab[aria-selected="true"]{color:var(--dsw-alias-label-primary,#0f1115);font-weight:600}
.dsse-subtab[aria-selected="true"]::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;border-radius:2px;background:var(--dsw-alias-brand-primary,#2f4bd8)}
.dsse-subtab-count{font-size:max(.72em,10.5px);padding:0 5px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-secondary,#5b6270);font-variant-numeric:tabular-nums}
.dsse-doc-body{flex:1;min-height:0;overflow-y:auto;padding:16px 22px 20px;scrollbar-width:thin}
.dsse-doc-body::-webkit-scrollbar{width:5px}
.dsse-doc-body::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l3,rgba(15,17,21,.18));border-radius:3px}
@keyframes dsse-doc-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:translateY(0)}}
.dsse-doc-anim{animation:dsse-doc-in 160ms var(--dsse-ease-out,ease-out) backwards}
.dsse-when{margin:0 0 14px;padding:7px 11px;border-left:2px solid var(--dsw-alias-brand-primary,#2f4bd8);background:var(--dsw-alias-bg-layer-2,#f6f7f9);border-radius:0 7px 7px 0;font-size:max(.88em,12px);color:var(--dsw-alias-label-secondary,#5b6270);line-height:1.5}
.dsse-when-k{font-size:max(.74em,10.5px);font-weight:600;color:var(--dsw-alias-label-tertiary,#8b92a1);display:block;margin-bottom:2px}
.dsse-md h4{margin:14px 0 6px;font-size:max(.92em,12.5px);font-weight:600;color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-md h4:first-child{margin-top:0}
.dsse-md p{margin:0 0 8px;font-size:max(.9em,12.5px);line-height:1.6;color:var(--dsw-alias-label-primary,#0f1115);overflow-wrap:anywhere}
.dsse-md ol,.dsse-md ul{margin:0 0 10px;padding-left:18px;font-size:max(.9em,12.5px);line-height:1.6;color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-md li{margin:3px 0}
.dsse-md code{font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:max(.85em,11.5px);padding:1px 5px;border-radius:4px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07))}
.dsse-pre-wrap{position:relative;margin:8px 0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));background:var(--dsw-alias-bg-layer-2,#f6f7f9);overflow:hidden}
.dsse-pre{margin:0;padding:10px 48px 10px 12px;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:max(.85em,11.5px);line-height:1.55;overflow-x:auto;color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-copy-btn{position:absolute;top:6px;right:6px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#5b6270);border-radius:5px;padding:2px 7px;font:inherit;font-size:max(.75em,10.5px);cursor:pointer;transition:color 120ms var(--dsse-ease-smooth,ease),border-color 120ms var(--dsse-ease-smooth,ease)}
.dsse-copy-btn:hover{color:var(--dsw-alias-label-primary,#0f1115);border-color:var(--dsw-alias-border-l3,rgba(15,17,21,.18))}
.dsse-copy-btn[data-copied="true"]{color:var(--dsw-alias-state-success-primary,#1f7a4d);border-color:var(--dsw-alias-state-success-primary,#1f7a4d)}
.dsse-ev-list{display:flex;flex-direction:column;gap:10px}
.dsse-ev{padding:9px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);border-left:2.5px solid var(--dsw-alias-border-l3,rgba(15,17,21,.18))}
.dsse-ev[data-cls="user"]{border-left-color:var(--dsw-alias-brand-primary,#2f4bd8)}
.dsse-ev[data-cls="tool"]{border-left-color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-ev[data-cls="self"]{border-left-color:var(--dsw-alias-border-l2,rgba(15,17,21,.11));opacity:.85}
.dsse-ev-src{font-size:max(.8em,11px);font-weight:600;color:var(--dsw-alias-label-tertiary,#8b92a1);margin-bottom:4px}
.dsse-ev[data-cls="user"] .dsse-ev-src{color:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-ev-quote{margin:0;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:max(.85em,11.5px);line-height:1.55;color:var(--dsw-alias-label-primary,#0f1115);white-space:pre-wrap;overflow-wrap:anywhere}
.dsse-detail-foot{justify-content:space-between;padding:10px 18px}
.dsse-foot-hint{font-size:max(.8em,11px);color:var(--dsw-alias-label-tertiary,#8b92a1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dsse-foot-hint[data-tone="danger"]{color:var(--dsw-alias-state-error-primary,#b4232c)}
.dsse-foot-hint[data-tone="amber"]{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dsse-foot-actions{display:flex;align-items:center;gap:8px;flex:0 0 auto}
@keyframes dsse-shake{0%,100%{transform:translateX(0)}25%{transform:translateX(-3px)}60%{transform:translateX(3px)}85%{transform:translateX(-1.5px)}}
.dsse-foot-actions[data-shake="true"]{animation:dsse-shake 240ms var(--dsse-ease-out,ease)}
.dsse-zero{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:32px;text-align:center;color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-zero-icon{width:36px;height:36px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f4bd8) 9%,transparent);color:var(--dsw-alias-brand-primary,#2f4bd8);display:grid;place-items:center;margin-bottom:2px}
.dsse-zero-title{font-size:max(.95em,13.5px);font-weight:600;color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-zero-sub{font-size:max(.84em,12px);color:var(--dsw-alias-label-tertiary,#8b92a1)}
/* The panel's own reduced-motion preference uses the same rules as the system
   query. The attribute lives on <html>, outside the three roots, so it is
   written as its own selector rather than folded into the media block. */
html[data-dsse-reduced-motion="true"] .dsse-sec,html[data-dsse-reduced-motion="true"] .dsse-sec *,html[data-dsse-reduced-motion="true"] .dsse-sec *::before,html[data-dsse-reduced-motion="true"] .dsse-sec *::after,html[data-dsse-reduced-motion="true"] .dsse-cap,html[data-dsse-reduced-motion="true"] .dsse-layer,html[data-dsse-reduced-motion="true"] .dsse-layer *,html[data-dsse-reduced-motion="true"] .dsse-layer *::before,html[data-dsse-reduced-motion="true"] .dsse-layer *::after,html[data-dsse-reduced-motion="true"] .dsse-suggest,html[data-dsse-reduced-motion="true"] .dsse-suggest *,html[data-dsse-reduced-motion="true"] .dsse-suggest *::before,html[data-dsse-reduced-motion="true"] .dsse-suggest *::after,html[data-dsse-reduced-motion="true"] .dsse-ghost,html[data-dsse-reduced-motion="true"] .dsse-ghost *,html[data-dsse-reduced-motion="true"] .dsse-spark{animation-duration:0.001ms !important;animation-iteration-count:1 !important;transition-duration:0.001ms !important}
/* The previous turn, in the header. One quiet line saying how fresh the telling
   is, then the telling. The rules are the card's rules, moved: same fade, same
   cap, so a summary behaves the same way in either place. */
.dsse-recap{position:relative;margin-top:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.06))}
.dsse-recap[data-clickable="true"]{cursor:pointer}
/* No strip reserved under the text. The badge floats over the last line the
   fade is already covering, so a folded summary is exactly five lines tall —
   it used to reserve 24px for a circle that only appears on hover, and the
   empty band under the text is what made four lines look like a mistake. */
.dsse-recap[data-clickable="true"] .dsse-clip::after{height:34px}
.dsse-recap-when{display:flex;align-items:center;gap:6px;margin:0 0 5px;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:max(.78em,10px);line-height:1.4}
.dsse-recap-dot{flex:0 0 auto;width:5px;height:5px;border-radius:999px;background:var(--dsw-alias-brand-primary,#2f4bd8);opacity:.55}
/* Five lines, not four. dsse-tiny is 0.86em with line-height 1.55, so one line
   is 1.333em and five is 6.67em; the cap is stated in the same unit as the text
   so the two cannot drift apart. */
.dsse-recap .dsse-text{max-height:calc(5 * 1.55 * 1em)}
.dsse-recap[data-expanded="true"] .dsse-text{max-height:none}
.dsse-recap .dsse-clip[data-clipped="true"][data-expanded="false"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:30px;pointer-events:none;background:linear-gradient(to bottom,transparent,var(--dsw-alias-bg-layer-1,#fff))}
/* ---- next-step suggestions ------------------------------------------------
   Two surfaces over one answer: a short list above the composer (the turn just
   finished, so here is what could come next) and a ghost line inside the empty
   composer (the same first item, ready to be seeded by Tab).

   Neither is a card. A card in the dock would put a panel between the reader and
   the box they are about to type in, and the dock's own furniture — the queue —
   is already a full-width bordered row. So the list borrows the row shape the
   cards use for their list bodies: transparent, radius 7, the sheet colour on
   hover. Nothing new is introduced to look at; the offer reads as text that
   happens to be clickable, which is what it is. */

/* Hidden means gone, not "zero height": an empty grid still occupies the dock's
   gap, and a gap that appears and disappears under the composer reads as the
   host's layout moving. */
.dsse-suggest{display:grid;gap:1px;margin:10px 0 2px;padding:8px 0 0;border-top:1px dashed var(--dsw-alias-border-l2,rgba(15,17,21,.1));box-sizing:border-box}
.dsse-suggest[data-shown="false"]{display:none}
/* A drawn arrow, not the "↵" character. The glyph is laid out by whichever font
   the host resolves, and at a fixed width it is clipped at the top -- it showed
   as a small hook with the shaft cut off. A path has no font to depend on, and
   it can point right: the offers sit at the end of the answer and the reader's
   eye arrives from the left, so a left-pointing return mark read backwards. */
.dsse-suggest-enter{flex:0 0 auto;width:14px;height:14px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary,#8b92a1);transition:transform 200ms var(--dsse-ease-spring,ease),color 140ms var(--dsse-ease-smooth,ease)}
.dsse-suggest-enter>svg{width:14px;height:14px;display:block;overflow:visible}
@keyframes dsse-chip-in{from{opacity:0;transform:translateY(6px) scale(0.985)}to{opacity:1;transform:translateY(0) scale(1)}}
.dsse-suggest-item{position:relative;overflow:hidden;display:flex;align-items:center;gap:8px;width:100%;min-height:30px;padding:4px 8px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:.92em;line-height:1.45;text-align:left;cursor:pointer;transition:background-color 160ms var(--dsse-ease-smooth,ease),color 160ms var(--dsse-ease-smooth,ease),box-shadow 160ms var(--dsse-ease-smooth,ease),transform 120ms var(--dsse-ease-spring,ease);animation:dsse-chip-in 240ms var(--dsse-ease-out,ease-out) backwards}
.dsse-suggest-item:nth-child(2){animation-delay:45ms}
.dsse-suggest-item:nth-child(3){animation-delay:90ms}
.dsse-suggest-item::before{content:"";width:4px;height:4px;flex:0 0 auto;border-radius:50%;background:var(--dsw-alias-state-business-primary,#2f4bd8);opacity:0;transform:scale(0.3);transition:opacity 180ms var(--dsse-ease-out,ease),transform 200ms var(--dsse-ease-spring,ease)}
/* Hover is a state, not an event: the background and the hairline stay for as
   long as the pointer does. The old swept highlight was an after-band that
   crossed once and left, so the chip read as "something happened" and then as
   "nothing is highlighted" while the pointer was still on it. "backwards" on
   the entrance above is what lets the press scale again: "both" pinned the
   animation's final transform and swallowed it. */
.dsse-suggest-item:hover{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 8%,var(--dsw-alias-bg-layer-2,#f6f7f9));color:var(--dsw-alias-label-primary,#0f1115);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 22%,transparent)}
.dsse-suggest-item:hover::before{opacity:1;transform:scale(1)}
.dsse-suggest-item:active{transform:scale(0.985)}
.dsse-suggest-item:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}
/* One line each, ellipsised. The server already shortens to roughly a chip's
   worth of characters; this is the backstop for a wide character run that still
   does not fit, and it is the reason a chip cannot push the composer down. */
.dsse-suggest-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* The return symbol is always drawn and never a hover affordance: it is the mark
   that says "this is what Enter would send", which is only legible if it is there
   before the pointer arrives. Hovering only darkens it. */
.dsse-suggest-item:hover .dsse-suggest-enter,.dsse-suggest-item:focus-visible .dsse-suggest-enter{color:var(--dsw-alias-state-business-primary,#2f4bd8);transform:translateX(3px)}
/* An unarmed chip is readable, not clickable: a busy machine or a non-empty
   draft would refuse the send. Every affordance that promises a click is
   withdrawn together, because a chip that lights up, presses and then does
   nothing teaches the reader that the row lies. */
.dsse-suggest-item[data-armed="false"]{cursor:default;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-suggest-item[data-armed="false"]:hover,.dsse-suggest-item[data-armed="false"]:focus-visible{background:transparent;color:var(--dsw-alias-label-tertiary,#8b92a1);box-shadow:none}
.dsse-suggest-item[data-armed="false"]:hover::before{opacity:0;transform:scale(0.3)}
.dsse-suggest-item[data-armed="false"]:active{transform:none}
.dsse-suggest-item[data-armed="false"]:hover .dsse-suggest-enter,.dsse-suggest-item[data-armed="false"]:focus-visible .dsse-suggest-enter{color:var(--dsw-alias-label-tertiary,#8b92a1);transform:none}

/* The ghost is text *in* the box, not a bar over it. Its offset is measured from
   the host's own placeholder at run time (see SuggestGhost below) rather than written
   here: the placeholder is laid out by the host's padding, and a number copied
   from one theme would land on the wrong line in the next. */
/* Above the host's own layers, or the ghost is drawn but never seen: the input
   scroll box is position:relative with z-index 2 and the button row has 3, while
   the overlay anchor this slot renders into has z-index auto -- so an unlayered
   absolute child paints underneath the editor that sits over the very
   coordinates it occupies. pointer-events:none keeps clicks going to the editor,
   and the ghost only shows when the draft is empty, so nothing it covers is ever
   text the reader typed. */
.dsse-ghost{position:absolute;display:flex;align-items:baseline;gap:6px;max-width:100%;pointer-events:none;z-index:4;color:var(--dsw-alias-label-tertiary,#8b92a1);font:inherit;line-height:inherit}
.dsse-ghost[data-shown="false"]{display:none}
.dsse-ghost-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-style:italic}
/* The keycap is drawn apart from the sentence on purpose. "Tab" inside the
   suggestion would be read as part of the prompt -- and typed, if the reader
   selected the line. As its own box the same word is unambiguously a key. */
.dsse-ghost-key{flex:0 0 auto;display:inline-grid;place-items:center;min-width:26px;height:17px;padding:0 5px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.16));border-radius:4px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:max(.72em,10px);font-style:normal;line-height:1;user-select:none}
/* The host keeps its placeholder laid out while we cover it, so the measurement
   above stays valid on every render. Visibility rather than display, and no
   !important: the box keeps its geometry, so the ghost can be re-measured
   without a frame where neither text is in the DOM. */
[data-composer-placeholder][data-dsse-ghosted="true"]{visibility:hidden}/* ============================================================================
   Quick actions: the card that can sit in the top slot instead of the recap.
   Copied from docs/prototypes/30-quick-actions.html so the panel and the
   prototype cannot drift; the variable names are the only translation --
   the prototype is a standalone page with short names, the panel uses the
   host tokens. Every token below was checked against test/host-tokens.txt.
   ============================================================================ */
/* 图标在别处都是 17px stroke 1.7；格子里只有 16px，线宽按比例收到 1.5，
   否则小尺寸下 1.7 的线会和相邻笔画糊在一起。 */
.dsse-qa-cell .dsse-icon{stroke-width:1.5}
/* ===========================================================================
   快捷操作卡 —— 本原型要审的就是这一段
   =========================================================================== */
.dsse-qa{position:relative;margin-top:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l1, rgba(15,17,21,.06))}
/* 数量：已用位置 / 总位置，放在切换行右侧操作组里。
   20 是网格的位置总数——十九个快捷方式位加一个加号位，所以满 19 条时这里是
   19/20，而加号已经让位给最后一条。tabular-nums 必须写：默认字形下 9 变 10
   会让整行右边那三个控件一起横跳一格。 */
/* 折叠时折叠按钮外圈的一道彩色流转光。整整一圈都是颜色（品牌蓝 → 成功绿 →
   业务紫蓝 → 回到蓝），颜色沿圆周流动，读起来是光环在转，而不是一条短线在扫。
   用 ::before 而不是按钮自身背景，是因为按钮在编辑态下有自己的底色语义
   （主色淡底），两套底色叠在一起会互相打架。
   蒙版用 content-box 与整框两层做差集，得到的是环形而不是实心圆。

   **环带贴在按钮内部（inset:0，1.5px 宽），绝不外扩。** 早先的写法是
   inset:-2px 加一个 transform:rotate(1turn) 的动画：方形伪元素一转就成了
   对角线 39.6px 的菱形，撞进相邻的 ↻ 与 ✦ 按钮，而挂在按钮上的 drop-shadow
   又把蓝光溢到邻近图标上。现在颜色靠 @property 注册的角度变量在
   conic-gradient 内部流动，形状一个像素都不动；一个不认 @property 的引擎会
   停在 0deg，得到一圈同样贴合的静态彩色环，不会退化成菱形。
   关掉动效的人仍然要看见「这里有东西」，所以双层 reduced-motion 下只停动画，
   静态环保留。 */
@property --dsse-sweep-angle{syntax:"<angle>";inherits:false;initial-value:0deg}
.dsse-qa-expand{position:relative}
.dsse-qa-expand[data-sweep="true"]{box-shadow:0 0 0 1px color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 10%,transparent)}
.dsse-qa-expand[data-sweep="true"]::before{content:"";position:absolute;inset:0;padding:1.5px;border-radius:inherit;pointer-events:none;background:conic-gradient(from var(--dsse-sweep-angle,0deg),var(--dsw-alias-brand-primary,#2f4bd8),var(--dsw-alias-state-success-primary,#12a150),var(--dsw-alias-state-business-primary,#4d6bfe),var(--dsw-alias-brand-primary,#2f4bd8));-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude;animation:dsse-qa-sweep 3s linear infinite}
@keyframes dsse-qa-sweep{to{--dsse-sweep-angle:360deg}}
@media (prefers-reduced-motion: reduce){.dsse-qa-expand[data-sweep="true"]::before{animation:none}}
html[data-dsse-reduced-motion="true"] .dsse-qa-expand[data-sweep="true"]::before{animation:none}
/* 网格：自适应一行几个，格高 48px、格子最窄 48px。
   300px 列宽下网格实际只有 258px（卡片 300 − 边框 20 − 内边距 10+10 后再扣 2 边框），
   5 个格子 + 4 个间距 = 5×48 + 4×4 = 256 ≤ 258，正好 5 个。
   51px 会算成 5×51+16 = 271 > 258 → 只排出 4 个（实测确认过）。
   折叠 1 行 = 48px，展开 4 行 = 4×48 + 3×4 = 204px。
   两条规则的 specificity 必须拉开：基础规则不带属性选择器（0,1,0），
   只有 [data-expanded="false"] 才会压到 48px（0,2,0），
   所以「展开」不需要单独一条规则——它就是不加 false 的默认值。
   这样就不会再出现两条同权规则靠书写顺序决胜的脆弱写法。 */
.dsse-qa-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(48px,1fr));grid-auto-rows:48px;gap:4px;overflow:hidden;transition:max-height 260ms var(--dsse-ease-out,ease-out);margin:0;max-height:204px;align-content:start}
/* 折叠 = 恰好 1 行。网格必须自己定行高（auto 行会按内容长高，空卡上一行就
   撑到 137px，max-height:48px 也压不住首行），并且第 4 行之外全部裁掉。
   48px 行高 + 4px 间距：1 行 = 48，2 行 = 100，4 行 = 204。
   data-expanded 必须挂在网格自己身上：写在外层 .dsse-qa 上时这条 0,2,0 的
   规则永远不会命中，网格就一直是 204px 满高——那是「点了折叠按钮没反应」
   的唯一原因。 */
.dsse-qa-grid[data-expanded="false"]{max-height:48px;grid-auto-rows:48px}
/* 超过一行时的渐隐，沿用 .dsse-clip 的同一套做法（同一个渐变方向、同一个
   token）：底部 26px 由透明渐到卡片底色，读起来是「下面还有」，而不是
   一条硬裁边。::after 不能吃指针事件，否则最后一行点不动。
   渐隐层挂在网格的父节点上，因为网格自己 overflow:hidden 会把它一起裁掉。 */
.dsse-qa-fold{position:relative;overflow:hidden}
.dsse-qa-fold[data-folded="true"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:26px;pointer-events:none;background:linear-gradient(to bottom,transparent,var(--dsw-alias-bg-layer-1,#fff))}
/* 折叠按钮只在真的折得起来时出现；一行装得下时它是个死按钮。 */
.dsse-qa-expand[data-foldable="false"]{display:none}
/* ---------- 顶栏 Git 工作区概览（docs/42 · D2-A / D3-A / D4-A） ----------
   三行、零折行是这一块的硬约束：220px 最窄列里每行只有 178px，所有可伸缩的
   文本都用 min-width:0 + ellipsis，右侧的胶囊/数字全部 flex:0 0 auto，于是
   宽的那一半被压缩，窄的那一半不动。任何一行都不允许 wrap —— 折行会把 3 行
   变成 4 行，把首屏留给正文的高度吃掉一格。 */
.dsse-git{margin-top:7px;padding-top:7px;border-top:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.06));display:flex;flex-direction:column;gap:5px;min-width:0}
.dsse-git-row{display:flex;align-items:center;gap:5px;min-width:0;min-height:20px}
.dsse-git-ico{width:13px;height:13px;flex:0 0 auto;color:var(--dsw-alias-label-tertiary,#8b92a1);fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.dsse-git-repo{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#0f1115);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-git-badges{margin-left:auto;display:inline-flex;align-items:center;gap:5px;flex:0 0 auto}
.dsse-git-pill{display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border-radius:999px;font-size:10px;line-height:1.45;font-weight:500;white-space:nowrap;border:1px solid transparent}
.dsse-git-pill[data-tone="neutral"]{background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-secondary,#5b6270);border-color:var(--dsw-alias-border-l1,rgba(15,17,21,.06))}
.dsse-git-pill[data-tone="brand"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 11%,transparent);color:var(--dsw-alias-state-business-primary,#2f4bd8);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 24%,transparent)}
.dsse-git-pill[data-tone="warn"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b7791f) 13%,transparent);color:var(--dsw-alias-state-warn-primary,#b7791f);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b7791f) 28%,transparent)}
.dsse-git-branch-btn{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:100%;padding:1px 5px 1px 0;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-primary,#0f1115);font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:11.5px;font-weight:500;cursor:pointer;text-align:left;transition:color 140ms var(--dsse-ease-smooth,ease),background-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-git-branch-btn:hover{color:var(--dsw-alias-state-business-primary,#2f4bd8);background:var(--dsw-alias-bg-layer-2,#f6f7f9);padding-left:4px}
.dsse-git-branch-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-git-sync{margin-left:auto;display:inline-flex;align-items:center;gap:4px;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:10.5px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#5b6270);white-space:nowrap;flex:0 0 auto}
.dsse-git-sync-up{color:var(--dsw-alias-state-business-primary,#2f4bd8);font-weight:600}
.dsse-git-sync-down{color:var(--dsw-alias-state-warn-primary,#b7791f);font-weight:600}
.dsse-git-sync-ok{color:var(--dsw-alias-state-success-primary,#12a150)}
.dsse-git-sync-none{color:var(--dsw-alias-label-tertiary,#8b92a1);font-family:var(--dsse-font-family,inherit)}
.dsse-git-summary{display:flex;align-items:center;gap:6px;min-width:0;font-size:11.5px;color:var(--dsw-alias-label-secondary,#5b6270);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden}
.dsse-git-dot{width:6px;height:6px;border-radius:50%;flex:0 0 auto}
.dsse-git-dot[data-tone="clean"]{background:var(--dsw-alias-state-success-primary,#12a150)}
.dsse-git-dot[data-tone="dirty"]{background:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-git-dot[data-tone="conflict"]{background:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-git-counts{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;flex:0 0 auto}
.dsse-git-add{color:var(--dsw-alias-state-success-primary,#12a150);font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:11px;font-weight:600}
.dsse-git-del{color:var(--dsw-alias-state-error-primary,#c8322b);font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:11px;font-weight:600}
.dsse-git-breakdown{margin-left:auto;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b92a1);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.dsse-git-clean-commit{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-git-clean{flex:0 0 auto;color:var(--dsw-alias-state-success-primary,#12a150);font-weight:500}
/* 复制成功的一次性反馈：按钮自己变绿 1.2 秒，不新增任何状态，也不占一行。 */
.dsse-git-branch-btn[data-copied="true"],.dsse-git-commit[data-copied="true"] .dsse-git-sha{color:var(--dsw-alias-state-success-primary,#12a150)}
/* 展开态自己滚，封顶 220px：这一块是「需要时再看」的内容，不能因为列了 40 个
   文件就把首屏正文挤下去。 */
.dsse-git-detail{position:relative;margin-top:3px;border-top:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.06));padding-top:5px;max-height:220px;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:6px;scrollbar-width:thin}
.dsse-git-detail::-webkit-scrollbar{width:4px}
.dsse-git-detail::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l3,rgba(15,17,21,.18));border-radius:2px}
.dsse-git-sec-head{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10px;font-weight:600;color:var(--dsw-alias-label-tertiary,#8b92a1);padding:0 2px;white-space:nowrap}
.dsse-git-sec-head span:last-child{font-weight:400;overflow:hidden;text-overflow:ellipsis}
.dsse-git-files{display:flex;flex-direction:column;gap:1px}
.dsse-git-file{display:flex;align-items:center;gap:5px;min-height:24px;padding:2px 4px;border-radius:6px;min-width:0;cursor:pointer;transition:background-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-git-file:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-git-file:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}
.dsse-git-file[data-openable="false"]{cursor:default}
.dsse-git-st{width:14px;height:14px;border-radius:4px;display:inline-grid;place-items:center;flex:0 0 auto;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:9.5px;font-weight:700}
.dsse-git-st[data-st="M"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b7791f) 15%,transparent);color:var(--dsw-alias-state-warn-primary,#b7791f)}
.dsse-git-st[data-st="A"],.dsse-git-st[data-st="?"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#12a150) 15%,transparent);color:var(--dsw-alias-state-success-primary,#12a150)}
.dsse-git-st[data-st="D"],.dsse-git-st[data-st="U"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 16%,transparent);color:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-git-st[data-st="R"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 14%,transparent);color:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-git-fpath{flex:1;min-width:0;display:flex;align-items:baseline;gap:4px;overflow:hidden}
.dsse-git-fname{font-size:11.5px;color:var(--dsw-alias-label-primary,#0f1115);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsse-git-fdir{font-size:10px;color:var(--dsw-alias-label-tertiary,#8b92a1);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.dsse-git-fstat{margin-left:auto;display:inline-flex;align-items:center;gap:3px;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:10px;font-variant-numeric:tabular-nums;flex:0 0 auto}
/* 行数让位给「复制路径」：两者都在右侧同一格里，悬停时切换而不是各占一行。
   按钮默认 display:none，所以窄列不会因为它多出一个横向溢出点。 */
.dsse-git-fcopy{display:none;margin-left:auto;border:0;background:var(--dsw-alias-bg-layer-3,#eef0f4);color:var(--dsw-alias-label-secondary,#5b6270);border-radius:4px;padding:1px 5px;font:inherit;font-size:10px;cursor:pointer;flex:0 0 auto}
.dsse-git-file:hover .dsse-git-fstat{display:none}
.dsse-git-file:hover .dsse-git-fcopy{display:inline-flex}
.dsse-git-fcopy:hover{color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-git-more{padding:0 2px 2px;font-size:10px;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-git-commits{display:flex;flex-direction:column;gap:2px}
.dsse-git-commit{display:flex;align-items:center;gap:5px;min-height:22px;padding:1px 4px;border-radius:5px;min-width:0;font-size:11px;cursor:pointer;transition:background-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-git-commit:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-git-commit:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}
.dsse-git-sha{font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:10px;color:var(--dsw-alias-state-business-primary,#2f4bd8);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 10%,transparent);padding:0 4px;border-radius:4px;flex:0 0 auto}
.dsse-git-cmsg{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-git-ctime{font-size:10px;color:var(--dsw-alias-label-tertiary,#8b92a1);white-space:nowrap;flex:0 0 auto}
/* 底部协作动作条（D4-A）：只往输入框填草稿，不发送、不执行任何写命令。 */
.dsse-git-foot{display:flex;align-items:center;gap:5px;padding-top:4px;border-top:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.06))}
.dsse-git-act{flex:1;min-width:0;height:24px;display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:0 7px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:6px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:11px;font-weight:500;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:border-color 140ms var(--dsse-ease-smooth,ease),color 140ms var(--dsse-ease-smooth,ease),background-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-git-act:hover{border-color:var(--dsw-alias-state-business-primary,#2f4bd8);color:var(--dsw-alias-state-business-primary,#2f4bd8);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 8%,transparent)}
.dsse-git-act:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-1px}
/* 分支浮层与三个对话框。全部 position:fixed 且由 JS 夹紧到视口内；它们渲染在
   shell.overlay 的模态层里，祖先链上没有 contain/transform/filter，fixed 仍然
   锚在视口（docs/35 §2.5）。 */
.dsse-git-layer{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:16px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#0f1115) 20%,transparent)}
.dsse-git-dialog{width:min(420px,calc(100vw - 32px));max-height:min(560px,calc(100vh - 32px));display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:12px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 18px 48px rgba(15,17,21,.22)}
.dsse-git-dialog-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.06));font-size:12.5px;font-weight:600}
.dsse-git-dialog-body{display:flex;flex-direction:column;gap:8px;padding:10px 12px 12px;overflow-y:auto;min-height:0}
.dsse-git-field{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--dsw-alias-label-secondary,#5b6270);min-width:0}
.dsse-git-input{height:28px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:7px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115);font:inherit;font-size:12px;min-width:0}
.dsse-git-textarea{min-height:74px;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:7px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115);font:inherit;font-size:12px;line-height:1.5;resize:vertical;min-width:0}
.dsse-git-input:focus,.dsse-git-textarea:focus{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-1px}
.dsse-git-rowline{display:flex;align-items:center;gap:6px;min-height:24px;min-width:0}
.dsse-git-branch-row{display:flex;align-items:center;gap:6px;min-height:24px;padding:3px 6px;border-radius:6px;cursor:pointer;min-width:0;font-size:11.5px}
.dsse-git-branch-row:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-git-branch-row[data-current="true"]{font-weight:600;cursor:default}
.dsse-git-branch-row[data-kind="remote"] .dsse-git-branch-tag{margin-left:auto;font-size:9.5px;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-git-group{font-size:10px;font-weight:600;color:var(--dsw-alias-label-tertiary,#8b92a1);padding:5px 6px 1px}
.dsse-git-error{font-size:11px;color:var(--dsw-alias-state-error-primary,#c8322b);margin:0}
.dsse-git-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,#8b92a1);margin:0}
.dsse-git-act:disabled,.dsse-git-primary:disabled{opacity:.55;cursor:default}
.dsse-git-primary{height:26px;padding:0 10px;border:1px solid var(--dsw-alias-brand-primary,#2f4bd8);border-radius:6px;background:var(--dsw-alias-brand-primary,#2f4bd8);color:var(--dsw-alias-label-primary-foreground,#fff);font:inherit;font-size:11px;font-weight:600;cursor:pointer;flex:0 0 auto}
.dsse-git-primary:hover:not(:disabled){opacity:.9}
.dsse-git-ghost{height:26px;padding:0 10px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:11px;cursor:pointer;flex:0 0 auto}
.dsse-git-ghost:hover{color:var(--dsw-alias-state-business-primary,#2f4bd8);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 7%,transparent)}
.dsse-git-check{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--dsw-alias-label-secondary,#5b6270);cursor:pointer}
.dsse-git-spacer{flex:1 1 auto}
.dsse-git-empty{display:flex;align-items:center;gap:6px;padding:4px 2px;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8b92a1);min-width:0}
.dsse-git-empty span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-git-note{margin:0;padding:0 2px;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b92a1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-qa-cell{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;height:48px;padding:3px 1px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary, #5b6270);font:inherit;cursor:pointer;user-select:none;transition:background-color .14s,border-color .14s,color .14s,transform .16s var(--dsse-ease-spring,ease),box-shadow .16s,opacity .14s;touch-action:none}
.dsse-qa-cell:hover{background:var(--dsw-alias-bg-layer-2, #f5f6f8);border-color:var(--dsw-alias-border-l2, rgba(15,17,21,.10));color:var(--dsw-alias-label-primary, #0f1115);transform:translateY(-2px);box-shadow:0 4px 10px rgba(15,17,21,.06)}
.dsse-qa-cell:active{transform:scale(0.92)}
.dsse-qa-cell:focus-visible{outline:2px solid var(--dsw-alias-brand-primary, #2f4bd8);outline-offset:-2px}
.dsse-qa-cell .dsse-icon{width:16px;height:16px;flex:0 0 auto;transition:transform .18s var(--dsse-ease-spring,ease)}
.dsse-qa-cell:hover .dsse-icon{transform:translateY(-1.5px) scale(1.08)}
.dsse-qa-name{font-size:10px;line-height:1.15;letter-spacing:-0.01em;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:center}
/* 类型标记：右下角一个小点，命令=方形，网页=圆形，提示词=斜杠。
   不用颜色区分（深浅主题下都成立），用形状。 */
.dsse-qa-kind{position:absolute;right:6px;bottom:5px;width:4px;height:4px;border-radius:1px;background:var(--dsw-alias-label-tertiary, #8b92a1);opacity:.55}
/* 编辑态每个格子右上角的删除按钮。格子只有 48px，所以按钮直径 16px 且压在
   角上——压角而不是占一行，是为了不把 48px 的格高撑开、也不挤掉名字。
   它盖在 .dsse-qa-veil 之上（veil 是整格的半透明遮罩），所以必须有更高的
   z-index；没有的话点它会被遮罩吃掉，变成「点了删除却打开了编辑器」。 */
.dsse-qa-cell[data-editing="true"] .dsse-qa-del{display:inline-grid}
.dsse-qa-del{display:none;position:absolute;top:-5px;right:-5px;z-index:2;place-items:center;min-width:16px;height:16px;padding:0 3px;border:1px solid var(--dsw-alias-border-l2, rgba(15,17,21,.10));border-radius:999px;background:var(--dsw-alias-bg-layer-1, #fff);color:var(--dsw-alias-label-tertiary, #8b92a1);font-size:9px;font-weight:600;cursor:pointer;box-shadow:0 1px 3px rgba(15,17,21,.12);transition:background-color .14s,color .14s,transform .16s var(--dsse-ease-spring,ease)}
.dsse-qa-del:hover{background:var(--dsw-alias-interactive-bg-hover-danger, rgba(200,50,43,.08));border-color:var(--dsw-alias-state-error-secondary, rgba(200,50,43,.45));color:var(--dsw-alias-state-error-primary, #c8322b)}
.dsse-qa-del[data-confirm="true"]{background:var(--dsw-alias-state-error-primary, #c8322b);border-color:var(--dsw-alias-state-error-primary, #c8322b);color:var(--dsw-alias-label-primary-foreground, #fff);padding:0 5px;transform:scale(1.08);animation:dsse-danger-pulse 1.1s ease-in-out infinite}
@keyframes dsse-danger-pulse{0%,100%{box-shadow:0 0 0 2px var(--dsw-alias-state-error-secondary, rgba(200,50,43,.28))}50%{box-shadow:0 0 0 5px transparent}}
.dsse-qa-del .dsse-icon{width:9px;height:9px;stroke-width:2.6}
/* 删掉后不留空位：格子直接退出布局，网格自己回流。 */
.dsse-qa-cell[data-removing="true"]{opacity:0;transform:scale(.85)}
.dsse-qa-cell[data-kind="web"] .dsse-qa-kind{border-radius:999px}
.dsse-qa-cell[data-kind="prompt"] .dsse-qa-kind{width:5px;height:2px;border-radius:0;transform:rotate(-45deg)}
.dsse-qa-cell[data-kind="command"] .dsse-qa-kind{border-radius:1px}
/* The suggestion band. A band of its own, under the person's grid and never
   inside it: nineteen cells plus a plus is one row of arithmetic this card does
   not have room to grow, and the one-row fold is measured against that grid. */
.dsse-qa-agent{margin-top:6px;padding-top:6px;border-top:1px dashed var(--dsw-alias-border-l1, rgba(15,17,21,.06))}
.dsse-qa-agent-line{width:100%;display:flex;align-items:center;justify-content:space-between;margin:0;padding:3px 6px;border:0;border-radius:6px;background:transparent;font:inherit;font-size:10px;line-height:1.5;color:var(--dsw-alias-label-tertiary, #8b92a1);text-align:left;cursor:pointer;transition:background-color .14s,color .14s}
.dsse-qa-agent-line:hover{background:var(--dsw-alias-bg-layer-2, #f5f6f8);color:var(--dsw-alias-label-primary, #0f1115)}
.dsse-qa-agent-line:focus-visible{outline:2px solid var(--dsw-alias-brand-primary, #2f4bd8);outline-offset:-1px}
.dsse-qa-agent-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(48px,1fr));grid-auto-rows:48px;gap:4px;margin:0;align-content:start;animation:dsse-expand-reveal 220ms var(--dsse-ease-out,ease-out) both}
/* Grey is the whole legend: colour on this card already means global versus this
   workspace, so a suggestion must not borrow it and claim a scope it lacks. */
.dsse-qa-cell[data-agent="true"]{background:var(--dsw-alias-bg-layer-2, #f5f6f8);border-color:var(--dsw-alias-border-l1, rgba(15,17,21,.06));color:var(--dsw-alias-label-secondary, #5b6270)}
.dsse-qa-cell[data-agent="true"]:hover{background:var(--dsw-alias-bg-layer-1, #fff);color:var(--dsw-alias-label-primary, #0f1115)}
.dsse-qa-new{position:absolute;top:4px;right:4px;width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-brand-primary, #2f4bd8)}
.dsse-qa-promote{display:flex;gap:4px;margin-top:4px}
.dsse-qa-promote button{flex:1;min-width:0;padding:4px 6px;border:1px solid var(--dsw-alias-border-l2, rgba(15,17,21,.10));border-radius:6px;background:var(--dsw-alias-bg-layer-1, #fff);color:var(--dsw-alias-label-primary, #0f1115);font:inherit;font-size:10px;line-height:1.4;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsse-qa-promote button:hover{background:var(--dsw-alias-bg-layer-2, #f5f6f8)}
.dsse-qa-promote button[data-promote="global"]{color:var(--dsw-alias-brand-primary, #2f4bd8)}
/* 编辑态保留名字可读，左上角轻量角标提示可点编辑。 */
.dsse-qa-veil{position:absolute;top:3px;left:4px;display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border-radius:4px;background:var(--dsw-alias-state-business-tertiary, rgba(77,107,254,.12));opacity:0;pointer-events:none;transition:opacity .14s}
.dsse-qa-veil .dsse-icon{width:10px;height:10px;color:var(--dsw-alias-brand-primary, #2f4bd8)}
.dsse-qa[data-editing="true"] .dsse-qa-cell:hover .dsse-qa-veil{opacity:1}
/* 编辑态：格子给一条虚线提示「可以拖」，但不动尺寸，避免拖动时整排重新排版 */
.dsse-qa[data-editing="true"] .dsse-qa-cell{cursor:grab}
/* 编辑态：图标轻微抖动，表示「这些现在可以编辑」。
   - 只抖图标不抖整格：整格抖会让文字跟着晃，读不出名字。
   - 振幅 0.9px、周期 1.6s，随机延迟错开，避免整屏同步点头。
   - 拖拽中的格子停下来（data-dragging），否则目标位置对不准。
   - 尊重 prefers-reduced-motion：关掉动画，改由蒙层与虚线框说明。 */
@keyframes dsse-qa-jiggle{
  0%,100%{transform:translate(0,0) rotate(0)}
  20%{transform:translate(-.9px,.4px) rotate(-3deg)}
  40%{transform:translate(.9px,-.4px) rotate(3deg)}
  60%{transform:translate(-.6px,-.3px) rotate(-2deg)}
  80%{transform:translate(.6px,.3px) rotate(2deg)}
}
.dsse-qa[data-editing="true"] .dsse-qa-cell .dsse-icon{
  animation:dsse-qa-jiggle 1.6s ease-in-out infinite;
  animation-delay:var(--jit,0s);
  transform-origin:50% 50%;
}
.dsse-qa[data-editing="true"] .dsse-qa-cell:nth-child(3n+1) .dsse-icon{--jit:0s}
.dsse-qa[data-editing="true"] .dsse-qa-cell:nth-child(3n+2) .dsse-icon{--jit:.25s}
.dsse-qa[data-editing="true"] .dsse-qa-cell:nth-child(3n+3) .dsse-icon{--jit:.5s}
.dsse-qa[data-editing="true"] .dsse-qa-cell:hover .dsse-icon{animation-play-state:paused}
.dsse-qa[data-editing="true"] .dsse-qa-cell[data-dragging="true"] .dsse-icon{animation:none}
.dsse-qa[data-editing="true"] .dsse-qa-add .dsse-icon{animation:none}
.dsse-qa[data-editing="true"] .dsse-qa-cell::after{content:"";position:absolute;inset:0;border-radius:9px;border:1px dashed var(--dsw-alias-border-l2, rgba(15,17,21,.10));pointer-events:none}
.dsse-qa[data-editing="true"] .dsse-qa-add::after{display:none}
/* 彩色图标（全局作用域）：hover 时不改 ink，只提亮底色，
   否则图标颜色会跟着文字色变，失去「全局」的视觉锚 */
.dsse-qa-cell[data-scope="global"] svg.dsse-icon.dsse-icon-color{fill:var(--_ink);stroke:var(--_ink)}
.dsse-qa-cell[data-scope="global"] svg.dsse-icon.dsse-icon-color path{fill:var(--_tint);stroke:var(--_ink)}
.dsse-qa-cell[data-kind="command"] svg.dsse-icon-color{--_ink:#3B5BDB;--_tint:rgba(59,91,219,.18)}
.dsse-qa-cell[data-kind="web"] svg.dsse-icon-color{--_ink:#0C8599;--_tint:rgba(12,133,153,.18)}
.dsse-qa-cell[data-kind="prompt"] svg.dsse-icon-color{--_ink:#B4740E;--_tint:rgba(180,116,14,.18)}
.dsse-qa-cell[data-scope="global"] .dsse-icon-color{filter:saturate(1.05)}
.dsse-qa-cell[data-scope="global"]:hover .dsse-icon-color{filter:saturate(1.25) brightness(1.06)}
/* 作用域角标：全局格子右上角一个极小的实心点，单色格没有。
   彩色本身就是主信号，这个点是给色觉障碍用户的冗余通道。 */
.dsse-qa-cell[data-scope="global"]::before{content:"";position:absolute;right:5px;top:5px;width:3px;height:3px;border-radius:999px;background:currentColor;opacity:.45}
.dsse-qa-add{border:1px dashed var(--dsw-alias-border-l3, rgba(15,17,21,.14));color:var(--dsw-alias-label-tertiary, #8b92a1)}
.dsse-qa-add:hover{border-color:var(--dsw-alias-brand-primary, #2f4bd8);color:var(--dsw-alias-brand-primary, #2f4bd8);background:var(--dsw-alias-state-business-tertiary, rgba(77,107,254,.12))}
.dsse-qa-add .dsse-icon{width:15px;height:15px}
/* 满 19 条时「+」格不出现（第 20 格就是它的位置），所以不能靠虚线区分；
   用 aria-label 与 title 说明「已满」。 */

/* 卡片底部的一行说明。目前只有一种情况会用到它：列表超过上限、后面还有
   条目被丢掉——静默丢弃是唯一「不说话就是错」的情形。空列表不再写任何
   提示（「+」本身已经说明了一切），所以这条规则不再挂在 data-empty 上：
   以前空卡片会多出一条居中的灰字，占掉两行高度去说明一件「+」已经说清楚的
   事。这里不许再出现任何以 data-empty 为条件的显示声明。 */
.dsse-qa-empty{display:none;padding:10px 2px 12px;text-align:center;color:var(--dsw-alias-label-tertiary, #8b92a1);font-size:11.5px;line-height:1.6}
/* 空态只影响「显示哪种内容」，不影响展开与否——所以这里必须用 :not，
   否则一旦空态被设过，展开态就永远看不见。
   注意这里不能隐藏整个网格：「+」也在网格里，藏掉网格就等于藏掉唯一的
   新增入口——列表为空时恰恰最需要它。只藏条目本身。 */
.dsse-qa[data-empty="true"]:not([data-has-items="true"]) .dsse-qa-cell:not(.dsse-qa-add){display:none}
/* 拖拽态 */
.dsse-qa-cell[data-dragging="true"]{opacity:.35}
.dsse-qa-cell[data-drop="true"]{background:var(--dsw-alias-state-business-tertiary, rgba(77,107,254,.12));border-color:var(--dsw-alias-brand-primary, #2f4bd8);color:var(--dsw-alias-brand-primary, #2f4bd8)}
.dsse-qa-cell[data-drop="after"]{box-shadow:3px 0 0 -1px var(--dsw-alias-brand-primary, #2f4bd8)}
.dsse-qa-cell[data-drop="before"]{box-shadow:-3px 0 0 -1px var(--dsw-alias-brand-primary, #2f4bd8)}
/* 拖拽中整张卡不允许文字被选中 */
.dsse-qa[data-dragactive="true"]{user-select:none}
.dsse-qa[data-dragactive="true"] .dsse-qa-cell{cursor:grabbing}
/* 点击反馈：不可用时闪红，不做 toast（面板里没有 toast 通道） */
.dsse-qa-cell[data-flash="no-composer"],.dsse-qa-cell[data-flash="refused"],.dsse-qa-cell[data-flash="no-browser"]{border-color:var(--dsw-alias-state-error-primary, #d92d20);color:var(--dsw-alias-state-error-primary, #d92d20);background:rgba(200,50,43,.08)}
/* 编辑态的 ↑↓ 小按钮 */
.dsse-qa-move{display:none;position:absolute;top:2px;right:2px;flex-direction:column;gap:1px;z-index:3}
.dsse-qa[data-editing="true"] .dsse-qa-move{display:flex}
/* 头部的「编辑」铅笔：常态灰，编辑态用主色 */
.dsse-qa-move button{width:15px;height:13px;padding:0;border:0;border-radius:3px;background:var(--dsw-alias-bg-layer-3, #eceef2);color:var(--dsw-alias-label-secondary, #5b6270);display:grid;place-items:center;cursor:pointer;font-size:8px;line-height:1}
.dsse-qa-move button:hover{background:var(--dsw-alias-brand-primary, #2f4bd8);color:#fff}
.dsse-qa-move button:disabled{opacity:.3;cursor:default;background:var(--dsw-alias-bg-layer-3, #eceef2);color:var(--dsw-alias-label-secondary, #5b6270)}

/* ============================================================================
   快捷方式的编辑器（新增 / 编辑弹窗）
   ----------------------------------------------------------------------------
   这一段的每一个类名都由 QuickDialog 组件写出，而在此之前一个规则都没有：
   对话框里看得见的东西全是浏览器的默认样式——图标网格从弹窗左边界外开始、
   类型按钮的图标压在文字的基线上、两张作用域卡片只剩两行裸文字。卡片那边
   有 17 条规则，所以缺的不是功能，是一整段样式。

   约定与卡片一致：只用宿主 token，每个都带兜底色；类名用 dsse-quick- 前缀，不与卡片共用，因为弹窗里空间宽松、字号要大一档。
   ============================================================================ */
/* 宽度按视口算而不是按父级算：.dsse-layer 有 20px 内边距，width:100% 取的是内容盒，
   窄屏下 100% + 左右内边距会顶出视口，弹窗被裁掉两条边。 */
/* 弹窗比设置面板宽：名称、命令、图标三样要同时看得见，窄了就得来回滚 */
.dsse-quick-dialog{width:min(520px,calc(100vw - 40px))}
/* 正文是一列，间距 14px：字段之间要有呼吸，否则四个 label 糊成一片 */
.dsse-quick-body{display:flex;flex-direction:column;gap:14px;padding:16px 20px 4px;overflow-y:auto;min-height:0}
.dsse-quick-body::-webkit-scrollbar{width:6px}
/* 滚动条用宿主的滚动条 token：border-l2 在深色主题下是浅色边框色，画在轨道上几乎看不见 */
.dsse-quick-body::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2, rgba(15,17,21,.16));border-radius:3px}
.dsse-quick-body::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-scrollbar-hover-l2, rgba(15,17,21,.28))}
/* 字段：小标题在上、控件在下。没有这条时 label 和 input 是两个行内盒挤一行，
   「放到哪里」和它的两张卡片并排，读起来像两句话拼在一起。 */
.dsse-quick-field{display:flex;flex-direction:column;gap:6px;margin:0;min-width:0}
.dsse-quick-label{color:var(--dsw-alias-label-secondary, #5b6270);font-size:max(.8em,11px);font-weight:600;letter-spacing:.01em}
/* 编辑态顶部那条横幅：告诉你正在改哪一条，免得以为是新建 */
.dsse-quick-banner{margin:0;padding:7px 10px;border-radius:8px;background:var(--dsw-alias-state-business-tertiary, rgba(77,107,254,.12));color:var(--dsw-alias-label-primary, #0f1115);font-size:max(.85em,11px)}
/* 作用域：两张并排卡片，各占一半；选中的那张带主色边和淡底，
   和卡片上的「全部 / 当前工作区」用同一套选中语汇 */
.dsse-quick-scope{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.dsse-quick-scope-card{display:flex;flex-direction:column;gap:3px;padding:9px 11px;border:1px solid var(--dsw-alias-border-l2, rgba(15,17,21,.12));border-radius:10px;background:var(--dsw-alias-bg-layer-1, #fff);color:var(--dsw-alias-label-primary, #0f1115);font:inherit;text-align:left;cursor:pointer;transition:border-color .14s,background-color .14s}
.dsse-quick-scope-card:hover{background:var(--dsw-alias-bg-layer-2, #f5f6f8)}
.dsse-quick-scope-card[aria-pressed="true"]{border-color:var(--dsw-alias-state-business-primary, #2f4bd8);background:var(--dsw-alias-state-business-tertiary, rgba(77,107,254,.12))}
.dsse-quick-scope-title{font-size:max(.9em,12px);font-weight:600}
.dsse-quick-scope-note{color:var(--dsw-alias-label-tertiary, #8b92a1);font-size:max(.78em,10.5px);line-height:1.45}
/* 类型：三个等宽按钮，图标与文字居中排；选中态同时给底色和字重，
   因为类型一旦选错，点下去的动作就完全不同（执行 / 打开 / 填入） */
.dsse-quick-kinds{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.dsse-quick-kind{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 8px;border:1px solid var(--dsw-alias-border-l2, rgba(15,17,21,.12));border-radius:8px;background:var(--dsw-alias-bg-layer-1, #fff);color:var(--dsw-alias-label-secondary, #5b6270);font:inherit;font-size:max(.85em,11.5px);cursor:pointer;transition:border-color .14s,background-color .14s,color .14s}
.dsse-quick-kind:hover{background:var(--dsw-alias-bg-layer-2, #f5f6f8)}
.dsse-quick-kind[aria-pressed="true"]{border-color:var(--dsw-alias-state-business-primary, #2f4bd8);background:var(--dsw-alias-state-business-tertiary, rgba(77,107,254,.12));color:var(--dsw-alias-label-primary, #0f1115);font-weight:600}
.dsse-quick-kind .dsse-icon{width:15px;height:15px;stroke-width:1.7}
/* 输入框：写死 box-sizing，否则 padding + 1px 边框会撑出容器，
   这正是网格「跑到左边界外」的同一个原因（宽度按 content-box 算） */
.dsse-quick-input{box-sizing:border-box;width:100%;min-height:34px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l2, rgba(15,17,21,.14));border-radius:8px;background:var(--dsw-alias-bg-layer-1, #fff);color:var(--dsw-alias-label-primary, #0f1115);font:inherit;font-size:max(.9em,12px);outline:none;transition:border-color .14s,box-shadow .14s}
.dsse-quick-input:focus{border-color:var(--dsw-alias-state-business-primary, #2f4bd8);box-shadow:0 0 0 3px var(--dsw-alias-state-business-tertiary, rgba(77,107,254,.12))}
.dsse-quick-input[data-over="true"]{border-color:var(--dsw-alias-state-error-primary, #d92d20)}
.dsse-quick-area{min-height:88px;resize:vertical;line-height:1.5}
/* 计数器与说明：比正文小一档、颜色更淡，它们解释的是上面那个框而不是新开一句 */
.dsse-quick-count{align-self:flex-end;color:var(--dsw-alias-label-tertiary, #8b92a1);font-size:max(.78em,10.5px);font-variant-numeric:tabular-nums}
.dsse-quick-count[data-over="true"]{color:var(--dsw-alias-state-error-primary, #d92d20);font-weight:600}
.dsse-quick-note{margin:0;color:var(--dsw-alias-label-tertiary, #8b92a1);font-size:max(.78em,10.5px);line-height:1.5}
/* 图标区头部：「图标」+ 两个页签 + 搜索，一行排开，搜索吃掉剩余宽度。
   flex-wrap 是必需的：520px 减去内边距后放不下短语的「本类推荐 / 全部 / 搜索图标」，
   窄屏上它会折到第二行而不是把搜索框挤成 0 宽。 */
.dsse-quick-iconhead{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsse-quick-tabs{display:inline-flex;gap:1px;padding:2px;border-radius:7px;background:var(--dsw-alias-bg-layer-2, #f5f6f8)}
.dsse-quick-tabs button{padding:3px 8px;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-tertiary, #8b92a1);font:inherit;font-size:max(.8em,11px);cursor:pointer;white-space:nowrap;transition:background-color .14s,color .14s}
.dsse-quick-tabs button:hover{color:var(--dsw-alias-label-secondary, #5b6270)}
.dsse-quick-tabs button[aria-pressed="true"]{background:var(--dsw-alias-bg-layer-1, #fff);color:var(--dsw-alias-label-primary, #0f1115);font-weight:600}
.dsse-quick-search{box-sizing:border-box;flex:1 1 120px;min-width:0;min-height:26px;padding:3px 8px;border:1px solid var(--dsw-alias-border-l2, rgba(15,17,21,.12));border-radius:7px;background:var(--dsw-alias-bg-layer-1, #fff);color:var(--dsw-alias-label-primary, #0f1115);font:inherit;font-size:max(.8em,11px);outline:none}
.dsse-quick-search:focus{border-color:var(--dsw-alias-state-business-primary, #2f4bd8)}
/* 图标网格：这是截图里那个错位的直接原因。没有规则时它是二十个裸行内按钮，
   按文字基线排、换行后从容器左边界外开始，看起来就像溢出了弹窗。
   auto-fill + minmax(34px,1fr)：一行最多排几个由宽度决定，格子不会小于 34px。
   grid-auto-rows 写死，免得没有 SVG 的坏图标把整行撑高。 */
.dsse-quick-icons{display:grid;grid-template-columns:repeat(auto-fill,minmax(34px,1fr));grid-auto-rows:34px;gap:4px;margin:0;padding:2px 0 0;max-height:180px;overflow-y:auto;align-content:start}
.dsse-quick-icons::-webkit-scrollbar{width:6px}
.dsse-quick-icons::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2, rgba(15,17,21,.16));border-radius:3px}
.dsse-quick-icons::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-scrollbar-hover-l2, rgba(15,17,21,.28))}
.dsse-quick-icon{display:inline-grid;place-items:center;width:100%;height:100%;padding:0;border:1px solid transparent;border-radius:7px;background:var(--dsw-alias-bg-layer-2, #f5f6f8);color:var(--dsw-alias-label-secondary, #5b6270);cursor:pointer;transition:background-color .12s,color .12s,border-color .12s}
.dsse-quick-icon:hover{background:var(--dsw-alias-bg-layer-3, #eceef2);color:var(--dsw-alias-label-primary, #0f1115)}
/* 16px 是格子里能放下的最大尺寸，线宽按比例收到 1.5，理由同 .dsse-qa-cell .dsse-icon */
.dsse-quick-icon .dsse-icon{width:16px;height:16px;stroke-width:1.5}
.dsse-quick-icon[aria-pressed="true"]{border-color:var(--dsw-alias-state-business-primary, #2f4bd8);background:var(--dsw-alias-state-business-tertiary, rgba(77,107,254,.12));color:var(--dsw-alias-state-business-primary, #2f4bd8)}
/* 底栏：取消在左、保存在右，和所有对话框一样 */
.dsse-quick-foot{display:flex;align-items:center;gap:8px;padding:12px 20px 16px;border-top:1px solid var(--dsw-alias-border-l1, rgba(15,17,21,.06))}
.dsse-quick-foot .dsse-btn{margin-left:0}
/* 编辑态多一个「删除」，推到最左，离「保存」最远：这两个按钮点错了都要重来 */
.dsse-quick-danger{margin-right:auto;border-color:var(--dsw-alias-state-error-primary, #d92d20);color:var(--dsw-alias-state-error-primary, #d92d20)}
/* 特异性与 .dsse-btn:hover 相同，靠源序取胜太脆：写明两个类，挪位置也不会失效 */
.dsse-quick-danger.dsse-btn:hover{background:var(--dsw-alias-interactive-bg-hover-danger, rgba(200,50,43,.08))}
/* ==========================================================================
   子智能体与后台任务活动卡 —— 自有卡片表面 + 整行背景进度条。
   无框图标位 + 6px 语义点 + 1px 发丝分隔线 + 纯图标操作。颜色全部走宿主
   token 并带兜底色，警告色是 --dsw-alias-state-warn-primary（不是
   warning-primary）。这两张卡只读宿主推送状态，不轮询任何列表路由。
   ========================================================================== */
.dsse-act-wrap{position:relative;padding:5px 6px;box-sizing:border-box;max-height:310px;overflow-y:auto;overscroll-behavior:contain;transition:max-height 240ms var(--dsse-ease-out,ease-out);scrollbar-width:thin}
.dsse-act-wrap[data-open="false"]{max-height:176px;overflow:hidden}
.dsse-act-wrap[data-open="false"][data-has-more="true"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:28px;pointer-events:none;z-index:1;background:linear-gradient(to bottom,transparent 0%,color-mix(in srgb,var(--dsw-alias-bg-layer-1,#fff) 62%,transparent) 52%,var(--dsw-alias-bg-layer-1,#fff) 96%)}
.dsse-act-wrap::-webkit-scrollbar{width:5px}
.dsse-act-wrap::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l3,rgba(15,17,21,.18));border-radius:3px}
.dsse-act-list{display:grid;gap:2px}
.dsse-act-divider{height:1px;margin:3px 4px;background:var(--dsw-alias-border-l1,rgba(15,17,21,.07))}
.dsse-act-row{position:relative;overflow:hidden;display:flex;align-items:flex-start;gap:6px;min-width:0;padding:4px 6px 4px 8px;border:0;background:transparent;border-radius:7px;cursor:pointer;text-align:left;font:inherit;color:inherit;transition:background-color 140ms var(--dsse-ease-smooth,ease),box-shadow 140ms var(--dsse-ease-smooth,ease)}
.dsse-act-row[data-determinate="true"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 5%,transparent)}
.dsse-act-row[data-settled="true"]{align-items:center;min-height:26px}
.dsse-act-row::before{content:"";position:absolute;left:1px;top:5px;bottom:5px;width:2.5px;border-radius:99px;z-index:2;background:var(--dsw-alias-state-business-primary,#2f4bd8);transform:scaleY(0);opacity:0;transition:transform 180ms var(--dsse-ease-spring,ease),opacity 140ms}
.dsse-act-row:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-act-row[data-determinate="true"]:hover{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 6%,var(--dsw-alias-bg-layer-2,#f6f7f9))}
.dsse-act-row:hover::before{transform:scaleY(1);opacity:1}
.dsse-act-row[data-pinned="true"]{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 34%,transparent)}
.dsse-act-row[data-pinned="true"][data-determinate="false"]{background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.12))}
.dsse-act-row[data-pinned="true"]::before{transform:scaleY(1);opacity:1}
.dsse-act-row:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}
.dsse-act-ico,.dsse-act-main{position:relative;z-index:1}
.dsse-act-ico{position:relative;width:18px;height:18px;flex:0 0 18px;margin-top:1px;display:grid;place-items:center;color:var(--dsw-alias-label-tertiary,#8b92a1);transition:color 160ms}
.dsse-act-row[data-settled="true"] .dsse-act-ico{margin-top:0}
.dsse-act-ico svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.dsse-act-ico[data-live="true"]{color:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-act-ico[data-status="stopping"]{color:var(--dsw-alias-state-warn-primary,#b87314)}
.dsse-act-ico[data-kind="subagent"][data-live="true"]::after{content:"";position:absolute;inset:-2px;border-radius:999px;border:1.5px solid transparent;border-top-color:var(--dsw-alias-state-business-primary,#2f4bd8);border-right-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 38%,transparent);animation:dsse-act-orbit 1.4s linear infinite;pointer-events:none}
.dsse-act-ico[data-kind="job"][data-live="true"]::after{content:"";position:absolute;inset:-1px;border-radius:999px;border:1.5px solid var(--dsw-alias-state-business-primary,#2f4bd8);opacity:.55;animation:dsse-act-ring 1.8s var(--dsse-ease-out,ease-out) infinite;pointer-events:none}
@keyframes dsse-act-orbit{to{transform:rotate(360deg)}}
@keyframes dsse-act-ring{0%{transform:scale(.92);opacity:.65}75%,100%{transform:scale(1.42);opacity:0}}
.dsse-act-dot{position:absolute;right:-1.5px;bottom:-1.5px;width:6px;height:6px;border-radius:999px;border:1.5px solid var(--dsw-alias-bg-layer-1,#fff);background:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-act-ico[data-live="true"] .dsse-act-dot{display:none}
.dsse-act-dot[data-status="completed"]{background:var(--dsw-alias-state-success-primary,#1f7a4d)}
.dsse-act-dot[data-status="failed"]{background:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-act-dot[data-status="killed"]{background:var(--dsw-alias-state-warn-primary,#b87314)}
.dsse-act-main{flex:1;min-width:0;display:grid;gap:2px}
.dsse-act-top{display:flex;align-items:center;gap:5px;min-width:0}
.dsse-act-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;font-weight:500;line-height:1.35;color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-act-row[data-settled="true"] .dsse-act-title{color:var(--dsw-alias-label-secondary,#5b6270);font-weight:450}
.dsse-act-metric{flex:0 0 auto;font-size:10px;color:var(--dsw-alias-label-tertiary,#8b92a1);font-variant-numeric:tabular-nums;white-space:nowrap;line-height:1.2}
.dsse-act-metric[data-live="true"]{color:var(--dsw-alias-state-business-primary,#2f4bd8);font-weight:500}
.dsse-act-metric[data-tone="danger"]{color:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-act-metric[data-tone="warning"]{color:var(--dsw-alias-state-warn-primary,#b87314)}
.dsse-act-aside-btn{display:none;flex:0 0 auto;width:18px;height:18px;padding:0;border:0;border-radius:5px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#5b6270);place-items:center;cursor:pointer;transition:color 120ms,background-color 120ms}
.dsse-act-row[data-kind="subagent"][data-external="false"]:hover .dsse-act-aside-btn,.dsse-act-row[data-kind="subagent"][data-external="false"]:focus-within .dsse-act-aside-btn{display:inline-grid}
.dsse-act-row[data-kind="subagent"][data-external="false"]:hover .dsse-act-metric{display:none}
.dsse-act-aside-btn:hover{color:var(--dsw-alias-state-business-primary,#2f4bd8);background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.12))}
.dsse-act-aside-btn svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.dsse-act-sub{display:flex;align-items:center;gap:5px;min-width:0;font-size:10.5px;line-height:1.3;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-act-sub-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-act-sub-text[data-mono="true"]{font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:10px}
.dsse-act-pulse{width:5px;height:5px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-state-success-primary,#1f7a4d)}
.dsse-act-pulse[data-stall="true"]{background:var(--dsw-alias-state-warn-primary,#b87314)}
.dsse-act-row[data-determinate="true"] .dsse-act-sub{color:var(--dsw-alias-label-secondary,#5b6270)}
/* 整行背景进度条：有确定分母才画，L3 无分母任务与子代理保持透明行。 */
.dsse-act-bg{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none;z-index:0}
.dsse-act-bg-fill{position:relative;height:100%;background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 11%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 19%,transparent) 100%);transition:width 240ms var(--dsse-ease-out,ease-out),background 180ms var(--dsse-ease-smooth,ease)}
.dsse-act-bg-fill::after{content:"";position:absolute;top:0;right:0;bottom:0;width:1.5px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 50%,transparent)}
.dsse-act-bg-fill[data-live="true"]::before{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 12%,transparent),transparent);transform:translateX(-100%);animation:dsse-act-bg-shimmer 2.2s var(--dsse-ease-smooth,ease) infinite;pointer-events:none}
@keyframes dsse-act-bg-shimmer{to{transform:translateX(100%)}}
.dsse-act-bg-fill[data-tone="warning"]{background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b87314) 12%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b87314) 21%,transparent) 100%)}
.dsse-act-bg-fill[data-tone="warning"]::after{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b87314) 54%,transparent)}
.dsse-act-bg-fill[data-tone="danger"]{background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 12%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 21%,transparent) 100%)}
.dsse-act-bg-fill[data-tone="danger"]::after{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 54%,transparent)}

/* 左侧弹出浮层：中性背景 + 发丝边线 + 纯图标头栏 + 原点感知动效 */
@keyframes dsse-act-pop-in{from{opacity:0;transform:scale(.96) translateX(6px)}to{opacity:1;transform:scale(1) translateX(0)}}
.dsse-act-popover{position:fixed;z-index:80;width:360px;max-width:calc(100vw - 24px);border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:11px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 16px 42px rgba(15,17,21,.16),0 2px 8px rgba(15,17,21,.05);display:flex;flex-direction:column;overflow:hidden;transform-origin:right center;animation:dsse-act-pop-in 160ms var(--dsse-ease-out,ease-out) both;font-family:var(--dsse-font-family,inherit);font-size:var(--dsse-font-size,inherit);line-height:var(--dsse-line-height,inherit);color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-act-pop-head{display:flex;align-items:center;gap:7px;height:36px;padding:0 8px 0 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07))}
.dsse-act-pop-dot{width:6px;height:6px;border-radius:999px;flex:0 0 6px;background:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-act-pop-dot[data-status="running"]{background:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-act-pop-dot[data-status="stopping"],.dsse-act-pop-dot[data-status="killed"]{background:var(--dsw-alias-state-warn-primary,#b87314)}
.dsse-act-pop-dot[data-status="completed"]{background:var(--dsw-alias-state-success-primary,#1f7a4d)}
.dsse-act-pop-dot[data-status="failed"]{background:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-act-pop-title{flex:1;min-width:0;font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-act-pop-actions{display:inline-flex;align-items:center;gap:2px;flex:0 0 auto}
.dsse-act-pop-ico{width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);cursor:pointer;display:inline-grid;place-items:center;transition:background-color 120ms var(--dsse-ease-smooth,ease),color 120ms}
.dsse-act-pop-ico:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-act-pop-ico[aria-pressed="true"]{background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.12));color:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-act-pop-ico svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.dsse-act-pop-strip{padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));display:grid;gap:4px;font-size:11px}
.dsse-act-pop-kv{display:flex;align-items:center;justify-content:space-between;gap:8px;font-variant-numeric:tabular-nums}
.dsse-act-pop-k{color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-act-pop-k[data-tone="warning"]{color:var(--dsw-alias-state-warn-primary,#b87314);font-weight:500}
.dsse-act-pop-v{color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-act-pop-bar{height:3px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,#eef0f4);overflow:hidden}
.dsse-act-pop-bar-fill{height:100%;background:var(--dsw-alias-state-business-primary,#2f4bd8);border-radius:inherit;transition:width 220ms var(--dsse-ease-out,ease-out)}
.dsse-act-pop-bar-fill[data-tone="warning"]{background:var(--dsw-alias-state-warn-primary,#b87314)}
.dsse-act-pop-bar-fill[data-tone="danger"]{background:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-act-pop-viewport{position:relative;background:var(--dsw-alias-bg-base,#fff)}
.dsse-act-pop-stream{max-height:220px;min-height:84px;overflow-y:auto;overscroll-behavior:contain;padding:8px 10px;font-size:11.5px;line-height:1.55;display:grid;gap:6px;scrollbar-width:thin}
.dsse-act-pop-stream::-webkit-scrollbar{width:5px}
.dsse-act-pop-stream::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l3,rgba(15,17,21,.18));border-radius:3px}
/* The subagent's answer is Markdown, so it is drawn as structure: headings,
   lists, emphasis, quotes, rules and fenced code. Every node is a React element
   with text children -- there is no HTML string anywhere on this path. A
   paragraph keeps pre-wrap so a streamed half-line still breaks where the model
   broke it; a code block scrolls sideways instead of widening a 260-360px
   popover. */
.dsse-act-pop-prose{margin:0;min-width:0;color:var(--dsw-alias-label-primary,#0f1115);word-break:break-word;overflow-wrap:anywhere}
.dsse-act-pop-prose>*:first-child{margin-top:0}
.dsse-act-pop-prose>*:last-child{margin-bottom:0}
.dsse-act-pop-prose h4{margin:2px 0 4px;font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-act-pop-prose p{margin:0 0 6px;font-size:11.5px;line-height:1.55;white-space:pre-wrap}
.dsse-act-pop-prose ol,.dsse-act-pop-prose ul{margin:0 0 6px;padding-left:16px;font-size:11.5px;line-height:1.55}
.dsse-act-pop-prose li{margin:2px 0}
.dsse-act-pop-prose strong{font-weight:600}
.dsse-act-pop-prose em{font-style:italic}
.dsse-act-pop-prose code{font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:10.8px;padding:0 4px;border-radius:4px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07))}
.dsse-act-pop-prose blockquote{margin:0 0 6px;padding:2px 0 2px 8px;border-left:2px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-act-pop-prose blockquote p{margin:0}
.dsse-act-pop-prose hr{margin:4px 0;border:0;border-top:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07))}
.dsse-act-pop-code{margin:0 0 6px;padding:6px 8px;max-width:100%;min-width:0;box-sizing:border-box;overflow-x:auto;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:10.8px;line-height:1.5;white-space:pre;color:var(--dsw-alias-label-primary,#0f1115);background:var(--dsw-alias-bg-layer-2,#f6f7f9);border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));border-radius:6px}
.dsse-act-pop-caret{display:inline-block;width:5px;height:12px;margin-left:2px;vertical-align:-2px;background:var(--dsw-alias-state-business-primary,#2f4bd8);border-radius:1px;animation:dsse-act-blink 900ms steps(2) infinite}
@keyframes dsse-act-blink{0%,100%{opacity:1}50%{opacity:0}}
.dsse-act-pop-log{margin:0;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:10.8px;line-height:1.5;color:var(--dsw-alias-label-primary,#0f1115);white-space:pre-wrap;word-break:break-word}
.dsse-act-pop-empty{margin:0;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:11.5px}
.dsse-act-pop-follow{position:absolute;right:10px;bottom:8px;z-index:2;display:inline-grid;width:24px;height:24px;padding:0;place-items:center;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:999px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-state-business-primary,#2f4bd8);cursor:pointer;box-shadow:0 3px 10px rgba(15,17,21,.14)}
.dsse-act-pop-follow svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.dsse-act-pop-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:32px;padding:4px 8px 4px 10px;border-top:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));background:var(--dsw-alias-bg-layer-1,#fff);font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b92a1);font-variant-numeric:tabular-nums}
/* 两步停止：行内只在悬停或已武装时出现，浮层底栏常驻。 */
.dsse-act-kill{height:24px;min-width:24px;padding:0 6px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:11px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:4px;white-space:nowrap;transition:background-color 140ms,color 140ms}
.dsse-act-kill:hover{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 10%,transparent);color:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-act-kill[data-armed="true"]{background:var(--dsw-alias-state-error-primary,#c8322b);color:#fff;padding:0 8px}
.dsse-act-kill svg{width:11px;height:11px;fill:currentColor}
.dsse-act-row .dsse-act-kill{display:none}
.dsse-act-row:hover .dsse-act-kill,.dsse-act-row:focus-within .dsse-act-kill,.dsse-act-row .dsse-act-kill[data-armed="true"]{display:inline-flex}
/* 双层 reduced-motion：轨道环、雷达环、整行流光、聚光灯与卡片入场全部停用。 */
@media (prefers-reduced-motion: reduce){
  .dsse-act-ico[data-live="true"]::after,.dsse-act-pop-caret,.dsse-act-popover,.dsse-act-bg-fill::before{animation:none!important;transition-duration:0.001ms!important}
  .dsse-act-bg-fill{transition:none!important}
  .dsse-act-ico[data-live="true"]::after{border-color:var(--dsw-alias-state-business-primary,#2f4bd8);opacity:.7}
}
html[data-dsse-reduced-motion="true"] .dsse-act-ico[data-live="true"]::after,
html[data-dsse-reduced-motion="true"] .dsse-act-pop-caret,
html[data-dsse-reduced-motion="true"] .dsse-act-popover,
html[data-dsse-reduced-motion="true"] .dsse-act-bg-fill::before{animation:none!important;transition-duration:0.001ms!important}
html[data-dsse-reduced-motion="true"] .dsse-act-bg-fill{transition:none!important}
html[data-dsse-reduced-motion="true"] .dsse-act-ico[data-live="true"]::after{border-color:var(--dsw-alias-state-business-primary,#2f4bd8);opacity:.7}
/* The whole section tree still honours both switches: the act rules above name
   the few animations that carry state, and this is the blanket one. */
@media (prefers-reduced-motion: reduce){
  .dsse-sec,.dsse-sec *,.dsse-sec *::before,.dsse-sec *::after,.dsse-cap,.dsse-layer,.dsse-layer *,.dsse-layer *::before,.dsse-layer *::after,.dsse-suggest,.dsse-suggest *,.dsse-suggest *::before,.dsse-suggest *::after,.dsse-spark{animation-duration:0.001ms !important;animation-iteration-count:1 !important;transition-duration:0.001ms !important}
  .dsse-queue[data-pending="true"]::after,.dsse-queue[data-pending="true"] .dsse-count::after,.dsse-pill::after,.dsse-spark,.dsse-ripple{display:none !important}
  .dsse-row-menu,.dsse-qa-agent-grid,.dsse-files[data-open="true"] .dsse-group{animation:none !important}
}

/* ---- skill-evolve v2: propose button, diff review, skill popover ----
   Every colour is a host token with an explicit fallback, the accent is the
   business blue (never brand-text), and nothing here animates a layout
   property. The popover is a fixed layer with no portal, so nothing in its
   ancestor chain may gain containment -- the rules below only paint. */

.dsse-pill[data-clickable="true"]{cursor:pointer}
.dsse-pill[data-clickable="true"]:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:1px}
.dsse-pill[data-clickable="true"][aria-expanded="true"]{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 42%,transparent)}

.dsse-skill-pop{display:flex;flex-direction:column;max-height:min(420px,calc(100vh - 24px));box-sizing:border-box;animation-fill-mode:backwards}
.dsse-skill-counts{display:inline-flex;align-items:center;gap:4px;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b92a1);white-space:nowrap}
.dsse-skill-pop-head{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07))}
.dsse-skill-pop-title{min-width:0;flex:1 1 auto;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary,#0f1115);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-skill-pop-badges{display:flex;flex-wrap:wrap;gap:4px;margin-top:3px}
.dsse-skill-pop-body{min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:8px 10px;display:grid;gap:8px;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-skill-pop-desc{margin:0;color:var(--dsw-alias-label-secondary,#5b6270);overflow-wrap:anywhere}
.dsse-skill-pop-kv{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-variant-numeric:tabular-nums}
.dsse-skill-pop-k{color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-skill-pop-v{color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-skill-pop-chips{display:flex;flex-wrap:wrap;gap:4px}
.dsse-skill-pop-chip{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-secondary,#5b6270);font-size:10.5px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-skill-pop-foot{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-top:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07))}
.dsse-skill-pop-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsse-skill-pop-btn{height:24px;min-width:24px;padding:0 7px;display:inline-flex;align-items:center;justify-content:center;gap:4px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:11px;cursor:pointer;transition:background-color 140ms var(--dsse-ease-smooth,ease),color 140ms var(--dsse-ease-smooth,ease),border-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-skill-pop-btn svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.dsse-skill-pop-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-skill-pop-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}
.dsse-skill-pop-btn:disabled{opacity:.55;cursor:default}
.dsse-skill-pop-btn[aria-pressed="true"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 38%,transparent);color:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-skill-pop-btn[data-tone="danger"][aria-pressed="true"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 38%,transparent);color:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-skill-pop-note{width:100%;box-sizing:border-box;min-height:26px;padding:3px 6px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:6px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#0f1115);font:inherit;font-size:11px}
.dsse-skill-pop-note:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}
.dsse-skill-pop-msg{margin:0;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-skill-pop-msg[data-tone="error"]{color:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-skill-pop-empty{margin:0;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:11px}

.dsse-diff{margin:0;padding:6px 0;border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f6f7f9);max-width:100%;overflow-x:auto;font-family:var(--dsse-font-mono,var(--dsse-font-family,inherit));font-size:10.8px;line-height:1.5}
.dsse-diff-line{margin:0;padding:0 8px;white-space:pre;color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-diff-line[data-kind="add"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#1f7a4d) 14%,transparent);color:var(--dsw-alias-state-success-primary,#1f7a4d)}
.dsse-diff-line[data-kind="del"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 12%,transparent);color:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-diff-line[data-kind="hunk"]{color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-diff-empty{margin:0;color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:11px}
.dsse-dot[data-kind="applied"]{background:var(--dsw-alias-state-success-primary,#1f7a4d)}
.dsse-dot[data-kind="failed"]{background:var(--dsw-alias-state-error-primary,#c8322b)}

.dsse-qa-agent-propose{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-tertiary,#8b92a1);cursor:pointer;transition:color 140ms var(--dsse-ease-smooth,ease),background-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-qa-agent-propose svg{width:11px;height:11px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.dsse-qa-agent-propose:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-qa-agent-propose:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-1px}
.dsse-qa-agent-propose:disabled{opacity:.55;cursor:default}

/* ---- skill-evolve v2 Phase 2: source badges, cross-session card, archive ---- */
.dsse-src-badge{display:inline-flex;align-items:center;padding:0 5px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:10px;line-height:1.6;white-space:nowrap}
.dsse-src-badge[data-kind="aux-review"]{color:var(--dsw-alias-state-business-primary,#2f4bd8);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 32%,transparent)}
.dsse-src-badge[data-kind="panel"]{color:var(--dsw-alias-label-secondary,#5b6270)}

.dsse-xev{margin:0 0 10px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-xev-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dsse-xev-title{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-xev-verdict{font-size:11px;font-weight:500;color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-xev-verdict[data-tone="ok"]{color:var(--dsw-alias-state-success-primary,#1f7a4d)}
.dsse-xev-verdict[data-tone="danger"]{color:var(--dsw-alias-state-error-primary,#c8322b)}
.dsse-xev-verdict[data-tone="muted"]{color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-xev-meta{margin:4px 0 0;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-xev-list{display:grid;gap:4px;margin-top:6px}
.dsse-xev-item{display:flex;align-items:flex-start;gap:6px;min-width:0}
.dsse-xev-outcome{flex:0 0 auto;padding:0 5px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-tertiary,#8b92a1);font-size:10px;line-height:1.6;white-space:nowrap}
.dsse-xev-outcome[data-outcome="contradicted"],.dsse-xev-outcome[data-outcome="harmful"]{color:var(--dsw-alias-state-error-primary,#c8322b);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c8322b) 32%,transparent)}
.dsse-xev-outcome[data-outcome="supported"],.dsse-xev-outcome[data-outcome="helpful"]{color:var(--dsw-alias-state-success-primary,#1f7a4d);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#1f7a4d) 32%,transparent)}
.dsse-xev-quote{min-width:0;font-size:10.5px;line-height:1.5;color:var(--dsw-alias-label-secondary,#5b6270);overflow-wrap:anywhere}

.dsse-archive-open{display:inline-flex;align-items:center;gap:3px;height:22px;padding:0 6px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:10.5px;cursor:pointer;transition:background-color 140ms var(--dsse-ease-smooth,ease),color 140ms var(--dsse-ease-smooth,ease),border-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-archive-open svg{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.dsse-archive-open:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-archive-open:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}

/* ---- error banner with its retry ---- */
.dsse-err-row{display:flex;align-items:center;gap:8px;margin-top:8px}
.dsse-err-row .dsse-err{flex:1 1 auto;min-width:0}
.dsse-error-retry{flex:0 0 auto;height:24px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.12));border-radius:7px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:max(.82em,11px);cursor:pointer;transition:background-color 140ms var(--dsse-ease-smooth,ease),color 140ms var(--dsse-ease-smooth,ease),border-color 140ms var(--dsse-ease-smooth,ease)}
.dsse-error-retry:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-error-retry:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:-2px}


.dsse-arch-dialog{width:min(560px,calc(100vw - 32px));max-height:min(520px,calc(100vh - 32px))}
.dsse-arch{display:flex;flex-direction:column;gap:10px;min-height:0;overflow-y:auto;padding:12px 14px}
.dsse-arch-overview{display:flex;flex-direction:column;gap:4px}
.dsse-arch-counts{display:flex;flex-wrap:wrap;gap:6px}
.dsse-arch-count{padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-secondary,#5b6270);font-size:10.5px;white-space:nowrap}
.dsse-arch-meta{margin:0;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-arch-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsse-arch-hint{font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-arch-preview{padding:8px 10px;border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));border-radius:8px;background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
.dsse-arch-preview-title{margin:0 0 4px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-arch-preview-line{margin:0;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-primary,#0f1115);overflow-wrap:anywhere}
.dsse-arch-empty{margin:0;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-arch-list{display:grid;gap:6px}
.dsse-arch-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff)}
.dsse-arch-row-main{display:flex;flex-direction:column;gap:2px;min-width:0}
.dsse-arch-name{font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-primary,#0f1115);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-arch-desc{font-size:10.5px;color:var(--dsw-alias-label-secondary,#5b6270);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-arch-sub{font-size:10px;color:var(--dsw-alias-label-tertiary,#8b92a1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsse-arch-msg{margin:0;font-size:10.5px;color:var(--dsw-alias-label-tertiary,#8b92a1)}
.dsse-arch-msg[data-tone="error"]{color:var(--dsw-alias-state-error-primary,#c8322b)}


/* ---- DSH 0.3.0+ native session-panel sections ---- */
.dsse-sec{display:flex;flex-direction:column;gap:6px;min-width:0;color:var(--dsw-alias-label-primary,#0f1115);font-family:var(--dsse-font-family,inherit);font-size:var(--dsse-font-size,inherit);line-height:var(--dsse-line-height,inherit)}
.dsse-sec-actions{display:inline-flex;align-items:center;gap:4px;min-width:0}
.dsse-sec .dsse-icon-btn{width:24px;height:24px;border-radius:6px}
.dsse-cap{position:relative;display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.11));border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,#5b6270);font:inherit;font-size:max(.8em,11.5px);cursor:pointer;overflow:hidden;transition:background-color 140ms var(--dsse-ease-smooth,ease),color 140ms var(--dsse-ease-smooth,ease),border-color 140ms var(--dsse-ease-smooth,ease),transform 120ms var(--dsse-ease-spring,ease)}
.dsse-cap:hover{background:var(--dsw-alias-bg-layer-2,rgba(15,17,21,.06));color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-cap:active{transform:scale(0.95)}
.dsse-cap[data-pending="true"]{background:var(--dsw-alias-state-business-tertiary,rgba(77,107,254,.10));border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 38%,transparent);color:var(--dsw-alias-state-business-primary,#2f4bd8)}
.dsse-cap[data-pending="true"]::after{content:"";position:absolute;inset:0;width:44%;background:linear-gradient(105deg,transparent,var(--dsw-alias-bg-layer-1,rgba(255,255,255,.55)),transparent);opacity:.45;transform:translateX(-180%) skewX(-18deg);animation:dsse-btn-sheen 4.8s ease-in-out infinite;pointer-events:none}
.dsse-cap[data-pending="true"] .dsse-count::after{content:"";position:absolute;inset:0;border-radius:inherit;border:1px solid var(--dsw-alias-state-business-primary,#2f4bd8);opacity:0;animation:dsse-ping 2.8s cubic-bezier(0,0,.2,1) infinite}
.dsse-skills-empty{width:100%;min-height:28px;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#8b92a1);font:inherit;text-align:start;cursor:pointer}
.dsse-skills-empty:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9);color:var(--dsw-alias-label-primary,#0f1115)}
/* 目录菜单跟着徽标组一起贴右：它自己再写一次 margin-left:auto 会把「本地」
   胶囊孤立在行中间。宿主 contextMenu.button 自带硬边框，与上方无边框的图标
   按钮不是一套东西，这里按图标按钮的样子重画。 */
.dsse-git-menu{margin-left:0;flex:0 0 auto;display:inline-flex;align-items:center}
.dsse-git-menu button{min-width:22px;height:22px;padding:0 4px;border-color:transparent;background:transparent;border-radius:6px;box-shadow:none;color:var(--dsw-alias-label-secondary,#5b6270)}
.dsse-git-menu button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(15,17,21,.06));color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-sub-reasoning{border-left:2px solid var(--dsw-alias-border-l2,rgba(15,17,21,.16));padding-left:8px;color:var(--dsw-alias-label-tertiary,#8b92a1);overflow-wrap:anywhere;white-space:pre-wrap}
.dsse-sub-prose{min-width:0;overflow-wrap:anywhere}
.dsse-act-pop-command{display:block;max-width:100%;overflow-x:auto;font-family:var(--dsse-font-mono,ui-monospace,monospace);font-size:11px;line-height:1.45;color:var(--dsw-alias-label-secondary,#5b6270);white-space:pre-wrap;overflow-wrap:anywhere}
@media (prefers-reduced-motion: reduce){
  .dsse-cap[data-pending="true"]::after,.dsse-cap[data-pending="true"] .dsse-count::after{animation:none !important;display:none !important}
}
html[data-dsse-reduced-motion="true"] .dsse-cap[data-pending="true"]::after,html[data-dsse-reduced-motion="true"] .dsse-cap[data-pending="true"] .dsse-count::after{animation:none !important;display:none !important}
html[data-dsse-reduced-motion="true"] .dsse-act-popover,html[data-dsse-reduced-motion="true"] .dsse-skill-pop{animation:none!important;transition-duration:0.001ms!important}
@media (prefers-reduced-motion: reduce){.dsse-act-popover,.dsse-skill-pop{animation:none!important;transition-duration:0.001ms!important}}

/* ---- workbench: one light surface, its own control bar ---- */
.dsse-wb-surface{position:relative;padding:0;background:transparent;border:0;box-shadow:none;border-radius:0}
.dsse-wb-bar{display:flex;align-items:center;gap:6px;min-height:28px;min-width:0}
.dsse-wb-bar .dsse-top-seg{flex:1 1 auto;min-width:0;height:26px}
.dsse-wb-tools{display:inline-flex;align-items:center;gap:2px;flex:0 0 auto}
.dsse-wb-surface .dsse-morph{margin-top:6px}
/* 6px 边距 + 1px 发丝线 + 6px 内边距 = 12px；叠加默认的 7px+7px 会留出 20px 空洞。 */
.dsse-wb-surface .dsse-git{margin-top:0;padding-top:6px}
/* 卡片底是 bg-layer-1，Git 首行的「本地」胶囊再用同一层就糊成一片。 */
.dsse-wb-surface .dsse-git-pill[data-tone="neutral"]{background:var(--dsw-alias-bg-layer-2,#f6f7f9)}
/* ---- read-only title badges, the host's own 16px pill ---- */
.dsse-sec-badge{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-width:16px;height:16px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(15,17,21,.06));color:var(--dsw-alias-label-secondary,#5b6270);font-size:11px;font-weight:500;font-variant-numeric:tabular-nums;line-height:16px}
/* ---- body footers: fold bar on the left, archive box on the right ---- */
.dsse-sec-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;padding-top:2px;min-width:0}
.dsse-sec-foot-spacer{flex:1 1 auto}
.dsse-fold-bar{display:inline-flex;align-items:center;gap:4px;padding:2px 0;border:0;border-radius:var(--dsw-radius-xs,4px);background:transparent;color:var(--dsw-alias-label-tertiary,#8b92a1);font:inherit;font-size:12px;cursor:pointer;transition:color 140ms var(--dsse-ease-smooth,ease)}
.dsse-fold-bar:hover{color:var(--dsw-alias-label-primary,#0f1115)}
.dsse-fold-bar:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f4bd8);outline-offset:2px}
.dsse-fold-bar-icon{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px}
.dsse-fold-bar-icon .dsse-icon{width:14px;height:14px;transition:transform 200ms var(--dsse-ease-spring,ease)}
.dsse-sec-foot .dsse-archive-open{margin-left:auto}
/* ---- third-party context sections: compact height, never hidden ---- */
[data-session-panel-section="dsh-context"] > div:last-child,
[data-session-panel-section^="claude-style-"] > div:last-child {
  max-height: 180px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
[data-session-panel-section="dsh-context"] > div:last-child::-webkit-scrollbar,
[data-session-panel-section^="claude-style-"] > div:last-child::-webkit-scrollbar{width:5px}
[data-session-panel-section="dsh-context"] > div:last-child::-webkit-scrollbar-thumb,
[data-session-panel-section^="claude-style-"] > div:last-child::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l3,rgba(15,17,21,.18));border-radius:3px}

/* ==========================================================================
   The host's panel is the card flow. There is no inner card any more: the
   native section element is the card, ours and every third-party one alike, so
   the title row and the body share one surface and one spotlight.
   ========================================================================== */
[data-session-panel]{display:flex;flex-direction:column;gap:8px}
[data-session-panel="docked"]{background:transparent;box-shadow:none;border-radius:0;padding:2px calc(6px - var(--dsh-scrollbar-width,0px)) 8px 2px}
[data-session-panel="overlay"]{background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#f6f7f9) 94%,transparent);backdrop-filter:blur(12px);padding:8px calc(8px - 2px - var(--dsh-scrollbar-width,0px)) 8px 8px}
/* A backdrop-filter is a containing block for every position:fixed descendant,
   and the Git card's four dialogs are fixed layers with no portal. While one is
   mounted the frosted plate steps aside, so the dialog stays on the viewport. */
[data-session-panel="overlay"]:has(.dsse-git-layer){backdrop-filter:none}
/* No display here on purpose: the host's own :has() rule hides a section whose
   body rendered nothing, and writing display would bring every empty section
   back. */
[data-session-panel] > [data-session-panel-section]{margin:0!important;padding:0!important;border:1px solid var(--dsw-alias-border-l2,rgba(15,17,21,.1))!important;border-radius:11px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 2px 8px rgba(15,17,21,.04);overflow:hidden;position:relative;box-sizing:border-box;flex:0 0 auto;animation:dsse-card-enter 280ms var(--dsse-ease-out,ease-out) backwards;transition:border-color 200ms var(--dsse-ease-smooth,ease),box-shadow 200ms var(--dsse-ease-smooth,ease),transform 200ms var(--dsse-ease-out,ease-out)}
[data-session-panel] > [data-session-panel-section]:hover{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 38%,var(--dsw-alias-border-l2,rgba(15,17,21,.14)))!important;box-shadow:0 6px 18px rgba(15,17,21,.08);transform:translateY(-1px)}
/* A non-none transform is the containing block of every position:fixed
   descendant, and the Git card's four dialogs are fixed layers with no portal.
   While one is mounted the section keeps its brand border and its shadow, and
   gives up only the lift -- and it gives the lift up at once. The base rule
   declares a 200ms transform transition, so without cancelling it here the
   value would interpolate out of translateY(-1px) and for that whole 200ms the
   section would still be the containing block: the dialog would flash clipped
   and offset. The unhovered guard is the one that cancels the transition --
   it outranks the base rule whether or not the pointer is over the section, so
   it also covers the pointer leaving while the dialog stays open -- and the
   hover rule below only has to name the transform. The host's own
   empty-section rule already needs :has, so this cannot be the one thing that
   fails. */
[data-session-panel] > [data-session-panel-section]:has(.dsse-git-layer){overflow:visible;transform:none;transition:none}
[data-session-panel] > [data-session-panel-section]:has(.dsse-git-layer):hover{transform:none}
/* The spotlight is the section's own ::before, which the host leaves free --
   its drop indicator is on ::after. */
[data-session-panel] > [data-session-panel-section]::before{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:1;background:radial-gradient(240px circle at var(--dsse-mx,50%) var(--dsse-my,50%),color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f4bd8) 14%,transparent),transparent 68%);opacity:0;transition:opacity 220ms var(--dsse-ease-smooth,ease)}
[data-session-panel] > [data-session-panel-section]:hover::before{opacity:1}
[data-session-panel] > [data-session-panel-section] > *{position:relative;z-index:2}
/* An overflow:hidden card would clip the host's drop line, so a section being
   dragged over opens up and the line lands in the middle of the 8px gap. */
[data-session-panel] > [data-session-panel-section][data-drop-target]{overflow:visible}
[data-session-panel] > [data-session-panel-section][data-drop-target="before"]::after{top:-5px;z-index:4}
[data-session-panel] > [data-session-panel-section][data-drop-target="after"]::after{bottom:-5px;z-index:4}
[data-session-panel] > [data-session-panel-section] > div:first-child{padding:6px 10px;min-height:30px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(15,17,21,.07));border-radius:10px 10px 0 0}
[data-session-panel] > [data-session-panel-section][data-section-collapsed] > div:first-child{border-bottom-color:transparent;border-radius:10px}
[data-session-panel] > [data-session-panel-section] > div:last-child{padding:6px 8px;box-sizing:border-box}
/* 双层 reduced-motion：整卡入场、上浮与聚光灯全部停用。 */
@media (prefers-reduced-motion: reduce){
  [data-session-panel] > [data-session-panel-section]{animation:none!important;transform:none!important;transition:none!important}
  [data-session-panel] > [data-session-panel-section]::before{display:none!important}
}
html[data-dsse-reduced-motion="true"] [data-session-panel] > [data-session-panel-section]{animation:none!important;transform:none!important;transition:none!important}
html[data-dsse-reduced-motion="true"] [data-session-panel] > [data-session-panel-section]::before{display:none!important}

`
    let typographyObserver = null
    let typographyContent = null

    function typographyChanged(mutations) {
      if (!Array.isArray(mutations)) return true
      for (const mutation of mutations) {
        if (mutation.type === 'attributes') return true
        const nodes = [...(mutation.addedNodes ?? []), ...(mutation.removedNodes ?? [])]
        for (const node of nodes) {
          if (typeof node?.matches === 'function' && node.matches('code, pre')) return true
          if (typeof node?.querySelector === 'function' && node.querySelector('code, pre')) return true
        }
      }
      return false
    }

    function observeTypography(content) {
      if (typographyObserver === null) return
      typographyObserver.disconnect()
      typographyContent = content
      const options = { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-font'] }
      if (document.documentElement) typographyObserver.observe(document.documentElement, options)
      if (document.body) typographyObserver.observe(document.body, options)
      if (content) typographyObserver.observe(content, { ...options, childList: true, subtree: true })
    }

    function syncHostTypography() {
      if (typeof document === 'undefined' || !document.documentElement) return
      const content = document.querySelector('[data-conversation-content]')
      if (typographyObserver !== null && content !== typographyContent) observeTypography(content)
      if (!content) return
      const style = getComputedStyle(content)
      const code = typeof content.querySelector === 'function' ? content.querySelector('code, pre') : null
      const codeStyle = code ? getComputedStyle(code) : style
      const rootStyle = document.documentElement.style
      const publish = (name, value) => {
        if (value && rootStyle.getPropertyValue(name) !== value) rootStyle.setProperty(name, value)
      }
      publish('--dsse-font-family', style.fontFamily)
      publish('--dsse-font-size', style.fontSize)
      publish('--dsse-line-height', style.lineHeight)
      publish('--dsse-font-mono', codeStyle.fontFamily)
    }

    function ensureHostTypography() {
      syncHostTypography()
      if (typographyObserver !== null || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
      typographyObserver = new MutationObserver((mutations) => {
        if (typographyChanged(mutations)) syncHostTypography()
      })
      observeTypography(document.querySelector('[data-conversation-content]'))
    }

    function stopHostTypography() {
      typographyObserver?.disconnect()
      typographyObserver = null
      typographyContent = null
      if (typeof document === 'undefined' || !document.documentElement) return
      const style = document.documentElement.style
      style.removeProperty('--dsse-font-family')
      style.removeProperty('--dsse-font-size')
      style.removeProperty('--dsse-line-height')
      style.removeProperty('--dsse-font-mono')
    }

    /** Inject the stylesheet once per page, not once per render. */
    function ensureStyle() {
      if (typeof document === "undefined") return
      ensureHostTypography()
      if (document.getElementById(`${NS}:style`) !== null) return
      const node = document.createElement("style")
      node.id = `${NS}:style`
      node.textContent = CSS
      document.head.appendChild(node)
    }

    /**
     * Which session the cards are describing.
     *
     * The toggle sits in a session-scoped slot and therefore knows the session
     * id, while the card column is mounted in a root-scope overlay and does not.
     * This module-level value bridges the two: the toggle publishes, the column
     * subscribes. It is a plain variable rather than state because the column
     * re-reads it on every fetch, and a stale id would only cost one discarded
     * response.
     */
    const bridge = { sessionId: "", listeners: new Set(), actions: undefined, gates: undefined, notify: undefined }

    /**
     * Where output-file rows ask for a preview.
     *
     * The overlay runs in root scope and cannot reach a session-scoped service,
     * so `apply` publishes the sidebar here once (and only if the Host has one).
     * It stays `undefined` on a Host without `sidebarRight`, which is what makes
     * the rows plain text instead of buttons that do nothing.
     *
     * @type {((address: string) => void) | undefined}
     */
    let openResource = undefined

    /**
     * Whether this Host can render one right-sidebar tab kind.
     *
     * The Host's own forge plugin registers `forge-changes`, the tab that shows
     * a checkout's local diff. A Git card row should open *that* rather than a
     * plain file preview — the preview shows the current text and hides exactly
     * what changed — but the tab is an optional bundle, so the answer has to be
     * asked for, not assumed. `undefined` means "this host has no tab registry
     * to ask", which is the case a bare profile presents; the card then attempts
     * the diff and falls back when the open throws.
     *
     * Deliberately not in `inject`: a host without `sidebarRightTabs` still has a
     * right sidebar, and making the registry mandatory would take the whole
     * bundle down on the profile that lacks the forge bundle.
     *
     * @type {((kind: string) => boolean) | undefined}
     */
    let hasSidebarTab = undefined

    /**
     * Where a shortcut of kind `web` asks the host to open a tab.
     *
     * Published the same way as {@link openResource}, because opening the in-app
     * browser is a sidebar service and the card is in root scope. Stays
     * `undefined` on a host without the service, which is what makes `web`
     * shortcuts fall back to a plain tab.
     *
     * @type {((url: string) => void) | undefined}
     */
    let openBrowserTab = undefined

    /**
     * Publish a change to everything drawing the cards.
     *
     * @param {() => void} listener - a subscriber.
     * @returns {() => void} the unsubscribe function.
     */
    function subscribe(listener) {
      bridge.listeners.add(listener)
      return () => bridge.listeners.delete(listener)
    }

    /** Notify subscribers that the panel state moved. */
    function notify() {
      for (const listener of bridge.listeners) listener()
    }

    /**
     * Cap the summary and fade only the part that is actually hidden.
     *
     * The cap is unconditional — it is the height budget the header was sized
     * against. The gradient is not: a two-line summary is shorter than the 34px
     * mask, so drawing it unconditionally washes out text that was never
     * truncated. Whether there is more to see is a layout fact, so it is measured
     * after paint rather than assumed.
     *
     * `expanded` lifts the cap; it arrives as a prop because the card, not this
     * box, is what the pointer and the click land on.
     *
     * Growth is not animated. The uncapped height is only known to layout and
     * `max-height` cannot be transitioned to `none`; the usual dodge — a sentinel
     * like `max-height:200em` — makes the duration proportional to how much text
     * happens to be hidden, so a two-line overrun snaps while a forty-line one
     * crawls. Instant is the honest version of "it grew".
     */
    function Clip(props) {
      const ref = React.useRef(null)
      const [overflowing, setOverflowing] = React.useState(false)
      const expanded = props.expanded === true
      const prevExpanded = React.useRef(expanded)
      const prevHeight = React.useRef(0)
      const animRef = React.useRef(null)
      // Measure before paint, not after. A passive effect runs after the browser has
      // already painted the frame, so a clipped summary would show one frame with
      // its text cut and no fade over it — a visible flicker on every first render.
      // The fallback exists for renderers with no layout phase (the test harness,
      // and any environment that only implements the passive hook).
      const useLayout = typeof React.useLayoutEffect === 'function' ? React.useLayoutEffect : React.useEffect
      useLayout(() => {
        const node = ref.current
        if (node !== null) animRef.current?.cancel?.()
        if (expanded === false && node !== null) {
          const hidden = node.scrollHeight > node.clientHeight + 1
          setOverflowing(hidden)
          if (props.onClipped !== undefined) props.onClipped(hidden)
        }
        if (node !== null) {
          const didToggle = prevExpanded.current !== expanded
          const startH = prevHeight.current
          const endH = typeof node.offsetHeight === 'number' ? node.offsetHeight : 0
          prevExpanded.current = expanded
          if (didToggle === true && startH > 0 && endH > 0 && startH !== endH && reducedMotion() === false && typeof node.animate === 'function') {
            try {
              const anim = node.animate(
                [{ maxHeight: `${startH}px`, opacity: 0.94 }, { maxHeight: `${endH}px`, opacity: 1 }],
                { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
              )
              animRef.current = anim
              if (anim && typeof anim.finished?.then === 'function') {
                anim.finished.then(() => { if (animRef.current === anim) animRef.current = null }, () => { if (animRef.current === anim) animRef.current = null })
              }
            } catch {}
          }
          if (endH > 0) prevHeight.current = endH
        }
      })
      React.useEffect(() => () => { animRef.current?.cancel?.() }, [])
      return jsx('div', {
        className: 'dsse-clip',
        'data-clipped': overflowing === true ? 'true' : 'false',
        'data-expanded': expanded === true ? 'true' : 'false',
        children: jsx('p', { ref, className: 'dsse-text dsse-tiny', title: props.title, children: props.text }),
      })
    }

    /**
     * The previous turn, written into the column's header instead of a card.
     *
     * It is the same summary the 上一轮 card used to draw, minus the card: the
     * title and the three counts (calls, commands, files) are gone because they
     * answered "how much did that turn cost", and the header answers "what
     * happened". What is left is one quiet line saying how fresh the telling is,
     * then the telling itself.
     *
     * The fade and the click are the same contract the card had, so the reader
     * does not have to learn a second one: nothing hidden means nothing to
     * click, and the block only takes a tab stop when there is something to
     * reveal.
     *
     * @param {object} props - injected props.
     * @returns {object} the element.
     */
    function Recap(props) {
      const ago = typeof props.ago === "string" ? props.ago : ""
      const detail = typeof props.detail === "string" ? props.detail : ""
      const expanded = props.expanded === true
      const interactive = typeof props.onClick === "function" && props.clickable === true
      return jsxs('div', {
        className: 'dsse-recap',
        'data-clickable': interactive === true ? 'true' : 'false',
        'data-expanded': expanded === true ? 'true' : 'false',
        // What the badge says, and whether it is drawn at all. The card this
        // replaces carried the same two facts; only the box around them moved.
        'data-hint': props.hint === undefined ? 'false' : 'true',
        onMouseEnter: typeof props.onMouseEnter === 'function' ? props.onMouseEnter : undefined,
        onMouseLeave: typeof props.onMouseLeave === 'function' ? props.onMouseLeave : undefined,
        onClick: interactive === true ? props.onClick : undefined,
        onKeyDown: interactive === false
          ? undefined
          : (event) => {
              if (event === null || event === undefined) return
              if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return
              if (typeof event.preventDefault === 'function') event.preventDefault()
              props.onClick()
            },
        tabIndex: interactive === true ? 0 : undefined,
        role: interactive === true ? 'button' : undefined,
        'aria-expanded': interactive === true ? expanded : undefined,
        'aria-label': interactive === true ? props.hint : undefined,
        children: [
          // Only dated when there is something dated. A failed summary has no
          // time, and inventing one would invite the reader to wait for a retry
          // that is never scheduled.
          ago === ''
            ? null
            : jsxs('p', {
                className: 'dsse-recap-when',
                children: [
                  jsx('span', { className: 'dsse-recap-dot', 'aria-hidden': 'true' }),
                  jsx('span', { title: props.stamp, children: `更新于 ${ago}` }),
                ],
              }),
          jsx(Clip, {
            text: props.text,
            title: detail === '' ? undefined : detail,
            expanded,
            onClipped: props.onClipped,
          }),
        ],
      })
    }

    function Icon(props) {
      if (props.name === 'close') return jsx('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: jsx('path', { d: 'M6 6l12 12M18 6L6 18' }) })
      if (props.name === 'check') return jsx('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: jsx('path', { d: 'M5 12l5 5L20 7' }) })
      if (props.name === 'settings') return jsxs('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: [jsx('circle', { cx: '12', cy: '12', r: '3' }), jsx('path', { d: 'M19 12a7 7 0 00-.1-1l2-1.5-2-3.4-2.4 1a7 7 0 00-1.7-1L14.5 3h-5L9 6a7 7 0 00-1.7 1l-2.4-1-2 3.4 2 1.5a7 7 0 000 2l-2 1.5 2 3.4 2.4-1a7 7 0 001.7 1l.5 3.1h5l.5-3.1a7 7 0 001.7-1l2.4 1 2-3.4-2-1.5a7 7 0 00.1-1z' })] })
      // A cover with a spine. The cover alone is a rounded rectangle at 17px, which
      // reads as a missing glyph rather than a book; the spine is what makes it one.
      if (props.name === 'skill') return jsxs('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: [jsx('path', { d: 'M4 5.5A2.5 2.5 0 016.5 3H20v15H6.5A2.5 2.5 0 004 20.5v-15z' }), jsx('path', { d: 'M8 3v15' })] })
      if (props.name === 'mcp') return jsxs('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: [jsx('path', { d: 'M9 3v5M15 3v5' }), jsx('path', { d: 'M6 8h12v4a6 6 0 01-12 0V8z' }), jsx('path', { d: 'M12 18v3' })] })
      if (props.name === 'collapse') return jsx('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: jsx('path', { d: props.side === 'right' ? 'M9 6l6 6-6 6' : 'M15 6l-6 6 6 6' }) })
      // The round button in the middle of a card's bottom edge. Drawn as one
      // chevron rather than a glyph turned by a `transform`: inside a round badge a
      // rotated shape reads as a spinner caught mid-animation. The direction is the
      // promise about what the click does — down means there is more below, up means
      // the card is already open and the click puts it back.
      // Two offset rectangles, the back one clipped at the top-left so the pair
      // reads as a copy rather than as a grid or a window. Drawn at the same
      // stroke weight as the rest of the set so a 14px button does not look
      // heavier than the 17px icons beside it.
      if (props.name === 'copy') return jsxs('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: [jsx('rect', { x: '9', y: '9', width: '11', height: '11', rx: '2.5' }), jsx('path', { d: 'M15 5.5A2.5 2.5 0 0012.5 3H6.5A2.5 2.5 0 004 5.5v6A2.5 2.5 0 006.5 14' })] })
      if (props.name === 'chevron') return jsx('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: jsx('path', { d: props.up === true ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6' }) })
      // A screen with a trace on it, not a star. The star was the panel's mark when
      // the panel held one card per skill; now it holds the turn, the files and the
      // queue, and the glyph has to say "something is being watched here" rather than
      // "skills". The trace is what makes the rectangle a monitor and not a window.
      if (props.name === 'monitor') return jsxs('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: [jsx('rect', { x: '2.5', y: '4', width: '19', height: '16', rx: '3.2' }), jsx('path', { d: 'M6.2 13h2.6l1.6-4 2.6 7.5 1.6-3.5h2.8' })] })
      return jsxs('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: [jsx('path', { d: 'M12 3l1.5 5.5L19 10l-5.5 1.5L12 17l-1.5-5.5L5 10l5.5-1.5L12 3z' }), jsx('path', { d: 'M18.5 15l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7.7-2.3z' })] })
    }

/**
 * The 94 icons a shortcut may choose from.
 *
 * The names are the same list the store validates against
 * (`packages/ui-evolve/lib/quick-actions.js`), and the paths are lifted verbatim
 * from the prototype in `docs/prototypes/30-quick-actions.html` -- the same source
 * the store's name list came from, so a name cannot end up in one and not the
 * other. A single `path` each, 24x24, stroke-only, so one helper draws them all.
 */
const QUICK_ICON_PATHS = Object.freeze({
  'check': 'M20 6L9 17l-5-5', 'x': 'M18 6L6 18M6 6l12 12', 'plus': 'M12 5v14M5 12h14',
  'minus': 'M5 12h14', 'search': 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-3.5-3.5', 'refresh': 'M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6',
  'settings': 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z', 'copy': 'M9 9h10v10H9zM5 15V5h10', 'trash': 'M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13',
  'edit': 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z', 'wand': 'M15 4l1.5 1.5M19 8l1.5 1.5M4 20l10-10M13 5l6 6', 'scissors': 'M6 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM6 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7.5 8.5L20 19M7.5 15.5L20 5',
  'link': 'M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1', 'clipboard': 'M9 4h6v3H9zM6 5h3M15 5h3v15H6V5', 'clipboard-check': 'M9 4h6v3H9zM6 5h3M15 5h3v15H6V5M9 13l2 2 4-4',
  'file': 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5', 'file-plus': 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 12v5M9.5 14.5h5', 'folder': 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  'folder-open': 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3zM3 10h18l-2 9H5z', 'book': 'M4 5a2 2 0 0 1 2-2h13v18H6a2 2 0 0 1-2-2zM8 7h7M8 11h7', 'notebook': 'M6 3h13v18H6zM9 3v18M4 7h2M4 12h2M4 17h2',
  'save': 'M5 3h11l3 3v15H5zM8 3v6h7V3M8 15h8', 'download': 'M12 3v12M7 11l5 5 5-5M4 20h16', 'upload': 'M12 17V5M7 9l5-5 5 5M4 20h16',
  'archive': 'M3 5h18v4H3zM5 9v10h14V9M10 13h4', 'terminal': 'M3 4h18v16H3zM7 9l3 3-3 3M13 15h4', 'code': 'M8 8l-4 4 4 4M16 8l4 4-4 4',
  'braces': 'M9 4H7a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h2M15 4h2a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-2', 'git-branch': 'M6 4v10a4 4 0 0 0 4 4h6M6 20a2 2 0 1 0 0-.01M18 4a2 2 0 1 0 0 .01M16 18a2 2 0 1 0 0 .01M6 6a2 2 0 1 0 0-.01', 'git-merge': 'M6 21V3M6 12h5a5 5 0 0 0 5-5V4M18 21a2 2 0 1 0 0 .01M16 6a2 2 0 1 0 0 .01',
  'commit': 'M12 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM3 7h6M15 7h6', 'bug': 'M8 8a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0zM8 11H5M8 14H5M16 11h3M16 14h3M9 5L7.5 3M15 5l1.5-2', 'test-tube': 'M9 3h6M10 3v13a2 2 0 0 0 4 0V3M8 11h8',
  'package': 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5', 'rocket': 'M12 3c3 2 5 5.5 5 9l-5 5-5-5c0-3.5 2-7 5-9zM9 17l-2 4 4-1M15 17l2 4-4-1M12 10a1 1 0 1 0 0-.01', 'wrench': 'M15 3a5 5 0 0 0-4 8L4 18l2 2 7-7a5 5 0 0 0 8-4l-3 3-2-2z',
  'hammer': 'M14 4l6 6-3 3-6-6zM11 7L3 15l6 6 8-8M9 13l2 2', 'database': 'M12 3c4 0 7 1.3 7 3s-3 3-7 3-7-1.3-7-3 3-3 7-3zM5 6v12c0 1.7 3 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3 3 7 3s7-1.3 7-3', 'server': 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  'cloud': 'M7 18a4 4 0 0 1 0-8 6 6 0 0 1 11.5 1.5A3.5 3.5 0 0 1 18 18z', 'cpu': 'M8 8h8v8H8zM5 5h14v14H5zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3', 'globe': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18',
  'compass': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM15.5 8.5l-2 5-5 2 2-5z', 'map': 'M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14', 'location': 'M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11zM12 10a1.5 1.5 0 1 0 0-.01',
  'home': 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z', 'building': 'M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 9h4a1 1 0 0 1 1 1v11M8 8h3M8 12h3M8 16h3M18 13h.01M18 17h.01', 'monitor': 'M3 5h18v11H3zM9 20h6M12 16v4',
  'smartphone': 'M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18h2', 'wifi': 'M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8.5 15.5a6 6 0 0 1 7 0M12 19h.01', 'shield': 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z',
  'lock': 'M6 11h12v10H6zM9 11V7a3 3 0 0 1 6 0v4', 'key': 'M15 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM11 12H3M6 12v3M9 12v2', 'mail': 'M3 6h18v12H3zM3 7l9 6 9-6',
  'chat': 'M4 5h16v11H9l-5 4zM8 9h8M8 12h5', 'users': 'M9 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM3 20v-1a5 5 0 0 1 5-4h2a5 5 0 0 1 5 4v1M16 5a3 3 0 0 1 0 6M18 20v-1a5 5 0 0 0-3-4', 'user': 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21v-1a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v1',
  'bell': 'M6 9a6 6 0 0 1 12 0v6l2 3H4l2-3zM10 20a2 2 0 0 0 4 0', 'camera': 'M3 7h4l2-2h6l2 2h4v12H3zM12 9a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z', 'image': 'M3 5h18v14H3zM8 10a1.5 1.5 0 1 0 0-.01M3 16l5-4 4 3 3-2 6 4',
  'music': 'M9 18V6l10-2v12M9 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM19 16a2 2 0 1 1-4 0 2 2 0 0 1 4 0z', 'video': 'M3 6h13v12H3zM16 10l5-3v10l-5-3', 'mic': 'M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  'speaker': 'M4 9h4l5-4v14l-5-4H4zM17 9a4 4 0 0 1 0 6', 'mic-off': 'M9 9v3a3 3 0 0 0 5 2M12 3a3 3 0 0 1 3 3v1M5 11a7 7 0 0 0 11 5M12 18v3M4 4l16 16', 'chart-bar': 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  'chart-line': 'M4 17l5-5 4 3 7-8M2 20h20', 'chart-pie': 'M12 3a9 9 0 1 0 9 9h-9zM12 3v9h9', 'trending': 'M3 17l6-6 4 4 8-8M15 7h6v6',
  'list': 'M8 6h13M8 12h13M8 18h13M4 6h.01M4 12h.01M4 18h.01', 'grid': 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', 'layout': 'M3 4h18v16H3zM3 10h18M10 10v10',
  'table': 'M3 4h18v16H3zM3 9h18M9 9v11M15 9v11', 'tag': 'M3 12V4h8l9 9-8 8zM7.5 8a1 1 0 1 0 0-.01', 'bookmark': 'M6 3h12v18l-6-4-6 4z',
  'flag': 'M5 21V3M5 4h11l-1.5 4L16 12H5', 'star': 'M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6-5.3-3-5.3 3 1.1-6L3.4 9.4l6-.8z', 'heart': 'M12 20s-7-4.5-7-9.5A3.5 3.5 0 0 1 12 7a3.5 3.5 0 0 1 7 3.5C19 15.5 12 20 12 20z',
  'zap': 'M13 3L4 14h6l-1 7 9-11h-6z', 'flame': 'M12 21c4 0 6-2.6 6-6 0-4-6-12-6-12S6 11 6 15c0 3.4 2 6 6 6zM12 21c-1.7 0-2.6-1.3-2.6-2.6 0-1.6 2.6-4.4 2.6-4.4s2.6 2.8 2.6 4.4c0 1.3-.9 2.6-2.6 2.6z', 'bulb': 'M9 18h6M10 21h4M12 3a6 6 0 0 1 3.5 10.9V16h-7v-2.1A6 6 0 0 1 12 3z',
  'target': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2z', 'info': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 8h.01', 'help': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.4v.3M12 17h.01',
  'warning': 'M12 3L2 20h20zM12 9v5M12 17h.01', 'clock': 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2', 'calendar': 'M3 6h18v15H3zM3 11h18M8 3v4M16 3v4',
  'play': 'M7 4l12 8-12 8z', 'pause': 'M8 4h3v16H8zM14 4h3v16h-3z', 'stop': 'M6 6h12v12H6z',
  'send': 'M21 3L3 10l7 3 3 7zM21 3l-9 13', 'truck': 'M3 6h11v10H3zM14 9h4l3 3v4h-7zM6 20a1.5 1.5 0 1 0 0-.01M18 20a1.5 1.5 0 1 0 0-.01', 'box': 'M3 8l9-4 9 4v8l-9 4-9-4zM3 8l9 4 9-4M12 12v8',
  'graduation': 'M2 9l10-5 10 5-10 5zM6 11.5V17c0 1.5 3 3 6 3s6-1.5 6-3v-5.5M22 9v6',
})

/** Which colour each kind of shortcut is drawn in, for global entries only. */
const QUICK_PALETTE = Object.freeze({
  command: { ink: '#3B5BDB', tint: 'rgba(59,91,219,.18)' },
  web: { ink: '#0C8599', tint: 'rgba(12,133,153,.18)' },
  prompt: { ink: '#B4740E', tint: 'rgba(180,116,14,.18)' },
})

const QUICK_KIND_LABELS = Object.freeze({ command: '命令', web: '网页', prompt: '提示词' })

/**
 * How many shortcuts the grid will draw.
 *
 * Nineteen rows plus the "new" cell, which is the twentieth position -- so a full
 * card still has somewhere to add the next one, and the cell that would have held
 * it is simply not drawn.
 */
const QUICK_LIMIT = 19


/** The shape drawn before the first answer arrives. */
const EMPTY_QUICK_MODEL = Object.freeze({ available: false, items: Object.freeze([]), agentItems: Object.freeze([]), agentCap: 5, projectKey: '', mutating: false })

/**
 * Where the root-scope card finds the composer.
 *
 * The card runs in `shell.overlay`, which is root scope and has no
 * `inputActions`; the only two seats that do are session-scoped
 * (`conversation.input.overlay` and `conversation.chat.turnTail`). So those seats
 * publish what they hold here, on every render, and the card reads it when a
 * shortcut is clicked.
 *
 * `gates` is published for the same reason and is not a copy of the host's state:
 * it is computed from the same `suggestGates(input)` the suggestion chips use, so
 * "the composer is idle and empty" means one thing in this plugin and not two.
 */
const quickBridge = bridge

/**
 * The shortcuts shown in the top card.
 *
 * Two facts decide how one is drawn: whether it is global or tied to this
 * workspace, and whether it is on screen in a list that is allowed to hold only a
 * fixed number of them. Nothing about the shortcut's content is decided here --
 * the store owns what is legal, the route owns what is visible, and this owns how
 * it looks.
 *
 * The card draws `items` and asks nothing else. Its filter, expansion and editing
 * state live on the DOM node (`data-filter`, `data-expanded`, `data-editing`) the
 * same way the prototype did, because those are three independent switches and
 * keeping them in React state would mean three `useState` pairs threaded through
 * every cell renderer for no gain.
 */
/** Longer than this and the name is cut; the grid cell is 48px wide. */
const QUICK_NAME_MAX = 12

/** How far the pointer must travel before a press becomes a drag. */
const QUICK_DRAG_THRESHOLD = 6

/**
 * How long the "this gesture was a drag" flag survives a `pointerup`.
 *
 * The `click` that follows a drag is a separate event, so the flag has to outlive
 * one macrotask boundary. It is a round number rather than 0 because a 0ms timer
 * can fire before the click on a busy frame, which would let a drag open the
 * editor instead of moving the shortcut.
 */
const QUICK_CLICK_DELAY = 60

function readStoredFlag(name) {
  try {
    return window.localStorage.getItem(name)
  } catch {
    // A host that forbids storage (private mode, a sandboxed iframe) must not
    // break the card: the flag is a convenience, and its absence costs one
    // re-expansion per reload.
    return null
  }
}

function writeStoredFlag(name, value) {
  try {
    window.localStorage.setItem(name, value)
  } catch {
    // See `readStoredFlag`.
  }
}

/** One icon, coloured by `color` when given and monochrome otherwise. */
function QuickIcon(props) {
  const name = typeof props.name === 'string' ? props.name : ''
  const path = QUICK_ICON_PATHS[name] ?? QUICK_ICON_PATHS.star
  const palette = typeof props.color === 'string' ? QUICK_PALETTE[props.color] : undefined
  const style = palette === undefined ? undefined : { '--_ink': palette.ink, '--_tint': palette.tint }
  return jsx('svg', {
    className: palette === undefined ? 'dsse-icon' : 'dsse-icon dsse-icon-color',
    viewBox: '0 0 24 24',
    'aria-hidden': 'true',
    style,
    // The colour travels as two CSS custom properties rather than as `fill` /
    // `stroke` attributes. The prototype proved why: `.dsse-icon` sets
    // `fill:none;stroke:currentColor` as a plain rule, and a plain rule always wins
    // over a presentation attribute, so attribute-coloured icons silently rendered
    // grey. Reading `getAttribute('stroke')` even confirmed the attribute was
    // there while `getComputedStyle` said otherwise.
    children: jsx('path', { d: path }),
  })
}

/** Every icon name, in dictionary order, for the "all" tab. */
const QUICK_ICON_NAMES = Object.freeze(Object.keys(QUICK_ICON_PATHS))

/**
 * Which icons the picker offers first, per kind.
 *
 * The same three groups the store validates against
 * (`KIND_ICONS` in `lib/quick-actions.js`), repeated rather than fetched: the
 * picker has to open instantly on a dialog that may be shown before any request
 * has answered, and a list of forty-four strings is cheaper than a round trip.
 */
const QUICK_KIND_ICONS = Object.freeze({
  command: Object.freeze(['terminal', 'code', 'play', 'refresh', 'rocket', 'package', 'test-tube', 'git-branch', 'commit', 'bug', 'wrench', 'shield', 'database', 'server', 'cpu']),
  web: Object.freeze(['globe', 'link', 'compass', 'map', 'location', 'monitor', 'smartphone', 'wifi', 'home', 'building', 'send', 'download', 'upload', 'cloud']),
  prompt: Object.freeze(['edit', 'wand', 'notebook', 'book', 'chat', 'mail', 'clipboard', 'clipboard-check', 'image', 'bulb', 'target', 'list', 'file', 'graduation', 'bookmark']),
})

/**
 * The editor for one shortcut: create and edit are the same dialog.
 *
 * Order matters and is the prototype's: where it applies, then what it is, then
 * its name, then its content, then its icon. Scope first because it is the one
 * answer that cannot be corrected afterwards without moving the entry between
 * lists, and it changes what the icon picker offers.
 */
function QuickDialog(props) {
  const item = props.item
  const editing = item !== undefined && item !== null
  const [scope, setScope] = React.useState(editing === true ? item.scope : "project")
  const [kind, setKind] = React.useState(editing === true ? item.kind : "command")
  const [name, setName] = React.useState(editing === true ? String(item.name ?? "") : "")
  const [value, setValue] = React.useState(editing === true ? String(item.value ?? "") : "")
  const [icon, setIcon] = React.useState(editing === true ? String(item.icon ?? "") : "terminal")
  const [query, setQuery] = React.useState("")
  const [tab, setTab] = React.useState("kind")
  const [error, setError] = React.useState("")
  const [busy, setSaving] = React.useState(false)

  const kindIcons = QUICK_KIND_ICONS[kind] ?? []
  const shown = (tab === "kind" && query.trim() === "" ? kindIcons : QUICK_ICON_NAMES).filter((entry) => {
    const needle = query.trim().toLowerCase()
    return needle === "" || entry.includes(needle)
  })
  const over = name.length > QUICK_NAME_MAX
  const usable = name.trim() !== "" && value.trim() !== "" && over === false && busy === false

  // Changing the kind re-picks the icon unless the chosen one is still offered:
  // keeping a globe on a shell command would be a lie about what it does.
  function pickKind(next) {
    setKind(next)
    const allowed = QUICK_KIND_ICONS[next] ?? []
    setIcon((prior) => (allowed.includes(prior) ? prior : (allowed[0] ?? 'star')))
  }

  async function save() {
    if (usable === false) return
    setSaving(true)
    setError("")
    try {
      const answer = editing === true
        ? await props.onSave({ op: "update", id: item.id, patch: { kind, name: name.trim(), value: value.trim(), icon } })
        : await props.onSave({ op: "add", item: { scope, kind, name: name.trim(), value: value.trim(), icon } })
      if (answer?.ok === false) setError(String(answer.reason ?? answer.error ?? "没能保存"))
      else props.onClose()
    } catch (failure) {
      setError(String(failure?.message ?? failure))
    } finally {
      setSaving(false)
    }
  }

  return jsxs(Modal, {
    id: "dsse-quick-dialog",
    className: "dsse-quick-dialog",
    title: editing === true ? "编辑快捷方式" : "新增快捷方式",
    subtitle: editing === true ? "" : "选一个放上卡片的东西，之后点它就能直接用。",
    onClose: props.onClose,
    children: [
      jsxs("div", {
        className: "dsse-quick-body",
        children: [
          editing === true
            ? jsx("p", { className: "dsse-quick-banner", children: `正在编辑「${String(item.name ?? "")}」` })
            : jsxs("div", {
                className: "dsse-quick-field",
                children: [
                  jsx("span", { className: "dsse-quick-label", children: "放到哪里" }),
                  jsxs("div", {
                    className: "dsse-quick-scope",
                    children: [
                      jsx("button", {
                        type: "button",
                        className: "dsse-quick-scope-card",
                        "data-scope": "project",
                        "aria-pressed": scope === "project" ? "true" : "false",
                        onClick: () => setScope("project"),
                        children: [
                          jsx("span", { className: "dsse-quick-scope-title", children: "当前工作区" }),
                          jsx("span", { className: "dsse-quick-scope-note", children: "只在这个项目里出现，图标是单色的。" }),
                        ],
                      }),
                      jsx("button", {
                        type: "button",
                        className: "dsse-quick-scope-card",
                        "data-scope": "global",
                        "aria-pressed": scope === "global" ? "true" : "false",
                        onClick: () => setScope("global"),
                        children: [
                          jsx("span", { className: "dsse-quick-scope-title", children: "全局（所有工作区）" }),
                          jsx("span", { className: "dsse-quick-scope-note", children: "每个会话都有，图标按类型上色。" }),
                        ],
                      }),
                    ],
                  }),
                ],
              }),
          jsxs("div", {
            className: "dsse-quick-field",
            children: [
              jsx("span", { className: "dsse-quick-label", children: "类型" }),
              jsx("div", {
                className: "dsse-quick-kinds",
                children: ["command", "web", "prompt"].map((entry) =>
                  jsx(
                    "button",
                    {
                      type: "button",
                      className: "dsse-quick-kind",
                      "data-kind": entry,
                      "aria-pressed": kind === entry ? "true" : "false",
                      onClick: () => pickKind(entry),
                      children: [
                        jsx(QuickIcon, { name: (QUICK_KIND_ICONS[entry] ?? ["star"])[0] }),
                        jsx("span", { children: QUICK_KIND_LABELS[entry] }),
                      ],
                    },
                    entry
                  )
                ),
              }),
            ],
          }),
          jsxs("label", {
            className: "dsse-quick-field",
            children: [
              jsx("span", { className: "dsse-quick-label", children: "名称" }),
              jsx("input", {
                className: "dsse-quick-input",
                value: name,
                maxLength: 40,
                "data-over": over === true ? "true" : "false",
                placeholder: kind === "prompt" ? "例如「评审」" : "例如「门禁」",
                onChange: (event) => setName(event.target.value),
              }),
              jsx("span", { className: "dsse-quick-count", "data-over": over === true ? "true" : "false", children: `${name.length} / ${QUICK_NAME_MAX}` }),
            ],
          }),
          jsxs("label", {
            className: "dsse-quick-field",
            children: [
              jsx("span", { className: "dsse-quick-label", children: kind === "prompt" ? "提示词" : kind === "web" ? "网址" : "命令" }),
              kind === "prompt"
                ? jsx("textarea", {
                    className: "dsse-quick-input dsse-quick-area",
                    value,
                    rows: 4,
                    placeholder: "点它会填进输入框，不会直接发送。",
                    onChange: (event) => setValue(event.target.value),
                  })
                : jsx("input", {
                    className: "dsse-quick-input",
                    value,
                    placeholder: kind === "web" ? "https://example.com" : (kind === "command" ? "/gate:fast 或 npm run gate:fast" : "例如「评审」"),
                    onChange: (event) => setValue(event.target.value),
                  }),
              jsx("span", { className: "dsse-quick-note", children: kind === "command" ? "点它会立刻执行，所以要在输入框空闲时才生效。" : kind === "web" ? "点它会在侧栏浏览器里打开。" : "点它只会填入输入框。" }),
            ],
          }),
          jsxs("div", {
            className: "dsse-quick-field",
            children: [
              jsxs("div", {
                className: "dsse-quick-iconhead",
                children: [
                  jsx("span", { className: "dsse-quick-label", children: "图标" }),
                  jsxs("div", {
                    className: "dsse-quick-tabs",
                    children: [
                      jsx("button", { type: "button", "data-tab": "kind", "aria-pressed": tab === "kind" ? "true" : "false", onClick: () => setTab("kind"), children: "本类推荐" }),
                      jsx("button", { type: "button", "data-tab": "all", "aria-pressed": tab === "all" ? "true" : "false", onClick: () => setTab("all"), children: "全部" }),
                    ],
                  }),
                  jsx("input", {
                    className: "dsse-quick-search",
                    value: query,
                    placeholder: "搜索图标",
                    "aria-label": "搜索图标",
                    onChange: (event) => setQuery(event.target.value),
                  }),
                ],
              }),
              jsxs("div", {
                className: "dsse-quick-icons",
                role: "listbox",
                "aria-label": "选择图标",
                children: shown.map((entry) =>
                  jsx(
                    "button",
                    {
                      type: "button",
                      className: "dsse-quick-icon",
                      "data-icon": entry,
                      "aria-pressed": icon === entry ? "true" : "false",
                      title: entry,
                      onClick: () => setIcon(entry),
                      children: jsx(QuickIcon, { name: entry }),
                    },
                    entry
                  )
                ),
              }),
            ],
          }),
          error === "" ? null : jsx("p", { className: "dsse-err", role: "alert", children: error }),
        ],
      }),
      jsxs("footer", {
        className: "dsse-quick-foot",
        children: [
          editing === true
            ? jsx("button", {
                type: "button",
                className: "dsse-btn dsse-quick-danger",
                onClick: async () => {
                  setSaving(true)
                  try {
                    const answer = await props.onSave({ op: "remove", id: item.id })
                    if (answer?.ok === false) setError(String(answer.reason ?? "没能删除"))
                    else props.onClose()
                  } finally {
                    setSaving(false)
                  }
                },
                children: "删除",
              })
            : null,
          jsx("button", { type: "button", className: "dsse-btn", onClick: props.onClose, children: "取消" }),
          jsx("button", {
            type: "button",
            className: "dsse-btn dsse-btn-primary",
            disabled: usable === false,
            onClick: save,
            children: busy === true ? "保存中…" : "保存",
          }),
        ],
      }),
    ],
  })
}

/**
 * The top card: up to nineteen shortcuts and a "new" cell.
 *
 * @param {object} props - the render inputs.
 * @param {{ available: boolean, items: object[], projectKey: string, mutating: boolean }} props.model -
 *   what the route answered, plus whether a write is in flight.
 * @param {string} props.sessionId - which conversation is reading, for the session filter.
 * @param {string} props.projectKey - which workspace the items belong to.
 * @param {(input: object) => Promise<object>} props.onWrite - sends one write and returns the answer.
 * @param {(input: object) => void} props.onEdit - opens the editor on a shortcut, or on nothing to create one.
 */
function QuickCard(props) {
  const model = props.model ?? EMPTY_QUICK_MODEL
  const items = Array.isArray(model.items) ? model.items : []
  const expanded = props.expanded === true
  const editing = props.editing === true
  const [flash, setFlash] = React.useState("")
  const [busy, setSaving] = React.useState(false)
  // The model's suggestions. Deliberately not merged into `items`: they are a
  // different list with a different owner (this conversation's document, not the
  // person's file), they never count toward the nineteen, and mixing them would
  // put rows the person does not own into their drag order.
  const agentItems = Array.isArray(model.agentItems) ? model.agentItems : []
  const [promoteFor, setPromoteFor] = React.useState("")
  const [confirmDel, setConfirmDel] = React.useState("")
  const gridRef = React.useRef(null)
  const dragRef = React.useRef(null)
  const flashTimer = React.useRef(0)
  const confirmDelTimer = React.useRef(null)

  // Global first, then this workspace's own. The order is what makes the two
  // colours read as two groups rather than as noise: a global shortcut keeps the
  // same position in every conversation, and a project one never moves above it.
  const ordered = items.filter((item) => item.scope === 'global').concat(items.filter((item) => item.scope !== 'global'))
  const full = ordered.length >= QUICK_LIMIT

  React.useEffect(() => () => {
    clearTimeout(flashTimer.current)
    if (confirmDelTimer.current !== null) {
      clearTimeout(confirmDelTimer.current)
      confirmDelTimer.current = null
    }
  }, [])

  // Leaving edit mode closes the promotion menu with it: the menu is an answer to
  // "where does this go", and that question only exists while editing.
  React.useEffect(() => {
    if (editing !== true) {
      setPromoteFor("")
      setConfirmDel("")
      if (confirmDelTimer.current !== null) {
        clearTimeout(confirmDelTimer.current)
        confirmDelTimer.current = null
      }
    }
  }, [editing])

  function requestDelete(id, onConfirm) {
    if (confirmDel === id) {
      if (confirmDelTimer.current !== null) {
        clearTimeout(confirmDelTimer.current)
        confirmDelTimer.current = null
      }
      setConfirmDel("")
      onConfirm()
      return
    }
    setConfirmDel(id)
    if (confirmDelTimer.current !== null) clearTimeout(confirmDelTimer.current)
    confirmDelTimer.current = setTimeout(() => {
      confirmDelTimer.current = null
      setConfirmDel((curr) => (curr === id ? "" : curr))
    }, 2500)
  }

  function say(text) {
    setFlash(text)
    clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlash(""), 1200)
  }

  async function write(input) {
    if (busy === true) return undefined
    setSaving(true)
    try {
      const answer = await props.onWrite(input)
      if (answer?.ok === false) say('没能保存')
      return answer
    } finally {
      setSaving(false)
    }
  }

  /**
   * Click one shortcut.
   *
   * Three kinds, three meanings, and only one of them spends anything the person
   * did not ask for:
   *
   * - `prompt` is a draft. It lands in the composer and stops there, because a
   *   prompt is the thing you edit before sending.
   * - `command` is a completed action with its arguments already on it, so it is
   *   submitted. Never into a busy composer: the gate below is the same one the
   *   suggestion chips use (`gates.idle` and `gates.empty`), so a command cannot
   *   silently replace what somebody is typing or race a reply that is arriving.
   * - `web` opens a tab. A browser that refuses one falls back to a plain tab and
   *   then to a flash, in that order, because each fallback is worse than the last
   *   rather than a different feature.
   */
  function activate(item) {
    if (item.kind === 'web') {
      if (openQuickUrl(item.value) === false) say('浏览器拒绝打开')
      return
    }
    // A prompt is seeded, never sent -- there is nothing to gate on, and replacing
    // the draft is exactly what the click asked for.
    if (item.kind === 'prompt') {
      if (seedDraft(quickBridge.actions, item.value) === false) say('输入框未就绪')
      return
    }
    const actions = quickBridge.actions
    const gates = quickBridge.gates ?? {}
    if (typeof actions?.submit !== 'function' || typeof actions?.setDraft !== 'function') {
      say('输入框未就绪')
      return
    }
    if (gates.idle !== true || gates.empty !== true) {
      // Deliberately no "sent anyway": submitting into a busy composer would either
      // overwrite a draft or run after a turn that is still answering.
      say('正在回答，稍后再试')
      return
    }
    // Seed first, submit second, and submit on a microtask: `setDraft` is applied
    // by the editor's own reconciler, so submitting synchronously sends whatever
    // the composer held a moment ago -- an empty prompt in the best case.
    if (seedDraft(actions, item.value) === false) {
      say('输入框未就绪')
      return
    }
    queueMicrotask(() => {
      try {
        actions.submit()
      } catch {
        say('提交失败')
      }
    })
  }

  /**
   * Mark one suggestion as looked at.
   *
   * Fire-and-forget: the dot is a hint about novelty, not a preference the
   * person asked to keep, so a failed write that re-lights it costs less than a
   * message about it. `busy` is not consulted — a `seen` is not a save, and
   * dropping it to a concurrent edit would leave the dot on a row already read.
   */
  function markSeen(item) {
    if (item.seen === true || typeof props.onWrite !== "function") return
    try {
      const sent = props.onWrite({ op: "seen", id: item.id })
      if (sent !== undefined && sent !== null && typeof sent.catch === "function") sent.catch(() => {})
    } catch {
      // The dot staying lit is the smaller failure.
    }
  }

  /**
   * Promote one suggestion into the person's own card.
   *
   * The scope is decided here, in the menu, rather than by the model that wrote
   * the row: a model knows the workspace it was working in, not whether the
   * person wants this shortcut everywhere or only here.
   */
  async function promote(item, scope) {
    const answer = await write({ op: "promote", id: item.id, scope })
    // `write` answers `undefined` when it refused to send at all (another save is
    // in flight). That is not a success, and the old test for `ok === false` read
    // it as one: the menu closed and a toast claimed a save that never left.
    if (answer === undefined || answer === null) return
    if (answer.ok === false || answer?.data?.result?.ok === false) {
      say('没能固化')
      return
    }
    setPromoteFor("")
    say(scope === "global" ? "已固化到全局" : "已固化到当前工作区")
  }

  /**
   * Ask the model to turn one shortcut into a skill.
   *
   * The route only queues a hint for the next step -- a button that filed a
   * candidate itself would produce an empty skill -- so the answer is one short
   * line in the card, never a dialog.
   *
   * @param {object} item - the suggestion row.
   * @returns {Promise<void>} resolves when the answer has been said.
   */
  async function proposeSkill(item) {
    if (typeof props.onPropose !== "function") return
    const target = typeof item?.id === "string" && item.id !== "" ? item.id : typeof item?.label === "string" ? item.label : String(item?.name ?? "")
    const answer = await props.onPropose(target)
    if (answer === undefined || answer === null) return
    if (answer.ok === false) {
      say(String(answer.reason ?? "没能沉淀"))
      return
    }
    say("已请模型提炼技能")
  }

  /**
   * One suggestion cell.
   *
   * Monochrome and grey on purpose: colour already means "global versus this
   * workspace" on the person's own cells, and a suggestion that borrowed it
   * would claim a scope it does not have. The dot says "new"; the band's
   * divider says "these are suggestions".
   */
  function agentCell(item) {
    const text = typeof item.name === "string" ? item.name : ""
    const fresh = item.seen !== true
    return jsx("button", {
      type: "button",
      className: "dsse-qa-cell",
      "data-agent": "true",
      "data-qa-agent": item.id,
      "data-kind": item.kind,
      "data-new": fresh === true ? "true" : "false",
      title: fresh === true ? `${text}（新建议）` : `${text}（模型建议）`,
      "aria-label": fresh === true ? `模型建议：${text}（新）` : `模型建议：${text}`,
      onClick: () => {
        // In edit mode a suggestion has exactly one thing to do: ask where it
        // should be kept. Clicking it to run would be the same gesture as the
        // person's own cells and a different meaning.
        if (editing === true) {
          setPromoteFor((prior) => (prior === item.id ? "" : item.id))
          return
        }
        markSeen(item)
        activate(item)
      },
      onPointerEnter: () => markSeen(item),
      children: [
        jsx(QuickIcon, { name: item.icon, color: false }),
        jsx("span", { className: "dsse-qa-name", children: text }),
        jsx("span", { className: "dsse-qa-kind", "aria-hidden": "true" }),
        fresh === true ? jsx("span", { className: "dsse-qa-new", "aria-hidden": "true" }) : null,
        // A shortcut that turns out to be a procedure is exactly what a skill is
        // for, so edit mode offers the upgrade: the panel only queues a hint and
        // the model decides whether anything is worth submitting.
        editing === true
          ? jsx("span", {
              className: "dsse-qa-agent-propose",
              role: "button",
              tabIndex: 0,
              "data-qa-agent-propose": item.id,
              title: `把「${text}」沉淀为技能`,
              "aria-label": `把「${text}」沉淀为技能`,
              onPointerDown: (event) => event.stopPropagation(),
              onPointerUp: (event) => event.stopPropagation(),
              // Keyboard parity with the pointer path: Enter and Space do what a
              // click does, and neither may reach the cell underneath (which
              // would activate the shortcut instead of upgrading it).
              onKeyDown: (event) => {
                if (event?.key !== 'Enter' && event?.key !== ' ' && event?.key !== 'Spacebar') return
                event.preventDefault?.()
                event.stopPropagation?.()
                void proposeSkill(item)
              },
              onClick: (event) => {
                event.stopPropagation()
                event.preventDefault()
                void proposeSkill(item)
              },
              children: jsx("svg", {
                viewBox: "0 0 16 16",
                "aria-hidden": "true",
                children: [
                  jsx("path", { d: "M8 2.2l1.5 3.5 3.5 1.5-3.5 1.5L8 12.2 6.5 8.7 3 7.2l3.5-1.5z", key: "spark" }),
                ],
              }),
            }, "propose")
          : null,
        // Dismissing a suggestion is the one thing edit mode must offer besides
        // promoting it: a wrong guess should cost one click, not a FIFO eviction.
        // Same shape as the person's own delete affordance -- a span inside the
        // cell's button, because a button inside a button is invalid HTML.
        editing === true
          ? jsx("span", {
              className: "dsse-qa-del",
              role: "button",
              "data-qa-agent-del": item.id,
              "data-confirm": confirmDel === item.id ? "true" : "false",
              title: confirmDel === item.id ? `再次点击确认丢弃「${text}」` : `丢弃「${text}」`,
              "aria-label": confirmDel === item.id ? `再次点击确认丢弃建议「${text}」` : `丢弃建议「${text}」`,
              onPointerDown: (event) => event.stopPropagation(),
              onPointerUp: (event) => event.stopPropagation(),
              onClick: (event) => {
                event.stopPropagation()
                event.preventDefault()
                requestDelete(item.id, () => write({ op: "drop", id: item.id }))
              },
              children: jsx("svg", {
                className: "dsse-icon",
                viewBox: "0 0 24 24",
                "aria-hidden": "true",
                children: [jsx("path", { d: "M6 6l12 12" }), jsx("path", { d: "M18 6L6 18" })],
              }),
            })
          : null,
      ],
    }, item.id)
  }

  /** The two choices a promotion opens. */
  function promoteMenu(item) {
    return jsx("div", {
      className: "dsse-qa-promote",
      role: "group",
      "aria-label": `固化「${item.name}」`,
      children: [
        jsx("button", { type: "button", "data-promote": "global", onClick: () => promote(item, "global"), children: "固化到全局" }),
        jsx("button", { type: "button", "data-promote": "project", onClick: () => promote(item, "project"), children: "固化到当前工作区" }),
      ],
    })
  }

  function startDrag(event, item, index) {
    if (event.button !== 0 && event.button !== undefined) return
    // The press is recorded, not claimed. A pointerdown that calls
    // `preventDefault` here would turn every click on a shortcut into a drag and
    // the click itself would never arrive -- so the gesture is only promoted once
    // the pointer has actually moved past the threshold.
    dragRef.current = { id: item.id, from: index, x: event.clientX, y: event.clientY, active: false, el: event.currentTarget, pointerId: event.pointerId }
  }

  function moveDrag(event) {
    const drag = dragRef.current
    if (drag === null) return
    if (drag.active === false) {
      const far = Math.abs(event.clientX - drag.x) > QUICK_DRAG_THRESHOLD || Math.abs(event.clientY - drag.y) > QUICK_DRAG_THRESHOLD
      if (far === false) return
      drag.active = true
      try {
        drag.el.setPointerCapture?.(event.pointerId)
      } catch {
        // A pointer that is already gone cannot be captured; the drag still works
        // through the document listener below.
      }
      drag.el.dataset.dragging = 'true'
      // Published here and cleared by the click that follows a drop, so a press
      // that travelled is never read as a click. Set on the element rather than
      // in the ref because the click handler only sees the element.
      drag.el.dataset.moved = 'true'
    }
    const over = cellAt(event.clientX, event.clientY, drag.el)
    const addCell = over === undefined ? gridRef.current?.querySelector('[data-qa-add]') ?? undefined : undefined
    for (const node of gridCells(gridRef.current)) {
      if (node === over) node.dataset.drop = dropSide(node, event.clientX)
      else delete node.dataset.drop
    }
    // The "+" cell is a drop target too: dropping on it means "after everything
    // that is here", which is where the new shortcut would have gone.
    const add = over === undefined ? addCell : undefined
    if (add === undefined || add === null) delete (gridRef.current?.querySelector('[data-qa-add]') ?? {}).dataset?.drop
    else if (add.dataset !== undefined) add.dataset.drop = 'after'
  }

  /**
   * Put a cell back the way it was found.
   *
   * Shared by the drop path and the cancel path on purpose: a pointer that the
   * system takes away (Alt-Tab, a touch scroll, a dialog stealing the capture)
   * never delivers a `pointerup`, and the first version only cleared the ref --
   * leaving `data-dragging` behind, which is the CSS for "this cell is being
   * dragged", so it stayed at 35% opacity and stopped jiggling for good.
   */
  function releaseDrag(drag) {
    if (drag === null || drag === undefined) return
    const el = drag.el
    if (el?.dataset !== undefined) {
      delete el.dataset.dragging
      delete el.dataset.drop
    }
    try {
      el?.releasePointerCapture?.(drag.pointerId)
    } catch {
      // The capture is already gone with the pointer.
    }
    for (const node of gridCells(gridRef.current)) delete node.dataset.drop
    const add = gridRef.current?.querySelector('[data-qa-add]')
    if (add?.dataset !== undefined) delete add.dataset.drop
  }

  function endDrag(event) {
    const drag = dragRef.current
    dragRef.current = null
    if (drag === null) return
    const el = drag.el
    releaseDrag(drag)
    // A pointer that never travelled is a click. The flag is set for one macrotask
    // so the `click` that follows this `pointerup` can tell the two apart without
    // the component having to remember it.
    if (drag.active === false) return
    el.dataset.dragged = 'true'
    setTimeout(() => {
      if (typeof el?.dataset !== 'undefined') delete el.dataset.dragged
    }, QUICK_CLICK_DELAY)
    const over = cellAt(event.clientX, event.clientY, el)
    if (over === undefined) {
      // Dropped on the "+" cell, or on nothing: "after everything" is the only
      // reading that is not a silent no-op.
      if (overAddCell(event.clientX, event.clientY, el) === true) {
        const outside = ordered.findIndex((candidate) => candidate.id === drag.id)
        if (outside >= 0 && outside !== ordered.length - 1) write({ op: 'move', id: drag.id, toIndex: ordered.length - 1 })
      }
      return
    }
    const target = grid.findIndex((candidate) => candidate.id === over.dataset.qaId)
    if (target < 0 || target === drag.from) return
    const after = over.dataset.drop === 'after'
    // `move` takes an index and clamps it inside the entry's own segment on the
    // server, so a drag across the global/workspace boundary lands at the near edge
    // of the group it belongs to. That clamp is a rule, not a failure -- but a drop
    // that the clamp moves is still answered, so the cell must not look immovable.
    const toIndex = after === true ? target + (target > drag.from ? 0 : 1) : target
    const dragged = ordered.findIndex((candidate) => candidate.id === drag.id)
    const group = dragged < 0 ? '' : ordered[dragged].scope === 'global' ? 'global' : 'project'
    const landing = ordered[toIndex]
    if (group !== '' && landing !== undefined && (landing.scope === 'global') !== (group === 'global')) say('全局与工作区分两组，跨组的位置不变')
    write({ op: 'move', id: drag.id, toIndex })
  }

  function quickCell(item, index) {
    const global = item.scope === 'global'
    const label = typeof item.name === 'string' ? item.name : ''
    const text = label.length > QUICK_NAME_MAX ? `${label.slice(0, QUICK_NAME_MAX)}…` : label
    const tint = global === true ? item.kind : undefined
    return jsxs(
      'button',
      {
        type: 'button',
        className: 'dsse-qa-cell',
        'data-qa-id': item.id,
        'data-scope': global === true ? 'global' : 'project',
        'data-kind': item.kind,
        // The stylesheet gates the corner delete button on this attribute, and
        // it has to be on the cell rather than on the card: the button is a
        // descendant of the cell, and a descendant selector cannot look up.
        'data-editing': editing === true ? 'true' : 'false',
        title: `${QUICK_KIND_LABELS[item.kind] ?? item.kind}：${label}
${String(item.value ?? '')}`,
        'aria-label': `${label}（${QUICK_KIND_LABELS[item.kind] ?? item.kind}${global === true ? '，全局' : ''}）`,
        onPointerDown: (event) => startDrag(event, item, index),
        onPointerMove: moveDrag,
        onPointerUp: endDrag,
        onPointerCancel: () => {
          const drag = dragRef.current
          dragRef.current = null
          releaseDrag(drag)
        },
        onClick: (event) => {
          // A drag that ends on this cell would otherwise also open the editor,
          // and so would a press that wobbled a few pixels and came back: that
          // gesture is still a click, but in the editor it must not open a dialog
          // nobody asked for.
          if (event.currentTarget.dataset.dragged === 'true') return
          // Two ways a press must not open the editor. `data-dragged` is set when
          // the gesture moved far enough to be a drag; `data-moved` when it only
          // wobbled a few pixels and came back. Both are still a click, and in
          // edit mode a click opens the dialog -- so a person grabbing a cell to
          // reorder it kept getting the editor for the cell they had just moved.
          if (event.currentTarget.dataset.dragged === 'true') return
          if (editing === true && event.currentTarget.dataset.moved === 'true') return
          if (editing === true) {
            props.onEdit(item)
            return
          }
          activate(item)
        },
        children: [
          jsx(QuickIcon, { name: item.icon, color: tint }),
          jsx('span', { className: 'dsse-qa-name', children: text }),
          // The type badge. Colour already says which group a cell is in, so the
          // badge must not: it is a shape (command square, web circle, prompt
          // slash) and therefore survives colour blindness and the project cells
          // that are deliberately monochrome. It is absolutely positioned into
          // the bottom-right corner, so where it sorts among the siblings does
          // not matter; it is written after the name only because that is where
          // the stylesheet already expects to find it.
          jsx('span', { className: 'dsse-qa-kind', 'aria-hidden': 'true' }),
          editing === true
            ? jsx('span', { className: 'dsse-qa-veil', 'aria-hidden': 'true', children: jsx('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', children: jsx('path', { d: 'M4 20h4l10-10-4-4L4 16z' }) }) })
            : null,
          // The delete affordance. A `button` inside a `button` is invalid HTML
          // and the browser reparents it, so this cannot be a real button: the
          // cell is one, and this span is a child of it. It stops the press from
          // travelling to the cell so the click that deletes never also opens
          // the editor, and it is `role="button"` + `tabIndex` only so keyboard
          // users can reach it — the cell itself is already a focus target, and
          // a nested focusable inside a button is the same invalid nesting.
          editing === true
            ? jsx('span', {
                className: 'dsse-qa-del',
                role: 'button',
                'data-qa-del': item.id,
                'data-confirm': confirmDel === item.id ? 'true' : 'false',
                title: confirmDel === item.id ? `再次点击确认删除「${label}」` : `删除「${label}」`,
                'aria-label': confirmDel === item.id ? `再次点击确认删除「${label}」` : `删除「${label}」`,
                onPointerDown: (event) => event.stopPropagation(),
                onPointerUp: (event) => event.stopPropagation(),
                onClick: (event) => {
                  event.stopPropagation()
                  event.preventDefault()
                  requestDelete(item.id, () => write({ op: 'remove', id: item.id }))
                },
                children: jsx('svg', {
                  className: 'dsse-icon',
                  viewBox: '0 0 24 24',
                  'aria-hidden': 'true',
                  children: [jsx('path', { d: 'M6 6l12 12' }), jsx('path', { d: 'M18 6L6 18' })],
                }),
              })
            : null,
        ],
      },
      item.id
    )
  }

  // The row the promotion menu is about, resolved once so the render cannot
  // silently pick a different one.
  const promoting = promoteFor === '' ? undefined : agentItems.find((item) => item.id === promoteFor)
  const grid = ordered.slice(0, QUICK_LIMIT)
  const overflowed = ordered.length - grid.length
  const [rows, setRows] = React.useState(1)
  const rowCount = React.useRef(0)
  const reportRows = typeof props.onRows === 'function' ? props.onRows : undefined
  const afterPaint = typeof React.useLayoutEffect === 'function' ? React.useLayoutEffect : React.useEffect
  // Read by the first paint and again by the observer below. One body, so a fix
  // to how rows are counted cannot land in one caller and miss the other.
  const measureRows = () => {
    const grid = gridRef.current
    if (grid === null || grid === undefined || typeof grid.querySelectorAll !== 'function') return
    const cells = Array.from(grid.querySelectorAll('[data-qa-id], [data-qa-add]'))
    if (cells.length === 0) return
    const first = cells[0].offsetTop
    if (typeof first !== 'number') return
    const tops = new Set(cells.map((cell) => cell.offsetTop))
    const measured = Math.max(1, tops.size)
    if (measured !== rowCount.current) {
      rowCount.current = measured
      setRows(measured)
      if (reportRows !== undefined) reportRows(measured)
    }
  }
  afterPaint(measureRows)
  afterPaint(() => {
    const grid = gridRef.current
    if (grid === null || grid === undefined || typeof ResizeObserver !== 'function') return undefined
    const watcher = new ResizeObserver(measureRows)
    watcher.observe(grid)
    return () => watcher.disconnect()
  }, [])
  const folded = rows > 1 && expanded === false
  return jsxs('div', {
    className: 'dsse-qa',
    'data-expanded': expanded === true ? 'true' : 'false',
    'data-editing': editing === true ? 'true' : 'false',
    'data-empty': ordered.length === 0 || overflowed > 0 ? 'true' : 'false',
    'data-has-items': grid.length > 0 ? 'true' : 'false',
    children: [
      // The fade layer is this wrapper, not the grid: the grid clips its own
      // overflow, so a pseudo-element on the grid would be clipped away with
      // the rows it is meant to hint at.
      jsx('div', {
        className: 'dsse-qa-fold',
        'data-folded': folded === true ? 'true' : 'false',
        children: jsx('div', {
          className: 'dsse-qa-grid',
          ref: gridRef,
          'data-expanded': expanded === true ? 'true' : 'false',
          'data-foldable': rows > 1 ? 'true' : 'false',
          children: [
            ...grid.map((item, index) => quickCell(item, index)),
            full === false
              ? jsx('button', {
                  type: 'button',
                  className: 'dsse-qa-cell dsse-qa-add',
                  'data-qa-add': '1',
                  title: '新增快捷方式',
                  'aria-label': '新增快捷方式',
                  onClick: () => props.onEdit(undefined),
                  children: jsx('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: jsx('path', { d: 'M12 5v14M5 12h14' }) }),
                })
              : null,
          ],
        }),
      }),
      agentItems.length > 0
        ? jsx('div', {
            className: 'dsse-qa-agent',
            'data-expanded': expanded === true ? 'true' : 'false',
            children: expanded === true
              ? [
                  jsx('div', { className: 'dsse-qa-agent-grid', children: agentItems.map(agentCell) }),
                  promoting === undefined ? null : promoteMenu(promoting),
                ]
              : jsx('button', {
                  type: 'button',
                  className: 'dsse-qa-agent-line',
                  onClick: () => props.onExpandedChange?.(true),
                  children: `${agentItems.length} 条快捷方式建议，点击展开`,
                }),
          })
        : null,
      // There is deliberately no empty-state note. The card is 300px wide and the
      // note cost two lines of it to say what the "+" already says; a popup
      // explaining that a filter matched nothing is also not worth a row of the
      // reader's sidebar, because the filter chip they just pressed is still lit.
      // Only the overflow line survives: a list that silently drops entries past
      // the cap is the one case where saying nothing is wrong.
      overflowed > 0
        ? jsx('p', {
            className: 'dsse-qa-empty',
            children: `还有 ${overflowed} 条没显示，删掉几条才能看到。`,
          })
        : null,
      flash === ''
        ? null
        : jsx('p', { className: 'dsse-qa-flash', role: 'status', 'data-flash': '1', children: flash }),
    ],
  })
}

/** The nearest cell under the pointer, ignoring the cell being dragged. */
function cellAt(x, y, draggingEl) {
  // `elementFromPoint` is asked after hiding the dragged cell from hit testing.
  // Pointer capture means the events all arrive on the dragged cell, but the
  // geometry question is about what is *under* the pointer -- and with
  // `pointer-events` still on, the dragged cell is always the answer, which pins
  // the drop index to zero.
  const prior = draggingEl.style.pointerEvents
  draggingEl.style.pointerEvents = 'none'
  let found
  try {
    found = document.elementFromPoint(x, y)
  } finally {
    draggingEl.style.pointerEvents = prior
  }
  const cell = found?.closest?.('[data-qa-id]')
  return cell ?? undefined
}

/** Whether the pointer is over the trailing "+" cell. */
function overAddCell(x, y, draggingEl) {
  const prior = draggingEl.style.pointerEvents
  draggingEl.style.pointerEvents = 'none'
  let found
  try {
    found = document.elementFromPoint(x, y)
  } finally {
    draggingEl.style.pointerEvents = prior
  }
  return found?.closest?.('[data-qa-add]') != null
}

function gridCells(grid) {
  if (grid === null || grid === undefined) return []
  return Array.from(grid.querySelectorAll('[data-qa-id]'))
}

/** Whether the pointer is past the middle of the cell, so "after" it. */
function dropSide(cell, x) {
  const box = cell.getBoundingClientRect()
  return x > box.left + box.width / 2 ? 'after' : 'before'
}

/**
 * Open a URL the way the host would.
 *
 * The in-app browser tab first, because a shortcut is part of this surface and
 * leaving it should not be a context switch; `window.open` second, for a host
 * whose browser is disabled; and a flash third. The address was validated by the
 * store as http(s), so there is no scheme to re-check here.
 */
function openQuickUrl(value) {
  const url = typeof value === 'string' ? value : ''
  if (url === '') return false
  if (typeof openBrowserTab === 'function') {
    try {
      // The host's answer is the only evidence the tab exists. `openTab` can
      // refuse -- a web profile has the browser disabled -- and answer false
      // rather than throw, in which case falling through would open a second tab
      // in a browser nobody asked for.
      return openBrowserTab(url) !== false
    } catch {
      // Fall through to the plain window.
    }
  }
  try {
    // A blocked popup answers `null` rather than throwing. Reporting success here
    // would leave the click with no tab and no message, which reads as "the
    // shortcut is broken".
    const opened = window.open(url, '_blank', 'noopener')
    return opened !== null && opened !== undefined
  } catch {
    return false
  }
}


    function Modal(props) {
      const ref = React.useRef(null)
      const closeTimer = React.useRef(null)
      const closing = React.useRef(false)
      // A dialog's own keys (the review queue's arrows, the settings pages'
      // digits) travel through this ref rather than a second window listener.
      // One listener per modal is what the focus trap assumes, and two would
      // each have to know about the other to decide which Escape wins.
      const keyRef = React.useRef(null)
      keyRef.current = props.onKeyDown
      const [leaving, setLeaving] = React.useState(false)
      const requestClose = React.useCallback(() => {
        if (closing.current) return
        closing.current = true
        setLeaving(true)
        closeTimer.current = setTimeout(props.onClose, 180)
      }, [props.onClose])

      React.useEffect(() => {
        const previous = typeof document === 'undefined' ? null : document.activeElement
        const node = ref.current
        const initial = node?.querySelector?.('[data-autofocus]') ?? node?.querySelector?.('button, input, select') ?? node
        initial?.focus?.()
        const onKey = (event) => {
          if (typeof keyRef.current === 'function') keyRef.current(event)
          if (event?.key === 'Escape') {
            // A search box inside the dialog owns Escape first: it should close
            // its own popover or give up focus, not take the whole dialog down
            // while somebody is typing in it.
            if (event?.target?.dataset?.escape === 'own') {
              event.preventDefault?.()
              event.target.blur?.()
              return
            }
            event.preventDefault?.()
            requestClose()
            return
          }
          if (event?.key !== 'Tab' || !node || typeof node.querySelectorAll !== 'function') return
          const focusable = Array.from(node.querySelectorAll('button:not([disabled]), input, select, [href]')).filter((item) => !item.disabled && item.offsetParent !== null)
          if (focusable.length === 0) return
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          if (typeof node.contains === 'function' && !node.contains(document.activeElement)) {
            event.preventDefault()
            ;(event.shiftKey ? last : first).focus()
            return
          }
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault()
            first.focus()
          }
        }
        window.addEventListener('keydown', onKey)
        return () => {
          if (closeTimer.current !== null) clearTimeout(closeTimer.current)
          window.removeEventListener('keydown', onKey)
          previous?.focus?.()
        }
      }, [requestClose])

      // A dialog that needs a control in its head (the settings receipt, the
      // review filter) draws that head itself. The default stays here so every
      // existing caller is unchanged; `requestClose` is handed over so a custom
      // head keeps the same animated close as the built-in button.
      const header = typeof props.renderHeader === 'function'
        ? props.renderHeader({ requestClose })
        : jsxs('header', {
            className: 'dsse-dialog-head',
            children: [
              jsxs('div', {
                className: 'dsse-dialog-heading',
                children: [
                  jsx('h2', { className: 'dsse-dialog-title', id: `${props.id}-title`, children: props.title }),
                  props.subtitle ? jsx('p', { className: 'dsse-dialog-subtitle', children: props.subtitle }) : null,
                ],
              }),
              jsx('button', { className: 'dsse-icon-btn', type: 'button', 'aria-label': '关闭', title: '关闭', onClick: requestClose, children: jsx(Icon, { name: 'close' }) }),
            ],
          })

      return jsx('div', {
        className: 'dsse-layer',
        'data-closing': String(leaving),
        'data-reduced-motion': reducedMotion() ? 'true' : 'false',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) requestClose()
        },
        children: jsxs('section', {
          ref,
          id: props.id,
          className: `dsse-dialog ${props.className ?? ''}`,
          role: 'dialog',
          tabIndex: -1,
          'aria-modal': 'true',
          'aria-labelledby': `${props.id}-title`,
          children: [header, props.children],
        }),
      })
    }

    /**
     * A segmented control for the settings dialog.
     *
     * Two and three options are the only shapes the dialog uses; both slide one
     * thumb rather than redrawing the track, so a value change reads as a move
     * and not as a new control appearing.
     *
     * @param {object} props - `{ value, options, onChange, disabled, ariaLabel }`.
     * @returns {object} the group.
     */
    function SettingsSeg(props) {
      const options = Array.isArray(props?.options) ? props.options : []
      const index = Math.max(0, options.findIndex((option) => option.value === props?.value))
      return jsxs('div', {
        className: `dsse-seg dsse-seg-${options.length}`,
        'data-index': String(index),
        role: 'group',
        'aria-label': props?.ariaLabel,
        'data-disabled': props?.disabled === true ? 'true' : 'false',
        children: [
          jsx('span', { className: 'dsse-seg-thumb', 'aria-hidden': 'true' }),
          ...options.map((option) => jsx('button', {
            className: 'dsse-seg-btn',
            type: 'button',
            'data-value': String(option.value),
            'aria-pressed': option.value === props?.value ? 'true' : 'false',
            disabled: props?.disabled === true,
            title: option.title,
            onClick: () => {
              if (props?.disabled === true || option.value === props?.value) return
              props?.onChange?.(option.value)
            },
            children: option.label,
          }, String(option.value))),
        ],
      })
    }

    /**
     * One self-explanatory switch row.
     *
     * The visible label lives in the row beside the switch, not inside the
     * `<label>` that wraps the control, so the input carries its own accessible
     * name. A checkbox with no name is announced as "checkbox" and nothing else,
     * which makes a page of switches unusable with a screen reader.
     *
     * @param {object} props - `{ checked, disabled, onChange, label }`.
     * @returns {object} the label wrapping the switch.
     */
    function SettingsSwitch(props) {
      return jsxs('label', {
        className: 'dsse-switch',
        'data-disabled': props?.disabled === true ? 'true' : 'false',
        children: [
          jsx('input', {
            className: 'dsse-check',
            type: 'checkbox',
            'data-setting': props?.name,
            'aria-label': typeof props?.label === 'string' ? props.label : undefined,
            checked: props?.checked === true,
            disabled: props?.disabled === true,
            onChange: (event) => props?.onChange?.(event.target.checked === true),
          }),
          jsx('span', { className: 'dsse-switch-track', 'aria-hidden': 'true' }),
          jsx('span', { className: 'dsse-switch-thumb', 'aria-hidden': 'true' }),
        ],
      })
    }

    /**
     * A searchable model picker, grouped by provider.
     *
     * A native `<select>` cannot group by provider and filter at the same time,
     * and it cannot follow the host's dark and light surfaces. This is a button
     * that opens a small popover. The popover grows upward from the trigger's
     * bottom-right corner: the model row is the last row of a scrolling pane,
     * so a menu that grew downward would be clipped at the pane's edge. Growing
     * into the space that is already visible is also the motion a person does
     * not have to track.
     *
     * @param {object} props - `{ value, groups, disabled, onChange }`.
     * @returns {object} the combobox.
     */
    function ModelCombobox(props) {
      const [open, setOpen] = React.useState(false)
      const [query, setQuery] = React.useState('')
      const rootRef = React.useRef(null)
      const searchRef = React.useRef(null)
      const groups = Array.isArray(props?.groups) ? props.groups : []
      const flat = groups.flatMap((group) => Array.isArray(group.options) ? group.options.map((option) => ({ ...option, group: group.name })) : [])
      // A configured model the catalogue no longer advertises is still the
      // configured model. Falling back to the first option's label ("跟随当前
      // 会话") said the summary route had been cleared when it had not; the
      // trigger now names the missing pair instead.
      const configured = flat.find((option) => option.value === props?.value)
      const chosen = configured ?? (props?.value ? { label: `${String(props.value).split('\u0000').join(' / ')}（不在目录中）` } : flat[0])
      const needle = query.trim().toLowerCase()
      const filteredGroups = groups.map((group) => ({
        name: group.name,
        // The default row is the way back to "borrow this session's route". It
        // is not a model and has no provider name to match, so a search used to
        // hide it and leave no way to clear the pair without erasing the query
        // first.
        options: (Array.isArray(group.options) ? group.options : []).filter((option) => needle === '' || option.value === '' || `${group.name} ${option.label} ${option.value}`.toLowerCase().includes(needle)),
      })).filter((group) => group.options.length > 0)

      React.useEffect(() => {
        if (open === false) return undefined
        searchRef.current?.focus?.()
        const onDown = (event) => {
          const root = rootRef.current
          if (root !== null && typeof root.contains === 'function' && root.contains(event.target) === true) return
          setOpen(false)
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('mousedown', onDown)
        return () => {
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') document.removeEventListener('mousedown', onDown)
        }
      }, [open])

      // Escape belongs to the popover while it is open, wherever focus is inside
      // it. The search box handled its own, but after Tab reached an option the
      // keystroke travelled to the modal's window listener and closed the whole
      // settings dialog. A handler on the root runs first (React's listener sits
      // on the root container, inside the document), and stopping propagation
      // there is what keeps the dialog open.
      const onRootKeyDown = (event) => {
        if (open === false || event?.key !== 'Escape') return
        event.preventDefault?.()
        event.stopPropagation?.()
        setOpen(false)
        setQuery('')
        // The trigger is where focus came from and where it has to go back to:
        // the search box and the option buttons unmount with the popover, and
        // focus falling to <body> loses the row in a long settings page.
        rootRef.current?.querySelector?.('.dsse-combo-btn')?.focus?.()
      }

      const pick = (value) => {
        setOpen(false)
        setQuery('')
        if (value !== props?.value) props?.onChange?.(value)
      }

      return jsxs('div', {
        ref: rootRef,
        className: 'dsse-combo',
        'data-open': String(open),
        onKeyDown: onRootKeyDown,
        children: [
          jsxs('button', {
            className: 'dsse-combo-btn',
            type: 'button',
            disabled: props?.disabled === true,
            'aria-haspopup': 'listbox',
            'aria-expanded': String(open),
            onClick: () => {
              if (props?.disabled === true) return
              setOpen((value) => value === false)
              setQuery('')
            },
            children: [
              jsx('span', { className: 'dsse-combo-label', children: chosen?.label ?? '跟随当前会话' }),
              jsx('svg', { className: 'dsse-icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', children: jsx('path', { d: 'M6 9l6 6 6-6' }) }),
            ],
          }),
          open === false ? null : jsxs('div', {
            className: 'dsse-combo-pop',
            role: 'listbox',
            children: [
              jsx('input', {
                ref: searchRef,
                className: 'dsse-combo-search',
                type: 'text',
                value: query,
                placeholder: '搜索模型…',
                'aria-label': '搜索模型',
                'data-escape': 'own',
                onChange: (event) => setQuery(String(event.target.value ?? '')),
                onKeyDown: (event) => {
                  if (event?.key === 'Escape') {
                    event.preventDefault?.()
                    event.stopPropagation?.()
                    setOpen(false)
                    setQuery('')
                  }
                },
              }),
              jsx('div', {
                className: 'dsse-combo-list',
                children: filteredGroups.length === 0
                  ? jsx('div', { className: 'dsse-combo-empty', children: '无匹配模型' })
                  : filteredGroups.flatMap((group) => [
                      jsx('div', { className: 'dsse-combo-group', children: group.name }, `g:${group.name}`),
                      ...group.options.map((option) => jsx('button', {
                        className: 'dsse-combo-opt',
                        type: 'button',
                        role: 'option',
                        'aria-selected': option.value === props?.value ? 'true' : 'false',
                        onClick: () => pick(option.value),
                        children: option.label,
                      }, `m:${option.value}`)),
                    ]),
              }),
            ],
          }),
        ],
      })
    }

    /**
     * Draw a small, safe subset of Markdown as React nodes.
     *
     * The candidate body is a skill procedure, so headings, numbered steps and
     * fenced commands are the shapes that matter. Deliberately no parser and no
     * HTML string at all: every node here is created by React with text children, so a
     * candidate that contains markup draws as text instead of executing.
     *
     * @param {string} body - the Markdown text.
     * @param {object} [options] - rendering options.
     * @param {boolean} [options.compact] - draw fenced code as a bare scrollable
     *   block with no copy button, for the narrow activity popover.
     * @returns {any[]} the nodes.
     */
    function renderMarkdownNodes(body, options) {
      const compact = options?.compact === true
      const lines = String(body ?? '').split('\n')
      const nodes = []
      let index = 0
      // Code spans first, then emphasis inside what is left. An unterminated
      // marker stays text on purpose: while an answer streams, half of a `**`
      // is ordinary input and must not throw or swallow the rest of the line.
      const inline = (text, key) => {
        const out = []
        String(text).split(/(`[^`]+`)/g).filter((part) => part !== '').forEach((part, partIndex) => {
          if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
            out.push(jsx('code', { children: part.slice(1, -1) }, `${key}:c${partIndex}`))
            return
          }
          String(part).split(/(\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*)/g).filter((token) => token !== '').forEach((token, tokenIndex) => {
            if (token.length > 4 && token.startsWith('**') && token.endsWith('**')) {
              out.push(jsx('strong', { children: token.slice(2, -2) }, `${key}:b${partIndex}:${tokenIndex}`))
              return
            }
            if (token.length > 2 && token.startsWith('*') && token.endsWith('*')) {
              out.push(jsx('em', { children: token.slice(1, -1) }, `${key}:i${partIndex}:${tokenIndex}`))
              return
            }
            out.push(token)
          })
        })
        return out
      }
      while (index < lines.length) {
        const line = lines[index]
        if (line.startsWith('```')) {
          const code = []
          index += 1
          while (index < lines.length && !lines[index].startsWith('```')) {
            code.push(lines[index])
            index += 1
          }
          index += 1
          const text = code.join('\n')
          if (compact === true) {
            // The popover is 260-360px wide and has no room for a copy button:
            // the block scrolls sideways instead of widening the popover.
            nodes.push(jsx('pre', { className: 'dsse-act-pop-code', children: text }, `pre:${index}`))
            continue
          }
          nodes.push(jsxs('div', {
            className: 'dsse-pre-wrap',
            children: [
              jsx('pre', { className: 'dsse-pre', children: text }),
              jsx('button', {
                className: 'dsse-copy-btn',
                type: 'button',
                onClick: (event) => {
                  try {
                    if (typeof navigator !== 'undefined') navigator.clipboard?.writeText?.(text)?.catch?.(() => {})
                  } catch {
                    // Clipboard permission is the host's; the button is still a
                    // visible affordance when it is denied.
                  }
                  const button = event?.currentTarget
                  if (button !== null && button !== undefined && button.dataset !== undefined) {
                    button.dataset.copied = 'true'
                    setTimeout(() => { if (button.dataset !== undefined) button.dataset.copied = 'false' }, 1200)
                  }
                },
                children: '复制',
              }),
            ],
          }, `pre:${index}`))
          continue
        }
        if (line.trim() === '') {
          index += 1
          continue
        }
        const heading = line.match(/^#{1,3}\s+(.*)$/)
        if (heading !== null) {
          nodes.push(jsx('h4', { children: inline(heading[1], `h:${index}`) }, `h:${index}`))
          index += 1
          continue
        }
        // A rule has to be recognised before the list shapes: "- - -" starts
        // with a bullet and would otherwise become a list item.
        if (/^\s*(?:-\s*){3,}$/.test(line) || /^\s*(?:\*\s*){3,}$/.test(line) || /^\s*(?:_\s*){3,}$/.test(line)) {
          nodes.push(jsx('hr', {}, `hr:${index}`))
          index += 1
          continue
        }
        if (/^>\s?/.test(line)) {
          const items = []
          while (index < lines.length && /^>\s?/.test(lines[index])) {
            items.push(jsx('p', { children: inline(lines[index].replace(/^>\s?/, ''), `q:${index}`) }, `q:${index}`))
            index += 1
          }
          nodes.push(jsx('blockquote', { children: items }, `bq:${index}`))
          continue
        }
        if (/^\d+\.\s+/.test(line)) {
          const items = []
          while (index < lines.length && /^\d+\.\s+/.test(lines[index])) {
            items.push(jsx('li', { children: inline(lines[index].replace(/^\d+\.\s+/, ''), `o:${index}`) }, `o:${index}`))
            index += 1
          }
          nodes.push(jsx('ol', { children: items }, `ol:${index}`))
          continue
        }
        if (/^[-*]\s+/.test(line)) {
          const items = []
          while (index < lines.length && /^[-*]\s+/.test(lines[index])) {
            items.push(jsx('li', { children: inline(lines[index].replace(/^[-*]\s+/, ''), `u:${index}`) }, `u:${index}`))
            index += 1
          }
          nodes.push(jsx('ul', { children: items }, `ul:${index}`))
          continue
        }
        nodes.push(jsx('p', { children: inline(line, `p:${index}`) }, `p:${index}`))
        index += 1
      }
      return nodes
    }

    /**
     * How fast the answer is arriving, and how fast it went, in one place.
     *
     * The host already shows a tok/s pill, but it is the session's average: by
     * the twentieth turn it is mostly describing the first nineteen. This one
     * answers the question a person actually asks, which changes with the
     * moment: while a reply arrives it is "is this moving and how fast", and
     * after it ends it is "how fast was that one".
     *
     * Three states, two numbers:
     *   live     — text is arriving right now; the last two seconds
     *   previous — the reply is over; the speed of that whole message, which
     *              stays until the next one starts
     *   idle     — nothing has been measured yet in this conversation
     * The middle state is why this widget is findable. A readout that only
     * exists while a reply is arriving is a readout nobody sees: the moment a
     * reader looks up is the moment it stops.
     *
     * Asking, not polling, and the difference is the whole reason it works. An
     * idle badge holds the request open (`&after=<revision>`) and the server
     * answers the instant the meter changes, so the first number of a reply
     * appears within a fraction of a second rather than up to one poll interval
     * later — which, for the ten-second interval this used to have, was usually
     * after the reply had already finished. While text is arriving it asks four
     * times a second instead, because a number that updates once every two
     * seconds is not a live reading.
     *
     * @param {object} props - props.
     * @param {string} props.sessionId - the conversation to measure.
     * @returns {object} the element, or nothing on a host that cannot measure.
     */
    /**
     * How often the Git card re-reads while it is on screen.
     *
     * Fifteen seconds, and it is a *fallback*, not the update path: the card is
     * mounted only while its segment is selected, and every mount, session
     * change and manual refresh asks at once. What the timer is for is the case
     * nobody triggers — a person edits in a terminal beside the conversation and
     * expects the dirty count to move on its own.
     *
     * It is deliberately longer than the server's two-second cache and equal to
     * its failure cooldown: a timer shorter than the cache reads the same answer
     * twice, and one shorter than the cooldown asks a broken workspace to fail
     * more often than the workspace can recover.
     */
    const GIT_POLL_MS = 15000

    /** The two line icons the Git card draws. Stroke-only, 20×20 viewBox. */
    const GIT_ICON_PATHS = Object.freeze({
      repo: 'M3.5 6.5h5l1.5 2h6.5v7.5h-13zM3.5 6.5V5h4.5',
      branch: 'M6 4.5v8.5M6 17.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM14 6.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM14 6.5v2.5a3 3 0 0 1-3 3H6',
    })

    /** The in-progress operations, named the way a person would say them. */
    const GIT_STATE_LABELS = Object.freeze({
      merging: '合并中',
      rebasing: '变基中',
      'cherry-picking': '遴选中',
      reverting: '回退中',
      bisecting: '二分中',
    })

    /**
     * One stroke icon for the Git card.
     *
     * Local rather than added to `Icon`: that map is shared with the cards below
     * and its names are asserted by the bundle tests, so a second set of shapes
     * behind the same component would make "which icon is this row" depend on a
     * global.
     *
     * @param {string} name - a key of `GIT_ICON_PATHS`.
     * @returns {any} the svg element.
     */
    function gitIcon(name) {
      return jsx('svg', {
        className: 'dsse-icon dsse-git-ico',
        viewBox: '0 0 20 20',
        'aria-hidden': 'true',
        children: jsx('path', { d: GIT_ICON_PATHS[name] ?? '' }),
      })
    }

    /**
     * Split a repository-relative path into the two halves a narrow row shows.
     *
     * `git` always spells these with `/`, so the separator is a forward slash on
     * every platform. The directory is the part that is dropped at 220px: the
     * file name is what the person is looking for, and the path is one hover
     * away in the row's title.
     *
     * @param {string} path - the path.
     * @returns {{ name: string, dir: string }} the halves.
     */
    function gitPathParts(path) {
      const text = String(path ?? '')
      const cut = text.lastIndexOf('/')
      if (cut < 0) return { name: text, dir: '' }
      return { name: text.slice(cut + 1), dir: text.slice(0, cut) }
    }

    /**
     * Which card a payload names, normalized.
     *
     * The client and the server both need this answer — the server to decide
     * whether the summary is worth paying for, the client to decide what to draw
     * — and both fall back to the summary for a word this build does not know.
     * Keeping the fallback in one expression per side is what stops a future
     * card from being drawn by one half and paused by neither.
     *
     * @param {unknown} value - the reported card.
     * @returns {'recap'|'quick'|'git'} the card to draw.
     */
    function topCardOf(value) {
      return value === 'quick' || value === 'git' ? value : 'recap'
    }

    /**
     * One JSON POST to a `/git/*` action route.
     *
     * `call()` prefixes `/api/ui-evolve` and throws on `ok:false`, which is what
     * lets every caller use a plain try/catch: a refusal from the engine arrives
     * as a thrown Error carrying its message.
     *
     * @param {string} path - the action below `/git/`.
     * @param {object} body - the request body.
     * @returns {Promise<any>} the answer, or the refusal's data.
     */
    function gitAction(path, body) {
      return call(`/git/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
    }

    /**
     * The client's mirror of `validateBranchName`.
     *
     * The server is the one that decides — it refuses an invalid name before any
     * git runs — but a dialog that only learns the rule after a round trip is a
     * dialog that lets a person type something that was never going to work.
     * Same rules, same order, same sentences.
     *
     * @param {unknown} raw - the proposed name.
     * @returns {string} the problem, or `''` when the name is acceptable.
     */
    function branchNameProblem(raw) {
      const name = typeof raw === 'string' ? raw : ''
      if (name.length === 0) return '不能为空'
      if (name !== name.trim()) return '首尾不能有空白'
      if (name.length > 200) return '不能超过 200 个字符'
      if (name.startsWith('-') || name.startsWith('/')) return '不能以 - 或 / 开头'
      if (name.endsWith('/')) return '不能以 / 结尾'
      if (name === '@') return '不能是 @'
      if (name.includes('..') || name.includes('@{') || name.includes('//')) return '不能包含 .. @{ 或 //'
      const reserved = `~^:?*[${String.fromCharCode(92)}]`
      const refusedChar = name.split('').some((ch) => {
        const code = ch.codePointAt(0)
        return code <= 0x20 || code === 0x7f || reserved.includes(ch) === true
      })
      if (refusedChar === true) return '不能包含空格、控制字符或 ~ ^ : ? * [ ] 等保留字符'
      for (const part of name.split('/')) {
        if (part.length === 0 || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock')) return '路径段不合法'
      }
      return ''
    }

    /** The form a branch is compared in, mirroring the server's search form. */
    function branchSearchForm(value) {
      return String(value ?? '').toLowerCase().replace(/[-_/.\s]+/gu, '')
    }

    /** Copy one string, with the same one-shot feedback the hashes use. */
    function copyOne(event, text) {
      spawnSparks(event?.currentTarget)
      try {
        if (typeof navigator !== 'undefined') navigator.clipboard?.writeText?.(text)?.catch?.(() => {})
      } catch {
        /* clipboard permission belongs to the host */
      }
      const element = event?.currentTarget
      if (element?.dataset !== undefined) {
        element.dataset.copied = 'true'
        setTimeout(() => { if (element.dataset !== undefined) element.dataset.copied = 'false' }, 1200)
      }
    }

    /**
     * The shell every Git dialog shares.
     *
     * `position: fixed` inside the modal layer is anchored to the viewport: that
     * layer carries no `contain`/`transform`/`filter`, which is the rule
     * `docs/35` §2.5 records. The click-outside handler is skipped while a write
     * is in flight — a stray click must not hide the panel that is about to report
     * whether the commit landed.
     *
     * @param {object} props - `{ title, busy, onClose, children }`.
     * @returns {any} the dialog.
     */
    function GitDialog(props) {
      const busy = props.busy === true
      React.useEffect(() => {
        const onKey = (event) => {
          if (event?.key !== 'Escape' || busy === true) return
          props.onClose?.()
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('keydown', onKey)
          return () => document.removeEventListener('keydown', onKey)
        }
        return undefined
      }, [busy, props.onClose])
      return jsx('div', {
        className: 'dsse-git-layer',
        onClick: () => { if (busy === false) props.onClose?.() },
        children: jsxs('div', {
          className: 'dsse-git-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': props.title,
          onClick: (event) => event?.stopPropagation?.(),
          children: [
            jsxs('div', {
              className: 'dsse-git-dialog-head',
              children: [
                jsx('span', { children: props.title }),
                jsx('button', {
                  type: 'button',
                  className: 'dsse-icon-btn',
                  'aria-label': '关闭',
                  disabled: busy,
                  onClick: () => props.onClose?.(),
                  children: jsx(Icon, { name: 'close' }),
                }),
              ],
            }),
            jsx('div', { className: 'dsse-git-dialog-body', children: props.children }),
          ],
        }),
      })
    }

    /**
     * The Git card: three lines of workspace truth, expanded into files.
     *
     * ## Why it is a component and not a field on the panel
     *
     * The read costs a process. Mounting it is therefore the permission to read:
     * `topCard === 'git'` is the only condition under which the column draws
     * this, and switching away unmounts it — which aborts the request in flight
     * and takes the timer with it. There is no "hidden but cheaper" mode, and
     * that is the point.
     *
     * ## The three lines
     *
     * 1. repository name, plus a badge saying whether this checkout is the
     *    repository itself or a linked worktree, and an amber badge when a merge
     *    or a rebase is in progress (that state is the reason a `git status`
     *    looks strange, so hiding it would make the card lie by omission);
     * 2. branch (or `HEAD @ <sha>` when detached, or "no commits yet" when
     *    unborn) and the upstream distance;
     * 3. how dirty the tree is — or, when it is clean, the newest commit, which
     *    is the only thing left worth saying.
     *
     * ## What it never does on its own
     *
     * Nothing runs from a timer or a render: every write is one click on this
     * card, goes to a `/git/*` route, and runs in the conversation's own
     * workspace. The card never fills the composer with an instruction for the
     * model to carry out, so a misclick cannot spend a turn or move the
     * conversation's context. Branch, commit and push answers come back as data;
     * the review is a separate child, delivered to the caller.
     *
     * @param {object} props - the card's props.
     * @param {string} props.sessionId - the conversation whose workspace it is.
     * @param {boolean} props.expanded - whether the file/commit list is open.
     * @param {number} props.refresh - a counter; each bump asks for a fresh read.
     * @param {number} [props.pulse] - a counter bumped by an SSE frame; each bump
     *   asks for a normal read (the server's cache absorbs bursts).
     * @param {(has: boolean) => void} [props.onDetails] - whether there is
     *   anything to expand, so the header's arrow can hide itself when there is not.
     * @param {() => void} [props.onChanged] - a write landed; re-read now rather
     *   than waiting for the fifteen-second fallback.
     * @returns {any} the card.
     */
    function GitTopCard(props) {
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const expanded = props.expanded === true
      const refresh = Number.isFinite(props.refresh) ? props.refresh : 0
      const pulse = Number.isFinite(props.pulse) ? props.pulse : 0
      const onDetails = typeof props.onDetails === 'function' ? props.onDetails : null
      const [model, setModel] = React.useState({ value: undefined, note: '' })
      const request = React.useRef(0)
      const askRef = React.useRef(null)
      // The last answer that actually described a workspace. The server reports a
      // timeout or a fifteen-second cooldown as **HTTP 200** with
      // `available: false`, so `call()` resolves and the catch below never sees
      // it. Overwriting a good snapshot with that answer would blank the card for
      // the whole cooldown window, which is precisely what "keep the last good
      // snapshot" promises against.
      const lastGood = React.useRef(undefined)
      // The last refresh counter this instance has answered. The counter lives in
      // the parent and is never reset, so without this a card that was refreshed
      // once would treat every later **mount** as a fresh forced read: re-entering
      // the Git segment would issue the mount read and a `refresh=1` read at the
      // same moment, and the forced one skips the server's two-second cache — two
      // processes where the cost model promises one.
      const seenRefresh = React.useRef(refresh)

      React.useEffect(() => {
        if (sessionId === '') {
          setModel({ value: undefined, note: '' })
          return undefined
        }
        let live = true
        let timer = null
        let pending = null
        const hiddenNow = () => {
          try {
            return typeof document !== 'undefined' && document.visibilityState === 'hidden'
          } catch {
            return false
          }
        }
        let hidden = hiddenNow()
        // A different conversation is a different repository. Anything held from
        // the last one has to go before the first request, or the card shows one
        // workspace's branch under another workspace's name.
        lastGood.current = undefined
        setModel({ value: undefined, note: '' })

        const schedule = (ms) => {
          if (live === false || hidden === true) return
          if (timer !== null) { clearTimeout(timer); timer = null }
          timer = setTimeout(() => { void ask(false) }, ms)
        }
        const ask = async (force) => {
          if (live === false || hidden === true) return
          if (timer !== null) { clearTimeout(timer); timer = null }
          // A newer read supersedes the one still in flight, so the older one is
          // cancelled rather than left to finish against the same socket: its
          // ticket would be stale anyway, and two `/git` reads for one question
          // is exactly the cost this card's polling model promises against.
          if (pending !== null) { pending.abort(); pending = null }
          const ticket = ++request.current
          const controller = new AbortController()
          pending = controller
          try {
            const query = `?agent=${encodeURIComponent(sessionId)}${force === true ? '&refresh=1' : ''}`
            const answer = await call(`/git${query}`, { signal: controller.signal })
            if (live === false || ticket !== request.current) return
            // A 200 that says "not available" is the server's cooldown or timeout
            // answer, not a broken request. With a snapshot already on screen it
            // becomes a note; only a session that has never answered gets the
            // unavailable empty state.
            if (answer?.available === false && lastGood.current !== undefined) {
              setModel({ value: lastGood.current, note: String(answer.reason ?? '状态暂时读不到') })
              schedule(GIT_POLL_MS)
              return
            }
            if (answer?.available !== false) lastGood.current = answer
            setModel({ value: answer, note: '' })
            schedule(GIT_POLL_MS)
          } catch (failure) {
            if (live === false || ticket !== request.current) return
            // An abort is this component's own doing (unmount, a backgrounded
            // tab, a newer request). Reporting it as a failure would put an
            // error line on a card nobody is looking at.
            if (failure?.name === 'AbortError') return
            // The last good snapshot stays on screen. A card that blanks itself
            // on a transient failure loses the one piece of information it had.
            setModel((prior) => ({ value: prior.value, note: '状态暂时读不到，稍后自动重试' }))
            schedule(GIT_POLL_MS)
          } finally {
            if (pending === controller) pending = null
          }
        }
        askRef.current = ask
        const onVisibility = () => {
          const next = hiddenNow()
          if (next === hidden) return
          hidden = next
          if (hidden === true) {
            if (timer !== null) { clearTimeout(timer); timer = null }
            if (pending !== null) { pending.abort(); pending = null }
            return
          }
          // Back in front: the answer on screen is as old as the time away.
          void ask(false)
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', onVisibility)
        }
        if (hidden === false) void ask(false)
        return () => {
          live = false
          if (timer !== null) clearTimeout(timer)
          if (pending !== null) pending.abort()
          if (askRef.current === ask) askRef.current = null
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisibility)
          }
        }
      }, [sessionId])

      // The header's refresh button bumps a counter instead of reaching into
      // this component: a second effect keeps the snapshot on screen while the
      // forced read is in flight, where re-running the effect above would clear
      // it and flash the card for an answer that is usually identical.
      React.useEffect(() => {
        if (refresh === seenRefresh.current) return
        seenRefresh.current = refresh
        if (askRef.current !== null) void askRef.current(true)
      }, [refresh])

      // An SSE frame is a non-forced nudge: the panel payload moved, so the
      // working tree probably did too. Same replay guard as `refresh` — the
      // counter lives in the parent and a re-mounted card must not replay it.
      const seenPulse = React.useRef(pulse)
      React.useEffect(() => {
        if (pulse === seenPulse.current) return
        seenPulse.current = pulse
        if (askRef.current !== null) void askRef.current(false)
      }, [pulse])

      const value = model.value
      const isRepo = value?.isRepo === true
      const files = Array.isArray(value?.files) ? value.files : []
      const commits = Array.isArray(value?.commits) ? value.commits : []
      // The working directory and the host's own directory menu, read from the
      // standard props the panel hands every section. A host that does not merge
      // them simply gets a row without a menu.
      const host = props.host !== null && typeof props.host === 'object' ? props.host : {}
      const useProjection = typeof host.useProjection === 'function' ? host.useProjection : () => undefined
      const useSessions = typeof host.useSessions === 'function' ? host.useSessions : () => undefined
      const useWorkspaces = typeof host.useWorkspaces === 'function' ? host.useWorkspaces : () => undefined
      const useContextMenu = typeof host.useContextMenu === 'function' ? host.useContextMenu : () => ({ getTriggerProps: () => ({}) })
      const projectedDir = useProjection('workingDirectory')
      const createdInDir = useSessions((snapshot) => snapshot?.byId?.[sessionId]?.cwd)
      const workspaceDir = useWorkspaces((snapshot) => snapshot?.items?.find((item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId))?.path)
      const dirPath = projectedDir ?? createdInDir ?? workspaceDir ?? (typeof value?.cwd === 'string' && value.cwd !== '' ? value.cwd : undefined)
      const contextMenu = useContextMenu()
      const dirTarget = dirPath === undefined ? undefined : { kind: 'directory', value: { sessionId, path: dirPath } }
      const dirTrigger = dirTarget === undefined ? {} : (contextMenu?.getTriggerProps?.(dirTarget) ?? {})
      const dirMenu = dirTarget === undefined || typeof host.renderFactorySlot !== 'function'
        ? null
        : host.renderFactorySlot('contextMenu.button', { target: dirTarget, label: '目录操作' })
      const dirName = dirPath === undefined
        ? ''
        : (String(dirPath).split(/[\\/]/).filter((part) => part !== '').pop() ?? '')
      const hasDetails = isRepo === true && (files.length > 0 || commits.length > 0)
      React.useEffect(() => {
        if (onDetails !== null) onDetails(hasDetails)
      }, [hasDetails, onDetails])

      // ---- the action state -------------------------------------------------
      // One panel at a time: the branch picker, a new-branch form, the dirty-tree
      // confirmation, or the commit dialog. `write` is the action in flight, and
      // it is what disables the controls while a git command runs.
      const [panel, setPanel] = React.useState(null)
      const [write, setWrite] = React.useState('')
      const [panelError, setPanelError] = React.useState('')
      const [branches, setBranches] = React.useState(undefined)
      const [branchQuery, setBranchQuery] = React.useState('')
      const [pendingSwitch, setPendingSwitch] = React.useState(null)
      const [message, setMessage] = React.useState('')
      const [includeUnstaged, setIncludeUnstaged] = React.useState(true)
      const [targetMode, setTargetMode] = React.useState('current')
      const [newBranch, setNewBranch] = React.useState('')
      const [reviewLive, setReviewLive] = React.useState(null)
      const [flash, setFlash] = React.useState('')
      const flashTimer = React.useRef(null)

      React.useEffect(() => () => {
        if (flashTimer.current !== null) clearTimeout(flashTimer.current)
      }, [])

      // A different conversation is a different repository and a different
      // review. A dialog left open from the last one would show its branch list
      // and its draft under the new name, and "审查中…" would name a child of the
      // other session.
      React.useEffect(() => {
        setPanel(null)
        setPendingSwitch(null)
        setBranches(undefined)
        setBranchQuery('')
        setMessage('')
        setNewBranch('')
        setReviewLive(null)
        setPanelError('')
        setWrite('')
        setFlash('')
        if (flashTimer.current !== null) { clearTimeout(flashTimer.current); flashTimer.current = null }
      }, [sessionId])

      const say = (text) => {
        setFlash(text)
        if (flashTimer.current !== null) clearTimeout(flashTimer.current)
        flashTimer.current = setTimeout(() => { flashTimer.current = null; setFlash('') }, 4000)
      }

      // A dialog renders `panelError`; the footer has no such line. A refusal
      // raised from the footer (no right sidebar, no spawn provider, a rejected
      // push) would otherwise vanish the moment the busy state ends.
      const fail = (text) => {
        if (panel === null) say(text)
        else setPanelError(text)
      }

      // The branch list is asked for only while the picker is open — nothing on
      // this card polls a branch list.
      React.useEffect(() => {
        if (panel?.kind !== 'branches' || sessionId === '') return undefined
        let live = true
        setPanelError('')
        const timer = setTimeout(async () => {
          try {
            const answer = await call(`/git/branches?agent=${encodeURIComponent(sessionId)}&q=${encodeURIComponent(branchQuery)}`)
            if (live !== true) return
            // A refusal is a 200 with `ok:false` inside the payload, not a thrown
            // error, so it has to be kept to be shown.
            setBranches(answer?.ok === false ? { ok: false, error: String(answer.error ?? '读取分支列表失败。') } : answer)
          } catch (failure) {
            if (live === true) setPanelError(String(failure?.message ?? failure))
          }
        }, branchQuery === '' ? 0 : 200)
        return () => { live = false; clearTimeout(timer) }
      }, [panel?.kind, branchQuery, sessionId])

      // While a review this card started is running, follow the child through the
      // host's own session-status table. Nothing polls in the ordinary case: the
      // table pushes, and a child the table has never heard of is asked for once
      // through the light preview route rather than through an activity list.
      React.useEffect(() => {
        if (reviewLive === null || sessionId === '') return undefined
        let live = true
        let misses = 0
        let seenRunning = false
        let timer = null
        const source = sessionStatus
        const childId = String(reviewLive.childId ?? '')
        const readRunning = () => {
          try {
            const row = source?.getSnapshot?.()?.get?.(childId)
            return typeof row?.running === 'boolean' ? row.running : undefined
          } catch {
            return undefined
          }
        }
        const settle = () => { if (live === true) setReviewLive(null) }
        const check = async () => {
          if (live === false) return
          const running = readRunning()
          if (running === true) {
            seenRunning = true
            misses = 0
          } else if (running === false && seenRunning === true) {
            settle()
            return
          } else {
            try {
              const answer = await call(`/subagent-preview?agent=${encodeURIComponent(sessionId)}&child=${encodeURIComponent(childId)}`)
              if (live === false) return
              if (answer?.available === true && answer.live === true) {
                seenRunning = true
                misses = 0
              } else {
                misses += 1
                if (misses >= 3) { settle(); return }
              }
            } catch {
              misses += 1
              if (misses >= 3) { settle(); return }
            }
          }
          if (live === true) timer = setTimeout(() => { void check() }, 2500)
        }
        const off = typeof source?.subscribe === 'function' ? source.subscribe(() => { void check() }) : undefined
        timer = setTimeout(() => { void check() }, 1200)
        return () => {
          live = false
          if (timer !== null) clearTimeout(timer)
          if (typeof off === 'function') off()
        }
      }, [reviewLive, sessionId])

      if (value === undefined) {
        // Nothing yet, or a session with no directory. One quiet line: the card
        // has no room for a spinner and nothing to reserve space for. The failure
        // note belongs here too — with no snapshot to keep, this is the only
        // branch a first failed read can reach, and without it the card would say
        // "reading" for ever while it retried every fifteen seconds.
        return jsx('div', {
          className: 'dsse-git',
          children: jsx('div', {
            className: 'dsse-git-row',
            children: jsx('span', {
              className: 'dsse-git-repo',
              children: sessionId === '' ? '未选择会话' : (model.note === '' ? '正在读取工作区…' : model.note),
            }),
          }),
        })
      }

      if (value.available === false) {
        return jsx('div', {
          className: 'dsse-git',
          children: jsxs('div', {
            className: 'dsse-git-empty',
            children: [
              gitIcon('repo'),
              jsx('span', { title: String(value.reason ?? ''), children: String(value.reason ?? '无法读取工作区') }),
            ],
          }),
        })
      }

      if (isRepo !== true) {
        // Not a repository, but still a directory: the first row keeps the same
        // shape as the repository case, and the second line says what is missing.
        return jsxs('div', {
          className: 'dsse-git',
          children: [
            jsxs('div', {
              className: 'dsse-git-row',
              ...dirTrigger,
              children: [
                gitIcon('repo'),
                jsx('span', {
                  className: 'dsse-git-repo',
                  title: String(dirPath ?? value?.cwd ?? ''),
                  children: dirName !== '' ? dirName : (String(value?.cwd ?? '') || '工作区'),
                }),
                jsxs('div', {
                  className: 'dsse-git-badges',
                  children: [jsx('span', { className: 'dsse-git-pill', 'data-tone': 'neutral', children: '本地' })],
                }),
                dirMenu === null ? null : jsx('span', { className: 'dsse-git-menu', children: dirMenu }, 'menu'),
              ],
            }),
            jsxs('div', {
              className: 'dsse-git-row',
              children: [jsx('span', { className: 'dsse-git-empty', children: '当前目录未关联 Git 仓库' })],
            }),
          ],
        })
      }

      const unborn = value.unborn === true
      const detached = value.detached === true
      const worktree = value.worktree === true
      const stateLabel = GIT_STATE_LABELS[String(value.repoState ?? '')]
      const counts = value.counts ?? {}
      const dirty = Number(counts.dirty) || 0
      const ahead = Number(value.ahead) || 0
      const behind = Number(value.behind) || 0
      const additions = Number(value.additions) || 0
      const deletions = Number(value.deletions) || 0
      const upstream = typeof value.upstream === 'string' ? value.upstream : ''
      const branch = typeof value.branch === 'string' ? value.branch : ''
      const branchLabel = unborn === true
        ? '未初始化提交'
        : detached === true
          ? `HEAD @ ${String(value.oid ?? '')}`
          : (branch === '' ? '（未命名分支）' : branch)
      // The instruction a footer button writes names a branch whenever there is
      // one; a detached HEAD has no branch to commit onto, so it says "当前改动".
      const branchWord = branch === '' ? '当前' : `${branch} 分支`

      const sync = unborn === true || detached === true || upstream === ''
        ? jsx('span', {
            className: 'dsse-git-sync-none',
            children: unborn === true ? '无上游' : detached === true ? '游离态' : '无上游',
          })
        : ahead === 0 && behind === 0
          ? jsx('span', { className: 'dsse-git-sync-ok', children: '已同步' })
          : [
              ahead > 0 ? jsx('span', { className: 'dsse-git-sync-up', children: `↑${ahead}` }, 'up') : null,
              behind > 0 ? jsx('span', { className: 'dsse-git-sync-down', children: `↓${behind}` }, 'down') : null,
            ]

      const copyText = (event, text) => {
        spawnSparks(event?.currentTarget)
        try {
          if (typeof navigator !== 'undefined') navigator.clipboard?.writeText?.(text)?.catch?.(() => {})
        } catch {
          // Clipboard permission is the host's. The row is still a visible
          // affordance when it is denied; nothing here depends on the write.
        }
        const element = event?.currentTarget
        if (element !== null && element !== undefined && element.dataset !== undefined) {
          element.dataset.copied = 'true'
          setTimeout(() => { if (element.dataset !== undefined) element.dataset.copied = 'false' }, 1200)
        }
      }

      const parts = []
      if ((Number(counts.conflicted) || 0) > 0) parts.push(`冲突 ${Number(counts.conflicted)}`)
      if ((Number(counts.staged) || 0) > 0) parts.push(`暂存 ${Number(counts.staged)}`)
      if ((Number(counts.unstaged) || 0) > 0) parts.push(`改动 ${Number(counts.unstaged)}`)
      if ((Number(counts.untracked) || 0) > 0) parts.push(`新增 ${Number(counts.untracked)}`)
      const latest = commits[0]

      // Dispatch the review and stay where the person is. The child runs in the
      // background and the host delivers its settlement to this conversation, so
      // jumping into the subagent's view would take the leader out of its own
      // conversation for no reason.
      const startReview = async () => {
        if (write !== '' || sessionId === '') return
        if (reviewLive !== null) {
          say('该会话已有 AI 自审在运行')
          return
        }
        setWrite('review')
        setPanelError('')
        try {
          const answer = await gitAction('review', { agent: sessionId })
          if (answer?.ok === false) { fail(String(answer.error ?? '无法启动 AI 自审')); return }
          setReviewLive({ childId: answer.childId, uri: answer.uri, address: answer.address })
          if (panel !== null) setPanel(null)
          say(answer.alreadyRunning === true ? '该会话已有 AI 自审在运行' : '已派发 AI 自审子代理，完成后会回到本对话')
        } catch (failure) {
          fail(String(failure?.message ?? failure))
        } finally {
          setWrite('')
        }
      }

      const switchTo = async (row, preserveChanges) => {
        if (write !== '' || sessionId === '') return
        setWrite('checkout')
        setPanelError('')
        try {
          const answer = await gitAction('checkout', {
            agent: sessionId,
            kind: row.kind,
            name: row.name,
            ...(row.kind === 'remote' ? { remoteRef: row.remoteRef } : {}),
            preserveChanges: preserveChanges === true,
          })
          if (answer?.ok === false) {
            if (answer.code === 'DIRTY_WORKTREE') { setPendingSwitch(row); setPanel({ kind: 'confirm' }); return }
            setPanelError(String(answer.error ?? '切换分支失败'))
            return
          }
          setPanel(null)
          setPendingSwitch(null)
          props.onChanged?.()
          say(answer.stashed === true ? `已切到 ${answer.branch}，改动已恢复` : `已切到 ${answer.branch}`)
        } catch (failure) {
          setPanelError(String(failure?.message ?? failure))
        } finally {
          setWrite('')
        }
      }

      const createBranchNow = async () => {
        if (write !== '' || sessionId === '') return
        const problem = branchNameProblem(newBranch)
        if (problem !== '') { setPanelError(problem); return }
        setWrite('branch')
        setPanelError('')
        try {
          const answer = await gitAction('branch', { agent: sessionId, name: newBranch })
          if (answer?.ok === false) { setPanelError(String(answer.error ?? '新建分支失败')); return }
          setPanel(null)
          setNewBranch('')
          props.onChanged?.()
          say(`已新建并切到 ${answer.branch}`)
        } catch (failure) {
          setPanelError(String(failure?.message ?? failure))
        } finally {
          setWrite('')
        }
      }

      const commitNow = async (push) => {
        if (write !== '' || sessionId === '') return
        if (targetMode === 'new') {
          const problem = branchNameProblem(newBranch)
          if (problem !== '') { setPanelError(problem); return }
        }
        setWrite(push === true ? 'commit-push' : 'commit')
        setPanelError('')
        try {
          const answer = await gitAction('commit', {
            agent: sessionId,
            targetMode,
            ...(targetMode === 'new' ? { newBranch } : {}),
            message,
            includeUnstaged,
            push: push === true,
          })
          if (answer?.ok === false) { setPanelError(String(answer.error ?? '提交失败')); return }
          setPanel(null)
          props.onChanged?.()
          if (answer.pushed === true) say(`已提交并推送 ${answer.sha}`)
          else if (answer.pushError !== undefined) say(`提交成功（${answer.sha}），但推送失败：${answer.pushError.message}`)
          else say(`已提交 ${answer.sha}`)
        } catch (failure) {
          setPanelError(String(failure?.message ?? failure))
        } finally {
          setWrite('')
        }
      }

      const pushNow = async () => {
        if (write !== '' || sessionId === '') return
        setWrite('push')
        setPanelError('')
        try {
          const answer = await gitAction('push', { agent: sessionId })
          if (answer?.ok === false) { fail(String(answer.error ?? '推送失败')); return }
          // The push can be pressed from the commit dialog as well as the footer;
          // a dialog left open would cover the card and the confirmation.
          if (panel !== null) setPanel(null)
          props.onChanged?.()
          say(answer.setUpstream === true ? '已推送并设置上游' : '已推送')
        } catch (failure) {
          fail(String(failure?.message ?? failure))
        } finally {
          setWrite('')
        }
      }

      // Whether this Host can draw the Host's own diff view. `hasSidebarTab`
      // answering `undefined` means there is no tab registry to ask — not that
      // the view is missing — so the card attempts the diff and lets the preview
      // catch a refusal.
      //
      // The row predicates below are shared with the section head on purpose: a
      // head that promises "点击查看差异" above a list of inert labels is the same
      // defect as a row that looks clickable and does nothing. Both are gated on
      // `canOpen` too — a host with no right sidebar at all offers neither.
      const canOpen = typeof openResource === 'function'
      const diffAvailable = typeof hasSidebarTab === 'function' ? hasSidebarTab('forge-changes') === true : true
      const rowCanDiff = (file) => diffAvailable === true
        && typeof file?.diffAddress === 'string' && file.diffAddress.length > 0
        && typeof file?.path === 'string' && file.path.length > 0
      const rowCanPreview = (file) => typeof file?.address === 'string' && file.address.length > 0
      const anyDiff = canOpen === true && files.some(rowCanDiff)
      const anyPreview = canOpen === true && files.some(rowCanPreview)

      const fileRow = (file) => {
        const partsOfPath = gitPathParts(file?.path)
        // Which view this row opens. `diffAddress` is the Host's own changes view
        // (registered by the forge bundle as `forge-changes`), which shows what
        // changed and renders deletions and binary edits natively; `address` is a
        // plain file preview, which shows the current text only. The diff is the
        // answer to "what changed", so it wins whenever this Host can render it.
        const hasDiff = rowCanDiff(file)
        const hasPreview = rowCanPreview(file)
        const openable = (hasDiff === true || hasPreview === true) && canOpen
        const open = () => {
          if (openable === false) return
          // The diff first, and the preview only when that call refuses. A host
          // that registers no `forge-changes` type throws here (the resource type
          // is unknown to it), which is exactly the case the fallback exists for —
          // `hasSidebarTab` is often unavailable, so the attempt is the probe.
          if (hasDiff === true) {
            try {
              openResource(file.diffAddress, { params: { path: file.path } })
              return
            } catch {
              /* fall through to the preview */
            }
          }
          if (hasPreview === true) {
            try {
              openResource(file.address)
            } catch {
              // A sidebar with no adopted conversation refuses; the row stays a
              // label rather than an error on a monitoring card.
            }
          }
        }
        // A row that cannot open is a label, not a disabled button: it must not
        // take focus, must not read as a button to a screen reader, and must not
        // show a focus ring. That is the same rule the output card follows, and
        // `docs/35` §Ⅲ.4 names the alternative ("a row that looks clickable and
        // does nothing") as forbidden.
        const interaction = openable === true
          ? {
              role: 'button',
              tabIndex: 0,
              onClick: open,
              onKeyDown: (event) => {
                // The copy button inside this row bubbles its own Enter/Space
                // here; without this an attempt to copy the path would open the
                // preview instead.
                if (event?.target !== event?.currentTarget) return
                if (event?.key === 'Enter' || event?.key === ' ') {
                  event.preventDefault?.()
                  open()
                }
              },
            }
          : {}
        return jsxs('div', {
          className: 'dsse-git-file',
          'data-openable': openable === true ? 'true' : 'false',
          title: `${file?.path ?? ''}${file?.staged === true ? '（已暂存）' : ''}`,
          ...interaction,
          children: [
            jsx('span', { className: 'dsse-git-st', 'data-st': String(file?.status ?? 'M'), children: String(file?.status ?? 'M') }),
            jsxs('div', {
              className: 'dsse-git-fpath',
              children: [
                jsx('span', { className: 'dsse-git-fname', children: partsOfPath.name }),
                partsOfPath.dir === '' ? null : jsx('span', { className: 'dsse-git-fdir', children: partsOfPath.dir }),
              ],
            }),
            jsxs('div', {
              className: 'dsse-git-fstat',
              children: [
                Number(file?.additions) > 0 ? jsx('span', { className: 'dsse-git-add', children: `+${file.additions}` }) : null,
                Number(file?.deletions) > 0 ? jsx('span', { className: 'dsse-git-del', children: `-${file.deletions}` }) : null,
              ],
            }),
            jsx('button', {
              type: 'button',
              className: 'dsse-git-fcopy',
              title: '复制相对路径',
              onClick: (event) => {
                event?.stopPropagation?.()
                copyText(event, String(file?.path ?? ''))
              },
              children: '复制路径',
            }),
          ],
        }, `f:${file?.path ?? ''}`)
      }

      const detail = expanded === false || hasDetails === false ? null : jsxs('div', {
        className: 'dsse-git-detail',
        children: [
          files.length === 0 ? null : jsxs('div', {
            className: 'dsse-git-files',
            children: [
              jsxs('div', {
                className: 'dsse-git-sec-head',
                children: [
                  jsx('span', { children: `变更文件 (${Number(value.totalFiles) || files.length})` }),
                  // Only promise what the list can deliver: "diff" when this Host
                  // has the changes view for at least one row, else the plain
                  // preview, else nothing at all (a list of unroutable rows).
                  anyDiff === true
                    ? jsx('span', { children: '点击查看差异' })
                    : (anyPreview === true ? jsx('span', { children: '点击打开右栏' }) : null),
                ],
              }),
              ...files.map(fileRow),
              value.truncated === true && Number(value.totalFiles) > files.length
                ? jsx('div', { className: 'dsse-git-more', children: `+其余 ${Number(value.totalFiles) - files.length} 个` })
                : null,
            ],
          }),
          commits.length === 0 ? null : jsxs('div', {
            className: 'dsse-git-commits',
            children: [
              jsxs('div', {
                className: 'dsse-git-sec-head',
                children: [
                  jsx('span', { children: `最近提交 (${commits.length})` }),
                  jsx('span', { children: '点 SHA 复制' }),
                ],
              }),
              ...commits.map((commit) => jsxs('div', {
                className: 'dsse-git-commit',
                role: 'button',
                tabIndex: 0,
                title: `${commit?.sha ?? ''} · ${commit?.subject ?? ''}`,
                onClick: (event) => copyText(event, String(commit?.sha ?? '')),
                onKeyDown: (event) => {
                  if (event?.key === 'Enter' || event?.key === ' ') {
                    event.preventDefault?.()
                    copyText(event, String(commit?.sha ?? ''))
                  }
                },
                children: [
                  jsx('span', { className: 'dsse-git-sha', children: String(commit?.sha ?? '') }),
                  jsx('span', { className: 'dsse-git-cmsg', children: String(commit?.subject ?? '') }),
                  jsx('span', { className: 'dsse-git-ctime', children: formatAgo(Number(commit?.timeSec) * 1000) }),
                ],
              }, `c:${commit?.sha ?? ''}`)),
            ],
          }),
        ],
      })

      const busyWrite = write !== ''
      const rowsForPicker = branches === undefined
        ? []
        : [
            ...(Array.isArray(branches.locals) ? branches.locals : []).map((row) => ({ ...row, kind: 'local' })),
            ...(Array.isArray(branches.remotes) ? branches.remotes : []).map((row) => ({ ...row, kind: 'remote', remoteRef: String(row.name ?? '') })),
          ]
      const pickerFilter = branchSearchForm(branchQuery)
      const pickerRows = rowsForPicker
        .filter((row) => pickerFilter === '' || branchSearchForm(row.name).includes(pickerFilter))
        .slice(0, 60)

      const panels = panel === null ? null : (() => {
        if (panel.kind === 'branches') {
          return jsx(GitDialog, {
            title: '切换分支',
            busy: busyWrite,
            onClose: () => { setPanel(null); setBranchQuery('') },
            children: [
              jsx('input', {
                className: 'dsse-git-input',
                autoFocus: true,
                disabled: busyWrite,
                placeholder: '搜索分支…',
                'aria-label': '搜索分支',
                value: branchQuery,
                onChange: (event) => setBranchQuery(String(event?.target?.value ?? '')),
              }, 'q'),
              panelError === '' ? null : jsx('p', { className: 'dsse-git-error', children: panelError }),
              branches?.ok === false ? jsx('p', { className: 'dsse-git-error', children: String(branches.error ?? '读取分支列表失败。') }) : null,
              branches?.ok !== false && pickerRows.length === 0
                ? jsx('p', { className: 'dsse-git-hint', children: branches === undefined ? '正在读取分支…' : '没有匹配的分支' })
                : null,
              ...pickerRows.map((row) => jsxs('div', {
                className: 'dsse-git-branch-row',
                'data-current': row.current === true ? 'true' : 'false',
                'data-kind': row.kind,
                role: 'button',
                tabIndex: busyWrite === true ? -1 : 0,
                'aria-disabled': busyWrite === true ? 'true' : 'false',
                title: row.kind === 'remote' ? `${String(row.name ?? '')}（远端）` : String(row.name ?? ''),
                onClick: () => { if (row.current !== true && busyWrite === false) void switchTo(row, false) },
                onKeyDown: (event) => {
                  if (event?.target !== event?.currentTarget) return
                  if ((event?.key === 'Enter' || event?.key === ' ') && row.current !== true && busyWrite === false) {
                    event.preventDefault?.()
                    void switchTo(row, false)
                  }
                },
                children: [
                  jsx('span', { className: 'dsse-git-branch-name', children: String(row.name ?? '') }),
                  row.current === true ? jsx('span', { className: 'dsse-git-branch-tag', children: '✓ 当前' }) : null,
                  row.kind === 'remote' ? jsx('span', { className: 'dsse-git-branch-tag', children: '跟踪' }) : null,
                  row.current === true ? jsx('button', {
                    type: 'button',
                    className: 'dsse-git-fcopy',
                    style: { display: 'inline-flex' },
                    title: '复制分支名',
                    onClick: (event) => { event?.stopPropagation?.(); copyOne(event, String(row.name ?? '')) },
                    children: '复制',
                  }) : null,
                ],
              }, `${row.kind}:${row.name}`)),
              jsx('button', {
                type: 'button',
                className: 'dsse-git-ghost',
                disabled: busyWrite,
                onClick: () => { setPanelError(''); setNewBranch(''); setPanel({ kind: 'new' }) },
                children: '+ 新建分支…',
              }),
            ],
          })
        }
        if (panel.kind === 'review') {
          return jsx(GitDialog, {
            title: 'AI 自审',
            busy: busyWrite,
            onClose: () => setPanel(null),
            children: [
              jsx('p', { className: 'dsse-git-hint', children: '即将启动一次性子代理进行代码审查。' }),
              jsx('p', { className: 'dsse-git-hint', children: '审查会消耗模型 token，并且在后台静默进行；完成后结论会发回本对话。' }),
              panelError === '' ? null : jsx('p', { className: 'dsse-git-error', children: panelError }),
              jsxs('div', {
                className: 'dsse-git-rowline',
                style: { justifyContent: 'flex-end' },
                children: [
                  jsx('button', { type: 'button', className: 'dsse-git-ghost', disabled: busyWrite, onClick: () => setPanel(null), children: '取消' }),
                  jsx('button', {
                    type: 'button',
                    className: 'dsse-git-primary',
                    disabled: busyWrite,
                    onClick: () => { void startReview() },
                    children: write === 'review' ? '派发中…' : '确认并派发',
                  }),
                ],
              }),
            ],
          })
        }
        if (panel.kind === 'new') {
          const problem = newBranch === '' ? '' : branchNameProblem(newBranch)
          return jsx(GitDialog, {
            title: '新建分支',
            busy: busyWrite,
            onClose: () => setPanel(null),
            children: [
              jsx('input', {
                className: 'dsse-git-input',
                autoFocus: true,
                disabled: busyWrite,
                placeholder: '例如 feature/login',
                'aria-label': '新分支名',
                value: newBranch,
                onChange: (event) => setNewBranch(String(event?.target?.value ?? '')),
              }),
              problem === '' ? null : jsx('p', { className: 'dsse-git-hint', children: problem }),
              panelError === '' ? null : jsx('p', { className: 'dsse-git-error', children: panelError }),
              jsxs('div', {
                className: 'dsse-git-rowline',
                style: { justifyContent: 'flex-end' },
                children: [
                  jsx('button', { type: 'button', className: 'dsse-git-ghost', disabled: busyWrite, onClick: () => setPanel(null), children: '取消' }),
                  jsx('button', {
                    type: 'button',
                    className: 'dsse-git-primary',
                    disabled: busyWrite || newBranch === '' || problem !== '',
                    onClick: () => { void createBranchNow() },
                    children: write === 'branch' ? '创建中…' : '新建并切换',
                  }),
                ],
              }),
            ],
          })
        }
        if (panel.kind === 'confirm') {
          const target = pendingSwitch
          return jsx(GitDialog, {
            title: '有未提交的改动',
            busy: busyWrite,
            onClose: () => { setPanel(null); setPendingSwitch(null) },
            children: [
              jsx('p', { className: 'dsse-git-hint', children: `切到 ${String(target?.name ?? '')} 前需要先保存当前改动。` }),
              panelError === '' ? null : jsx('p', { className: 'dsse-git-error', children: panelError }),
              jsxs('div', {
                className: 'dsse-git-rowline',
                style: { justifyContent: 'flex-end' },
                children: [
                  jsx('button', { type: 'button', className: 'dsse-git-ghost', disabled: busyWrite, onClick: () => { setPanel(null); setPendingSwitch(null) }, children: '取消' }),
                  jsx('button', {
                    type: 'button',
                    className: 'dsse-git-primary',
                    disabled: busyWrite || target === undefined || target === null,
                    onClick: () => { if (target !== undefined && target !== null) void switchTo(target, true) },
                    children: write === 'checkout' ? '切换中…' : '保存改动并检出',
                  }),
                ],
              }),
            ],
          })
        }
        return jsx(GitDialog, {
          title: '提交或推送',
          busy: busyWrite,
          onClose: () => setPanel(null),
          children: [
            jsxs('div', {
              className: 'dsse-git-field',
              children: [
                jsx('span', { children: '目标分支' }),
                jsxs('div', {
                  className: 'dsse-git-rowline',
                  children: [
                    jsx('button', {
                      type: 'button',
                      className: 'dsse-git-act',
                      'aria-pressed': targetMode === 'current' ? 'true' : 'false',
                      disabled: busyWrite || detached === true,
                      onClick: () => setTargetMode('current'),
                      children: branch === '' ? '当前分支' : `当前分支 · ${branch}`,
                    }),
                    jsx('button', {
                      type: 'button',
                      className: 'dsse-git-act',
                      'aria-pressed': targetMode === 'new' ? 'true' : 'false',
                      disabled: busyWrite,
                      onClick: () => setTargetMode('new'),
                      children: '+ 新建分支',
                    }),
                  ],
                }),
              ],
            }),
            targetMode === 'new' ? jsx('input', {
              className: 'dsse-git-input',
              disabled: busyWrite,
              placeholder: '新分支名',
              'aria-label': '新分支名',
              value: newBranch,
              onChange: (event) => setNewBranch(String(event?.target?.value ?? '')),
            }) : null,
            targetMode === 'new' && newBranch !== '' && branchNameProblem(newBranch) !== ''
              ? jsx('p', { className: 'dsse-git-hint', children: branchNameProblem(newBranch) })
              : null,
            jsxs('div', {
              className: 'dsse-git-field',
              children: [
                jsx('span', { children: '提交说明' }),
                jsx('textarea', {
                  className: 'dsse-git-textarea',
                  disabled: busyWrite,
                  placeholder: '输入提交说明（留空则由 AI 生成）…',
                  'aria-label': '提交说明',
                  value: message,
                  onChange: (event) => { setMessage(String(event?.target?.value ?? '')) },
                }),
              ],
            }),
            jsx('label', {
              className: 'dsse-git-check',
              children: [
                jsx('input', {
                  type: 'checkbox',
                  checked: includeUnstaged,
                  disabled: busyWrite,
                  onChange: (event) => { setIncludeUnstaged(event?.target?.checked === true) },
                }),
                jsx('span', { children: '包含未暂存变更' }),
              ],
            }),
            panelError === '' ? null : jsx('p', { className: 'dsse-git-error', children: panelError }),
            jsxs('div', {
              className: 'dsse-git-rowline',
              children: [
                jsx('button', {
                  type: 'button',
                  className: 'dsse-git-ghost',
                  disabled: busyWrite || detached === true,
                  onClick: () => { void pushNow() },
                  children: write === 'push' ? '推送中…' : '推送',
                }),
                jsx('span', { className: 'dsse-git-spacer' }),
                jsx('button', {
                  type: 'button',
                  className: 'dsse-git-act',
                  disabled: busyWrite,
                  onClick: () => { void commitNow(true) },
                  children: write === 'commit-push' ? '提交中…' : '提交并推送',
                }),
                jsx('button', {
                  type: 'button',
                  className: 'dsse-git-primary',
                  disabled: busyWrite,
                  onClick: () => { void commitNow(false) },
                  children: write === 'commit' ? '提交中…' : '提交',
                }),
              ],
            }),
          ],
        })
      })()

      const footer = dirty > 0
        ? jsxs('div', {
            className: 'dsse-git-foot',
            children: [
              jsx('button', {
                type: 'button',
                className: 'dsse-git-act',
                'data-busy': write === 'review' ? 'true' : 'false',
                disabled: busyWrite,
                title: '启动一次性子代理进行代码审查（消耗 token）',
                onClick: () => {
                  if (reviewLive !== null) { say('该会话已有 AI 自审在运行'); return }
                  setPanelError('')
                  setPanel({ kind: 'review' })
                },
                children: reviewLive === null && write !== 'review' ? 'AI 自审' : '审查中…',
              }),
              jsx('button', {
                type: 'button',
                className: 'dsse-git-act',
                disabled: busyWrite,
                onClick: () => {
                  setPanelError('')
                  setMessage('')
                  setTargetMode(detached === true ? 'new' : 'current')
                  setPanel({ kind: 'commit' })
                },
                children: '提交或推送',
              }),
            ],
          })
        : (ahead > 0 && unborn === false
            ? jsx('div', {
                className: 'dsse-git-foot',
                children: jsx('button', {
                  type: 'button',
                  className: 'dsse-git-act',
                  disabled: busyWrite,
                  onClick: () => { void pushNow() },
                  children: write === 'push' ? '推送中…' : `推送 ${ahead} 个提交`,
                }),
              })
            : null)


      return jsxs('div', {
        className: 'dsse-git',
        children: [
          jsxs('div', {
            className: 'dsse-git-row',
            ...dirTrigger,
            children: [
              gitIcon('repo'),
              // `repoName` is the basename of the repository root, which is empty
              // when the root is a drive root (`F:/`) — the branch has a fallback
              // and so must this, or the first line is an icon and a badge with
              // nothing between them.
              jsx('span', {
                className: 'dsse-git-repo',
                title: String(value.cwd ?? ''),
                children: String(value.repoName ?? '') || String(value.cwd ?? '') || '工作区',
              }),
              jsxs('div', {
                className: 'dsse-git-badges',
                children: [
                  jsx('span', {
                    className: 'dsse-git-pill',
                    'data-tone': worktree === true ? 'brand' : 'neutral',
                    children: worktree === true ? 'Worktree' : '本地',
                  }),
                  stateLabel === undefined
                    ? null
                    : jsx('span', { className: 'dsse-git-pill', 'data-tone': 'warn', children: stateLabel }),
                ],
              }),
              dirMenu === null ? null : jsx('span', { className: 'dsse-git-menu', children: dirMenu }, 'menu'),
            ],
          }),
          jsxs('div', {
            className: 'dsse-git-row',
            children: [
              jsxs('button', {
                type: 'button',
                className: 'dsse-git-branch-btn',
                'data-copied': 'false',
                title: unborn === true ? '当前分支还没有提交' : `分支：${branchLabel}`,
                'aria-expanded': panel?.kind === 'branches' ? 'true' : 'false',
                onClick: () => {
                  setPanelError('')
                  setBranches(undefined)
                  setBranchQuery('')
                  setPanel(panel?.kind === 'branches' ? null : { kind: 'branches' })
                },
                children: [
                  gitIcon('branch'),
                  jsx('span', { className: 'dsse-git-branch-name', children: branchLabel }),
                ],
              }),
              jsx('div', {
                className: 'dsse-git-sync',
                title: upstream === '' ? '未配置上游分支' : `上游：${upstream}`,
                children: sync,
              }),
            ],
          }),
          dirty > 0
            ? jsxs('div', {
                className: 'dsse-git-summary',
                children: [
                  jsx('span', {
                    className: 'dsse-git-dot',
                    'data-tone': (Number(counts.conflicted) || 0) > 0 ? 'conflict' : 'dirty',
                  }),
                  jsx('span', { children: `${dirty} 处变更` }),
                  jsxs('span', {
                    className: 'dsse-git-counts',
                    children: [
                      jsx('span', { className: 'dsse-git-add', children: `+${additions}` }),
                      jsx('span', { className: 'dsse-git-del', children: `-${deletions}` }),
                    ],
                  }),
                  jsx('span', { className: 'dsse-git-breakdown', children: parts.join(' · ') }),
                ],
              })
            : jsxs('div', {
                className: 'dsse-git-summary',
                children: [
                  jsx('span', { className: 'dsse-git-dot', 'data-tone': 'clean' }),
                  jsx('span', { className: 'dsse-git-clean', children: '工作区干净' }),
                  latest === undefined
                    ? null
                    : jsx('span', {
                        className: 'dsse-git-clean-commit',
                        title: `${latest.sha} ${latest.subject}`,
                        children: `· ${String(latest.subject ?? '')} ${formatAgo(Number(latest.timeSec) * 1000)}`,
                      }),
                ],
              }),
          model.note === '' ? null : jsx('p', { className: 'dsse-git-note', role: 'status', children: model.note }),
          detail,
          footer,
          panels,
          flash === '' ? null : jsx('p', { className: 'dsse-git-note', role: 'status', children: flash }),
        ],
      })
    }

    function SpeedBadge(props) {
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      // The number on screen and the last moment it was real live in refs, not
      // state, and the difference is not stylistic. `ask` closes over whatever
      // the effect saw when it was created, and the effect's only dependency is
      // the session id — so a `seenAt` held in state would be frozen at its mount
      // value for the life of the conversation. That turned the "warm" branch
      // into dead code and, worse, made the linger below unreachable: by the time
      // a reading comes back inactive the number is already gone.
      const [reading, setReading] = React.useState(null)
      // Whether this host has ever answered. The distinction matters: a host
      // without the route must not get a permanent dash in its header, but a
      // host that answered once — even with "idle" — keeps the widget on
      // screen. A readout that only appears while a reply is arriving is a
      // readout nobody can find.
      const [known, setKnown] = React.useState(false)
      // A repaint ticket, and it is load-bearing. The held number outlives the
      // reading that produced it, so when the linger runs out something has to
      // re-render the badge to fall back from it — and nothing else fires at
      // that moment: the pending long poll is waiting on the meter, and an idle
      // meter does not move.
      const [, setTick] = React.useState(0)
      const held = React.useRef({ tps: 0, at: 0, revision: null })
      const request = React.useRef(0)
      // The revision the server last reported. Sent back as `after`, this is what
      // turns the next request into a long poll: the server holds it until the
      // meter moves, so the badge learns about a reply starting without having to
      // ask again and again to find out.
      const revision = React.useRef(null)

      React.useEffect(() => {
        if (sessionId === '') return undefined
        let live = true
        let timer = null
        let repaint = null
        let stopped = false
        // The request in flight, so the cleanup can take it back. A long poll is
        // deliberately unanswered for up to twenty-five seconds; without this the
        // server keeps one connection and one hundred-millisecond interval alive
        // per conversation the reader has already left, and switching a few times
        // in a row leaves the new conversation's first request queued behind
        // them.
        let pending = null
        // A backgrounded tab is a tab nobody is looking at, and a badge that keeps
        // asking over a remote tunnel is paying for answers nobody reads. Only an
        // explicit `visibilityState === 'hidden'` counts: a document stub or an
        // older host without the field must keep its badge, not lose it.
        let hidden = false
        // A different conversation shares this component instance, so anything
        // held from the previous one has to go before the first request: the
        // badge would otherwise show the last conversation's number for up to
        // the linger, which reads as this one's speed and is not. The revision
        // goes with it — it names a position in another conversation's meter.
        held.current = { tps: 0, at: 0, revision: null }
        revision.current = null
        setReading(null)
        // `known` deliberately survives the reset: the question it answers is
        // about the host, not the conversation.

        const schedule = (ms) => {
          if (stopped || hidden) return
          // One ask timer, always. `timer` holds the newest one, so an older one
          // left armed here would be unreachable by the cleanup and would keep
          // polling for the life of the component.
          if (timer !== null) {
            clearTimeout(timer)
            timer = null
          }
          timer = setTimeout(ask, ms)
        }

        const ask = async () => {
          if (hidden === true) return
          // One ask at a time, whatever asked for it. A timer armed by an answer
          // that is still in flight, or one left behind by the direct call on
          // the way back from a background tab, would otherwise become a second
          // poll beside this one — and `schedule` keeps a single variable, so
          // the older timer would be unreachable by the cleanup.
          if (timer !== null) {
            clearTimeout(timer)
            timer = null
          }
          const ticket = ++request.current
          let flight = null
          try {
            // The first request has no revision to name, so it is answered at
            // once — the panel must paint. Every later one waits for a change.
            const after = revision.current
            const query = after === null ? '' : `&after=${after}`
            flight = new AbortController()
            pending = flight
            const askedAt = Date.now()
            const answer = await call(`/speed?agent=${encodeURIComponent(sessionId)}${query}`, { signal: flight.signal })
            if (live === false || ticket !== request.current) return
            const next = answer
            const heldFor = Date.now() - askedAt
            if (typeof next?.revision === 'number' && Number.isFinite(next.revision)) revision.current = next.revision
            const now = Date.now()
            if (next?.active === true && typeof next.tps === 'number' && Number.isFinite(next.tps) && next.tps > 0) {
              // The revision travels with the number: it is the only clock the
              // badge and the server share. `last.at` is stamped by the host and
              // compared here against a client timestamp taken after the
              // response, so over a remote tunnel the two can disagree by the
              // whole round trip — which is exactly the case the settle is
              // supposed to win.
              held.current = { tps: next.tps, at: now, revision: typeof next.revision === 'number' ? next.revision : null }
            }
            setReading(next)
            setKnown(true)
            // The held number outlives the reading that produced it, so the badge
            // has to repaint when it expires — nothing else will. One timer, kept
            // in a variable: two polls in a row while warm would otherwise stack
            // a timer each, and none of them would be cancelled by the cleanup.
            // It is armed for every reading, including a live one: a reply can go
            // quiet for longer than the grace period between paragraphs or while a
            // tool call is assembled, and without this the last live number would
            // stay on screen in the live style until the next answer arrives —
            // which, with a held request, can be most of a minute.
            if (held.current.at !== 0 && hidden === false) {
              if (repaint !== null) clearTimeout(repaint)
              repaint = setTimeout(() => { repaint = null; setTick((count) => count + 1) }, SPEED_LINGER_MS)
            }
            if (next?.active === true) {
              schedule(SPEED_FAST_MS)
              return
            }
            const warm = held.current.at !== 0 && now - held.current.at < SPEED_LINGER_MS * 4
            // How the next request is scheduled depends on what the last one did,
            // not on a constant. `schedule()` runs after the await, so any delay
            // chosen here is dead time *after* an answer has already arrived.
            // A reply that took about the server's whole window was held on
            // purpose: the meter had not moved, and the right move is to ask
            // again now, so the next change is caught the instant it happens.
            // Anything else — a near-instant answer — means this host ignored
            // `after` and is a plain read; then a slow clock is the only thing
            // between the badge and a spin loop.
            const wasHeld = heldFor >= SPEED_WAIT_MS / 2
            if (wasHeld === true) {
              schedule(0)
              return
            }
            schedule(warm === true ? SPEED_SLOW_MS : SPEED_IDLE_MS)
          } catch {
            if (live === false) return
            // A request that was taken back — by a backgrounded tab, or by the
            // next ask — is not a failure of this badge. Scheduling from it would
            // put a second poll beside one that is already running, or wake a tab
            // nobody is looking at.
            if (flight !== null && pending !== flight) return
            // A panel that vanishes because one request failed is worse than a
            // stale number: keep the last reading and try again on the idle
            // clock, which is also what happens when the route is simply absent
            // (an older host half). Retrying on the slow clock instead would knock
            // on a host that is merely restarting once every two seconds — five
            // times as often — for as long as the restart takes.
            schedule(SPEED_IDLE_MS)
          }
        }

        const watchesVisibility = typeof document !== 'undefined' && typeof document.addEventListener === 'function'
        const onVisibility = () => {
          const nowHidden = document.visibilityState === 'hidden'
          if (nowHidden === hidden) return
          hidden = nowHidden
          if (hidden === true) {
            // Nothing is scheduled and nothing is in flight once this returns: the
            // timers are cleared and the long poll is taken back, so a tab left in
            // the background costs zero requests until somebody looks at it again.
            if (timer !== null) {
              clearTimeout(timer)
              timer = null
            }
            if (repaint !== null) {
              clearTimeout(repaint)
              repaint = null
            }
            if (pending !== null) {
              pending.abort()
              pending = null
            }
            return
          }
          // Coming back: ask at once rather than waiting out whatever the last
          // answer scheduled, because the meter may have moved several times
          // while nobody was looking.
          if (pending === null) ask()
        }
        if (watchesVisibility === true) {
          document.addEventListener('visibilitychange', onVisibility)
          hidden = document.visibilityState === 'hidden'
        }

        if (hidden === false) ask()
        return () => {
          live = false
          stopped = true
          request.current += 1
          if (timer !== null) clearTimeout(timer)
          if (repaint !== null) clearTimeout(repaint)
          if (watchesVisibility === true) document.removeEventListener('visibilitychange', onVisibility)
          // Aborting wakes the server's `close` listener, which is the one path
          // out of the wait that does not cost the deadline.
          if (pending !== null) pending.abort()
        }
      }, [sessionId])

      const now = Date.now()
      // Three states, and which number they show is the whole point:
      //   live     — text is arriving; the last two seconds, which is "now"
      //   previous — the last message has settled; its whole speed, which is
      //              "how fast that one went" and stays until the next starts
      //   idle     — nothing has settled in this conversation yet
      // There is a fourth shape on screen but not a fourth state: for a few
      // seconds after a reply ends the held live number is still fresher than
      // the settled one, so it wins. That is the linger, and it is shorter than
      // the gap between two replies by design.
      const liveReading = reading?.active === true ? reading : null
      const last = reading?.last !== null && typeof reading?.last?.tps === 'number' && Number.isFinite(reading.last.tps) && reading.last.tps > 0 ? reading.last : null
      // The settled reading of the step that just ended outranks the held live
      // number the moment it arrives. The linger exists to cover the gap between
      // the last delta and the settle; once the settle is here there is no gap
      // left, and keeping the live number would leave a blue pulsing badge
      // describing a reply that is over — for the whole linger.
      //
      // "Arrived" is decided by the revision, not by a timestamp: `last.at` is
      // stamped on the host and would have to be compared with a client clock
      // read after the response, so over a remote tunnel the two disagree by the
      // whole round trip — the one environment this badge was tuned for. The
      // revision is the only counter both sides share, and it moves exactly when
      // a settle lands.
      const settledAfterHeld = last !== null
        && typeof held.current.revision === 'number'
        && typeof reading?.revision === 'number'
        && reading.revision > held.current.revision
      const heldFresh = held.current.at !== 0 && now - held.current.at < SPEED_LINGER_MS && settledAfterHeld === false
      if (known === false) return null
      const shown = liveReading !== null ? liveReading.tps : heldFresh === true ? held.current.tps : last !== null ? last.tps : 0
      const measured = typeof shown === 'number' && Number.isFinite(shown) === true && shown > 0
      const idle = measured === false
      // `last !== null && liveReading === null`: a settled number, not one that
      // happened to come from the same reading. It is dimmer than a live number
      // because it describes a finished reply, and `aria-label` says so — a
      // reader who lands on it should not think the reply is still going.
      const previous = liveReading === null && last !== null && heldFresh === false
      // What the number is a measurement *of* differs by phase, and the tooltip is
      // the only place with room to say so: the body stays a number and a unit so
      // the badge keeps fitting a 220px column.
      const phase = liveReading?.phase
      const label = idle === true
        ? '输出速度：当前没有输出'
        : previous === true
          ? `最近一次生成速度 ${formatSpeed(shown)} tok/s`
          : phase === 'reasoning'
            ? `思考输出速度 ${formatSpeed(shown)} tok/s`
            : phase === 'tool'
              ? `工具调用生成速度 ${formatSpeed(shown)} tok/s`
              : `输出速度 ${formatSpeed(shown)} tok/s`
      const hint = idle === true
        ? '当前没有输出'
        : previous === true
          ? `最近一次模型生成 ${formatSpeed(shown)} tok/s（${last?.tokens ?? 0} tok / ${((last?.ms ?? 0) / 1000).toFixed(1)}s）`
          : phase === 'reasoning'
            ? '最近窗口平滑速度（思考中）'
            : phase === 'tool'
              ? '最近窗口平滑速度（生成工具调用）'
              : '最近两秒平滑输出速度'
      return jsxs('span', {
        className: idle === true ? 'dsse-speed dsse-speed-idle' : previous === true ? 'dsse-speed dsse-speed-previous' : 'dsse-speed',
        'data-live': idle === false && previous === false ? 'true' : 'false',
        // Not `role="status"`. That implies `aria-live="polite"`, and this number
        // changes up to four times a second while a reply arrives — a screen
        // reader would announce it continuously for the whole generation, which
        // makes the panel unusable for the people the attribute is meant to help.
        // The label stays for anyone who lands on it deliberately.
        'aria-live': 'off',
        'aria-label': label,
        title: hint,
        children: [
          jsx('span', { children: idle === true ? '—' : formatSpeed(shown) }),
          idle === true ? null : jsx('span', { className: 'dsse-speed-unit', children: 'tok/s' }),
        ],
      })
    }

    function Checklist(props) {
      const [openState, setOpenState] = React.useState(false)
      // The modal layer drives this one; a trigger button drives itself.
      const controlled = typeof props.open === 'boolean'
      const open = controlled ? props.open === true : openState
      const setOpen = controlled
        ? (next) => { if (next !== true && typeof props.onClose === 'function') props.onClose() }
        : setOpenState
      const [epoch, setEpoch] = React.useState(0)
      const [rows, setRows] = React.useState({ status: 'idle', list: [], reason: '' })
      const [selected, setSelected] = React.useState('')
      const [query, setQuery] = React.useState('')
      const [filter, setFilter] = React.useState('all')
      const [docTab, setDocTab] = React.useState('guide')
      // The rows whose decision is in flight. A Set rather than one id, because
      // a second decision made while the first is out must be locked too, and a
      // single string would silently unlock the first row. Cleared in `finally`,
      // unconditionally, so a failed request can never leave a button spinning.
      const [pendingIds, setPendingIds] = React.useState(() => new Set())
      const [failure, setFailure] = React.useState('')
      const [confirming, setConfirming] = React.useState('')
      const [leaving, setLeaving] = React.useState([])
      const [status, setStatus] = React.useState({ text: '', tone: 'ok', show: false })
      const [shake, setShake] = React.useState(false)
      const loadRequest = React.useRef(0)
      const searchRef = React.useRef(null)
      const statusTimer = React.useRef(null)
      const confirmTimer = React.useRef(null)
      const shakeTimer = React.useRef(null)
      const leaveTimers = React.useRef([])

      const flashStatus = React.useCallback((text, tone = 'ok') => {
        setStatus({ text, tone, show: true })
        if (statusTimer.current !== null) clearTimeout(statusTimer.current)
        statusTimer.current = setTimeout(() => {
          statusTimer.current = null
          setStatus((current) => ({ ...current, show: false }))
        }, 1700)
      }, [])

      const shakeActions = React.useCallback(() => {
        setShake(true)
        if (shakeTimer.current !== null) clearTimeout(shakeTimer.current)
        shakeTimer.current = setTimeout(() => {
          shakeTimer.current = null
          setShake(false)
        }, 250)
      }, [])

      const clearConfirm = React.useCallback(() => {
        if (confirmTimer.current !== null) {
          clearTimeout(confirmTimer.current)
          confirmTimer.current = null
        }
        setConfirming('')
      }, [])

      // The Qoder discipline: a row is locked the moment its request leaves and
      // unlocked in `finally` whatever happened, so a refused or failed decision
      // can never leave a button spinning forever.
      const lockRow = React.useCallback((id) => {
        setPendingIds((previous) => {
          const next = new Set(previous)
          next.add(id)
          return next
        })
      }, [])

      const unlockRow = React.useCallback((id) => {
        setPendingIds((previous) => {
          if (previous.has(id) === false) return previous
          const next = new Set(previous)
          next.delete(id)
          return next
        })
      }, [])

      const load = React.useCallback(async () => {
        const request = ++loadRequest.current
        setRows((previous) => ({ ...previous, status: 'loading' }))
        try {
          const payload = await call('/candidates')
          if (request !== loadRequest.current) return
          if (payload?.available === false) {
            setRows({ status: 'unavailable', list: [], reason: String(payload.reason ?? '') })
            setSelected('')
            return
          }
          const list = Array.isArray(payload?.candidates) ? payload.candidates : []
          setRows({ status: 'ready', list, reason: '' })
          setSelected((current) => list.some((row) => row.id === current) ? current : String(list[0]?.id ?? ''))
        } catch (thrown) {
          if (request !== loadRequest.current) return
          setRows({ status: 'error', list: [], reason: String(thrown?.message ?? thrown) })
          setSelected('')
        }
      }, [])

      const show = React.useCallback(() => {
        setEpoch((current) => current + 1)
        setOpen(true)
        setFailure('')
        setConfirming('')
        setLeaving([])
        setFilter('all')
        setQuery('')
        setStatus({ text: '', tone: 'ok', show: false })
        load()
      }, [load])

      const close = React.useCallback(() => {
        loadRequest.current += 1
        setOpen(false)
        if (statusTimer.current !== null) {
          clearTimeout(statusTimer.current)
          statusTimer.current = null
        }
        if (confirmTimer.current !== null) {
          clearTimeout(confirmTimer.current)
          confirmTimer.current = null
        }
        if (shakeTimer.current !== null) {
          clearTimeout(shakeTimer.current)
          shakeTimer.current = null
        }
        for (const timer of leaveTimers.current) clearTimeout(timer)
        leaveTimers.current = []
      }, [])
      React.useEffect(() => () => {
        loadRequest.current += 1
        for (const timer of leaveTimers.current) clearTimeout(timer)
        leaveTimers.current = []
        if (statusTimer.current !== null) clearTimeout(statusTimer.current)
        if (confirmTimer.current !== null) clearTimeout(confirmTimer.current)
        if (shakeTimer.current !== null) clearTimeout(shakeTimer.current)
      }, [])

      // The rows the queue currently shows. Three facts narrow it: the filter,
      // the search, and nothing else. Keeping this in one place is what stops
      // the list and the detail pane disagreeing about what "visible" means.
      const needle = query.trim().toLowerCase()
      const visible = rows.list.filter((row) => {
        // "待批" means work still waiting on a decision. An applied or failed row
        // is kept in the list -- the person has to be able to undo a write or
        // retry a refused one -- but it is no longer pending, so the filter and
        // the header pill must both leave it out.
        if (filter === 'live' && (row.stale !== undefined || candidateStage(row) !== 'pending')) return false
        if (filter === 'stale' && row.stale === undefined) return false
        if (needle !== '' && `${row.name} ${row.description ?? ''}`.toLowerCase().includes(needle) === false) return false
        return true
      })
      // Rows that can still be chosen. A decided row keeps its node for the
      // 190 ms collapse, but it is no longer a candidate: pointing the detail
      // pane at it re-enables approve/discard on work already done, and
      // "decide the only visible row" would then re-select the row that is
      // sliding out instead of showing the empty state.
      const selectable = visible.filter((row) => leaving.includes(row.id) === false)

      // A filter or search that hides the selected row moves the selection to
      // the first thing still on screen. Without this the detail pane would keep
      // showing a row the list no longer lists.
      React.useEffect(() => {
        if (open === false) return
        if (selectable.some((row) => row.id === selected)) return
        setSelected(String(selectable[0]?.id ?? ''))
        setConfirming('')
      }, [open, filter, query, rows.list, leaving, selected])

      const moveSelection = React.useCallback((delta) => {
        if (selectable.length === 0) return
        const index = selectable.findIndex((row) => row.id === selected)
        const next = selectable[(index + delta + selectable.length) % selectable.length]
        setSelected(next.id)
        clearConfirm()
        // `selectable`, not `visible`: a row that is already collapsing is not a
        // stop on the arrow walk, and `leaving` is part of what decides that.
      }, [selectable, selected, clearConfirm])

      // Keyboard triage: `/` reaches the search, arrows walk the queue. Typing
      // in the search box keeps its arrows (the same move) but not `/`, which is
      // a character a model name may contain. Wired through the modal's own
      // listener so there is still exactly one keydown handler per dialog.
      const dialogKeys = (event) => {
        const tag = String(event?.target?.tagName ?? '').toUpperCase()
        const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
        if (event.key === '/' && typing === false) {
          event.preventDefault?.()
          searchRef.current?.focus?.()
          return
        }
        if (typing === false && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault?.()
          moveSelection(event.key === 'ArrowDown' ? 1 : -1)
        }
      }

      const decide = React.useCallback(async (id, name, action) => {
        lockRow(id)
        setFailure('')
        try {
          const path = props.sessionId === undefined ? '/candidates' : `/candidates?agent=${encodeURIComponent(props.sessionId)}`
          const outcome = await call(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id, name, action }),
          })
          const row = rows.list.find((entry) => entry.id === id)
          // A refusal is a refusal for either action. Checking it only on the
          // approve path let a refused discard fall through to the success
          // branch, which removed the row locally and claimed work was done that
          // the server still holds.
          if (outcome?.ok === false) {
            // The refusal is the server's, and it carries one of the frozen
            // codes; the panel only maps it to words.
            const reason = candidateErrorLabel(outcome.code, outcome.error)
            setFailure(reason)
            flashStatus(reason, 'error')
            shakeActions()
            if (action === 'approve') {
              // The row stays, marked failed, so the person can retry instead of
              // losing the work.
              setRows((previous) => ({
                ...previous,
                list: previous.list.map((entry) => entry.id === id ? { ...entry, stage: 'failed', error: reason } : entry),
              }))
            }
            // A refused discard keeps its row untouched: it is still in the queue.
            return
          }
          if (action === 'approve') {
            if (outcome?.applied === true) {
              // One step to disk. The row stays so the write can be undone, and
              // what it shows from here on is the server's own `stage`.
              setRows((previous) => ({
                ...previous,
                list: previous.list.map((entry) => entry.id === id
                  ? {
                      ...entry,
                      stage: 'applied',
                      error: undefined,
                      ledgerEntryId: typeof outcome.ledgerEntryId === 'string' ? outcome.ledgerEntryId : entry.ledgerEntryId,
                      path: typeof outcome.path === 'string' ? outcome.path : entry.path,
                      finalAt: typeof outcome.finalAt === 'number' ? outcome.finalAt : entry.finalAt,
                    }
                  : entry),
              }))
              clearConfirm()
              flashStatus('已落盘 · 可撤销', 'ok')
              if (typeof props.onDecided === 'function') props.onDecided()
              return
            }
            if (outcome?.staged === true) {
              // An older backend still answers the two-step handshake. Saying
              // "waiting for the model" is the black hole this dialog exists to
              // remove, so the row is marked failed with the plain reason and a
              // retry, rather than a spinner that never resolves.
              const reason = '后端未落盘：仍是旧的「等待定稿」两段式模式'
              setFailure(reason)
              flashStatus(reason, 'error')
              shakeActions()
              setRows((previous) => ({
                ...previous,
                list: previous.list.map((entry) => entry.id === id ? { ...entry, stage: 'failed', error: reason } : entry),
              }))
              return
            }
            // A backend that answers neither field wrote the file and said so
            // with a bare `ok`. Nothing is known about undo, so the row leaves
            // exactly as it did before this state machine existed.
          }
          // The row leaves after the collapse, not before it: the transition
          // needs a node to collapse. Selection moves now, though, so the detail
          // pane shows the next candidate while the old row is still sliding
          // out instead of pointing at work that is already done.
          //
          // Read the live selection from state rather than from this closure:
          // the arrow keys still work while the POST is out, and a decision made
          // about the row on screen must not yank the pane away from a row the
          // reader picked after the click. `leaving` is merged too, so two
          // decisions inside one collapse window never point at a row that is
          // already on its way out.
          const nextVisible = visible.filter((entry) => entry.id !== id && leaving.includes(entry.id) === false)
          setSelected((current) => current === id ? String(nextVisible[0]?.id ?? '') : current)
          setLeaving((previous) => previous.includes(id) ? previous : [...previous, id])
          clearConfirm()
          flashStatus(action === 'discard' ? (row?.stale !== undefined ? '已移除失效候选' : '已忽略') : '已写入技能目录', action === 'discard' ? 'muted' : 'ok')
          const timer = setTimeout(() => {
            leaveTimers.current = leaveTimers.current.filter((entry) => entry !== timer)
            setRows((previous) => ({ ...previous, list: previous.list.filter((entry) => entry.id !== id) }))
            setLeaving((previous) => previous.filter((entry) => entry !== id))
          }, 190)
          leaveTimers.current.push(timer)
          if (typeof props.onDecided === 'function') props.onDecided()
        } catch (thrown) {
          const reason = String(thrown?.message ?? thrown)
          setFailure(reason)
          flashStatus(reason, 'error')
          shakeActions()
        } finally {
          unlockRow(id)
        }
      }, [props, rows.list, visible, leaving, clearConfirm, flashStatus, shakeActions, lockRow, unlockRow])

      /**
       * Undo the write this row made, through the content-addressed ledger.
       *
       * @param {string} id - the queue row.
       * @param {string} entryId - the ledger entry the approval returned.
       * @returns {Promise<void>} resolves when the answer has been drawn.
       */
      const rollback = React.useCallback(async (id, entryId) => {
        if (typeof entryId !== 'string' || entryId.length === 0) return
        lockRow(id)
        setFailure('')
        try {
          const path = props.sessionId === undefined ? '/skills/rollback' : `/skills/rollback?agent=${encodeURIComponent(props.sessionId)}`
          const outcome = await call(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ entryId }),
          })
          if (outcome?.ok === false) {
            const reason = candidateErrorLabel(outcome.code, outcome.error)
            setFailure(reason)
            flashStatus(reason, 'error')
            shakeActions()
            return
          }
          setRows((previous) => ({
            ...previous,
            list: previous.list.map((entry) => entry.id === id
              ? { ...entry, stage: 'pending', error: undefined, ledgerEntryId: undefined }
              : entry),
          }))
          flashStatus('已撤销本次写入', 'muted')
          if (typeof props.onDecided === 'function') props.onDecided()
        } catch (thrown) {
          const reason = String(thrown?.message ?? thrown)
          setFailure(reason)
          flashStatus(reason, 'error')
          shakeActions()
        } finally {
          unlockRow(id)
        }
      }, [props, flashStatus, shakeActions, lockRow, unlockRow])

      /**
       * Keep an applied skill as a shortcut in this workspace.
       *
       * @param {string} id - the queue row.
       * @param {string} name - the skill name the shortcut points at.
       * @returns {Promise<void>} resolves when the answer has been drawn.
       */
      const saveShortcut = React.useCallback(async (id, name) => {
        if (props.sessionId === undefined || props.sessionId === '') return
        lockRow(id)
        try {
          const outcome = await call(`/quick-actions?agent=${encodeURIComponent(props.sessionId)}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              op: 'add',
              item: { scope: 'project', kind: 'prompt', name: String(name).slice(0, 40), value: `使用技能 ${name}` },
            }),
          })
          const refused = outcome?.result?.ok === false || outcome?.ok === false
          flashStatus(refused ? String(outcome?.result?.reason ?? outcome?.reason ?? '没能存为快捷方式') : '已存为快捷方式', refused ? 'error' : 'ok')
        } catch (thrown) {
          flashStatus(String(thrown?.message ?? thrown), 'error')
        } finally {
          unlockRow(id)
        }
      }, [props, flashStatus, lockRow, unlockRow])

      // Controlled by the modal layer: mounting it is the first read.
      React.useEffect(() => {
        if (controlled === false || open === false) return
        setEpoch((current) => current + 1)
        setFailure('')
        setConfirming('')
        setLeaving([])
        setFilter('all')
        setQuery('')
        setStatus({ text: '', tone: 'ok', show: false })
        load()
      }, [controlled, open, load])

      const choose = React.useCallback((id) => {
        setSelected(id)
        clearConfirm()
      }, [clearConfirm])

      const confirmDiscard = React.useCallback((id) => {
        setConfirming(id)
        if (confirmTimer.current !== null) clearTimeout(confirmTimer.current)
        confirmTimer.current = setTimeout(() => {
          confirmTimer.current = null
          setConfirming('')
        }, 2500)
      }, [])

      const liveCount = rows.list.filter((row) => row.stale === undefined && candidateStage(row) === 'pending').length
      const chosen = visible.find((row) => row.id === selected)
      const child = React.isValidElement(props.children)
        ? React.cloneElement(props.children, {
            'aria-haspopup': 'dialog',
            'aria-expanded': open,
            'aria-controls': 'dsse-candidate-dialog',
            onClick: show,
          })
        : props.children

      return jsxs('span', {
        className: 'dsse-review-root',
        children: [
          child,
          open === false ? null : jsx(Modal, {
            key: epoch,
            id: 'dsse-candidate-dialog',
            className: 'dsse-review-dialog',
            title: '候选审核',
            onClose: close,
            onKeyDown: dialogKeys,
            renderHeader: ({ requestClose }) => jsxs('header', {
              className: 'dsse-dialog-head dsse-review-head',
              children: [
                jsxs('div', {
                  className: 'dsse-head-left',
                  children: [
                    jsx('h2', { className: 'dsse-dialog-title', id: 'dsse-candidate-dialog-title', children: '候选审核' }),
                    jsx('span', { className: 'dsse-count-pill', children: `${liveCount} 待批` }),
                  ],
                }),
                jsx(SettingsSeg, {
                  value: filter,
                  ariaLabel: '过滤队列',
                  options: [
                    { value: 'all', label: '全部' },
                    { value: 'live', label: '待批' },
                    { value: 'stale', label: '失效' },
                  ],
                  onChange: (value) => {
                    setFilter(value)
                    clearConfirm()
                  },
                }),
                jsxs('div', {
                  className: 'dsse-head-right',
                  children: [
                    jsx('span', {
                      className: 'dsse-status',
                      'data-show': status.show === true ? 'true' : 'false',
                      'data-tone': status.tone,
                      role: 'status',
                      'aria-live': 'polite',
                      children: status.text,
                    }),
                    jsx('button', {
                      className: 'dsse-icon-btn',
                      type: 'button',
                      'aria-label': '关闭',
                      title: '关闭',
                      onClick: requestClose,
                      children: jsx(Icon, { name: 'close' }),
                    }),
                  ],
                }),
              ],
            }),
            children: jsxs('div', {
              className: 'dsse-review-grid',
              'aria-busy': String(rows.status === 'loading'),
              children: [
                jsxs('div', {
                  className: 'dsse-candidates',
                  children: [
                    jsxs('div', {
                      className: 'dsse-search-box',
                      children: [
                        jsx('input', {
                          ref: searchRef,
                          className: 'dsse-search',
                          type: 'search',
                          value: query,
                          placeholder: '搜索候选…',
                          'aria-label': '搜索候选技能',
                          'data-autofocus': true,
                          'data-escape': 'own',
                          onChange: (event) => setQuery(String(event.target.value ?? '')),
                          onKeyDown: (event) => {
                            if (event?.key === 'Escape') {
                              event.preventDefault?.()
                              event.target.blur?.()
                              return
                            }
                            if (event?.key === 'ArrowDown' || event?.key === 'ArrowUp') {
                              event.preventDefault?.()
                              moveSelection(event.key === 'ArrowDown' ? 1 : -1)
                            }
                          },
                        }),
                        query === '' ? jsx('span', { className: 'dsse-search-kbd', 'aria-hidden': 'true', children: '/' }) : null,
                      ],
                    }),
                    failure === '' ? null : jsx('p', { className: 'dsse-err', role: 'alert', children: failure }),
                    jsx('div', {
                      className: 'dsse-candidate-list',
                      children: checklistBody({
                        rows,
                        visible,
                        selected,
                        query,
                        pendingIds,
                        leaving,
                        onSelect: choose,
                      }),
                    }),
                  ],
                }),
                detailBody(chosen, {
                  pendingIds,
                  confirming,
                  docTab,
                  shake,
                  leaving,
                  rowsEmpty: rows.status === 'ready' && rows.list.length === 0,
                  status: rows.status,
                  onDocTab: setDocTab,
                  onDecide: decide,
                  onConfirm: confirmDiscard,
                  onCancel: clearConfirm,
                  onRollback: rollback,
                  onSaveShortcut: saveShortcut,
                }),
              ],
            }),
          }),
        ],
      })
    }

    /**
     * The one-line heading of the checklist.
     *
     * @param {string} status - the load state.
     * @param {number} count - how many candidates are listed.
     * @returns {string} the heading text.
     */
    function checklistHead(status, count) {
      if (status === 'loading') return '正在读取待批准技能…'
      if (status === 'error') return '待批准技能读取失败'
      if (status === 'unavailable') return '待批准技能不可用'
      if (count === 0) return '没有待批准的技能'
      return `${count} 个待批准`
    }

    function checklistBody(input) {
      const { rows, visible, selected, query, pendingIds, leaving, onSelect } = input
      if (rows.status === 'error' || rows.status === 'unavailable') {
        const heading = rows.status === 'error' ? '待批准技能读取失败' : '待批准技能不可用'
        return jsx('p', { className: 'dsse-empty', children: `${heading}：${rows.reason === '' ? '原因未知' : rows.reason}` })
      }
      if (rows.status === 'loading' && rows.list.length === 0) {
        return jsx('p', { className: 'dsse-empty', children: checklistHead(rows.status, 0) })
      }
      if (rows.status !== 'ready' && rows.status !== 'loading') return null
      if (rows.list.length === 0) {
        return jsx('p', { className: 'dsse-empty', children: '全部候选已处理；没有待批准的技能。从本轮提炼后，候选会出现在这里。' })
      }
      if (visible.length === 0) {
        return jsx('p', {
          className: 'dsse-empty',
          children: query.trim() === '' ? '这个过滤条件下没有候选。' : '没有匹配的候选。',
        })
      }
      return visible.map((row) => {
        const stage = candidateStage(row)
        const kindText = row.kind === 'update' ? '修订已有技能' : '新建技能'
        const fallback = stage === 'applied' ? '已落盘' : stage === 'failed' ? '写入失败' : row.stale !== undefined ? '已失效' : kindText
        const description = String(row.description ?? '')
        const dotKind = stage === 'applied' ? 'applied' : stage === 'failed' ? 'failed' : row.stale !== undefined ? 'stale' : row.kind === 'update' ? 'update' : 'create'
        return jsx('div', {
          className: 'dsse-cand-wrap',
          'data-leaving': leaving.includes(row.id) ? 'true' : 'false',
          children: jsx('div', {
            className: 'dsse-cand-inner',
            children: jsxs('button', {
              className: 'dsse-candidate',
              type: 'button',
              'aria-pressed': row.id === selected ? 'true' : 'false',
              'data-stale': row.stale !== undefined ? 'true' : 'false',
              // A row in its 190 ms collapse is already decided; the pending set
              // is cleared in `finally`, so without this Tab can land on it and
              // fire a second decision.
              disabled: (pendingIds?.size ?? 0) > 0 || leaving.includes(row.id),
              onClick: () => onSelect(row.id),
              children: [
                jsxs('span', {
                  className: 'dsse-cand-top',
                  children: [
                    // The semantic dot is the only status colour a row carries.
                    // The old grey pill repeated the same fact on every row in
                    // a larger box, which is the noise this redesign removes.
                    jsx('span', { className: 'dsse-dot', 'data-kind': dotKind, 'aria-hidden': 'true' }),
                    jsx('span', { className: 'dsse-candidate-name', title: String(row.name), children: row.name }),
                    sourceKindLabel(row.sourceKind) === '' ? null : jsx('span', { className: 'dsse-src-badge', 'data-kind': String(row.sourceKind), children: sourceKindLabel(row.sourceKind) }),
                    formatShortAge(row.createdAt) === '' ? null : jsx('span', { className: 'dsse-cand-age', children: formatShortAge(row.createdAt) }),
                  ],
                }),
                jsx('span', {
                  className: 'dsse-candidate-desc',
                  children: description === '' ? fallback : description,
                }),
              ],
            }),
          }),
        }, `cand:${row.id}:${row.name}`)
      })
    }

    /**
     * Where a candidate came from, in the panel's own words.
     *
     * @param {unknown} kind - `foreground` / `aux-review` / `panel`.
     * @returns {string} the label, or '' when the payload carries no source.
     */
    function sourceKindLabel(kind) {
      if (kind === 'aux-review') return '自动复盘'
      if (kind === 'panel') return '主动沉淀'
      if (kind === 'foreground') return '对话提炼'
      return ''
    }

    /**
     * One line for what the cross-session evidence gate concluded.
     *
     * @param {any} evidence - the `crossSessionEvidence` object.
     * @returns {{ text: string, tone: 'ok' | 'danger' | 'muted' }} the line.
     */
    function crossSessionVerdict(evidence) {
      const verdict = typeof evidence?.verdict === 'string' ? evidence.verdict : 'unavailable'
      const supporting = Number.isFinite(evidence?.supportingSessions) ? evidence.supportingSessions : 0
      const contradicting = Number.isFinite(evidence?.contradictingSessions) ? evidence.contradictingSessions : 0
      if (verdict === 'strong') return { text: `跨 ${supporting} 个历史会话证实`, tone: 'ok' }
      if (verdict === 'moderate') return { text: `发现 ${supporting} 个相关历史会话`, tone: 'ok' }
      if (verdict === 'contradicted') return { text: `发现 ${contradicting} 处历史矛盾（请谨慎审阅）`, tone: 'danger' }
      if (verdict === 'single-session') return { text: '仅当前会话提炼', tone: 'muted' }
      return { text: '未检索到其他历史会话', tone: 'muted' }
    }

    /**
     * The cross-session verification card that leads the evidence tab.
     *
     * Every node is an element with text children; the excerpts are truncated
     * here rather than trusted, because they come from other conversations.
     *
     * @param {any} evidence - the `crossSessionEvidence` object, if any.
     * @returns {object} the element.
     */
    function crossSessionCard(evidence) {
      const line = crossSessionVerdict(evidence)
      const snippets = Array.isArray(evidence?.snippets) ? evidence.snippets.slice(0, 5) : []
      const scanned = Number.isFinite(evidence?.sessionsScanned) ? evidence.sessionsScanned : 0
      return jsxs('div', {
        className: 'dsse-xev',
        children: [
          jsxs('div', {
            className: 'dsse-xev-head',
            children: [
              jsx('span', { className: 'dsse-xev-title', children: '跨会话验证' }),
              jsx('span', { className: 'dsse-xev-verdict', 'data-tone': line.tone, children: line.text }),
            ],
          }),
          scanned > 0
            ? jsx('p', { className: 'dsse-xev-meta', children: `已扫描 ${scanned} 个历史会话` })
            : null,
          snippets.length === 0
            ? null
            : jsx('div', {
                className: 'dsse-xev-list',
                children: snippets.map((entry, index) => {
                  const excerpt = String(entry?.excerpt ?? '')
                  const text = excerpt.length > 120 ? `${excerpt.slice(0, 120)}…` : excerpt
                  const outcome = typeof entry?.outcome === 'string' && entry.outcome !== '' ? entry.outcome : ''
                  return jsxs('div', {
                    className: 'dsse-xev-item',
                    children: [
                      outcome === '' ? null : jsx('span', { className: 'dsse-xev-outcome', 'data-outcome': outcome, children: outcome }),
                      jsx('span', { className: 'dsse-xev-quote', children: text }),
                    ],
                  }, `xev:${index}`)
                }),
              }),
        ],
      })
    }

    /**
     * The persisted lifecycle stage of a queue row.
     *
     * The server owns it: `pending` / `applied` / `failed`. A payload from an
     * older backend carries no stage at all, and such a row is still waiting for
     * a decision, so the absence reads as `pending` rather than as a fourth state
     * nothing can act on.
     *
     * @param {object} row - one queue row.
     * @returns {'pending' | 'applied' | 'failed'} the stage.
     */
    function candidateStage(row) {
      const stage = row?.stage
      if (stage === 'applied' || stage === 'failed') return stage
      return 'pending'
    }

    /**
     * One line for a stage, in the panel's own words.
     *
     * @param {'pending' | 'applied' | 'failed'} stage - the stage.
     * @returns {string} the label.
     */
    function candidateStageLabel(stage) {
      if (stage === 'applied') return '已落盘'
      if (stage === 'failed') return '写入失败'
      return '待批准'
    }

    /**
     * Map one of the frozen refusal codes to a sentence a person can act on.
     *
     * The panel never invents an error code; it only translates the ones the
     * contract names, and falls back to whatever the server said.
     *
     * @param {unknown} code - the refusal code.
     * @param {unknown} error - the server's own message.
     * @returns {string} one line.
     */
    function candidateErrorLabel(code, error) {
      const known = {
        'not-found': '候选已不存在，重新打开候选列表后重试',
        stale: '候选已过期，只能忽略',
        locked: '技能已被锁定，禁止自动改写',
        'patch-mismatch': '技能文件已变化，补丁无法套用',
        conflict: '写入冲突，重新打开候选列表后重试',
        refused: '服务端拒绝了这次写入',
        'write-failed': '写入技能文件失败',
      }
      const key = typeof code === 'string' ? code : ''
      if (Object.prototype.hasOwnProperty.call(known, key)) return known[key]
      const text = typeof error === 'string' ? error : ''
      return text === '' ? '请求被拒绝' : text
    }

    /**
     * Draw a unified diff as React nodes.
     *
     * Every line is a text child of an element: there is no HTML string on this
     * path, so a diff that contains markup draws as text.
     *
     * @param {unknown} diff - the unified diff.
     * @returns {object} the element.
     */
    function renderDiff(diff) {
      const text = typeof diff === 'string' ? diff : ''
      if (text.trim() === '') {
        return jsx('p', { className: 'dsse-diff-empty', children: '这个候选没有可对比的差异。' })
      }
      const lines = text.replace(/\r\n/g, '\n').split('\n')
      return jsx('div', {
        className: 'dsse-diff',
        children: lines.map((line, index) => {
          const kind = line.startsWith('@@')
            ? 'hunk'
            : line.startsWith('+++') || line.startsWith('---')
              ? 'ctx'
              : line.startsWith('+')
                ? 'add'
                : line.startsWith('-')
                  ? 'del'
                  : 'ctx'
          return jsx('div', { className: 'dsse-diff-line', 'data-kind': kind, children: line }, `diff:${index}`)
        }),
      })
    }

    /**
     * Why a candidate can no longer be approved.
     *
     * @param {string} reason - the staleness code.
     * @returns {string} one short line for the row.
     */
    function staleLabel(reason) {
      if (reason === 'expired') return '已过期，只能忽略'
      if (reason === 'source-missing') return '来源会话已不在，只能忽略'
      if (reason === 'name-taken') return '同名技能已被别人占用'
      if (reason === 'base-changed') return '技能文件已被改动'
      return `不可批准：${reason}`
    }

    function detailBody(row, input) {
      if (row === undefined) {
        // Three different reasons for an empty right pane, and only one of them
        // is good news. A queue still loading, or one that failed to load, must
        // not draw the checkmark -- that says the work is done.
        const status = input?.status ?? 'ready'
        if (status === 'loading' || status === 'idle') {
          return jsx('article', {
            className: 'dsse-detail',
            children: jsx('p', { className: 'dsse-empty', role: 'status', children: checklistHead('loading', 0) }),
          })
        }
        if (status === 'error' || status === 'unavailable') {
          return jsx('article', {
            className: 'dsse-detail',
            children: jsx('p', { className: 'dsse-empty', children: status === 'error' ? '待批准技能读取失败' : '待批准技能不可用' }),
          })
        }
        const emptyQueue = input?.rowsEmpty !== false
        return jsx('article', {
          className: 'dsse-detail',
          children: jsxs('div', {
            className: 'dsse-zero',
            children: [
              jsx('span', { className: 'dsse-zero-icon', 'aria-hidden': 'true', children: jsx(Icon, { name: 'check' }) }),
              jsx('div', { className: 'dsse-zero-title', children: emptyQueue ? '全部候选已处理' : '无匹配候选' }),
              jsx('div', {
                className: 'dsse-zero-sub',
                children: emptyQueue ? '后续会话提炼出的新技能会出现在这里' : '尝试调整搜索词或切换上方过滤条件',
              }),
            ],
          }),
        })
      }
      const { pendingIds, confirming, docTab, shake, onDocTab, onDecide, onConfirm, onRollback, onSaveShortcut } = input
      const stage = candidateStage(row)
      const applying = pendingIds?.has?.(row.id) === true
      const anyPending = (pendingIds?.size ?? 0) > 0
      const evidence = Array.isArray(row.evidence) ? row.evidence : []
      const age = formatShortAge(row.createdAt)
      const kindText = row.kind === 'update' ? '修订已有技能' : '新建技能'
      const diff = typeof row.previewDiff === 'string' ? row.previewDiff : ''
      const hasDiff = diff.trim() !== '' || row.operation === 'patch'

      const guide = row.whenToUse !== undefined && String(row.whenToUse) !== ''
        ? jsxs('div', {
            className: 'dsse-when',
            children: [
              jsx('span', { className: 'dsse-when-k', children: '何时使用' }),
              jsx('span', { children: String(row.whenToUse) }),
            ],
          }, 'when')
        : null

      const body = docTab === 'evidence'
        ? jsxs('div', {
            className: 'dsse-ev-list',
            children: [
              // The cross-session gate answers "does this hold outside the
              // conversation it came from", which is a different question from
              // the current session's quotes below it.
              crossSessionCard(row.crossSessionEvidence),
              evidence.length === 0
                ? jsx('p', { className: 'dsse-empty', children: '没有记录证据。' }, 'no-evidence')
                : evidence.map((entry, index) => {
                    const label = ({ user: '用户原话', tool: '工具输出', action: '操作记录', self: '模型自述' })[entry?.class] ?? String(entry?.class ?? '证据')
                    return jsxs('div', {
                      className: 'dsse-ev',
                      'data-cls': String(entry?.class ?? 'tool'),
                      children: [
                        jsx('div', { className: 'dsse-ev-src', children: label }),
                        jsx('blockquote', { className: 'dsse-ev-quote', children: String(entry?.quote ?? '') }),
                      ],
                    }, `ev:${row.id}:${index}`)
                  }),
            ],
          })
        : docTab === 'diff'
          ? renderDiff(diff)
          : jsx('div', {
              className: 'dsse-md',
              children: [
                guide,
                ...renderMarkdownNodes(row.body),
              ],
            })

      const hint = row.stale !== undefined
        ? staleLabel(row.stale.reason)
        : stage === 'applied'
          ? '已落盘；可以撤销本次写入，或存为快捷方式。'
          : stage === 'failed'
            ? String(row.error ?? '写入失败，可以重试。')
            : '↑↓ 切换候选 · / 搜索'

      const discardText = row.stale !== undefined ? '移除失效' : '忽略'
      const confirmingThis = confirming === row.id

      return jsxs('article', {
        className: 'dsse-detail',
        children: [
          jsxs('div', {
            className: 'dsse-doc-head',
            children: [
              jsxs('div', {
                className: 'dsse-doc-meta',
                children: [
                  jsx('span', { children: `${kindText}${age === '' ? '' : ` · ${age} 前`}` }),
                  sourceKindLabel(row.sourceKind) === '' ? null : jsx('span', { className: 'dsse-src-badge', 'data-kind': String(row.sourceKind), children: sourceKindLabel(row.sourceKind) }),
                  row.stale === undefined ? null : jsx('span', { className: 'dsse-doc-state', 'data-tone': 'danger', children: '不可批准' }),
                  stage === 'applied' ? jsx('span', { className: 'dsse-doc-state', 'data-tone': 'ok', children: candidateStageLabel(stage) }) : null,
                  stage === 'failed' ? jsx('span', { className: 'dsse-doc-state', 'data-tone': 'danger', children: candidateStageLabel(stage) }) : null,
                  row.operation === 'patch' ? jsx('span', { className: 'dsse-doc-state', 'data-tone': 'muted', children: '补丁' }) : null,
                ],
              }),
              jsx('h3', { className: 'dsse-detail-title', children: row.name }),
              jsx('p', { className: 'dsse-detail-desc', children: String(row.description ?? '') }),
              jsxs('div', {
                className: 'dsse-subtabs',
                role: 'tablist',
                children: [
                  jsx('button', {
                    className: 'dsse-subtab',
                    type: 'button',
                    role: 'tab',
                    'data-tab': 'guide',
                    'aria-selected': docTab === 'guide' ? 'true' : 'false',
                    onClick: () => onDocTab?.('guide'),
                    children: '规程',
                  }),
                  jsx('button', {
                    className: 'dsse-subtab',
                    type: 'button',
                    role: 'tab',
                    'data-tab': 'diff',
                    'data-has-diff': hasDiff ? 'true' : 'false',
                    'aria-selected': docTab === 'diff' ? 'true' : 'false',
                    onClick: () => onDocTab?.('diff'),
                    children: hasDiff ? 'Diff' : 'Diff（无）',
                  }),
                  jsxs('button', {
                    className: 'dsse-subtab',
                    type: 'button',
                    role: 'tab',
                    'data-tab': 'evidence',
                    'aria-selected': docTab === 'evidence' ? 'true' : 'false',
                    onClick: () => onDocTab?.('evidence'),
                    children: [
                      jsx('span', { children: '证据' }),
                      jsx('span', { className: 'dsse-subtab-count', children: String(evidence.length) }),
                    ],
                  }),
                ],
              }),
            ],
          }),
          jsx('div', {
            className: 'dsse-doc-body',
            // Keyed by row and tab so switching either replays the entrance
            // instead of reusing the node with its finished animation.
            children: jsx('div', { className: 'dsse-doc-anim', key: `${row.id}:${docTab}`, children: body }),
          }),
          jsxs('footer', {
            className: 'dsse-detail-foot dsse-foot',
            children: [
              jsx('span', {
                className: 'dsse-foot-hint',
                'data-tone': row.stale !== undefined || stage === 'failed' ? 'danger' : stage === 'applied' ? 'ok' : 'muted',
                children: hint,
              }),
              jsxs('div', {
                className: 'dsse-foot-actions',
                'data-shake': shake === true ? 'true' : 'false',
                children: [
                  // The button does not move and does not change column: the
                  // same box turns red for 2.5 s. That is what keeps the second
                  // click on the control the first click landed on.
                  stage === 'applied'
                    ? null
                    : jsx('button', {
                        className: 'dsse-btn dsse-btn-ghost',
                        type: 'button',
                        'data-action': confirmingThis === true ? 'confirm-discard' : 'discard',
                        'data-confirm': confirmingThis === true ? 'true' : 'false',
                        disabled: anyPending,
                        onClick: () => {
                          if (confirmingThis === true) onDecide(row.id, row.name, 'discard')
                          else onConfirm(row.id)
                        },
                        children: confirmingThis === true ? (row.stale !== undefined ? '确认移除？' : '确认忽略？') : discardText,
                      }),
                  row.stale !== undefined
                    ? jsx('button', {
                        className: 'dsse-btn dsse-btn-primary',
                        type: 'button',
                        'data-action': 'approve',
                        disabled: true,
                        children: '不可批准',
                      })
                    : stage === 'applied'
                      ? jsxs('span', {
                          className: 'dsse-foot-actions',
                          children: [
                            jsx('button', {
                              className: 'dsse-btn dsse-btn-ghost',
                              type: 'button',
                              'data-action': 'rollback',
                              disabled: anyPending || typeof row.ledgerEntryId !== 'string' || row.ledgerEntryId === '',
                              title: typeof row.ledgerEntryId === 'string' && row.ledgerEntryId !== '' ? '撤销本次写入' : '这次写入没有账本条目，无法撤销',
                              onClick: () => onRollback?.(row.id, row.ledgerEntryId),
                              children: '撤销本次写入',
                            }),
                            jsx('button', {
                              className: 'dsse-btn dsse-btn-ghost',
                              type: 'button',
                              'data-action': 'save-shortcut',
                              disabled: anyPending,
                              onClick: () => onSaveShortcut?.(row.id, row.name),
                              children: '存为快捷方式',
                            }),
                          ],
                        })
                      : jsx('button', {
                          className: 'dsse-btn dsse-btn-primary',
                          type: 'button',
                          'data-action': 'approve',
                          disabled: anyPending,
                          onClick: () => onDecide(row.id, row.name, 'approve'),
                          children: applying === true ? '写入中…' : stage === 'failed' ? '重试' : '批准落盘',
                        }),
                ],
              }),
            ],
          }),
        ],
      })
    }


    /** How long one `/skills` read may be reused before it is fetched again. */
    const SKILLS_META_TTL_MS = 30000

    /**
     * The last `/skills` answer, shared by every popover.
     *
     * The lifecycle view is fetched when a person opens a skill, never on a
     * timer and never from `/panel`: an idle panel pays nothing for it.
     */
    let skillsMetaCache = { at: 0, skills: null, archived: [], curator: null }

    /** Drop the cache, so the next open reads the server again. */
    function invalidateSkillsMeta() {
      skillsMetaCache = { at: 0, skills: null, archived: [], curator: null }
    }

    /**
     * Read the lifecycle view, from cache when it is still fresh.
     *
     * `archived` and `curator` ride along with the same answer: the archive
     * dialog needs them, and asking for them separately would be a second route
     * for the same read.
     *
     * @param {string} sessionId - the conversation to read for.
     * @param {object} [options] - read options.
     * @param {boolean} [options.force] - skip the cache; the governance view has to be current.
     * @returns {Promise<{ available: boolean, skills: object[], archived: object[], curator: object | null }>} the view.
     */
    async function loadSkillsMeta(sessionId, options) {
      const force = options?.force === true
      const now = Date.now()
      if (force === false && skillsMetaCache.skills !== null && now - skillsMetaCache.at < SKILLS_META_TTL_MS) {
        return {
          available: true,
          skills: skillsMetaCache.skills,
          archived: skillsMetaCache.archived,
          curator: skillsMetaCache.curator,
        }
      }
      const query = typeof sessionId === 'string' && sessionId !== '' ? `?agent=${encodeURIComponent(sessionId)}` : ''
      const answer = await call(`/skills${query}`)
      if (answer?.available === false) return { available: false, skills: [], archived: [], curator: null }
      const list = Array.isArray(answer?.skills) ? answer.skills : []
      const archived = Array.isArray(answer?.archived) ? answer.archived : []
      const curator = answer?.curator !== null && typeof answer?.curator === 'object' ? answer.curator : null
      skillsMetaCache = { at: now, skills: list, archived, curator }
      return { available: true, skills: list, archived, curator }
    }

    /**
     * One skill's lifecycle, feedback and governance, in a fixed popover.
     *
     * It reuses the activity popover's geometry (260-360px, fixed, left of the
     * column) and adds nothing to the monitor's ancestor chain, so no dialog is
     * ever trapped inside the narrow column. Everything inside is a React
     * element with text children.
     *
     * @param {object} props - props.
     * @param {string} props.name - the skill to describe.
     * @param {string} props.sessionId - the conversation to read for.
     * @param {object} props.anchor - the pill that opened it.
     * @param {() => void} props.onClose - closes it and returns focus.
     * @param {() => void} [props.onChanged] - tells the column to redraw.
     * @returns {object} the element.
     */
    function SkillPopover(props) {
      const name = typeof props?.name === 'string' ? props.name : ''
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const [status, setStatus] = React.useState('loading')
      const [meta, setMeta] = React.useState(null)
      const [message, setMessage] = React.useState(null)
      const [reasonOpen, setReasonOpen] = React.useState(false)
      const [note, setNote] = React.useState('')
      const [writing, setWriting] = React.useState(false)
      const [armedRollback, setArmedRollback] = React.useState(false)
      // Archiving is destructive enough to need a second click, and cheap enough
      // that the armed state must not linger: it resets by itself after 2.5s.
      const [armedArchive, setArmedArchive] = React.useState(false)
      const archiveTimer = React.useRef(null)
      const [pos, setPos] = React.useState({ left: 12, top: 12, width: 320 })
      const boxRef = React.useRef(null)

      // Where to draw: left of the column, clamped to the viewport, the same
      // way the activity popover places itself.
      React.useEffect(() => {
        let rect
        try {
          rect = props?.anchor?.getBoundingClientRect?.()
        } catch {
          rect = undefined
        }
        const leftEdge = Number.isFinite(rect?.left) ? rect.left : 360
        const width = Math.max(260, Math.min(360, leftEdge - 24))
        const left = Math.max(12, leftEdge - width - 10)
        const viewport = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800
        const top = Math.max(12, Math.min(viewport - 380, Number.isFinite(rect?.top) ? rect.top - 10 : 12))
        setPos({ left, top, width })
      }, [props?.anchor])

      const read = React.useCallback(async () => {
        setStatus('loading')
        try {
          const view = await loadSkillsMeta(sessionId)
          if (view.available === false) {
            setStatus('unavailable')
            return
          }
          const found = view.skills.find((row) => row?.name === name) ?? null
          setMeta(found)
          setStatus(found === null ? 'missing' : 'ready')
        } catch (thrown) {
          setMessage({ text: String(thrown?.message ?? thrown), tone: 'error' })
          setStatus('error')
        }
      }, [name, sessionId])

      React.useEffect(() => { void read() }, [read])

      React.useEffect(() => () => {
        if (archiveTimer.current !== null) clearTimeout(archiveTimer.current)
      }, [])

      // Escape closes and hands focus back to the pill that opened this.
      React.useEffect(() => {
        const onKey = (event) => {
          if (event?.key !== 'Escape') return
          event.preventDefault?.()
          props?.onClose?.()
          try { props?.anchor?.focus?.() } catch { /* a pill that is gone cannot take focus */ }
        }
        const onPointer = (event) => {
          const box = boxRef.current
          if (box === null || typeof box.contains !== 'function') return
          if (box.contains(event?.target) === true) return
          props?.onClose?.()
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('keydown', onKey, true)
          document.addEventListener('mousedown', onPointer, true)
        }
        return () => {
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('keydown', onKey, true)
            document.removeEventListener('mousedown', onPointer, true)
          }
        }
      }, [props])

      const patchMeta = (next) => {
        setMeta(next)
        if (Array.isArray(skillsMetaCache.skills)) {
          skillsMetaCache = {
            at: skillsMetaCache.at,
            skills: skillsMetaCache.skills.map((row) => row?.name === name ? next : row),
            // The governance half of the answer belongs to the same read and
            // must survive a row-level patch.
            archived: skillsMetaCache.archived,
            curator: skillsMetaCache.curator,
          }
        }
        if (typeof props?.onChanged === 'function') props.onChanged()
      }

      const sendFeedback = async (verdict, noteText) => {
        if (writing === true) return
        setWriting(true)
        setMessage(null)
        try {
          const query = sessionId === '' ? '' : `?agent=${encodeURIComponent(sessionId)}`
          const outcome = await call(`/skills/feedback${query}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(noteText === undefined ? { name, verdict } : { name, verdict, note: noteText }),
          })
          if (outcome?.ok === false) {
            setMessage({ text: String(outcome.error ?? '反馈没有写进去'), tone: 'error' })
            return
          }
          if (outcome?.skill !== undefined && outcome.skill !== null) patchMeta(outcome.skill)
          setReasonOpen(false)
          setNote('')
          setMessage({ text: verdict === 'helpful' ? '已记为有用' : '已记为有害', tone: 'ok' })
        } catch (thrown) {
          setMessage({ text: String(thrown?.message ?? thrown), tone: 'error' })
        } finally {
          setWriting(false)
        }
      }

      const sendRank = async (action, field, value) => {
        if (writing === true || meta === null) return
        const before = meta
        // Optimistic: the switch answers at once, and a refusal rolls it back.
        setMeta({ ...meta, [field]: value })
        setWriting(true)
        setMessage(null)
        try {
          const query = sessionId === '' ? '' : `?agent=${encodeURIComponent(sessionId)}`
          const outcome = await call(`/skills/rank${query}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, action }),
          })
          if (outcome?.ok === false) {
            setMeta(before)
            setMessage({ text: String(outcome.error ?? '没能改'), tone: 'error' })
            return
          }
          if (outcome?.skill !== undefined && outcome.skill !== null) patchMeta(outcome.skill)
        } catch (thrown) {
          setMeta(before)
          setMessage({ text: String(thrown?.message ?? thrown), tone: 'error' })
        } finally {
          setWriting(false)
        }
      }

      const rollback = async (entryId) => {
        if (writing === true) return
        setWriting(true)
        setMessage(null)
        try {
          const query = sessionId === '' ? '' : `?agent=${encodeURIComponent(sessionId)}`
          const outcome = await call(`/skills/rollback${query}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ entryId }),
          })
          if (outcome?.ok === false) {
            setMessage({ text: String(outcome.error ?? '没能撤销'), tone: 'error' })
            return
          }
          // The cache goes first, whatever shape the answer has: a rollback that
          // removed the file a create had written answers `skill: null`, and an
          // older backend answers a bare string. Neither may be drawn as a
          // zeroed-out external skill.
          invalidateSkillsMeta()
          setArmedRollback(false)
          if (outcome?.skill !== null && typeof outcome?.skill === 'object') {
            setMeta(outcome.skill)
            setStatus('ready')
          } else {
            // Re-read rather than guess: the skill may still be there with a new
            // ledger, or it may be gone because the rollback deleted it. `read`
            // answers `missing` in that case, which the body already says
            // plainly, instead of degrading into a blank row.
            await read()
          }
          setMessage({ text: '已撤销上次变更', tone: 'ok' })
          if (typeof props?.onChanged === 'function') props.onChanged()
        } catch (thrown) {
          setMessage({ text: String(thrown?.message ?? thrown), tone: 'error' })
        } finally {
          setWriting(false)
        }
      }

      /**
       * Move an owned, unlocked skill into `.archive/`.
       *
       * Recoverable by design, so the answer says where it went and how to get
       * it back; the archive dialog is the other half of that sentence.
       *
       * @returns {Promise<void>} resolves when the answer has been drawn.
       */
      const archive = async () => {
        if (writing === true) return
        setWriting(true)
        setMessage(null)
        try {
          const query = sessionId === '' ? '' : `?agent=${encodeURIComponent(sessionId)}`
          const outcome = await call(`/skills/archive${query}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name }),
          })
          if (outcome?.ok === false) {
            setMessage({ text: String(outcome.error ?? '没能归档'), tone: 'error' })
            return
          }
          invalidateSkillsMeta()
          setArmedArchive(false)
          // Re-read: an archived skill leaves the live list, so the popover has
          // to learn that from the server rather than guess which row is gone.
          await read()
          setMessage({ text: '已归档到 .archive/，可在归档箱恢复', tone: 'ok' })
          if (typeof props?.onChanged === 'function') props.onChanged()
        } catch (thrown) {
          setMessage({ text: String(thrown?.message ?? thrown), tone: 'error' })
        } finally {
          setWriting(false)
        }
      }

      const ledger = Array.isArray(meta?.recentLedger) ? meta.recentLedger : []
      const lastEntry = ledger.length > 0 ? ledger[0] : null
      const entryId = typeof lastEntry?.id === 'string' ? lastEntry.id : typeof lastEntry?.entryId === 'string' ? lastEntry.entryId : ''
      const paths = Array.isArray(meta?.paths) ? meta.paths : []
      const badges = []
      badges.push(jsx('span', {
        className: 'dsse-skill-pop-chip',
        key: 'own',
        children: meta?.owned === true ? '自进化' : '外部',
      }))
      if (typeof meta?.stage === 'string' && meta.stage !== '') {
        badges.push(jsx('span', { className: 'dsse-skill-pop-chip', key: 'stage', children: `阶段 ${meta.stage}` }))
      }
      if (typeof meta?.maturity === 'string' && meta.maturity !== '') {
        badges.push(jsx('span', { className: 'dsse-skill-pop-chip', key: 'maturity', children: `成熟度 ${meta.maturity}` }))
      }
      if (meta?.locked === true) badges.push(jsx('span', { className: 'dsse-skill-pop-chip', key: 'locked', children: '已锁定' }))
      if (meta?.pinned === true) badges.push(jsx('span', { className: 'dsse-skill-pop-chip', key: 'pinned', children: '已置顶' }))
      if (meta?.demoted === true) badges.push(jsx('span', { className: 'dsse-skill-pop-chip', key: 'demoted', children: '已降权' }))

      const body = status === 'loading'
        ? jsx('p', { className: 'dsse-skill-pop-empty', children: '正在读取技能状态…' })
        : status === 'unavailable'
          ? jsx('p', { className: 'dsse-skill-pop-empty', children: '这个宿主没有技能生命周期数据。' })
          : status === 'missing'
            ? jsx('p', { className: 'dsse-skill-pop-empty', children: '技能库里已经没有这一条。' })
            : status === 'error'
              ? jsx('p', { className: 'dsse-skill-pop-empty', children: '读取失败，可以关掉再打开。' })
              : jsxs('div', {
                  className: 'dsse-skill-pop-body',
                  children: [
                    typeof meta?.description === 'string' && meta.description !== ''
                      ? jsx('p', { className: 'dsse-skill-pop-desc', key: 'desc', children: meta.description })
                      : null,
                    jsxs('div', { className: 'dsse-skill-pop-kv', key: 'policy', children: [
                      jsx('span', { className: 'dsse-skill-pop-k', children: '模型可调用' }),
                      jsx('span', { className: 'dsse-skill-pop-v', children: meta?.modelInvocable === false ? '否' : '是' }),
                    ] }),
                    jsxs('div', { className: 'dsse-skill-pop-kv', key: 'counts', children: [
                      jsx('span', { className: 'dsse-skill-pop-k', children: '使用 / 查看 / 改写' }),
                      jsx('span', { className: 'dsse-skill-pop-v', children: `${meta?.uses ?? 0} / ${meta?.views ?? 0} / ${meta?.patches ?? 0}` }),
                    ] }),
                    jsxs('div', { className: 'dsse-skill-pop-kv', key: 'feedback', children: [
                      jsx('span', { className: 'dsse-skill-pop-k', children: '有用 / 有害' }),
                      jsx('span', { className: 'dsse-skill-pop-v', children: `${meta?.helpful ?? 0} / ${meta?.harmful ?? 0}` }),
                    ] }),
                    jsxs('div', { className: 'dsse-skill-pop-kv', key: 'confidence', children: [
                      jsx('span', { className: 'dsse-skill-pop-k', children: '置信度' }),
                      jsx('span', { className: 'dsse-skill-pop-v', children: Number.isFinite(meta?.confidence) ? meta.confidence.toFixed(2) : '—' }),
                    ] }),
                    paths.length === 0
                      ? jsxs('div', { className: 'dsse-skill-pop-kv', key: 'paths', children: [
                          jsx('span', { className: 'dsse-skill-pop-k', children: '路径触发' }),
                          jsx('span', { className: 'dsse-skill-pop-v', children: '无' }),
                        ] })
                      : jsxs('div', { className: 'dsse-skill-pop-chips', key: 'paths', children: [
                          jsx('span', { className: 'dsse-skill-pop-k', children: '路径触发' }),
                          ...paths.map((pattern, index) => jsx('span', { className: 'dsse-skill-pop-chip', children: String(pattern) }, `path:${index}`)),
                        ] }),
                  ],
                })

      const reasons = ['步骤过期', '不适用当前项目', '引发报错']

      return jsxs('div', {
        ref: boxRef,
        className: 'dsse-act-popover dsse-skill-pop',
        role: 'dialog',
        'aria-label': `技能 ${name}`,
        style: { left: `${pos.left}px`, top: `${pos.top}px`, width: `${pos.width}px` },
        children: [
          jsxs('div', {
            className: 'dsse-skill-pop-head',
            children: [
              jsxs('div', { className: 'dsse-skill-pop-title', children: [name, jsx('div', { className: 'dsse-skill-pop-badges', children: badges })] }),
              jsx('button', {
                className: 'dsse-icon-btn',
                type: 'button',
                'aria-label': '关闭',
                title: '关闭',
                onClick: () => {
                  props?.onClose?.()
                  try { props?.anchor?.focus?.() } catch { /* a pill that is gone cannot take focus */ }
                },
                children: jsx(Icon, { name: 'close' }),
              }),
            ],
          }),
          body,
          status === 'ready'
            ? jsxs('div', {
                className: 'dsse-skill-pop-foot',
                children: [
                  jsxs('div', {
                    className: 'dsse-skill-pop-row',
                    children: [
                      jsx('button', {
                        className: 'dsse-skill-pop-btn',
                        type: 'button',
                        'aria-pressed': 'false',
                        title: '这个技能有用',
                        'aria-label': '有用',
                        disabled: writing === true,
                        onClick: () => { void sendFeedback('helpful') },
                        children: '👍 有用',
                      }),
                      jsx('button', {
                        className: 'dsse-skill-pop-btn',
                        type: 'button',
                        'data-tone': 'danger',
                        'aria-pressed': reasonOpen === true ? 'true' : 'false',
                        title: '这个技能有害',
                        'aria-label': '有害',
                        disabled: writing === true,
                        onClick: () => setReasonOpen((open) => open === false),
                        children: '👎 有害',
                      }),
                    ],
                  }),
                  reasonOpen === false
                    ? null
                    : jsxs('div', {
                        className: 'dsse-skill-pop-row',
                        children: [
                          ...reasons.map((reason, index) => jsx('button', {
                            className: 'dsse-skill-pop-btn',
                            type: 'button',
                            disabled: writing === true,
                            onClick: () => { void sendFeedback('harmful', reason) },
                            children: reason,
                          }, `reason:${index}`)),
                          jsx('input', {
                            className: 'dsse-skill-pop-note',
                            value: note,
                            maxLength: 120,
                            placeholder: '补一句原因（可选）',
                            'aria-label': '有害的原因',
                            onChange: (event) => setNote(String(event.target.value ?? '')),
                          }, 'note'),
                          jsx('button', {
                            className: 'dsse-skill-pop-btn',
                            type: 'button',
                            disabled: writing === true || note.trim() === '',
                            onClick: () => { void sendFeedback('harmful', note.trim()) },
                            children: '提交',
                          }, 'submit'),
                        ],
                      }),
                  jsxs('div', {
                    className: 'dsse-skill-pop-row',
                    children: [
                      jsx('button', {
                        className: 'dsse-skill-pop-btn',
                        type: 'button',
                        'aria-pressed': meta?.pinned === true ? 'true' : 'false',
                        title: '置顶：排序时优先',
                        disabled: writing === true,
                        onClick: () => { void sendRank(meta?.pinned === true ? 'unpin' : 'pin', 'pinned', meta?.pinned !== true) },
                        children: '置顶',
                      }),
                      jsx('button', {
                        className: 'dsse-skill-pop-btn',
                        type: 'button',
                        'aria-pressed': meta?.demoted === true ? 'true' : 'false',
                        title: '降权：排序时靠后',
                        disabled: writing === true,
                        onClick: () => { void sendRank(meta?.demoted === true ? 'undemote' : 'demote', 'demoted', meta?.demoted !== true) },
                        children: '降权',
                      }),
                      jsx('button', {
                        className: 'dsse-skill-pop-btn',
                        type: 'button',
                        'aria-pressed': meta?.locked === true ? 'true' : 'false',
                        title: '锁定：禁止自动改写',
                        disabled: writing === true,
                        onClick: () => { void sendRank(meta?.locked === true ? 'unlock' : 'lock', 'locked', meta?.locked !== true) },
                        children: '锁定',
                      }),
                    ],
                  }),
                  meta?.owned === true && entryId !== ''
                    ? jsx('button', {
                        className: 'dsse-skill-pop-btn',
                        type: 'button',
                        'data-tone': 'danger',
                        'aria-pressed': armedRollback === true ? 'true' : 'false',
                        disabled: writing === true,
                        onClick: () => {
                          if (armedRollback === false) { setArmedRollback(true); return }
                          void rollback(entryId)
                        },
                        children: armedRollback === true ? '确认撤销？' : '撤销上次变更',
                      }, 'rollback')
                    : null,
                  // Archive is for this plugin's own, unlocked skills only: an
                  // external skill is not ours to move, and a locked one is
                  // locked precisely so nothing rewrites it.
                  meta?.owned === true && meta?.locked !== true
                    ? jsx('button', {
                        className: 'dsse-skill-pop-btn',
                        type: 'button',
                        'data-action': 'archive',
                        'data-tone': 'danger',
                        'aria-pressed': armedArchive === true ? 'true' : 'false',
                        title: '移入 .archive/，可恢复',
                        disabled: writing === true,
                        onClick: () => {
                          if (armedArchive === false) {
                            setArmedArchive(true)
                            if (archiveTimer.current !== null) clearTimeout(archiveTimer.current)
                            archiveTimer.current = setTimeout(() => {
                              archiveTimer.current = null
                              setArmedArchive(false)
                            }, 2500)
                            return
                          }
                          if (archiveTimer.current !== null) {
                            clearTimeout(archiveTimer.current)
                            archiveTimer.current = null
                          }
                          void archive()
                        },
                        children: armedArchive === true ? '确认归档（移入 .archive/，可恢复）' : '归档',
                      }, 'archive')
                    : jsx('button', {
                        className: 'dsse-skill-pop-btn',
                        type: 'button',
                        'data-action': 'archive',
                        disabled: true,
                        title: meta?.owned !== true ? '外部技能不归本插件管理，不能归档' : '已锁定：解锁后才能归档',
                        children: '归档',
                      }, 'archive'),
                ],
              })
            : null,
          // Outside the footer on purpose: a rollback can leave the skill gone,
          // and the line that says so has to survive the footer disappearing.
          message === null
            ? null
            : jsx('p', { className: 'dsse-skill-pop-msg', 'data-tone': message.tone, role: 'status', children: message.text }, 'msg'),
        ],
      })
    }

    /**
     * The archive box and the deterministic curator, in one dialog.
     *
     * Nothing here is fetched until the dialog is opened, and the governance
     * actions are pure bookkeeping — no model call, so nothing in this dialog can
     * cost anything.
     *
     * @param {object} props - props.
     * @param {string} props.sessionId - the conversation to read for.
     * @param {() => void} props.onClose - closes the dialog.
     * @param {() => void} [props.onChanged] - tells the column to redraw.
     * @returns {object} the element.
     */
    function ArchiveDialog(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const query = sessionId === '' ? '' : `?agent=${encodeURIComponent(sessionId)}`
      const [status, setStatus] = React.useState('loading')
      const [archived, setArchived] = React.useState([])
      const [curator, setCurator] = React.useState(null)
      const [preview, setPreview] = React.useState(null)
      const [message, setMessage] = React.useState(null)
      const [running, setRunning] = React.useState(false)
      const [armedRun, setArmedRun] = React.useState(false)
      const [pendingIds, setPendingIds] = React.useState(() => new Set())
      const runTimer = React.useRef(null)
      // `Modal` re-arms its key listener whenever `onClose` changes identity, and
      // its cleanup hands focus back to whatever was focused before the dialog
      // opened. A fresh arrow on every render would therefore pull focus out of
      // the dialog on each state update, so the close handler is stable and the
      // caller's function is read through a ref.
      const closeRef = React.useRef(props?.onClose)
      closeRef.current = props?.onClose
      const handleClose = React.useCallback(() => { closeRef.current?.() }, [])

      const read = React.useCallback(async () => {
        setStatus('loading')
        try {
          // Forced: the governance half of the answer must be current, and this
          // dialog is the only place that asks for it.
          const view = await loadSkillsMeta(sessionId, { force: true })
          if (view.available === false) {
            setStatus('unavailable')
            return
          }
          setArchived(view.archived)
          setCurator(view.curator)
          setStatus('ready')
        } catch (thrown) {
          setMessage({ text: String(thrown?.message ?? thrown), tone: 'error' })
          setStatus('error')
        }
      }, [sessionId])

      React.useEffect(() => { void read() }, [read])

      React.useEffect(() => () => {
        if (runTimer.current !== null) clearTimeout(runTimer.current)
      }, [])

      const nameOf = (entry) => {
        if (typeof entry === 'string') return entry
        if (entry !== null && typeof entry === 'object') {
          const value = entry.name ?? entry.skill
          if (typeof value === 'string') return value
        }
        return ''
      }

      const listOf = (value) => (Array.isArray(value) ? value : [])

      const runCurator = async (dryRun) => {
        if (running === true) return
        setRunning(true)
        setMessage(null)
        try {
          const outcome = await call(`/skills/curator-run${query}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ dryRun }),
          })
          if (outcome?.ok === false) {
            setMessage({ text: String(outcome.error ?? '没能执行'), tone: 'error' })
            return
          }
          if (dryRun === true) {
            setPreview({
              movedToStale: listOf(outcome?.movedToStale),
              archived: listOf(outcome?.archived),
              skipped: listOf(outcome?.skipped),
            })
            setMessage({ text: '仅预览，未修改磁盘', tone: 'ok' })
          } else {
            setPreview(null)
            setArmedRun(false)
            invalidateSkillsMeta()
            await read()
            const moved = listOf(outcome?.archived).length
            setMessage({ text: `已执行清理：本次归档 ${moved} 个技能`, tone: 'ok' })
          }
          if (typeof props?.onChanged === 'function') props.onChanged()
        } catch (thrown) {
          setMessage({ text: String(thrown?.message ?? thrown), tone: 'error' })
        } finally {
          setRunning(false)
        }
      }

      const restore = async (name) => {
        if (pendingIds.has(name) === true) return
        setPendingIds((previous) => {
          const next = new Set(previous)
          next.add(name)
          return next
        })
        setMessage(null)
        try {
          const outcome = await call(`/skills/restore${query}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name }),
          })
          if (outcome?.ok === false) {
            // A refused restore (a name collision, most often) keeps its row:
            // the skill is still in the box.
            setMessage({ text: String(outcome.error ?? '没能恢复'), tone: 'error' })
            return
          }
          invalidateSkillsMeta()
          await read()
          setMessage({ text: `已恢复「${name}」`, tone: 'ok' })
          if (typeof props?.onChanged === 'function') props.onChanged()
        } catch (thrown) {
          setMessage({ text: String(thrown?.message ?? thrown), tone: 'error' })
        } finally {
          setPendingIds((previous) => {
            if (previous.has(name) === false) return previous
            const next = new Set(previous)
            next.delete(name)
            return next
          })
        }
      }

      const counts = curator?.counts !== null && typeof curator?.counts === 'object' ? curator.counts : {}
      const countOf = (key) => (Number.isFinite(counts[key]) ? String(counts[key]) : '0')
      const lastRunAt = typeof curator?.lastRunAt === 'string' ? curator.lastRunAt : ''
      const anyPending = pendingIds.size > 0

      const overview = jsxs('div', {
        className: 'dsse-arch-overview',
        children: [
          jsxs('div', {
            className: 'dsse-arch-counts',
            children: [
              jsx('span', { className: 'dsse-arch-count', children: `活跃 ${countOf('active')}` }, 'active'),
              jsx('span', { className: 'dsse-arch-count', children: `陈旧 ${countOf('stale')}` }, 'stale'),
              jsx('span', { className: 'dsse-arch-count', children: `已归档 ${countOf('archived')}` }, 'archived'),
              jsx('span', { className: 'dsse-arch-count', children: `置顶 ${countOf('pinned')}` }, 'pinned'),
              jsx('span', { className: 'dsse-arch-count', children: `锁定 ${countOf('locked')}` }, 'locked'),
            ],
          }),
          jsx('p', {
            className: 'dsse-arch-meta',
            children: lastRunAt === '' ? '尚未运行，首跑将延迟保护' : `上次自动巡检：${lastRunAt}`,
          }),
        ],
      })

      const actions = jsxs('div', {
        className: 'dsse-arch-actions',
        children: [
          jsx('button', {
            className: 'dsse-btn dsse-btn-ghost',
            type: 'button',
            'data-action': 'curator-preview',
            disabled: running === true || status !== 'ready',
            onClick: () => { void runCurator(true) },
            children: '预览清理（dry-run）',
          }),
          jsx('button', {
            className: 'dsse-btn dsse-btn-ghost',
            type: 'button',
            'data-action': 'curator-run',
            'data-confirm': armedRun === true ? 'true' : 'false',
            disabled: running === true || status !== 'ready',
            onClick: () => {
              if (armedRun === false) {
                setArmedRun(true)
                if (runTimer.current !== null) clearTimeout(runTimer.current)
                runTimer.current = setTimeout(() => {
                  runTimer.current = null
                  setArmedRun(false)
                }, 2500)
                return
              }
              if (runTimer.current !== null) {
                clearTimeout(runTimer.current)
                runTimer.current = null
              }
              void runCurator(false)
            },
            children: armedRun === true ? '确认执行清理？' : '执行清理',
          }),
          jsx('span', { className: 'dsse-arch-hint', children: '确定性清理，零模型调用' }),
        ],
      })

      const previewBlock = preview === null
        ? null
        : jsxs('div', {
            className: 'dsse-arch-preview',
            children: [
              jsx('p', { className: 'dsse-arch-preview-title', children: '预览结果（仅预览，未修改磁盘）' }),
              jsx('p', { className: 'dsse-arch-preview-line', children: `拟标陈旧：${preview.movedToStale.map(nameOf).filter((entry) => entry !== '').join('、') || '无'}` }),
              jsx('p', { className: 'dsse-arch-preview-line', children: `拟归档：${preview.archived.map(nameOf).filter((entry) => entry !== '').join('、') || '无'}` }),
              jsx('p', { className: 'dsse-arch-preview-line', children: `受保护豁免：${preview.skipped.map(nameOf).filter((entry) => entry !== '').join('、') || '无'}` }),
            ],
          })

      const list = status === 'loading'
        ? jsx('p', { className: 'dsse-arch-empty', children: '正在读取归档箱…' })
        : status === 'unavailable'
          ? jsx('p', { className: 'dsse-arch-empty', children: '这个宿主没有技能归档数据。' })
          : status === 'error'
            ? jsx('p', { className: 'dsse-arch-empty', children: '读取失败，可以关掉再打开。' })
            : archived.length === 0
              ? jsx('p', {
                  className: 'dsse-arch-empty',
                  children: '暂无已归档技能（仅本插件自进化技能在长期未用后移入 .archive/，手写/置顶/锁定技能永久豁免）',
                })
              : jsx('div', {
                  className: 'dsse-arch-list',
                  children: archived.map((row, index) => {
                    const name = typeof row?.name === 'string' ? row.name : ''
                    const description = typeof row?.description === 'string' ? row.description : ''
                    const reason = typeof row?.reason === 'string' ? row.reason : ''
                    const when = typeof row?.archivedAt === 'string' ? row.archivedAt : ''
                    const uses = Number.isFinite(row?.uses) ? String(row.uses) : '0'
                    return jsxs('div', {
                      className: 'dsse-arch-row',
                      children: [
                        jsxs('div', {
                          className: 'dsse-arch-row-main',
                          children: [
                            jsx('span', { className: 'dsse-arch-name', title: name, children: name }, 'name'),
                            jsx('span', { className: 'dsse-arch-desc', children: description }, 'desc'),
                            jsx('span', {
                              className: 'dsse-arch-sub',
                              children: `${when === '' ? '归档时间未知' : when} · 历史使用 ${uses}${reason === '' ? '' : ` · ${reason}`}`,
                            }, 'sub'),
                          ],
                        }),
                        jsx('button', {
                          className: 'dsse-btn dsse-btn-ghost',
                          type: 'button',
                          'data-action': 'restore',
                          'data-name': name,
                          disabled: anyPending === true,
                          onClick: () => { void restore(name) },
                          children: pendingIds.has(name) === true ? '恢复中…' : '恢复',
                        }, 'restore'),
                      ],
                    }, `arch:${name}:${index}`)
                  }),
                })

      return jsx(Modal, {
        id: 'dsse-archive-dialog',
        className: 'dsse-arch-dialog',
        title: '技能归档与治理',
        onClose: handleClose,
        children: jsxs('div', {
          className: 'dsse-arch',
          children: [
            overview,
            actions,
            previewBlock,
            list,
            message === null
              ? null
              : jsx('p', { className: 'dsse-arch-msg', 'data-tone': message.tone, role: 'status', children: message.text }, 'msg'),
          ],
        }),
      })
    }



    /* -----------------------------------------------------------------------
     * Next-step suggestions (docs/29).
     *
     * Two surfaces, one answer: the chips above the composer and the ghost line
     * inside it are the same list, fetched once per turn.
     *
     * The whole thing is *on demand*. There is no turn-end handler here and no
     * timer: the server only generates when this page asks, and the page only
     * asks when a composer is on screen. That is deliberate, and it is the one
     * place this differs from the design note -- the note had a "somebody is
     * looking at this session" gate that a background pass would check; asking
     * from the composer is that gate, made unfalsifiable. Qoder shipped the same
     * feature the other way round and had to bugfix it: "Prompt Suggestion
     * processing could block the next request". Nothing here can block a
     * request, because nothing here runs during one.
     *
     * The refresh trigger is the panel's own push stream, opened a second time
     * for the composer (`/events` fans out to every listener; a frame is two
     * numbers). It is not free, so it is opened once per mounted composer and
     * closed with it, and it carries no payload -- it only says "the transcript
     * moved", which is exactly when a finished turn becomes offerable.
     */

    /**
     * How long one suggestion request may stay out before it is abandoned.
     *
     * Longer than the server's own twenty seconds (`SUGGEST_TIMEOUT_MS`), so the
     * server's verdict is the one that arrives: if this page gave up first the
     * request would be cancelled, the server would record no failure, and the
     * next frame would buy the same call again. Same reasoning as
     * `PANEL_TIMEOUT_MS`, but a longer number: this wait can afford to be
     * patient because nothing behind it is waiting, and twenty seconds of
     * thinking is what the answer actually costs on the host's gateway.
     */
    const SUGGEST_REQUEST_MS = 25000

    /**
     * How long to wait before asking again after an answer with nothing in it.
     *
     * Long enough that a settlement race is over, short enough that the reader
     * who keeps the conversation open sees the offer appear on its own. The
     * server remembers the empty answer for a minute, so the retries inside
     * that window cost nothing; this number only decides how many of them we
     * bother to make.
     */
    const SUGGEST_RETRY_MS = 15000

    /**
     * What the page currently knows about the suggestions for one session.
     *
     * Module scope rather than component state because the chips and the ghost
     * are two slots with two mount points: one fetch serves both, and a shared
     * store is also what keeps them from disagreeing for a frame (the ghost
     * showing the second item while the chips list starts at the first).
     *
     * `loaded` is separate from `items.length` on purpose. "Asked and there are
     * none" and "not asked yet" look identical in an empty array, and only one
     * of them may be drawn as nothing -- the other would flash the composer's
     * own placeholder back in after every turn that produced no offer.
     */
    const suggest = {
      sessionId: "",
      items: [],
      enabled: true,
      reason: "",
      loaded: false,
      at: 0,
      // Which turn the answer on screen describes. The offers are drawn at the
      // tail of a turn, so this is what keeps them under the turn they belong to
      // rather than under whichever turn happens to be last in the DOM.
      turn: undefined,
      // An empty answer is not an answer. On the live host the frame that
      // arrives as a turn ends can be answered from a transcript that is still
      // settling, and the route then reports nothing to go on -- a second later
      // the same session returns three good steps. One retry covers that race.
      // It is deliberately one: a session that genuinely has nothing to offer
      // must not become a poll, because every call past the server's one-minute
      // failure memory is a call somebody pays for.
      retry: null,
      retried: false,
      // The texts this page has already acted on. A chip that was clicked has
      // been sent; without this the same sentence is offered again the moment
      // the input machine returns to rest, and clicking twice sends a prompt
      // twice.
      used: new Set(),
      // A frame that arrived while a request was out. Coalescing the requests
      // is right (a burst of frames must not buy a burst of calls); dropping
      // the last one is not, because that is the frame that says the turn the
      // reader is looking at has ended.
      again: false,
      // The turn on screen is still running, as the server reported it. Nothing
      // is drawn while this is true -- neither the row nor the ghost. It cannot
      // be inferred from the input machine: the submit machine returns to
      // `plain` the moment the message is handed over and stays there for the
      // whole turn, so from here a busy turn and an idle one look identical.
      busy: false,
      // The answer is past its freshness window. Not the same as empty, and not
      // the same as expired-to-be-refetched: the server will not buy another
      // reading of a turn it has already answered, so this is a terminal state
      // for the chips and an ordinary one for the ghost.
      stale: false,
      closedAt: undefined,
      closeTimer: null,
      // The same fact, read from the page instead of from the server.
      //
      // `busy` arrives with an answer, and during a turn the host is busy
      // enough that this route takes three to five seconds to answer: measured
      // on the live host, the row and the ghost stayed drawn for the whole of
      // that wait while the turn streamed behind them. The composer's own
      // primary button knows immediately -- it swaps `data-dsh-claude-control`
      // from `send` to `stop` within half a second of the message being sent --
      // so the page is asked directly and the answer is not waited for.
      //
      // Two signals rather than one because they fail differently. This one is
      // instant but only exists while a composer is mounted; the server's is
      // slow but survives a reload that never showed a composer. Either being
      // true is enough to stay quiet.
      running: false,
      listeners: new Set(),
      inflight: null,
    }

    /**
     * The one observer that keeps `suggest.running` honest.
     *
     * Module scope, like the store: two slots mount two components, and a
     * second observer would only duplicate the notifications the first already
     * delivers.
     */
    let runningWatch = null

    /**
     * The page's one listener for coming back to the foreground.
     */
    /** Unregisters the two return listeners, or null when they are not installed. */
    let visibilityWatch = null
    // Two listeners can report the same return; this is how long the second one
    // is treated as the echo of the first rather than a new return.
    const RETURN_QUIET_MS = 500
    let lastReturn = 0

    function subscribeSuggest(listener) {
      suggest.listeners.add(listener)
      return () => {
        suggest.listeners.delete(listener)
      }
    }

    function notifySuggest() {
      for (const listener of [...suggest.listeners]) listener()
    }

    /**
     * Forget everything for the session that is no longer on screen.
     *
     * The in-flight request is aborted rather than left to land: its answer
     * would be written against the session the reader has just left.
     *
     * @param {string} sessionId - the session that replaced it.
     */
    function resetSuggest(sessionId) {
      if (suggest.inflight !== null) {
        suggest.inflight.abort()
        suggest.inflight = null
      }
      suggest.sessionId = sessionId
      suggest.items = []
      suggest.enabled = true
      suggest.reason = ""
      suggest.loaded = false
      suggest.at = 0
      suggest.turn = undefined
      suggest.used.clear()
      suggest.again = false
      suggest.busy = false
      suggest.stale = false
      // Not reset to `false` blindly: whether a turn is running belongs to the
      // page, not to the session, so switching sessions must re-read it rather
      // than assume the new one is idle.
      suggest.running = turnRunning()
      if (suggest.retry !== null) {
        clearTimeout(suggest.retry)
        suggest.retry = null
      }
      suggest.retried = false
    }

    /**
     * Ask once, and keep the answer.
     *
     * A second call while one is out does not start a second request: the
     * answer on its way describes the same transcript, and a queue of them
     * would let a burst of stream frames buy a burst of calls. It does set
     * `again`, though, because one of those frames may be the one that says the
     * turn now on screen has finished -- the answer in flight was bought before
     * it and would land describing the previous one.
     *
     * @param {string} sessionId - whose suggestions to ask for.
     * @returns {Promise<void>} resolves when this request is done.
     */
    async function loadSuggest(sessionId, coalesce = false) {
      if (sessionId === "") return
      if (suggest.sessionId !== sessionId) resetSuggest(sessionId)
      if (suggest.inflight !== null) {
        // A mount joins the request that is already out and asks for nothing
        // more: both slots mount in the same commit, so queueing a follow-up
        // here would buy a second call on every mount. Only a stream frame --
        // which may be the one announcing that the turn on screen has ended --
        // is worth a second ask.
        if (coalesce === false) suggest.again = true
        return
      }
      const controller = new AbortController()
      suggest.inflight = controller
      // The timer is the client's own, not a `Promise.race`: aborting the fetch
      // is what tells the server to stop, and a raced promise would leave the
      // request running against a page that had already moved on.
      const timer = setTimeout(() => controller.abort(), SUGGEST_REQUEST_MS)
      try {
        const data = await call(`/suggestions?agent=${encodeURIComponent(sessionId)}`, { signal: controller.signal })
        if (suggest.sessionId !== sessionId) return
        suggest.enabled = data?.enabled !== false
        // The wire carries strings (`suggest.js` pushes the text and the route
        // passes the answer through). An object carrying `text` is accepted
        // too, and not out of politeness: this read and the fixture the client
        // suite feeds were written against different shapes once, and both
        // halves stayed green while nothing could be drawn. Accepting both is
        // what makes that mismatch impossible to reintroduce silently.
        suggest.items = Array.isArray(data?.items)
          ? data.items
              .map((item) => (typeof item === "string" ? item : item?.text))
              .filter((text) => typeof text === "string" && text !== "")
              .map((text) => ({ text }))
          : []
        suggest.reason = typeof data?.reason === "string" ? data.reason : ""
        // An empty answer because a turn is running is not the settling race
        // that earns a retry: the turn has not finished, so there is nothing to
        // settle yet. Spending the one retry here would leave the real race at
        // the end of that turn unretried.
        suggest.busy = data?.busy === true
        // Past its freshness window the answer is still *an* answer, but not one
        // about the turn in front of the reader. It keeps the ghost -- a
        // suggestion waiting in the composer is an offer the reader can ignore --
        // and loses the chips, which under an answer read as "here is what to do
        // next" about a turn that has since moved on.
        suggest.stale = data?.stale === true
        // A retired chip comes back only when the answer behind it is a *new*
        // answer. The server answers a frame during a turn from its cache with
        // the same `items` and the same `at`, so clearing on every successful
        // read would put the chip the reader just clicked back on the row the
        // moment the turn ended -- and clicking it again would send the same
        // prompt twice. `at` is the identity of the answer; if it did not move,
        // nothing was re-bought and nothing is re-offerable.
        suggest.turn = typeof data?.turn === "number" ? data.turn : undefined
        const stamp = Number.isFinite(data?.at) ? data.at : 0
        if (stamp !== suggest.at) suggest.used.clear()
        suggest.at = stamp
        suggest.loaded = true
        if (suggest.retry !== null) {
          clearTimeout(suggest.retry)
          suggest.retry = null
        }
        if (suggest.items.length === 0 && suggest.enabled === true && suggest.retried === false && suggest.busy === false) {
          suggest.retried = true
          suggest.retry = setTimeout(() => {
            suggest.retry = null
            void loadSuggest(sessionId)
          }, SUGGEST_RETRY_MS)
        }
      } catch (error) {
        // A failed read is not "there are none". Keep the last answer and draw
        // nothing new: an error line under the composer because an offer could
        // not be fetched is worse than a missing offer, and the next stream
        // frame asks again. `loaded` is untouched for the same reason -- a
        // failed first read must not be mistaken for an empty one.
        if (suggest.sessionId === sessionId) suggest.reason = error instanceof Error ? error.message : String(error)
      } finally {
        clearTimeout(timer)
        if (suggest.inflight === controller) suggest.inflight = null
        notifySuggest()
        // One more ask for the frame that arrived while this one was out. Read
        // and cleared first, so a frame that lands during the retry sets it
        // again and is honoured instead of lost.
        if (suggest.again === true) {
          suggest.again = false
          void loadSuggest(suggest.sessionId)
        }
      }
    }

    /**
     * Ask for this session's offer unless the answer is already in hand.
     *
     * Two slots read the same store and either can mount first, so both need a
     * way in that cannot cost a second call: `loadSuggest` is the refresh (a
     * stream frame, a session change) and this is the mount.
     *
     * @param {string} sessionId - whose suggestions to ask for.
     * @returns {Promise<void>|undefined} the request, or nothing when the store
     *   already holds this session's answer.
     */
    function ensureSuggest(sessionId) {
      if (sessionId === "") return undefined
      if (suggest.sessionId === sessionId && suggest.loaded === true) return undefined
      return loadSuggest(sessionId)
    }

    /**
     * Seed the composer with an offer, through the host's own action face.
     *
     * `setDraft` is the verb the host uses for a seed the reader did not type
     * (draft initialization, moving a draft between conversations): it clears
     * the document, keeps the caret at the end, and merges into history so the
     * seed is not an undoable step of its own. It is also the only public way
     * in -- the editor is Lexical, and assigning to a textarea's value is not a
     * gesture that exists here.
     *
     * @param {object} actions - the `inputActions` prop.
     * @param {string} text - the suggestion.
     * @returns {boolean} whether anything was written.
     */
    function seedDraft(actions, text) {
      if (actions === null || typeof actions !== "object") return false
      if (typeof actions.setDraft !== "function") return false
      try {
        actions.setDraft(text)
        // Flush it to the conversation store now. The host would do this on the
        // next edit tick; a seeded draft has no edit tick, and a seed the reader
        // reloads away is a suggestion they accepted and lost.
        if (typeof actions.persistDraft === "function") actions.persistDraft()
      } catch {
        return false
      }
      return true
    }

    /**
     * Seed the composer and send it, which is what a chip click means.
     *
     * The send is deferred by one microtask because `submit` reads the published
     * input snapshot rather than the editor: the seed lands in the editor
     * synchronously, and the snapshot that `submit` checks for "is there
     * anything to send" is published from the same update. A microtask is the
     * smallest delay that is always after that publication.
     *
     * @param {object} actions - the `inputActions` prop.
     * @param {string} text - the suggestion.
     * @returns {void}
     */
    function sendSuggestion(actions, text) {
      if (seedDraft(actions, text) === false) return
      // Retire the chip now, not when the answer to it comes back. The send is
      // in flight; the input machine hides the row while it is busy, and the
      // moment it returns to rest this same sentence would otherwise be offered
      // again -- a clickable chip that sends a prompt the turn already received.
      //
      // Before the `submit` check, and not after it: a face that can seed but
      // not send still put the sentence in the box, so the chip is spent even
      // though no turn started.
      suggest.used.add(text)
      notifySuggest()
      if (typeof actions.submit !== "function") return
      queueMicrotask(() => {
        try {
          actions.submit()
        } catch {
          // The seed is still in the box, and Enter sends it. Failing loudly
          // here would put an error under a composer that is already usable.
        }
      })
    }

    /**
     * Whether both surfaces may draw for this state.
     *
     * @param {object} input - the published input snapshot.
     * @returns {object} the gates, each named so a test can read them.
     */
    /**
     * End the life of the offer on screen.
     *
     * The promise the row makes is "the step after the answer you are reading",
     * so it lasts exactly as long as that answer is the last thing said. A turn
     * boundary is what ends it -- not a clock: an offer that was still the next
     * step an hour after the turn finished is still the next step, while one
     * whose turn has been superseded is worth nothing however recently it was
     * bought. A time-based rule was tried first and was wrong in both
     * directions.
     *
     * Clearing on that edge is what stops the previous turn's chips being drawn
     * under the new answer for the few seconds the new one takes to arrive --
     * the reader's report was "the old suggestions stay until the new ones show
     * up". `loaded` goes back to false with them so that `ensureSuggest` cannot
     * answer a later mount out of an answer whose turn is over.
     *
     * @returns {void}
     */
    /**
     * A turn just ended.
     *
     * The row no longer speaks for the answer on screen, but that answer has not
     * arrived yet: the frame that carries it and the stop control disappearing are
     * two different events, and either can be first. Clearing here loses the row
     * when the frame wins (the reader sees the new answer with no chips and has to
     * wait for the next stream message); keeping it loses nothing but leaves the
     * old row under the new answer for a moment. So the row is not cleared -- the
     * turn it describes is remembered, and `shown` hides the row exactly while the
     * screen still shows that turn.
     *
     * @returns {void}
     */
    function closeOffer() {
      suggest.closedAt = suggest.turn
      suggest.used.clear()
      // The mark is only a guess about which turning point came first, and one of
      // the two orders leaves nothing to correct it: a frame that arrived just
      // before the control changed already carries the new turn, so the mark
      // names the row it is supposed to hide and no later frame comes to undo it.
      // Four seconds is longer than the observed gap (523 ms) and short enough
      // that a row cannot be lost for the rest of the turn; when it fires, the
      // row is drawn again and speaks for whatever is on screen.
      if (suggest.closeTimer !== null) clearTimeout(suggest.closeTimer)
      suggest.closeTimer = setTimeout(() => {
        suggest.closeTimer = null
        suggest.closedAt = undefined
        notifySuggest()
      }, 4000)
    }

    function forgetOffer() {
      suggest.items = []
      suggest.used.clear()
      suggest.at = 0
      suggest.turn = undefined
      suggest.stale = false
      suggest.closedAt = undefined
      if (suggest.closeTimer !== null) {
        clearTimeout(suggest.closeTimer)
        suggest.closeTimer = null
      }
      suggest.loaded = false
      suggest.again = false
      suggest.retried = false
      if (suggest.retry !== null) {
        clearTimeout(suggest.retry)
        suggest.retry = null
      }
    }

    /**
     * Keep `suggest.running` in step with the page.
     *
     * The value has to be re-read when it changes, and it changes without React
     * knowing: the host swaps the composer's control attribute from `send` to
     * `stop` in its own render. A `MutationObserver` on the attribute is the
     * only way to hear it, and one observer for the page is enough -- both slots
     * read the same store, so the second mount is a no-op.
     *
     * Only a change notifies. The observer fires for every mutation of that
     * attribute anywhere in the page, including our own re-render churn, and
     * waking both slots for each one would turn a turn's stream into a render
     * storm.
     *
     * @returns {void}
     */
    function watchRunning() {
      if (runningWatch !== null) return
      if (typeof MutationObserver !== "function") return
      if (typeof document === "undefined" || typeof document.querySelector !== "function") return
      const read = () => {
        const next = turnRunning()
        if (next === suggest.running) return
        suggest.running = next
        // Either edge ends the offer, for the same reason. The row promises the
        // step after the answer on screen, and a turn beginning *or* ending
        // means that answer is no longer the newest thing said -- the ending
        // turn's own answer is about to arrive on the stream. Until it does,
        // drawing the previous one is exactly the "old suggestions under the
        // new answer" the reader reported.
        if (next === false) closeOffer()
        else forgetOffer()
        notifySuggest()
      }
      suggest.running = turnRunning()
      runningWatch = new MutationObserver(read)
      runningWatch.observe(document.documentElement, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-dsh-claude-control"],
      })
    }

    /**
     * Ask again when the page comes back to the foreground.
     *
     * A backgrounded window is the one place a frame can be lost without anyone
     * noticing: the turn ends while the page is frozen, the frame that
     * announces it never lands (or lands on a connection that had to be
     * re-made), and nothing else here re-reads the store -- `ensureSuggest`
     * answers out of `loaded` and only runs when the session changes. That is
     * exactly the shape of "the offer is missing until you switch away and
     * back". One listener for the page, and the read it costs is served from
     * the server's own cache.
     *
     * `document.hidden` rather than `visibilityState`: it is the field the card
     * column already reads, so both halves of the plugin agree on what "the
     * page is back" means.
     *
     * @returns {void}
     */
    function watchVisibility() {
      if (visibilityWatch !== null) return
      if (typeof document === "undefined" || typeof document.addEventListener !== "function") return
      // Two events for one return, because they answer different questions.
      // `visibilitychange` is the page being hidden (minimised, another tab,
      // the OS putting the app away); `focus` is the window being handed back
      // while it never stopped being visible, which is what switching to
      // another application and back looks like in a desktop shell. Only one of
      // them may fire, and which one is the shell's business, not ours.
      const refreshOnReturn = () => {
        if (typeof document.hidden === "boolean" && document.hidden === true) return
        // A return is one event in the reader's head; the two listeners can both
        // fire for it, and a second identical request a millisecond later is
        // noise in the host's log.
        const at = Date.now()
        if (at - lastReturn < RETURN_QUIET_MS) return
        lastReturn = at
        // The observer was frozen along with the page, so the busy flag is
        // re-read rather than trusted -- and a turn that began and ended while
        // the page was away has still ended the offer that was on screen.
        const next = turnRunning()
        if (next !== suggest.running) {
          suggest.running = next
          if (next === false) closeOffer()
          else forgetOffer()
          notifySuggest()
        }
        if (suggest.sessionId === "") return
        void loadSuggest(suggest.sessionId)
      }
      document.addEventListener("visibilitychange", refreshOnReturn)
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("focus", refreshOnReturn)
      }
      // Kept so teardown can take them back. A plugin reload keeps the page
      // alive: leaving the listeners behind leaves the old instance's closure
      // refreshing against a bridge that `bridge.open = false` already closed.
      visibilityWatch = () => {
        document.removeEventListener("visibilitychange", refreshOnReturn)
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
          window.removeEventListener("focus", refreshOnReturn)
        }
      }
    }

    /**
     * Whether the host's own composer says a turn is running.
     *
     * The composer's primary button is the one control that changes at the
     * moment a message is handed over: the host swaps its
     * `data-dsh-claude-control` from `send` to `stop` (and its label to the
     * localised "stop generating") within half a second, and back when the turn
     * ends. Read from the DOM because there is no service for it -- `uiSession`
     * exposes bindings and scopes, and the submit machine's phase returns to
     * `plain` on handover, so nothing in the provide channel knows.
     *
     * Fails closed to `false`: a page without the control (an older host, a
     * harness) must behave exactly as it did before this existed, and the
     * server's `busy` is still there as the slow, authoritative signal.
     *
     * @returns {boolean} true while a turn is running.
     */
    function turnRunning() {
      if (typeof document === "undefined" || typeof document.querySelector !== "function") return false
      return document.querySelector('[data-dsh-claude-control="stop"]') !== null
    }

    function suggestGates(input) {      const draft = typeof input?.draft === "string" ? input.draft : ""
      const phase = typeof input?.phase === "string" ? input.phase : "inert"
      const attachments = Array.isArray(input?.attachmentIds) ? input.attachmentIds.length : 0
      return {
        // `plain` is the submit machine's resting phase (not "idle": the machine
        // has no such state). Anything else means a submission is being
        // adjudicated, is in flight, or the session is inert -- in all three the
        // composer is not offering anything.
        idle: phase === "plain",
        empty: draft.trim() === "",
        bare: attachments === 0,
        draft,
      }
    }

    /**
     * The published input snapshot, through the host's selector hook.
     *
     * `useInput` is not a plain getter: the renderer builds every provided
     * `use<Name>` hook on `useSyncExternalStoreWithSelector`, so the first
     * argument is the selector and it is called as `selector(snapshot)`. Calling
     * it with no argument throws `TypeError: selector is not a function` inside
     * the slot's error boundary, which is invisible from the outside -- the
     * composer simply never gets a row, and both of this feature's surfaces go
     * quietly missing on a real host while every mock in the suite still
     * answers, because a stub that ignores its argument cannot notice.
     *
     * The selector returns the snapshot itself rather than a derived object:
     * a fresh object literal per call would defeat the hook's identity check and
     * re-render on every store notification. Returning `state` lets the hook's
     * own `Object.is` decide, which is exactly the granularity this row wants --
     * it reads draft, phase and attachment count together anyway.
     *
     * @param {object} props - the slot's props, which carry the host's kit.
     * @returns {object|undefined} the snapshot, or undefined without a hook.
     */
    function useInputState(props) {
      const hook = props?.useInput
      if (typeof hook !== "function") return undefined
      return hook((state) => state)
    }

    /**
     * The chips above the composer.
     *
     * Session-scoped, so it exists only while a conversation is on screen, and
     * it is the component that owns the fetch and the stream for both surfaces:
     * the ghost mounts inside the composer card, which is drawn even when the
     * dock is collapsed, so it cannot own a connection on its own.
     *
     * @param {object} props - injected props plus the host's provided kit.
     * @returns {object|null} the element, or null when there is nothing to offer.
     */
    /**
     * The offers at the tail of a finished turn.
     *
     * Mounted in `conversation.chat.turnTail`, which the host renders once per
     * turn, right under the closing prose and above the turn's own action row --
     * the same seat its delivered-file card uses. Three things follow from that
     * seat and none of them are true of the composer dock this started in:
     *
     * 1. The row belongs to a *turn*, so it is drawn only under the newest tail.
     *    Otherwise the offers for the last turn stay under the turn before it as
     *    the conversation grows. "Newest" is asked of the DOM rather than by
     *    comparing numbers: the answer carries `previous.turn`, which
     *    `transcript.js` numbers locally on purpose while the host numbers from
     *    the start of the session, so the two agree only for a conversation this
     *    plugin watched from host turn one.
     * 2. Nudge chips off the composer's own strip, where the todo panel and the
     *    queue panel already live and where they were mistaken for a toolbar.
     * 3. The transcript column is inset from the composer: measured on this host
     *    the composer card is 16px wider on each side. So the row is measured
     *    against the composer and given that width and that left edge; the column
     *    is resizable, so the measurement is redone when either side resizes.
     *    When the composer cannot be found the row keeps the transcript's own
     *    width -- a row that is slightly narrow is fine, a row pinned to a
     *    guessed pixel width is not.
     */
    function SuggestChips(props) {
      const sessionId = typeof props?.sessionId === "string" ? props.sessionId : ""
      const turn = typeof props?.turn === "number" ? props.turn : undefined
      const input = useInputState(props)
      const gates = suggestGates(input)
      const [, force] = React.useState(0)
      const hostRef = React.useRef(null)
      const [box, setBox] = React.useState(null)

      React.useEffect(() => {
        ensureStyle()
        const stopSuggest = subscribeSuggest(() => force((value) => value + 1))
        const stopConfig = subscribePanelConfig(() => force((value) => value + 1))
        return () => {
          stopSuggest()
          stopConfig()
        }
      }, [])

      // Which surface the reader picked. The card that loaded the config is in
      // another slot, so this reads the shared store rather than fetching a
      // second copy per turn tail. The server still owns the paid switch; this
      // only decides where an existing offer is drawn.
      const surface = readPanelConfig()?.suggestSurface === 'chips' || readPanelConfig()?.suggestSurface === 'ghost'
        ? readPanelConfig()?.suggestSurface
        : 'both'

      // The row does not own the stream, and that is a consequence of the seat:
      // this component is now mounted once per turn, so an `EventSource` here
      // would be one per turn in the transcript -- ten turns, ten streams, and
      // at six the browser's per-origin cap against the local host is spent and
      // the host's own requests queue behind them. The composer's ghost is a
      // single instance for the session, so it keeps the stream and this row
      // only reads the store it fills.
      React.useEffect(() => {
        watchRunning()
        watchVisibility()
        ensureSuggest(sessionId)
      }, [sessionId])

      const offer = suggest.items.filter((item) => suggest.used.has(item.text) === false)
      // A turn tail only exists for a turn the host knows about, so the input
      // machine's phase says nothing about this one: the reader may well be
      // typing the next prompt while these three sit under the last answer, and
      // that is exactly when they are most useful. The gate is "is this the turn
      // the answer is about" -- asked of the transcript, not of a counter.
      //
      // Not by comparing numbers. The answer carries `previous.turn`, which
      // `transcript.js` numbers locally on purpose ("resuming an old
      // conversation begins mid-sequence"), while the host numbers turns from
      // the start of the session; the two agree only for a conversation this
      // plugin has watched since host turn one, and on a resumed one the offers
      // would be fetched, paid for, and drawn nowhere -- the worst of both.
      // What both sides do agree on is which tail is the last one: the host
      // appends one per finished turn, in order, and the offers describe the
      // step after the newest of them.
      const shown =
        sessionId !== "" &&
        suggest.sessionId === sessionId &&
        suggest.loaded === true &&
        suggest.enabled === true &&
        // Nothing while a turn runs: the row names the step after the answer on
        // screen, and during a turn that answer is still arriving.
        suggest.busy === false &&
        // Two signals for one fact: this one is read off the page and arrives
        // within half a second, where the server's answer takes seconds and
        // lands after the reader has already seen the row it was meant to hide.
        suggest.running === false &&
        // Past its freshness window the answer no longer speaks for the turn in
        // front of the reader, so the row goes. The ghost stays: one suggestion
        // waiting in the composer is an offer, three chips under an answer are a
        // reading of that answer.
        suggest.stale === false &&
        // The turn this row describes is still the one on screen: a boundary that
        // arrived before its answer must hide the old row, and one that arrived
        // after it must not hide the new one. See `closeOffer`.
        (suggest.closedAt === undefined || suggest.turn !== suggest.closedAt) &&
        // The panel's own display choices. `panelSuggestions` is also enforced
        // server-side; repeating it here keeps the row from flashing before the
        // store hears the answer.
        readPanelConfig()?.panelSuggestions !== false &&
        surface !== 'ghost' &&
        offer.length > 0 &&
        box !== null &&
        box.last === true

      // The width the composer has, not the width this row was given. Both sides
      // change with the window and with the column being dragged, and only the
      // composer knows where the reader expects a prompt to start.
      React.useLayoutEffect(() => {
        const node = hostRef.current
        if (node === null || typeof document === "undefined") return undefined
        let frame = null
        const measure = () => {
          // Which tail is the newest. The host draws one per finished turn and
          // keeps them in order, so the last one is the turn whose "what next"
          // this row is; under any earlier turn it would be a list of steps
          // already overtaken. A host tree with no tails at all (a harness, a
          // page mid-navigation) is not evidence against this row, so it counts
          // as last.
          const tails = typeof document.querySelectorAll === "function"
            ? document.querySelectorAll("[data-turn-tail]")
            : null
          const mine = typeof node.closest === "function" ? node.closest("[data-turn-tail]") : null
          const last = tails === null || tails.length === 0 || tails[tails.length - 1] === mine

          const card = typeof document.querySelector === "function"
            ? document.querySelector("[data-composer-overlay]")?.parentElement ?? null
            : null
          if (card === null) {
            setBox((old) =>
              old !== null && old.left === null && old.last === last ? old : { left: null, width: null, last },
            )
            return
          }
          const target = card.getBoundingClientRect()
          if (target.width === 0) return
          // Where this row would start with no margin of its own. The parent's
          // left edge is that number, and it is the only number here that this
          // effect cannot move: `marginLeft` shifts the row's own rect, so
          // measuring the row would read back the last thing this effect wrote
          // (16 in, 0 out, 16 in ...) until React refuses with "Maximum update
          // depth exceeded".
          // Walk up to the first ancestor that actually has a box. The host wraps
          // every slot entry in `div[data-slot]` with `display: contents`, which
          // generates no box at all: its `getBoundingClientRect()` is 0x0, and the
          // first version of this code read that as "cannot measure" and returned
          // before ever setting `box` -- so the row was never drawn on the real
          // host, while the test fake (a parent with a real width) passed.
          let outer = null
          for (let up = node.parentElement; up !== null; up = up.parentElement) {
            const rect = typeof up.getBoundingClientRect === "function" ? up.getBoundingClientRect() : null
            if (rect !== null && rect.width > 0) {
              outer = rect
              break
            }
          }
          if (outer === null) outer = node.getBoundingClientRect()
          if (outer.width === 0) return
          const left = Math.round(target.left - outer.left)
          const width = Math.round(target.width)
          // Compared against the previous value before it is stored: this runs
          // on every resize frame, and an object that differs every time would
          // re-render the row for nothing.
          setBox((old) =>
            old !== null && old.left === left && old.width === width && old.last === last
              ? old
              : { left, width, last },
          )
        }
        frame = measure
        frame()
        let observer = null
        if (typeof ResizeObserver !== "undefined") {
          observer = new ResizeObserver(() => frame())
          observer.observe(node)
          const card = document.querySelector("[data-composer-overlay]")?.parentElement ?? null
          if (card !== null) observer.observe(card)
        }
        if (typeof window !== "undefined") window.addEventListener("resize", frame)
        return () => {
          if (observer !== null) observer.disconnect()
          if (typeof window !== "undefined") window.removeEventListener("resize", frame)
        }
      })

      // A chip is a decision, so it may only fire when the decision can be
      // carried out: the machine is quiet and the box is empty. Both conditions
      // are about not destroying input -- a busy machine refuses the submit, and
      // a non-empty draft is somebody's half-written sentence.
      const armed = gates.idle === true && gates.empty === true

      // Read through a closure so the handler is rebuilt when the gates change:
      // a handler captured a frame earlier could only fire a send the machine
      // would have refused anyway, but the row it belongs to would already be
      // gone.
      return jsx("div", {
        ref: hostRef,
        className: "dsse-suggest",
        "data-dsse-suggest": "1",
        "data-shown": shown ? "true" : "false",
        "data-reduced-motion": reducedMotion() ? "true" : "false",
        "aria-label": "后续建议",
        style:
          box === null || box.left === null ? undefined : { marginLeft: `${box.left}px`, width: `${box.width}px` },
        children: shown
          ? offer.map((item, index) =>
              jsxs("button", {
                type: "button",
                className: "dsse-suggest-item",
                "data-index": index,
                title: armed ? item.text : `${item.text}：输入框非空或这一轮还在跑，先清空再点`,
                // Visible and readable on a busy machine on purpose -- the three
                // offers are worth comparing while the next turn streams -- but
                // a click that cannot send must not write the draft either:
                // `sendSuggestion` seeds first and submits on a microtask, so on
                // a busy machine the seed would land and the send would be
                // refused, leaving the reader's half-written sentence replaced
                // by a prompt that was never sent.
                "data-armed": armed ? "true" : "false",
                "aria-disabled": armed ? "false" : "true",
                onClick: (event) => {
                  if (armed) {
                    spawnRipple(event?.currentTarget, event)
                    sendSuggestion(props?.inputActions, item.text)
                  }
                },
                // Children go in `props`, not in the third argument: the third
                // argument of `jsxs` is the key, so a list passed there becomes a
                // key and the button renders empty. Caught by this feature's own
                // suite, which is the only thing that looks inside the label.
                children: [
                  // Points right, in the direction the text runs and towards the
                  // place the prompt would go. See the `.dsse-suggest-enter`
                  // rule for why this is a path rather than the character.
                  jsx("span", {
                    className: "dsse-suggest-enter",
                    "aria-hidden": "true",
                    children: jsx("svg", {
                      viewBox: "0 0 16 16",
                      fill: "none",
                      stroke: "currentColor",
                      strokeWidth: "1.6",
                      strokeLinecap: "round",
                      strokeLinejoin: "round",
                      children: [
                        jsx("path", { d: "M2.5 8h10", key: "shaft" }),
                        jsx("path", { d: "M8.5 4l4 4-4 4", key: "head" }),
                      ],
                    }),
                  }),
                  jsx("span", { className: "dsse-suggest-text", children: item.text }),
                ],
              }),
            )
          : null,
      })
    }

    /**
     * The ghost line inside an empty composer.
     *
     * Drawn from the first offer, in the host's own placeholder position, and it
     * takes Tab (or the right arrow) to seed the draft -- not to send it. The
     * two surfaces therefore mean two different things on purpose: a chip is a
     * decision, Tab is a start.
     *
     * @param {object} props - injected props plus the host's provided kit.
     * @returns {object} the element.
     */
    function SuggestGhost(props) {
      const sessionId = typeof props?.sessionId === "string" ? props.sessionId : ""
      const input = useInputState(props)
      const gates = suggestGates(input)
      const [, force] = React.useState(0)
      const [place, setPlace] = React.useState(null)
      const nodeRef = React.useRef(null)

      // Publish what the composer offers to the root-scope card, on every render.
      // This seat is the one guaranteed to exist for the session on screen: a turn
      // tail exists once per turn and disappears between turns, so a card that
      // learnt its composer from there would go dead exactly when nothing else is
      // drawing. Assignment during render is safe here because it writes to a
      // module-level object, not to React state -- nothing re-renders because of it.
      // `quickBridge` is this same object (`const quickBridge = bridge`), which is
      // the only reason the shortcut card can act at all: it lives in the root
      // scope and the composer's actions exist only here. Two separate objects
      // were the first version of this line's bug -- the card read a bridge that
      // nothing wrote, and every click answered "输入框未就绪".
      bridge.actions = props?.inputActions
      bridge.gates = gates

      React.useEffect(() => {
        ensureStyle()
        const stopSuggest = subscribeSuggest(() => force((value) => value + 1))
        const stopConfig = subscribePanelConfig(() => force((value) => value + 1))
        return () => {
          stopSuggest()
          stopConfig()
        }
      }, [])

      const surface = readPanelConfig()?.suggestSurface === 'chips' || readPanelConfig()?.suggestSurface === 'ghost'
        ? readPanelConfig()?.suggestSurface
        : 'both'

      // The ghost is the single instance for this session (the composer exists
      // once, while a turn tail exists once per turn), so the stream lives here.
      // It loads the store itself as well: depending on another slot having
      // mounted first would make this line appear or not depending on whether
      // that slot happened to be drawn, and `ensureSuggest` reads the shared
      // store before it spends anything.
      React.useEffect(() => {
        if (sessionId === "") return undefined
        watchRunning()
        watchVisibility()
        ensureSuggest(sessionId)
        // No `EventSource` (a test harness, an old renderer): the line still
        // loads on mount and on every session change. What is lost is the
        // refetch when a turn ends while this composer stays mounted.
        if (typeof EventSource !== "function") return undefined
        const opened = new EventSource(resolveUrl(`/api/ui-evolve/events?agent=${encodeURIComponent(sessionId)}`))
        opened.addEventListener("message", () => loadSuggest(sessionId))
        // Closing on a fatal failure is what lets the browser retry on its own
        // schedule instead of the stream looking healthy and silent forever;
        // a dropped connection (readyState CONNECTING) is left alone for exactly
        // the same reason the card column leaves it alone.
        opened.addEventListener("error", () => {
          if (opened.readyState === 2) opened.close()
        })
        return () => opened.close()
      }, [sessionId])

      // The ghost offers the first item still on offer -- the same list the
      // chips draw, minus whatever has been sent, and only while its turn is
      // still the last one said.
      // A ghost that keeps proposing a prompt already spent is worse than no
      // ghost: it is the one line the reader sees while deciding what to type.
      const lead = suggest.items.find((item) => suggest.used.has(item.text) === false)
      const text = lead?.text ?? ""
      const shown =
        sessionId !== "" &&
        suggest.sessionId === sessionId &&
        suggest.loaded === true &&
        suggest.enabled === true &&
        // Nor the ghost: it sits in the box the reader may be about to interrupt,
        // and a prompt suggestion over a running turn reads as "type this now".
        suggest.busy === false &&
        suggest.running === false &&
        readPanelConfig()?.panelSuggestions !== false &&
        surface !== 'chips' &&
        text !== "" &&
        gates.idle &&
        gates.empty &&
        gates.bare

      // What the key handler needs, kept in a ref so the listener is registered
      // once per session rather than once per keystroke's worth of render.
      const live = React.useRef({ shown, text, actions: props?.inputActions })
      live.current = { shown, text, actions: props?.inputActions }

      // Position over the host's placeholder and hide it while we are there.
      //
      // Measured, not written into the stylesheet: the placeholder is laid out
      // by the host's own padding and line height, and a constant copied from
      // one theme lands on the wrong line in the next. `useLayoutEffect` because
      // a frame with both texts drawn is exactly the double image this exists to
      // avoid.
      React.useLayoutEffect(() => {
        const node = nodeRef.current
        const card =
          node === null || typeof node.closest !== "function"
            ? null
            : (node.closest("[data-composer-overlay]")?.parentElement ?? null)
        const placeholder = card === null ? null : card.querySelector("[data-composer-placeholder]")
        if (placeholder === null) {
          // No placeholder to measure against means no line to draw on. The
          // ghost stays away rather than guessing an offset -- an offer in the
          // wrong place is worse than no offer.
          if (place !== null) setPlace(null)
          return undefined
        }
        placeholder.setAttribute("data-dsse-ghosted", shown ? "true" : "false")
        if (shown !== true) return () => placeholder.setAttribute("data-dsse-ghosted", "false")
        const box = placeholder.getBoundingClientRect()
        const frame = card.getBoundingClientRect()
        const left = Math.round(box.left - frame.left)
        const top = Math.round(box.top - frame.top)
        if (place === null || place.left !== left || place.top !== top) setPlace({ left, top })
        return () => placeholder.setAttribute("data-dsse-ghosted", "false")
      })

      React.useEffect(() => {
        const node = nodeRef.current
        const card =
          node === null || typeof node.closest !== "function"
            ? null
            : (node.closest("[data-composer-overlay]")?.parentElement ?? null)
        if (card === null) return undefined
        const onKeyDown = (event) => {
          if (live.current.shown !== true) return
          if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
          const tab = event.key === "Tab" && event.shiftKey !== true
          const arrow = event.key === "ArrowRight" && event.shiftKey !== true
          if (tab === false && arrow === false) return
          // Capture phase, on the composer card: the editor underneath owns Tab
          // (indentation, menu navigation) and would take this keystroke before
          // any listener of ours that was not capturing.
          event.preventDefault()
          event.stopPropagation()
          seedDraft(live.current.actions, live.current.text)
        }
        // Escape is deliberately not handled. The host binds it to stop the
        // running turn; taking it to dismiss an offer would trade a real control
        // for a cosmetic one, on a line that is already out of the way.
        card.addEventListener("keydown", onKeyDown, true)
        return () => card.removeEventListener("keydown", onKeyDown, true)
      }, [sessionId])

      // `data-shown` describes what is on the screen, not what the gates said:
      // an element that reports itself shown while its inline style says
      // `visibility:hidden` is a lie, and the one case that produces it -- a
      // composer card with no placeholder to measure against -- is precisely the
      // case a reader would call a bug. The gates stay on `shown` for masking the
      // host's placeholder, which has to happen before the measurement.
      const drawn = shown === true && place !== null
      return jsx("div", {
        ref: nodeRef,
        className: "dsse-ghost",
        "data-dsse-ghost": "1",
        "data-shown": drawn ? "true" : "false",
        "data-reduced-motion": reducedMotion() ? "true" : "false",
        "aria-hidden": "true",
        style: place === null ? { left: 0, top: 0, visibility: "hidden" } : { left: `${place.left}px`, top: `${place.top}px` },
        children: [
          jsx("span", { className: "dsse-ghost-text", children: text }, "text"),
          jsx("span", { className: "dsse-ghost-key", children: "Tab" }, "key"),
        ],
      })
    }


    /* ======================================================================
     * DSH 0.3.0+ native session-panel slots (docs/47).
     *
     * The panel is no longer a column this bundle positions itself. It is a set
     * of first-class entries in the host's own `SessionPanel`: five custom
     * sections, a header capsule, and a modal layer that renders nothing until
     * something opens it.
     * ==================================================================== */

    /** The slot ids, orders and keys this bundle registers. Pure data, so a test can assert the manifest without a host. */
    const SLOT_MANIFEST = Object.freeze({
      environmentRows: Object.freeze(['project', 'forge.checkout', 'forge.local', 'claude-style-computer', 'claude-style-preset']),
      environmentRowPriority: -10,
      headerQueue: Object.freeze({ id: `${NS}:queue`, order: -5 }),
      sections: Object.freeze([
        // The workbench leads. Our own subagent (200) and job (300) sections
        // take the ids the host's activity sources use, so `projectSections`
        // skips the official list for those ids and exactly one section of
        // each name is drawn. The two lists follow.
        Object.freeze({ id: 'ui-evolve.workbench', order: -10, label: '进化工作台' }),
        Object.freeze({ id: 'subagents', order: 200, label: '子智能体' }),
        Object.freeze({ id: 'background-jobs', order: 300, label: '后台任务' }),
        Object.freeze({ id: 'ui-evolve.files', order: 320, label: '产出文件' }),
        Object.freeze({ id: 'ui-evolve.skills', order: 340, label: '技能与 MCP' }),
      ]),
      // Empty on purpose: both activity rows are sections now, so no hover-card
      // enhancement is registered over the official rows.
      activityDetails: Object.freeze([]),
      turnTail: Object.freeze({ id: SUGGEST_ID, order: 30 }),
      inputOverlay: Object.freeze({ id: GHOST_ID, order: 10 }),
      modals: Object.freeze({ id: `${NS}:modals`, order: 60 }),
    })

    /**
     * The first-run section order: the workbench first, the host's activity
     * sections next, our two lists after them, and the third-party context
     * sections last.
     */
    const RECOMMENDED_SECTION_ORDER = Object.freeze([
      'ui-evolve.workbench',
      'subagents',
      'shared-tasks',
      'background-jobs',
      'ui-evolve.files',
      'ui-evolve.skills',
      'change-requests',
      'cua',
      'dsh-context',
      'claude-style-context',
      'claude-style-stats',
      'claude-style-tokens',
      'claude-style-outputs',
    ])

    /** The host's own key for the order the reader dragged sections into. */
    const SECTION_ORDER_KEY = 'dsh.sessionPanel.sectionOrder'
    /** Our own key, so a seeded default never overwrites a later drag. */
    const SECTION_ORDER_SEED_KEY = 'dsse.panelOrder.seeded.v1'

    /**
     * Write the recommended order once, and never again.
     *
     * A reader who drags sections has an order of their own; overwriting it on
     * every load would undo their work. The seed flag is what makes this a
     * first-run default rather than a policy.
     *
     * @param {Storage} [storage] - the store to read and write; `localStorage` by default.
     * @returns {boolean} whether the recommended order was written.
     */
    function seedDefaultSectionOrder(storage) {
      let store = storage
      if (store === undefined || store === null) {
        try {
          store = typeof localStorage === 'undefined' ? undefined : localStorage
        } catch {
          store = undefined
        }
      }
      if (store === undefined || store === null) return false
      try {
        if (store.getItem(SECTION_ORDER_SEED_KEY) === 'true') return false
        const current = store.getItem(SECTION_ORDER_KEY)
        let keep = false
        if (typeof current === 'string' && current.trim() !== '' && current !== '[]') {
          try {
            const parsed = JSON.parse(current)
            keep = Array.isArray(parsed)
              && parsed.some((id) => typeof id === 'string' && id !== '')
              && parsed.includes('ui-evolve.workbench')
          } catch {
            keep = false
          }
        }
        if (keep === false) store.setItem(SECTION_ORDER_KEY, JSON.stringify(RECOMMENDED_SECTION_ORDER))
        store.setItem(SECTION_ORDER_SEED_KEY, 'true')
        return keep === false
      } catch {
        // A storage that refuses writes (private mode, a stub) is not a reason
        // to take the panel down.
        return false
      }
    }

    /* ----------------------------------------------------------------------
     * One store per session, shared by every slot that reads the payload.
     *
     * The three sections, the header capsule and the modal layer live in
     * different slot subtrees, so a component-local fetch would open one SSE
     * stream and one `/panel` request per mounted section. The store is
     * reference-counted by session id instead: the first mount starts the
     * stream, the clock and the first read, and the last unmount stops them.
     * -------------------------------------------------------------------- */

    const SESSION_STORES = new Map()

    function createSessionStore(sessionId) {
      const store = {
        sessionId,
        refs: 0,
        status: 'loading',
        data: undefined,
        error: '',
        signature: null,
        gitPulse: 0,
        listeners: new Set(),
        request: 0,
        busy: null,
        wanted: false,
        stream: null,
        timer: null,
        onVisibility: null,
        running: false,
      }

      const publish = () => {
        for (const listener of Array.from(store.listeners)) {
          try {
            listener()
          } catch {
            // One stale subscriber must not stop the others updating.
          }
        }
      }

      const load = async (quiet, mustAsk) => {
        if (store.busy !== null) {
          // A clock tick asks the same question the request in flight is asking
          // and can be dropped; a frame or a reader's action cannot, because the
          // answer in flight predates it.
          if (mustAsk === true) store.wanted = true
          return
        }
        const request = ++store.request
        if (quiet !== true && store.status !== 'ready') {
          store.status = 'loading'
          publish()
        }
        try {
          store.busy = request
          const flight = new AbortController()
          const deadline = setTimeout(() => flight.abort(), PANEL_TIMEOUT_MS)
          let data
          try {
            data = await call(`/panel?agent=${encodeURIComponent(sessionId)}`, { signal: flight.signal })
          } finally {
            clearTimeout(deadline)
          }
          if (request !== store.request) return
          if (typeof data?.agent === 'string' && data.agent !== '' && data.agent !== sessionId) return
          const signature = panelSignature(data)
          if (signature !== null && signature === store.signature) {
            if (store.error !== '') {
              store.error = ''
              publish()
            }
            return
          }
          store.signature = signature
          store.data = data
          store.status = 'ready'
          store.error = ''
          publish()
        } catch (failure) {
          if (request !== store.request) return
          // A failed read invalidates the signature, and the last good payload
          // stays on screen: an error banner over a working panel is honest, an
          // emptied panel is not.
          store.signature = null
          store.error = String(failure?.message ?? failure)
          publish()
        } finally {
          if (store.busy === request) store.busy = null
          if (store.wanted) {
            store.wanted = false
            void load(false)
          }
        }
      }

      const stopStream = () => {
        if (store.stream === null) return
        store.stream.close()
        store.stream = null
      }

      const startStream = () => {
        if (typeof document !== 'undefined' && document.hidden === true) return
        if (typeof EventSource !== 'function') return
        stopStream()
        const opened = new EventSource(resolveUrl(`/api/ui-evolve/events?agent=${encodeURIComponent(sessionId)}`))
        store.stream = opened
        opened.addEventListener('message', () => {
          void load(true, true)
          store.gitPulse += 1
          publish()
        })
        opened.addEventListener('error', () => {
          if (opened.readyState !== 2) return
          if (store.stream !== opened) return
          // Given up for good; the minute clock retries it rather than spinning.
          stopStream()
        })
      }

      store.load = load
      store.refresh = (mustAsk) => { void load(true, mustAsk === true) }

      store.start = () => {
        if (store.running === true) return
        store.running = true
        void load(false)
        startStream()
        store.timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden === true) return
          void load(true)
          if (store.stream === null) startStream()
        }, REFRESH_MS)
        store.onVisibility = () => {
          if (typeof document !== 'undefined' && document.hidden === true) {
            stopStream()
            return
          }
          void load(true, true)
          if (store.stream === null) startStream()
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', store.onVisibility)
        }
      }

      store.stop = () => {
        if (store.running === false) return
        store.running = false
        if (store.timer !== null) {
          clearInterval(store.timer)
          store.timer = null
        }
        stopStream()
        if (store.onVisibility !== null && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', store.onVisibility)
        }
        store.onVisibility = null
        store.wanted = false
        store.listeners.clear()
      }

      store.subscribe = (listener) => {
        store.listeners.add(listener)
        return () => store.listeners.delete(listener)
      }

      return store
    }

    function acquireSessionStore(sessionId) {
      let store = SESSION_STORES.get(sessionId)
      if (store === undefined) {
        store = createSessionStore(sessionId)
        SESSION_STORES.set(sessionId, store)
      }
      store.refs += 1
      store.start()
      return store
    }

    function releaseSessionStore(sessionId) {
      const store = SESSION_STORES.get(sessionId)
      if (store === undefined) return
      store.refs -= 1
      if (store.refs > 0) return
      store.stop()
      SESSION_STORES.delete(sessionId)
    }

    /**
     * The shared payload for one session, or `undefined` before the first mount.
     *
     * @param {string} sessionId - the session the slot belongs to.
     * @returns {object | undefined} the live store.
     */
    function useSessionPanel(sessionId) {
      const id = typeof sessionId === 'string' ? sessionId : ''
      const [, force] = React.useState(0)
      React.useEffect(() => {
        if (id === '') return undefined
        const store = acquireSessionStore(id)
        const off = store.subscribe(() => force((value) => value + 1))
        force((value) => value + 1)
        return () => {
          off()
          releaseSessionStore(id)
        }
      }, [id])
      return id === '' ? undefined : SESSION_STORES.get(id)
    }

    /** The panel config, kept in step with whatever wrote it last. */
    function usePanelConfig() {
      const [, force] = React.useState(0)
      React.useEffect(() => subscribePanelConfig(() => force((value) => value + 1)), [])
      return readPanelConfig()
    }

    /* ----------------------------------------------------------------------
     * The modal router. One value, one layer: `shell.overlay` renders nothing
     * at all until something opens a modal.
     * -------------------------------------------------------------------- */

    const modalStore = { value: null, listeners: new Set() }

    function notifyModal() {
      for (const listener of Array.from(modalStore.listeners)) {
        try {
          listener()
        } catch {
          // A stale subscriber must not stop the layer closing.
        }
      }
    }

    function openModal(sessionId, modal) {
      modalStore.value = { sessionId: typeof sessionId === 'string' ? sessionId : '', modal }
      notifyModal()
    }

    function closeModal() {
      if (modalStore.value === null) return
      modalStore.value = null
      notifyModal()
    }

    function useModalState() {
      const [, force] = React.useState(0)
      React.useEffect(() => {
        const listener = () => force((value) => value + 1)
        modalStore.listeners.add(listener)
        return () => modalStore.listeners.delete(listener)
      }, [])
      return modalStore.value
    }

    /** Write a config patch and publish the server's answer. */
    let configWriteTicket = 0
    async function savePanelConfig(patch) {
      const ticket = ++configWriteTicket
      const saved = await call('/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      })
      if (saved?.ok === false) throw new Error(String(saved.reason ?? saved.error ?? 'the setting was refused'))
      const next = saved !== null && typeof saved === 'object' ? saved : { ...(readPanelConfig() ?? {}), ...patch }
      if (ticket === configWriteTicket) publishPanelConfig(next)
      return next
    }

    /** Read `/config` and `/models` again; used when the settings dialog opens. */
    async function refreshConfigAndModels() {
      const [nextConfig, catalogue] = await Promise.all([call('/config'), call('/models')])
      if (nextConfig !== null && typeof nextConfig === 'object') publishPanelConfig(nextConfig)
      return { config: nextConfig, providers: Array.isArray(catalogue?.providers) ? catalogue.providers : [] }
    }

    /* ----------------------------------------------------------------------
     * Background-job progress: a small stateless parser (L1/L2/L3).
     * -------------------------------------------------------------------- */

    const JOB_COMMAND_MAX_CHARS = 200

    /**
     * The command as the hover card shows it: 200 characters, then an ellipsis.
     *
     * @param {string} label - the job's command line.
     * @returns {string} the truncated command.
     */
    function jobCommandPreview(label) {
      const text = typeof label === 'string' ? label : ''
      return text.length <= JOB_COMMAND_MAX_CHARS ? text : `${text.slice(0, JOB_COMMAND_MAX_CHARS)}…`
    }

    /** Strip ANSI escapes (including OSC 9;4 progress) and carriage returns. */
    function stripAnsi(text) {
      return String(text ?? '').replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    }

    const OSC_PROGRESS = /\u001b\]9;4;(\d);(\d+)(?:\u0007|\u001b\\)/
    const NOISE_TOKEN = /(https?:\/\/|\bwww\.)|[A-Za-z]:[\\/]|(^|\s)[~.]?[\\/]|\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b|\bv?\d+\.\d+\.\d+\b|\bHTTP\s*\d{3}\b/i

    /**
     * A job's progress, from what the host and the output actually say.
     *
     * L1 is the host's own progress string or an OSC 9;4 sequence. L2 is a
     * fraction or percentage found in the output, with dates, versions, URLs,
     * paths and HTTP status codes filtered out so a version number is never read
     * as "3 of 4". L3 has no denominator at all, and says so: it returns the
     * cleaned tail line and no fraction rather than inventing one.
     *
     * @param {string} text - the observed output so far.
     * @param {string} [hostProgress] - the host's own progress label.
     * @param {number} [startedAt] - epoch milliseconds the job started at.
     * @param {number} [now] - epoch milliseconds now.
     * @returns {{ level: 1 | 2 | 3, fraction: number | null, label: string, detail: string, tail: string, etaMs: number | null }} the reading.
     */
    function parseJobProgress(text, hostProgress, startedAt, now) {
      const raw = typeof text === 'string' ? text : ''
      const clean = stripAnsi(raw).replace(/\r/g, '\n')
      const lines = clean.split('\n').map((line) => line.trim()).filter((line) => line !== '')
      const tail = lines.length === 0 ? '' : lines[lines.length - 1].slice(0, 160)
      const reading = { level: 3, fraction: null, label: '', detail: '', tail, etaMs: null }

      const eta = (fraction) => {
        const from = Number.isFinite(startedAt) ? startedAt : NaN
        const at = Number.isFinite(now) ? now : Date.now()
        if (!Number.isFinite(from) || !(at > from) || !(fraction > 0) || fraction >= 1) return null
        const elapsed = at - from
        const remaining = Math.round((elapsed * (1 - fraction)) / fraction)
        return Number.isFinite(remaining) && remaining > 0 ? remaining : null
      }

      const fromPercent = (value) => {
        const percent = Number(value)
        if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null
        return percent / 100
      }

      // L1a — the host's own progress label.
      if (typeof hostProgress === 'string' && hostProgress.trim() !== '') {
        const label = hostProgress.trim()
        const percent = /(\d+(?:\.\d+)?)\s*%/.exec(label)
        const fraction = percent === null ? null : fromPercent(percent[1])
        reading.level = 1
        reading.label = label
        reading.fraction = fraction
        reading.detail = fraction === null ? label : `${Math.round(fraction * 100)}%`
        reading.etaMs = fraction === null ? null : eta(fraction)
        return reading
      }

      // L1b — OSC 9;4 progress in the raw stream.
      const osc = OSC_PROGRESS.exec(raw)
      if (osc !== null) {
        const state = Number(osc[1])
        const fraction = fromPercent(osc[2])
        reading.level = 1
        reading.label = state === 2 ? '出错' : state === 4 ? '暂停' : '进行中'
        reading.fraction = fraction
        reading.detail = fraction === null ? reading.label : `${Math.round(fraction * 100)}%`
        reading.etaMs = fraction === null ? null : eta(fraction)
        return reading
      }

      // L2 — a fraction or percentage in the output, newest line first.
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index]
        if (NOISE_TOKEN.test(line) === true) continue
        const bracketed = /[([{]\s*(\d+)\s*\/\s*(\d+)\s*[)\]}]/.exec(line)
        if (bracketed !== null) {
          const current = Number(bracketed[1])
          const total = Number(bracketed[2])
          if (total > 0 && current >= 0 && current <= total) {
            const fraction = current / total
            reading.level = 2
            reading.fraction = fraction
            reading.label = `${current}/${total}`
            reading.detail = `${Math.round(fraction * 100)}%`
            reading.etaMs = eta(fraction)
            return reading
          }
        }
        const labelled = /([A-Za-z\u4e00-\u9fa5][\w\u4e00-\u9fa5 .-]{0,24}?)\s+(\d+)\s*\/\s*(\d+)/.exec(line)
        if (labelled !== null) {
          const current = Number(labelled[2])
          const total = Number(labelled[3])
          if (total > 0 && current >= 0 && current <= total) {
            const fraction = current / total
            reading.level = 2
            reading.fraction = fraction
            reading.label = labelled[1].trim()
            reading.detail = `${current}/${total}`
            reading.etaMs = eta(fraction)
            return reading
          }
        }
        const percent = /(?:^|\s)(\d{1,3}(?:\.\d+)?)\s*%/.exec(line)
        if (percent !== null) {
          const fraction = fromPercent(percent[1])
          if (fraction !== null) {
            reading.level = 2
            reading.fraction = fraction
            reading.label = line.slice(0, 60)
            reading.detail = `${Math.round(fraction * 100)}%`
            reading.etaMs = eta(fraction)
            return reading
          }
        }
      }

      // L3 — no denominator. Say what the last line says, and nothing more.
      return reading
    }

    /* ----------------------------------------------------------------------
     * Slot components.
     * -------------------------------------------------------------------- */

    /** Shadows one official environment row: the host hides the empty section itself. */
    function EmptyRow() {
      return null
    }

    /** The header capsule: how many candidates are waiting, and one press to review them. */
    function QueueCapsule(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const store = useSessionPanel(sessionId)
      React.useEffect(() => { ensureStyle() }, [])
      const pending = Number.isFinite(store?.data?.pendingCandidates) ? store.data.pendingCandidates : 0
      return jsxs('button', {
        className: 'dsse-cap',
        type: 'button',
        'data-pending': pending > 0 ? 'true' : 'false',
        'aria-haspopup': 'dialog',
        'aria-label': '建议 技能候选',
        title: '技能候选',
        onClick: () => openModal(sessionId, 'queue'),
        children: [
          jsx('span', { children: '建议' }, 'label'),
          jsx('span', { className: 'dsse-count', children: String(pending) }, 'count'),
        ],
      })
    }

    /**
     * The workbench title's trailing slot: the live speed reading and nothing else.
     *
     * The host hides `.section.actions` while the title row is hovered and a drag
     * handle takes its place, so no control may live here. The capsule is a
     * read-only badge; every action moved into the body's own bar.
     */
    function WorkbenchActions(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const config = usePanelConfig()
      React.useEffect(() => { ensureStyle() }, [])
      if (config?.showSpeedBadge === false) return null
      return jsx('span', { className: 'dsse-sec-actions', children: jsx(SpeedBadge, { sessionId }, 'speed') })
    }

    /** The workbench body: error banner, then `总结 | 快捷 | Git`. */
    function WorkbenchSection(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const store = useSessionPanel(sessionId)
      const config = usePanelConfig()
      const [pendingTopCard, setPendingTopCard] = React.useState(undefined)
      const [hoverTurn, setHoverTurn] = React.useState('')
      const [pinnedTurn, setPinnedTurn] = React.useState('')
      const [clippedTurn, setClippedTurn] = React.useState('')
      const [quickModel, setQuickModel] = React.useState(EMPTY_QUICK_MODEL)
      const [quickExpanded, setQuickExpanded] = React.useState(() => readStoredFlag('dsse.quick.expanded') === 'true')
      const [quickEditing, setQuickEditing] = React.useState(false)
      const [quickRows, setQuickRows] = React.useState(1)
      const [gitExpanded, setGitExpanded] = React.useState(false)
      const [gitHasDetails, setGitHasDetails] = React.useState(false)
      const [gitRefresh, setGitRefresh] = React.useState(0)
      const quickRequest = React.useRef(0)

      React.useEffect(() => { ensureStyle() }, [])
      React.useEffect(() => {
        writeStoredFlag('dsse.quick.expanded', quickExpanded === true ? 'true' : 'false')
      }, [quickExpanded])

      const data = store?.status === 'ready' ? store.data : undefined
      const error = store?.error ?? ''
      const topCard = pendingTopCard?.value ?? topCardOf(data?.topCard)

      React.useEffect(() => {
        if (pendingTopCard !== undefined && pendingTopCard.settled === true && data?.topCard === pendingTopCard.value) {
          setPendingTopCard(undefined)
        }
      }, [pendingTopCard, data?.topCard])

      const quickLoad = React.useCallback(async () => {
        if (sessionId === '') return
        const request = ++quickRequest.current
        try {
          const answer = await call(`/quick-actions?agent=${encodeURIComponent(sessionId)}&filter=all`)
          if (request !== quickRequest.current) return
          if (answer?.available === false) {
            setQuickModel({ ...EMPTY_QUICK_MODEL })
            return
          }
          setQuickModel({
            available: true,
            items: Array.isArray(answer?.items) ? answer.items : [],
            agentItems: Array.isArray(answer?.agent?.items) ? answer.agent.items : [],
            agentCap: Number.isFinite(answer?.agent?.cap) ? answer.agent.cap : 5,
            projectKey: typeof answer?.projectKey === 'string' ? answer.projectKey : '',
            mutating: false,
          })
        } catch {
          if (request === quickRequest.current) setQuickModel((prior) => ({ ...prior, available: false }))
        }
      }, [sessionId])

      const quickWrite = React.useCallback(async (input) => {
        if (sessionId === '') return { ok: false, reason: '没有会话' }
        try {
          const answer = await call(`/quick-actions?agent=${encodeURIComponent(sessionId)}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(input),
          })
          await quickLoad()
          return answer ?? { ok: true }
        } catch (failure) {
          return { ok: false, reason: String(failure?.message ?? failure) }
        }
      }, [sessionId, quickLoad])

      const propose = React.useCallback(async (skill) => {
        if (sessionId === '') return { ok: false, reason: '没有会话' }
        try {
          const answer = await call('/propose', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(typeof skill === 'string' && skill !== '' ? { agent: sessionId, skill } : { agent: sessionId }),
          })
          return answer ?? { ok: true }
        } catch (failure) {
          return { ok: false, reason: String(failure?.message ?? failure) }
        }
      }, [sessionId])

      // The shortcuts are read only while their segment is on screen.
      React.useEffect(() => {
        if (topCard !== 'quick' || sessionId === '') {
          setQuickEditing(false)
          return undefined
        }
        void quickLoad()
        return undefined
      }, [topCard, sessionId, quickLoad])

      React.useEffect(() => {
        setGitExpanded(false)
        setGitHasDetails(false)
      }, [sessionId])

      const switchTopCard = async (value) => {
        if (topCard === value) return
        const req = Date.now()
        setPendingTopCard({ value, req, settled: false })
        try {
          await savePanelConfig({ topCard: value })
          setPendingTopCard((current) => (current !== undefined && current.req === req ? { ...current, settled: true } : current))
          store?.refresh?.(true)
        } catch {
          setPendingTopCard(undefined)
        }
      }

      const turnId = data === undefined ? '' : String(data?.turn ?? '')
      const turnExpandable = turnId !== '' && clippedTurn === turnId
      const turnPinned = turnId !== '' && pinnedTurn === turnId
      const expanded = turnExpandable === true && turnPinned === true
      const turnHinted = turnExpandable === true && (turnPinned === true || hoverTurn === turnId)

      const summary = data?.summary
      const hasSummaryText = summary?.text !== undefined && String(summary.text).length > 0
      const summaryReason = hasSummaryText
        ? { text: '', detail: '' }
        : summaryReasonText(summary?.reason ?? (store?.status === 'no-session' ? 'open a conversation first' : 'no completed turn yet'))
      const summaryText = store?.status === 'loading' && data === undefined
        ? '正在读取本轮数据…'
        : hasSummaryText
          ? String(summary.text)
          : summaryReason.text
      const summaryAgo = hasSummaryText ? formatAgo(summary?.at) : ''

      const quickAgentItems = Array.isArray(quickModel.agentItems) ? quickModel.agentItems : []
      const quickFoldable = quickRows > 1 || quickAgentItems.length > 0
      const quickFolded = quickRows > 1 && quickExpanded === false

      const modeTools = topCard === 'quick'
        ? [
            jsx('button', {
              type: 'button',
              className: 'dsse-icon-btn dsse-qa-edit',
              'data-edittoggle': '1',
              'aria-pressed': quickEditing === true ? 'true' : 'false',
              title: quickEditing === true ? '完成编辑' : '编辑快捷方式',
              'aria-label': quickEditing === true ? '完成编辑' : '编辑快捷方式',
              onClick: () => setQuickEditing((prior) => prior !== true),
              children: jsx('svg', {
                className: 'dsse-icon',
                viewBox: '0 0 24 24',
                'aria-hidden': 'true',
                children: [
                  jsx('path', { d: 'M4 20h4l10-10-4-4L4 16z' }),
                  jsx('path', { d: 'M13.5 6.5l4 4' }),
                ],
              }),
            }, 'edit'),
            jsx('button', {
              type: 'button',
              className: 'dsse-icon-btn dsse-qa-expand',
              'aria-expanded': quickExpanded === true ? 'true' : 'false',
              'data-foldable': quickFoldable === true ? 'true' : 'false',
              'data-sweep': quickFolded === true ? 'true' : 'false',
              title: quickExpanded === true ? '收起快捷方式' : '展开全部快捷方式',
              'aria-label': quickExpanded === true ? '收起快捷操作' : '展开快捷操作',
              onClick: () => setQuickExpanded((prior) => prior !== true),
              children: jsx(Icon, { name: 'chevron', up: quickExpanded === true }),
            }, 'expand'),
          ]
        : topCard === 'git'
        ? [
            jsx('button', {
              type: 'button',
              className: 'dsse-icon-btn dsse-qa-expand dsse-git-expand',
              'aria-expanded': gitExpanded === true ? 'true' : 'false',
              'data-foldable': gitHasDetails === true ? 'true' : 'false',
              'data-sweep': gitHasDetails === true && gitExpanded !== true ? 'true' : 'false',
              title: gitExpanded === true ? '收起变更清单' : '展开变更与提交',
              'aria-label': gitExpanded === true ? '收起变更清单' : '展开变更与提交',
              onClick: () => setGitExpanded((prior) => prior !== true),
              children: jsx(Icon, { name: 'chevron', up: gitExpanded === true }),
            }, 'expand'),
          ]
        : [
            jsx('button', {
              type: 'button',
              className: 'dsse-icon-btn dsse-qa-expand dsse-recap-expand',
              'aria-expanded': expanded === true ? 'true' : 'false',
              'data-foldable': turnExpandable === true ? 'true' : 'false',
              'data-sweep': turnExpandable === true && expanded !== true ? 'true' : 'false',
              title: expanded === true ? '点击收起全文' : '点击展开全文',
              'aria-label': expanded === true ? '点击收起全文' : '点击展开全文',
              onClick: () => setPinnedTurn(turnPinned === true ? '' : turnId),
              children: jsx(Icon, { name: 'chevron', up: expanded === true }),
            }, 'expand'),
          ]

      const view = topCard === 'quick'
        ? jsx('div', {
            className: 'dsse-morph',
            children: jsx(QuickCard, {
              key: `quick:${sessionId}`,
              model: quickModel,
              sessionId,
              projectKey: quickModel.projectKey,
              expanded: quickExpanded,
              editing: quickEditing,
              onExpandedChange: setQuickExpanded,
              onRows: setQuickRows,
              onWrite: quickWrite,
              onPropose: propose,
              onEdit: (item) => openModal(sessionId, { kind: 'quick-edit', item: item === undefined ? {} : item }),
            }),
          }, 'quick')
        : topCard === 'git'
        ? jsx('div', {
            className: 'dsse-morph',
            children: jsx(GitTopCard, {
              sessionId,
              host: props,
              expanded: gitExpanded,
              refresh: gitRefresh,
              pulse: store?.gitPulse ?? 0,
              onDetails: setGitHasDetails,
              onChanged: () => setGitRefresh((value) => value + 1),
            }),
          }, 'git')
        : jsx('div', {
            className: 'dsse-morph',
            children: jsx(Recap, {
              ago: summaryAgo,
              detail: summaryReason.detail,
              expanded,
              clickable: turnExpandable,
              hint: turnHinted === true ? (expanded === true ? '点击收起全文' : '点击展开全文') : undefined,
              stamp: summaryAgo === '' ? undefined : `摘要生成于 ${new Date(summary.at).toLocaleString()}`,
              text: summaryText,
              onMouseEnter: () => setHoverTurn(turnId),
              onMouseLeave: () => setHoverTurn(''),
              onClick: () => setPinnedTurn(turnPinned === true ? '' : turnId),
              onClipped: (hidden) => { setClippedTurn(hidden === true ? turnId : '') },
            }),
          }, 'recap')

      // The bar is the body's own first row. It never sits in the host's title
      // row, so the drag handle and the fold toggle can never cover it.
      return jsxs('div', {
        className: 'dsse-sec',
        children: [
          error === '' ? null : jsxs('div', {
            className: 'dsse-err-row',
            children: [
              jsx('p', { className: 'dsse-err', role: 'alert', children: error }, 'err'),
              jsx('button', {
                className: 'dsse-error-retry',
                type: 'button',
                onClick: () => { store?.load?.(false, true) },
                children: '重试',
              }, 'retry'),
            ],
          }, 'err-row'),
          jsxs('div', {
            className: 'dsse-wb-surface',
            children: [
              jsxs('div', {
                className: 'dsse-wb-bar',
                children: [
                  jsxs('div', {
                    className: 'dsse-top-seg',
                    'data-index': topCard === 'git' ? '2' : (topCard === 'quick' ? '1' : '0'),
                    role: 'group',
                    'aria-label': '工作台视图',
                    children: [
                      jsx('span', { className: 'dsse-seg-thumb', 'aria-hidden': 'true' }),
                      jsx('button', {
                        type: 'button',
                        'data-top': 'recap',
                        'aria-pressed': topCard === 'recap' ? 'true' : 'false',
                        onClick: () => { void switchTopCard('recap') },
                        children: '总结',
                      }, 'recap'),
                      jsx('button', {
                        type: 'button',
                        'data-top': 'quick',
                        'aria-pressed': topCard === 'quick' ? 'true' : 'false',
                        onClick: () => { void switchTopCard('quick') },
                        children: '快捷',
                      }, 'quick'),
                      jsx('button', {
                        type: 'button',
                        'data-top': 'git',
                        'aria-pressed': topCard === 'git' ? 'true' : 'false',
                        onClick: () => { void switchTopCard('git') },
                        children: 'Git',
                      }, 'git'),
                    ],
                  }),
                  jsxs('div', {
                    className: 'dsse-wb-tools',
                    children: [
                      ...modeTools,
                      jsx('button', {
                        className: 'dsse-icon-btn dsse-settings-open',
                        type: 'button',
                        'aria-label': '面板设置',
                        title: '面板设置',
                        onClick: () => openModal(sessionId, 'settings'),
                        children: jsx(Icon, { name: 'settings' }),
                      }, 'settings'),
                    ],
                  }),
                ],
              }),
              view,
            ],
          }),
        ],
      })
    }

    /** The files title's trailing slot: the host's own 16px count pill, read-only. */
    function FilesActions(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const store = useSessionPanel(sessionId)
      React.useEffect(() => { ensureStyle() }, [])
      const files = Array.isArray(store?.data?.files) ? store.data.files : []
      const delivered = files.filter((file) => file?.deliverable === true).length
      if (delivered === 0) return null
      return jsx('span', { className: 'dsse-sec-actions', children: jsx('span', { className: 'dsse-sec-badge', children: String(delivered) }) })
    }

    /** The files body: this turn's deliveries, then earlier ones, then what is gone. */
    function FilesSection(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const store = useSessionPanel(sessionId)
      const [filesOpen, setFilesOpen] = React.useState(null)
      const [copied, setCopied] = React.useState(undefined)
      const [menuFor, setMenuFor] = React.useState(undefined)
      const menuRef = React.useRef(null)
      const copyRef = React.useRef(null)
      const copyTimer = React.useRef(null)

      React.useEffect(() => { ensureStyle() }, [])
      React.useEffect(() => {
        if (menuFor === undefined) return
        const node = menuRef.current
        if (node === null || typeof node.scrollIntoView !== 'function') return
        node.scrollIntoView({ block: 'nearest' })
      }, [menuFor])
      React.useEffect(() => {
        if (menuFor === undefined) return undefined
        const onDown = (event) => {
          const target = event?.target
          const node = menuRef.current
          const inside = node !== null && typeof node.contains === 'function' && node.contains(target) === true
          const onButton = target !== null && target !== undefined && (
            typeof target.closest === 'function'
              ? target.closest('[data-dsse-copy="true"]') !== null
              : target?.dataset?.dsseCopy === 'true'
          )
          if (inside === false && onButton === false) setMenuFor(undefined)
        }
        const onKey = (event) => {
          if (event?.key === 'Escape') setMenuFor(undefined)
        }
        window.addEventListener('mousedown', onDown)
        window.addEventListener('keydown', onKey)
        return () => {
          window.removeEventListener('mousedown', onDown)
          window.removeEventListener('keydown', onKey)
        }
      }, [menuFor])
      React.useEffect(() => () => {
        if (copyTimer.current !== null) clearTimeout(copyTimer.current)
      }, [])

      const clipboard = (() => {
        try {
          const nav = typeof window === 'undefined' ? undefined : window.navigator
          if (nav === undefined || nav === null) return undefined
          return typeof nav.clipboard?.writeText === 'function' ? nav.clipboard : undefined
        } catch {
          return undefined
        }
      })()

      const copyPath = (key, text, anchorEl) => {
        if (clipboard === undefined) return
        const settle = (ok) => {
          setCopied({ key, ok })
          if (ok === true) spawnSparks(anchorEl ?? copyRef.current)
          if (copyTimer.current !== null) clearTimeout(copyTimer.current)
          copyTimer.current = setTimeout(() => {
            copyTimer.current = null
            setCopied(undefined)
          }, 1500)
        }
        let answer
        try {
          answer = clipboard.writeText(text)
        } catch {
          settle(false)
          return
        }
        if (answer !== undefined && answer !== null && typeof answer.then === 'function') {
          answer.then(() => settle(true), () => settle(false))
          return
        }
        settle(true)
      }

      const data = store?.status === 'ready' ? store.data : undefined
      const files = Array.isArray(data?.files) ? data.files : []
      const cwd = typeof data?.cwd === 'string' ? data.cwd : ''
      const delivered = files.filter((file) => file?.deliverable === true)
      // Nothing delivered: the host hides a section whose body rendered nothing.
      if (delivered.length === 0) return null

      const gone = delivered.filter((file) => file.status === 'missing')
      const live = delivered.filter((file) => file.status !== 'missing')
      const fresh = live.filter((file) => file.turn === true)
      const earlier = live.filter((file) => file.turn !== true)
      const nothingStillStands = live.length === 0 && delivered.length > 0
      const filesExpanded = filesOpen === null ? nothingStillStands : filesOpen === true
      const groups = filesExpanded === true
        ? [
            { key: 'fresh', label: '', files: fresh },
            { key: 'earlier', label: earlier.length > 0 && fresh.length > 0 ? '更早' : '', files: earlier },
            { key: 'gone', label: gone.length > 0 ? '已不存在' : '', files: gone },
          ]
        : [{ key: 'folded', label: '', files: fresh.concat(earlier).slice(0, FOLDED_FILES) }]
      const foldedRows = fresh.concat(earlier).slice(0, FOLDED_FILES).length
      const hiddenFiles = delivered.length - (filesExpanded === true ? delivered.length : foldedRows)

      const openFile = (address) => {
        if (typeof openResource !== 'function') return
        try {
          openResource(address)
        } catch {}
      }
      const canPreview = typeof openResource === 'function'

      return jsxs('div', {
        className: 'dsse-sec',
        children: [
          jsx('div', {
            className: 'dsse-list dsse-files',
            'data-open': filesExpanded === true ? 'true' : 'false',
            'data-has-more': hiddenFiles > 0 && filesExpanded === false ? 'true' : 'false',
            children: groups.map((group) => group.files.length === 0 ? null : jsxs('div', {
              className: 'dsse-group',
              'data-group': group.key,
              children: [
                group.label === '' ? null : jsx('p', { className: 'dsse-group-label', children: group.label }),
                group.files.map((file) => {
                  const parts = fileParts(file.path, cwd)
                  const status = typeof file.status === 'string' ? file.status : 'available'
                  const isGone =
                    status === 'missing' || status === 'invalid' || status === 'unresolved' || status === 'folder'
                  const openable = isGone === false && canPreview === true && typeof file.address === 'string' && file.address.length > 0
                  const note2 =
                    status === 'missing'
                      ? '文件已被删除或移动'
                      : status === 'invalid'
                        ? '文件存在但无法读取'
                        : status === 'unresolved'
                          ? '这条记录只存了相对路径，无法定位到具体文件'
                          : status === 'folder'
                            ? '这是一个目录，不是一个文件'
                            : ''
                  const absolute = String(file.path)
                  const said = typeof file.description === 'string' ? file.description.trim() : ''
                  const hint = [absolute, said, note2].filter((part) => part !== '').join('\n')
                  const relative = relativePath(absolute, cwd)
                  const key = `file:${file.path}`
                  const body = [
                    jsx(FileIcon, { name: parts.name }),
                    jsx('span', {
                      className: 'dsse-row-main',
                      children: [
                        jsx('span', { className: 'dsse-name', children: parts.name }),
                        parts.where === '' ? null : jsx('span', { className: 'dsse-where', children: parts.where }),
                      ],
                    }),
                    jsx('span', {
                      className: isGone === true ? 'dsse-size dsse-size-gone' : 'dsse-size',
                      children:
                        status === 'missing'
                          ? '已删除'
                          : status === 'invalid'
                            ? '无法读取'
                            : status === 'unresolved'
                              ? '无法定位'
                              : status === 'folder'
                                ? '目录'
                                : formatBytes(file.bytes),
                    }),
                  ]
                  const open = menuFor === key
                  const copiedHere = copied !== undefined && copied.key === key
                  const copyTitle = copiedHere === false
                    ? '复制路径'
                    : copied.ok === true ? '已复制' : '复制失败，剪贴板不可写'
                  const copyButton = clipboard === undefined ? null : jsx('button', {
                    ref: open === true ? copyRef : undefined,
                    className: 'dsse-row-copy',
                    type: 'button',
                    'data-dsse-copy': 'true',
                    'aria-expanded': open === true ? 'true' : 'false',
                    'data-ok': copiedHere === false ? undefined : (copied.ok === true ? 'true' : 'false'),
                    'aria-label': copiedHere === false
                      ? '复制路径'
                      : copied.ok === true ? '已复制路径' : '复制路径失败',
                    title: copyTitle,
                    onClick: () => setMenuFor(open === true ? undefined : key),
                    children: jsx(Icon, { name: 'copy' }),
                  }, `${key}:copy`)
                  const menuItem = (which, label, target) => {
                    if (target === undefined) return null
                    return jsx('button', {
                      className: 'dsse-row-menuitem',
                      type: 'button',
                      onClick: () => {
                        copyPath(key, target, copyRef.current)
                        setMenuFor(undefined)
                        if (copyRef.current !== null) copyRef.current.focus()
                      },
                      children: jsx('span', { className: 'dsse-row-menuitem-label', children: label }),
                    }, `${key}:${which}`)
                  }
                  const menuItems = [
                    menuItem('abs', '绝对路径', absolute),
                    menuItem('rel', '相对路径', relative),
                  ].filter(Boolean)
                  const menu = open === false ? null : jsx('div', {
                    ref: menuRef,
                    className: 'dsse-row-menu',
                    role: 'group',
                    'aria-label': `复制 ${parts.name} 的路径`,
                    children: menuItems,
                  }, `${key}:menu`)
                  return [jsxs('div', {
                    className: 'dsse-row',
                    'data-status': status,
                    'data-actions': copyButton === null ? 'false' : 'true',
                    'data-menu': open === true ? 'true' : 'false',
                    'data-copied': copiedHere === true ? 'true' : 'false',
                    title: hint,
                    children: [
                      openable === true
                        ? jsx('button', {
                            className: 'dsse-row-open',
                            type: 'button',
                            title: `${hint}\n点击在侧栏预览`,
                            onClick: (event) => {
                              spawnRipple(event?.currentTarget?.parentElement, event)
                              openFile(file.address)
                            },
                            children: body,
                          })
                        : jsx('div', { className: 'dsse-row-body', children: body }),
                      jsx('div', { className: 'dsse-row-actions', children: copyButton }),
                    ],
                  }, key), menu]
                }),
              ],
            }, group.key)),
          }),
          // The fold control sits under the list it folds, in the body's own
          // space, so it can never be covered by the host's title-row handle.
          hiddenFiles > 0 || filesExpanded
            ? jsxs('button', {
                type: 'button',
                className: 'dsse-fold-bar',
                title: filesExpanded ? '收起文件' : `显示其余 ${hiddenFiles} 个`,
                'aria-label': filesExpanded ? '收起文件' : `显示其余 ${hiddenFiles} 个`,
                'aria-expanded': filesExpanded === true,
                onClick: () => setFilesOpen(filesExpanded === false),
                children: [
                  jsx('span', { className: 'dsse-fold-bar-icon', 'aria-hidden': 'true', children: jsx(Icon, { name: 'chevron', up: filesExpanded === true }) }),
                  jsx('span', { children: filesExpanded ? '收起' : `显示其余 ${hiddenFiles} 个` }),
                ],
              }, 'fold')
            : null,
        ],
      })
    }

    /** The skills title's trailing slot: the count pill only; the archive box lives in the body. */
    function SkillsActions(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const store = useSessionPanel(sessionId)
      React.useEffect(() => { ensureStyle() }, [])
      const data = store?.status === 'ready' ? store.data : undefined
      const skills = Array.isArray(data?.skills?.skills) ? data.skills.skills : []
      const mcp = Array.isArray(data?.mcp) ? data.mcp : []
      return jsx('span', {
        className: 'dsse-sec-actions',
        children: jsx('span', { className: 'dsse-sec-badge', children: String(skills.length + mcp.length) }, 'count'),
      })
    }

    /** The skills body: the pill flow, or one 28px row that reaches the archive box. */
    function SkillsSection(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const store = useSessionPanel(sessionId)
      const [skillsOpen, setSkillsOpen] = React.useState(false)
      React.useEffect(() => { ensureStyle() }, [])

      const data = store?.status === 'ready' ? store.data : undefined
      const skills = Array.isArray(data?.skills?.skills) ? data.skills.skills : []
      const mcp = Array.isArray(data?.mcp) ? data.mcp : []
      const items = [
        ...skills.map((skill) => ({ kind: 'skill', name: skill.name, owned: skill.owned === true, lastUsed: skill.lastUsed ?? 0 })),
        ...mcp.map((server) => ({ kind: 'mcp', name: server.server, tools: server.tools, lastUsed: server.lastUsed ?? 0 })),
      ].sort((a, b) => b.lastUsed - a.lastUsed)

      // The host hides a section whose body rendered nothing, so an empty skills
      // list still draws one row: the archive box has to stay reachable.
      if (items.length === 0) {
        return jsx('div', {
          className: 'dsse-sec',
          children: jsx('button', {
            className: 'dsse-row dsse-skills-empty',
            type: 'button',
            'data-action': 'open-archive',
            title: '暂无活跃技能 · 打开归档箱',
            onClick: () => openModal(sessionId, 'archive'),
            children: [
              jsx('span', { className: 'dsse-row-icon', 'data-kind': 'skill', children: jsx(Icon, { name: 'skill' }) }, 'icon'),
              jsx('span', { className: 'dsse-name', children: '暂无活跃技能 · 打开归档箱' }, 'name'),
            ],
          }),
        })
      }

      const skillsFoldable = items.length > SKILLS_FOLD_COUNT
      const skillsExpanded = skillsOpen === true || skillsFoldable === false

      return jsxs('div', {
        className: 'dsse-sec',
        children: [
          jsx('div', {
            className: 'dsse-pill-wrap',
            'data-open': skillsExpanded === true ? 'true' : 'false',
            'data-has-more': skillsFoldable === true && skillsOpen === false ? 'true' : 'false',
            children: jsx('div', {
              className: 'dsse-list dsse-pill-flow',
              children: items.map((item) => {
                const isSkill = item.kind === 'skill'
                const pill = [
                  jsx('span', { className: 'dsse-row-icon', 'data-kind': item.kind, children: jsx(Icon, { name: item.kind }) }, 'icon'),
                  jsx('span', { className: 'dsse-name', children: item.name }, 'name'),
                  isSkill
                    ? (item.owned === true ? jsx('span', { className: 'dsse-badge dsse-badge-own', children: '本插件' }, 'own') : null)
                    : jsx('span', { className: 'dsse-badge', children: `${item.tools} 工具` }, 'tools'),
                ]
                return isSkill
                  ? jsxs('button', {
                      className: 'dsse-pill',
                      type: 'button',
                      'data-clickable': 'true',
                      'data-own': item.owned === true ? 'true' : 'false',
                      'aria-expanded': 'false',
                      title: String(item.name),
                      onClick: (event) => {
                        const anchor = event?.currentTarget
                        const rect = typeof anchor?.getBoundingClientRect === 'function' ? anchor.getBoundingClientRect() : undefined
                        openModal(sessionId, { kind: 'skill', skill: item.name, anchorRect: rect })
                      },
                      children: pill,
                    }, `skill:${item.name}`)
                  : jsxs('div', {
                      className: 'dsse-pill',
                      'data-own': 'false',
                      title: `${item.name} · ${item.tools} 工具`,
                      children: pill,
                    }, `mcp:${item.name}`)
              }),
            }),
          }),
          // The fold and the archive box live in the body's own footer, where
          // the host's title-row drag handle can never hide them.
          jsxs('div', {
            className: 'dsse-sec-foot',
            children: [
              skillsFoldable === false
                ? jsx('span', { className: 'dsse-sec-foot-spacer' }, 'spacer')
                : jsxs('button', {
                    type: 'button',
                    className: 'dsse-fold-bar',
                    'aria-expanded': skillsOpen === true,
                    title: skillsOpen === true ? '收起技能与服务' : `展开全部 ${items.length} 项`,
                    onClick: () => setSkillsOpen((open) => !open),
                    children: [
                      jsx('span', { className: 'dsse-fold-bar-icon', 'aria-hidden': 'true', children: jsx(Icon, { name: 'chevron', up: skillsOpen === true }) }),
                      jsx('span', { children: skillsOpen === true ? '收起' : `展开全部 (${items.length})` }),
                    ],
                  }, 'fold'),
              jsx('button', {
                className: 'dsse-archive-open',
                type: 'button',
                'data-action': 'open-archive',
                title: '已归档技能与清理治理',
                'aria-label': '已归档技能与清理治理',
                onClick: () => openModal(sessionId, 'archive'),
                children: [
                  jsxs('svg', {
                    className: 'dsse-icon',
                    viewBox: '0 0 24 24',
                    'aria-hidden': 'true',
                    children: [
                      jsx('path', { d: 'M3 7h18v4H3z', key: 'lid' }),
                      jsx('path', { d: 'M5 11v9h14v-9', key: 'body' }),
                      jsx('path', { d: 'M10 15h4', key: 'grip' }),
                    ],
                  }, 'icon'),
                  jsx('span', { className: 'dsse-archive-label', children: '归档箱' }, 'label'),
                ],
              }, 'open-archive'),
            ],
          }),
        ],
      })
    }

    /* ----------------------------------------------------------------------
     * The two activity sections: subagents and background jobs.
     *
     * Both are first-class entries in `conversation.session.panel.section`, so
     * the host's own activity list for the same id is shadowed by
     * `projectSections`' `seen` set and never drawn twice. The data is the
     * host's own pushed state (`sessions.list`, `uiSession.sessionStatus`,
     * `jobs.state`): nothing here polls a list route, and the only request
     * this half makes is the subagent preview, asked while a popover is open.
     * -------------------------------------------------------------------- */

    /** How many rows show before the list folds. */
    const ACT_FOLD_COUNT = 4
    /** Hover opens the preview after this long, and leaving closes it after the second. */
    const HOVER_OPEN_MS = 150
    const HOVER_CLOSE_MS = 180
    /** How long a stop stays armed before it disarms itself. */
    const KILL_ARM_MS = 4000
    /** A job that has printed nothing for this long is drawn as stalled. */
    const STALL_MS = 60000
    /** How many cleaned output lines the job preview keeps. */
    const JOB_LOG_LINES = 60

    /* ---- host sources, published by `apply` ------------------------------ */

    /** `ctx.sessions.list`, when the host has one. */
    let sessionsList = undefined
    /** `ctx.jobs`, when the host has one. */
    let jobsService = undefined
    /** `ctx.uiSession`, for the kill permission. */
    let uiSessionService = undefined
    /** `ctx.uiWorkspace.openSession`, when the host has one. */
    let openSession = undefined

    const hostSources = { listeners: new Set() }

    function notifyHost() {
      for (const listener of Array.from(hostSources.listeners)) {
        try {
          listener()
        } catch {
          // One stale subscriber must not stop the others updating.
        }
      }
    }

    function subscribeHost(listener) {
      hostSources.listeners.add(listener)
      return () => hostSources.listeners.delete(listener)
    }

    /** Re-render when any host source the two sections read has moved. */
    function useHostTick() {
      const [, force] = React.useState(0)
      React.useEffect(() => subscribeHost(() => force((value) => value + 1)), [])
    }

    /* ---- the hover / pin target, shared by a row and its popover ---------- */

    const activityStore = { value: null, listeners: new Set() }
    const activityHover = { open: null, close: null }

    function notifyActivity() {
      for (const listener of Array.from(activityStore.listeners)) {
        try {
          listener()
        } catch {
          // A stale subscriber must not stop the popover closing.
        }
      }
    }

    function useActivityState() {
      const [, force] = React.useState(0)
      React.useEffect(() => {
        const listener = () => force((value) => value + 1)
        activityStore.listeners.add(listener)
        return () => activityStore.listeners.delete(listener)
      }, [])
      return activityStore.value
    }

    /**
     * Publish the target, unless nothing a reader could see has changed.
     *
     * A row publishes from an event handler, and the popover it opens reads the
     * same value back; without this guard a republish would notify, which
     * re-renders, which publishes again.
     *
     * @param {object | null} next - the target, or null to close.
     */
    function openActivity(next) {
      const current = activityStore.value
      if (next === null) {
        if (current === null) return
        activityStore.value = null
        notifyActivity()
        return
      }
      let same = current !== null
      if (same === true) {
        try {
          same = JSON.stringify(current) === JSON.stringify(next)
        } catch {
          same = false
        }
      }
      if (same === true) return
      activityStore.value = next
      notifyActivity()
    }

    function cancelActivityHover() {
      if (activityHover.open !== null) {
        clearTimeout(activityHover.open)
        activityHover.open = null
      }
      if (activityHover.close !== null) {
        clearTimeout(activityHover.close)
        activityHover.close = null
      }
    }

    function closeActivity() {
      cancelActivityHover()
      clearActivityKill()
      openActivity(null)
    }

    /**
     * Close the preview only when it belongs to the section that is going away.
     *
     * The target is module-level state, so a section that unmounts or switches
     * session would otherwise leave a preview on screen for a conversation the
     * panel no longer shows, keep its 600ms `/subagent-preview` polling alive and
     * leave the stop button aimed at a job nothing on screen lists any more.
     *
     * @param {string} sessionId - the session whose section is leaving.
     * @param {string} [kind] - the kind that section draws, when it draws one.
     */
    function closeActivityFor(sessionId, kind) {
      const current = activityStore.value
      if (current === null || current === undefined) return
      if (current.sessionId !== sessionId) return
      if (kind !== undefined && current.kind !== kind) return
      closeActivity()
    }

    function scheduleActivityOpen(next) {
      cancelActivityHover()
      const current = activityStore.value
      if (current !== null && current.pinned === true && current.id !== next.id) return
      if (current !== null && current.id === next.id) return
      activityHover.open = setTimeout(() => {
        activityHover.open = null
        openActivity(next)
      }, HOVER_OPEN_MS)
    }

    function scheduleActivityClose() {
      cancelActivityHover()
      if (activityStore.value?.pinned === true) return
      activityHover.close = setTimeout(() => {
        activityHover.close = null
        openActivity(null)
      }, HOVER_CLOSE_MS)
    }

    /* ---- the two-press stop ---------------------------------------------- */

    const activityKill = { id: null, timer: null }

    function clearActivityKill() {
      if (activityKill.timer !== null) {
        clearTimeout(activityKill.timer)
        activityKill.timer = null
      }
      if (activityKill.id === null) return
      activityKill.id = null
      notifyActivity()
    }

    /**
     * Arm a stop, or carry out the one already armed.
     *
     * The first press only arms; the second within {@link KILL_ARM_MS} asks the
     * host's own `jobs` service to kill the row. A host without that service
     * disarms silently rather than reaching for a route this bundle no longer
     * has.
     *
     * @param {string} sessionId - the session whose job list carries the row.
     * @param {any} id - the job's own id, as the host gave it.
     */
    function armActivityKill(sessionId, id) {
      const key = String(id)
      if (activityKill.id !== key) {
        clearActivityKill()
        activityKill.id = key
        activityKill.timer = setTimeout(() => {
          activityKill.timer = null
          activityKill.id = null
          notifyActivity()
        }, KILL_ARM_MS)
        notifyActivity()
        return
      }
      if (activityKill.timer !== null) {
        clearTimeout(activityKill.timer)
        activityKill.timer = null
      }
      activityKill.id = null
      notifyActivity()
      const jobs = jobsService
      if (jobs === undefined || jobs === null || typeof jobs.kill !== 'function') return
      try {
        const request = jobs.kill(sessionId, id)
        if (request !== null && request !== undefined && typeof request.catch === 'function') request.catch(() => {})
      } catch {
        // The roster stream tells the truth about whether the kill landed.
      }
    }

    /* ---- pure helpers ----------------------------------------------------- */

    /**
     * A duration in the panel's compact form.
     *
     * Precision falls as the scale grows, the way the host's own subagent
     * catalog formats one (`formatDuration`): a row that has been running for a
     * day does not need its seconds, and an unbounded minute count would spill
     * out of the column it is drawn in.
     *
     * @param {number} ms - milliseconds.
     * @returns {string} the duration.
     */
    function activityDuration(ms) {
      const seconds = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
      if (seconds < 60) return `${seconds}s`
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, '0')}m`
      const days = Math.floor(hours / 24)
      if (days < 30) return `${days}d${String(hours % 24).padStart(2, '0')}h`
      const months = Math.floor(days / 30)
      if (months < 12) return `${months}mo${String(days % 30).padStart(2, '0')}d`
      return `${Math.floor(days / 365)}y${String(Math.floor((days % 365) / 30)).padStart(2, '0')}mo`
    }

    /** A token count, shortened the way the host's own hover card shortens it. */
    function formatTokens(value) {
      if (!Number.isFinite(value)) return ''
      if (value < 1000) return String(Math.round(value))
      if (value < 1000000) return `${Math.round(value / 100) / 10}k`
      return `${Math.round(value / 100000) / 10}M`
    }

    /** The four disjoint durable provider-usage buckets, summed. */
    function tokenTotal(usage) {
      if (usage === undefined || usage === null) return undefined
      const parts = [usage.uncachedInputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens]
      if (parts.some((part) => Number.isFinite(part) === false)) return undefined
      return parts.reduce((sum, part) => sum + part, 0)
    }

    /** The OSC 9;4 state in a raw stream: 2 is the producer's error, 4 its warning. */
    function oscStateOf(text) {
      const hit = /\u001b\]9;4;(\d);\d+/.exec(typeof text === 'string' ? text : '')
      return hit === null ? null : Number(hit[1])
    }

    /** Whether one job row is still moving. */
    function jobLive(job) {
      return job?.status === 'running' || job?.status === 'stopping'
    }

    function jobStatusTone(job, text) {
      if (job?.status === 'stopping') return 'warning'
      if (job?.status === 'failed') return 'danger'
      const state = oscStateOf(text)
      if (state === 2) return 'danger'
      if (state === 4) return 'warning'
      return undefined
    }

    /** The cleaned tail of an observed stream, newest last. */
    function jobLogTail(text) {
      const lines = stripAnsi(typeof text === 'string' ? text : '')
        .replace(/\r/g, '\n')
        .split('\n')
        .map((line) => line.trimEnd())
        .filter((line) => line.trim() !== '')
      return lines.slice(-JOB_LOG_LINES)
    }

    function entryName(entry) {
      return entry.mode === 'continuable' || entry.mode === 'external' ? entry.name ?? entry.id : entry.id
    }

    function modeLabelOf(mode) {
      if (mode === 'external') return '外部执行'
      if (mode === 'one-shot') return '一次性'
      if (mode === 'continuable') return '可继续'
      return '未知'
    }

    /**
     * What a determinate reading says beside its bar.
     *
     * The bar is the percentage, so the words beside it say what the fraction
     * counts and when it ends — never a second copy of the number.
     *
     * @param {{ level: number, label: string, detail: string, tail: string, etaMs: number | null }} reading - the reading.
     * @returns {{ left: string, right: string, mono: boolean }} what to draw.
     */
    function progressWords(reading) {
      const counted = reading.level === 2 && /^\d+\/\d+$/.test(reading.detail) === true
      if (reading.level === 1) {
        // The host's own progress line. It is not ours to rewrite: the bar is
        // the percentage it carries, and the words are its label without it.
        const words = reading.label.replace(/\d{1,3}(?:\.\d+)?\s*%/g, ' ').replace(/\s+/g, ' ').trim()
        return {
          left: words === '' ? '进行中' : words,
          right: reading.etaMs === null ? '' : `~${activityDuration(reading.etaMs)}`,
          mono: false,
        }
      }
      if (counted === true) {
        const label = reading.label !== '' && reading.label.length <= 24 ? reading.label : ''
        return {
          left: label === '' ? reading.detail : `${label} · ${reading.detail}`,
          right: reading.etaMs === null ? '' : `~${activityDuration(reading.etaMs)}`,
          mono: false,
        }
      }
      // A percentage reading names no unit, so there is nothing to count: the
      // bar is the number, and the words say what the line was about with the
      // percentage taken out of them.
      const words = reading.label.replace(/\d{1,3}(?:\.\d+)?\s*%/g, ' ').replace(/\s+/g, ' ').trim()
      return {
        left: words === '' ? '…' : words,
        right: reading.etaMs === null ? '' : `~${activityDuration(reading.etaMs)}`,
        mono: true,
      }
    }

    /**
     * A throughput reading, or '' when none can be honestly derived.
     *
     * Only a counted fraction (`current/total`) has a unit to divide by; a bare
     * percentage does not, and inventing "per second" for one would be a number
     * with no meaning. Less than a second of runtime is noise, not a rate.
     *
     * @param {{ detail: string, fraction: number | null }} reading - the parsed progress.
     * @param {number} [startedAt] - epoch milliseconds the job started at.
     * @param {number} [now] - epoch milliseconds now.
     * @returns {string} the rate, or '' to draw none.
     */
    function progressRate(reading, startedAt, now) {
      if (reading.fraction === null) return ''
      if (/^\d+\/\d+$/.test(reading.detail) === false) return ''
      const current = Number(reading.detail.split('/')[0])
      if (!Number.isFinite(current) || current <= 0) return ''
      const from = Number.isFinite(startedAt) ? startedAt : NaN
      const at = Number.isFinite(now) ? now : Date.now()
      if (!Number.isFinite(from) || !(at > from)) return ''
      const seconds = (at - from) / 1000
      if (!(seconds >= 1)) return ''
      const perSecond = current / seconds
      if (!Number.isFinite(perSecond) || perSecond <= 0) return ''
      return perSecond >= 10 ? `${Math.round(perSecond)}/s` : `${Math.round(perSecond * 10) / 10}/s`
    }

    /**
     * Every reachable subagent descendant of one session, in pre-order.
     *
     * The traversal, the `visited` guard and the running/completed/inactive
     * rules are the host's own (`dsh-client-ui-subagent`): a row is `running`
     * by its live status or, without one, by its session-list row; only a local
     * child whose last turn closed normally is `completed`; an external entry
     * is always a static `inactive` leaf and is never descended into.
     *
     * @param {string} sessionId - the session whose descendants are listed.
     * @returns {object[]} one row per descendant.
     */
    function subagentRows(sessionId) {
      const list = sessionsList
      if (list === undefined || list === null || typeof list.getSnapshot !== 'function') return []
      const snapshot = list.getSnapshot()
      const projections = snapshot?.projectionsBySession ?? {}
      const summaries = snapshot?.byId ?? {}
      let statuses
      try {
        statuses = sessionStatus?.getSnapshot?.()
      } catch {
        statuses = undefined
      }
      const rows = []
      const visited = new Set([sessionId])

      const visit = (parentSessionId, ancestors) => {
        const entries = projections[parentSessionId]?.values?.subagentCatalog ?? []
        for (const entry of entries) {
          const id = String(entry?.id ?? '')
          if (id === '' || visited.has(id) === true) continue
          visited.add(id)
          const external = entry.mode === 'external'
          const summary = summaries[id]
          const running = external === false && (statuses?.get?.(id)?.running ?? summary?.running) === true
          const timing = external === true ? undefined : summary?.projectionValues?.subagentTiming
          const completed = external === false && summary !== undefined && timing?.lastTurnCompleted === true
          const status = running === true ? 'running' : completed === true ? 'completed' : 'inactive'
          const description = typeof entry.label === 'string' && entry.label !== '' ? entry.label : summary?.title
          const name = String(entryName(entry) ?? id)
          const startedAt = Number.isFinite(timing?.active?.since) ? timing.active.since : entry.createdAt
          const endedAt = running === true
            ? undefined
            : Number.isFinite(timing?.lastTurnEndedAt) ? timing.lastTurnEndedAt : summary?.updatedAt
          const title = typeof description === 'string' && description !== '' ? description : name
          rows.push({
            kind: 'subagent',
            id,
            parentSessionId,
            mode: typeof entry.mode === 'string' ? entry.mode : 'unknown',
            external,
            running,
            live: running,
            status,
            title,
            secondaryLabel: typeof description === 'string' && description !== '' ? name : undefined,
            modeLabel: modeLabelOf(entry.mode),
            activityLabel: external === true ? undefined : status === 'running' ? '运行中' : status === 'completed' ? '已完成' : '未运行',
            startedAt: Number.isFinite(startedAt) ? startedAt : undefined,
            endedAt: Number.isFinite(endedAt) ? endedAt : undefined,
            timing: timing === undefined || timing === null
              ? undefined
              : { settledMs: Number.isFinite(timing.settledMs) ? timing.settledMs : 0, active: timing.active },
            tokens: external === true ? undefined : tokenTotal(summary?.projectionValues?.tokenUsage),
            from: ancestors.length > 0 ? ancestors.join(' / ') : '',
          })
          const requiresMigration = summary?.formatStatus === 'migration-required'
            || projections[id]?.state === 'migration-required'
          if (external === false && requiresMigration === false) {
            const ancestorLabel = entry.mode === 'continuable' && entry.name !== undefined ? String(entry.name) : title
            visit(id, [...ancestors, ancestorLabel])
          }
        }
      }

      visit(sessionId, [])
      return rows
    }

    /** One subagent row's elapsed milliseconds, or undefined when nobody timed it. */
    function subagentDuration(row, now) {
      const timing = row.timing
      if (timing === undefined) return undefined
      if (timing.active === undefined) return timing.settledMs
      const end = row.running === true ? now : timing.active.through
      if (Number.isFinite(end) === false || Number.isFinite(timing.active.since) === false) return timing.settledMs
      return timing.settledMs + Math.max(0, end - timing.active.since)
    }

    /**
     * One subagent row's elapsed text.
     *
     * The host's own figure is the child's cumulative active-turn time, not the
     * wall clock since it was created, so that is what a row shows. A settled
     * row under a second draws nothing: `0s` would say "it took no time" when
     * the truth is that nobody timed it.
     *
     * @param {object} row - the subagent row.
     * @param {number} now - epoch milliseconds now.
     * @param {boolean} live - whether the row is still running.
     * @returns {string} the duration, or '' to draw none.
     */
    function subagentElapsed(row, now, live) {
      const elapsed = subagentDuration(row, now)
      if (Number.isFinite(elapsed) === true) {
        if (live === true || elapsed >= 1000) return activityDuration(elapsed)
        return ''
      }
      if (live === true) return activityDuration(now - (row.startedAt ?? now))
      return finishedDuration(row.startedAt, row.endedAt)
    }

    /** A finished row's duration, or '' when drawing one would say "0s" falsely. */
    function finishedDuration(startedAt, endedAt) {
      if (Number.isFinite(startedAt) === false || startedAt <= 0) return ''
      if (Number.isFinite(endedAt) === false) return ''
      const span = endedAt - startedAt
      if (Number.isFinite(span) === false || span < 1000) return ''
      return activityDuration(span)
    }

    /** The host's own job rows for one session. */
    function jobRows(sessionId) {
      const jobs = jobsService
      if (jobs === undefined || jobs === null || typeof jobs.state?.getSnapshot !== 'function') return []
      const rows = jobs.state.getSnapshot()?.rows?.[sessionId]
      return Array.isArray(rows) ? rows : []
    }

    /** One observed job's output, or '' while nothing has been observed. */
    function jobObservedText(job) {
      const jobs = jobsService
      if (jobs === undefined || jobs === null || typeof jobs.state?.getSnapshot !== 'function') return ''
      const seen = jobs.state.getSnapshot()?.observed?.[String(job?.id)]
      return typeof seen?.text === 'string' ? seen.text : ''
    }

    /**
     * The one-line summary a job row shows under its title.
     *
     * With a bar on the row the percentage is already drawn, so the subline
     * carries the fraction or the newest output instead — never a second copy
     * of the number. A row with no denominator says so with a pulse.
     *
     * A job that has finished has nothing left to wait for: it draws no pulse
     * and no stall dot, and never a second count that keeps growing after it
     * stopped. When the main row already carries the host's own detail
     * (`exit code: 0`) the subline adds the time it took; when the detail is
     * empty the main row already shows that time, so the subline is not drawn
     * at all and the settled row stays one line tall.
     *
     * @param {object} job - the host's job view.
     * @param {object} reading - its parsed progress.
     * @param {number} now - the render clock.
     * @returns {{ text: string, mono: boolean, pulse: boolean, stall: boolean } | null} the subline, or null to draw none.
     */
    function jobSubline(job, reading, now) {
      if (jobLive(job) === false) {
        if (typeof job?.detail !== 'string' || job.detail === '') return null
        const elapsed = finishedDuration(job.startedAt, job.finishedAt)
        return elapsed === '' ? null : { text: elapsed, mono: false, pulse: false, stall: false }
      }
      if (job?.status === 'stopping') return { text: '终止中…', mono: false, pulse: true, stall: true }
      if (reading.fraction !== null) {
        const words = progressWords(reading)
        return { text: words.left, mono: words.mono, pulse: false, stall: false }
      }
      const silentSeconds = Math.floor(Math.max(0, now - (Number.isFinite(job?.startedAt) ? job.startedAt : now)) / 1000)
      return {
        text: reading.tail === '' ? `${silentSeconds}s` : reading.tail,
        mono: true,
        pulse: true,
        stall: silentSeconds >= STALL_MS / 1000,
      }
    }

    /* ---- glyphs ----------------------------------------------------------- */

    function ActivityGlyph(props) {
      if (props?.kind === 'subagent') {
        return jsxs('svg', {
          viewBox: '0 0 24 24',
          'aria-hidden': 'true',
          children: [
            jsx('circle', { cx: '6', cy: '6', r: '2.5' }),
            jsx('circle', { cx: '18', cy: '6', r: '2.5' }),
            jsx('circle', { cx: '12', cy: '18', r: '2.5' }),
            jsx('path', { d: 'M6 8.5v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3v-2' }),
            jsx('path', { d: 'M12 13.5v2' }),
          ],
        })
      }
      return jsxs('svg', {
        viewBox: '0 0 24 24',
        'aria-hidden': 'true',
        children: [
          jsx('rect', { x: '3', y: '4', width: '18', height: '16', rx: '2.5' }),
          jsx('path', { d: 'M7 9l3 3-3 3' }),
          jsx('path', { d: 'M12 15h5' }),
        ],
      })
    }

    function ActivityAsideGlyph() {
      return jsxs('svg', {
        viewBox: '0 0 24 24',
        'aria-hidden': 'true',
        children: [
          jsx('rect', { x: '3', y: '4', width: '18', height: '16', rx: '2' }),
          jsx('path', { d: 'M15 4v16' }),
        ],
      })
    }

    function ActivityStopGlyph() {
      return jsx('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', children: jsx('rect', { x: '6', y: '6', width: '12', height: '12', rx: '2' }) })
    }

    function ActivityOpenGlyph() {
      return jsxs('svg', {
        viewBox: '0 0 24 24',
        'aria-hidden': 'true',
        children: [
          jsx('path', { d: 'M14 5h5v5' }),
          jsx('path', { d: 'M10 14L19 5' }),
          jsx('path', { d: 'M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5' }),
        ],
      })
    }

    function ActivityPinGlyph() {
      return jsxs('svg', {
        viewBox: '0 0 24 24',
        'aria-hidden': 'true',
        children: [
          jsx('path', { d: 'M12 17v5' }),
          jsx('path', { d: 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z' }),
        ],
      })
    }

    function ActivityCloseGlyph() {
      return jsxs('svg', {
        viewBox: '0 0 24 24',
        'aria-hidden': 'true',
        children: [
          jsx('path', { d: 'M18 6L6 18' }),
          jsx('path', { d: 'M6 6l12 12' }),
        ],
      })
    }

    function ActivityFollowGlyph() {
      return jsxs('svg', {
        viewBox: '0 0 24 24',
        'aria-hidden': 'true',
        children: [
          jsx('path', { d: 'M12 5v14' }),
          jsx('path', { d: 'M19 12l-7 7-7-7' }),
        ],
      })
    }

    /* ---- one row ---------------------------------------------------------- */

    /**
     * One row of either activity list.
     *
     * The row owns no data: `view` is built by the section that owns the
     * source, and this draws it. A determinate job paints its fraction as a
     * wash behind the whole row; everything else keeps a transparent row,
     * because a fill that cannot mean a fraction is a lie.
     *
     * @param {object} props - `{ view, onOpen, onClose, onClick, onAside, onArm }`.
     * @returns {any} the row.
     */
    function ActRow(props) {
      const view = props.view
      const rowRef = React.useRef(null)
      const pinned = view.pinned === true
      const armed = view.armed === true
      return jsxs('div', {
        ref: rowRef,
        className: 'dsse-act-row',
        role: 'button',
        tabIndex: 0,
        'data-id': view.id,
        'data-kind': view.kind,
        'data-settled': view.live === true ? 'false' : 'true',
        'data-determinate': view.determinate === true ? 'true' : 'false',
        'data-external': view.external === true ? 'true' : 'false',
        'data-pinned': pinned === true ? 'true' : 'false',
        onPointerEnter: (event) => {
          if (event?.pointerType === 'touch') return
          props.onOpen?.(view, rowRef.current)
        },
        onPointerLeave: (event) => {
          if (event?.pointerType === 'touch') return
          props.onClose?.()
        },
        onClick: (event) => props.onClick?.(view, event?.currentTarget),
        onKeyDown: (event) => {
          // A nested button — aside, stop — answers Enter and Space itself, and
          // swallowing the key here would make it unreachable from the keyboard.
          if (event?.target !== event?.currentTarget) return
          if (event?.key !== 'Enter' && event?.key !== ' ' && event?.key !== 'Spacebar') return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          props.onClick?.(view, event?.currentTarget)
        },
        children: [
          view.determinate === true
            ? jsx('div', {
                className: 'dsse-act-bg',
                'aria-hidden': 'true',
                children: jsx('div', {
                  className: 'dsse-act-bg-fill',
                  'data-tone': view.tone,
                  'data-live': view.live === true ? 'true' : 'false',
                  style: { width: `${Math.max(2, Math.min(100, Math.round((view.fraction ?? 0) * 100)))}%` },
                }),
              }, 'bg')
            : null,
          jsxs('span', {
            className: 'dsse-act-ico',
            'data-kind': view.kind,
            'data-live': view.live === true ? 'true' : 'false',
            'data-status': view.status,
            children: [
              jsx(ActivityGlyph, { kind: view.kind }),
              jsx('span', { className: 'dsse-act-dot', 'data-status': view.status }),
            ],
          }, 'ico'),
          jsxs('div', {
            className: 'dsse-act-main',
            children: [
              jsxs('div', {
                className: 'dsse-act-top',
                children: [
                  jsx('span', { className: 'dsse-act-title', title: view.title, children: view.title }, 'title'),
                  jsx('span', {
                    className: 'dsse-act-metric',
                    'data-live': view.live === true ? 'true' : 'false',
                    'data-tone': view.metricTone,
                    children: view.metric,
                  }, 'metric'),
                  view.aside === true
                    ? jsx('button', {
                        type: 'button',
                        className: 'dsse-act-aside-btn',
                        title: '在右侧分栏打开',
                        'aria-label': `在右侧分栏打开 ${view.title}`,
                        onClick: (event) => {
                          if (typeof event?.stopPropagation === 'function') event.stopPropagation()
                          props.onAside?.(view)
                        },
                        children: jsx(ActivityAsideGlyph, {}),
                      }, 'aside')
                    : null,
                  view.killable === true
                    ? jsx('button', {
                        type: 'button',
                        className: 'dsse-act-kill',
                        'data-armed': armed === true ? 'true' : 'false',
                        title: armed === true ? '再次点击确认终止' : '终止任务',
                        'aria-label': armed === true ? '确认终止任务' : '终止任务',
                        onClick: (event) => {
                          if (typeof event?.stopPropagation === 'function') event.stopPropagation()
                          props.onArm?.(view)
                        },
                        children: [
                          jsx(ActivityStopGlyph, {}),
                          jsx('span', { children: armed === true ? '确认停止' : '停止' }),
                        ],
                      }, 'kill')
                    : null,
                ],
              }, 'top'),
              view.subline === undefined || view.subline === null
                ? null
                : jsxs('div', {
                    className: 'dsse-act-sub',
                    children: [
                      view.subline.pulse === true
                        ? jsx('span', { className: 'dsse-act-pulse', 'data-stall': view.subline.stall === true ? 'true' : 'false' })
                        : null,
                      jsx('span', {
                        className: 'dsse-act-sub-text',
                        'data-mono': view.subline.mono === true ? 'true' : 'false',
                        children: view.subline.text,
                      }, 'sub'),
                    ],
                  }, 'sub'),
            ],
          }, 'main'),
        ],
      })
    }

    /* ---- the popover, drawn in `shell.overlay` --------------------------- */

    /**
     * The left-hand preview of one row.
     *
     * Mounted by the modal layer only while a row is hovered or pinned, so
     * unmounting is the whole of "stop asking": the preview request is aborted
     * and its 600ms repeat is cleared by the effect's own cleanup.
     *
     * @param {object} props - `{ value }`, the published target.
     * @returns {any} the popover.
     */
    function ActivityPopover(props) {
      const target = props.value
      const kind = target?.kind
      const sessionId = typeof target?.sessionId === 'string' ? target.sessionId : ''
      const id = typeof target?.id === 'string' ? target.id : ''
      const [view, setView] = React.useState(null)
      const [follow, setFollow] = React.useState(false)
      const boxRef = React.useRef(null)
      const streamRef = React.useRef(null)
      const userScrolled = React.useRef(false)
      useHostTick()

      React.useEffect(() => {
        if (kind !== 'subagent' || sessionId === '' || id === '') {
          setView(null)
          return undefined
        }
        let live = true
        let timer = null
        const controller = new AbortController()
        const ask = async () => {
          try {
            const answer = await call(
              `/subagent-preview?agent=${encodeURIComponent(sessionId)}&child=${encodeURIComponent(id)}`,
              { signal: controller.signal },
            )
            if (live === false) return
            setView(answer ?? null)
            if (answer?.available === true && answer.live === true) timer = setTimeout(() => { void ask() }, 600)
          } catch {
            // The preview is a convenience; a refused read draws nothing.
          }
        }
        void ask()
        return () => {
          live = false
          if (timer !== null) clearTimeout(timer)
          controller.abort()
        }
      }, [kind, sessionId, id])

      React.useEffect(() => { ensureStyle() }, [])

      // Escape and a click outside close it. The popover is not `aria-modal`,
      // so the host does not treat it as one: without consuming the key,
      // closing a preview while the composer has focus would also cancel the
      // turn.
      React.useEffect(() => {
        const onKey = (event) => {
          if (event?.key !== 'Escape') return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          closeActivity()
        }
        const onDown = (event) => {
          const box = boxRef.current
          if (box !== null && box !== undefined && typeof box.contains === 'function' && box.contains(event?.target) === true) return
          closeActivity()
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('keydown', onKey)
          document.addEventListener('pointerdown', onDown)
        }
        return () => {
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('keydown', onKey)
            document.removeEventListener('pointerdown', onDown)
          }
        }
      }, [])

      const live = target?.live === true
      const pinned = target?.pinned === true
      const armed = activityKill.id === id

      // A preview of something still running has to keep counting. The target
      // was captured when the row opened and nothing repaints it by itself, so
      // a pinned stopwatch would freeze while the thing it describes is moving.
      const [, setTick] = React.useState(0)
      React.useEffect(() => {
        if (live !== true) return undefined
        const timer = setInterval(() => setTick((value) => value + 1), 1000)
        return () => clearInterval(timer)
      }, [live])

      const subText = typeof view?.text === 'string' ? view.text : ''
      const subReasoning = typeof view?.reasoning === 'string' ? view.reasoning : ''
      const streaming = kind === 'subagent' && view?.available === true && view.live === true

      const job = kind === 'job' ? jobRows(sessionId).find((row) => String(row?.id) === id) : undefined
      const observedText = kind === 'job' && job !== undefined ? jobObservedText(job) : ''
      const reading = kind === 'job' && job !== undefined
        ? parseJobProgress(observedText, job.progress, job.startedAt, Date.now())
        : null
      const logLines = kind === 'job' ? jobLogTail(observedText) : []

      React.useEffect(() => {
        const box = streamRef.current
        if (box === null || box === undefined) return
        if (userScrolled.current === false) box.scrollTop = box.scrollHeight
      }, [subText, subReasoning, logLines.length])

      const strip = []
      if (kind === 'subagent') {
        const statusText = [target.activityLabel, target.modeLabel].filter((part) => part !== undefined && part !== '').join(' · ')
        if (statusText !== '') {
          strip.push(jsxs('div', { key: 'kv', className: 'dsse-act-pop-kv', children: [
            jsx('span', { className: 'dsse-act-pop-k', children: statusText }),
            jsx('span', { className: 'dsse-act-pop-v', children: target.from === '' ? '' : `来自 ${target.from}` }),
          ] }))
        }
        const usage = [
          Number.isFinite(target.tokens) ? `${formatTokens(target.tokens)} tok` : '',
          Number.isFinite(target.durationMs) && target.live !== true && target.durationMs >= 1000
            ? activityDuration(target.durationMs)
            : '',
        ].filter((part) => part !== '')
        if (usage.length > 0) {
          strip.push(jsxs('div', { key: 'usage', className: 'dsse-act-pop-kv', children: [
            jsx('span', { className: 'dsse-act-pop-k', children: '用量' }),
            jsx('span', { className: 'dsse-act-pop-v', children: usage.join(' · ') }),
          ] }))
        }
      } else if (job !== undefined) {
        strip.push(jsx('code', { key: 'command', className: 'dsse-act-pop-command', children: jobCommandPreview(job.label) }))
        if (reading !== null && reading.fraction !== null) {
          const words = progressWords(reading)
          const rate = progressRate(reading, job.startedAt, Date.now())
          const right = rate !== '' && words.right !== '' ? `${rate} · ${words.right}` : rate !== '' ? rate : words.right
          strip.push(jsxs('div', { key: 'kv', className: 'dsse-act-pop-kv', children: [
            jsx('span', { className: 'dsse-act-pop-k', children: words.left }),
            jsx('span', { className: 'dsse-act-pop-v', children: right }),
          ] }))
          strip.push(jsx('div', { key: 'bar', className: 'dsse-act-pop-bar', children: jsx('div', {
            className: 'dsse-act-pop-bar-fill',
            'data-tone': jobStatusTone(job, observedText),
            style: { width: `${Math.round(Math.max(0, Math.min(1, reading.fraction)) * 100)}%` },
          }) }))
        } else {
          strip.push(jsxs('div', { key: 'kv', className: 'dsse-act-pop-kv', children: [
            jsx('span', { className: 'dsse-act-pop-k', children: '无分母 · 只显示最新输出' }),
            jsx('span', { className: 'dsse-act-pop-v', children: '' }),
          ] }))
        }
      }

      const streamChildren = []
      if (kind === 'subagent') {
        if (view?.available !== true) {
          streamChildren.push(jsx('p', { key: 'empty', className: 'dsse-act-pop-empty', children: view === null ? '正在读取预览…' : '无本地实时流' }))
        } else {
          if (subReasoning !== '') {
            streamChildren.push(jsx('p', { key: 'reasoning', className: 'dsse-sub-reasoning', children: subReasoning }))
          }
          streamChildren.push(jsxs('div', {
            key: 'prose',
            className: 'dsse-act-pop-prose',
            children: [
              ...(subText !== '' ? renderMarkdownNodes(subText, { compact: true }) : [jsx('span', { key: 'empty', children: '…' })]),
              streaming === true ? jsx('span', { key: 'caret', className: 'dsse-act-pop-caret', 'aria-hidden': 'true' }) : null,
            ],
          }))
        }
      } else {
        streamChildren.push(jsx('pre', {
          key: 'log',
          className: 'dsse-act-pop-log',
          children: logLines.length > 0 ? logLines.join('\n') : '…',
        }))
      }

      // A live row counts from when it started, so the footer advances with the
      // thing it describes; a settled row keeps the fixed figure it was
      // published with. A row nobody timed draws no time rather than a `0s`
      // that would never move.
      const liveSince = kind === 'subagent' ? target.startedAt : job?.startedAt
      const duration = live === true
        ? (Number.isFinite(liveSince) ? activityDuration(Date.now() - liveSince) : '')
        : (kind === 'subagent'
            ? (Number.isFinite(target.durationMs) && target.durationMs >= 1000
                ? activityDuration(target.durationMs)
                : finishedDuration(target.startedAt, target.endedAt))
            : finishedDuration(job?.startedAt, job?.finishedAt))
      const detail = kind === 'job' && live !== true && typeof job?.detail === 'string' && job.detail !== '' ? job.detail : ''
      const footMeta = duration !== '' && detail !== '' ? `${duration} · ${detail}` : duration !== '' ? duration : detail

      return jsxs('div', {
        ref: boxRef,
        className: 'dsse-act-popover',
        role: 'dialog',
        'aria-label': kind === 'subagent' ? '子智能体详情' : '后台任务详情',
        style: { left: `${target.pos?.left ?? 12}px`, top: `${target.pos?.top ?? 12}px`, width: `${target.pos?.width ?? 360}px` },
        onPointerEnter: () => cancelActivityHover(),
        onPointerLeave: () => scheduleActivityClose(),
        children: [
          jsxs('header', {
            className: 'dsse-act-pop-head',
            children: [
              jsx('span', { className: 'dsse-act-pop-dot', 'data-status': target.status }),
              jsx('div', { className: 'dsse-act-pop-title', title: target.title, children: target.title }),
              jsxs('div', {
                className: 'dsse-act-pop-actions',
                children: [
                  kind === 'subagent' && target.external !== true
                    ? jsx('button', {
                        type: 'button',
                        className: 'dsse-act-pop-ico',
                        title: '打开子代理会话',
                        'aria-label': '打开子代理会话',
                        onClick: () => openSubagent(target, false),
                        children: jsx(ActivityOpenGlyph, {}),
                      }, 'open')
                    : null,
                  kind === 'subagent' && target.external !== true
                    ? jsx('button', {
                        type: 'button',
                        className: 'dsse-act-pop-ico',
                        title: '在右侧分栏打开',
                        'aria-label': '在右侧分栏打开',
                        onClick: () => openSubagent(target, true),
                        children: jsx(ActivityAsideGlyph, {}),
                      }, 'aside')
                    : null,
                  jsx('button', {
                    type: 'button',
                    className: 'dsse-act-pop-ico',
                    'aria-pressed': pinned === true ? 'true' : 'false',
                    title: pinned === true ? '取消钉住' : '钉住',
                    'aria-label': pinned === true ? '取消钉住' : '钉住',
                    onClick: () => {
                      const current = activityStore.value
                      if (current === null) return
                      openActivity({ ...current, pinned: pinned !== true })
                    },
                    children: jsx(ActivityPinGlyph, {}),
                  }, 'pin'),
                  jsx('button', {
                    type: 'button',
                    className: 'dsse-act-pop-ico',
                    title: '关闭',
                    'aria-label': '关闭',
                    onClick: () => closeActivity(),
                    children: jsx(ActivityCloseGlyph, {}),
                  }, 'close'),
                ],
              }),
            ],
          }),
          strip.length === 0 ? null : jsx('div', { className: 'dsse-act-pop-strip', children: strip }, 'strip'),
          jsxs('div', {
            className: 'dsse-act-pop-viewport',
            children: [
              jsx('div', {
                ref: streamRef,
                className: 'dsse-act-pop-stream',
                onScroll: (event) => {
                  const box = event?.currentTarget
                  if (box === null || box === undefined) return
                  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 18
                  userScrolled.current = atBottom === false
                  setFollow(atBottom === false)
                },
                children: streamChildren,
              }, 'stream'),
              follow === false
                ? null
                : jsx('button', {
                    type: 'button',
                    className: 'dsse-act-pop-follow',
                    title: '回到底部',
                    'aria-label': '回到底部',
                    onClick: () => {
                      userScrolled.current = false
                      setFollow(false)
                      const box = streamRef.current
                      if (box !== null && box !== undefined) box.scrollTop = box.scrollHeight
                    },
                    children: jsx(ActivityFollowGlyph, {}),
                  }, 'follow'),
            ],
          }, 'viewport'),
          jsxs('footer', {
            className: 'dsse-act-pop-foot',
            children: [
              footMeta === '' ? null : jsx('span', { children: footMeta }, 'meta'),
              kind === 'job' && job?.status === 'running' && target.mayKill === true
                ? jsx('button', {
                    type: 'button',
                    className: 'dsse-act-kill',
                    'data-armed': armed === true ? 'true' : 'false',
                    title: armed === true ? '再次点击确认终止' : '终止任务',
                    'aria-label': armed === true ? '确认终止任务' : '终止任务',
                    onClick: () => armActivityKill(sessionId, job.id),
                    children: [
                      jsx(ActivityStopGlyph, {}),
                      jsx('span', { children: armed === true ? '确认停止' : '停止' }),
                    ],
                  }, 'kill')
                : null,
            ],
          }, 'foot'),
        ],
      })
    }

    /**
     * Open one subagent, in the main view or beside it.
     *
     * The address and the sidebar URI are built exactly the way the host's own
     * subagent client builds them, so this card stays on the host's navigation
     * path rather than inventing a second one.
     *
     * @param {object} row - the subagent row.
     * @param {boolean} aside - open beside the conversation instead of in it.
     */
    function openSubagent(row, aside) {
      if (row?.external === true) return
      const parent = typeof row?.parentSessionId === 'string' && row.parentSessionId !== '' ? row.parentSessionId : ''
      const mode = row?.mode === 'one-shot' || row?.mode === 'continuable' ? row.mode : 'unknown'
      const uri = `dsh-resource://subagentchat/session/${encodeURIComponent(String(row?.id ?? ''))}?parent=${encodeURIComponent(parent)}&mode=${encodeURIComponent(mode)}`
      if (aside === true) {
        if (typeof openResource !== 'function') return
        try {
          openResource(uri, { kind: 'subagentchat', preferNewPane: true })
        } catch {
          // A sidebar with no adopted conversation is not an error to report.
        }
        return
      }
      if (typeof openSession === 'function') {
        try {
          openSession({ parentSessionId: parent, childSessionId: String(row?.id ?? ''), mode })
          return
        } catch {
          // Fall through to the sidebar.
        }
      }
      if (typeof openResource !== 'function') return
      try {
        openResource(uri, { kind: 'subagentchat', preferNewPane: true })
      } catch {
        // Nothing else to try.
      }
    }

    /** Where the fixed popover goes: left of the panel, clamped to the viewport. */
    function popoverPosition(anchorEl, cardEl) {
      let anchorRect
      let cardRect
      try {
        // The card is the host's own `<section>` now, so the preview is measured
        // from that box rather than from the borderless body inside it.
        const host = typeof cardEl?.closest === 'function' ? cardEl.closest('[data-session-panel-section]') : null
        anchorRect = anchorEl?.getBoundingClientRect?.()
        cardRect = (host ?? cardEl)?.getBoundingClientRect?.()
      } catch {
        return { left: 12, top: 12, width: 360 }
      }
      const leftEdge = Number.isFinite(cardRect?.left) ? cardRect.left : 360
      const width = Math.max(260, Math.min(360, leftEdge - 24))
      const left = Math.max(12, leftEdge - width - 10)
      const viewport = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 800
      const top = Math.max(12, Math.min(viewport - 340, Number.isFinite(anchorRect?.top) ? anchorRect.top - 10 : 12))
      return { left, top, width }
    }

    /**
     * The shared body of both activity sections: rows, fold, and the publish of
     * whichever row the pointer is on.
     *
     * @param {object} props - `{ sessionId, kind, rows, cardRef }`.
     * @returns {any} the card.
     */
    function ActivityList(props) {
      const sessionId = props.sessionId
      const kind = props.kind
      const rows = props.rows
      const cardRef = props.cardRef
      const anchorRef = React.useRef(null)
      const target = useActivityState()
      useHostTick()

      const now = Date.now()
      const liveRows = rows.filter((row) => row.live === true).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
      const settledRows = rows.filter((row) => row.live !== true).sort((a, b) => {
        const aAt = Number.isFinite(a.endedAt) ? a.endedAt : (a.startedAt ?? 0)
        const bAt = Number.isFinite(b.endedAt) ? b.endedAt : (b.startedAt ?? 0)
        return bAt - aAt
      })
      const total = liveRows.length + settledRows.length
      const [open, setOpen] = React.useState(false)
      const folded = total > ACT_FOLD_COUNT && open === false
      const ordered = [...liveRows, ...settledRows]
      const shown = folded === true ? ordered.slice(0, ACT_FOLD_COUNT) : ordered
      const hasLive = liveRows.length > 0

      // A second-resolution clock only while something is running: nothing in
      // the data changes, so a duration would otherwise freeze between host
      // pushes — and a frozen stopwatch reads as a hung job.
      const [, setClock] = React.useState(0)
      React.useEffect(() => {
        if (hasLive === false) return undefined
        const timer = setInterval(() => setClock((value) => value + 1), 1000)
        return () => clearInterval(timer)
      }, [hasLive])

      const describe = (view, pinned) => ({
        sessionId,
        kind,
        id: view.id,
        pinned: pinned === true,
        title: view.title,
        status: view.status,
        live: view.live === true,
        external: view.external === true,
        modeLabel: view.modeLabel,
        activityLabel: view.activityLabel,
        from: view.from,
        parentSessionId: view.parentSessionId,
        mode: view.mode,
        startedAt: view.startedAt,
        endedAt: view.endedAt,
        durationMs: view.durationMs,
        tokens: view.tokens,
        mayKill: view.mayKill === true,
        pos: popoverPosition(anchorRef.current, cardRef.current),
      })

      const rowView = (row) => {
        const live = row.live === true
        const pinned = target !== null && target.id === row.id && target.pinned === true
        const armed = activityKill.id === row.id
        if (kind === 'subagent') {
          return {
            ...row,
            live,
            pinned,
            armed,
            aside: row.external !== true,
            killable: false,
            determinate: false,
            metric: subagentElapsed(row, now, live),
            metricTone: undefined,
            subline: row.secondaryLabel === undefined
              ? { text: row.modeLabel, mono: false, pulse: false, stall: false }
              : { text: `${row.modeLabel} · ${row.secondaryLabel}`, mono: false, pulse: false, stall: false },
            durationMs: subagentDuration(row, now),
          }
        }
        const text = jobObservedText(row.job)
        const reading = parseJobProgress(text, row.job.progress, row.job.startedAt, now)
        const determinate = live === true && reading.fraction !== null
        return {
          ...row,
          live,
          pinned,
          armed,
          aside: false,
          killable: row.job.status === 'running' && row.mayKill === true,
          determinate,
          fraction: reading.fraction ?? 0,
          tone: jobStatusTone(row.job, text),
          metric: determinate === true
            ? (() => {
                const rate = progressRate(reading, row.job.startedAt, now)
                const eta = reading.etaMs === null ? '' : `~${activityDuration(reading.etaMs)}`
                const both = rate !== '' && eta !== '' ? `${rate} · ${eta}` : rate !== '' ? rate : eta
                return both === '' ? activityDuration(now - row.job.startedAt) : both
              })()
            : live === true
              ? activityDuration(now - row.job.startedAt)
              : (typeof row.job.detail === 'string' && row.job.detail !== '' ? row.job.detail : finishedDuration(row.job.startedAt, row.job.finishedAt)),
          metricTone: row.job.status === 'failed' ? 'danger' : row.job.status === 'killed' ? 'warning' : undefined,
          subline: jobSubline(row.job, reading, now),
        }
      }

      const onRowClick = (view, element) => {
        if (kind === 'subagent') {
          openSubagent(view, false)
          closeActivity()
          return
        }
        const current = activityStore.value
        if (current !== null && current.id === view.id && current.pinned === true) {
          closeActivity()
          return
        }
        cancelActivityHover()
        anchorRef.current = element ?? anchorRef.current
        openActivity(describe(view, true))
      }

      const onRowOpen = (view, element) => {
        cancelActivityHover()
        anchorRef.current = element ?? anchorRef.current
        scheduleActivityOpen(describe(view, false))
      }

      const elements = []
      const liveViews = shown.filter((row) => row.live === true).map(rowView)
      const settledViews = shown.filter((row) => row.live !== true).map(rowView)
      const draw = (view) => jsx(ActRow, {
        key: view.id,
        view,
        onOpen: onRowOpen,
        onClose: () => scheduleActivityClose(),
        onClick: onRowClick,
        onAside: (row) => openSubagent(row, true),
        onArm: (row) => armActivityKill(sessionId, row.job.id),
      })
      for (const view of liveViews) elements.push(draw(view))
      if (liveViews.length > 0 && settledViews.length > 0) {
        elements.push(jsx('div', { key: 'divider', className: 'dsse-act-divider' }))
      }
      for (const view of settledViews) elements.push(draw(view))

      return jsxs('section', {
        ref: cardRef,
        className: 'dsse-act-card',
        'aria-label': kind === 'subagent' ? '子智能体' : '后台任务',
        'data-open': total > ACT_FOLD_COUNT && open === true ? 'true' : undefined,
        children: [
          jsx('div', {
            className: 'dsse-act-wrap',
            'data-open': folded === true ? 'false' : 'true',
            'data-has-more': folded === true ? 'true' : 'false',
            children: jsx('div', { className: 'dsse-act-list', children: elements }),
          }, 'wrap'),
          total > ACT_FOLD_COUNT
            ? jsxs('button', {
                type: 'button',
                className: 'dsse-fold-bar',
                'aria-expanded': open === true,
                title: open === true ? '收起' : `展开全部 ${total} 项`,
                onClick: () => setOpen((value) => value !== true),
                children: [
                  jsx('span', { className: 'dsse-fold-bar-icon', 'aria-hidden': 'true', children: jsx(Icon, { name: 'chevron', up: open === true }) }),
                  jsx('span', { children: open === true ? '收起' : `展开全部 (${total})` }),
                ],
              }, 'fold')
            : null,
        ],
      })
    }

    /* ---- the two sections -------------------------------------------------- */

    /** The subagents title's trailing slot: how many run, or how many there are. */
    function SubagentsActions(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      useHostTick()
      React.useEffect(() => { ensureStyle() }, [])
      const rows = subagentRows(sessionId)
      if (rows.length === 0) return null
      const running = rows.filter((row) => row.running === true).length
      return jsx('span', {
        className: 'dsse-sec-actions',
        children: jsx('span', { className: 'dsse-sec-badge', children: running > 0 ? `${running}/${rows.length}` : String(rows.length) }),
      })
    }

    /** The subagents body: the host's own catalog, drawn as our own rows. */
    function SubagentsSection(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const cardRef = React.useRef(null)
      useHostTick()
      React.useEffect(() => { ensureStyle() }, [])
      React.useEffect(() => () => {
        cancelActivityHover()
        clearActivityKill()
        closeActivityFor(sessionId, 'subagent')
      }, [sessionId])
      const rows = subagentRows(sessionId)
      // Nothing to show is nothing to draw: the host hides the section itself.
      if (rows.length === 0) return null
      return jsx(ActivityList, { sessionId, kind: 'subagent', cardRef, rows })
    }

    /** The jobs title's trailing slot: how many run, or how many there are. */
    function JobsActions(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      useHostTick()
      React.useEffect(() => { ensureStyle() }, [])
      const rows = jobRows(sessionId)
      if (rows.length === 0) return null
      const running = rows.filter((row) => jobLive(row) === true).length
      return jsx('span', {
        className: 'dsse-sec-actions',
        children: jsx('span', { className: 'dsse-sec-badge', children: running > 0 ? `${running}/${rows.length}` : String(rows.length) }),
      })
    }

    /** The jobs body: the host's own roster and observation streams. */
    function BackgroundJobsSection(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const cardRef = React.useRef(null)
      const [mayKill, setMayKill] = React.useState(false)
      useHostTick()
      React.useEffect(() => { ensureStyle() }, [])
      React.useEffect(() => () => {
        cancelActivityHover()
        clearActivityKill()
        closeActivityFor(sessionId, 'job')
      }, [sessionId])

      // The roster is watched only while this section is mounted, and the kill
      // permission is asked the same way the host's own job list asks for it.
      React.useEffect(() => {
        const jobs = jobsService
        if (jobs === undefined || jobs === null || sessionId === '') return undefined
        const offs = []
        if (typeof jobs.watchRows === 'function') offs.push(jobs.watchRows(sessionId))
        const uiSession = uiSessionService
        if (uiSession !== undefined && uiSession !== null && typeof uiSession.whenAccess === 'function') {
          offs.push(uiSession.whenAccess(sessionId, 'job/kill', () => {
            setMayKill(true)
            return () => setMayKill(false)
          }))
        }
        return () => {
          for (const off of offs) {
            try {
              if (typeof off === 'function') off()
            } catch {
              // A host that refuses a release has already torn the stream down.
            }
          }
        }
      }, [sessionId])

      const jobs = jobRows(sessionId)
      const liveKey = jobs.filter((job) => jobLive(job) === true).map((job) => String(job?.id)).join('\u0000')
      const liveRef = React.useRef([])
      liveRef.current = jobs.filter((job) => jobLive(job) === true)

      // An observation stream exists only for a job that is still moving, and
      // is released the moment it settles or this section unmounts.
      React.useEffect(() => {
        const service = jobsService
        if (service === undefined || service === null || typeof service.observe !== 'function') return undefined
        const offs = []
        for (const job of liveRef.current) {
          try {
            offs.push(service.observe(sessionId, job.id))
          } catch {
            // A row the host will not follow keeps its summary.
          }
        }
        return () => {
          for (const off of offs) {
            try {
              if (typeof off === 'function') off()
            } catch {
              // Same as above.
            }
          }
        }
      }, [sessionId, liveKey])

      if (jobs.length === 0) return null
      const rows = jobs.map((job) => ({
        kind: 'job',
        id: String(job?.id),
        job,
        title: typeof job?.label === 'string' ? job.label : String(job?.kind ?? 'job'),
        status: typeof job?.status === 'string' ? job.status : 'running',
        live: jobLive(job),
        external: false,
        startedAt: job?.startedAt,
        endedAt: job?.finishedAt,
        mayKill,
      }))
      return jsx(ActivityList, { sessionId, kind: 'job', cardRef, rows })
    }

    /** The settings dialog: preferences only, with the column geometry long gone. */
    function SettingsDialog(props) {
      const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
      const onClose = typeof props?.onClose === 'function' ? props.onClose : () => {}
      const [config, setConfig] = React.useState(() => readPanelConfig())
      const [models, setModels] = React.useState([])
      const [error, setError] = React.useState('')
      const [tab, setTab] = React.useState('appearance')
      const [saveStatus, setSaveStatus] = React.useState({ text: '', tone: 'ok', show: false })
      const [shakeKey, setShakeKey] = React.useState('')
      const [resetConfirm, setResetConfirm] = React.useState(false)
      const statusTimer = React.useRef(null)
      const shakeTimer = React.useRef(null)
      const resetTimer = React.useRef(null)

      React.useEffect(() => () => {
        if (statusTimer.current !== null) clearTimeout(statusTimer.current)
        if (shakeTimer.current !== null) clearTimeout(shakeTimer.current)
        if (resetTimer.current !== null) clearTimeout(resetTimer.current)
      }, [])

      React.useEffect(() => {
        let live = true
        void refreshConfigAndModels()
          .then((answer) => {
            if (live === false) return
            if (answer.config !== null && typeof answer.config === 'object') setConfig(answer.config)
            setModels(answer.providers)
          })
          .catch(() => {
            // The dialog still works; only the model picker stays empty.
          })
        return () => { live = false }
      }, [])

      const flashStatus = (text, tone = 'ok') => {
        setSaveStatus({ text, tone, show: true })
        if (statusTimer.current !== null) clearTimeout(statusTimer.current)
        statusTimer.current = setTimeout(() => {
          statusTimer.current = null
          setSaveStatus((current) => ({ ...current, show: false }))
        }, 1400)
      }

      const shakeSetting = (rowKey) => {
        if (rowKey === '') return
        setShakeKey(rowKey)
        if (shakeTimer.current !== null) clearTimeout(shakeTimer.current)
        shakeTimer.current = setTimeout(() => {
          shakeTimer.current = null
          setShakeKey('')
        }, 250)
      }

      const save = async (patch, rowKey = '', label = '已保存') => {
        const prior = config
        setConfig({ ...(config ?? {}), ...patch })
        try {
          const next = await savePanelConfig(patch)
          setConfig(next)
          setError('')
          flashStatus(label, label === '已应用' ? 'muted' : 'ok')
          return true
        } catch (failure) {
          setConfig(prior)
          setError(String(failure?.message ?? failure))
          flashStatus('保存失败', 'error')
          shakeSetting(rowKey)
          return false
        }
      }

      const resetAll = () => {
        if (resetConfirm !== true) {
          setResetConfirm(true)
          if (resetTimer.current !== null) clearTimeout(resetTimer.current)
          resetTimer.current = setTimeout(() => {
            resetTimer.current = null
            setResetConfirm(false)
          }, 2500)
          return
        }
        if (resetTimer.current !== null) clearTimeout(resetTimer.current)
        resetTimer.current = null
        setResetConfirm(false)
        void save({
          topCard: 'recap',
          panelSummary: true,
          summaryProvider: '',
          summaryModel: '',
          panelSuggestions: true,
          suggestionCount: 3,
          showSpeedBadge: true,
          suggestSurface: 'both',
          reducedMotion: false,
          agentShortcuts: true,
        }, '', '已恢复默认')
      }

      const settingRow = (key, label, control, options = {}) => jsxs('div', {
        className: 'dsse-srow',
        'data-disabled': options.disabled === true ? 'true' : 'false',
        'data-shake': shakeKey === key ? 'true' : 'false',
        children: [
          jsxs('div', {
            className: 'dsse-row-text',
            children: [
              jsx('span', { className: 'dsse-label', children: label }),
              options.sub === undefined ? null : jsx('span', { className: 'dsse-sub', children: options.sub }),
            ],
          }),
          control,
        ],
      }, key)

      const topCardOption = (value, label) => jsxs('button', {
        className: 'dsse-vcard',
        type: 'button',
        'aria-pressed': config?.topCard === value ? 'true' : 'false',
        disabled: config === undefined,
        onClick: () => {
          if (config?.topCard !== value) void save({ topCard: value }, 'topCard', '已保存')
        },
        children: [
          jsx('div', {
            className: 'dsse-wire',
            children: value === 'recap'
              ? [
                  jsx('div', { className: 'dsse-wire-bar dsse-wire-lead', style: { width: '38%' } }, 'a'),
                  jsx('div', { className: 'dsse-wire-bar', style: { width: '88%' } }, 'b'),
                  jsx('div', { className: 'dsse-wire-bar', style: { width: '66%' } }, 'c'),
                ]
              : value === 'git'
                ? [
                    jsx('div', { className: 'dsse-wire-bar dsse-wire-lead', style: { width: '62%' } }, 'a'),
                    jsx('div', { className: 'dsse-wire-bar', style: { width: '44%' } }, 'b'),
                    jsx('div', { className: 'dsse-wire-bar', style: { width: '82%' } }, 'c'),
                  ]
                : jsx('div', {
                    className: 'dsse-wire-tiles',
                    children: [0, 1, 2, 3].map((tile) => jsx('span', { className: 'dsse-wire-tile' }, `t${tile}`)),
                  }),
          }),
          jsxs('div', {
            className: 'dsse-vcard-name',
            children: [
              jsx('span', { children: label }),
              jsx('span', { className: 'dsse-vcard-dot', 'aria-hidden': 'true' }),
            ],
          }),
        ],
      }, value)

      const modelGroups = React.useMemo(() => {
        const groups = [{ name: '默认', options: [{ value: '', label: '跟随当前会话' }] }]
        for (const provider of models) {
          const id = String(provider?.provider ?? provider?.id ?? '')
          const modelList = Array.isArray(provider?.models) ? provider.models : []
          if (id === '') continue
          const options = []
          for (const model of modelList) {
            const modelId = String(model?.id ?? model?.model ?? '')
            if (modelId === '') continue
            options.push({ value: `${id}\u0000${modelId}`, label: String(model?.name ?? modelId) })
          }
          if (options.length > 0) groups.push({ name: id, options })
        }
        return groups
      }, [models])

      const selectedModel =
        typeof config?.panelSummaryProvider === 'string' && config.panelSummaryProvider.length > 0
          ? `${config.panelSummaryProvider}\u0000${String(config.panelSummaryModel ?? '')}`
          : ''

      const summaryPaused = config !== undefined && topCardOf(config?.topCard) !== 'recap'
      const summaryPauseLabel = topCardOf(config?.topCard) === 'git' ? '已随 Git 卡暂停' : '已随快捷卡暂停'
      const tabIndex = tab === 'ai' ? 1 : tab === 'shortcuts' ? 2 : 0
      const tabs = [
        { id: 'appearance', label: '外观' },
        { id: 'ai', label: '智能辅助' },
        { id: 'shortcuts', label: '快捷操作' },
      ]
      const settingsKeys = (event) => {
        const tag = String(event?.target?.tagName ?? '').toUpperCase()
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
        if (event.key === '1') setTab('appearance')
        if (event.key === '2') setTab('ai')
        if (event.key === '3') setTab('shortcuts')
      }

      return jsx(Modal, {
        id: 'dsse-settings-dialog',
        className: 'dsse-settings-dialog',
        title: '面板设置',
        onClose,
        onKeyDown: settingsKeys,
        renderHeader: ({ requestClose }) => jsxs('header', {
          className: 'dsse-dialog-head dsse-settings-head',
          children: [
            jsx('h2', { className: 'dsse-dialog-title', id: 'dsse-settings-dialog-title', children: '面板设置' }),
            jsxs('div', {
              className: 'dsse-head-right',
              children: [
                jsx('span', {
                  className: 'dsse-status',
                  'data-show': saveStatus.show === true ? 'true' : 'false',
                  'data-tone': saveStatus.tone,
                  role: 'status',
                  'aria-live': 'polite',
                  children: saveStatus.text,
                }),
                jsx('button', {
                  className: 'dsse-icon-btn',
                  type: 'button',
                  'aria-label': '关闭',
                  title: '关闭',
                  onClick: requestClose,
                  children: jsx(Icon, { name: 'close' }),
                }),
              ],
            }),
          ],
        }),
        children: jsxs('div', {
          className: 'dsse-settings-shell',
          children: [
            error === '' ? null : jsx('p', { className: 'dsse-err', role: 'alert', children: error }),
            jsxs('div', {
              className: 'dsse-settings-grid',
              children: [
                jsx('nav', {
                  className: 'dsse-nav',
                  'aria-label': '设置分类',
                  children: jsxs('div', {
                    className: 'dsse-nav-list',
                    role: 'tablist',
                    children: [
                      jsx('span', { className: 'dsse-nav-pill', 'data-index': String(tabIndex), 'aria-hidden': 'true' }),
                      ...tabs.map((entry) => jsx('button', {
                        className: 'dsse-nav-btn',
                        type: 'button',
                        role: 'tab',
                        'data-tab': entry.id,
                        'aria-selected': tab === entry.id ? 'true' : 'false',
                        onClick: () => setTab(entry.id),
                        children: entry.label,
                      }, entry.id)),
                    ],
                  }),
                }),
                jsxs('main', {
                  className: 'dsse-pane',
                  children: [
                    jsxs('section', {
                      className: 'dsse-tabpanel',
                      'data-tab': 'appearance',
                      hidden: tab !== 'appearance',
                      children: [
                        jsx('h3', { className: 'dsse-sec-title', children: '工作台主视图' }),
                        jsxs('div', {
                          className: 'dsse-card-grid dsse-card-grid-3',
                          children: [
                            topCardOption('recap', '上一轮总结'),
                            topCardOption('quick', '快捷操作'),
                            topCardOption('git', 'Git 概览'),
                          ],
                        }),
                        settingRow('speed', '实时速率胶囊', jsx(SettingsSwitch, {
                          name: 'showSpeedBadge',
                          label: '实时速率胶囊',
                          checked: config?.showSpeedBadge !== false,
                          disabled: config === undefined,
                          onChange: (checked) => { void save({ showSpeedBadge: checked }, 'speed', '已保存') },
                        })),
                        settingRow('motion', '精简动效', jsx(SettingsSwitch, {
                          name: 'reducedMotion',
                          label: '精简动效',
                          checked: config?.reducedMotion === true,
                          disabled: config === undefined,
                          onChange: (checked) => { void save({ reducedMotion: checked }, 'motion', '已保存') },
                        })),
                      ],
                    }),
                    jsxs('section', {
                      className: 'dsse-tabpanel',
                      'data-tab': 'ai',
                      hidden: tab !== 'ai',
                      children: [
                        settingRow('summary', '每轮自动总结', jsx(SettingsSwitch, {
                          name: 'panelSummary',
                          label: '每轮自动总结',
                          checked: summaryPaused === true ? false : config?.panelSummary === true,
                          disabled: config === undefined || summaryPaused === true,
                          onChange: (checked) => { void save({ panelSummary: checked }, 'summary', '已应用') },
                        }), { disabled: summaryPaused === true }),
                        jsx('div', {
                          className: 'dsse-fold',
                          'data-open': summaryPaused === true ? 'true' : 'false',
                          inert: summaryPaused === true ? undefined : '',
                          'aria-hidden': summaryPaused === true ? 'false' : 'true',
                          children: jsx('div', {
                            className: 'dsse-fold-inner',
                            children: jsxs('div', {
                              className: 'dsse-inline-action',
                              children: [
                                jsx('span', { children: summaryPauseLabel }),
                                jsx('button', {
                                  className: 'dsse-text-link',
                                  type: 'button',
                                  onClick: () => { void save({ topCard: 'recap', panelSummary: true }, 'summary', '已保存') },
                                  children: '切回总结',
                                }),
                              ],
                            }),
                          }),
                        }),
                        settingRow('suggest', '下一轮建议', jsx(SettingsSwitch, {
                          name: 'panelSuggestions',
                          label: '下一轮建议',
                          checked: config?.panelSuggestions !== false,
                          disabled: config === undefined,
                          onChange: (checked) => { void save({ panelSuggestions: checked }, 'suggest', '已应用') },
                        })),
                        jsx('div', {
                          className: 'dsse-fold',
                          'data-open': config?.panelSuggestions === false ? 'false' : 'true',
                          inert: config?.panelSuggestions === false ? '' : undefined,
                          'aria-hidden': config?.panelSuggestions === false ? 'true' : 'false',
                          children: jsx('div', {
                            className: 'dsse-fold-inner',
                            children: jsxs('div', {
                              className: 'dsse-sublist',
                              children: [
                                settingRow('count', '建议条数', jsx(SettingsSeg, {
                                  value: config?.suggestionCount === 2 ? 2 : 3,
                                  disabled: config === undefined,
                                  ariaLabel: '建议条数',
                                  options: [
                                    { value: 2, label: '2 条' },
                                    { value: 3, label: '3 条' },
                                  ],
                                  onChange: (value) => { void save({ suggestionCount: value }, 'count', '已应用') },
                                })),
                                settingRow('surface', '展示方式', jsx(SettingsSeg, {
                                  value: config?.suggestSurface === 'chips' || config?.suggestSurface === 'ghost' ? config.suggestSurface : 'both',
                                  disabled: config === undefined,
                                  ariaLabel: '展示方式',
                                  options: [
                                    { value: 'both', label: '全部' },
                                    { value: 'chips', label: '芯片' },
                                    { value: 'ghost', label: '幽灵' },
                                  ],
                                  onChange: (value) => { void save({ suggestSurface: value }, 'surface', '已保存') },
                                })),
                              ],
                            }),
                          }),
                        }),
                        settingRow('model', '辅助模型', jsx(ModelCombobox, {
                          value: selectedModel,
                          groups: modelGroups,
                          disabled: config === undefined,
                          onChange: (raw) => {
                            if (raw === '') {
                              void save({ summaryProvider: '', summaryModel: '' }, 'model', '已应用')
                              return
                            }
                            const [provider, model] = raw.split('\u0000')
                            void save({ summaryProvider: provider, summaryModel: model }, 'model', '已应用')
                          },
                        }), { sub: '摘要与建议共用 · 默认沿用当前会话路由' }),
                      ],
                    }),
                    jsxs('section', {
                      className: 'dsse-tabpanel',
                      'data-tab': 'shortcuts',
                      hidden: tab !== 'shortcuts',
                      children: [
                        settingRow('agent', '允许模型推荐快捷方式', jsx(SettingsSwitch, {
                          name: 'agentShortcuts',
                          label: '允许模型推荐快捷方式',
                          checked: config?.agentShortcuts !== false,
                          disabled: config === undefined,
                          onChange: (checked) => { void save({ agentShortcuts: checked }, 'agent', '已应用') },
                        }), { sub: '写入会话建议带 · 工具注册需重启' }),
                        jsx('p', {
                          className: 'dsse-hint',
                          children: '技能检测相关设置位于 @revxz/dsh-skill-evolve',
                        }),
                      ],
                    }),
                  ],
                }),
              ],
            }),
            jsxs('footer', {
              className: 'dsse-settings-foot',
              children: [
                jsx('span', { className: 'dsse-settings-note', children: '部分设置重启后恢复' }),
                jsxs('div', {
                  className: 'dsse-foot-btns',
                  children: [
                    jsx('button', {
                      className: 'dsse-btn dsse-btn-ghost',
                      type: 'button',
                      'data-confirm': resetConfirm === true ? 'true' : 'false',
                      onClick: resetAll,
                      children: resetConfirm === true ? '确认恢复？' : '恢复默认',
                    }),
                    jsx('button', {
                      className: 'dsse-btn dsse-btn-primary',
                      type: 'button',
                      onClick: onClose,
                      children: '完成',
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      })
    }

    /**
     * The modal layer: nothing at all until something opens.
     *
     * Two kinds of thing can be open at once — a row's left-hand preview and a
     * dialog — and neither may hide the other, so both are drawn. The wrapper
     * is `display: contents`: it generates no box, so it can never become the
     * containing block of the fixed layers inside it.
     */
    function ModalsLayer() {
      const open = useModalState()
      const target = useActivityState()
      React.useEffect(() => { ensureStyle() }, [])
      if (open === null && target === null) return null
      const sessionId = open === null ? '' : open.sessionId
      const modal = open === null ? null : open.modal
      const kind = typeof modal === 'string' ? modal : modal?.kind
      const body = kind === 'queue'
        ? jsx(Checklist, { sessionId, open: true, onClose: closeModal })
        : kind === 'settings'
          ? jsx(SettingsDialog, { sessionId, onClose: closeModal })
          : kind === 'archive'
            ? jsx(ArchiveDialog, { key: 'archive', sessionId, onClose: closeModal, onChanged: () => {} })
            : kind === 'quick-edit'
              ? jsx(QuickDialog, {
                  key: (typeof modal === 'string' ? undefined : modal?.item?.id) ?? 'new',
                  item: typeof modal === 'string' || modal?.item?.id === undefined ? undefined : modal.item,
                  onClose: closeModal,
                  onSave: async (input) => {
                    if (sessionId === '') return { ok: false, reason: '没有会话' }
                    try {
                      const answer = await call(`/quick-actions?agent=${encodeURIComponent(sessionId)}`, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify(input),
                      })
                      SESSION_STORES.get(sessionId)?.refresh?.(true)
                      return answer ?? { ok: true }
                    } catch (failure) {
                      return { ok: false, reason: String(failure?.message ?? failure) }
                    }
                  },
                })
              : kind === 'skill'
                ? jsx(SkillPopover, {
                    key: `skill:${typeof modal === 'string' ? '' : String(modal?.skill ?? '')}`,
                    name: typeof modal === 'string' ? '' : String(modal?.skill ?? ''),
                    sessionId,
                    anchor: {
                      getBoundingClientRect: () => (typeof modal === 'string' ? undefined : modal?.anchorRect)
                        ?? { left: 360, top: 12, right: 360, bottom: 12, width: 0, height: 0 },
                      focus: () => {},
                    },
                    onClose: closeModal,
                    onChanged: () => {},
                  })
                : null
      const popover = target === null ? null : jsx(ActivityPopover, { value: target })
      if (body === null) return popover
      if (popover === null) return body
      return jsxs('div', { className: 'dsse-review-root', children: [popover, body] })
    }

    /** The host's session status table, published by `apply` for the Git card's review tracking. */
    let sessionStatus = undefined

    const inject = ["slots"]

    /**
     * Register the native DSH `0.3.0+` seats.
     *
     * Nothing here positions anything: every entry is a first-class member of a
     * host slot, and the host lays them out, folds them and reorders them.
     *
     * @param {any} ctx - the client plugin context.
     */
    function apply(ctx) {
      // First run only: give the panel the order the reader is most likely to
      // want, and never touch it again once they have dragged anything.
      seedDefaultSectionOrder()

      // One delegated pointer listener paints the spotlight on every native
      // section card, including the ones other plugins own.
      ctx.effect(
        () => (typeof document === "undefined" ? undefined : attachPanelSpotlight(document)),
        "ui-evolve: panel spotlight",
      )

      // The official Environment section repeats what the Git top bar already
      // says. Shadowing its three local rows at a lower priority leaves the
      // remote rows alone, and the host's own CSS hides the section once no row
      // renders.
      ctx.effect(
        () =>
          ctx.slots.inject("conversation.session.panel.environment.row", () => {
            const offs = SLOT_MANIFEST.environmentRows.map((id) =>
              ctx.slots.register(
                {
                  name: "conversation.session.panel.environment.row",
                  id,
                  priority: SLOT_MANIFEST.environmentRowPriority,
                  registrant: NS,
                },
                EmptyRow,
              ),
            )
            return () => {
              for (const off of offs) off()
            }
          }),
        "ui-evolve: environment row shadows",
      )

      // The candidate capsule, right of the host's own island toggle.
      ctx.effect(
        () =>
          ctx.slots.inject("conversation.session.header.utilities", () =>
            ctx.slots.register(
              {
                name: "conversation.session.header.utilities",
                id: SLOT_MANIFEST.headerQueue.id,
                order: SLOT_MANIFEST.headerQueue.order,
                registrant: NS,
              },
              QueueCapsule,
            ),
          ),
        "ui-evolve: candidate capsule",
      )

      const sectionComponents = {
        "ui-evolve.workbench": WorkbenchSection,
        subagents: SubagentsSection,
        "background-jobs": BackgroundJobsSection,
        "ui-evolve.files": FilesSection,
        "ui-evolve.skills": SkillsSection,
      }
      const actionComponents = {
        "ui-evolve.workbench": WorkbenchActions,
        subagents: SubagentsActions,
        "background-jobs": JobsActions,
        "ui-evolve.files": FilesActions,
        "ui-evolve.skills": SkillsActions,
      }

      ctx.effect(
        () =>
          ctx.slots.inject("conversation.session.panel.section", () => {
            const offs = SLOT_MANIFEST.sections.map((section) =>
              ctx.slots.register(
                {
                  name: "conversation.session.panel.section",
                  id: section.id,
                  order: section.order,
                  label: () => section.label,
                  registrant: NS,
                },
                sectionComponents[section.id],
              ),
            )
            return () => {
              for (const off of offs) off()
            }
          }),
        "ui-evolve: panel sections",
      )

      ctx.effect(
        () =>
          ctx.slots.inject("conversation.session.panel.section.actions", () => {
            const offs = SLOT_MANIFEST.sections.map((section) =>
              ctx.slots.register(
                {
                  name: "conversation.session.panel.section.actions",
                  key: section.id,
                  registrant: NS,
                },
                actionComponents[section.id],
              ),
            )
            return () => {
              for (const off of offs) off()
            }
          }),
        "ui-evolve: panel section actions",
      )

      // The host's session-status table, for the Git card's review tracking and
      // for the subagent rows' running state. Both the parent service and the
      // child are declared: reading `child.uiSession` without declaring it is
      // refused by Cordis, and a throw here would skip every registration below
      // this line.
      ctx.inject(["uiSession", "uiSession.sessionStatus"], (child) => {
        const status = child.uiSession?.sessionStatus
        if (status === undefined || status === null || typeof status.getSnapshot !== "function") return
        sessionStatus = status
        if (typeof status.subscribe === "function") {
          const off = status.subscribe(notifyHost)
          child.effect(() => off, "ui-evolve: session status subscription")
        }
        child.effect(
          () => () => {
            if (sessionStatus === status) sessionStatus = undefined
          },
          "ui-evolve: session status",
        )
      })

      // The session catalog, for the subagent section. Its projections carry
      // every direct child of every session the client holds, already pushed by
      // the host; nothing is asked for on a timer.
      ctx.inject(["sessions"], (child) => {
        const list = child.sessions?.list
        if (list === undefined || list === null || typeof list.getSnapshot !== "function") return
        sessionsList = list
        if (typeof list.subscribe === "function") {
          const off = list.subscribe(notifyHost)
          child.effect(() => off, "ui-evolve: session list subscription")
        }
        child.effect(
          () => () => {
            if (sessionsList === list) sessionsList = undefined
          },
          "ui-evolve: session list",
        )
      })

      // The background jobs: roster, per-job observation and kill. The two
      // sections read `jobs.state` directly; `uiSession` comes with it so the
      // kill permission can be asked the way the host's own job list asks.
      ctx.inject(["jobs", "uiSession"], (child) => {
        const jobs = child.jobs
        if (jobs === undefined || jobs === null || typeof jobs.state?.getSnapshot !== "function") return
        jobsService = jobs
        uiSessionService = child.uiSession
        if (typeof jobs.state.subscribe === "function") {
          const off = jobs.state.subscribe(notifyHost)
          child.effect(() => off, "ui-evolve: jobs subscription")
        }
        child.effect(
          () => () => {
            if (jobsService === jobs) jobsService = undefined
            uiSessionService = undefined
          },
          "ui-evolve: jobs",
        )
      })

      // Opening a subagent in the main view is the workspace's own navigation.
      ctx.inject(["uiWorkspace"], (child) => {
        const workspace = child.uiWorkspace
        if (workspace === undefined || workspace === null || typeof workspace.openSession !== "function") return
        const mine = (address) => workspace.openSession(address)
        openSession = mine
        child.effect(
          () => () => {
            if (openSession === mine) openSession = undefined
          },
          "ui-evolve: workspace navigation",
        )
      })

      // Next-step chips at the tail of a finished turn.
      ctx.effect(
        () =>
          ctx.slots.inject("conversation.chat.turnTail", () =>
            ctx.slots.register(
              {
                name: "conversation.chat.turnTail",
                id: SLOT_MANIFEST.turnTail.id,
                order: SLOT_MANIFEST.turnTail.order,
                registrant: NS,
                inject: (sessionId) => ({ sessionId }),
              },
              SuggestChips,
            ),
          ),
        "ui-evolve: next-step chips",
      )

      // The ghost line inside an empty composer.
      ctx.effect(
        () =>
          ctx.slots.inject("conversation.input.overlay", () =>
            ctx.slots.register(
              {
                name: "conversation.input.overlay",
                id: SLOT_MANIFEST.inputOverlay.id,
                order: SLOT_MANIFEST.inputOverlay.order,
                registrant: NS,
                inject: (sessionId) => ({ sessionId }),
              },
              SuggestGhost,
            ),
          ),
        "ui-evolve: composer ghost",
      )

      // The modal layer. It renders nothing at all until a modal is open.
      ctx.effect(
        () =>
          ctx.slots.inject("shell.overlay", () =>
            ctx.slots.register(
              {
                name: "shell.overlay",
                id: SLOT_MANIFEST.modals.id,
                order: SLOT_MANIFEST.modals.order,
                registrant: NS,
              },
              ModalsLayer,
            ),
          ),
        "ui-evolve: modal layer",
      )

      ctx.effect(
        () => () => {
          for (const store of Array.from(SESSION_STORES.values())) store.stop()
          SESSION_STORES.clear()
          modalStore.value = null
          modalStore.listeners.clear()
          bridge.listeners.clear()
          openResource = undefined
          hasSidebarTab = undefined
          openBrowserTab = undefined
          sessionStatus = undefined
          sessionsList = undefined
          jobsService = undefined
          uiSessionService = undefined
          openSession = undefined
          hostSources.listeners.clear()
          cancelActivityHover()
          clearActivityKill()
          activityStore.value = null
          activityStore.listeners.clear()
          resetSuggest("")
          suggest.listeners.clear()
          if (runningWatch !== null) {
            runningWatch.disconnect()
            runningWatch = null
          }
          if (visibilityWatch !== null) {
            visibilityWatch()
            visibilityWatch = null
          }
          stopHostTypography()
          if (typeof document !== "undefined") {
            document.getElementById(`${NS}:style`)?.remove()
          }
        },
        "ui-evolve: panel teardown",
      )

      // Optional on purpose: a host without a right sidebar still draws the panel.
      ctx.inject(["sidebarRight"], (child) => {
        const sidebar = child.sidebarRight
        if (sidebar === undefined || typeof sidebar.openResource !== "function") return
        const mine = (address, options) => sidebar.openResource(address, options)
        openResource = mine
        child.effect(
          () => () => {
            if (openResource === mine) openResource = undefined
          },
          "ui-evolve: sidebar preview",
        )
      })

      ctx.inject(["sidebarRightTabs"], (child) => {
        const registry = child.sidebarRightTabs
        if (registry === undefined || registry === null || typeof registry.get !== "function") return
        const mine = (kind) => {
          try {
            return registry.get(kind) !== undefined
          } catch {
            return false
          }
        }
        hasSidebarTab = mine
        child.effect(
          () => () => {
            if (hasSidebarTab === mine) hasSidebarTab = undefined
          },
          "ui-evolve: sidebar tab registry",
        )
      })

      ctx.inject(["sidebarRight"], (child) => {
        const sidebar = child.sidebarRight
        if (sidebar === undefined || typeof sidebar.openTab !== "function") return
        const mine = (url) => sidebar.openTab("browser", { params: { url } })
        openBrowserTab = mine
        child.effect(
          () => () => {
            if (openBrowserTab === mine) openBrowserTab = undefined
          },
          "ui-evolve: browser tab",
        )
      })

    }

    module.exports.apply = apply
    module.exports.inject = inject
    // Pure helpers and the slot manifest, so a unit test can assert them without a host.
    module.exports.SLOT_MANIFEST = SLOT_MANIFEST
    module.exports.RECOMMENDED_SECTION_ORDER = RECOMMENDED_SECTION_ORDER
    module.exports.seedDefaultSectionOrder = seedDefaultSectionOrder
    module.exports.parseJobProgress = parseJobProgress
    module.exports.jobCommandPreview = jobCommandPreview
    module.exports.progressRate = progressRate
    module.exports.progressWords = progressWords
    module.exports.subagentRows = subagentRows
module.exports.attachPanelSpotlight = attachPanelSpotlight
    module.exports.activityDuration = activityDuration
    module.exports.subagentElapsed = subagentElapsed
    module.exports.jobLogTail = jobLogTail
    module.exports.fileBucket = fileBucket
    module.exports.FILE_MARKS = FILE_MARKS
    return module.exports
  },
})
