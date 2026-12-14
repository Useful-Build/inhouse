// The pieces Today's scenes share (TodayScene.dc.html): the slab card, the dimmed card behind it, a small tag, the
// spaced-out caps label, a question row, the scene's two button styles and the spinner.
import type { ComponentProps, ReactNode } from 'react'
import { CardFace, Icon } from '../../../ui'
import { cn } from '@/lib/utils'

/** A scene's card: the today-slab face at the board's 26px corner. A region named by `label`. */
export function Slab({ label, className, children, ...rest }: Omit<ComponentProps<'div'>, 'aria-label'> & { label?: string }) {
  return <CardFace role={label ? 'region' : undefined} aria-label={label} className={cn('relative rounded-slab', className)} {...rest}>{children}</CardFace>
}

/** A dimmed card behind or beside a scene's card: the same face, a smaller corner, never read. */
export function Ghost({ className, children }: { className?: string; children?: ReactNode }) {
  return <CardFace aria-hidden="true" className={cn('rounded-ghost', className)}>{children}</CardFace>
}

/** A placeholder line on a dimmed card. */
export function Bar({ className }: { className?: string }) {
  return <div className={cn('rounded-bar bg-fill', className)} />
}

const TAG_TONE = {
  success: 'bg-success-tint text-success-text',
  warning: 'bg-warning-tint text-warning-text',
  destructive: 'bg-destructive-tint text-destructive-text',
  neutral: 'bg-fill text-foreground-3',
} as const
export type TagTone = keyof typeof TAG_TONE

/** "ALL CLEAR", "CHECKS PAUSED", "Example": a 22px tag. `caps` spaces its letters. */
export function Tag({ tone, caps = true, children }: { tone: TagTone; caps?: boolean; children: ReactNode }) {
  return <span className={cn('inline-flex h-5.5 flex-none items-center rounded-sm px-2 text-2xs font-semibold', caps && 'tracking-band', TAG_TONE[tone])}>{children}</span>
}

/** A card's band as a small tag on a row: NOW, TODAY, WEEK. */
export function BandTag({ tone, children }: { tone: TagTone; children: ReactNode }) {
  return <span className={cn('inline-flex h-5 flex-none items-center rounded-bar px-1.75 text-scene-tag font-semibold tracking-band', TAG_TONE[tone])}>{children}</span>
}

/** "CHECKING NOW", "GET READY": the card's spaced caps label, taking the row's free room. */
export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('flex-1 text-xs font-semibold tracking-label-wide text-muted-foreground', className)}>{children}</span>
}

/** A scene card's title. */
export function SceneTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cn('m-0 text-today-heading leading-ring-title font-semibold tracking-stat', className)}>{children}</h2>
}

/** The line under a scene card's title. */
export function Lead({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('m-0 text-today-lead text-foreground-3', className)}>{children}</p>
}

/** The spinner of something running. Still under reduced motion. */
export function Spinner({ size, className }: { size: number; className?: string }) {
  return <Icon name="progress_activity" size={size} weight={600} className={cn('scene-spin', className)} />
}

/** A row that puts its question in the composer: the board's soft row with its trailing parts. */
export function AskRow({ question, onAsk, label, children }: { question: string; onAsk: (question: string) => void; label?: string; children: ReactNode }) {
  return (
    <button type="button" onClick={() => onAsk(question)} aria-label={label}
      className="flex w-full items-center gap-2.5 rounded-ring-note bg-muted py-2.75 pr-3 pl-3.5 text-left text-base leading-menu text-foreground transition-colors hover:bg-fill">
      {children}
    </button>
  )
}

/** The scene's main button (ink, 40px pill) and its quiet partner (outlined). */
export function SceneButton({ tone, busy, className, children, disabled, ...rest }: ComponentProps<'button'> & { tone: 'primary' | 'outline'; busy?: boolean }) {
  // Busy is disabled too: a second press while the first is in flight would start the same thing twice.
  return (
    <button type="button" {...rest} disabled={busy || disabled} aria-busy={busy || undefined}
      className={cn('inline-flex h-10 flex-none items-center gap-2 rounded-full transition',
        tone === 'primary' ? 'bg-primary px-4 font-semibold text-primary-foreground hover:opacity-90' : 'border border-input bg-transparent px-3.5 font-medium text-foreground hover:bg-accent',
        className)}>
      {busy && <Spinner size={15} />}{children}
    </button>
  )
}
