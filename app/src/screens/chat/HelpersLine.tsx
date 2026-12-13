// The helpers' parts of the chat's lines, outside Today's first load: the status line while a helper works (LiveSteps.tsx
// loads it the first time one works, showing the usual line until it's in) and the steps row's words once the turn ended
// (Steps.tsx, "Worked for 46s" until it's in). While a helper works: the moving mark, the helpers' names (closed, the
// default) or how many still work (open), the task clock and a chevron; open, a row per helper (HelperRows.tsx).
import { useId, useState } from 'react'
import { cn } from '@/lib/utils'
import { AgentMark, Icon } from '../../ui'
import { TraceLine, TraceTitle } from '../../ui/agent'
import { useKeptOpen } from '../../ui/agent/view-memory'
import { HelperRows } from './HelperRows'
import { helpersNamed, helpersSettled, helpersWorking } from './helpers'
import { Elapsed, MARK_COLOR } from './LiveSteps'
import type { HelperInfo } from './view'

/**
 * One toggle, kept open across the line's remounts in the turn. Off the log's live reading (`aria-live="off"`): the
 * sr-only status says each step once, and the rows' seconds would be read out every second.
 */
export function HelpersLine({ helpers, turnId, start, onToggle, className }: { helpers: readonly HelperInfo[]; turnId: string; start: number | null; onToggle?: () => void; className?: string }) {
  const kept = useKeptOpen(`helpers:${turnId}`)
  const [open, setOpen] = useState(kept.was)
  const rows = useId()
  const toggle = () => {
    onToggle?.()
    setOpen(!open)
    kept.keep(!open)
  }
  return (
    <div data-thinking data-status="helpers" aria-live="off" className={className}>
      <button type="button" aria-expanded={open} aria-controls={open ? rows : undefined} onClick={toggle}
        className="flex w-full min-w-0 items-center gap-2.5 rounded-xs text-left focus-visible:outline-offset-2">
        <AgentMark live color={MARK_COLOR} />
        <TraceLine status="running" className="min-w-0 text-base">
          <TraceTitle>{open ? helpersWorking(helpers) : helpersNamed(helpers)}</TraceTitle>
          {start !== null && <Elapsed start={start} />}
        </TraceLine>
        <Icon name="expand_more" size={18} className={cn('flex-none text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
      </button>
      {open && <HelperRows id={rows} helpers={helpers} className="mt-1.5 ml-8.5" />}
    </div>
  )
}

/** The steps row's words for a turn with helpers (helpers.ts `helpersSettled`): "Worked for 46s · 3 helpers". */
export function SettledWords({ worked, helpers, stopped }: { worked: string; helpers: readonly HelperInfo[]; stopped: boolean }) {
  return helpersSettled(worked, helpers, stopped)
}
