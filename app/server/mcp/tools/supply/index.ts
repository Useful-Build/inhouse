// The supply tools: `supply_get` reads the reorder plan (every product that sold lately, its supply facts, and when to
// order how many, all worked out in code), and `supply_save` keeps what a person said about buying products. Any member's
// or Admin's chat may do both; a routine's own run (`m_system`) only reads, since a fact must be somebody's word.
import { z } from 'zod'
import { SUPPLY_FACTS, daysBetween, lineOf, orderFirst, orderName } from '../../../../shared/reorder.ts'
import type { SupplyFact } from '../../../../shared/reorder.ts'
import { currencyDigits } from '../../../../shared/currency-digits.ts'
import type { Money } from '../../../../shared/contract/common.ts'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { closeOrder } from '../../../stock/on-order.ts'
import { checkDay, newestStockRead } from '../../../stock/plan.ts'
import type { StockedVariant } from '../../../stock/plan.ts'
import { saveSupply } from '../../../stock/supply.ts'
import type { ReplacedFact } from '../../../stock/supply.ts'
import { nameFlags, nameShown } from '../../../people/fold.ts'
import { brandZone } from '../../../today/result.ts'
import { openRules } from '../../../today/rules-store.ts'
import type { PinnedRule } from '../../../today/rules.ts'
import { answer, refusal, tool } from '../../server/tool.ts'
import type { InhouseToolName, ToolHandler } from '../../server/tool.ts'

export const NEEDS_PERSON_TEXT = "Not saved: a supply fact is a person's word, so a routine can't save one. Say in the summary which facts are missing instead."
export const NOT_READ_TEXT = "Inhouse hasn't read this store's sales and stock in full yet. The store check does it: try again after the next one, and don't work the plan out yourself."

const SAVE_MAX = 200
const GET_MAX = 100
/** The most products one save's answer lists under the values it replaced. */
const REPLACED_MAX = 200

const supplierName = z.string().trim().min(1).max(120).refine(s => !/[\p{Cc}<>]/u.test(s), 'a plain name on one line')
const facts = {
  supplier: supplierName.describe('Who it is bought from.').optional(),
  delivery_days: z.number().int().min(1).max(365).describe('Whole days from placing an order to the stock arriving.').optional(),
  min_order: z.number().int().min(1).max(1_000_000).describe('The fewest units of it the supplier takes in one order; 1 when the person says there is no minimum.').optional(),
  pack_size: z.number().int().min(1).max(1_000_000).describe('Units in a pack; 1 when the person says it is sold singly.').optional(),
  unit_cost: z.strictObject({
    amount: z.string().max(20).describe('The price of one unit as plain digits, such as "38.50".'),
    currency: z.string().regex(/^[A-Z]{3}$/).describe("The price's own currency, such as USD. Only the shop's currency is taken: never convert."),
  }).optional(),
  clear: z.array(z.enum(SUPPLY_FACTS)).min(1).max(SUPPLY_FACTS.length).refine(c => new Set(c).size === c.length, 'name each fact to clear once')
    .describe("Saved facts to take back, when the person says one is wrong: Shopify's own supplier or unit cost counts again, and any other fact is not known.").optional(),
}
const hasFact = (o: object): boolean => [...SUPPLY_FACTS, 'clear'].some(f => (o as Record<string, unknown>)[f] !== undefined)

const Item = z.strictObject({ sku: z.string().trim().min(1).max(200).optional(), variant_id: z.string().max(80).describe("Shopify's id, for a product with no SKU or one it shares.").optional(), ...facts })
  .refine(i => (i.sku === undefined) !== (i.variant_id === undefined), 'name each product by `sku` or by `variant_id`, not both')
  .refine(hasFact, 'give at least one fact for each product')
const WholeSupplier = z.strictObject({ name: supplierName.describe("The supplier's name as supply_get shows it."), ...facts }).refine(hasFact, 'give at least one fact for the supplier')

/** A stored amount as the plain digits `supply_save` takes. */
function amountOf({ minor, currency }: Money): { amount: string; currency: string } {
  const digits = currencyDigits(currency) ?? 0
  const s = String(minor).padStart(digits + 1, '0')
  return { amount: digits === 0 ? s : `${s.slice(0, -digits)}.${s.slice(-digits)}`, currency }
}

const at = (ms: number): string => new Date(ms).toISOString()

/** Who gave a product's saved facts and when: the facts one save gave are one entry. */
function savedBy(saved: StockedVariant['saved']) {
  const groups = new Map<string, { facts: SupplyFact[]; by: string; at: string }>()
  for (const f of SUPPLY_FACTS) {
    const s = saved[f]
    if (s === undefined) continue
    const key = `${s.atMs} ${s.by}`
    const g = groups.get(key) ?? { facts: [], by: s.by, at: at(s.atMs) }
    g.facts.push(f)
    groups.set(key, g)
  }
  return [...groups.values()]
}

/** The replaced values, alike ones together: the fewest products first, so a product's own terms come before a whole supplier's. */
function replacedOf(replaced: readonly ReplacedFact[]) {
  const alike = new Map<string, ReplacedFact[]>()
  for (const r of replaced) {
    const key = JSON.stringify([r.fact, r.was, r.by, r.atMs])
    const group = alike.get(key)
    if (group === undefined) alike.set(key, [r])
    else group.push(r)
  }
  let room = REPLACED_MAX
  return [...alike.values()].sort((x, y) => x.length - y.length).flatMap(group => {
    const products = group.slice(0, room).map(r => ({ variant_id: r.variantId, sku: r.sku, title: r.title }))
    room -= products.length
    const { fact, was, by, atMs } = group[0]!
    return products.length === 0 ? [] : [{ fact, was: fact === 'unit_cost' ? amountOf(was as Money) : was, by, at: at(atMs), products, products_total: group.length }]
  })
}

/** The names behind these member ids, each only when it's one the agent may be shown (as member_find). */
async function peopleOf(db: D1Database, ids: Iterable<string>): Promise<Record<string, string>> {
  const { results } = await db.prepare('SELECT id, name FROM members WHERE id IN (SELECT value FROM json_each(?)) AND name IS NOT NULL AND pseudonymised_at_ms IS NULL')
    .bind(JSON.stringify([...new Set(ids)])).all<{ id: string; name: string }>()
  return Object.fromEntries(results.filter(m => nameShown(m.name) && nameFlags(m.name).length === 0).map(m => [m.id, m.name]))
}

/**
 * The words of the team's rule that leaves this product off its stock card: low stock's, or sold out's at exactly none left.
 * An oversold product has a card of another kind, whose rules (a preorder) say nothing about buying more, so none holds it back.
 */
function teamRuleOf(v: StockedVariant, rules: readonly PinnedRule[]): string | undefined {
  const { available } = v.stock
  if (v.sku === null || available < 0) return undefined
  const kind = available > 0 ? 'low-stock' : 'out-of-stock'
  return rules.find(r => r.kind === kind && r.skus.includes(v.sku!.trim()))?.words
}

function rowOf(today: string, v: StockedVariant, rules: readonly PinnedRule[]) {
  const { supplier, deliveryDays, minOrder, packSize, unitCost } = v.supply
  const teamRule = teamRuleOf(v, rules)
  const known = { supplier, delivery_days: deliveryDays, min_order: minOrder, pack_size: packSize, unit_cost: unitCost && amountOf(unitCost) } satisfies Record<SupplyFact, unknown>
  const facts = {
    variant_id: v.variantId, sku: v.sku, title: v.title, ...known, missing: SUPPLY_FACTS.filter(f => known[f] === null),
    from_shopify: SUPPLY_FACTS.filter(f => known[f] !== null && v.saved[f] === undefined), saved_by: savedBy(v.saved), sold_14_days: v.stock.sold, ...(v.stock.days === undefined ? {} : { days_on_sale: v.stock.days }),
    ...(teamRule === undefined ? {} : { team_rule: teamRule }),
  }
  if (v.stock.sold === 0) return { ...facts, pace: null, stock_read_at: at(v.readAtMs), stock_tracked: v.tracked }
  const { line, due } = lineOf(today, v)
  return {
    ...facts,
    // A product whose stock Shopify doesn't count has none to run out, so there is no plan for it.
    ...(v.tracked ? {
      available: v.stock.available, on_its_way: line.onWay, days_left: line.daysLeft, runs_out: line.runOut,
      order_by: line.orderBy, order_quantity: line.quantity, order_cost: line.cost && amountOf(line.cost), time_to_order: due,
      ...(line.paceLow ? { pace_may_be_low: true } : {}),
      ...(line.overdue === undefined ? {} : { overdue_order: { order: orderName(line.overdue.order), expected_on: line.overdue.expectedOn } }),
    } : { stock_tracked: false }),
  }
}

export const handlers: Partial<Record<InhouseToolName, ToolHandler>> = {
  supply_get: tool({
    input: z.strictObject({
      skus: z.array(z.string().trim().min(1).max(200)).min(1).max(GET_MAX).describe('Only these products.').optional(),
      supplier: z.string().trim().min(1).max(120).describe('Only the products bought from this supplier.').optional(),
      limit: z.number().int().min(1).max(GET_MAX).describe(`How many products to return, at most ${GET_MAX}; 50 when left out.`).optional(),
      skip: z.number().int().min(0).max(1_000_000).describe('How many products to pass over, to read on: the `next_skip` of the answer before.').optional(),
    }),
    async call(a, scope, deps) {
      const tz = await brandZone(deps.db)
      const [read, rules] = await Promise.all([newestStockRead(deps.db, tz, a.skus || a.supplier ? 'all' : undefined), openRules(deps.db)])
      if (read === null) return refusal('not_read', NOT_READ_TEXT)
      const same = (x: string | null, y: string) => x !== null && x.trim().toLowerCase() === y.toLowerCase()
      const found = read.variants.filter(v => (a.skus === undefined || a.skus.some(s => same(v.sku, s))) && (a.supplier === undefined || same(v.supply.supplier, a.supplier)))
        .map(v => ({ v, plan: v.stock.sold === 0 ? null : lineOf(read.today, v) }))
        .sort((x, y) => x.plan === null || y.plan === null
          ? Number(x.plan === null) - Number(y.plan === null) || x.v.variantId.localeCompare(y.v.variantId)
          : Number(y.v.tracked) - Number(x.v.tracked) || Number(y.plan.due) - Number(x.plan.due) || orderFirst(x.plan.line, y.plan.line))
      const from = a.skip ?? 0
      const products = found.slice(from, from + (a.limit ?? (a.skus === undefined ? 50 : GET_MAX))).map(({ v }) => rowOf(read.today, v, rules))
      const next = from + products.length
      const more = products.length > 0 && next < found.length
      const unmatched = (a.skus ?? []).filter(s => !found.some(({ v }) => same(v.sku, s)))
      const notFound = unmatched.filter(s => !read.variants.some(v => same(v.sku, s)))
      const notFromSupplier = read.variants.filter(v => unmatched.some(s => same(v.sku, s))).map(v => ({ sku: v.sku, supplier: v.supply.supplier }))
      // The newest read may be days old: the store check was off, paused or refused since.
      const age = Math.max(0, daysBetween(read.today, checkDay(tz, scope.nowMs)))
      const text = (age === 0 ? '' : `This stock is ${age} ${age === 1 ? 'day' : 'days'} old: what sold or came in since isn't in it, and every date counts from ${read.today}. Say so when you give the plan. `)
        + `${products.length} of ${found.length} products, what's due first, as of ${read.today}. The dates, quantities and costs are worked out${age === 0 ? ': use them as they are' : ' from that day'}. A null fact isn't known, and neither is what depends on it: ask the person, never guess.`
        + (products.some(p => p.sold_14_days === 0) ? ' Products with no sales in 14 days have no pace or suggested quantity. Their last stock read may be older.' : '')
        + (products.some(p => 'pace_may_be_low' in p) ? " A product with pace_may_be_low went a day or more without a sale, as when it's sold out or not on sale yet, so it may sell faster than the plan says: tell the person, and agree with them how many before you order it." : '')
        + (more ? ` There are ${found.length - next} more: read on with \`skip\` ${next}.` : '')
        + (notFound.length === 0 ? '' : ` No product sold in that time with these SKUs: ${notFound.join(', ')}.`)
        + (notFromSupplier.length === 0 ? '' : ` These SKUs aren't known to come from ${a.supplier}: ${[...new Set(notFromSupplier.map(v => v.sku))].join(', ')}. \`not_from_supplier\` has the supplier of each, null when it isn't known.`)
        + (read.orders.some(o => o.lines.some(l => l.cameIn === null)) ? ' An open order line with no came_in can\'t be counted, since it overlaps another order of the product, was made on a later day than its stock was read or has no newer read: the person says when it came in, and you close it.' : '')
      const orders = read.orders.map(o => ({
        order: orderName(o.number), supplier: o.supplier, expected_on: o.expectedOn, lines: o.lines.map(l => ({ variant_id: l.variantId, quantity: l.quantity, ...(l.cameIn === null ? {} : { came_in: l.cameIn }) })),
      }))
      const people = await peopleOf(deps.db, products.flatMap(p => p.saved_by.map(s => s.by)))
      return answer(text, { as_of: read.today, total: found.length, products, people, ...(more ? { next_skip: next } : {}), ...(orders.length === 0 ? {} : { open_orders: orders }), ...(notFound.length === 0 ? {} : { not_found: notFound }), ...(notFromSupplier.length === 0 ? {} : { not_from_supplier: notFromSupplier }) })
    },
  }),
  supply_save: tool({
    input: z.strictObject({
      items: z.array(Item).min(1).max(SAVE_MAX).describe(`Up to ${SAVE_MAX} products, each with the facts the person gave for it.`).optional(),
      whole_supplier: WholeSupplier.describe('One set of facts for every product bought from this supplier now.').optional(),
    }).refine(a => (a.items === undefined) !== (a.whole_supplier === undefined), 'give `items` or `whole_supplier`, not both'),
    async call(a, scope, deps) {
      if (scope.memberId === SYSTEM_MEMBER_ID) return refusal('forbidden', NEEDS_PERSON_TEXT)
      let input: Parameters<typeof saveSupply>[1]
      if (a.whole_supplier === undefined) input = { items: a.items! }
      else { const { name, ...given } = a.whole_supplier; input = { supplier: name, facts: given } }
      const o = await saveSupply(deps.db, input, scope)
      if ('why' in o) return refusal('invalid', `Nothing was saved. ${o.why}`)
      const text = `Saved for ${o.saved} ${o.saved === 1 ? 'product' : 'products'}. Read the facts with supply_get by SKU or supplier. Only products with sales in the last 14 days have a reorder plan.`
      const total = o.replaced.length
      if (total === 0) return answer(text, { saved: o.saved })
      const replaced = replacedOf(o.replaced)
      const left = total - replaced.reduce((n, g) => n + g.products.length, 0)
      return answer(
        `${text} It replaced or cleared ${total} ${total === 1 ? 'value' : 'values'} saved before: \`replaced\` has each with whose it was and when, and saving it again puts it back.${left === 0 ? '' : ` ${left} of them aren't listed.`}`,
        { saved: o.saved, replaced_total: total, replaced, people: await peopleOf(deps.db, replaced.map(g => g.by)) },
      )
    },
  }),
  purchase_order_close: tool({
    input: z.strictObject({
      order: z.string().regex(/^PO-[1-9][0-9]{0,8}$/).describe('The order, such as PO-7.'),
      why: z.enum(['arrived', 'not_sent', 'cancelled']).describe('What the person said: its stock came in, they never sent it, or it was cancelled. Cancelled too when only part of it came and the rest never will.'),
    }),
    async call(a, scope, deps) {
      if (scope.memberId === SYSTEM_MEMBER_ID) return refusal('forbidden', "Not closed: only a person can say what became of an order, so a routine can't close one.")
      const number = Number(a.order.slice('PO-'.length))
      if (!(await closeOrder(deps.db, number, a.why, scope))) return refusal('not_found', `Nothing was changed: ${a.order} isn't an open order. supply_get lists the open ones.`)
      return answer(`${a.order} is closed. Its units no longer count as on their way, and the next store check works out what to order without them.`, { order: a.order, why: a.why })
    },
  }),
}
