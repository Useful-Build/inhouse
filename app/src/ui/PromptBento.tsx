// 3-column Bento prompt cards and an optional Routine dock for blank New chat and Today with no cards.
// Loaded with the page, not lazily: blank New chat centres its composer on these cards' height (ui/chat.tsx PromptBentoSlot).
// The questions come from one table for the product and the demo (state/sample-questions.ts). No tool logos: with one
// tool the same mark would sit on every card; each card has a small label instead.
import { cn } from '@/lib/utils'
import type { SampleQuestion } from '../state/sample-questions'
import { Icon } from './index'

/**
 * The cards and the routine. A card asks its question; the routine opens as an editable draft in a new chat (the routine
 * flow's own start, as Routines' New routine), never as a scheduled job.
 * Each button's accessible name stays the question text (the label and arrow are aria-hidden).
 */
export function PromptBento({ questions, routine, onAsk, onRoutine, className }: {
  questions: readonly SampleQuestion[]; routine: string | null; onAsk: (q: string) => void; onRoutine: (text: string) => void; className?: string
}) {
  if (!questions.length && !routine) return null
  return (
    <div data-prompt-bento className={cn('flex w-full flex-col gap-2.5', className)}>
      {questions.length > 0 && (
        <div className={cn('grid grid-cols-1 gap-2.5', questions.length === 2 ? 'sm:grid-cols-2' : questions.length >= 3 && 'sm:grid-cols-3')}>
          {questions.map(q => (
            <button key={q.text} type="button" data-prompt-card onClick={() => onAsk(q.text)}
              className="group flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 text-left shadow-card transition hover:border-brand/35 hover:shadow-float">
              <span className="text-base leading-card font-medium tracking-card text-pretty text-foreground">{q.text}</span>
              <span aria-hidden="true" className="mt-auto flex items-center justify-between pt-1 text-xs text-muted-foreground">
                <span>{q.label}</span>
                <Icon name="arrow_forward" size={15} className="transition-colors group-hover:text-brand" />
              </span>
            </button>
          ))}
        </div>
      )}
      {routine && <RoutineCard text={routine} onOpen={onRoutine} />}
    </div>
  )
}

/** The sample routine: opens as an editable draft in a new chat. */
export function RoutineCard({ text, onOpen }: { text: string; onOpen: (text: string) => void }) {
  return (
    <button type="button" data-prompt-routine onClick={() => onOpen(text)}
      className="group flex w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-border bg-card px-4 py-3 text-left shadow-card transition hover:border-brand/35 hover:shadow-float sm:flex-nowrap">
      <span aria-hidden="true" className="inline-flex h-6 flex-none items-center gap-1.5 rounded-md bg-brand-tint px-2 text-xs font-semibold text-brand-text">
        <Icon name="event_repeat" size={14} />Routine
      </span>
      <span className="order-3 basis-full text-sm font-medium text-pretty text-foreground-2 sm:order-none sm:min-w-0 sm:flex-1 sm:basis-0">{text}</span>
      <span aria-hidden="true" className="ml-auto inline-flex flex-none items-center gap-1 text-xs font-strong text-brand sm:ml-0">
        Try routine<Icon name="arrow_forward" size={14} />
      </span>
    </button>
  )
}
