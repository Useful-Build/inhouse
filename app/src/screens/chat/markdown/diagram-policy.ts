// The diagram frame's two policies (S-02b), in one place so they can't drift apart. Both the app
// (diagram-frame.ts, which writes them into the frame's pages) and the frame's own script
// (src/diagram-frame/lock.ts, which locks its page) read them from here.
//
// Round 4 (GPT, High): the drawing page has to let its one script load, and a CSP source matches an address's path, never
// its query. Left in force for the page's whole life, that one allowance let any code that ran in the frame later ask for
// `/diagram-frame.js?<data>`: a request to the app's own origin with a figure's data in it. So an allowance the page
// needs to start is never one it keeps: the script's first act is to add LOCKED_POLICY to its own page, and from then
// on no directive of the page's names an address at all.

/**
 * Every directive closed but inline style and data: images, neither of which is a request. Fetch directives it doesn't
 * name (`manifest-src`, a prefetch) fall back to `default-src 'none'`.
 */
const policy = (script: string) => `default-src 'none'; script-src ${script}; style-src 'unsafe-inline'; img-src data:; font-src 'none'; media-src 'none'; ` +
  "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"

/**
 * The policy the drawing page is locked with once its script has started: nothing loads, the script's own address
 * included. A policy can only ever be added to a page, never taken away, so nothing that runs there later can undo it.
 */
export const LOCKED_POLICY = policy("'none'")

/**
 * The policy both frame pages are written with: the locked policy, but for the frame's one script by its exact address
 * (the font is made from bytes in the script: no fetch). Its `frame-src 'none'` refuses any navigation of a frame inside
 * the page it is on.
 */
export function framePolicy(scriptUrl: string): string {
  if (!/^https?:\/\/[^\s;,'"]+$/.test(scriptUrl)) throw new Error(`framePolicy: ${scriptUrl} is not a plain address`)
  return policy(scriptUrl)
}
