// A call's arguments as rows, on an approval card and in its side panel (AskCard.tsx).
import { useId, useLayoutEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { Button } from '../../ui'
import { fmtCount } from '../../lib/format'
import { display } from '../../state/display'
import { moneyLabels } from './spend-words'
import { allArgsLabel, ARGS_SHOWN, folds, shortLabels } from './unreviewed'
import type { ArgRow } from './unreviewed'

/**
 * S-39: one argument's value. A long one (`folds`) is clamped to six lines with "Show all" under it, which shows the rest in
 * place; the whole text is on the card either way (only its height is clamped), so nothing is cut. The button stays, as
 * "Show less" (`aria-expanded` says which), so focus never drops to the page.
 */
function ArgValue({ row, full, open, onOpen }: { row: ArgRow; full: boolean; open: boolean; onOpen: (open: boolean) => void }) {
  const id = useId()
  const text = cn('whitespace-pre-wrap leading-body wrap-anywhere', row.rawValue && 'font-mono text-xs leading-5')
  if (full || !folds(row.value)) return <span className={cn('min-w-0 grow basis-48', text)} data-arg-value>{row.value}</span>
  return (
    <div className="min-w-0 grow basis-48">
      <span id={id} className={cn('block', text, !open && 'line-clamp-6')} data-arg-value data-arg-folded={open ? undefined : ''}>{row.value}</span>
      <Button variant="link" size="sm" className="h-auto px-0 pt-1 text-brand-text" aria-expanded={open} aria-controls={id}
        aria-label={`${open ? 'Show less' : 'Show all'} of ${row.label}`} onClick={() => onOpen(!open)} data-arg-show-all>
        {open ? 'Show less' : 'Show all'}
      </Button>
    </div>
  )
}

/**
 * Every argument as a row. On the card (`limit` set) only the first `limit` show, each by its plain field name (`whole`:
 * by every name that leads to it), and the rest
 * wait behind the card's "Show N more". In the side panel (no `limit`) every row shows by its full name, the first
 * `ARGS_SHOWN` at first when there are more, with "Show all <n> details" under them. The button stays (as "Show fewer
 * details") so focus never drops to the page. `onFolded`: told whether a row or a value still waits behind Show all.
 * `full`: nothing is folded, where a yes needs all of it in view.
 */
export function ArgList({ rows, limit, whole, full = false, onFolded, className }: { rows: ArgRow[]; limit?: number; whole?: boolean; full?: boolean; onFolded?: (folded: boolean) => void; className?: string }) {
  const id = useId()
  const [all, setAll] = useState(false)
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set())
  const compact = limit !== undefined
  const long = !compact && !full && rows.length > ARGS_SHOWN
  const shown = compact ? rows.slice(0, limit) : all || !long ? rows : rows.slice(0, ARGS_SHOWN)
  const labels = compact ? (whole ? moneyLabels(rows) : shortLabels(rows)) : rows.map(r => r.label)
  const folded = (long && !all) || shown.some((r, i) => !full && folds(r.value) && !opened.has(i))
  // Before the paint, so no caption ever says it shows what is still folded.
  useLayoutEffect(() => { onFolded?.(folded); return () => onFolded?.(false) }, [folded, onFolded])
  const setOpen = (i: number, open: boolean) => setOpened(o => { const next = new Set(o); if (open) next.add(i); else next.delete(i); return next })
  return (
    <>
      <ul id={id} className={cn('m-0 list-none p-0', className)} data-card-rows data-card-args>
        {shown.map((r, i) => (
          <li key={`${i}|${r.label}`} className="flex flex-wrap gap-x-3 gap-y-0.5 border-b border-divider py-2 text-approval-row text-foreground-2 last:border-b-0" data-arg>
            <span className={cn('w-28 shrink-0 text-approval-meta text-muted-foreground wrap-anywhere', r.rawLabel && labels[i] === r.label && 'font-mono text-xs leading-5')} data-arg-label>{labels[i]}</span>
            <ArgValue row={r} full={full} open={opened.has(i)} onOpen={open => setOpen(i, open)} />
          </li>
        ))}
      </ul>
      {long && (
        <Button variant="link" size="sm" className="h-auto self-start px-0 pt-2 text-brand-text" aria-expanded={all} aria-controls={id}
          onClick={() => setAll(a => !a)} data-args-show-all>
          {allArgsLabel(fmtCount(rows.length, display()), all)}
        </Button>
      )}
    </>
  )
}
