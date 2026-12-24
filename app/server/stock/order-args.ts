// A purchase order filled in from what's known about each product, before anyone is asked to approve it. Apart from making
// one (orders.ts), so the egress, which only asks, never loads the spreadsheet library.
import { OWN_OPERATION } from '../../shared/packs/installed.ts'
import { daysBetween, plusDays } from '../../shared/reorder.ts'
import { invalidArgsText } from '../outbox/invalid-args-words.ts'
import { PurchaseOrderArgsSchema, PurchaseOrderInputSchema } from '../outbox/operations/purchase-order-create.ts'
import type { PurchaseOrderArgs } from '../outbox/operations/purchase-order-create.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { brandZone } from '../today/result.ts'
import { checkDay, newestStockRead } from './plan.ts'

const plain = (s: string) => s.trim().toLowerCase()
const listed = (names: readonly string[]) => names.slice(0, 10).join(', ') + (names.length > 10 ? ` and ${names.length - 10} more` : '')

/** The oldest stock read an order may be made from, in days: a store checked on weekdays only still orders on a Monday morning. */
const READ_DAYS_MAX = 3

/** Where the agent asks from, when it does: its chat and the tool call. */
export interface AskedFrom { chatId: string; toolUseId: string }

/**
 * The products of `args` on another order that waits for its answer, or was approved and isn't made yet: a second order
 * would buy the same need twice. Looked for in every task, since low stock and sold out are fixed in tasks of their own. The
 * same call again, or the same order asked for again in its task, is left to the outbox, which answers with its card.
 */
async function alreadyAsked(db: D1Database, args: PurchaseOrderArgs, from: AskedFrom | null, nowMs: number): Promise<string[]> {
  const { results } = await db.prepare(
    "SELECT chat_id, tool_use_id, state, args_json FROM outbox_actions WHERE operation = ? AND (state IN ('approved', 'sending') OR (state = 'waiting' AND expires_at_ms > ?))",
  ).bind(OWN_OPERATION, nowMs).all<Pick<OutboxActionRow, 'chat_id' | 'tool_use_id' | 'state' | 'args_json'>>()
  const asked = new Set(results.flatMap(r => {
    const order = PurchaseOrderArgsSchema.parse(JSON.parse(r.args_json))
    const itself = r.chat_id === from?.chatId && (r.tool_use_id === from.toolUseId || (r.state === 'waiting' && JSON.stringify(order) === JSON.stringify(args)))
    return itself ? [] : order.lines.map(l => l.variantId)
  }))
  return args.lines.filter(l => asked.has(l.variantId)).map(l => l.title)
}

/** The whole order for the products and quantities the agent gave, or what is missing to make it. Nothing is guessed. */
export async function orderArgs(db: D1Database, raw: Record<string, unknown>, nowMs: number, from: AskedFrom | null = null): Promise<{ args: PurchaseOrderArgs } | { why: string }> {
  const input = PurchaseOrderInputSchema.safeParse(raw)
  if (!input.success) return { why: invalidArgsText(input.error.issues) ?? 'Those details aren’t valid, so nothing was asked.' }
  const tz = await brandZone(db)
  const read = await newestStockRead(db, tz)
  if (read === null) return { why: "Inhouse hasn't read this store's stock in full yet, so nothing was asked. Try again after the next store check." }
  // Days count from the order, not from the stock read, which may be an earlier day's.
  const today = checkDay(tz, nowMs)
  if (read.today < plusDays(today, -READ_DAYS_MAX)) {
    return { why: `Nothing was asked: Inhouse last read this store's stock ${daysBetween(read.today, today)} days ago, too long ago to order from. The store check reads it: ask the person to run it, then make the order from a new supply_get.` }
  }
  const byId = new Map(read.variants.map(v => [v.variantId, v]))
  const lines = input.data.lines.map(l => ({ ...l, v: byId.get(l.variant_id) }))
  const strange = lines.filter(l => l.v === undefined).map(l => l.variant_id)
  if (strange.length > 0) return { why: `Nothing was asked: supply_get has no product with these ids: ${listed(strange)}.` }
  const known = lines.map(l => ({ quantity: l.quantity, v: l.v! }))
  const lacking = (what: string, of: typeof known) => ({ why: `Nothing was asked: ${what} for ${listed(of.map(l => l.v.title))}. Ask the person, save it with supply_save, then make the order.` })
  const noSupplier = known.filter(l => l.v.supply.supplier === null)
  if (noSupplier.length > 0) return lacking("there's no supplier", noSupplier)
  const noCost = known.filter(l => l.v.supply.unitCost === null)
  if (noCost.length > 0) return lacking("there's no unit cost", noCost)
  const suppliers = [...new Map(known.map(l => [plain(l.v.supply.supplier!), l.v.supply.supplier!])).values()]
  if (suppliers.length > 1) return { why: `Nothing was asked: these products come from ${suppliers.length} suppliers (${listed(suppliers)}). Make one order for each.` }
  const currencies = [...new Set(known.map(l => l.v.supply.unitCost!.currency))]
  if (currencies.length > 1) return { why: `Nothing was asked: these unit costs are in ${currencies.join(' and ')}. Ask the person for them in one currency and save them with supply_save.` }
  const noDays = known.filter(l => l.v.supply.deliveryDays === null)
  if (input.data.expected_on === undefined && noDays.length > 0) return lacking("there's no delivery time", noDays)
  // With no day named, the days count from the approval, which may come days after the ask (orders.ts).
  const deliveryDays = input.data.expected_on === undefined ? Math.max(...known.map(l => l.v.supply.deliveryDays!)) : undefined
  const expectedOn = input.data.expected_on ?? plusDays(today, deliveryDays!)
  if (expectedOn < today || expectedOn > plusDays(today, 365)) return { why: `Nothing was asked: ${expectedOn} isn't within the next year. Today is ${today}.` }
  const args = PurchaseOrderArgsSchema.safeParse({
    supplier: suppliers[0], currency: currencies[0], expectedOn, ...(deliveryDays === undefined ? {} : { deliveryDays }),
    lines: known.map(({ quantity, v }) => ({ variantId: v.variantId, sku: v.sku, title: v.title, quantity, unitCost: v.supply.unitCost!.minor })),
  })
  if (!args.success) return { why: invalidArgsText(args.error.issues) ?? 'That order can’t be made as it is, so nothing was asked.' }
  const asked = await alreadyAsked(db, args.data, from, nowMs)
  if (asked.length > 0) {
    const them = asked.length === 1 ? 'it' : 'them'
    return { why: `Nothing was asked: an order for ${listed(asked)} is already waiting to be approved, so another would buy ${them} twice. Leave ${them} off this order, and tell the person.` }
  }
  return { args: args.data }
}
