// The step ladder (Stage 1 M4-U1, Wasim's pick): the whole road, address, sign in, review the tools, connected, at every step
// of the flow. A finished step folds to a line with what was done; the current step holds its work; the rest wait, quiet.
import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Icon } from '../../../ui'
import type { StepId } from './flow'

export type StepState = 'done' | 'now' | 'todo'

const DOT = 'flex size-6 flex-none items-center justify-center rounded-full border-2 text-xs font-strong tabular-nums'
const DOT_LOOK: Record<StepState, string> = {
  done: 'border-primary bg-primary text-primary-foreground',
  now: 'border-foreground text-foreground',
  todo: 'border-border-strong text-muted-foreground',
}

/** One rung. `summary` is the line a finished step leaves; `aside` sits at its right (Change); `children` is the current step's work. */
export function Step({ id, n, state, title, summary, aside, children }: {
  id: StepId; n: number; state: StepState; title: string; summary?: ReactNode; aside?: ReactNode; children?: ReactNode
}) {
  // A step that becomes the current one after the page is open takes focus on its heading, so a keyboard or a screen reader follows
  // the flow; on first open (a link, a return) nothing is taken.
  const heading = useRef<HTMLHeadingElement>(null)
  const was = useRef<StepState | null>(null)
  useEffect(() => {
    if (state === 'now' && was.current !== null && was.current !== 'now') heading.current?.focus({ preventScroll: true })
    was.current = state
  }, [state])
  return (
    <li data-step={id} data-state={state} aria-current={state === 'now' ? 'step' : undefined} className="flex gap-3.5 border-b border-divider py-4 last:border-b-0">
      <span className={cn(DOT, DOT_LOOK[state])} aria-hidden="true">{state === 'done' ? <Icon name="check" size={14} weight={500} /> : n}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 ref={heading} tabIndex={-1} className={cn('min-w-0 flex-1 text-base outline-none', state === 'todo' ? 'font-normal text-muted-foreground' : state === 'now' ? 'font-semibold' : 'font-strong')}>
            <span className="sr-only">{`Step ${n}, ${state === 'done' ? 'done' : state === 'now' ? 'now' : 'next'}: `}</span>{title}
          </h2>
          {aside}
        </div>
        {summary !== undefined && state === 'done' && <div className="mt-0.5 text-sm text-pretty wrap-anywhere text-muted-foreground">{summary}</div>}
        {state === 'now' && children}
      </div>
    </li>
  )
}

/** The ladder's card. */
export function Ladder({ children }: { children: ReactNode }) {
  return <ol aria-label="Steps to connect the tool" className="mt-6 m-0 list-none rounded-2xl border border-border bg-card px-5.5 py-1.5">{children}</ol>
}
