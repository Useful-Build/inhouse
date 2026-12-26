// The Shopify search-query builder. Typed clauses in, one query string out. Every caller value sits inside a quoted
// value with `\` and `"` backslash-escaped; instants are whole minutes (rangeClause) and single-quoted; clauses are joined by a space
// (implicit AND). Nothing is ever concatenated outside a quoted value, so caller text can't add a clause.
// The recorded upstream's parser (app/test/upstreams/shopify/query.ts) reads exactly this grammar back.
// Docs read 2026-11-20: https://shopify.dev/docs/api/usage/search-syntax
import { QUERY_INSTANT, type Clause, type EqClause } from './documents'

export const quoteValue = (value: string): string => `"${value.replace(/[\\"]/g, c => `\\${c}`)}"`

type RangeField = Extract<Clause, { kind: 'range' }>['field']

export const MINUTE_MS = 60_000

/** The whole minute a bound is sent as, never narrower than asked: `>=` floored, `<` ceiled (a whole minute stays). */
export const minuteBound = (op: '>=' | '<', ms: number): number => (op === '>=' ? Math.floor(ms / MINUTE_MS) : Math.ceil(ms / MINUTE_MS)) * MINUTE_MS

/**
 * A processed_at or updated_at bound as the hub sends it. Shopify reads such a bound to the minute (a bound
 * of `processed_at:<'2026-10-21T01:52:41Z'` left out an order processed at 01:52:32, as a bound of 01:52:00 would),
 * so a bound off the minute can miss records up to a minute inside it. The hub sends `minuteBound` instead, which only
 * ever widens the search, and each tool keeps only the records inside its exact instants. A `<` bound whose ceiling is
 * past the last instant a query can hold (the last minute of year 9999) is null: every instant is under it, so none is
 * sent and the tool's exact filter is the only one.
 */
export function rangeClause(field: RangeField, op: '>=', iso: string): Clause
export function rangeClause(field: RangeField, op: '<', iso: string): Clause | null
export function rangeClause(field: RangeField, op: '>=' | '<', iso: string): Clause | null {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) throw new Error('search: invalid instant')
  const bound = minuteBound(op, ms)
  const at = new Date(bound).toISOString().replace(/\.\d{3}Z$/, 'Z')
  if (QUERY_INSTANT.test(at)) return { kind: 'range', field, op, at }
  if (op === '<' && bound > ms) return null
  throw new Error('search: instant out of range')
}

/** The `>=` and `<` clauses for an optional [from, to) window (rangeClause), lower bound first. */
export function rangeClauses(field: RangeField, from: string | undefined, to: string | undefined): Clause[] {
  const out: Clause[] = []
  if (from !== undefined) out.push(rangeClause(field, '>=', from))
  const upper = to === undefined ? null : rangeClause(field, '<', to)
  if (upper !== null) out.push(upper)
  return out
}

const eq = (c: EqClause): string => `${c.negate ? '-' : ''}${c.field}:${quoteValue(c.value)}`

function clause(c: Clause): string {
  switch (c.kind) {
    case 'eq':
      return eq(c)
    case 'range':
      if (!QUERY_INSTANT.test(c.at)) throw new Error('search: instant not normalised')
      return `${c.field}:${c.op}'${c.at}'`
    case 'below':
      if (!Number.isSafeInteger(c.value)) throw new Error('search: bad number')
      return `${c.field}:<${c.value}`
    case 'phrase':
      return quoteValue(c.value)
    case 'any':
      if (c.of.length < 2 || c.of.some(o => o.negate)) throw new Error('search: bad OR group')
      return `(${c.of.map(eq).join(' OR ')})`
  }
}

/** The query string, or undefined when there are no clauses (the variable is then omitted). */
export function buildQuery(clauses: readonly Clause[]): string | undefined {
  return clauses.length === 0 ? undefined : clauses.map(clause).join(' ')
}

/** One page's variables: the page size asked for or the tool's own, the query, and the cursor when there is one. */
export function pageVariables(i: { first?: number | undefined; after?: string | undefined }, defaultFirst: number, clauses: readonly Clause[]): Record<string, unknown> {
  const query = buildQuery(clauses)
  return { first: i.first ?? defaultFirst, ...(query === undefined ? {} : { query }), ...(i.after === undefined ? {} : { after: i.after }) }
}

/** Orders that can hold a refund. */
export const REFUNDED_ORDERS: Clause = {
  kind: 'any',
  of: [
    { kind: 'eq', field: 'financial_status', value: 'refunded' },
    { kind: 'eq', field: 'financial_status', value: 'partially_refunded' },
  ],
}
