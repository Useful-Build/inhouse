// The fixed live case list: used by the recorder's differential run, the nightly and the orchestrator's live
// check. Every filter of every tool at least once, max `first` on each list tool (so the recorded requestedQueryCost is
// the worst case), second pages through `after`, an injection-shaped SKU and an unknown one.
//
// Fixture facts are from the seeding record (2026-11-19): the store is seeded once and never changes, so they
// state counts and values, never a date relative to now. A fact returns null when it holds, else a short reason with
// no store data in it (the live script prints it).

export type LiveCase = {
  name: string
  tool: string
  input: Record<string, unknown>
  /** Pages to follow through nextCursor (default 1). The run stops early when nextCursor is null. */
  pages?: number
  /** Checks the case's page results (one per page sent). */
  fact?: (pages: unknown[]) => string | null
}

type Item = Record<string, any>
const items = (pages: unknown[]): Item[] => pages.flatMap(p => (p as { items: Item[] }).items)
const lastCursor = (pages: unknown[]) => (pages.at(-1) as { nextCursor: string | null }).nextCursor
const expectCount = (what: string, got: number, want: number) => (got === want ? null : `${what}: ${got}, expected ${want}`)

export const INJECTION_SKU = 'X" OR status:"any'
export const UNKNOWN_SKU = 'INHOUSE-NO-SUCH-SKU-0000'

export const CASES: readonly LiveCase[] = [
  // orders_search
  { name: 'orders max first, two pages', tool: 'orders_search', input: { first: 20 }, pages: 2 },
  { name: 'orders paid and unfulfilled', tool: 'orders_search', input: { financialStatus: 'paid', fulfillmentStatus: 'unfulfilled', first: 20 } },
  { name: 'orders by return status', tool: 'orders_search', input: { returnStatus: 'return_requested', first: 20 } },
  {
    name: 'orders on the run-out SKU',
    tool: 'orders_search',
    input: { sku: 'P4-0013', first: 20 },
    pages: 4,
    fact: pages => {
      if (lastCursor(pages) !== null) return 'more pages than expected'
      const units = items(pages)
        .flatMap(o => o.lines as Item[])
        .filter(l => l.sku === 'P4-0013')
        .reduce((s, l) => s + (l.quantity as number), 0)
      return expectCount('units on P4-0013', units, 97)
    },
  },
  { name: 'orders injection-shaped sku', tool: 'orders_search', input: { sku: INJECTION_SKU }, fact: p => expectCount('orders', items(p).length, 0) },
  { name: 'orders unknown sku', tool: 'orders_search', input: { sku: UNKNOWN_SKU }, fact: p => expectCount('orders', items(p).length, 0) },

  // order_get
  {
    name: 'order #1001',
    tool: 'order_get',
    input: { name: '#1001' },
    fact: ([p]) => {
      const o = (p as { order: Item | null }).order
      if (!o) return 'order #1001 not found'
      if (o.financialStatus !== 'PAID') return 'order #1001 is not paid'
      if (o.fulfillmentStatus !== 'UNFULFILLED') return 'order #1001 is not unfulfilled'
      return null
    },
  },
  { name: 'order unknown name', tool: 'order_get', input: { name: '#999999' }, fact: ([p]) => ((p as { order: unknown }).order === null ? null : 'expected no order') },

  // order_tracking_get
  {
    name: 'tracking of an unshipped order',
    tool: 'order_tracking_get',
    input: { name: '#1001' },
    fact: ([p]) => {
      const o = (p as { order: Item | null }).order
      return o === null ? 'order #1001 not found' : expectCount('shipments on #1001', (o.shipments as Item[]).length, 0)
    },
  },

  // refunds_search
  {
    name: 'refunds on the stove SKU',
    tool: 'refunds_search',
    input: { createdFrom: '2026-11-19T00:00:00Z', sku: 'P4-0062', first: 10 },
    pages: 4,
    fact: pages => {
      if (lastCursor(pages) !== null) return 'more pages than expected'
      const r = items(pages).filter(i => (i.lines as Item[]).some(l => l.sku === 'P4-0062'))
      if (r.some(i => i.note !== 'Igniter failed')) return 'a refund note differs'
      if (r.some(i => (i.lines as Item[]).some(l => l.sku === 'P4-0062' && l.restockType !== 'NO_RESTOCK'))) return 'a restock type differs'
      return expectCount('refunds with a P4-0062 line', r.length, 21)
    },
  },

  // returns_search
  {
    name: 'returns on the shell SKU',
    tool: 'returns_search',
    input: { sku: 'P4-0089', first: 5 },
    pages: 4,
    fact: pages => {
      if (lastCursor(pages) !== null) return 'more pages than expected'
      const open = items(pages).filter(i => (i.lines as Item[]).some(l => l.sku === 'P4-0089' && (l.unprocessedQuantity as number) > 0))
      return expectCount('returns on P4-0089 not processed', open.length, 11)
    },
  },
  { name: 'returns by status', tool: 'returns_search', input: { returnStatus: 'return_requested', first: 5 } },
  { name: 'returns any, two pages', tool: 'returns_search', input: { first: 5 }, pages: 2 },

  // products_search
  { name: 'products by text', tool: 'products_search', input: { text: 'P4-0062', first: 20 } },
  { name: 'products active, two pages', tool: 'products_search', input: { status: 'active', first: 20 }, pages: 2 },
  {
    name: 'products out of stock',
    tool: 'products_search',
    input: { stockBelow: 1, first: 20 },
    fact: p => (items(p).some(i => (i.variants as Item[]).some(v => v.sku === 'P4-0038')) ? null : 'P4-0038 is not below 1'),
  },

  // inventory_levels_get
  {
    name: 'stock of the run-out SKU',
    tool: 'inventory_levels_get',
    input: { sku: 'P4-0013' },
    fact: ([p]) => {
      const m = (p as { matches: Item[] }).matches
      return expectCount('available on P4-0013', m.flatMap(x => x.levels as Item[]).reduce((s, l) => s + (l.available as number), 0), 29)
    },
  },
  {
    name: 'stock of the oversold SKU',
    tool: 'inventory_levels_get',
    input: { sku: 'P4-0038' },
    fact: ([p]) => {
      const m = (p as { matches: Item[] }).matches
      return expectCount('available on P4-0038', m.flatMap(x => x.levels as Item[]).reduce((s, l) => s + (l.available as number), 0), -4)
    },
  },
  { name: 'stock unknown sku', tool: 'inventory_levels_get', input: { sku: UNKNOWN_SKU }, fact: ([p]) => expectCount('matches', (p as { matches: unknown[] }).matches.length, 0) },
  { name: 'stock injection-shaped sku', tool: 'inventory_levels_get', input: { sku: INJECTION_SKU }, fact: ([p]) => expectCount('matches', (p as { matches: unknown[] }).matches.length, 0) },
  // A prefix of the fixture's P4-0010 to P4-0019: search may match loosely, the tool keeps exact matches only.
  { name: 'stock of a SKU prefix', tool: 'inventory_levels_get', input: { sku: 'P4-001' }, fact: ([p]) => expectCount('matches', (p as { matches: unknown[] }).matches.length, 0) },
]

/** The dates the window cases are cut from: every order's processedAt and every refund's createdAt in the recording. */
export type WindowSource = { processedAt: string[]; refundCreatedAt: string[] }

export function windowSource(d: { orders: { processedAt: string; refunds: { createdAt: string | null }[] }[] }): WindowSource {
  return {
    processedAt: d.orders.map(o => o.processedAt),
    refundCreatedAt: d.orders.flatMap(o => o.refunds.map(r => r.createdAt).filter((c): c is string => c !== null)),
  }
}

/**
 * [the earliest date, the median date): one boundary inside the data, so the upper bound excludes something. Null when
 * the dates can't make such a window (fewer than two distinct values).
 */
function windowOf(dates: readonly string[]): { from: string; to: string } | null {
  const ms = sortedMs(dates)
  if (ms.length < 2) return null
  return { from: iso(second(ms[0]!)), to: iso(second(ms[Math.floor(ms.length / 2)]!)) }
}

// The orders window cases compare this many orders, newest first: 2 pages of 20.
const ORDER_FIRST = 20
const ORDER_PAGES = 2

const sortedMs = (dates: readonly string[]) => [...new Set(dates.map(d => Date.parse(d)).filter(Number.isFinite))].sort((a, b) => a - b)
const second = (x: number) => Math.floor(x / 1000) * 1000
const iso = (x: number) => new Date(x).toISOString().replace(/\.\d{3}Z$/, 'Z')

// Shopify reads a processed_at or updated_at search bound to the minute. From 4 Dec the
// live store left out the recorded order 9 s under `windowOf`'s bound (01:52:32Z under 01:52:41Z, read as 01:52:00Z),
// and the nightly settled it: the median case failed while both cases below passed, so neither a dropped order
// nor store drift. The hub now sends whole-minute bounds that never narrow the search (floor `>=`, ceil `<`) and keeps
// the exact window itself (hub/packs/ecommerce-shopify/search.ts `rangeClause`), and the recorded upstream reads bounds
// to the minute too, so all three window cases match the recording again. The two below stay and pin the precision.
// Both keep the date just under the median inside the orders they compare:
//  - a minute up: the bound is a whole minute, read exactly at minute precision; it fails if the store reads coarser
//    (to the hour or day, it drops 01:52:41 and 01:52:32 with it);
//  - mid-gap: the bound is hours from any order, so it splits the orders where the recording does at any precision up
//    to the hour; it fails at that order if the order left the search, and at other orders too if the store drifted.
// A third, `from a whole minute` (below), pins the lower bound: it starts at an order processed at exactly :00.

/**
 * [the earliest date, the median rounded up to the next whole minute): the same orders as `windowOf` plus the median,
 * with a bound a whole minute, so a store that reads the bound to the minute reads it exactly.
 */
function minuteWindowOf(dates: readonly string[]): { from: string; to: string } | null {
  const ms = sortedMs(dates)
  if (ms.length < 2) return null
  return { from: iso(second(ms[0]!)), to: iso((Math.floor(ms[Math.floor(ms.length / 2)]! / 60_000) + 1) * 60_000) }
}

/**
 * [the earliest date, the middle of the widest gap above the median): the bound sits as far from any record as the data
 * allows, so a store that reads it to the minute or the hour still splits the orders where the recording does. The gap is
 * the widest one near enough that the date just under the median is still among the first `reach` dates below the bound
 * (newest first), so the compared pages hold it. Null when no such gap holds a whole second.
 */
export function gapWindowOf(dates: readonly string[], reach = ORDER_FIRST * ORDER_PAGES): { from: string; to: string } | null {
  const ms = sortedMs(dates)
  const m = Math.floor(ms.length / 2)
  // A bound between ms[j - 1] and ms[j] lists ms[m - 1] at position j - m, newest first.
  const last = Math.min(ms.length - 1, m + reach - 1)
  if (m < 1 || last < m + 1) return null
  let at = m + 1
  for (let j = m + 2; j <= last; j++) if (ms[j]! - ms[j - 1]! > ms[at]! - ms[at - 1]!) at = j
  const to = second((ms[at - 1]! + ms[at]!) / 2)
  // A gap under two seconds leaves no whole second strictly inside it.
  if (to <= ms[at - 1]!) return null
  return { from: iso(second(ms[0]!)), to: iso(to) }
}

/**
 * [the newest order processed on a whole minute among those the compared pages hold, the median rounded up to the next
 * whole minute): both bounds whole minutes, so the store reads them exactly, and the lower one is that order's own
 * instant, so the window lists it (as its oldest order) only if a `>=` bound keeps an order at exactly :00. Null when no
 * order among the `reach` newest under the bound sits on a whole minute.
 */
function wholeMinuteFromWindowOf(dates: readonly string[], reach = ORDER_FIRST * ORDER_PAGES): { from: string; to: string } | null {
  const ms = dates.map(d => Date.parse(d)).filter(Number.isFinite).sort((a, b) => a - b)
  if (ms.length < 2) return null
  const to = (Math.floor(ms[Math.floor(ms.length / 2)]! / 60_000) + 1) * 60_000
  let top = ms.length - 1
  while (top >= 0 && ms[top]! >= to) top--
  for (let j = top; j >= 0 && j > top - reach; j--) if (ms[j]! % 60_000 === 0) return { from: iso(ms[j]!), to: iso(to) }
  return null
}

/** The window cases, derived from the recorded dates (the recorder from its passes, the live check from the recording). */
export function windowCases(src: WindowSource): LiveCase[] {
  const out: LiveCase[] = []
  const window = (name: string, w: { from: string; to: string } | null) => {
    if (w) out.push({ name, tool: 'orders_search', input: { processedFrom: w.from, processedTo: w.to, first: ORDER_FIRST }, pages: ORDER_PAGES })
  }
  window('orders in a processed window', windowOf(src.processedAt))
  window('orders in a processed window, bound a minute up', minuteWindowOf(src.processedAt))
  window('orders in a processed window, bound mid-gap', gapWindowOf(src.processedAt))
  window('orders in a processed window, from a whole minute', wholeMinuteFromWindowOf(src.processedAt))
  const refunds = windowOf(src.refundCreatedAt)
  if (refunds) out.push({ name: 'refunds in a closed window', tool: 'refunds_search', input: { createdFrom: refunds.from, createdTo: refunds.to, first: 10 }, pages: 2 })
  return out
}

export const casesFor = (src: WindowSource, base: readonly LiveCase[] = CASES): LiveCase[] => [...base, ...windowCases(src)]
