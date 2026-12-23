// The day's handled cards, once none is left to do: a row per card with how it was handled, its tools and when, newest
// first, each with Undo (a finished fix, with its task). Undoing one keeps the list: its row says it's back, with Redo, and a banner offers to show it.
import { listWords } from '../../../state/today'
import { fmtTime, type Display } from '../../../lib/format'
import { useCtx, useUi } from '../../../state/store'
import { STATE_WORD, toolName, type HandledCard } from '../../../state/today-day'
import { setCardAside } from '../../../state/today-visit'
import { Icon } from '../../../ui'
import { cn } from '@/lib/utils'
import { STATE_LOOK } from '../bands'
import { bringBackWithRule } from '../bring-back'
import { ToolLogos } from '../ToolLogos'
import { Lead, SceneTitle, Slab } from './parts'

const ROW_BUTTON = 'h-7 w-16.5 flex-none rounded-full bg-fill text-center text-note font-semibold text-foreground transition-colors hover:bg-fill-hover'

export function Handled({ handled, back, next, d, onShow }: {
  handled: HandledCard[]
  /** The cards brought back from this list, as they were handled. */
  back: HandledCard[]
  /** When the next check runs, in a sentence ("at 6:00 PM", "tomorrow at 7:30 AM"). */
  next: string | null
  d: Display
  /** "Show it": the cards that are back take the list's place. */
  onShow: () => void
}) {
  const ctx = useCtx()
  const gone = new Set(back.map(h => h.item.id))
  const rows = [...handled, ...back].sort((a, b) => b.at.ms - a.at.ms)
  const all = rows.length
  return (
    // The switch above pulls up 8px, so 16px here leaves the board's 8px gap above the slab.
    <div className="px-11 pt-4 pb-2">
      <Slab label="What you handled today" data-scene="handled" data-scene-card="handled" className="mx-auto max-w-180 animate-step-in px-6 pt-5.5 pb-3.5 motion-reduce:animate-none">
        <div className="flex items-center gap-4">
          <span aria-hidden="true" className="grid size-12 flex-none place-items-center rounded-full bg-brand-tint text-brand-text"><Icon name="check" size={22} weight={500} /></span>
          <div className="min-w-0 flex-1">
            <SceneTitle>{back.length > 0 ? `${handled.length} of ${all} cards handled today` : all === 1 ? 'You handled 1 card today' : `You handled all ${all} cards today`}</SceneTitle>
            <Lead className="mt-0.75">{next ? `Next check ${next}. ` : ''}Anything new lands here.</Lead>
          </div>
        </div>
        <div role="status">
          {back.length > 0 && (
            <div data-back-banner className="mt-3.5 flex animate-step-in items-center gap-2.5 rounded-ring-note bg-brand-tint py-2 pr-2 pl-3.5 text-scene-row text-brand-text motion-reduce:animate-none">
              <span className="flex-1">{back.length === 1 ? '1 card is' : `${back.length} cards are`} back on Today.</span>
              <button type="button" onClick={onShow} className="h-7.5 flex-none rounded-full bg-primary px-3 text-sm font-semibold text-primary-foreground transition hover:opacity-86">{back.length === 1 ? 'Show it' : 'Show them'}</button>
            </div>
          )}
        </div>
        <ul className="m-0 mt-2.5 list-none p-0">
          {rows.map(h => {
            const { id, title, logos } = h.item
            const off = gone.has(id)
            const { state } = h
            const redo = state === 'closed' ? null : () => setCardAside(id, state, { asked: h.chatId === null ? undefined : { chatId: h.chatId, by: h.by }, onList: true })
            return (
              <li key={id} data-handled={id} data-reason={off ? 'back' : h.state} className={cn('flex min-h-12 items-center gap-2.5 border-b border-border py-1.5 last:border-b-0', off && 'opacity-75')}>
                <span className={cn('w-26 flex-none text-note font-semibold', off ? 'text-brand-text' : STATE_LOOK[h.state].text)}>{off ? 'Back on Today' : STATE_WORD[h.state]}</span>
                <ToolLogos tools={logos} />
                {logos.length > 0 && <span className="sr-only">{listWords(logos.map(k => toolName(ctx, k)))}</span>}
                <span className="min-w-0 flex-1">
                  <span className="ellipsis block text-base">{title}</span>
                  {h.result && <span className="ellipsis block text-note text-muted-foreground">{h.result.line}</span>}
                </span>
                <span className="flex-none text-note text-muted-foreground tabular-nums">{fmtTime(h.at, d)}</span>
                {/* A finished fix has nothing to undo here: its task, for whoever started it. */}
                {redo !== null
                  ? <button type="button" onClick={off ? redo : () => bringBackWithRule(h, true)} aria-label={`${off ? 'Redo' : 'Undo'}: ${title}`} className={ROW_BUTTON}>{off ? 'Redo' : 'Undo'}</button>
                  : h.chatId !== null
                    ? <button type="button" onClick={() => useUi.getState().openChat(h.chatId!)} aria-label={`Open task: ${title}`} className={ROW_BUTTON}>Task</button>
                    : <span className="w-16.5 flex-none" />}
              </li>
            )
          })}
        </ul>
      </Slab>
    </div>
  )
}
