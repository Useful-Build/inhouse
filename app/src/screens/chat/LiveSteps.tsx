// The chat's status line while a turn is live (its words, its place and the "Quiet line" look): one line under the turn's
// newest item, never inside a bubble. Its mark says the state (status.ts): Starting's dots wait in a row, Thinking and a
// step move as one, Writing draws a short stroke; always the same muted grey, in light and dark. A step shows the logo of
// the tool it uses (any connected tool, step-data.ts `toolLogo`) in that tool's own colours. A quiet "· 12s" says how long
// the task has run (task-clock.ts), from its first second to its end, through every state and card. When the answer's words come as the model writes them, they take the line's
// place: each block is a note of the turn's own list (Chats.tsx `liveNotes`), the element its stored part carries on in.
// Hidden from the live log: Chats.tsx announces the line's words through an sr-only status region (one update per step),
// and the stored part is announced once, whole.
// While a helper works the line names the turn's helpers and opens to a row per helper (HelperRows.tsx), its own toggle.
import { useEffect, useId, useState } from 'react'
import { cn } from '@/lib/utils'
import { readingTools } from '../../state/derive'
import { useCtx } from '../../state/store'
import { AgentMark, Icon } from '../../ui'
import { StepToolTile, Trace, TraceLine, TraceTitle } from '../../ui/agent'
import { useKeptOpen } from '../../ui/agent/view-memory'
import { HelperRows } from './HelperRows'
import { helpersNamed, helpersWorking, isWorking } from './helpers'
import type { StatusLook } from './status'
import { elapsedText } from './task-clock'
import { KIND_ICON, mapLiveStepsToTraceRows } from './step-data'
import type { HelperInfo, LiveStep } from './view'

/** The mark's one colour in every state. */
const MARK_COLOR = 'var(--foreground-3)'

/**
 * The line in a state (status.ts): never `words`, which the turn's live notes show in its place. `start`: when the task
 * started (task-clock.ts), null when none runs. `helpers`: the live turn's (`turnId`): while one works and the line says
 * the run's own state (not a notice, a wait or Starting), the line is theirs. `onToggle` runs before it opens or closes
 * (the thread keeps the reader's place).
 */
export function StatusLine({ line, start, steps, helpers, turnId, onToggle, className }: {
  line: Exclude<StatusLook, { kind: 'words' }>; start: number | null; steps?: readonly LiveStep[]
  helpers?: readonly HelperInfo[]; turnId?: string; onToggle?: () => void; className?: string
}) {
  if (helpers !== undefined && turnId !== undefined && helpers.some(isWorking) && (line.kind === 'thinking' || line.kind === 'step' || line.kind === 'writing')) {
    return <HelpersLine helpers={helpers} turnId={turnId} start={start} onToggle={onToggle} className={className} />
  }
  return <StateLine line={line} start={start} steps={steps} className={className} />
}

function StateLine({ line, start, steps, className }: { line: Exclude<StatusLook, { kind: 'words' }>; start: number | null; steps?: readonly LiveStep[]; className?: string }) {
  const ctx = useCtx()
  const last = steps?.at(-1)
  // The logo only while the line says that step's words (not a notice, not a state).
  const row = line.kind === 'step' && last && last.label === line.text ? mapLiveStepsToTraceRows(ctx.data, [last], { outcome: 'running', keys: readingTools(ctx) })[0] : undefined
  return (
    <div data-thinking data-status={line.kind} aria-hidden="true" className={className}>
      <Trace className="gap-1.5">
        <div className="flex min-w-0 items-center gap-2.5">
          {line.kind === 'starting' || line.kind === 'held' || line.kind === 'waiting' ? <WaitMark /> : line.kind === 'writing' ? <PenMark /> : <AgentMark live color={MARK_COLOR} />}
          <TraceLine status="running" className="text-base">
            {/* The tool the step uses: its logo, or the neutral tool glyph when it has none; nothing for a step that uses no tool. */}
            {row?.tool != null && <StepToolTile logo={row.logo} icon={KIND_ICON.tool} size="sm" iconSize={13} />}
            <TraceTitle>{row ? row.title : line.text}</TraceTitle>
            {/* The task's time: the same clock through every state, so a new state never starts it again. */}
            {start !== null && <Elapsed start={start} />}
          </TraceLine>
        </div>
      </Trace>
    </div>
  )
}

/**
 * The line while a helper works: the moving mark, the helpers' names (closed, the default) or how many still work (open),
 * the task clock and a chevron; open, a row per helper under the words. One toggle, kept open across the line's remounts
 * in the turn. Off the log's live reading (`aria-live="off"`): the sr-only status says each step once, and the rows'
 * seconds would be read out every second.
 */
function HelpersLine({ helpers, turnId, start, onToggle, className }: { helpers: readonly HelperInfo[]; turnId: string; start: number | null; onToggle?: () => void; className?: string }) {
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

/** Starting (and a notice that holds the turn): the three dots wait in a row, breathing in turn. */
function WaitMark() {
  // The delay inline: the animation utility's shorthand would reset a class's delay.
  const dot = (at: string, delay: string) => (
    <i className={cn('absolute agent-wait-dot rounded-full bg-current opacity-35 animate-mark-breathe motion-reduce:animate-none motion-reduce:opacity-100', at)} style={{ animationDelay: delay }} />
  )
  return (
    <span aria-hidden="true" data-mark="wait" className="relative inline-block size-6 flex-none" style={{ color: MARK_COLOR }}>
      {dot('agent-wait-dot-1', '0s')}
      {dot('agent-wait-dot-2', '.2s')}
      {dot('agent-wait-dot-3', '.4s')}
    </span>
  )
}

/** Writing: the dots settle into a short stroke that draws itself. */
function PenMark() {
  return (
    <span aria-hidden="true" data-mark="pen" className="relative inline-block size-6 flex-none" style={{ color: MARK_COLOR }}>
      <i className="absolute agent-pen rounded-full bg-current animate-mark-pen motion-reduce:animate-none" />
    </span>
  )
}

/** "· 12s": how long the task has run, from its first whole second, ticking on each second of it. */
function Elapsed({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let id: ReturnType<typeof setTimeout>
    const tick = () => {
      const at = Date.now()
      setNow(at)
      id = setTimeout(tick, 1000 - ((at - start) % 1000))
    }
    id = setTimeout(tick, 1000 - ((Date.now() - start) % 1000))
    return () => clearTimeout(id)
  }, [start])
  const ms = Math.max(0, now - start)
  return ms < 1000 ? null : <span data-elapsed="" className="flex-none text-muted-foreground tabular-nums">· {elapsedText(ms)}</span>
}
