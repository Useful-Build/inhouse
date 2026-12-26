// The demo's bulk change on its way out (server/outbox/batch/send.ts): it goes in passes on the demo clock, so a long one can
// be watched and its rest stopped; one that fits a single pass is out at once. Pure: mock-actions.ts holds the card.
import type { ActionCard, ActionItem } from '../../shared/contract/actions.ts'

/** How many go in one pass, as the server's, and how soon the next one follows: quicker than the server's, so 450 take nine seconds. */
export const BATCH_PASS_ITEMS = 20
export const BATCH_PASS_EVERY_MS = 400

interface Run<I extends ActionItem> { card: ActionCard; items: I[] }

/** The card and its items `sinceMs` after the send began, or null once every item is out (the card then ends as any other). */
export function batchGoing<I extends ActionItem>({ card, items }: Run<I>, sinceMs: number, sent: string): Run<I> | null {
  const gone = BATCH_PASS_ITEMS * (1 + Math.floor(sinceMs / BATCH_PASS_EVERY_MS))
  if (card.batch === undefined || gone >= card.batch.itemCount) return null
  return {
    // The claim is one revision; the passes after it are none, as on the server.
    card: { ...card, state: 'sending', rev: card.state === 'sending' ? card.rev : card.rev + 1, can: { ...card.can, stopRest: true } },
    items: items.map(i => (i.n <= gone ? { ...i, state: 'sent' as const, result: sent } : i)),
  }
}

/** What's left of it stopped: what went out stays. `said`: the server's words, with `{k}` of `{n}` out. */
export function batchStopped<I extends ActionItem>({ card, items }: Run<I>, can: ActionCard['can'], said: string): Run<I> {
  const out = items.filter(i => i.state === 'sent').length, n = card.batch!.itemCount
  return {
    card: { ...card, state: 'sent', rev: card.rev + 1, can, result: said.replace('{k}', String(out)).replace('{n}', String(n)), batch: { ...card.batch!, notRunCount: n - out } },
    items: items.map(i => (i.state === 'sent' ? i : { ...i, state: 'withdrawn' as const })),
  }
}

/** The items of a card read back from storage: said no to or taken back, none goes; gone out, each did but those that were stopped. */
export function batchItemsBack<I extends ActionItem>(card: ActionCard, items: I[], sent: string): I[] {
  if (card.state === 'denied' || card.state === 'withdrawn') return items.map(i => ({ ...i, state: 'withdrawn' as const }))
  if (card.state !== 'sent') return items
  const out = card.batch!.itemCount - (card.batch!.notRunCount ?? 0)
  return items.map(i => (i.n > out ? { ...i, state: 'withdrawn' as const } : { ...i, state: 'sent' as const, result: sent }))
}
