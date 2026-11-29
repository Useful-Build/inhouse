// The routes outside sign-in that aren't webhooks (Stage 1 M4-O1b, route 170): server/index.ts asks here before api.ts,
// next to serve webhooks. The closed list is routes.ts `publicRoutes`; each needs its `webhook`-class row in the access
// matrix (which refuses every principal, so api.ts could never serve one), or it answers 500 and never runs.
// A listed path answers GET and HEAD from its handler; any other method is 405 (it must never fall to the static
// assets, whose single-page fallback would answer a page). Any other path returns null and takes the usual way.
import type { AccessRow } from '../access-matrix.ts'
import { apiError, SECURITY_HEADERS } from '../http.ts'
import type { PublicContext } from '../api/tool-connections/client-id.ts'
import type { PublicRoute } from '../routes.ts'
import { respond } from '../../shared/security-headers.ts'
import { safeError } from '../safe-error.ts'

export async function servePublic(
  table: readonly PublicRoute[], rows: readonly AccessRow[], request: Request, env: PublicContext['env'], requestId: string,
): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  const route = table.find(r => r.pattern === pathname)
  if (!route) return null
  if (!rows.some(r => r.method === route.method && r.pattern === route.pattern && r.class === 'webhook')) {
    console.error({ event: 'route_without_matrix_row', requestId, method: route.method, pattern: route.pattern })
    return apiError('unknown')
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return respond(SECURITY_HEADERS, 405, { headers: { Allow: 'GET, HEAD' } })
  try {
    const res = await route.handler({ request, env, requestId })
    // HEAD: the same status and headers, no body.
    return request.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res
  } catch (err) {
    console.error({ event: 'api_error', requestId, error: safeError(err) })
    return apiError('unknown')
  }
}
