// An approval card before its first read: three quiet bars where the meta line, the title and a row come, and "Loading
// the action." under them. It holds a usual card's height (`ACTION_CARD_LOADING`), so the rows under it barely move when
// the card lands. The chat's stand-in (ask-part.tsx, with the page) and the card (AskCard.tsx) draw the same one.
import { cn } from '@/lib/utils'
import { ACTION_CARD, ACTION_CARD_LOADING } from './ask-look'

export function CardSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn(ACTION_CARD, ACTION_CARD_LOADING, 'grid content-start gap-2.5', className)} data-action-card="loading" role="status">
      <span aria-hidden="true" className="card-skeleton h-3 w-17/50" />
      <span aria-hidden="true" className="card-skeleton mt-1 h-5 w-18/25" />
      <span aria-hidden="true" className="card-skeleton h-3 w-13/25" />
      <span className="text-sm text-muted-foreground">Loading the action.</span>
    </div>
  )
}
