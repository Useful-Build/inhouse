// A CSV file read as rows for the side panel's table (RFC 4180): fields split on commas, a quoted field may hold commas,
// line ends and doubled quotes, and CRLF, LF or CR end a row. Only the first `keep` rows are kept, so a huge file
// costs one pass and a small table; `total` counts every row the file has.

export interface CsvTable {
  /** The first `keep` rows, the header row first. */
  rows: string[][]
  /** How many rows the file has, the header included. */
  total: number
  /** How many columns the file has, when its rows were read only to the columns shown (a workbook). */
  width?: number
  /** Whether a cell kept is a formula the file holds no value for (a workbook), shown as `NOT_CALCULATED`. */
  uncalculated?: boolean
}

/** What a workbook's cell says when it's a formula the file holds no value for. */
export const NOT_CALCULATED = 'Not calculated'

export function parseCsv(text: string, keep: number): CsvTable {
  const s = text.startsWith('\ufeff') ? text.slice(1) : text
  const rows: string[][] = []
  let total = 0
  let row: string[] = []
  let field = ''
  let quoted = false
  // A row has started: a field was read or a separator seen. A file's last line end starts no new row.
  let started = false
  const endRow = () => {
    row.push(field)
    if (total < keep) rows.push(row)
    total++
    row = []
    field = ''
    started = false
  }
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c !== '"') field += c
      else if (s[i + 1] === '"') { field += '"'; i++ }
      else quoted = false
      continue
    }
    if (c === '"') { quoted = true; started = true }
    else if (c === ',') { row.push(field); field = ''; started = true }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++
      endRow()
    } else { field += c; started = true }
  }
  if (started) endRow()
  return { rows, total }
}

/** What the side panel's table shows of a sheet, and the line under it. */
export interface SheetView {
  head: string[]
  /** The data rows shown, each as wide as `head`. */
  rows: string[][]
  note: string
}

/**
 * The table for `t`, at most `columns` wide. `cut` says `t` was read from only the start of a larger file: its last row
 * may be cut short, so it is left out, and the file's full count isn't known.
 */
export function sheetView(t: CsvTable, o: { cut: boolean; columns: number }): SheetView {
  const [head = [], ...kept] = t.rows
  const rows = o.cut && kept.length > 0 && t.rows.length === t.total ? kept.slice(0, -1) : kept
  const total = Math.max(0, t.total - 1 - (o.cut ? 1 : 0))
  const width = Math.max(t.width ?? 0, head.length, ...rows.map(r => r.length))
  const shown = Math.min(width, o.columns)
  const cells = (r: string[]) => Array.from({ length: shown }, (_, i) => r[i] ?? '')
  const lines: string[] = []
  if (o.cut) lines.push(`Showing the first ${rows.length} rows.`)
  else if (rows.length < total) lines.push(`Showing the first ${rows.length} of ${total} rows.`)
  if (width > o.columns) lines.push(`Showing the first ${o.columns} of ${width} columns.`)
  const count = `${total} ${total === 1 ? 'row' : 'rows'}`
  const left = lines.length === 0 ? count : `${o.cut || rows.length < total ? '' : `${count}. `}${lines.join(' ')} Download to see all.`
  const note = t.uncalculated ? `${left}${left.endsWith('.') ? '' : '.'} "${NOT_CALCULATED}" marks a formula with no saved result. Download the file and open it in Excel to see it.` : left
  return { head: cells(head), rows: rows.map(cells), note }
}
