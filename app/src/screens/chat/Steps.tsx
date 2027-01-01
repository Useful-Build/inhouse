// The two quiet controls around an answer: the Chain of Thought steps line above its card ("Worked for 1m 28s")
// and the Sources row at the foot of the card, built on Trace primitives from src/ui/agent. What each opens to loads on
// demand (StepsLists.tsx): at idle once the shell has painted (App.tsx), and on a header's hover or focus; a header opens
// only once it's here, so its list never shows empty and the header never changes size. A trace not read yet is read on
// the same hover or focus, and on the press, so the open that needs it rarely waits.
import { useEffect, useEffectEvent, useState } from 'react'
import { useChunk } from '@/lib/lazy-route'
import { cn } from '@/lib/utils'
import type { MessagePart, StepsSummary, Trace as TraceData } from '../../agent/types'
import { useCtx, useUi } from '../../state/store'
import { LogoCount, LogoTile } from '../../ui'
import { TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger } from '../../ui/agent'
import { TAP } from '../../ui/fields'
import { sourcesOf, stepLater, stepsShown } from './step-data'
import { workedLabel, type AgentMsg, type FoldedCard } from './bubbles'
import { listsChunk, openWhenLoaded } from './lists-chunk'
import { loadTrace, traceOf } from './traces'
import { useKeptOpen } from '../../ui/agent/view-memory'
import type { HelperFrame, TurnStep } from './view'
import { useHelpersChunk } from './helpers-part'
import { WorkDots } from './WorkDots'
import { stepsSummaryOf } from '../../../shared/steps-summary'

// A failed preload is left to the open that needs it, which loads again and says so if that fails too (openWhenLoaded).
// `traceId`: the trace the list is drawn from when it isn't read yet ('' when there's none to read), asked for once.
const preload = (traceId: string) => () => {
  listsChunk.load().catch(() => {})
  if (traceId) traceOf(traceId)
}

/**
 * A header's open: at once when the lists are here, else once they are (never an empty list that fills in). `traceId`:
 * the trace the list is drawn from when it isn't read yet ('' when there's none to read; a stored answer's row shows from
 * its summary): read first, so the list never shows without its steps (a failed read says so and opens nothing, as a
 * failed load does: in `failed` when given, else a toast). `keep` names it in its chat: open as the chat comes back when
 * the reader left it open and what it lists is here, since opening it later would move the rows under the reader's place
 * (view-memory.ts). `fresh`: its turn ended in front of the reader. A turn resumed after a question has no row while it
 * runs, then one with a new trace to read, so a row left open before opens again as soon as that is here.
 */
function useListOpen(onToggle: (() => void) | undefined, traceId: string, keep: string, failed?: () => void, fresh = false) {
  const kept = useKeptOpen(keep)
  const [open, setOpen] = useState(() => kept.was && listsChunk.get() !== undefined && !traceId)
  const reopen = useEffectEvent((isHere: () => boolean) => {
    if (!fresh || !kept.was || open) return
    void openWhenLoaded(listsChunk, () => { if (isHere() && kept.now()) { onToggle?.(); setOpen(true) } }, traceId ? loadTrace(traceId) : undefined, failed)
  })
  // Once, as the row is drawn: later opens are the reader's.
  useEffect(() => {
    let here = true
    reopen(() => here)
    return () => { here = false }
  }, [])
  const change = (o: boolean) => {
    if (o && (listsChunk.get() === undefined || traceId)) {
      void openWhenLoaded(listsChunk, () => { onToggle?.(); setOpen(true); kept.keep(true) }, traceId ? loadTrace(traceId) : undefined, failed)
      return
    }
    onToggle?.()
    setOpen(o)
    kept.keep(o)
  }
  return [open, change] as const
}

/**
 * The finished steps, collapsed above the answer's card as Chain of Thought: "Worked for 1m 28s", how long the turn's runs
 * took (`workedMs`, from their summaries or traces, so a reload says the same; "Worked" until they are known). Opening it
 * lists each step with its tool logo or kind icon and duration; at its foot, Details (opens the trace window) and the mode
 * that answered.
 *
 * The row shows the moment the turn ends, its steps from the ones the view saw live (`live`, never waiting for the
 * trace, so it never pops in later and moves the answer). One the view saw end `done` with none live (`ended`: a plain
 * answer) ran the model, a step of its own, so its row shows then too, "Worked" until the trace says for how long. A turn
 * from history shows from its stored summary (`summary`)
 * in the chat's first frame, and its trace is read when the row is hovered, pressed or opened. A read that fails leaves
 * the row as it was, with "Couldn't load the steps." and Retry beside it. With notes folded (`notes`, option B) it opens to
 * each note with the steps that followed it; a question answered or an approval settled in the turn (`cards`) is a step
 * of its own there, with how it ended. The helpers the view saw the turn start (its helper frames, `frames`; for a turn
 * from history, its summary's helper counts and its trace's helpers) join the row's
 * words ("3 helpers looked into it", "Stopped · 3 helpers" on a stopped turn), stand before them as their houses, and
 * open first, in their final states. Their row comes before the turn ends: as the answer's words start (Chats.tsx `helpersFold`).
 *
 * Before the words, the working line's dots as they end (WorkDots.tsx): a check, or low with an amber one for a turn that
 * stopped or failed (`cut` when this view saw it, its summary's outcome when not). They move once, as the turn ends in front of
 * the reader (`fresh`); a turn from history, or a row drawn again (back from another chat, or scrolled far off), shows
 * their last frame.
 */
export function StepsLine({ trace, traceId, summary, live, ended = false, cut = false, fresh = false, notes = [], cards = [], frames = [], workedMs, model, keep, onToggle }: {
  trace: TraceData | null | undefined; traceId: string; summary?: StepsSummary; live?: readonly TurnStep[]; ended?: boolean; cut?: boolean; fresh?: boolean; notes?: readonly AgentMsg[]; cards?: readonly FoldedCard[]
  frames?: readonly HelperFrame[]
  workedMs: number | null | undefined; model?: string
  /** Its name in its chat, for coming back to it open (useListOpen). */
  keep: string
  onToggle?: () => void
}) {
  const ctx = useCtx()
  const phone = useUi(s => s.phone)
  // A turn from history (no frames) says its helpers from its summary, or its trace once read when it has no summary.
  const fromHistory = frames.length > 0 ? undefined : summary !== undefined ? summary : trace ? stepsSummaryOf(trace) : undefined
  const counted = fromHistory?.helpers
  const stopped = fromHistory?.outcome === 'stopped' || fromHistory?.outcome === 'interrupted' || fromHistory?.outcome === 'cancelled'
  const helpers = useHelpersChunk(frames.length > 0 || counted !== undefined)
  useChunk(stepLater)
  // Not read yet, or the read of a turn drawn before it (summarised or `ended`) failed (`null`): the row stays as drawn.
  const unread = !live?.length && (trace === undefined || (trace === null && (summary !== undefined || ended)))
  const [failed, setFailed] = useState(false)
  const [open, openList] = useListOpen(onToggle, unread ? traceId : '', keep, () => setFailed(true), fresh)
  const setOpen = (o: boolean) => { setFailed(false); openList(o) }
  const { was: dotsEnded, keep: keepDotsEnded } = useKeptOpen(`dots:${keep}`)
  useEffect(() => { if (fresh) keepDotsEnded(true) })
  const retry = () => setOpen(true)
  const warm = preload(unread ? traceId : '')
  // The steps listed, live ones while the view has any (the trace adds only its meta), else the trace's, else as many as
  // the summary counts until the trace is read: a turn with none, no notes and no settled card has no line. An `ended`
  // turn keeps its row whatever its trace says: drawn at the turn's end, it never leaves and moves the answer back up.
  const { n: shown, tree } = stepsShown(ctx.data, trace, live)
  // A stored turn with no summary (route 24 gives none past its page's reach, or for a turn not stored yet) is drawn as
  // one with steps until its trace says how many: nearly every turn has some, so its row doesn't come in late and push
  // the rows above; a trace with none (or none at all) takes it away.
  const n = unread ? summary?.count ?? (live === undefined ? 1 : 0) : shown
  if (n === 0 && !ended && notes.length === 0 && cards.length === 0) return null
  const Lists = listsChunk.get()
  const folded = notes.length > 0 || cards.length > 0

  return (
    // The list spans the column (its rows' durations line up at the right); the trigger stays its own width.
    <TraceCollapsible data-steps data-folded={folded || undefined} open={open} onOpenChange={setOpen} className="mb-1.5 items-start *:data-[slot=trace-collapsible-content]:w-full">
      <TraceCollapsibleTrigger onPointerEnter={warm} onPointerDown={warm} onFocus={warm}
        className={cn('-ml-1.5 h-7 gap-2.5 pr-1 pl-1.5 text-base hover:bg-fill-hover', phone && TAP)}>
        {/* A turn with helpers shows them and says so, from the helper chunk (helpers-part.ts). */}
        {helpers && (frames.length > 0 || counted !== undefined)
          ? (
            <>
              <helpers.CrewStack frames={frames} counted={counted} stopped={stopped} />
              <helpers.SettledWords frames={frames} counted={counted} stopped={stopped} worked={workedLabel(workedMs)} workedMs={workedMs} />
            </>
          )
          : (
            <>
              <WorkDots state={cut || stopped || fromHistory?.outcome === 'failed' ? 'stopped' : 'done'} still={!fresh || dotsEnded} />
              <span data-steps-label className="ellipsis min-w-0 tabular-nums">{workedLabel(workedMs)}</span>
            </>
          )}
      </TraceCollapsibleTrigger>
      {/* Under the trigger, which stays the row's first child (the specs and the trace's layout find it there). */}
      {failed && unread && (
        <span role="alert" data-steps-failed className="flex min-w-0 max-w-full items-center gap-3 text-sm text-foreground-2">
          <span className="ellipsis min-w-0">Couldn't load the steps.</span>
          <button type="button" className={cn('rounded-xs font-medium text-foreground focus-visible:-outline-offset-2', phone && TAP)} onClick={retry}>Retry</button>
        </span>
      )}
      <TraceCollapsibleContent className="max-w-answer-measure pr-0">
        {Lists && <Lists.StepsList tree={tree} live={live} notes={notes} cards={cards} frames={frames} trace={trace} traceId={traceId} meta={model ?? ''} />}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

/**
 * The answer's sources, on shadcn's Sources pattern: one quiet pill trigger with overlapping tool logos, count and
 * chevron, opening a plain list of internal tool records (no links). No row when there are none. The trigger is drawn
 * from the answer's tables alone, so it is final before the trace is read.
 */
export function SourcesRow({ parts, trace, traceId, keep, onToggle }: { parts: readonly MessagePart[]; trace: TraceData | null | undefined; traceId: string; keep: string; onToggle?: () => void }) {
  const ctx = useCtx()
  const phone = useUi(s => s.phone)
  // Each source's read and its time come from the trace: read before the list opens.
  const [open, setOpen] = useListOpen(onToggle, trace === undefined ? traceId : '', keep)
  const warm = preload(trace === undefined ? traceId : '')
  const sources = sourcesOf(ctx.data, parts, trace)
  if (sources.length === 0) return null
  const tools = [...new Set(sources.flatMap(s => (s.logo === null ? [] : [s.logo])))]
  const Lists = listsChunk.get()

  return (
    <TraceCollapsible data-sources open={open} onOpenChange={setOpen} className="min-w-0 items-start">
      <TraceCollapsibleTrigger onPointerEnter={warm} onPointerDown={warm} onFocus={warm}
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
