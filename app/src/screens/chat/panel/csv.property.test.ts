// The side panel's CSV reader. Ways it can fail, written first: a comma, a quote or a line end inside a quoted field
// splits it; a doubled quote stays doubled; CRLF leaves a stray CR; the file's last line end adds an empty row; a byte
// order mark joins the first header; past the shown rows the count stops or the kept rows change.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { parseCsv } from './csv'

/** Rows as a spreadsheet writes them, every field quoted (the example below has the quote-where-needed form). */
const write = (rows: string[][], eol: string) => rows.map(r => r.map(f => `"${f.replace(/"/g, '""')}"`).join(',')).join(eol)

const field = fc.string({ unit: fc.constantFrom('a', 'Z', '1', ' ', ',', '"', '\n', '\r', '$', 'é'), maxLength: 8 })
const rows = fc.array(fc.array(field, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 12 })

describe('parseCsv', () => {
  test.prop([rows, fc.constantFrom('\n', '\r\n', '\r'), fc.boolean(), fc.boolean()])('reads back the rows a spreadsheet wrote, whatever the line ends', (table, eol, trailing, bom) => {
    const text = `${bom ? '\ufeff' : ''}${write(table, eol)}${trailing ? eol : ''}`
    expect(parseCsv(text, Infinity)).toEqual({ rows: table, total: table.length })
  })

  test.prop([rows, fc.nat({ max: 15 })])('keeps the first rows only, and still counts them all', (table, keep) => {
    const text = write(table, '\n')
    const all = parseCsv(text, Infinity)
    expect(parseCsv(text, keep)).toEqual({ rows: all.rows.slice(0, keep), total: all.total })
  })

  test('quotes only where needed, as most exports write it', () => {
    const text = 'Day,Revenue,Note\r\nMon,"$8,010","Jacket, size M"\r\nWed,"$9,050","Ad ""Fall layers"" started"\r\nThu,,\r\n'
    expect(parseCsv(text, 10)).toEqual({
      rows: [['Day', 'Revenue', 'Note'], ['Mon', '$8,010', 'Jacket, size M'], ['Wed', '$9,050', 'Ad "Fall layers" started'], ['Thu', '', '']],
      total: 4,
    })
    expect(parseCsv('', 10)).toEqual({ rows: [], total: 0 })
  })
})
