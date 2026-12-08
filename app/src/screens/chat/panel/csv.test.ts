// What the side panel's table shows of a sheet. Ways it can fail, written first: an empty file says "-1 rows"; a wide
// file renders every column; a file read only in part shows its cut-short last row or claims a count it never read.
import { describe, expect, test } from 'vitest'
import { parseCsv, sheetView } from './csv'

const view = (text: string, o: { keep?: number; cut?: boolean; columns?: number } = {}) =>
  sheetView(parseCsv(text, o.keep ?? 501), { cut: o.cut ?? false, columns: o.columns ?? 50 })

describe('sheetView', () => {
  test.each([
    ['an empty file', ''],
    ['only a line end', '\n'],
    ['only a header', 'Day,Orders\n'],
  ])('%s shows 0 rows', (_what, text) => {
    const v = view(text)
    expect(v.rows).toEqual([])
    expect(v.note).toBe('0 rows')
  })

  test('a small sheet shows every row, each as wide as the widest', () => {
    expect(view('Day,Orders\nMon,3\nTue\n')).toEqual({ head: ['Day', 'Orders'], rows: [['Mon', '3'], ['Tue', '']], note: '2 rows' })
    expect(view('Day,Orders\nMon,3\n').note).toBe('1 row')
  })

  test('past the rows kept, it says how many there are', () => {
    const text = ['h', ...Array.from({ length: 9 }, (_, i) => `${i}`)].join('\n')
    const v = view(text, { keep: 4 })
    expect(v.rows).toEqual([['0'], ['1'], ['2']])
    expect(v.note).toBe('Showing the first 3 of 9 rows. Download to see all.')
  })

  test('past the columns shown, it shows the first ones and says how many there are', () => {
    const wide = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`).join(',')
    const v = view(`${wide(80)}\n${wide(80)}\n`, { columns: 50 })
    expect(v.head).toHaveLength(50)
    expect(v.rows[0]).toHaveLength(50)
    expect(v.head.at(-1)).toBe('c49')
    expect(v.note).toBe('1 row. Showing the first 50 of 80 columns. Download to see all.')
  })

  test('read from only the start of a larger file, the cut-short last row is left out and no full count is claimed', () => {
    const v = view('Day,Orders\nMon,3\nTue,4\nWe', { cut: true })
    expect(v.rows).toEqual([['Mon', '3'], ['Tue', '4']])
    expect(v.note).toBe('Showing the first 2 rows. Download to see all.')
    // Past the rows kept, the last kept row is whole: it stays.
    expect(view('h\n1\n2\n3\n4', { keep: 3, cut: true }).rows).toEqual([['1'], ['2']])
  })
})
