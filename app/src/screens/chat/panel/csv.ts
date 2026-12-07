// A CSV file read as rows for the side panel's table (RFC 4180): fields split on commas, a quoted field may hold commas,
// line ends and doubled quotes, and CRLF, LF or CR end a row. Only the first `keep` rows are kept, so a huge file
// costs one pass and a small table; `total` counts every row the file has.

export interface CsvTable {
  /** The first `keep` rows, the header row first. */
  rows: string[][]
  /** How many rows the file has, the header included. */
  total: number
}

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
