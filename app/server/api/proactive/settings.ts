// Routes 180 and 181 (Stage 1 M5-S, N54, N55, Q12): Proactive mode's switch, budget, quiet hours and brief time, through
// the `proactive` store (server/proactive/store.ts), which holds the rules and the one batch. The matrix lets Members,
// Admins and the Inhouse team read (180) and Admins and the Inhouse team write (181); Q12's limits on the Inhouse team are
// the store's. Answers:
//  - 181 `ifRev` stale: 409 `conflict` with the state as it is;
//  - on in a build whose switch is off: 403 `forbidden`, reason `proactive_off_build`;
//  - the Inhouse team past Q12 (raising the budget, or changing anything but "off" without an Admin-set budget): 403;
//  - on without an Admin-set budget, or with the brief time in quiet hours: 400 `invalid` (a budget outside $10 to the
//    maximum is refused by the body's schema, also 400).
import { ProactiveUpdateSchema } from '../../../shared/contract/proactive.ts'
import { readBody, storesOf, writer } from '../../db/handler-kit.ts'
import { apiError, apiJson } from '../../http.ts'
import type { ProactiveActor, ProactiveGen } from '../../proactive/store.ts'
import type { Handler, HandlerContext } from '../../routes.ts'

/**
 * BrandAgent's generation (N54): M5-E2 replaces this with the object's RPC (one call, raising `proactive_gen` to
 * `max(gen + 1, atLeast)`). Until then BrandAgent keeps no generation and nothing reads one (no final permit for
 * background rows exists before E2), so the epoch the switch writes is the row's next one.
 */
export const brandAgentGen = (_c: HandlerContext): ProactiveGen => ({ raise: async atLeast => atLeast })

function actorOf(c: HandlerContext): ProactiveActor {
  const p = c.principal
  if (p.kind === 'person' && p.role === 'admin') return { kind: 'admin', memberId: p.memberId }
  if (p.kind === 'inhouse') return { kind: 'inhouse', memberId: p.memberId }
  // The matrix lets only Admins and the Inhouse team through (row 181); anything else here is a wiring bug.
  throw new Error('proactive: route 181 reached by neither an Admin nor the Inhouse team')
}

/** Route 180, `GET /api/proactive`: the settings and the pool, for every role. */
export const getProactive: Handler = async c => apiJson(await storesOf(c).proactive.state(c.nowMs))

/** Route 181, `PUT /api/proactive`: an Admin sets or raises the budget; the Inhouse team switches, lowers and edits quiet hours within it. */
export const putProactive: Handler = async c => {
  const by = actorOf(c)
  const body = await readBody(c.request, ProactiveUpdateSchema)
  if ('error' in body) return body.error
  const done = await storesOf(c).proactive.update(body.ok, by, writer(c), brandAgentGen(c))
  if ('conflict' in done) return apiError('conflict', { current: done.conflict })
  if ('refused' in done) return apiError('forbidden', done.refused === 'proactive_off_build' ? { reason: 'proactive_off_build' } : {})
  if ('invalid' in done) return apiError('invalid')
  return apiJson(done.ok)
}
