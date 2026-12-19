// The chart block reader: one pure function that reads a chart fence's text into a typed chart or a typed error.
// The block is untrusted text from an answer: no HTML, no Markdown, no network, hard limits, and every accepted value
// is plain text. `writeChartBlock` writes a block back out (Copy uses it) and `readChartBlock` reads it as the same block.
import { currencyDigits } from './currency-digits.ts'

export const CHART_TYPES = ['line', 'area', 'bar', 'pie', 'funnel'] as const
export type ChartType = (typeof CHART_TYPES)[number]

/** Type words accepted besides `CHART_TYPES`, each mapping to its type. */
export const CHART_TYPE_ALIASES = {
  column: 'bar',
  donut: 'pie',
  doughnut: 'pie',
  spline: 'line',
} as const satisfies Record<string, ChartType>

export const PALETTE_NAMES = ['brand', 'vivid', 'soft', 'warm', 'cool', 'mono'] as const
export type PaletteName = (typeof PALETTE_NAMES)[number]

export const COLOR_NAMES = [
  'blue', 'indigo', 'sky', 'teal', 'green', 'lime', 'yellow', 'amber',
  'orange', 'coral', 'red', 'pink', 'magenta', 'violet', 'brown', 'grey',
] as const
export type ColorName = (typeof COLOR_NAMES)[number]

export const CHART_BLOCK_MAX_BYTES = 64 * 1024
export const CHART_MAX_ROWS = 1000
export const CHART_MAX_SERIES = 8
export const CHART_MAX_LABEL_LENGTH = 80
export const CHART_MAX_PIE_SLICES = 8
export const CHART_PIE_OTHER_LABEL = 'Other'

export type ChartUnit =
  | { kind: 'currency'; code: string }
  | { kind: 'percent' }
  | { kind: 'word'; word: string }

export type ChartXKind = 'category' | 'date' | 'month'

export interface ChartRow {
  x: string
  values: (number | null)[]
}

export interface ChartBlock {
  type: ChartType
  title?: string
  subtitle?: string
  unit?: ChartUnit
  source?: string
  stacked: boolean
  horizontal: boolean
  palette: PaletteName
  colors: Record<string, ColorName>
  lineSeries: string[]
  xKind: ChartXKind
  columns: string[]
  rows: ChartRow[]
}

export type ChartBlockErrorCode =
  | 'empty'
  | 'too_large'
  | 'unknown_type'
  | 'no_rows'
  | 'too_many_rows'
  | 'too_many_series'
  | 'not_a_number'
  | 'bad_header'
  | 'label_too_long'
  | 'bad_option'

export type ChartBlockError = { error: ChartBlockErrorCode; detail: string }

const TYPE_WORDS: ReadonlyMap<string, ChartType> = new Map([
  ...CHART_TYPES.map(t => [t, t] as const),
  ...Object.entries(CHART_TYPE_ALIASES),
])
const PALETTE_SET: ReadonlySet<string> = new Set(PALETTE_NAMES)
const COLOR_SET: ReadonlySet<string> = new Set(COLOR_NAMES)

const toChartType = (word: string): ChartType | null => TYPE_WORDS.get(word.trim().toLowerCase()) ?? null

/** Control characters allowed nowhere in the source after CRLF is normalized: C0 except tab and line feed, DEL, C1. */
const CONTROL_ANYWHERE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/
/** Control characters refused in chart text: C0 except tab (a quoted cell can carry a line feed here). */
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000A-\u001F\u007F-\u009F]/
const HEADER_LINE = /^([A-Za-z][A-Za-z0-9_-]*)\s*:(.*)$/
const DATE_SHAPE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/
const MONTH_SHAPE = /^\d{4}-(?:0[1-9]|1[0-2])$/

function utf8Length(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}

function previewText(text: string): string {
  const chars = [...text]
  const shown = chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : text
  return JSON.stringify(shown)
}

function controlError(text: string, pattern: RegExp): ChartBlockError | null {
  const match = pattern.exec(text)
  if (!match) return null
  const code = match[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
  return { error: 'bad_header', detail: `The chart text contains a control character (U+${code}).` }
}

function checkText(value: string, what: string): ChartBlockError | null {
  if (CONTROL_IN_TEXT.test(value)) return { error: 'label_too_long', detail: `${what} contains a control character.` }
  if ([...value].length > CHART_MAX_LABEL_LENGTH) return { error: 'label_too_long', detail: `${what} is longer than ${CHART_MAX_LABEL_LENGTH} characters.` }
  return null
}

/** Split a comma-separated list on commas outside double quotes; the pieces keep their quotes. */
function splitOnCommas(raw: string): string[] | null {
  const parts: string[] = []
  let start = 0
  let quoted = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === '"') {
      if (quoted && raw[i + 1] === '"') { i++; continue }
      quoted = !quoted
    } else if (ch === ',' && !quoted) {
      parts.push(raw.slice(start, i))
      start = i + 1
    }
  }
  if (quoted) return null
  parts.push(raw.slice(start))
  return parts
}

/** One double-quoted item at the start of text, with doubled quotes unescaped; rest is what follows its closing quote. */
function readQuoted(text: string): { value: string; rest: string } | null {
  if (text[0] !== '"') return null
  let value = ''
  let i = 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"') {
      if (text[i + 1] === '"') { value += '"'; i += 2; continue }
      return { value, rest: text.slice(i + 1) }
    }
    value += ch
    i++
  }
  return null
}

const badColors = (): ChartBlockError => ({ error: 'bad_option', detail: 'Colors are written Series=name, like Web=teal.' })
const badLineList = (): ChartBlockError => ({ error: 'bad_option', detail: 'The line option lists series names separated by commas.' })

function parseColorsOption(raw: string): Map<string, ColorName> | ChartBlockError {
  const entries = new Map<string, ColorName>()
  const value = raw.trim()
  if (value === '') return entries
  const parts = splitOnCommas(value)
  if (!parts) return badColors()
  for (const rawPart of parts) {
    const part = rawPart.trim()
    if (part === '') return badColors()
    let series: string
    let colour: string
    if (part.startsWith('"')) {
      const quoted = readQuoted(part)
      if (!quoted) return badColors()
      const after = quoted.rest.trimStart()
      if (!after.startsWith('=')) return badColors()
      series = quoted.value
      colour = after.slice(1).trim()
    } else {
      const eq = part.indexOf('=')
      if (eq < 0) return badColors()
      series = part.slice(0, eq).trim()
      colour = part.slice(eq + 1).trim()
      if (series.includes('"')) return badColors()
    }
    if (series === '' || colour === '') return badColors()
    const name = colour.toLowerCase()
    if (COLOR_SET.has(name)) entries.set(series, name as ColorName)
  }
  return entries
}

function parseLineOption(raw: string): string[] | ChartBlockError {
  const value = raw.trim()
  if (value === '') return []
  const parts = splitOnCommas(value)
  if (!parts) return badLineList()
  const series: string[] = []
  for (const rawPart of parts) {
    const part = rawPart.trim()
    if (part === '') return badLineList()
    let name: string
    if (part.startsWith('"')) {
      const quoted = readQuoted(part)
      if (!quoted || quoted.rest.trim() !== '') return badLineList()
      name = quoted.value
    } else {
      if (part.includes('"')) return badLineList()
      name = part
    }
    if (name === '') return badLineList()
    series.push(name)
  }
  return series
}

function parseUnit(value: string): ChartUnit | ChartBlockError {
  if (value === '') return { error: 'bad_option', detail: 'The unit is empty; use a currency code, %, or a word.' }
  if (value === '%') return { kind: 'percent' }
  if (/^[A-Za-z]{3}$/.test(value) && currencyDigits(value.toUpperCase()) !== undefined) return { kind: 'currency', code: value.toUpperCase() }
  if (/^[\p{L}][\p{L}\p{N}_-]*$/u.test(value)) {
    const problem = checkText(value, 'The unit')
    return problem ?? { kind: 'word', word: value }
  }
  return { error: 'bad_option', detail: `The unit ${previewText(value)} isn't a currency code, %, or a word.` }
}

function parseBoolean(value: string, key: string): boolean | ChartBlockError {
  const lower = value.toLowerCase()
  if (lower === 'true') return true
  if (lower === 'false') return false
  return { error: 'bad_option', detail: `${key} must be true or false, not ${previewText(value)}.` }
}

const INVALID_NUMBER = Symbol('invalid number')
type ParsedNumber = number | null | typeof INVALID_NUMBER

const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9'
const isSeparator = (ch: string): boolean => ch === ',' || ch === ' ' || ch === '\u00A0' || ch === '\u2009' || ch === '\u202F'
const allDigits = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) if (!isDigit(text[i]!)) return false
  return text.length > 0
}

function isIntegerShape(text: string): boolean {
  if (text === '') return false
  if (allDigits(text)) return true
  let i = 0
  let digits = 0
  while (i < text.length && isDigit(text[i]!)) { digits++; i++ }
  if (digits < 1 || digits > 3) return false
  while (i < text.length) {
    if (!isSeparator(text[i]!)) return false
    for (let k = 1; k <= 3; k++) {
      const next = text[i + k]
      if (next === undefined || !isDigit(next)) return false
    }
    i += 4
  }
  return true
}

function isNumberShape(text: string): boolean {
  const dot = text.indexOf('.')
  if (dot < 0) return isIntegerShape(text)
  if (text.indexOf('.', dot + 1) >= 0) return false
  const fraction = text.slice(dot + 1)
  if (!allDigits(fraction)) return false
  const whole = text.slice(0, dot)
  return whole === '' ? true : isIntegerShape(whole)
}

const PREFIX_SYMBOL = /^[$€£¥]\s*/
const SUFFIX_SYMBOL = /[$€£¥]\s*$/
const TRAILING_PERCENT = /\s*%$/
const THOUSANDS_SEPARATORS = /[,\u00A0\u2009\u202F ]/g

function stripPrefixCurrency(text: string): string {
  const symbol = text.replace(PREFIX_SYMBOL, '')
  if (symbol !== text) return symbol
  if (text.length >= 3) {
    const code = text.slice(0, 3)
    if (/^[A-Za-z]{3}$/.test(code) && currencyDigits(code.toUpperCase()) !== undefined) {
      const next = text[3]
      if (next === undefined || isSeparator(next) || next === '\t' || next === '+' || next === '-' || next === '.' || next === '(' || /[$€£¥]/.test(next)) {
        return text.slice(3).trimStart()
      }
    }
  }
  return text
}

function stripSuffixCurrency(text: string): string {
  const symbol = text.replace(SUFFIX_SYMBOL, '').trimEnd()
  if (symbol !== text) return symbol
  if (text.length >= 3) {
    const code = text.slice(-3)
    if (/^[A-Za-z]{3}$/.test(code) && currencyDigits(code.toUpperCase()) !== undefined) {
      const before = text[text.length - 4]
      if (before === undefined || isSeparator(before) || before === '\t' || isDigit(before) || before === '.' || before === ')' || before === '%') {
        return text.slice(0, -3).trimEnd()
      }
    }
  }
  return text
}

function parseNumberCell(raw: string): ParsedNumber {
  let text = raw.trim()
  if (text === '') return null
  let parenthesized = false
  if (text.startsWith('(') && text.endsWith(')') && text.length >= 2) {
    parenthesized = true
    text = text.slice(1, -1).trim()
  }
  let signSeen = false
  let signNegative = false
  const takeSign = (): boolean => {
    const ch = text[0]
    if (ch !== '+' && ch !== '-') return true
    if (parenthesized || signSeen) return false
    signSeen = true
    if (ch === '-') signNegative = true
    text = text.slice(1).trimStart()
    return true
  }
  if (!takeSign()) return INVALID_NUMBER
  const beforePrefix = text
  text = stripPrefixCurrency(text)
  if (text !== beforePrefix && !takeSign()) return INVALID_NUMBER
  text = text.replace(TRAILING_PERCENT, '').trimEnd()
  text = stripSuffixCurrency(text)
  if (text === '' || !isNumberShape(text)) return INVALID_NUMBER
  const value = Number(text.replace(THOUSANDS_SEPARATORS, ''))
  if (!Number.isFinite(value)) return INVALID_NUMBER
  let signed = parenthesized || signNegative ? -value : value
  if (signed === 0) signed = 0
  return signed
}

function parseCsv(text: string): { records: string[][] } | { error: ChartBlockError } {
  const records: string[][] = []
  const length = text.length
  let i = 0
  while (i < length) {
    const newline = text.indexOf('\n', i)
    const lineEnd = newline < 0 ? length : newline
    if (text.slice(i, lineEnd).trim() === '') {
      i = newline < 0 ? length : newline + 1
      continue
    }
    const record: string[] = []
    for (;;) {
      let cell = ''
      while (i < length && (text[i] === ' ' || text[i] === '\t')) i++
      if (text[i] === '"') {
        i++
        let closed = false
        while (i < length) {
          const ch = text[i]!
          if (ch === '"') {
            if (text[i + 1] === '"') { cell += '"'; i += 2; continue }
            i++
            closed = true
            break
          }
          cell += ch
          i++
        }
        if (!closed) return { error: { error: 'bad_header', detail: 'The CSV has a quote that never closes.' } }
        while (i < length && (text[i] === ' ' || text[i] === '\t')) i++
        const next = text[i]
        if (next !== undefined && next !== ',' && next !== '\n') {
          return { error: { error: 'bad_header', detail: 'The CSV has a stray character after a closing quote.' } }
        }
      } else {
        while (i < length && text[i] !== ',' && text[i] !== '\n') {
          if (text[i] === '"') return { error: { error: 'bad_header', detail: 'The CSV has a quote inside an unquoted cell.' } }
          cell += text[i]!
          i++
        }
      }
      const control = controlError(cell, CONTROL_IN_TEXT)
      if (control) return { error: control }
      record.push(cell.trim())
      if (i < length && text[i] === ',') { i++; continue }
      if (i < length && text[i] === '\n') i++
      break
    }
    records.push(record)
  }
  return { records }
}

const notANumber = (rowNumber: number, column: string, cell: string): ChartBlockError => ({
  error: 'not_a_number',
  detail: `Row ${rowNumber} has a word where a number goes: ${previewText(cell)} in ${column}.`,
})

function xKindOf(rows: readonly ChartRow[]): ChartXKind {
  if (rows.every(row => DATE_SHAPE.test(row.x))) return 'date'
  if (rows.every(row => MONTH_SHAPE.test(row.x))) return 'month'
  return 'category'
}

function foldPieSlices(rows: ChartRow[]): ChartRow[] | ChartBlockError {
  if (rows.length <= CHART_MAX_PIE_SLICES) return rows
  const ranked = rows.map((row, index) => ({ index, value: row.values[0] ?? -Infinity }))
    .sort((a, b) => {
      if (a.value === b.value) return a.index - b.index
      return b.value > a.value ? 1 : -1
    })
  const keptIndexes = new Set(ranked.slice(0, CHART_MAX_PIE_SLICES - 1).map(entry => entry.index))
  const kept = rows.filter((_, index) => keptIndexes.has(index))
  const rest = rows.filter((_, index) => !keptIndexes.has(index))
  let total: number | null = null
  for (const row of rest) {
    const value = row.values[0]
    if (value !== null && value !== undefined) total = (total ?? 0) + value
  }
  if (total !== null && !Number.isFinite(total)) {
    return { error: 'not_a_number', detail: 'The Other slice adds up to a number too large to draw.' }
  }
  const existing = kept.findIndex(row => row.x === CHART_PIE_OTHER_LABEL)
  if (existing >= 0) {
    const current = kept[existing]!.values[0]
    const sum = total === null ? current ?? null : (current ?? 0) + total
    if (sum !== null && !Number.isFinite(sum)) {
      return { error: 'not_a_number', detail: 'The Other slice adds up to a number too large to draw.' }
    }
    kept[existing] = { x: CHART_PIE_OTHER_LABEL, values: [sum] }
  } else {
    kept.push({ x: CHART_PIE_OTHER_LABEL, values: [total] })
  }
  return kept
}

export function readChartBlock(source: string, fenceWord?: string): ChartBlock | ChartBlockError {
  if (source.length > CHART_BLOCK_MAX_BYTES || utf8Length(source) > CHART_BLOCK_MAX_BYTES) {
    return { error: 'too_large', detail: 'The chart block is larger than 64 KiB.' }
  }
  const text = source.replace(/\r\n/g, '\n')
  const control = controlError(text, CONTROL_ANYWHERE)
  if (control) return control
  if (text.trim() === '') return { error: 'empty', detail: 'The chart block is empty.' }

  const fenceType = fenceWord === undefined ? null : toChartType(fenceWord)
  let explicitType: ChartType | null = null
  let title: string | undefined
  let subtitle: string | undefined
  let unit: ChartUnit | undefined
  let sourceLine: string | undefined
  const flags = { stacked: false, horizontal: false }
  let palette: PaletteName = 'brand'
  let colorsMap = new Map<string, ColorName>()
  let lineNames: string[] = []

  let i = 0
  let csvStart = text.length
  while (i < text.length) {
    const newline = text.indexOf('\n', i)
    const end = newline < 0 ? text.length : newline
    const line = text.slice(i, end)
    const trimmed = line.trim()
    if (trimmed === '') {
      i = end + 1
      continue
    }
    const match = HEADER_LINE.exec(trimmed)
    if (!match) {
      csvStart = i
      break
    }
    i = end + 1
    const key = match[1]!.toLowerCase()
    const value = match[2]!.trim()
    switch (key) {
      case 'type': {
        if (value !== '') {
          const type = toChartType(value)
          if (!type) return { error: 'unknown_type', detail: `Unknown chart type ${previewText(value)}. Use line, area, bar, pie or funnel.` }
          explicitType = type
        }
        break
      }
      case 'title':
      case 'subtitle':
      case 'source': {
        const what = key === 'title' ? 'The title' : key === 'subtitle' ? 'The subtitle' : 'The source'
        if (value === '') {
          if (key === 'title') title = undefined
          else if (key === 'subtitle') subtitle = undefined
          else sourceLine = undefined
          break
        }
        const problem = checkText(value, what)
        if (problem) return problem
        if (key === 'title') title = value
        else if (key === 'subtitle') subtitle = value
        else sourceLine = value
        break
      }
      case 'unit': {
        const parsed = parseUnit(value)
        if ('error' in parsed) return parsed
        unit = parsed
        break
      }
      case 'stacked':
      case 'horizontal': {
        const parsed = parseBoolean(value, key)
        if (typeof parsed !== 'boolean') return parsed
        flags[key] = parsed
        break
      }
      case 'palette': {
        const name = value.toLowerCase()
        palette = PALETTE_SET.has(name) ? (name as PaletteName) : 'brand'
        break
      }
      case 'colors': {
        const parsed = parseColorsOption(value)
        if (parsed instanceof Map) colorsMap = parsed
        else return parsed
        break
      }
      case 'line': {
        const parsed = parseLineOption(value)
        if (Array.isArray(parsed)) lineNames = parsed
        else return parsed
        break
      }
      default:
        break
    }
  }

  const type = explicitType ?? fenceType
  if (!type) return { error: 'unknown_type', detail: 'No chart type is set. Use line, area, bar, pie or funnel.' }
  if (flags.stacked && type !== 'bar') return { error: 'bad_option', detail: 'stacked only works with a bar chart.' }
  if (flags.horizontal && type !== 'bar') return { error: 'bad_option', detail: 'horizontal only works with a bar chart.' }
  if (lineNames.length > 0 && type !== 'bar') return { error: 'bad_option', detail: 'line only works with a bar chart.' }

  const parsedCsv = parseCsv(text.slice(csvStart))
  if ('error' in parsedCsv) return parsedCsv.error
  const records = parsedCsv.records
  if (records.length < 2) return { error: 'no_rows', detail: 'The chart has no data rows.' }

  const header = records[0]!
  const data = records.slice(1)
  const rows: ChartRow[] = []
  let columns: string[]
  const labelHeaderProblem = checkText(header[0]!, 'The label column name')
  if (labelHeaderProblem) return labelHeaderProblem

  if (type === 'pie' || type === 'funnel') {
    if (header.length !== 2) return { error: 'bad_header', detail: `${type === 'pie' ? 'A pie chart' : 'A funnel chart'} needs exactly two columns: label,value.` }
    const column = header[1]!
    if (column === '') return { error: 'bad_header', detail: 'Every series column needs a name.' }
    const nameProblem = checkText(column, `The series name ${previewText(column)}`)
    if (nameProblem) return nameProblem
    columns = [column]
    if (data.length > CHART_MAX_ROWS) return { error: 'too_many_rows', detail: `The chart has more than ${CHART_MAX_ROWS} rows.` }
    for (let r = 0; r < data.length; r++) {
      const cells = data[r]!
      const rowNumber = r + 1
      if (cells.length !== 2) return { error: 'bad_header', detail: `Row ${rowNumber} has ${cells.length} cells; the header has 2.` }
      const x = cells[0]!
      const labelProblem = checkText(x, `Row ${rowNumber}'s label`)
      if (labelProblem) return labelProblem
      const value = parseNumberCell(cells[1]!)
      if (value === INVALID_NUMBER) return notANumber(rowNumber, column, cells[1]!)
      rows.push({ x, values: [value] })
    }
  } else {
    if (header.length < 2) return { error: 'bad_header', detail: 'The header row needs a label column and at least one series.' }
    if (header.length - 1 > CHART_MAX_SERIES) return { error: 'too_many_series', detail: `The chart has more than ${CHART_MAX_SERIES} series.` }
    columns = header.slice(1)
    const seenColumns = new Set<string>()
    for (const column of columns) {
      if (column === '') return { error: 'bad_header', detail: 'Every series column needs a name.' }
      const nameProblem = checkText(column, `The series name ${previewText(column)}`)
      if (nameProblem) return nameProblem
      if (seenColumns.has(column)) return { error: 'bad_header', detail: `The series name ${previewText(column)} appears twice.` }
      seenColumns.add(column)
    }
    if (data.length > CHART_MAX_ROWS) return { error: 'too_many_rows', detail: `The chart has more than ${CHART_MAX_ROWS} rows.` }
    for (let r = 0; r < data.length; r++) {
      const cells = data[r]!
      const rowNumber = r + 1
      if (cells.length !== header.length) return { error: 'bad_header', detail: `Row ${rowNumber} has ${cells.length} cells; the header has ${header.length}.` }
      const x = cells[0]!
      const labelProblem = checkText(x, `Row ${rowNumber}'s label`)
      if (labelProblem) return labelProblem
      const values: (number | null)[] = []
      for (let c = 0; c < columns.length; c++) {
        const cell = cells[c + 1]!
        const value = parseNumberCell(cell)
        if (value === INVALID_NUMBER) return notANumber(rowNumber, columns[c]!, cell)
        values.push(value)
      }
      rows.push({ x, values })
    }
  }

  const columnSet = new Set(columns)
  const lineSeries: string[] = []
  const seenLine = new Set<string>()
  for (const name of lineNames) {
    if (!columnSet.has(name)) return { error: 'bad_option', detail: `The line series ${previewText(name)} isn't a column.` }
    if (!seenLine.has(name)) { seenLine.add(name); lineSeries.push(name) }
  }

  const colors: Record<string, ColorName> = Object.fromEntries([...colorsMap].filter(([series]) => columnSet.has(series)))
  let finalRows = rows
  if (type === 'pie') {
    const folded = foldPieSlices(rows)
    if ('error' in folded) return folded
    finalRows = folded
  }

  const block: ChartBlock = {
    type,
    ...(title !== undefined ? { title } : {}),
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(unit !== undefined ? { unit } : {}),
    ...(sourceLine !== undefined ? { source: sourceLine } : {}),
    stacked: flags.stacked,
    horizontal: flags.horizontal,
    palette,
    colors,
    lineSeries,
    xKind: xKindOf(finalRows),
    columns,
    rows: finalRows,
  }
  return block
}

function formatNumber(value: number): string {
  if (value === 0) return '0'
  const text = String(value)
  if (!/[eE]/.test(text)) return text
  const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(text)
  if (!match) return text
  const sign = match[1]!
  const whole = match[2]!
  const fraction = match[3] ?? ''
  const exponent = Number(match[4]!)
  const digits = whole + fraction
  const point = whole.length + exponent
  let expanded: string
  if (point <= 0) expanded = `0.${'0'.repeat(-point)}${digits}`
  else if (point >= digits.length) expanded = `${digits}${'0'.repeat(point - digits.length)}`
  else expanded = `${digits.slice(0, point)}.${digits.slice(point)}`
  return sign + expanded
}

function csvCell(text: string): string {
  return /[",\n\r]/.test(text) || text.trim() !== text ? `"${text.replaceAll('"', '""')}"` : text
}

function listToken(text: string): string {
  return /[,"=]/.test(text) || text !== text.trim() ? `"${text.replaceAll('"', '""')}"` : text
}

export function writeChartBlock(block: ChartBlock): string {
  const lines: string[] = [`type: ${block.type}`]
  if (block.title !== undefined && block.title !== '') lines.push(`title: ${block.title}`)
  if (block.subtitle !== undefined && block.subtitle !== '') lines.push(`subtitle: ${block.subtitle}`)
  if (block.unit !== undefined) {
    if (block.unit.kind === 'currency') lines.push(`unit: ${block.unit.code}`)
    else if (block.unit.kind === 'percent') lines.push('unit: %')
    else lines.push(`unit: ${block.unit.word}`)
  }
  if (block.source !== undefined && block.source !== '') lines.push(`source: ${block.source}`)
  if (block.stacked) lines.push('stacked: true')
  if (block.horizontal) lines.push('horizontal: true')
  if (block.palette !== 'brand') lines.push(`palette: ${block.palette}`)
  const colorEntries = Object.entries(block.colors)
  if (colorEntries.length > 0) lines.push(`colors: ${colorEntries.map(([series, colour]) => `${listToken(series)}=${colour}`).join(', ')}`)
  if (block.lineSeries.length > 0) lines.push(`line: ${block.lineSeries.map(listToken).join(', ')}`)
  lines.push(['label', ...block.columns].map(csvCell).join(','))
  for (const row of block.rows) {
    const cells = [csvCell(row.x), ...row.values.map(value => (value === null ? '' : formatNumber(value)))]
    lines.push(cells.join(','))
  }
  return `${lines.join('\n')}\n`
}
