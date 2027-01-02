// What a card says about a call that spends (shared/spend.ts): what will be made, with which model, how many, and the
// price. The price is only ever the one the tool's own server answered to our server (egress/spend-quote.ts), kept in the
// object with the turn, and used only for the call that is exactly that quote: the same ref, connection, quote tool, task
// and person (do/brand-agent/quotes.ts). Anything else is a price nobody gave, and the card says so.
import { callParams, callSpends, carriesQuote, QUOTE_FRESH_MS, soleQuoteRef, spendTitle } from '../../shared/spend.ts'
import type { SpendMakes } from '../../shared/spend.ts'
import type { ActionCard } from '../../shared/contract/actions.ts'
import { SPEND_TEXT_MAX } from '../../shared/contract/actions.ts'
import type { ConnectionWriteToolFacts, Resolved, ResolveFacts } from '../permissions/types.ts'
import { cardText } from './detail.ts'

/** What will be made, from the request itself: the quote's as our server sent it, or the call's own as it goes out. */
export interface SpendWords { what?: string; model?: string; count?: number }
/** A quote a connection's read answered with, as our server read it. Outside text is cleaned and capped before it is kept. */
export interface SpendQuote extends SpendWords { accountId: string; tool: string; ref: string; credits: number; balance?: number }
/** The quote kept with its turn, at the object's clock; `used` once a card was made from it. */
export interface KeptQuote extends SpendQuote { atMs: number; used?: true }
/** Which quote a call stands for: the ref it carries, on the connection and from the read that prices the tool. */
export interface QuoteKey { accountId: string; tool: string; ref: string }
export type TakeQuote = (turnId: string, key: QuoteKey) => Promise<KeptQuote | null>

/** What `card_json` keeps for a spend. `quote`: `old`, its quote was used or out of date; `lost`, no answer of ours holds it. `money`: real money, with no price or quote; `billed`: the service bills each run, and the call moves none. */
export interface StoredSpend extends SpendWords { makes: SpendMakes; price?: { credits: number; balance?: number; atMs: number }; quote?: 'old' | 'lost'; maybe?: true; money?: true; billed?: true }

/** "z_image" as "Z Image": a model's id in plain words. */
const modelWords = (id: string): string => id.split(/[_\-\s]+/).filter(Boolean).map(w => w[0]!.toUpperCase() + w.slice(1)).join(' ')

const COUNT_MAX = 1000
const countOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= COUNT_MAX ? v : undefined)

/** What a generate (or quote) request's own params say it makes, each part left out when it isn't plainly there. */
export function wordsOfParams(p: Record<string, unknown> | null, said: { model?: string; count?: number } = {}): SpendWords {
  const what = typeof p?.prompt === 'string' ? cardText(p.prompt, SPEND_TEXT_MAX.what) : undefined
  const id = said.model ?? (typeof p?.model === 'string' && p.model !== 'auto' ? p.model : undefined)
  const named = id === undefined ? undefined : cardText(modelWords(id), SPEND_TEXT_MAX.model - 12)
  const shape = typeof p?.aspect_ratio === 'string' && /^\d{1,4}:\d{1,4}$/.test(p.aspect_ratio) ? p.aspect_ratio : undefined
  const model = [named, shape].filter(x => x !== undefined).join(', ')
  const count = said.count ?? countOf(p?.count) ?? countOf(p?.batch_size)
  return { ...(what !== undefined ? { what } : {}), ...(model !== '' ? { model } : {}), ...(count !== undefined ? { count } : {}) }
}

const wordsOf = (w: SpendWords): SpendWords =>
  ({ ...(w.what !== undefined ? { what: w.what } : {}), ...(w.model !== undefined ? { model: w.model } : {}), ...(w.count !== undefined ? { count: w.count } : {}) })

/** A connected tool's call that spends: its tool as the hub lists it, and its arguments. */
function spendingCall(r: Resolved, f: ResolveFacts): { tool: ConnectionWriteToolFacts; args: Record<string, unknown> } | null {
  if (r.operation !== 'mcp.tool.call') return null
  const { tool: name, arguments: args } = r.args as { tool: string; arguments: Record<string, unknown> }
  const tool: ConnectionWriteToolFacts | undefined = f.connections.find(c => c.accountId === r.accountId)?.writeTools.find(t => t.name === name)
  return tool === undefined || !callSpends(tool, args) ? null : { tool, args }
}
/** Whether a call spends, without taking its quote. */
export const spendsOf = (r: Resolved, f: ResolveFacts): boolean => spendingCall(r, f) !== null

/**
 * What the card of a connected tool's call says it spends; null for a call that doesn't. Takes the call's quote, so each
 * quote prices one card: called only for a new card, after a repeat of a waiting one was answered from that one.
 */
export async function spendOfCall(r: Resolved, f: ResolveFacts, turnId: string | undefined, nowMs: number, take: TakeQuote | undefined): Promise<StoredSpend | null> {
  const call = spendingCall(r, f)
  if (call === null) return null
  const { tool, args } = call
  // Only the call's look of a quote says a tool no review names spends: no read of ours prices it either.
  if (tool.spends === undefined) return { makes: 'other', ...wordsOfParams(callParams(args)), quote: 'lost', maybe: true }
  // Real money has no quote of ours, and a quote's words speak of credits: the call's own inputs say what it does.
  if (tool.spends.money) return { makes: tool.spends.makes, money: true, ...(tool.spends.billed ? { billed: true } : {}) }
  const { makes, quotedBy } = tool.spends
  const ref = soleQuoteRef(args)
  if (ref !== null) {
    const kept = take !== undefined && turnId !== undefined && quotedBy !== undefined ? await take(turnId, { accountId: r.accountId, tool: quotedBy, ref }) : null
    if (kept === null) return { makes, quote: 'lost' }
    if (kept.used === true || nowMs - kept.atMs >= QUOTE_FRESH_MS) return { makes, ...wordsOf(kept), quote: 'old' }
    return { makes, ...wordsOf(kept), price: { credits: kept.credits, ...(kept.balance !== undefined ? { balance: kept.balance } : {}), atMs: kept.atMs } }
  }
  // The whole request goes out in the call: the card says what it asks for, and no one gave a price for it.
  const words = wordsOfParams(callParams(args))
  return { makes, ...words, ...(words.what === undefined && carriesQuote(args) ? { quote: 'lost' as const } : {}), ...(tool.spends.maybe ? { maybe: true as const } : {}) }
}

/** The stored title: what it makes and where, never the price (it goes out of date, and the agent reads this back). */
export const storedTitle = (s: StoredSpend | null, tool: string, title: string): string => (s === null ? null : spendTitle(s, { tool })) ?? title

/** The card's words on a spend at `atMs`: a price past its time is never shown as the price. */
export function cardSpend(s: StoredSpend, atMs: number): NonNullable<ActionCard['spend']> {
  const { price } = s
  const base = { makes: s.makes, ...wordsOf(s), ...(s.maybe ? { maybe: true as const } : {}) }
  if (price === undefined) return { ...base, ...(s.quote !== undefined ? { quote: s.quote } : {}) }
  const untilMs = price.atMs + QUOTE_FRESH_MS
  if (atMs >= untilMs) return { ...base, quote: 'old' }
  const after = price.balance === undefined ? undefined : price.balance - price.credits
  return {
    ...base,
    price: {
      credits: price.credits, ...(price.balance !== undefined ? { balance: price.balance } : {}), ...(after !== undefined && after >= 0 ? { after } : {}),
      until: { iso: new Date(untilMs).toISOString(), ms: untilMs },
    },
  }
}
