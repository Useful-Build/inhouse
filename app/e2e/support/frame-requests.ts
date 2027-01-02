// Which of the requests a page made while diagrams drew are a diagram's doing (e2e/diagram-types.spec.ts). Round 4
// (GPT, High): the filter took the diagram frame's script by its path and type alone, so a request for
// `/diagram-frame.js?<data>` from inside the frame (the policy's script source matches a path, never a query) passed as
// the app's own. Now the frame's script is one request at its exact address; any other form of it is a diagram's.
// The frame's wrapper page is the app's too, the same way: one page load at its exact address.

/** A request as the filter reads it: its full address (query included), Playwright's resource type, and whether the browser stopped it before it left. */
export type Asked = { url: string; type: string; blocked: boolean }

/**
 * The requests that left the browser and are not the app's own, each as `type address`. The app's own: a script,
 * stylesheet or font under the build's `/assets/`, a font under `/fonts/` with no query (the app's self-hosted faces,
 * which the browser fetches when text first needs one), the diagram frame's script (`frameScript`, its full address),
 * once, and the frame's wrapper page (`wrapperPage`, its full address), once, as a page. A second request for the
 * script or the page, the same address with any query, or that path anywhere else is counted.
 */
export function strayRequests(asked: readonly Asked[], frameScript: string, wrapperPage: string): string[] {
  let frameScripts = 0
  let wrapperPages = 0
  return asked.filter(r => {
    if (r.blocked) return false
    if (r.url === frameScript) return r.type !== 'script' || ++frameScripts > 1
    if (r.url === wrapperPage) return r.type !== 'document' || ++wrapperPages > 1
    const url = new URL(r.url)
    if (url.origin !== new URL(frameScript).origin) return true
    // `href` keeps a bare `?`, which `search` drops.
    if (r.type === 'font' && url.pathname.startsWith('/fonts/') && !url.href.includes('?')) return false
    return !(url.pathname.startsWith('/assets/') && ['script', 'stylesheet', 'font'].includes(r.type))
  }).map(r => `${r.type} ${r.url}`)
}
