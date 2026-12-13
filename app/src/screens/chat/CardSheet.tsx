// A single card's full detail (every argument, line and fact), opened from its "Show N more": the side panel a batch's
// full list uses (BatchSheet), a bottom sheet on a phone. The person can approve or decline from it, with the same buttons as
// the card. The card's rows arrive as `children`, drawn by the card (AskCard) so the panel and the card never read apart.
// Loaded with its first opening, outside Today's first load.
import { useId, useRef } from 'react'
import type { HTMLAttributes, ReactNode } from 'react'
import type { ActionCard } from '../../agent/types'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'
import { Button, IconButton } from '../../ui'
import { TAP } from '../../ui/fields'
import { NO_MOTION } from '../../ui/motion'
import { claimTrigger, keepForToast, restoreFocus } from '../../ui/dialogs'
import { useUi } from '../../state/store'
import { alwaysLabel, subtitleOf } from './ask-card'
import type { CardButton, Whose } from './ask-card'
import { CARD_SHEET } from './ask-look'
import { cardTitle } from './item-detail'

export interface CardSheetProps {
  /** The card as it is now: its rows are `children`, its answer is what the buttons send. */
  card: ActionCard
  whose: Whose
  busy: boolean
  refusal: string | null
  onClose: () => void
  onAnswer: (b: CardButton) => void
  /** The card's own buttons (none when it is gone), its "Always allow covers" line and that line's id, so the panel reads as the card does. */
  buttons: readonly CardButton[]
  always: string | null
  /** Starts a press on a button, as the card's own do (so an answer names the words that were on screen). */
  pressStart: (key: string) => HTMLAttributes<HTMLButtonElement>
  children: ReactNode
}

export function CardSheet({ card, whose, busy, refusal, onClose, onAnswer, buttons, always, pressStart, children }: CardSheetProps) {
  const phone = useUi(s => s.phone)
  const alwaysId = useId() // its own: the card's line stays mounted behind the panel
  const tap = phone ? TAP : undefined
  const before = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const sub = subtitleOf(card, whose)
  return (
    <Sheet open onOpenChange={o => { if (!o) onClose() }}>
      <SheetContent ref={panel} side={phone ? 'bottom' : 'right'} showCloseButton={false} aria-describedby={undefined}
        onPointerDownOutside={keepForToast} onInteractOutside={keepForToast}
        overlayProps={{ className: NO_MOTION }}
        onOpenAutoFocus={e => { before.current = claimTrigger(); e.preventDefault(); panel.current?.focus() }}
        onCloseAutoFocus={e => {
          e.preventDefault()
          const remembered = claimTrigger()
          const to = remembered && remembered.isConnected && !panel.current?.contains(remembered) && remembered !== document.body ? remembered : before.current
          if (document.activeElement === document.body || panel.current?.contains(document.activeElement)) restoreFocus(to)
        }}
        data-surface="window" data-card-sheet
        className={cn(CARD_SHEET, NO_MOTION, phone ? 'inset-x-2.5 bottom-2.5 h-auto max-h-window-max w-auto' : 'inset-y-2.5 right-2.5 h-auto w-activity-panel sm:max-w-none')}>
        <div className="border-b border-divider px-5 pt-4.5 pb-3.5">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <SheetTitle className="text-md leading-card font-strong tracking-card text-pretty wrap-anywhere">{cardTitle(card)}</SheetTitle>
              <p className={cn('m-0 mt-0.5 text-sm', sub.warn ? 'font-medium text-warning-text' : 'text-muted-foreground')}>{sub.text}</p>
            </div>
            <IconButton icon="close" label="Close" tip={false} onClick={onClose} className={cn('-mt-1 -mr-1.5', tap)} />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto pb-3" data-sheet-list tabIndex={0} role="region" aria-label="All details">{children}</div>
        {(refusal || buttons.length > 0) && (
          <div className="border-t border-divider px-5 pt-3 pb-4" data-sheet-footer>
            {refusal && <p role="alert" className="m-0 mb-3 text-sm text-destructive-text">{refusal}</p>}
            {always && (
              <p id={alwaysId} className="m-0 mb-3 text-sm text-pretty text-muted-foreground wrap-anywhere" data-card-always>
                <b className="font-strong text-foreground">{alwaysLabel(card)}</b> covers {always}
              </p>
            )}
            {buttons.length > 0 && (
              <div data-sheet-actions className="flex flex-wrap gap-2">
                {buttons.map(b => (
                  <Button key={b.key} size="lg" variant={b.primary ? 'primary' : 'outline'} className={cn(b.primary && 'flex-1', tap)} disabled={busy} {...pressStart(b.key)} onClick={() => onAnswer(b)}
                    aria-describedby={always && b.key === 'always' ? alwaysId : undefined}>{b.label}</Button>
                ))}
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
