// Card details, read inside BrandAgent: the egress holds no hub binding but ReadGateway, so the
// outbox's request asks the object (`BrandAgentRpc.cardFacts`), as it does for the accounts (hub-accounts.ts). The hub
// reads the write store (ConnectGateway.cardFacts), and a stock change's names over the read connection
// (ConnectGateway.cardStock); the answer is copied out and released (shared/rpc-answer.ts), its
// orders' part captured for the fetch leak check as customer and order data (egress/taint.ts, decision L2; the variants'
// catalogue data stays fetchable, #563), then cleaned and handed
// back as plain data (outbox/detail.ts). Display only: the caller stores it beside the card, never in words the agent
// reads.
//
// Fail closed to "no facts": a slow hub (past `CARD_FACTS_TIMEOUT_MS`), an error, an answer that doesn't read, or a
// capture that fails answers null, and the card shows its ids only. A card is never refused for want of them.
import type { CallerScope, CardFactsRequest, CardStockIds, CardRefundFacts, ConnectGateway } from '../../../hub/index/contract.ts'
import { readCardFacts, readStockFacts } from '../../outbox/detail.ts'
import type { CardFactsAsk, CleanCardFacts } from '../../outbox/detail.ts'
import { safeError } from '../../safe-error.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'

/** How long a request waits for the store's facts before it makes the card without them. */
export const CARD_FACTS_TIMEOUT_MS = 5_000

export interface CardFactsDeps {
  connect: Pick<ConnectGateway, 'cardFacts' | 'cardStock'>
  requestId: string
  /** Stores the answer's private tokens (egress/taint.ts `capture`, source `hub` with no tool: read in full). */
  captureTaint(body: string): Promise<void>
  log(e: Record<string, unknown>): void
  timeoutMs?: number
}

const TIMED_OUT = Symbol('timed out')

/** The store's facts for one request, cleaned, or null (logged with a closed reason only: never a name or an id). */
export async function cardFactsVia(d: CardFactsDeps, ask: CardFactsAsk): Promise<CleanCardFacts | null> {
  const { stock, ...req } = ask
  const none = req.orderIds.length === 0 && req.variantIds.length === 0 && req.refund === undefined && req.discountCode === undefined
  const [facts, names] = await Promise.all([
    none ? null : storeFacts(d, req),
    stock === undefined ? null : stockFacts(d, req, stock),
  ])
  if (names === null) return facts
  return { ...(facts ?? { orders: null, variants: null }), stock: names }
}

/** One hub answer as it came, or `TIMED_OUT` or `THREW`, logged. */
async function asked(d: CardFactsDeps, ask: (scope: CallerScope) => Promise<unknown>): Promise<unknown> {
  const scope: CallerScope = { kind: 'server', job: 'actions.card_facts', requestId: d.requestId }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<typeof TIMED_OUT>(resolve => { timer = setTimeout(() => resolve(TIMED_OUT), d.timeoutMs ?? CARD_FACTS_TIMEOUT_MS) })
    const raw = await Promise.race([ask(scope), deadline])
    if (raw === TIMED_OUT) d.log({ event: 'card_facts_unread', why: 'timeout' })
    return raw
  } catch (err) {
    d.log({ event: 'card_facts_unread', why: 'threw', error: safeError(err) })
    return TIMED_OUT
  } finally {
    clearTimeout(timer)
  }
}

/** A stock change's names, or null: the card then shows the ids. Catalogue data, so it isn't captured for the leak check. */
async function stockFacts(d: CardFactsDeps, req: CardFactsRequest, stock: CardStockIds): Promise<CleanCardFacts['stock'] | null> {
  const raw = await asked(d, scope => settledAnswer(d.connect.cardStock(scope, { accountId: req.accountId, shop: req.expect.shop, ...stock })))
  if (raw === TIMED_OUT) return null
  const read = readStockFacts(raw, stock)
  if (read.facts === null) d.log({ event: 'card_facts_unread', why: read.why })
  return read.facts
}

async function storeFacts(d: CardFactsDeps, req: CardFactsRequest): Promise<CleanCardFacts | null> {
  const raw = await asked(d, scope => settledAnswer(d.connect.cardFacts(scope, req)))
  if (raw === TIMED_OUT) return null
  const read = readCardFacts(raw, req)
  if (read.facts === null) {
    d.log({ event: 'card_facts_unread', why: read.why })
    return null
  }
  if (req.refund !== undefined && read.facts.refund === undefined) d.log({ event: 'card_facts_unread', why: 'refund' })
  try {
    // The orders' part as it came (before cleaning), so every token of an order the store sent is captured: its id, name,
    // customer and total are customer and order data (decision L2). The variants' part is catalogue data (product and
    // variant ids, titles, SKUs), which L2 keeps fetchable, so it isn't captured. Of a refund, its amounts and lines' ids are
    // the order's; what the lines sold is catalogue data too.
    const { orders, refund } = (raw as { value: { orders: unknown; refund?: CardRefundFacts } }).value
    const ofOrder = refund && { suggestedMinor: refund.suggestedMinor, lines: refund.lines.map(l => l.id), payments: refund.payments.map(p => p.minor) }
    if (orders !== null || ofOrder !== undefined) await d.captureTaint(JSON.stringify({ orders, refund: ofOrder }))
  } catch (err) {
    d.log({ event: 'card_facts_unread', why: 'taint', error: safeError(err) })
    return null
  }
  return read.facts
}
