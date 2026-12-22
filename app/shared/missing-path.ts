// What a Worker answers for a path no static file has. Both Workers' configs set `not_found_handling: none`, so such a
// path reaches the Worker: with Cloudflare's own single-page fallback it would get the app's page under whatever
// Cache-Control public/_headers gives the path.
import { respond } from './security-headers.ts'

// The folders whose files `_headers` lets a browser keep. A missing one is a 404 that is never stored: a browser that
// asks for a new build's script a moment too early must not keep a page in the script's place for a year.
const KEPT_FILES = ['/assets/', '/fonts/']

/** A 404 for a missing script or font; for any other path the app's page, asked for as `/`, with that page's headers. */
export function answerMissing(request: Request, assets: { fetch(request: Request): Promise<Response> }, security: readonly [string, string][]): Response | Promise<Response> {
  const url = new URL(request.url)
  if (KEPT_FILES.some(folder => url.pathname.startsWith(folder))) return respond(security, 404)
  return assets.fetch(new Request(new URL('/', url), request))
}
