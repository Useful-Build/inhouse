// Stage 1 M5 (N63, N65; M5-G1a): what a background run may ask for, and the scope its request resolves to.
//
// Only `shopify.order.tag_add` is grantable in background work (Q5 = A). Its background scope is the shop, the sorted
// tags and the check: `{ check, shop, tags }`, so the existing `scope_key` equality (decide.ts `coversBackground`, the
// claim's grant path) binds the tags and the check with no new SQL. A chat grant (scope `{ shop }`) never matches one,
// and a grant for one tag never covers another tag or another check. Every other operation is refused
// `not_in_background` (decide.ts).
//
// The scope function: M5-V adds `backgroundScope(args, ctx)` to the operation entry
// (`outbox/operations/shopify-order-tag-add.ts`, V's file). Until V merges, `backgroundScopeOf` answers the shop plus
// the tags plus the check from this file's own helper; V switches its body to the entry's field, and the property tests
// here (background.test.ts) pin the shape either way.
import { PROACTIVE_BUDGET_MICRO } from '../../shared/contract/proactive.ts'
import type { Proposed, RefuseVerdict, Resolved, ResolveFacts, WriteOperationKey } from './types.ts'
import { payloadHashOf, resolve, scopeKeyOf } from './resolve.ts'

/** The operations a background run may ask for (Q5 = A). Everything else is refused `not_in_background`. */
export const BACKGROUND_OPERATIONS: readonly WriteOperationKey[] = ['shopify.order.tag_add']

export const isBackgroundOperation = (op: string): op is WriteOperationKey => (BACKGROUND_OPERATIONS as readonly string[]).includes(op)

/** A watchlist check's id (`watch_checks.id`, 0840: `wc_` and 22 characters). */
const CHECK_ID = /^wc_[A-Za-z0-9_-]{22}$/

/** The tags as the scope holds them: the JSON of the sorted list, exactly as given (no case folding: a mismatch asks). */
const tagsKey = (tags: readonly string[]): string => JSON.stringify([...tags].sort())

const tagsOf = (args: unknown): readonly string[] | null => {
  const tags = typeof args === 'object' && args !== null ? (args as { tags?: unknown }).tags : undefined
  return Array.isArray(tags) && tags.length > 0 && tags.every(t => typeof t === 'string') ? tags as string[] : null
}

/**
 * The background scope of a proposal already parsed by its entry, or null for an operation that has none (refused in
 * background work) or a check id of the wrong shape. Pure.
 */
export function backgroundScopeOf(op: WriteOperationKey, args: unknown, shop: string, check: string): Record<string, string> | null {
  if (!isBackgroundOperation(op) || !CHECK_ID.test(check) || shop.length === 0) return null
  const tags = tagsOf(args)
  return tags ? { check, shop, tags: tagsKey(tags) } : null
}

/**
 * Whether a resolved action carries its own background scope: exactly the keys `check`, `shop` and `tags`, the tags the
 * arguments name. `decideCore` refuses a background request that doesn't, so a request resolved with a chat's scope
 * (`{ shop }`) can never make or use a background grant that covers any tag.
 */
export function isBackgroundScoped(r: Pick<Resolved, 'operation' | 'args' | 'scope' | 'scopeKey'>): boolean {
  const { check, shop } = r.scope
  if (typeof check !== 'string' || typeof shop !== 'string') return false
  const want = backgroundScopeOf(r.operation, r.args, shop, check)
  return want !== null && scopeKeyOf(want) === scopeKeyOf(r.scope) && r.scopeKey === scopeKeyOf(want)
}

/**
 * `resolve` for a background run: the same resolution, then the operation's background scope in place of the chat's,
 * and the payload hash over that scope (so the row, its card and any grant made from it bind the tags and the check).
 * An operation with no background scope is refused `not_in_background` here already.
 */
export async function resolveBackground(f: ResolveFacts, p: Proposed, check: string): Promise<Resolved | { refuse: RefuseVerdict }> {
  const r = await resolve(f, p)
  if ('refuse' in r) return r
  const shop = r.scope.shop
  const scope = typeof shop === 'string' ? backgroundScopeOf(r.operation, r.args, shop, check) : null
  if (!scope) return { refuse: { verdict: 'refuse', reason: 'not_in_background' } }
  return {
    ...r,
    scope,
    scopeKey: scopeKeyOf(scope),
    payloadHash: await payloadHashOf({ operation: r.operation, accountId: r.accountId, accountGen: r.accountGen, scope, args: r.args }),
  }
}

/** SQL: `col` is a member id (`MEMBER_ID_PATTERN`, shared/contract/settings-table.ts: `m_` and 1 to 64 of `[A-Za-z0-9_-]`). */
const memberIdSql = (col: string) =>
  `(typeof(${col}) = 'text' AND ${col} GLOB 'm_?*' AND length(${col}) <= 66 AND substr(${col}, 3) NOT GLOB '*[^A-Za-z0-9_-]*')`

/** The contract's bound on an epoch and a revision (`ProactiveEpochSchema`, the gate row's `rev`). */
const COUNTER_MAX = 999_999_999

/**
 * The claim's read of the brand's switch (N54, N65): `proactive_gate`'s row is on at the epoch `epochSql` names. A SQL
 * twin of M5-S's `parseGate` plus `switchedOn` (server/proactive/gate.ts, #836, not on `main` yet; the claim is one
 * conditional statement, so it can't call the parse): every field that parse checks is checked here to the same bound,
 * so a row S calls corrupt never reads as on here. The quiet and brief times need no check of their own: the table's
 * CHECKs are the parse's pattern. Fails closed: no row, a value of the wrong type, a budget outside $10 to the code
 * maximum, a missing or malformed `budget_set_by` or `updated_by`, an epoch or rev past the contract's bound.
 */
export function gateOnAtSql(epochSql: string): { sql: string; params: unknown[] } {
  return {
    sql: `EXISTS (SELECT 1 FROM proactive_gate pg WHERE pg.id = 1 AND typeof(pg.enabled) = 'integer' AND pg.enabled = 1
      AND typeof(pg.epoch) = 'integer' AND pg.epoch BETWEEN 0 AND ? AND pg.epoch = ${epochSql}
      AND typeof(pg.budget_micro) = 'integer' AND pg.budget_micro BETWEEN ? AND ? AND ${memberIdSql('pg.budget_set_by')}
      AND typeof(pg.rev) = 'integer' AND pg.rev BETWEEN 1 AND ? AND ${memberIdSql('pg.updated_by')}
      AND typeof(pg.updated_at_ms) = 'integer' AND pg.updated_at_ms >= 0)`,
    params: [COUNTER_MAX, PROACTIVE_BUDGET_MICRO.min, PROACTIVE_BUDGET_MICRO.max, COUNTER_MAX],
  }
}
