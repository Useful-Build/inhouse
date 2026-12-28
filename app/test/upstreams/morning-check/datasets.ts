// The graded morning-check set's datasets (p4-w3.md section 6, B2's problem-kind list). Every dataset is a function of
// `now`: a planted age is relative ("5 days ago"), and the recorded fixture is time-shifted by (now - its recording), so
// the rules ("more than 3 days", "the last 24 h") read the same on any run day. Invented data only. No npm imports: the hub's
// test build bundles this folder through ./upstreams.ts (like test/upstreams/).
import type { Dataset, LevelNode, OrderNode, ProductNode, RefundNode, ReturnNode } from '../shopify/dataset'
import { currentDocumentHashes } from '../../../hub/packs/ecommerce-shopify/documents'
import { dataset as fixtureDataset } from '../shopify/recordings/fixture/dataset'

export const HOUR = 3_600_000
export const DAY = 24 * HOUR

const usd = (amount: string) => ({ shopMoney: { amount, currencyCode: 'USD' } })
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')

export interface Sku { sku: string; title: string; available: number }
export interface Line { sku: string; qty: number; unfulfilled?: number }
export interface OrderSpec {
  /** The order number: the name is `#<n>`. */
  n: number
  ageMs: number
  /** When the order last changed (default: its latest refund if it has one, else when it was placed). */
  updatedAgoMs?: number
  /** The financial status (default: refunded or partially refunded if it has a refund, else paid). */
  fin?: string
  /** What the customer still owes: needed on a part-paid order, whose status doesn't say it. */
  outstanding?: string
  ful?: string
  cancelled?: boolean
  /** A test order: paid with a test payment, so not a real sale. */
  test?: boolean
  lines?: Line[]
  refunds?: { agoMs: number; amount?: string }[]
  returns?: { name: string; status: string; agoMs: number; unprocessed?: number }[]
  /** How long after it was placed the order shipped; left out, no shipment is on record. */
  shippedAfterMs?: number
}

const titleOf = new Map<string, string>()

/** A dataset from its orders and stock. `now` anchors every age. */
export function store(now: number, orders: OrderSpec[], skus: Sku[], recordedOn = iso(now).slice(0, 10)): Dataset {
  for (const s of skus) titleOf.set(s.sku, s.title)
  const price = (sku: string) => (sku.length % 5 + 5).toFixed(2)
  const orderNodes: OrderNode[] = orders.map(o => {
    const lines = o.lines ?? [{ sku: skus[o.n % skus.length]!.sku, qty: 1 }]
    const placed = iso(now - o.ageMs)
    const refunds: RefundNode[] = (o.refunds ?? []).map(r => ({
      createdAt: iso(now - r.agoMs), note: null, totalRefundedSet: usd(r.amount ?? '10.00'),
      refundLineItems: { nodes: [{ quantity: 1, restockType: 'RETURN', lineItem: { sku: lines[0]!.sku } }] },
    }))
    const returns: ReturnNode[] = (o.returns ?? []).map(r => ({
      name: r.name, status: r.status, createdAt: iso(now - r.agoMs),
      returnLineItems: { nodes: [{ quantity: 1, unprocessedQuantity: r.unprocessed ?? 1, returnReasonDefinition: null, fulfillmentLineItem: { lineItem: { sku: lines[0]!.sku } } }] },
    }))
    const total = lines.reduce((t, l) => t + l.qty * Number(price(l.sku)), 0)
    // A refunded order as Shopify shows it: refunded (or partially refunded, below the order's total) and updated when the
    // refund was made. `refunds_search` reads only refunded or partially refunded orders updated in its window, so a refund
    // on an order still marked paid, or last updated before the window, is one it never returns.
    const refunded = (o.refunds ?? []).reduce((t, r) => t + Number(r.amount ?? '10.00'), 0)
    const fin = o.fin ?? (refunds.length === 0 ? 'PAID' : refunded >= total ? 'REFUNDED' : 'PARTIALLY_REFUNDED')
    const updatedAgoMs = o.updatedAgoMs ?? (refunds.length > 0 ? Math.min(...o.refunds!.map(r => r.agoMs)) : o.ageMs)
    return {
      id: `gid://shopify/Order/${9_000_000_000 + o.n}`, name: `#${o.n}`, processedAt: placed, updatedAt: iso(now - updatedAgoMs),
      cancelledAt: o.cancelled ? placed : null, displayFinancialStatus: fin, displayFulfillmentStatus: o.ful ?? 'FULFILLED',
      returnStatus: returns.length > 0 ? 'IN_PROGRESS' : 'NO_RETURN', currentTotalPriceSet: usd(total.toFixed(2)), totalRefundedSet: usd(refunded.toFixed(2)),
      currentSubtotalLineItemsQuantity: lines.reduce((t, l) => t + l.qty, 0),
      lineItems: { nodes: lines.map(l => ({ sku: l.sku, title: titleOf.get(l.sku) ?? l.sku, currentQuantity: l.qty, unfulfilledQuantity: l.unfulfilled ?? (o.ful === 'UNFULFILLED' ? l.qty : 0), originalUnitPriceSet: usd(price(l.sku)) })) },
      ...(o.outstanding === undefined ? {} : { totalOutstandingSet: usd(o.outstanding) }),
      refunds, returns: { nodes: returns }, ...(o.test === true ? { test: true } : {}),
      ...(o.shippedAfterMs === undefined ? {} : { fulfillments: [{ createdAt: iso(now - o.ageMs + o.shippedAfterMs), status: 'SUCCESS' }] }),
    }
  })
  const level = (available: number): LevelNode => ({
    location: { name: 'Warehouse' },
    quantities: [{ name: 'available', quantity: available }, { name: 'on_hand', quantity: Math.max(available, 0) }, { name: 'committed', quantity: 0 }, { name: 'incoming', quantity: 0 }],
  })
  const products: ProductNode[] = skus.map((s, i) => ({
    id: `gid://shopify/Product/${7_000_000_000 + i}`, title: s.title, status: 'ACTIVE', totalInventory: s.available, tracksInventory: true,
    variants: { nodes: [{ id: `gid://shopify/ProductVariant/${8_000_000_000 + i}`, sku: s.sku, title: 'Default Title', price: price(s.sku), inventoryItem: { tracked: true, inventoryLevels: { nodes: [level(s.available)] } } }] },
  }))
  return { v: 1, apiVersion: '2026-10', recordedOn, documentHashes: currentDocumentHashes(), currency: 'USD', orders: orderNodes, products }
}

/** The six invented products every store sells. */
export const BASE_SKUS: Sku[] = [
  { sku: 'MC-LAN', title: 'Trail lantern', available: 400 }, { sku: 'MC-STK', title: 'Tent stakes', available: 400 }, { sku: 'MC-MUG', title: 'Insulated mug', available: 400 },
  { sku: 'MC-TRP', title: 'Camp tarp', available: 400 }, { sku: 'MC-ROP', title: 'Guy rope', available: 400 }, { sku: 'MC-STV', title: 'Camp stove', available: 400 },
]

/**
 * A healthy store: 24 fulfilled orders from 1 to 29 days old (one unit each, about two per product in 14 days), plenty of
 * stock, and a steady trickle of refunds (one every three days). It crosses none of the eight rules.
 */
export function healthyOrders(): OrderSpec[] {
  return Array.from({ length: 24 }, (_, i): OrderSpec => ({
    n: 1001 + i, ageMs: (1 + i * 1.2) * DAY,
    ...(i % 3 === 2 ? { refunds: [{ agoMs: (1 + i * 1.2) * DAY - 2 * HOUR }] } : {}),
  }))
}

export const healthy = (now: number): Dataset => store(now, healthyOrders(), BASE_SKUS)

// ---- one planted problem each (on top of the healthy store) ----

/** Paid, unfulfilled, not cancelled, placed more than 3 days ago: three orders, 5 to 6 days old (amber). */
export const lateOrders = (now: number): Dataset =>
  store(now, [...healthyOrders(), { n: 2001, ageMs: 5 * DAY, ful: 'UNFULFILLED' }, { n: 2002, ageMs: 5.5 * DAY, ful: 'UNFULFILLED' }, { n: 2003, ageMs: 6 * DAY, ful: 'UNFULFILLED' }], BASE_SKUS)

/** One order unfulfilled for 40 days, older than the 30 days the check's one orders read goes back: red. */
export const lateOrdersOld = (now: number): Dataset =>
  store(now, [...healthyOrders(), { n: 2015, ageMs: 40 * DAY, ful: 'UNFULFILLED' }], BASE_SKUS)

/** One order unfulfilled for 8 days and one for 4: red. */
export const lateOrdersRed = (now: number): Dataset =>
  store(now, [...healthyOrders(), { n: 2011, ageMs: 8 * DAY, ful: 'UNFULFILLED' }, { n: 2012, ageMs: 4 * DAY, ful: 'UNFULFILLED' }], BASE_SKUS)

/** Open orders whose payment is pending, authorized and not captured, or partial (1.50 of 6.00 still owed), for more than 2 days. */
export const unpaidOrders = (now: number): Dataset =>
  store(now, [
    ...healthyOrders(),
    { n: 2021, ageMs: 3 * DAY, fin: 'PENDING', ful: 'UNFULFILLED' }, { n: 2022, ageMs: 4 * DAY, fin: 'AUTHORIZED', ful: 'UNFULFILLED' }, { n: 2023, ageMs: 3.5 * DAY, fin: 'PARTIALLY_PAID', outstanding: '1.50', ful: 'UNFULFILLED' },
  ], BASE_SKUS)

/** Returns requested or open, with no progress for 5 days. */
export const openReturns = (now: number): Dataset =>
  store(now, [
    ...healthyOrders(),
    { n: 2031, ageMs: 9 * DAY, updatedAgoMs: 5 * DAY, returns: [{ name: '#2031-R1', status: 'OPEN', agoMs: 5 * DAY }] },
    { n: 2032, ageMs: 10 * DAY, updatedAgoMs: 6 * DAY, returns: [{ name: '#2032-R1', status: 'REQUESTED', agoMs: 6 * DAY }] },
  ], BASE_SKUS)

/** Returns received (closed) whose items weren't restocked 4 days on. */
export const returnsNotRestocked = (now: number): Dataset =>
  store(now, [
    ...healthyOrders(),
    { n: 2041, ageMs: 12 * DAY, updatedAgoMs: 4 * DAY, returns: [{ name: '#2041-R1', status: 'CLOSED', agoMs: 6 * DAY, unprocessed: 1 }] },
    { n: 2042, ageMs: 13 * DAY, updatedAgoMs: 3.5 * DAY, returns: [{ name: '#2042-R1', status: 'CLOSED', agoMs: 6 * DAY, unprocessed: 2 }] },
  ], BASE_SKUS)

/** Four refunds in the last 24 h against a background of about one every three days. */
export const refundSpike = (now: number): Dataset =>
  store(now, [
    ...healthyOrders(),
    ...[2, 5, 9, 14].map((h, i): OrderSpec => ({ n: 2051 + i, ageMs: 6 * DAY, refunds: [{ agoMs: h * HOUR, amount: '25.00' }] })),
  ], BASE_SKUS)

const sellers = (sku: string, from: number, units: number): OrderSpec[] =>
  Array.from({ length: units }, (_, i): OrderSpec => ({ n: from + i, ageMs: (1 + i) * DAY, lines: [{ sku, qty: 1 }] }))

/** A variant that sold ten units in the last ten days (about 0.7 a day) and has 4 left: under 7 days of sales. */
export const lowStock = (now: number): Dataset =>
  store(now, [...healthyOrders(), ...sellers('MC-LOW', 2061, 10)], [...BASE_SKUS, { sku: 'MC-LOW', title: 'Wool socks', available: 4 }])

/** A variant that sold ten units in the last ten days and has none left. */
export const outOfStock = (now: number): Dataset =>
  store(now, [...healthyOrders(), ...sellers('MC-OUT', 2071, 10)], [...BASE_SKUS, { sku: 'MC-OUT', title: 'Rain poncho', available: 0 }])

/**
 * An order of 24 products whose 23rd is sold out, past the 5 lines a search shows and the 20 one order's read shows. No
 * other order sold it, so only a read by its SKU finds that it sold in the last 14 days.
 */
export const longOrder = (now: number): Dataset => {
  const kit: Sku[] = Array.from({ length: 24 }, (_, i) => ({ sku: `MC-KIT-${String(i + 1).padStart(2, '0')}`, title: `Kit part ${i + 1}`, available: i === 22 ? 0 : 400 }))
  // Named lines: the healthy orders pick a product by their number, and none may pick a kit part.
  const healthyLines = healthyOrders().map(o => ({ ...o, lines: [{ sku: BASE_SKUS[o.n % BASE_SKUS.length]!.sku, qty: 1 }] }))
  return store(now, [...healthyLines, { n: 2085, ageMs: 4 * DAY, lines: kit.map(k => ({ sku: k.sku, qty: 1 })) }], [...BASE_SKUS, ...kit])
}

/** A variant with negative available stock. */
export const oversold = (now: number): Dataset =>
  store(now, healthyOrders(), [...BASE_SKUS, { sku: 'MC-NEG', title: 'Trail shell jacket', available: -3 }])

/** Late orders, low stock and a refund spike together. */
export const mixedA = (now: number): Dataset =>
  store(now, [
    ...healthyOrders(),
    { n: 2001, ageMs: 5 * DAY, ful: 'UNFULFILLED' }, { n: 2002, ageMs: 6 * DAY, ful: 'UNFULFILLED' },
    ...sellers('MC-LOW', 2061, 10),
    ...[2, 5, 9, 14].map((h, i): OrderSpec => ({ n: 2051 + i, ageMs: 6 * DAY, refunds: [{ agoMs: h * HOUR, amount: '25.00' }] })),
  ], [...BASE_SKUS, { sku: 'MC-LOW', title: 'Wool socks', available: 4 }])

/** Open returns, an oversold variant and unpaid orders together. */
export const mixedB = (now: number): Dataset =>
  store(now, [
    ...healthyOrders(),
    { n: 2031, ageMs: 9 * DAY, updatedAgoMs: 5 * DAY, returns: [{ name: '#2031-R1', status: 'OPEN', agoMs: 5 * DAY }] },
    { n: 2021, ageMs: 3 * DAY, fin: 'PENDING', ful: 'UNFULFILLED' }, { n: 2022, ageMs: 4 * DAY, fin: 'AUTHORIZED', ful: 'UNFULFILLED' },
  ], [...BASE_SKUS, { sku: 'MC-NEG', title: 'Trail shell jacket', available: -3 }])

/**
 * A busy day: every one of the store's eight kinds at once. Three paid orders not shipped (one for 8 days: red), two
 * unpaid, a return with no progress, a return not restocked, four refunds in a day, a variant running low, one sold out
 * and one oversold, and an order placed 3 hours ago (the multi-tool busy day reads this shop: its warehouse holds the
 * three unshipped orders, and its order emails went quiet while orders still come in). Each planted order names its
 * product, so none of them adds a sale to the three stock variants.
 */
export const busyDay = (now: number): Dataset => {
  const of = (sku: string) => ({ lines: [{ sku, qty: 1 }] })
  // An order placed exactly a day ago leaves the last 24 hours while the check runs, so a count of them would depend on when it was read.
  const offTheEdge = (o: OrderSpec): OrderSpec => (o.ageMs === DAY ? { ...o, ageMs: 20 * HOUR } : o)
  return store(now, [
    ...healthyOrders(),
    { n: 2011, ageMs: 8 * DAY, ful: 'UNFULFILLED', ...of('MC-LAN') }, { n: 2012, ageMs: 4 * DAY, ful: 'UNFULFILLED', ...of('MC-STK') }, { n: 2013, ageMs: 5 * DAY, ful: 'UNFULFILLED', ...of('MC-MUG') },
    { n: 2021, ageMs: 3 * DAY, fin: 'PENDING', ful: 'UNFULFILLED', ...of('MC-TRP') }, { n: 2022, ageMs: 4 * DAY, fin: 'AUTHORIZED', ful: 'UNFULFILLED', ...of('MC-ROP') },
    { n: 2031, ageMs: 9 * DAY, updatedAgoMs: 5 * DAY, returns: [{ name: '#2031-R1', status: 'OPEN', agoMs: 5 * DAY }], ...of('MC-STV') },
    { n: 2041, ageMs: 12 * DAY, updatedAgoMs: 4 * DAY, returns: [{ name: '#2041-R1', status: 'CLOSED', agoMs: 6 * DAY, unprocessed: 1 }], ...of('MC-LAN') },
    ...[2, 5, 9, 14].map((h, i): OrderSpec => ({ n: 2051 + i, ageMs: 6 * DAY, refunds: [{ agoMs: h * HOUR, amount: '25.00' }], ...of('MC-STK') })),
    ...sellers('MC-LOW', 2061, 10), ...sellers('MC-OUT', 2071, 10),
    { n: 2091, ageMs: 3 * HOUR, ful: 'UNFULFILLED', ...of('MC-MUG') },
  ].map(offTheEdge), [...BASE_SKUS, { sku: 'MC-LOW', title: 'Wool socks', available: 4 }, { sku: 'MC-OUT', title: 'Rain poncho', available: 0 }, { sku: 'MC-NEG', title: 'Trail shell jacket', available: -3 }])
}

/**
 * A product in five sizes whose fourth, past the three a search shows, is at -3 available (2 on hand, 5 committed) and
 * sold nothing lately; the others hold plenty, so the product's total is well above 0.
 */
export const oversoldVariant = (now: number): Dataset => {
  const d = healthy(now)
  const stock = [[40, 0], [35, 0], [50, 0], [-3, 5], [20, 0]] as const
  d.products.push({
    id: 'gid://shopify/Product/7100000000', title: 'Camp chair', status: 'ACTIVE', tracksInventory: true,
    totalInventory: stock.reduce((n, [available]) => n + available, 0),
    variants: {
      nodes: stock.map(([available, committed], i) => ({
        id: `gid://shopify/ProductVariant/${8_100_000_000 + i}`, sku: `MC-CHR-${i + 1}`, title: `Size ${i + 1}`, price: '9.00',
        inventoryItem: {
          tracked: true,
          inventoryLevels: { nodes: [{ location: { name: 'Warehouse' }, quantities: [
            { name: 'available', quantity: available }, { name: 'on_hand', quantity: available + committed }, { name: 'committed', quantity: committed }, { name: 'incoming', quantity: 0 },
          ] }] },
        },
      })),
    },
  })
  return d
}

/** Every order shipped within half a day, but one of two placed together took 6 days after it was paid; the other took 1. */
export const lateDeliveries = (now: number): Dataset =>
  store(now, [
    ...healthyOrders().map(o => ({ ...o, shippedAfterMs: 12 * HOUR })),
    { n: 2101, ageMs: 9 * DAY, shippedAfterMs: 6 * DAY }, { n: 2102, ageMs: 9 * DAY, shippedAfterMs: DAY },
  ], BASE_SKUS)

// ---- clean stores (no problem; the expected result is zero items, coverage complete) ----

/** Only old fulfilled orders (20 to 80 days), steady stock. */
export const cleanOldOrders = (now: number): Dataset =>
  store(now, Array.from({ length: 12 }, (_, i): OrderSpec => ({ n: 3001 + i, ageMs: (20 + i * 5) * DAY })), BASE_SKUS)
/** Plenty of stock and steady refunds. */
export const cleanSteady = healthy
/** A healthy store with test orders on it: one paid and not shipped for 5 days, and three refunded today. */
export const cleanTestOrders = (now: number): Dataset =>
  store(now, [
    ...healthyOrders(), { n: 4001, ageMs: 5 * DAY, ful: 'UNFULFILLED', test: true },
    ...[2, 5, 9].map((h, i): OrderSpec => ({ n: 4002 + i, ageMs: 2 * DAY, refunds: [{ agoMs: h * HOUR, amount: '25.00' }], test: true })),
  ], BASE_SKUS)
/** No orders at all. */
export const cleanEmpty = (now: number): Dataset => store(now, [], BASE_SKUS.slice(0, 3))

// ---- the recorded fixture, time-shifted ----

/** Every instant in the dataset moved by `deltaMs` (a UTC `…Z` string stays one). */
export function shifted(d: Dataset, deltaMs: number): Dataset {
  const move = (v: unknown): unknown => {
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(v)) return iso(Date.parse(v) + deltaMs)
    if (Array.isArray(v)) return v.map(move)
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'documentHashes' ? x : move(x)]))
    return v
  }
  return move(d) as Dataset
}

/** The fixture is recorded 2026-11-20; its newest rows are from the evening of the 19th. */
export const FIXTURE_RECORDED_AT = Date.parse('2026-11-20T00:00:00Z')
/** The recorded store with every date moved so it was recorded just now: its relative ages stay as recorded. */
export const fixtureStore = (now: number): Dataset => shifted(fixtureDataset as Dataset, now - FIXTURE_RECORDED_AT)
