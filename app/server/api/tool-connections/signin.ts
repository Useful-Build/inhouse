// Route 165: start a sign-in on a connection that waits for one. An Admin or the Inhouse team.
// - A Member never reaches this handler (the matrix), and the handler refuses anyone but an Admin or the Inhouse team as
//   well.
// - The hub picks the return address by who acts (its own config, never a caller's: the Inhouse team's host, or the
//   brand's for an Admin), holds the authorize address to the binding's confirmed destinations and binds the pending item
//   to the person and the actor kind, so only the one who started may finish it (route 69).
// - The answer names the authorize address and its host (the screen names the host before the person leaves); nothing
//   else the hub holds. The start is written as the account's `tools.connect_start` line and its row's `connecting`, by
//   who started it, as route 68 does for Slack.
// - Refused `connections_off` while the build switch is off (switch.ts). The body is not read.
import { ConnectionIdSchema, ConnectionSignInStartSchema } from '../../../shared/contract/connections.ts'
import type { ConnectGateway } from '../../../hub/index/contract.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'
import { apiError, apiJson } from '../../http.ts'
import { storesOf, writer } from '../../db/handler-kit.ts'
import { checkFailure } from './detect.ts'
import { actorOf, scopeOf } from './kit.ts'
import type { ConnectionsCtx } from './kit.ts'
import { compiledConnectionsBuild, connectionsOn } from './switch.ts'
import type { ConnectionsBuild } from './switch.ts'

type SignInGateway = Pick<ConnectGateway, 'startConnectionSignIn'>

/** The handlers, over the build's compiled switch (`build` stands in for it in the unit tests only). */
export function signInHandlers(build: ConnectionsBuild = compiledConnectionsBuild()) {
  /** Route 165, `POST /api/tools/connections/:id/signin/start`: `{ authorizeUrl, host, expiresAt }`. */
  async function startConnectionSignIn(c: ConnectionsCtx): Promise<Response> {
    const actor = actorOf(c)
    if (!actor) return apiError('forbidden')
    if (!connectionsOn(build, c.env)) return apiError('forbidden', { reason: 'connections_off' })
    const id = ConnectionIdSchema.safeParse(c.params.id)
    if (!id.success) return apiError('not_found')
    const hub = c.env.HUB_CONNECT as unknown as SignInGateway
    const r = await settledAnswer(hub.startConnectionSignIn(scopeOf(c, 'tool_connections.signin'), { actor, accountId: id.data }))
    if (!r.ok) return r.error.code === 'unknown_tool' ? apiError('not_found') : checkFailure(r.error)
    // A malformed hub answer throws (500): nothing is written for it.
    const answer = ConnectionSignInStartSchema.parse(r.value)
    await storesOf(c).connectors.connectStarted(id.data, 'mcp', writer(c))
    return apiJson(answer)
  }
  return { startConnectionSignIn }
}

const handlers = signInHandlers()
export const startConnectionSignIn = handlers.startConnectionSignIn
