// What the steps line and the sources row open to: the finished steps (each in past tense with its tool's logo or a check, and how
// long it took, notes folded in when there are any, a question answered or an approval settled as steps of their own,
// Details at the foot) and the answer's sources. Loaded on demand, outside
// Today's first load (scripts/check-bundle.mjs): Steps.tsx keeps the two headers, preloads this at idle and on a header's
// hover or focus, and opens a header only once it's here, so a list never shows empty or changes the header's size.
import { useChunk } from '@/lib/lazy-route'
import { cn } from '@/lib/utils'
import { fmtDuration, type Display } from '../../lib/format'
import { display } from '../../state/display'
import { useCtx, useUi } from '../../state/store'
import { Button, Icon } from '../../ui'
import { StepToolTile, Trace, TraceDescription, TraceLine, TraceRowMark, TraceTitle } from '../../ui/agent'
import { TAP } from '../../ui/fields'
import { KIND_ICON, mapLiveStepsToTraceRows, splitStep, stepLater, workSteps, type Source, type TraceRow } from './step-data'
import { noteGroups, rowNotesOf, type AgentMsg, type FoldedCard } from './bubbles'
import { AgentPart } from './Parts'
import { foldRepeats } from './lists-data'
import { pastWords } from './past-words'
import { CardSteps } from './CardSteps'
import type { HelperFrame, TurnStep } from './view'
import type { Trace as TraceData } from '../../agent/types'
import { HelperRows } from './HelperRows'
import { helpersOf, helpersOfTrace } from './helpers'

// A longer note is likely a finding, not a word about the code: it stays readable here.
const CODE_NOTE_MAX = 120

function StepBranch({ rows, d }: { rows: readonly TraceRow[]; d: Display }) {
  return (
    // Full-width rows, so durations line up down the column: Trace sizes a row that holds a line to its content (`w-fit`,
    // through a child selector a plain `w-full` on the row can't beat), and `cn` swaps that one class for this.
    <Trace className="gap-1.5 *:has-[>[data-slot=trace-line]]:w-full">
      {foldRepeats(rows).map(r => {
        const ms = r.endMs !== undefined && r.startMs !== undefined ? Math.max(0, r.endMs - r.startMs) : 0
        return (
          <div key={r.id} className="flex min-w-0 flex-col gap-1.5">
            <TraceLine status={r.status === 'done' ? undefined : r.status} className="w-full gap-2.5 px-1 py-0.5 text-sm">
              <TraceRowMark logo={r.logo} icon={r.status === 'done' ? 'check' : r.icon} tileSize="sm" iconSize={15} className={cn(r.status === 'done' && r.logo === null && 'text-success')} />
              <TraceTitle className={cn('flex-1 whitespace-normal wrap-anywhere', r.status === 'error' ? 'text-destructive' : 'text-foreground-2')}>{r.status === 'done' && splitStep(r.label).tool === null ? pastWords(r.title) : r.title}</TraceTitle>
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
 * The steps line's list: each step, or with notes folded (option B) each note with the live steps that followed it when any
 * showed live, else the notes and then the trace's steps; each settled card after the steps it followed (CardSteps.tsx);
 * Details (opens the trace window) and the mode that answered. The turn's helpers come first, in their final states.
 * A short note about the agent's code (`rowNotesOf`) is left out, since its code step says what happened; its steps and cards
 * stay. Only live steps tie a note to a step, so a turn from history shows every note.
 */
export function StepsList({ tree, live, notes, cards, frames, trace, traceId, meta }: {
  tree: readonly TraceRow[]; live: readonly TurnStep[] | undefined; notes: readonly AgentMsg[]; cards: readonly FoldedCard[]; frames: readonly HelperFrame[]
  trace: TraceData | null | undefined; traceId: string; meta: string
}) {
  const ctx = useCtx()
  useChunk(stepLater)
  const phone = useUi(s => s.phone)
  const openTrace = useUi(s => s.openTrace)
  const d = display()
  const byNote = live !== undefined && live.length > 0
  // The view's frames while this tab saw the turn; a turn from history, its saved trace's.
  const helpers = frames.length > 0 ? helpersOf(frames) : trace ? helpersOfTrace(trace) : []
  const codeNotes = new Set(rowNotesOf(notes, live ?? [], traceId).notes.filter(m => m.part.type === 'text' && m.part.text.length <= CODE_NOTE_MAX))
  const liveTree = (steps: readonly TurnStep[]) => mapLiveStepsToTraceRows(ctx.data, steps, { outcome: 'done' })
  return (
    <>
      {helpers.length > 0 && <HelperRows helpers={helpers} className="mb-3 px-1" />}
      {notes.length > 0
        ? (
          <div data-fold-notes className="flex flex-col gap-2">
            {/* Each note with the steps it led to, as the turn went; a turn from history lists its notes, then its steps. */}
            {noteGroups(notes, byNote ? workSteps(live, trace) : [], cards).map((g, i) => (
              <div key={g.note?.id ?? `pre-${i}`} className="flex flex-col gap-1.5">
                {g.note && g.note.part.type === 'text' && !codeNotes.has(g.note) && (
                  <div data-fold-note className="px-1 text-base leading-normal text-foreground-2 *:text-base *:leading-normal">
                    <AgentPart part={g.note.part} trace={g.note.trace} id={g.note.id} />
                  </div>
                )}
                {g.steps.length > 0 && <div className="ml-2.5 border-l border-border pl-3.5"><StepBranch rows={liveTree(g.steps)} d={d} /></div>}
                {g.cards.length > 0 && <div className={cn(g.note !== null && 'ml-2.5 border-l border-border pl-3.5')}><CardSteps cards={g.cards} /></div>}
              </div>
            ))}
            {!byNote && tree.length > 0 && <StepBranch rows={tree} d={d} />}
          </div>
        )
        : (
          <div className="flex flex-col gap-1.5">
            <StepBranch rows={tree} d={d} />
            {cards.length > 0 && <CardSteps cards={cards.map(c => c.m)} />}
          </div>
        )}
      <div className="mt-2 flex flex-wrap items-center gap-x-3">
        <Button variant="quiet" size="sm" onClick={() => openTrace(traceId)}
          className={cn('h-7 gap-0.5 rounded-md pr-1 pl-1.5 text-sm text-muted-foreground hover:bg-fill-hover hover:text-foreground hover:no-underline', phone && TAP)}>
          Details<Icon name="chevron_right" size={17} />
        </Button>
        {meta && <span data-steps-meta className="text-sm text-muted-foreground tabular-nums">{meta}</span>}
      </div>
    </>
  )
}

/** The sources row's list: a plain list of internal tool records (no links), each with its tool and the read it came from. */
export function SourcesList({ sources }: { sources: readonly Source[] }) {
  const d = display()
  return (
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
  )
}
