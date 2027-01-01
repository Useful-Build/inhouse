// The helpers' parts of the chat's lines, outside Today's first load: the status line of a turn with helpers (LiveSteps.tsx
// loads it the first time a turn has one, showing the usual line until it's in), and the steps row's houses and words
// once the answer starts (Steps.tsx, read straight from the loaded chunk). The line: the working dots, one sentence, the
// task clock and a chevron, over a row per helper (HelperRows.tsx), open until the person closes it. Like helpers.ts it
// imports only what the lazy chat parts already share: the task clock and the kept toggle come in from the status line.
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { StepsSummary } from '../../../shared/contract/trace'
import { elapsedText } from '../../lib/format'
import { Icon } from '../../ui'
import { TraceLine, TraceTitle } from '../../ui/agent'
import { HelperFace } from './HelperFace'
import { HelperRows } from './HelperRows'
import { helpersAsked, helpersCounted, helpersOf, helpersSettled, isWorking, poseOf, stoppedTurn, type HelperPose } from './helpers'
import { lineUp } from './line-up'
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
        <Icon name="expand_more" size={18} className={cn('flex-none text-muted-foreground transition-transform motion-reduce:transition-none', !open && '-rotate-90')} />
      </button>
      {open && <HelperRows id={rows} helpers={helpers} className="mt-2" />}
    </div>
  )
}

/**
 * The steps row's houses, lined up and still, in place of its dots. A turn from history has its summary's `crew`; one from
 * a server that sent only counts shows one for each, the ones that didn't finish last.
 */
export function CrewStack({ frames, counted, stopped }: { frames: readonly HelperFrame[]; counted: StepsSummary['helpers']; stopped: boolean }) {
  const stack = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => lineUp(stack.current!), [])
  const houses: { id?: string; state: HelperPose }[] = frames.length > 0 ? helpersOf(frames).map(h => ({ id: h.id, state: poseOf(h) }))
    : counted?.crew !== undefined ? counted.crew.map(c => ({ state: c.end === 'done' ? 'done' : 'stopped' }))
    : Array.from({ length: counted?.count ?? 0 }, (_, i) => ({ state: stopped || i >= counted!.count - counted!.failed ? 'stopped' : 'done' }))
  return (
    <span ref={stack} data-crew aria-hidden="true" className="flex flex-none gap-0.75">
      {houses.map((h, i) => <HelperFace key={i} {...h} still />)}
    </span>
  )
}

/**
 * The steps row's words for a turn with helpers: "4 helpers looked into it" and, once known, how long the turn took. Its
 * helpers are the ones this tab saw (`frames`), else its summary's counts.
 */
export function SettledWords({ frames, counted, stopped, worked, workedMs }: {
  frames: readonly HelperFrame[]; counted: StepsSummary['helpers']; stopped: boolean; worked: string; workedMs: number | null | undefined
}) {
  const words = frames.length > 0 ? helpersSettled(worked, helpersOf(frames), stoppedTurn(frames)) : helpersCounted(worked, counted, stopped)
  return (
    <>
      <span data-steps-label className="ellipsis min-w-0 text-md font-medium text-foreground">{words}</span>
      {workedMs != null && <span className="flex-none text-sm text-muted-foreground tabular-nums">{elapsedText(Math.max(1000, workedMs))}</span>}
    </>
  )
}
