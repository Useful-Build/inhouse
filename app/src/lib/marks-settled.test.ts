// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// `settled` (marks.ts, its watcher in settle-watch.ts): the mark is the time of the watched part's last change, once it
// painted and then stayed still.
import { SETTLE_GIVE_UP_MS, SETTLE_QUIET_MS } from './settle-watch.ts'

const load = async () => { vi.resetModules(); return import('./marks.ts') }
/** `settled`, with its watcher loaded (it loads on first use). */
const watch = async (m: Awaited<ReturnType<typeof load>>, ...args: Parameters<Awaited<ReturnType<typeof load>>['settled']>) => {
  const stop = m.settled(...args)
  await vi.dynamicImportSettled()
  return stop
}
const at = (name: string) => performance.getEntriesByName(`ih:${name}`).map(e => e.startTime)

let now = 0
/** Moves the page's clock and its timers together. */
const advance = async (ms: number) => { now += ms; await vi.advanceTimersByTimeAsync(ms) }
/** A size change of the log, as the browser's ResizeObserver reports one. */
let resize: (() => void) | undefined

beforeEach(() => {
  performance.clearMarks()
  now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  // A mark without a time takes the browser's own clock: here, the test's.
  const mark = performance.mark.bind(performance)
  vi.spyOn(performance, 'mark').mockImplementation((name, opts) => mark(name, { startTime: now, ...opts }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0 })
  // jsdom has no ResizeObserver. This one reports only when the test says the log changed size.
  vi.stubGlobal('ResizeObserver', class {
    readonly cb: () => void
    constructor(cb: () => void) { this.cb = cb }
    observe() { resize = () => this.cb() }
    unobserve() { resize = undefined }
    disconnect() { resize = undefined }
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); resize = undefined; document.body.replaceChildren() })

/** The screen: a scroller holding the log. */
function screen() {
  const root = document.createElement('div')
  const scroller = document.createElement('div')
  const log = document.createElement('div')
  log.setAttribute('role', 'log')
  scroller.append(log)
  root.append(scroller)
  document.body.append(root)
  return { root, scroller, log }
}

describe('chat-settled', () => {
  it('is the time of the last change after the paint, once nothing changed for the quiet time', async () => {
    const m = await load()
    const { root, log, scroller } = screen()
    m.begin('chat-open', ['chat-painted', 'chat-settled'])
    await watch(m, 'chat-settled', 'chat-painted', root)
    m.painted('chat-painted')
    await advance(0)
    const painted = at('chat-painted')[0]!
    // A row lands, the log grows, the view scrolls: each restarts the quiet.
    await advance(40)
    log.append(document.createElement('p'))
    await advance(100)
    resize!()
    await advance(100)
    scroller.dispatchEvent(new Event('scroll'))
    const lastChange = now
    await advance(SETTLE_QUIET_MS - 1)
    expect(at('chat-settled')).toEqual([])
    await advance(1)
    expect(at('chat-settled')).toEqual([lastChange])
    expect(lastChange).toBeGreaterThan(painted)
    // Stopped: a later change moves nothing.
    log.append(document.createElement('p'))
    await advance(SETTLE_QUIET_MS * 2)
    expect(at('chat-settled')).toEqual([lastChange])
  })

  it('is never before the paint: a thread that never changes settles at its paint', async () => {
    const m = await load()
    const { root } = screen()
    m.begin('chat-open', ['chat-painted', 'chat-settled'])
    await watch(m, 'chat-settled', 'chat-painted', root)
    // Not painted yet when the quiet ends: it waits for the paint.
    await advance(SETTLE_QUIET_MS * 3)
    expect(at('chat-settled')).toEqual([])
    m.painted('chat-painted')
    await advance(0)
    await advance(SETTLE_QUIET_MS)
    expect(at('chat-settled')).toEqual(at('chat-painted'))
  })

  it('finds the log again when it is replaced, and watches the new one', async () => {
    const m = await load()
    const { root, scroller, log } = screen()
    m.begin('chat-open', ['chat-painted', 'chat-settled'])
    await watch(m, 'chat-settled', 'chat-painted', root)
    m.painted('chat-painted')
    await advance(0)
    const next = document.createElement('div')
    next.setAttribute('role', 'log')
    log.replaceWith(next)
    await advance(50)
    expect(scroller.contains(next)).toBe(true)
    resize!()
    const lastChange = now
    await advance(SETTLE_QUIET_MS)
    expect(at('chat-settled')).toEqual([lastChange])
  })

  it('belongs to its own open: a newer open stops it, and a watch nobody waits for does nothing', async () => {
    const m = await load()
    const { root, log } = screen()
    m.begin('chat-open', ['chat-painted', 'chat-settled'])
    await watch(m, 'chat-settled', 'chat-painted', root)
    m.painted('chat-painted')
    await advance(0)
    m.begin('chat-open', ['chat-painted', 'chat-settled'])
    await advance(SETTLE_QUIET_MS)
    expect(at('chat-settled')).toEqual([])
    // Not waited for (nav-painted isn't in an open's family): no observer, no mark.
    const stop = await watch(m, 'nav-painted', 'chat-painted', root)
    log.append(document.createElement('p'))
    await advance(SETTLE_QUIET_MS)
    expect(at('nav-painted')).toEqual([])
    stop()
  })

  it('gives up on a thread that never stops changing (an answer being written), and its stop ends it early', async () => {
    const m = await load()
    const { root, log } = screen()
    m.begin('chat-open', ['chat-painted', 'chat-settled'])
    await watch(m, 'chat-settled', 'chat-painted', root)
    m.painted('chat-painted')
    await advance(0)
    for (let t = 0; t < SETTLE_GIVE_UP_MS; t += 100) {
      log.append(document.createElement('p'))
      await advance(100)
    }
    await advance(SETTLE_QUIET_MS * 2)
    expect(at('chat-settled')).toEqual([])

    m.begin('chat-open', ['chat-painted', 'chat-settled'])
    const stop = await watch(m, 'chat-settled', 'chat-painted', root)
    m.painted('chat-painted')
    await advance(0)
    stop()
    await advance(SETTLE_QUIET_MS * 2)
    expect(at('chat-settled')).toEqual([])

    // Stopped before its watcher loaded: it never starts.
    m.begin('chat-open', ['chat-painted', 'chat-settled'])
    m.settled('chat-settled', 'chat-painted', root)()
    await vi.dynamicImportSettled()
    m.painted('chat-painted')
    await advance(0)
    await advance(SETTLE_QUIET_MS * 2)
    expect(at('chat-settled')).toEqual([])
  })
})
