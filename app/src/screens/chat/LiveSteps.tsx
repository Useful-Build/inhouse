// The chat's status line while a turn is live (U-01 words, U-02 place): one line under the turn's newest item, never inside a
// bubble. The moving mark, the logo of the connector the newest step uses, and the line's words (statusText: a step's
// label, a notice that holds the turn back, else "Thinking…"), shimmering. Hidden from the live log: Chats.tsx announces
// the same words through an sr-only status region, so a screen reader hears one update per step.
// Never the browser's scroll anchor: everything a live turn adds goes in above it, so a view held on it (the reader at the
// end with no question pinned, as after a Retry) would be pulled down by every note, step and line of words.
import { cn } from '@/lib/utils'
import { readingTools } from '../../state/derive'
import { useCtx } from '../../state/store'
import { AgentMark, LogoTile } from '../../ui'
import { Trace, TraceLine, TraceTitle } from '../../ui/agent'
import { mapLiveStepsToTraceRows } from './step-data'
import type { LiveStep } from './view'

export function StatusLine({ text, steps, className }: { text: string; steps?: readonly LiveStep[]; className?: string }) {
  const ctx = useCtx()
  const last = steps?.at(-1)
  // The logo only while the line says that step's words (not a notice, not "Thinking…").
  const row = last && last.label === text ? mapLiveStepsToTraceRows(ctx.data, [last], { outcome: 'running', keys: readingTools(ctx) })[0] : undefined
  return (
    <div data-thinking aria-hidden="true" className={cn('no-scroll-anchor', className)}>
      <Trace className="gap-1.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <AgentMark live />
          <TraceLine status="running" className="text-base">
            {row?.tool != null && <LogoTile k={row.tool} size="sm" round />}
            <TraceTitle>{row ? row.title : text}</TraceTitle>
          </TraceLine>
        </div>
      </Trace>
    </div>
  )
}
