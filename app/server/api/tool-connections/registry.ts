// Routes 161 to 163 and 171: an Admin prepares a tool connected
// by address, reads it, edits it and removes it. Every row is `baseline` and allows an Admin, and
// each handler checks the caller again. The hub decides and records (prepare, update and remove are its own); D1 gets
// the copy, the typed name and about line, and the audit line, after the hub answered (db/tool-connections.ts). A D1
// row decides nothing here.
// - A retried 161 (the same request after a failed D1 write) gets the hub's same record and writes no second line.
// - 163's `ifRev` is the hub's `policyRev`: the hub checks it on a change it holds (the settings); a
//   name or about change alone is checked against the hub's revision read now. The text is last write wins.
import { PrepareConnectionInputSchema, UpdateConnectionInputSchema } from '../../../shared/contract/connections.ts'
import { safeError } from '../../safe-error.ts'
import { ConnectionIdSchema } from '../../../shared/contract/connections.ts'
import type { ConnectionActor, ConnectionView } from '../../../hub/index/contract.ts'
import { apiError, apiJson } from '../../http.ts'
import { readBody, storesOf, writer } from '../../db/handler-kit.ts'
import type { UnreadableConnection } from '../../db/tool-connections.ts'
import type { At } from '../../db/members.ts'
import { actorOf, connectionFailure, detailOf, gatewayOf, scopeOf } from './kit.ts'
import type { ConnectionsCtx, WithdrawingCtx } from './kit.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'
import { MEMBERS_APPROVE_SETTING, membersApproveTools } from '../../../shared/contract/settings-table.ts'
import { BRAND_OWNER } from '../../db/settings.ts'
import { tellActionChanged } from '../actions.ts'

/** The `:id` as a connection's account id, or null (404: it names nothing). */
const idOf = (c: ConnectionsCtx): string | null => {
  const parsed = ConnectionIdSchema.safeParse(c.params.id)
  return parsed.success ? parsed.data : null
}

/**
 * The writer, stamped with the clock now that the hub has answered: the copy orders a write by it (`synced_at_ms`),
 * so it must not be the request's start, which an earlier-reading sync could follow. Never before the request's clock.
 */
const answered = (c: ConnectionsCtx): At => ({ ...writer(c), nowMs: Math.max(c.nowMs, Date.now()) })

/**
 * "Members can use changes" (`t:mcp_member_approve`) no longer names `id`: a removed connection's mark must not pass to
 * another server prepared later under the same name. Written through the settings store, so it has its `setting.changed`
 * line and hands each member's waiting card it no longer covers to the admins. A write that loses to another is read and
 * tried again; three losses in a row answer `conflict`, an Admin demoted meanwhile `forbidden` (nothing else is written).
 */
async function unmark(c: ConnectionsCtx, id: string): Promise<'ok' | 'conflict' | 'forbidden'> {
  const settings = storesOf(c).settings
  for (let tries = 0; tries < 3; tries++) {
    const now = (await settings.list(BRAND_OWNER, 'brand')).find(r => r.key === MEMBERS_APPROVE_SETTING)
    const marked = membersApproveTools(now?.value)
    if (!now || !marked.includes(id)) return 'ok'
    const done = await settings.write({ owner: BRAND_OWNER, scope: 'brand', key: MEMBERS_APPROVE_SETTING, value: marked.filter(m => m !== id).join('\n'), ifRev: now.rev }, answered(c))
    if ('ok' in done) return 'ok'
    if ('refused' in done) return 'forbidden'
  }
  return 'conflict'
}

/** Route 161, `POST /api/tools/connections`: 201 with the connection. */
export async function prepareConnection(c: ConnectionsCtx): Promise<Response> {
  const actor = actorOf(c)
  if (!actor) return apiError('forbidden')
  const body = await readBody(c.request, PrepareConnectionInputSchema)
  if ('error' in body) return body.error
  const { slug, name, about, binding, personal, rebind } = body.ok
  const store = storesOf(c).toolConnections
  const before = await store.get(`mcp:${slug}`)
  const r = await settledAnswer(gatewayOf(c).prepareConnection(scopeOf(c, 'tool_connections.prepare'), { actor, slug, binding, ...(personal ? { personal: true } : {}), ...(rebind !== undefined ? { rebind } : {}) }))
  if (!r.ok) return connectionFailure(r.error)
  // A new connection under the name (the copy holds none live, or an older generation: a remove whose unmark never
  // landed) starts unmarked. Only once the hub prepared it, so a refused prepare (the name taken) or a retry of this
  // one never touches a live connection's mark; before the copy's write, so a retry after a lost unmark finishes it. A
  // rebind is the same connection, so its mark stays.
  if (rebind === undefined && (before === null || before.removed !== null || before.generation < r.value.generation)) {
    const u = await unmark(c, `mcp:${slug}`)
    if (u !== 'ok') return apiError(u)
  }
  await store.prepared(r.value, { name, about }, answered(c))
  return apiJson(detailOf(r.value, { name, about }), 201)
}

/** Route 162, `GET /api/tools/connections/:id`: the hub's word and the copy's text. */
export async function getConnection(c: ConnectionsCtx): Promise<Response> {
  const actor = actorOf(c)
  if (!actor) return apiError('forbidden')
  const id = idOf(c)
  if (!id) return apiError('not_found')
  const r = await settledAnswer(gatewayOf(c).getConnection(scopeOf(c, 'tool_connections.get'), { actor, accountId: id }))
  if (!r.ok) return connectionFailure(r.error)
  return apiJson(detailOf(r.value, await storesOf(c).toolConnections.textFor(id, r.value.slug)))
}

/** Route 163, `PUT /api/tools/connections/:id`: each field left out stays as it is. */
export async function updateConnection(c: ConnectionsCtx): Promise<Response> {
  const actor = actorOf(c)
  if (!actor) return apiError('forbidden')
  const id = idOf(c)
  if (!id) return apiError('not_found')
  const body = await readBody(c.request, UpdateConnectionInputSchema)
  if ('error' in body) return body.error
  const { ifRev, name, about, settings } = body.ok
  const hub = gatewayOf(c)
  const store = storesOf(c).toolConnections
  const before = await settledAnswer(hub.getConnection(scopeOf(c, 'tool_connections.update'), { actor, accountId: id }))
  if (!before.ok) return connectionFailure(before.error)
  const textBefore = await store.textFor(id, before.value.slug)
  if (before.value.policyRev !== ifRev) return apiError('conflict', { current: detailOf(before.value, textBefore) })
  let after: ConnectionView = before.value
  if (settings !== undefined) {
    const r = await settledAnswer(hub.updateConnection(scopeOf(c, 'tool_connections.update'), { actor, accountId: id, ifRev, settings }))
    if (!r.ok) {
      if (r.error.code !== 'connect_stale') return connectionFailure(r.error)
      const now = await settledAnswer(hub.getConnection(scopeOf(c, 'tool_connections.update'), { actor, accountId: id }))
      return apiError('conflict', { current: now.ok ? detailOf(now.value, textBefore) : null })
    }
    after = r.value
  }
  const parts = [
    ...(name !== undefined && name !== textBefore.name ? ['name' as const] : []),
    ...(about !== undefined && about !== textBefore.about ? ['about' as const] : []),
    ...(sameSettings(after.settings, before.value.settings) ? [] : ['settings' as const]),
  ]
  const text = { ...(name !== undefined ? { name } : {}), ...(about !== undefined ? { about } : {}) }
  await store.changed(after, text, parts, answered(c))
  return apiJson(detailOf(after, { ...textBefore, ...text }))
}

/**
 * Route 171, `DELETE /api/tools/connections/:id`: the hub revokes what it can and removes it; the copy keeps a
 * tombstone at the hub's tombstone generation (a later prepare of the slug replaces it), with the `connection.removed`
 * line; its own tokens (`connection_tokens`) go and "Members can use changes" stops naming it, so a later connection
 * under the same name inherits neither. A connection neither the hub nor the copy holds is 404, nothing written (the
 * hub's remove still runs, so an index entry whose record was lost goes too).
 */
export async function removeConnection(c: WithdrawingCtx): Promise<Response> {
  const actor = actorOf(c)
  if (!actor) return apiError('forbidden')
  const id = idOf(c)
  if (!id) return apiError('not_found')
  const r = await removeOne(c, actor, id, false)
  return 'ok' in r ? apiJson(r.ok) : r.failed
}

/**
 * Route 171's remove, for one connection: the hub's remove, the unmark, the tombstone and its line. `owned`: the caller
 * knows the connection exists (a removed or demoted person's own), so a hub that can't read it for this actor and a copy
 * with no row still ends in the line alone, not a 404. `retry`: an Admin's read of the Tools list finished what the
 * removal or demotion left behind, which the audit line records.
 */
async function removeOne(c: WithdrawingCtx, actor: ConnectionActor, id: string, owned: boolean, retry = false): Promise<{ ok: { revoked: boolean } } | { failed: Response }> {
  const hub = gatewayOf(c)
  const store = storesOf(c).toolConnections
  const before = await settledAnswer(hub.getConnection(scopeOf(c, 'tool_connections.remove'), { actor, accountId: id }))
  if (!before.ok && before.error.code !== 'unknown_tool') return { failed: connectionFailure(before.error) }
  const r = await settledAnswer(hub.removeConnection(scopeOf(c, 'tool_connections.remove'), { actor, accountId: id }))
  if (!r.ok) return { failed: connectionFailure(r.error) }
  // Before the 404 below, so a retry after a lost unmark still finishes it.
  const u = await unmark(c, id)
  if (u !== 'ok') {
    if (!owned) return { failed: apiError(u) }
    // An Admin who demoted or removed themselves may no longer write the setting. Go on: the hub no longer lists the
    // connection, so no retry would come back for its cards and its tombstone. The mark left names a removed connection,
    // which covers nothing, and a later prepare of the name takes it off first.
    console.warn({ event: 'owned_connection_mark_left', accountId: id, requestId: c.requestId, why: u })
  }
  const row = await store.get(id)
  const gone = row === null ? !owned : row.removed === 'removed'
  if (!before.ok && gone) return { failed: apiError('not_found') }
  const withdrawn = await store.removed(id, r.value.revoked, r.value.generation, writer(c), retry)
  for (const action of withdrawn) await tellActionChanged(c, action.id)
  return { ok: { revoked: r.value.revoked } }
}

/**
 * The personal connections of someone removed or demoted to Member, each removed as route 171 removes one (revoked at
 * the vendor where the hub can, a `connection.removed` line each), so their credentials don't stay stored, unseen,
 * counting toward the brand's cap. Whose a connection is comes from the hub's list; one the hub lists but can't read now is theirs only when the
 * copy says so, and so is one the hub no longer lists whose removal stopped half way (`unfinishedRemovals`): the hub's
 * remove is safe to repeat, and clears an index entry left behind. Called after the member change committed, so nothing
 * here can undo it: a failure is logged at error level. Both people's roles are read again before each removal
 * (`removalStop`), and the run ends where one no longer allows it.
 * `retry`: the later pass of route C's read finished what the first left behind.
 */
export async function removeOwnedConnections(c: WithdrawingCtx, ownerId: string, retry = false): Promise<void> {
  const actor = actorOf(c)
  if (!actor) return
  const listed = await settledAnswer(gatewayOf(c).listConnections(scopeOf(c, 'tool_connections.member_removed')))
  if (!listed.ok) {
    console.error({ event: 'owned_connections_left', memberId: ownerId, requestId: c.requestId, code: listed.error.code })
    return
  }
  const store = storesOf(c).toolConnections
  const owned: string[] = []
  for (const e of listed.value) {
    if ('unreadable' in e) {
      const row = await store.get(e.accountId)
      if (row !== null && row.owner_known === 1 && row.owner === ownerId) owned.push(e.accountId)
    } else if (e.owner === ownerId) owned.push(e.accountId)
  }
  const named = new Set(listed.value.map(e => e.accountId))
  for (const left of await storesOf(c).members.unfinishedRemovals()) if (left.owner === ownerId && !named.has(left.account_id)) owned.push(left.account_id)
  for (const id of owned) {
    try {
      const stop = await storesOf(c).members.removalStop(actor.memberId, ownerId)
      if (stop === 'owner') {
        console.warn({ event: 'owned_connections_kept', memberId: ownerId, requestId: c.requestId, why: 'owner_admin_again' })
        return
      }
      if (stop === 'actor') {
        // The next Admin load of the list finishes it (`removeLeftConnections`).
        console.error({ event: 'owned_connections_left', memberId: ownerId, requestId: c.requestId, code: 'actor_not_admin' })
        return
      }
      const r = await removeOne(c, actor, id, true, retry)
      // A 404: gone already (another remove got there first), which is what this wanted.
      if ('failed' in r && r.failed.status !== 404) {
        console.error({ event: 'owned_connection_left', memberId: ownerId, accountId: id, requestId: c.requestId, status: r.failed.status })
      }
    } catch (err) {
      // One connection's throw doesn't strand the rest.
      console.error({ event: 'owned_connection_left', memberId: ownerId, accountId: id, requestId: c.requestId, error: safeError(err) })
    }
  }
}

/**
 * The retry for `removeOwnedConnections`, run where an Admin reads the connections list (route C): any listed
 * connection whose owner was removed or is a Member now is removed as that change would have, so a hub call that failed
 * then isn't final. `unreadable` carries entries the hub listed but couldn't read, whose owner only the copy knows (the sync
 * returns them beside the readable ones). The list and the copy are the record of what is left, so no state is kept; a
 * still-failing hub is logged again at error level on every pass. An owner who is an Admin again by then keeps theirs,
 * and a Member reading does nothing (a remove is an Admin's).
 */
export async function removeLeftConnections(
  c: WithdrawingCtx,
  listed: readonly { owner: string | null }[],
  unreadable: readonly UnreadableConnection[] = [],
): Promise<void> {
  if (!actorOf(c)) return
  const owners = new Set<string>()
  for (const x of [...listed, ...unreadable, ...await storesOf(c).members.unfinishedRemovals()]) if (x.owner !== null) owners.add(x.owner)
  if (owners.size === 0) return
  const without = new Set(await storesOf(c).members.notAdminsAmong([...owners]))
  for (const owner of owners) {
    if (without.has(owner)) await removeOwnedConnections(c, owner, true)
  }
}

/** Two settings maps hold the same keys and values. */
const sameSettings = (a: Record<string, string>, b: Record<string, string>) => {
  const ka = Object.keys(a).sort()
  const kb = Object.keys(b).sort()
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k])
}
