// The product Worker (P2). Static assets are served before it runs, except /api/* (`assets.run_worker_first`), so
// every request here is an API call, or an asset request the Worker passes to the assets binding. The API's request
// path, and its rules, are server/api.ts. p2-design sections 2 to 4.
import { accessMatrix } from './access-matrix.ts'
import { api } from './api.ts'
import type { ApiParts } from './api.ts'
import { authenticate, checkAccess, checkOrigin } from './auth/index.ts'
import { openStores } from './db/stores.ts'
import { apiError } from './http.ts'
import { publicRoutes, routes, webhookRoutes } from './routes.ts'
import { safeError } from './safe-error.ts'
import { servePublic } from './public/serve.ts'
import { serveWebhook } from './webhooks/serve.ts'

// P3's classes (p3-design section 1), each in its owner's file: the Durable Objects the Worker config binds, and the
// egress entrypoints the Runner registers as intercepts.
export { BrandAgent } from './do/brand-agent/index.ts'
export { Runner } from './do/runner/index.ts'
export { Egress } from './egress/index.ts'
export { WebEgress } from './egress/webfetch.ts'
export { DenyEgress } from './egress/deny.ts'

// `stores`: W2's D1 data layer (server/db/). A handler reaches D1 and R2 only through them (routes.ts, STORE_BINDINGS).
const parts: ApiParts = { authenticate, checkOrigin, checkAccess, stores: env => openStores(env), routes, accessMatrix }

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url)
    // Stage 1 M4-O1b (N40): the public Client ID Metadata Document, outside sign-in (server/public/serve.ts; the config's
    // `run_worker_first` sends this one path here, ahead of the static assets).
    const open = await servePublic(publicRoutes, accessMatrix, request, env, crypto.randomUUID())
    if (open) return open
    if (pathname !== '/api' && !pathname.startsWith('/api/')) return env.ASSETS.fetch(request)
    const requestId = crypto.randomUUID()
    // P8a F2: Shopify's privacy webhooks, the one exception to sign-in, authenticated by Shopify's HMAC (webhooks/serve.ts).
    const hook = await serveWebhook(webhookRoutes, accessMatrix, request, env, requestId)
    if (hook) return hook
    try {
      return await api(parts, request, env, ctx, requestId)
    } catch (err) {
      // Logged with the request id; the answer carries no detail.
      console.error({ event: 'api_error', requestId, error: safeError(err) })
      return apiError('unknown')
    }
  },
} satisfies ExportedHandler<Env>
