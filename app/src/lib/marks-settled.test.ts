// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// `settled` (marks.ts, its watcher in settle-watch.ts): the mark is the time of the page's main region's last change,
// once the open painted and then the region stayed still.
import { SETTLE_GIVE_UP_MS, SETTLE_QUIET_MS } from './settle-watch.ts'

const load = async () => { vi.resetModules(); return import('./marks.ts') }
/** A chat opens, as store-marks.ts starts one: its marks begin and the settle watch starts, its watcher loaded. */
const openChat = async (m: Awaited<ReturnType<typeof load>>) => {
  m.begin('chat-open', ['chat-painted', 'chat-settled'])
  m.settled('chat-settled', 'chat-painted')
  await vi.dynamicImportSettled()
}
const at = (name: string) => performance.getEntriesByName(`ih:${name}`).map(e => e.startTime)

let now = 0
/** Moves the page's clock and its timers together. */
const advance = async (ms: number) => { now += ms; await vi.advanceTimersByTimeAsync(ms) }
/** A size change of the log, as the browser's ResizeObserver reports one. */
let resize: (() => void) | undefined

beforeEach(() => {
  performance.clearMarks()
  // As the bench and the motion checks do: the watch runs only on a page that asks for it.
  vi.stubGlobal('__ihSettle', true)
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

/** The page's main region: a scroller holding the log. */
function screen() {
  const root = document.createElement('main')
  root.id = 'main'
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
    const { log, scroller } = screen()
    await openChat(m)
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

  it('is never before the paint: a skeleton held still waits for the rows, and a thread that never changes settles at its paint', async () => {
    const m = await load()
    screen()
    await openChat(m)
    // The read is held: nothing changes, nothing is painted, so nothing settles.
    await advance(SETTLE_QUIET_MS * 3)
    expect(at('chat-settled')).toEqual([])
    m.painted('chat-painted')
    await advance(0)
    await advance(SETTLE_QUIET_MS)
    expect(at('chat-settled')).toEqual(at('chat-painted'))
  })

  it('finds the log again when it is replaced, and watches the new one', async () => {
    const m = await load()
    const { scroller, log } = screen()
    await openChat(m)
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

  it('belongs to its own open: a newer open ends it, and the newer one settles on its own', async () => {
    const m = await load()
    const { log } = screen()
    await openChat(m)
    m.painted('chat-painted')
    await advance(0)
    await openChat(m)
    await advance(SETTLE_QUIET_MS)
    // The newer open hasn't painted: neither watch sets the mark.
    expect(at('chat-settled')).toEqual([])
    m.painted('chat-painted')
    await advance(0)
    log.append(document.createElement('p'))
    // The observer reports on the next microtask.
    await advance(0)
    const lastChange = now
    await advance(SETTLE_QUIET_MS)
    expect(at('chat-settled')).toEqual([lastChange])
  })

  it('gives up on a page that never stops changing (an answer being written)', async () => {
    const m = await load()
    const { log } = screen()
    await openChat(m)
    m.painted('chat-painted')
    await advance(0)
    for (let t = 0; t < SETTLE_GIVE_UP_MS; t += 100) {
      log.append(document.createElement('p'))
      await advance(100)
    }
    await advance(SETTLE_QUIET_MS * 2)
    expect(at('chat-settled')).toEqual([])
  })

  it('never runs on a page that didn\'t ask for it: no watcher loads, no mark', async () => {
    vi.stubGlobal('__ihSettle', undefined)
    const m = await load()
    const { log } = screen()
    const observe = vi.spyOn(MutationObserver.prototype, 'observe')
    await openChat(m)
    m.painted('chat-painted')
    await advance(0)
    log.append(document.createElement('p'))
    await advance(SETTLE_QUIET_MS * 2)
    expect(observe).not.toHaveBeenCalled()
    expect(at('chat-settled')).toEqual([])
  })

  it('fails loud on a page without a main region', async () => {
    const w = await import('./settle-watch.ts')
    expect(() => w.watchSettled({ live: () => true, set: () => {}, after: 'ih:chat-painted' })).toThrow('no #main')
  })
})
