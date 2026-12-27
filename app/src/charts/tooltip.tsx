// A chart's tooltip and the colour swatch it and the legend share. Ink on the inverted surface, like the app's tooltips;
// the series colour only ever fills the swatch, never the text.
import { cn } from '@/lib/utils'

/** A row of a tooltip; `color` marks the series it belongs to (a derived row, like a share, has none). */
export interface TipRow { name: string; color?: string; value: string; line?: boolean }
export interface Tip {
  /** Where it points, in pixels from the chart's top left corner. */
  x: number
  y: number
  title: string
  rows: TipRow[]
}

/** A tooltip in one sentence, for the live region: its x, then each row's name and value. */
export const tipWords = (tip: Tip): string => `${tip.title}: ${tip.rows.map(r => `${r.name} ${r.value}`).join(', ')}`

export function Swatch({ color, line, off = false }: { color: string; line?: boolean; off?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn('inline-block shrink-0', line ? 'h-0.5 w-3 rounded-full' : 'size-2.5 rounded-xs', off && 'opacity-30')}
      style={{ backgroundColor: color }}
    />
  )
}

/** Sits beside the point it describes, flipping to the left in the chart's right half so it never runs off the card. */
export function ChartTooltip({ tip, width, id }: { tip: Tip | null; width: number; id: string }) {
  if (!tip) return null
  const left = tip.x > width / 2
  return (
    <div
      id={id}
      role="tooltip"
      data-chart-tooltip
      className={cn(
        'pointer-events-none absolute z-raised flex flex-col gap-1 whitespace-nowrap rounded-lg bg-primary px-2.5 py-2 text-xs text-primary-foreground shadow-menu',
        left && '-translate-x-full',
      )}
      style={{ left: left ? tip.x - 14 : tip.x + 14, top: Math.max(0, tip.y) }}
    >
      <span className="font-semibold">{tip.title}</span>
      {tip.rows.map(row => (
        <span key={row.name} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5">{row.color && <Swatch color={row.color} line={row.line} />}{row.name}</span>
          <span className="font-semibold tabular-nums">{row.value}</span>
        </span>
      ))}
    </div>
  )
}
