// The legend over a chart with two or more series: each entry turns its series off and on. The swatch keeps the series'
// own colour whether it's on or off, so no other series changes colour when one goes. The last series showing can't be
// turned off (an empty plot says nothing). The row never wraps: entries that don't fit wait past the right edge and a
// "+N more" button scrolls the row to them, so a narrow card or long names keep the card's height and the streaming
// placeholder's.
import { useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { legendFit } from './geometry'
import { useElementWidth } from './parent-size'
import { Swatch } from './tooltip'

export interface LegendEntry { name: string; color: string; line?: boolean }

const ENTRY = 'flex max-w-full flex-none items-center gap-1.5 rounded-md px-1.5 py-1 outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring'

export function Legend({ entries, hidden, onToggle }: { entries: LegendEntry[]; hidden: ReadonlySet<string>; onToggle: (name: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const width = useElementWidth(box)
  const [atEnd, setAtEnd] = useState(false)
  const shown = entries.filter(e => !hidden.has(e.name)).length
  const count = legendFit(entries, width)
  const rest = entries.length - count
  const button = (e: LegendEntry) => {
    const off = hidden.has(e.name)
    const last = !off && shown === 1
    return (
      <button
        key={e.name}
        type="button"
        aria-pressed={!off}
        aria-disabled={last || undefined}
        onClick={() => { if (!last) onToggle(e.name) }}
        className={cn(ENTRY, off && 'text-faint', last && 'cursor-default hover:bg-transparent')}
      >
        <Swatch color={e.color} line={e.line} off={off} />
        <span className="min-w-0 wrap-anywhere">{e.name}</span>
      </button>
    )
  }
  const scrollToEnd = (end: boolean) => {
    const el = box.current
    if (!el) return
    el.scrollLeft = end ? el.scrollWidth : 0
    setAtEnd(end)
  }
  return (
    <div ref={box} data-chart-legend onScroll={e => setAtEnd(e.currentTarget.scrollLeft > 0)}
      className="flex h-7 flex-nowrap items-center gap-x-1 overflow-hidden pb-1 text-xs text-foreground-2">
      {entries.map(button)}
      {rest > 0 && (
        <button type="button" aria-label={atEnd ? 'Show the first series' : `Show ${rest} more series`}
          onClick={() => scrollToEnd(!atEnd)}
          className={cn(ENTRY, 'sticky right-0 bg-card text-foreground-2 hover:bg-accent')}>
          {atEnd ? 'Show first' : `+${rest} more`}
        </button>
      )}
    </div>
  )
}
