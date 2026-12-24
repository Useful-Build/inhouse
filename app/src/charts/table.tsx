// A chart block's data as a real table: the chart card's Table view, and how its values reach a screen reader or a
// keyboard. The first column's name heads it, an x value reads as the tooltip names it, and values are formatted as
// the chart formats them.
import { useMemo, useState } from 'react'
import type { ChartBlock } from '../../shared/chart-block'
import { cn } from '@/lib/utils'
import { fmtCount } from '@/lib/format'
import { display } from '../state/display'
import { valueFormat, xText } from './block-model'
import { spansYears } from './model'

/** Rows the table draws before the reader asks for the rest: at the block's limits a full table is about 9,000 cells. */
export const CHART_TABLE_PAGE = 100

export function ChartTable({ block, label }: { block: ChartBlock; label: string }) {
  const format = useMemo(() => valueFormat(block.unit), [block.unit])
  const withYear = useMemo(() => spansYears(block.xKind, block.rows.map(r => r.x)), [block])
  const [all, setAll] = useState(false)
  const rows = all ? block.rows : block.rows.slice(0, CHART_TABLE_PAGE)
  const hidden = block.rows.length - rows.length
  return (
    // Focusable so a keyboard can scroll a long or wide table.
    <div role="region" aria-label={label} tabIndex={0} data-chart-table className="absolute inset-0 overflow-auto rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <table className="w-full border-collapse text-sm tabular-nums">
        <thead className="sticky top-0 bg-card">
          <tr className="border-b border-divider">
            {[block.xColumn, ...block.columns].map((h, i) => (
              <th key={i} scope="col" className={cn('px-3 py-2 font-medium whitespace-nowrap text-foreground-3', i === 0 ? 'text-left' : 'text-right')}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r} className="border-b border-divider last:border-b-0">
              <th scope="row" className="px-3 py-1.5 text-left font-normal wrap-anywhere">{xText(block.xKind, row.x, withYear)}</th>
              {row.values.map((v, c) => (
                <td key={c} className={cn('px-3 py-1.5 text-right whitespace-nowrap', v === null && 'text-foreground-3')}>{v === null ? 'No data' : format(v)}</td>
              ))}
            </tr>
          ))}
        </tbody>
        {hidden > 0 && (
          <tfoot>
            <tr>
              <td colSpan={block.columns.length + 1} className="sticky bottom-0 border-t border-divider bg-card px-3 py-2">
                <button type="button" onClick={() => setAll(true)}
                  className="rounded-md px-2 py-1 text-sm font-medium text-foreground-2 outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                  Show all {fmtCount(block.rows.length, display())} rows
                </button>
              </td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}
