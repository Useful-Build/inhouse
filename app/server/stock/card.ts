// The low stock card, made in code at a store check's end from what the `stock-reads` task stored for it. The model
// never reports this kind.
import { SEVERITIES } from '../../shared/contract/today-kinds.ts'
import type { TodayItem } from '../../shared/contract/today.ts'
import { lineOf, reorderCard, reorderOf } from '../../shared/reorder.ts'
import type { LeftOutCount } from '../../shared/contract/today-reasons.ts'
import { brandZone } from '../today/result.ts'
import { skusLeftOut } from '../today/rules.ts'
import type { PinnedRule } from '../today/rules.ts'
import { closeArrived } from './on-order.ts'
import { checkDay, stockRead } from './plan.ts'
import type { StockRead } from './plan.ts'
import { WORDS } from './words.ts'

export const LOW_STOCK = 'low-stock'
export const [AMBER, RED] = SEVERITIES

type LowStock = Omit<TodayItem, 'id' | 'foundAt' | 'routineRun' | 'escalated' | 'redAtMs'>

const canRunOut = (v: StockRead['variants'][number]) => v.tracked && v.stock.available > 0

/**
 * The read without the variants to order that one of the team's rules names by SKU, and what each rule took out: how many, and
 * the severity a card of only those would have had. A variant with no SKU is never matched.
 */
export function heldToStockRules(read: StockRead, rules: readonly PinnedRule[]): { read: StockRead; leftOut: LeftOutCount[] } {
  const skuOf = (v: StockRead['variants'][number]) => v.sku?.trim() ?? ''
  const due = read.variants.filter(v => canRunOut(v) && skuOf(v) !== '').map(v => ({ sku: skuOf(v), ...lineOf(read.today, v) })).filter(l => l.due)
  const out = skusLeftOut(rules, LOW_STOCK, due.map(l => l.sku))
  const gone = new Set(out.flatMap(o => o.skus))
  return {
    read: { ...read, variants: read.variants.filter(v => !gone.has(skuOf(v))) },
    leftOut: out.map(({ rule, skus }) => {
      const lines = due.filter(l => skus.includes(l.sku))
      return { rule, kind: LOW_STOCK, count: lines.length, sev: lines.some(l => l.late) ? RED : AMBER }
    }),
  }
}

/**
 * The card for the variants whose time to order has come, or null when there's none. It leads with the one to order
 * first and is red when any of them runs out before a delivery ordered today could land. A variant already sold out or
 * oversold has a card of its own kind, so it isn't on this one; one whose stock Shopify doesn't track has none to run out.
 */
export function lowStockCard(read: StockRead): LowStock | null {
  const plan = reorderOf(read.today, read.variants.filter(canRunOut))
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

/**
 * The card this check's own stock reads give under the rules it was made with (or none), once the orders
 * the reads show have come in are closed; or `unread` when they didn't finish.
 */
export async function checkLowStock(db: D1Database, claimedAtMs: number, rules: readonly PinnedRule[]): Promise<{ card: LowStock | null; leftOut: LeftOutCount[] } | 'unread'> {
  const tz = await brandZone(db)
  const read = await stockRead(db, tz, checkDay(tz, claimedAtMs), claimedAtMs)
  if (read === null) return 'unread'
  await closeArrived(db, read.orders, claimedAtMs)
  const held = heldToStockRules(read, rules)
  return { card: lowStockCard(held.read), leftOut: held.leftOut }
}
