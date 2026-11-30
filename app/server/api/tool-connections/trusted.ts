// Route 164 (Stage 1 M4-L, N49): trust a connection, or stop. Inhouse team only.
// The hub's SignIn object is the authority on `trusted` and `policyRev` (`ifRev`); D1 receives a monotonic copy of the
// hub's answer and the `connection.trusted` audit line when the revision moved.
import type { ConnectGateway } from '../../../hub/index/contract.ts'
import { ConnectionIdSchema, ConnectionTrustedInputSchema, ConnectionTrustedResultSchema } from '../../../shared/contract/connections.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'
import { readBody, storesOf, writer } from '../../db/handler-kit.ts'
import { apiError, apiJson } from '../../http.ts'
import { connectionFailure, detailOf, inhouseActor, refreshCopy, scopeOf } from './kit.ts'
import type { ConnectionsCtx } from './kit.ts'

const idOf = (c: ConnectionsCtx): string | null => {
  const parsed = ConnectionIdSchema.safeParse(c.params.id)
  return parsed.success ? parsed.data : null
}

/** Route 164, `PUT /api/tools/connections/:id/trusted`. */
export async function setConnectionTrusted(c: ConnectionsCtx): Promise<Response> {
  const actor = inhouseActor(c)
  if (!actor) return apiError('forbidden')
  const id = idOf(c)
  if (!id) return apiError('not_found')
  const body = await readBody(c.request, ConnectionTrustedInputSchema)
  if ('error' in body) return body.error
  const { trusted, ifRev } = body.ok
  const hub = c.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'setTrusted' | 'getConnection'>
  const scope = scopeOf(c, 'tool_connections.trusted')
  const r = await settledAnswer(hub.setTrusted(scope, { actor, accountId: id, trusted, ifRev }))
  if (!r.ok) {
    if (r.error.code !== 'connect_stale') return connectionFailure(r.error)
    const now = await settledAnswer(hub.getConnection(scope, { actor, accountId: id }))
    const text = now.ok ? await storesOf(c).toolConnections.textFor(id, now.value.slug) : null
    return apiError('conflict', { current: now.ok && text ? detailOf(now.value, text) : null })
  }
  const result = ConnectionTrustedResultSchema.parse({ trusted: r.value.trusted, rev: r.value.policyRev })
  await storesOf(c).toolConnections.trusted(id, { trusted: result.trusted, policyRev: result.rev, audit: result.rev !== ifRev }, writer(c))
  // Trust is the copy's own column (written just above, only forward); the sync also brings a row the copy lacks or holds behind.
  await refreshCopy(c, id, 'tool_connections.trusted')
  return apiJson(result)
}
