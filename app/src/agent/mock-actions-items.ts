// The items of the demo's batches and an order's detail row, in the server's words.
import type { ActionCard, ActionItem } from './types'
import { raw, type RawBatch } from './mock-actions-raw'

/** A demo item, with the records and units the totals count (as the server's item rows hold them). */
export type Item = ActionItem & { records: number; units: number }
/** A batch's items in the server's words for its operation (operations/shopify-order-tags.ts, shopify-inventory.ts). */
export function itemsOf(b: RawBatch): { items: Item[]; heads?: { ref: string; change: string; amount: string } } {
  if (b.kind === 'tags') {
    // A tag batch is a plain list (no heads); a stock batch is a table.
    return {
      items: Array.from({ length: b.count }, (_, i) => {
        const order = b.firstOrder + i
        const [customer, total] = b.customers[i % b.customers.length]!
        return {
          n: i + 1, line: `Order ${order} (${raw.shop}): add “${b.tag}”`, row: { ref: `Order ${order}`, change: `add “${b.tag}”` },
          // What the store said about the order, as the real card's details (server/outbox/detail.ts): its name, customer and total.
          detail: orderDetail(order, customer, total),
          state: 'pending' as const, records: 1, units: 1,
        }
      }),
    }
  }
  return {
    heads: { ref: 'Item', change: 'Where and why', amount: 'Stock' },
    items: b.quantities.map((q, i) => {
      const item = b.firstItem + i
      return {
        n: i + 1, line: `Item ${item} at location ${b.location} (${raw.shop}): +${q} (${b.reason})`,
        row: { ref: `Item ${item}`, change: `Location ${b.location} · ${b.reason}`, amount: `+${q}` }, state: 'pending' as const, records: 1, units: q,
      }
    }),
  }
}

/** "$1,208.00": a demo amount as the server words it (detail.ts `amountWords`), its digits grouped by hand. */
function usd(amount: string): string {
  const [whole, cents = '00'] = amount.split('.')
  return `$${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents.padEnd(2, '0')}`
}
/** One order's detail row, as the real card carries it: its name, customer and total. */
export const orderDetail = (order: number, customer: string, amount: string): NonNullable<ActionCard['detail']> =>
  ({ rows: [{ ref: `Order ${order}`, order: `#${order}`, customer, amount: usd(amount), currency: 'USD' }] })
