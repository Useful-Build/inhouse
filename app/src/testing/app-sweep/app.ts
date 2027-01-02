// The whole product app in jsdom, over a server made of schemas: the real App, store and HTTP client; only `fetch`, the
// socket and time are the sweep's. Every page opens in a fresh module graph, as a reload does, so nothing an earlier page
// kept (a module's cache, the store, a timer) is seen by the next. Time moves only when `still` moves it, so a slow
// machine sees what a fast one does.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { vi } from 'vitest'
import type { Answer } from '../../agent/http/transport'
import { NOW_MS } from './answers'
import type { Server } from './promises'

const saved = new Map<string, string>()
/** The browser parts jsdom has none of. Nothing here draws, so sizes are zero and nothing is ever in view. */
export function stubBrowser(): void {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v) }, removeItem: (k: string) => { saved.delete(k) },
  })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  Element.prototype.scrollTo = () => {}
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
}

/** One GET the app made: its path, and which schema (a key of `ANSWERS`) the client reads its answer with. */
export interface Read { path: string; schema: Answer }
/** What becomes of a read: answered, `held` (no answer until `Look.settle` asks again) or `failed` (500). */
export type Fate = 'answered' | 'held' | 'failed'

/** The writes a page may make with nobody pressing anything: opening a task marks it read. */
const SENT_BY_ITSELF = /^POST \/api\/chats\/[^/]+\/opened$/
/** The file reads a page may make the same way: a chart is drawn from its file's own text. No other file is read unasked. */
const chartReads = (server: Server) => server('/api/library?limit=100', 'libraryPage').items.filter(f => f.chart).map(f => `GET /api/library/${encodeURIComponent(f.id)}/download`)
/** More requests than any page makes to open. */
const MOST_ASKED = 80
/** The page's time in one turn of `still`. */
const TURN_MS = 50
/** What a page can wait on. React's own scheduling and the test runner's stay real. */
const TIME = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'Date'] as const

export interface Page {
  /** The page's words, a line each: what a person reads and what a screen reader says. Icons are left out. */
  lines: string[]
  reads: Read[]
  /** What went wrong while it opened: a crash, an error logged, a request that isn't a read. */
  problems: string[]
}

/** An icon draws by its ligature, so its text is its name, not words. */
const NOT_WORDS = 'style, script, svg, .ms'
/** Every line of words under `root`: each text, label, title, placeholder and field value on its own line. */
function wordsOf(root: ParentNode): string[] {
  const out: string[] = []
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: n => (n instanceof Element && n.matches(NOT_WORDS) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const texts = n instanceof Element ? ['aria-label', 'title', 'placeholder', 'alt', 'value'].map(a => n.getAttribute(a)) : [n.textContent]
    for (const t of texts) if (t !== null && t.trim() !== '') out.push(t.trim())
  }
  return out
}

/** An open page, for a test that does something on it. */
export interface Look {
  lines: () => string[]
  /** Asks again what becomes of every read still held, and waits until the page is still. */
  settle: () => Promise<void>
}

/** Opens the app at `hash` over `server`, waits until it is still, hands it to `look`, and closes it. */
export async function openApp(hash: string, server: Server, fate: (r: Read) => Fate = () => 'answered', look?: (at: Look) => Promise<void>): Promise<Page> {
  vi.useFakeTimers({ now: NOW_MS, toFake: TIME.filter(t => t in globalThis) })
  vi.resetModules()
  saved.clear()
  history.replaceState(null, '', hash)
  const reads: Read[] = []
  const problems: string[] = []
  // What the app's modules listen to for as long as the tab is open: an opening ends where a tab would close.
  const listeners: (() => void)[] = []
  const listening = [window, document].map(target => {
    const [add, remove] = [target.addEventListener.bind(target), target.removeEventListener.bind(target)]
    return vi.spyOn(target, 'addEventListener').mockImplementation((...a: [string, EventListenerOrEventListenerObject, (boolean | AddEventListenerOptions)?]) => { add(...a); listeners.push(() => { remove(...a) }) })
  })
  const { Transport } = await import('../../agent/http/transport')
  const { HttpAgent } = await import('../../agent/http/client')
  const schemas = new Map<string, Answer>()
  let asked = 0
  let held: (() => void)[] = []
  const answerTo = (read: Read): Promise<Response> => {
    const now = fate(read)
    if (now === 'held') return new Promise(done => { held.push(() => { done(answerTo(read)) }) })
    return Promise.resolve(now === 'failed' ? new Response('', { status: 500 }) : new Response(JSON.stringify(server(read.path, read.schema))))
  }
  const call = Transport.prototype.call
  Transport.prototype.call = function (c) { if (c.method === 'GET') schemas.set(c.path, c.schema); return call.call(this, c) as never }
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = String(input)
    const schema = schemas.get(path)
    const method = init?.method ?? 'GET'
    if (method !== 'GET' || schema === undefined) {
      if (!SENT_BY_ITSELF.test(`${method} ${path}`) && !chartReads(server).includes(`${method} ${path}`)) problems.push(`the page sent ${method} ${path} by itself`)
      return Promise.resolve(new Response('', { status: 404 }))
    }
    const read = { path, schema }
    if (!reads.some(r => r.path === path)) reads.push(read)
    // A page that asks without end would hang the run: from here on nobody answers it, and it's told as what it is.
    if (++asked > MOST_ASKED) {
      if (asked === MOST_ASKED + 1) problems.push(`the page asked ${MOST_ASKED} times and went on: ${reads.slice(-3).map(r => r.path).join(', ')}`)
      return new Promise(() => {})
    }
    return answerTo(read)
  }
  const agent = new HttpAgent({ fetch, now: () => NOW_MS, openSocket: () => ({ onopen: null, onmessage: null, onclose: null, send() {}, close() {} }) })
  // The product's own entry (`@client`, client.product.ts), with this page's server and the sweep's clock behind it.
  const { default: product } = await vi.importActual<typeof import('../../agent/client.product')>('../../agent/client.product')
  vi.doMock('@client', () => ({ default: { ...product, agent, now: () => NOW_MS, timeZone: () => 'America/New_York' } }))
  const error = vi.spyOn(console, 'error').mockImplementation((...a) => { problems.push(a.map(String).join(' ').slice(0, 600)) })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const onError = (e: ErrorEvent) => { problems.push(`uncaught: ${e.message}`) }
  window.addEventListener('error', onError)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    const { TooltipProvider } = await import('@/components/ui/tooltip')
    const { default: App } = await import('../../App')
    await act(async () => { root.render(createElement(TooltipProvider, null, createElement(App))) })
    await still()
    // The app sends a link it can't open to another page: the sweep would then look at that one.
    if (location.hash !== hash) problems.push(`the link ${hash} opened ${location.hash} instead`)
    if (look) await look({ lines: () => wordsOf(document.body), settle: async () => { const go = held; held = []; go.forEach(f => { f() }); await still() } })
    if (reads.length === 0) throw new Error("the app never asked the sweep's server, so this proves nothing: fix src/testing/app-sweep/app.ts")
    return { lines: wordsOf(document.body), reads, problems }
  } finally {
    // What closing leaves for a moment later (a dialog gives the focus back), and a chunk still on its way, would land in the next page.
    await act(async () => { root.unmount(); await vi.dynamicImportSettled(); await vi.advanceTimersByTimeAsync(TURN_MS) })
    vi.useRealTimers()
    host.remove()
    document.body.replaceChildren()
    listeners.forEach(end => { end() })
    for (const spy of [...listening, error, warn]) spy.mockRestore()
  }
}

/** Waits until nothing on the page has changed for three turns. A page that never settles is a failure, not a pass. */
export async function still(): Promise<void> {
  const watch = new MutationObserver(() => undefined)
  watch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
  try {
    for (let turns = 0, same = 0; same < 3; turns++) {
      if (turns > 200) throw new Error('the page never came to rest')
      // A page's own chunk first: its fallback is still too.
      await act(async () => { await vi.dynamicImportSettled(); await vi.advanceTimersByTimeAsync(TURN_MS) })
      same = watch.takeRecords().length === 0 ? same + 1 : 0
    }
  } finally { watch.disconnect() }
}
