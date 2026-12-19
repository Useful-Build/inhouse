// A chart block's data as a real table: the chart card's Table view, and how its values reach a screen reader or a
// keyboard. The first column's name heads it, an x value reads as the tooltip names it, and values are formatted as
// the chart formats them.
import { useMemo } from 'react'
import type { ChartBlock } from '../../shared/chart-block'
import { cn } from '@/lib/utils'
import { valueFormat, xText } from './block-model'

export function ChartTable({ block, label }: { block: ChartBlock; label: string }) {
  const format = useMemo(() => valueFormat(block.unit), [block.unit])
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
          {block.rows.map((row, r) => (
            <tr key={r} className="border-b border-divider last:border-b-0">
              <th scope="row" className="px-3 py-1.5 text-left font-normal wrap-anywhere">{xText(block.xKind, row.x)}</th>
              {row.values.map((v, c) => (
                <td key={c} className={cn('px-3 py-1.5 text-right whitespace-nowrap', v === null && 'text-foreground-3')}>{v === null ? 'No data' : format(v)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
