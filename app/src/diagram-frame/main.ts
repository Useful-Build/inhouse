// The diagram frame's own script (S-02b): the only code that runs Mermaid. build-support/diagram-frame.ts bundles it, with
// Mermaid, into one inline script in the frame's page (served at /diagram-frame with a no-network CSP), so it is never
// part of the app's own bundle. The app (screens/chat/markdown/diagram-frame.ts) frames that page in a sandbox
// (`allow-scripts` only) and asks for one draw at a time.
import mermaid from 'mermaid'
import { MERMAID_CONFIG } from '../screens/chat/markdown/diagram-theme'
import { MAX_SVG, readDrawRequest } from '../screens/chat/markdown/diagram-protocol'
import type { DrawRequest, FrameMessage } from '../screens/chat/markdown/diagram-protocol'

/** The font every figure is measured in: the page's @font-face (build-support/diagram-frame.ts), the app's --font-sans. */
const FONT = 'Geist'

// Requests come and answers go over this port alone: its other end goes to the app with `ready`. It belongs to this page,
// so if the frame is ever made to load another page, that page has no way to answer the app.
const channel = new MessageChannel()
const port = channel.port1
const tell = (message: FrameMessage) => port.postMessage(message)
const words = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 2000)

async function draw({ id, source, theme }: DrawRequest) {
  // Per draw: the colours change with the theme. MERMAID_CONFIG keeps the strict level and locks every key a diagram's own
  // config could use to change how it is drawn (diagram-theme.ts).
  mermaid.initialize({ ...MERMAID_CONFIG, fontFamily: theme.fontFamily, themeVariables: theme.themeVariables })
  try {
    await mermaid.parse(source)
  } catch (err) {
    tell({ type: 'inhouse:diagram:failed', id, stage: 'parse', message: words(err) })
    return
  }
  try {
    const { svg } = await mermaid.render(id, source)
    // Checked before it is sent: the app would refuse it anyway, and this way it says why at once.
    if (svg.length > MAX_SVG) tell({ type: 'inhouse:diagram:failed', id, stage: 'draw', message: `The figure is ${svg.length} characters, more than the ${MAX_SVG} the app takes` })
    else tell({ type: 'inhouse:diagram:drawn', id, svg })
  } catch (err) {
    tell({ type: 'inhouse:diagram:failed', id, stage: 'draw', message: words(err) })
  }
}

// One draw at a time: Mermaid's config is global, and `initialize` changes it at once.
let queue: Promise<void> = Promise.resolve()
port.onmessage = event => {
  // Only the app holds the other end; still, only the request's exact shape is drawn.
  const request = readDrawRequest(event.data)
  if (!request) {
    console.error('Inhouse diagram frame: a message that is not a draw request was ignored.')
    return
  }
  queue = queue.then(() => draw(request))
}

// Ready once the font is in: a figure measured in a fallback font would be laid out for the wrong text widths. A font that
// doesn't load leaves the frame silent, and the app gives up on it (diagram-frame.ts) instead of drawing mis-sized figures.
document.fonts.load(`14px ${FONT}`).then(
  faces => {
    if (faces.length === 0) throw new Error(`${FONT} is not in the page`)
    // `*`: the app's origin isn't known here, and the message holds nothing secret; the port it carries answers only
    // whoever holds its other end, and the frame's parent is the only window it goes to.
    window.parent.postMessage({ type: 'inhouse:diagram:ready' } satisfies FrameMessage, '*', [channel.port2])
  },
).catch(err => { console.error('Inhouse diagram frame: the font did not load.', err) })
