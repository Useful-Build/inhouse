// The diagram frame's own script (S-02b): the only code that runs Mermaid. build-support/diagram-frame.ts bundles it, with
// Mermaid and the font's bytes, into /diagram-frame.js, so it is never part of the app's own bundle. The app
// (screens/chat/markdown/diagram-frame.ts) writes the frame's srcdoc page that loads it, sandboxed (`allow-scripts`
// only), and asks for one draw at a time. Before any of that, the page locks itself (lock.ts): once this script has
// started, the page loads nothing more.
import './lock'
import './no-rtc'
import mermaid from 'mermaid'
import { quietStyleAddresses } from '../../shared/style-addresses'
import { MERMAID_CONFIG } from '../screens/chat/markdown/diagram-theme'
import { MAX_SVG, readAppMessage } from '../screens/chat/markdown/diagram-protocol'
import type { DrawRequest, FrameMessage } from '../screens/chat/markdown/diagram-protocol'

/** The font every figure is measured in: the page's @font-face (build-support/diagram-frame.ts), the app's --font-sans. */
const FONT = 'Geist'

// Requests come and answers go over this port alone: its other end goes to the app with `ready`. It belongs to this page,
// so if the frame is ever made to load another page, that page has no way to answer the app.
const channel = new MessageChannel()
const port = channel.port1
const tell = (message: FrameMessage) => port.postMessage(message)
const words = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 2000)

async function draw({ id, source: asked, theme }: DrawRequest) {
  const source = quietStyleAddresses(asked)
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
  const message = readAppMessage(event.data)
  if (!message) {
    console.error('Inhouse diagram frame: a message that is not a draw request was ignored.')
    return
  }
  // The app saw this frame load a page and asks whether this one still holds the port (diagram-frame.ts): at once,
  // not after the draws queued here.
  if (message.type === 'inhouse:diagram:check') return tell({ type: 'inhouse:diagram:here' })
  queue = queue.then(() => draw(message))
}

/** Geist's bytes, which the build puts first in this script (build-support/diagram-frame.ts FONT_GLOBAL). */
declare const __INHOUSE_DIAGRAM_FONT__: string

/**
 * The font every figure is measured in, made from its bytes: no fetch (the frame's page may load nothing but this script).
 * Ready once it is in: a figure measured in a fallback font would be laid out for the wrong text widths.
 */
async function loadFont(): Promise<void> {
  const bytes = Uint8Array.from(atob(__INHOUSE_DIAGRAM_FONT__), c => c.charCodeAt(0))
  const face = new FontFace(FONT, bytes, { weight: '100 900' })
  document.fonts.add(await face.load())
  const faces = await document.fonts.load(`14px ${FONT}`)
  if (faces.length === 0) throw new Error(`${FONT} is not in the page`)
}

// A font that doesn't load leaves the frame silent, and the app gives up on it (diagram-frame.ts) instead of drawing
// mis-sized figures.
loadFont().then(() => {
  // To the app's window, which is the top one (the app can't be framed: its `frame-ancestors 'none'`); this frame's own
  // parent is the app's wrapper page, which runs nothing. `*`: the app's origin isn't known here, and the message holds
  // nothing secret; the port it carries answers only whoever holds its other end.
  window.top!.postMessage({ type: 'inhouse:diagram:ready' } satisfies FrameMessage, '*', [channel.port2])
}).catch(err => { console.error('Inhouse diagram frame: the font did not load.', err) })
