#!/usr/bin/env node
/**
 * Dev-only live probe for the DSH web UI.
 *
 * Why this exists: every UI fix in this repository has needed the same manual
 * sequence — issue a pair link, launch a browser that is not the user's, open the
 * pair URL, run a handful of DOM probes, take a screenshot, and tear the browser
 * down. Done by hand that is a dozen shell invocations and a stale browser left
 * running behind the next mutation suite (a browser holding a file is one way the
 * mutation restore path fails on Windows).
 *
 * This script collapses the sequence into one command. It is deliberately generic:
 * it does not know the panel's selectors or Chinese labels. A probe is a JSON
 * step list of `eval` / `wait` / `shot`, so a suite can describe the interaction
 * it actually needs without this file growing a copy of the UI.
 *
 * Usage:
 *   node scripts/live-probe.mjs                       # issue a pair link and print the page identity
 *   node scripts/live-probe.mjs --eval "document.title"
 *   node scripts/live-probe.mjs --steps probe.json --keep
 *   node scripts/live-probe.mjs --url <pair-accept-url> --steps probe.json
 *
 * Step file:
 *   [
 *     { "eval": "document.querySelectorAll('[data-slot]').length" },
 *     { "wait": 1000 },
 *     { "shot": "C:/temp/panel.png" }
 *   ]
 *
 * Requirements: Node >= 22 (global WebSocket), Chrome or Edge installed. Override
 * the browser with `--chrome <path>` or `CHROME_PATH`.
 *
 * The browser runs headless with its own temporary profile, so it does not share
 * the user's cookies, extensions, or running instance. By default it is torn down
 * at exit; `--keep` prints its CDP port instead.
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const DEFAULT_HOST = '127.0.0.1:19387'
const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_SETTLE_MS = 1_200

class LiveProbeError extends Error {
  constructor(message, exitCode = 2) {
    super(message)
    this.exitCode = exitCode
  }
}

function fail(message, exitCode = 2) {
  // A throw, not `process.exit`: the browser and its temporary profile are torn
  // down in `main`'s `finally`, and `process.exit` would skip it. A timeout
  // after launch must not leave a headless Chrome behind.
  throw new LiveProbeError(message, exitCode)
}

function usage() {
  console.log(`Usage: node scripts/live-probe.mjs [options]

Options:
  --host <host:port>   loopback host to ask for a pair link (default ${DEFAULT_HOST})
  --url <url>          open this URL instead of issuing a pair link
  --steps <file>       append a JSON step list
  --eval <expression>  append an eval step
  --wait <ms>          append a wait step
  --shot <file.png>    append a screenshot step
  --chrome <path>      browser executable (default: CHROME_PATH or an installed Chrome/Edge)
  --timeout <ms>       how long to wait for Chrome/CDP/page (default ${DEFAULT_TIMEOUT_MS})
  --settle <ms>        extra wait after the page reports complete (default ${DEFAULT_SETTLE_MS})
  --keep               leave the browser running and print its CDP endpoint
  --help               this text

Exit codes: 0 all steps ran, 1 a step failed, 2 usage/browser/connection problem.
`)
}

function parseArgs(argv) {
  const out = { steps: [], host: DEFAULT_HOST, timeout: String(DEFAULT_TIMEOUT_MS), settle: String(DEFAULT_SETTLE_MS), keep: false }
  const valueOf = (index) => {
    if (index + 1 >= argv.length) fail(`${argv[index]} needs a value`)
    return argv[index + 1]
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    switch (arg) {
      case '--host': out.host = valueOf(index); index += 1; break
      case '--url': out.url = valueOf(index); index += 1; break
      case '--steps': {
        const file = resolve(valueOf(index))
        index += 1
        let parsed
        try {
          parsed = JSON.parse(readFileSync(file, 'utf8'))
        } catch (error) {
          fail(`could not read ${file}: ${error?.message ?? error}`)
        }
        if (Array.isArray(parsed) === false) fail(`${file} must contain a JSON array`)
        out.steps.push(...parsed)
        break
      }
      case '--eval': out.steps.push({ eval: valueOf(index) }); index += 1; break
      case '--wait': out.steps.push({ wait: Number(valueOf(index)) }); index += 1; break
      case '--shot': out.steps.push({ shot: valueOf(index) }); index += 1; break
      case '--chrome': out.chrome = valueOf(index); index += 1; break
      case '--timeout': out.timeout = valueOf(index); index += 1; break
      case '--settle': out.settle = valueOf(index); index += 1; break
      case '--keep': out.keep = true; break
      case '--help':
      case '-h': out.help = true; break
      default: fail(`unknown option ${arg}`)
    }
  }
  for (const [index, step] of out.steps.entries()) {
    if (step === null || typeof step !== 'object' || Array.isArray(step)) fail(`step ${index} is not an object`)
    if (typeof step.eval !== 'string' && typeof step.shot !== 'string' && Number.isFinite(step.wait) === false) {
      fail(`step ${index} needs an eval, shot, or numeric wait`)
    }
  }
  return out
}

function findChrome(explicit) {
  if (typeof explicit === 'string' && explicit.length > 0) {
    if (existsSync(explicit) === false) fail(`browser not found at ${explicit}`)
    return explicit
  }
  if (typeof process.env.CHROME_PATH === 'string' && process.env.CHROME_PATH.length > 0) {
    if (existsSync(process.env.CHROME_PATH) === false) fail(`CHROME_PATH does not exist: ${process.env.CHROME_PATH}`)
    return process.env.CHROME_PATH
  }
  const programFiles = process.env['PROGRAMFILES'] ?? 'C:\\Program Files'
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)'
  const localAppData = process.env['LOCALAPPDATA'] ?? ''
  const candidates = [
    join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    localAppData === '' ? '' : join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter((entry) => entry.length > 0)
  const found = candidates.find((entry) => existsSync(entry))
  if (found === undefined) fail('no Chrome/Edge found; pass --chrome <path> or set CHROME_PATH')
  return found
}

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => resolvePort(port))
    })
  })
}

async function waitForCdp(port, timeoutMs, spawnFailureOf) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    const spawnFailure = typeof spawnFailureOf === 'function' ? spawnFailureOf() : undefined
    if (spawnFailure !== undefined) fail(`could not start the browser: ${spawnFailure?.message ?? spawnFailure}`)
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) return
      last = `HTTP ${response.status}`
    } catch (error) {
      last = error?.message ?? String(error)
    }
    await sleep(150)
  }
  fail(`Chrome did not expose CDP on port ${port} within ${timeoutMs}ms (${last ?? 'no answer'})`)
}

async function openTab(port, url) {
  const response = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
  if (response.ok === false) fail(`could not open a tab: HTTP ${response.status}`)
  const tab = await response.json()
  if (typeof tab?.webSocketDebuggerUrl !== 'string') fail('the tab has no webSocketDebuggerUrl')
  return tab
}

async function issuePair(host) {
  const authority = host.replace(/^https?:\/\//, '').replace(/\/$/, '')
  let response
  try {
    response = await fetch(`http://${authority}/api/pair/issue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  } catch (error) {
    fail(`could not reach ${authority}/api/pair/issue: ${error?.message ?? error}`)
  }
  const body = await response.json().catch(() => undefined)
  if (response.ok === false || typeof body?.url !== 'string' || body.url.length === 0) {
    fail(`the host refused a pair link: HTTP ${response.status} ${JSON.stringify(body)}`)
  }
  return body.url
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, Math.max(0, ms)))
}

async function connect(wsUrl) {
  if (typeof WebSocket !== 'function') fail('this script needs a global WebSocket (Node >= 22)')
  const socket = new WebSocket(wsUrl)
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true })
    socket.addEventListener('error', () => rejectOpen(new Error('CDP WebSocket failed')), { once: true })
  })
  let nextId = 0
  const pending = new Map()
  const events = new Map()
  socket.addEventListener('message', (event) => {
    let message
    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }
    if (message.id !== undefined && pending.has(message.id)) {
      const row = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) row.reject(new Error(JSON.stringify(message.error)))
      else row.resolve(message.result)
      return
    }
    if (message.method !== undefined) {
      const listeners = events.get(message.method)
      if (listeners !== undefined) for (const listener of [...listeners]) listener(message.params)
    }
  })
  const send = (method, params = {}) => new Promise((resolveSend, rejectSend) => {
    const id = ++nextId
    pending.set(id, { resolve: resolveSend, reject: rejectSend })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const once = (method) => new Promise((resolveEvent) => {
    const listeners = events.get(method) ?? new Set()
    const listener = (params) => {
      listeners.delete(listener)
      resolveEvent(params)
    }
    listeners.add(listener)
    events.set(method, listeners)
  })
  return {
    send,
    once,
    close: () => socket.close(),
  }
}

async function waitForReady(cdp, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      const result = await cdp.send('Runtime.evaluate', {
        expression: '({ ready: document.readyState, href: location.href })',
        returnByValue: true,
      })
      const state = result?.result?.value
      last = state === undefined ? 'no answer' : JSON.stringify(state)
      // `about:blank` is the tab before the requested navigation starts, and it
      // is already `complete`; returning there would run every probe against the
      // wrong document. Wait for the navigation to land first.
      if (state?.ready === 'complete' && state?.href !== 'about:blank') return
    } catch (error) {
      // The pair-accept redirect destroys the first execution context; the next
      // poll runs in the new one.
      last = error?.message ?? String(error)
    }
    await sleep(200)
  }
  fail(`the page did not reach readyState=complete within ${timeoutMs}ms (${last ?? 'no answer'})`)
}

function stopChrome(child) {
  if (child === null || child.pid === undefined) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } else {
    try {
      child.kill('SIGTERM')
    } catch {
      /* already gone */
    }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help === true) {
    usage()
    return 0
  }
  const timeoutMs = Number(options.timeout)
  if (Number.isFinite(timeoutMs) === false || timeoutMs <= 0) fail('--timeout must be a positive number')
  const settleMs = Number(options.settle)
  if (Number.isFinite(settleMs) === false || settleMs < 0) fail('--settle must be a non-negative number')

  const steps = options.steps.length > 0 ? options.steps : [{ eval: '({ url: location.href, title: document.title })' }]
  const url = typeof options.url === 'string' && options.url.length > 0 ? options.url : await issuePair(options.host)
  const browser = findChrome(options.chrome)
  let port
  try {
    port = await freePort()
  } catch (error) {
    fail(`could not reserve a debugging port: ${error?.message ?? error}`)
  }
  let profile
  try {
    profile = mkdtempSync(join(tmpdir(), 'dsh-live-probe-'))
  } catch (error) {
    fail(`could not create a temporary browser profile: ${error?.message ?? error}`)
  }
  const child = spawn(browser, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--window-size=1440,900',
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true })
  // A spawn error is delivered asynchronously; throwing from this listener would
  // escape `main` entirely. Record it and let the CDP wait surface it inside the
  // try, where the cleanup in `finally` still runs.
  let spawnFailure
  child.on('error', (error) => { spawnFailure = error })

  let cdp
  let exitCode = 0
  const results = []
  try {
    // Setup is a connection failure if it does not land: map every plain Error
    // from the CDP handshake, a tab fetch, or a protocol enable to the documented
    // exit code 2. A thrown error in a *step* below is a step failure (exit 1),
    // which is why the two regions are separated.
    try {
      await waitForCdp(port, timeoutMs, () => spawnFailure)
      const tab = await openTab(port, url)
      cdp = await connect(tab.webSocketDebuggerUrl)
      await cdp.send('Page.enable')
      await cdp.send('Runtime.enable')
      await waitForReady(cdp, timeoutMs)
    } catch (error) {
      if (error instanceof LiveProbeError) throw error
      throw new LiveProbeError(`could not connect to the page: ${error?.message ?? error}`, 2)
    }
    if (settleMs > 0) await sleep(settleMs)

    for (const [index, step] of steps.entries()) {
      try {
        if (Number.isFinite(step.wait)) {
          await sleep(step.wait)
          results.push({ step: index, wait: step.wait })
          continue
        }
        if (typeof step.shot === 'string') {
          const target = resolve(step.shot)
          const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
          mkdirSync(dirname(target), { recursive: true })
          writeFileSync(target, Buffer.from(shot.data, 'base64'))
          results.push({ step: index, shot: target })
          continue
        }
        const evaluated = await cdp.send('Runtime.evaluate', {
          expression: step.eval,
          returnByValue: true,
          awaitPromise: true,
        })
        if (evaluated?.exceptionDetails !== undefined) {
          exitCode = 1
          results.push({
            step: index,
            eval: step.eval,
            error: evaluated.exceptionDetails.text ?? 'evaluation failed',
            detail: evaluated.exceptionDetails.exception?.description ?? null,
          })
          continue
        }
        results.push({ step: index, eval: step.eval, value: evaluated?.result?.value ?? null })
      } catch (error) {
        exitCode = 1
        results.push({ step: index, error: error?.message ?? String(error) })
      }
    }
    console.log(JSON.stringify({ url, results }, null, 2))
  } finally {
    if (cdp !== undefined) cdp.close()
    if (options.keep === true) {
      console.log(`live-probe: chrome kept pid=${child.pid} cdp=http://127.0.0.1:${port}`)
    } else {
      stopChrome(child)
      await sleep(300)
      try {
        rmSync(profile, { recursive: true, force: true })
      } catch {
        /* the OS may still hold a profile file; the directory is in temp */
      }
    }
  }
  return exitCode
}

main().then((code) => process.exit(code ?? 0), (error) => {
  console.error(`live-probe: ${error?.message ?? error}`)
  process.exit(typeof error?.exitCode === 'number' ? error.exitCode : 1)
})
