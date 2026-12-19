// The chart block reader and writer (shared/chart-block.ts) as properties. Ways they could fail:
//  1. an input string makes the reader throw;
//  2. an accepted block breaks a hard limit, or a palette or colour name isn't one of ours;
//  3. writing a block and reading it back gives a different block (a label altered, a number rounded, a colour lost);
//  4. an alias word doesn't map to its type, or a formatted number doesn't read back as the number it came from;
//  5. a label is decoded as HTML or Markdown instead of being kept as plain text.
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from './testing/prop-runs.ts'
import {
  CHART_MAX_LABEL_LENGTH, CHART_MAX_PIE_SLICES, CHART_MAX_ROWS, CHART_MAX_SERIES, CHART_TYPES, CHART_TYPE_ALIASES,
  COLOR_NAMES, PALETTE_NAMES, readChartBlock, writeChartBlock,
} from './chart-block.ts'
import type { ChartBlock, ChartBlockErrorCode, ChartType, ChartUnit, ChartXKind, ColorName } from './chart-block.ts'

const ERROR_CODES: ChartBlockErrorCode[] = [
  'empty', 'too_large', 'unknown_type', 'no_rows', 'too_many_rows', 'too_many_series', 'not_a_number', 'bad_header',
  'label_too_long', 'bad_option',
]
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000A-\u001F\u007F-\u009F]/
const DATE_OR_MONTH = /^\d{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?$/
const ALPHABET = [...'abXY_ 012-,.:;=/"\'!?&*[]()<>#é😀\t']
const pad = (n: number): string => String(n).padStart(2, '0')
const quoteCsv = (cell: string): string => `"${cell.replaceAll('"', '""')}"`

const baseText = (minLength: number) => fc.array(fc.constantFrom(...ALPHABET), { minLength, maxLength: CHART_MAX_LABEL_LENGTH })
  .map(chars => chars.join('').trim())
const labelArb = baseText(0)
const seriesNameArb = baseText(0).map(name => (name === '' ? 'x' : name))
const optionalTextArb = fc.option(baseText(1).map(text => (text === '' ? 'x' : text)), { nil: undefined })

const dateLabelArb = fc.tuple(
  fc.integer({ min: 2020, max: 2030 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }),
).map(([year, month, day]) => `${year}-${pad(month)}-${pad(day)}`)
const monthLabelArb = fc.tuple(fc.integer({ min: 2020, max: 2030 }), fc.integer({ min: 1, max: 12 }))
  .map(([year, month]) => `${year}-${pad(month)}`)
const categoryLabelArb = labelArb.map(label => (label === '' || DATE_OR_MONTH.test(label) ? `x${label}` : label))

const finiteNumberArb = fc.oneof(
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.double({ min: -1_000_000, max: 1_000_000, noNaN: true, noDefaultInfinity: true }),
).map(n => (n === 0 ? 0 : n))
const valueArb: fc.Arbitrary<number | null> = fc.oneof(fc.constant(null), finiteNumberArb)
const unitArb: fc.Arbitrary<ChartUnit | undefined> = fc.option(
  fc.oneof(
    fc.constantFrom('USD', 'EUR', 'JPY', 'GBP').map(code => ({ kind: 'currency' as const, code })),
    fc.constant({ kind: 'percent' as const }),
    fc.constantFrom('orders', 'visitors', 'per_day').map(word => ({ kind: 'word' as const, word })),
  ),
  { nil: undefined },
)

const blockArb: fc.Arbitrary<ChartBlock> = fc.constantFrom(...CHART_TYPES).chain(type => {
  const columnsArb: fc.Arbitrary<string[]> = type === 'pie' || type === 'funnel'
    ? seriesNameArb.map(name => [name])
    : fc.uniqueArray(seriesNameArb, { minLength: 1, maxLength: CHART_MAX_SERIES })
  return columnsArb.chain(columns => {
    const rowsArb = fc.constantFrom<ChartXKind>('category', 'date', 'month').chain(xKind => {
      const xArb = xKind === 'date' ? dateLabelArb : xKind === 'month' ? monthLabelArb : categoryLabelArb
      const rowArb = fc.tuple(xArb, fc.array(valueArb, { minLength: columns.length, maxLength: columns.length }))
        .map(([x, values]) => ({ x, values }))
      const maxRows = type === 'pie' ? CHART_MAX_PIE_SLICES : 12
      return fc.array(rowArb, { minLength: 1, maxLength: maxRows }).map(rows => ({ rows, xKind }))
    })
    const colorsArb: fc.Arbitrary<Record<string, ColorName>> = fc.array(
      fc.tuple(fc.constantFrom(...columns), fc.constantFrom(...COLOR_NAMES)),
      { maxLength: columns.length },
    ).map(entries => Object.fromEntries(entries) as Record<string, ColorName>)
    const lineSeriesArb: fc.Arbitrary<string[]> = type === 'bar'
      ? fc.array(fc.constantFrom(...columns), { maxLength: columns.length }).map(names => [...new Set(names)])
      : fc.constant([] as string[])
    const flagsArb = type === 'bar'
      ? fc.record({ stacked: fc.boolean(), horizontal: fc.boolean() })
      : fc.constant({ stacked: false, horizontal: false })
    const headArb = fc.record({
      title: optionalTextArb,
      subtitle: optionalTextArb,
      unit: unitArb,
      source: optionalTextArb,
      palette: fc.constantFrom(...PALETTE_NAMES),
    })
    return fc.tuple(headArb, rowsArb, colorsArb, lineSeriesArb, flagsArb).map(([head, rowSet, colors, lineSeries, flags]) => ({
      type,
      ...(head.title !== undefined ? { title: head.title } : {}),
      ...(head.subtitle !== undefined ? { subtitle: head.subtitle } : {}),
      ...(head.unit !== undefined ? { unit: head.unit } : {}),
      ...(head.source !== undefined ? { source: head.source } : {}),
      stacked: flags.stacked,
      horizontal: flags.horizontal,
      palette: head.palette,
      colors,
      lineSeries,
      xKind: rowSet.xKind,
      columns,
      rows: rowSet.rows,
    }))
  })
})

const cellArb = fc.constantFrom('1', '-2.5', '', '$1,234', '12%', 'abc', '2026-01-02', '2026-01', '(3)')
const simpleSourceArb = fc.tuple(
  fc.option(fc.constantFrom(...CHART_TYPES), { nil: undefined }),
  fc.array(fc.array(cellArb, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 4 }),
).map(([type, rows]) => {
  const width = rows[0]!.length
  const header = ['label', ...Array.from({ length: Math.max(0, width - 1) }, (_, i) => `s${i}`)].join(',')
  const body = rows.map(cells => Array.from({ length: width }, (_, i) => quoteCsv(cells[i] ?? '')).join(',')).join('\n')
  return `${type ? `type: ${type}\n` : ''}${header}\n${body}\n`
})

const sourceArb = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 300 }),
  fc.string({ maxLength: 200 }),
  blockArb.map(writeChartBlock),
  simpleSourceArb,
)
const fenceArb = fc.option(fc.constantFrom('chart', ...CHART_TYPES, ...Object.keys(CHART_TYPE_ALIASES)), { nil: undefined })

function checkAccepted(block: ChartBlock): void {
  expect(CHART_TYPES).toContain(block.type)
  expect(PALETTE_NAMES).toContain(block.palette)
  for (const colour of Object.values(block.colors)) expect(COLOR_NAMES).toContain(colour)
  expect(block.columns.length).toBeGreaterThanOrEqual(1)
  expect(block.columns.length).toBeLessThanOrEqual(CHART_MAX_SERIES)
  if (block.type === 'pie' || block.type === 'funnel') expect(block.columns).toHaveLength(1)
  expect(block.rows.length).toBeGreaterThanOrEqual(1)
  expect(block.rows.length).toBeLessThanOrEqual(CHART_MAX_ROWS)
  if (block.type === 'pie') expect(block.rows.length).toBeLessThanOrEqual(CHART_MAX_PIE_SLICES)
  for (const column of block.columns) {
    expect([...column].length).toBeLessThanOrEqual(CHART_MAX_LABEL_LENGTH)
    expect(column).not.toMatch(CONTROL_IN_TEXT)
    expect(block.colors[column] === undefined || COLOR_NAMES.includes(block.colors[column])).toBe(true)
  }
  for (const key of Object.keys(block.colors)) expect(block.columns).toContain(key)
  for (const row of block.rows) {
    expect(row.values).toHaveLength(block.columns.length)
    expect([...row.x].length).toBeLessThanOrEqual(CHART_MAX_LABEL_LENGTH)
    expect(row.x).not.toMatch(CONTROL_IN_TEXT)
    for (const value of row.values) if (value !== null) expect(Number.isFinite(value)).toBe(true)
  }
  if (block.lineSeries.length > 0) expect(block.type).toBe('bar')
  for (const series of block.lineSeries) expect(block.columns).toContain(series)
  for (const text of [block.title, block.subtitle, block.source]) {
    if (text === undefined) continue
    expect([...text].length).toBeLessThanOrEqual(CHART_MAX_LABEL_LENGTH)
    expect(text).not.toMatch(CONTROL_IN_TEXT)
  }
  if (block.unit?.kind === 'word') expect([...block.unit.word].length).toBeLessThanOrEqual(CHART_MAX_LABEL_LENGTH)
}

describe('readChartBlock properties', () => {
  it.prop([fc.string({ unit: 'binary', maxLength: 400 }), fc.option(fc.string({ maxLength: 8 }), { nil: undefined })], { numRuns: runs('default') })(
    'never throws on any string, and returns a chart or a known error with a detail (failure 1)', (source, fence) => {
      const result = readChartBlock(source, fence)
      if ('error' in result) {
        expect(ERROR_CODES).toContain(result.error)
        expect(typeof result.detail).toBe('string')
        expect(result.detail.length).toBeGreaterThan(0)
      } else {
        expect(CHART_TYPES).toContain(result.type)
      }
    },
  )

  it.prop([sourceArb, fenceArb], { numRuns: runs('default') })(
    'every accepted block is within every hard limit, with only known palette and colour names (failure 2)', (source, fence) => {
      const result = readChartBlock(source, fence)
      if (!('error' in result)) checkAccepted(result)
    },
  )
})

describe('writeChartBlock properties', () => {
  it.prop([blockArb], { numRuns: runs('default') })('writing a block and reading it back gives the same block (failure 3)', block => {
    const written = writeChartBlock(block)
    expect(readChartBlock(written)).toEqual(block)
  })

  it.prop([blockArb], { numRuns: runs('default') })('everything it writes satisfies the reader limits and known names', block => {
    const written = writeChartBlock(block)
    expect(written.length).toBeLessThanOrEqual(64 * 1024)
    const result = readChartBlock(written)
    expect('error' in result).toBe(false)
    if (!('error' in result)) checkAccepted(result)
  })
})

const typeOf = (source: string, fence?: string): ChartType => {
  const result = readChartBlock(source, fence)
  if ('error' in result) throw new Error(result.detail)
  return result.type
}

describe('type aliases (failure 4)', () => {
  it('maps every alias to its type in the type line and as a fence word, in any case', () => {
    for (const [alias, type] of Object.entries(CHART_TYPE_ALIASES)) {
      for (const word of [alias, alias.toUpperCase(), alias[0]!.toUpperCase() + alias.slice(1)]) {
        expect(typeOf(`type: ${word}\nlabel,value\nrow,1\n`)).toBe(type)
        expect(typeOf('label,value\nrow,1\n', word)).toBe(type)
      }
    }
    for (const type of CHART_TYPES) {
      expect(typeOf(`type: ${type}\nlabel,value\nrow,1\n`)).toBe(type)
      expect(typeOf('label,value\nrow,1\n', type)).toBe(type)
    }
  })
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
  separator: fc.constantFrom(',', ' ', '\u00A0', '\u2009'),
  prefix: fc.constantFrom('', '$', '€ ', '£', '¥', 'USD ', 'EUR '),
  suffix: fc.constantFrom('', '%', ' USD', '€', ' JPY'),
  parenthesized: fc.boolean(),
  plus: fc.boolean(),
})

describe('numbers (failure 4)', () => {
  it.prop([formattedNumberArb], { numRuns: runs('default') })('reads a formatted number back as the number it was formatted from', input => {
    const grouped = thousands(input.whole, input.separator)
    const numberText = input.frac === undefined ? grouped : `${grouped}.${input.frac}`
    const body = `${input.prefix}${numberText}${input.suffix}`
    const cell = input.negative
      ? input.parenthesized ? `(${body})` : `-${body}`
      : input.plus ? `+${body}` : body
    const plain = `${input.negative ? '-' : ''}${input.whole}${input.frac === undefined ? '' : `.${input.frac}`}`
    let expected = Number(plain)
    if (expected === 0) expected = 0
    const result = readChartBlock(`type: line\nx,v\nrow,${quoteCsv(cell)}\n`)
    expect('error' in result).toBe(false)
    if (!('error' in result)) expect(result.rows[0]!.values[0]).toBe(expected)
  })
})
