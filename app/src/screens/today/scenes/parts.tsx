// The pieces Today's scenes share (TodayScene.dc.html): the slab card, the dimmed card behind it, a small tag, the
// card's small label, a question row, the scene's two button styles and the spinner.
import type { ComponentProps, ReactNode } from 'react'
import { CardFace, Icon } from '../../../ui'
import { cn } from '@/lib/utils'
import { SMALL_LABEL } from '../small-label'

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
  warning: 'bg-warning-tint text-warning-text',
  destructive: 'bg-destructive-tint text-destructive-text',
  brand: 'bg-brand-tint text-brand-text',
} as const
export type TagTone = keyof typeof TAG_TONE

/** The quiet chip on day one's example card. */
export function Tag({ children }: { children: ReactNode }) {
  return <span className="inline-flex h-5.5 flex-none items-center rounded-sm bg-fill px-2 text-2xs font-semibold text-foreground-3">{children}</span>
}

/** A card's band as a small tag on a row: Now, Today, Week. */
export function BandTag({ tone, children }: { tone: TagTone; children: ReactNode }) {
  return <span className={cn('inline-flex h-5 flex-none items-center rounded-bar px-1.75 text-xs font-semibold', TAG_TONE[tone])}>{children}</span>
}

/** "Checking Now", "All Clear": a card's small label. */
export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn(SMALL_LABEL, className)}>{children}</span>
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
export function AskRow({ question, onAsk, children }: { question: string; onAsk: (question: string) => void; children: ReactNode }) {
  return (
    <button type="button" onClick={() => onAsk(question)}
      className="flex w-full items-center gap-2.5 rounded-ring-note bg-muted py-2.75 pr-3 pl-3.5 text-left text-base leading-menu text-foreground transition-colors hover:bg-fill">
      {children}
    </button>
  )
}

/** The scene's main button (ink, 40px pill) and its quiet partner (outlined). */
export function SceneButton({ tone, busy, className, children, ...rest }: Omit<ComponentProps<'button'>, 'disabled'> & { tone: 'primary' | 'outline'; busy?: boolean }) {
  // Busy is disabled too: a second press while the first is in flight would start the same thing twice.
  return (
    <button type="button" {...rest} disabled={busy} aria-busy={busy || undefined}
      className={cn('inline-flex h-10 flex-none items-center gap-2 rounded-full transition',
        tone === 'primary' ? 'bg-primary px-4 font-semibold text-primary-foreground hover:opacity-90' : 'border border-input bg-transparent px-3.5 font-medium text-foreground hover:bg-accent',
        className)}>
      {busy && <Spinner size={15} />}{children}
    </button>
  )
}
