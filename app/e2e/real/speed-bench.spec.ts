// The speed bench (S1 to S10 of the Speed milestone's baseline): it drives the real app in a browser against the sandbox
// deployment, whose scripted model answers at once, so what it times is Inhouse's own overhead. It reads the browser's
// `ih:` marks (src/lib/marks.ts) and the timing record that the `turn.finished` event carries, and prints ONE JSON line
// per scenario to the log: numbers and scenario names only, never a message, a name or an id.
//
// It runs ONLY when named, because it is long and measures rather than checks. The spec is not tagged @remote and has no
// deployment gate: either would put it in the default agent set, where it would run on every dispatch. So a spec named
// in `only` must be in the wider set, which `full=true` gives (the way e2e/api/job-soak.spec.ts runs):
//   gh workflow run sandbox-test-deploy -R Useful-Build/inhouse --ref main -f pr=<N> -f sha=<head> -f full=true -f only="real/speed-bench.spec.ts"
// It reads the workflow's `only` list (the step's ONLY environment) for its own name and skips everywhere else (the
// required test-build job, the agent set, a full run without `only`).
//
// The tests run in this file's order, one worker. They act on the whole brand (S1 stops every runner), so nothing else
// may run against the deployment meanwhile. No sleeps and no retries: every wait is on a state the page or the API reports.
//
// What a scenario can't measure yet says so in its line (`notes`), and a metric a run lacked shows in its `n`:
//  - badge_live_ms is the status line's first state painted under the question (Starting, once the server took the send);
//    the 2026-12-10 baseline was measured before the real status line, when it was the fixed "Thinking" words;
//  - first_words_ms is the first word written live painted (the answer's words as the model writes them, before the
//    stored part), or the stored part's first words when none came live;
//  - S1 stops the containers and polls until none runs, in place of waiting 10 idle minutes (INACTIVITY_MS): the next send
//    meets the same missing container;
//  - the timing record's numbers are printed as `record.<path>` by the names of `TurnTimingSchema`, so a build without the
//    record prints none of them.
//  - S2 is two scenarios on purpose: S2-spare is a person who opens a new chat, waits for the page's signal to have gone and
//    types, one run every 30 s so each run's signal counts (the server takes one per person per 30 s), and S2-fresh is
//    back-to-back runs that send at once, where most signals are dropped and the rest race the send. Each run's line says
//    what became of its signal (`prestart`) and why no spare was taken (`spare_why`), by the codes of `PRESTART_NOTES` and
//    `SPARE_WHYS`, counted under `spare`;
//  - `kept` counts how a scenario's turns went with the chat's kept process (`SESSION_KEEP`): taken with no reconnect,
//    taken with a tool server connected again, or ended for its tool lists and run fresh (`went_fresh`, by
//    `fresh_why`, the record's `container.tools_removed`), so a kept scenario whose turns quietly start fresh shows.
// Every run also prints one `CAL` line (calibration), so two runs on different deployments can be told apart from a change
// in the code: `do_d1_ms` is the p50 of `record.start.facts_ms` over S2's runs (one object-to-database read), `edge_ms` the
// p50 of 10 timed reads of `/api/me` from the page taken before S1 and again after S10 (both, and the p50 of all 20), and
// `colo` the three-letter data centre code the browser reached (from the deployment's `/cdn-cgi/trace`; nothing else of
// that page is kept).
// Comparing two runs: their wall-clock numbers are compared only when both runs' `do_d1_ms` and `edge_ms` (the p50 of all
// 20) are each within the larger of 5 ms or 25% of each other. Otherwise the write-up says "not comparable" and compares
// counts and container marks instead.
// It would fail if: a turn doesn't end `done`; a turn's timing record isn't `TurnTimingSchema`; a page never sets a mark
// its action should (the app lost one); a fixture chat can't be built; or a page waits for its first reads for over a
// minute.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test'
import { PRESTART_NOTES, TurnTimingSchema } from '../../shared/contract/runs.ts'
import { KEPT_FRESH_WHYS, McpDown, SPARE_WHYS, SdkEnd, StoreCalls } from '../../shared/protocol/index.ts'
import { Tab, createChat, send } from '../api/chat-kit.ts'
import type { Sent } from '../api/chat-kit.ts'
import { CONNECTED_LOCATION, connectSlack, hubCall, readTools, slackShown } from '../api/fakes-kit.ts'
import { actor, call, putSetting } from '../api/kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import { calibrationLine, keepFacts, readCalibration, startCalibration } from '../support/speed-calibration.ts'
import { expect, test } from '../support/test-build/index.js'

const SELF = 'real/speed-bench.spec.ts'
const asked = (process.env.ONLY ?? '').split(/\s+/).includes(SELF)
const NOT_ASKED = `the speed bench runs only when named: sandbox-test-deploy -f full=true -f only="${SELF}"`
const dana = actor('memberA')
const MINUTE = 60_000

/** Runs per scenario: the plan's counts for the sandbox. S1 is 5 because each run starts a container from nothing. */
const RUNS = 20
const COLD_RUNS = 5
/** S2-spare's runs: each waits out the server's one-signal-per-30-s limit, so they are few. */
const SPARE_RUNS = 8
/** The server counts one `prepare` per person per this long (server/do/brand-agent/prestart-hold.ts), and the margin kept past it for the clocks. */
const SIGNAL_EVERY_MS = 30_000
const SIGNAL_MARGIN_MS = 2_000
/** A person typing: a key every this many ms (S2-spare), so the message isn't there all at once. */
const KEY_EVERY_MS = 60
/** Turns sent at once into a fixture chat: a chat queues at most 10, so 8 leaves room. */
const BATCH = 8

interface Win { __speed: { finished: { type: string; turnId: string; outcome: string; [k: string]: unknown }[]; tasks: { at: number; ms: number }[]; seen: PerformanceObserver; prepares: number[] } }
type Finished = Win['__speed']['finished'][number]
type Marks = Record<string, number>

/**
 * Taps each page of the context for what the bench reads from it: every `turn.finished` event the chat socket brings
 * (the timing record rides on it), the wall-clock time of each `prepare` the page sends on the socket (a new chat's page
 * saying its session ahead: only that it went, never what it carried) and the main thread's long tasks (50 ms or more, the
 * browser's own threshold).
 */
const instrument = (context: BrowserContext) => context.addInitScript(() => {
  const finished: Finished[] = []
  const tasks: { at: number; ms: number }[] = []
  const seen = new PerformanceObserver(list => { for (const e of list.getEntries()) tasks.push({ at: e.startTime, ms: e.duration }) })
  seen.observe({ type: 'longtask', buffered: true })
  const prepares: number[] = []
  const w = window as unknown as Win
  w.__speed = { finished, tasks, seen, prepares }
  const Native = window.WebSocket
  window.WebSocket = class extends Native {
    override send(data: Parameters<WebSocket['send']>[0]): void {
      if (typeof data === 'string' && data.startsWith('{"type":"prepare"')) prepares.push(Date.now())
      super.send(data)
    }
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      this.addEventListener('message', (e: MessageEvent) => {
        if (typeof e.data !== 'string' || !e.data.startsWith('{')) return
        const m = JSON.parse(e.data) as { type?: string; frame?: { event?: Finished } }
        if (m.type === 'frame' && m.frame?.event?.type === 'turn.finished') finished.push(m.frame.event)
      })
    }
  }
})

/** The page's `ih:` marks by name (without the prefix), in milliseconds from its navigation start. */
const marksOf = (page: Page) => page.evaluate(() => Object.fromEntries(
  performance.getEntriesByType('mark').filter(m => m.name.startsWith('ih:')).map(m => [m.name.slice(3), m.startTime]),
) as Record<string, number>)

/** The longest main-thread task that started at or after `from`, 0 when none reached 50 ms. */
const longestTask = (page: Page, from: number) => page.evaluate(f => {
  const w = window as unknown as Win
  for (const e of w.__speed.seen.takeRecords()) w.__speed.tasks.push({ at: e.startTime, ms: e.duration })
  return Math.max(0, ...w.__speed.tasks.filter(t => t.at >= f).map(t => t.ms))
}, from)

const hasMark = (page: Page, name: string, timeout: number) =>
  page.waitForFunction(n => performance.getEntriesByName(`ih:${n}`).length > 0, name, { timeout })

/** The page has its first reads in and shows the app (the `app-ready` mark), and its composer is there. */
async function usable(page: Page): Promise<void> {
  await hasMark(page, 'app-ready', MINUTE)
  await expect(page.locator('[data-composer]').getByRole('textbox')).toBeVisible()
}

// ---------- calibration ----------

/** Timed reads of `/api/me` from the page in a row; its first connection is open already, the app has loaded. */
const EDGE_READS = 10
const edgeReads = (page: Page): Promise<number[]> => page.evaluate(async n => {
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const started = performance.now()
    const r = await fetch('/api/me', { cache: 'no-store' })
    await r.arrayBuffer()
    if (!r.ok) throw new Error(`/api/me answered ${r.status}`)
    out.push(performance.now() - started)
  }
  return out
}, EDGE_READS)

/** The data centre the page reached: only the `colo=` code leaves the page, never the rest of the trace (it carries the IP). */
const coloOf = (page: Page): Promise<string | null> => page.evaluate(async () => {
  const r = await fetch('/cdn-cgi/trace', { cache: 'no-store' })
  return r.ok ? (/^colo=([A-Z]{3})$/m.exec(await r.text())?.[1] ?? null) : null
})

/**
 * Where the first calibration test and S2 keep what they measured for the `CAL` line after S10: the run's output folder,
 * shared by every worker of the run (a failed test starts a new one) and emptied when a run starts.
 */
const calibrationFile = () => join(test.info().project.outputDir, 'speed-bench-calibration.json')

// ---------- reading what a page measured ----------

/** Every finite number under `value`, by dotted path. Only numbers are kept, so no word of the event reaches the log. */
function numbers(value: unknown, path: string, out: Record<string, number>): void {
  if (typeof value === 'number' && Number.isFinite(value)) out[path] = value
  else if (Array.isArray(value)) value.forEach((v, i) => numbers(v, `${path}.${i}`, out))
  else if (typeof value === 'object' && value !== null) for (const [k, v] of Object.entries(value)) numbers(v, path === '' ? k : `${path}.${k}`, out)
}
/**
 * The timing record a `turn.finished` event carries (`timing`, `TurnTimingSchema`: `turn_ms`, `start_ms`, `start.<step>_ms`,
 * `container.marks`, `container.sdk`, `container.tools[]`, `model_calls[]`, `unaccounted_ms`) as `record.<path>` numbers. A
 * list is read by position. None when the build carries no record; a record of another shape fails the run.
 */
function recordOf(event: Finished): Record<string, number> {
  const found: Record<string, number> = {}
  numbers(TurnTimingSchema.optional().parse(event.timing), 'record', found)
  return found
}

/** `to - from` between two marks, or nothing when either is missing. */
const between = (m: Marks, from: string, to: string): number | undefined => (m[from] === undefined || m[to] === undefined ? undefined : m[to]! - m[from]!)
const defined = (o: Record<string, number | undefined>): Record<string, number> => Object.fromEntries(Object.entries(o).filter((e): e is [string, number] => e[1] !== undefined))

// ---------- one line per scenario ----------

const round = (n: number) => Math.round(n * 10) / 10
/** Nearest rank: the smallest value with at least `p` percent of the runs at or below it. */
const percentile = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!

/**
 * One JSON line: each metric's count, p50, p95, worst run and every run's value. Numbers, names and fixed notes only.
 * `sends`: the scenario sends turns, so a line without `record.` numbers says the build sent no timing record.
 */
function report(scenario: string, what: string, runs: Record<string, number>[], notes: string[], sends = false, extra: Record<string, unknown> = {}): void {
  const names = [...new Set(runs.flatMap(r => Object.keys(r)))].sort()
  const metrics = Object.fromEntries(names.map(name => {
    const values = runs.flatMap(r => (r[name] === undefined ? [] : [r[name]!]))
    const sorted = [...values].sort((a, b) => a - b)
    return [name, { n: values.length, p50: round(percentile(sorted, 50)), p95: round(percentile(sorted, 95)), worst: round(sorted.at(-1)!), values: values.map(round) }]
  }))
  const hasRecord = names.some(n => n.startsWith('record.'))
  // How the turns that could take a kept process went, so a scenario whose turns quietly start fresh shows.
  const n = (f: (r: Record<string, number>) => boolean) => runs.filter(f).length
  const kept = runs.some(r => r.kept_turn !== undefined)
    ? {
        kept: n(r => r.kept_turn === 1 && r.reconnects === 0),
        reconnected: n(r => r.kept_turn === 1 && (r.reconnects ?? 0) > 0),
        went_fresh: n(r => (r.fresh_why ?? -1) >= 0),
        fresh_why: Object.fromEntries(KEPT_FRESH_WHYS.map((w, i) => [w, n(r => r.fresh_why === i)])),
      }
    : undefined
  // What became of each run's `prepare` and why it took no spare, counted by code (a code no run had isn't listed).
  const tally = (key: 'prestart' | 'spare_why', names: readonly string[]) => Object.fromEntries(names.flatMap((w, i) => (n(r => r[key] === i) > 0 ? [[w, n(r => r[key] === i)]] : [])))
  const spare = runs.some(r => r.prestart !== undefined || r.spare_why !== undefined)
    ? { prestart: tally('prestart', PRESTART_NOTES), spare_why: tally('spare_why', SPARE_WHYS), spare_taken: n(r => r.spare_taken === 1) }
    : undefined
  console.log(JSON.stringify({ speedBench: 1, scenario, what, runs: runs.length, metrics, ...(kept === undefined ? {} : { kept }), ...(spare === undefined ? {} : { spare }), ...extra, notes: hasRecord || !sends ? notes : [...notes, 'the turn.finished event carried no timing record in this build'] }))
}

// ---------- sending a message in a page ----------

interface Turn { marks: Marks; finished: Finished }

/**
 * Picks the composer's "Fast" model (Sonnet), as a person would in the model menu. The scripted model answers only the
 * harness model (scripted-model/scenarios.ts `mainLoop`), and the composer's default is Opus: a page send on the default
 * is a scripted-model miss, which the turn reports as `failed` `sdk_error` (the same pick as real/socket-csp.spec.ts).
 */
async function pickFast(page: Page): Promise<void> {
  const menu = page.locator('[data-composer]').getByRole('button', { name: /^Model:/ })
  await expect(menu).toBeVisible()
  if ((await menu.getAttribute('aria-label')) === 'Model: Fast') return
  await menu.click()
  await page.getByRole('menuitemradio', { name: /^Fast/ }).click()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveAttribute('aria-label', 'Model: Fast')
}

/**
 * Why a turn ended as it did, for a failure message: its outcome, its reason, its timing record's numbers (a session that
 * ended without its end event among them, as `record.container.exit.*`), each server down when the run's tools didn't
 * connect with its status (`record.mcp_down.<server>`), how the SDK ended the query (`record.sdk_end.*`: its result's
 * kind, and each API retry and error as `at:status:kind`), the session store's checkpoint end and failed calls
 * (`record.store.*`, each failure as `op:at:ms:status`) and, for a turn the server ended itself, the record's `ended_by` code. `record: none` when the event carried no record. Never text, names or ids (the event's other
 * fields are left out).
 */
function diagnosis(e: { outcome?: unknown; reason?: unknown; timing?: unknown }): string {
  const found: Record<string, number> = {}
  numbers(e.timing, 'record', found)
  const endedBy = (e.timing as { ended_by?: unknown } | undefined)?.ended_by
  const down = (e.timing as { container?: { mcp_down?: unknown } } | undefined)?.container?.mcp_down
  const servers = down === undefined ? [] : McpDown.parse(down).servers.map(s => [`record.mcp_down.${s.server}`, s.status])
  const rawEnd = (e.timing as { container?: { sdk_end?: unknown } } | undefined)?.container?.sdk_end
  const end = rawEnd === undefined ? undefined : SdkEnd.parse(rawEnd)
  const codes = (l: SdkEnd['retries']) => l.map(x => `${x.at}:${x.status ?? 'none'}:${x.error}`)
  const rawStore = (e.timing as { container?: { store?: unknown } } | undefined)?.container?.store
  const store = rawStore === undefined ? undefined : StoreCalls.parse(rawStore)
  const storeCodes = store === undefined ? {} : {
    'record.store.checkpoint': store.checkpoint ?? 'none',
    'record.store.failed': store.failed.map(f => `${f.op}:${f.at}:${f.ms}:${f.status ?? 'none'}`),
  }
  const sdkEnd = end === undefined ? {} : {
    'record.sdk_end.result': end.result ?? 'none', 'record.sdk_end.is_error': end.is_error ?? null,
    'record.sdk_end.retries': codes(end.retries), 'record.sdk_end.errors': codes(end.errors),
  }
  return JSON.stringify({
    outcome: e.outcome, reason: e.reason ?? null, ...(e.timing === undefined ? { record: 'none' } : {}),
    ...(typeof endedBy === 'string' ? { 'record.ended_by': TurnTimingSchema.shape.ended_by.parse(endedBy) } : {}),
    ...Object.fromEntries(servers), ...sdkEnd, ...storeCodes, ...found,
  })
}

/**
 * Puts `text` into the open chat's composer on the Fast model (`typed`: key by key, `KEY_EVERY_MS` apart, as a person
 * writes it; else all at once), sends it and waits for the turn to end and its last word to be on screen.
 */
async function sendAndWait(page: Page, text: string, timeout: number, typed = false): Promise<Turn> {
  const composer = page.locator('[data-composer]')
  const before = await page.evaluate(() => (window as unknown as Win).__speed.finished.length)
  await pickFast(page)
  if (typed) await composer.getByRole('textbox').pressSequentially(text, { delay: KEY_EVERY_MS })
  else await composer.getByRole('textbox').fill(text)
  const sendButton = composer.locator('[data-composer-send][aria-label="Send"]')
  await expect(sendButton).toBeEnabled()
  await sendButton.click()
  await page.waitForFunction(n => (window as unknown as Win).__speed.finished.length > n, before, { timeout })
  const finished = await page.evaluate(() => (window as unknown as Win).__speed.finished.at(-1)!)
  expect(finished.outcome, `the turn's outcome: ${diagnosis(finished)}`).toBe('done')
  // The words are painted a frame or a reveal step after the event: a mark the page sets, so a state to wait for.
  await hasMark(page, 'last-word', 10_000)
  return { marks: await marksOf(page), finished }
}

/**
 * What a send's marks say, from the click, plus the timing record. `spare_taken` is 1 when the turn took a session process
 * started ahead (the record's `container.spare`, `SESSION_PRESTART`), else 0; `spare_wait_ms` is how long its start waited
 * for that process still being set up (the container's `spare_wait` mark, 0 when it didn't wait); a build whose record has
 * no container says neither. `prestart` and `spare_why` are the record's two words on a chat's first turn (what became of
 * the page's signal at the Worker, and why the runner took no spare), as their places in `PRESTART_NOTES` and `SPARE_WHYS`.
 */
function sendMetrics(t: Turn): Record<string, number> {
  const from = (name: string) => (t.marks.send === undefined || t.marks[name] === undefined ? undefined : t.marks[name]! - t.marks.send)
  const timing = TurnTimingSchema.optional().parse(t.finished.timing)
  const container = timing?.container
  return {
    ...(timing?.prestart === undefined ? {} : { prestart: PRESTART_NOTES.indexOf(timing.prestart) }),
    ...(container?.spare_why === undefined ? {} : { spare_why: SPARE_WHYS.indexOf(container.spare_why) }),
    ...defined({ send_ack_ms: from('send-ack'), first_frame_ms: from('first-frame'), badge_live_ms: from('badge-live'), first_words_ms: from('first-words'), last_word_ms: from('last-word') }),
    ...(container === undefined ? {} : {
      spare_taken: container.spare === true ? 1 : 0,
      spare_wait_ms: container.marks.spare_wait ?? 0,
      // A kept process took the turn: no spare, and no skills written (a process of its own writes them).
      kept_turn: container.spare !== true && container.marks.skills_write === undefined ? 1 : 0,
      reconnects: container.reconnects ?? 0,
      // The chat's kept process was ended for its tool lists: its code's place in KEPT_FRESH_WHYS, -1 when it wasn't.
      fresh_why: container.tools_removed === undefined ? -1 : KEPT_FRESH_WHYS.indexOf(container.tools_removed),
    }),
    ...recordOf(t.finished),
  }
}

/** The chat the page is on, from its address (`#/chats/<id>`). */
const chatIdOf = async (page: Page) => decodeURIComponent((await page.evaluate(() => location.hash)).split('/')[2] ?? '')

async function deleteChats(request: APIRequestContext, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 50) expect((await call(request, dana, 'POST', '/api/chats/delete', { json: { ids: ids.slice(i, i + 50) } })).status).toBe(200)
}

/** When a page of the bench last opened (wall clock): a new chat's page signals on open, which starts the server's 30 s. */
let lastPageAt = 0

/** A page of its own in the (signed-in) context, closed when `run` ends: every run starts from a fresh load of the app. */
async function withPage<T>(context: BrowserContext, hash: string, run: (page: Page) => Promise<T>): Promise<T> {
  await signInAs(context, 'dana')
  const page = await context.newPage()
  try {
    await open(page, 'dana', hash)
    lastPageAt = Date.now()
    return await run(page)
  } finally { await page.close() }
}

// ---------- containers ----------

/**
 * Stops every container, then polls until none is running. The control (route 67) destroys a running container and says
 * whether there was one, so a pass that finds none anywhere is the state read, not a wait.
 */
async function stopRunners(request: APIRequestContext): Promise<void> {
  await expect.poll(async () => {
    let anyRunning = false
    for (let i = 0; i < 64; i++) {
      const r = await call(request, actor('release'), 'POST', '/api/ops/alarm', { json: { action: 'killRunner', runner: `runner-${i}` } })
      if (r.status === 404) return anyRunning
      expect(r.status, r.text).toBe(200)
      anyRunning ||= (r.json as { killed: boolean }).killed
    }
    throw new Error('route 67 never answered 404 for a runner up to runner-63')
  }, { timeout: 2 * MINUTE, intervals: [2000], message: 'no container is running' }).toBe(false)
}

type ChatEvent = { type: string; turnId?: string; outcome?: string; reason?: string; why?: string; code?: string; timing?: unknown }

/**
 * Sends `texts` into the chat through the API, one after another (the chat queues them), and waits on the chat socket
 * until each turn has ended, then holds each to `done`. A failure says how every turn ended and which notices the run
 * sent: outcomes, reasons, codes and timing numbers only. The wait ends early when a turn ends any other way.
 */
async function sendAll(request: APIRequestContext, chatId: string, texts: string[], timeout: number, what = 'the turns'): Promise<void> {
  const tab = await Tab.open(dana)
  try {
    const sent: Sent[] = []
    for (const text of texts) sent.push(await send(request, dana, chatId, text))
    for (const runId of new Set(sent.map(s => s.runId))) tab.attach(runId, 0)
    const events = () => tab.frames().map(f => f.event as ChatEvent)
    const endOf = (turnId: string) => events().find(e => (e.type === 'turn.finished' || e.type === 'turn.cancelled') && e.turnId === turnId)
    const report = () => JSON.stringify({
      what, sent: sent.length, positions: sent.map(s => s.position),
      ends: sent.map(s => { const e = endOf(s.turnId); return e === undefined ? 'none' : e.type === 'turn.cancelled' ? { cancelled: e.why } : JSON.parse(diagnosis(e)) }),
      notices: events().filter(e => e.type === 'notice').map(e => e.code),
      closed: tab.closed?.code ?? null,
    })
    try {
      await tab.until(() => sent.every(s => endOf(s.turnId) !== undefined) || sent.some(s => { const e = endOf(s.turnId); return e !== undefined && e.outcome !== 'done' }), `${what} to end`, timeout)
    } catch (e) { throw new Error(`${(e as Error).message}: ${report()}`) }
    expect(sent.every(s => endOf(s.turnId)?.outcome === 'done'), `every turn ended done: ${report()}`).toBe(true)
  } finally { tab.close() }
}

/** One turn through the API in a chat of its own: the container is up and the model path is warm when it returns. */
async function warmUp(request: APIRequestContext): Promise<void> {
  const id = await createChat(request, dana, undefined, 'Speed bench warm-up')
  try {
    await sendAll(request, id, ['scenario:hello warm up'], 5 * MINUTE)
  } finally { await deleteChats(request, [id]) }
}

// ---------- fixture chats (built by this spec, through the API) ----------

interface Fixture { id: string; title: string }
/** By name, so a later scenario reuses the chat an earlier one built. Only ids and titles: a request context lives one test. */
const fixtures = new Map<string, Fixture>()

/** Every stored message of the chat that isn't an event line, read page by page. */
async function storedMessages(request: APIRequestContext, id: string): Promise<number> {
  let cursor: string | null = null
  let count = 0
  do {
    const r = await call(request, dana, 'GET', `/api/chats/${id}${cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`}`)
    expect(r.status, r.text).toBe(200)
    count += (r.json.messages as { role: string }[]).filter(m => m.role !== 'event').length
    cursor = r.json.nextCursor as string | null
  } while (cursor !== null)
  return count
}

/**
 * How a fixture chat's turns are played: `hello` stores 2 messages a turn (the question, a one-line answer);
 * `speed-long-answer` stores 20 (the question, an answer in 19 text blocks), so a long chat needs few turns.
 */
const PLAYS = { hello: 2, 'speed-long-answer': 20 } as const

/** A chat of `turns` turns of `play`, made last so it leads the sidebar's Recent chats. */
async function fixture(request: APIRequestContext, name: string, turns: number, play: keyof typeof PLAYS = 'hello'): Promise<Fixture> {
  const had = fixtures.get(name)
  if (had) return had
  const title = `Speed bench ${name} ${randomUUID().slice(0, 8)}`
  const id = await createChat(request, dana, undefined, title)
  for (let done = 0; done < turns; done += BATCH) {
    await sendAll(request, id, Array.from({ length: Math.min(BATCH, turns - done) }, () => `scenario:${play} a line for the bench`), 5 * MINUTE, `the ${name} chat, turns from ${done + 1}`)
  }
  // A turn's rows reach the history store just after its end event (the flush follows it), so this polls the stored count.
  const messages = turns * PLAYS[play]
  await expect.poll(() => storedMessages(request, id), { timeout: MINUTE, message: `the ${name} chat holds ${messages} messages` }).toBeGreaterThanOrEqual(messages)
  const made = { id, title }
  fixtures.set(name, made)
  return made
}

/** Clicks the chat's row in the sidebar and waits for its history to be on screen (the `chat-painted` mark). */
async function openFromSidebar(page: Page, title: string): Promise<void> {
  const row = page.getByRole('group', { name: 'Recent chats' }).getByText(title, { exact: true })
  await row.click()
  await hasMark(page, 'chat-painted', MINUTE)
  await expect(page.locator('[data-chat-msg]').last()).toBeVisible()
}

/** What the chat-open marks say: the click to the history painted, and the longest task in between. */
async function openMetrics(page: Page): Promise<Record<string, number>> {
  const m = await marksOf(page)
  return defined({ open_to_painted_ms: between(m, 'chat-open', 'chat-painted'), longest_task_ms: m['chat-open'] === undefined ? undefined : await longestTask(page, m['chat-open']) })
}

// ---------- S1 to S4: sending ----------

/**
 * The brand's Slack connected and Shopify active, as e2e/ship/connectors.spec.ts makes them: `speed-tools` calls their
 * tools, and on a fresh deployment neither is connected (the call is refused and the scripted model's next turn misses).
 */
async function connectorsReady(request: APIRequestContext): Promise<void> {
  if (!slackShown(await readTools(request))) expect((await connectSlack(request)).location, 'Slack connected for the bench').toBe(CONNECTED_LOCATION)
  const read = await hubCall(request, 'callTool', 'orders_search', { first: 1 })
  expect(read.ok, `the store answers a read: ${read.error?.code ?? 'no code'}`).toBe(true)
  expect((await readTools(request)).connected, 'Shopify shows as connected').toContain('shopify')
}

const SEND_NOTE = 'badge_live_ms is the status line\'s first state painted (Starting, once the server took the send); first_words_ms is the first word written live, painted'
const SPARE_NOTE = 'the page says the new chat ahead as a real one does (once its socket is open, and on the first key); the server takes one such signal per 30 s per person. S2-spare waits that out between runs; S2-fresh does not. spare_taken and spare_wait_ms (how long the first start waited on the spare still being set up) are per run, and `spare` counts what became of each signal (prestart) and why no spare was taken (spare_why)'

/**
 * The brand's default model is Fast, as e2e/api/questions.spec.ts makes it (an Admin writes it; left Fast): the scripted
 * model answers only Fast, and a new chat's page says its session ahead with the default, so a spare it starts can be
 * taken only when the default is the model the bench sends with.
 */
async function ensureFastDefault(request: APIRequestContext): Promise<void> {
  const read = async () => {
    const r = await call(request, dana, 'GET', '/api/settings/technical')
    expect(r.status, r.text).toBe(200)
    return (r.json.items as { key: string; value?: unknown }[]).find(i => i.key === 'g:mode')?.value
  }
  if ((await read()) !== 'Fast') {
    const put = await putSetting(request, actor('admin'), 'technical', 'g:mode', 'Fast')
    expect(put.status, `setting the default model to Fast: ${put.text}`).toBe(200)
  }
  expect(await read(), 'the default model reads back as Fast').toBe('Fast')
}

/**
 * Waits until the server's one-signal-per-person-per-30-s window, counted from the last page the bench opened (whose signal
 * may have counted), is over: the limit is the server's clock, so this is a wait on that window and there is no state to
 * poll instead. A run that starts inside it would have its signal dropped, which is S2-fresh's case, not S2-spare's.
 */
const untilSignalCounts = () => expect.poll(() => Date.now() - lastPageAt, { timeout: 2 * SIGNAL_EVERY_MS, intervals: [1000], message: "the server's one-signal-per-30-s window is over" }).toBeGreaterThan(SIGNAL_EVERY_MS + SIGNAL_MARGIN_MS)

/** The page has sent its `prepare` on the socket (it opens after the app's first reads): its wall-clock time. */
const signalSent = async (page: Page): Promise<number> => {
  await page.waitForFunction(() => (window as unknown as Win).__speed.prepares.length > 0, undefined, { timeout: MINUTE })
  return page.evaluate(() => (window as unknown as Win).__speed.prepares[0]!)
}

test('CAL before S1: edge reads and the data centre', async ({ context }) => {
  test.skip(!asked, NOT_ASKED)
  await withPage(context, '#/today', async page => {
    await hasMark(page, 'app-ready', MINUTE)
    const colo = await coloOf(page)
    startCalibration(calibrationFile(), { colo, edge: await edgeReads(page) })
  })
})

test('S1 first send after the containers stopped', async ({ context, request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(45 * MINUTE)
  await instrument(context)
  const ids: string[] = []
  try {
    const runs: Record<string, number>[] = []
    for (let i = 0; i < COLD_RUNS; i++) {
      await withPage(context, '#/chats/new', async page => {
        await usable(page)
        await stopRunners(request)
        const turn = await sendAndWait(page, `scenario:hello cold ${i}`, 8 * MINUTE)
        ids.push(await chatIdOf(page))
        runs.push(sendMetrics(turn))
      })
    }
    report('S1', 'first send after the containers stopped, short answer', runs, [SEND_NOTE, 'the containers were stopped and polled until none ran, in place of waiting 10 idle minutes'], true)
  } finally { await deleteChats(request, ids) }
})

test('S2 warm send in a new chat, short answer', async ({ context, request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(30 * MINUTE)
  await instrument(context)
  const ids: string[] = []
  const diffs: string[] = []
  const send = async (page: Page, text: string, typed: boolean) => {
    const turn = await sendAndWait(page, text, 3 * MINUTE, typed)
    ids.push(await chatIdOf(page))
    const container = TurnTimingSchema.optional().parse(turn.finished.timing)?.container
    if (container?.launch_differs !== undefined) diffs.push(container.launch_differs)
    return sendMetrics(turn)
  }
  const counted = (list: string[]) => ({ launch_differs: Object.fromEntries([...new Set(list)].map(d => [d, list.filter(x => x === d).length])) })
  try {
    await ensureFastDefault(request)
    await warmUp(request)
    // S2-spare: a person opens a new chat, the page says its session ahead, they type and send. One run per 30 s, so each
    // run's signal counts; each waits for its page's signal to have gone out before the first key.
    const spaced: Record<string, number>[] = []
    for (let i = 0; i < SPARE_RUNS; i++) {
      await untilSignalCounts()
      await withPage(context, '#/chats/new', async page => {
        await usable(page)
        await signalSent(page)
        spaced.push(await send(page, `scenario:hello spaced ${i}`, true))
      })
    }
    report('S2-spare', 'warm send in a new chat, short answer, a person who opens the page, waits for its signal and types (one run per 30 s)', spaced, [SEND_NOTE, SPARE_NOTE, `typed a key every ${KEY_EVERY_MS} ms after the page's own signal went out`], true, counted(diffs))
    // S2-fresh: back to back, each sent at once: the signals after the first mostly fall inside the 30 s, the rest race the send.
    diffs.length = 0
    const fresh: Record<string, number>[] = []
    for (let i = 0; i < RUNS; i++) {
      await withPage(context, '#/chats/new', async page => {
        await usable(page)
        fresh.push(await send(page, `scenario:hello warm ${i}`, false))
      })
    }
    keepFacts(calibrationFile(), [...spaced, ...fresh])
    report('S2-fresh', 'warm send in a new chat, short answer, runs back to back and sent at once', fresh, [SEND_NOTE, SPARE_NOTE], true, counted(diffs))
  } finally { await deleteChats(request, ids) }
})

test('S3 follow-up in the same chat, right after an answer', async ({ context, request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(45 * MINUTE)
  await instrument(context)
  const ids: string[] = []
  try {
    await warmUp(request)
    const runs: Record<string, number>[] = []
    for (let i = 0; i < RUNS; i++) {
      await withPage(context, '#/chats/new', async page => {
        await usable(page)
        await sendAndWait(page, `scenario:hello first ${i}`, 3 * MINUTE)
        ids.push(await chatIdOf(page))
        runs.push(sendMetrics(await sendAndWait(page, `scenario:hello follow-up ${i}`, 3 * MINUTE)))
      })
    }
    report('S3', 'follow-up in the same chat, right after an answer (inside a minute)', runs, [SEND_NOTE], true)
  } finally { await deleteChats(request, ids) }
})

test('S4 tool-heavy turn: three connected reads and one file made', async ({ context, request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(60 * MINUTE)
  await instrument(context)
  const ids: string[] = []
  try {
    await connectorsReady(request)
    await warmUp(request)
    const runs: Record<string, number>[] = []
    for (let i = 0; i < RUNS; i++) {
      await withPage(context, '#/chats/new', async page => {
        await usable(page)
        const turn = await sendAndWait(page, `scenario:speed-tools supplier delays and a table ${i}`, 5 * MINUTE)
        ids.push(await chatIdOf(page))
        runs.push(sendMetrics(turn))
      })
    }
    report('S4', 'tool-heavy turn: three connected reads and one file made', runs, [SEND_NOTE, 'our overhead per tool call is the timing record\'s tool entries: record.container.tools.<n>.ms and .audit_ms'], true)
  } finally { await deleteChats(request, ids) }
})

// ---------- S5 to S7: opening chats ----------

test('S5 open a chat of 20 messages from the sidebar', async ({ context, request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(30 * MINUTE)
  await instrument(context)
  const chat = await fixture(request, '20 messages', 10)
  const runs: Record<string, number>[] = []
  for (let i = 0; i < RUNS; i++) {
    await withPage(context, '#/today', async page => {
      await hasMark(page, 'app-ready', MINUTE)
      await openFromSidebar(page, chat.title)
      runs.push(await openMetrics(page))
    })
  }
  report('S5', 'open a chat of 20 messages from the sidebar', runs, [])
})

test('S6 switch back to a chat already seen in this tab', async ({ context, request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(30 * MINUTE)
  await instrument(context)
  const chat = await fixture(request, '20 messages', 10)
  const other = await fixture(request, '2 messages', 1)
  const runs: Record<string, number>[] = []
  for (let i = 0; i < RUNS; i++) {
    await withPage(context, '#/today', async page => {
      await hasMark(page, 'app-ready', MINUTE)
      await openFromSidebar(page, chat.title)
      await openFromSidebar(page, other.title)
      await openFromSidebar(page, chat.title)
      runs.push(await openMetrics(page))
    })
  }
  report('S6', 'switch back to a chat already seen in this tab', runs, [])
})

test('S7 open a chat of 500 messages, then load every earlier page', async ({ context, request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(90 * MINUTE)
  await instrument(context)
  // 25 turns of 20 messages: a chat's turns slow down as its stored session grows (every turn loads and saves it whole,
  // one stored part at a time), so 250 one-line turns don't fit a run. See the scenario's note in the report.
  const chat = await fixture(request, '500 messages', 25, 'speed-long-answer')
  const runs: Record<string, number>[] = []
  for (let i = 0; i < RUNS; i++) {
    await withPage(context, '#/today', async page => {
      await hasMark(page, 'app-ready', MINUTE)
      await openFromSidebar(page, chat.title)
      const opened = await openMetrics(page)
      // Every earlier page: the button that asks for the next one, until there is none. Each click waits for rows to arrive.
      const more = page.getByRole('button', { name: 'Show earlier messages' })
      const rows = page.locator('[data-chat-msg]')
      const startedAt = await page.evaluate(() => performance.now())
      let pages = 0
      while (await more.isVisible()) {
        const had = await rows.count()
        await more.click()
        await expect.poll(() => rows.count(), { timeout: MINUTE, message: 'earlier messages arrived' }).toBeGreaterThan(had)
        pages++
      }
      const loadedMs = (await page.evaluate(() => performance.now())) - startedAt
      const m = await marksOf(page)
      runs.push({ ...opened, load_earlier_ms: loadedMs, earlier_pages: pages, longest_task_open_and_load_ms: m['chat-open'] === undefined ? 0 : await longestTask(page, m['chat-open']) })
    })
  }
  report('S7', 'open a chat of 500 messages, then load every earlier page', runs, [
    'earlier pages are asked for with the "Show earlier messages" button, one click per page',
    'the chat is 25 questions each answered in 19 text blocks (500 stored messages), not 250 one-line pairs: a 250-turn chat could not be built on this code',
  ])
})

// ---------- S8 to S10: loading and moving about ----------

/** A first read of the app in `context`, from `#/today` to the `app-ready` mark: the marks and the longest task. */
async function loadOnce(context: BrowserContext): Promise<Record<string, number>> {
  const page = await context.newPage()
  try {
    await open(page, 'dana', '#/today')
    await hasMark(page, 'app-ready', MINUTE)
    const m = await marksOf(page)
    return defined({ app_shell_ms: m['app-shell'], app_ready_ms: m['app-ready'], longest_task_ms: await longestTask(page, 0) })
  } finally { await page.close() }
}

test('S8 first load with an empty cache', async ({ browser }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(30 * MINUTE)
  const runs: Record<string, number>[] = []
  for (let i = 0; i < RUNS; i++) {
    // A context of its own each run: no HTTP cache, no storage.
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    try {
      await instrument(context)
      await signInAs(context, 'dana')
      runs.push(await loadOnce(context))
    } finally { await context.close() }
  }
  report('S8', 'first load with an empty cache', runs, ['app_ready_ms is the shell on screen with every first read settled, from navigation start'])
})

test('S9 repeat load with a warm cache', async ({ context }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(30 * MINUTE)
  await instrument(context)
  await signInAs(context, 'dana')
  // The first load fills the context's cache and isn't counted.
  await loadOnce(context)
  const runs: Record<string, number>[] = []
  for (let i = 0; i < RUNS; i++) {
    await signInAs(context, 'dana')
    runs.push(await loadOnce(context))
  }
  report('S9', 'repeat load with a warm cache', runs, ['app_ready_ms is the shell on screen with every first read settled, from navigation start'])
})

test('S10 page navigation: chat to Routines to Settings and back to the chat', async ({ context, request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(30 * MINUTE)
  await instrument(context)
  const chat = await fixture(request, '2 messages', 1)
  const runs: Record<string, number>[] = []
  try {
    for (let i = 0; i < RUNS; i++) {
      await withPage(context, '#/today', async page => {
        await hasMark(page, 'app-ready', MINUTE)
        await openFromSidebar(page, chat.title)
        const step = async (name: string, start: string, end: string, go: () => Promise<unknown>) => {
          await go()
          await hasMark(page, end, MINUTE)
          const m = await marksOf(page)
          return defined({ [`${name}_ms`]: between(m, start, end), [`${name}_longest_task_ms`]: m[start] === undefined ? undefined : await longestTask(page, m[start]) })
        }
        const routines = await step('to_routines', 'nav-start', 'nav-painted', () => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Routines' }).click())
        // Settings by its address, as a link or Back would reach it: the account menu adds only its own click.
        const settings = await step('to_settings', 'nav-start', 'nav-painted', () => page.evaluate(() => { location.hash = '#/settings/you-general' }))
        const back = await step('back_to_chat', 'chat-open', 'chat-painted', () => page.getByRole('group', { name: 'Recent chats' }).getByText(chat.title, { exact: true }).click())
        runs.push({ ...routines, ...settings, ...back })
      })
    }
    report('S10', 'page navigation: chat to Routines to Settings and back to the chat', runs, ['Settings is entered by its address, not through the account menu'])
  } finally {
    await deleteChats(request, [...fixtures.values()].map(f => f.id))
    fixtures.clear()
  }
})

// ---------- calibration line ----------

test('CAL after S10: the calibration line', async ({ context }) => {
  test.skip(!asked, NOT_ASKED)
  const after = await withPage(context, '#/today', async page => {
    await hasMark(page, 'app-ready', MINUTE)
    return { colo: await coloOf(page), edge: await edgeReads(page) }
  })
  console.log(JSON.stringify(calibrationLine(readCalibration(calibrationFile()), after)))
})
