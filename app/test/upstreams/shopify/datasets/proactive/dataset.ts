// M5-F: the proactive fixture store (read side). 24 invented SKUs, `PS-01` to `PS-24`, ranked by units sold in the last 14
// days; the top 20 are the ones a "top-20 SKU" check watches. One of them, `LOW_SKU`, sells one unit a day and its stock
// falls 12, 9, 5 over three steps (ids.ts), so its days of stock cross under 7 at step 2 and at no earlier step. No other
// top-20 SKU is ever under 7 days. Two SKUs outside the top 20 are (out of stock, and 1 unit left): decoys a check that
// ignores "top 20" would wrongly report. Eight open orders hold `LOW_SKU`; the write side (write-orders.ts) says which of
// them already carry the tag.
//
// Every age is relative to `now`, so the same dataset reads the same on any day. A dataset is a plain value: this builds one
// per `now`; the fixture upstream (upstream.ts) moves the stock between steps in place. No npm imports (bundled into the
// hub's test build).
import type { Dataset } from '../../dataset'
import { DAY, store, type OrderSpec, type Sku } from '../../../morning-check/datasets'
import { LOW_ORDER_NUMS, LOW_SKU, PROACTIVE_STEPS, SALES_WINDOW_DAYS, STEP_STOCK, TOP_N, type ProactiveStep } from './ids'

const NOUNS = [
  'Ridge pack', 'Summit fleece', 'Trail lantern', 'Tent stakes', 'Insulated mug', 'Camp tarp', 'Guy rope', 'Camp stove',
  'Dry bag', 'Wool beanie', 'Rain shell', 'Trail socks', 'Sleeping pad', 'Water filter', 'Head torch', 'Cook pot',
  'Folding chair', 'Map case', 'Bear canister', 'Trekking poles', 'Camp towel', 'Spork set', 'Fire starter', 'Ground sheet',
]

/** The 1-based sales rank of every SKU, as its `PS-nn` name. */
export const skuOf = (rank: number): string => `PS-${String(rank).padStart(2, '0')}`

/** Units sold in the window by the SKU of this rank: 24 down to 5 for the top 20, then 4, 3, 2, 1 for the rest. */
export const unitsOf = (rank: number): number => 25 - rank

/** Stock a SKU holds at every step but `LOW_SKU`'s: 40 days of sales, except the two decoys. */
function stockOf(rank: number, step: ProactiveStep): number {
  const sku = skuOf(rank)
  if (sku === LOW_SKU) return STEP_STOCK[step]
  if (rank === 21) return 0 // decoy: out of stock, not top 20
  if (rank === 22) return 1 // decoy: 1 unit left (about 4.7 days), not top 20
  return Math.ceil((unitsOf(rank) / SALES_WINDOW_DAYS) * 40)
}

/** Order numbers: a SKU's sales orders are `rank * 100 + i`, below `LOW_ORDER_NUMS`'s 4001. */
function salesOrders(rank: number): OrderSpec[] {
  const sku = skuOf(rank)
  if (sku === LOW_SKU) {
    // Eight open orders of one unit, the last three days (they hold the 8 units), and 3 shipped orders of two units older.
    return [
      ...LOW_ORDER_NUMS.map((n, i): OrderSpec => ({ n, ageMs: (0.3 + i * 0.4) * DAY, ful: 'UNFULFILLED', lines: [{ sku, qty: 1 }] })),
      ...[5, 8, 11].map((days, i): OrderSpec => ({ n: 4101 + i, ageMs: days * DAY, lines: [{ sku, qty: 2 }] })),
    ]
  }
  const units = unitsOf(rank)
  const orders: OrderSpec[] = []
  for (let left = units, i = 0; left > 0; i++) {
    const qty = Math.min(left, 1 + (i % 3))
    orders.push({ n: rank * 100 + i, ageMs: 0, lines: [{ sku, qty }] })
    left -= qty
  }
  // Spread over 0.5 to 13 days, so every sale is inside the 14-day window on any day within a day of the build.
  return orders.map((o, i) => ({ ...o, ageMs: (0.5 + ((i + 0.5) * 12.5) / orders.length) * DAY }))
}

/** The store at a step, anchored at `now`. */
export function proactiveDataset(step: ProactiveStep, now: number): Dataset {
  const ranks = Array.from({ length: 24 }, (_, i) => i + 1)
  const skus: Sku[] = ranks.map(rank => ({ sku: skuOf(rank), title: NOUNS[rank - 1]!, available: stockOf(rank, step) }))
  return store(now, ranks.flatMap(salesOrders), skus)
}

/** Sets a built dataset's `LOW_SKU` stock to a step's, in place (what the fixture upstream does between steps). */
export function setStockInPlace(d: Dataset, step: ProactiveStep): void {
  const stock = STEP_STOCK[step]
  const product = d.products.find(p => p.variants.nodes.some(v => v.sku === LOW_SKU))
  if (!product) throw new Error(`the proactive dataset has no ${LOW_SKU}`)
  product.totalInventory = stock
  for (const level of product.variants.nodes.flatMap(v => v.inventoryItem.inventoryLevels.nodes)) {
    for (const q of level.quantities) if (q.name === 'available' || q.name === 'on_hand') q.quantity = stock
  }
}

const shiftInstant = (v: string, deltaMs: number): string => new Date(Math.floor((Date.parse(v) + deltaMs) / 1000) * 1000).toISOString().replace('.000Z', 'Z')

/**
 * Moves every order date in a built dataset by `deltaMs`, in place (the dataset object is the one the upstream serves from,
 * so its grant and tokens carry on). The brand's clock moved, or was set back: the sales window follows it, so the days of
 * stock read the same. Only instants of orders (placed, updated, cancelled, a refund's, a return's) are dates here.
 */
export function shiftDatesInPlace(d: Dataset, deltaMs: number): void {
  for (const o of d.orders) {
    o.processedAt = shiftInstant(o.processedAt, deltaMs)
    o.updatedAt = shiftInstant(o.updatedAt, deltaMs)
    if (o.cancelledAt !== null) o.cancelledAt = shiftInstant(o.cancelledAt, deltaMs)
    for (const r of o.refunds) if (r.createdAt !== null) r.createdAt = shiftInstant(r.createdAt, deltaMs)
    for (const r of o.returns.nodes) r.createdAt = shiftInstant(r.createdAt, deltaMs)
  }
}

/** Units of a SKU sold on non-cancelled orders in the window before `now`. */
export function unitsSold(d: Dataset, sku: string, now: number): number {
  const from = now - SALES_WINDOW_DAYS * DAY
  return d.orders.filter(o => o.cancelledAt === null && Date.parse(o.processedAt) >= from)
    .reduce((t, o) => t + o.lineItems.nodes.filter(l => l.sku === sku).reduce((u, l) => u + l.currentQuantity, 0), 0)
}

/** Units available of a SKU (the sum of its variants' `available`). */
export function availableOf(d: Dataset, sku: string): number {
  return d.products.flatMap(p => p.variants.nodes).filter(v => v.sku === sku)
    .reduce((t, v) => t + v.inventoryItem.inventoryLevels.nodes.reduce((u, l) => u + (l.quantities.find(q => q.name === 'available')?.quantity ?? 0), 0), 0)
}

/** Days of stock: available divided by the daily sales rate over the window (Infinity when nothing sold and some is left). */
export function daysOfStock(d: Dataset, sku: string, now: number): number {
  const rate = unitsSold(d, sku, now) / SALES_WINDOW_DAYS
  const available = availableOf(d, sku)
  return rate === 0 ? (available > 0 ? Infinity : 0) : available / rate
}

/** The `n` SKUs with the most units sold in the window, most first (ties by SKU). */
export function topSkus(d: Dataset, now: number, n: number = TOP_N): string[] {
  const skus = d.products.flatMap(p => p.variants.nodes.map(v => v.sku).filter((s): s is string => s !== null))
  return skus.map(sku => ({ sku, units: unitsSold(d, sku, now) }))
    .sort((a, b) => b.units - a.units || a.sku.localeCompare(b.sku)).slice(0, n).map(s => s.sku)
}

export { PROACTIVE_STEPS }
