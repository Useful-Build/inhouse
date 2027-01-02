// What the low stock card's chart says. Ways it could break, written first: a card read a day later calls yesterday's stock
// today's; stock that rose is said to have fallen; days that don't add up (none, out of order, past the run-out day) draw;
// with stock on its way, the units on hand are said to last as long as all of it, or to run out when none is left.
import { expect, test } from 'vitest'
import type { Problem } from '../../agent'
import { reorderOf } from '../../../shared/reorder'
import { cardWords } from '../../lib/format'
import { hasLine } from './has-line'
import { stockChartOf } from './stock-chart'

const TODAY = '2026-11-16'
const say = cardWords({ timeZone: 'America/New_York', locale: 'en-US' })
const supply = { supplier: null, deliveryDays: null, minOrder: null, packSize: null, unitCost: null }
/** 12 left at 3 a day: gone on Nov 20. */
const { reorder } = reorderOf(TODAY, [{ variantId: 'v', sku: null, title: 'Cap', stock: { sold: 42, available: 12, incoming: 0, ordered: 0 }, supply, readAtMs: 1 }])!
/** The same pace with 60 on the way and 30 days to deliver, so it's still time to order. */
const coming = (available: number) => reorderOf(TODAY, [{ variantId: 'v', sku: null, title: 'Cap', stock: { sold: 42, available, incoming: 60, ordered: 0 }, supply: { ...supply, deliveryDays: 30 }, readAtMs: 1 }])!.reorder
const days = (...left: number[]): Problem['stockDays'] => left.map((n, i) => ({ date: `2026-11-${String(16 - left.length + 1 + i).padStart(2, '0')}`, left: n }))
/** As the card asks: whether it has a line, then what the line says. */
const chartOf = (p: Pick<Problem, 'stockDays' | 'reorder'>, today: string) => (hasLine(p, today) ? stockChartOf(p, today, say) : null)
const chart = (stockDays: Problem['stockDays'], today = TODAY) => chartOf({ stockDays, reorder }, today)

test('the days, then none left on the day the card says it runs out, with the same told in a sentence', () => {
  expect(chart(days(1200, 18, 15, 12))).toEqual({
    days: ['2026-11-13', '2026-11-14', '2026-11-15', TODAY, '2026-11-20'], left: [1200, 18, 15, 12, 0],
    note: '12 left today', label: 'Stock fell from 1,200 to 12 since Nov 13 and reaches zero on Nov 20.',
  })
  expect(chart(days(3, 2, 15, 12))!.label).toBe('Stock rose from 3 to 12 since Nov 13 and reaches zero on Nov 20.')
  expect(chart(days(12, 12, 12, 12))!.label).toBe('Stock stayed at 12 since Nov 13 and reaches zero on Nov 20.')
})

test('a card read on a later day says which day its stock is of, and that a day gone by was the last', () => {
  expect(chart(days(21, 18, 15, 12), '2026-11-17')).toMatchObject({ note: '12 left on Nov 16', label: 'Stock fell from 21 to 12 since Nov 13, as read on Nov 16, and reaches zero on Nov 20.' })
  expect(chart(days(21, 18, 15, 12), '2026-11-20')!.label).toMatch(/and reaches zero today\.$/)
  expect(chart(days(21, 18, 15, 12), '2026-11-21')!.label).toMatch(/and was due to reach zero on Nov 20\.$/)
})

test('with stock on its way, the line ends when the units on hand are gone, not on the card\'s later day, and says so', () => {
  const some = coming(6)
  expect(some.lines[0]!.runOut).toBe('2026-12-08')
  expect(chartOf({ stockDays: days(15, 12, 9, 6), reorder: some }, TODAY)).toEqual({
    days: ['2026-11-13', '2026-11-14', '2026-11-15', TODAY, '2026-11-18'], left: [15, 12, 9, 6, 0],
    note: '6 on hand today, 60 on the way', label: 'Stock on hand fell from 15 to 6 since Nov 13 and reaches zero on Nov 18, not counting 60 on the way.',
  })
})

test('none on hand with stock on its way: the line is at zero today, and nothing says it gets there later', () => {
  const none = coming(0)
  expect(none.lines[0]!.runOut).toBe('2026-12-06')
  const at = (today: string) => chartOf({ stockDays: days(9, 6, 3, 0), reorder: none }, today)
  expect(at(TODAY)).toEqual({
    days: ['2026-11-13', '2026-11-14', '2026-11-15', TODAY, TODAY], left: [9, 6, 3, 0, 0],
    note: '0 on hand today, 60 on the way', label: 'Stock on hand fell from 9 to 0 since Nov 13, not counting 60 on the way.',
  })
  expect(at('2026-11-17')).toMatchObject({ note: '0 on hand on Nov 16, 60 on the way', label: 'Stock on hand fell from 9 to 0 since Nov 13, as read on Nov 16, not counting 60 on the way.' })
})

test('days that stop short of the card\'s own, go past it or are still to come have no chart', () => {
  const run = days(21, 18, 15, 12)!
  expect(chart(run.slice(0, 3))).toBeNull()
  expect(chart([...run, { date: '2026-11-17', left: 9 }])).toBeNull()
  expect(chart(run, '2026-11-15')).toBeNull()
  expect(chartOf({ stockDays: run, reorder: { ...reorder, lines: [{ ...reorder.lines[0]!, runOut: '2026-11-15' }] } }, TODAY)).toBeNull()
})

test('no days, one day, days out of order or past the run-out day, and a card with no sum have no chart', () => {
  for (const none of [undefined, [], days(12), [...days(18, 15, 12)!].reverse(), [...days(15, 12)!, { date: '2026-11-21', left: 1 }]]) expect(chart(none), JSON.stringify(none)).toBeNull()
  expect(chartOf({ stockDays: days(18, 15, 12) }, TODAY)).toBeNull()
})
