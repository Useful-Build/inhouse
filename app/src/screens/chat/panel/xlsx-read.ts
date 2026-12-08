// An Excel workbook read as sheets of text for the side panel's table, with SheetJS (the vendored official build,
// vendor/xlsx-0.20.3.tgz). Each cell is its text as Excel shows it (the number format kept: "$1,200.00", "12%",
// "3/14/2026"), never its formula. Only the first `keep` rows of a sheet are read, so a huge sheet costs a little;
// its full row count comes from the sheet's range. Hidden sheets aren't shown. It runs in a worker (xlsx.worker.ts).
import { read, utils } from 'xlsx'
import type { WorkSheet } from 'xlsx'
import type { CsvTable } from './csv'

export interface WorkbookSheet { name: string; table: CsvTable }

/** How many rows a sheet's range holds; 0 for an empty sheet. */
function rowCount(ws: WorkSheet, key: '!fullref' | '!ref'): number {
  const ref = ws[key]
  if (typeof ref !== 'string') return 0
  const r = utils.decode_range(ref)
  return r.e.r - r.s.r + 1
}

export function readWorkbook(data: ArrayBuffer, keep: number): WorkbookSheet[] {
  const wb = read(data, { type: 'array', sheetRows: keep, dense: true, cellFormula: false, cellHTML: false, bookVBA: false })
  const flags = wb.Workbook?.Sheets ?? []
  return wb.SheetNames.flatMap((name, i) => {
    if ((flags[i]?.Hidden ?? 0) !== 0) return []
    const ws = wb.Sheets[name]
    const rows = utils.sheet_to_json<string[]>(ws, { header: 1, raw: false, defval: '', blankrows: true }).map(r => r.map(String))
    // `!fullref` is the whole range when `sheetRows` cut the sheet; `!ref` otherwise.
    const total = Math.max(rows.length, rowCount(ws, '!fullref'), rowCount(ws, '!ref'))
    return [{ name, table: { rows: rows.slice(0, keep), total } }]
  })
}
