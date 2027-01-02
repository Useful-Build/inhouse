// A purchase order on its card: every product with its units and cost, the total and the day it's expected; once the card is
// answered, the same in one line. The card (`limit`) shows the first products and its panel all of them; the total is
// always the whole order's.
import { deliveryText, NOT_SENT, orderTotal, orderUnits, WHAT_YOU_GET } from '../../../shared/purchase-order'
import { plusDays } from '../../../shared/reorder'
import type { ActionCard } from '../../agent/types'
import { cardWords, daysUntil, fmtCount, fmtMoney, fmtWeekday } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import type { RowView } from './item-detail'

type Order = NonNullable<ActionCard['purchaseOrder']>
/** The most products the card itself shows; the rest sit behind "Show N more". */
export const ORDER_ROWS = 10

/** A local day as "Mon, Nov 30": it has no zone, so none moves it. */
const dayOf = (date: string) => fmtWeekday(`${date}T00:00Z`, { ...display(), timeZone: 'UTC' })
function awayText(date: string): string {
  const days = daysUntil(date, nowOf(), display())
  return days < 0 ? ', already passed' : days === 0 ? ', today' : days === 1 ? ', tomorrow' : `, ${fmtCount(days, display())} days from today`
}

/** When a waiting order should arrive. Delivery days count from the approval, so the day moves on while the card waits. */
function expectedText({ expectedOn, deliveryDays }: Order): string {
  if (deliveryDays === undefined) return `${dayOf(expectedOn)}${awayText(expectedOn)}`
  return `${dayOf(plusDays(expectedOn, deliveryDays - daysUntil(expectedOn, nowOf(), display())))}, if approved today`
}

/**
 * An answered order in one line: "3 items, $34,470, expected Mon, Nov 30". One whose day the approval set says how long
 * after it instead: the day itself is in what became of it.
 */
export function OrderLine({ order }: { order: Order }) {
  const n = order.lines.length
  return (
    <p className="m-0 mt-2 text-approval-row text-muted-foreground tabular-nums" data-order-line>
      {`${fmtCount(n, display())} ${n === 1 ? 'item' : 'items'}, ${cardWords(display()).money({ minor: orderTotal(order), currency: order.currency })}, expected ${order.deliveryDays === undefined ? dayOf(order.expectedOn) : `${deliveryText(order.deliveryDays)} after approval`}`}
    </p>
  )
}

/** An order's products as rows, and under them what it comes to and when it should arrive: as its table says them, for a card of one height. */
export function orderRows(order: Order): RowView[] {
  const d = display()
  const money = (minor: number) => fmtMoney({ minor, currency: order.currency }, d, { cents: 'always' })
  return order.lines.map(l => ({ ref: '', main: l.title, sub: `${l.sku === null ? '' : `${l.sku}, `}${fmtCount(l.quantity, d)} at ${money(l.unitCost)}`, amount: money(l.quantity * l.unitCost) }))
}
export const orderFacts = (order: Order): string =>
  `Total ${fmtMoney({ minor: orderTotal(order), currency: order.currency }, display(), { cents: 'always' })} for ${fmtCount(orderUnits(order), display())} units. Expected ${expectedText(order)}.`

const HEAD = 'pt-1 pb-1.5 font-medium'
export function OrderRows({ order, limit }: { order: Order; limit?: number }) {
  const d = display()
  const money = (minor: number) => fmtMoney({ minor, currency: order.currency }, d, { cents: 'always' })
  return (
    <div className="text-approval-row text-foreground-2" data-order-rows>
      <table className="mt-2 w-full border-collapse">
        <thead>
          <tr className="border-b border-divider text-left text-approval-small text-muted-foreground">
            <th scope="col" className={`${HEAD} pr-3`}>Item</th>
            <th scope="col" className={`${HEAD} pr-3 text-right`}>Units</th>
            <th scope="col" className={`${HEAD} pr-3 text-right`}>Each</th>
            <th scope="col" className={`${HEAD} text-right`}>Cost</th>
          </tr>
        </thead>
        <tbody>
          {order.lines.slice(0, limit).map((l, i) => (
            <tr key={i} className="border-b border-divider align-baseline">
              <td className="py-2 pr-3 leading-body wrap-anywhere">{l.title}{l.sku !== null && <div className="mt-px font-mono text-xs text-muted-foreground">{l.sku}</div>}</td>
              <td className="py-2 pr-3 text-right whitespace-nowrap tabular-nums">{fmtCount(l.quantity, d)}</td>
              <td className="py-2 pr-3 text-right whitespace-nowrap tabular-nums">{money(l.unitCost)}</td>
              <td className="py-2 text-right whitespace-nowrap tabular-nums">{money(l.quantity * l.unitCost)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="align-baseline font-semibold text-foreground">
            <th scope="row" className="py-2.5 pr-3 text-left">Total</th>
            <td className="py-2.5 pr-3 text-right whitespace-nowrap tabular-nums">{fmtCount(orderUnits(order), d)}</td>
            <td />
            <td className="py-2.5 text-right whitespace-nowrap tabular-nums">{money(orderTotal(order))}</td>
          </tr>
        </tfoot>
      </table>
      <dl className="m-0 flex gap-x-3 border-t border-divider py-2" data-order-expected>
        <dt className="flex-1 text-approval-meta text-muted-foreground">Expected</dt><dd className="m-0">{expectedText(order)}</dd>
      </dl>
      {/* The answers' caption says it to the eye only. */}
      <p className="sr-only">{NOT_SENT} {WHAT_YOU_GET}</p>
    </div>
  )
}
