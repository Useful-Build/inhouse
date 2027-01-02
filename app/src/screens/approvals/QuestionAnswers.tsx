// A question's answers on Approvals on a computer: its options side by side, each with the number key that picks it, then
// "Something else" for the person's own words where the server takes them. Once one is picked it turns solid and the others
// fade, so the person sees what they chose before the next question stands there.
import { Button, Icon } from '../../ui'
import { cn } from '@/lib/utils'
import { QUESTION_ANSWER_MAX_CHARS, ownWords } from '../../../shared/question-answers'
import type { StepReply } from '../../../shared/question-answers'

/** How long a picked answer shows before the next question, and not at all for someone who asked for less motion. */
export const SHOWN_MS = 420
export const pickedMs = (): number => (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : SHOWN_MS)

/** As many columns as options, one under another where the card is narrow. */
const COLUMNS: Readonly<Record<number, string>> = { 2: '@2xl:grid-cols-2', 3: '@2xl:grid-cols-3', 4: '@2xl:grid-cols-4' }

export function QuestionAnswers({ labelledBy, options, optionsOnly, picked, disabled, text, onText, onPick }: {
  labelledBy: string
  options: readonly string[]
  /** The server takes one of the options only: no own words are offered. */
  optionsOnly: boolean
  /** The answer just given, while it shows. */
  picked: StepReply | null
  disabled: boolean
  text: string
  onText: (text: string) => void
  onPick: (reply: StepReply) => void
}) {
  const own = ownWords(text)
  const faded = (on: boolean) => picked !== null && !on && 'opacity-35'
  return (
    <div className="@container mt-4">
      <div role="group" aria-labelledby={labelledBy} data-question-options className={cn('grid grid-cols-1 overflow-hidden rounded-2xl border border-border', COLUMNS[options.length])}>
        {options.map((o, i) => {
          const on = picked === o
          return (
            // The second click of a double click would land on the next question's option, not read yet. A keyboard press has detail 0.
            <button key={o} type="button" data-question-option={i + 1} data-picked={on || undefined} disabled={disabled && !on} aria-keyshortcuts={String(i + 1)}
              onClick={e => { if (e.detail < 2) onPick(o) }}
              className={cn('group flex min-h-15 min-w-0 items-center gap-3 border-divider px-3.5 py-2 text-left text-base leading-snug font-medium text-foreground transition-colors not-first:border-t focus-visible:-outline-offset-2 @2xl:not-first:border-t-0 @2xl:not-first:border-l',
                on ? 'bg-primary text-primary-foreground' : 'hover:bg-accent focus-visible:bg-accent', faded(on))}>
              <span aria-hidden="true" className={cn('grid size-6 flex-none place-items-center rounded-md border text-xs tabular-nums transition-colors',
                on ? 'border-transparent bg-primary-foreground text-primary' : 'border-border-strong text-foreground-3 group-hover:border-primary group-hover:bg-primary group-hover:text-primary-foreground group-focus-visible:border-primary group-focus-visible:bg-primary group-focus-visible:text-primary-foreground')}>{i + 1}</span>
              <span className="min-w-0 flex-1 wrap-anywhere">{o}</span>
              <Icon name="chevron_right" size={18} className="flex-none opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
            </button>
          )
        })}
        {!optionsOnly && (
          <form data-question-own onSubmit={e => { e.preventDefault(); if (own !== '') onPick({ text: own }) }}
            className={cn('col-span-full flex min-h-12 items-center gap-3 border-t border-divider py-1.5 pr-2 pl-3.5 text-muted-foreground transition-colors focus-within:bg-accent', faded(typeof picked === 'object' && picked !== null))}>
            <span aria-hidden="true" className="grid size-6 flex-none place-items-center"><Icon name="edit" size={16} /></span>
            <input type="text" value={text} maxLength={QUESTION_ANSWER_MAX_CHARS} disabled={disabled} onChange={e => onText(e.target.value)} placeholder="Something else" aria-label="Something else: your own answer" autoComplete="off"
              className="h-9 min-w-0 flex-1 border-0 bg-transparent p-0 text-base text-foreground outline-none placeholder:text-muted-foreground" />
            {own !== '' && <Button type="submit" size="sm" disabled={disabled}>Send</Button>}
          </form>
        )}
      </div>
    </div>
  )
}
