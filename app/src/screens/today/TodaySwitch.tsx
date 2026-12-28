// To do and Handled today: the switch above Today's cards. Two tabs, each with its count; the arrow keys move between
// them. Handled today opens once something is handled, and its count bumps as a card joins it.
import { useState, type KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'
import { tabId, VIEW_PANEL, type TodayView } from './view'

export function TodaySwitch({ view, todo, handled, onView, unseen }: {
  view: TodayView; todo: number; handled: number; onView: (v: TodayView) => void
  /** Holds its place, not yet drawn. */
  unseen: boolean
}) {
  // The bump plays when the count goes up while the switch is on screen, never as it opens or on an Undo.
  const [seen, setSeen] = useState({ handled, bumps: 0 })
  if (seen.handled !== handled) setSeen({ handled, bumps: handled > seen.handled ? seen.bumps + 1 : 0 })
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const to: TodayView | null = e.key === 'ArrowLeft' || e.key === 'ArrowRight' ? (view === 'todo' ? 'handled' : 'todo')
      : e.key === 'Home' ? 'todo' : e.key === 'End' ? 'handled' : null
    if (to === null) return
    e.preventDefault()
    if (to === 'handled' && handled === 0) return
    onView(to)
    e.currentTarget.querySelector<HTMLElement>(`#${tabId(to)}`)?.focus()
  }
  const tab = (v: TodayView, label: string, n: number) => {
    const on = v === view
    return (
      <button key={v} type="button" role="tab" id={tabId(v)} aria-selected={on} aria-controls={VIEW_PANEL} tabIndex={on ? 0 : -1} disabled={v === 'handled' && n === 0} onClick={() => onView(v)}
        className={cn('inline-flex h-8 items-center gap-1.75 rounded-2xl px-3.5 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-60',
          on ? 'bg-window-surface text-foreground shadow-card' : 'text-foreground-3 hover:text-foreground')}>
        {label}
        <span key={v === 'handled' ? seen.bumps : undefined} data-tab-count className={cn('inline-grid h-5 min-w-5 place-items-center rounded-full bg-fill px-1.5 text-caps font-semibold tabular-nums', v === 'handled' && seen.bumps > 0 && 'today-bump')}>{n}</span>
      </button>
    )
  }
  return (
    <div className={cn('relative z-raised mt-1 -mb-2 flex flex-none justify-center', unseen && 'invisible')}>
      <div role="tablist" aria-label="Today's cards" data-today-switch onKeyDown={onKey} className="inline-flex rounded-full border border-border bg-ring-well p-1">
        {tab('todo', 'To do', todo)}
        {tab('handled', 'Handled today', handled)}
      </div>
    </div>
  )
}
