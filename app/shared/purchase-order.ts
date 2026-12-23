// A purchase order's sum and words, shared by the server that makes it, the card that shows it and the demo. Pure and with
// no schema. Inhouse contacts no supplier: the order is a record and a file, and every line here says so.
import { count, orderName, units } from './reorder.ts'
import type { CardWords } from './reorder.ts'

/** `unitCost` in the currency's minor units; `expectedOn` the local day (YYYY-MM-DD) the stock should arrive. */
export interface PurchaseOrder { supplier: string; currency: string; expectedOn: string; lines: readonly { sku: string | null; title: string; quantity: number; unitCost: number }[] }

export const orderTotal = (o: Pick<PurchaseOrder, 'lines'>): number => o.lines.reduce((sum, l) => sum + l.quantity * l.unitCost, 0)
export const orderUnits = (o: Pick<PurchaseOrder, 'lines'>): number => o.lines.reduce((sum, l) => sum + l.quantity, 0)

export const NOT_SENT = 'Nothing is sent to the supplier.'
export const WHAT_YOU_GET = 'You get the file and a message to send.'

/** The card's title, and its lines for every place that shows an action as text. */
export function orderCard(o: PurchaseOrder, say: CardWords): { title: string; lines: string[] } {
  const money = (minor: number) => say.money({ minor, currency: o.currency })
  return {
    title: `Order ${units(orderUnits(o))} from ${o.supplier}`,
    lines: [
      ...o.lines.map(l => `${count(l.quantity)} × ${l.title}${l.sku === null ? '' : ` (${l.sku})`}, ${money(l.unitCost)} each, ${money(l.quantity * l.unitCost)}`),
      `Total: ${money(orderTotal(o))}`, `Expected: ${say.day(o.expectedOn)}`, `${NOT_SENT} ${WHAT_YOU_GET}`,
    ],
  }
}

/** What the card says once it's made. */
export const orderReady = (number: number, supplier: string): string => `${orderName(number)} is ready. Nothing was sent to ${[...supplier].slice(0, 120).join('')}.`
