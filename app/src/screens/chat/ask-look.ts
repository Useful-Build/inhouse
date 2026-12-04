// The action card's shell (Stage 1 M3-U design): a card on a hairline, its parts inset by the same 18px. Shared by the card
// (AskCard.tsx, loaded on first use) and the chat's stand-in while it loads (ask-part.tsx, with the page).
export const ACTION_CARD = 'box-border flex w-prose-measure max-w-full flex-col self-start rounded-2xl border border-border bg-card pb-4 shadow-card'
/** The card's look while it reads itself ("Loading the action."), so the stand-in and the card look the same. */
export const ACTION_CARD_LOADING = 'flex-row flex-wrap items-center gap-2 px-4.5 pt-4 text-sm text-muted-foreground'
