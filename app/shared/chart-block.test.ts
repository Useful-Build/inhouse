// The chart block reader and writer (shared/chart-block.ts), one case per rule and per error. Ways it can fail:
//  1. a block the spec accepts is read as a different type, option, column or number;
//  2. a block over a hard limit or holding a bad cell is accepted, or returned part-drawn;
//  3. text is decoded as HTML or Markdown, or a control character slips through;
//  4. a writer output doesn't read back as the block it wrote;
//  5. a crafted cell makes a scan super-linear and freezes the page that reads it;
//  6. a block the chart components refuse (a line over horizontal bars, a negative slice) is accepted.
import { describe, expect, it } from 'vitest'
import {
  CHART_BLOCK_ERROR_CODES, CHART_BLOCK_MAX_BYTES, CHART_MAX_LABEL_LENGTH, CHART_MAX_PIE_SLICES, CHART_MAX_ROWS,
  CHART_FENCE_WORDS, CHART_MAX_SERIES, CHART_MAX_TEXT_LENGTH, CHART_TYPES, CHART_TYPE_ALIASES, COLOR_NAMES, PALETTE_NAMES,
  chartBlockCsv, readChartBlock, writeChartBlock,
} from './chart-block.ts'
import type { ChartBlock, ChartBlockError, ChartBlockErrorCode } from './chart-block.ts'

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
const readValue = (cell: string): number | null => ok(numBlock(cell)).rows[0]!.values[0]!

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
      xColumn: 'day',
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
      xColumn: 'label',
      columns: ['v'],
      rows: [{ x: 'a', values: [1] }],
    })
  })

  it('reads a block with a BOM, CRLF or bare CR line endings the same', () => {
    const plain = ok(SPEC_BLOCK)
    expect(ok(`\uFEFF${SPEC_BLOCK}`)).toEqual(plain)
    expect(ok(SPEC_BLOCK.replaceAll('\n', '\r\n'))).toEqual(plain)
    expect(ok(SPEC_BLOCK.replaceAll('\n', '\r'))).toEqual(plain)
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
    expect(ok('Type : Column\nlabel,v\nrow,1\n', 'line').type).toBe('bar')
    expect(fail('label,v\nrow,1\n')).toEqual({
      error: 'unknown_type', detail: 'The block has no chart type; add a type line. Use line, area, bar, pie or funnel.',
    })
    expect(fail('label,v\nrow,1\n', 'chart').error).toBe('unknown_type')
    expect(fail('type:\nlabel,v\nrow,1\n', 'chart').error).toBe('unknown_type')
    expect(fail('type: radar\nlabel,v\nrow,1\n', 'bar')).toEqual({
      error: 'unknown_type', detail: '"radar" isn\'t a chart type. Use line, area, bar, pie or funnel.',
    })
  })
})

describe('readChartBlock: header lines', () => {
  it('reads keys in any order and case, trims ends, and ignores unknown keys', () => {
    const block = ok('TITLE:  A title  \nSubtitle:  A subtitle  \nSOURCE:  A source  \nNote: ignored\nTYPE: line\nx,v\nrow,1\n')
    expect(block).toMatchObject({ type: 'line', title: 'A title', subtitle: 'A subtitle', source: 'A source' })
  })

  it('keeps inner characters and plain text: no HTML decode, no Markdown, no extra trimming', () => {
    const title = 'Orders  fell  **18%** <b>now</b> &amp; "more": [link](javascript:x)'
    const label = '**App**, "iOS" &amp; <i>x</i> &#60;'
    const block = ok(`type: line\ntitle: ${title}\nx,v\n${quoteCsv(label)},1\n`)
    expect(block.title).toBe(title)
    expect(block.rows[0]!.x).toBe(label)
  })

  it('treats an empty title, subtitle, source or unit as absent, and the last duplicate key as the value', () => {
    const block = ok('type: line\ntitle: first\ntitle: second\nsubtitle:\nsource:   \nunit:\nx,v\nrow,1\n')
    expect(block.title).toBe('second')
    expect('subtitle' in block).toBe(false)
    expect('source' in block).toBe(false)
    expect('unit' in block).toBe(false)
    expect('title' in ok('type: line\ntitle: a\ntitle:\nx,v\nrow,1\n')).toBe(false)
  })

  it('allows tabs inside text but refuses every other control character, naming its line', () => {
    expect(ok('type: line\ntitle: a\tb\nx,v\nrow,1\n').title).toBe('a\tb')
    expect(ok(`type: line\nx,v\n${quoteCsv('a\tb')},1\n`).rows[0]!.x).toBe('a\tb')
    expect(fail('type: line\ntitle: a\u0007b\nx,v\nrow,1\n')).toEqual({
      error: 'bad_text', detail: 'Line 2 has a control character (U+0007); remove it.',
    })
    for (const ch of ['\u0000', '\u001B', '\u007F', '\u0085', '\u009F', '\u2028', '\u2029']) expect(fail(`type: line\nx,v\nr${ch},1\n`).error).toBe('bad_text')
    expect(fail('type: line\nx,v\n"a\nb",1\n')).toEqual({
      error: 'bad_text', detail: 'Row 1 has a line break inside a quoted cell; keep each label on one line.',
    })
    expect(fail('type: line\n"a\nb",v\nrow,1\n').detail).toBe('The header row has a line break inside a quoted cell; keep each label on one line.')
  })

  it('reads every unit form and refuses a bad one', () => {
    expect(ok('type: line\nunit: USD\nx,v\na,1\n').unit).toEqual({ kind: 'currency', code: 'USD' })
    expect(ok('type: line\nunit: eur\nx,v\na,1\n').unit).toEqual({ kind: 'currency', code: 'EUR' })
    expect(ok('type: line\nunit: %\nx,v\na,1\n').unit).toEqual({ kind: 'percent' })
    expect(ok('type: line\nunit: orders\nx,v\na,1\n').unit).toEqual({ kind: 'word', word: 'orders' })
    expect(ok('type: line\nunit: Bestellungen\nx,v\na,1\n').unit).toEqual({ kind: 'word', word: 'Bestellungen' })
    expect(fail('type: line\nunit: $\nx,v\na,1\n')).toEqual({
      error: 'bad_option', detail: 'The unit "$" isn\'t a currency code (like USD), % or one word (like orders).',
    })
    expect(fail('type: line\nunit: two words\nx,v\na,1\n').error).toBe('bad_option')
  })

  it('reads stacked and horizontal as booleans on bar, and refuses bad or non-bar uses', () => {
    expect(ok('type: bar\nhorizontal: TRUE\nstacked: true\nx,v\na,1\n')).toMatchObject({ type: 'bar', stacked: true, horizontal: true })
    expect(ok('type: line\nstacked: false\nhorizontal: false\nx,v\na,1\n')).toMatchObject({ stacked: false, horizontal: false })
    expect(fail('type: bar\nstacked: yes\nx,v\na,1\n')).toEqual({ error: 'bad_option', detail: 'The stacked option must be true or false, not "yes".' })
    expect(fail('type: bar\nhorizontal:\nx,v\na,1\n').error).toBe('bad_option')
    expect(fail('type: line\nstacked: true\nx,v\na,1\n')).toEqual({
      error: 'bad_option', detail: 'The stacked option only works with a bar chart, and this is a line chart.',
    })
    expect(fail('type: pie\nhorizontal: true\nx,v\na,1\n').error).toBe('bad_option')
  })

  it('reads palettes and colours, falling back to the default for an unknown name and never keeping it', () => {
    for (const name of PALETTE_NAMES) expect(ok(`type: line\npalette: ${name.toUpperCase()}\nx,v\na,1\n`).palette).toBe(name)
    expect(ok('type: line\npalette: neon\nx,v\na,1\n').palette).toBe('brand')
    const block = ok('type: line\npalette: nope\ncolors: A=TEAL, B=hotpink, C=blue\nx,A,B,C\nrow,1,2,3\n')
    expect(block.palette).toBe('brand')
    expect(block.colors).toEqual({ A: 'teal', C: 'blue' })
    expect(JSON.stringify(block)).not.toMatch(/hotpink|nope/)
    expect(ok('type: line\ncolors: Any=teal\nx,v\nrow,1\n').colors).toEqual({})
    for (const bad of ['A', '=teal', 'A=', 'A=teal,', '"A=teal', 'A"=teal']) {
      expect(fail(`type: line\ncolors: ${bad}\nx,A\nrow,1\n`)).toEqual({
        error: 'bad_option', detail: 'Write colors as Series=colour pairs, like colors: Web=teal, App=coral.',
      })
    }
    for (const name of COLOR_NAMES) expect(ok(`type: line\ncolors: A=${name}\nx,A\nrow,1\n`).colors).toEqual({ A: name })
  })

  it('reads colours for a series whose name holds a comma, equals or quote', () => {
    const block = ok('type: line\ncolors: "A,B"=teal, "C=D"=coral, "E""F"=blue\nx,"A,B","C=D","E""F"\nrow,1,2,3\n')
    expect(block.columns).toEqual(['A,B', 'C=D', 'E"F'])
    expect(block.colors).toEqual({ 'A,B': 'teal', 'C=D': 'coral', 'E"F': 'blue' })
  })

  it('gives a series named like an Object.prototype key no colour unless the block names one', () => {
    const block = ok('type: bar\ncolors: constructor=teal\nx,constructor,toString,__proto__\nrow,1,2,3\n')
    expect(block.colors.constructor).toBe('teal')
    expect(block.colors.toString).toBeUndefined()
    expect(block.colors['__proto__']).toBeUndefined()
    expect(Object.keys(block.colors)).toEqual(['constructor'])
  })

  it('reads line series only on bar, naming real columns, never every series and never over horizontal bars', () => {
    expect(ok('type: bar\nline: Avg, "Total, all"\nx,Avg,"Total, all",Web\nrow,1,2,3\n').lineSeries).toEqual(['Avg', 'Total, all'])
    expect(ok('type: bar\nline: Avg, Avg\nx,Avg,Web\nrow,1,2\n').lineSeries).toEqual(['Avg'])
    expect(ok('type: bar\nline:\nx,Avg\nrow,1\n').lineSeries).toEqual([])
    expect(fail('type: line\nline: Avg\nx,Avg\nrow,1\n').error).toBe('bad_option')
    expect(fail('type: bar\nline: Nope\nx,Avg,Web\nrow,1,2\n')).toEqual({
      error: 'bad_option', detail: 'The line option names "Nope", which isn\'t a column.',
    })
    expect(fail('type: bar\nline: Avg\nx,Avg\nrow,1\n')).toEqual({
      error: 'bad_option', detail: 'The line option names every series; leave at least one series as bars.',
    })
    expect(fail('type: bar\nhorizontal: true\nline: Avg\nx,Avg,Web\nrow,1,2\n')).toEqual({
      error: 'bad_option', detail: 'A line series can\'t go over horizontal bars; drop horizontal or line.',
    })
    for (const bad of ['Avg,', '"Avg', 'A"vg', '"Avg" x']) {
      expect(fail(`type: bar\nline: ${bad}\nx,Avg,Web\nrow,1,2\n`)).toEqual({
        error: 'bad_option', detail: 'Write line as series names separated by commas, like line: 7-day average.',
      })
    }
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
    expect(ok('type: line\n\nlabel,v\n\na,1\n\n').rows).toEqual([{ x: 'a', values: [1] }])
    expect(ok('type: line\n,v\na,1\n').xColumn).toBe('')
  })

  it('reads pie and funnel as exactly label,value, with no negative value', () => {
    for (const type of ['pie', 'funnel'] as const) {
      const block = ok(`type: ${type}\nlabel,value\nA,10\nB,0\nC,\n`)
      expect(block.columns).toEqual(['value'])
      expect(block.rows).toEqual([{ x: 'A', values: [10] }, { x: 'B', values: [0] }, { x: 'C', values: [null] }])
      expect(fail(`type: ${type}\nlabel,value,extra\nA,10,1\n`)).toEqual({
        error: 'bad_header', detail: `A ${type} chart needs exactly two columns, label and value; the header row has 3.`,
      })
      expect(fail(`type: ${type}\nlabel,Share\nA,10\nB,(5)\n`)).toEqual({
        error: 'bad_value', detail: `Row 2, Share: a ${type} chart can't show a negative value ("(5)").`,
      })
    }
    expect(fail('type: pie\nlabel\nA\n').error).toBe('bad_header')
    expect(fail('type: funnel\nlabel,value\nA,1,2\n').error).toBe('bad_csv')
  })

  it('folds a pie over 8 slices into the 7 largest, in their order, plus Other', () => {
    const rows = ['j', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((label, i) => `${label},${i === 0 ? 1 : 11 - i}`).join('\n')
    expect(ok(`type: pie\nlabel,value\n${rows}\n`).rows).toEqual([
      { x: 'a', values: [10] }, { x: 'b', values: [9] }, { x: 'c', values: [8] }, { x: 'd', values: [7] },
      { x: 'e', values: [6] }, { x: 'f', values: [5] }, { x: 'g', values: [4] }, { x: 'Other', values: [6] },
    ])
    const eight = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((l, i) => `${l},${8 - i}`).join('\n')
    expect(ok(`type: pie\nlabel,value\n${eight}\n`).rows).toHaveLength(CHART_MAX_PIE_SLICES)
  })

  it('keeps ties in written order and ranks a gap below every number when folding', () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((l, i) => `${l},${i === 0 ? '' : 5}`).join('\n')
    expect(ok(`type: pie\nlabel,value\n${rows}\n`).rows.map(row => row.x)).toEqual(['b', 'c', 'd', 'e', 'f', 'g', 'h', 'Other'])
    const gaps = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map(l => `${l},`).join('\n')
    expect(ok(`type: pie\nlabel,value\n${gaps}\n`).rows.at(-1)).toEqual({ x: 'Other', values: [null] })
  })

  it('leaves Other blank when a folded slice is blank, rather than summing the rest', () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((l, i) => `${l},${i === 9 ? '' : 10 - i}`).join('\n')
    expect(ok(`type: pie\nlabel,value\n${rows}\n`).rows.at(-1)).toEqual({ x: 'Other', values: [null] })
    const written = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((l, i) => `${l},${8 - i}`).join('\n')
    expect(ok(`type: pie\nlabel,value\nOther,\n${written}\n`).rows.at(-1)).toEqual({ x: 'Other', values: [null] })
  })

  it('folds a written Other slice into the one Other', () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((l, i) => `${l},${8 - i}`).join('\n')
    const block = ok(`type: pie\nlabel,value\nOther,100\n${rows}\n`)
    expect(block.rows.filter(row => row.x === 'Other')).toEqual([{ x: 'Other', values: [101] }])
    expect(block.rows).toHaveLength(CHART_MAX_PIE_SLICES)
  })

  it('keeps a funnel above 8 rows as rows (only pie folds)', () => {
    const rows = Array.from({ length: 10 }, (_, i) => `s${i},${10 - i}`).join('\n')
    expect(ok(`type: funnel\nlabel,value\n${rows}\n`).rows).toHaveLength(10)
  })

  it('sets xKind from every x value, with real calendar days only', () => {
    expect(ok('type: line\nx,v\n2026-12-01,1\n2026-12-02,2\n').xKind).toBe('date')
    expect(ok('type: line\nx,v\n2024-02-29,1\n2000-02-29,1\n').xKind).toBe('date')
    expect(ok('type: line\nx,v\n2026-12,1\n2027-01,2\n').xKind).toBe('month')
    expect(ok('type: line\nx,v\n2026-12-01,1\n2026-12,2\n').xKind).toBe('category')
    for (const x of ['2026-02-30', '2025-02-29', '1900-02-29', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-00', '0099-01-01', '2026-1-01']) {
      expect(ok(`type: line\nx,v\n${x},1\n`).xKind).toBe('category')
    }
    expect(ok('type: line\nx,v\n2026-13,1\n').xKind).toBe('category')
    expect(ok('type: pie\nlabel,value\n2026-01,1\n').xKind).toBe('month')
  })
})

describe('readChartBlock: forgiving numbers', () => {
  it.each([
    ['$1,234.50', 1234.5],
    ['€ 12', 12],
    ['£7', 7],
    ['¥100', 100],
    ['12€', 12],
    ['USD 1,234', 1234],
    ['EUR5', 5],
    ['1,234 USD', 1234],
    ['12usd', 12],
    ['1 234', 1234],
    ['1\u00A0234', 1234],
    ['1\u2009234', 1234],
    ['1\u202F234', 1234],
    ['1,500', 1500],
    ['12%', 12],
    ['12 %', 12],
    ['-3.5', -3.5],
    ['+7', 7],
    ['- 7', -7],
    ['-.5', -0.5],
    ['.5', 0.5],
    ['007', 7],
    ['-0', 0],
    ['(1,234)', -1234],
    ['($1,234.50)', -1234.5],
    ['(12%)', -12],
    ['-$5', -5],
    ['$-5', -5],
    ['+$5', 5],
    ['1,234,567.891', 1234567.891],
  ])('reads %s as %d', (cell, expected) => {
    expect(readValue(cell)).toBe(expected)
  })

  it('reads an empty cell as a gap (null)', () => {
    expect(readValue('')).toBeNull()
    expect(readValue('   ')).toBeNull()
    expect(ok('type: line\nx,v\nrow,\n').rows[0]!.values).toEqual([null])
  })

  it('names the row, the column and the cell for anything else', () => {
    expect(fail('type: bar\nDay,App,Web\n2026-12-01,10,20\n2026-12-02,30,40\n2026-12-03,50,60\n2026-12-04,n/a,80\n')).toEqual({
      error: 'not_a_number', detail: 'Row 4, App: "n/a" isn\'t a number.',
    })
    expect(fail(numBlock('a'.repeat(100))).detail).toContain('"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa…"')
  })

  it.each([
    'n/a', '-', '+', '()', '5.', '.', '1.2.3', '12abc', 'abc', 'Infinity', '-Infinity', 'NaN', '1e5', '1e400', '0x10',
    '9'.repeat(400), '12%%', '12 34', '1,2345', '12,34,567', '1,234 567', '1  234', '$5$', '$5%', '5 USD EUR', 'USD',
    '(-5)', '-(5)', '--5', '+-5', 'USDA 5', '5 USDA', '½', '١٢', '−5',
  ])('refuses %j as not_a_number', cell => {
    expect(fail(numBlock(cell)).error).toBe('not_a_number')
  })

  it('refuses a European decimal comma with a hint instead of reading 1,5 as 15', () => {
    for (const cell of ['1,5', '12,75', '1.234,56', '€1,5', '1,5%']) {
      expect(fail(numBlock(cell))).toEqual({
        error: 'not_a_number', detail: `Row 1, v: ${JSON.stringify(cell)} uses a comma for decimals; write it with a dot, like 1.5.`,
      })
    }
  })

  it('normalises negative zero to zero', () => {
    expect(Object.is(readValue('-0'), 0)).toBe(true)
    expect(Object.is(readValue('(0)'), 0)).toBe(true)
  })
})

describe('readChartBlock: errors and hard limits', () => {
  it('has an example here for every error code', () => {
    const examples: Record<ChartBlockErrorCode, string> = {
      empty: '',
      too_large: 'x'.repeat(CHART_BLOCK_MAX_BYTES + 1),
      unknown_type: 'type: radar\nx,v\na,1\n',
      bad_option: 'type: bar\nstacked: maybe\nx,v\na,1\n',
      bad_text: 'type: line\nx,v\na\u0000,1\n',
      label_too_long: `type: line\nx,v\n${'a'.repeat(CHART_MAX_LABEL_LENGTH + 1)},1\n`,
      bad_csv: 'type: line\nx,v\na,1,2\n',
      bad_header: 'type: line\nx,v,v\na,1,2\n',
      no_rows: 'type: line\nx,v\n',
      too_many_rows: `type: line\nx,v\n${'a,1\n'.repeat(CHART_MAX_ROWS + 1)}`,
      too_many_series: `type: line\nx${',s'.repeat(CHART_MAX_SERIES + 1)}\na${',1'.repeat(CHART_MAX_SERIES + 1)}\n`,
      not_a_number: 'type: line\nx,v\na,b\n',
      bad_value: 'type: pie\nx,v\na,-1\n',
    }
    for (const code of CHART_BLOCK_ERROR_CODES) {
      const error = fail(examples[code])
      expect(error.error).toBe(code)
      // One short sentence a person can act on: it ends in a full stop and fits the card.
      expect(error.detail).toMatch(/^[A-Z"].*\.$/s)
      expect(error.detail.length).toBeLessThanOrEqual(160)
    }
  })

  it('refuses an empty block', () => {
    expect(fail('')).toEqual({ error: 'empty', detail: 'The chart block is empty.' })
    expect(fail('   \n\t\n\uFEFF').error).toBe('empty')
  })

  it('refuses a block over 64 KiB of UTF-8 bytes', () => {
    const base = 'type: line\nx,v\nrow,1\n'
    const exact = base + ' '.repeat(CHART_BLOCK_MAX_BYTES - base.length)
    expect(ok(exact).rows).toEqual([{ x: 'row', values: [1] }])
    expect(fail(base + ' '.repeat(CHART_BLOCK_MAX_BYTES - base.length + 1)).error).toBe('too_large')
    // 16,385 four-byte characters: under the limit in UTF-16 units, over it in bytes.
    expect(fail('😀'.repeat(16_385)).error).toBe('too_large')
    expect(fail('é'.repeat(CHART_BLOCK_MAX_BYTES / 2 + 1)).error).toBe('too_large')
  })

  it('refuses no rows, too many rows, and too many series', () => {
    expect(fail('type: line\n')).toEqual({ error: 'no_rows', detail: 'The chart has no header row or data rows.' })
    expect(fail('type: line\nx,v\n')).toEqual({ error: 'no_rows', detail: 'The chart has a header row but no data rows.' })
    const rows = (count: number) => Array.from({ length: count }, (_, i) => `r${i},${i}`).join('\n')
    expect(ok(`type: line\nx,v\n${rows(CHART_MAX_ROWS)}\n`).rows).toHaveLength(CHART_MAX_ROWS)
    expect(fail(`type: line\nx,v\n${rows(CHART_MAX_ROWS + 1)}\n`)).toEqual({
      error: 'too_many_rows', detail: 'The chart has 1001 rows; the most is 1000.',
    })
    const cols = (count: number) => Array.from({ length: count }, (_, i) => `s${i}`).join(',')
    const vals = (count: number) => Array.from({ length: count }, () => '1').join(',')
    expect(ok(`type: line\nx,${cols(CHART_MAX_SERIES)}\nrow,${vals(CHART_MAX_SERIES)}\n`).columns).toHaveLength(CHART_MAX_SERIES)
    expect(fail(`type: line\nx,${cols(CHART_MAX_SERIES + 1)}\nrow,${vals(CHART_MAX_SERIES + 1)}\n`)).toEqual({
      error: 'too_many_series', detail: 'The chart has 9 series; the most is 8, so split it into two charts.',
    })
  })

  it('refuses a pie over 1,000 rows rather than folding them', () => {
    expect(fail(`type: pie\nlabel,value\n${'a,1\n'.repeat(CHART_MAX_ROWS + 1)}`).error).toBe('too_many_rows')
  })

  it('caps labels at 80 characters and the title, subtitle and source at 200', () => {
    const atLimit = 'é'.repeat(CHART_MAX_LABEL_LENGTH)
    expect(ok(`type: line\n${atLimit},${atLimit}\n${atLimit},1\n`).columns[0]).toBe(atLimit)
    expect(ok(`type: line\nx,v\n${'😀'.repeat(CHART_MAX_LABEL_LENGTH)},1\n`).rows).toHaveLength(1)
    expect(fail(`type: line\nx,v\n${'a'.repeat(CHART_MAX_LABEL_LENGTH + 1)},1\n`)).toEqual({
      error: 'label_too_long', detail: "Row 1's label is longer than 80 characters; shorten it.",
    })
    expect(fail(`type: line\nx,${'a'.repeat(CHART_MAX_LABEL_LENGTH + 1)}\nrow,1\n`).error).toBe('label_too_long')
    expect(fail(`type: line\n${'a'.repeat(CHART_MAX_LABEL_LENGTH + 1)},v\nrow,1\n`).error).toBe('label_too_long')
    expect(fail(`type: line\nunit: ${'a'.repeat(CHART_MAX_LABEL_LENGTH + 1)}\nx,v\nrow,1\n`).error).toBe('label_too_long')
    for (const key of ['title', 'subtitle', 'source']) {
      expect(ok(`type: line\n${key}: ${'a'.repeat(CHART_MAX_TEXT_LENGTH)}\nx,v\nrow,1\n`)).toHaveProperty(key)
      expect(fail(`type: line\n${key}: ${'a'.repeat(CHART_MAX_TEXT_LENGTH + 1)}\nx,v\nrow,1\n`)).toEqual({
        error: 'label_too_long', detail: `The ${key} is longer than 200 characters; shorten it.`,
      })
    }
  })

  it('refuses a broken CSV header or row shape, naming the row and cell', () => {
    expect(fail('type: line\nonlylabel\nrow\n').detail).toBe('The header row needs a label column and at least one series column.')
    expect(fail('type: line\nx,v,\nrow,1,2\n').detail).toBe('Column 3 in the header row has no name.')
    expect(fail('type: line\nx,v,v\nrow,1,2\n').detail).toBe('The header row names "v" twice; each series needs its own name.')
    expect(fail('type: pie\nchannel,orders\nWeb,10\nApp,5\nWeb,20\n')).toEqual({ error: 'bad_csv', detail: 'Rows 1 and 3 are both labeled "Web"; give each slice its own label.' })
    expect(fail('type: funnel\nstep,visitors\nVisited,100\nVisited,40\n').detail).toBe('Rows 1 and 2 are both labeled "Visited"; give each stage its own label.')
    // Other types keep a repeated label: a bar or line row is a point on the axis, not a series of its own.
    expect('error' in readChartBlock('type: bar\nx,v\nWeb,1\nWeb,2\n')).toBe(false)
    expect(fail('type: line\nx,v\nrow\n')).toEqual({ error: 'bad_csv', detail: 'Row 1 has 1 cells but the header row has 2.' })
    expect(fail('type: line\nx,v\na,1\nb,1,2\n').detail).toBe('Row 2 has 3 cells but the header row has 2.')
    expect(fail('type: line\nx,v\n"row,1\n')).toEqual({ error: 'bad_csv', detail: 'Row 1 has a quote that never closes.' })
    expect(fail('type: line\nx,v\n"row"x,1\n').detail).toBe('Row 1 has text after a closing quote in cell 1; put the whole cell inside the quotes.')
    expect(fail('type: line\nx,v\nrow,1"\n').detail).toBe('Row 1 has a quote inside cell 2; wrap the whole cell in quotes and double the inner quote.')
  })
})

// Crafted inputs for the scans: runs of quotes, commas, digits, spaces and markers inside a number cell, option lists
// and header lines, each read at 60 KB to a chart or an error. Measured by hand, the quadratic regexes the reader once
// had took 6 to 9 s on some of these and the linear scans take a few ms; a timed guard belongs in the deep tier
// (shared/testing/wall-clock.ts), since a PR test reads no clock.
const row = 'type: line\nx,v\na,'
const fill = (prefix: string, unit: string, suffix = '') => (n: number) =>
  prefix + unit.repeat(Math.floor((n - prefix.length - suffix.length) / unit.length)) + suffix
const ADVERSARIAL: [string, (n: number) => string][] = [
  ['quotes', fill('', '"')], ['quoted cell', fill(row, '"')], ['commas', fill(row, ',')], ['digits', fill(row, '1', 'x')],
  ['spaces', fill(`${row}1`, ' ', 'x')], ['spaces then %', fill(`${row}1`, ' ', '%x')], ['spaces then $', fill(`${row}1`, ' ', '$x')],
  ['$ runs', fill(row, '$ ', 'x')], ['digit groups', fill(row, '1,', 'x')], ['space groups', fill(row, '1 ')],
  ['doubled quotes', fill(row, '""')], ['parentheses', fill(row, '(', ')')], ['signs', fill(row, '-')],
  ['decimal commas', fill(row, '1,5')], ['colour list', fill('type: bar\ncolors: ', '"a"=b,')],
  ['line list', fill('type: bar\nline: ', '"",')], ['unit word', fill('type: bar\nunit: ', 'a', '!')],
  ['colons', fill('type:', ':')], ['blank lines', fill('', '\n')], ['rows', fill('type: line\nx,v\n', 'a,1\n')],
  ['long key', fill('', 'a', ': b')], ['spaced key', fill('a', ' ', ': b')], ['tabs', fill(row, '\t', 'x')],
  ['bad dates', fill('type: line\nx,v\n', '2026-02-30,1\n')],
]

describe('readChartBlock: crafted inputs', () => {
  it('reads every crafted 60 KB input to a chart or an error', () => {
    for (const [name, make] of ADVERSARIAL) {
      const result = readChartBlock(make(60_000), 'chart')
      expect('error' in result ? CHART_BLOCK_ERROR_CODES : CHART_TYPES, name).toContain('error' in result ? result.error : result.type)
    }
  })
})

describe('writeChartBlock', () => {
  it('writes a canonical block that reads back as the same chart', () => {
    const block = ok(SPEC_BLOCK)
    const written = writeChartBlock(block)
    expect(written).toBe(`type: bar
title: Orders fell 18% after Nov 28
unit: orders
source: Shopify, Nov 1 to Dec 18
stacked: true
colors: Web=teal, App=coral
line: 7-day average
day,Web,App,7-day average
2026-12-01,120,80,190
`)
    expect(ok(written)).toEqual(block)
  })

  it('writes every optional field, quotes what CSV or the colour list needs, and keeps pie two-column', () => {
    const block = ok('type: bar\ntitle: T: a, "b"\nsubtitle: S\nunit: USD\nsource: src\nstacked: true\npalette: cool\ncolors: "A,B"=teal, C=coral, "D""E"=red\nline: C, "D""E"\nx,"A,B",C,"D""E"\n"d,2026"," 1.5 ",,1\n2026-01-02,-2,3,(4)\n')
    expect(ok(writeChartBlock(block))).toEqual(block)
    const pie = ok('type: pie\nlabel,value\nA,1\nB,2\n')
    expect(writeChartBlock(pie)).toContain('label,value\nA,1\nB,2\n')
    expect(ok(writeChartBlock(pie))).toEqual(pie)
  })

  it('quotes a first column name that would read as a header line', () => {
    const block = ok('type: line\n"Time: UTC",v\na,1\n')
    expect(block.xColumn).toBe('Time: UTC')
    expect(writeChartBlock(block)).toContain('\n"Time: UTC",v\n')
    expect(ok(writeChartBlock(block))).toEqual(block)
  })

  it('writes numbers without an exponent so the reader can read them back', () => {
    for (const value of [0, 1, -1, 123456.789, 1e-7, 1e21, -2.5e-12, 5e-324, Number.MAX_SAFE_INTEGER, 1.7976931348623157e308]) {
      const block: ChartBlock = {
        type: 'line', stacked: false, horizontal: false, palette: 'brand', colors: {}, lineSeries: [],
        xKind: 'category', xColumn: 'x', columns: ['v'], rows: [{ x: 'a', values: [value] }],
      }
      expect(ok(writeChartBlock(block))).toEqual(block)
    }
  })
})

describe('chartBlockCsv', () => {
  it('is the block\'s header row and rows, cells quoted as writeChartBlock quotes them', () => {
    const block = ok(SPEC_BLOCK)
    expect(chartBlockCsv(block)).toBe('day,Web,App,7-day average\n2026-12-01,120,80,190\n')
    expect(writeChartBlock(block).endsWith(chartBlockCsv(block))).toBe(true)
    const quoted = ok('type: line\n"Time: UTC","v, 2"\n"say ""hi""",1000\nb,\n')
    expect(chartBlockCsv(quoted)).toBe('Time: UTC,"v, 2"\n"say ""hi""",1000\nb,\n')
    const tiny = ok('type: line\nx,v\na,0.0000001\n')
    expect(chartBlockCsv(tiny)).toBe('x,v\na,0.0000001\n')
  })

  it('keeps a label that starts like a formula as text, and never touches a number', () => {
    const block = ok('type: bar\nx,"=v"\n"@SUM(A1)",-3\n"+1",4\n"-2",(5)\n')
    expect(chartBlockCsv(block)).toBe('x,\'=v\n\'@SUM(A1),-3\n\'+1,4\n\'-2,-5\n')
  })
})

describe('CHART_FENCE_WORDS', () => {
  it('is chart, every type and every alias', () => {
    expect([...CHART_FENCE_WORDS].sort()).toEqual(['chart', ...CHART_TYPES, ...Object.keys(CHART_TYPE_ALIASES)].sort())
  })
})
