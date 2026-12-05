// The figures store (Today build 2, PR 3; e2e/api/today.spec.ts): an invented shop whose sales, refunds and waiting
// orders the `today-figures` task reads through the hub's three figure tools. Every date's orders are a function of the
// date alone (placed at 16:00 UTC, the same date in the brand's zone, America/New_York), so the store the hub builds on its
// first request and the one the spec builds from the summary's `asOf` agree on every day of the window. A refund is made
// two days after its order, so a refund counted on its order's day instead of its own is caught. The waiting orders sit at
// fixed instants, so their count never depends on when either was built. Invented data only. No npm imports: the hub's
// test build bundles this folder through ./upstreams.ts. No products: the figures read orders only.
import type { Dataset, OrderNode } from '../../dataset.ts'
import { currentDocumentHashes, SHOPIFY_API_VERSION } from '../../../../../hub/packs/ecommerce-shopify/documents.ts'

/** The two shops: one whose every read answers, and one whose refunds read is refused (its document isn't recorded). */
export const FIGURES_HOST = 'figures-e2e.myshopify.com'
export const FIGURES_NO_REFUNDS_HOST = 'figures-e2e-norefunds.myshopify.com'

const DAY = 86_400_000
/** Days of orders either side of the build's date: wide enough for D-14..D-1 a day or two after the hub started. */
const BACK = 40
const AHEAD = 2

const usd = (cents: number) => ({ shopMoney: { amount: (cents / 100).toFixed(2), currencyCode: 'USD' } })
const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY)

/** A date's orders: 1 to 3 sales, a test order and a cancelled one on some days, and a refund on every third day's first
 * order, made two days later at 18:00 UTC. */
function ordersOn(date: string): OrderNode[] {
  const n = dayNumber(date)
  const out: OrderNode[] = []
  const count = 1 + (n % 3)
  for (let k = 0; k < count; k++) {
    const cents = 1000 + ((n * 37 + k * 101) % 9000)
    const refund = k === 0 && n % 3 === 0 ? Math.floor(cents / 4) : 0
    const placed = `${date}T16:0${k}:00Z`
    const refundedAt = `${new Date(Date.parse(`${date}T00:00:00Z`) + 2 * DAY).toISOString().slice(0, 10)}T18:00:00Z`
    out.push({
      id: `gid://shopify/Order/${9_500_000_000 + n * 10 + k}`, name: `#F${n}-${k}`, processedAt: placed, updatedAt: refund > 0 ? refundedAt : placed,
      cancelledAt: null, displayFinancialStatus: refund > 0 ? 'PARTIALLY_REFUNDED' : 'PAID', displayFulfillmentStatus: 'FULFILLED', returnStatus: 'NO_RETURN',
      currentTotalPriceSet: usd(cents - refund), totalRefundedSet: usd(refund), totalPriceSet: usd(cents), test: false,
      currentSubtotalLineItemsQuantity: 1, lineItems: { nodes: [] },
      refunds: refund > 0 ? [{ createdAt: refundedAt, note: null, totalRefundedSet: usd(refund), refundLineItems: { nodes: [] } }] : [],
      returns: { nodes: [] },
    })
  }
  // Skipped by every figure: a test order and a cancelled one.
  const skipped = (k: number, over: Partial<OrderNode>): OrderNode => ({ ...out[0]!, id: `gid://shopify/Order/${9_500_000_000 + n * 10 + k}`, name: `#F${n}-${k}`, refunds: [], updatedAt: out[0]!.processedAt, displayFinancialStatus: 'PAID', ...over })
  if (n % 4 === 0) out.push(skipped(7, { test: true, totalPriceSet: usd(99_900) }))
  if (n % 5 === 0) out.push(skipped(8, { cancelledAt: `${date}T17:00:00Z`, totalPriceSet: usd(88_800) }))
  return out
}

/** Paid and not shipped in full, at fixed instants: the waiting figure is 3, the oldest placed 2026-09-20T09:30:00Z. */
const WAITING: { at: string; ful: string; fin: string }[] = [
  { at: '2026-09-20T09:30:00Z', ful: 'UNFULFILLED', fin: 'PAID' },
  { at: '2026-09-22T12:00:00Z', ful: 'PARTIALLY_FULFILLED', fin: 'PARTIALLY_REFUNDED' },
  { at: '2026-09-25T15:45:00Z', ful: 'ON_HOLD', fin: 'PAID' },
]

/** The store as of `nowMs`. `recordFiguresRefunds: false` leaves the refunds document out (that read is refused). */
export function figuresDataset(nowMs: number, recordFiguresRefunds = true): Dataset {
  const today = new Date(nowMs).toISOString().slice(0, 10)
  const orders: OrderNode[] = []
  for (let d = -BACK; d <= AHEAD; d++) orders.push(...ordersOn(new Date(Date.parse(`${today}T00:00:00Z`) + d * DAY).toISOString().slice(0, 10)))
  for (const [i, w] of WAITING.entries()) {
    orders.push({
      id: `gid://shopify/Order/${9_400_000_000 + i}`, name: `#W${i}`, processedAt: w.at, updatedAt: w.at, cancelledAt: null, displayFinancialStatus: w.fin,
      displayFulfillmentStatus: w.ful, returnStatus: 'NO_RETURN', currentTotalPriceSet: usd(5000), totalRefundedSet: usd(0), totalPriceSet: usd(5000), test: false,
      currentSubtotalLineItemsQuantity: 1, lineItems: { nodes: [] }, refunds: [], returns: { nodes: [] },
    })
  }
  const documentHashes = currentDocumentHashes()
  if (!recordFiguresRefunds) delete documentHashes.FiguresRefundsPage
  return { v: 1, apiVersion: SHOPIFY_API_VERSION, recordedOn: today, documentHashes, currency: 'USD', orders, products: [] }
}
