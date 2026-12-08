// The side panel's Excel reader. Ways it can fail, written first: a number shows raw instead of as Excel formats it; a
// formula shows instead of its value; a hidden sheet shows; past the kept rows the count is wrong or the kept rows
// change; sheets come out of order; an empty sheet or a file that isn't a workbook breaks the panel.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { utils, write } from 'xlsx'
import type { WorkBook } from 'xlsx'
import { readWorkbook } from './xlsx-read'

const bytes = (wb: WorkBook): ArrayBuffer => write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer

function book(sheets: [string, unknown[][]][]): WorkBook {
  const wb = utils.book_new()
  for (const [name, aoa] of sheets) utils.book_append_sheet(wb, utils.aoa_to_sheet(aoa), name)
  return wb
}

describe('readWorkbook', () => {
  it('shows each cell as Excel formats it, and a formula as its value', () => {
    const ws = utils.aoa_to_sheet([['Item', 'Price', 'Share', 'Day', 'Total']])
    utils.sheet_add_aoa(ws, [['Pens', 1200.5, 0.125, 46095, null]], { origin: 'A2' })
    ws.B2.z = '$#,##0.00'
    ws.C2.z = '0.0%'
    ws.D2.z = 'yyyy-mm-dd'
    ws.E2 = { t: 'n', v: 2401, f: 'B2*2', z: '#,##0' }
    const wb = utils.book_new()
    utils.book_append_sheet(wb, ws, 'Costs')
    const [sheet] = readWorkbook(bytes(wb), 501)
    expect(sheet.name).toBe('Costs')
    expect(sheet.table.rows).toEqual([['Item', 'Price', 'Share', 'Day', 'Total'], ['Pens', '$1,200.50', '12.5%', '2026-03-14', '2,401']])
  })

  it('keeps the sheets in order and leaves hidden ones out', () => {
    const wb = book([['North', [['a']]], ['Secret', [['b']]], ['South', [['c']]]])
    wb.Workbook = { Sheets: [{ name: 'North', Hidden: 0 }, { name: 'Secret', Hidden: 1 }, { name: 'South', Hidden: 0 }] }
    expect(readWorkbook(bytes(wb), 501).map(s => s.name)).toEqual(['North', 'South'])
  })

  it('reads an empty sheet as no rows', () => {
    const wb = utils.book_new()
    utils.book_append_sheet(wb, utils.aoa_to_sheet([]), 'Blank')
    expect(readWorkbook(bytes(wb), 501)).toEqual([{ name: 'Blank', table: { rows: [], total: 0 } }])
  })

  it('throws on a file that is not a workbook', () => {
    expect(() => readWorkbook(new TextEncoder().encode('PK\u0003\u0004 not really a zip').buffer, 501)).toThrow()
  })

  const cell = fc.string({ unit: fc.constantFrom('a', 'Z', '1', ' ', ',', '"', '&', '<', 'é', '$'), minLength: 1, maxLength: 6 })
  const table = fc.integer({ min: 1, max: 6 }).chain(w => fc.array(fc.array(cell, { minLength: w, maxLength: w }), { minLength: 1, maxLength: 40 }))

  test.prop([table, fc.integer({ min: 1, max: 50 })], { numRuns: 40 })('reads back the first rows it keeps and counts every row', (aoa, keep) => {
    const [sheet] = readWorkbook(bytes(book([['Data', aoa]])), keep)
    expect(sheet.table.total).toBe(aoa.length)
    expect(sheet.table.rows).toEqual(aoa.slice(0, keep))
  })
})
