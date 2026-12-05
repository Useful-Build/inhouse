// The diagram frame's policies (S-02b), in one place so they can't drift apart. The app (diagram-frame.ts, which writes
// the drawing page), the frame's own script (src/diagram-frame/lock.ts, which locks its page) and the build
// (build-support/diagram-frame.ts, which serves the wrapper page) read them from here.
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
 * The policy the drawing page is written with: the locked policy, but for the frame's one script by its exact address
 * (the font is made from bytes in the script: no fetch). Its `frame-src 'none'` refuses any navigation of a frame inside
 * the page it is on.
 */
export function framePolicy(scriptUrl: string): string {
  if (!/^https?:\/\/[^\s;,'"]+$/.test(scriptUrl)) throw new Error(`framePolicy: ${scriptUrl} is not a plain address`)
  return policy(scriptUrl)
}

/**
 * P6: the wrapper page's policy, its header (public/_headers' DIAGRAM_WRAPPER_PAGE block, which a unit test pins to
 * this). The locked policy with `script-src 'self'`: the wrapper runs nothing, but the drawing page inherits this policy,
 * and the frame's script is the app's own. In every engine that `'self'` is the app's origin, as the wrapper is a page at
 * the app's address (Firefox resolves an inherited `'self'` against that address, so a srcdoc wrapper's matched nothing).
 * The drawing page narrows it to the one script, and its lock to none. Its `frame-src 'none'` refuses every navigation of
 * the drawing frame; `frame-ancestors 'self'` lets only the app frame it.
 */
export const WRAPPER_POLICY = `${policy("'self'")}; frame-ancestors 'self'`

/**
 * The same policy in the wrapper page itself, as a meta (build-support/diagram-frame.ts WRAPPER_HTML), less
 * `frame-ancestors`, which a meta can't carry (P6, Fable): served anywhere without its `_headers` block, the page still
 * refuses every navigation of the drawing frame and every load. A meta on a page at an address has no Gecko bug.
 */
export const WRAPPER_PAGE_POLICY = policy("'self'")
