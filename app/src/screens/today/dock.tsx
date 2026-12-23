// The pieces of the dock under Today's ring: a quiet button, the divider, the dark main one, and the three ways to put a
// card off. Shared by the dock itself (TodayRing.tsx) and a card's fix (FixCard.tsx).
import type { ReactNode } from 'react'
import { Icon } from '../../ui'
import { cn } from '@/lib/utils'

export type DockAction = 'done' | 'snoozed' | 'dismissed'

export function DockButton({ onClick, className, ask = false, pressed, children }: { onClick: () => void; className?: string; ask?: boolean; pressed?: boolean; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} data-ring-ask={ask || undefined} aria-pressed={pressed}
      className={cn('flex h-10.5 items-center gap-1.75 rounded-full px-3.5 font-medium whitespace-nowrap transition-colors hover:bg-fill', className)}>
      {children}
    </button>
  )
}

export const DockDivider = () => <span aria-hidden="true" className="mx-1 h-6 w-px bg-border-strong" />

/** `busy`: its press is on its way. It keeps the focus, and takes no second press. */
export function DockMain({ onClick, busy, children }: { onClick: () => void; busy: boolean; children: ReactNode }) {
  return (
    <button type="button" data-ring-main onClick={() => { if (!busy) onClick() }} aria-disabled={busy || undefined}
      className={cn('flex h-10.5 items-center gap-1.75 rounded-full bg-primary px-4.5 font-semibold whitespace-nowrap text-primary-foreground transition hover:opacity-86', busy && 'opacity-60 hover:opacity-60')}>
      {children}
    </button>
  )
}

/** `why`: the card is turned to say why it isn't a problem; pressing Not a problem again turns it back. */
export function PutOff({ why, onAct }: { why: boolean; onAct: (kind: DockAction) => void }) {
  return (
    <>
      <DockButton onClick={() => onAct('snoozed')}><Icon name="dark_mode" size={15} />Tomorrow</DockButton>
      <DockButton pressed={why} onClick={() => onAct('dismissed')} className={why ? 'bg-fill text-foreground' : 'text-foreground-3'}>Not a problem</DockButton>
      <DockButton onClick={() => onAct('done')}><Icon name="check" size={16} />Done</DockButton>
    </>
  )
}
