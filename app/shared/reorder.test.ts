// The reorder sum and the card's words. Ways they could be wrong, written first:
//  1. the sum isn't the rule's: days left rounded up, a quantity short of the need, under the minimum, not whole packs or
//     a pack too many, stock on its way counted twice or not at all, a cost that isn't quantity times price (property,
//     against an oracle that searches for each number instead of working it out);
//  2. a date is a day out over a month's or year's end or a clock change (the oracle counts days off a calendar);
//  3. a missing fact is filled in, or what depends on it is shown, or it isn't named;
//  4. it's time too early or too late: by the order-by date, or without a delivery time by 7 days of stock;
//  5. the card's face, note, button or back says something the sum doesn't, or passes the stored limits.
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { MorningCheckItemSchema } from './contract/today.ts'
import { ReorderSchema } from './contract/reorder.ts'
import type { Reorder, ReorderLine } from './contract/reorder.ts'
import { REORDER_LINES_MAX, SUPPLY_FACTS, lineOf, orderFirst, reorderAction, reorderCard, reorderFacts, reorderOf, reorderSteps, reorderSum } from './reorder.ts'
import type { StockFacts, Supply } from './reorder.ts'
import { runs } from './testing/prop-runs.ts'
import { WORDS } from '../server/stock/words.ts'

/** A date moved by whole days, one at a time off a printed calendar. */
function walk(date: string, by: number): string {
  let [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const length = () => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!
  for (let i = 0; i < by; i++) { d++; if (d > length()) { d = 1; m++; if (m > 12) { m = 1; y++ } } }
  for (let i = 0; i > by; i--) { d--; if (d < 1) { m--; if (m < 1) { m = 12; y-- } d = length() } }
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}
/** The rule, by search: the most days the stock covers, and the fewest whole packs that cover the rest. */
function oracle(today: string, s: StockFacts, f: Supply) {
  const onWay = s.incoming > s.ordered ? s.incoming : s.ordered
  let daysLeft = 0
  while ((daysLeft + 1) * s.sold <= (s.available + onWay) * 14) daysLeft++
  const runOut = walk(today, daysLeft)
  if (f.deliveryDays === null) return { onWay, daysLeft, runOut, orderBy: null, quantity: null, cost: null, due: (s.available + onWay) * 14 <= 7 * s.sold, late: false }
  const orderBy = walk(runOut, -f.deliveryDays)
  let quantity: number | null = null
  if (f.minOrder !== null && f.packSize !== null) {
    const covered = (q: number) => (s.available + onWay + q) * 14 >= s.sold * (f.deliveryDays! + 30)
    quantity = 0
    if (!covered(0)) while (quantity < f.minOrder || !covered(quantity)) quantity += f.packSize
  }
  return {
    onWay, daysLeft, runOut, orderBy, quantity, due: daysLeft <= f.deliveryDays, late: daysLeft < f.deliveryDays,
    cost: quantity === null || f.unitCost === null ? null : { minor: Array.from({ length: quantity }, () => f.unitCost!.minor).reduce((a, b) => a + b, 0), currency: f.unitCost.currency },
  }
}

const maybe = <T>(a: fc.Arbitrary<T>) => fc.option(a, { nil: null, freq: 4 })
const supply: fc.Arbitrary<Supply> = fc.record({
  supplier: maybe(fc.constant('Kestrel Supply')), deliveryDays: maybe(fc.integer({ min: 1, max: 120 })), minOrder: maybe(fc.integer({ min: 1, max: 500 })), packSize: maybe(fc.integer({ min: 1, max: 48 })),
  unitCost: maybe(fc.integer({ min: 1, max: 99_999 }).map(minor => ({ minor, currency: 'USD' }))),
})
const stock: fc.Arbitrary<StockFacts> = fc.record({ sold: fc.integer({ min: 1, max: 300 }), available: fc.integer({ min: 0, max: 900 }), incoming: fc.integer({ min: 0, max: 300 }), ordered: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 300 })) })
/** Around a year's end, a leap day and both clock changes, and anywhere else. */
const day = fc.oneof(fc.constantFrom('2026-12-28', '2027-12-31', '2028-02-27', '2027-03-13', '2026-10-31', '2027-11-06'), fc.integer({ min: 0, max: 1500 }).map(n => walk('2026-01-01', n)))

describe('a pace over fewer days', () => {
  it('is what the card and its sum say', () => {
    const lead = line('Cap', { sold: 147, available: 0, incoming: 0, days: 7 }, {})
    const steps = reorderSteps(cardOf([lead]), WORDS)
    expect(steps.rows.slice(0, 1)).toEqual([{ label: 'Sells a day', value: '21', note: '147 in the 7 days it could sell' }])
    expect(steps.rows).toContainEqual({ label: 'Needed', value: '924', note: '21 × 44', rule: true })
    expect(reorderCard(cardOf([line('Cap', { sold: 147, days: 7 }, { deliveryDays: null })]), WORDS).sub).toMatch(/^It sells 21 a day/)
    expect(() => ReorderSchema.parse(cardOf([lead]))).not.toThrow()
  })
})

describe('reorderSum (failures 1 to 4)', () => {
  prop.prop([day, stock, supply], { numRuns: runs('default') })('agrees with the rule worked out by search, and names every fact nobody gave', (today, s, f) => {
    const { need, missing, ...got } = reorderSum(today, s, f)
    expect(got).toEqual(oracle(today, s, f))
    expect(need === null).toBe(f.deliveryDays === null)
    const given = [f.supplier, f.deliveryDays, f.minOrder, f.packSize, f.unitCost]
    expect(missing).toEqual(SUPPLY_FACTS.filter((_, i) => given[i] === null))
  })
  it('by hand: 294 sold, 190 there and 108 coming, 14 days to deliver, packs of 12 and a minimum of 200', () => {
    expect(reorderSum('2026-11-16', { sold: 294, available: 190, incoming: 108, ordered: 0 }, { supplier: 'Kestrel Supply', deliveryDays: 14, minOrder: 200, packSize: 12, unitCost: { minor: 3850, currency: 'USD' } })).toEqual({
      onWay: 108, daysLeft: 14, runOut: '2026-11-30', orderBy: '2026-11-16', need: 626, quantity: 636, cost: { minor: 2_448_600, currency: 'USD' }, missing: [], due: true, late: false,
    })
  })
  it('divides the pace by the days it could sell, in the need and the due date', () => {
    const facts: Supply = { supplier: null, deliveryDays: 14, minOrder: 1, packSize: 1, unitCost: null }
    expect(reorderSum('2026-11-16', { sold: 147, available: 0, incoming: 0, ordered: 0, days: 7 }, facts)).toMatchObject({ need: 924, quantity: 924 })
    expect(reorderSum('2026-11-16', { sold: 80, available: 150, incoming: 0, ordered: 0, days: 4 }, facts)).toMatchObject({ daysLeft: 7, due: true, late: true })
    expect(reorderSum('2026-11-16', { sold: 80, available: 150, incoming: 0, ordered: 0 }, facts)).toMatchObject({ daysLeft: 26, due: false })
  })
  it('refuses a variant that sold nothing: it has no pace', () => {
    expect(() => reorderSum('2026-11-16', { sold: 0, available: 5, incoming: 0, ordered: 0 }, { supplier: null, deliveryDays: null, minOrder: null, packSize: null, unitCost: null })).toThrow(/nothing sold/)
  })
})

const TODAY = '2026-11-16'
const line = (title: string, s: Partial<StockFacts>, f: Partial<Supply>): ReorderLine => {
  const st = { sold: 294, available: 190, incoming: 108, ordered: 0, ...s }
  const su: Supply = { supplier: 'Kestrel Supply', deliveryDays: 14, minOrder: 200, packSize: 12, unitCost: { minor: 3850, currency: 'USD' }, ...f }
  return lineOf(TODAY, { variantId: `gid://shopify/ProductVariant/${title.length}`, sku: null, title, stock: st, supply: su, readAtMs: 0 }).line
}
const cardOf = (lines: ReorderLine[], total = lines.length): Reorder => ({ today: TODAY, readAt: { iso: '2026-11-16T12:30:00.000Z', ms: Date.parse('2026-11-16T12:30:00Z') }, soldDays: 14, coverDays: 30, lines, total })
const pairs = (r: Reorder) => reorderFacts(r, WORDS).map(f => [f.label, f.value, f.warn])

it('a card lists what is due, first to order on top, up to its limit, and counts the rest (failure 4)', () => {
  const item = (n: number, delivery: number | null, available: number) => ({ variantId: `v${n}`, sku: null, title: `Item ${n}`, stock: { sold: 14, available, incoming: 0, ordered: 0 }, supply: { supplier: null, deliveryDays: delivery, minOrder: null, packSize: null, unitCost: null }, readAtMs: n })
  const of = (items: ReturnType<typeof item>[]) => reorderOf(TODAY, items)
  // One a day: 8 days left is not due without a delivery time, nor with one of 7 days.
  expect(of([item(1, null, 8), item(2, 7, 8)])).toBeNull()
  expect(of([item(1, null, 7), item(2, 8, 8), item(3, null, 2), item(4, 9, 8)])).toMatchObject({ late: true, reorder: { readAt: { ms: 4 }, total: 4, lines: [{ variantId: 'v4' }, { variantId: 'v2' }, { variantId: 'v3' }, { variantId: 'v1' }] } })
  const many = of(Array.from({ length: REORDER_LINES_MAX + 3 }, (_, i) => item(i, 30, 30)))!
  expect([many.reorder.lines.length, many.reorder.total, many.late]).toEqual([REORDER_LINES_MAX, REORDER_LINES_MAX + 3, false])
})

describe("the card's words (failure 5)", () => {
  it('a pace that may read low says so on the back, and only then', () => {
    const lasts = (paceLow?: true) => reorderSteps(cardOf([{ ...line('Ridge 30L Pack', {}, {}), ...(paceLow ? { paceLow } : {}) }]), WORDS).lasts
    expect(lasts(true)).toBe('298 units last 14 days at that pace, to Nov 30. It may sell faster: it went a day or more without a sale, as when it’s sold out or not on sale yet.')
    expect(lasts()).toBe('298 units last 14 days at that pace, to Nov 30.')
  })
  it('with every fact: when, how many and what it costs, and the whole sum on the back', () => {
    const r = cardOf([line('Ridge 30L Pack', {}, {})])
    const card = reorderCard(r, WORDS)
    expect([card.title, card.sub, card.number, card.next, reorderAction(r)]).toEqual([
      'Ridge 30L Pack runs out Nov 30', 'Kestrel Supply takes 14 days to deliver, so an order placed today lands just in time.', 14,
      "I'll prepare the order and the message to Kestrel Supply. You approve it first.", 'Prepare the order',
    ])
    expect(pairs(r)).toEqual([['Order by', 'Today, Nov 16', true], ['Order', '636 units', false], ['Cost', '$24,486', false]])
    const back = reorderSteps(r, WORDS)
    expect(back.rows.map(x => [x.label, x.value, x.note ?? ''])).toEqual([
      ['Sells a day', '21', '294 in 14 days'], ['Days to cover', '44', '14 to deliver, 30 after'], ['Needed', '924', '21 × 44'], ['In stock', '−190', ''], ['On its way', '−108', ''],
      ['Short by', '626', ''], ['Order', '636 units', 'packs of 12, minimum 200'], ['Cost', '$24,486', '636 × $38.50'],
    ])
    expect([back.stop, back.lasts]).toEqual([null, '298 units last 14 days at that pace, to Nov 30.'])
  })
  it('without delivery days: names it, shows no date, quantity or cost, and the sum stops there', () => {
    const r = cardOf([line('Canvas Day Pack', { sold: 42, available: 12, incoming: 0 }, { supplier: 'Fieldhouse Goods', deliveryDays: null })])
    const card = reorderCard(r, WORDS)
    expect([card.title, card.sub, card.next, reorderAction(r)]).toEqual([
      'Canvas Day Pack runs out Nov 20', 'It sells 3 a day and nothing is on its way.',
      'Tell me how many days Fieldhouse Goods takes to deliver, and I can say when to order and how much.', 'Add delivery days',
    ])
    expect(pairs(r)).toEqual([['In stock', '12 units', false], ['Sells', '3 a day', false], ['Delivery days', 'Not known', true]])
    const back = reorderSteps(r, WORDS)
    expect(back.rows.map(x => [x.label, x.value])).toEqual([['Sells a day', '3'], ['In stock', '12'], ['On its way', '0'], ['Days of stock left', '4'], ['Delivery days', 'Not known']])
    expect(back.stop).toBe("Without it I can't work out an order date, a quantity or a cost. I flag any item with 7 days of stock or less instead.")
  })
  it('an order past its day: asks whether it came in, and never says nothing is on its way', () => {
    const gone = line('Canvas Day Pack', { sold: 42, available: 12, incoming: 0 }, { deliveryDays: null })
    expect(reorderCard(cardOf([{ ...gone, overdue: { order: 2, expectedOn: '2026-11-15' } }]), WORDS).sub).toBe('PO-2 was due Nov 15. Tell me if it came in. It sells 3 a day.')
  })
  it.each([
    [{ minOrder: null }, ['Minimum order', 'Not known', true], 'Add minimum order', 'Tell me the minimum order, and I can say how many to order.', "Without that I can't work out how many to order or the cost."],
    [{ minOrder: null, packSize: null }, ['Minimum order and pack size', 'Not known', true], 'Add minimum order', 'Tell me the minimum order and pack size, and I can say how many to order.', "Without that I can't work out how many to order or the cost."],
    [{ unitCost: null }, ['Unit cost', 'Not known', true], 'Prepare the order', "I'll prepare the order and the message to Kestrel Supply. You approve it first.", "Without it I can't work out the cost."],
    [{ supplier: null }, ['Cost', '$24,486', false], 'Add supplier', "Tell me who supplies it, and I'll prepare the order. You approve it first.", null],
  ] as const)('without %j: the third fact, the button, the note and where the sum stops', (gone, third, action, next, stop) => {
    const r = cardOf([line('Ridge 30L Pack', {}, gone)])
    expect([pairs(r)[2], reorderAction(r), reorderCard(r, WORDS).next, reorderSteps(r, WORDS).stop]).toEqual([third, action, next, stop])
    expect(reorderSteps(r, WORDS).rows.filter(x => x.warn).map(x => x.label)).toHaveLength(Object.keys(gone).length)
  })
  it('read after its day: the words count from the day they are read, the sum stays', () => {
    const r = cardOf([line('Ridge 30L Pack', {}, {}), line('Canvas Day Pack', { sold: 42, available: 12, incoming: 0 }, { deliveryDays: null })])
    const next = reorderCard(r, WORDS, '2026-11-17')
    expect(next.found.slice(0, 1)).toEqual([['Order by', 'Nov 16, passed']])
    expect([next.title, next.number, next.sub, next.found.at(-1)]).toEqual([
      'Ridge 30L Pack runs out Nov 30', 13, 'Kestrel Supply takes 14 days to deliver, so an order placed today lands 1 day after it runs out. 1 other item needs an order too.', ['Canvas Day Pack', '3 days of stock left'],
    ])
    expect([reorderCard(r, WORDS, '2026-11-30').title, reorderCard(r, WORDS, '2026-12-01').title, reorderCard(r, WORDS, '2026-12-01').number]).toEqual([
      'Ridge 30L Pack runs out today', 'Ridge 30L Pack was due to run out Nov 30', 0,
    ])
    const back = reorderSteps(r, WORDS, '2026-11-21')
    expect([back.also, back.rows]).toEqual([[['Canvas Day Pack', '0 days of stock left']], reorderSteps(r, WORDS).rows])
  })
  it('late, sold in ones, and others that need an order too', () => {
    const lead = line('Trail Cap', { sold: 5, available: 1, incoming: 0 }, { deliveryDays: 6 })
    const r = cardOf([lead, line('Ridge 30L Pack', {}, {}), line('Canvas Day Pack', { sold: 42, available: 12, incoming: 0 }, { deliveryDays: null })], 24)
    expect(reorderCard(r, WORDS)).toMatchObject({ title: 'Trail Cap runs out Nov 18', sub: 'Kestrel Supply takes 6 days to deliver, so an order placed today lands 4 days after it runs out. 23 other items need an order too.', number: 2 })
    expect(pairs(r)[0]).toEqual(['Order by', 'Nov 12, passed', true])
    expect(reorderCard(cardOf([line('Ridge 30L Pack', {}, {}), lead]), WORDS).found.at(-1)).toEqual(['Trail Cap', 'Order by Nov 12, passed'])
    expect(reorderSteps(r, WORDS)).toMatchObject({ also: [['Ridge 30L Pack', 'Order by Nov 16'], ['Canvas Day Pack', '4 days of stock left']], more: 21 })
    expect(reorderSteps(r, WORDS).rows[2]).toMatchObject({ label: 'Needed', value: '13', note: '5 ÷ 14 × 36' })
  })
  prop.prop([fc.array(fc.tuple(fc.string({ minLength: 1, maxLength: 200 }), stock, supply), { minLength: 1, maxLength: 20 })], { numRuns: runs('default') })('any card fits what Today stores', given => {
    const lines = given.map(([t, s, f]) => line(t, s, f.supplier === null ? f : { ...f, supplier: 'S'.repeat(120) })).sort(orderFirst)
    const r = cardOf(lines)
    ReorderSchema.parse(r)
    MorningCheckItemSchema.parse({ key: 'low-stock', sev: '#b97a14', area: 'Stock', since: null, ...reorderCard(r, WORDS) })
  })
  it('a card never holds a day that isn\'t in the calendar', () => {
    const r = cardOf([line('Trail Cap', {}, {})])
    expect(ReorderSchema.safeParse(r).success).toBe(true)
    for (const bad of ['2026-02-31', '2026-13-01', '2027-02-29']) {
      expect(ReorderSchema.safeParse({ ...r, today: bad }).success, bad).toBe(false)
      expect(ReorderSchema.safeParse({ ...r, lines: [{ ...r.lines[0]!, runOut: bad }] }).success, bad).toBe(false)
    }
  })
  it('a quantity or a cost that comes without the facts behind it stops the sum there, never a line that says null', () => {
    const whole = line('Ridge 30L Pack', {}, {})
    const steps = (over: Partial<ReorderLine>) => reorderSteps(cardOf([{ ...whole, ...over }]), WORDS)
    expect(steps({}).stop).toBeNull()
    for (const over of [{ minOrder: null }, { packSize: null }]) expect(steps(over), JSON.stringify(over)).toMatchObject({ stop: "Without that I can't work out how many to order or the cost." })
    expect(steps({ unitCost: null })).toMatchObject({ stop: "Without it I can't work out the cost." })
    for (const over of [{ minOrder: null }, { packSize: null }, { unitCost: null }]) expect(JSON.stringify(steps(over).rows)).not.toContain('null')
  })
})
