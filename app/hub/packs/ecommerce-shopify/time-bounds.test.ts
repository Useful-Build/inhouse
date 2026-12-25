import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { windowCases, windowSource } from '../../../test/connectors/shopify/cases'
import { checkDataset, type Dataset, type OrderNode } from '../../../test/upstreams/shopify/dataset'
import { parseQuery } from '../../../test/upstreams/shopify/query'
import { dataset as fixture } from '../../../test/upstreams/shopify/recordings/fixture/dataset'
import { createShopifyUpstream, TEST_CLIENT_ID, TEST_CLIENT_SECRET } from '../../../test/upstreams/shopify/server'
import { ORDERS_SEARCH } from './documents'
import { buildQuery, MINUTE_MS, minuteBound, rangeClause } from './search'
import { call, dataClient, handDataset, signInClient } from './test-kit'
import { variablesFor as figureRefundsVariables } from './tools/figures-refunds-page'
import { variablesFor as salesVariables } from './tools/figures-sales-page'
import { variablesFor as ordersVariables } from './tools/orders-search'
import { variablesFor as refundsVariables } from './tools/refunds-search'

// Shopify reads a processed_at or updated_at search bound to the minute (a bound of
// 01:52:41Z left out an order at 01:52:32Z). The hub sends whole-minute bounds that never narrow the search and keeps
// the exact window itself. The recorded upstream reads bounds to the minute too, so a hub that trusts an off-minute bound
// fails here, offline. Failure modes: an order inside the window missed or one outside it returned; a page over `first`;
// paging that drops or repeats an order; a bound sent off the minute or narrower than asked.

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, 'Z')
const usd = (amount: string) => ({ shopMoney: { amount, currencyCode: 'USD' } })
const idOf = (n: number) => `gid://shopify/Order/${6_000_000_000 + n}`
const idNumber = (id: string) => BigInt(id.slice(id.lastIndexOf('/') + 1))

function order(n: number, at: string): OrderNode {
  return {
    id: idOf(n),
    name: `#${2000 + n}`,
    processedAt: at,
    updatedAt: at,
    cancelledAt: null,
    displayFinancialStatus: 'PAID',
    displayFulfillmentStatus: 'FULFILLED',
    returnStatus: 'NO_RETURN',
    currentTotalPriceSet: usd('10.00'),
    totalRefundedSet: usd('0.00'),
    totalPriceSet: usd('10.00'),
    test: false,
    currentSubtotalLineItemsQuantity: 1,
    lineItems: { nodes: [{ sku: 'SKU-1', title: 'Title', currentQuantity: 1, unfulfilledQuantity: 0, originalUnitPriceSet: usd('10.00') }] },
    refunds: [],
    returns: { nodes: [] },
  }
}

const store = (orders: OrderNode[]): Dataset => ({ ...(handDataset as Dataset), orders })
const clientOver = (d: Dataset) => signInClient(createShopifyUpstream(d)).client

/** Newest first by processedAt, ties by id, as Shopify's PROCESSED_AT reverse sort (and the recorded upstream) lists them. */
const newestFirst = (a: OrderNode, b: OrderNode) => {
  const d = Date.parse(b.processedAt) - Date.parse(a.processedAt)
  if (d !== 0) return d
  const x = idNumber(a.id)
  const y = idNumber(b.id)
  return x < y ? 1 : x > y ? -1 : 0
}

/** The ids orders_search returns over every page, checking each page holds at most `first`. */
async function allOrderIds(client: ReturnType<typeof clientOver>, input: Record<string, unknown>, first: number): Promise<string[]> {
  const ids: string[] = []
  let after: string | null = null
  for (let page = 0; page < 200; page++) {
    const r = await call('orders_search', { ...input, first, ...(after ? { after } : {}) }, client)
    if (!r.ok) throw new Error(`orders_search failed: ${r.error.code}`)
    const v = r.value as { items: { id: string }[]; nextCursor: string | null }
    expect(v.items.length).toBeLessThanOrEqual(first)
    ids.push(...v.items.map(i => i.id))
    after = v.nextCursor
    if (!after) return ids
  }
  throw new Error('orders_search: more than 200 pages')
}

const inWindow = (orders: readonly OrderNode[], from: number, to: number) =>
  orders.filter(o => Date.parse(o.processedAt) >= from && Date.parse(o.processedAt) < to).sort(newestFirst)

describe('the bound sent: a whole minute, never narrower than asked', () => {
  const MIN = Date.parse('0001-01-01T00:00:00Z')
  const MAX = Date.parse('9999-12-31T23:59:59.999Z')

  test.prop([fc.integer({ min: MIN, max: MAX })])('>= floors and < ceils, by less than a minute; a whole minute stays', ms => {
    const lo = minuteBound('>=', ms)
    const hi = minuteBound('<', ms)
    expect(Number.isInteger(lo / MINUTE_MS) && Number.isInteger(hi / MINUTE_MS)).toBe(true)
    expect(lo <= ms && ms - lo < MINUTE_MS).toBe(true)
    expect(hi >= ms && hi - ms < MINUTE_MS).toBe(true)
    if (Number.isInteger(ms / MINUTE_MS)) expect([lo, hi]).toEqual([ms, ms])
  })

  test.prop([fc.integer({ min: MIN, max: MAX }), fc.constantFrom('processed_at' as const, 'updated_at' as const)])(
    'rangeClause sends that bound in the recorded grammar (or no upper bound past year 9999)',
    (ms, field) => {
      const at = new Date(ms).toISOString()
      const lower = rangeClause(field, '>=', at)
      expect(lower).toEqual({ kind: 'range', field, op: '>=', at: iso(minuteBound('>=', ms)) })
      expect(parseQuery(buildQuery([lower]))).toEqual({ ok: true, clauses: [lower] })
      const upper = rangeClause(field, '<', at)
      if (minuteBound('<', ms) > Date.parse('9999-12-31T23:59:59Z')) expect(upper).toBeNull()
      else expect(upper).toEqual({ kind: 'range', field, op: '<', at: iso(minuteBound('<', ms)) })
    },
  )

  it.each([
    ['2026-10-21T01:52:41Z', '2026-10-21T01:52:00Z', '2026-10-21T01:53:00Z'],
    ['2026-10-21T01:53:00Z', '2026-10-21T01:53:00Z', '2026-10-21T01:53:00Z'],
    ['2026-10-21T01:53:00.000Z', '2026-10-21T01:53:00Z', '2026-10-21T01:53:00Z'],
    ['2026-10-21T01:52:00.001Z', '2026-10-21T01:52:00Z', '2026-10-21T01:53:00Z'],
    ['2026-10-21T01:52:59.999Z', '2026-10-21T01:52:00Z', '2026-10-21T01:53:00Z'],
    ['2026-10-21T03:52:41+02:00', '2026-10-21T01:52:00Z', '2026-10-21T01:53:00Z'],
    ['2026-12-31T23:59:30Z', '2026-12-31T23:59:00Z', '2027-01-01T00:00:00Z'],
  ])('%s: >= %s, < %s', (at, lower, upper) => {
    expect(rangeClause('processed_at', '>=', at)).toMatchObject({ at: lower })
    expect(rangeClause('processed_at', '<', at)).toMatchObject({ at: upper })
  })

  it('a < bound in the last minute of 9999 sends no upper bound; an instant the grammar cannot hold throws', () => {
    expect(rangeClause('processed_at', '<', '9999-12-31T23:59:30Z')).toBeNull()
    expect(rangeClause('processed_at', '<', '9999-12-31T23:59:00Z')).toMatchObject({ at: '9999-12-31T23:59:00Z' })
    expect(() => rangeClause('processed_at', '>=', '+010000-01-01T00:00:00Z')).toThrow('search: instant out of range')
    expect(() => rangeClause('processed_at', '>=', 'not an instant')).toThrow('search: invalid instant')
  })

  it('every tool that sends a time bound sends whole minutes', () => {
    expect(ordersVariables({ processedFrom: '2026-10-21T01:52:41Z', processedTo: '2026-10-21T01:52:41Z' }).query).toBe(
      "processed_at:>='2026-10-21T01:52:00Z' processed_at:<'2026-10-21T01:53:00Z'",
    )
    expect(ordersVariables({ processedTo: '2026-10-21T01:52:41.500+00:00', sku: 'A' }).query).toBe(`processed_at:<'2026-10-21T01:53:00Z' sku:"A"`)
    expect(refundsVariables({ createdFrom: '2026-11-19T00:00:41Z' }).query).toBe(
      `(financial_status:"refunded" OR financial_status:"partially_refunded") updated_at:>='2026-11-19T00:00:00Z'`,
    )
    // Africa/Monrovia kept UTC-0:44:30 until 1972: 1971-01-01 began at 00:44:30Z.
    const monrovia = { tz: 'Africa/Monrovia', from: '1971-01-01', to: '1971-01-02' }
    expect(salesVariables(monrovia).query).toBe("processed_at:>='1971-01-01T00:44:00Z' processed_at:<'1971-01-02T00:45:00Z'")
    expect(figureRefundsVariables(monrovia).query).toBe(
      `(financial_status:"refunded" OR financial_status:"partially_refunded") updated_at:>='1971-01-01T00:44:00Z'`,
    )
  })
})

describe('the recorded upstream reads a bound to the minute, as the live store does', () => {
  it('< 01:52:41 leaves out an order at 01:52:32 (the nightly case); >= 01:52:41 keeps one at 01:52:05', async () => {
    // Straight to the fake: SignIn.query widens a script's bound before it is sent, and this pins what the store does with one.
    const up = createShopifyUpstream(store([order(1, '2026-10-21T01:52:05Z'), order(2, '2026-10-21T01:52:32Z'), order(3, '2026-10-21T01:52:50Z')]))
    const host = 'https://example-fixture.myshopify.com'
    const grant = await up(
      new Request(`${host}/admin/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: TEST_CLIENT_ID, client_secret: TEST_CLIENT_SECRET }).toString(),
      }),
    )
    const token = ((await grant.json()) as { access_token: string }).access_token
    const ids = async (query: string) => {
      const res = await up(
        new Request(`${host}/admin/api/2026-10/graphql.json`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
          body: JSON.stringify({ query: ORDERS_SEARCH, variables: { first: 10, query } }),
        }),
      )
      return ((await res.json()) as { data: { orders: { nodes: { id: string }[] } } }).data.orders.nodes.map(n => n.id)
    }
    expect(await ids("processed_at:<'2026-10-21T01:52:41Z'")).toEqual([])
    expect(await ids("processed_at:>='2026-10-21T01:52:41Z'")).toEqual([idOf(3), idOf(2), idOf(1)])
  })
})

describe('orders_search returns exactly the asked window', () => {
  const BASE = Date.parse('2026-11-19T12:00:00Z')
  // Orders on whole seconds across 10 minutes, so many share a minute; bounds to the millisecond, around and inside
  // that span (ranges under a minute included), either one left open.
  const bound = fc.option(fc.integer({ min: -30_000, max: 630_000 }), { nil: undefined })
  test.prop([fc.array(fc.integer({ min: 0, max: 600 }), { maxLength: 30 }), bound, bound, fc.integer({ min: 1, max: 20 })])(
    'through the minute-reading upstream: every order in [from, to) once, newest first, no page over first',
    async (seconds, from, to, first) => {
      const orders = seconds.map((s, n) => order(n, iso(BASE + s * 1000)))
      const input: Record<string, unknown> = {}
      if (from !== undefined) input.processedFrom = new Date(BASE + from).toISOString()
      if (to !== undefined) input.processedTo = new Date(BASE + to).toISOString()
      const want = inWindow(orders, from === undefined ? -Infinity : BASE + from, to === undefined ? Infinity : BASE + to).map(o => o.id)
      expect(await allOrderIds(clientOver(store(orders)), input, first)).toEqual(want)
    },
  )

  it('a page can come back short, even empty, with nextCursor set; the next page goes on after it', async () => {
    // Three orders in the minute above processedTo: Shopify (sent < 01:53:00) returns them first and the hub drops them.
    const orders = [order(1, '2026-10-21T01:52:45Z'), order(2, '2026-10-21T01:52:50Z'), order(3, '2026-10-21T01:52:55Z'), order(4, '2026-10-21T01:52:32Z')]
    const client = clientOver(store(orders))
    const one = await call('orders_search', { processedTo: '2026-10-21T01:52:41Z', first: 2 }, client)
    expect(one).toMatchObject({ ok: true, value: { items: [] } })
    const after = (one.ok && (one.value as { nextCursor: string | null }).nextCursor) || null
    expect(after).not.toBeNull()
    const two = await call('orders_search', { processedTo: '2026-10-21T01:52:41Z', first: 2, after }, client)
    expect(two).toMatchObject({ ok: true, value: { items: [{ id: idOf(4) }], nextCursor: null } })
  })

  it('the mapper drops orders outside the exact window, whatever the upstream returned, and keeps the cursor', async () => {
    const node = (n: number, at: string) => ({
      id: idOf(n),
      name: `#${n}`,
      processedAt: at,
      cancelledAt: null,
      test: false,
      displayFinancialStatus: 'PAID',
      displayFulfillmentStatus: 'FULFILLED',
      returnStatus: 'NO_RETURN',
      currentTotalPriceSet: usd('1.00'),
      totalRefundedSet: usd('0.00'),
      currentSubtotalLineItemsQuantity: 0,
      fulfillments: [],
      lineItems: { nodes: [], pageInfo: { hasNextPage: false } },
    })
    const data = {
      orders: {
        nodes: [node(1, '2026-10-21T01:52:41Z'), node(2, '2026-10-21T01:52:40Z'), node(3, '2026-10-21T01:50:10Z'), node(4, '2026-10-21T01:50:09Z')],
        pageInfo: { hasNextPage: true, endCursor: 'abc' },
      },
    }
    const r = await call('orders_search', { processedFrom: '2026-10-21T01:50:10Z', processedTo: '2026-10-21T01:52:41Z', first: 4 }, dataClient(data))
    expect(r).toMatchObject({ ok: true, value: { items: [{ id: idOf(2) }, { id: idOf(3) }], nextCursor: 'abc' } })
    if (r.ok) expect((r.value as { items: unknown[] }).items).toHaveLength(2)
  })

  it('the recorded fixture: every orders window case returns exactly its window; the median case keeps the order under its bound, the whole-minute case the order at its bound', async () => {
    const d = checkDataset(fixture)
    const client = clientOver(d)
    const cases = windowCases(windowSource(d)).filter(c => c.tool === 'orders_search')
    expect(cases.map(c => c.name)).toEqual([
      'orders in a processed window',
      'orders in a processed window, bound a minute up',
      'orders in a processed window, bound mid-gap',
      'orders in a processed window, from a whole minute',
    ])
    for (const c of cases) {
      const { processedFrom, processedTo, first } = c.input as { processedFrom: string; processedTo: string; first: number }
      const want = inWindow(d.orders, Date.parse(processedFrom), Date.parse(processedTo))
      expect(await allOrderIds(client, { processedFrom, processedTo }, first), c.name).toEqual(want.map(o => o.id))
      if (c.name === 'orders in a processed window') {
        // The case bites: its newest order sits inside the minute its bound is in, so a store that reads the bound to
        // the minute drops it unless the hub sends the next whole minute.
        const to = Date.parse(processedTo)
        expect(Date.parse(want[0]!.processedAt)).toBeGreaterThanOrEqual(Math.floor(to / MINUTE_MS) * MINUTE_MS)
      }
      if (c.name === 'orders in a processed window, from a whole minute') {
        // Its lower bound is a whole minute and an order's own instant: the oldest order listed, within the pages compared.
        expect(Date.parse(processedFrom) % MINUTE_MS).toBe(0)
        expect(Date.parse(want.at(-1)!.processedAt)).toBe(Date.parse(processedFrom))
        expect(want.length).toBeLessThanOrEqual(first * c.pages!)
      }
    }
  })
})

describe('figures_sales_page: a range off the minute', () => {
  const monrovia = { tz: 'Africa/Monrovia', from: '1971-01-01', to: '1971-01-02' }

  it('counts the exact local day and skips orders in the widened minutes at either end', async () => {
    const orders = [
      order(1, '1971-01-01T00:44:10Z'), // in the minute sent, before the day began (00:44:30Z)
      order(2, '1971-01-01T00:44:30Z'),
      order(3, '1971-01-02T00:44:29Z'),
      order(4, '1971-01-02T00:44:30Z'), // the next day, inside the minute sent
    ]
    const r = await call('figures_sales_page', monrovia, clientOver(store(orders)))
    expect(r).toMatchObject({ ok: true, value: { days: [{ date: '1971-01-01', minor: 2000, orders: 2 }], nextCursor: null } })
  })

  it('an order outside even the minutes sent is a wrong answer: upstream_unavailable', async () => {
    const data = {
      orders: {
        nodes: [{ processedAt: '1971-01-01T00:43:59Z', cancelledAt: null, test: false, totalPriceSet: usd('10.00') }],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    }
    expect(await call('figures_sales_page', monrovia, dataClient(data))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
  })
})
