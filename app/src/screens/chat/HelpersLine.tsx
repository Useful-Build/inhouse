// The helpers' parts of the chat's lines, outside Today's first load: the status line of a turn with helpers (LiveSteps.tsx
// loads it the first time a turn has one, showing the usual line until it's in), and the steps row's characters and words
// once the answer starts (Steps.tsx, read straight from the loaded chunk). The line: the working dots, one sentence, the
// task clock and a chevron, over a row per helper (HelperRows.tsx), open until the person closes it. Like helpers.ts it
// imports only what the lazy chat parts already share: the task clock and the kept toggle come in from the status line.
import { useEffect, useId, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { StepsSummary } from '../../../shared/contract/trace'
import { firstTool } from '../../../shared/steps-summary'
import { useCtx } from '../../state/store'
import { Icon } from '../../ui'
import { TraceLine, TraceTitle } from '../../ui/agent'
import { crewOf, keepCrew } from './crew'
import { HelperFace } from './HelperFace'
import { HelperRows, crewFace } from './HelperRows'
import { helpersAsked, helpersCounted, helpersOf, helpersSettled, isWorking, stoppedTurn } from './helpers'
import type { HelperFrame } from './view'
import { WorkDots } from './WorkDots'

/**
 * `state`: the usual line, shown while no helper has started. `writing`: the answer is about to come. `clock`: the task's
 * time. `closed`: whether the person closed the rows, across the line's remounts in the turn (view-memory.ts
 * `useKeptOpen`). Off the log's live reading (`aria-live="off"`): the sr-only status says each step once, and the rows'
 * seconds would be read out every second.
 */
export function HelpersLine({ frames, state, writing, clock, closed, onToggle, className }: {
  frames: readonly HelperFrame[]; state: ReactNode; writing: boolean; clock: ReactNode; closed: { now: () => boolean; keep: (closed: boolean) => void }
  onToggle?: () => void; className?: string
}) {
  const [open, setOpen] = useState(() => !closed.now())
  const rows = useId()
  const helpers = helpersOf(frames)
  if (helpers.length === 0) return state
  const toggle = () => {
    onToggle?.()
    setOpen(!open)
    closed.keep(open)
  }
  return (
    <div data-thinking data-status="helpers" aria-live="off" className={className}>
      <button type="button" data-helpers-head aria-expanded={open} aria-controls={open ? rows : undefined} onClick={toggle}
        className="flex w-full min-w-0 items-center gap-2.5 rounded-xs text-left focus-visible:outline-offset-2">
        {/* The turn's own move: it waits on its helpers' work, then puts it together. Each step a helper makes is its row's. */}
        <WorkDots state={helpers.some(isWorking) ? 'working' : writing ? 'writing' : 'thinking'} beat={helpers.filter(h => !isWorking(h)).length} />
        <TraceLine className="min-w-0 text-md">
          <TraceTitle className="font-medium text-foreground">{helpersAsked(helpers)}</TraceTitle>
          {clock}
        </TraceLine>
        <Icon name="expand_more" size={18} className={cn('flex-none text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
      </button>
      {open && <HelperRows id={rows} helpers={helpers} className="mt-3 ml-6" />}
    </div>
  )
}

/**
 * The steps row's characters, overlapping and still, in place of its dots. A turn from history has its
 * summary's `crew`; one from a server that sent only counts shows the Inhouse helper for each, the ones that didn't finish last.
 */
export function CrewStack({ frames, counted, stopped }: { frames: readonly HelperFrame[]; counted: StepsSummary['helpers']; stopped: boolean }) {
  const ctx = useCtx()
  const helpers = helpersOf(frames)
  const calls = helpers.length > 0 ? helpers.map(h => firstTool(h.steps.map(s => s.tool))) : counted?.crew?.map(c => c.tool) ?? []
  useEffect(() => keepCrew(ctx.data, calls))
  const faces = frames.length > 0 ? helpers.map(h => crewFace(ctx.data, h))
    : counted?.crew !== undefined ? counted.crew.map(c => ({ kind: crewOf(ctx.data, c.tool), state: c.end === 'done' ? 'done' : 'stopped' } as const))
    : Array.from({ length: counted?.count ?? 0 }, (_, i) => ({ kind: 'home', state: stopped || i >= counted!.count - counted!.failed ? 'stopped' : 'done' } as const))
  return (
    <span data-crew aria-hidden="true" className="flex flex-none -space-x-1.25">
      {faces.map((f, i) => <HelperFace key={i} {...f} size={28} still />)}
    </span>
  )
}

/** The steps row's words for a turn with helpers (helpers.ts `helpersSettled`): "4 helpers looked into it". */
export const settledWords = (worked: string, frames: readonly HelperFrame[]): string => helpersSettled(worked, helpersOf(frames), stoppedTurn(frames))
/** The steps row's words for a turn from history, from its helper counts (StepsSummary `helpers`). */
export { helpersCounted as countedWords }
