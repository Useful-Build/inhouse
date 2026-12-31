// Routes 150 and 151: the ceiling: what each action may do, on its tool's page. `GET /api/ceiling`: admins read
// every write operation with its row (members never: the matrix answers 403).
// `PUT /api/ceiling/:operation`: they set one operation's whole row at the `rev` it read (`ifRev`), through the store
// (api/ceiling-store.ts), which holds the change's one batch with its audit line. The eval door sets rows its own way.
import { CeilingListSchema, UpdateCeilingInputSchema } from '../../shared/contract/ceiling.ts'
import type { CeilingList } from '../../shared/contract/ceiling.ts'
import type { ConnectGateway } from '../../hub/index/contract.ts'
import { readBody, storesOf, writer } from '../db/handler-kit.ts'
import { hubAccountFacts } from '../do/brand-agent/hub-accounts.ts'
import { apiError, apiJson } from '../http.ts'
import { isCeilingOperation } from '../../shared/packs/installed.ts'
import type { Principal } from '../auth/principal.ts'
import type { Handler } from '../routes.ts'

/** Who route 151 lets through: an Admin. */
export const mayChange = (p: Principal): boolean => p.kind === 'person' && p.role === 'admin'

/** Route 150: every operation's row; `can.edit` for whoever may change it (route 151), display only. */
export const getCeiling: Handler = async c => {
  const list: CeilingList = { items: await storesOf(c).ceiling.list(), can: { edit: mayChange(c.principal) } }
  return apiJson(CeilingListSchema.parse(list))
}

/**
 * Route 151: the operation's whole row at `ifRev`. 404 for a key that names no operation on the ceiling; 403 once
 * the caller is no longer an Admin; 409 with the row as it is now when stale. Always allow (`always`) for one that always
 * asks is 400, and with no store connected 409 `not_connected` (503 when the hub can't say).
 */
export const putCeiling: Handler = async c => {
  // The matrix lets only an Admin through (row 151); anything else here is a wiring bug.
  if (!mayChange(c.principal)) throw new Error('ceiling: only an Admin reaches route 151')
  // Only an operation on the ceiling: `mcp.tool.call` has no row (each tool's mode governs it), so it is not found.
  const operation = c.params.operation ?? ''
  if (!isCeilingOperation(operation)) return apiError('not_found')
  const body = await readBody(c.request, UpdateCeilingInputSchema)
  if ('error' in body) return body.error
  const { ifRev, ...values } = body.ok
  // Always allow is made for the connection as it stands, and `connector_accounts` holds the hub's connection date only once
  // something has read it: nothing may have, on a brand whose agent hasn't proposed a change yet.
  if (values.always === true && c.env.HUB_CONNECT) {
    const facts = await hubAccountFacts({
      connect: c.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'listAccounts'>, accounts: storesOf(c).connectors,
      nowMs: c.nowMs, requestId: c.requestId, log: entry => console.log(entry),
    })
    // The hub couldn't be read: a level made on an older date would end, without a word, at the next read.
    if (!facts.some(f => f.connector === 'shopify')) return apiError('unavailable')
  }
  const done = await storesOf(c).ceiling.set({ operation, ifRev, ...values }, writer(c))
  if ('notWriter' in done) return apiError('forbidden')
  if ('refused' in done) return done.refused === 'always_asks' ? apiError('invalid') : apiError('conflict', { reason: 'not_connected' })
  if ('conflict' in done) return apiError('conflict', { current: done.conflict })
  return apiJson(done.ok)
}
