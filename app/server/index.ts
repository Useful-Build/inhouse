// The product Worker. Static assets are served before it runs, except the paths `assets.run_worker_first` lists, so
// every request here is an API call, the public client ID page, a path under or another spelling of an open path, or
// a request the Worker passes to the assets binding (a path with a dot that isn't a static file). The API's request
// path, and its rules, are server/api.ts.
import { tracing } from 'cloudflare:workers'
import { accessMatrix } from './access-matrix.ts'
import { brandAgent } from './do/brand-agent/client.ts'
import { api } from './api.ts'
import type { ApiParts } from './api.ts'
import { authenticate, checkAccess, checkOrigin } from './auth/index.ts'
import { openStores } from './db/stores.ts'
import { apiError, SECURITY_HEADERS, withRequestId } from './http.ts'
import { publicRoutes, routes, webhookRoutes } from './routes.ts'
import { safeError } from './safe-error.ts'
import { installTracing } from './trace/span.ts'
import { servePublic } from './public/serve.ts'
import { serveWebhook } from './webhooks/serve.ts'
import { respond } from '../shared/security-headers.ts'

// Custom spans (trace/span.ts) on, for this Worker and every Durable Object and entrypoint it exports.
installTracing(tracing)

// The Durable Object classes, each in its owner's file: the Durable Objects the Worker config binds, and the
// egress entrypoints the Runner registers as intercepts.
export { BrandAgent } from './do/brand-agent/index.ts'
export { Runner } from './do/runner/index.ts'
export { Egress } from './egress/index.ts'
export { WebEgress } from './egress/webfetch.ts'
export { DenyEgress } from './egress/deny.ts'

// `stores`: the D1 data layer (server/db/). A handler reaches D1 and R2 only through them (routes.ts, STORE_BINDINGS).
// `changed`: a write row's lists to the open tabs, through the BrandAgent that holds the sockets.
const parts: ApiParts = {
  authenticate, checkOrigin, checkAccess, stores: env => openStores(env), routes, accessMatrix,
  changed: (env, lists, ownerId) => brandAgent(env).listsChanged(lists, ownerId),
}

// The paths Access lets through without a sign-in (a Bypass app each, set by the ops repo) are open with everything
// under them, as an Access path covers its sub-paths. Access matches case-insensitively and the assets binding
// percent-decodes the path and collapses repeated slashes, so /OAUTH/CLIENT.JSON/x and /oauth/client.json%2Fx are open and routable too. The check
// therefore reads the decoded, lowercased, slash-collapsed path. Under an open path, and on any other spelling of one, only a 404
// answers: the config's `run_worker_first` sends every path with a dot here (each open path has one, and so does every
// spelling of it), so the single-page fallback (the app's page) is never served past Access. The exact paths
// themselves are the client ID page and the static script.
const OPEN_PATHS = ['/oauth/client.json', '/diagram-frame.js']

// A path that doesn't decode can't be told apart from a hidden spelling of an open path, so it gets the 404 too.
function pastOpenPath(pathname: string): boolean {
  let decoded: string
  try { decoded = decodeURIComponent(pathname) } catch { return true }
  // The assets binding collapses repeated slashes, so `//oauth/client.json/x` is `/oauth/client.json/x` there.
  const p = decoded.toLowerCase().replace(/\/+/g, '/')
  return OPEN_PATHS.some(o => p.startsWith(`${o}/`) || (p === o && pathname !== o))
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url)
    // The public Client ID Metadata Document, outside sign-in (server/public/serve.ts; the config's
    // `run_worker_first` sends every dotted path here, this one included, ahead of the static assets).
    const open = await servePublic(publicRoutes, accessMatrix, request, env, crypto.randomUUID())
    if (open) return open
    // `/api/*` is the API's alone: its own router and sign-in decide, whatever its encoding.
    if (pathname !== '/api' && !pathname.startsWith('/api/')) {
      return pastOpenPath(pathname) ? respond(SECURITY_HEADERS, 404) : env.ASSETS.fetch(request)
    }
    const requestId = crypto.randomUUID()
    // Every `/api` answer names its request id, the one its logs, spans and the turn it starts carry.
    return withRequestId(await serveApi(request, env, ctx, requestId), requestId)
  },
} satisfies ExportedHandler<Env>

async function serveApi(request: Request, env: Env, ctx: ExecutionContext, requestId: string): Promise<Response> {
  // Shopify's privacy webhooks, the one exception to sign-in, authenticated by Shopify's HMAC (webhooks/serve.ts).
  const hook = await serveWebhook(webhookRoutes, accessMatrix, request, env, requestId)
  if (hook) return hook
  try {
    return await api(parts, request, env, ctx, requestId)
  } catch (err) {
    // Logged with the request id; the answer carries no detail.
    console.error({ event: 'api_error', requestId, error: safeError(err) })
    return apiError('unknown')
  }
}
