// Route 152 on real D1 in the Workers runtime, the list on Shopify's tool page. Ways it can fail, written down first:
//  1. a Member (or an Admin) is refused the list, or a Member is let through to switch a write (route 151);
//  2. the list leaves out one of Shopify's six reads or six writes, shows a read with a limit, or lists another tool's write (Slack's);
//  3. a write's state isn't the ceiling's (it shows a row it doesn't have as on, or an Admin's switch isn't what a Member then reads);
//  4. `can.edit` is true for a Member or false for an Admin.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { ToolListSchema } from '../../shared/contract/tools.ts'
import { ECOMMERCE_SHOPIFY } from '../../shared/packs/ecommerce-shopify/pack.ts'
import { accessMatrix } from '../access-matrix.ts'
import { checkAccess } from '../auth/matrix.ts'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { resetPermissions } from '../permissions/test-support.ts'
import { ceilingHandlers } from './ceiling.ts'
import { getShopifyTools } from './tool-list.ts'

const NOW = 1_800_000_000_000
const admin = personPrincipal('m_toollist_admin', 'admin')
const member = personPrincipal('m_toollist_member', 'member')
const TAG = 'shopify.order.tag_add'

const row = (method: string, pattern: string) => accessMatrix.find(r => r.method === method && r.pattern === pattern)!

function list(p: Principal) {
  const { c } = ctx(openStores(env), p, { path: '/api/tools/shopify/tools', nowMs: NOW })
  return getShopifyTools({ ...c, env: {} } as Parameters<typeof getShopifyTools>[0]).then(async r => ToolListSchema.parse(await r.json()))
}

function setCeiling(p: Principal, body: unknown) {
  const { c } = ctx(openStores(env), p, { method: 'PUT', path: `/api/ceiling/${TAG}`, body, params: { operation: TAG }, nowMs: NOW })
  return ceilingHandlers().put({ ...c, env: {} } as Parameters<ReturnType<typeof ceilingHandlers>['put']>[0])
}

beforeEach(async () => {
  await resetPermissions(env.DB)
  for (const [id, role] of [['m_toollist_admin', 'admin'], ['m_toollist_member', 'member']]) {
    await env.DB.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', ?, 0) ON CONFLICT (id) DO UPDATE SET role = excluded.role, status = 'active'").bind(id, role, id).run()
  }
})

describe('who reaches it (failure 1)', () => {
  it('a Member and an Admin read the list; only an Admin switches a write', () => {
    const read = row('GET', '/api/tools/shopify/tools')
    expect(checkAccess(member, read, undefined, NOW)).toEqual({ ok: true })
    expect(checkAccess(admin, read, undefined, NOW)).toEqual({ ok: true })
    const write = row('PUT', '/api/ceiling/:operation')
    expect(checkAccess(admin, write, undefined, NOW)).toEqual({ ok: true })
    expect(checkAccess(member, write, undefined, NOW)).toEqual({ refused: 'forbidden' })
  })
})

describe('what it lists (failure 2)', () => {
  it("Shopify's six reads, then its six writes off with their limits, and none of Slack's", async () => {
    const l = await list(admin)
    expect(l.reads.map(r => r.key)).toEqual(['orders_search', 'order_get', 'products_search', 'inventory_levels_get', 'refunds_search', 'returns_search'])
    expect(l.reads).toEqual(ECOMMERCE_SHOPIFY.reads.map(({ key, title, text }) => ({ key, title, text })))
    expect(l.writes.map(w => w.operation)).toEqual(ECOMMERCE_SHOPIFY.operations.map(o => o.key))
    for (const w of l.writes) expect(w, w.operation).toMatchObject({ tool: 'Shopify', enabled: false, rev: null })
    expect(l.writes.find(w => w.operation === 'shopify.refund.create')).toMatchObject({ measure: { kind: 'money' }, approverKind: 'admins' })
    expect(l.writes.find(w => w.operation === 'shopify.inventory.reduce')).toMatchObject({ applies: { perDay: false, batch: false } })
  })
})

describe('its state is the ceiling\'s (failures 3 and 4)', () => {
  it('an Admin\'s switch is what a Member then reads, and only the Admin is offered the edit', async () => {
    expect((await list(member)).can.edit).toBe(false)
    expect((await list(admin)).can.edit).toBe(true)
    const done = await setCeiling(admin, { enabled: true, perDayMax: 40, unitsMax: 10, bulkThreshold: 5, batchMax: 500, ifRev: null })
    expect(done.status).toBe(200)
    const seen = await list(member)
    expect(seen.writes.find(w => w.operation === TAG)).toMatchObject({ enabled: true, perDayMax: 40, unitsMax: 10, rev: 1 })
    expect(seen.writes.filter(w => w.enabled).map(w => w.operation)).toEqual([TAG])
  })

  it('a Member who got past the matrix by a wiring bug fails loud and changes nothing', async () => {
    await expect(setCeiling(member, { enabled: true, perDayMax: 40, unitsMax: 10, bulkThreshold: 5, batchMax: 500, ifRev: null })).rejects.toThrow(/only an Admin reaches route 151/)
    expect((await list(admin)).writes.every(w => !w.enabled)).toBe(true)
  })
})
