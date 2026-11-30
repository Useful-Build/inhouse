// `claimGuardSql` (N9, N11): `decideCore`'s rules as one SQL condition on an `outbox_actions` row, for the outbox's
// claim (a conditional update to `sending`). It checks again, at the claim, everything a decision rested on:
//  - the operation is still enabled in the ceiling, the row's units within its `units_max` (Stage 1 M3-L, N23: the
//    largest single call, whatever approved it, so a ceiling lowered during the hold stops the claim), and the row made
//    under the current policy;
//  - the account's generation is unchanged (`connector_accounts.connected_at_ms`, and no disconnect since); Stage 1
//    M4-W2: for a connection's write, MCP writes are on in this build instead (`ClaimGuardOptions`), the generation being
//    the hub's to check at the send;
//  - the asker is still an active person whose role may do the operation, or (Stage 1 M3-X, N25) the row is an admins
//    card (`approver_kind = 'admins'`, never grant-backed): a member asked for what only an admin may approve;
//  - for Slack, the channel is still listed;
//  - and either (a) `grant_id` set: not a routine's action, not an admins card, no guardrail (no effect flag, at most the ceiling's
//    `bulk_threshold` records), the grant live and covering (decide.ts `covers`), its `units_max` admitting the row's
//    units, and an unreleased use row for this action and revision; or (b) no grant:
//    the approver is still an active person whose role may do the operation; for an admins card, still an active admin
//    (an admin demoted or removed during the hold stops the claim).
// Stage 1 M5 (N63, N65; M5-G1a): a background row (`proactive_epoch` set; stored `origin = 'routine'`) passes instead of
// the asker clause when the build has Proactive on (`ClaimGuardOptions.proactive`), the brand's switch is on at the
// row's own epoch (`gateOnAtSql`, background.ts, as strict as M5-S's parse: an off, a restore or an off-then-on since
// the request moves the epoch, so the row never matches again), it's a single action (never a batch or a collection),
// its operation is grantable in background with no guardrail, and its scope is a background scope; then either (a) its
// grant is a live, unexpired brand grant an Admin made for background work (`runs_in = 'background'`) on the row's scope
// key, and it isn't quiet hours (a grant-backed send in quiet hours lapses to an Admins card, N55), or (b) it's an
// admins card approved by a still active Admin (in quiet hours too: a person said yes). Every other row's grant path
// takes `runs_in = 'all'` grants only, so a background grant never backs a chat's, a job's or a team routine's row.
// Every grant path refuses an expired grant (`expires_at_ms` at or before `ClaimGuardOptions.nowMs`).
// The outbox adds its own gate checks (state, revision, hold, epoch, pause generation). Every value is a bound parameter
// or a column; `alias` must be a plain SQL identifier, and its row must carry `approver_kind` (Stage 1 M3-X), `kind`
// and `proactive_epoch` (Stage 1 M5). `alias.units` and `alias.records` are one call's (for a batch
// item, M3-B, the item's: `units_max` bounds one call, never a batch's total). decide.property.test.ts checks this against `decideCore` on
// random D1 states.
import { OPERATION_KEYS, OPERATIONS } from '../outbox/operations/index.ts'
import type { OperationEntry, WriteOperationKey } from '../outbox/operations/types.ts'
import { BACKGROUND_OPERATIONS, gateOnAtSql } from './background.ts'
import { POLICY_REV } from './policy.ts'

const list = (n: number) => Array.from({ length: n }, () => '?').join(', ')
/** `col IN (...)` over a possibly empty list (SQLite takes `IN ()`, but say what's meant). */
const inList = (col: string, keys: readonly string[]) => (keys.length === 0 ? '0' : `${col} IN (${list(keys.length)})`)

/** The flags the guard reads from each operation's entry. */
export type GuardTable = Readonly<Record<WriteOperationKey, Pick<OperationEntry, 'memberMay' | 'effects' | 'connector'>>>

/**
 * Stage 1 M4-W2 (N46): `mcpWritesOn` is the build's `MCP_WRITES_ON` (api/ceiling-store.ts `mcpWritesOn`), passed by the
 * caller that knows its env. Left out, it is off: no write to a connection is claimed, whatever its ceiling row says (a
 * forged row included). A connection's write (`connector: 'mcp'`) has no `connector_accounts` row: its generation, the
 * tool's hash and the policy revision are the hub's, pinned on the send and checked there against the record now, so a
 * change during the hold stops it at the hub (`sent: 'no'`). D1's copy of a connection is never an input to a decision.
 */
export interface ClaimGuardOptions {
  mcpWritesOn?: boolean
  /**
   * Stage 1 M5 (N63): the claim's clock, for a grant's expiry. Left out, a grant with any expiry never passes (every
   * grant made before M5 has none).
   */
  nowMs?: number
  /**
   * Stage 1 M5 (N54, N55, N65): for a background row. `buildOn` is the build's switch (`proactiveBuildOn`,
   * proactive/switch.ts), passed by the caller that knows its env; `quiet` whether it is the brand's quiet hours now
   * (M5-S computes it). Left out, no background row passes, whatever the brand's switch says (a forged row included).
   */
  proactive?: { buildOn: boolean; quiet: boolean }
}

/** `table` is the real operation table; the differential test passes made-up flags so every branch runs. */
export function claimGuardSql(alias: string, table: GuardTable = OPERATIONS, opts: ClaimGuardOptions = {}): { sql: string; params: unknown[] } {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error('claimGuardSql: alias must be a plain identifier')
  const a = alias
  const memberMay = OPERATION_KEYS.filter(k => table[k].memberMay)
  const effectful = OPERATION_KEYS.filter(k => Object.values(table[k].effects).some(Boolean))
  const slack = OPERATION_KEYS.filter(k => table[k].connector === 'slack')
  const mcp = OPERATION_KEYS.filter(k => table[k].connector === 'mcp')
  const may = (m: string) => `(${m}.role = 'admin' OR ${inList(`${a}.operation`, memberMay)})`
  const bg = `${a}.proactive_epoch IS NOT NULL`
  const gate = gateOnAtSql(`${a}.proactive_epoch`)
  // An expiry the claim can't judge (no clock given) never passes.
  const unexpired = opts.nowMs === undefined ? 'g.expires_at_ms IS NULL' : '(g.expires_at_ms IS NULL OR g.expires_at_ms > ?)'
  const sql = `(
  EXISTS (SELECT 1 FROM permission_ceiling pc WHERE pc.operation = ${a}.operation AND pc.enabled = 1 AND ${a}.units <= pc.units_max)
  AND ${a}.policy_rev = ?
  AND (NOT ${inList(`${a}.operation`, mcp)} OR ? = 1)
  AND (${inList(`${a}.operation`, mcp)} OR EXISTS (SELECT 1 FROM connector_accounts ca WHERE ca.account_id = ${a}.account_id AND ca.connected_at_ms = ${a}.account_gen
    AND (ca.disconnected_at_ms IS NULL OR ca.disconnected_at_ms < ca.connected_at_ms)))
  AND ((${a}.proactive_epoch IS NULL AND EXISTS (SELECT 1 FROM members am WHERE am.id = ${a}.asked_by AND am.kind = 'person' AND am.status = 'active'
    AND (${may('am')} OR (${a}.approver_kind = 'admins' AND ${a}.grant_id IS NULL))))
    OR (${bg} AND ? = 1 AND ${a}.kind = 'single' AND ${inList(`${a}.operation`, BACKGROUND_OPERATIONS)} AND NOT ${inList(`${a}.operation`, effectful)}
      AND ${a}.records <= (SELECT bt.bulk_threshold FROM permission_ceiling bt WHERE bt.operation = ${a}.operation)
      AND json_type(${a}.scope_json, '$.check') = 'text' AND json_type(${a}.scope_json, '$.tags') = 'text'
      AND ${gate.sql}))
  AND (NOT ${inList(`${a}.operation`, slack)} OR EXISTS (SELECT 1 FROM notify_channels nc
    WHERE nc.channel_id = json_extract(${a}.scope_json, '$.channelId') AND nc.removed_at_ms IS NULL))
  AND (
    (${a}.grant_id IS NOT NULL AND (${bg} OR ${a}.origin <> 'routine') AND ${a}.approver_kind = 'person' AND NOT ${inList(`${a}.operation`, effectful)}
      AND (NOT ${bg} OR ? = 0)
      AND EXISTS (SELECT 1 FROM permission_grants g
        JOIN permission_ceiling gc ON gc.operation = g.operation AND gc.enabled = 1
        WHERE g.id = ${a}.grant_id AND g.revoked_at_ms IS NULL AND ${unexpired} AND g.account_id = ${a}.account_id
          AND g.account_gen = ${a}.account_gen AND g.operation = ${a}.operation AND g.scope_key = ${a}.scope_key
          AND g.ceiling_rev = gc.lowered_rev AND g.policy_rev = ?
          AND ${a}.records <= gc.bulk_threshold AND ${a}.units <= g.units_max
          AND ((${a}.proactive_epoch IS NULL AND g.runs_in = 'all' AND EXISTS (SELECT 1 FROM members gm WHERE gm.id = ${a}.asked_by
              AND ((g.holder = 'member:' || ${a}.asked_by AND (gm.role = 'admin' OR g.granted_role = 'member'))
                OR (g.holder = 'brand' AND g.granted_role = 'admin'))))
            OR (${bg} AND g.runs_in = 'background' AND g.holder = 'brand' AND g.granted_role = 'admin')))
      AND EXISTS (SELECT 1 FROM permission_uses u WHERE u.action_id = ${a}.id AND u.action_rev = ${a}.rev
        AND u.grant_id = ${a}.grant_id AND u.released_at_ms IS NULL))
    OR (${a}.grant_id IS NULL AND (NOT ${bg} OR ${a}.approver_kind = 'admins') AND EXISTS (SELECT 1 FROM members ap WHERE ap.id = ${a}.approved_by AND ap.kind = 'person'
      AND ap.status = 'active' AND (CASE WHEN ${a}.approver_kind = 'admins' THEN ap.role = 'admin' ELSE ${may('ap')} END)))
  )
)`
  const bgOn = opts.proactive?.buildOn === true ? 1 : 0
  // Quiet unless told otherwise: a background grant path the caller didn't judge never passes.
  const quiet = opts.proactive === undefined || opts.proactive.quiet ? 1 : 0
  // Parameters in the order their `?` appear above.
  const params: unknown[] = [
    POLICY_REV,
    ...mcp, opts.mcpWritesOn === true ? 1 : 0,
    ...mcp,
    ...memberMay,
    bgOn, ...BACKGROUND_OPERATIONS, ...effectful, ...gate.params,
    ...slack,
    ...effectful,
    quiet,
    ...(opts.nowMs === undefined ? [] : [opts.nowMs]), POLICY_REV,
    ...memberMay,
  ]
  return { sql, params }
}
