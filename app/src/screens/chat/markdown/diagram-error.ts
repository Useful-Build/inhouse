// Why a diagram wasn't drawn, as a type the card can read (S-02b), so no caller has to match an error's words.

/**
 * - `syntax`: Mermaid couldn't parse the source (its own message says where).
 * - `draw`: Mermaid parsed it but couldn't lay it out (an image shape whose picture the sandbox won't load, say).
 * - `html`: the figure needs HTML (a `foreignObject`) or holds markup that isn't plain SVG, which the chat doesn't show.
 * - `long`: the source is too long to send to the frame (diagram-frame.ts), or one `style` or `classDef` line is too long
 *   for Mermaid's own style-line pattern to finish in time (checkSource).
 * - `sandbox`: the frame that draws diagrams didn't load, took too long, or broke the message protocol.
 */
export type DiagramWhy = 'syntax' | 'draw' | 'html' | 'long' | 'sandbox'

/** A diagram that wasn't drawn, and why. The message says it in words for the log. */
export class DiagramError extends Error {
  readonly why: DiagramWhy
  constructor(why: DiagramWhy, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DiagramError'
    this.why = why
  }
}
