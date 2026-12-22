// How each band looks on Today's cards and in the header's band dots: now in red, today in amber, this week in grey.
// And how each way of handling a card looks: on its stamp in Handled today, and in the list of the day's handled cards.
import type { Band } from '../../../shared/contract/problem'
import type { HandledState } from '../../state/today-day'

export const BAND_LOOK: Record<Band, { label: string; chip: string; text: string }> = {
  now: { label: 'NOW', chip: 'bg-destructive-tint text-destructive-text', text: 'text-destructive-text' },
  today: { label: 'TODAY', chip: 'bg-warning-tint text-warning-text', text: 'text-warning-text' },
  week: { label: 'THIS WEEK', chip: 'bg-fill text-foreground-3', text: 'text-foreground-3' },
}

export const STATE_LOOK: Record<HandledState, { stamp: string; chip: string; text: string }> = {
  done: { stamp: 'DONE', chip: 'bg-success-tint text-success-text', text: 'text-success-text' },
  snoozed: { stamp: 'BACK TOMORROW', chip: 'bg-warning-tint text-warning-text', text: 'text-warning-text' },
  dismissed: { stamp: 'NOT A PROBLEM', chip: 'bg-fill text-foreground-3', text: 'text-foreground-3' },
  fixed: { stamp: 'CHANGES DONE', chip: 'bg-success-tint text-success-text', text: 'text-success-text' },
  closed: { stamp: 'CLOSED', chip: 'bg-fill text-foreground-3', text: 'text-foreground-3' },
  asked: { stamp: 'ASKED INHOUSE', chip: 'bg-brand-tint text-brand-text', text: 'text-brand-text' },
}
