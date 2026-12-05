// The app's side of the diagram frame (S-02b): Mermaid draws inside a sandboxed iframe, never in the app's own page.
// - The frame is two pages:
//   - the wrapper (P6): an empty unsandboxed page at the app's own address, DIAGRAM_WRAPPER_PAGE, served under the
//     wrapper's policy alone (diagram-policy.ts WRAPPER_POLICY, as its header). It runs nothing, and its `frame-src
//     'none'` refuses every navigation of the frame inside it before it reaches the network. The app's own policy can't
//     say that: it frames the Library's same-origin previews, so its `frame-src` allows `'self'`. It was a `srcdoc` (round
//     3), but Firefox reads `'self'` in a policy the drawing page inherits against the address of the page it came from
//     (Gecko bug 1721296), and a srcdoc's is `about:srcdoc`, so in Firefox the drawing page could load no script. It is
//     the app's to load and holds no data; the drawing frame can't navigate it (a sandboxed frame navigates only itself);
//   - inside it, the drawing frame: `sandbox="allow-scripts"` with no `allow-same-origin`, so its origin is opaque and it
//     can't read the app's page, cookies or storage, can't open a window and can't navigate the app or the wrapper. Its
//     page is a `srcdoc` the app writes (round 3: no address), and loads one script (DIAGRAM_FRAME_SCRIPT, by its exact
//     address) and nothing else: it inherits the wrapper's policy and carries the frame policy (framePolicy) itself too.
//     That script's first act is to lock the page
//     (src/diagram-frame/lock.ts adds diagram-policy.ts's LOCKED_POLICY), so once it has started nothing loads, its own
//     address with a query included (round 4).
// - Its window sends one message: `ready`, from the drawing frame's window, with the opaque origin (`"null"`), carrying
//   one MessagePort. Every draw and answer then goes over that port, which the frame's own page made: a page the frame was
//   made to navigate to holds no end of it, so it can't answer a draw (round 1). Any other window's message (another
//   frame of the app's, say) is ignored; anything else from the frame's window, a port message in any shape but an
//   answer diagram-protocol.ts reads, an answer nobody asked for, or another page in either frame ends the frame: it is
//   removed, the draw in flight fails, and the next draw starts a fresh one.
// - P6 (#923, every engine): the frame is ready on its page's `ready`, never by counting loads. An engine may report a
//   load for the empty page a frame starts on (Firefox), and the drawing page's own load can come before or after its
//   `ready`. So the wrapper's loads are told apart by its document (it is the app's own origin): its first empty page is
//   skipped, its own page (by its address and its marker) builds the drawing frame, and anything else, or any load after
//   that, ends it. The drawing frame's are opaque to
//   the app: after `ready`, each load asks the page over its port whether it is still there (`check`). Only the page that
//   said ready holds that port, so a page the frame was navigated to can't answer, and the frame ends after CHECK_MS.
// - Sizes are checked before anything is sent: a source over MAX_SOURCE fails at once (it is never posted), and the
//   frame checks a figure against MAX_SVG before it posts it. The reader checks every answer's size before it is used.
// - The figure it returns is untrusted markup: the engine runs it through tidySvg before it is shown or saved.
// One frame serves every draw of one chat (its `scope`), one at a time (the engine queues them). It is made on the first
// draw, not on import, and a draw for another chat ends it and starts a fresh one (P6, #923 round 2): a figure that found
// a way to run script there can't read the next chat's diagrams.
// - After a frame fails to load in time, draws fail at once for READY_RETRY_MS instead of each waiting READY_MS again
//   (P6, #923 round 1): an answer with ten diagrams would otherwise wait ten minutes.
import { DIAGRAM_FRAME_SCRIPT, DIAGRAM_WRAPPER_PAGE, MAX_SOURCE, readDrawRequest, readFrameMessage } from './diagram-protocol'
import type { AppMessage, DrawRequest } from './diagram-protocol'
import { DiagramError } from './diagram-error'
import { framePolicy } from './diagram-policy'
import type { DiagramTheme } from './diagram-theme'

export { framePolicy, LOCKED_POLICY } from './diagram-policy'

/** How long the frame's page may take to load Mermaid and its font (about 1.5 MB compressed, cached after the first time). */
export const READY_MS = 60_000
/** How long one draw may take. A draw that hangs (a pattern that backtracks, say) ends the frame. */
export const DRAW_MS = 30_000
/** How long the drawing page has to answer a `check` after its frame reports a load (a draw in flight may hold it). */
export const CHECK_MS = 10_000
/** After a frame didn't load in time, how long every draw fails at once rather than trying another frame. */
export const READY_RETRY_MS = 120_000

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
/** The drawing frame's page: the policy, then its one script. Mermaid measures text in the font the script loads. */
export const drawingPage = (policy: string, scriptUrl: string) =>
  `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${attr(policy)}"><meta http-equiv="x-dns-prefetch-control" content="off">` +
  `<title>Diagram</title><style>html,body{margin:0}svg text{font-variant-ligatures:none}</style><script src="${attr(scriptUrl)}"></script>`

interface Pending { id: string; resolve: (svg: string) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
interface Frame {
  /** The chat whose diagrams this frame draws. */
  scope: string
  wrapper: HTMLIFrameElement
  /** The drawing frame, inside the wrapper once the wrapper has loaded. */
  inner?: HTMLIFrameElement
  ready: Promise<void>
  /** The frame page's port, from its `ready`; every draw goes over it. */
  port?: MessagePort
  /** While a `check` waits for its answer: settles when it is answered or the frame ends. */
  checking?: Promise<void>
  /** The frame ended because its page stopped answering (it was navigated), not for anything a draw did. */
  lostPage?: boolean
  pending?: Pending
  end: (err: Error) => void
}

let live: Frame | undefined
/** When the last frame gave up waiting for its page's `ready`. */
let readyGaveUpAt: number | undefined

const HIDDEN = { position: 'fixed', top: '0', left: '0', width: '100vw', height: '100vh', border: '0', opacity: '0', pointerEvents: 'none', zIndex: '-1' }

function open(scope: string): Frame {
  const scriptUrl = new URL(DIAGRAM_FRAME_SCRIPT, location.origin).href
  const policy = framePolicy(scriptUrl)
  const wrapperUrl = new URL(DIAGRAM_WRAPPER_PAGE, location.origin).href
  const wrapper = document.createElement('iframe')
  wrapper.title = 'Diagram drawing'
  wrapper.tabIndex = -1
  wrapper.inert = true
  wrapper.setAttribute('aria-hidden', 'true')
  wrapper.dataset.diagramFrame = ''
  // Laid out (Mermaid measures text in it) at the width of the page, as when it drew in the page itself, but never seen
  // and never in the way. In the viewport, so the browser doesn't hold back an off-screen frame's work.
  Object.assign(wrapper.style, HIDDEN)
  wrapper.src = wrapperUrl

  let markReady!: () => void
  let failReady!: (err: Error) => void
  const ready = new Promise<void>((resolve, reject) => { markReady = resolve; failReady = reject })
  // Handled here so a frame that ends before anyone waits on it is no unhandled rejection; each draw awaits `ready` itself.
  ready.catch(() => undefined)
  const readyTimer = setTimeout(() => {
    readyGaveUpAt = Date.now()
    frame.end(new DiagramError('sandbox', 'The diagram frame did not load in time'))
  }, READY_MS)
  /** Set while a `check` waits for its answer. */
  let checkTimer: ReturnType<typeof setTimeout> | undefined
  let checked: (() => void) | undefined
  const send = (message: AppMessage) => frame.port!.postMessage(message)

  const lostPage = () => {
    frame.lostPage = true
    frame.end(new DiagramError('sandbox', 'The diagram frame loaded another page'))
  }

  const onPortMessage = (event: MessageEvent) => {
    const message = readFrameMessage(event.data)
    if (!message || message.type === 'inhouse:diagram:ready') return frame.end(new DiagramError('sandbox', 'The diagram frame sent a message that is not in the protocol'))
    if (message.type === 'inhouse:diagram:here') {
      if (checkTimer === undefined) return frame.end(new DiagramError('sandbox', 'The diagram frame answered a check nobody asked for'))
      clearTimeout(checkTimer)
      checkTimer = undefined
      frame.checking = undefined
      checked?.()
      return
    }
    const pending = frame.pending
    if (!pending || message.id !== pending.id) return frame.end(new DiagramError('sandbox', 'The diagram frame answered a draw nobody asked for'))
    frame.pending = undefined
    clearTimeout(pending.timer)
    // A check started during this draw was given the draw's time; the draw has answered, so it has the check's time now.
    if (checkTimer !== undefined) {
      clearTimeout(checkTimer)
      checkTimer = setTimeout(lostPage, CHECK_MS)
    }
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
  // A page the frame was navigated to (the wrapper's policy refuses any address, so an error page at most) is sent
  // nothing more. The drawing frame's loads aren't counted (see the head of this file): before `ready` only the frame's
  // own pages have run, and after it a load is checked. One check at a time covers any loads that come together. While
  // a draw is in flight the page answers only once the draw is done, so the check gets the draw's time (P6, Fable: a
  // draw over CHECK_MS ended a healthy frame).
  const onInnerLoad = () => {
    if (!frame.port || checkTimer !== undefined) return
    checkTimer = setTimeout(lostPage, frame.pending ? DRAW_MS : CHECK_MS)
    frame.checking = new Promise(resolve => { checked = resolve })
    send({ type: 'inhouse:diagram:check' })
  }
  const onWrapperLoad = () => {
    if (frame.inner) return frame.end(new DiagramError('sandbox', 'The diagram frame loaded another page'))
    const doc = wrapper.contentDocument
    // The empty page an iframe starts on, which an engine may report a load for before the wrapper's own page.
    if (doc?.URL === 'about:blank') return
    if (doc?.URL !== wrapperUrl || !doc.documentElement.hasAttribute('data-diagram-wrapper') || !doc.body) return frame.end(new DiagramError('sandbox', 'The diagram frame did not open'))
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
    scope, wrapper, ready,
    end(err) {
      if (live === frame) live = undefined
      clearTimeout(readyTimer)
      clearTimeout(checkTimer)
      checked?.()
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

/**
 * The figure's markup for `source`, drawn in the frame for chat `scope` (another chat's frame is ended first). Callers
 * draw one at a time (diagram-engine.ts queues them). `retried` is its own: set when it draws again in a fresh frame.
 */
export async function drawInFrame(id: string, source: string, theme: DiagramTheme, scope: string, retried = false): Promise<string> {
  // Checked before anything is sent: an oversized source fails at once, not after a draw's whole wait.
  if (source.length > MAX_SOURCE) throw new DiagramError('long', 'The diagram is over 200,000 characters, which is too long to draw')
  const request: DrawRequest = { type: 'inhouse:diagram:draw', id, source, theme }
  if (!readDrawRequest(request)) throw new Error(`drawInFrame: the request for ${id} is not in the protocol (diagram-protocol.ts)`)
  if (readyGaveUpAt !== undefined && Date.now() - readyGaveUpAt < READY_RETRY_MS) {
    throw new DiagramError('sandbox', 'The diagram frame did not load a moment ago, so it is not tried again yet')
  }
  if (live && live.scope !== scope) live.end(new DiagramError('sandbox', 'The diagram frame was closed for another chat'))
  const frame = (live ??= open(scope))
  await frame.ready
  // A load is being checked: nothing is sent until the page answers. A frame that lost its page (it was navigated) is no
  // fault of this diagram's, so it draws in a fresh frame, once.
  await frame.checking
  if (frame.lostPage && !retried) return drawInFrame(id, source, theme, scope, true)
  const port = frame.port
  if (live !== frame || !port) throw new DiagramError('sandbox', 'The diagram frame closed before the draw')
  if (frame.pending) throw new Error('drawInFrame: a draw is already in flight; diagram-engine.ts draws one at a time')
  const drawn = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      // A load during the draw that the page never answered: it was the page that went, not the draw that hung.
      if (frame.checking) {
        frame.lostPage = true
        return frame.end(new DiagramError('sandbox', 'The diagram frame loaded another page'))
      }
      frame.end(new DiagramError('sandbox', 'The diagram took too long to draw'))
    }, DRAW_MS)
    frame.pending = { id, resolve, reject, timer }
    port.postMessage(request satisfies AppMessage)
  })
  // A frame that lost its page while this draw was in flight is no fault of this diagram's either: it draws again in a
  // fresh frame, once (P6, Fable).
  return retried ? drawn : drawn.catch((err: unknown) => {
    if (frame.lostPage) return drawInFrame(id, source, theme, scope, true)
    throw err
  })
}

/** Removes the frame, if there is one, failing any draw in flight. For tests and teardown. */
export function closeDiagramFrame(): void {
  live?.end(new DiagramError('sandbox', 'The diagram frame was closed'))
}
