// The chart block reader: one pure function that reads a chart fence's text into a typed chart or a typed error.
// The block is untrusted text the model wrote into an answer: no HTML, no Markdown, no network, hard limits checked
// before the heavy work, and every accepted value is plain text the chart components can draw without another check.
// `writeChartBlock` writes a block back out (Copy uses it) and `readChartBlock` reads that text as the same block.
//
// Every scan here is linear in the source: a block is read on the page's main thread, so one regex that backtracks on
// a crafted 64 KiB cell would freeze the chat. Regexes are anchored with bounded work per position, or not used.
import { currencyDigits } from './currency-digits.ts'
import { CHART_MAX_TEXT_LENGTH, CHART_TYPE_ALIASES, CHART_TYPES, type ChartType } from './chart-fence.ts'

export { CHART_MAX_TEXT_LENGTH, CHART_TYPE_ALIASES, CHART_TYPES, type ChartType } from './chart-fence.ts'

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
/** Labels: x values, column names and a unit word. */
export const CHART_MAX_LABEL_LENGTH = 80
export const CHART_MAX_PIE_SLICES = 8
/** The most stages a funnel card draws; past it the card asks for fewer stages in a plain sentence. */
export const CHART_MAX_FUNNEL_STAGES = 8
export const CHART_PIE_OTHER_LABEL = 'Other'

export type ChartUnit =
  | { kind: 'currency'; code: string }
  | { kind: 'percent' }
  | { kind: 'word'; word: string }

/** `date` x values are real `YYYY-MM-DD` calendar days and `month` ones `YYYY-MM`, years 1000 to 9999. */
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
  /**
   * A named colour per series that has one. A null-prototype object, so a series named `constructor` or `toString`
   * looks up `undefined` here rather than an `Object.prototype` function.
   */
  colors: Partial<Record<string, ColorName>>
  /** Bar charts only: series drawn as a line over the bars. Never every series, never with `horizontal`. */
  lineSeries: string[]
  xKind: ChartXKind
  /** The first column's name (the Table view's first header). */
  xColumn: string
  /** The series' names, in column order. Pie and funnel have exactly one. */
  columns: string[]
  rows: ChartRow[]
}

export const CHART_BLOCK_ERROR_CODES = [
  'empty', 'too_large', 'unknown_type', 'bad_option', 'bad_text', 'label_too_long', 'bad_csv', 'bad_header',
  'no_rows', 'too_many_rows', 'too_many_series', 'not_a_number', 'bad_value',
] as const
export type ChartBlockErrorCode = (typeof CHART_BLOCK_ERROR_CODES)[number]

/** `detail` is one plain sentence a person can act on; the chart card shows it under "Couldn't draw this chart". */
export type ChartBlockError = { error: ChartBlockErrorCode; detail: string }

const TYPE_WORDS: ReadonlyMap<string, ChartType> = new Map([
  ...CHART_TYPES.map(t => [t, t] as const),
  ...Object.entries(CHART_TYPE_ALIASES),
])
const PALETTE_SET: ReadonlySet<string> = new Set(PALETTE_NAMES)
const COLOR_SET: ReadonlySet<string> = new Set(COLOR_NAMES)
const TYPE_HINT = 'Use line, area, bar, pie or funnel.'

const toChartType = (word: string): ChartType | null => TYPE_WORDS.get(word.trim().toLowerCase()) ?? null
const fail = (error: ChartBlockErrorCode, detail: string): ChartBlockError => ({ error, detail })

/**
 * The first character refused anywhere in the source once line endings are normalized, or -1: C0 except tab and line
 * feed, DEL, C1, and the Unicode line and paragraph separators, so every label is one line of plain text.
 */
function controlIndex(text: string): number {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) return i
  }
  return -1
}
const HEADER_KEY = /^[A-Za-z][A-Za-z0-9_-]*$/
const UNIT_WORD = /^\p{L}[\p{L}\p{N}_-]*$/u
const ISO_CODE = /^[A-Za-z]{3}$/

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

/** A value as it appears in a detail: quoted, and cut to 40 characters so one huge cell can't flood the card. */
function quote(text: string): string {
  const chars = [...text.slice(0, 200)]
  return JSON.stringify(chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : text)
}

const charCount = (text: string): number => {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0xdc00 || code > 0xdfff || i === 0 || (text.charCodeAt(i - 1) & 0xfc00) !== 0xd800) count++
  }
  return count
}

function tooLong(value: string, what: string, max: number): ChartBlockError | null {
  return charCount(value) > max ? fail('label_too_long', `${what} is longer than ${max} characters; shorten it.`) : null
}

const isKnownCurrency = (code: string): boolean => ISO_CODE.test(code) && currencyDigits(code.toUpperCase()) !== undefined

/** Split a comma-separated option on commas outside double quotes; null when a quote never closes. */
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
  let value = ''
  for (let i = 1; i < text.length; i++) {
    if (text[i] !== '"') { value += text[i]; continue }
    if (text[i + 1] !== '"') return { value, rest: text.slice(i + 1) }
    value += '"'
    i++
  }
  return null
}

/** A series name in an option list: bare, or double-quoted when it holds a comma, quote or equals sign. */
function listName(part: string): { name: string; rest: string } | null {
  if (part.startsWith('"')) {
    const quoted = readQuoted(part)
    return quoted && quoted.value !== '' ? { name: quoted.value, rest: quoted.rest.trim() } : null
  }
  return part === '' || part.includes('"') ? null : { name: part, rest: '' }
}

const COLORS_HINT = 'Write colors as Series=colour pairs, like colors: Web=teal, App=coral.'
const LINE_HINT = 'Write line as series names separated by commas, like line: 7-day average.'

function parseColorsOption(raw: string): Map<string, ColorName> | ChartBlockError {
  const entries = new Map<string, ColorName>()
  if (raw === '') return entries
  const parts = splitOnCommas(raw)
  if (!parts) return fail('bad_option', COLORS_HINT)
  for (const rawPart of parts) {
    const part = rawPart.trim()
    let series: string
    let colour: string
    if (part.startsWith('"')) {
      const item = listName(part)
      if (!item || !item.rest.startsWith('=')) return fail('bad_option', COLORS_HINT)
      series = item.name
      colour = item.rest.slice(1).trim()
    } else {
      const eq = part.indexOf('=')
      const item = eq < 0 ? null : listName(part.slice(0, eq).trim())
      if (!item) return fail('bad_option', COLORS_HINT)
      series = item.name
      colour = part.slice(eq + 1).trim()
    }
    if (colour === '') return fail('bad_option', COLORS_HINT)
    // An unknown colour word falls back to the palette's slot: never an error, never carried into the block.
    const name = colour.toLowerCase()
    if (COLOR_SET.has(name)) entries.set(series, name as ColorName)
  }
  return entries
}

function parseLineOption(raw: string): string[] | ChartBlockError {
  if (raw === '') return []
  const parts = splitOnCommas(raw)
  if (!parts) return fail('bad_option', LINE_HINT)
  const names: string[] = []
  for (const part of parts) {
    const item = listName(part.trim())
    if (!item || item.rest !== '') return fail('bad_option', LINE_HINT)
    names.push(item.name)
  }
  return names
}

function parseUnit(value: string): ChartUnit | ChartBlockError {
  if (value === '%') return { kind: 'percent' }
  if (isKnownCurrency(value)) return { kind: 'currency', code: value.toUpperCase() }
  if (UNIT_WORD.test(value)) return tooLong(value, 'The unit', CHART_MAX_LABEL_LENGTH) ?? { kind: 'word', word: value }
  return fail('bad_option', `The unit ${quote(value)} isn't a currency code (like USD), % or one word (like orders).`)
}

function parseBoolean(value: string, key: string): boolean | ChartBlockError {
  const lower = value.toLowerCase()
  if (lower === 'true') return true
  if (lower === 'false') return false
  return fail('bad_option', `The ${key} option must be true or false, not ${quote(value)}.`)
}

// Forgiving numbers. A cell may carry one currency marker ($ € £ ¥ or an ISO code, before or after) or a trailing %,
// a leading + or -, or parentheses for a negative; `,`, space, no-break and thin spaces group thousands, one kind per
// number, in groups of exactly three. A comma is never a decimal point: `1,500` is 1500 (the spec's grouping), and
// `1,5` or `1.234,56` are refused with a hint to write `1.5`, never silently read as 15 or 1.234. No exponents, no
// Infinity or NaN, nothing that overflows to Infinity.
type NumberCell = number | null | 'not_a_number' | 'decimal_comma'

const CURRENCY_SYMBOLS = '$€£¥'
const GROUP_SEPARATORS = ',\u0020\u00A0\u2009\u202F'
const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= '0' && ch <= '9'
const isLetter = (ch: string | undefined): boolean => ch !== undefined && /^[A-Za-z]$/.test(ch)
const allDigits = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) if (!isDigit(text[i])) return false
  return text.length > 0
}

/** The digits of a whole part, with its thousands separators checked and dropped; null when it isn't one. */
function wholeDigits(text: string): string | null {
  if (allDigits(text)) return text
  let lead = 0
  while (isDigit(text[lead])) lead++
  const separator = text[lead]!
  if (lead < 1 || lead > 3 || !GROUP_SEPARATORS.includes(separator)) return null
  let digits = text.slice(0, lead)
  for (let i = lead; i < text.length; i += 4) {
    const group = text.slice(i + 1, i + 4)
    if (text[i] !== separator || group.length !== 3 || !allDigits(group)) return null
    digits += group
  }
  return digits
}

function plainNumber(text: string): string | null {
  const dot = text.indexOf('.')
  if (dot < 0) return wholeDigits(text)
  const fraction = text.slice(dot + 1)
  if (!allDigits(fraction)) return null
  const whole = dot === 0 ? '0' : wholeDigits(text.slice(0, dot))
  return whole === null ? null : `${whole}.${fraction}`
}

function parseNumberCell(raw: string): NumberCell {
  let text = raw.trim()
  if (text === '') return null
  let negative = false
  let signAllowed = true
  const takeSign = () => {
    if (!signAllowed || (text[0] !== '+' && text[0] !== '-')) return
    negative = text[0] === '-'
    signAllowed = false
    text = text.slice(1).trimStart()
  }
  if (text.length >= 2 && text.startsWith('(') && text.endsWith(')')) {
    negative = true
    signAllowed = false
    text = text.slice(1, -1).trim()
  }
  takeSign()
  let marked = false
  if (CURRENCY_SYMBOLS.includes(text[0] ?? '')) {
    text = text.slice(1).trimStart()
    marked = true
  } else if (isKnownCurrency(text.slice(0, 3)) && !isLetter(text[3])) {
    text = text.slice(3).trimStart()
    marked = true
  }
  if (marked) takeSign()
  if (!marked && text.endsWith('%')) {
    text = text.slice(0, -1).trimEnd()
    marked = true
  }
  if (!marked && CURRENCY_SYMBOLS.includes(text.at(-1) ?? '')) {
    text = text.slice(0, -1).trimEnd()
  } else if (!marked && text.length > 3 && isKnownCurrency(text.slice(-3)) && !isLetter(text.at(-4))) {
    text = text.slice(0, -3).trimEnd()
  }
  const plain = plainNumber(text)
  if (plain === null) return /,\d{1,2}$/.test(text) ? 'decimal_comma' : 'not_a_number'
  const value = Number(plain)
  if (!Number.isFinite(value)) return 'not_a_number'
  return negative && value !== 0 ? -value : value
}

const DATE_SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/
const MONTH_SHAPE = /^(\d{4})-(\d{2})$/

/** A real calendar day: 2026-02-30 and 2025-02-29 are not. Years below 1000 stay categories (Date.UTC reads 0099 as 1999). */
function isCalendarDate(text: string): boolean {
  const match = DATE_SHAPE.exec(text)
  if (!match) return false
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (year < 1000 || month < 1 || month > 12 || day < 1) return false
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!
  return day <= days
}

function isCalendarMonth(text: string): boolean {
  const match = MONTH_SHAPE.exec(text)
  return match !== null && Number(match[1]) >= 1000 && Number(match[2]) >= 1 && Number(match[2]) <= 12
}

function xKindOf(rows: readonly ChartRow[]): ChartXKind {
  if (rows.every(row => isCalendarDate(row.x))) return 'date'
  if (rows.every(row => isCalendarMonth(row.x))) return 'month'
  return 'category'
}

/** Where a CSV record sits, for a detail: the header row, or data row N (1-based, blank lines not counted). */
const rowName = (record: number): string => (record === 0 ? 'The header row' : `Row ${record}`)

/** One cell: its trimmed text, and the text between its commas exactly as written (null for a quoted cell). */
type CsvCell = { text: string; raw: string | null }

/**
 * RFC 4180 records, cells trimmed, blank lines skipped. A quoted cell may hold commas and doubled quotes but not a line
 * break: chart text is one line per label.
 */
function parseCsv(text: string): CsvCell[][] | ChartBlockError {
  const records: CsvCell[][] = []
  let i = 0
  while (i < text.length) {
    const newline = text.indexOf('\n', i)
    const lineEnd = newline < 0 ? text.length : newline
    if (text.slice(i, lineEnd).trim() === '') {
      i = lineEnd + 1
      continue
    }
    const where = rowName(records.length)
    const record: CsvCell[] = []
    for (;;) {
      let cell = ''
      let raw: string | null = null
      const fieldStart = i
      while (text[i] === ' ' || text[i] === '\t') i++
      if (text[i] === '"') {
        const close = closingQuote(text, i + 1)
        if (close === 'line_break') return fail('bad_text', `${where} has a line break inside a quoted cell; keep each label on one line.`)
        if (close === 'open') return fail('bad_csv', `${where} has a quote that never closes.`)
        cell = text.slice(i + 1, close).replaceAll('""', '"')
        i = close + 1
        while (text[i] === ' ' || text[i] === '\t') i++
        if (i < text.length && text[i] !== ',' && text[i] !== '\n') {
          return fail('bad_csv', `${where} has text after a closing quote in cell ${record.length + 1}; put the whole cell inside the quotes.`)
        }
      } else {
        const start = i
        while (i < text.length && text[i] !== ',' && text[i] !== '\n') {
          if (text[i] === '"') return fail('bad_csv', `${where} has a quote inside cell ${record.length + 1}; wrap the whole cell in quotes and double the inner quote.`)
          i++
        }
        cell = text.slice(start, i)
        raw = text.slice(fieldStart, i)
      }
      record.push({ text: cell.trim(), raw })
      if (text[i] === ',') { i++; continue }
      i++
      break
    }
    records.push(record)
  }
  return records
}

/** The index of the quote that closes a quoted cell opened before `from`, or why there is none. */
function closingQuote(text: string, from: number): number | 'open' | 'line_break' {
  let lineBreak = false
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\n') lineBreak = true
    if (text[i] !== '"') continue
    if (text[i + 1] !== '"') return lineBreak ? 'line_break' : i
    i++
  }
  return 'open'
}

const isNumberText = (text: string): boolean => typeof parseNumberCell(text) === 'number'

/** Digits with no word among them, bar a thousand or million suffix: "1,2", "~300", "1.2k". */
const FIGURE = /^[^\p{L}]*\d[^\p{L}]*(?:[kmb][^\p{L}]*)?$/iu
const YEAR = /^(?:19|20)\d\d$/
const ENDS_IN_MONTH = /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?(?: \d{1,2}(?:st|nd|rd|th)?)?$/

/**
 * A row with more cells than the header, read as a label whose commas weren't quoted: the label and then one number per
 * series. A figure among the label's pieces may be the cell of a column the header doesn't name, so the only one kept is
 * a spaced year that completes a date. Null when the row can't be read this way or could be read a second way, so a value
 * is never guessed.
 */
function joinLabel(cells: readonly CsvCell[], width: number): string[] | null {
  const split = cells.length - width + 1
  const values = cells.slice(split).map(cell => cell.text)
  if (!values.every(isNumberText)) return null
  const pieces: string[] = []
  let lastIsYear = false
  for (const { text, raw } of cells.slice(0, split)) {
    if (raw === null || text === '') return null
    lastIsYear = isNumberText(text) || FIGURE.test(text)
    if (lastIsYear && !(YEAR.test(text) && /^[ \t]/.test(raw) && ENDS_IN_MONTH.test(pieces.join(',').trimEnd()))) return null
    pieces.push(raw)
  }
  // A year can also be the first value, with a thousands comma splitting a later one.
  if (lastIsYear) {
    for (let at = split; at < cells.length - 1; at++) {
      const left = cells[at]!.raw
      const right = cells[at + 1]!.raw
      if (left !== null && right !== null && isNumberText(`${left},${right}`)) return null
    }
  }
  return [pieces.join(',').trim(), ...values]
}

function foldPieSlices(rows: ChartRow[]): ChartRow[] | ChartBlockError {
  if (rows.length <= CHART_MAX_PIE_SLICES) return rows
  // The 7 largest named slices stay, ties in their written order; a gap ranks below every number. A slice the block
  // already calls Other joins the folded one rather than taking a named slice's place.
  const ranked = [...rows.entries()]
    .filter(([, row]) => row.x !== CHART_PIE_OTHER_LABEL)
    .map(([index, row]) => ({ index, value: row.values[0] ?? -Infinity }))
    .sort((a, b) => (a.value === b.value ? a.index - b.index : b.value - a.value))
  const kept = new Set(ranked.slice(0, CHART_MAX_PIE_SLICES - 1).map(entry => entry.index))
  const folded: (number | null)[] = []
  const slices: ChartRow[] = []
  for (const [index, row] of rows.entries()) {
    const value = row.values[0] ?? null
    if (kept.has(index)) slices.push(row)
    else folded.push(value)
  }
  // A blank among the folded slices leaves Other blank: a sum of the rest would read as all of them.
  const other = folded.includes(null) ? null : folded.reduce<number>((sum, value) => sum + value!, 0)
  if (other !== null && !Number.isFinite(other)) return fail('bad_value', 'The Other slice adds up to a number too large to draw.')
  slices.push({ x: CHART_PIE_OTHER_LABEL, values: [other] })
  return slices
}

export function readChartBlock(source: string, fenceWord?: string): ChartBlock | ChartBlockError {
  if (source.length > CHART_BLOCK_MAX_BYTES || utf8Length(source) > CHART_BLOCK_MAX_BYTES) {
    return fail('too_large', 'The chart block is larger than 64 KiB; chart fewer rows or split it into two charts.')
  }
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const control = controlIndex(text)
  if (control >= 0) {
    const line = text.slice(0, control).split('\n').length
    const code = text.charCodeAt(control).toString(16).toUpperCase().padStart(4, '0')
    return fail('bad_text', `Line ${line} has a control character (U+${code}); remove it.`)
  }
  if (text.trim() === '') return fail('empty', 'The chart block is empty.')

  let explicitType: ChartType | null = null
  const texts: { title?: string; subtitle?: string; source?: string } = {}
  let unit: ChartUnit | undefined
  const flags = { stacked: false, horizontal: false }
  let palette: PaletteName = 'brand'
  let colorsMap = new Map<string, ColorName>()
  let lineNames: string[] = []

  // Header lines run until the first line that isn't `key: value`; that line is the CSV header row.
  let i = 0
  while (i < text.length) {
    const newline = text.indexOf('\n', i)
    const end = newline < 0 ? text.length : newline
    const line = text.slice(i, end).trim()
    const colon = line.indexOf(':')
    const key = colon < 0 ? '' : line.slice(0, colon).trimEnd()
    if (line !== '' && !HEADER_KEY.test(key)) break
    i = end + 1
    if (line === '') continue
    const value = line.slice(colon + 1).trim()
    const name = key.toLowerCase()
    switch (name) {
      case 'type': {
        if (value === '') break
        explicitType = toChartType(value)
        if (!explicitType) return fail('unknown_type', `${quote(value)} isn't a chart type. ${TYPE_HINT}`)
        break
      }
      case 'title':
      case 'subtitle':
      case 'source': {
        const problem = tooLong(value, `The ${name}`, CHART_MAX_TEXT_LENGTH)
        if (problem) return problem
        if (value === '') delete texts[name]
        else texts[name] = value
        break
      }
      case 'unit': {
        if (value === '') { unit = undefined; break }
        const parsed = parseUnit(value)
        if ('error' in parsed) return parsed
        unit = parsed
        break
      }
      case 'stacked':
      case 'horizontal': {
        const parsed = parseBoolean(value, name)
        if (typeof parsed !== 'boolean') return parsed
        flags[name] = parsed
        break
      }
      case 'palette': {
        const lower = value.toLowerCase()
        palette = PALETTE_SET.has(lower) ? (lower as PaletteName) : 'brand'
        break
      }
      case 'colors': {
        const parsed = parseColorsOption(value)
        if (!(parsed instanceof Map)) return parsed
        colorsMap = parsed
        break
      }
      case 'line': {
        const parsed = parseLineOption(value)
        if (!Array.isArray(parsed)) return parsed
        lineNames = parsed
        break
      }
      default:
        break
    }
  }

  const type = explicitType ?? (fenceWord === undefined ? null : toChartType(fenceWord))
  if (!type) return fail('unknown_type', `The block has no chart type; add a type line. ${TYPE_HINT}`)
  for (const [option, set] of [['stacked', flags.stacked], ['horizontal', flags.horizontal], ['line', lineNames.length > 0]] as const) {
    if (set && type !== 'bar') return fail('bad_option', `The ${option} option only works with a bar chart, and this is a ${type} chart.`)
  }
  if (flags.horizontal && lineNames.length > 0) return fail('bad_option', 'A line series can\'t go over horizontal bars; drop horizontal or line.')

  const records = parseCsv(text.slice(i))
  if (!Array.isArray(records)) return records
  if (records.length === 0) return fail('no_rows', 'The chart has no header row or data rows.')
  if (records.length === 1) return fail('no_rows', 'The chart has a header row but no data rows.')

  const header = records[0]!.map(cell => cell.text)
  const data = records.slice(1)
  const twoColumn = type === 'pie' || type === 'funnel'
  if (twoColumn && header.length !== 2) return fail('bad_header', `A ${type} chart needs exactly two columns, label and value; the header row has ${header.length}.`)
  if (header.length < 2) return fail('bad_header', 'The header row needs a label column and at least one series column.')
  if (header.length - 1 > CHART_MAX_SERIES) return fail('too_many_series', `The chart has ${header.length - 1} series; the most is ${CHART_MAX_SERIES}, so split it into two charts.`)
  const xColumn = header[0]!
  const columns = header.slice(1)
  const xProblem = tooLong(xColumn, 'The first column\'s name', CHART_MAX_LABEL_LENGTH)
  if (xProblem) return xProblem
  const seen = new Set<string>()
  for (const [index, column] of columns.entries()) {
    if (column === '') return fail('bad_header', `Column ${index + 2} in the header row has no name.`)
    const problem = tooLong(column, `The column name ${quote(column)}`, CHART_MAX_LABEL_LENGTH)
    if (problem) return problem
    if (seen.has(column)) return fail('bad_header', `The header row names ${quote(column)} twice; each series needs its own name.`)
    seen.add(column)
  }
  if (data.length > CHART_MAX_ROWS) return fail('too_many_rows', `The chart has ${data.length} rows; the most is ${CHART_MAX_ROWS}.`)

  const rows: ChartRow[] = []
  // A pie's slices and a funnel's stages are each keyed by their label (colour, legend toggle, tooltip), so two rows with
  // one label would draw as one thing twice.
  const labelRows = new Map<string, number>()
  for (const [r, record] of data.entries()) {
    const where = `Row ${r + 1}`
    const cells = record.length > header.length ? joinLabel(record, header.length) : record.map(cell => cell.text)
    if (cells?.length !== header.length) return fail('bad_csv', `${where} has ${record.length} cells but the header row has ${header.length}.`)
    const x = cells[0]!
    const xLong = tooLong(x, `${where}'s label`, CHART_MAX_LABEL_LENGTH)
    if (xLong) return xLong
    if (twoColumn) {
      const first = labelRows.get(x)
      if (first !== undefined) return fail('bad_csv', `Rows ${first} and ${r + 1} are both labeled ${quote(x)}; give each ${type === 'pie' ? 'slice' : 'stage'} its own label.`)
      labelRows.set(x, r + 1)
    }
    const values: (number | null)[] = []
    for (const [c, column] of columns.entries()) {
      const cell = cells[c + 1]!
      const value = parseNumberCell(cell)
      if (value === 'decimal_comma') return fail('not_a_number', `${where}, ${column}: ${quote(cell)} uses a comma for decimals; write it with a dot, like 1.5.`)
      if (value === 'not_a_number') return fail('not_a_number', `${where}, ${column}: ${quote(cell)} isn't a number.`)
      if (twoColumn && value !== null && value < 0) return fail('bad_value', `${where}, ${column}: a ${type} chart can't show a negative value (${quote(cell)}).`)
      values.push(value)
    }
    rows.push({ x, values })
  }

  const lineSeries = [...new Set(lineNames)]
  for (const name of lineSeries) {
    if (!seen.has(name)) return fail('bad_option', `The line option names ${quote(name)}, which isn't a column.`)
  }
  if (lineSeries.length > 0 && lineSeries.length === columns.length) {
    return fail('bad_option', 'The line option names every series; leave at least one series as bars.')
  }
  const colors: Partial<Record<string, ColorName>> = Object.create(null) as Partial<Record<string, ColorName>>
  for (const [series, colour] of colorsMap) if (seen.has(series)) colors[series] = colour

  let finalRows = rows
  if (type === 'pie') {
    const folded = foldPieSlices(rows)
    if (!Array.isArray(folded)) return folded
    finalRows = folded
  }

  return {
    type,
    ...texts.title !== undefined ? { title: texts.title } : {},
    ...texts.subtitle !== undefined ? { subtitle: texts.subtitle } : {},
    ...unit !== undefined ? { unit } : {},
    ...texts.source !== undefined ? { source: texts.source } : {},
    stacked: flags.stacked,
    horizontal: flags.horizontal,
    palette,
    colors,
    lineSeries,
    xKind: xKindOf(finalRows),
    xColumn,
    columns,
    rows: finalRows,
  }
}

/** A block as the chart the app draws, or why it can't. What keeps a chart as a file asks the same, so it never keeps one the app refuses. */
export function readDrawableChart(source: string, fenceWord?: string): { block: ChartBlock } | { detail: string } {
  const block = readChartBlock(source, fenceWord)
  if ('error' in block) return { detail: block.detail }
  if (block.type === 'funnel' && block.rows.length > CHART_MAX_FUNNEL_STAGES) {
    return { detail: `The funnel has ${block.rows.length} stages; the most is ${CHART_MAX_FUNNEL_STAGES}, so group the smallest ones together.` }
  }
  return { block }
}

/** A finite number in plain decimal: `String` writes 1e21 and 1e-7 with exponents, which the reader refuses. */
function formatNumber(value: number): string {
  const text = String(value)
  const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text)
  if (!match) return text
  const [, sign, whole, fraction = '', exponent] = match
  const digits = whole! + fraction
  const point = whole!.length + Number(exponent)
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`
}

const quoted = (text: string): string => `"${text.replaceAll('"', '""')}"`
const csvCell = (text: string): string => (/[",\n]/.test(text) || text.trim() !== text ? quoted(text) : text)
const listToken = (text: string): string => (/[,"=]/.test(text) || text.trim() !== text ? quoted(text) : text)

// A label that starts like a formula runs as one when the CSV is pasted into a spreadsheet; the leading `'` keeps it
// text there (OWASP, CSV injection). Values are numbers this file writes itself, so a negative one is never touched.
const FORMULA_START = /^[=+\-@\t]/
const csvLabel = (text: string): string => csvCell(FORMULA_START.test(text) ? `'${text}` : text)

/** The block's data as CSV (Copy CSV): the header row and the rows only, quoted as `writeChartBlock` quotes them. */
export function chartBlockCsv(block: ChartBlock): string {
  const lines = [[block.xColumn, ...block.columns].map(csvLabel).join(',')]
  for (const row of block.rows) {
    lines.push([csvLabel(row.x), ...row.values.map(value => (value === null ? '' : formatNumber(value)))].join(','))
  }
  return `${lines.join('\n')}\n`
}

/** The block as chart text. The first header cell is quoted when it would read as a `key: value` line. */
export function writeChartBlock(block: ChartBlock): string {
  const lines = [`type: ${block.type}`]
  if (block.title !== undefined) lines.push(`title: ${block.title}`)
  if (block.subtitle !== undefined) lines.push(`subtitle: ${block.subtitle}`)
  if (block.unit !== undefined) {
    lines.push(`unit: ${block.unit.kind === 'currency' ? block.unit.code : block.unit.kind === 'percent' ? '%' : block.unit.word}`)
  }
  if (block.source !== undefined) lines.push(`source: ${block.source}`)
  if (block.stacked) lines.push('stacked: true')
  if (block.horizontal) lines.push('horizontal: true')
  if (block.palette !== 'brand') lines.push(`palette: ${block.palette}`)
  const colorEntries = Object.entries(block.colors)
  if (colorEntries.length > 0) lines.push(`colors: ${colorEntries.map(([series, colour]) => `${listToken(series)}=${colour}`).join(', ')}`)
  if (block.lineSeries.length > 0) lines.push(`line: ${block.lineSeries.map(listToken).join(', ')}`)
  const xHeader = block.xColumn.includes(':') ? quoted(block.xColumn) : csvCell(block.xColumn)
  lines.push([xHeader, ...block.columns.map(csvCell)].join(','))
  for (const row of block.rows) {
    lines.push([csvCell(row.x), ...row.values.map(value => (value === null ? '' : formatNumber(value)))].join(','))
  }
  return `${lines.join('\n')}\n`
}
