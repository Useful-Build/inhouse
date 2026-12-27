// Draws one diagram. Mermaid never runs in the app's page (S-02b): the source goes to the sandboxed diagram frame
// (diagram-frame.ts), which has no network and no access to the app, and the figure it sends back is untrusted markup that
// tidySvg cleans before anyone sees or saves it. The app's bundle holds no Mermaid at all (build-support/markdown-entry.test.ts).
import type { DiagramTheme } from './diagram-theme'
import { checkSource, tidySvg } from './diagram-svg'
import { drawInFrame } from './diagram-frame'

// The frame takes one draw at a time (Mermaid's config is global in it), so each draw waits for the one before it: two
// diagrams, or a theme change mid-draw, can't swap colours.
let queue: Promise<unknown> = Promise.resolve()

/**
 * The sanitized figure for `source`, in `theme`, drawn in chat `scope`'s frame (diagram-scope.ts). Throws a DiagramError
 * (diagram-error.ts) saying why it wasn't drawn.
 */
export function drawDiagram(source: string, id: string, label: string, theme: DiagramTheme, scope: string): Promise<string> {
  const run = queue.then(async () => {
    checkSource(source)
    return tidySvg(await drawInFrame(id, source, theme, scope), label, id, source)
  })
  // The next draw waits for this one whether it worked or not; its error reaches its own caller through `run`.
  queue = run.then(() => undefined, () => undefined)
  return run
}
