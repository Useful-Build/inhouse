// The chart block reader and writer (shared/chart-block.ts), one case per rule and per error. Ways it can fail:
//  1. a block the spec accepts is read as a different type, option, column or number;
//  2. a block over a hard limit or holding a bad cell is accepted, or returned part-drawn;
//  3. text is decoded as HTML or Markdown, or a control character slips through;
//  4. a writer output doesn't read back as the block it wrote.
import { describe, expect, it } from 'vitest'
import {
  CHART_BLOCK_MAX_BYTES, CHART_MAX_LABEL_LENGTH, CHART_MAX_PIE_SLICES, CHART_MAX_ROWS, CHART_MAX_SERIES,
  CHART_TYPES, CHART_TYPE_ALIASES, COLOR_NAMES, PALETTE_NAMES, readChartBlock, writeChartBlock,
} from './chart-block.ts'
import type { ChartBlock, ChartBlockError } from './chart-block.ts'

const ok = (source: string, fenceWord?: string): ChartBlock => {
  const result = readChartBlock(source, fenceWord)
  if ('error' in result) throw new Error(`expected a chart, got ${result.error}: ${result.detail}`)
  return result
}

const fail = (source: string, fenceWord?: string): ChartBlockError => {
  const result = readChartBlock(source, fenceWord)
  if (!('error' in result)) throw new Error(`expected an error, got a ${result.type} chart`)
  return result
}

const quoteCsv = (cell: string): string => `"${cell.replaceAll('"', '""')}"`
const numBlock = (cell: string) => `type: line\nx,v\nrow,${quoteCsv(cell)}\n`
const readValue = (cell: string): number | null => {
  const result = ok(numBlock(cell))
  return result.rows[0]!.values[0]!
}

const SPEC_BLOCK = `type: bar
title: Orders fell 18% after Nov 28
unit: orders
source: Shopify, Nov 1 to Dec 18
stacked: true
palette: brand
colors: Web=teal, App=coral
line: 7-day average
day,Web,App,7-day average
2026-12-01,120,80,190
`

describe('readChartBlock: the spec example', () => {
  it('reads the spec block into every field', () => {
    expect(ok(SPEC_BLOCK)).toEqual({
      type: 'bar',
      title: 'Orders fell 18% after Nov 28',
      unit: { kind: 'word', word: 'orders' },
      source: 'Shopify, Nov 1 to Dec 18',
      stacked: true,
      horizontal: false,
      palette: 'brand',
      colors: { Web: 'teal', App: 'coral' },
      lineSeries: ['7-day average'],
      xKind: 'date',
      columns: ['Web', 'App', '7-day average'],
      rows: [{ x: '2026-12-01', values: [120, 80, 190] }],
    })
  })

  it('defaults the options a block leaves out', () => {
    expect(ok('label,v\na,1\n', 'bar')).toEqual({
      type: 'bar',
      stacked: false,
      horizontal: false,
      palette: 'brand',
      colors: {},
      lineSeries: [],
      xKind: 'category',
      columns: ['v'],
      rows: [{ x: 'a', values: [1] }],
    })
  })
})

describe('readChartBlock: types, aliases and fence words', () => {
  it('reads every type and alias, in the type line and as the fence word', () => {
    for (const type of CHART_TYPES) {
      expect(ok('label,v\nrow,1\n', type).type).toBe(type)
      expect(ok(`type: ${type}\nlabel,v\nrow,1\n`).type).toBe(type)
    }
    for (const [alias, type] of Object.entries(CHART_TYPE_ALIASES)) {
      for (const word of [alias, alias.toUpperCase(), alias[0]!.toUpperCase() + alias.slice(1)]) {
        expect(ok(`type: ${word}\nlabel,v\nrow,1\n`).type).toBe(type)
        expect(ok('label,v\nrow,1\n', word).type).toBe(type)
      }
    }
  })

  it('lets an explicit type line win over the fence word, and needs a type without one', () => {
    expect(ok('type: pie\nlabel,v\nrow,1\n', 'bar').type).toBe('pie')
    expect(fail('label,v\nrow,1\n').error).toBe('unknown_type')
    expect(fail('label,v\nrow,1\n', 'chart').error).toBe('unknown_type')
    expect(fail('type:\nlabel,v\nrow,1\n', 'chart').error).toBe('unknown_type')
    const unknown = fail('type: radar\nlabel,v\nrow,1\n', 'bar')
    expect(unknown.error).toBe('unknown_type')
    expect(unknown.detail).toBe('Unknown chart type "radar". Use line, area, bar, pie or funnel.')
  })
})

describe('readChartBlock: header lines', () => {
  it('reads keys in any order and case, trims ends, and ignores unknown keys', () => {
    const block = ok('TITLE:  A title  \nSubtitle:  A subtitle  \nSOURCE:  A source  \nNote: ignored\nTYPE: line\nx,v\nrow,1\n')
    expect(block.type).toBe('line')
    expect(block.title).toBe('A title')
    expect(block.subtitle).toBe('A subtitle')
    expect(block.source).toBe('A source')
  })

  it('keeps inner characters and plain text: no HTML decode, no Markdown, no extra trimming', () => {
    const title = 'Orders  fell  **18%** <b>now</b> &amp; "more"'
    const label = '**App**, "iOS" &amp; <i>x</i>'
    const block = ok(`type: line\ntitle: ${title}\nx,v\n${quoteCsv(label)},1\n`)
    expect(block.title).toBe(title)
    expect(block.rows[0]!.x).toBe(label)
  })

  it('treats an empty title, subtitle or source as absent, and the last duplicate key as the value', () => {
    const block = ok('type: line\ntitle: first\ntitle: second\nsubtitle:\nsource:   \nx,v\nrow,1\n')
    expect(block.title).toBe('second')
    expect('subtitle' in block).toBe(false)
    expect('source' in block).toBe(false)
    const empty = ok('type: line\ntitle:\nx,v\nrow,1\n')
    expect('title' in empty).toBe(false)
  })

  it('allows tabs inside text but refuses other control characters', () => {
    expect(ok('type: line\ntitle: a\tb\nx,v\nrow,1\n').title).toBe('a\tb')
    const tabLabel = ok(`type: line\nx,v\n${quoteCsv('a\tb')},1\n`)
    expect(tabLabel.rows[0]!.x).toBe('a\tb')
    const bell = fail('type: line\ntitle: a\u0007b\nx,v\nrow,1\n')
    expect(bell.error).toBe('bad_header')
    expect(bell.detail).toBe('The chart text contains a control character (U+0007).')
    const newlineInLabel = fail('type: line\nx,v\n"a\nb",1\n')
    expect(newlineInLabel.error).toBe('bad_header')
    expect(newlineInLabel.detail).toBe('The chart text contains a control character (U+000A).')
    expect(fail('type: line\n"a\nb",v\nrow,1\n').error).toBe('bad_header')
  })

  it('reads every unit form and refuses a bad one', () => {
    expect(ok('type: line\nunit: USD\nx,v\na,1\n').unit).toEqual({ kind: 'currency', code: 'USD' })
    expect(ok('type: line\nunit: eur\nx,v\na,1\n').unit).toEqual({ kind: 'currency', code: 'EUR' })
    expect(ok('type: line\nunit: JPY\nx,v\na,1\n').unit).toEqual({ kind: 'currency', code: 'JPY' })
    expect(ok('type: line\nunit: %\nx,v\na,1\n').unit).toEqual({ kind: 'percent' })
    expect(ok('type: line\nunit: orders\nx,v\na,1\n').unit).toEqual({ kind: 'word', word: 'orders' })
    expect(fail('type: line\nunit: $\nx,v\na,1\n').error).toBe('bad_option')
    expect(fail('type: line\nunit: two words\nx,v\na,1\n').error).toBe('bad_option')
    expect(fail('type: line\nunit:\nx,v\na,1\n').error).toBe('bad_option')
  })

  it('reads stacked and horizontal as booleans on bar, and refuses bad or non-bar uses', () => {
    const bar = ok('type: bar\nhorizontal: TRUE\nstacked: true\nx,v\na,1\n')
    expect(bar).toMatchObject({ type: 'bar', stacked: true, horizontal: true })
    expect(ok('type: line\nstacked: false\nhorizontal: false\nx,v\na,1\n')).toMatchObject({ stacked: false, horizontal: false })
    expect(fail('type: bar\nstacked: yes\nx,v\na,1\n').error).toBe('bad_option')
    expect(fail('type: bar\nhorizontal:\nx,v\na,1\n').error).toBe('bad_option')
    expect(fail('type: line\nstacked: true\nx,v\na,1\n').error).toBe('bad_option')
    expect(fail('type: line\nhorizontal: true\nx,v\na,1\n').error).toBe('bad_option')
  })

  it('reads palettes and colours, falling back to the default for an unknown name', () => {
    for (const name of PALETTE_NAMES) expect(ok(`type: line\npalette: ${name.toUpperCase()}\nx,v\na,1\n`).palette).toBe(name)
    expect(ok('type: line\npalette: neon\nx,v\na,1\n').palette).toBe('brand')
    const block = ok('type: line\npalette: nope\ncolors: A=TEAL, B=dark, C=blue\nx,A,B,C\nrow,1,2,3\n')
    expect(block.palette).toBe('brand')
    expect(block.colors).toEqual({ A: 'teal', C: 'blue' })
    expect(ok('type: line\ncolors: Any=teal\nx,v\nrow,1\n').colors).toEqual({})
    expect(fail('type: line\ncolors: A\nx,A\nrow,1\n').error).toBe('bad_option')
    expect(fail('type: line\ncolors: =teal\nx,A\nrow,1\n').error).toBe('bad_option')
    expect(fail('type: line\ncolors: A=\nx,A\nrow,1\n').error).toBe('bad_option')
    for (const name of COLOR_NAMES) {
      expect(ok(`type: line\ncolors: A=${name}\nx,A\nrow,1\n`).colors).toEqual({ A: name })
    }
  })

  it('reads colours for a series whose name holds a comma, equals or quote', () => {
    const block = ok('type: line\ncolors: "A,B"=teal, "C=D"=coral, "E""F"=blue\nx,"A,B","C=D","E""F"\nrow,1,2,3\n')
    expect(block.columns).toEqual(['A,B', 'C=D', 'E"F'])
    expect(block.colors).toEqual({ 'A,B': 'teal', 'C=D': 'coral', 'E"F': 'blue' })
  })

  it('reads line series only on bar, lists them, and refuses unknown or non-bar series', () => {
    expect(ok('type: bar\nline: Avg, Total\nx,Avg,Total\nrow,1,2\n').lineSeries).toEqual(['Avg', 'Total'])
    expect(ok('type: bar\nline: Avg, Avg\nx,Avg\nrow,1\n').lineSeries).toEqual(['Avg'])
    expect(ok('type: bar\nline:\nx,Avg\nrow,1\n').lineSeries).toEqual([])
    expect(fail('type: line\nline: Avg\nx,Avg\nrow,1\n').error).toBe('bad_option')
    expect(fail('type: bar\nline: Nope\nx,Avg\nrow,1\n').error).toBe('bad_option')
    expect(fail('type: bar\nline: Avg,\nx,Avg\nrow,1\n').error).toBe('bad_option')
    expect(fail('type: bar\nline: "Avg\nx,Avg\nrow,1\n').error).toBe('bad_option')
  })
})

describe('readChartBlock: CSV', () => {
  it('reads RFC 4180 quoting, skips blank lines and trims cells', () => {
    const block = ok('type: line\nlabel,A,B\n\n  "App, ""iOS"""  , 2 , 3 \n\n"Other",,\n')
    expect(block.columns).toEqual(['A', 'B'])
    expect(block.rows).toEqual([
      { x: 'App, "iOS"', values: [2, 3] },
      { x: 'Other', values: [null, null] },
    ])
    // A blank line before the header is skipped, and trailing newlines do not add a row.
    expect(ok('type: line\n\nlabel,v\n\na,1\n\n').rows).toEqual([{ x: 'a', values: [1] }])
  })

  it('reads pie and funnel as exactly label,value', () => {
    for (const type of ['pie', 'funnel'] as const) {
      const block = ok(`type: ${type}\nlabel,value\nA,10\nB,20\n`)
      expect(block.columns).toEqual(['value'])
      expect(block.rows).toEqual([{ x: 'A', values: [10] }, { x: 'B', values: [20] }])
      const wrong = fail(`type: ${type}\nlabel,value,extra\nA,10,1\n`)
      expect(wrong.error).toBe('bad_header')
      expect(wrong.detail).toBe(`A ${type} chart needs exactly two columns: label,value.`)
    }
    expect(fail('type: pie\nlabel\nA\n').error).toBe('bad_header')
    expect(fail('type: funnel\nlabel,value\nA,1,2\n').error).toBe('bad_header')
  })

  it('folds a pie over 8 slices into the 7 largest plus Other', () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((label, i) => `${label},${10 - i}`).join('\n')
    const block = ok(`type: pie\nlabel,value\n${rows}\n`)
    expect(block.rows).toEqual([
      { x: 'a', values: [10] }, { x: 'b', values: [9] }, { x: 'c', values: [8] }, { x: 'd', values: [7] },
      { x: 'e', values: [6] }, { x: 'f', values: [5] }, { x: 'g', values: [4] }, { x: 'Other', values: [6] },
    ])
    expect(ok(`type: pie\nlabel,value\n${['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((l, i) => `${l},${8 - i}`).join('\n')}\n`).rows)
      .toHaveLength(CHART_MAX_PIE_SLICES)
    const withOther = ok('type: pie\nlabel,value\nOther,100\n' + ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((l, i) => `${l},${8 - i}`).join('\n') + '\n')
    expect(withOther.rows.find(row => row.x === 'Other')).toEqual({ x: 'Other', values: [103] })
    expect(withOther.rows).toHaveLength(CHART_MAX_PIE_SLICES - 1)
  })

  it('keeps a funnel above 8 rows as rows (only pie folds)', () => {
    const rows = Array.from({ length: 10 }, (_, i) => `s${i},${10 - i}`).join('\n')
    expect(ok(`type: funnel\nlabel,value\n${rows}\n`).rows).toHaveLength(10)
  })

  it('sets xKind from every x value', () => {
    expect(ok('type: line\nx,v\n2026-12-01,1\n2026-12-02,2\n').xKind).toBe('date')
    expect(ok('type: line\nx,v\n2026-12,1\n2027-01,2\n').xKind).toBe('month')
    expect(ok('type: line\nx,v\n2026-12-01,1\n2026-12,2\n').xKind).toBe('category')
    expect(ok('type: line\nx,v\n2026-13-01,1\n').xKind).toBe('category')
    expect(ok('type: pie\nlabel,value\n2026-01,1\n').xKind).toBe('month')
  })
})

describe('readChartBlock: forgiving numbers', () => {
  it.each([
    ['$1,234.50', 1234.5],
    ['€ 12', 12],
    ['£7', 7],
    ['¥100', 100],
    ['USD 1,234', 1234],
    ['1,234 USD', 1234],
    ['12 EUR', 12],
    ['12usd', 12],
    ['1 234', 1234],
    ['1\u00A0234', 1234],
    ['1\u2009234', 1234],
    ['1\u202F234', 1234],
    ['12%', 12],
    ['-3.5', -3.5],
    ['+7', 7],
    ['-.5', -0.5],
    ['.5', 0.5],
    ['-0', 0],
    ['(1,234)', -1234],
    ['($1,234.50)', -1234.5],
    ['-$5', -5],
    ['$-5', -5],
    ['+$5', 5],
    ['1,234,567.891', 1234567.891],
  ])('reads %s as %d', (cell, expected) => {
    expect(readValue(cell)).toBe(expected)
  })

  it('reads an empty cell as a gap (null)', () => {
    expect(readValue('')).toBeNull()
    expect(ok('type: line\nx,v\nrow,\n').rows[0]!.values).toEqual([null])
  })

  it('names the row, the column and the cell for anything else', () => {
    const error = fail('type: bar\nDay,App,Web\n2026-12-01,10,20\n2026-12-02,30,40\n2026-12-03,50,60\n2026-12-04,n/a,80\n')
    expect(error.error).toBe('not_a_number')
    expect(error.detail).toBe('Row 4 has a word where a number goes: "n/a" in App.')
    for (const cell of ['n/a', '1,2', '5.', '12%%', '12 34', 'abc', '9'.repeat(400), 'Infinity', 'NaN']) {
      expect(fail(numBlock(cell)).error).toBe('not_a_number')
    }
    expect(fail(numBlock('a'.repeat(100))).detail).toContain('"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa…"')
  })

  it('normalises negative zero to zero', () => {
    expect(Object.is(readValue('-0'), 0)).toBe(true)
  })
})

describe('readChartBlock: errors and hard limits', () => {
  it('refuses an empty block', () => {
    expect(fail('').error).toBe('empty')
    expect(fail('   \n\t\n').error).toBe('empty')
    expect(fail('').detail).toBe('The chart block is empty.')
  })

  it('refuses a block over 64 KiB of UTF-8 bytes', () => {
    const base = 'type: line\nx,v\nrow,1\n'
    const exact = base + ' '.repeat(CHART_BLOCK_MAX_BYTES - base.length)
    expect(ok(exact).rows).toEqual([{ x: 'row', values: [1] }])
    expect(fail(base + ' '.repeat(CHART_BLOCK_MAX_BYTES - base.length + 1)).error).toBe('too_large')
    // 16,385 four-byte characters: under the limit in UTF-16 units, over it in bytes.
    expect(fail('😀'.repeat(16_385)).error).toBe('too_large')
  })

  it('refuses no rows, too many rows, and too many series', () => {
    expect(fail('type: line\n').error).toBe('no_rows')
    expect(fail('type: line\nx,v\n').error).toBe('no_rows')
    expect(fail('type: line\nx,v\n').detail).toBe('The chart has no data rows.')
    const rows = (count: number) => Array.from({ length: count }, (_, i) => `r${i},${i}`).join('\n')
    expect(ok(`type: line\nx,v\n${rows(CHART_MAX_ROWS)}\n`).rows).toHaveLength(CHART_MAX_ROWS)
    expect(fail(`type: line\nx,v\n${rows(CHART_MAX_ROWS + 1)}\n`).error).toBe('too_many_rows')
    const cols = (count: number) => Array.from({ length: count }, (_, i) => `s${i}`).join(',')
    const vals = (count: number) => Array.from({ length: count }, () => '1').join(',')
    expect(ok(`type: line\nx,${cols(CHART_MAX_SERIES)}\nrow,${vals(CHART_MAX_SERIES)}\n`).columns).toHaveLength(CHART_MAX_SERIES)
    expect(fail(`type: line\nx,${cols(CHART_MAX_SERIES + 1)}\nrow,${vals(CHART_MAX_SERIES + 1)}\n`).error).toBe('too_many_series')
  })

  it('refuses a label, series name or header text over 80 characters', () => {
    const atLimit = 'a'.repeat(CHART_MAX_LABEL_LENGTH)
    expect(ok(`type: line\nx,${atLimit}\n${atLimit},1\n`).columns[0]).toBe(atLimit)
    expect(fail(`type: line\nx,v\n${'a'.repeat(CHART_MAX_LABEL_LENGTH + 1)},1\n`)).toMatchObject({
      error: 'label_too_long', detail: "Row 1's label is longer than 80 characters.",
    })
    expect(fail(`type: line\nx,${'a'.repeat(CHART_MAX_LABEL_LENGTH + 1)}\nrow,1\n`).error).toBe('label_too_long')
    expect(fail(`type: line\ntitle: ${'a'.repeat(81)}\nx,v\nrow,1\n`)).toMatchObject({
      error: 'label_too_long', detail: 'The title is longer than 80 characters.',
    })
    for (const key of ['subtitle', 'source']) {
      expect(fail(`type: line\n${key}: ${'a'.repeat(81)}\nx,v\nrow,1\n`).error).toBe('label_too_long')
    }
    expect(fail(`type: line\nunit: ${'a'.repeat(81)}\nx,v\nrow,1\n`).error).toBe('label_too_long')
  })

  it('refuses a broken CSV header or row shape', () => {
    expect(fail('type: line\nonlylabel\nrow\n').detail).toBe('The header row needs a label column and at least one series.')
    expect(fail('type: line\nx,\nrow,1\n').detail).toBe('Every series column needs a name.')
    expect(fail('type: line\nx,v,v\nrow,1,2\n').detail).toBe('The series name "v" appears twice.')
    expect(fail('type: line\nx,v\nrow\n').detail).toBe('Row 1 has 1 cells; the header has 2.')
    expect(fail('type: line\nx,v\nrow,1,2\n').detail).toBe('Row 1 has 3 cells; the header has 2.')
    expect(fail('type: line\nx,v\n"row,1\n').detail).toBe('The CSV has a quote that never closes.')
    expect(fail('type: line\nx,v\n"row"x,1\n').detail).toBe('The CSV has a stray character after a closing quote.')
    expect(fail('type: line\nx,v\nro"w,1\n').detail).toBe('The CSV has a quote inside an unquoted cell.')
  })
})

describe('writeChartBlock', () => {
  it('writes a canonical block that reads back as the same chart', () => {
    const block = ok(SPEC_BLOCK)
    const written = writeChartBlock(block)
    expect(written).toContain('type: bar\ntitle: Orders fell 18% after Nov 28\nunit: orders\nsource: Shopify, Nov 1 to Dec 18\nstacked: true\n')
    expect(written).toContain('colors: Web=teal, App=coral\nline: 7-day average\nlabel,Web,App,7-day average\n2026-12-01,120,80,190\n')
    expect(ok(written)).toEqual(block)
  })

  it('writes every optional field, quotes what CSV or the color list needs, and keeps pie two-column', () => {
    const block = ok('type: bar\ntitle: T\nsubtitle: S\nunit: USD\nsource: src\nhorizontal: true\npalette: cool\ncolors: "A,B"=teal, C=coral\nline: C\nx,"A,B",C\nd2026-01-01,1.5,\n2026-01-02,-2,3\n')
    const written = writeChartBlock(block)
    expect(ok(written)).toEqual(block)
    const pie = ok('type: pie\nlabel,value\nA,1\nB,2\n')
    expect(writeChartBlock(pie)).toContain('label,value\nA,1\nB,2\n')
    expect(ok(writeChartBlock(pie))).toEqual(pie)
  })

  it('writes numbers without an exponent so the reader can read them back', () => {
    for (const value of [0, 1, -1, 123456.789, 1e-7, 1e21, -2.5e-12, 5e-324]) {
      const block: ChartBlock = {
        type: 'line', stacked: false, horizontal: false, palette: 'brand', colors: {}, lineSeries: [],
        xKind: 'category', columns: ['v'], rows: [{ x: 'a', values: [value] }],
      }
      expect(ok(writeChartBlock(block))).toEqual(block)
    }
  })
})
