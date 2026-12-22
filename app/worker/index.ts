// The demo's Worker. Static assets are served before it runs, so it gets two things: every request to /api/*
// (`assets.run_worker_first`, navigations included) and every path no asset has (`not_found_handling: none`).
import headersFile from '../public/_headers?raw'
import { parseHeaders, respond } from '../shared/security-headers.ts'
import { clientError } from './client-error.ts'

/** The `/*` block of public/_headers. `_headers` doesn't apply to Worker responses, so the Worker sets the same ones. */
const SECURITY_HEADERS = parseHeaders(headersFile)

// The folders whose files `_headers` lets a browser keep. A missing one is a 404 that is never stored. Cloudflare's own
// single-page fallback would answer the app's page there under that folder's Cache-Control, so a browser that asked for
// a new build's script a moment too early would keep a page in the script's place for a year.
const KEPT_FILES = ['/assets/', '/fonts/']

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/api/client-error') return clientError(request, SECURITY_HEADERS)
    if (url.pathname.startsWith('/api/') || KEPT_FILES.some(folder => url.pathname.startsWith(folder))) return respond(SECURITY_HEADERS, 404)
    // Any other path is the app's own: its page, asked for as `/`, with that page's headers.
    return env.ASSETS.fetch(new Request(new URL('/', url), request))
  },
} satisfies ExportedHandler<Env>
