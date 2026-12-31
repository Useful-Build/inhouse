// Routes 3 to 6: the team list, invite, role change and removal. Access (Admin for every write;
// every signed-in person reads the list) is the matrix's, before
// these run. All Admins are equal: any Admin invites, promotes, demotes and removes any other. The rules on the object
// (already a member, the last Admin, a stale ifRev) are the data layer's, inside its statements, and so is the caller
// still being an active Admin when the write lands (403 `forbidden` otherwise, as for a brand setting).
import { InviteInputSchema, MemberIdSchema, MemberRemoveQuerySchema, RoleChangeInputSchema } from '../../shared/contract/members.ts'
import { apiError, apiJson } from '../http.ts'
import { encodeCursor, readBody, readPage, readQuery, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { removeOwnedConnections } from './tool-connections/registry.ts'
import type { WithdrawingCtx } from './tool-connections/kit.ts'
import { tellActionChanged } from './actions.ts'
import { safeError } from '../safe-error.ts'

/** `GET /api/members?cursor&limit`: every person row with its status (removed ones too, for history), by id. */
export async function listMembers(c: ApiCtx): Promise<Response> {
  const page = readPage(c.request)
  if ('error' in page) return page.error
  const { items, lastId } = await storesOf(c).members.list({ limit: page.ok.limit, afterId: page.ok.after })
  return apiJson({ items, nextCursor: lastId === null ? null : encodeCursor(lastId) })
}

/** `POST /api/members/invites` `{ name, email, title?, role }`: 201 with the invited member. */
export async function inviteMember(c: ApiCtx): Promise<Response> {
  const body = await readBody(c.request, InviteInputSchema)
  if ('error' in body) return body.error
  const done = await storesOf(c).members.invite(body.ok, writer(c))
  if ('refused' in done) return done.refused === 'not_admin' ? apiError('forbidden') : apiError('conflict', { reason: done.refused })
  return apiJson(done.ok, 201)
}

const memberIdParam = (c: ApiCtx): string | null => {
  const id = MemberIdSchema.safeParse(c.params.id)
  return id.success ? id.data : null
}

/**
 * The person's own ("Just me") tool connections go when they stop being an Admin: only an Admin may hold or manage one.
 * The member change has committed, so a failure here can't fail it: it is logged, and the next Admin load of the tools
 * list finishes it (`removeLeftConnections`).
 */
async function endOwnConnections(c: WithdrawingCtx, id: string): Promise<void> {
  try {
    await removeOwnedConnections(c, id)
  } catch (err) {
    console.error({ event: 'owned_connections_left', memberId: id, requestId: c.requestId, error: safeError(err) })
  }
}

/**
 * `PUT /api/members/:id/role` `{ role, ifRev }`. A demotion withdraws the person's cards on their own connections in the
 * role change's batch, then removes those connections at the hub, as a removal does.
 */
export async function changeMemberRole(c: WithdrawingCtx): Promise<Response> {
  const id = memberIdParam(c)
  if (id === null) return apiError('not_found')
  const body = await readBody(c.request, RoleChangeInputSchema)
  if ('error' in body) return body.error
  const done = await storesOf(c).members.changeRole({ id, role: body.ok.role, ifRev: body.ok.ifRev }, writer(c))
  if ('ok' in done) {
    for (const action of done.withdrawn) await tellActionChanged(c, action)
    if (done.ok.role === 'member') await endOwnConnections(c, id)
    return apiJson(done.ok)
  }
  if ('conflict' in done) return apiError('conflict', { current: done.conflict })
  switch (done.refused) {
    case 'not_admin': return apiError('forbidden')
    case 'not_found': return apiError('not_found')
    case 'last_admin': return apiError('conflict', { reason: 'last_admin' })
    // Already that role at that rev: nothing to change, and no audit line.
    case 'unchanged': {
      const now = await storesOf(c).members.get(id)
      return now ? apiJson(now) : apiError('not_found')
    }
  }
}

/**
 * `DELETE /api/members/:id?ifRev=`: the member is removed (the row and its id stay). Once the batch committed, the
 * BrandAgent hears of it (`onMemberRemoved`): their sockets close and their turns are fenced. A lost
 * call doesn't undo the removal: the object's authority sweep finds it in D1 within 5 minutes.
 */
export async function removeMember(c: WithdrawingCtx): Promise<Response> {
  const id = memberIdParam(c)
  if (id === null) return apiError('not_found')
  const query = readQuery(c.request, MemberRemoveQuerySchema)
  if ('error' in query) return query.error
  const done = await storesOf(c).members.remove({ id, ifRev: query.ok.ifRev }, writer(c))
  if ('ok' in done) {
    // Awaited, with no timeout of its own: the object hears before the answer (so the order is observable and a test
    // can pin it), at the price of a slow object delaying the Admin's answer. A failure is caught, logged and repaired
    // by the sweep.
    try {
      await brandAgent(c.env).onMemberRemoved(id)
    } catch (err) {
      console.error({ event: 'authority_call_lost', call: 'onMemberRemoved', requestId: c.requestId, error: err instanceof Error ? err.name : 'unknown' })
    }
    await endOwnConnections(c, id)
    return apiJson(done.ok)
  }
  if ('conflict' in done) return apiError('conflict', { current: done.conflict })
  switch (done.refused) {
    case 'not_admin': return apiError('forbidden')
    case 'last_admin': return apiError('conflict', { reason: 'last_admin' })
    case 'not_found': return apiError('not_found')
  }
}
