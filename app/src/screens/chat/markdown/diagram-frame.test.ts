// @vitest-environment jsdom
// S-02b: the app's side of the diagram frame. Ways it could break, written first: the frame gets `allow-same-origin` (its
// script could then reach the app's page and storage) or loads from the wrong place; a draw is sent before Mermaid is
// ready; another window (a Library HTML preview, an injected frame) answers a draw with its own figure; a message from the
// frame in the wrong shape, an answer nobody asked for, a second "ready", a message from a non-opaque origin or a second
// page load (the frame navigated itself) is taken instead of ending that frame; a parse error reads as anything but a
// syntax mistake; a frame that never answers holds the chat's diagrams forever; a broken frame is reused.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiagramError as DiagramErrorType } from './diagram-error'
import type { DiagramTheme } from './diagram-theme'

const theme: DiagramTheme = { dark: false, fontFamily: 'Geist', themeVariables: { darkMode: false } }

type FrameModule = typeof import('./diagram-frame')
let frameModule: FrameModule
/** The class as the freshly loaded frame module sees it (each test loads the modules again). */
let DiagramError: typeof DiagramErrorType
let sent: { data: unknown; target: string }[]

const frames = () => [...document.querySelectorAll<HTMLIFrameElement>('iframe[data-diagram-frame]')]
const frame = () => {
  const all = frames()
  expect(all).toHaveLength(1)
  return all[0]!
}
/** A message to the app, from the frame's window (and the opaque origin a sandboxed frame has) unless told otherwise. */
const fromFrame = (data: unknown, init: { source?: Window | null; origin?: string } = {}) => {
  window.dispatchEvent(new MessageEvent('message', { data, source: init.source === undefined ? frame().contentWindow : init.source, origin: init.origin ?? 'null' }))
}
/** Records what the app sends the frame (jsdom has no page behind the frame to answer). */
const watch = (el: HTMLIFrameElement) => {
  vi.spyOn(el.contentWindow!, 'postMessage').mockImplementation(((data: unknown, target: string) => { sent.push({ data, target }) }) as Window['postMessage'])
}
const flush = () => new Promise(r => setTimeout(r, 0))
const settle = async <T>(p: Promise<T>) => {
  const out = await Promise.allSettled([p])
  return out[0]!
}
const reason = (r: PromiseSettledResult<unknown>) => (r.status === 'rejected' ? (r.reason as DiagramErrorType) : undefined)

/** Starts a draw and makes the frame ready, so the request has been sent. */
async function started(id = 'ih-diagram-1', source = 'flowchart LR\n  A[a<b] --> B') {
  const draw = frameModule.drawInFrame(id, source, theme)
  const el = frame()
  watch(el)
  fromFrame({ type: 'inhouse:diagram:ready' })
  await flush()
  return { draw, el }
}

beforeEach(async () => {
  vi.resetModules()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  sent = []
  frameModule = await import('./diagram-frame')
  DiagramError = (await import('./diagram-error')).DiagramError
})
afterEach(() => {
  frameModule.closeDiagramFrame()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the diagram frame', () => {
  it('is made on the first draw, sandboxed to scripts only (no allow-same-origin), from the frame page, hidden from people and keyboards', async () => {
    expect(frames()).toHaveLength(0)
    void frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', theme).catch(() => undefined)
    const el = frame()
    expect(el.getAttribute('sandbox')).toBe('allow-scripts')
    expect(el.getAttribute('src')).toBe('/diagram-frame')
    expect(el.referrerPolicy).toBe('no-referrer')
    expect(el.getAttribute('aria-hidden')).toBe('true')
    expect(el.inert).toBe(true)
    expect(el.tabIndex).toBe(-1)
  })

  it('sends nothing before the frame is ready, then the request, and gives back the figure the frame drew', async () => {
    const draw = frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A[a<b] --> B', theme)
    const el = frame()
    watch(el)
    await flush()
    expect(sent).toEqual([])
    fromFrame({ type: 'inhouse:diagram:ready' })
    await flush()
    expect(sent).toEqual([{ data: { type: 'inhouse:diagram:draw', id: 'ih-diagram-1', source: 'flowchart LR\n  A[a<b] --> B', theme }, target: '*' }])
    fromFrame({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg id="ih-diagram-1"></svg>' })
    await expect(draw).resolves.toBe('<svg id="ih-diagram-1"></svg>')
    // The same frame draws the next one.
    const next = frameModule.drawInFrame('ih-diagram-2', 'pie\n  "a": 1', theme)
    await flush()
    fromFrame({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-2', svg: '<svg></svg>' })
    await expect(next).resolves.toBe('<svg></svg>')
    expect(frames()).toEqual([el])
  })

  it('ignores an answer from any other window: the forged figure is never taken', async () => {
    const { draw } = await started()
    const other = document.createElement('iframe')
    document.body.append(other)
    const forged = { type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg><text>forged</text></svg>' }
    fromFrame(forged, { source: other.contentWindow })
    fromFrame(forged, { source: window })
    fromFrame(forged, { source: null })
    await flush()
    fromFrame({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg><text>real</text></svg>' })
    await expect(draw).resolves.toBe('<svg><text>real</text></svg>')
    other.remove()
  })

  it.each([
    ['a message in no protocol shape', { type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: { html: '<img>' } }, {}],
    ['an answer to a draw nobody asked for', { type: 'inhouse:diagram:drawn', id: 'ih-diagram-9', svg: '<svg></svg>' }, {}],
    ['a second ready', { type: 'inhouse:diagram:ready' }, {}],
    ['a message from an origin that is not opaque', { type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg></svg>' }, { origin: 'http://localhost:3000' }],
  ])('ends the frame on %s: the draw fails as a sandbox problem, and the next draw gets a fresh frame', async (_, data, init) => {
    const { draw, el } = await started()
    fromFrame(data, init)
    const out = await settle(draw)
    expect(reason(out)).toBeInstanceOf(DiagramError)
    expect(reason(out)?.why).toBe('sandbox')
    expect(el.isConnected).toBe(false)
    void frameModule.drawInFrame('ih-diagram-2', 'flowchart LR\n  A --> B', theme).catch(() => undefined)
    expect(frame()).not.toBe(el)
  })

  it('ends the frame when it loads a second page (it navigated itself), and sends it nothing more', async () => {
    const { draw, el } = await started()
    const loads = (n: number) => { for (let i = 0; i < n; i++) el.dispatchEvent(new Event('load')) }
    loads(2)
    expect(reason(await settle(draw))?.why).toBe('sandbox')
    expect(el.isConnected).toBe(false)
    expect(sent).toHaveLength(1)
  })

  it("a parse error is a syntax mistake with Mermaid's own words; a draw failure says Mermaid couldn't draw it; the frame stays", async () => {
    const { draw, el } = await started()
    fromFrame({ type: 'inhouse:diagram:failed', id: 'ih-diagram-1', stage: 'parse', message: 'Parse error on line 2' })
    const parse = reason(await settle(draw))
    expect(parse).toBeInstanceOf(DiagramError)
    expect([parse?.why, parse?.message]).toEqual(['syntax', 'Parse error on line 2'])

    const second = frameModule.drawInFrame('ih-diagram-2', 'flowchart LR\n  A@{ img: "/x" }', theme)
    await flush()
    fromFrame({ type: 'inhouse:diagram:failed', id: 'ih-diagram-2', stage: 'draw', message: 'The image could not be loaded' })
    const drawn = reason(await settle(second))
    expect([drawn?.why, drawn?.message]).toEqual(['draw', 'Mermaid could not draw it: The image could not be loaded'])
    expect(frames()).toEqual([el])
  })

  it('gives up on a frame that never says it is ready, and on a draw that never comes back', async () => {
    vi.useFakeTimers()
    const neverReady = settle(frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', theme))
    const first = frame()
    await vi.advanceTimersByTimeAsync(frameModule.READY_MS)
    expect(reason(await neverReady)?.message).toBe('The diagram frame did not load in time')
    expect(first.isConnected).toBe(false)

    const { draw, el } = await (async () => {
      const d = settle(frameModule.drawInFrame('ih-diagram-2', 'flowchart LR\n  A --> B', theme))
      const e = frame()
      watch(e)
      fromFrame({ type: 'inhouse:diagram:ready' })
      await vi.advanceTimersByTimeAsync(0)
      return { draw: d, el: e }
    })()
    expect(sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(frameModule.DRAW_MS)
    const late = reason(await draw)
    expect([late?.why, late?.message]).toEqual(['sandbox', 'The diagram took too long to draw'])
    expect(el.isConnected).toBe(false)
  })
})
