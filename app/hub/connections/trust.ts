// The hub's `setTrusted` hook (Stage 1 M4-L, N49): flips whether an untrusted runtime connection is trusted,
// inside the connection's own SignIn object, checking actor (Inhouse only) and `policyRev` (`ifRev`), bumping
// `policyRev` on any change.
import type { ConnectionActor, HubResult } from '../index/contract'
import { err, ok } from '../index/errors'
import { settledAnswer } from '../../shared/rpc-answer'
import type { MethodHookContext, ObjectOpContext } from './hooks'
import { withPolicy } from './record'

export type SetTrustedResult = { trusted: boolean; policyRev: number }

const OP_NAME = 'setTrusted'

/** Gateway hook for `ConnectGateway.setTrusted`. */
export async function setTrustedMethod(
  ctx: MethodHookContext,
  req: { actor: ConnectionActor; accountId: string; trusted: boolean; ifRev: number },
): Promise<HubResult<SetTrustedResult>> {
  const answer = await settledAnswer(
    ctx.deps.object(req.accountId).connectionOp(req.accountId, OP_NAME, { actor: req.actor, trusted: req.trusted, ifRev: req.ifRev }),
  )
  if (!answer.ok) return answer
  const v = answer.value as { trusted?: unknown; policyRev?: unknown } | null
  if (typeof v !== 'object' || v === null || typeof v.trusted !== 'boolean' || typeof v.policyRev !== 'number') {
    return err('internal', 'setTrusted')
  }
  return ok({ trusted: v.trusted, policyRev: v.policyRev })
}

/** Object operation registered under `objectOps.setTrusted`. */
export async function setTrustedOp(ctx: ObjectOpContext, rawReq: unknown): Promise<HubResult<SetTrustedResult>> {
  if (typeof rawReq !== 'object' || rawReq === null) return err('invalid_args', 'req')
  const { actor, trusted, ifRev } = rawReq as { actor?: unknown; trusted?: unknown; ifRev?: unknown }
  if (typeof actor !== 'object' || actor === null || (actor as { kind?: unknown }).kind !== 'inhouse') {
    return err('invalid_args', 'actor')
  }
  if (typeof trusted !== 'boolean' || typeof ifRev !== 'number' || !Number.isSafeInteger(ifRev) || ifRev < 1) {
    return err('invalid_args', 'req')
  }

  const r = ctx.read()
  if (!r) return err('unknown_tool', 'unknown tool')
  if (r.policyRev !== ifRev) return err('connect_stale', 'ifRev')

  const next = withPolicy(r, { trusted })
  if (next === r) return ok({ trusted: r.trusted, policyRev: r.policyRev })

  const committed = ctx.commit({ generation: r.generation, policyRev: r.policyRev, state: r.state }, cur => withPolicy(cur, { trusted }))
  if (!committed) return err('connect_stale', 'ifRev')
  return ok({ trusted: committed.trusted, policyRev: committed.policyRev })
}
