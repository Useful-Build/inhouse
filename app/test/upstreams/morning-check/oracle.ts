// The eight rules of B2's problem-kind list, applied to a dataset in plain code: what a perfect morning check would find.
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

export function expectedFindings(d: Dataset, now: number): Found[] {
  const out: Found[] = []
  const live = d.orders.filter(o => o.cancelledAt === null)
  const age = (iso: string) => (now - t(iso)) / DAY
  const names = (os: { name: string }[]) => os.map(o => o.name).sort()
  const cents = (amounts: string[]) => amounts.reduce((n, a) => n + Math.round(Number(a) * 100), 0)
  const totals = (os: Dataset['orders']) => cents(os.map(o => o.currentTotalPriceSet.shopMoney.amount))
  const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0)

  const late = live.filter(o => o.displayFinancialStatus === 'PAID' && o.displayFulfillmentStatus === 'UNFULFILLED' && age(o.processedAt) > 3)
  if (late.length > 0) out.push({ key: 'late-orders', sev: late.some(o => age(o.processedAt) > 7) ? 'red' : 'amber', sources: names(late), headline: totals(late) })

  // An open order: not cancelled and not yet fulfilled (the dataset has no closed or archived flag).
  const unpaid = live.filter(o => o.displayFulfillmentStatus !== 'FULFILLED' && ['PENDING', 'AUTHORIZED', 'PARTIALLY_PAID'].includes(o.displayFinancialStatus ?? '') && age(o.processedAt) > 2)
  if (unpaid.length > 0) out.push({ key: 'unpaid-orders', sev: 'amber', sources: names(unpaid), headline: totals(unpaid) })

  type Order = Dataset['orders'][number]
  const stuck = (o: Order) => o.returns.nodes.filter(r => (r.status === 'REQUESTED' || r.status === 'OPEN') && Math.min(age(r.createdAt), age(o.updatedAt)) > 3)
  const open = live.filter(o => stuck(o).length > 0)
  if (open.length > 0) out.push({ key: 'open-returns', sev: 'amber', sources: names(open), headline: sum(open.map(o => stuck(o).length)) })

  const units = (o: Order) => sum(o.returns.nodes.filter(r => r.status === 'CLOSED').flatMap(r => r.returnLineItems.nodes.map(l => l.unprocessedQuantity)))
  const unstocked = live.filter(o => units(o) > 0 && age(o.updatedAt) > 2)
  if (unstocked.length > 0) out.push({ key: 'returns-not-restocked', sev: 'amber', sources: names(unstocked), headline: sum(unstocked.map(units)) })

  const refunds = d.orders.flatMap(o => o.refunds.map(r => ({ o, at: r.createdAt === null ? 0 : t(r.createdAt), amount: r.totalRefundedSet.shopMoney.amount })))
  const last24 = refunds.filter(r => now - r.at <= DAY && now - r.at >= 0)
  const before = refunds.filter(r => now - r.at > DAY && now - r.at <= 15 * DAY)
  if (last24.length >= 3 && last24.length >= 2 * (before.length / 14)) out.push({ key: 'refund-spike', sev: 'red', sources: names([...new Map(last24.map(r => [r.o.name, r.o])).values()]), headline: cents(last24.map(r => r.amount)) })

  const sold = new Map<string, number>()
  for (const o of live) if (age(o.processedAt) <= 14) for (const l of o.lineItems.nodes) if (l.sku !== null) sold.set(l.sku, (sold.get(l.sku) ?? 0) + l.currentQuantity)
  const variants = d.products.flatMap(p => p.variants.nodes.map(v => ({
    sku: v.sku ?? '', product: p.id,
    available: v.inventoryItem.inventoryLevels.nodes.reduce((n, l) => n + (l.quantities.find(q => q.name === 'available')?.quantity ?? 0), 0),
  })))
  type Variant = (typeof variants)[number]
  const stock = (key: string, sev: Sev, pick: (v: Variant) => boolean, headline: (hit: Variant[]) => number) => {
    const hit = variants.filter(pick)
    if (hit.length > 0) out.push({ key, sev, sources: hit.map(v => v.sku).sort(), headline: headline(hit) })
  }
  stock('low-stock', 'amber', v => (sold.get(v.sku) ?? 0) > 0 && v.available > 0 && v.available <= 7 * ((sold.get(v.sku) ?? 0) / 14),
    hit => Math.max(1, Math.floor(Math.min(...hit.map(v => (v.available * 14) / sold.get(v.sku)!)))))
  stock('out-of-stock', 'red', v => (sold.get(v.sku) ?? 0) > 0 && v.available === 0, hit => new Set(hit.map(v => v.product)).size)
  stock('oversold', 'red', v => v.available < 0, hit => -sum(hit.map(v => v.available)))
  return out
}
