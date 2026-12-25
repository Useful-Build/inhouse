import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import type { Dataset, OrderNode, ProductNode } from '../../../test/upstreams/shopify/dataset'
import { createShopifyUpstream, parseOperation, queryCost } from '../../../test/upstreams/shopify/server'
import { LIMITS, STOCK_LEVELS_PAGE, STOCK_SALES_PAGE } from './documents'
import { checkShopifyFields } from './scope/fields'
import { call, dataClient, handDataset, signInClient } from './test-kit'
import { variablesFor as levelsVariables } from './tools/stock-levels-page'
import { variablesFor as salesVariables } from './tools/stock-sales-page'

// The two stock reads. Failure modes first:
// - an order with more lines than the page holds is counted short instead of being named to read whole;
// - a unit is lost, counted twice or put on the wrong local day across pages, long orders and a clock change;
// - a cancelled or test order, a custom line or a returned unit changes the count;
// - a variant at more locations than were read gives a short incoming sum; the shop's own name passes as a supplier;
//   a deleted or archived variant passes as one to reorder; a cost in the wrong unit, or none, reads as a number;
// - a full page costs more than Shopify's 1,000 points.

const L = LIMITS.stock
const usd = (amount: string) => ({ shopMoney: { amount, currencyCode: 'USD' } })
const vid = (n: number) => `gid://shopify/ProductVariant/${n}`
interface Line { v: number | null; q: number }
interface Spec { n: number; at: number; lines: Line[]; cancelled?: boolean; test?: boolean }
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')

const order = (s: Spec): OrderNode => ({
  id: `gid://shopify/Order/${s.n}`, name: `#${s.n}`, processedAt: iso(s.at), updatedAt: iso(s.at), cancelledAt: s.cancelled ? iso(s.at) : null, displayFinancialStatus: 'PAID',
  displayFulfillmentStatus: 'FULFILLED', returnStatus: 'NO_RETURN', currentTotalPriceSet: usd('1.00'), totalRefundedSet: usd('0.00'), test: s.test ?? false, currentSubtotalLineItemsQuantity: 1,
  // Everything was returned since: only `quantity` still says what was ordered.
  lineItems: { nodes: s.lines.map(l => ({ sku: null, title: 'x', quantity: l.q, currentQuantity: 0, variant: l.v === null ? null : { id: vid(l.v) }, unfulfilledQuantity: 0, originalUnitPriceSet: usd('1.00') })) },
  refunds: [], returns: { nodes: [] },
})
const product = (n: number, p: Partial<ProductNode> & { available?: number; incoming?: number[]; cost?: string | null; sku?: string | null; tracked?: boolean } = {}): ProductNode => ({
  id: `gid://shopify/Product/${n}`, title: p.title ?? `Product ${n}`, status: p.status ?? 'ACTIVE', totalInventory: 0, tracksInventory: true, ...(p.vendor === undefined ? {} : { vendor: p.vendor }),
  variants: { nodes: [{
    id: vid(n), sku: p.sku === undefined ? `SKU-${n}` : p.sku, title: 'Default Title', price: '1.00', inventoryQuantity: p.available ?? 5,
    inventoryItem: {
      tracked: p.tracked ?? true, unitCost: p.cost == null ? null : { amount: p.cost, currencyCode: 'USD' },
      inventoryLevels: { nodes: (p.incoming ?? [0]).map((q, i) => ({ location: { name: `W${i}` }, quantities: [{ name: 'available', quantity: 1 }, { name: 'incoming', quantity: q }] })) },
    },
  }] },
})
const clientOf = (orders: Spec[], products: ProductNode[] = []) => signInClient(createShopifyUpstream({ ...(handDataset as Dataset), orders: orders.map(order), products })).client
type Client = ReturnType<typeof clientOf>

interface Page { days: { date: string; units: { variant: string; n: number }[] }[]; longOrders: string[]; nextCursor: string | null }
const read = async <T>(name: string, input: unknown, client: Client): Promise<T> => {
  const r = await call(name, input, client)
  if (!r.ok) throw new Error(`${name}: ${r.error.code}`)
  return r.value as T
}
/** Every page of a range, each long order read whole in between, summed by day and variant. */
async function readAll(range: { tz: string; from: string; to: string }, first: number, client: Client): Promise<Record<string, number>> {
  const sums: Record<string, number> = {}
  const add = (p: Page) => { for (const d of p.days) for (const u of d.units) sums[`${d.date} ${u.variant}`] = (sums[`${d.date} ${u.variant}`] ?? 0) + u.n }
  let after: string | null = null
  do {
    const p: Page = await read<Page>('stock_sales_page', { ...range, first, ...(after === null ? {} : { after }) }, client)
    add(p)
    for (const o of p.longOrders) {
      let lines: string | null = null
      do {
        const part: Page = await read<Page>('stock_sales_page', { ...range, order: o, ...(lines === null ? {} : { after: lines }) }, client)
        add(part)
        lines = part.nextCursor
      } while (lines !== null)
    }
    after = p.nextCursor
  } while (after !== null)
  return sums
}

describe('stock_sales_page', () => {
  const FROM = Date.parse('2026-10-23T22:00:00Z')
  const range = { tz: 'Europe/Berlin', from: '2026-10-24', to: '2026-10-27' } // the 25th is 25 hours long
  const END = Date.parse('2026-10-26T23:00:00Z')
  const line = fc.record({ v: fc.option(fc.integer({ min: 1, max: 6 }), { nil: null }), q: fc.integer({ min: 0, max: 9 }) })
  const spec = fc.record({
    at: fc.integer({ min: FROM / 1000 - 7200, max: END / 1000 + 7200 }).map(s => s * 1000),
    lines: fc.oneof({ weight: 5, arbitrary: fc.array(line, { maxLength: 4 }) }, { weight: 1, arbitrary: fc.array(line, { minLength: L.lines, maxLength: L.lines + 6 }) }, { weight: 1, arbitrary: fc.array(line, { minLength: L.orderLines + 1, maxLength: L.orderLines + 9 }) }),
    cancelled: fc.boolean(), test: fc.boolean(),
  })

  test.prop([fc.array(spec, { maxLength: 7 }), fc.integer({ min: 1, max: 4 })], { numRuns: 60 })('the pages and the long orders add up to every unit ordered, each on its own Berlin day', async (specs, first) => {
    const orders = specs.map((s, i) => ({ ...s, n: i + 1 }))
    const want: Record<string, number> = {}
    for (const o of orders) {
      if (o.cancelled || o.test || o.at < FROM || o.at >= END) continue
      const day = new Date(o.at).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })
      for (const l of o.lines) if (l.v !== null && l.q > 0) want[`${day} ${l.v}`] = (want[`${day} ${l.v}`] ?? 0) + l.q
    }
    expect(await readAll(range, first, clientOf(orders))).toEqual(want)
  })

  it('an order that is not there, or answers as another, is a failed read, never no units', async () => {
    expect(await call('stock_sales_page', { ...range, order: '77' }, clientOf([]))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
    const page = { hasNextPage: false, endCursor: null }
    const answering = (n: number) => dataClient({ orders: { nodes: [{ id: `gid://shopify/Order/${n}`, processedAt: iso(FROM), cancelledAt: null, test: false, lineItems: { nodes: [], pageInfo: page } }], pageInfo: page } })
    expect(await call('stock_sales_page', { ...range, order: '77' }, answering(77))).toMatchObject({ ok: true })
    expect(await call('stock_sales_page', { ...range, order: '77' }, answering(78))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
  })
})

describe('stock_levels_page', () => {
  interface Item { id: string; vendor: string | null; incoming: number | null; unitCost: { minor: number; currency: string } | null; available: number; tracked: boolean; sku: string | null }
  interface Levels { currency: string; items: Item[]; gone: string[] }

  it('reads stock, supplier and cost, and says which variants are gone', async () => {
    const client = clientOf([], [
      product(1, { available: 12, incoming: [3, 4], cost: '4.50', vendor: 'Kestrel Supply' }), product(2, { vendor: ' example shop ', cost: '0.00' }), product(3, { cost: '0.125' }),
      product(4, { status: 'ARCHIVED' }), product(5, { available: -2, tracked: false, sku: null }),
    ])
    const v = await read<Levels>('stock_levels_page', { ids: [5, 9, 1, 2, 3, 4].map(vid) }, client)
    expect(v.gone).toEqual([vid(9), vid(4)])
    expect(v.currency).toBe('USD')
    expect(v.items.map(i => [i.id, i.available, i.incoming, i.vendor, i.unitCost, i.tracked, i.sku])).toEqual([
      [vid(5), -2, 0, null, null, false, null], [vid(1), 12, 7, 'Kestrel Supply', { minor: 450, currency: 'USD' }, true, 'SKU-1'],
      [vid(2), 5, 0, null, null, true, 'SKU-2'], [vid(3), 5, 0, null, null, true, 'SKU-3'],
    ])
  })

  /** Product 1 is at one location more than a page of `variants` reads, the rest at exactly as many as it does. */
  const incomingOf = (variants: number, levels: number) => {
    const client = clientOf([], Array.from({ length: variants }, (_, i) => product(i + 1, { incoming: Array.from({ length: levels + (i === 0 ? 1 : 0) }, () => 1) })))
    return async (n: number) => (await read<Levels>('stock_levels_page', { ids: Array.from({ length: n }, (_, i) => vid(i + 1)) }, client)).items.map(i => i.incoming)
  }
  it('a variant at more locations than a page reads has no incoming sum until it is read alone', async () => {
    const incoming = incomingOf(L.variants, L.levels)
    expect(await incoming(L.variants)).toEqual([null, ...Array<number>(L.variants - 1).fill(L.levels)])
    expect(await incoming(1)).toEqual([L.levels + 1])
  })
  it.each([[10, 40, 3], [3, 140, 1]])('a page of at most %i variants reads %i locations of each, and a page of %i reads more', async (variants, levels, fewer) => {
    const incoming = incomingOf(variants, levels)
    expect(await incoming(variants)).toEqual([null, ...Array<number>(variants - 1).fill(levels)])
    expect(await incoming(fewer)).toEqual([levels + 1, ...Array<number>(fewer - 1).fill(levels)])
  })

  const node = (n: number, amount = '4.50') => ({
    id: vid(n), sku: null, title: 'x', inventoryQuantity: 5, product: { title: 'x', vendor: '', status: 'ACTIVE' },
    inventoryItem: { tracked: true, unitCost: { amount, currencyCode: 'USD' }, inventoryLevels: { nodes: [], pageInfo: { hasNextPage: false } } },
  })
  const answer = (ids: number[], nodes: unknown[]) => call('stock_levels_page', { ids: ids.map(vid) }, dataClient({ shop: { name: 'S', currencyCode: 'USD' }, nodes }))
  const failed = { ok: false, error: { code: 'upstream_unavailable' } }

  it('an answer that lost, moved or renamed a variant is a failed read', async () => {
    expect(await answer([1, 2], [node(1), node(2)])).toMatchObject({ ok: true })
    for (const nodes of [[], [node(1)], [node(1), node(2), null], [node(2), node(1)], [node(1), node(3)]]) expect(await answer([1, 2], nodes)).toMatchObject(failed)
  })

  it('a cost that is not a number is a failed read, never a missing cost', async () => {
    for (const amount of ['', 'abc', '4,50', '99999999999999999999']) expect(await answer([1], [node(1, amount)]), amount).toMatchObject(failed)
  })
})

describe('what they send', () => {
  const range = { tz: 'UTC', from: '2026-11-01', to: '2026-11-15' }
  const ids = Array.from({ length: L.variants }, (_, i) => vid(i))
  const sent: [string, string, Record<string, unknown>][] = [
    ['a page of orders', STOCK_SALES_PAGE, salesVariables({ ...range, after: 'abc' })], ['one order', STOCK_SALES_PAGE, salesVariables({ ...range, order: '12', after: 'abc' })],
    ['a page of variants', STOCK_LEVELS_PAGE, levelsVariables({ ids })], ['one variant', STOCK_LEVELS_PAGE, levelsVariables({ ids: ids.slice(0, 1) })],
    ...L.fewer.map((f): [string, string, Record<string, unknown>] => [`a page of ${f.variants} variants`, STOCK_LEVELS_PAGE, levelsVariables({ ids: ids.slice(0, f.variants) })]),
  ]
  it.each(sent)('%s: passes the field check and stays under 1,000 points', (_, document, variables) => {
    expect(checkShopifyFields(document, variables).ok).toBe(true)
    expect(queryCost(parseOperation(document), variables)).toBeLessThan(1000)
  })
})
