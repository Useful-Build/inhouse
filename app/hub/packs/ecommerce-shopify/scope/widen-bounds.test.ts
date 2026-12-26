import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { createShopifyUpstream } from '../../../../test/upstreams/shopify/server'
import { type Dataset, type OrderNode } from '../../../../test/upstreams/shopify/dataset'
import { ORDERS_SEARCH } from '../documents'
import { MINUTE_MS, buildQuery } from '../search'
import { handDataset, signInClient } from '../test-kit'
import { parseSearchQuery } from './search-query'
import { widenQuery, widenSearchBounds } from './widen-bounds'

// Code mode sends its own `query:`, and the live store reads a processed_at or updated_at bound to the minute (a bound
// of 01:52:41Z left out an order at 01:52:32Z). A script's bound is widened to whole minutes before it is sent, so a
// bound off the minute can bring back more than asked and never less. Failure modes: an order inside the bound left
// out; a bound narrowed instead of widened; a whole-minute query, a products query or a refused one changed; a bound
// reached through a variable, or a variable's default, sent as the script wrote it.

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, 'Z')

describe('widenQuery', () => {
  it('rounds a >= bound down and a < bound up to the minute, and keeps every other clause', () => {
    expect(widenQuery('orders', `financial_status:"paid" processed_at:>='2026-10-21T01:52:41Z' updated_at:<'2026-10-22T03:04:05Z'`)).toBe(
      `financial_status:"paid" processed_at:>='2026-10-21T01:52:00Z' updated_at:<'2026-10-22T03:05:00Z'`,
    )
  })

  it('leaves a query with whole-minute bounds exactly as it came', () => {
    const q = `processed_at:>='2026-10-21T01:52:00Z' processed_at:<'2026-10-21T01:53:00Z'`
    expect(widenQuery('orders', q)).toBe(q)
  })

  it('leaves a query the grammar refuses, and a root with no ranges, as it came', () => {
    expect(widenQuery('orders', 'email:"a@b.test"')).toBe('email:"a@b.test"')
    expect(widenQuery('products', 'status:"active"')).toBe('status:"active"')
  })

  it('drops a < bound whose ceiling is past the last instant a query can hold, as it narrows nothing', () => {
    expect(widenQuery('orders', `financial_status:"paid" processed_at:<'9999-12-31T23:59:30Z'`)).toBe('financial_status:"paid"')
  })

  test.prop([fc.integer({ min: 0, max: 4_000_000_000 }), fc.integer({ min: 0, max: 4_000_000_000 })], { numRuns: 500 })(
    'every bound ends on the minute, never narrower than the script wrote, less than a minute wider',
    (a, b) => {
      const from = iso(Math.floor(a) * 1000)
      const to = iso(Math.floor(b) * 1000)
      const out = parseSearchQuery('orders', widenQuery('orders', `processed_at:>='${from}' processed_at:<'${to}'`))!
      const [lo, hi] = out.map(c => (c.kind === 'range' ? Date.parse(c.at) : NaN)) as [number, number]
      expect(lo % MINUTE_MS).toBe(0)
      expect(hi % MINUTE_MS).toBe(0)
      expect(lo).toBeLessThanOrEqual(Date.parse(from))
      expect(Date.parse(from) - lo).toBeLessThan(MINUTE_MS)
      expect(hi).toBeGreaterThanOrEqual(Date.parse(to))
      expect(hi - Date.parse(to)).toBeLessThan(MINUTE_MS)
    },
  )
})

describe('widenSearchBounds', () => {
  const OFF = `processed_at:<'2026-10-21T01:52:41Z'`
  const WIDE = `processed_at:<'2026-10-21T01:53:00Z'`

  it('widens a literal in the document', () => {
    const doc = `query { orders(first: 5, query: "${OFF}") { nodes { id } } }`
    const out = widenSearchBounds(doc, undefined)
    expect(out.document).toContain(WIDE)
    expect(out.document).not.toContain(OFF)
  })

  it('widens a variable the call gave, without touching the caller object', () => {
    const vars = { q: OFF }
    const out = widenSearchBounds(`query($q: String) { orders(first: 5, query: $q) { nodes { id } } }`, vars)
    expect(out.variables).toEqual({ q: WIDE })
    expect(vars).toEqual({ q: OFF })
  })

  it('widens the default of a variable the call left out', () => {
    const out = widenSearchBounds(`query($q: String = "${OFF}") { orders(first: 5, query: $q) { nodes { id } } }`, undefined)
    expect(out.document).toContain(WIDE)
    expect(out.document).not.toContain(OFF)
  })

  it('returns the very same document when no bound is off the minute', () => {
    const doc = `query { orders(first: 5, query: "${WIDE}") { nodes { id } } }`
    expect(widenSearchBounds(doc, undefined).document).toBe(doc)
  })

  it('leaves a document with no query argument alone', () => {
    const doc = 'query { orders(first: 5) { nodes { id } } }'
    expect(widenSearchBounds(doc, { unused: 1 })).toEqual({ document: doc, variables: { unused: 1 } })
  })
})

describe('shop.graphql through SignIn.query against the minute-reading fake', () => {
  const order = (n: number, at: string): OrderNode => ({
    id: `gid://shopify/Order/${6_000_000_000 + n}`,
    name: `#${3000 + n}`,
    processedAt: at,
    updatedAt: at,
    cancelledAt: null,
    displayFinancialStatus: 'PAID',
    displayFulfillmentStatus: 'FULFILLED',
    returnStatus: 'NO_RETURN',
    currentTotalPriceSet: { shopMoney: { amount: '10.00', currencyCode: 'USD' } },
    totalRefundedSet: { shopMoney: { amount: '0.00', currencyCode: 'USD' } },
    currentSubtotalLineItemsQuantity: 1,
    lineItems: { nodes: [] },
    refunds: [],
    returns: { nodes: [] },
  })
  const dataset: Dataset = { ...(handDataset as Dataset), orders: [order(1, '2026-10-21T01:52:32Z'), order(2, '2026-10-21T01:51:10Z'), order(3, '2026-10-21T01:53:20Z')] }
  const ask = (query: string) => signInClient(createShopifyUpstream(dataset)).client.graphql(ORDERS_SEARCH, { first: 10, query })
  const names = async (query: string) => {
    const r = await ask(query)
    if (!r.ok) throw new Error(r.error.code)
    return (r.value.data as { orders: { nodes: { name: string }[] } }).orders.nodes.map(n => n.name)
  }

  it('a < bound off the minute still returns the order seconds inside it', async () => {
    expect(await names(`processed_at:<'2026-10-21T01:52:41Z'`)).toEqual(['#3001', '#3002'])
  })

  it('a >= bound off the minute still returns the order seconds inside it', async () => {
    expect(await names(`processed_at:>='2026-10-21T01:51:41Z' processed_at:<'2026-10-21T01:53:00Z'`)).toEqual(['#3001', '#3002'])
  })

  it('a bound that is no instant is refused as bad arguments, not thrown', async () => {
    expect(await ask(`processed_at:>='2026-13-01T00:00:00Z'`)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })

  it('a whole-minute query reads as written', async () => {
    expect(await names(buildQuery([{ kind: 'range', field: 'processed_at', op: '<', at: '2026-10-21T01:52:00Z' }])!)).toEqual(['#3002'])
  })
})
