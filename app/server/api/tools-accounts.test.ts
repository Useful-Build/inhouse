// Routes C to E with the real adapter (`tools-accounts.ts`) over the connector store, on the real migrations, and a fake
// hub. Ways it can fail, written down first (tools.test.ts covers the merge and the guards with a fake store):
//  1. a row's fields reach the page wrongly (the list maps a column to the wrong field);
//  2. a disconnect changes the row without its line, or the line without the row (one batch: a broken audit insert
//     rolls the row back too), or leaves the old `rev`;
//  3. a pause writes a row change, or writes a line that names the wrong account, actor or arguments;
//  4. a retry after a failed write double-writes.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountSummary, ConnectionView } from '../../hub/index/contract.ts'
import { openStores } from '../db/stores.ts'
import type { Stores } from '../db/stores.ts'
import { brokenAudit, ctx, lastLineId, linesSince, person, personPrincipal, reqId } from '../db/test-support.ts'
import type { Principal } from '../auth/principal.ts'
import type { HandlerContext } from '../routes.ts'
import { toolsConnectionsOf, toolsHandlers } from './tools.ts'
import type { ToolsGateway } from './tools.ts'
import { toolsAccounts } from './tools-accounts.ts'
import { setCeilingStmt } from '../permissions/ceiling.ts'
import { runBatch } from '../db/sql.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
/** The built-in tool the catalog lists, and the brand's Slack: a connection by address since open-tools T3b. */
const SHOP = 'shopify:store'
const SLACK = 'mcp:teamslack'
let u = 0
const uniq = () => `${++u}-${Math.random().toString(36).slice(2, 7)}`

/** A fake hub: Shopify's account (`shop` over its state), and the brand's Slack connection signed in (`slack`: its view). */
function hub(shop: Partial<AccountSummary['status']> = {}, slack: Partial<ConnectionView> = {}) {
  const calls: string[] = []
  const status: AccountSummary['status'] = {
    accountId: SHOP, state: 'active', kid: null, expiresAt: null, scopes: [], lastError: null, paused: false, kind: 'client_credentials',
    connectedBy: null, connectedAt: null, revokeFailedAt: null, needsReconnect: false, ...shop,
  }
  const view: ConnectionView = {
    accountId: SLACK, slug: 'teamslack', generation: 2, policyRev: 3, transport: 'https', path: 'signin', connector: null, destinations: null,
    era: 'legacy', settings: {}, trusted: false, paused: false, state: 'live', list: null, owner: null, ...slack,
  }
  const gateway: ToolsGateway = {
    listAccounts: async () => ({ ok: true, value: [{ accountId: SHOP, connector: 'shopify', configured: true, status }] }),
    setPaused: async (_s, id, paused) => { calls.push(`pause:${id}:${paused}`); return { ok: true, value: { paused } } },
    disconnect: async (_s, id) => { calls.push(`disconnect:${id}`); return { ok: true, value: { revoked: true } } },
    getConnection: async (_s, req) => (req.accountId === SLACK ? { ok: true, value: view } : { ok: false, error: { code: 'unknown_tool', message: 'no such connection' } }),
  }
  return { gateway, calls }
}

const handlers = (gateway: ToolsGateway, s: Stores) => toolsHandlers(() => ({ gateway, accounts: toolsAccounts(s.connectors, s.permissions), connections: { sync: async () => ({ ok: true, listed: [] }) } }))
const call = (s: Stores, p: Principal, method: string, path: string, params: Record<string, string>, body?: unknown) =>
  ({ ...ctx(s, p, { method, path, params, body, nowMs: T }).c }) as unknown as HandlerContext

async function anAdmin(): Promise<Principal> {
  return personPrincipal(await person(stores, { email: `ad-${uniq()}@example.test`, subject: `sad-${uniq()}`, role: 'admin' }), 'admin')
}
const row = () => db.prepare('SELECT * FROM connector_accounts WHERE account_id = ?').bind(SHOP).first<Record<string, unknown>>()

beforeEach(async () => { await db.prepare('DELETE FROM connector_accounts').run() })

describe('the adapter on the real store', () => {
  it('the last store read is the newest allowed one, whatever other tools were called since', async () => {
    await db.prepare('DELETE FROM tool_calls').run()
    const read = () => toolsAccounts(stores.connectors, stores.permissions).lastStoreRead()
    expect(await read()).toBeNull()
    const calls: [string, string, string][] = [
      ['PreToolUse', 'mcp__apps__orders_search', 'allow'], ['PreToolUse', 'mcp__apps__products_search', 'deny'], ['PostToolUse', 'mcp__apps__orders_search', 'allow'], ['PreToolUse', 'mcp__apps__payments_list_disputes', 'allow'],
    ]
    for (const [n, [hook, tool, decision]] of calls.entries()) {
      await db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES ('t_last', ?, 'c', 'm_system', ?, ?, ?, 1, 'x', ?)").bind(n, hook, tool, decision, 100 + n).run()
    }
    expect(await read()).toBe(100)
  })

  it('list maps the row to the page fields', async () => {
    const p = await anAdmin()
    const mid = (p as { memberId: string }).memberId
    await stores.connectors.connectEnded(SHOP, 'shopify', 'ok', 'connected', { actorId: mid, requestId: reqId(), nowMs: T })
    expect(await toolsAccounts(stores.connectors, stores.permissions).list()).toEqual([
      { accountId: SHOP, connector: 'shopify', lastState: 'connected', lastStateAtMs: T, connectedBy: mid, connectedAtMs: T },
    ])
  })

  it('route C lists a connecting row as being connected, from the real table', async () => {
    const p = await anAdmin()
    const mid = (p as { memberId: string }).memberId
    await stores.connectors.connectStarted(SHOP, 'shopify', { actorId: mid, requestId: reqId(), nowMs: T - 60_000 })
    const h = hub({ state: 'empty' })
    const res = await handlers(h.gateway, stores).listTools(call(stores, await anAdmin(), 'GET', '/api/tools', {}))
    const data = (await res.json()) as { beingConnected: string[]; catalog: { k: string }[] }
    expect([res.status, data.beingConnected, data.catalog.map(c => c.k)]).toEqual([200, ['shopify'], []])
  })
})

describe('Stage 1 M2-I: route C says which tools the agent may act on, from the real ceiling', () => {
  it('Shopify acts while shopify.order.tag_add is enabled, and not once it is turned off or before it was ever set', async () => {
    const h = hub({ connectedAt: { iso: new Date(T - 1000).toISOString(), ms: T - 1000 } })
    const acts = async () => {
      const res = await handlers(h.gateway, stores).listTools(call(stores, await anAdmin(), 'GET', '/api/tools', {}))
      return ((await res.json()) as { details: Record<string, { acts?: boolean }> }).details.shopify?.acts
    }
    const set = (enabled: boolean) => runBatch(db, [setCeilingStmt({ operation: 'shopify.order.tag_add', enabled, perDayMax: 5, actorId: 'm_test', nowMs: T })])
    try {
      expect(await acts()).toBeUndefined()
      await set(true)
      expect(await stores.permissions.enabledOperations()).toEqual(['shopify.order.tag_add'])
      expect(await acts()).toBe(true)
      await set(false)
      expect(await acts()).toBeUndefined()
    } finally {
      await db.prepare('DELETE FROM permission_ceiling').run()
    }
  })
})

describe('route D writes its line and nothing else', () => {
  it('a pause that changes the state writes one tools.pause line on the connector and no row', async () => {
    const p = await anAdmin()
    const mid = (p as { memberId: string }).memberId
    const h = hub()
    const before = await lastLineId(db)
    const res = await handlers(h.gateway, stores).setToolPaused(call(stores, p, 'PUT', `/api/tools/${SHOP}/paused`, { accountId: SHOP }, { paused: true }))
    expect([res.status, await res.json()]).toEqual([200, { paused: true }])
    const lines = await linesSince(db, before)
    expect(lines.map(l => [l.action, l.target_kind, l.target_id, l.actor_id, JSON.parse(l.args_json)])).toEqual([
      ['tools.pause', 'connector', SHOP, mid, { accountId: SHOP, paused: true }],
    ])
    expect(await row()).toBeNull()
  })

  it('route C reads who paused a tool and when from its audit line, and a resume clears it', async () => {
    const p = await anAdmin()
    const mid = (p as { memberId: string }).memberId
    const connectedAt = { iso: new Date(T - 60_000).toISOString(), ms: T - 60_000 }
    const paused = await handlers(hub({ connectedAt }).gateway, stores).setToolPaused(call(stores, p, 'PUT', `/api/tools/${SHOP}/paused`, { accountId: SHOP }, { paused: true }))
    expect(paused.status).toBe(200)
    const read = async (gate: ToolsGateway) => ((await (await handlers(gate, stores).listTools(call(stores, p, 'GET', '/api/tools', {}))).json()) as { details: Record<string, { paused: boolean; pausedBy?: string; pausedAt?: { ms: number } }> }).details.shopify!
    expect(await read(hub({ paused: true, connectedAt }).gateway)).toMatchObject({ paused: true, pausedBy: mid, pausedAt: { ms: T } })
    const resumed = await handlers(hub({ paused: true, connectedAt }).gateway, stores).setToolPaused(call(stores, p, 'PUT', `/api/tools/${SHOP}/paused`, { accountId: SHOP }, { paused: false }))
    expect(resumed.status).toBe(200)
    const after = await read(hub({ paused: false, connectedAt }).gateway)
    expect([after.paused, after.pausedBy, after.pausedAt]).toEqual([false, undefined, undefined])
  })

  it('a repeat (the hub already paused) writes no line', async () => {
    const p = await anAdmin()
    const before = await lastLineId(db)
    const res = await handlers(hub({ paused: true }).gateway, stores).setToolPaused(call(stores, p, 'PUT', `/api/tools/${SHOP}/paused`, { accountId: SHOP }, { paused: true }))
    expect(res.status).toBe(200)
    expect(await linesSince(db, before)).toEqual([])
  })
})

// Since open-tools T3b the one tool route E disconnects is a connection (the brand's Slack): its row (connector `mcp`)
// and its line go in one batch.
describe('route E: the row change and its line are one batch', () => {
  it('a connection\'s disconnect upserts the row (disconnected, who, when, rev + 1) and writes one tools.disconnect line', async () => {
    const p = await anAdmin()
    const mid = (p as { memberId: string }).memberId
    await stores.connectors.connectEnded(SLACK, 'mcp', 'ok', 'connected', { actorId: mid, requestId: reqId(), nowMs: T - 1000 })
    const before = await lastLineId(db)
    const h = hub()
    const res = await handlers(h.gateway, stores).disconnectTool(call(stores, p, 'POST', `/api/tools/${SLACK}/disconnect`, { accountId: SLACK }, {}))
    expect([res.status, await res.json()]).toEqual([200, { revoked: true }])
    expect(h.calls).toEqual([`disconnect:${SLACK}`])
    expect(await stores.connectors.get(SLACK)).toMatchObject({ lastState: 'disconnected', disconnectedBy: mid, disconnectedAtMs: T, connectedBy: mid, rev: 2 })
    expect((await linesSince(db, before)).map(l => [l.action, l.target_kind, l.target_id, JSON.parse(l.args_json)])).toEqual([
      ['tools.disconnect', 'connector', SLACK, { accountId: SLACK, revoked: true }],
    ])
  })

  it('a broken audit insert rolls a connection\'s disconnect row back with its line', async () => {
    const p = await anAdmin()
    const mid = (p as { memberId: string }).memberId
    await stores.connectors.connectEnded(SLACK, 'mcp', 'ok', 'connected', { actorId: mid, requestId: reqId(), nowMs: T - 1000 })
    const before = await lastLineId(db)
    const broken = openStores(env, brokenAudit)
    const h = hub()
    await expect(handlers(h.gateway, broken).disconnectTool(call(broken, p, 'POST', `/api/tools/${SLACK}/disconnect`, { accountId: SLACK }, {}))).rejects.toThrow()
    expect(await stores.connectors.get(SLACK)).toMatchObject({ lastState: 'connected', rev: 1 })
    expect(await linesSince(db, before)).toEqual([])
  })

  it('a Member never reaches the hub on D or E; an Admin pauses and disconnects, the row naming them', async () => {
    const m = personPrincipal(await person(stores, { email: `t-${uniq()}@example.test`, subject: `st-${uniq()}`, role: 'member' }), 'member')
    const refused = hub()
    const t = handlers(refused.gateway, stores)
    expect((await t.setToolPaused(call(stores, m, 'PUT', `/api/tools/${SHOP}/paused`, { accountId: SHOP }, { paused: true }))).status).toBe(403)
    expect((await t.disconnectTool(call(stores, m, 'POST', `/api/tools/${SLACK}/disconnect`, { accountId: SLACK }, {}))).status).toBe(403)
    expect(refused.calls).toEqual([])
    const a = personPrincipal(await person(stores, { email: `t-${uniq()}@example.test`, subject: `st-${uniq()}`, role: 'admin' }), 'admin')
    const h = hub()
    const paused = await handlers(h.gateway, stores).setToolPaused(call(stores, a, 'PUT', `/api/tools/${SHOP}/paused`, { accountId: SHOP }, { paused: true }))
    expect(paused.status).toBe(200)
    const res = await handlers(h.gateway, stores).disconnectTool(call(stores, a, 'POST', `/api/tools/${SLACK}/disconnect`, { accountId: SLACK }, {}))
    expect(res.status).toBe(200)
    expect(h.calls).toEqual([`pause:${SHOP}:true`, `disconnect:${SLACK}`])
    expect(await stores.connectors.get(SLACK)).toMatchObject({ lastState: 'disconnected', disconnectedBy: (a as { memberId: string }).memberId })
  })
})

// A list the hub can't answer is logged once, by route C, through the real wiring.
describe('route C when the connections list fails, through the real wiring (Stage 1 M4-R2)', () => {
  it('a throw or a malformed answer: 200, the flag, and exactly one logged line', async () => {
    const p = personPrincipal(await person(stores, { email: `t-${uniq()}@example.test`, subject: `st-${uniq()}`, role: 'member' }), 'member')
    for (const [listConnections, code] of [
      [async () => { throw new Error('gone') }, 'upstream_unavailable'],
      [async () => ({ nonsense: true }), 'internal'],
    ] as const) {
      const h = toolsHandlers(() => ({ gateway: hub().gateway, accounts: toolsAccounts(stores.connectors, stores.permissions), connections: toolsConnectionsOf({ HUB_CONNECT: { listConnections } }, stores.toolConnections) }))
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const res = await h.listTools(call(stores, p, 'GET', '/api/tools', {}))
        expect(res.status).toBe(200)
        expect(((await res.json()) as { connectionsUnreadable?: boolean }).connectionsUnreadable).toBe(true)
        expect(spy.mock.calls.map(c => c[0])).toEqual([{ event: 'tool_connections_unreadable', requestId: expect.any(String), code }])
      } finally {
        spy.mockRestore()
      }
    }
  })
})

// Route C's connections port over the real copy store. Ways it can fail: the page shows the copy's
// state instead of the hub's; the changed count isn't the hub's; the typed name is lost; the load doesn't sync.
describe('route C with the real connections copy (Stage 1 M4-R2)', () => {
  it('the page load syncs the copy and lists the hub\'s word with the typed name and the changed count', async () => {
    const s = `tc${Math.random().toString(36).slice(2, 8)}`
    const id = `mcp:${s}`
    const tool = (name: string, hidden: 'changed' | null) => ({ name, hubName: `${s}_${name}`, defHash: 'b'.repeat(64), mode: 'read', hidden })
    const summary = {
      accountId: id, slug: s, generation: 1, policyRev: 2, transport: 'https', path: 'key', connector: null, trusted: false,
      paused: false, state: 'needs_key', list: null, tools: [tool('a', 'changed'), tool('b', 'changed'), tool('c', null)], owner: null, iconDue: true,
    }
    await db.prepare(`INSERT INTO tool_connections (account_id, slug, name, about, transport, path, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id)
      VALUES (?, ?, 'Billing', 'Invoices', 'https', 'key', 'live', 1, 0, 0, 1, 1, 1, 'r')`).bind(id, s).run()
    const iconsAsked: string[] = []
    const connect = {
      listConnections: async () => ({ ok: true, value: [summary] }),
      refreshConnectionIcon: async (_scope: unknown, req: { accountId: string }) => { iconsAsked.push(req.accountId); return { ok: true, value: { refreshed: true, icon: null } } },
    }
    const h = toolsHandlers(() => ({ gateway: hub().gateway, accounts: toolsAccounts(stores.connectors, stores.permissions), connections: toolsConnectionsOf({ HUB_CONNECT: connect }, stores.toolConnections) }))
    const p = personPrincipal(await person(stores, { email: `t-${uniq()}@example.test`, subject: `st-${uniq()}`, role: 'member' }), 'member')
    const after: Promise<unknown>[] = []
    const res = await h.listTools({ ...call(stores, p, 'GET', '/api/tools', {}), ctx: { waitUntil: (w: Promise<unknown>) => { after.push(w) } } as unknown as ExecutionContext })
    expect(res.status).toBe(200)
    // The connection has no logo and the hub says an icon is due: the hub is asked for one after the answer, never before it.
    await Promise.all(after)
    expect(iconsAsked).toEqual([id])
    const details = ((await res.json()) as { details: Record<string, unknown> }).details
    expect(details[id]).toMatchObject({ name: 'Billing', desc: 'Invoices', paused: false, connection: { id, state: 'needs_key', path: 'key', trusted: false, changed: 2 } })
    expect(await stores.toolConnections.get(id)).toMatchObject({ state: 'needs_key', trusted: 0, admin_may_sign_in: 0, policy_rev: 2, name: 'Billing' })
  })
})
