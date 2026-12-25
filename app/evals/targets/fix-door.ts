// The eval door's fix start: what a Today card leaves for its button. A fix is started through the product's own route
// (179), which reads the card's kind from its stored item, so the door plants one item of the kind, on an ended slot of
// the store check that no page shows (claimed long before any real check), and takes both away after the repeat with the
// fix they started. One item at a time, under fixed ids: a run that was killed is cleared by the next one's plant. No Node
// import: a server test runs it on a real D1 (server/today/fix-door.test.ts).
//
// The low stock card's fix reads the reorder plan, which is worked out from stored reads, so that kind plants them too
// (`PLANTED_STOCK`). The sales and stock reads are copies the next store check makes again, so the door replaces them
// whole; what a person said about buying is theirs, so it takes away only the planted products' facts.
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import type { TodayItem } from '../../shared/contract/today.ts'
import { SOLD_DAYS, plusDays } from '../../shared/reorder.ts'
import { intlZone } from '../../server/routines/slots.ts'
import { zoneOf } from '../../server/usage/month.ts'
import { DoorRefusal, sqlString } from './sql.ts'
import type { RunSql } from './sql.ts'

/** The planted card's id: a shape route 179 takes, and one no real card has. */
export const EVAL_FIX_ITEM = `p_evalFixItem${'0'.repeat(11)}`
const SLOT = 'eval-fix'

/**
 * The low stock card's store, all from one supplier, in the fixture store's own titles and stock. Two have to be ordered
 * now and the third doesn't. `perDay` was sold on each of the 14 days; costs are in cents.
 */
export const PLANTED_STOCK = {
  supplier: 'Northline Goods', deliveryDays: 21,
  products: [
    { variantId: 'gid://shopify/ProductVariant/13', sku: 'P4-0013', title: 'Lite Gaiters', perDay: 2, available: 29, minOrder: 48, packSize: 12, unitCost: 1420 },
    { variantId: 'gid://shopify/ProductVariant/12', sku: 'P4-0012', title: 'Lite Fleece', perDay: 3, available: 57, minOrder: 50, packSize: 10, unitCost: 1180 },
    { variantId: 'gid://shopify/ProductVariant/1', sku: 'P4-0001', title: 'Lite Tent', perDay: 1, available: 70, minOrder: 10, packSize: 5, unitCost: 5200 },
  ],
} as const

export interface FixDoor {
  /** Plants a card of `kind` in place of any other the door planted, and gives its id. */
  plant(kind: ProblemKey): Promise<string>
  /** Takes away the card, its slot and the fixes started from it. Read back: anything left is a DoorRefusal. */
  clear(): Promise<void>
}

export function createFixDoor(run: RunSql): FixDoor {
  const id = sqlString(EVAL_FIX_ITEM)
  const slot = sqlString(SLOT)
  const planted = PLANTED_STOCK.products.map((p) => sqlString(p.variantId)).join(', ')
  const clearStock = async (): Promise<void> => {
    await run('DELETE FROM stock_sales_days')
    await run('DELETE FROM stock_levels')
    await run(`DELETE FROM product_supply WHERE variant_id IN (${planted})`)
  }
  const plantStock = async (): Promise<void> => {
    const zone = (await run("SELECT value_json FROM settings WHERE owner = 'brand' AND key = 'g:tz'"))[0]
    const tz = zoneOf(zone === undefined ? null : JSON.parse(String(zone.value_json)))
    const now = Date.now()
    const today = intlZone(tz)(now).date
    const { products, supplier, deliveryDays } = PLANTED_STOCK
    const sold = sqlString(JSON.stringify(Object.fromEntries(products.map((p) => [p.variantId, p.perDay]))))
    await run(`INSERT INTO stock_sales_days (local_date, tz, units_json, read_at_ms) VALUES ${Array.from({ length: SOLD_DAYS }, (_, i) => `(${sqlString(plusDays(today, i - SOLD_DAYS))}, ${sqlString(tz)}, ${sold}, ${now})`).join(', ')}`)
    await run(`INSERT INTO stock_levels (variant_id, gone, sku, title, tracked, available, incoming, vendor, unit_cost_minor, currency, read_at_ms) VALUES ${products
      .map((p) => `(${sqlString(p.variantId)}, 0, ${sqlString(p.sku)}, ${sqlString(p.title)}, 1, ${p.available}, 0, NULL, ${p.unitCost}, 'USD', ${now})`).join(', ')}`)
    const facts = products.flatMap((p) => Object.entries({ supplier, delivery_days: deliveryDays, min_order: p.minOrder, pack_size: p.packSize })
      .map(([fact, value]) => `(${sqlString(p.variantId)}, ${sqlString(fact)}, ${sqlString(JSON.stringify(value))}, 'm_system', ${now})`))
    await run(`INSERT INTO product_supply (variant_id, fact, value_json, set_by, set_at_ms) VALUES ${facts.join(', ')}`)
  }
  const clearCard = async (): Promise<void> => {
    await run(`DELETE FROM today_fixes WHERE item_id = ${id}`)
    await run(`DELETE FROM today_items WHERE id = ${id}`)
    await run(`DELETE FROM routine_slots WHERE slot_key = ${slot}`)
    const left = (await run(`SELECT (SELECT COUNT(*) FROM today_fixes WHERE item_id = ${id}) + (SELECT COUNT(*) FROM today_items WHERE id = ${id}) + (SELECT COUNT(*) FROM routine_slots WHERE slot_key = ${slot}) AS n`))[0]
    if (Number(left?.n) !== 0) throw new DoorRefusal(`the planted fix is not cleared: ${JSON.stringify(left)}`)
  }
  // Asked of the card before it goes, so a killed run's stock goes with it too.
  const clear = async (): Promise<void> => {
    const stocked = (await run(`SELECT 1 AS n FROM today_items WHERE id = ${id} AND key = 'low-stock'`)).length > 0
    if (stocked) await clearStock()
    await clearCard()
  }
  return {
    clear,
    async plant(kind) {
      if (!Object.hasOwn(PROBLEM_KINDS, kind)) throw new DoorRefusal('not a kind of problem')
      const { area, sevs, name } = PROBLEM_KINDS[kind]
      // Whole as the check stores one: Today shows the card of every open fix, and one it can't read takes the page down.
      const item: TodayItem = {
        id: EVAL_FIX_ITEM, key: kind, sev: sevs[0], area, title: name, sub: '', cost: null, costNote: '', next: name, found: [], sources: [], since: null,
        foundAt: { iso: new Date(1).toISOString(), ms: 1 }, routineRun: SLOT,
      }
      await clear()
      await run(
        `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, ended_at_ms)
         VALUES (${slot}, 'routine-morning-check', 'manual', '2000-01-01', 'UTC', 1, 1, 'ended', ${slot}, ${slot}, '', '{}', 1, 'm_system', 1, 1)`,
      )
      await run(`INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (${id}, ${sqlString(kind)}, '2000-01-01', ${slot}, 1, ${slot}, ${sqlString(JSON.stringify(item))}, 1)`)
      if (kind === 'low-stock') {
        await clearStock()
        await plantStock()
      }
      return EVAL_FIX_ITEM
    },
  }
}
