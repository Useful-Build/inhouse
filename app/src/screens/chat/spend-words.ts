// What a card says about a call that spends (shared/spend.ts), as pure functions: SpendRows.tsx draws the rows. The
// values are the tool's own quote, cleaned by the server and shown as plain text beside our labels, never as our words.
import type { ActionCard } from '../../../shared/contract/actions'
import { creditAmount, creditsText } from '../../../shared/spend'

/** The words of a card that spends, by its tool's name: "Higgsfield". */
type Spending = Pick<ActionCard, 'state' | 'spend' | 'movesMoney' | 'tool'>

/** The card at `nowMs` (the server's clock): one still waiting past its price's time loses the price, and says the quote is old. */
export function pricedNow<C extends Spending>(card: C, nowMs: number): C {
  if (card.state !== 'waiting' || !card.spend?.price || nowMs < card.spend.price.until.ms) return card
  const { price: _, ...rest } = card.spend
  return { ...card, spend: { ...rest, quote: 'old' } }
}

/** A row of a spend: `warn` for what the person can't count on (no price). */
export interface SpendRow { label: string; value: string; warn?: true }

/** What will be made, the model and the balance; with no price, why there is none. */
export function spendRows(card: Spending): SpendRow[] {
  const { spend, tool } = card
  if (!spend) return []
  const { price } = spend
  const what = spend.what ?? (spend.quote === 'lost' && spend.makes !== 'other' ? 'Not known. The call points to an earlier quote.' : undefined)
  return [
    ...(what !== undefined ? [{ label: 'What', value: what }] : []),
    ...(spend.model !== undefined ? [{ label: 'Model', value: spend.model }] : []),
    ...(price === undefined ? [{ label: 'Price', value: spend.quote === 'old' ? `${tool.label}'s quote is out of date` : `${tool.label} didn't give a price`, warn: true as const }]
      : price.balance !== undefined ? [{ label: 'Balance', value: `${creditsText(price.balance)}${price.after !== undefined ? `, ${creditAmount(price.after)} after` : ''}` }] : []),
  ]
}

/** Under Approve: what pressing it spends. */
export function spendCaption(card: Spending): string | null {
  if (card.movesMoney) return 'This moves real money. Every payment asks first.'
  if (!card.spend) return null
  const { price } = card.spend
  if (price === undefined) return `This ${card.spend.maybe ? 'may spend' : 'spends'} credits. Ask for the price first if you're not sure.`
  const amount = creditAmount(price.credits)
  return `Spends ${amount} ${card.tool.label} ${amount === '1' ? 'credit' : 'credits'} now. Every spend asks first.`
}

/** In the panel, over the call's own inputs: where the rows come from. */
export const spendSource = (card: Spending): string | null =>
  card.spend?.price !== undefined || card.spend?.quote === 'old' ? `These details are from ${card.tool.label}'s quote for this call. What goes out is below, as it's sent.` : null
