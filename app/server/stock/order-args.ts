// A purchase order filled in from what's known about each product, before anyone is asked to approve it. Apart from making
// one (orders.ts), so the egress, which only asks, never loads the spreadsheet library.
import { OWN_OPERATION } from '../../shared/packs/installed.ts'
import { daysBetween, orderName, plusDays } from '../../shared/reorder.ts'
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

/** Where the agent asks from, when it does: its chat, its turn and the tool call. */
export interface AskedFrom { chatId: string; turnId: string; toolUseId: string }

/**
 * Why `args` can't be asked for while another order with one of its products waits for its answer, or was approved and isn't
 * made yet: a second one would buy the same need twice. Looked for in every task, since low stock and sold out are fixed in
 * tasks of their own; only this task's own waiting order is named, for the agent to take back. The same call again, or the
 * same order asked for again in its task, is left to the outbox, which answers with its card. Null: nothing in the way.
 */
async function alreadyAsked(db: D1Database, args: PurchaseOrderArgs, from: AskedFrom | null, nowMs: number): Promise<string | null> {
  const { results } = await db.prepare(
    "SELECT id, chat_id, tool_use_id, state, args_json FROM outbox_actions WHERE operation = ? AND (state IN ('approved', 'sending') OR (state = 'waiting' AND expires_at_ms > ?))",
  ).bind(OWN_OPERATION, nowMs).all<Pick<OutboxActionRow, 'id' | 'chat_id' | 'tool_use_id' | 'state' | 'args_json'>>()
  const others = results.flatMap(r => {
    const order = PurchaseOrderArgsSchema.parse(JSON.parse(r.args_json))
    const here = r.chat_id === from?.chatId
    if (here && (r.tool_use_id === from.toolUseId || (r.state === 'waiting' && JSON.stringify(order) === JSON.stringify(args)))) return []
    const ids = new Set(order.lines.map(l => l.variantId))
    const titles = args.lines.filter(l => ids.has(l.variantId)).map(l => l.title)
    return titles.length === 0 ? [] : [{ id: r.id, titles, own: here && r.state === 'waiting' }]
  })
  const elsewhere = [...new Set(others.filter(o => !o.own).flatMap(o => o.titles))]
  if (elsewhere.length > 0) {
    const them = elsewhere.length === 1 ? 'it' : 'them'
    return `Nothing was asked: an order for ${listed(elsewhere)} is already waiting to be approved, so another would buy ${them} twice. Leave ${them} off this order, and tell the person.`
  }
  const own = others[0]
  return own === undefined ? null
    : `Nothing was asked: an order for ${listed(own.titles)} already waits for an answer in this task (approval_id: ${own.id}). To change it, take it back with approval_withdraw, then make the order again with the change.`
}

/**
 * Why `args` can't be asked for from a plan read before an open order with one of its products was made: the plan doesn't
 * count that order, so it asks for the same need again. The plan's time is the chat's last supply_get, or with none the
 * turn's first tool call. A top-up goes through from a plan read since. The call that made the order gets its own card.
 */
async function madeSincePlan(db: D1Database, args: PurchaseOrderArgs, from: AskedFrom): Promise<string | null> {
  const { results } = await db.prepare(
    `SELECT o.number, l.variant_id FROM purchase_orders o JOIN purchase_order_lines l ON l.order_number = o.number LEFT JOIN outbox_actions a ON a.id = o.action_id
      WHERE o.closed_at_ms IS NULL AND l.variant_id IN (SELECT value FROM json_each(?1)) AND (a.id IS NULL OR a.chat_id <> ?2 OR a.tool_use_id IS NOT ?3)
        AND o.created_at_ms >= COALESCE((SELECT MAX(at_ms) FROM tool_calls WHERE chat_id = ?2 AND tool = 'mcp__inhouse__supply_get' AND hook = 'PreToolUse' AND decision = 'allow'), (SELECT MIN(at_ms) FROM tool_calls WHERE turn_id = ?4))
      ORDER BY o.number`,
  ).bind(JSON.stringify(args.lines.map(l => l.variantId)), from.chatId, from.toolUseId, from.turnId).all<{ number: number; variant_id: string }>()
  if (results.length === 0) return null
  const made = [...new Set(results.map(r => orderName(r.number)))]
  const titles = args.lines.filter(l => results.some(r => r.variant_id === l.variantId)).map(l => l.title)
  return `Nothing was asked: ${listed(made)} for ${listed(titles)} ${made.length === 1 ? 'was' : 'were'} made after this plan was read, so ${made.length === 1 ? 'it' : 'they'} may cover the same need. Read supply_get again and order what is still short, or what the person still wants on top of it.`
}

/** The whole order for the products and quantities the agent gave, or what is missing to make it. Nothing is guessed. */
export async function orderArgs(db: D1Database, raw: Record<string, unknown>, nowMs: number, from: AskedFrom | null = null): Promise<{ args: PurchaseOrderArgs } | { why: string }> {
  const input = PurchaseOrderInputSchema.safeParse(raw)
  if (!input.success) return { why: invalidArgsText(input.error.issues) ?? 'Those details aren’t valid, so nothing was asked.' }
  const tz = await brandZone(db)
  const read = await newestStockRead(db, tz, input.data.lines.map(l => l.variant_id))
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
  const why = await alreadyAsked(db, args.data, from, nowMs) ?? (from === null ? null : await madeSincePlan(db, args.data, from))
  return why === null ? { args: args.data } : { why }
}
