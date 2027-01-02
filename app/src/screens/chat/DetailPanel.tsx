// The Show all panel of a card that isn't one action: a group of like requests, or the demo's draft. The same place and look
// as an action's own (CardSheet, BatchSheet), with the card's answers at its foot.
import { useRef } from 'react'
import type { ReactNode } from 'react'
import { Sheet, SheetContent } from '@/ui/sheet'
import { cn } from '@/lib/utils'
import { NO_MOTION } from '../../ui/motion'
import { claimTrigger, keepForToast, restoreFocus } from '../../ui/dialogs'
import { CARD_SHEET } from './ask-look'
import { PANEL_BOX } from './CardFrame'
import { PanelHead, useJustOpened } from './PanelHead'

export function DetailPanel({ logo, tool, kicker, title, onClose, notes, footer, children }: { logo: ReactNode; tool: string; kicker: string; title: string; onClose: () => void; notes?: ReactNode; footer: ReactNode; children: ReactNode }) {
  const before = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const justOpened = useJustOpened(true)
  return (
    <Sheet open onOpenChange={o => { if (!o) onClose() }}>
      <SheetContent ref={panel} side="right" showCloseButton={false} aria-describedby={undefined} onPointerDownOutside={keepForToast} onInteractOutside={keepForToast} overlayProps={{ className: NO_MOTION }}
        onEscapeKeyDown={e => { if (panel.current?.querySelector('[data-change-form]')?.contains(document.activeElement)) e.preventDefault() }}
        onOpenAutoFocus={e => { before.current = claimTrigger(); e.preventDefault(); panel.current?.focus() }}
        onCloseAutoFocus={e => { e.preventDefault(); if (document.activeElement === document.body || panel.current?.contains(document.activeElement)) restoreFocus(before.current) }}
        data-surface="window" data-card-sheet className={cn(CARD_SHEET, NO_MOTION, 'w-approval-panel')}>
        <PanelHead logo={logo} tool={tool} kicker={kicker} title={title} onClose={onClose} />
        <div className="min-h-0 flex-1 overflow-auto px-6.5 pb-4" data-sheet-list tabIndex={0} role="region" aria-label="All details">
          <div className={PANEL_BOX}>{children}</div>
          {notes}
        </div>
        <div className="flex-none border-t border-divider px-6.5 pt-5 pb-4" data-sheet-footer inert={justOpened || undefined}>{footer}</div>
      </SheetContent>
    </Sheet>
  )
}
