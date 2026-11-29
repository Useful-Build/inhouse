// Route 166 (Stage 1 M4-B for the Inhouse team, M4-X for an Admin; N42): a key, or a hand-registered app's id and secret.
// Write-only: the body goes to the hub and nowhere else. It is never logged, audited, stored here or echoed; the answer is
// 204 with no body, and no route reads a credential back.
// - The hub checks it before it saves it (a key: a list with it, then one without, which must be refused; N39) and does the
//   saving, in the connection's own object. A refusal is a listed reason (`invalid`, reason: `credential_rejected`...), a
//   connection that moved is `conflict`; nothing the server or the hub said is carried (detect.ts `checkFailure`).
// - The Inhouse team only. An Admin's right (N40) is M4-X's: the access matrix refuses an Admin a technical write
//   (`admin_read_only`) until that rule lands, and this handler refuses a caller that isn't the Inhouse team as well.
// - One audit line per answer the hub gave: `connection.credential`, who and which kind and how it ended (never the value).
//   A connection the hub doesn't know writes none. KNOWN GAP: the line is written after the hub has answered, so a failed D1
//   write after a saved key leaves the key saved with no line (the answer is then a 500, and a retry writes one). The hub
//   saves in its own object and D1 can't join that write; the same order as every other connection route's copy.
// - Refused `connections_off` while the build switch is off (switch.ts, N51), before the body is read.
import { ConnectionCredentialInputSchema, ConnectionIdSchema } from '../../../shared/contract/connections.ts'
import { ConnectOutcomeSchema } from '../../../shared/contract/audit.ts'
import type { ConnectOutcome } from '../../../shared/contract/audit.ts'
import type { ConnectGateway, ConnectionCredential } from '../../../hub/index/contract.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'
import { apiError } from '../../http.ts'
import { readBody, storesOf, writer } from '../../db/handler-kit.ts'
import { checkFailure } from './detect.ts'
import { inhouseActor, scopeOf } from './kit.ts'
import type { ConnectionsCtx } from './kit.ts'
import { compiledConnectionsBuild, connectionsOn } from './switch.ts'
import type { ConnectionsBuild } from './switch.ts'

type CredentialGateway = Pick<ConnectGateway, 'setConnectionCredential'>

/** A hub code from the closed list, else `internal` (never a string from elsewhere). */
const outcomeOf = (code: string): ConnectOutcome => {
  const parsed = ConnectOutcomeSchema.safeParse(code)
  return parsed.success && parsed.data !== 'ok' ? parsed.data : 'internal'
}

/** The handlers, over the build's compiled switch (`build` stands in for it in the unit tests only). */
export function credentialHandlers(build: ConnectionsBuild = compiledConnectionsBuild()) {
  /** Route 166, `PUT /api/tools/connections/:id/credential`: 204. */
  async function setConnectionCredential(c: ConnectionsCtx): Promise<Response> {
    const actor = inhouseActor(c)
    if (!actor) return apiError('forbidden')
    if (!connectionsOn(build, c.env)) return apiError('forbidden', { reason: 'connections_off' })
    const id = ConnectionIdSchema.safeParse(c.params.id)
    if (!id.success) return apiError('not_found')
    const body = await readBody(c.request, ConnectionCredentialInputSchema)
    if ('error' in body) return body.error
    const given = body.ok
    const credential: ConnectionCredential = given.kind === 'key' ? { kind: 'key', key: given.key } : { kind: 'client', clientId: given.clientId, clientSecret: given.clientSecret }
    const hub = c.env.HUB_CONNECT as unknown as CredentialGateway
    const r = await settledAnswer(hub.setConnectionCredential(scopeOf(c, 'tool_connections.credential'), { actor, accountId: id.data, credential }))
    if (!r.ok && r.error.code === 'unknown_tool') return apiError('not_found')
    await storesOf(c).toolConnections.credentialGiven(id.data, given.kind, r.ok ? 'ok' : outcomeOf(r.error.code), writer(c))
    if (!r.ok) return checkFailure(r.error)
    return new Response(null, { status: 204 })
  }
  return { setConnectionCredential }
}

const handlers = credentialHandlers()
export const setConnectionCredential = handlers.setConnectionCredential
