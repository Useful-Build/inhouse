// What the low stock card's chart says. Ways it could break, written first: a card read a day later calls yesterday's stock
// today's; stock that rose is said to have fallen; days that don't add up (none, out of order, past the run-out day) draw.
import { expect, test } from 'vitest'
import type { Problem } from '../../agent'
import { reorderOf } from '../../../shared/reorder'
import { cardWords } from '../../lib/format'
import { stockChartOf } from './stock-chart'

const TODAY = '2026-11-16'
const say = cardWords({ timeZone: 'America/New_York', locale: 'en-US' })
const supply = { supplier: null, deliveryDays: null, minOrder: null, packSize: null, unitCost: null }
/** 12 left at 3 a day: gone on Nov 20. */
const { reorder } = reorderOf(TODAY, [{ variantId: 'v', sku: null, title: 'Cap', stock: { sold: 42, available: 12, incoming: 0, ordered: 0 }, supply, readAtMs: 1 }])!
const days = (...left: number[]): Problem['stockDays'] => left.map((n, i) => ({ date: `2026-11-${String(16 - left.length + 1 + i).padStart(2, '0')}`, left: n }))
const chart = (stockDays: Problem['stockDays'], today = TODAY) => stockChartOf({ stockDays, reorder }, today, say)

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

test('no days, one day, days out of order or past the run-out day, and a card with no sum have no chart', () => {
  for (const none of [undefined, [], days(12), [...days(18, 15, 12)!].reverse(), [...days(15, 12)!, { date: '2026-11-21', left: 1 }]]) expect(chart(none), JSON.stringify(none)).toBeNull()
  expect(stockChartOf({ stockDays: days(18, 15, 12) }, TODAY, say)).toBeNull()
})
