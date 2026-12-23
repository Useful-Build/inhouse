// The low stock card, made in code at a store check's end from what the `stock-reads` task stored for it. The model
// never reports this kind.
import { SEVERITIES } from '../../shared/contract/today-kinds.ts'
import type { TodayItem } from '../../shared/contract/today.ts'
import { reorderCard, reorderOf } from '../../shared/reorder.ts'
import { brandZone } from '../today/result.ts'
import { closeArrived } from './on-order.ts'
import { checkDay, stockRead } from './plan.ts'
import type { StockRead } from './plan.ts'
import { WORDS } from './words.ts'

export const LOW_STOCK = 'low-stock'
const [AMBER, RED] = SEVERITIES

type LowStock = Omit<TodayItem, 'id' | 'foundAt' | 'routineRun' | 'escalated'>

/**
 * The card for the variants whose time to order has come, or null when there's none. It leads with the one to order
 * first and is red when any of them runs out before a delivery ordered today could land. A variant already sold out or
 * oversold has a card of its own kind, so it isn't on this one; one whose stock Shopify doesn't track has none to run out.
 */
export function lowStockCard(read: StockRead): LowStock | null {
  const plan = reorderOf(read.today, read.variants.filter(v => v.tracked && v.stock.available > 0))
  return plan === null ? null : { key: LOW_STOCK, sev: plan.late ? RED : AMBER, area: 'Stock', since: null, ...reorderCard(plan.reorder, WORDS), reorder: plan.reorder }
}

/**
 * The model's cards beside the low stock card on a list of at most `max`: a full one gives up its last amber card (its
 * last card when all are red), whose kind still holds.
 */
export function besideLowStock<T extends { key: string; sev: string }>(cards: readonly T[], max: number): { cards: T[]; over: T | null } {
  if (cards.length < max) return { cards: [...cards], over: null }
  const over = cards.findLast(c => c.sev === AMBER) ?? cards.at(-1)!
  return { cards: cards.filter(c => c !== over), over }
}

/** The card this check's own stock reads give (or none), once the orders they show have come in are closed; or `unread` when they didn't finish. */
export async function checkLowStock(db: D1Database, claimedAtMs: number): Promise<{ card: LowStock | null } | 'unread'> {
  const tz = await brandZone(db)
  const read = await stockRead(db, tz, checkDay(tz, claimedAtMs), claimedAtMs)
  if (read === null) return 'unread'
  await closeArrived(db, read.orders, claimedAtMs)
  return { card: lowStockCard(read) }
}
