// The routes outside sign-in: server/index.ts asks here before api.ts. A POST to a `webhookRoutes` path is
// answered by its handler, which authenticates the request itself (Shopify's or Slack's signature); anything else, any other method on
// the same path included, returns null and takes the signed-in path (401 without a JWT). A webhook route needs its
// `webhook` row in the access matrix, or it answers 500 and never runs, as api.ts does for a route without a row.
import type { AccessRow } from '../access-matrix.ts'
import { apiError } from '../http.ts'
import type { WebhookRoute } from '../routes.ts'
import { safeError } from '../safe-error.ts'

/** What a webhook route's handler gets: no principal (the sender's signature stands in for sign-in). */
export interface WebhookContext {
  request: Request
  env: Pick<Env, 'DB' | 'FILES' | 'AUDIT_HASH_KEY' | 'BRAND_AGENT' | 'SHOPIFY_WEBHOOK_SECRETS' | 'SLACK_SIGNING_SECRET' | 'HUB_DELIVERY'>
  ctx: Pick<ExecutionContext, 'waitUntil'>
  requestId: string
  nowMs: number
}
export type WebhookHandler = (c: WebhookContext) => Promise<Response>

export async function serveWebhook(
  table: readonly WebhookRoute[], rows: readonly AccessRow[], request: Request, env: WebhookContext['env'], requestId: string, ctx: WebhookContext['ctx'],
): Promise<Response | null> {
  if (request.method !== 'POST') return null
  const { pathname } = new URL(request.url)
  const route = table.find(r => r.pattern === pathname)
  if (!route) return null
  if (!rows.some(r => r.method === route.method && r.pattern === route.pattern && r.class === 'webhook')) {
    console.error({ event: 'route_without_matrix_row', requestId, method: route.method, pattern: route.pattern })
    return apiError('unknown')
  }
  try {
    return await route.handler({ request, env, ctx, requestId, nowMs: Date.now() })
  } catch (err) {
    console.error({ event: 'api_error', requestId, error: safeError(err) })
    return apiError('unknown')
  }
}
