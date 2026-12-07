// Routes 150 and 151: the ceiling, the page "What the agent can do". `GET /api/ceiling`: admins and the
// Inhouse team read every write operation with its row (members never: the matrix answers 403).
// `PUT /api/ceiling/:operation`: they set one operation's whole row at the `rev` it read (`ifRev`), through the store
// (api/ceiling-store.ts), which holds the change's one batch with its audit line.
//
// A PUT is refused `writes_off` unless editing is on in this build (`CEILING_EDIT_ON`, true, so that refusal
// is the kill switch; the store checks it again inside `set`). The eval door sets rows its own way.
import { CeilingListSchema, UpdateCeilingInputSchema } from '../../shared/contract/ceiling.ts'
import type { CeilingList } from '../../shared/contract/ceiling.ts'
import { readBody, storesOf, writer } from '../db/handler-kit.ts'
import { apiError, apiJson } from '../http.ts'
import { isCeilingOperation } from '../../shared/packs/installed.ts'
import type { Principal } from '../auth/principal.ts'
import type { Handler } from '../routes.ts'

/** Who route 151 lets through: an Admin or the Inhouse team. */
const mayChange = (p: Principal): boolean => p.kind === 'inhouse' || (p.kind === 'person' && p.role === 'admin')

/** The two handlers. Whether editing is on is the store's (`Stores.ceiling.editOn`), which `set` checks again. */
export function ceilingHandlers(): { get: Handler; put: Handler } {
  return {
    /** Route 150: every operation's row; `can.edit` for whoever may change it (route 151) while editing is on (display only). */
    async get(c) {
      const on = storesOf(c).ceiling.editOn()
      const list: CeilingList = { items: await storesOf(c).ceiling.list(), can: { edit: on && mayChange(c.principal) }, writesOff: !on }
      return apiJson(CeilingListSchema.parse(list))
    },
    /**
     * Route 151: the operation's whole row at `ifRev`. 403 `writes_off` while editing is off; 404 for a key that names
     * no operation on the ceiling; 403 once the caller is no longer an Admin or the Inhouse team; 409 with the row as it
     * is now when stale.
     */
    async put(c) {
      // The matrix lets only an Admin or the Inhouse team through (row 151); anything else here is a wiring bug.
      if (!mayChange(c.principal)) throw new Error('ceiling: only an Admin or the Inhouse team reaches route 151')
      if (!storesOf(c).ceiling.editOn()) return apiError('forbidden', { reason: 'writes_off' })
      // Only an operation on the ceiling: `mcp.tool.call` has no row (each tool's mode governs it), so it is not found.
      const operation = c.params.operation ?? ''
      if (!isCeilingOperation(operation)) return apiError('not_found')
      const body = await readBody(c.request, UpdateCeilingInputSchema)
      if ('error' in body) return body.error
      const { ifRev, ...values } = body.ok
      const done = await storesOf(c).ceiling.set({ operation, ifRev, ...values }, writer(c))
      if ('writesOff' in done) return apiError('forbidden', { reason: 'writes_off' })
      if ('notWriter' in done) return apiError('forbidden')
      if ('conflict' in done) return apiError('conflict', { current: done.conflict })
      return apiJson(done.ok)
    },
  }
}

const handlers = ceilingHandlers()
export const getCeiling: Handler = handlers.get
export const putCeiling: Handler = handlers.put
