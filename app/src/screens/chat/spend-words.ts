// What a card says about a call that spends (shared/spend.ts), as pure functions: SpendRows.tsx draws the rows. The
// values are the tool's own quote, cleaned by the server and shown as plain text beside our labels, never as our words.
import type { ActionCard } from '../../../shared/contract/actions'
import { creditAmount, creditsText } from '../../../shared/spend'
import { MONEY_ROWS } from './ask-look'
import { ARGS_SHOWN, humanize, readPath } from './unreviewed'
import type { ArgRow } from './unreviewed'

/** The words of a card that spends, by its tool's name: "Higgsfield". */
type Spending = Pick<ActionCard, 'state' | 'spend' | 'movesMoney' | 'tool'>

const MONEY_WORDS = new Set(['amount', 'total', 'subtotal', 'price', 'cost', 'budget', 'bid'])
/** Last words of a name that says something other than how much: a price's id, an amount's currency, how many, when. */
const NOT_MONEY = new Set(['id', 'ids', 'uuid', 'currency', 'code', 'type', 'count', 'name', 'quantity', 'qty', 'date', 'at', 'timestamp', 'phone', 'version'])
/** Names of what is added to or taken off a payment: never the amount that leads while there is another. */
const EXTRA_WORDS = new Set(['fee', 'fees', 'tax', 'taxes', 'tip', 'tips', 'discount', 'discounts'])

/** A value that reads like money: 5000, -5000, 1e21, "25.00", "$1,200", "USD 25000.00", "25 USD", "$25k". Never an id ("price_1Nq") or a bank account ("GB12"). */
const FIGURE = /^[-+(]?\s?(?:[A-Za-z]{3}\s?|[A-Za-z]{1,3}\.?\s|[A-Z]{1,2}(?=\p{Sc}))?(?:\p{Sc}\s?)?[-+]?\d[\d.,'\s]*(?:[eE][-+]?\d+)?\s?\p{Sc}?(?:[kKmMbB]n?|\s?[A-Za-z]{3}|\s[A-Za-z]{1,10})?\)?$/u

const wordsIn = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean)
/** An input's path as its names, list positions left out: `items[0].amount.value` is items, amount, value. */
const namesIn = (path: string): string[] => path.split(/\.|\[\d+\]/).filter(Boolean)
const isMoney = (name: string): boolean => wordsIn(name).some(w => MONEY_WORDS.has(w) || MONEY_WORDS.has(w.replace(/s$/, '')))
const isExtra = (name: string): boolean => wordsIn(name).some(w => EXTRA_WORDS.has(w))

/** An input's line as its path and its value as sent; a line that isn't one (no inputs) has neither. */
function readLine(line: string): { path: string; value: string } {
  const p = readPath(line)
  return p ? { path: p.path, value: line.slice(p.end + 2) } : { path: '', value: '' }
}

/** Whether an input could be how much: its value reads like money and its name doesn't say it's something else. */
function couldBeAmount(line: string): boolean {
  const { path, value } = readLine(line)
  return FIGURE.test(value.replace(/^"|"$/g, '').trim()) && !NOT_MONEY.has(wordsIn(namesIn(path).at(-1) ?? '').at(-1) ?? '')
}

/** Whether an input's line ("amount.value: 25") says how much money by its name's own words, not only by its value. */
export const saysAmount = (line: string): boolean => couldBeAmount(line) && namesIn(readLine(line).path).some(isMoney)

/** Names of whoever the money goes to; a name that starts with "to" (to, toAccount) is one too. */
const PAYEE_WORDS = new Set(['recipient', 'recipients', 'receiver', 'receivers', 'payee', 'beneficiary', 'destination', 'customer', 'vendor', 'supplier'])
/** What a name with a payee word in it says instead of who: how they're named, or words for them. */
const NOT_WHO = new Set(['type', 'kind', 'count', 'note', 'message'])
const isPayee = (name: string): boolean => { const w = wordsIn(name); return w[0] === 'to' || w.some(x => PAYEE_WORDS.has(x)) }
const isCurrency = (name: string): boolean => wordsIn(name).includes('currency')

/** What an input's line says of a payment by its name: how much, in what currency or who gets it. Null for anything else. */
function moneyPart(line: string): 'amount' | 'currency' | 'payee' | null {
  if (saysAmount(line)) return 'amount'
  const { path, value } = readLine(line)
  const names = namesIn(path)
  if (names.length === 0 || /^(?:true|false|null|""|\[\]|\{\})$/.test(value)) return null
  if (value.startsWith('"') && names.some(isCurrency)) return 'currency'
  // The lines of a postal address say where, not who.
  const inAddress = names.slice(0, -1).some(n => wordsIn(n).includes('address'))
  return names.some(isPayee) && !inAddress && !NOT_WHO.has(wordsIn(names.at(-1)!).at(-1) ?? '') ? 'payee' : null
}

/**
 * A payment's inputs with what the person approves first: one amount, its currency and who gets it (each from outside a
 * list when there is one there), then every other input that could be an amount, whatever its name, then the other
 * currencies and payee details, then the rest. Any other card's as they came.
 */
export function amountFirst(card: Pick<ActionCard, 'movesMoney' | 'lines'>): string[] {
  if (!card.movesMoney) return card.lines
  const inputs = card.lines.map(line => {
    const { path } = readLine(line)
    return { line, part: moneyPart(line), money: couldBeAmount(line), extra: namesIn(path).some(isExtra), listed: /\[\d/.test(path) }
  })
  type Input = (typeof inputs)[number]
  const first = (is: (x: Input) => boolean) => inputs.find(x => is(x) && !x.listed) ?? inputs.find(is)
  // An amount by name, then one only its value suggests; a fee, a tax, a tip or a discount leads only when it is all there is.
  const amount = first(x => x.part === 'amount' && !x.extra) ?? first(x => x.money && x.part === null && !x.extra) ?? first(x => x.money && !x.extra) ?? first(x => x.money)
  const currency = first(x => x.part === 'currency' && !x.extra) ?? first(x => x.part === 'currency')
  const lead = new Set([amount, currency, first(x => x.part === 'payee')].filter(x => x !== undefined))
  const others = inputs.filter(x => !lead.has(x))
  return [...lead, ...others.filter(x => x.money), ...others.filter(x => !x.money && x.part !== null), ...others.filter(x => !x.money && x.part === null)].map(x => x.line)
}

/**
 * How many inputs a payment's card shows: every one that could be an amount, up to as many as the panel opens with, beside
 * the leading currency and payee; then the other currencies and payee details while there is room.
 */
export const moneyRows = (lines: readonly string[]): number =>
  Math.min(ARGS_SHOWN + 2, Math.max(MONEY_ROWS, lines.filter(l => couldBeAmount(l) || moneyPart(l) !== null).length))

/**
 * A payment's rows, each by a plain name with what it is of: `tax.amount.value` reads "Tax amount" and `recipient.email`
 * "Recipient email". Rows of one list that would read alike take their position ("Items amount 2"), other rows that would
 * are named in full. Only a name no words can tell apart, or one that isn't plain words, stays as the tool wrote it.
 */
export function moneyLabels(rows: readonly ArgRow[]): string[] {
  const named = rows.map(({ label, rawLabel }) => {
    const names = namesIn(label)
    if (!rawLabel || label.includes('["') || names.length === 0) return { short: label, item: null, full: label, shape: label }
    const shape = label.replace(/\[\d+\]/g, '[]')
    // "value" under a name says nothing of its own.
    const said = names.length > 1 && names.at(-1)!.toLowerCase() === 'value' ? names.slice(0, -1) : names
    const payee = said.findLastIndex(isPayee)
    const own = said.findLastIndex(n => isMoney(n) || isCurrency(n))
    const extra = said.findIndex(isExtra)
    // A payee's detail starts at the payee; anything else at the name above it, or at the fee or tax it is part of.
    const from = extra >= 0 ? extra : own < 0 && payee >= 0 ? payee : Math.max(0, (own < 0 ? said.length - 1 : own) - 1)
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
