// The demo's Worker. Static assets are served before it runs, so it gets two things: every request to /api/*
// (`assets.run_worker_first`, navigations included) and every path no asset has (`not_found_handling: none`).
import headersFile from '../public/_headers?raw'
import { answerMissing } from '../shared/missing-path.ts'
import { parseHeaders, respond } from '../shared/security-headers.ts'
import { clientError } from './client-error.ts'

/** The `/*` block of public/_headers. `_headers` doesn't apply to Worker responses, so the Worker sets the same ones. */
const SECURITY_HEADERS = parseHeaders(headersFile)

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (pathname === '/api/client-error') return clientError(request, SECURITY_HEADERS)
    return pathname.startsWith('/api/') ? respond(SECURITY_HEADERS, 404) : answerMissing(request, env.ASSETS, SECURITY_HEADERS)
  },
} satisfies ExportedHandler<Env>
