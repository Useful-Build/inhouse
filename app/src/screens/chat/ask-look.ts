// The action card's shell (Stage 1 M3-U design): a card on a hairline, its parts inset by the same 18px. Shared by the card
// (AskCard.tsx, loaded on first use) and the chat's stand-in while it loads (ask-part.tsx, with the page).
import type { KickerTone } from './ask-card'
export const ACTION_CARD = 'box-border flex w-prose-measure max-w-full flex-col self-start rounded-2xl border border-border bg-card pb-4 shadow-card'
/**
 * The card's look while it reads itself ("Loading the action."), so the stand-in and the card look the same. It holds a
 * usual card's height (a single action's card is about 320 px: on the house the loading line grew 266 px into its card),
 * so a card shown before its first read lands moves the rows under it little; its words sit at the top, where the card's
 * title comes.
 */
export const ACTION_CARD_LOADING = 'min-h-80 flex-row flex-wrap content-start items-center gap-2 px-4.5 pt-4 text-sm text-muted-foreground'

/** The most rows an approval card shows of what it asks (any kind): the rest sits behind "Show N more", in the side panel. */
export const CARD_ROWS = 2
/** The card's "Show N more" line: the same quiet row under the rows whatever the card holds. */
export const CARD_MORE = 'flex min-h-8 items-center justify-between gap-3 px-4.5 pt-1.5 text-sm'
/** The side panel that holds a card's full detail (a batch's list, a write's arguments): one look for both. */
export const CARD_SHEET = 'gap-0 overflow-hidden rounded-2xl border bg-window-surface shadow-menu'

/** The kicker's colour by its tone (ask-card.ts `kickerTone`), the same on the card and in a run report's rows. */
export const KICKER_TONE: Readonly<Record<KickerTone, string>> = {
  good: 'text-success',
  part: 'text-warning-text',
  bad: 'text-destructive',
  warn: 'font-medium text-warning-text',
  mute: 'text-muted-foreground',
}
