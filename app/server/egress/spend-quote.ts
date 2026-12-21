// The price quote in a connection read's answer, for the approval card of the call that spends it (outbox/spend.ts).
// Read here because this is the one place our server holds both what it sent and what the tool's own server answered,
// before the agent sees either. An answer with no quote, or one that doesn't read strictly, keeps nothing: its call then
// says the price isn't known.
import { z } from 'zod'
import { callParams, QUOTE_REF } from '../../shared/spend.ts'
import { wordsOfParams } from '../outbox/spend.ts'
import type { SpendQuote } from '../outbox/spend.ts'
import { safeError } from '../safe-error.ts'

const Credits = z.number().min(0).max(1e9)
const QuoteAnswer = z.object({ quote_ref: z.string().regex(QUOTE_REF), cost: z.object({ credits: Credits, credits_exact: Credits.nullish() }) })

const number = (s: string | undefined): number | undefined => {
  const n = s === undefined ? Number.NaN : Number(s.replaceAll(',', ''))
  return Number.isFinite(n) ? n : undefined
}

/** The phrases read from an answer's prose. A request that holds one could be echoed back and pass for the tool's own word, so it is looked for in `params` as read too: sent as JSON text, that can hold a phrase escaped. */
const READ_FROM_PROSE = /quoted:|cost preflight for|workspace balance/i

/**
 * The quote in one answer, or null. Its price and ref are the answer's own data; how many, the model and the balance are
 * in its prose only ("Images quoted: 1.", "Workspace balance: 1.73 credits."), each left out when it isn't said that way, and none read when the request says such a thing itself.
 */
export function quoteOf(accountId: string, tool: string, args: Record<string, unknown>, answer: { texts: readonly string[]; structuredContent?: Record<string, unknown> }): SpendQuote | null {
  const parsed = QuoteAnswer.safeParse(answer.structuredContent)
  if (!parsed.success) return null
  const { quote_ref: ref, cost } = parsed.data
  const text = READ_FROM_PROSE.test(JSON.stringify([args, callParams(args)])) ? '' : answer.texts.join('\n')
  const count = number(/\b(?:Images|Videos|Audios|Clips) quoted: (\d{1,3})\b/.exec(text)?.[1])
  const model = /\bCost preflight for ([a-z0-9][a-z0-9_.-]{0,60}): /i.exec(text)?.[1]
  const balance = number(/\bWorkspace balance: (\d[\d,]{0,15}(?:\.\d{1,6})?) credits?\b/.exec(text)?.[1])
  return {
    accountId, tool, ref, credits: cost.credits_exact ?? cost.credits, ...(balance !== undefined ? { balance } : {}),
    ...wordsOfParams(callParams(args), { ...(model !== undefined ? { model } : {}), ...(count !== undefined && count >= 1 ? { count } : {}) }),
  }
}

/** Keeps a read's quote with its turn. Never fails the read: a quote that couldn't be kept leaves its card without a price. */
export type QuoteKeeper = (grant: { turnId: string; requestId?: string }, accountId: string | undefined, tool: string, args: Record<string, unknown>, answer: { texts: readonly string[]; structuredContent?: Record<string, unknown> }) => Promise<void>

export const quoteKeeper = (keep: (turnId: string, quote: SpendQuote) => Promise<void>): QuoteKeeper => async (grant, accountId, tool, args, answer) => {
  const quote = accountId === undefined ? null : quoteOf(accountId, tool, args, answer)
  if (quote === null) return
  try {
    await keep(grant.turnId, quote)
  } catch (err) {
    console.error({ event: 'egress_quote_not_kept', turnId: grant.turnId, requestId: grant.requestId ?? null, error: safeError(err) })
  }
}
