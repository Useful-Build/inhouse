// A brand's old unfinished connect at a server the catalog has closed since. The Connectors list leaves it out, so its id is
// the only way to it: this fails if the list's sync stops marking it, or an Admin's remove by id stops clearing it.
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import type { ConnectionView } from '../../../hub/index/contract.ts'
import { openStores } from '../../db/stores.ts'
import { ctx, lastLineId, linesSince, person, personPrincipal } from '../../db/test-support.ts'
import { removeConnection } from './registry.ts'

const T = 1_800_000_000_000

it('an Admin removes it by its id, though the list leaves it out', async () => {
  const stores = openStores(env)
  const admin = personPrincipal(await person(stores, { email: 'closed@example.test', subject: 'closed', role: 'admin' }), 'admin')
  const id = 'mcp:closedxero'
  const held = new Map<string, ConnectionView>([[id, {
    accountId: id, slug: 'closedxero', generation: 1, policyRev: 1, transport: 'https', path: 'signin', connector: null, era: null, settings: {},
    destinations: { mcp: 'https://mcp.xero.com/mcp', metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null },
    trusted: false, paused: false, state: 'waiting_signin', list: null, owner: null,
  }]])
  const hub = {
    listConnections: async () => ({ ok: true as const, value: [...held.values()].map(v => ({ ...v, tools: [] })) }),
    getConnection: async () => ({ ok: true as const, value: held.get(id)! }),
    removeConnection: async (_scope: unknown, req: { accountId: string }) => { held.delete(req.accountId); return { ok: true as const, value: { revoked: true, generation: 2 } } },
  }
  const synced = await stores.toolConnections.sync({ hub, requestId: 'r', now: () => T, log: () => {} })
  expect(synced.ok && synced.listed.map(l => [l.hub.accountId, l.hub.closedUnfinished])).toEqual([[id, true]])

  const since = await lastLineId(env.DB)
  const { c } = ctx(stores, admin, { method: 'DELETE', path: `/api/tools/connections/${id}`, params: { id }, nowMs: T })
  const withHub = { ...c, env: { HUB_CONNECT: hub, BRAND_AGENT: { getByName: () => ({ actionChanged: async () => {} }) } } }
  expect((await removeConnection(withHub as unknown as Parameters<typeof removeConnection>[0])).status).toBe(200)
  expect(held.has(id)).toBe(false)
  expect(await env.DB.prepare('SELECT removed FROM tool_connections WHERE account_id = ?').bind(id).first()).toEqual({ removed: 'removed' })
  expect((await linesSince(env.DB, since)).filter(l => l.target_id === id).map(l => l.action)).toEqual(['connection.removed'])
})
