// The legend over a chart with two or more series: each entry turns its series off and on. The swatch keeps the series'
// own colour whether it's on or off, so no other series changes colour when one goes. The last series showing can't be
// turned off (an empty plot says nothing). The row never wraps: entries that don't fit wait past the right edge and a
// "+N more" button pages the row on, a width at a time, until the last shows and it offers the first again, so a narrow
// card or long names keep the card's height and the streaming placeholder's, and every entry is in reach.
import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { legendFit } from './geometry'
import { useElementWidth } from './parent-size'
import { Swatch } from './tooltip'

export interface LegendEntry { name: string; color: string; line?: boolean }

const ENTRY = 'flex max-w-full flex-none items-center gap-1.5 rounded-md px-1.5 py-1 outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring'

export function Legend({ entries, hidden, onToggle }: { entries: LegendEntry[]; hidden: ReadonlySet<string>; onToggle: (name: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const width = useElementWidth(box)
  const more = useRef<HTMLButtonElement>(null)
  // How many entries waited past the right edge when the row last moved, at the width it had then; at any other width
  // (or before it moves) the fit's count holds.
  const [moved, setMoved] = useState<{ past: number; width: number } | null>(null)
  const setPast = (past: number | null) => setMoved(past === null ? null : { past, width })
  const shown = entries.filter(e => !hidden.has(e.name)).length
  const count = legendFit(entries, width)
  const overflow = entries.length - count
  const past = moved !== null && moved.width === width ? moved.past : null
  const rest = past ?? overflow
  const atEnd = past === 0
  // "Show first" is wider than "+1 more": the row it relabels at its end grows, so it goes to the new end, or the button
  // would cover the last entry.
  useLayoutEffect(() => { if (atEnd && box.current) box.current.scrollLeft = box.current.scrollWidth }, [atEnd])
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
  /** The entries the "more" button covers or that sit past the edge, as the row stands now. */
  const pastEdge = (el: HTMLElement) => {
    const edge = el.getBoundingClientRect().right - (more.current?.offsetWidth ?? 0)
    return [...el.querySelectorAll<HTMLElement>('button[aria-pressed]')].filter(b => b.getBoundingClientRect().right > edge + 1)
  }
  // Each page starts at the first entry that didn't fit, so no entry is cut at both edges.
  const page = () => {
    const el = box.current
    if (!el) return
    // Back at the start the fit's count holds again.
    if (atEnd) { el.scrollLeft = 0; setPast(null); return }
    // An entry already at the left that still runs under the button can't move further left: then the rest is the end.
    const left = el.getBoundingClientRect().left
    const next = pastEdge(el).find(e => e.getBoundingClientRect().left > left + 1)
    if (next) el.scrollLeft += next.getBoundingClientRect().left - left
    else el.scrollLeft = el.scrollWidth
    setPast(pastEdge(el).length)
  }
  return (
    // Tabbing to an entry past the edge scrolls the row too, so the count follows any move.
    <div ref={box} data-chart-legend onScroll={e => setPast(pastEdge(e.currentTarget).length)}
      className="flex h-7 flex-nowrap items-center gap-x-1 overflow-hidden pb-1 text-xs text-foreground-2">
      {entries.map(button)}
      {overflow > 0 && (
        <button ref={more} type="button" aria-label={atEnd ? 'Show the first series' : `Show ${rest} more series`}
          onClick={page}
          className={cn(ENTRY, 'sticky right-0 bg-card text-foreground-2 hover:bg-accent')}>
          {atEnd ? 'Show first' : `+${rest} more`}
        </button>
      )}
    </div>
  )
}
