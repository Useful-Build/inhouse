// One operation of the fake Shopify write upstream: the document it answers and what it does to the fake
// store. No npm packages (bundled into the hub's test build). The faults (`timeout`, `broken_body`, `throttle`) are the
// server's; an operation answers `succeed` and `refuse`.
//
// Each operation names the exact document it answers (`document`), written here in the fake and
// never imported from the hub, and the fake answers only a request whose text reads the same (../gql.ts). A query (a
// refund's lookup, the shop's currency) is an operation too; it changes nothing and is logged as a read.
import type { FakeShopifyWriteUpstream } from '../server.js'

export interface FakeWriteOp<K extends string = string> {
  /** The operation key its fault switch and call log use. */
  key: K
  /** `mutation` changes the store and is logged as a write; `query` only reads. */
  kind: 'query' | 'mutation'
  /** The GraphQL operation name it answers (`mutation <name>`, `query <name>`). */
  name: string
  /** The exact document it answers, for these variables (a tags call has one root field per order). */
  document(variables: Record<string, unknown>): string
  /** The first root field's name, for a broken body. */
  root: string
  /** The query cost Shopify would ask for (the throttle fault reports it). */
  cost(variables: Record<string, unknown>): number
  /**
   * A scope the fake's grant must hold for this document (a read scope is also held through its write scope); without it
   * the fake answers ACCESS_DENIED and runs nothing, as Shopify does.
   */
  needs?: string
  /**
   * The mutation takes `@idempotent(key: $idempotencyKey)`: the same key twice runs once (`../server.ts`). `refused` is its
   * answer to an idempotency error: no result, and that one user error as its document selects it (`field: null`).
   */
  idempotent?: { refused(code: IdempotencyCode): Record<string, unknown> }
  /** The answer's `data`; `refuse` answers every root field with a user error and changes nothing. */
  run(fake: FakeShopifyWriteUpstream, variables: Record<string, unknown>, refuse: boolean): Record<string, unknown>
}

export const userError = (field: string[], message: string) => ({ field, message })

/** Shopify's idempotency user errors and their messages (implementing-idempotency, read 2026-12-11). */
export const IDEMPOTENCY_ERRORS = {
  IDEMPOTENCY_KEY_PARAMETER_MISMATCH: 'The same idempotency key cannot be used with different operation parameters.',
  IDEMPOTENCY_CONCURRENT_REQUEST: 'This request is currently in progress, please try again.',
} as const
export type IdempotencyCode = keyof typeof IDEMPOTENCY_ERRORS

/** The `$id0`, `$id1`, ... variables, up to the first gap. */
export function numberedIds(variables: Record<string, unknown>): string[] {
  const ids: string[] = []
  for (let i = 0; typeof variables[`id${i}`] === 'string'; i++) ids.push(variables[`id${i}`] as string)
  return ids
}

export const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {})
