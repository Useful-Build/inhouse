// The chat's status line while a turn is live (its words, its place and the "Quiet line" look): one line under the turn's
// newest item, never inside a bubble. Its mark says the state (status.ts): Starting's dots wait in a row, Thinking and a
// step move as one, Writing draws a short stroke; always the same muted grey, in light and dark. A step shows the logo of
// the tool it uses (any connected tool, step-data.ts `toolLogo`) in that tool's own colours. A state that lasts a while
// gets a quiet "· 20s" from 15 seconds on. When the answer's words come as the model writes them, they take the line's
// place: each block is a note of the turn's own list (Chats.tsx `liveNotes`), the element its stored part carries on in.
// Hidden from the live log: Chats.tsx announces the line's words through an sr-only status region (one update per step),
// and the stored part is announced once, whole.
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { readingTools } from '../../state/derive'
import { useCtx } from '../../state/store'
import { AgentMark } from '../../ui'
import { StepToolTile, Trace, TraceLine, TraceTitle } from '../../ui/agent'
import type { StatusLook } from './status'
import { KIND_ICON, mapLiveStepsToTraceRows } from './step-data'
import type { LiveStep } from './view'

/** The mark's one colour in every state. */
const MARK_COLOR = 'var(--foreground-3)'
/** A state shows how long it has lasted from this long on. */
export const WAITED_FROM_MS = 15_000

/** The line in a state (status.ts): never `words`, which the turn's live notes show in its place. */
export function StatusLine({ line, steps, className }: { line: Exclude<StatusLook, { kind: 'words' }>; steps?: readonly LiveStep[]; className?: string }) {
  const ctx = useCtx()
  const last = steps?.at(-1)
  // The logo only while the line says that step's words (not a notice, not a state).
  const row = line.kind === 'step' && last && last.label === line.text ? mapLiveStepsToTraceRows(ctx.data, [last], { outcome: 'running', keys: readingTools(ctx) })[0] : undefined
  return (
    <div data-thinking data-status={line.kind} aria-hidden="true" className={className}>
      <Trace className="gap-1.5">
        <div className="flex min-w-0 items-center gap-2.5">
          {line.kind === 'starting' || line.kind === 'held' ? <WaitMark /> : line.kind === 'writing' ? <PenMark /> : <AgentMark live color={MARK_COLOR} />}
          <TraceLine status="running" className="text-base">
            {/* The tool the step uses: its logo, or the neutral tool glyph when it has none; nothing for a step that uses no tool. */}
            {row?.tool != null && <StepToolTile logo={row.logo} icon={KIND_ICON.tool} size="sm" iconSize={13} />}
            <TraceTitle>{row ? row.title : line.text}</TraceTitle>
            {/* Counts from this state's start: a new state starts it again. */}
            <Waited key={`${line.kind}:${line.text}`} />
          </TraceLine>
        </div>
      </Trace>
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

/** "· 20s": how long the state has lasted, once that is 15 seconds or more. */
function Waited() {
  const [secs, setSecs] = useState<number | null>(null)
  useEffect(() => {
    const start = performance.now()
    const id = setInterval(() => {
      const ms = performance.now() - start
      if (ms >= WAITED_FROM_MS) setSecs(Math.floor(ms / 1000))
    }, 1000)
    return () => clearInterval(id)
  }, [])
  return secs === null ? null : <span data-waited="" className="flex-none text-muted-foreground tabular-nums">· {secs}s</span>
}
