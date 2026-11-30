// Routes 183 to 187 (Stage 1 M5-W, N56): the watchlist, through the `watchlist` store (server/proactive/watchlist.ts), which
// holds the rules and the one batch each write is. The access matrix lets Members, Admins and the Inhouse team read (183;
// the Inhouse team only under a live support grant, which logs it) and Admins and the Inhouse team write (184 to 187, the
// same grant rule), except 184, which the handler leaves to Admins (the Inhouse team gets 403: accepting starts spending the
// pool, N56 and Q12). Answers:
//  - 183: the checks; `script` only for an Admin and the Inhouse team (a Member sees what a check reads, never its script);
//  - a malformed id: 404 `not_found` (as an id nothing has);
//  - a stale `ifRev`: 409 `conflict` with the check as it is (no reason);
//  - 409 `conflict` with a reason and the check as `current`: `not_suggested` (accept or decline a check that isn't waiting),
//    `not_active` (an edit of a check that isn't active), `removed`, `script_changed` (the accept's hash isn't the stored
//    script's: the Admin accepts only what they were shown), `too_many_active` (10) and `too_many_polls` (more than 150 planned
//    polls a day with this one);
//  - a body with an unknown field (the script and its tools can't be edited), or an empty name: 400 `invalid`.
// Accept and every edit work with the Proactive switch off (N56): the watchlist is a list, and nothing here starts work.
import { AcceptWatchBodySchema, UpdateWatchBodySchema, WatchCheckIdSchema, WatchRevBodySchema } from '../../../shared/contract/watchlist.ts'
import type { WatchCheck } from '../../../shared/contract/watchlist.ts'
import { readBody, storesOf, writer } from '../../db/handler-kit.ts'
import { apiError, apiJson } from '../../http.ts'
import type { WatchRefusal, WriteOutcome } from '../../proactive/watchlist.ts'
import type { Handler, HandlerContext } from '../../routes.ts'

/** Whether the caller may read a check's script: an Admin, or the Inhouse team (the matrix already required its live grant). */
const seesScripts = (c: HandlerContext): boolean => c.principal.kind === 'inhouse' || (c.principal.kind === 'person' && c.principal.role === 'admin')

function assertWriter(c: HandlerContext): void {
  const p = c.principal
  // The matrix lets only Admins and the Inhouse team through rows 184 to 187; anything else here is a wiring bug.
  if (!(p.kind === 'inhouse' || (p.kind === 'person' && p.role === 'admin'))) throw new Error('watchlist: a write reached neither an Admin nor the Inhouse team')
}

const idOf = (c: HandlerContext): string | null => {
  const id = WatchCheckIdSchema.safeParse(c.params.id)
  return id.success ? id.data : null
}

const answer = (o: WriteOutcome): Response => {
  if ('ok' in o) return apiJson(o.ok)
  if ('notFound' in o) return apiError('not_found')
  return apiError('conflict', { ...(o.reason ? { reason: o.reason satisfies WatchRefusal } : {}), current: o.conflict satisfies WatchCheck })
}

/** Route 183, `GET /api/watchlist`: suggested and active checks first, then the rest, and the polls a day the active ones plan. */
export const listWatchlist: Handler = async c => {
  if (new URL(c.request.url).search !== '') return apiError('invalid')
  return apiJson(await storesOf(c).watchlist.list({ scripts: seesScripts(c) }))
}

/** Route 184, `POST /api/watchlist/:id/accept`: Admins only, by the script's hash and the `ifRev` read; the Admin may also set what N56 allows. */
export const acceptWatch: Handler = async c => {
  assertWriter(c)
  // N56 ("an Admin accepts") and Q12 (the team can't approve): accepting starts spending the pool, so the Inhouse team, though the
  // matrix row lets it in under a grant, is refused here. It may still decline, edit, turn a check off and remove.
  if (c.principal.kind === 'inhouse') return apiError('forbidden')
  const id = idOf(c)
  if (id === null) return apiError('not_found')
  const body = await readBody(c.request, AcceptWatchBodySchema)
  if ('error' in body) return body.error
  if (body.ok.name !== undefined && body.ok.name.trim() === '') return apiError('invalid')
  return answer(await storesOf(c).watchlist.accept(id, body.ok, writer(c)))
}

/** Route 185, `POST /api/watchlist/:id/decline`: a suggested check is set aside, kept so a decision is never silent. */
export const declineWatch: Handler = async c => {
  assertWriter(c)
  const id = idOf(c)
  if (id === null) return apiError('not_found')
  const body = await readBody(c.request, WatchRevBodySchema)
  if ('error' in body) return body.error
  return answer(await storesOf(c).watchlist.decline(id, body.ok.ifRev, writer(c)))
}

/** Route 186, `PUT /api/watchlist/:id`: the name, how often, urgent, may act, on or off. Never the script or its tools. */
export const updateWatch: Handler = async c => {
  assertWriter(c)
  const id = idOf(c)
  if (id === null) return apiError('not_found')
  const body = await readBody(c.request, UpdateWatchBodySchema)
  if ('error' in body) return body.error
  if (body.ok.name !== undefined && body.ok.name.trim() === '') return apiError('invalid')
  return answer(await storesOf(c).watchlist.update(id, body.ok, writer(c)))
}

/** Route 187, `DELETE /api/watchlist/:id`: a soft removal that revokes the check's background grants and resolves its open findings. */
export const removeWatch: Handler = async c => {
  assertWriter(c)
  const id = idOf(c)
  if (id === null) return apiError('not_found')
  const body = await readBody(c.request, WatchRevBodySchema)
  if ('error' in body) return body.error
  return answer(await storesOf(c).watchlist.remove(id, body.ok.ifRev, writer(c)))
}
