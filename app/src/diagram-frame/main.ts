// The diagram frame's own script (S-02b): the only code that runs Mermaid. build-support/diagram-frame.ts bundles it, with
// Mermaid, into one inline script in the frame's page (served at /diagram-frame with a no-network CSP), so it is never
// part of the app's own bundle. The app (screens/chat/markdown/diagram-frame.ts) frames that page in a sandbox
// (`allow-scripts` only) and asks for one draw at a time.
import mermaid from 'mermaid'
import { MERMAID_CONFIG } from '../screens/chat/markdown/diagram-theme'
import { readDrawRequest } from '../screens/chat/markdown/diagram-protocol'
import type { DrawRequest, FrameMessage } from '../screens/chat/markdown/diagram-protocol'

/** The font every figure is measured in: the page's @font-face (build-support/diagram-frame.ts), the app's --font-sans. */
const FONT = 'Geist'

/** To the app only: `origin` is the origin the request came from, so an answer can't reach any other page. */
const tell = (message: FrameMessage, origin: string) => window.parent.postMessage(message, origin)
const words = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 2000)

async function draw({ id, source, theme }: DrawRequest, origin: string) {
  // Per draw: the colours change with the theme. MERMAID_CONFIG keeps the strict level and locks every key a diagram's own
  // config could use to change how it is drawn (diagram-theme.ts).
  mermaid.initialize({ ...MERMAID_CONFIG, fontFamily: theme.fontFamily, themeVariables: theme.themeVariables })
  try {
    await mermaid.parse(source)
  } catch (err) {
    tell({ type: 'inhouse:diagram:failed', id, stage: 'parse', message: words(err) }, origin)
    return
  }
  try {
    const { svg } = await mermaid.render(id, source)
    tell({ type: 'inhouse:diagram:drawn', id, svg }, origin)
  } catch (err) {
    tell({ type: 'inhouse:diagram:failed', id, stage: 'draw', message: words(err) }, origin)
  }
}

// One draw at a time: Mermaid's config is global, and `initialize` changes it at once.
let queue: Promise<void> = Promise.resolve()
window.addEventListener('message', event => {
  // Only the page that framed this one asks for draws, and only in the request's exact shape.
  if (event.source !== window.parent) return
  const request = readDrawRequest(event.data)
  if (!request) {
    console.error('Inhouse diagram frame: a message that is not a draw request was ignored.')
    return
  }
  queue = queue.then(() => draw(request, event.origin))
})

// Ready once the font is in: a figure measured in a fallback font would be laid out for the wrong text widths. A font that
// doesn't load leaves the frame silent, and the app gives up on it (diagram-frame.ts) instead of drawing mis-sized figures.
document.fonts.load(`14px ${FONT}`).then(
  faces => {
    if (faces.length === 0) throw new Error(`${FONT} is not in the page`)
    // Nothing secret in it, and the app's origin isn't known before its first request.
    window.parent.postMessage({ type: 'inhouse:diagram:ready' } satisfies FrameMessage, '*')
  },
).catch(err => { console.error('Inhouse diagram frame: the font did not load.', err) })
