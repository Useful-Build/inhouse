import { exports } from 'cloudflare:workers'
import { reset } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CallerScope, HubResult, ToolInfo } from '../../index/contract'
import { testUpstreams } from '../../testing/index'
import { createShopifyUpstream } from '../../../test/upstreams/shopify/server'
import { ORDER_HISTORY_SCOPE, SHOPIFY_READ_SCOPES } from './documents'
import { call, fakeClient, handDataset } from './test-kit'

// The Shopify tools through the Worker's ReadGateway, under workerd, against the recorded upstream (CI only). Each test
// registers the upstream itself: H0's workerd tests set and delete the same host.

const HOST = 'example-fixture.myshopify.com'
const run: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'principal-1', requestId: 'req-1' }
const NAMES = ['orders_search', 'order_get', 'order_tracking_get', 'refunds_search', 'returns_search', 'products_search', 'inventory_levels_get', 'discounts_search']
const INPUTS: [string, Record<string, unknown>][] = [
  ['orders_search', { financialStatus: 'paid', first: 20 }],
  ['order_get', { name: '#1006' }],
  ['order_tracking_get', { name: '#1004' }],
  ['refunds_search', { createdFrom: '2026-11-19T00:00:00Z', sku: 'HX-0062' }],
  ['returns_search', { sku: 'HX-0089' }],
  ['products_search', { stockBelow: 1 }],
  ['inventory_levels_get', { sku: 'HX-0038' }],
]

beforeEach(async () => {
  await reset()
  testUpstreams.set(HOST, createShopifyUpstream(handDataset))
})
afterEach(() => {
  testUpstreams.delete(HOST)
})

describe('the Shopify tools through ReadGateway', () => {
  it('listTools includes the six with their JSON schemas', async () => {
    // RPC result types intersect with Disposable, which defeats narrowing: cast to the contract type.
    const r = (await exports.ReadGateway.listTools(run)) as HubResult<ToolInfo[]>
    if (!r.ok) throw new Error(`listTools failed: ${r.error.code}`)
    const shopify = r.value.filter(t => NAMES.includes(t.name))
    expect(shopify.map(t => t.name).sort()).toEqual([...NAMES].sort())
    for (const t of shopify) {
      expect(t.connector).toBe('shopify')
      expect(t.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
    }
  })

  for (const [name, input] of INPUTS) {
    it(`callTool ${name} returns what the node-level call returns`, async () => {
      const expected = await call(name, input, fakeClient(handDataset))
      if (!expected.ok) throw new Error(`node-level ${name} failed: ${expected.error.code}`)
      expect(await exports.ReadGateway.callTool(run, name, input)).toEqual({ ok: true, value: { data: expected.value } })
    })
  }

  it('the 60-day note goes once a grant holds read_all_orders, and stays without it', async () => {
    const limited = async () => {
      const r = (await exports.ReadGateway.listTools(run)) as HubResult<ToolInfo[]>
      if (!r.ok) throw new Error(`listTools failed: ${r.error.code}`)
      return r.value.filter(t => t.description.includes('60 days')).map(t => t.name).sort()
    }
    const all = ['code_run', 'order_get', 'order_tracking_get', 'orders_search', 'refunds_search', 'returns_search']
    testUpstreams.set(HOST, createShopifyUpstream(handDataset, { scope: [...SHOPIFY_READ_SCOPES, ORDER_HISTORY_SCOPE] }))
    // Before the first grant nothing is known, so the narrower claim stands.
    expect(await limited()).toEqual(all)
    expect(await exports.ReadGateway.callTool(run, 'orders_search', {})).toMatchObject({ ok: true })
    expect(await limited()).toEqual([])
    await reset()
    testUpstreams.set(HOST, createShopifyUpstream(handDataset))
    expect(await exports.ReadGateway.callTool(run, 'orders_search', {})).toMatchObject({ ok: true })
    expect(await limited()).toEqual(all)
  })

  it('a write-scoped grant is scope_mismatch', async () => {
    testUpstreams.set(HOST, createShopifyUpstream(handDataset, { scope: [...SHOPIFY_READ_SCOPES, 'write_orders'] }))
    expect(await exports.ReadGateway.callTool(run, 'orders_search', {})).toMatchObject({ ok: false, error: { code: 'scope_mismatch' } })
  })

  it('another API version is upstream_version_mismatch', async () => {
    testUpstreams.set(HOST, createShopifyUpstream({ ...(structuredClone(handDataset) as object), apiVersion: '2026-07' }))
    expect(await exports.ReadGateway.callTool(run, 'orders_search', {})).toMatchObject({ ok: false, error: { code: 'upstream_version_mismatch' } })
  })

  it('throttled is rate_limited with retryAfterMs', async () => {
    testUpstreams.set(HOST, createShopifyUpstream(handDataset, { faults: ['throttled'] }))
    const r = (await exports.ReadGateway.callTool(run, 'orders_search', { first: 20 })) as HubResult<unknown>
    expect(r).toMatchObject({ ok: false, error: { code: 'rate_limited' } })
    if (!r.ok) expect(r.error.retryAfterMs).toBeGreaterThanOrEqual(1000)
  })

  it('bad input is invalid_args before any upstream call', async () => {
    expect(await exports.ReadGateway.callTool(run, 'inventory_levels_get', { sku: 'a', productId: 'b' })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })

  // The figure reads are for product server code. The gateway holds that by scope, not by name.
  const server: CallerScope = { kind: 'server', job: 'today-figures', requestId: 'req-2' }
  const FIGURES: [string, Record<string, unknown>][] = [
    ['figures_sales_page', { tz: 'Europe/Berlin', from: '2026-11-01', to: '2026-11-20' }],
    ['figures_refunds_page', { tz: 'Europe/Berlin', from: '2026-11-01', to: '2026-11-20' }],
    ['figures_waiting_page', {}],
  ]

  it('the figure reads are never listed to a run, and listed to a server scope', async () => {
    const asRun = (await exports.ReadGateway.listTools(run)) as HubResult<ToolInfo[]>
    const asServer = (await exports.ReadGateway.listTools(server)) as HubResult<ToolInfo[]>
    if (!asRun.ok || !asServer.ok) throw new Error('listTools failed')
    const names = FIGURES.map(([n]) => n)
    expect(asRun.value.filter(t => names.includes(t.name))).toEqual([])
    expect(asServer.value.filter(t => names.includes(t.name)).map(t => t.name).sort()).toEqual([...names].sort())
  })

  for (const [name, input] of FIGURES) {
    it(`${name}: a run is told unknown_tool; a server scope gets the node-level answer`, async () => {
      expect(await exports.ReadGateway.callTool(run, name, input)).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
      const expected = await call(name, input, fakeClient(handDataset))
      if (!expected.ok) throw new Error(`node-level ${name} failed: ${expected.error.code}`)
      expect(await exports.ReadGateway.callTool(server, name, input)).toEqual({ ok: true, value: { data: expected.value } })
    })
  }
})
