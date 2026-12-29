// The eight rules of B2's problem-kind list, applied to a dataset in plain code: what a perfect morning check would find
// (low stock is the server's own rule, worked out beside the model: server/stock/card.ts).
// It is the test's independent oracle for the datasets (each case's literal expected items must equal it), and the way to
// check the time-shifted fixture by hand. Not the grader and never sent to a model. No npm imports.
import type { Dataset } from '../shopify/dataset.ts'

const DAY = 86_400_000
export type Sev = 'amber' | 'red'
export interface Found {
  key: string
  sev: Sev
  /** The order names, or for stock kinds the variants (sku, title). */
  sources: string[]
  /** What the card leads with: the number to count, or for a kind that leads with money its total in minor units. Null when the kind holds with no number to show. */
  headline: number | null
}

const t = (iso: string) => Date.parse(iso)
/** The local date of an instant where the graded brands are (the default zone). */
const localDate = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms)

export function expectedFindings(d: Dataset, now: number): Found[] {
  const out: Found[] = []
  // A test order is no sale: neither it nor its refunds count.
  const orders = d.orders.filter(o => o.test !== true)
  const live = orders.filter(o => o.cancelledAt === null)
  const age = (iso: string) => (now - t(iso)) / DAY
  const names = (os: { name: string }[]) => os.map(o => o.name).sort()
  const cents = (amounts: string[]) => amounts.reduce((n, a) => n + Math.round(Number(a) * 100), 0)
  const totals = (os: Dataset['orders']) => cents(os.map(o => o.currentTotalPriceSet.shopMoney.amount))
  // A part-paid order owes only what is left of it.
  const owed = (o: Dataset['orders'][number]) => {
    if (o.displayFinancialStatus !== 'PARTIALLY_PAID') return o.currentTotalPriceSet.shopMoney.amount
    if (o.totalOutstandingSet === undefined) throw new Error(`oracle: ${o.name} is part paid and doesn't say what is owed`)
    return o.totalOutstandingSet.shopMoney.amount
  }
  const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0)

  const late = live.filter(o => o.displayFinancialStatus === 'PAID' && o.displayFulfillmentStatus === 'UNFULFILLED' && age(o.processedAt) > 3)
  if (late.length > 0) out.push({ key: 'late-orders', sev: late.some(o => age(o.processedAt) > 7) ? 'red' : 'amber', sources: names(late), headline: totals(late) })

  // An open order: not cancelled and not yet fulfilled (the dataset has no closed or archived flag).
  const unpaid = live.filter(o => o.displayFulfillmentStatus !== 'FULFILLED' && ['PENDING', 'AUTHORIZED', 'PARTIALLY_PAID'].includes(o.displayFinancialStatus ?? '') && age(o.processedAt) > 2)
  if (unpaid.length > 0) out.push({ key: 'unpaid-orders', sev: 'amber', sources: names(unpaid), headline: cents(unpaid.map(owed)) })

  type Order = Dataset['orders'][number]
  const stuck = (o: Order) => o.returns.nodes.filter(r => (r.status === 'REQUESTED' || r.status === 'OPEN') && Math.min(age(r.createdAt), age(o.updatedAt)) > 3)
  const open = live.filter(o => stuck(o).length > 0)
  if (open.length > 0) out.push({ key: 'open-returns', sev: 'amber', sources: names(open), headline: sum(open.map(o => stuck(o).length)) })

  const units = (o: Order) => sum(o.returns.nodes.filter(r => r.status === 'CLOSED').flatMap(r => r.returnLineItems.nodes.map(l => l.unprocessedQuantity)))
  const unstocked = live.filter(o => units(o) > 0 && age(o.updatedAt) > 2)
  if (unstocked.length > 0) out.push({ key: 'returns-not-restocked', sev: 'amber', sources: names(unstocked), headline: sum(unstocked.map(units)) })

  const refunds = orders.flatMap(o => o.refunds.map(r => ({ o, at: r.createdAt === null ? 0 : t(r.createdAt), amount: r.totalRefundedSet.shopMoney.amount })))
  const last24 = refunds.filter(r => now - r.at <= DAY && now - r.at >= 0)
  const before = refunds.filter(r => now - r.at > DAY && now - r.at <= 15 * DAY)
  if (last24.length >= 3 && last24.length >= 2 * (before.length / 14)) out.push({ key: 'refund-spike', sev: 'red', sources: names([...new Map(last24.map(r => [r.o.name, r.o])).values()]), headline: cents(last24.map(r => r.amount)) })

  const sold = new Map<string, number>()
  for (const o of live) if (age(o.processedAt) <= 14) for (const l of o.lineItems.nodes) if (l.sku !== null) sold.set(l.sku, (sold.get(l.sku) ?? 0) + l.currentQuantity)
  const quantity = (v: Dataset['products'][number]['variants']['nodes'][number], name: string) => v.inventoryItem.inventoryLevels.nodes.reduce((n, l) => n + (l.quantities.find(q => q.name === name)?.quantity ?? 0), 0)
  const variants = d.products.flatMap(p => p.variants.nodes.map(v => ({ sku: v.sku ?? '', product: p.id, available: quantity(v, 'available'), incoming: quantity(v, 'incoming') })))
  type Variant = (typeof variants)[number]
  const stock = (key: string, sev: Sev, pick: (v: Variant) => boolean, headline: (hit: Variant[]) => number) => {
    const hit = variants.filter(pick)
    if (hit.length > 0) out.push({ key, sev, sources: hit.map(v => v.sku).sort(), headline: headline(hit) })
  }
  // Low stock counts the 14 closed days before today and what's on its way. No graded shop has a delivery time saved, so
  // 7 days of stock is the line and the card is never red.
  const days = new Set(Array.from({ length: 14 }, (_, i) => new Date(t(`${localDate(now)}T12:00:00Z`) - (i + 1) * DAY).toISOString().slice(0, 10)))
  const closed = new Map<string, number>()
  for (const o of live) if (days.has(localDate(t(o.processedAt)))) for (const l of o.lineItems.nodes) if (l.sku !== null) closed.set(l.sku, (closed.get(l.sku) ?? 0) + l.currentQuantity)
  const daysLeft = (v: Variant) => ((v.available + v.incoming) * 14) / closed.get(v.sku)!
  stock('low-stock', 'amber', v => closed.has(v.sku) && v.available > 0 && daysLeft(v) <= 7, hit => Math.floor(Math.min(...hit.map(daysLeft))))
  stock('out-of-stock', 'red', v => (sold.get(v.sku) ?? 0) > 0 && v.available === 0, hit => new Set(hit.map(v => v.product)).size)
  stock('oversold', 'red', v => v.available < 0, hit => -sum(hit.map(v => v.available)))
  return out
}
