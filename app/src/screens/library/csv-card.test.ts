// @vitest-environment jsdom
// A CSV card's columns. Ways it can fail: a header, a number, a date or a day is cut while a column that doesn't fit is still drawn; the widths don't
// fill the sheet; the sizes the widths are worked out from aren't the ones the table is drawn at; or a file with one very
// long header shows a single column, or none.
import { fc, test as prop } from '@fast-check/vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { CsvFace } from './Previews'
import { TABLE_PAD, TABLE_TEXT, columnWidths, isDateOrDay, isNumberCell } from './card-text'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** Header widths in ems, read from the app's Geist file at weight 600. */
const MEASURED: Record<string, number> = { date: 2.22, day: 1.77, orders: 3.19, sales_total: 5.47, cancelled: 4.74, '$18,420': 3.89, '0.03333333333333333': 11.78, quantity: 4.09, SKU: 2.04, Order: 2.79, summary: 4.49 }
const fits = (header: string, width: number) => 2 * TABLE_PAD + TABLE_TEXT * MEASURED[header]! <= width

function drawn(text: string) {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(CsvFace, { text, cut: false })))
  const out = {
    heads: [...host.querySelectorAll('th')].map(e => e.textContent!), cells: host.querySelectorAll('tbody tr:first-child td').length,
    widths: [...host.querySelectorAll('col')].map(c => parseFloat(c.style.width)), table: host.querySelector('table')!.className, th: host.querySelector('th')!.className,
  }
  act(() => root.unmount())
  return out
}

test('every header a card shows fits whole, and a column with no room is left out', () => {
  const d = drawn('date,day,orders,sales_total,cancelled\n2026-12-21,Monday,5,438.00,1\n2026-12-24,Thursday,8,765.50,0\n')
  // Whole dates and days leave no room for the fifth column.
  expect(d.heads).toEqual(['date', 'day', 'orders', 'sales_total'])
  expect(d.cells).toBe(d.heads.length)
  d.heads.forEach((h, i) => expect(fits(h, d.widths[i]!), h).toBe(true))
  expect(d.widths.reduce((a, b) => a + b, 0)).toBeCloseTo(100)
  expect(d.table).toContain(`${TABLE_TEXT}cqw`)
  expect(d.th).toContain(`${TABLE_PAD}cqw`)
  expect(drawn('SKU,quantity,Order,summary\nA1,2,3,ok\n').heads).toEqual(['SKU', 'quantity', 'Order', 'summary'])
})

test('a number is never cut: its column takes the room it needs, before words and later columns', () => {
  const d = drawn('Settlement,Paid,Expected,Gap\nOct 30 to Nov 12,"$18,420","$19,660","-$1,240"\n')
  expect(d.heads).toEqual(['Settlement', 'Paid', 'Expected', 'Gap'])
  expect(fits('$18,420', d.widths[1]!)).toBe(true)
  // An unrounded spreadsheet value: whole beside a short column, else its column is left out.
  const long = '0.03333333333333333'
  const short = columnWidths(['SKU', 'Rate'], [['A1', long]])
  expect(short).toHaveLength(2)
  expect(fits(long, short[1]!)).toBe(true)
  expect(columnWidths(['A header long enough to need the room', 'SKU', 'Rate'], [['A1', 'B2', long]])).toHaveLength(2)
  expect(columnWidths(['Id'], [['1'.repeat(80)]])).toEqual([100])
})

test('a short date or day is never cut beside a long header', () => {
  const head = ['date', 'day', 'orders', 'order_total_usd']
  const rows = [['2026-12-21', 'Monday', '5', '438.00'], ['2026-12-23', 'Wednesday', '8', '765.50']]
  const w = columnWidths(head, rows)
  expect(w.length).toBeGreaterThanOrEqual(3)
  // Widths in ems of the longest values, read from the app's Geist file.
  expect(w[0]).toBeGreaterThanOrEqual(2 * TABLE_PAD + TABLE_TEXT * 5.9)
  expect(w[1]).toBeGreaterThanOrEqual(2 * TABLE_PAD + TABLE_TEXT * 5.4)
})

test('order ids and product names may be cut, so the money column stays', () => {
  const d = drawn('Order,Product,Units,Fee charged\n114-2231,Ridge 30L Pack,4,$96.30\n114-2247,Trail Shell Jacket,3,$72.20\n')
  expect(d.heads).toEqual(['Order', 'Product', 'Units', 'Fee charged'])
})

test('a column that would cut the ones before it to a few letters is left out', () => {
  const head = ['Order', 'Product', 'Units', 'Fee charged', 'Correct fee']
  const rows = [['114-2231', 'Ridge 30L Pack', '4', '$96.30', '$27.40'], ['114-2247', 'Trail Shell Jacket', '3', '$72.20', '$19.80']]
  // Every header and number of the five would fit, with nothing left for the order ids and the product names.
  expect(columnWidths(head, rows)).toHaveLength(4)
})

test('a longer file shows four rows over its count', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(CsvFace, { text: `SKU,Units\n${[1, 2, 3, 4, 5, 6].map(n => `A${n},${n}`).join('\n')}\n`, cut: false })))
  expect(host.querySelectorAll('tbody tr')).toHaveLength(4)
  expect(host.textContent).toContain('6 rows')
  act(() => root.unmount())
})

test('dates are told in the forms spreadsheets write them, and a version or a fraction is not one', () => {
  for (const s of ['2026-12-21', '12/21/2026', '12/21/26', '1/5/2026', '21.12.2026', 'Nov 15', 'Monday']) expect(isDateOrDay(s), s).toBe(true)
  for (const s of ['1.2.10', '10.12.100', '12.21', '1/2', '12/21.2026', '12/21/202', 'v12/21/2026', '114-2231']) expect(isDateOrDay(s), s).toBe(false)
  const w = columnWidths(['date', 'day', 'orders', 'order_total_usd'], [['12/21/2026', 'Monday', '5', '438.00']])
  // The date's width in ems, read from the app's Geist file.
  expect(w[0]).toBeGreaterThanOrEqual(2 * TABLE_PAD + TABLE_TEXT * 5.9)
})

prop.prop([fc.array(fc.string({ maxLength: 60 }), { minLength: 1, maxLength: 6 }), fc.array(fc.array(fc.string({ maxLength: 60 }), { maxLength: 6 }), { maxLength: 4 })])(
  'whatever the headers and cells, the columns fill the sheet, and two show when there are two and no number', (head, rows) => {
    const w = columnWidths(head, rows)
    expect(w.length).toBeGreaterThanOrEqual(rows.some(r => r.some(isNumberCell)) ? 1 : Math.min(2, head.length))
    expect(w.every(x => x > 0)).toBe(true)
    expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(100)
  },
)
