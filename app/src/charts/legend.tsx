// The legend over a chart with two or more series: each entry turns its series off and on. The swatch keeps the series'
// own colour whether it's on or off, so no other series changes colour when one goes. The last series showing can't be
// turned off (an empty plot says nothing).
import { cn } from '@/lib/utils'
import { Swatch } from './tooltip'

export interface LegendEntry { name: string; color: string; line?: boolean }

export function Legend({ entries, hidden, onToggle }: { entries: LegendEntry[]; hidden: ReadonlySet<string>; onToggle: (name: string) => void }) {
  const shown = entries.filter(e => !hidden.has(e.name)).length
  return (
    <div className="flex flex-wrap gap-x-1 gap-y-0.5 pb-1 text-xs text-foreground-2" data-chart-legend>
      {entries.map(e => {
        const off = hidden.has(e.name)
        const last = !off && shown === 1
        return (
          <button
            key={e.name}
            type="button"
            aria-pressed={!off}
            aria-disabled={last || undefined}
            onClick={() => { if (!last) onToggle(e.name) }}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-1.5 py-1 outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
              off && 'text-faint',
              last && 'cursor-default hover:bg-transparent',
            )}
          >
            <Swatch color={e.color} line={e.line} off={off} />
            {e.name}
          </button>
        )
      })}
    </div>
  )
}
