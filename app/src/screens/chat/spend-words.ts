// What a card says about a call that spends (shared/spend.ts), as pure functions: SpendRows.tsx draws the rows. The
// values are the tool's own quote, cleaned by the server and shown as plain text beside our labels, never as our words.
import type { ActionCard } from '../../../shared/contract/actions'
import { creditAmount, creditsText } from '../../../shared/spend'
import { humanize, isUnreviewed } from './unreviewed'
import type { ArgRow } from './unreviewed'

/** The words of a card that spends, by its tool's name: "Higgsfield". */
type Spending = Pick<ActionCard, 'state' | 'spend' | 'movesMoney' | 'tool'>

const MONEY_WORDS = new Set(['amount', 'total', 'subtotal', 'price', 'cost', 'budget', 'bid'])
/** What a payment is called: how much, when a figure's name ends in it (`refund: 25`, never `refund_order: 1001`). */
const PAYMENT_WORDS = new Set(['refund', 'payment', 'payout', 'fee', 'charge', 'credit', 'deposit'])
/** What a name with a money word in it says instead of how much: a price's id, an amount's currency. */
const NOT_MONEY = new Set(['id', 'currency', 'code', 'type', 'count', 'name'])

/** A figure, as a number or in a string: 5000, "25.00", "$1,200", "25 USD", "USD 25". Never an id ("price_1Nq"). */
const FIGURE = /^"?(?:[A-Z]{3}\s?)?[$€£¥]?\s?\d[\d.,]*(?:\s?[A-Za-z]{3})?"?$/

/** The words of a name or a title, lower case, each as one thing ("line_items[0].amounts" is line, item, amount). */
const wordsOf = (text: string): string[] => text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean).map(w => w.replace(/s$/, ''))

/** Whether an input's line ("amount.value: 25") says how much money: by its name's own words, with a figure for its value. */
export function saysAmount(line: string): boolean {
  const at = line.indexOf(': ')
  const words = wordsOf(line.slice(0, at))
  const last = words.at(-1) === 'value' ? words.at(-2) : words.at(-1)
  return at > 0 && last !== undefined && FIGURE.test(line.slice(at + 2)) && !NOT_MONEY.has(last) && (PAYMENT_WORDS.has(last) || words.some(x => MONEY_WORDS.has(x)))
}

/** Whether the call is about money by its tool's name (the title) or its path, while no input reads as how much. */
export function amountUnread(card: Pick<ActionCard, 'title' | 'lines'>): boolean {
  if (card.lines.some(saysAmount)) return false
  const path = card.lines.filter(l => /^(?:path|url|uri|endpoint|route): /i.test(l))
  return [card.title, ...path].flatMap(wordsOf).some(w => MONEY_WORDS.has(w) || PAYMENT_WORDS.has(w) || w === 'pay' || w === 'transfer')
}

/**
 * The inputs of a payment, or of a tool nobody has reviewed (which may be one), with how much first, so it is read first
 * and a long call never hides it; any other card's as they came.
 */
export const amountFirst = (card: Pick<ActionCard, 'movesMoney' | 'lines' | 'guardrail' | 'batch'>): string[] =>
  card.movesMoney || isUnreviewed(card) ? [...card.lines.filter(saysAmount), ...card.lines.filter(l => !saysAmount(l))] : card.lines

/**
 * A payment's rows by their whole path in plain words, never shortened, so each says what it is of: `transfer.amount` reads
 * "Transfer amount" and `items[1].amount` "Items 2 amount". A name that isn't plain words, or that would read like another
 * row's, stays as the tool wrote it.
 */
export function moneyLabels(rows: readonly ArgRow[]): string[] {
  const words = rows.map(r => (!r.rawLabel || r.label.includes('["') ? r.label
    : humanize(r.label.replace(/\[(\d+)\]/g, (_, n: string) => ` ${Number(n) + 1}`).replace(/\./g, ' ')).replace(/ +/g, ' ')))
  const uses = new Map<string, number>()
  for (const w of words) uses.set(w, (uses.get(w) ?? 0) + 1)
  return rows.map((r, i) => (words[i] !== '' && uses.get(words[i]!) === 1 ? words[i]! : r.label))
}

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
export function spendCaption(card: Spending & Pick<ActionCard, 'lines'>): string | null {
  if (card.movesMoney) {
    return card.lines.some(saysAmount) ? 'This tool can move real money, so it always asks first.'
      : "This tool can move real money, and this card shows no amount. Ask about it if you're not sure."
  }
  if (!card.spend) return null
  const { price } = card.spend
  if (price === undefined) return `This ${card.spend.maybe ? 'may spend' : 'spends'} credits. Ask for the price first if you're not sure.`
  const amount = creditAmount(price.credits)
  return `Spends ${amount} ${card.tool.label} ${amount === '1' ? 'credit' : 'credits'} now. Every spend asks first.`
}

/** In the panel, over the call's own inputs: where the rows come from. */
export const spendSource = (card: Spending): string | null =>
  card.spend?.price !== undefined || card.spend?.quote === 'old' ? `These details are from ${card.tool.label}'s quote for this call. What goes out is below, as it's sent.` : null
