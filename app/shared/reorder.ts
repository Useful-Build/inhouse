// When to reorder a variant, and how many: the one sum behind Today's low stock card and the agent's plan. Pure, whole
// numbers only and no schema, so the server, the demo and the tests share it. A fact nobody saved is never filled in:
// what depends on it is null, and it's named in `missing`.
import type { Money } from './contract/common.ts'
import type { ProblemFact } from './contract/problem.ts'
import type { Reorder, ReorderLine } from './contract/reorder.ts'

/** The closed days the pace is read from, the days an order covers past its delivery, and the line without a delivery time. */
export const SOLD_DAYS = 14
export const COVER_DAYS = 30
export const LOW_DAYS = 7

/** What a person, or for the first and last Shopify, knows about buying a variant. */
export const SUPPLY_FACTS = ['supplier', 'delivery_days', 'min_order', 'pack_size', 'unit_cost'] as const
export type SupplyFact = (typeof SUPPLY_FACTS)[number]
export interface Supply { supplier: string | null; deliveryDays: number | null; minOrder: number | null; packSize: number | null; unitCost: Money | null }

/**
 * One variant's units: sold in the last `SOLD_DAYS` closed days, available, Shopify's incoming, and on our own open purchase orders.
 * `days`: how many of those days it could sell, when not all of them (it was sold out, or not made yet, on the rest).
 */
export interface StockFacts { sold: number; available: number; incoming: number; ordered: number; days?: number }

export type ReorderSum = Pick<ReorderLine, 'onWay' | 'daysLeft' | 'runOut' | 'orderBy' | 'need' | 'quantity' | 'cost' | 'missing'> & {
  /** Whether it is time: the order-by date has come, or with no delivery time, `LOW_DAYS` of stock or less. */
  due: boolean
  /** Its stock runs out before a delivery ordered today could land. */
  late: boolean
}

/** `date` (YYYY-MM-DD) plus calendar days: no clock change or year's end moves it. */
export const plusDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
/** The calendar days from one date to a later one. */
export const daysBetween = (from: string, to: string): number => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000

/** The ways to pick `k` of `n`. */
const waysToPick = (n: number, k: number): number => Array.from({ length: k }, (_, i) => i).reduce((ways, i) => (ways * (n - i)) / (i + 1), 1)
/**
 * Whether a variant's pace may read low because it was sold out, or not on sale yet, on some of its days: nobody records
 * that, so it's told from its sales. `soldOn`: whether it sold on each closed day, oldest first. True when none is left and the
 * last day had no sale, or when it went so many days in a row without one that a variant on sale throughout, selling on
 * as many days, would do so at most 1 time in 20. So a slow seller's quiet days aren't taken for days it couldn't sell.
 */
export function paceMayBeLow(soldOn: readonly boolean[], available: number): boolean {
  if (available <= 0 && soldOn.at(-1) === false) return true
  const sales = soldOn.filter(Boolean).length
  let gap = 0, run = 0
  for (const sold of soldOn) gap = Math.max(gap, run = sold ? 0 : run + 1)
  return 20 * (soldOn.length - gap + 1) * waysToPick(soldOn.length - gap, sales) <= waysToPick(soldOn.length, sales)
}

/** The whole days `units` last at the pace of `sold` in `over` days. */
export const daysAtPace = (units: number, sold: number, over: number): number => Math.max(0, Math.floor((units * over) / sold))

/** `today` is the brand's local date. A variant that sold nothing has no pace, so there's no sum to make: it throws. */
export function reorderSum(today: string, stock: StockFacts, supply: Supply): ReorderSum {
  if (stock.sold <= 0) throw new Error('reorderSum: nothing sold')
  const { deliveryDays, minOrder, packSize, unitCost } = supply
  // The larger of the two, never both: one delivery may be on both lists.
  const onWay = Math.max(stock.incoming, stock.ordered)
  const units = stock.available + onWay
  const over = stock.days ?? SOLD_DAYS
  const daysLeft = daysAtPace(units, stock.sold, over)
  const runOut = plusDays(today, daysLeft)
  const orderBy = deliveryDays === null ? null : plusDays(runOut, -deliveryDays)
  const need = deliveryDays === null ? null : Math.max(0, Math.ceil((stock.sold * (deliveryDays + COVER_DAYS)) / over) - units)
  const quantity = need === null || minOrder === null || packSize === null ? null : need === 0 ? 0 : Math.ceil(Math.max(need, minOrder) / packSize) * packSize
  const known: Record<SupplyFact, unknown> = { supplier: supply.supplier, delivery_days: deliveryDays, min_order: minOrder, pack_size: packSize, unit_cost: unitCost }
  return {
    onWay, daysLeft, runOut, orderBy, need, quantity,
    cost: quantity === null || unitCost === null ? null : { minor: quantity * unitCost.minor, currency: unitCost.currency },
    missing: SUPPLY_FACTS.filter(f => known[f] === null),
    due: orderBy === null ? units * over <= LOW_DAYS * stock.sold : orderBy <= today,
    late: orderBy !== null && orderBy < today,
  }
}

/** The one to order first: by the order-by date, then by what runs out first; one with no order-by date comes after those that have one. */
export const orderFirst = (a: Pick<ReorderLine, 'orderBy' | 'runOut' | 'variantId'>, b: Pick<ReorderLine, 'orderBy' | 'runOut' | 'variantId'>): number =>
  (a.orderBy === null ? 1 : 0) - (b.orderBy === null ? 1 : 0) || (a.orderBy ?? '').localeCompare(b.orderBy ?? '') || a.runOut.localeCompare(b.runOut) || a.variantId.localeCompare(b.variantId)

/** A variant that sold, as the plan reads it: its stock (read at `readAtMs`) and its supply facts. */
export interface StockedItem { variantId: string; sku: string | null; title: string; stock: StockFacts; supply: Supply; readAtMs: number; overdue?: NonNullable<ReorderLine['overdue']>; paceLow?: true }
/** One variant's line and whether it's time to order it. */
export function lineOf(today: string, { variantId, sku, title, stock, supply, overdue, paceLow }: StockedItem): { line: ReorderLine } & Pick<ReorderSum, 'due' | 'late'> {
  const { due, late, ...sum } = reorderSum(today, stock, supply)
  return { line: { variantId, sku, title, ...supply, sold: stock.sold, ...(stock.days === undefined ? {} : { days: stock.days }), available: stock.available, ...sum, ...(overdue === undefined ? {} : { overdue }), ...(paceLow === undefined ? {} : { paceLow }) }, due, late }
}

/** The most variants a card lists; its `total` counts the rest. */
export const REORDER_LINES_MAX = 20
/** What to reorder among `items`, the one to order first on top, and whether any runs out before a delivery could land. Null: nothing yet. */
export function reorderOf(today: string, items: readonly StockedItem[]): { reorder: Reorder; late: boolean } | null {
  const due = items.map(i => ({ ...lineOf(today, i), ms: i.readAtMs })).filter(i => i.due).sort((a, b) => orderFirst(a.line, b.line))
  if (due.length === 0) return null
  const { ms } = due[0]!
  return {
    reorder: { today, readAt: { iso: new Date(ms).toISOString(), ms }, soldDays: SOLD_DAYS, coverDays: COVER_DAYS, lines: due.slice(0, REORDER_LINES_MAX).map(i => i.line), total: due.length },
    late: due.some(i => i.late),
  }
}

/** A fact's name, as the card names one nobody saved ("Delivery days: Not known"). */
export const FACT_NAMES: Readonly<Record<SupplyFact, string>> = { supplier: 'Supplier', delivery_days: 'Delivery days', min_order: 'Minimum order', pack_size: 'Pack size', unit_cost: 'Unit cost' }
const NOT_KNOWN = 'Not known'

/** How the caller shows a local date ("Dec 28") and an amount ("$24,486", "$38.50"): the server's way, or the screen's. */
export interface CardWords { day(date: string): string; money(m: Money): string }

const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`)
export const count = (n: number): string => String(n).replace(/\B(?=(\d{3})+$)/g, ',')
export const units = (n: number): string => `${count(n)} ${n === 1 ? 'unit' : 'units'}`
const days = (n: number): string => `${count(n)} ${n === 1 ? 'day' : 'days'}`
/** The pace in units a day, to one decimal: words only, no sum reads it. */
const pace = (sold: number, over: number): string => { const [whole, tenth] = (sold / over).toFixed(1).split('.'); return `${count(Number(whole))}${tenth === '0' ? '' : `.${tenth}`}` }
/** The facts among `of` nobody saved, as one name ("Minimum order and pack size"); empty when all are known. */
const unknown = (line: ReorderLine, of: readonly SupplyFact[]): string =>
  of.filter(f => line.missing.includes(f)).map((f, i) => (i === 0 ? FACT_NAMES[f] : FACT_NAMES[f].toLowerCase())).join(' and ')

/** What the card's button does: prepare the order, or first give the fact an order can't go out without. */
export function reorderAction({ lines }: Reorder): string {
  const { missing } = lines[0]!
  const first = (['delivery_days', 'min_order', 'pack_size', 'supplier'] as const).find(f => missing.includes(f))
  return first === undefined ? 'Prepare the order' : `Add ${FACT_NAMES[first].toLowerCase()}`
}

/** An order-by day whose time has gone says so ("Nov 21, passed"): on its own it reads as a day still to come. */
const orderDay = (day: string, today: string, say: CardWords): string => `${say.day(day)}${day < today ? ', passed' : ''}`

/** The face's facts, and whether each is the one to look at: a date that has come, or a fact nobody saved. */
export function reorderFacts({ today, lines }: Reorder, say: CardWords): { label: string; value: string; warn: boolean }[] {
  const lead = lines[0]!
  const fact = (label: string, value: string, warn = false) => ({ label, value, warn })
  if (lead.orderBy === null || lead.need === null) {
    const over = lead.days ?? SOLD_DAYS
    return [fact('In stock', units(lead.available)), fact('Sells', lead.sold < over ? `${lead.sold} in ${days(over)}` : `${pace(lead.sold, over)} a day`), fact(FACT_NAMES.delivery_days, NOT_KNOWN, true)]
  }
  const by = fact('Order by', lead.orderBy === today ? `Today, ${say.day(today)}` : orderDay(lead.orderBy, today, say), lead.orderBy <= today)
  if (lead.quantity === null) return [by, fact('Short by', units(lead.need)), fact(unknown(lead, ['min_order', 'pack_size']), NOT_KNOWN, true)]
  return [by, fact('Order', units(lead.quantity)), lead.cost === null ? fact(FACT_NAMES.unit_cost, NOT_KNOWN, true) : fact('Cost', say.money(lead.cost))]
}

/** The face's facts as a problem carries them (`ProblemSchema.facts`): the one to look at is the bad news. */
export const problemFacts = (reorder: Reorder, say: CardWords): ProblemFact[] => reorderFacts(reorder, say).map(({ label, value, warn }) => ({ label, value, note: '', ...(warn ? { tone: 'bad' } : {}) }))

/** A purchase order's name, as the brand and its supplier know it. */
export const orderName = (number: number): string => `PO-${number}`

/** The days of stock left on `today`, under zero once the run-out day has gone: a card is read after the day its sum counts from. */
const leftOn = (l: ReorderLine, today: string): number => daysBetween(today, l.runOut)

function subOf({ today, lines, total }: Reorder, say: CardWords): string {
  const { supplier, deliveryDays, sold, onWay, overdue } = lines[0]!
  const over = lines[0]!.days ?? SOLD_DAYS
  const more = total > 1 ? ` ${count(total - 1)} other ${total === 2 ? 'item needs' : 'items need'} an order too.` : ''
  const out = overdue === undefined ? '' : `${orderName(overdue.order)} was due ${say.day(overdue.expectedOn)}. Tell me if it came in. `
  if (deliveryDays === null) {
    const sells = sold < over ? `It sold ${sold} in ${days(over)}` : `It sells ${pace(sold, over)} a day`
    // An order past its day may have come in or not, so with one there's no saying that nothing is on its way.
    const coming = onWay > 0 ? ` and ${units(onWay)} ${onWay === 1 ? 'is' : 'are'} on the way` : overdue === undefined ? ' and nothing is on its way' : ''
    return `${out}${sells}${coming}.${more}`
  }
  const takes = supplier === null ? `Delivery takes ${days(deliveryDays)}` : `${cut(supplier, 60)} takes ${days(deliveryDays)} to deliver`
  const gap = deliveryDays - leftOn(lines[0]!, today)
  return `${out}${takes}, so an order placed today lands ${gap > 0 ? `${days(gap)} after it runs out` : 'just in time'}.${more}`
}

function nextOf(lead: ReorderLine): string {
  const { supplier, missing } = lead
  if (missing.includes('delivery_days')) return `Tell me how many days ${supplier === null ? 'the supplier' : cut(supplier, 50)} takes to deliver, and I can say when to order and how much.`
  const sizes = unknown(lead, ['min_order', 'pack_size'])
  if (sizes !== '') return `Tell me the ${sizes.toLowerCase()}, and I can say how many to order.`
  if (supplier === null) return "Tell me who supplies it, and I'll prepare the order. You approve it first."
  return `I'll prepare the order and the message to ${cut(supplier, 60)}. You approve it first.`
}

/** One other variant that needs an order: its name, and when it does. */
const alsoRow = (l: ReorderLine, today: string, say: CardWords): [string, string] => [cut(l.title, 80), l.orderBy === null ? `${days(Math.max(0, leftOn(l, today)))} of stock left` : `Order by ${orderDay(l.orderBy, today, say)}`]

/**
 * The card's words, all from its lines: the same in the product and the demo. `number` is the lead's days of stock left.
 * The limits are the card's own (shared/contract/today.ts). `today`: the brand's local date the words are read on; the
 * sum's own day when the card is made.
 */
export function reorderCard(sum: Reorder, say: CardWords, today: string = sum.today) {
  const reorder = { ...sum, today }
  const { lines } = reorder
  const lead = lines[0]!
  const out = lead.runOut === today ? 'runs out today' : `${lead.runOut < today ? 'was due to run out' : 'runs out'} ${say.day(lead.runOut)}`
  return {
    title: `${cut(lead.title, 90)} ${out}`,
    sub: cut(subOf(reorder, say), 200),
    number: Math.max(0, leftOn(lead, today)),
    cost: null, costNote: '',
    next: cut(nextOf(lead), 140),
    found: [...reorderFacts(reorder, say).map(f => [f.label, f.value]), ...lines.slice(1, 4).map(l => alsoRow(l, today, say))],
    sources: lines.slice(0, 10).map(l => ({
      n: cut(l.sku || l.title, 40),
      text: cut(`${cut(l.title, 70)}: ${count(l.available)} available${l.onWay > 0 ? `, ${count(l.onWay)} on the way` : ''}, ${count(l.sold)} sold in ${SOLD_DAYS} days`, 160),
    })),
  }
}

/** One line of the sum on the card's back. `rule`: a line above it, where a part of the sum ends. */
export interface SumRow { label: string; value: string; note?: string; rule?: true; strong?: true; warn?: true }

/**
 * The card's back: the lead's sum, a line each in the order it's worked out. It stops at a fact nobody saved, and `stop`
 * says what can't be worked out without it. `also`: the other variants that need an order, as read on `today`; the sum
 * itself stays as counted on its own day.
 */
export function reorderSteps({ today: summedOn, lines, total }: Reorder, say: CardWords, today: string = summedOn): { rows: SumRow[]; stop: string | null; lasts: string; also: [string, string][]; more: number } {
  const lead = lines[0]!
  const { sold, available, onWay, daysLeft, deliveryDays, need, quantity, cost, unitCost, minOrder, packSize, supplier } = lead
  const over = lead.days ?? SOLD_DAYS
  const rows: SumRow[] = [{ label: 'Sells a day', value: pace(sold, over), note: over === SOLD_DAYS ? `${count(sold)} in ${SOLD_DAYS} days` : `${count(sold)} in the ${days(over)} it could sell` }]
  const answer = (stop: string | null) => ({
    rows, stop, lasts: `${units(available + onWay)} ${available + onWay === 1 ? 'lasts' : 'last'} ${days(daysLeft)} at that pace, to ${say.day(lead.runOut)}.${lead.paceLow ? ' It may sell faster: it went a day or more without a sale, as when it’s sold out or not on sale yet.' : ''}`,
    also: lines.slice(1).map(l => alsoRow(l, today, say)), more: total - lines.length,
  })
  const notKnown = (facts: readonly SupplyFact[], note?: string) => {
    for (const f of facts) if (lead.missing.includes(f)) rows.push({ label: FACT_NAMES[f], value: NOT_KNOWN, rule: true, warn: true, ...(note === undefined ? {} : { note }) })
  }
  if (deliveryDays === null || need === null) {
    rows.push({ label: 'In stock', value: count(available) }, { label: 'On its way', value: count(onWay) }, { label: 'Days of stock left', value: count(daysLeft), rule: true, strong: true })
    notKnown(['delivery_days'], supplier ?? undefined)
    return answer(`Without it I can't work out an order date, a quantity or a cost. I flag any item with ${LOW_DAYS} days of stock or less instead.`)
  }
  const cover = deliveryDays + COVER_DAYS
  // Rounded in words only when it isn't whole, so the line's own sum always comes out.
  const each = sold % over === 0 ? count(sold / over) : `${count(sold)} ÷ ${over}`
  rows.push(
    { label: 'Days to cover', value: count(cover), note: `${deliveryDays} to deliver, ${COVER_DAYS} after` },
    { label: 'Needed', value: count(Math.ceil((sold * cover) / over)), note: `${each} × ${cover}`, rule: true },
    { label: 'In stock', value: `−${count(available)}` },
    { label: 'On its way', value: onWay === 0 ? '0' : `−${count(onWay)}` },
    { label: 'Short by', value: count(need), rule: true },
  )
  if (quantity === null || minOrder === null || packSize === null) {
    notKnown(['min_order', 'pack_size'])
    return answer("Without that I can't work out how many to order or the cost.")
  }
  rows.push({ label: 'Order', value: units(quantity), note: `${packSize === 1 ? 'sold singly' : `packs of ${count(packSize)}`}, minimum ${count(minOrder)}` })
  if (cost === null || unitCost === null) {
    notKnown(['unit_cost'])
    return answer("Without it I can't work out the cost.")
  }
  rows.push({ label: 'Cost', value: say.money(cost), note: `${count(quantity)} × ${say.money(unitCost)}`, strong: true })
  notKnown(['supplier'])
  return answer(null)
}
