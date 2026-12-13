// A connected tool's own icon, which the hub fetches and keeps (hub/connections/icon.ts) and this Worker serves from our
// origin, so the browser never calls the tool's own site and a Member never learns its address.
// - Route 176 (`GET /api/tools/connections/:id/icon/:hash`) answers the icon's bytes: who may load it is exactly who may
//   read the tool's own tools (route 168): a Member or an Admin, the hub answering a personal connection to its owner
//   only. Anyone else, an unknown id and a hash that isn't the current one all answer the same 404. The type is the one
//   the hub proved from the bytes, pinned with `nosniff` and a sandbox policy; the hash is in the address, so it is kept
//   a year (http.ts ICON_RESPONSE_HEADERS).
// - `askIcons`: the Tools list asks the hub, in the background (`ctx.waitUntil`), for each connection it lists with no
//   bundled logo and no icon, or an icon a month old. No one waits on it; a refusal or a hub from before icons is no icon.
import type { ConnectGateway, ConnectionIconAnswer } from '../../../hub/index/contract.ts'
import { ConnectionIdSchema } from '../../../shared/contract/connections.ts'
import { ICON_RESPONSE_HEADERS, apiError } from '../../http.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'
import { safeError } from '../../safe-error.ts'
import type { HandlerContext } from '../../routes.ts'
import { connectionFailure, readerOf, scopeOf } from './kit.ts'
import type { ConnectionsCtx } from './kit.ts'

type IconGateway = Pick<ConnectGateway, 'connectionIcon' | 'refreshConnectionIcon'>

const HASH = /^[0-9a-f]{16}$/
const MIME: Readonly<Record<ConnectionIconAnswer['type'], string>> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', ico: 'image/x-icon' }

const bytesOf = (data: string): Uint8Array<ArrayBuffer> | null => {
  try {
    return Uint8Array.from(atob(data), ch => ch.charCodeAt(0))
  } catch {
    return null
  }
}

/** Route 176, `GET /api/tools/connections/:id/icon/:hash`: Members and Admins. */
export async function getConnectionIcon(c: ConnectionsCtx): Promise<Response> {
  const actor = readerOf(c)
  if (!actor) return apiError('forbidden')
  const id = ConnectionIdSchema.safeParse(c.params.id)
  const hash = c.params.hash
  if (!id.success || hash === undefined || !HASH.test(hash)) return apiError('not_found')
  const gateway = c.env.HUB_CONNECT as unknown as IconGateway
  const r = await settledAnswer(gateway.connectionIcon(scopeOf(c, 'tool_connections.icon'), { actor, accountId: id.data, hash }))
  // A connection with no icon to give (not set up yet, or none kept) is one answer to an image's address: not found.
  if (!r.ok) return r.error.code === 'not_configured' ? apiError('not_found') : connectionFailure(r.error)
  const type = Object.hasOwn(MIME, r.value.type) ? MIME[r.value.type] : undefined
  const bytes = typeof r.value.data === 'string' ? bytesOf(r.value.data) : null
  // The hub proved the type from the bytes; an answer outside its own shape is a broken hub, never served.
  if (type === undefined || bytes === null || bytes.length === 0) return apiError('bad_answer')
  return new Response(bytes, { status: 200, headers: { 'Content-Type': type, ...ICON_RESPONSE_HEADERS } })
}

/** What the background ask reads of a listed connection. */
export type IconListed = { id: string; logo?: string; icon?: string; iconDue?: true }

/**
 * Asks the hub for each listed connection's icon that is due (no bundled logo, and the hub's summary says `iconDue`), after
 * the answer (`ctx.waitUntil`), acting for the person the list is for. Never throws and never holds the answer up.
 */
export function askIcons(c: Pick<HandlerContext, 'ctx' | 'requestId' | 'principal'>, hub: unknown, listed: readonly IconListed[]): void {
  const actor = readerOf(c)
  const wanted = listed.filter(x => x.logo === undefined && x.iconDue === true)
  if (actor === null || wanted.length === 0 || hub === undefined) return
  const gateway = hub as IconGateway
  const scope = scopeOf(c, 'tool_connections.icon_refresh')
  c.ctx.waitUntil(Promise.all(wanted.map(async x => {
    try {
      const r = await settledAnswer(gateway.refreshConnectionIcon(scope, { actor, accountId: x.id }))
      // `not_built`: a hub from before icons. No icon, as for a tool that has none.
      if (!r.ok && r.error.code !== 'not_built') console.error({ event: 'tool_icon_refresh_failed', requestId: c.requestId, code: r.error.code })
    } catch (err) {
      console.error({ event: 'tool_icon_refresh_failed', requestId: c.requestId, error: safeError(err) })
    }
  })))
}
