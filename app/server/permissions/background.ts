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

/**
 * SQL: `col` is a member id (`MEMBER_ID_PATTERN`, shared/contract/settings-table.ts: `m_` and 1 to 64 of `[A-Za-z0-9_-]`).
 * `length()` and GLOB stop at an embedded NUL, so the bytes are counted too: an id is ASCII, so its byte length equals its
 * character length, and a NUL (or anything else past it) makes them differ.
 */
const memberIdSql = (col: string) =>
  `((typeof(${col}) = 'text' AND length(CAST(${col} AS BLOB)) = length(${col})) AND (length(${col}) <= 66
    AND (${col} GLOB 'm_?*' AND substr(${col}, 3) NOT GLOB '*[^A-Za-z0-9_-]*')))`

/** SQL: `col` is a local time as S's parse takes it: text of exactly 5 bytes (the table's CHECK holds the pattern). */
const localTimeSql = (col: string) => `(typeof(${col}) = 'text' AND length(CAST(${col} AS BLOB)) = 5)`

/** The contract's bound on an epoch and a revision (`ProactiveEpochSchema`, the gate row's `rev`). */
const COUNTER_MAX = 999_999_999

/**
 * The claim's read of the brand's switch (N54, N65): `proactive_gate`'s row is on at the epoch `epochSql` names. A SQL
 * twin of M5-S's `parseGate` plus `switchedOn` (server/proactive/gate.ts; the claim is one conditional statement, so it
 * can't call the parse): every field that parse checks is checked here to the same bound, so a row S calls corrupt never
 * reads as on here (background.test.ts compares the two on random and pinned rows). Fails closed: no row, a value of the wrong type, a budget under
 * $10 (a budget past the code maximum is S's to clamp, not corrupt), a missing or malformed `budget_set_by` or
 * `updated_by` (an embedded NUL included), a quiet or brief time that isn't 5 bytes of text, an epoch or rev past the
 * contract's bound, or a timestamp past a safe integer. Integers are bounded by `Number.MAX_SAFE_INTEGER`, as zod's
 * `.int()` bounds them.
 */
export function gateOnAtSql(epochSql: string): { sql: string; params: unknown[] } {
  // The conditions in `?` order. Joined as a balanced tree, not one long AND chain: SQLite counts a subquery's depth into
  // the statement holding it (at most 100), and the batch item's claim nests this guard deep.
  const conds = [
    'pg.id = 1', "typeof(pg.enabled) = 'integer'", 'pg.enabled = 1',
    "typeof(pg.epoch) = 'integer'", 'pg.epoch BETWEEN 0 AND ?', `pg.epoch = ${epochSql}`,
    "typeof(pg.budget_micro) = 'integer'", 'pg.budget_micro BETWEEN ? AND ?', memberIdSql('pg.budget_set_by'),
    localTimeSql('pg.quiet_from'), localTimeSql('pg.quiet_to'), localTimeSql('pg.brief_at'),
    "typeof(pg.rev) = 'integer'", 'pg.rev BETWEEN 1 AND ?', memberIdSql('pg.updated_by'),
    "typeof(pg.updated_at_ms) = 'integer'", 'pg.updated_at_ms BETWEEN 0 AND ?',
  ]
  return {
    sql: `EXISTS (SELECT 1 FROM proactive_gate pg WHERE ${andTree(conds)})`,
    params: [COUNTER_MAX, PROACTIVE_BUDGET_MICRO.min, Number.MAX_SAFE_INTEGER, COUNTER_MAX, Number.MAX_SAFE_INTEGER],
  }
}

/** `a AND b AND ...` as a balanced tree of parenthesised halves (depth log2(n), not n), in the same order. */
function andTree(conds: readonly string[]): string {
  if (conds.length === 1) return conds[0]!
  const mid = Math.ceil(conds.length / 2)
  return `(${andTree(conds.slice(0, mid))} AND ${andTree(conds.slice(mid))})`
}
