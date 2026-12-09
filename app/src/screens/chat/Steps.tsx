// The two quiet controls around an answer: the Chain of Thought steps line above its card ("Checked Shopify and ShipBob · 3 steps")
// and the Sources row at the foot of the card, built on Trace primitives from src/ui/agent.
import { useState } from 'react'
import { cn } from '@/lib/utils'
import type { MessagePart, Trace as TraceData } from '../../agent/types'
import { fmtDuration, type Display } from '../../lib/format'
import { display } from '../../state/display'
import { listNames } from '../../state/derive'
import { useCtx, useUi } from '../../state/store'
import { Button, Icon, LogoCount, LogoTile } from '../../ui'
import {
  StepToolTile,
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceLine,
  TraceRowMark,
  TraceTitle,
} from '../../ui/agent'
import { TAP } from '../../ui/fields'
import { KIND_ICON, mapLiveStepsToTraceRows, sourcesOf, stepRows, stepsShown, toolNames, type TraceRow } from './step-data'
import { foldLabel, noteGroups, type AgentMsg } from './bubbles'
import { AgentPart } from './Parts'
import type { TurnStep } from './view'

function StepBranch({ rows, d }: { rows: readonly TraceRow[]; d: Display }) {
  return (
    // Full-width rows, so durations line up down the column: Trace sizes a row that holds a line to its content (`w-fit`,
    // through a child selector a plain `w-full` on the row can't beat), and `cn` swaps that one class for this.
    <Trace className="gap-1.5 *:has-[>[data-slot=trace-line]]:w-full">
      {rows.map(r => {
        const ms = r.endMs !== undefined && r.startMs !== undefined ? Math.max(0, r.endMs - r.startMs) : 0
        return (
          <div key={r.id} className="flex min-w-0 flex-col gap-1.5">
            <TraceLine status={r.status === 'done' ? undefined : r.status} className="w-full gap-2.5 px-1 py-0.5 text-sm">
              <TraceRowMark logo={r.logo} icon={r.icon} tileSize="sm" iconSize={15} />
              <TraceTitle className={cn('flex-1 whitespace-normal wrap-anywhere', r.status === 'error' ? 'text-destructive' : 'text-foreground-2')}>{r.title}</TraceTitle>
              {ms > 0 && <TraceDescription>{fmtDuration(ms, d)}</TraceDescription>}
            </TraceLine>
            {r.children.length > 0 && (
              <div className="ml-2.5 border-l border-border pl-3.5">
                <StepBranch rows={r.children} d={d} />
              </div>
            )}
          </div>
        )
      })}
    </Trace>
  )
}

/**
 * The finished steps, collapsed above the answer's card as Chain of Thought. Opening it lists each step with its tool
 * logo or kind icon and duration; at its foot, Details (opens the trace window), the mode that answered and total duration.
 *
 * U-02: the row shows the moment the turn ends, its words from the steps the view saw live (`live`, never waiting for the
 * trace, so it never pops in later and moves the answer). A turn from history counts its trace once that is read. With notes
 * folded (`notes`, option B) it says "4 updates · 9 steps" and opens to each note with the steps that followed it.
 */
export function StepsLine({ trace, traceId, live, notes = [], model, onToggle }: {
  trace: TraceData | null | undefined; traceId: string; live?: readonly TurnStep[]; notes?: readonly AgentMsg[]; model?: string; onToggle?: () => void
}) {
  const ctx = useCtx()
  const phone = useUi(s => s.phone)
  const openTrace = useUi(s => s.openTrace)
  const [open, setOpen] = useState(false)
  const rows = trace ? stepRows(ctx.data, trace) : null
  // The steps listed, live ones while the view has any (the trace adds only its meta): a turn with none and no notes has no line.
  const { n, tree } = stepsShown(ctx.data, trace, live)
  // Opened with notes: each note with the live steps that followed it, when any showed live; else the notes, then the trace's.
  const byNote = live !== undefined && live.length > 0
  if (n === 0 && notes.length === 0) return null
  const names = rows ? toolNames(ctx.data, rows) : []
  const liveTree = (steps: readonly TurnStep[]) => mapLiveStepsToTraceRows(ctx.data, steps, { outcome: 'done' })
  const count = `${n} ${n === 1 ? 'step' : 'steps'}`
  const d = display()
  const meta = trace ? [model, fmtDuration(trace.durationMs, d)].filter(Boolean).join(' · ') : ''
  const folded = notes.length > 0

  return (
    // The list spans the column (its rows' durations line up at the right); the trigger stays its own width.
    <TraceCollapsible data-steps data-folded={folded || undefined} open={open} onOpenChange={o => { onToggle?.(); setOpen(o) }} className="mb-1.5 items-start *:data-[slot=trace-collapsible-content]:w-full">
      <TraceCollapsibleTrigger
        className={cn('-ml-1.5 h-7 gap-1.5 pr-1 pl-1.5 text-sm hover:bg-fill-hover', phone && TAP)}>
        {folded
          ? <><Icon name="check" size={16} className="flex-none" /><span data-steps-label className="ellipsis min-w-0 tabular-nums">{foldLabel(notes.length, n)}</span></>
          : <>
              {/* The check and "Checked" only when the run read from a tool; the count never gets cut, the tool names do. */}
              {names.length > 0 && <Icon name="check" size={16} className="flex-none" />}
              {names.length > 0 && <span className="ellipsis min-w-0">Checked {listNames(names)}</span>}
              <span className="flex-none whitespace-pre tabular-nums">{names.length > 0 ? ` · ${count}` : count}</span>
            </>}
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="max-w-answer-measure pr-0">
        {folded
          ? (
            <div data-fold-notes className="flex flex-col gap-2">
              {/* Each note with the steps it led to, as the turn went; a turn from history lists its notes, then its steps. */}
              {(byNote ? noteGroups(notes, live) : [...notes.map(note => ({ note, steps: [] as TurnStep[] })), { note: null, steps: [] as TurnStep[] }]).map((g, i) => (
                <div key={g.note?.id ?? `pre-${i}`} className="flex flex-col gap-1.5">
                  {g.note && g.note.part.type === 'text' && (
                    <div data-fold-note className="px-1 text-base leading-normal text-foreground-2 *:text-base *:leading-normal">
                      <AgentPart part={g.note.part} trace={g.note.trace} id={g.note.id} />
                    </div>
                  )}
                  {byNote
                    ? g.steps.length > 0 && <div className="ml-2.5 border-l border-border pl-3.5"><StepBranch rows={liveTree(g.steps)} d={d} /></div>
                    : g.note === null && tree.length > 0 && <StepBranch rows={tree} d={d} />}
                </div>
              ))}
            </div>
          )
          : <StepBranch rows={tree} d={d} />}
        <div className="mt-2 flex flex-wrap items-center gap-x-3">
          <Button variant="quiet" size="sm" onClick={() => openTrace(traceId)}
            className={cn('h-7 gap-0.5 rounded-md pr-1 pl-1.5 text-sm text-muted-foreground hover:bg-fill-hover hover:text-foreground hover:no-underline', phone && TAP)}>
            Details<Icon name="chevron_right" size={17} />
          </Button>
          {meta && <span data-steps-meta className="text-sm text-muted-foreground tabular-nums">{meta}</span>}
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

/**
 * The answer's sources, on shadcn's Sources pattern: one quiet pill trigger with overlapping tool logos, count and
 * chevron, opening a plain list of internal tool records (no links). No row when there are none.
 */
export function SourcesRow({ parts, trace, onToggle }: { parts: readonly MessagePart[]; trace: TraceData | null | undefined; onToggle?: () => void }) {
  const ctx = useCtx()
  const phone = useUi(s => s.phone)
  const [open, setOpen] = useState(false)
  const sources = sourcesOf(ctx.data, parts, trace)
  if (sources.length === 0) return null
  const tools = [...new Set(sources.flatMap(s => (s.logo === null ? [] : [s.logo])))]
  const d = display()

  return (
    <TraceCollapsible data-sources open={open} onOpenChange={o => { onToggle?.(); setOpen(o) }} className="min-w-0 items-start">
      <TraceCollapsibleTrigger
        className={cn('h-8 gap-2 rounded-full bg-fill py-0 pr-2 pl-1.5 text-sm hover:bg-fill-hover', phone && TAP)}>
        {tools.length > 0 && (
          <span aria-hidden="true" className="flex items-center -space-x-1.5">
            {tools.slice(0, 3).map(k => <LogoTile key={k} k={k} size="sm" round className="ring-2 ring-fill" />)}
            {tools.length > 3 && <LogoCount n={tools.length - 3} size="sm" className="ring-2 ring-fill" />}
          </span>
        )}
        <span>{sources.length} {sources.length === 1 ? 'source' : 'sources'}</span>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="w-full max-w-answer-measure">
        <Trace className="gap-1">
          <ul role="list" className="flex flex-col gap-1">
            {sources.map(s => (
              <li key={s.id} className="flex items-center gap-3 rounded-xl px-1.5 py-1.5 hover:bg-fill-hover">
                <StepToolTile logo={s.logo} icon={s.tool === null ? 'link' : KIND_ICON.tool} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground wrap-anywhere">{s.title}</div>
                  <div className="text-sm text-muted-foreground wrap-anywhere">{s.read ? `${s.toolName} · ${s.read}` : s.toolName}</div>
                </div>
                {s.ms !== undefined && <TraceDescription className="text-sm">{fmtDuration(s.ms, d)}</TraceDescription>}
              </li>
            ))}
          </ul>
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}
