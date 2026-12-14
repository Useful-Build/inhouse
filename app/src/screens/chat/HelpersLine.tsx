// The helpers' parts of the chat's lines, outside Today's first load: the status line while a helper works (LiveSteps.tsx
// loads it the first time a turn has a helper, showing the usual line until it's in) and the steps row's words once the
// turn ended (Steps.tsx, read straight from the loaded chunk). While a helper works: the moving mark, the helpers' names
// (closed, the default) or how many still work (open), the task clock and a chevron; open, a row per helper
// (HelperRows.tsx). Like helpers.ts it imports only what the lazy chat parts already share: the task clock and the kept
// toggle come in from the status line.
import { useId, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { AgentMark, Icon } from '../../ui'
import { TraceLine, TraceTitle } from '../../ui/agent'
import { HelperRows } from './HelperRows'
import { helpersNamed, helpersOf, helpersSettled, helpersWorking, isWorking, stoppedTurn } from './helpers'
import type { HelperFrame } from './view'

/** The status line's mark colour (LiveSteps.tsx `MARK_COLOR`, the same in every state). */
const MARK_COLOR = 'var(--foreground-3)'

/**
 * `state`: the usual line, shown once no helper works. `clock`: the task's time. `kept`: the toggle's state across the
 * line's remounts in the turn (view-memory.ts `useKeptOpen`). Off the log's live reading (`aria-live="off"`): the sr-only
 * status says each step once, and the rows' seconds would be read out every second.
 */
export function HelpersLine({ frames, state, clock, kept, onToggle, className }: {
  frames: readonly HelperFrame[]; state: ReactNode; clock: ReactNode; kept: { was: boolean; keep: (open: boolean) => void }
  onToggle?: () => void; className?: string
}) {
  const [open, setOpen] = useState(kept.was)
  const rows = useId()
  const helpers = helpersOf(frames)
  if (!helpers.some(isWorking)) return state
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
          {clock}
        </TraceLine>
        <Icon name="expand_more" size={18} className={cn('flex-none text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
      </button>
      {open && <HelperRows id={rows} helpers={helpers} className="mt-1.5 ml-8.5" />}
    </div>
  )
}

/** The steps row's words for a turn with helpers (helpers.ts `helpersSettled`): "Worked for 46s · 3 helpers". */
export const settledWords = (worked: string, frames: readonly HelperFrame[]): string => helpersSettled(worked, helpersOf(frames), stoppedTurn(frames))
/** The steps row's words for a turn from history, from its helper counts (StepsSummary `helpers`). */
export { helpersCounted as countedWords } from './helpers'
