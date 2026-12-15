// How each band looks on Today's cards and in the header's band dots: now in red, today in amber, this week in grey.
import type { Band } from '../../../shared/contract/problem'

export const BAND_LOOK: Record<Band, { label: string; chip: string; text: string }> = {
  now: { label: 'NOW', chip: 'bg-destructive-tint text-destructive-text', text: 'text-destructive-text' },
  today: { label: 'TODAY', chip: 'bg-warning-tint text-warning-text', text: 'text-warning-text' },
  week: { label: 'THIS WEEK', chip: 'bg-fill text-foreground-3', text: 'text-foreground-3' },
}
