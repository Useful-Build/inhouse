// @vitest-environment jsdom
// The frame page's own script (S-02b round 1), with Mermaid mocked. Ways it could break, written first: it takes draws
// from its window (a page it was navigated to could then answer the app, and any window could ask) instead of the one
// port it hands the app with `ready`; it sends `ready` without that port, or more than once; it posts a figure over the
// size the app takes, so the app refuses it only after the whole clone; it draws a message that isn't a request. Round
// 3: it fetches its font (its srcdoc page may load nothing but its script) instead of making it from the bytes the build
// put in the script; it leaves WebRTC on; it hands Mermaid a style line's address, which Mermaid then tries to load.
// Round 4: it leaves its page under the policy it loaded under, which has to allow its own script's address, so code that
// ran in it later could ask for that address again with data in the query; or it locks the page only after Mermaid's
// code has run; or it starts on a page it couldn't lock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_SVG } from '../screens/chat/markdown/diagram-protocol'
import type { DrawRequest } from '../screens/chat/markdown/diagram-protocol'

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  parse: vi.fn(async () => true),
  render: vi.fn(async (id: string) => ({ svg: `<svg id="${id}"></svg>` })),
}))
/** The policies in the page's head at the moment Mermaid's module ran, once per load of it. */
const policiesAtMermaid = vi.hoisted(() => [] as (string | null)[][])
vi.mock('mermaid', () => {
  policiesAtMermaid.push([...document.querySelectorAll('head > meta[http-equiv="Content-Security-Policy"]')].map(m => m.getAttribute('content')))
  return { default: mermaid }
})

/** The policy the frame's script locks its page with (screens/chat/markdown/diagram-policy.ts), written out. */
const LOCKED = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; media-src 'none'; " +
  "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
const policies = () => [...document.querySelectorAll('head > meta[http-equiv="Content-Security-Policy"]')].map(m => m.getAttribute('content'))

const request: DrawRequest = {
  type: 'inhouse:diagram:draw', id: 'ih-diagram-1', source: 'flowchart LR\n  A --> B',
  theme: { dark: false, fontFamily: 'Geist', themeVariables: { darkMode: false } },
}
let port: MessagePort | undefined
const flush = () => new Promise(r => setTimeout(r, 0))
/** The next message the frame sends over its port. */
const nextAnswer = () => new Promise<unknown>(resolve => { port!.onmessage = event => resolve(event.data) })

/** Loads the frame's script and returns what it posted to its parent window once its font was in. */
async function load() {
  const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
  await import('./main')
  await flush()
  return posted
}

const fonts = { add: vi.fn(), load: vi.fn(async () => [{}]) }
const faces: unknown[][] = []
class FakeFontFace {
  constructor(...args: unknown[]) { faces.push(args) }
  load() { return Promise.resolve(this) }
}

beforeEach(() => {
  vi.resetModules()
  policiesAtMermaid.length = 0
  faces.length = 0
  fonts.add.mockClear()
  vi.stubGlobal('FontFace', FakeFontFace)
  vi.stubGlobal('__INHOUSE_DIAGRAM_FONT__', btoa('wOF2font'))
  mermaid.render.mockClear()
  mermaid.render.mockImplementation(async (id: string) => ({ svg: `<svg id="${id}"></svg>` }))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
})
afterEach(() => {
  port?.close()
  port = undefined
  // Each load of the script locks the page again: a fresh head for the next test.
  document.head?.remove()
  document.documentElement.prepend(document.createElement('head'))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("the diagram frame's script", () => {
  it("locks its page before any other code of its own runs: the locked policy is in the head when Mermaid's module starts, once", async () => {
    const posted = await load()
    expect(policiesAtMermaid).toEqual([[LOCKED]])
    expect(policies()).toEqual([LOCKED])
    // And it is ready only after: the app sends no draw to a page that isn't locked.
    expect(posted).toHaveBeenCalledTimes(1)
  })

  it("never starts on a page it can't lock (no head to hold the policy): Mermaid doesn't load and it never says ready", async () => {
    document.head.remove()
    const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    await expect(import('./main')).rejects.toThrow()
    await flush()
    expect(policiesAtMermaid).toEqual([])
    expect(posted).not.toHaveBeenCalled()
  })

  it('makes its font from the bytes in its script (no fetch), and turns WebRTC off before anything else runs', async () => {
    await load()
    expect(faces).toHaveLength(1)
    expect(faces[0]![0]).toBe('Geist')
    expect(new TextDecoder().decode(faces[0]![1] as Uint8Array)).toBe('wOF2font')
    expect(fonts.add).toHaveBeenCalledTimes(1)
    expect(Object.getOwnPropertyDescriptor(globalThis, 'RTCPeerConnection')).toMatchObject({ value: undefined, writable: false, configurable: false })
  })

  it('takes the address out of a style line before Mermaid sees it', async () => {
    const posted = await load()
    port = (posted.mock.calls[0] as unknown as [unknown, string, MessagePort[]])[2][0]
    const answer = nextAnswer()
    port!.postMessage({ ...request, source: 'stateDiagram-v2\n  [*] --> A\n  classDef hostile background-image:url(/hostile-classdef)\n  class A hostile' })
    await answer
    expect(mermaid.render).toHaveBeenCalledWith('ih-diagram-1', 'stateDiagram-v2\n  [*] --> A\n  classDef hostile background-image:inert-url(/hostile-classdef)\n  class A hostile')
  })

  it('says ready once, on the top window (the app), handing over exactly one port, and draws only what comes over that port', async () => {
    const posted = await load()
    expect(posted).toHaveBeenCalledTimes(1)
    const [message, target, transfer] = posted.mock.calls[0] as unknown as [unknown, string, MessagePort[]]
    expect([message, target]).toEqual([{ type: 'inhouse:diagram:ready' }, '*'])
    expect(transfer).toHaveLength(1)
    port = transfer[0]

    // A request on the window (from its parent, even) is not drawn: only the port's other end asks.
    window.dispatchEvent(new MessageEvent('message', { data: request, source: window, origin: 'http://localhost' }))
    await flush()
    expect(mermaid.render).not.toHaveBeenCalled()

    const answer = nextAnswer()
    port.postMessage(request)
    expect(await answer).toEqual({ type: 'inhouse:diagram:drawn', id: 'ih-diagram-1', svg: '<svg id="ih-diagram-1"></svg>' })
  })

  it('answers a figure over the size the app takes as a draw failure, without sending the figure', async () => {
    const posted = await load()
    port = (posted.mock.calls[0] as unknown as [unknown, string, MessagePort[]])[2][0]
    mermaid.render.mockImplementation(async () => ({ svg: 'x'.repeat(MAX_SVG + 1) }))
    const answer = nextAnswer()
    port!.postMessage(request)
    expect(await answer).toEqual({
      type: 'inhouse:diagram:failed', id: 'ih-diagram-1', stage: 'draw',
      message: `The figure is ${MAX_SVG + 1} characters, more than the ${MAX_SVG} the app takes`,
    })
  })

  it('draws nothing for a port message that is not a draw request', async () => {
    const posted = await load()
    port = (posted.mock.calls[0] as unknown as [unknown, string, MessagePort[]])[2][0]
    port!.postMessage({ ...request, extra: 1 })
    const answer = nextAnswer()
    port!.postMessage(request)
    await answer
    expect(mermaid.render).toHaveBeenCalledTimes(1)
  })

  // P6: the app asks after a load whether this page still holds the port (screens/chat/markdown/diagram-frame.ts).
  it('answers a check at once with "here", draws nothing for it, and takes a check in no other shape', async () => {
    const posted = await load()
    port = (posted.mock.calls[0] as unknown as [unknown, string, MessagePort[]])[2][0]
    port!.postMessage({ type: 'inhouse:diagram:check', extra: 1 })
    const here = nextAnswer()
    port!.postMessage({ type: 'inhouse:diagram:check' })
    expect(await here).toEqual({ type: 'inhouse:diagram:here' })
    expect(mermaid.render).not.toHaveBeenCalled()
  })
})
