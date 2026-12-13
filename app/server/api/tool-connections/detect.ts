// Routes 160 and 167: detect an address, and the connection check.
// An Admin, each `baseline`. The hub does the asking and the deciding; the handler checks the caller again,
// reads the body (160) and answers what the hub said.
// - 160 asks the address with no credential and answers an outcome, one reason when it refuses, the era it found and the
//   addresses by purpose. Never a body, a header or a server's text: the hub carries none. An answer that fails the contract
//   is `metadata_unreadable`, not an error.
// - 167 lists with the credential the record holds, then with none, which must be refused.
// - A refusal is the hub's `connect_refused` with one reason from the fixed list (shared/connect-reasons.ts), and is
//   answered `invalid` with that reason as `error.reason` (kit.ts `connectionFailure`). A message that names no listed
//   reason is `unknown` (500), never echoed. Nothing is written: no audit line, no copy (a check changes nothing; prepare is route 161's).
import { ConnectionCheckResultSchema, ConnectionIdSchema, DetectAnswerSchema, DetectInputSchema } from '../../../shared/contract/connections.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'
import type { ConnectGateway } from '../../../hub/index/contract.ts'
import { apiError, apiJson } from '../../http.ts'
import { readBody } from '../../db/handler-kit.ts'
import { actorOf, connectionFailure, scopeOf } from './kit.ts'
import type { ConnectionsCtx } from './kit.ts'

/** The ConnectGateway methods these routes call (the binding is typed a bare `Service`, as kit.ts says). */
type DetectGateway = Pick<ConnectGateway, 'detectConnection' | 'checkConnection'>
const gatewayOf = (c: ConnectionsCtx): DetectGateway => c.env.HUB_CONNECT as unknown as DetectGateway

/** Route 160, `POST /api/tools/connections/detect`. */
export async function detectConnection(c: ConnectionsCtx): Promise<Response> {
  const actor = actorOf(c)
  if (!actor) return apiError('forbidden')
  const body = await readBody(c.request, DetectInputSchema)
  if ('error' in body) return body.error
  const r = await settledAnswer(gatewayOf(c).detectConnection(scopeOf(c, 'tool_connections.detect'), { actor, url: body.ok.url }))
  if (!r.ok) return connectionFailure(r.error)
  // An answer that doesn't fit the contract (an address past its bounds, say) is a refusal with a listed reason, never a 500.
  const answer = DetectAnswerSchema.safeParse(r.value)
  return answer.success ? apiJson(answer.data) : apiError('invalid', { reason: 'metadata_unreadable' })
}

/** Route 167, `POST /api/tools/connections/:id/check`. */
export async function checkConnection(c: ConnectionsCtx): Promise<Response> {
  const actor = actorOf(c)
  if (!actor) return apiError('forbidden')
  const id = ConnectionIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const r = await settledAnswer(gatewayOf(c).checkConnection(scopeOf(c, 'tool_connections.check'), { actor, accountId: id.data }))
  if (!r.ok) return connectionFailure(r.error)
  return apiJson(ConnectionCheckResultSchema.parse(r.value))
}
