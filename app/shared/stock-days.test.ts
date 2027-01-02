// The days of stock the low stock card draws. Ways it could break, written first: too few days still make a line; a day
// outside the window, or the card's own day as recorded, is drawn beside the number the card says; an oversold day draws
// under zero.
import { describe, expect, test } from 'vitest'
import { plusDays, reorderOf } from './reorder.ts'
import { STOCK_DAYS_MIN, stockDaysOf } from './stock-days.ts'

const TODAY = '2026-11-16'
const supply = { supplier: null, deliveryDays: null, minOrder: null, packSize: null, unitCost: null }
const { reorder } = reorderOf(TODAY, [{ variantId: 'v', sku: null, title: 'Cap', stock: { sold: 42, available: 12, incoming: 0, ordered: 0 }, supply, readAtMs: 1 }])!
const ago = (n: number, available: number) => ({ date: plusDays(TODAY, -n), available })

describe('stockDaysOf', () => {
  test('needs three days before the card\'s own', () => {
    expect(STOCK_DAYS_MIN).toBe(3)
    expect(stockDaysOf(reorder, [])).toBeUndefined()
    expect(stockDaysOf(reorder, [ago(2, 18), ago(1, 15)])).toBeUndefined()
    // The card's own day and one before the window don't make up the count.
    expect(stockDaysOf(reorder, [ago(15, 60), ago(2, 18), ago(1, 15), ago(0, 12)])).toBeUndefined()
    expect(stockDaysOf(reorder, [ago(3, 21), ago(2, 18), ago(1, 15)])).toHaveLength(4)
  })
  test('the window\'s days in order, then the card\'s own number whatever was recorded since', () => {
    expect(stockDaysOf(reorder, [ago(0, 3), ago(1, 15), ago(14, 50), ago(15, 99), ago(3, -4), ago(-1, 1)])).toEqual([
      { date: '2026-11-02', left: 50 }, { date: '2026-11-13', left: 0 }, { date: '2026-11-15', left: 15 }, { date: TODAY, left: 12 },
    ])
  })
})
