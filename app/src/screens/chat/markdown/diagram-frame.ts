// The app's side of the diagram frame (S-02b): Mermaid draws inside a sandboxed iframe, never in the app's own page.
// - The frame is two pages the app writes itself, as `srcdoc`, so neither is an address (round 3):
//   - the wrapper: an unsandboxed page that runs nothing and holds only the frame policy (framePolicy), whose
//     `frame-src 'none'` refuses every navigation of the frame inside it before it reaches the network. The app's own
//     policy can't say that: it frames the Library's same-origin previews, so its `frame-src` allows `'self'`;
//   - inside it, the drawing frame: `sandbox="allow-scripts"` with no `allow-same-origin`, so its origin is opaque and it
//     can't read the app's page, cookies or storage, can't open a window and can't navigate the app or the wrapper. Its
//     page loads one script (DIAGRAM_FRAME_SCRIPT, by its exact address) and nothing else: it inherits the app's policy
//     and the wrapper's, and carries the frame policy itself too.
// - Its window sends one message: `ready`, from the drawing frame's window, with the opaque origin (`"null"`), carrying
//   one MessagePort. Every draw and answer then goes over that port, which the frame's own page made: a page the frame was
//   made to navigate to holds no end of it, so it can't answer a draw (round 1). Any other window's message (another
//   frame of the app's, say) is ignored; anything else from the frame's window, a port message in any shape but an
//   answer diagram-protocol.ts reads, an answer nobody asked for, or another page load in either frame ends the frame:
//   it is removed, the draw in flight fails, and the next draw starts a fresh one.
// - Sizes are checked before anything is sent: a source over MAX_SOURCE fails at once (it is never posted), and the
//   frame checks a figure against MAX_SVG before it posts it. The reader checks every answer's size before it is used.
// - The figure it returns is untrusted markup: the engine runs it through tidySvg before it is shown or saved.
// One frame serves every draw, one at a time (the engine queues them). It is made on the first draw, not on import.
import { DIAGRAM_FRAME_SCRIPT, MAX_SOURCE, readDrawRequest, readFrameMessage } from './diagram-protocol'
import type { DrawRequest } from './diagram-protocol'
import { DiagramError } from './diagram-error'
import type { DiagramTheme } from './diagram-theme'

/** How long the frame's page may take to load Mermaid and its font (about 1.5 MB compressed, cached after the first time). */
export const READY_MS = 60_000
/** How long one draw may take. A draw that hangs (a pattern that backtracks, say) ends the frame. */
export const DRAW_MS = 30_000

/**
 * The policy of both frame pages: the frame's one script by its exact address, inline style, data: images, and nothing
 * else: no fetch, font, frame, worker, form or `<base>`, and (`frame-src 'none'`) no navigation of a frame inside it.
 * The font is made from bytes in the script (no fetch).
 */
export function framePolicy(scriptUrl: string): string {
  if (!/^https?:\/\/[^\s;,'"]+$/.test(scriptUrl)) throw new Error(`framePolicy: ${scriptUrl} is not a plain address`)
  return `default-src 'none'; script-src ${scriptUrl}; style-src 'unsafe-inline'; img-src data:; font-src 'none'; media-src 'none'; ` +
    "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
}
const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
const head = (policy: string) => `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${attr(policy)}"><meta http-equiv="x-dns-prefetch-control" content="off">`
/** The wrapper's page: the policy, and nothing that runs. */
export const wrapperPage = (policy: string) => `${head(policy)}<title>Diagram drawing</title><style>html,body{margin:0;height:100%}</style>`
/** The drawing frame's page: the policy, then its one script. Mermaid measures text in the font the script loads. */
export const drawingPage = (policy: string, scriptUrl: string) =>
  `${head(policy)}<title>Diagram</title><style>html,body{margin:0}svg text{font-variant-ligatures:none}</style><script src="${attr(scriptUrl)}"></script>`

interface Pending { id: string; resolve: (svg: string) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
interface Frame {
  wrapper: HTMLIFrameElement
  /** The drawing frame, inside the wrapper once the wrapper has loaded. */
  inner?: HTMLIFrameElement
  ready: Promise<void>
  /** The frame page's port, from its `ready`; every draw goes over it. */
  port?: MessagePort
  pending?: Pending
  end: (err: Error) => void
}

let live: Frame | undefined

const HIDDEN = { position: 'fixed', top: '0', left: '0', width: '100vw', height: '100vh', border: '0', opacity: '0', pointerEvents: 'none', zIndex: '-1' }

function open(): Frame {
  const scriptUrl = new URL(DIAGRAM_FRAME_SCRIPT, location.origin).href
  const policy = framePolicy(scriptUrl)
  const wrapper = document.createElement('iframe')
  wrapper.title = 'Diagram drawing'
  wrapper.tabIndex = -1
  wrapper.inert = true
  wrapper.setAttribute('aria-hidden', 'true')
  wrapper.dataset.diagramFrame = ''
  // Laid out (Mermaid measures text in it) at the width of the page, as when it drew in the page itself, but never seen
  // and never in the way. In the viewport, so the browser doesn't hold back an off-screen frame's work.
  Object.assign(wrapper.style, HIDDEN)
  wrapper.srcdoc = wrapperPage(policy)

  let markReady!: () => void
  let failReady!: (err: Error) => void
  const ready = new Promise<void>((resolve, reject) => { markReady = resolve; failReady = reject })
  // Handled here so a frame that ends before anyone waits on it is no unhandled rejection; each draw awaits `ready` itself.
  ready.catch(() => undefined)
  const readyTimer = setTimeout(() => frame.end(new DiagramError('sandbox', 'The diagram frame did not load in time')), READY_MS)

  const onPortMessage = (event: MessageEvent) => {
    const message = readFrameMessage(event.data)
    if (!message || message.type === 'inhouse:diagram:ready') return frame.end(new DiagramError('sandbox', 'The diagram frame sent a message that is not in the protocol'))
    const pending = frame.pending
    if (!pending || message.id !== pending.id) return frame.end(new DiagramError('sandbox', 'The diagram frame answered a draw nobody asked for'))
    frame.pending = undefined
    clearTimeout(pending.timer)
    if (message.type === 'inhouse:diagram:drawn') pending.resolve(message.svg)
    else if (message.stage === 'parse') pending.reject(new DiagramError('syntax', message.message))
    else pending.reject(new DiagramError('draw', `Mermaid could not draw it: ${message.message}`))
  }
  const onMessage = (event: MessageEvent) => {
    const source = frame.inner?.contentWindow
    if (!source || event.source !== source) return
    if (frame.port) return frame.end(new DiagramError('sandbox', 'The diagram frame sent a second message on its window'))
    const message = event.origin === 'null' ? readFrameMessage(event.data) : null
    const port = event.ports.length === 1 ? event.ports[0] : undefined
    if (message?.type !== 'inhouse:diagram:ready' || !port) return frame.end(new DiagramError('sandbox', 'The diagram frame sent a message that is not in the protocol'))
    frame.port = port
    port.onmessage = onPortMessage
    port.onmessageerror = () => frame.end(new DiagramError('sandbox', 'The diagram frame sent a message that could not be read'))
    clearTimeout(readyTimer)
    markReady()
  }
  // Each page loads once. Another load means it navigated somewhere else (the wrapper's policy refuses any address, so
  // that is an error page at most): nothing more is sent to it.
  let wrapperLoads = 0
  let innerLoads = 0
  const onInnerLoad = () => {
    if (++innerLoads > 1) frame.end(new DiagramError('sandbox', 'The diagram frame loaded another page'))
  }
  const onWrapperLoad = () => {
    if (++wrapperLoads > 1) return frame.end(new DiagramError('sandbox', 'The diagram frame loaded another page'))
    const doc = wrapper.contentDocument
    if (!doc?.body) return frame.end(new DiagramError('sandbox', 'The diagram frame did not open'))
    const inner = doc.createElement('iframe')
    inner.setAttribute('sandbox', 'allow-scripts')
    inner.referrerPolicy = 'no-referrer'
    inner.title = 'Diagram drawing'
    Object.assign(inner.style, { display: 'block', width: '100%', height: '100%', border: '0' })
    inner.addEventListener('load', onInnerLoad)
    inner.srcdoc = drawingPage(policy, scriptUrl)
    frame.inner = inner
    doc.body.append(inner)
  }

  const frame: Frame = {
    wrapper, ready,
    end(err) {
      if (live === frame) live = undefined
      clearTimeout(readyTimer)
      window.removeEventListener('message', onMessage)
      wrapper.removeEventListener('load', onWrapperLoad)
      frame.inner?.removeEventListener('load', onInnerLoad)
      frame.port?.close()
      wrapper.remove()
      failReady(err)
      const pending = frame.pending
      frame.pending = undefined
      if (pending) { clearTimeout(pending.timer); pending.reject(err) }
      console.error('Inhouse: the diagram frame was closed.', err)
    },
  }
  window.addEventListener('message', onMessage)
  wrapper.addEventListener('load', onWrapperLoad)
  document.body.append(wrapper)
  return frame
}

/** The figure's markup for `source`, drawn in the frame. Callers draw one at a time (diagram-engine.ts queues them). */
export async function drawInFrame(id: string, source: string, theme: DiagramTheme): Promise<string> {
  // Checked before anything is sent: an oversized source fails at once, not after a draw's whole wait.
  if (source.length > MAX_SOURCE) throw new DiagramError('long', 'The diagram is over 200,000 characters, which is too long to draw')
  const request: DrawRequest = { type: 'inhouse:diagram:draw', id, source, theme }
  if (!readDrawRequest(request)) throw new Error(`drawInFrame: the request for ${id} is not in the protocol (diagram-protocol.ts)`)
  const frame = (live ??= open())
  await frame.ready
  const port = frame.port
  if (live !== frame || !port) throw new DiagramError('sandbox', 'The diagram frame closed before the draw')
  if (frame.pending) throw new Error('drawInFrame: a draw is already in flight; diagram-engine.ts draws one at a time')
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => frame.end(new DiagramError('sandbox', 'The diagram took too long to draw')), DRAW_MS)
    frame.pending = { id, resolve, reject, timer }
    port.postMessage(request)
  })
}

/** Removes the frame, if there is one, failing any draw in flight. For tests and teardown. */
export function closeDiagramFrame(): void {
  live?.end(new DiagramError('sandbox', 'The diagram frame was closed'))
}
