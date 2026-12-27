// @vitest-environment jsdom
// S-02b: the app's side of the diagram frame. Ways it could break, written first: the frame gets `allow-same-origin` (its
// script could then reach the app's page and storage) or loads from the wrong place; a draw is sent before Mermaid is
// ready; another window (a Library HTML preview, an injected frame) answers a draw with its own figure; a message from the
// frame in the wrong shape, an answer nobody asked for, a second "ready", a message from a non-opaque origin or a second
// page load (the frame navigated itself) is taken instead of ending that frame; a parse error reads as anything but a
// syntax mistake; a frame that never answers holds the chat's diagrams forever; a broken frame is reused. Round 1: draws
// go over the window (a page the frame navigated to could answer them) instead of the frame page's own port; an
// oversized source is sent and waits out a whole draw; an oversized figure is used. Round 3: the frame is an address
// (a navigation of it could then be to any page the app may frame) instead of srcdoc pages under a wrapper that refuses
// every frame navigation; a load of the wrapper or the drawing frame after its first goes unnoticed. Round 4: the policy
// the drawing page is locked with once its script has started (src/diagram-frame/lock.ts) still names a source that
// reaches the network, or the page's first policy opens more over it than the one script. P6 (#923, every engine): the
// frame is ended when an engine reports a load for the empty page an iframe starts on (Firefox can) or the drawing page's
// own load comes after its `ready`, instead of only for a page it was navigated to; after one frame fails to load, each
// later draw waits out the whole load time again; a draw for another chat is drawn in the frame that drew this one's.
// P6 (Firefox): the wrapper is a srcdoc, so the drawing page inherits a `'self'` Firefox reads as `about:srcdoc` and can
// load no script; or, as a page at an address, another page served there (no marker) is taken for it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiagramError as DiagramErrorType } from './diagram-error'
import { WRAPPER_POLICY } from './diagram-policy'
import type { DiagramTheme } from './diagram-theme'

const theme: DiagramTheme = { dark: false, fontFamily: 'Geist', themeVariables: { darkMode: false } }

type FrameModule = typeof import('./diagram-frame')
let frameModule: FrameModule
/** The class as the freshly loaded frame module sees it (each test loads the modules again). */
let DiagramError: typeof DiagramErrorType
/** What the app sent over the frame page's port. */
let sent: unknown[]
/** The app's end of the port the frame page handed over with `ready`. */
let appPort: MessagePort | undefined
let framePort: MessagePort | undefined
/** The wrapper page's address (DIAGRAM_WRAPPER_PAGE on the app's origin). */
const WRAPPER_URL = `${location.origin}/diagram-wrapper`
/**
 * What the wrapper's document reads as: jsdom loads no page into a frame, so a test says which page a browser would be
 * on. The wrapper page carries its marker (build-support/diagram-frame.ts WRAPPER_HTML) unless `marked` says otherwise.
 */
let wrapperPage: string
let marked: boolean

const frames = () => [...document.querySelectorAll<HTMLIFrameElement>('iframe[data-diagram-frame]')]
const frame = () => {
  const all = frames()
  expect(all).toHaveLength(1)
  return all[0]!
}
/** The drawing frame inside the wrapper (made once the wrapper has loaded). */
const drawing = () => {
  const inner = frame().contentDocument?.querySelector('iframe')
  expect(inner, 'the drawing frame is in the wrapper').toBeTruthy()
  return inner!
}
/** A message on the app's window, from the drawing frame's window (and the opaque origin a sandboxed frame has) unless told otherwise. */
const fromFrame = (data: unknown, init: { source?: Window | null; origin?: string; ports?: MessagePort[] } = {}) => {
  window.dispatchEvent(new MessageEvent('message', {
    data, source: init.source === undefined ? drawing().contentWindow : init.source, origin: init.origin ?? 'null', ports: init.ports ?? [],
  }))
}
/** The frame page says it is ready, handing the app a fresh port; what the app sends over it is recorded. */
const ready = (init: { origin?: string } = {}) => {
  const channel = new MessageChannel()
  framePort = channel.port1
  appPort = channel.port2
  vi.spyOn(appPort, 'postMessage').mockImplementation(((data: unknown) => { sent.push(data) }) as MessagePort['postMessage'])
  fromFrame({ type: 'inhouse:diagram:ready' }, { ...init, ports: [appPort] })
}
/** A message to the app over the frame page's port. */
const answer = (data: unknown) => {
  const handler = appPort!.onmessage as ((event: MessageEvent) => void) | null
  expect(handler, 'the app listens on the port').toBeTypeOf('function')
  handler!(new MessageEvent('message', { data }))
}
const flush = () => new Promise(r => setTimeout(r, 0))
const settle = async <T>(p: Promise<T>) => {
  const out = await Promise.allSettled([p])
  return out[0]!
}
const reason = (r: PromiseSettledResult<unknown>) => (r.status === 'rejected' ? (r.reason as DiagramErrorType) : undefined)

/** Starts a draw and makes the frame ready, so the request has been sent. */
async function started(id = 'ih-diagram-1', source = 'flowchart LR\n  A[a<b] --> B') {
  const draw = frameModule.drawInFrame(id, source, theme, 'chat-1')
  const el = frame()
  await flush()
  ready()
  await flush()
  return { draw, el }
}

beforeEach(async () => {
  vi.resetModules()
  wrapperPage = WRAPPER_URL
  marked = true
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  sent = []
  appPort = undefined
  framePort = undefined
  frameModule = await import('./diagram-frame')
  DiagramError = (await import('./diagram-error')).DiagramError
})
/** Before the app sees a wrapper load (capture runs first), its document reads as the page `wrapperPage` says. */
const asBrowser = (event: Event) => {
  const el = event.target
  if (el instanceof HTMLIFrameElement && el.hasAttribute('data-diagram-frame') && el.contentDocument) {
    const doc = el.contentDocument
    Object.defineProperty(doc, 'URL', { configurable: true, get: () => wrapperPage })
    // jsdom's page for a frame with an address is empty: an html and a body, as any page the browser loads has.
    if (!doc.documentElement) doc.append(doc.createElement('html'))
    if (!doc.body) doc.documentElement!.append(doc.createElement('body'))
    doc.documentElement!.toggleAttribute('data-diagram-wrapper', wrapperPage === WRAPPER_URL && marked)
  }
}
/** jsdom loads no page at an address and reports no load for one: like a browser, the wrapper reports its page's load. */
const loads = new MutationObserver(records => {
  for (const node of records.flatMap(r => [...r.addedNodes])) {
    if (node instanceof HTMLIFrameElement && node.hasAttribute('data-diagram-frame')) node.dispatchEvent(new Event('load'))
  }
})
beforeEach(() => {
  document.addEventListener('load', asBrowser, true)
  loads.observe(document.body, { childList: true })
})
afterEach(() => {
  loads.disconnect()
  document.removeEventListener('load', asBrowser, true)
  frameModule.closeDiagramFrame()
  appPort?.close()
  framePort?.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A srcdoc page as the browser reads it. */
const parsed = (page: string) => new DOMParser().parseFromString(page, 'text/html')

describe('the diagram frame', () => {
  it("is made on the first draw: the wrapper page at its address, and in it the drawing frame, sandboxed to scripts only, a srcdoc page", async () => {
    expect(frames()).toHaveLength(0)
    void frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', theme, 'chat-1').catch(() => undefined)
    const el = frame()
    await flush()
    const policy = frameModule.framePolicy(`${location.origin}/diagram-frame.js`)
    // P6: the wrapper is the app's own page at its fixed address (in Firefox, a srcdoc wrapper left the drawing page no
    // script); the drawing page is no address, so no navigation of it can be to a page the app's frame policy allows (round 3).
    expect(el.getAttribute('src')).toBe(WRAPPER_URL)
    expect(el.hasAttribute('srcdoc')).toBe(false)
    expect(el.hasAttribute('sandbox')).toBe(false)
    expect(el.getAttribute('aria-hidden')).toBe('true')
    expect(el.inert).toBe(true)
    expect(el.tabIndex).toBe(-1)
    const inner = drawing()
    expect(inner.getAttribute('sandbox')).toBe('allow-scripts')
    expect(inner.hasAttribute('src')).toBe(false)
    expect(inner.referrerPolicy).toBe('no-referrer')
    expect(inner.srcdoc).toBe(frameModule.drawingPage(policy, `${location.origin}/diagram-frame.js`))
    expect([...parsed(inner.srcdoc).querySelectorAll('script')].map(s => [...s.attributes].map(a => `${a.name}=${a.value}`))).toEqual([[`src=${location.origin}/diagram-frame.js`]])
  })

  it('writes the frame policy: the one script by its exact address, no network, no frame navigation, no font fetch', () => {
    const csp = frameModule.framePolicy('https://app.example.test/diagram-frame.js')
    const directives = Object.fromEntries(csp.split(';').map(d => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values.join(' ')]))
    expect(directives).toEqual({
      'default-src': "'none'", 'script-src': 'https://app.example.test/diagram-frame.js', 'style-src': "'unsafe-inline'", 'img-src': 'data:',
      'font-src': "'none'", 'media-src': "'none'", 'connect-src': "'none'", 'frame-src': "'none'", 'child-src': "'none'", 'worker-src': "'none'",
      'object-src': "'none'", 'form-action': "'none'", 'base-uri': "'none'",
    })
    // The policy is the drawing page's first element, so it holds before anything the page loads.
    const page = frameModule.drawingPage(csp, 'https://app.example.test/diagram-frame.js')
    expect(page.startsWith('<!DOCTYPE html>')).toBe(true)
    const first = parsed(page).head.firstElementChild!
    expect([first.localName, first.getAttribute('http-equiv'), first.getAttribute('content')]).toEqual(['meta', 'Content-Security-Policy', csp])
    for (const bad of ["https://a.test/x.js; script-src 'unsafe-inline'", 'https://a.test/x.js *', "'self'", 'javascript:x']) {
      expect(() => frameModule.framePolicy(bad), bad).toThrow()
    }
  })

  it('has a locked policy for once the script has started: no directive names an address, only inline style and data: images are left', () => {
    const directives = Object.fromEntries(frameModule.LOCKED_POLICY.split(';').map(d => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values.join(' ')]))
    expect(directives).toEqual({
      'default-src': "'none'", 'script-src': "'none'", 'style-src': "'unsafe-inline'", 'img-src': 'data:',
      'font-src': "'none'", 'media-src': "'none'", 'connect-src': "'none'", 'frame-src': "'none'", 'child-src': "'none'", 'worker-src': "'none'",
      'object-src': "'none'", 'form-action': "'none'", 'base-uri': "'none'",
    })
  })

  // P6: the wrapper page's policy, its header (public/_headers, pinned in build-support/diagram-frame.test.ts). Firefox
  // reads an inherited `'self'` against the address of the page it came from, so the wrapper is a page at the app's
  // address and its `'self'` is the app's origin in every engine. Nothing else over the locked policy: no address, no
  // navigation of the drawing frame, framed only by the app.
  it("has a wrapper policy that opens only the app's own scripts over the locked one, framed only by the app", () => {
    expect(WRAPPER_POLICY).toBe(`${frameModule.LOCKED_POLICY.replace("script-src 'none'", "script-src 'self'")}; frame-ancestors 'self'`)
  })

  it("the pages' first policy opens one thing over the locked one: the frame's script, by its exact address", () => {
    const script = 'https://app.example.test/diagram-frame.js'
    expect(frameModule.framePolicy(script)).toBe(frameModule.LOCKED_POLICY.replace("script-src 'none'", `script-src ${script}`))
    expect(frameModule.framePolicy(script)).not.toBe(frameModule.LOCKED_POLICY)
  })

  it('sends nothing before the frame is ready, then the request over its port (never its window), and gives back the figure', async () => {
    const draw = frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A[a<b] --> B', theme, 'chat-1')
    const el = frame()
    await flush()
    const onWindow = vi.spyOn(drawing().contentWindow!, 'postMessage')
    await flush()
    ready()
    await flush()
    expect(sent).toEqual([{ type: 'inhouse:diagram:draw', id: 'ih-diagram-1', source: 'flowchart LR\n  A[a<b] --> B', theme }])
    expect(onWindow).not.toHaveBeenCalled()
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg id="ih-diagram-1"></svg>' })
    await expect(draw).resolves.toBe('<svg id="ih-diagram-1"></svg>')
    // The same frame draws the next one.
    const next = frameModule.drawInFrame('ih-diagram-2', 'pie\n  "a": 1', theme, 'chat-1')
    await flush()
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-2', svg: '<svg></svg>' })
    await expect(next).resolves.toBe('<svg></svg>')
    expect(frames()).toEqual([el])
  })

  it('ignores a message from any other window, the wrapper included: a forged ready or answer is never taken', async () => {
    const draw = frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', theme, 'chat-1')
    await flush()
    const other = document.createElement('iframe')
    document.body.append(other)
    const forged = new MessageChannel()
    for (const source of [other.contentWindow, window, frame().contentWindow, null]) {
      fromFrame({ type: 'inhouse:diagram:ready' }, { source, ports: [forged.port2] })
      fromFrame({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg><text>forged</text></svg>' }, { source })
    }
    await flush()
    expect(frame().isConnected).toBe(true)
    ready()
    await flush()
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg><text>real</text></svg>' })
    await expect(draw).resolves.toBe('<svg><text>real</text></svg>')
    forged.port1.close()
    forged.port2.close()
    other.remove()
  })

  it.each([
    ['a port message in no protocol shape', () => answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: { html: '<img>' } })],
    ['an answer to a draw nobody asked for', () => answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-9', svg: '<svg></svg>' })],
    ['a figure over 2,000,000 characters (checked before it is used)', () => answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: `<svg>${'x'.repeat(2_000_000)}</svg>` })],
    ['a second ready on the window', () => fromFrame({ type: 'inhouse:diagram:ready' }, { ports: [new MessageChannel().port2] })],
    ['an answer on the window instead of the port', () => fromFrame({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg></svg>' })],
    ['a ready over the port', () => answer({ type: 'inhouse:diagram:ready' })],
  ])('ends the frame on %s: the draw fails as a sandbox problem, the port closes, and the next draw gets a fresh frame', async (_, send) => {
    const { draw, el } = await started()
    const closed = vi.spyOn(appPort!, 'close')
    send()
    const out = await settle(draw)
    expect(reason(out)).toBeInstanceOf(DiagramError)
    expect(reason(out)?.why).toBe('sandbox')
    expect(el.isConnected).toBe(false)
    expect(closed).toHaveBeenCalled()
    void frameModule.drawInFrame('ih-diagram-2', 'flowchart LR\n  A --> B', theme, 'chat-1').catch(() => undefined)
    expect(frame()).not.toBe(el)
  })

  it.each([
    ['from an origin that is not opaque', () => ready({ origin: 'http://localhost:3000' })],
    ['with no port', () => fromFrame({ type: 'inhouse:diagram:ready' })],
    ['with two ports', () => fromFrame({ type: 'inhouse:diagram:ready' }, { ports: [new MessageChannel().port1, new MessageChannel().port2] })],
    ['in another shape', () => fromFrame({ type: 'inhouse:diagram:ready', port: 1 }, { ports: [new MessageChannel().port2] })],
  ])('ends the frame on a ready %s, sending it nothing', async (_, send) => {
    const draw = frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', theme, 'chat-1')
    const el = frame()
    await flush()
    send()
    expect(reason(await settle(draw))?.why).toBe('sandbox')
    expect(el.isConnected).toBe(false)
    expect(sent).toEqual([])
  })

  it('ends the frame when the wrapper loads a second page (it was navigated): the first page\'s port closes, and nothing more is sent', async () => {
    const { draw, el } = await started()
    const closed = vi.spyOn(appPort!, 'close')
    frame().dispatchEvent(new Event('load'))
    expect(reason(await settle(draw))?.why).toBe('sandbox')
    expect(el.isConnected).toBe(false)
    expect(closed).toHaveBeenCalled()
    expect(sent).toHaveLength(1)
  })

  it('ends the frame when the drawing frame loads a page that no longer holds the port: a check goes unanswered', async () => {
    vi.useFakeTimers()
    const draw = settle(frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', theme, 'chat-1'))
    const el = frame()
    await vi.advanceTimersByTimeAsync(0)
    ready()
    await vi.advanceTimersByTimeAsync(0)
    // With no draw in flight (one in flight: the tests after the next), so the check has CHECK_MS.
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg></svg>' })
    expect((await draw).status).toBe('fulfilled')
    const closed = vi.spyOn(appPort!, 'close')
    drawing().dispatchEvent(new Event('load'))
    drawing().dispatchEvent(new Event('load'))
    // One check for loads that come together, over the port the page that said ready handed over.
    expect(sent.slice(1)).toEqual([{ type: 'inhouse:diagram:check' }])
    await vi.advanceTimersByTimeAsync(frameModule.CHECK_MS - 1)
    expect(el.isConnected).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(el.isConnected).toBe(false)
    expect(closed).toHaveBeenCalled()
    const logged = vi.mocked(console.error).mock.calls.at(-1)?.[1] as DiagramErrorType | undefined
    expect([logged?.why, logged?.message]).toEqual(['sandbox', 'The diagram frame loaded another page'])
  })

  // P6 (#923 round 2): Firefox may report a load for the empty page an iframe starts on, and the drawing page's own load
  // can come before or after its ready. Counting loads ended a healthy frame; now none of those does.
  it("keeps the frame through the loads a healthy one reports: the wrapper's first empty page, and the drawing page's own load before or after ready", async () => {
    vi.useFakeTimers()
    wrapperPage = 'about:blank'
    const draw = settle(frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', theme, 'chat-1'))
    const el = frame()
    await vi.advanceTimersByTimeAsync(0)
    // The empty page's load: no drawing frame in it (that page is about to be replaced), and the frame stays.
    expect(el.isConnected).toBe(true)
    expect(el.contentDocument?.querySelector('iframe')).toBeNull()
    wrapperPage = WRAPPER_URL
    el.dispatchEvent(new Event('load'))
    drawing().dispatchEvent(new Event('load'))
    ready()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toHaveLength(1)
    // The drawing page's load after its ready: checked, and the page answers.
    drawing().dispatchEvent(new Event('load'))
    expect(sent[1]).toEqual({ type: 'inhouse:diagram:check' })
    answer({ type: 'inhouse:diagram:here' })
    await vi.advanceTimersByTimeAsync(frameModule.CHECK_MS)
    expect(el.isConnected).toBe(true)
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg></svg>' })
    expect(await draw).toEqual({ status: 'fulfilled', value: '<svg></svg>' })
    expect(frames()).toEqual([el])
  })

  // P6: the wrapper is an address, so another page could be served there (the app's own, by a fallback). Only the
  // wrapper page, by its address and its marker, gets the drawing frame.
  it.each([
    ['another address', () => { wrapperPage = `${location.origin}/` }],
    ["the wrapper's address without the wrapper page's marker", () => { marked = false }],
  ])('ends the frame when the wrapper holds %s, putting no drawing frame in it', async (_, serve) => {
    serve()
    const draw = settle(frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', theme, 'chat-1'))
    const el = frame()
    const out = reason(await draw)
    expect([out?.why, out?.message]).toEqual(['sandbox', 'The diagram frame did not open'])
    expect(el.isConnected).toBe(false)
    expect(el.contentDocument?.querySelector('iframe') ?? null).toBeNull()
  })

  it('sends no draw while a load is being checked, and draws in a fresh frame when the page that loaded no longer answers', async () => {
    vi.useFakeTimers()
    const first = settle(frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', theme, 'chat-1'))
    const el = frame()
    await vi.advanceTimersByTimeAsync(0)
    ready()
    await vi.advanceTimersByTimeAsync(0)
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg></svg>' })
    expect((await first).status).toBe('fulfilled')
    drawing().dispatchEvent(new Event('load'))
    const next = settle(frameModule.drawInFrame('ih-diagram-2', 'pie\n  "a": 1', theme, 'chat-1'))
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.map(m => (m as { type: string }).type)).toEqual(['inhouse:diagram:draw', 'inhouse:diagram:check'])
    await vi.advanceTimersByTimeAsync(frameModule.CHECK_MS)
    expect(el.isConnected).toBe(false)
    // The draw went to a fresh frame instead of failing with the old one.
    const fresh = frame()
    expect(fresh).not.toBe(el)
    sent = []
    ready()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([expect.objectContaining({ type: 'inhouse:diagram:draw', id: 'ih-diagram-2' })])
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-2', svg: '<svg><text>2</text></svg>' })
    expect(await next).toEqual({ status: 'fulfilled', value: '<svg><text>2</text></svg>' })
  })

  // P6 (Fable): the page answers a check only once the draw holding it is done, and a draw may take up to DRAW_MS.
  it('keeps the frame through a load during a draw longer than the check time: the check waits out the draw', async () => {
    const { draw, el } = await started()
    vi.useFakeTimers()
    drawing().dispatchEvent(new Event('load'))
    expect(sent.at(-1)).toEqual({ type: 'inhouse:diagram:check' })
    await vi.advanceTimersByTimeAsync(frameModule.CHECK_MS + 5_000)
    expect(el.isConnected).toBe(true)
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg></svg>' })
    answer({ type: 'inhouse:diagram:here' })
    expect(await settle(draw)).toEqual({ status: 'fulfilled', value: '<svg></svg>' })
    await vi.advanceTimersByTimeAsync(frameModule.DRAW_MS)
    expect(el.isConnected).toBe(true)
  })

  it('gives a check started during a draw only the check time once the draw has answered', async () => {
    const { draw, el } = await started()
    vi.useFakeTimers()
    drawing().dispatchEvent(new Event('load'))
    await vi.advanceTimersByTimeAsync(5_000)
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg></svg>' })
    expect(await settle(draw)).toEqual({ status: 'fulfilled', value: '<svg></svg>' })
    // The page never answers the check (it was lost): the frame ends CHECK_MS after the draw's answer, not DRAW_MS.
    await vi.advanceTimersByTimeAsync(frameModule.CHECK_MS - 1)
    expect(el.isConnected).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(el.isConnected).toBe(false)
  })

  it('draws again in a fresh frame, once, when the page is lost during a draw', async () => {
    const { draw: drawing1, el } = await started()
    const draw = settle(drawing1)
    vi.useFakeTimers()
    drawing().dispatchEvent(new Event('load'))
    await vi.advanceTimersByTimeAsync(frameModule.DRAW_MS)
    expect(el.isConnected).toBe(false)
    const fresh = frame()
    expect(fresh).not.toBe(el)
    sent = []
    ready()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([expect.objectContaining({ type: 'inhouse:diagram:draw', id: 'ih-diagram-1' })])
    // Lost again: this time the draw fails, as a sandbox problem.
    drawing().dispatchEvent(new Event('load'))
    await vi.advanceTimersByTimeAsync(frameModule.DRAW_MS)
    const out = reason(await draw)
    expect([out?.why, out?.message]).toEqual(['sandbox', 'The diagram frame loaded another page'])
  })

  it('ends the frame on a "here" nobody asked for', async () => {
    const { draw, el } = await started()
    answer({ type: 'inhouse:diagram:here' })
    expect(reason(await settle(draw))?.why).toBe('sandbox')
    expect(el.isConnected).toBe(false)
  })

  // P6 (#923 round 2): one hostile figure in a chat's frame could read the diagrams drawn after it in another chat.
  it("draws each chat's diagrams in a frame of its own: a draw for another chat ends the frame and starts a fresh one", async () => {
    const { draw, el } = await started()
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg></svg>' })
    await draw
    const same = frameModule.drawInFrame('ih-diagram-2', 'pie\n  "a": 1', theme, 'chat-1')
    await flush()
    answer({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-2', svg: '<svg></svg>' })
    await same
    expect(frames()).toEqual([el])
    const closed = vi.spyOn(appPort!, 'close')
    void frameModule.drawInFrame('ih-diagram-3', 'pie\n  "a": 1', theme, 'chat-2').catch(() => undefined)
    expect(el.isConnected).toBe(false)
    expect(closed).toHaveBeenCalled()
    expect(frame()).not.toBe(el)
  })

  it('fails a source over 200,000 characters at once, as too long: no frame is made and nothing is sent', async () => {
    const out = await settle(frameModule.drawInFrame('ih-diagram-1', 'x'.repeat(200_001), theme, 'chat-1'))
    expect(reason(out)).toBeInstanceOf(DiagramError)
    expect(reason(out)?.why).toBe('long')
    expect(frames()).toEqual([])
  })

  it('throws (a bug, not a diagram problem) for a request outside the protocol, before anything is sent', async () => {
    const bad = { ...theme, themeVariables: { nested: { deeper: { x: 'y' } } } } as unknown as DiagramTheme
    const out = await settle(frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', bad, 'chat-1'))
    expect(reason(out)).toBeInstanceOf(Error)
    expect(reason(out)).not.toBeInstanceOf(DiagramError)
    expect(frames()).toEqual([])
  })

  it("a parse error is a syntax mistake with Mermaid's own words; a draw failure says Mermaid couldn't draw it; the frame stays", async () => {
    const { draw, el } = await started()
    answer({ type: 'inhouse:diagram:failed', id: 'ih-diagram-1', stage: 'parse', message: 'Parse error on line 2' })
    const parse = reason(await settle(draw))
    expect(parse).toBeInstanceOf(DiagramError)
    expect([parse?.why, parse?.message]).toEqual(['syntax', 'Parse error on line 2'])

    const second = frameModule.drawInFrame('ih-diagram-2', 'flowchart LR\n  A@{ img: "/x" }', theme, 'chat-1')
    await flush()
    answer({ type: 'inhouse:diagram:failed', id: 'ih-diagram-2', stage: 'draw', message: 'The image could not be loaded' })
    const drawn = reason(await settle(second))
    expect([drawn?.why, drawn?.message]).toEqual(['draw', 'Mermaid could not draw it: The image could not be loaded'])
    expect(frames()).toEqual([el])
  })

  it('gives up on a frame that never says it is ready (and fails the draws after it at once for a while), and on a draw that never comes back', async () => {
    vi.useFakeTimers()
    const neverReady = settle(frameModule.drawInFrame('ih-diagram-1', 'flowchart LR\n  A --> B', theme, 'chat-1'))
    const first = frame()
    await vi.advanceTimersByTimeAsync(frameModule.READY_MS)
    expect(reason(await neverReady)?.message).toBe('The diagram frame did not load in time')
    expect(first.isConnected).toBe(false)
    // P6 (#923 round 1): the next draws fail at once, with no new frame, instead of each waiting READY_MS again.
    for (const id of ['ih-diagram-5', 'ih-diagram-6']) {
      const fast = reason(await settle(frameModule.drawInFrame(id, 'flowchart LR\n  A --> B', theme, 'chat-1')))
      expect([fast?.why, fast?.message]).toEqual(['sandbox', 'The diagram frame did not load a moment ago, so it is not tried again yet'])
    }
    expect(frames()).toEqual([])
    await vi.advanceTimersByTimeAsync(frameModule.READY_RETRY_MS)

    const { draw, el } = await (async () => {
      const d = settle(frameModule.drawInFrame('ih-diagram-2', 'flowchart LR\n  A --> B', theme, 'chat-1'))
      const e = frame()
      await vi.advanceTimersByTimeAsync(0)
      ready()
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
