// The app's side of the diagram frame (S-02b): Mermaid draws inside a sandboxed iframe, never in the app's own page.
// - The frame is `sandbox="allow-scripts"` with no `allow-same-origin`: its origin is opaque, so it can't read the app's
//   page, cookies, storage or sign-in, and its page's CSP (public/_headers, and the same policy as its first tag) stops
//   every fetch it could make. Whatever a diagram makes Mermaid try while it lays the figure out loads nothing.
// - Its answers are taken only from that frame's window, with the opaque origin (`"null"`), in the exact shapes
//   diagram-protocol.ts reads. Any other window's message (another frame of the app's, say) is ignored; a message from
//   the frame in any other shape, an answer nobody asked for, a second `ready` or a second page load (the frame navigated
//   itself) ends that frame: it is removed, the draw in flight fails, and the next draw starts a fresh one.
// - The figure it returns is untrusted markup: the engine runs it through tidySvg before it is shown or saved.
// One frame serves every draw, one at a time (the engine queues them). It is made on the first draw, not on import.
import { DIAGRAM_FRAME_URL, readFrameMessage } from './diagram-protocol'
import type { DrawRequest } from './diagram-protocol'
import { DiagramError } from './diagram-error'
import type { DiagramTheme } from './diagram-theme'

/** How long the frame's page may take to load Mermaid and its font (about 1.5 MB compressed, cached after the first time). */
export const READY_MS = 60_000
/** How long one draw may take. A draw that hangs (a pattern that backtracks, say) ends the frame. */
export const DRAW_MS = 30_000

interface Pending { id: string; resolve: (svg: string) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
interface Frame {
  iframe: HTMLIFrameElement
  ready: Promise<void>
  isReady: boolean
  loads: number
  pending?: Pending
  end: (err: Error) => void
}

let live: Frame | undefined

function open(): Frame {
  const iframe = document.createElement('iframe')
  iframe.setAttribute('sandbox', 'allow-scripts')
  iframe.referrerPolicy = 'no-referrer'
  iframe.title = 'Diagram drawing'
  iframe.tabIndex = -1
  iframe.inert = true
  iframe.setAttribute('aria-hidden', 'true')
  iframe.dataset.diagramFrame = ''
  // Laid out (Mermaid measures text in it) at the width of the page, as when it drew in the page itself, but never seen
  // and never in the way. In the viewport, so the browser doesn't hold back an off-screen frame's work.
  Object.assign(iframe.style, { position: 'fixed', top: '0', left: '0', width: '100vw', height: '100vh', border: '0', opacity: '0', pointerEvents: 'none', zIndex: '-1' })
  iframe.src = DIAGRAM_FRAME_URL

  let markReady!: () => void
  let failReady!: (err: Error) => void
  const ready = new Promise<void>((resolve, reject) => { markReady = resolve; failReady = reject })
  // Handled here so a frame that ends before anyone waits on it is no unhandled rejection; each draw awaits `ready` itself.
  ready.catch(() => undefined)
  const readyTimer = setTimeout(() => frame.end(new DiagramError('sandbox', 'The diagram frame did not load in time')), READY_MS)

  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow || iframe.contentWindow === null) return
    const message = event.origin === 'null' ? readFrameMessage(event.data) : null
    if (!message) return frame.end(new DiagramError('sandbox', 'The diagram frame sent a message that is not in the protocol'))
    if (message.type === 'inhouse:diagram:ready') {
      if (frame.isReady) return frame.end(new DiagramError('sandbox', 'The diagram frame said it was ready twice'))
      frame.isReady = true
      clearTimeout(readyTimer)
      markReady()
      return
    }
    const pending = frame.pending
    if (!pending || message.id !== pending.id) return frame.end(new DiagramError('sandbox', 'The diagram frame answered a draw nobody asked for'))
    frame.pending = undefined
    clearTimeout(pending.timer)
    if (message.type === 'inhouse:diagram:drawn') pending.resolve(message.svg)
    else if (message.stage === 'parse') pending.reject(new DiagramError('syntax', message.message))
    else pending.reject(new DiagramError('draw', `Mermaid could not draw it: ${message.message}`))
  }
  // The page loads once. Another load means it navigated itself somewhere else: nothing more is sent to it.
  const onLoad = () => {
    frame.loads++
    if (frame.loads > 1) frame.end(new DiagramError('sandbox', 'The diagram frame loaded another page'))
  }

  const frame: Frame = {
    iframe, ready, isReady: false, loads: 0,
    end(err) {
      if (live === frame) live = undefined
      clearTimeout(readyTimer)
      window.removeEventListener('message', onMessage)
      iframe.removeEventListener('load', onLoad)
      iframe.remove()
      failReady(err)
      const pending = frame.pending
      frame.pending = undefined
      if (pending) { clearTimeout(pending.timer); pending.reject(err) }
      console.error('Inhouse: the diagram frame was closed.', err)
    },
  }
  window.addEventListener('message', onMessage)
  iframe.addEventListener('load', onLoad)
  document.body.append(iframe)
  return frame
}

/** The figure's markup for `source`, drawn in the frame. Callers draw one at a time (diagram-engine.ts queues them). */
export async function drawInFrame(id: string, source: string, theme: DiagramTheme): Promise<string> {
  const frame = (live ??= open())
  await frame.ready
  const target = frame.iframe.contentWindow
  if (live !== frame || !target) throw new DiagramError('sandbox', 'The diagram frame closed before the draw')
  if (frame.pending) throw new Error('drawInFrame: a draw is already in flight; diagram-engine.ts draws one at a time')
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => frame.end(new DiagramError('sandbox', 'The diagram took too long to draw')), DRAW_MS)
    frame.pending = { id, resolve, reject, timer }
    const request: DrawRequest = { type: 'inhouse:diagram:draw', id, source, theme }
    // `*`: the frame's origin is opaque, so no other target names it. Only diagrams go to it, and only while it is the
    // page it loaded (onLoad above ends it on a second load).
    target.postMessage(request, '*')
  })
}

/** Removes the frame, if there is one, failing any draw in flight. For tests and teardown. */
export function closeDiagramFrame(): void {
  live?.end(new DiagramError('sandbox', 'The diagram frame was closed'))
}
