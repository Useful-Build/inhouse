// An Excel workbook read as sheets of text for the side panel's table, with SheetJS (the vendored official build,
// vendor/xlsx-0.20.3.tgz). Each cell is its text as Excel shows it (the number format kept: "$1,200.00", "12%",
// "3/14/2026"), never its formula; a formula the file holds no value for (a program wrote it and nothing has calculated it
// since) says so, never blank or 0. Only the first `keep` rows and `columns` columns of a sheet are read, so a huge or
// very wide sheet costs a little; its full row and column counts come from the sheet's range. Hidden sheets aren't shown. It runs in a worker (xlsx.worker.ts).
import { read, utils } from 'xlsx'
import type { CellObject, Range, WorkSheet } from 'xlsx'
import { NOT_CALCULATED } from './csv'
import type { CsvTable } from './csv'

export interface WorkbookSheet { name: string; table: CsvTable }

/** A sheet's range, or null for an empty sheet. */
function rangeOf(ws: WorkSheet, key: '!fullref' | '!ref'): Range | null {
  const ref = ws[key]
  return typeof ref === 'string' ? utils.decode_range(ref) : null
}

const rowCount = (r: Range | null): number => (r ? r.e.r - r.s.r + 1 : 0)
const columnCount = (r: Range | null): number => (r ? r.e.c - r.s.c + 1 : 0)

/** Marks each formula in `range` that has no stored value, and says whether there was one. */
function markUncalculated(ws: WorkSheet, range: Range | undefined): boolean {
  let found = false
  if (!range) return found
  const rows = (ws['!data'] ?? []) as (CellObject | undefined)[][]
  for (let r = range.s.r; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = rows[r]?.[c]
      // SheetJS reads it as a stub ('z') that has a formula, or a place in an array formula's range (`F`). A stored 0 is a number.
      if (cell?.t !== 'z' || (cell.f === undefined && cell.F === undefined)) continue
      rows[r]![c] = { t: 's', v: NOT_CALCULATED, w: NOT_CALCULATED }
      found = true
    }
  }
  return found
}

export function readWorkbook(data: ArrayBuffer, keep: number, columns: number): WorkbookSheet[] {
  const wb = read(data, { type: 'array', sheetRows: keep, dense: true, cellFormula: true, sheetStubs: true, cellHTML: false, bookVBA: false })
  const flags = wb.Workbook?.Sheets ?? []
  return wb.SheetNames.flatMap((name, i) => {
    if ((flags[i]?.Hidden ?? 0) !== 0) return []
    const ws = wb.Sheets[name]
    // `!fullref` is the whole range when `sheetRows` cut the sheet; `!ref` otherwise.
    const ref = rangeOf(ws, '!ref')
    const full = rangeOf(ws, '!fullref')
    // Rows are filled out to the range's last column, so one stray cell far to the right would make every row thousands
    // of cells wide: the range read ends at the last column shown.
    const range = ref ? { s: ref.s, e: { r: ref.e.r, c: Math.min(ref.e.c, ref.s.c + columns - 1) } } : undefined
    const uncalculated = markUncalculated(ws, range)
    const rows = utils.sheet_to_json<string[]>(ws, { header: 1, raw: false, defval: '', blankrows: true, range }).map(r => r.map(String))
    const total = Math.max(rows.length, rowCount(full), rowCount(ref))
    const width = Math.max(columnCount(full), columnCount(ref))
    return [{ name, table: { rows: rows.slice(0, keep), total, width, ...(uncalculated ? { uncalculated } : {}) } }]
  })
}
