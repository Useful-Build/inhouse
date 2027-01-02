// A single card's full detail (every argument, line and fact), opened from its "Show N more": the side panel a batch's
// full list uses (BatchSheet), a bottom sheet on a phone. The person can approve or decline from it, with the same buttons as
// the card. The card's rows arrive as `children`, drawn by the card (AskCard) so the panel and the card never read apart.
// Loaded with its first opening, outside Today's first load.
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { HTMLAttributes, ReactNode } from 'react'
import type { ActionCard } from '../../agent/types'
import { Sheet, SheetContent, SheetTitle } from '@/ui/sheet'
import { cn } from '@/lib/utils'
import { IconButton } from '../../ui'
import { TAP } from '../../ui/fields'
import { NO_MOTION } from '../../ui/motion'
import { claimTrigger, keepForToast, restoreFocus } from '../../ui/dialogs'
import { useUi } from '../../state/store'
import { answerable, subtitleOf } from './ask-card'
import { CardAnswers } from './CardAnswers'
import { CHANGE, ChangeSlot, focusChange, type ChangeDraft } from './change-slot'
import type { CardButton, Hides, Whose } from './ask-card'
import { CARD_SHEET } from './ask-look'
import { cardTitle } from './item-detail'
import { PanelHead, panelMeta, useJustOpened } from './PanelHead'

export interface CardSheetProps {
  /** The card as it is now: its rows are `children`, its answer is what the buttons send. */
  card: ActionCard
  whose: Whose
  busy: boolean
  /** Drawn from what this tab saw last and not read yet: the answers wait, at .5. */
  unread?: boolean
  refusal: string | null
  onClose: () => void
  onAnswer: (b: CardButton, note?: string) => void
  /** "Change something": the words typed, and whether the form stands in the answers' place. */
  change: ChangeDraft
  onChange: (change: ChangeDraft) => void
  /** The card's own buttons (none when it is gone), drawn as the card draws them, with the same caption. */
  buttons: readonly CardButton[]
  /** A row or a value is still folded behind Show all (ask-card.ts `captionOf`). */
  hides?: Hides
  /** Some of it isn't loaded: no yes goes until it is (CardAnswers.tsx). */
  waits?: boolean
  /** Starts a press on a button, as the card's own do (so an answer names the words that were on screen). */
  pressStart: (key: string) => HTMLAttributes<HTMLButtonElement>
  /** Opened from Approvals, where the card's height hides rows: a wider panel with the card's own head. */
  framed?: boolean
  children: ReactNode
}

export function CardSheet({ card, whose, busy, unread = false, refusal, onClose, onAnswer, change, onChange, buttons, hides, waits, pressStart, framed = false, children }: CardSheetProps) {
  const phone = useUi(s => s.phone)
  const tap = phone ? TAP : undefined
  // The answer pressed here: held at .6 while its press is out.
  const [pressed, setPressed] = useState<string | null>(null)
  const before = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const justOpened = useJustOpened(framed)
  const sub = subtitleOf(card, whose)
  const changing = change.open && buttons.some(b => b.kind === 'change')
  const closeForm = () => { flushSync(() => onChange({ ...change, open: false })); focusChange(panel.current) }
  return (
    <Sheet open onOpenChange={o => { if (!o) onClose() }}>
      <SheetContent ref={panel} side={phone ? 'bottom' : 'right'} showCloseButton={false} aria-describedby={undefined}
        onPointerDownOutside={keepForToast} onInteractOutside={keepForToast}
        overlayProps={{ className: NO_MOTION }}
        // Escape closes the form first (its own key handler), then the panel.
        onEscapeKeyDown={e => { if (changing && panel.current?.querySelector('[data-change-form]')?.contains(document.activeElement)) e.preventDefault() }}
        onOpenAutoFocus={e => { before.current = claimTrigger(); e.preventDefault(); panel.current?.focus() }}
        onCloseAutoFocus={e => {
          e.preventDefault()
          const remembered = claimTrigger()
          const to = remembered && remembered.isConnected && !panel.current?.contains(remembered) && remembered !== document.body ? remembered : before.current
          if (document.activeElement === document.body || panel.current?.contains(document.activeElement)) restoreFocus(to)
        }}
        data-surface="window" data-card-sheet
        className={cn(CARD_SHEET, NO_MOTION, phone ? 'inset-x-2.5 bottom-2.5 h-auto max-h-window-max w-auto rounded-2xl border shadow-menu' : framed ? 'w-approval-panel' : 'w-activity-panel')}>
        {framed ? <PanelHead {...panelMeta(card, whose)} title={cardTitle(card)} onClose={onClose} /> : <div className="border-b border-divider px-5 pt-4.5 pb-3.5">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <SheetTitle className="text-md leading-card font-strong tracking-card text-pretty wrap-anywhere">{cardTitle(card)}</SheetTitle>
              <p className={cn('m-0 mt-0.5 text-sm', sub.warn ? 'font-medium text-warning-text' : 'text-muted-foreground')}>{sub.text}</p>
            </div>
            <IconButton icon="close" label="Close" tip={false} onClick={onClose} className={cn('-mt-1 -mr-1.5', tap)} />
          </div>
        </div>}
        <div className="min-h-0 flex-1 overflow-auto pb-3" data-sheet-list tabIndex={0} role="region" aria-label="All details">{children}</div>
        {(refusal || buttons.length > 0) && (
          <div className={cn('border-t border-divider pb-4', framed ? 'px-6.5 pt-5' : 'px-5 pt-3')} data-sheet-footer inert={justOpened || undefined}>
            {refusal && <p role="alert" className="m-0 mb-3 text-sm text-destructive-text">{refusal}</p>}
            {changing ? (
              <ChangeSlot inChannel={card.inChannel} text={change.text} onText={text => onChange({ open: true, text })} busy={busy || unread} onSend={note => { setPressed(CHANGE.key); onAnswer(CHANGE, note) }} onCancel={closeForm} />
            ) : buttons.length > 0 && (
              <CardAnswers card={card} answers={buttons} place="sheet" hides={hides} busy={busy} unread={unread} waits={waits} tap={tap} kept={!answerable(card)} pressed={pressed} pressStart={pressStart}
                onPress={b => { if (b.kind === 'list') throw new Error('Inhouse: a single card has no full list to open.'); if (b.kind === 'change') { onChange({ ...change, open: true }); return } setPressed(b.key); onAnswer(b) }} />
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
