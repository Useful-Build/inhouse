// Route 167 for a built connector (Stage 1 M4-P2, N50): its own `check()` with the key the record holds, inside the
// connection's object (hooks.ts `objectOps.checkConnector`). The check an address gets is a list with the key and a list
// without it; a connector has no address, so its proof is the connector's `check()` (the kit's template makes one harmless
// authenticated request), through the same capability, destination rule and fence as a call, and the same verdict reading as
// a key's save (key.ts `checkConnectorKey`): `{ ok: true }` is a key that works, `{ ok: false }` one the service refuses, a
// throw or a deadline proves nothing (`unreachable`).
//
// A refused key is over, as an address's 401 ends one (N42): the envelope is dropped and the connection is `needs_key` ("Needs a
// new key"), same generation, in one synchronous commit under the fence read here. Only the connector's own `{ ok: false }`
// does that: an outage, a refusal at the capability or a connector that threw leaves the key as it is. The answer is the
// count of tools the record holds (the list is the connector's code, so it has no count of its own).
import type { HubResult } from '../index/contract'
import { err, ok } from '../index/errors'
import { open } from '../crypto/envelope'
import { changeCode } from './call'
import { checkConnectorKey, keyEnded } from './key'
import type { ObjectOpContext } from './hooks'
import { refuse } from './refusal'

export async function checkConnectorOp(ctx: ObjectOpContext): Promise<HubResult<{ listed: number }>> {
  const r0 = ctx.read()
  if (!r0) return err('not_configured')
  if (r0.binding.transport !== 'connector') return err('invalid_args', 'transport')
  if (r0.paused) return err('paused')
  // No key held (never given, or ended): the connection waits for one, so there is nothing to prove.
  if (r0.key === null) return refuse('credential_rejected')
  const fence = { generation: r0.generation, policyRev: r0.policyRev, state: r0.state }
  const still = (): boolean => {
    const x = ctx.read()
    return x !== null && !x.paused && changeCode(x, fence) === null
  }
  const ring = await ctx.keyring()
  if (!ring.ok) return err('key_unavailable')
  const opened = await open(ring.ring, r0.accountId, 'key', r0.key)
  if (!opened.ok) return err('key_unavailable')
  if (!still()) return err('connect_stale')
  let refused = false
  const checked = await checkConnectorKey(ctx, opened.plaintext, () => (still() ? null : 'definition_changed'), () => {
    refused = true
  })
  if (!checked.ok) {
    if (refused) ctx.commit(fence, r => (r.key === null ? r : keyEnded(r, ctx.now())))
    return checked
  }
  return ok({ listed: r0.tools.filter(t => t.hidden === null).length })
}
