import { describe, expect, it } from 'vitest'
import type { CallerScope, HubResult, ToolInfo } from '../../index/contract'
import { ok } from '../../index/errors'
import { scriptTools, listScriptTools } from '../../codemode/tools-binding'
import { buildRegistry, callReadTool, callReadyTool, listReadTools, listReadyTools, type ReadyGatewayDeps, type ShopifyReadClient } from '../../registry/registry'
import { createShopifyUpstream, parseOperation, queryCost } from '../../../test/upstreams/shopify/server'
import type { Dataset, OrderNode } from '../../../test/upstreams/shopify/dataset'
import * as D from './documents'
import { buildQuery } from './search'
import { checkShopifyFields } from './scope/fields'
import { shopifyConnector } from './route'
import { clausesFor as refundClauses, variablesFor as refundVariables } from './tools/figures-refunds-page'
import { variablesFor as salesVariables } from './tools/figures-sales-page'
import { variablesFor as waitingVariables } from './tools/figures-waiting-page'
import { call, handDataset, MAXIMAL, signInClient } from './test-kit'

// Today build 2, PR 2: the three server-only figure reads against the recorded fake Shopify upstream, and the rule that
// keeps them from a run and from code mode. Failure modes first:
// - a figure read returns an order, a name or a customer field (sums only);
// - a run lists, calls or reaches one through code mode (audience 'server' is held at the list, the call and the script);
// - a page's calculated cost passes Shopify's single-query limit of 1,000, or a read uses a search or sort key the field
//   check doesn't allow (the check runs inside every read, so such a read would be refused);
// - a day total counts a cancelled or test order, a refund outside its days, or an order with more refunds than were read;
// - paging drops or repeats an order; a throttled answer isn't `rate_limited` with a retry time.

const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')
const usd = (amount: string) => ({ shopMoney: { amount, currencyCode: 'USD' } })

type Spec = {
  n: number
  at: string
  total?: string
  cancelled?: boolean
  archived?: boolean
  test?: boolean
  fin?: string
  ful?: string
  updated?: string
  refunds?: { at: string | null; amount: string }[]
}

function order(s: Spec): OrderNode {
  return {
    id: `gid://shopify/Order/${6_000_000_000 + s.n}`,
    name: `#SECRET-${s.n}`,
    processedAt: s.at,
    updatedAt: s.updated ?? s.at,
    cancelledAt: s.cancelled ? s.at : null,
    closedAt: s.archived ? s.at : null,
    displayFinancialStatus: s.fin ?? 'PAID',
    displayFulfillmentStatus: s.ful ?? 'FULFILLED',
    returnStatus: 'NO_RETURN',
    currentTotalPriceSet: usd(s.total ?? '10.00'),
    totalRefundedSet: usd('0.00'),
    totalPriceSet: usd(s.total ?? '10.00'),
    test: s.test ?? false,
    currentSubtotalLineItemsQuantity: 1,
    lineItems: { nodes: [{ sku: 'SKU-SECRET', title: 'Secret title', currentQuantity: 1, unfulfilledQuantity: 0, originalUnitPriceSet: usd('10.00') }] },
    refunds: (s.refunds ?? []).map(r => ({ createdAt: r.at === null ? null : iso(Date.parse(r.at)), note: 'secret note', totalRefundedSet: usd(r.amount), refundLineItems: { nodes: [] } })),
    returns: { nodes: [] },
  }
}

const store = (orders: OrderNode[]): Dataset => ({ ...(handDataset as Dataset), orders })
const clientFor = (specs: Spec[], options = {}) => signInClient(createShopifyUpstream(store(specs.map(order)), options)).client

type Day = { date: string; minor: number; orders?: number; refunds?: number }
async function value<T>(name: string, input: unknown, client: ShopifyReadClient): Promise<T> {
  const r = await call(name, input, client)
  if (!r.ok) throw new Error(`${name}: ${r.error.code}`)
  return r.value as T
}

describe('figures_sales_page against the recorded upstream', () => {
  const range = { tz: 'Europe/Berlin', from: '2026-03-27', to: '2026-03-31' }

  it('puts each order on its Berlin day across the spring change, and skips cancelled, test and out of range orders', async () => {
    const client = clientFor([
      { n: 1, at: '2026-03-26T22:59:59Z', total: '1.00' }, // 23:59:59 on 03-26: before the range
      { n: 2, at: '2026-03-26T23:00:00Z', total: '2.00' }, // 00:00 on 03-27
      { n: 3, at: '2026-03-28T22:59:59Z', total: '4.00' }, // 23:59:59 on 03-28
      { n: 4, at: '2026-03-28T23:00:00Z', total: '8.00' }, // 00:00 on 03-29 (a 23-hour day)
      { n: 5, at: '2026-03-29T21:59:59Z', total: '16.00' }, // 23:59:59 on 03-29 (summer time)
      { n: 6, at: '2026-03-29T22:00:00Z', total: '32.00' }, // 00:00 on 03-30
      { n: 7, at: '2026-03-30T21:59:59Z', total: '64.00', cancelled: true },
      { n: 8, at: '2026-03-30T12:00:00Z', total: '128.00', test: true },
      { n: 9, at: '2026-03-30T22:00:00Z', total: '256.00' }, // 00:00 on 03-31: after the range
    ])
    const v = await value<{ days: Day[]; currency: string; mixedCurrency: boolean; nextCursor: string | null }>('figures_sales_page', range, client)
    expect(v).toEqual({
      days: [
        { date: '2026-03-27', minor: 200, orders: 1 },
        { date: '2026-03-28', minor: 400, orders: 1 },
        { date: '2026-03-29', minor: 2400, orders: 2 },
        { date: '2026-03-30', minor: 3200, orders: 1 },
      ],
      currency: 'USD',
      mixedCurrency: false,
      nextCursor: null,
    })
  })

  it('uses the price before returns: a later refund does not move the day it sold on', async () => {
    const client = clientFor([{ n: 1, at: '2026-11-10T12:00:00Z', total: '50.00', fin: 'PARTIALLY_REFUNDED', refunds: [{ at: '2026-11-12T12:00:00Z', amount: '20.00' }] }])
    const v = await value<{ days: Day[] }>('figures_sales_page', { tz: 'UTC', from: '2026-11-10', to: '2026-11-13' }, client)
    expect(v.days).toEqual([{ date: '2026-11-10', minor: 5000, orders: 1 }])
  })

  it('an empty window gives no days and no currency, never a zero day', async () => {
    const v = await value<{ days: Day[]; currency: string | null }>('figures_sales_page', range, clientFor([]))
    expect(v).toEqual({ days: [], currency: null, mixedCurrency: false, nextCursor: null })
  })

  it('pages in the order asked: every order once over several pages, any page size', async () => {
    const specs: Spec[] = Array.from({ length: 600 }, (_, i) => ({ n: i + 1, at: iso(Date.UTC(2026, 10, 3) + i * 17 * 60_000), total: `${(i % 7) + 1}.00` }))
    const client = clientFor(specs)
    for (const first of [250, 100, 7]) {
      const totals = new Map<string, { minor: number; orders: number }>()
      let after: string | undefined
      let pages = 0
      do {
        const v = await value<{ days: Day[]; nextCursor: string | null }>('figures_sales_page', { tz: 'UTC', from: '2026-11-03', to: '2026-11-11', first, ...(after ? { after } : {}) }, client)
        for (const d of v.days) {
          const t = totals.get(d.date) ?? { minor: 0, orders: 0 }
          totals.set(d.date, { minor: t.minor + d.minor, orders: t.orders + d.orders! })
        }
        after = v.nextCursor ?? undefined
        pages++
      } while (after !== undefined && pages < 200)
      expect(pages, `first ${first}`).toBe(Math.ceil(600 / first))
      const oracle = new Map<string, { minor: number; orders: number }>()
      for (const s of specs) {
        const d = s.at.slice(0, 10)
        const t = oracle.get(d) ?? { minor: 0, orders: 0 }
        oracle.set(d, { minor: t.minor + Number(s.total!.replace('.', '')), orders: t.orders + 1 })
      }
      expect(totals, `first ${first}`).toEqual(oracle)
    }
  })

  it('JPY and KWD sum in their own minor units', async () => {
    for (const [currency, amount, minor] of [['JPY', '1500.0', 1500], ['KWD', '12.345', 12345]] as const) {
      const ds = store([order({ n: 1, at: '2026-11-10T12:00:00Z' })])
      ds.orders[0]!.totalPriceSet = { shopMoney: { amount, currencyCode: currency } }
      const client = signInClient(createShopifyUpstream(ds)).client
      const v = await value<{ days: Day[]; currency: string }>('figures_sales_page', { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' }, client)
      expect(v).toMatchObject({ days: [{ date: '2026-11-10', minor, orders: 1 }], currency })
    }
  })
})

describe('figures_refunds_page against the recorded upstream', () => {
  const range = { tz: 'America/New_York', from: '2026-11-01', to: '2026-11-04' }

  it('buckets refunds by their own creation day (the autumn change gives a 25-hour day), skipping other days and test orders', async () => {
    const client = clientFor([
      {
        n: 1, at: '2026-10-20T12:00:00Z', fin: 'PARTIALLY_REFUNDED', updated: '2026-11-03T12:00:00Z',
        refunds: [
          { at: '2026-10-31T23:59:59-04:00', amount: '1.00' }, // before the range
          { at: '2026-11-01T00:00:00-04:00', amount: '2.00' },
          { at: '2026-11-01T23:59:59-05:00', amount: '4.00' }, // still 11-01: a 25-hour day
          { at: '2026-11-02T00:00:00-05:00', amount: '8.00' },
          { at: '2026-11-04T00:00:00-05:00', amount: '16.00' }, // after the range
        ],
      },
      { n: 2, at: '2026-10-21T12:00:00Z', fin: 'REFUNDED', updated: '2026-11-02T12:00:00Z', refunds: [{ at: '2026-11-02T12:00:00-05:00', amount: '32.00' }] },
      { n: 3, at: '2026-10-22T12:00:00Z', fin: 'REFUNDED', updated: '2026-11-02T12:00:00Z', test: true, refunds: [{ at: '2026-11-02T12:00:00-05:00', amount: '64.00' }] },
      { n: 4, at: '2026-10-23T12:00:00Z', fin: 'PAID', updated: '2026-11-02T12:00:00Z', refunds: [{ at: '2026-11-02T12:00:00-05:00', amount: '128.00' }] }, // not a refunded order
    ])
    const v = await value<{ days: Day[]; currency: string; ordersOverRefundCap: number; overCapFrom: unknown; undatedRefunds: number }>('figures_refunds_page', range, client)
    expect(v).toMatchObject({
      days: [
        { date: '2026-11-01', minor: 600, refunds: 2 },
        { date: '2026-11-02', minor: 4000, refunds: 2 },
      ],
      currency: 'USD',
      ordersOverRefundCap: 0,
      overCapFrom: null,
      undatedRefunds: 0,
    })
  })

  it('an order with more refunds than are read is counted, with the earliest day its missing refunds could be on', async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ at: `2026-11-02T0${i % 10}:00:00Z`, amount: '1.00' }))
    const client = clientFor([
      { n: 1, at: '2026-10-10T08:00:00Z', fin: 'PARTIALLY_REFUNDED', updated: '2026-11-02T12:00:00Z', refunds: many },
      { n: 2, at: '2026-10-05T08:00:00Z', fin: 'PARTIALLY_REFUNDED', updated: '2026-11-02T11:00:00Z', refunds: many },
    ])
    const v = await value<{ days: Day[]; ordersOverRefundCap: number; overCapFrom: { iso: string } }>('figures_refunds_page', { tz: 'UTC', from: '2026-11-01', to: '2026-11-04' }, client)
    expect(v.ordersOverRefundCap).toBe(2)
    expect(v.overCapFrom.iso).toBe('2026-10-05T08:00:00.000Z')
    expect(v.days).toEqual([{ date: '2026-11-02', minor: 2000, refunds: 20 }]) // 10 of each order's 11 read
  })

  it('a refund with no creation time is counted apart, never put on a day', async () => {
    const client = clientFor([{ n: 1, at: '2026-10-10T08:00:00Z', fin: 'REFUNDED', updated: '2026-11-02T12:00:00Z', refunds: [{ at: null, amount: '9.00' }, { at: '2026-11-02T12:00:00Z', amount: '1.00' }] }])
    const v = await value<{ days: Day[]; undatedRefunds: number }>('figures_refunds_page', { tz: 'UTC', from: '2026-11-01', to: '2026-11-04' }, client)
    expect(v.undatedRefunds).toBe(1)
    expect(v.days).toEqual([{ date: '2026-11-02', minor: 100, refunds: 1 }])
  })

  it('skips refunds on a cancelled order, as sales skip the order, and on a test order', async () => {
    const client = clientFor([
      { n: 1, at: '2026-10-10T08:00:00Z', fin: 'PARTIALLY_REFUNDED', updated: '2026-11-02T12:00:00Z', refunds: [{ at: '2026-11-02T12:00:00Z', amount: '1.00' }] },
      { n: 2, at: '2026-10-11T08:00:00Z', fin: 'REFUNDED', cancelled: true, updated: '2026-11-02T12:00:00Z', refunds: [{ at: '2026-11-02T12:00:00Z', amount: '50.00' }] },
    ])
    const v = await value<{ days: Day[] }>('figures_refunds_page', { tz: 'UTC', from: '2026-11-01', to: '2026-11-04' }, client)
    expect(v.days).toEqual([{ date: '2026-11-02', minor: 100, refunds: 1 }])
  })

  it('an order that changes between pages is neither skipped nor counted twice (the scan is in id order, not update order)', async () => {
    const specs: Spec[] = Array.from({ length: 60 }, (_, i) => ({
      n: i + 1,
      at: '2026-10-10T08:00:00Z',
      fin: 'REFUNDED',
      updated: iso(Date.UTC(2026, 10, 2) + i * 60_000),
      refunds: [{ at: iso(Date.UTC(2026, 10, 2) + i * 60_000), amount: `${i + 1}.00` }], // every order's amount differs
    }))
    const ds = store(specs.map(order))
    const client = signInClient(createShopifyUpstream(ds)).client
    const input = { tz: 'UTC', from: '2026-11-01', to: '2026-11-04' }
    const first = await value<{ days: Day[]; nextCursor: string }>('figures_refunds_page', input, client)
    // The least recently updated order, which an update-ordered scan hasn't reached yet, is updated now: it would jump
    // ahead of the cursor and drop out of the scan (and push one already read onto page 2).
    ds.orders[2]!.updatedAt = '2026-11-03T23:00:00Z'
    const second = await value<{ days: Day[]; nextCursor: string }>('figures_refunds_page', { ...input, after: first.nextCursor }, client)
    const third = await value<{ days: Day[]; nextCursor: string | null }>('figures_refunds_page', { ...input, after: second.nextCursor }, client)
    expect(third.nextCursor).toBeNull()
    const sum = (v: { days: Day[] }) => v.days.reduce((t, d) => ({ minor: t.minor + d.minor, refunds: t.refunds + d.refunds! }), { minor: 0, refunds: 0 })
    const total = [first, second, third].map(sum).reduce((t, x) => ({ minor: t.minor + x.minor, refunds: t.refunds + x.refunds }), { minor: 0, refunds: 0 })
    expect(total).toEqual({ minor: (60 * 61 / 2) * 100, refunds: 60 })
  })

  it('pages 25 refunded orders at a time', async () => {
    const specs: Spec[] = Array.from({ length: 60 }, (_, i) => ({ n: i + 1, at: '2026-10-10T08:00:00Z', fin: 'REFUNDED', updated: iso(Date.UTC(2026, 10, 2) + i * 60_000), refunds: [{ at: iso(Date.UTC(2026, 10, 2) + i * 60_000), amount: '2.00' }] }))
    const client = clientFor(specs)
    let after: string | undefined
    let refunds = 0
    let pages = 0
    do {
      const v = await value<{ days: Day[]; nextCursor: string | null }>('figures_refunds_page', { tz: 'UTC', from: '2026-11-01', to: '2026-11-04', ...(after ? { after } : {}) }, client)
      refunds += v.days.reduce((t, d) => t + d.refunds!, 0)
      after = v.nextCursor ?? undefined
      pages++
    } while (after !== undefined && pages < 20)
    expect({ refunds, pages }).toEqual({ refunds: 60, pages: 3 })
  })
})

describe('figures_waiting_page against the recorded upstream', () => {
  it('counts paid and partially refunded orders that are unfulfilled, partial or on hold, not cancelled, not test', async () => {
    const client = clientFor([
      { n: 1, at: '2026-11-05T09:00:00Z', ful: 'UNFULFILLED' },
      { n: 2, at: '2026-11-04T09:00:00Z', ful: 'PARTIALLY_FULFILLED', fin: 'PARTIALLY_REFUNDED' },
      { n: 3, at: '2026-11-06T09:00:00Z', ful: 'ON_HOLD' },
      { n: 4, at: '2026-11-01T09:00:00Z', ful: 'UNFULFILLED', cancelled: true }, // cancelled: not counted, so not the oldest
      { n: 5, at: '2026-11-02T09:00:00Z', ful: 'UNFULFILLED', test: true },
      { n: 6, at: '2026-11-03T09:00:00Z', ful: 'FULFILLED' },
      { n: 7, at: '2026-11-03T10:00:00Z', ful: 'UNFULFILLED', fin: 'PENDING' },
      { n: 8, at: '2026-11-03T11:00:00Z', ful: 'UNFULFILLED', fin: 'REFUNDED' },
      { n: 9, at: '2026-11-03T12:00:00Z', ful: 'SCHEDULED' },
      { n: 10, at: '2026-11-02T12:00:00Z', ful: 'UNFULFILLED', archived: true }, // archived: not waiting, so not the oldest
    ])
    const v = await value<{ count: number; oldest: { iso: string } | null; nextCursor: string | null }>('figures_waiting_page', {}, client)
    expect(v).toEqual({ count: 3, oldest: { iso: '2026-11-04T09:00:00.000Z', ms: Date.UTC(2026, 10, 4, 9) }, nextCursor: null })
  })

  it('an archived unfulfilled order is not waiting', async () => {
    const client = clientFor([{ n: 1, at: '2026-11-05T09:00:00Z', ful: 'UNFULFILLED', archived: true }])
    expect(await value('figures_waiting_page', {}, client)).toEqual({ count: 0, oldest: null, nextCursor: null })
  })

  it('nothing waiting is a count of 0 with no oldest', async () => {
    expect(await value('figures_waiting_page', {}, clientFor([{ n: 1, at: '2026-11-05T09:00:00Z', ful: 'FULFILLED' }]))).toEqual({ count: 0, oldest: null, nextCursor: null })
  })

  it('pages oldest first: the first page holds the oldest', async () => {
    const specs: Spec[] = Array.from({ length: 300 }, (_, i) => ({ n: i + 1, at: iso(Date.UTC(2026, 10, 1) + i * HOUR), ful: 'UNFULFILLED' }))
    const client = clientFor(specs.reverse())
    const a = await value<{ count: number; oldest: { ms: number }; nextCursor: string }>('figures_waiting_page', {}, client)
    const b = await value<{ count: number; oldest: { ms: number }; nextCursor: string | null }>('figures_waiting_page', { after: a.nextCursor }, client)
    expect({ a: a.count, b: b.count, first: a.oldest.ms, next: b.oldest.ms, end: b.nextCursor }).toEqual({ a: 250, b: 50, first: Date.UTC(2026, 10, 1), next: Date.UTC(2026, 10, 1) + 250 * HOUR, end: null })
  })
})

describe('sums only', () => {
  it('no result carries an order name, id, sku, title or note', async () => {
    const client = clientFor([
      { n: 1, at: '2026-11-10T12:00:00Z', ful: 'UNFULFILLED', fin: 'PARTIALLY_REFUNDED', updated: '2026-11-10T13:00:00Z', refunds: [{ at: '2026-11-10T13:00:00Z', amount: '1.00' }] },
    ])
    const range = { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' }
    for (const [name, input] of [['figures_sales_page', range], ['figures_refunds_page', range], ['figures_waiting_page', {}]] as const) {
      const text = JSON.stringify(await value(name, input, client))
      expect(text, name).not.toMatch(/SECRET|gid:|secret/)
    }
  })
})

describe('what the documents send', () => {
  const range = { tz: 'Europe/Berlin', from: '2026-10-01', to: '2026-11-01' }
  const reads: [string, string, Record<string, unknown>][] = [
    ['FiguresSalesPage', D.FIGURES_SALES_PAGE, salesVariables({ ...range, first: D.LIMITS.figures.salesFirst, after: 'abc' } as never)],
    ['FiguresRefundsPage', D.FIGURES_REFUNDS_PAGE, refundVariables({ ...range, first: D.LIMITS.figures.refundsFirst, after: 'abc' } as never)],
    ['FiguresWaitingPage', D.FIGURES_WAITING_PAGE, waitingVariables({ first: D.LIMITS.figures.waitingFirst, after: 'abc' } as never)],
  ]

  for (const [op, document, variables] of reads) {
    it(`${op}: passes the field check with the variables it sends (allowed search and sort keys only)`, () => {
      expect(checkShopifyFields(document, variables).ok).toBe(true)
    })

    it(`${op}: its calculated cost at a full page stays under Shopify's 1,000-point single-query limit`, () => {
      expect(queryCost(parseOperation(document), variables)).toBeLessThan(1000)
    })
  }

  it('searches orders by processed_at, updated_at, financial_status, fulfillment_status and status and nothing else', () => {
    const keys = new Set<string>()
    for (const [, , variables] of reads) for (const m of String(variables.query).matchAll(/([a-z_]+):/g)) keys.add(m[1]!)
    expect([...keys].sort()).toEqual(['financial_status', 'fulfillment_status', 'processed_at', 'status', 'updated_at'])
  })

  it('the refunds search reads only refunded or partially refunded orders updated since the range began', () => {
    // 2026-10-01 00:00 in Berlin is 2026-09-30 22:00 UTC.
    expect(refundVariables(range as never).query).toBe(`(financial_status:"refunded" OR financial_status:"partially_refunded") updated_at:>='2026-09-30T22:00:00Z'`)
    expect(buildQuery(refundClauses(range as never))).toBe(refundVariables(range as never).query)
  })

  it('the waiting search reads open, paid or partially refunded orders still to ship', () => {
    expect(waitingVariables({} as never).query).toBe(
      `status:"open" (financial_status:"paid" OR financial_status:"partially_refunded") (fulfillment_status:"unfulfilled" OR fulfillment_status:"partial" OR fulfillment_status:"on_hold")`,
    )
  })

  it('every maximal input from the test kit passes the field check', () => {
    for (const name of ['figures_sales_page', 'figures_refunds_page', 'figures_waiting_page']) {
      const v = D.TOOL_OPERATIONS[name === 'figures_sales_page' ? 'FiguresSalesPage' : name === 'figures_refunds_page' ? 'FiguresRefundsPage' : 'FiguresWaitingPage']
      expect(checkShopifyFields(v, name === 'figures_waiting_page' ? waitingVariables(MAXIMAL[name]!.input as never) : (name === 'figures_sales_page' ? salesVariables : refundVariables)(MAXIMAL[name]!.input as never)).ok, name).toBe(true)
    }
  })
})

describe('failure modes', () => {
  it('a throttled answer is rate_limited with a retry time', async () => {
    const client = clientFor([], { faults: ['throttled'] })
    for (const [name, input] of [['figures_sales_page', { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' }], ['figures_refunds_page', { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' }], ['figures_waiting_page', {}]] as const) {
      const r = await call(name, input, client)
      expect(r, name).toMatchObject({ ok: false, error: { code: 'rate_limited' } })
      if (!r.ok) expect(r.error.retryAfterMs, name).toBeGreaterThan(0)
    }
  })

  it('a dataset recorded before the figure fields fails every figure read loudly, never with zeros', async () => {
    const old = structuredClone(handDataset) as Dataset
    for (const o of old.orders) {
      delete o.totalPriceSet
      delete o.test
    }
    const client = signInClient(createShopifyUpstream(old)).client
    const range = { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' }
    for (const [name, input] of [['figures_sales_page', range], ['figures_refunds_page', range], ['figures_waiting_page', {}]] as const) {
      const r = await call(name, input, client)
      expect(r, name).toMatchObject({ ok: false, error: { code: 'upstream_rejected' } })
      if (!r.ok) expect(r.error.message, name).toContain('RE_RECORD_NEEDED')
    }
    // The other tools still read it.
    expect(await call('orders_search', {}, client)).toMatchObject({ ok: true })
  })

  it('refuses a bad zone, a reversed range and one past 31 days at the input', () => {
    const t = D.TOOL_OPERATIONS && buildRegistry([shopifyConnector]).tools.get('figures_sales_page')!
    for (const bad of [
      { tz: 'Mars/Olympus', from: '2026-11-01', to: '2026-11-02' },
      { tz: 'UTC', from: '2026-11-01', to: 'tomorrow' },
      { tz: 'UTC', from: '2026-11-01', to: '2026-11-02', extra: 1 },
    ]) expect(t.input.safeParse(bad).success).toBe(false)
    expect(t.input.safeParse({ tz: 'UTC', from: '2026-11-01', to: '2026-11-02' }).success).toBe(true)
  })

  it('a reversed range or one past 31 days is invalid_args before any call leaves', async () => {
    let calls = 0
    const counting: ShopifyReadClient = { graphql: async () => (calls++, ok({ data: { orders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) }
    const spec = buildRegistry([shopifyConnector]).tools.get('figures_sales_page')!
    const ctx = { shopify: counting, scope: { kind: 'server', job: 't', requestId: 'r' } as CallerScope, nowMs: 0 }
    expect(await spec.run(ctx, { tz: 'UTC', from: '2026-11-03', to: '2026-11-01' })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(await spec.run(ctx, { tz: 'UTC', from: '2026-10-01', to: '2026-12-01' })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(calls).toBe(0)
  })
})

// ---------- audience: server only ----------

const run: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-1' }
const server: CallerScope = { kind: 'server', job: 'today-figures', requestId: 'req-2' }
const SERVER_ONLY = ['figures_sales_page', 'figures_refunds_page', 'figures_waiting_page', 'stock_sales_page', 'stock_levels_page']
const INPUTS: Record<string, unknown> = {
  figures_sales_page: { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' },
  figures_refunds_page: { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' },
  figures_waiting_page: {},
  stock_sales_page: { tz: 'UTC', from: '2026-11-10', to: '2026-11-11' },
  stock_levels_page: { ids: ['gid://shopify/ProductVariant/1'] },
}

function gateway(): ReadyGatewayDeps {
  let upstreamCalls = 0
  const client: ShopifyReadClient = {
    graphql: async (...args) => {
      upstreamCalls++
      return inner.graphql(...args)
    },
  }
  const inner = signInClient(createShopifyUpstream(store([order({ n: 1, at: '2026-11-10T12:00:00Z', ful: 'UNFULFILLED' })]))).client
  const deps: ReadyGatewayDeps & { upstreamCalls: () => number } = {
    registry: buildRegistry([shopifyConnector]),
    isConfigured: () => true,
    shopifyFor: () => client,
    nowMs: () => 0,
    isReady: async () => ({ ready: true }),
    upstreamCalls: () => upstreamCalls,
  }
  return deps
}
const names = (r: ToolInfo[]) => r.map(t => t.name)

describe('audience: server only', () => {
  it('the ready listing offers them to a server scope only: not to a run, not to code mode (no scope)', async () => {
    const deps = gateway()
    expect(names(await listReadyTools(deps))).not.toEqual(expect.arrayContaining(SERVER_ONLY))
    expect(names(await listReadyTools(deps, { scope: run })).filter(n => SERVER_ONLY.includes(n))).toEqual([])
    expect(names(await listReadyTools(deps, { scope: run, name: 'figures_sales_page' }))).toEqual([])
    expect(names(await listReadyTools(deps, { scope: server })).filter(n => SERVER_ONLY.includes(n))).toEqual(SERVER_ONLY)
    expect(names(await listReadyTools(deps, { scope: server, name: 'figures_sales_page' }))).toEqual(['figures_sales_page'])
  })

  it('the plain listing agrees', () => {
    const deps = gateway()
    expect(names(listReadTools(deps)).filter(n => SERVER_ONLY.includes(n))).toEqual([])
    expect(names(listReadTools(deps, run)).filter(n => SERVER_ONLY.includes(n))).toEqual([])
    expect(names(listReadTools(deps, server)).filter(n => SERVER_ONLY.includes(n))).toEqual(SERVER_ONLY)
  })

  for (const name of SERVER_ONLY) {
    it(`${name}: a run is told unknown_tool, as for a name that doesn't exist, and nothing leaves; a server scope reads it`, async () => {
      const deps = gateway() as ReadyGatewayDeps & { upstreamCalls: () => number }
      const missing = await callReadyTool(deps, run, 'figures_nothing_page', INPUTS[name])
      const refused = await callReadyTool(deps, run, name, INPUTS[name])
      expect(refused).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
      expect(missing).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
      expect(await callReadTool(deps, run, name, INPUTS[name])).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
      expect(deps.upstreamCalls()).toBe(0)
      const served = (await callReadyTool(deps, server, name, INPUTS[name])) as HubResult<{ data: unknown }>
      expect(served.ok, name).toBe(true)
      expect(deps.upstreamCalls()).toBe(1)
    })
  }

  it('code mode neither lists nor calls them, even for a server scope; the other Shopify tools still run', async () => {
    const deps = gateway() as ReadyGatewayDeps & { upstreamCalls: () => number }
    const listed = (await listScriptTools(deps)).map(t => t.name)
    expect(listed).toContain('orders_search')
    for (const n of SERVER_ONLY) expect(listed).not.toContain(n)
    for (const scope of [run, server]) {
      const api = scriptTools(deps, scope)
      const before = deps.upstreamCalls()
      for (const name of SERVER_ONLY) {
        const r = await api.call('shopify', name, INPUTS[name] as Record<string, unknown>, { bytes: 1_000_000, ms: 10_000 })
        expect(r, `${scope.kind} ${name}`).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
      }
      expect(deps.upstreamCalls(), `${scope.kind}: nothing left`).toBe(before)
      expect((await api.call('shopify', 'orders_search', {}, { bytes: 1_000_000, ms: 10_000 })).ok, `${scope.kind}: a control read runs`).toBe(true)
      expect(deps.upstreamCalls()).toBe(before + 1)
    }
  })

  it('the registry takes audience server or none, and nothing else', () => {
    const bad = { ...shopifyConnector, tools: [{ ...buildRegistry([shopifyConnector]).tools.get('figures_sales_page')!, audience: 'run' }] }
    expect(() => buildRegistry([bad as never])).toThrow(/audience/)
  })
})
