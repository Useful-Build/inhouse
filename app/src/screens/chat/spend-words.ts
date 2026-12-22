// What a card says about a call that spends (shared/spend.ts), as pure functions: SpendRows.tsx draws the rows. The
// values are the tool's own quote, cleaned by the server and shown as plain text beside our labels, never as our words.
import type { ActionCard } from '../../../shared/contract/actions'
import { creditAmount, creditsText } from '../../../shared/spend'
import { MONEY_ROWS } from './ask-look'
import { ARGS_SHOWN, humanize } from './unreviewed'
import type { ArgRow } from './unreviewed'

/** The words of a card that spends, by its tool's name: "Higgsfield". */
type Spending = Pick<ActionCard, 'state' | 'spend' | 'movesMoney' | 'tool'>

const MONEY_WORDS = new Set(['amount', 'total', 'subtotal', 'price', 'cost', 'budget', 'bid'])
/** What a name with a money word in it says instead of how much: a price's id, an amount's currency. */
const NOT_MONEY = new Set(['id', 'ids', 'currency', 'code', 'type', 'count', 'name'])

/** A figure, as a number or in a string: 5000, "25.00", "$1,200", "25 USD". Never an id ("price_1Nq"). */
const FIGURE = /^"?[$€£¥]?\s?\d[\d.,]*(?:\s?[A-Za-z]{3})?"?$/

const wordsIn = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean)
/** An input's path as its names, list positions left out: `items[0].amount.value` is items, amount, value. */
const namesIn = (path: string): string[] => path.split(/\.|\[\d+\]/).filter(Boolean)

/** Whether an input's line ("amount.value: 25") says how much money: by its name's own words, with a figure for its value. */
export function saysAmount(line: string): boolean {
  const at = line.indexOf(': ')
  const words = wordsIn(line.slice(0, at))
  return at > 0 && FIGURE.test(line.slice(at + 2)) && words.some(x => MONEY_WORDS.has(x)) && !NOT_MONEY.has(words.at(-1)!)
}

/** Names of whoever the money goes to; a name that starts with "to" (to, toAccount) is one too. */
const PAYEE_WORDS = new Set(['recipient', 'recipients', 'receiver', 'receivers', 'payee', 'beneficiary', 'destination', 'customer', 'vendor', 'supplier'])
/** What a name with a payee word in it says instead of who: how they're named, or words for them. */
const NOT_WHO = new Set(['type', 'kind', 'count', 'note', 'message'])
const isPayee = (name: string): boolean => { const w = wordsIn(name); return w[0] === 'to' || w.some(x => PAYEE_WORDS.has(x)) }
const isCurrency = (name: string): boolean => wordsIn(name).includes('currency')

type MoneyPart = 'amount' | 'currency' | 'payee'
const MONEY_PARTS: readonly MoneyPart[] = ['amount', 'currency', 'payee']

/** What an input's line says of a payment: how much, in what currency or who gets it. Null for anything else. */
function moneyPart(line: string): MoneyPart | null {
  if (saysAmount(line)) return 'amount'
  const at = line.indexOf(': ')
  const names = namesIn(line.slice(0, Math.max(0, at)))
  const value = line.slice(at + 2)
  if (names.length === 0 || /^(?:true|false|null|""|\[\]|\{\})$/.test(value)) return null
  if (value.startsWith('"') && names.some(isCurrency)) return 'currency'
  // The lines of a postal address say where, not who.
  const inAddress = names.slice(0, -1).some(n => wordsIn(n).includes('address'))
  return names.some(isPayee) && !inAddress && !NOT_WHO.has(wordsIn(names.at(-1)!).at(-1) ?? '') ? 'payee' : null
}

/**
 * A payment's inputs with what the person approves first: one amount, its currency and who gets it (each from outside a
 * list when there is one there), then the others like them as sent, then the rest. Any other card's as they came.
 */
export function amountFirst(card: Pick<ActionCard, 'movesMoney' | 'lines'>): string[] {
  if (!card.movesMoney) return card.lines
  const inputs = card.lines.map(line => ({ line, part: moneyPart(line), listed: /^[^:]*\[\d/.test(line) }))
  const lead = MONEY_PARTS.map(p => inputs.find(x => x.part === p && !x.listed) ?? inputs.find(x => x.part === p)).filter(x => x !== undefined)
  const others = inputs.filter(x => !lead.includes(x))
  return [...lead, ...others.filter(x => x.part !== null), ...others.filter(x => x.part === null)].map(x => x.line)
}

/** How many inputs a payment's card shows: every amount, currency and payee, up to as many as the panel opens with. */
export const moneyRows = (lines: readonly string[]): number =>
  Math.min(ARGS_SHOWN, Math.max(MONEY_ROWS, lines.filter(l => moneyPart(l) !== null).length))

/**
 * A payment's rows, each by a plain name: `transfer.amount.value` reads "Amount" and `recipient.email` "Recipient email".
 * Rows of one list that would read alike take their position ("Amount 2"), other rows that would are named in full
 * ("Fee amount"). Only a name no words can tell apart, or one that isn't plain words, stays as the tool wrote it.
 */
export function moneyLabels(rows: readonly ArgRow[]): string[] {
  const named = rows.map(({ label, rawLabel }) => {
    const names = namesIn(label)
    if (!rawLabel || label.includes('["') || names.length === 0) return { short: label, item: null, full: label, shape: label }
    const shape = label.replace(/\[\d+\]/g, '[]')
    // "value" under a name says nothing of its own.
    const said = names.length > 1 && names.at(-1)!.toLowerCase() === 'value' ? names.slice(0, -1) : names
    const from = said.findLastIndex(n => wordsIn(n).some(w => MONEY_WORDS.has(w)) || isCurrency(n) || isPayee(n))
    const short = humanize(said.slice(from).join(' '))
    const item = /\[(\d+)\]/.exec(label)
    const full = humanize(label.replace(/\.value$/i, '').replace(/\[(\d+)\]/g, (_, n: string) => ` ${Number(n) + 1}`).replace(/\./g, ' '))
    return { short, item: item && `${short} ${Number(item[1]) + 1}`, full, shape }
  })
  const shapes = new Map<string, Set<string>>()
  const uses = new Map<string, number>()
  for (const n of named) {
    shapes.set(n.short, (shapes.get(n.short) ?? new Set()).add(n.shape))
    for (const name of new Set([n.short, n.item, n.full])) if (name !== null) uses.set(name, (uses.get(name) ?? 0) + 1)
  }
  return named.map((n, i) => {
    if (uses.get(n.short) === 1) return n.short
    if (n.item !== null && uses.get(n.item) === 1 && shapes.get(n.short)!.size === 1) return n.item
    return uses.get(n.full) === 1 ? n.full : rows[i]!.label
  })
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
