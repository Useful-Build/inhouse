// Routes 160 and 167 (Stage 1 M4-D, N37 to N39; section 6 of the M4 plan): detect an address, and the connection check.
// Inhouse team only, each `technical`. The hub does the asking and the deciding; the handler checks the caller again,
// refuses while the build switch is off (switch.ts, N51: no deployable build asks the open internet or lists a tool
// before M4-J's switch PR), reads the body (160) and answers what the hub said.
// - 160 asks the address with no credential and answers an outcome, one reason when it refuses, the era it found and the
//   addresses by purpose. Never a body, a header or a server's text: the hub carries none. An answer that fails the contract
//   is `metadata_unreadable`, not an error.
// - 167 lists with the credential the record holds, then with none, which must be refused (N39).
// - A refusal is the hub's `connect_refused` with one reason from the fixed list (N38, shared/connect-reasons.ts), and is
//   answered `invalid` with that reason as `error.reason`. A message that names no listed reason is `unknown` (500), never
//   echoed. Nothing is written: no audit line, no copy (a check changes nothing; prepare is route 161's).
import { ConnectionCheckResultSchema, ConnectionIdSchema, DetectAnswerSchema, DetectInputSchema } from '../../../shared/contract/connections.ts'
import { isConnectReasonCode } from '../../../shared/connect-reasons.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'
import type { ConnectGateway, HubError } from '../../../hub/index/contract.ts'
import { apiError, apiJson } from '../../http.ts'
import { readBody } from '../../db/handler-kit.ts'
import { actorOf, connectionFailure, inhouseActor, scopeOf } from './kit.ts'
import type { ConnectionsCtx } from './kit.ts'
import { compiledConnectionsBuild, connectionsOn } from './switch.ts'
import type { ConnectionsBuild } from './switch.ts'

/** The ConnectGateway methods these routes call (the binding is typed a bare `Service`, as kit.ts says). */
type DetectGateway = Pick<ConnectGateway, 'detectConnection' | 'checkConnection'>
const gatewayOf = (c: ConnectionsCtx): DetectGateway => c.env.HUB_CONNECT as unknown as DetectGateway

/** The hub's text for `connect_refused` (hub/index/errors.ts), up to where the reason starts. */
const REFUSED = 'connect refused by the provider: '

/** The reason after that text when it is a listed one; null for anything else. */
export function reasonOf(refusal: HubError): string | null {
  if (!refusal.message.startsWith(REFUSED)) return null
  const reason = refusal.message.slice(REFUSED.length)
  return isConnectReasonCode(reason) ? reason : null
}

/**
 * A hub refusal of detect or the check, by its code and a listed reason alone (the hub's message is never echoed): a
 * refusal with a reason is `invalid` with it; a connection that moved or is paused is `conflict`; anything else is
 * kit.ts's answer for that code.
 */
export function checkFailure(error: HubError): Response {
  if (error.code === 'connect_refused') {
    const reason = reasonOf(error)
    return reason === null ? apiError('unknown') : apiError('invalid', { reason })
  }
  if (error.code === 'paused' || error.code === 'not_configured' || error.code === 'definition_changed') return apiError('conflict')
  return connectionFailure(error)
}

/** The handlers, over the build's compiled switch (`build` stands in for it in the unit tests only). */
export function detectHandlers(build: ConnectionsBuild = compiledConnectionsBuild()) {
  /** Route 160, `POST /api/tools/connections/detect`. */
  async function detect(c: ConnectionsCtx): Promise<Response> {
    const actor = inhouseActor(c)
    if (!actor) return apiError('forbidden')
    if (!connectionsOn(build, c.env)) return apiError('forbidden', { reason: 'connections_off' })
    const body = await readBody(c.request, DetectInputSchema)
    if ('error' in body) return body.error
    const r = await settledAnswer(gatewayOf(c).detectConnection(scopeOf(c, 'tool_connections.detect'), { actor, url: body.ok.url }))
    if (!r.ok) return checkFailure(r.error)
    // An answer that doesn't fit the contract (an address past its bounds, say) is a refusal with a listed reason, never a 500.
    const answer = DetectAnswerSchema.safeParse(r.value)
    return answer.success ? apiJson(answer.data) : apiError('invalid', { reason: 'metadata_unreadable' })
  }

  /** Route 167, `POST /api/tools/connections/:id/check`. */
  async function check(c: ConnectionsCtx): Promise<Response> {
    const actor = actorOf(c)
    if (!actor || actor.kind !== 'inhouse') return apiError('forbidden')
    if (!connectionsOn(build, c.env)) return apiError('forbidden', { reason: 'connections_off' })
    const id = ConnectionIdSchema.safeParse(c.params.id)
    if (!id.success) return apiError('not_found')
    const r = await settledAnswer(gatewayOf(c).checkConnection(scopeOf(c, 'tool_connections.check'), { actor, accountId: id.data }))
    if (!r.ok) return checkFailure(r.error)
    return apiJson(ConnectionCheckResultSchema.parse(r.value))
  }

  return { detect, check }
}

const handlers = detectHandlers()
export const detectConnection = handlers.detect
export const checkConnection = handlers.check
