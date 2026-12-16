import { afterEach, describe, expect, it, vi } from 'vitest'
import { runLive } from '../../../test/connectors/shopify/live-run'
import { casesFor, windowSource, type LiveCase } from '../../../test/connectors/shopify/cases'
import { firstShapeDifference } from '../../../test/connectors/shopify/run'
import { checkDataset } from '../../../test/upstreams/shopify/dataset'
import { createShopifyUpstream, TEST_CLIENT_ID, TEST_CLIENT_SECRET } from '../../../test/upstreams/shopify/server'
import { handDataset } from './test-kit'

// Test 10 of the brief's section 9: the live script's canary. It runs against the recorded upstream, which issues
// `shpat_test_<n>` tokens, with console spies over the whole run: no token, secret, body or header is ever printed.

const ENV = { SHOPIFY_SHOP: 'example-fixture', SHOPIFY_CLIENT_ID: TEST_CLIENT_ID, SHOPIFY_CLIENT_SECRET: TEST_CLIENT_SECRET }

describe('the live script', () => {
  afterEach(() => vi.restoreAllMocks())

  it('prints case names and outcomes only, never a token, secret, body or header', async () => {
    const printed: string[] = []
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void printed.push(a.map(String).join(' ')))
    const cases = casesFor(windowSource(checkDataset(handDataset)))
    const probe: LiveCase = { name: 'orders with an invalid page size', tool: 'orders_search', input: { first: 0 } }
    const { failures } = await runLive(ENV, { upstream: createShopifyUpstream(handDataset), committed: handDataset, cases: [...cases, probe] })
    const all = printed.join('\n')
    expect(all).toContain('grant: ok, scopes match')
    for (const c of cases) expect(all).toContain(`case ${c.name}: `)
    expect(failures).toEqual(['case orders with an invalid page size: call failed (invalid_args)'])
    for (const leak of ['shpat_test', TEST_CLIENT_SECRET, 'X-Shopify', 'Trail lantern', 'Igniter', 'gid://', 'HX-00', '{"']) expect(all).not.toContain(leak)
  })

  it('every case passes its non-fact checks against the recorded upstream (bounds, fields, differential)', async () => {
    const { failures } = await runLive(ENV, { upstream: createShopifyUpstream(handDataset), committed: handDataset, cases: casesFor(windowSource(checkDataset(handDataset))).map(c => ({ name: c.name, tool: c.tool, input: c.input, pages: c.pages })), print: () => {} })
    expect(failures).toEqual([])
  })

  it.each(['SHOPIFY_SHOP', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET'])('fails, never skips, without %s', async key => {
    await expect(runLive({ ...ENV, [key]: undefined }, { upstream: createShopifyUpstream(handDataset), committed: handDataset, print: () => {} })).rejects.toThrow(/must be set/)
  })

  it('a scope mismatch fails at the grant', async () => {
    const { failures } = await runLive(ENV, {
      upstream: createShopifyUpstream(handDataset, { scope: ['read_orders', 'read_products', 'read_inventory', 'read_customers', 'read_locations'] }),
      committed: handDataset,
      print: () => {},
    })
    expect(failures).toEqual(['grant: scope_mismatch'])
  })

  it('accepts changed values, list lengths and nulls when the result shape holds', async () => {
    const drifted = structuredClone(handDataset) as any
    const unfulfilled = drifted.orders.find((o: any) => o.name === '#1001')
    const line = unfulfilled.lineItems.nodes[0]
    unfulfilled.lineItems.nodes.push({ ...line, sku: 'HX-9999' })
    line.sku = null
    unfulfilled.displayFinancialStatus = null
    const refund = drifted.orders.find((o: any) => o.refunds.length).refunds[0]
    refund.note = null
    refund.createdAt = null
    const returned = drifted.orders.find((o: any) => o.returns.nodes.length).returns.nodes[0].returnLineItems.nodes[0]
    returned.returnReasonDefinition = null
    const product = drifted.products[0]
    product.totalInventory = 1234
    product.variants.nodes[0].inventoryItem.inventoryLevels.nodes[0].quantities.find((q: any) => q.name === 'available').quantity = 9999
    const { failures } = await runLive(ENV, { upstream: createShopifyUpstream(drifted), committed: handDataset, print: () => {} })
    expect(failures).toEqual([])
  })

  it('fails a live result whose gid resource type differs from the recording', async () => {
    const changed = structuredClone(handDataset) as any
    changed.products[0].id = 'gid://shopify/Order/5550000999001'
    const { failures } = await runLive(ENV, { upstream: createShopifyUpstream(changed), committed: handDataset, print: () => {} })
    expect(failures).toContain(
      'case products active, two pages: shape differs from the recording at $.items[].id: type gid:Order, recording has gid:Product',
    )
  })

  it('fails when a live page stops paging before the recording does', async () => {
    const short = structuredClone(handDataset) as any
    short.orders = short.orders.slice(0, 1)
    const one: LiveCase = { name: 'orders two a page', tool: 'orders_search', input: { first: 2 }, pages: 2 }
    const { failures } = await runLive(ENV, { upstream: createShopifyUpstream(short), committed: handDataset, cases: [one], print: () => {} })
    expect(failures).toEqual(['case orders two a page: $[0].nextCursor: null, recording present'])
  })

  it('shape comparison names fields missing or unexpected, never values', () => {
    const recorded = [{ items: [{ id: 'gid://shopify/Order/1', name: '#1', extra: 'x' }], nextCursor: null }]
    const live = [{ items: [{ id: 'gid://shopify/Order/2', name: '#2', added: 1 }], nextCursor: null }]
    expect(firstShapeDifference(live, recorded)).toBe('$.items[]: fields differ (missing extra; unexpected added)')
  })
})
