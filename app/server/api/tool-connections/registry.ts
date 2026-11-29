// Routes 161 to 163 and 171 (Stage 1 M4-R2, N35; section 6 of the M4 plan): the Inhouse team prepares a tool connected
// by address, reads it (an Admin reads it too), edits it and removes it. Every row is `technical`; 162 allows the
// Inhouse team and Admins, the rest the Inhouse team alone, and each handler checks the caller again. The hub decides
// and records (prepare, update and remove are its own, with its own actor check); D1 gets the copy, the typed name and
// about line, and the audit line, after the hub answered (db/tool-connections.ts). A D1 row decides nothing here.
// - 161 is refused `connections_off` while the build switch is off (switch.ts, N51), before its body is read.
// - A retried 161 (the same request after a failed D1 write) gets the hub's same record and writes no second line.
// - 163's `ifRev` is the hub's `policyRev`: the hub checks it on a change it holds (the Admin's right, settings); a
//   name or about change alone is checked against the hub's revision read now. The text is last write wins.
import { PrepareConnectionInputSchema, UpdateConnectionInputSchema } from '../../../shared/contract/connections.ts'
import { ConnectionIdSchema } from '../../../shared/contract/connections.ts'
import type { ConnectionView } from '../../../hub/index/contract.ts'
import { apiError, apiJson } from '../../http.ts'
import { readBody, storesOf, writer } from '../../db/handler-kit.ts'
import type { At } from '../../db/members.ts'
import { compiledConnectionsBuild, connectionsOn } from './switch.ts'
import type { ConnectionsBuild } from './switch.ts'
import { actorOf, connectionFailure, detailOf, gatewayOf, inhouseActor, scopeOf } from './kit.ts'
import type { ConnectionsCtx } from './kit.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'

/** The `:id` as a connection's account id, or null (404: it names nothing). */
const idOf = (c: ConnectionsCtx): string | null => {
  const parsed = ConnectionIdSchema.safeParse(c.params.id)
  return parsed.success ? parsed.data : null
}

/**
 * The writer, stamped with the clock now that the hub has answered (#788): the copy orders a write by it (`synced_at_ms`),
 * so it must not be the request's start, which an earlier-reading sync could follow. Never before the request's clock.
 */
const answered = (c: ConnectionsCtx): At => ({ ...writer(c), nowMs: Math.max(c.nowMs, Date.now()) })

/** The handlers, over the build's compiled switch (`build` stands in for it in the unit tests only). */
export function registryHandlers(build: ConnectionsBuild = compiledConnectionsBuild()) {
  /** Route 161, `POST /api/tools/connections`: 201 with the connection. */
  async function prepareConnection(c: ConnectionsCtx): Promise<Response> {
    const actor = inhouseActor(c)
    if (!actor) return apiError('forbidden')
    if (!connectionsOn(build, c.env)) return apiError('forbidden', { reason: 'connections_off' })
    const body = await readBody(c.request, PrepareConnectionInputSchema)
    if ('error' in body) return body.error
    const { slug, name, about, adminMaySignIn, binding } = body.ok
    const r = await settledAnswer(gatewayOf(c).prepareConnection(scopeOf(c, 'tool_connections.prepare'), { actor, slug, adminMaySignIn, binding }))
    if (!r.ok) return connectionFailure(r.error)
    await storesOf(c).toolConnections.prepared(r.value, { name, about }, answered(c))
    return apiJson(detailOf(r.value, { name, about }), 201)
  }

  /** Route 162, `GET /api/tools/connections/:id`: the hub's word and the copy's text. */
  async function getConnection(c: ConnectionsCtx): Promise<Response> {
    const actor = actorOf(c)
    if (!actor) return apiError('forbidden')
    const id = idOf(c)
    if (!id) return apiError('not_found')
    const r = await settledAnswer(gatewayOf(c).getConnection(scopeOf(c, 'tool_connections.get'), { actor, accountId: id }))
    if (!r.ok) return connectionFailure(r.error)
    return apiJson(detailOf(r.value, await storesOf(c).toolConnections.textFor(id, r.value.slug)))
  }

  /** Route 163, `PUT /api/tools/connections/:id`: each field left out stays as it is. */
  async function updateConnection(c: ConnectionsCtx): Promise<Response> {
    const actor = inhouseActor(c)
    if (!actor) return apiError('forbidden')
    const id = idOf(c)
    if (!id) return apiError('not_found')
    const body = await readBody(c.request, UpdateConnectionInputSchema)
    if ('error' in body) return body.error
    const { ifRev, name, about, adminMaySignIn, settings } = body.ok
    const hub = gatewayOf(c)
    const store = storesOf(c).toolConnections
    const before = await settledAnswer(hub.getConnection(scopeOf(c, 'tool_connections.update'), { actor, accountId: id }))
    if (!before.ok) return connectionFailure(before.error)
    const textBefore = await store.textFor(id, before.value.slug)
    if (before.value.policyRev !== ifRev) return apiError('conflict', { current: detailOf(before.value, textBefore) })
    let after: ConnectionView = before.value
    if (adminMaySignIn !== undefined || settings !== undefined) {
      const r = await settledAnswer(hub.updateConnection(scopeOf(c, 'tool_connections.update'), {
        actor, accountId: id, ifRev, ...(adminMaySignIn !== undefined ? { adminMaySignIn } : {}), ...(settings !== undefined ? { settings } : {}),
      }))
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
      ...(after.adminMaySignIn !== before.value.adminMaySignIn ? ['admin_may_sign_in' as const] : []),
      ...(sameSettings(after.settings, before.value.settings) ? [] : ['settings' as const]),
    ]
    const text = { ...(name !== undefined ? { name } : {}), ...(about !== undefined ? { about } : {}) }
    await store.changed(after, text, parts, answered(c))
    return apiJson(detailOf(after, { ...textBefore, ...text }))
  }

  /**
   * Route 171, `DELETE /api/tools/connections/:id`: the hub revokes what it can and removes it; the copy keeps a
   * tombstone, with the `connection.removed` line. A connection neither the hub nor the copy holds is 404, nothing
   * written (the hub's remove still runs, so an index entry whose record was lost goes too).
   */
  async function removeConnection(c: ConnectionsCtx): Promise<Response> {
    const actor = inhouseActor(c)
    if (!actor) return apiError('forbidden')
    const id = idOf(c)
    if (!id) return apiError('not_found')
    const hub = gatewayOf(c)
    const store = storesOf(c).toolConnections
    const before = await settledAnswer(hub.getConnection(scopeOf(c, 'tool_connections.remove'), { actor, accountId: id }))
    if (!before.ok && before.error.code !== 'unknown_tool') return connectionFailure(before.error)
    const r = await settledAnswer(hub.removeConnection(scopeOf(c, 'tool_connections.remove'), { actor, accountId: id }))
    if (!r.ok) return connectionFailure(r.error)
    const row = await store.get(id)
    if (!before.ok && (row === null || row.removed === 'removed')) return apiError('not_found')
    await store.removed(id, r.value.revoked, writer(c))
    return apiJson({ revoked: r.value.revoked })
  }

  return { prepareConnection, getConnection, updateConnection, removeConnection }
}

/** Two settings maps hold the same keys and values. */
const sameSettings = (a: Record<string, string>, b: Record<string, string>) => {
  const ka = Object.keys(a).sort()
  const kb = Object.keys(b).sort()
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k])
}
