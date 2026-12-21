// The chart block reader and writer (shared/chart-block.ts) as properties. Ways they could fail:
//  1. an input string makes the reader throw;
//  2. an accepted block breaks a hard limit or a rule the chart components rely on (a known palette and colour name, a
//     real calendar date, a line series that isn't every series, no negative slice, no two slices or stages with one
//     label);
//  3. writing a block and reading it back gives a different block (a label altered, a number rounded, a colour lost);
//  4. an alias word doesn't map to its type, or a number cell is read as a number it doesn't spell;
//  5. a label is decoded as HTML or Markdown instead of being kept as plain text;
//  6. a label with an unquoted comma refuses the whole chart, or a row that reads two ways is drawn with a guessed value.
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from './testing/prop-runs.ts'
import {
  CHART_BLOCK_ERROR_CODES, CHART_BLOCK_MAX_BYTES, CHART_MAX_LABEL_LENGTH, CHART_MAX_PIE_SLICES, CHART_MAX_ROWS,
  CHART_MAX_SERIES, CHART_MAX_TEXT_LENGTH, CHART_TYPES, CHART_TYPE_ALIASES, COLOR_NAMES, PALETTE_NAMES, readChartBlock,
  writeChartBlock,
} from './chart-block.ts'
import type { ChartBlock, ChartType, ChartUnit, ChartXKind, ColorName } from './chart-block.ts'

/** A character no accepted text may hold: C0 (tab aside, line feed included), DEL, C1 and the Unicode line separators. */
const hasControl = (text: string): boolean => [...text].some(ch => {
  const code = ch.codePointAt(0)!
  return (code < 0x20 && code !== 0x09) || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029
})
// Lone surrogates, a BOM, quotes, commas, colons, equals signs, markup and a tab: every character the CSV, the option
// lists and the header-line rule treat specially, plus what an HTML or Markdown decoder would change.
const ALPHABET = [...'abXY_ 012-,.:;=/"\'!?&*[]()<>#%$€é😀\t', '\uD800', '\uDC00', '\uFEFF', '\u00A0', '\u202F', '&amp;', '**']
const pad = (n: number): string => String(n).padStart(2, '0')
const quoteCsv = (cell: string): string => `"${cell.replaceAll('"', '""')}"`
const charCount = (text: string): number => [...text].length

/** An independent calendar check: the day survives a round trip through Date. */
const realDate = (text: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match || Number(match[1]) < 1000) return false
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  return date.toISOString().slice(0, 10) === text
}

const baseText = (minLength: number, maxLength: number) => fc.array(fc.constantFrom(...ALPHABET), { minLength, maxLength })
  .map(chars => chars.join('').trim())
  .filter(text => charCount(text) <= maxLength)
const labelArb = baseText(0, CHART_MAX_LABEL_LENGTH)
// Series named like Object.prototype keys: a colour lookup on a plain object would find a function there.
const seriesNameArb = fc.oneof(
  labelArb.map(name => (name === '' ? 'x' : name)),
  fc.constantFrom('constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'),
)
const optionalTextArb = fc.option(baseText(1, CHART_MAX_TEXT_LENGTH).map(text => (text === '' ? 'x' : text)), { nil: undefined })

const dateLabelArb = fc.date({ min: new Date('1000-01-01T00:00:00Z'), max: new Date('9999-12-31T00:00:00Z'), noInvalidDate: true })
  .map(date => date.toISOString().slice(0, 10))
const monthLabelArb = fc.tuple(fc.integer({ min: 1000, max: 9999 }), fc.integer({ min: 1, max: 12 }))
  .map(([year, month]) => `${year}-${pad(month)}`)
const categoryLabelArb = labelArb.map(label => (label === '' || /^\d{4}-\d{2}(-\d{2})?$/.test(label) ? `x${label}` : label))

const finiteNumberArb = fc.oneof(
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.double({ min: -1e12, max: 1e12, noNaN: true, noDefaultInfinity: true }),
  fc.double({ min: -1e-6, max: 1e-6, noNaN: true, noDefaultInfinity: true }),
).map(n => (n === 0 ? 0 : n))
const unitArb: fc.Arbitrary<ChartUnit | undefined> = fc.option(
  fc.oneof(
    fc.constantFrom('USD', 'EUR', 'JPY', 'GBP', 'KWD').map(code => ({ kind: 'currency' as const, code })),
    fc.constant({ kind: 'percent' as const }),
    fc.constantFrom('orders', 'visitors', 'per_day', 'Besuche').map(word => ({ kind: 'word' as const, word })),
  ),
  { nil: undefined },
)

const blockArb: fc.Arbitrary<ChartBlock> = fc.constantFrom(...CHART_TYPES).chain(type => {
  const twoColumn = type === 'pie' || type === 'funnel'
  const columnsArb: fc.Arbitrary<string[]> = twoColumn
    ? seriesNameArb.map(name => [name])
    : fc.uniqueArray(seriesNameArb, { minLength: 1, maxLength: CHART_MAX_SERIES })
  return columnsArb.chain(columns => {
    const valueArb: fc.Arbitrary<number | null> = fc.oneof(
      fc.constant(null),
      twoColumn ? finiteNumberArb.map(Math.abs) : finiteNumberArb,
    )
    const rowsArb = fc.constantFrom<ChartXKind>('category', 'date', 'month').chain(xKind => {
      const xArb = xKind === 'date' ? dateLabelArb : xKind === 'month' ? monthLabelArb : categoryLabelArb
      const rowArb = fc.tuple(xArb, fc.array(valueArb, { minLength: columns.length, maxLength: columns.length }))
        .map(([x, values]) => ({ x, values }))
      const size = { minLength: 1, maxLength: type === 'pie' ? CHART_MAX_PIE_SLICES : 12 }
      return (twoColumn ? fc.uniqueArray(rowArb, { ...size, selector: row => row.x }) : fc.array(rowArb, size))
        .map(rows => ({ rows, xKind }))
    })
    const colorsArb: fc.Arbitrary<Partial<Record<string, ColorName>>> = fc.array(
      fc.tuple(fc.constantFrom(...columns), fc.constantFrom(...COLOR_NAMES)),
      { maxLength: columns.length },
    ).map(entries => Object.fromEntries(entries))
    const barArb = fc.record({
      stacked: fc.boolean(),
      horizontal: fc.boolean(),
      lineSeries: fc.subarray(columns, { maxLength: columns.length - 1 }),
    }).map(bar => (bar.horizontal ? { ...bar, lineSeries: [] } : bar))
    const optionsArb = type === 'bar' ? barArb : fc.constant({ stacked: false, horizontal: false, lineSeries: [] as string[] })
    const headArb = fc.record({
      title: optionalTextArb,
      subtitle: optionalTextArb,
      unit: unitArb,
      source: optionalTextArb,
      palette: fc.constantFrom(...PALETTE_NAMES),
      xColumn: fc.oneof(labelArb, fc.constantFrom('Time: UTC', 'type: bar', 'day')),
    })
    return fc.tuple(headArb, rowsArb, colorsArb, optionsArb).map(([head, rowSet, colors, options]) => ({
      type,
      ...head.title !== undefined ? { title: head.title } : {},
      ...head.subtitle !== undefined ? { subtitle: head.subtitle } : {},
      ...head.unit !== undefined ? { unit: head.unit } : {},
      ...head.source !== undefined ? { source: head.source } : {},
      stacked: options.stacked,
      horizontal: options.horizontal,
      palette: head.palette,
      colors,
      lineSeries: options.lineSeries,
      xKind: rowSet.xKind,
      xColumn: head.xColumn,
      columns,
      rows: rowSet.rows,
    }))
  })
})

const cellArb = fc.constantFrom(
  '1', '-2.5', '', '$1,234', '12%', 'abc', '2026-01-02', '2026-02-30', '2025-02-29', '2026-01', '(3)', '1,5', '-0',
  'constructor', 'Other',
)
const simpleSourceArb = fc.tuple(
  fc.option(fc.constantFrom(...CHART_TYPES), { nil: undefined }),
  fc.array(fc.array(cellArb, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 12 }),
).map(([type, rows]) => {
  const width = rows[0]!.length
  const header = ['label', ...Array.from({ length: Math.max(0, width - 1) }, (_, i) => `s${i}`)].join(',')
  const body = rows.map(cells => Array.from({ length: width }, (_, i) => quoteCsv(cells[i] ?? '')).join(',')).join('\n')
  return `${type ? `type: ${type}\n` : ''}${header}\n${body}\n`
})

// A near-valid block with edits at random places: what a model's slip or a hostile tool result looks like, and where a
// parser's edge cases live (a quote opened mid-cell, a CR, a NUL, a lone surrogate, a cut-off line).
const NASTY = ['"', ',', '\n', '\r', '\r\n', '\u0000', '\u0085', '\uFEFF', '\uD800', ':', '=', '%', '$', '(', ')', '-', '.', ' ', '\t', '1,5', 'type: pie\n', 'line: a\n', 'horizontal: true\n']
const mutatedArb = fc.tuple(
  fc.oneof(blockArb.map(writeChartBlock), simpleSourceArb),
  fc.array(fc.tuple(fc.nat(), fc.nat({ max: 6 }), fc.constantFrom(...NASTY)), { minLength: 1, maxLength: 6 }),
).map(([source, edits]) => edits.reduce((text, [at, cut, insert]) => {
  const index = text.length === 0 ? 0 : at % text.length
  return text.slice(0, index) + insert + text.slice(index + cut)
}, source))

const sourceArb = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 300 }),
  fc.string({ unit: fc.constantFrom(...ALPHABET, '\n', '\r'), maxLength: 300 }),
  blockArb.map(writeChartBlock),
  simpleSourceArb,
  mutatedArb,
)
const fenceArb = fc.option(fc.constantFrom('chart', 'radar', ...CHART_TYPES, ...Object.keys(CHART_TYPE_ALIASES)), { nil: undefined })

function checkAccepted(block: ChartBlock): void {
  expect(CHART_TYPES).toContain(block.type)
  expect(PALETTE_NAMES).toContain(block.palette)
  expect(block.columns.length).toBeGreaterThanOrEqual(1)
  expect(block.columns.length).toBeLessThanOrEqual(CHART_MAX_SERIES)
  expect(new Set(block.columns).size).toBe(block.columns.length)
  const twoColumn = block.type === 'pie' || block.type === 'funnel'
  if (twoColumn) expect(block.columns).toHaveLength(1)
  if (twoColumn) expect(new Set(block.rows.map(row => row.x)).size).toBe(block.rows.length)
  expect(block.rows.length).toBeGreaterThanOrEqual(1)
  expect(block.rows.length).toBeLessThanOrEqual(block.type === 'pie' ? CHART_MAX_PIE_SLICES : CHART_MAX_ROWS)
  for (const label of [block.xColumn, ...block.columns, ...block.rows.map(row => row.x)]) {
    expect(charCount(label)).toBeLessThanOrEqual(CHART_MAX_LABEL_LENGTH)
    expect(hasControl(label)).toBe(false)
    expect(label).toBe(label.trim())
  }
  for (const column of block.columns) {
    expect(column).not.toBe('')
    const colour = block.colors[column]
    expect(colour === undefined || (COLOR_NAMES as readonly string[]).includes(colour)).toBe(true)
  }
  for (const key of Object.keys(block.colors)) expect(block.columns).toContain(key)
  for (const row of block.rows) {
    expect(row.values).toHaveLength(block.columns.length)
    for (const value of row.values) {
      if (value === null) continue
      expect(Number.isFinite(value)).toBe(true)
      expect(Object.is(value, -0)).toBe(false)
      if (twoColumn) expect(value).toBeGreaterThanOrEqual(0)
    }
  }
  if (block.xKind === 'date') for (const row of block.rows) expect(realDate(row.x)).toBe(true)
  if (block.xKind === 'month') for (const row of block.rows) expect(realDate(`${row.x}-01`)).toBe(true)
  if (block.type !== 'bar') expect([block.stacked, block.horizontal, block.lineSeries.length]).toEqual([false, false, 0])
  if (block.horizontal) expect(block.lineSeries).toEqual([])
  expect(block.lineSeries.length).toBeLessThan(block.columns.length)
  for (const series of block.lineSeries) expect(block.columns).toContain(series)
  for (const text of [block.title, block.subtitle, block.source]) {
    if (text === undefined) continue
    expect(text).not.toBe('')
    expect(charCount(text)).toBeLessThanOrEqual(CHART_MAX_TEXT_LENGTH)
    expect(hasControl(text)).toBe(false)
  }
  if (block.unit?.kind === 'word') expect(charCount(block.unit.word)).toBeLessThanOrEqual(CHART_MAX_LABEL_LENGTH)
}

describe('readChartBlock properties', () => {
  it.prop([sourceArb, fenceArb], { numRuns: runs('default') })(
    'never throws, and returns a chart within every limit or a known error with a one-sentence detail (failures 1, 2)', (source, fence) => {
      const result = readChartBlock(source, fence)
      if ('error' in result) {
        expect(CHART_BLOCK_ERROR_CODES).toContain(result.error)
        expect(result.detail).toMatch(/^[A-Z"].*\.$/s)
        expect(result.detail.length).toBeLessThanOrEqual(200)
      } else {
        checkAccepted(result)
      }
    },
  )

  // A pie's slices and a funnel's stages are keyed by label, so a repeated one is refused, naming both rows.
  it.prop([blockArb.filter(b => b.type === 'pie' || b.type === 'funnel'), fc.nat(), fc.nat()], { numRuns: runs('default') })(
    'refuses a pie or funnel that repeats a row label, naming both rows (failure 2)', (block, from, at) => {
      const copied = block.rows[from % block.rows.length]!
      const index = at % (block.rows.length + 1)
      const rows = [...block.rows.slice(0, index), { ...copied, values: [...copied.values] }, ...block.rows.slice(index)]
      const result = readChartBlock(writeChartBlock({ ...block, rows }))
      expect(result).toMatchObject({ error: 'bad_csv' })
      const [first, second] = rows.map((row, i) => (row.x === copied.x ? i + 1 : 0)).filter(n => n > 0)
      expect('error' in result && result.detail).toMatch(new RegExp(`^Rows ${first} and ${second} are both labeled `))
    },
  )

  it.prop([fc.string({ unit: 'binary', maxLength: 2000 }), fc.nat({ max: 4 })], { numRuns: runs('default') })(
    'never throws on a long string or one past the size limit (failure 1)', (text, copies) => {
      const source = text.repeat(Math.ceil(CHART_BLOCK_MAX_BYTES / Math.max(1, text.length)) * copies)
      expect(() => readChartBlock(source, 'chart')).not.toThrow()
    },
  )
})

describe('writeChartBlock properties', () => {
  it.prop([blockArb], { numRuns: runs('default') })('writing a block and reading it back gives the same block (failure 3)', block => {
    expect(readChartBlock(writeChartBlock(block))).toEqual(block)
  })
})

const typeOf = (source: string, fence?: string): ChartType => {
  const result = readChartBlock(source, fence)
  if ('error' in result) throw new Error(result.detail)
  return result.type
}

describe('type aliases (failure 4)', () => {
  it.prop([fc.constantFrom(...CHART_TYPES, ...Object.keys(CHART_TYPE_ALIASES)), fc.array(fc.boolean(), { maxLength: 8 }), fc.constantFrom('', ' ', '\t')], { numRuns: runs('default') })(
    'maps every type and alias in any letter case, in the type line and as the fence word', (word, upper, space) => {
      const cased = [...word].map((ch, i) => (upper[i] ? ch.toUpperCase() : ch)).join('')
      const expected = (CHART_TYPE_ALIASES as Record<string, ChartType>)[word] ?? (word as ChartType)
      expect(typeOf(`type:${space}${cased}${space}\nlabel,value\nrow,1\n`)).toBe(expected)
      expect(typeOf('label,value\nrow,1\n', cased)).toBe(expected)
    },
  )
})

describe('x kind (failure 2)', () => {
  const dayShapedArb = fc.tuple(fc.integer({ min: 0, max: 9999 }), fc.integer({ min: 0, max: 13 }), fc.integer({ min: 0, max: 32 }))
    .map(([year, month, day]) => `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`)
  it.prop([fc.array(fc.oneof(dayShapedArb, dateLabelArb), { minLength: 1, maxLength: 6 })], { numRuns: runs('default') })(
    'is date exactly when every x value is a real calendar day, checked against Date', xs => {
      const result = readChartBlock(`type: line\nx,v\n${xs.map(x => `${x},1`).join('\n')}\n`)
      expect(result).toMatchObject({ xKind: xs.every(realDate) ? 'date' : 'category' })
    },
  )
})

describe('label text (failure 5)', () => {
  it.prop([labelArb], { numRuns: runs('default') })('keeps a label exactly as plain text, with no HTML or Markdown processing', label => {
    const result = readChartBlock(`type: line\nx,v\n${quoteCsv(label)},1\n`)
    expect('error' in result).toBe(false)
    if (!('error' in result)) expect(result.rows[0]!.x).toBe(label)
  })
})

const thousands = (digits: string, separator: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator)
const formattedNumberArb = fc.record({
  whole: fc.integer({ min: 0, max: 999_999_999 }).map(String),
  frac: fc.option(fc.integer({ min: 0, max: 999 }).map(n => String(n).padStart(3, '0')), { nil: undefined }),
  negative: fc.boolean(),
  separator: fc.constantFrom('', ',', ' ', '\u00A0', '\u2009', '\u202F'),
  prefix: fc.constantFrom('', '$', '€ ', '£', '¥', 'USD ', 'EUR'),
  suffix: fc.constantFrom('', '%', ' %', ' USD', '€', ' JPY'),
  parenthesized: fc.boolean(),
  plus: fc.boolean(),
}).map(input => (input.prefix === '' ? input : { ...input, suffix: '' }))

describe('numbers (failure 4)', () => {
  it.prop([formattedNumberArb], { numRuns: runs('default') })('reads a formatted number back as the number it was formatted from', input => {
    const grouped = thousands(input.whole, input.separator)
    const body = `${input.prefix}${input.frac === undefined ? grouped : `${grouped}.${input.frac}`}${input.suffix}`
    const cell = input.negative
      ? input.parenthesized ? `(${body})` : `-${body}`
      : input.plus ? `+${body}` : body
    const expected = Number(`${input.negative ? '-' : ''}${input.whole}${input.frac === undefined ? '' : `.${input.frac}`}`) || 0
    expect(readChartBlock(`type: line\nx,v\nrow,${quoteCsv(cell)}\n`)).toMatchObject({ rows: [{ values: [expected] }] })
  })

  const numberCellArb = fc.string({ unit: fc.constantFrom(...'0123456789.,  -+()$€%eE', 'USD', 'NaN', 'Infinity'), maxLength: 16 })
  it.prop([numberCellArb], { numRuns: runs('default') })('reads any cell as a gap, a refusal, or exactly the digits it spells', cell => {
    const result = readChartBlock(`type: line\nx,v\nrow,${quoteCsv(cell)}\n`)
    if ('error' in result) {
      expect(result.error).toBe('not_a_number')
      return
    }
    const value = result.rows[0]!.values[0]!
    if (value === null) {
      expect(cell.trim()).toBe('')
      return
    }
    // Every digit and the one dot, in order, and nothing else: a comma or space is never a decimal point, and no
    // letter (an exponent, NaN, Infinity) adds to the value.
    const spelled = cell.replace(/[^0-9.]/g, '')
    expect(Math.abs(value)).toBe(Number(spelled.startsWith('.') ? `0${spelled}` : spelled))
  })
})

// Words that are never numbers, so a comma between them can only belong to the label.
const wordArb = fc.constantFrom<string>('Paris', 'France', 'Acme', 'Inc.', 'Q1 2026', 'New York', 'Jan 5', 'Week 1', 'a.m.', 'café', 'Web')
const commaArb = fc.constantFrom(',', ', ', ' , ', ',  ')
const commaLabelArb = fc.tuple(wordArb, fc.array(fc.tuple(commaArb, wordArb), { minLength: 1, maxLength: 4 }))
  .map(([first, rest]) => rest.reduce((label, [comma, word]) => label + comma + word, first))
const header = (series: number): string => ['label', ...Array.from({ length: series }, (_, i) => `s${i}`)].join(',')
const readRow = (series: number, row: string) => readChartBlock(`type: bar\n${header(series)}\n${row}\n`)

describe('a label with unquoted commas (failure 6)', () => {
  it.prop([commaLabelArb, fc.array(finiteNumberArb, { minLength: 1, maxLength: 4 }), fc.constantFrom(',', ', ')], { numRuns: runs('default') })(
    'reads as one label and the numbers in their columns', (label, values, comma) => {
      const written = values.map(value => String(Math.trunc(value)))
      const result = readRow(values.length, [label, ...written].join(comma))
      expect(result).toMatchObject({ rows: [{ x: label, values: written.map(Number) }] })
    },
  )

  const dateArb = fc.constantFrom('Jan 5', 'January', 'Sept 30th', 'Week of May', '5 Dec', 'Signups, Feb. 1')
  it.prop([dateArb, fc.integer({ min: 1900, max: 2099 }), fc.integer({ min: 0, max: 999 })], { numRuns: runs('default') })(
    'keeps a spaced year that completes a date in the label', (date, year, value) => {
      expect(readRow(1, `${date}, ${year}, ${value}`)).toMatchObject({ rows: [{ x: `${date}, ${year}`, values: [value] }] })
    },
  )

  // Without a month before it, a number is as likely a count in a column the header doesn't name.
  it.prop([fc.oneof(wordArb, commaLabelArb).filter(label => !/(?:Jan 5)$/.test(label)), fc.integer({ min: 0, max: 9999 }), fc.integer({ min: 0, max: 999 })], { numRuns: runs('default') })(
    'refuses a row with a number between the label and the value', (label, number, value) => {
      expect(readRow(1, `${label}, ${number}, ${value}`)).toMatchObject({ error: 'bad_csv' })
    },
  )

  // "Paris, 75,200" is 200 for "Paris, 75" and also 75,200 for "Paris", whichever side of the value it falls on.
  const leadArb = fc.tuple(fc.constantFrom('', '$', '-', 'USD '), fc.integer({ min: 1, max: 999 })).map(([mark, n]) => `${mark}${n}`)
  const groupArb = fc.integer({ min: 0, max: 999 }).map(n => String(n).padStart(3, '0'))
  it.prop([fc.oneof(wordArb, commaLabelArb), commaArb, leadArb, groupArb, fc.array(fc.integer({ min: 0, max: 999 }), { maxLength: 3 })], { numRuns: runs('default') })(
    'refuses a row whose thousands comma gives two readings', (label, comma, lead, group, more) => {
      for (const row of [
        [`${label}${comma}${lead},${group}`, ...more.map(String)],
        [label, ...more.map(String), `${lead},${group}`],
      ]) {
        expect(readRow(more.length + 1, row.join(','))).toMatchObject({ error: 'bad_csv' })
      }
    },
  )

  const pieceArb = fc.constantFrom('Paris', ' France', '', ' ', '1', ' 1', '200', ' 200', '000', '$5', '(3', '4)', '2.5', '"Web"', '"1,200"', '12%', 'abc')
  it.prop([fc.integer({ min: 1, max: 3 }), fc.array(pieceArb, { minLength: 2, maxLength: 7 })], { numRuns: runs('default') })(
    'only ever draws the last cells as the values and the rest, as written, as the label', (series, pieces) => {
      if (pieces.length <= series + 1) return
      const result = readRow(series, pieces.join(','))
      if ('error' in result) return
      const label = pieces.slice(0, pieces.length - series)
      expect(result.rows[0]!.x).toBe(label.join(',').trim())
      expect(readRow(series, [quoteCsv(result.rows[0]!.x), ...pieces.slice(label.length)].join(','))).toEqual(result)
    },
  )

  it.each([
    ['two numbers where the header names one value', 'North,12,15'],
    ['a count before a percent', 'Visited, 1200, 100%'],
    ['a count that looks like a year', 'Visited, 1950, 100%'],
    ['two money amounts where the header names one value', 'North, $12, $15'],
    ['a count with a suffix', 'Visited, 1.2k, 100%'],
    ['a year with no month before it', '2026, Paris, 5'],
    ['only numbers before the value', '12, 15, 20'],
    ['a value that is not a number', 'Paris, France, abc'],
    ['a gap for a value', 'Paris, France,'],
    ['an empty piece in the label', 'Paris,,5'],
    ['a quoted piece in the label', '"Paris", France, 5'],
  ])('refuses %s', (_, row) => {
    expect(readRow(1, row)).toMatchObject({ error: 'bad_csv' })
  })
})
