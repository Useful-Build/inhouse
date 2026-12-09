// The chat's status line while a turn is live (U-01 words, U-02 place): one line under the turn's newest item, never inside a
// bubble. The moving mark, the logo of the tool the newest step uses (any connected tool, step-data.ts `toolLogo`), and the
// line's words (statusText: a step's label, a notice that holds the turn back, else "Thinking…"), shimmering. Hidden from the live log: Chats.tsx announces
// the same words through an sr-only status region, so a screen reader hears one update per step.
import { readingTools } from '../../state/derive'
import { useCtx } from '../../state/store'
import { AgentMark } from '../../ui'
import { StepToolTile, Trace, TraceLine, TraceTitle } from '../../ui/agent'
import { KIND_ICON, mapLiveStepsToTraceRows } from './step-data'
import type { LiveStep } from './view'

export function StatusLine({ text, steps, className }: { text: string; steps?: readonly LiveStep[]; className?: string }) {
  const ctx = useCtx()
  const last = steps?.at(-1)
  // The logo only while the line says that step's words (not a notice, not "Thinking…").
  const row = last && last.label === text ? mapLiveStepsToTraceRows(ctx.data, [last], { outcome: 'running', keys: readingTools(ctx) })[0] : undefined
  return (
    <div data-thinking aria-hidden="true" className={className}>
      <Trace className="gap-1.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <AgentMark live />
          <TraceLine status="running" className="text-base">
            {/* The tool the step uses: its logo, or the neutral tool glyph when it has none; nothing for a step that uses no tool. */}
            {row?.tool != null && <StepToolTile logo={row.logo} icon={KIND_ICON.tool} size="sm" iconSize={13} />}
            <TraceTitle>{row ? row.title : text}</TraceTitle>
          </TraceLine>
        </div>
      </Trace>
    </div>
  )
}
