// The chat socket: route 34, the WebSocket upgrade. The request path
// has already authenticated the caller (401 without a valid sign-in), checked the upgrade's `Origin` and the row. This
// handler names who the socket is for in `x-inhouse-principal` (any copy the request brought is dropped: only the
// fields set here reach the object) and hands the upgrade to the BrandAgent, which holds the socket (sockets.ts).
// Every attach is checked there against the run's owner, so a person's or the smoke member's socket is their own
// object (`requireObject` with themselves, like a list), an Admin's too. Nobody else gets a socket (one door).
import { apiError } from '../http.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { PRINCIPAL_HEADER, SOCKET_REQUEST_ID_HEADER } from '../do/brand-agent/sockets.ts'
import type { SocketPrincipal } from '../do/brand-agent/sockets.ts'
import type { Handler, HandlerContext } from '../routes.ts'

/** Who the socket is for, or the refusal. */
function socketPrincipal(c: HandlerContext): SocketPrincipal | Response {
  const p = c.principal
  if (p.kind === 'person') {
    c.access.requireObject({ ownerId: p.memberId })
    return { kind: 'person', memberId: p.memberId, role: p.role, expMs: p.expMs }
  }
  if (p.kind === 'service' && p.name === 'smoke') {
    c.access.requireObject({ ownerId: p.memberId })
    return { kind: 'smoke', memberId: p.memberId, role: null, expMs: null }
  }
  return apiError('forbidden')
}

/** Route 34, `GET /api/socket?v=` (upgrade). A plain GET is 400: this route only upgrades. */
export const openSocket: Handler = async (c: HandlerContext) => {
  if (c.request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return apiError('invalid')
  const who = socketPrincipal(c)
  if (who instanceof Response) return who
  // A new request with only what the object reads: the upgrade, the version in the URL, the principal set here and the
  // request id the socket's log lines carry.
  const headers = new Headers({ Upgrade: 'websocket', [PRINCIPAL_HEADER]: JSON.stringify(who), [SOCKET_REQUEST_ID_HEADER]: c.requestId })
  return brandAgent(c.env).fetch(new Request(c.request.url, { method: 'GET', headers }))
}
