// The two quiet controls around an answer: the Chain of Thought steps line above its card ("Worked for 1m 28s")
// and the Sources row at the foot of the card, built on Trace primitives from src/ui/agent. What each opens to loads on
// demand (StepsLists.tsx): at idle once the shell has painted (App.tsx), and on a header's hover or focus; a header opens
// only once it's here, so its list never shows empty and the header never changes size.
import { useState } from 'react'
import { cn } from '@/lib/utils'
import type { MessagePart, Trace as TraceData } from '../../agent/types'
import { useCtx, useUi } from '../../state/store'
import { LogoCount, LogoTile } from '../../ui'
import { TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger } from '../../ui/agent'
import { TAP } from '../../ui/fields'
import { sourcesOf, stepsShown } from './step-data'
import { workedLabel, type AgentMsg, type FoldedCard } from './bubbles'
import { listsChunk, openWhenLoaded } from './lists-chunk'
import type { TurnStep } from './view'

// A failed preload is left to the open that needs it, which loads again and says so if that fails too (openWhenLoaded).
const preload = () => { listsChunk.load().catch(() => {}) }

/** A header's open: at once when the lists are here, else once they are (never an empty list that fills in). */
function useListOpen(onToggle: (() => void) | undefined) {
  const [open, setOpen] = useState(false)
  const change = (o: boolean) => {
    if (o && listsChunk.get() === undefined) { void openWhenLoaded(listsChunk, () => { onToggle?.(); setOpen(true) }); return }
    onToggle?.()
    setOpen(o)
  }
  return [open, change] as const
}

/**
 * The finished steps, collapsed above the answer's card as Chain of Thought: "Worked for 1m 28s", how long the turn's runs
 * took (`workedMs`, from their traces, so a reload says the same; "Worked" until they are read). Opening it lists each step
 * with its tool logo or kind icon and duration; at its foot, Details (opens the trace window) and the mode that answered.
 *
 * U-02: the row shows the moment the turn ends, its steps from the ones the view saw live (`live`, never waiting for the
 * trace, so it never pops in later and moves the answer). A turn from history lists its trace's steps once that is read. With
 * notes folded (`notes`, option B) it opens to each note with the steps that followed it; a question answered or an approval
 * settled in the turn (`cards`) is a step of its own there, with how it ended.
 */
export function StepsLine({ trace, traceId, live, notes = [], cards = [], workedMs, model, onToggle }: {
  trace: TraceData | null | undefined; traceId: string; live?: readonly TurnStep[]; notes?: readonly AgentMsg[]; cards?: readonly FoldedCard[]
  workedMs: number | null | undefined; model?: string; onToggle?: () => void
}) {
  const ctx = useCtx()
  const phone = useUi(s => s.phone)
  const [open, setOpen] = useListOpen(onToggle)
  // The steps listed, live ones while the view has any (the trace adds only its meta): a turn with none, no notes and no
  // settled card has no line.
  const { n, tree } = stepsShown(ctx.data, trace, live)
  if (n === 0 && notes.length === 0 && cards.length === 0) return null
  const Lists = listsChunk.get()
  const folded = notes.length > 0 || cards.length > 0

  return (
    // The list spans the column (its rows' durations line up at the right); the trigger stays its own width.
    <TraceCollapsible data-steps data-folded={folded || undefined} open={open} onOpenChange={setOpen} className="mb-1.5 items-start *:data-[slot=trace-collapsible-content]:w-full">
      <TraceCollapsibleTrigger onPointerEnter={preload} onFocus={preload}
        className={cn('-ml-1.5 h-7 gap-1.5 pr-1 pl-1.5 text-sm hover:bg-fill-hover', phone && TAP)}>
        <span data-steps-label className="ellipsis min-w-0 tabular-nums">{workedLabel(workedMs)}</span>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="max-w-answer-measure pr-0">
        {Lists && <Lists.StepsList tree={tree} live={live} notes={notes} cards={cards} traceId={traceId} meta={model ?? ''} />}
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
  const [open, setOpen] = useListOpen(onToggle)
  const sources = sourcesOf(ctx.data, parts, trace)
  if (sources.length === 0) return null
  const tools = [...new Set(sources.flatMap(s => (s.logo === null ? [] : [s.logo])))]
  const Lists = listsChunk.get()

  return (
    <TraceCollapsible data-sources open={open} onOpenChange={setOpen} className="min-w-0 items-start">
      <TraceCollapsibleTrigger onPointerEnter={preload} onFocus={preload}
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
        {Lists && <Lists.SourcesList sources={sources} />}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}
