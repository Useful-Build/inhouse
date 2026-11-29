// The Admin's credential step, product side (Stage 1 M4-X, N40, W1): what routes 165 and 166 check before an Admin's
// request reaches the hub. An Admin may sign in or give a key only on a connection prepared with "an Admin may give the
// login" on, only while it waits for one, and only the kind it waits for (never a hand-registered app).
// - The rule lives in the access matrix (`adminStep` rows, auth/matrix.ts `adminStepAllowed`): the handler reads the
//   connection from the hub as it is now and hands it to `requireObject`, so a handler that forgot to ask could never
//   answer a 2xx (api.ts refuses a 2xx on such a row without a passing check).
// - This check is extra. The hub checks the same rule again in the connection's own object turn, at the start and at the
//   return (hub/oauth/flow.ts `actorRefusal`, hub/connections/key.ts `keyActorRefusal`), so a change between this read and
//   the hub's turn (the right switched off, a login given meanwhile) is refused there.
import type { ConnectGateway, ConnectionActor, ConnectionView } from '../../../hub/index/contract.ts'
import type { ConnectionStep } from '../../auth/matrix.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'
import { apiError } from '../../http.ts'
import { connectionFailure, scopeOf } from './kit.ts'
import type { ConnectionsCtx } from './kit.ts'

/** The credential a connection waits for now, by its path and state; null when it waits for none. */
export function waitsFor(v: Pick<ConnectionView, 'path' | 'state'>): ConnectionStep['waitsFor'] {
  if (v.path === 'signin' && (v.state === 'waiting_signin' || v.state === 'sign_in_again')) return 'signin'
  if (v.path === 'key' && (v.state === 'waiting_key' || v.state === 'needs_key')) return 'key'
  return null
}

/** The step the matrix checks: the connection's right and what it waits for, and what the Admin gives. */
export const stepOf = (v: Pick<ConnectionView, 'path' | 'state' | 'adminMaySignIn'>, gives: ConnectionStep['gives']): ConnectionStep =>
  ({ adminMaySignIn: v.adminMaySignIn, waitsFor: waitsFor(v), gives })

/**
 * An Admin's step on `accountId`: reads the connection (route 162's hub read, which an Admin may make) and runs the
 * matrix's object check with it. Answers the refusal to send (404 for a connection the hub doesn't hold, the kit's answer
 * for any other hub refusal), or null when the check passed. A refused step throws `AccessRefused` (api.ts answers 403
 * `admin_read_only`) and nothing else happens: no hub write, no line.
 */
export async function adminStepRefusal(c: ConnectionsCtx, actor: ConnectionActor, accountId: string, gives: ConnectionStep['gives']): Promise<Response | null> {
  if (actor.kind !== 'admin') throw new Error('adminStepRefusal is for an Admin only')
  const hub = c.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'getConnection'>
  const r = await settledAnswer(hub.getConnection(scopeOf(c, 'tool_connections.admin_step'), { actor, accountId }))
  if (!r.ok) return r.error.code === 'unknown_tool' ? apiError('not_found') : connectionFailure(r.error)
  c.access.requireObject({ step: stepOf(r.value, gives) })
  return null
}
