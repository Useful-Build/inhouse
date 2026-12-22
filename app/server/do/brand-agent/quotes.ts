// The price quotes a turn's reads answered with (egress/spend-quote.ts), kept on the turn's own row (`turns.quotes_json`)
// until the call that spends one asks for its card (outbox/spend.ts). They belong to the person whose task the turn is:
// a quote is found only from a turn of the same chat and the same owner.
import type { KeptQuote, QuoteKey, SpendQuote } from '../../outbox/spend.ts'

/** The most quotes one turn keeps, the newest. */
export const QUOTES_PER_TURN = 20
/** How many of the chat's turns with a quote a call looks back through. Past them a quote is long out of date. */
const TURNS_BACK = 20

const write = (sql: SqlStorage, turnId: string, quotes: readonly KeptQuote[]) =>
  sql.exec('UPDATE turns SET quotes_json = ? WHERE turn_id = ?', JSON.stringify(quotes), turnId)

/** Keeps a quote with its turn; the same ref answered again is the tool's price now, so it replaces the earlier answer. */
export function keepQuote(sql: SqlStorage, turnId: string, quote: SpendQuote, nowMs: number): void {
  const row = sql.exec<{ quotes_json: string | null }>('SELECT quotes_json FROM turns WHERE turn_id = ?', turnId).toArray()[0]
  if (row === undefined) throw new Error('quotes: no such turn')
  const held = row.quotes_json === null ? [] : JSON.parse(row.quotes_json) as KeptQuote[]
  const same = (q: KeptQuote) => q.accountId === quote.accountId && q.tool === quote.tool && q.ref === quote.ref
  write(sql, turnId, [...held.filter(q => !same(q)), { ...quote, atMs: nowMs }].slice(-QUOTES_PER_TURN))
}

/** The quote a call stands for, as it was before this take, which marks it used; null when this person's task has no such quote. */
export function takeQuote(sql: SqlStorage, turnId: string, key: QuoteKey): KeptQuote | null {
  const rows = sql.exec<{ turn_id: string; quotes_json: string }>(
    `SELECT t.turn_id, t.quotes_json FROM turns t JOIN turns me ON me.chat_id = t.chat_id AND me.owner_id = t.owner_id
      WHERE me.turn_id = ? AND t.quotes_json IS NOT NULL ORDER BY t.ord DESC LIMIT ${TURNS_BACK}`, turnId,
  ).toArray()
  for (const row of rows) {
    const quotes = JSON.parse(row.quotes_json) as KeptQuote[]
    const found = quotes.find(q => q.accountId === key.accountId && q.tool === key.tool && q.ref === key.ref)
    if (found === undefined) continue
    write(sql, row.turn_id, quotes.map(q => (q === found ? { ...q, used: true as const } : q)))
    return found
  }
  return null
}
