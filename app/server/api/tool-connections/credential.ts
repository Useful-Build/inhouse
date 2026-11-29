// Route 166 (Stage 1 M4-B for the Inhouse team, M4-X for an Admin; N42): a key, or a hand-registered app's id and secret.
// Write-only: the body goes to the hub and nowhere else. It is never logged, audited, stored here or echoed; the answer is
// 204 with no body, and no route reads a credential back.
// - The hub checks it before it saves it (a key: a list with it, then one without, which must be refused; N39) and does the
//   saving, in the connection's own object. A refusal is a listed reason (`invalid`, reason: `credential_rejected`...), a
//   connection that moved is `conflict`; nothing the server or the hub said is carried (detect.ts `checkFailure`).
// - The Inhouse team, and an Admin through the connection step rule (Stage 1 M4-X, N40, W1; admin-step.ts): an Admin may
//   give a key only on a connection prepared with "an Admin may give the login" on, only while it waits for a key, and
//   never a hand-registered app (`kind: 'client'` is the Inhouse team's only, N42). The matrix's `adminStep` row makes the
//   check an object check (api.ts refuses a 2xx without it), and the hub checks the same rule again in the connection's
//   own object turn. A Member never reaches this handler, and the handler refuses anyone else as well.
// - An Admin's key that the hub saved also rings the admins' bell (`connection_login_given`), since the Inhouse team
//   reviews the tools next.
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
import { adminStepRefusal } from './admin-step.ts'
import { actorOf, scopeOf } from './kit.ts'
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
    const actor = actorOf(c)
    if (!actor) return apiError('forbidden')
    if (!connectionsOn(build, c.env)) return apiError('forbidden', { reason: 'connections_off' })
    const id = ConnectionIdSchema.safeParse(c.params.id)
    if (!id.success) return apiError('not_found')
    const body = await readBody(c.request, ConnectionCredentialInputSchema)
    if ('error' in body) return body.error
    const given = body.ok
    if (actor.kind === 'admin') {
      const refused = await adminStepRefusal(c, actor, id.data, given.kind)
      if (refused) return refused
    }
    const credential: ConnectionCredential = given.kind === 'key' ? { kind: 'key', key: given.key } : { kind: 'client', clientId: given.clientId, clientSecret: given.clientSecret }
    const hub = c.env.HUB_CONNECT as unknown as CredentialGateway
    const r = await settledAnswer(hub.setConnectionCredential(scopeOf(c, 'tool_connections.credential'), { actor, accountId: id.data, credential }))
    if (!r.ok && r.error.code === 'unknown_tool') return apiError('not_found')
    await storesOf(c).toolConnections.credentialGiven(id.data, given.kind, r.ok ? 'ok' : outcomeOf(r.error.code), writer(c))
    if (!r.ok) return checkFailure(r.error)
    if (actor.kind === 'admin') await storesOf(c).toolConnections.adminGaveLogin(id.data, 'key', writer(c))
    return new Response(null, { status: 204 })
  }
  return { setConnectionCredential }
}

const handlers = credentialHandlers()
export const setConnectionCredential = handlers.setConnectionCredential
