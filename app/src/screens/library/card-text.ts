// What a gallery card's preview shows of a file's text. The viewer shows the file as it is; a card is read at a glance,
// so it shows only the opening, typeset: a Markdown note as headings, paragraphs and list items, a CSV file as a table,
// JSON with its keys, strings and numbers told apart. Pure, so the card draws what these return and nothing more.
import type { LibraryFile } from '../../agent/types'
import { parseCsv } from '../chat/panel/csv'

/** The date a file is listed and sorted by: when it was deleted in "Recently deleted", else when it was made. */
export const listedAt = (f: LibraryFile, gone: boolean) => (gone && f.deletedAt) || f.at

/** One block of a Markdown note as a card draws it. */
export type MdBlock = { kind: 'h1' | 'h2' | 'p' | 'li'; text: string }

/** Inline Markdown as plain words: emphasis, code and links keep only their text. */
const plainInline = (s: string): string => s
  .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/(\*\*|__)(.+?)\1/g, '$2')
  .replace(/(?<![\w*])([*_])(?!\s)(.+?)(?<!\s)\1(?![\w*])/g, '$2')
  .replace(/`([^`]+)`/g, '$1')
  .trim()

const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t#]*$/
const ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(.*)$/
const RULE = /^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/
const FENCE = /^[ \t]*(```|~~~)/

/**
 * The first `max` blocks of a Markdown note: `#` makes the top heading and `##` to `######` a smaller one, list lines
 * are items, and other lines run together into paragraphs until a blank line, a heading or an item. A heading reads as
 * plain words ("# Friday email" is "Friday email"); a `#` with no space after it is just text. Rules and fence lines go;
 * a fenced block's lines read as a paragraph.
 */
export function mdBlocks(text: string, max: number): MdBlock[] {
  const out: MdBlock[] = []
  let para: string[] = []
  const endPara = () => {
    if (para.length) out.push({ kind: 'p', text: plainInline(para.join(' ')) })
    para = []
  }
  for (const raw of text.replace(/^\ufeff/, '').split(/\r\n|\r|\n/)) {
    if (out.length >= max) break
    const line = raw.replace(/^[ \t]*>[ \t]?/, '')
    if (line.trim() === '' || FENCE.test(line) || RULE.test(line)) { endPara(); continue }
    const h = HEADING.exec(line)
    const item = h ? null : ITEM.exec(line)
    if (h) { endPara(); out.push({ kind: h[1].length === 1 ? 'h1' : 'h2', text: plainInline(h[2]) }) }
    else if (item) { endPara(); out.push({ kind: 'li', text: plainInline(item[1]) }) }
    else para.push(line.trim())
  }
  endPara()
  return out.filter(b => b.text !== '').slice(0, max)
}

/** The first `n` lines of a text, as written. */
export const cardLines = (text: string, n: number): string => text.split(/\r\n|\r|\n/).slice(0, n).join('\n')

/** The opening of a CSV file as a card's table: the header row, the first rows and how many data rows the file has. */
export interface CsvHead {
  head: string[]
  rows: string[][]
  /** Data rows in the whole file (the header not counted), or null when the text is only the file's start. */
  total: number | null
}

/**
 * The header and first `keep` rows of a CSV file's text, each `columns` wide at most. `cut` says the text is only the
 * start of a longer file: its last row may be cut short, so it's left out, and the file's row count isn't known.
 */
export function csvHead(text: string, cut: boolean, keep: number, columns: number): CsvHead {
  const t = parseCsv(text, keep + 2)
  const [head = [], ...rest] = t.rows
  const whole = rest.length > 0 && t.rows.length === t.total
  const rows = (cut && whole ? rest.slice(0, -1) : rest).slice(0, keep)
  const width = Math.min(columns, Math.max(head.length, ...rows.map(r => r.length)))
  const cells = (r: string[]) => Array.from({ length: width }, (_, i) => r[i] ?? '')
  return { head: cells(head), rows: rows.map(cells), total: cut ? null : Math.max(0, t.total - 1) }
}

/** A table card's sizes, in hundredths of its sheet's width: the text, a cell's padding on each side, and the table itself (the sheet less its own padding). */
export const TABLE_TEXT = 3.3
export const TABLE_PAD = 1.3
const TABLE_WIDTH = 90.8
/** How much of their width, in hundredths of the table's, the columns may lose together before a later one is left out. */
const SQUEEZE_MAX = 15
/** The widest a column asks to be for its words: a header longer than this is cut, so two columns of words always show. */
const COLUMN_MAX = 48

/** At least the width of a text in Geist semibold, in ems: narrow, wide and other letters, digits and capitals, and 1 for any other script. */
const ems = (text: string): number => [...text].reduce((w, c) =>
  w + (/[fijlrt1I|.,:;'!()[\] -]/.test(c) ? 0.43 : /[mwMW@%]|[^ -~]/.test(c) ? 1 : /[A-Z]/.test(c) ? 0.77 : /[\d$&]/.test(c) ? 0.69 : 0.63), 0)
/** A column's width for a text shown whole, in hundredths of the table's. */
const whole = (text: string): number => (2 * TABLE_PAD + TABLE_TEXT * ems(text)) * 100 / TABLE_WIDTH
const columnFor = (text: string): number => Math.min(COLUMN_MAX, whole(text))
const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)'
const WEEKDAY = '(?:Mon|Tue(?:s)?|Wed(?:nes)?|Thu(?:rs)?|Fri|Sat(?:ur)?|Sun)(?:day)?'
// Slashes take a two-digit year; dots need four, or a version like 1.2.10 would read as a date.
const DATE_OR_DAY = new RegExp(String.raw`^(?:\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/(?:\d{2}|\d{4})|\d{1,2}\.\d{1,2}\.\d{4}|${WEEKDAY}|${MONTH}(?: \d{1,2}(?:, \d{4})?)?)$`, 'i')
/** Whether a cell is a date (ISO, slashed, dotted or by month name) or a weekday or month name. */
export const isDateOrDay = (s: string): boolean => DATE_OR_DAY.test(s.trim())
/** A cut number reads as another one, and a cut date or day says nothing, so their columns are never narrower. Other words may be cut. */
const floorFor = (cell: string): number => (isNumberCell(cell) || isDateOrDay(cell) ? whole(cell) : 0)

/**
 * The columns a table card shows, as widths that fill its sheet (100): from the first, as many as fit with their headers,
 * numbers, dates and day or month names whole, and their other words nearly so (a column of order ids cut to the same few
 * letters says nothing). The room left goes to the columns whose words need more, then to all of them evenly.
 * The first column always shows, so only a number wider than the whole sheet is cut.
 */
export function columnWidths(head: readonly string[], rows: readonly (readonly string[])[]): number[] {
  const need: number[] = []
  let left = 100
  let asked = 0
  for (const [c, h] of head.entries()) {
    const w = Math.max(columnFor(h), ...rows.map(r => floorFor(r[c] ?? '')))
    asked += Math.max(w, ...rows.map(r => columnFor(r[c] ?? '')))
    if (c > 0 && (w > left || asked > 100 + SQUEEZE_MAX)) break
    need.push(Math.min(w, left))
    left -= need[c]!
  }
  const want = need.map((w, c) => Math.max(0, ...rows.map(r => columnFor(r[c] ?? '') - w)))
  const wanted = want.reduce((a, b) => a + b, 0)
  const given = Math.min(left, wanted)
  return need.map((w, c) => w + (wanted > 0 ? given * want[c]! / wanted : 0) + (left - given) / need.length)
}

/** Whether a cell reads as a number ("4", "$1,240.50", "-2.1%"), so its column lines up on the right. */
export const isNumberCell = (s: string): boolean => /^[-+]?[$€£]?[-+]?\d[\d,]*(\.\d+)?%?$/.test(s.trim())

/** A piece of a JSON text: a key, a string, a number or `true`/`false`/`null`, or anything else (punctuation, space). */
export type JsonToken = { kind: 'key' | 'string' | 'literal' | 'plain'; text: string }

const JSON_TOKEN = /("(?:[^"\\\n]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|\btrue\b|\bfalse\b|\bnull\b)/g

/** A JSON text cut into tokens, in order, every character kept: joined back, they are the text. Not a parser, so a cut or broken file still colours. */
export function jsonTokens(text: string): JsonToken[] {
  const out: JsonToken[] = []
  let at = 0
  for (const m of text.matchAll(JSON_TOKEN)) {
    if (m.index > at) out.push({ kind: 'plain', text: text.slice(at, m.index) })
    if (m[1] !== undefined) {
      out.push({ kind: m[2] ? 'key' : 'string', text: m[1] })
      if (m[2]) out.push({ kind: 'plain', text: m[2] })
    } else out.push({ kind: 'literal', text: m[0] })
    at = m.index + m[0].length
  }
  if (at < text.length) out.push({ kind: 'plain', text: text.slice(at) })
  return out
}
