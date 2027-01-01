// The chat's status line while a turn is live (its words, its place and the "Quiet line" look): one line under the turn's
// newest item, never inside a bubble. Its dots say the state (WorkDots.tsx): each state, and each kind of step, has its own
// move, always in the same muted grey, in light and dark. New words roll up into the old ones' place. A step shows the logo
// of the tool it uses (any connected tool, step-data.ts `toolLogo`) in that tool's own colours. A quiet "· 12s" says how long
// the task has run (task-clock.ts), from its first second to its end, through every state and card. When the answer's words come as the model writes them, they take the line's
// place: each block is a note of the turn's own list (Chats.tsx `liveNotes`), the element its stored part carries on in.
// Hidden from the live log: Chats.tsx announces the line's words through an sr-only status region (one update per step),
// and the stored part is announced once, whole.
// Once the turn has a helper the line says how they're getting on, over a row per helper (HelpersLine.tsx, loaded the first
// time a helper starts: the usual line shows until it's in), until the answer's words come.
import { Suspense, useEffect, useState } from 'react'
import { useChunk } from '@/lib/lazy-route'
import { cn } from '@/lib/utils'
import { readingTools } from '../../state/derive'
import { useCtx } from '../../state/store'
import { StepToolTile, Trace, TraceLine, TraceTitle } from '../../ui/agent'
import { useKeptOpen } from '../../ui/agent/view-memory'
import { HelpersLine } from './helpers-part'
import { helpersTurn, type StatusLook } from './status'
import { elapsedText } from '../../lib/format'
import { KIND_ICON, mapLiveStepsToTraceRows, moveOf, stepLater } from './step-data'
import type { HelperFrame, LiveStep } from './view'
import { useChanges, WorkDots } from './WorkDots'

/**
 * The line in a state (status.ts): never `words`, which the turn's live notes show in its place. `start`: when the task
 * started (task-clock.ts), null when none runs. `frames`: the live turn's helper frames (`turnId`): once it has a helper
 * and the line says the run's own state (not a notice, a wait or Starting), the line is the helpers' (status.ts `helpersTurn`).
 * `onToggle` runs before it opens or closes (the thread keeps the reader's place).
 */
export function StatusLine({ line, start, steps, count = null, frames, turnId, onToggle, className }: {
  line: Exclude<StatusLook, { kind: 'words' }>; start: number | null; steps?: readonly LiveStep[]
  /** How far the step's pictures are ("2 of 4 ready"), at the line's end. */
  count?: string | null
  frames?: readonly HelperFrame[]; turnId?: string; onToggle?: () => void; className?: string
}) {
  // The rows start open, so what's remembered is that the person closed them.
  const closed = useKeptOpen(`helpers-closed:${turnId}`)
  const state = <StateLine line={line} start={start} steps={steps} count={count} className={className} />
  return frames?.some(f => f.ev.type === 'helper.started') && helpersTurn(line)
    ? <Suspense fallback={state}><HelpersLine frames={frames} state={state} writing={line.kind === 'writing'} clock={start !== null && <Elapsed start={start} bare />} closed={closed} onToggle={onToggle} className={className} /></Suspense>
    : state
}

function StateLine({ line, start, steps, count, className }: { line: Exclude<StatusLook, { kind: 'words' }>; start: number | null; steps?: readonly LiveStep[]; count: string | null; className?: string }) {
  const ctx = useCtx()
  useChunk(stepLater)
  const last = steps?.at(-1)
  // The step the line says now: none under a notice or a state, or for a job's own line, which no tool is behind.
  const step = line.kind === 'step' && last?.label === line.text ? last : undefined
  const row = step && mapLiveStepsToTraceRows(ctx.data, [step], { outcome: 'running', keys: readingTools(ctx) })[0]
  const words = row ? row.title : line.text
  const { n, was } = useChanges(words)
  return (
    <div data-thinking data-status={line.kind} aria-hidden="true" className={className}>
      {/* The line takes the column's width, so the old words have room to leave in when the new ones are shorter. */}
      <Trace className="gap-1.5 *:has-[>[data-slot=trace-line]]:w-full">
        <div className="flex min-w-0 items-center gap-2.5">
          <WorkDots state={line.kind !== 'step' ? line.kind : step ? moveOf(step.tool) : 'thinking'} />
          <TraceLine status="running" className="flex-1 text-md">
            {/* The tool the step uses: its logo, or the neutral tool glyph when it has none; nothing for a step that uses no tool. */}
            {row?.tool != null && <StepToolTile logo={row.logo} icon={KIND_ICON.tool} size="sm" iconSize={13} />}
            <span className="relative flex min-w-0 flex-1 items-center gap-2">
              {/* The old words, drawn by CSS: they're only on their way out, so nothing finds or reads them twice. */}
              {was !== null && <i key={`was-${n}`} data-was={was} className="words-out" />}
              <TraceTitle key={n} data-rolled={n > 0 || undefined} className="shimmer-text font-medium">{words}</TraceTitle>
              {/* The task's time: the same clock through every state, so a new state never starts it again. */}
              {start !== null && <Elapsed start={start} />}
              {count !== null && <span data-count="" className="ml-auto flex-none text-sm text-muted-foreground tabular-nums">{count}</span>}
            </span>
          </TraceLine>
        </div>
      </Trace>
    </div>
  )
}

/** "· 12s" (`bare`: "12s"): how long the task has run, from its first whole second, ticking on each second of it. */
function Elapsed({ start, bare = false }: { start: number; bare?: boolean }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let id: ReturnType<typeof setTimeout>
    const tick = () => {
      const at = Date.now()
      setNow(at)
      id = setTimeout(tick, 1000 - ((at - start) % 1000))
    }
    // At once: on a busy page a second can pass between the draw and this effect, and the timer would aim past it.
    tick()
    return () => clearTimeout(id)
  }, [start])
  const ms = Math.max(0, now - start)
  return ms < 1000 ? null : <span data-elapsed="" className={cn('flex-none text-muted-foreground tabular-nums', bare && 'text-sm')}>{bare ? '' : '· '}{elapsedText(ms)}</span>
}
