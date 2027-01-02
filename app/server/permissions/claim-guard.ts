// `claimGuardSql`: `decideCore`'s rules as one SQL condition on an `outbox_actions` row, for the outbox's
// claim (a conditional update to `sending`). It checks again, at the claim, everything a decision rested on:
//  - the operation is still enabled in the ceiling, the row's units within its `units_max` (Stage 1 M3-L, N23: the
//    largest single call, whatever approved it, so a ceiling lowered during the hold stops the claim), and the row made
//    under the current policy; a connection's write has no ceiling row, so none is read for it;
//  - the account's generation is unchanged (`connector_accounts.connected_at_ms`, and no disconnect since);
//    for a connection's write, the generation, the tool's mode at its pinned hash and its pause are the hub's to check
//    at the send instead;
//  - the asker is still an active person whose role may do the operation (Stage 2 S-40: or, for a member, the mark
//    "members can approve" still covers the row: its tool, at the revision the row was made under, members-approve.ts), or the row is an admins
//    card (`approver_kind = 'admins'`, never grant-backed): a member asked for what only an admin may approve;
//  - for Slack, the channel is still listed;
//  - and either (a) `grant_id` set: not an admins card, not a connection's write, no guardrail (no effect flag, at most
//    the ceiling's `bulk_threshold` records), the grant live and covering (decide.ts `covers`), its `units_max` admitting the row's
//    units, and an unreleased use row for this action and revision. Stage 2 S-41: a routine's row only under a grant
//    for the row's own routine at the row's instruction digest, the routine not deleted (a changed instruction revokes
//    the grant in the routine's own write, routines/store.ts); any other row only under a person's grant (no routine).
//    An Admin's Always allow for the workspace (decide.ts `holdsForAll`) covers any scope and origin.
//    The row must carry `routine_id` and `instruction_sha` (0895); or (b) no grant:
//    the approver is still an active person whose role may do the operation; for an admins card, still an active admin
//    (an admin demoted or removed during the hold stops the claim); or (c) a switch row (decision 0033): no grant, a
//    connected tool's write, `approved_by = 'switch'`, a person row (never an admins card). The switch is the approval,
//    so no approver is read: the asker check above (still active, and an Admin or covered by "Members can use changes"
//    at the row's `mark_rev`) is the whole of it here; whether the tool is still On is the hub's to check at the send.
// The outbox adds its own gate checks (state, revision, hold, epoch, pause generation). Every value is a bound parameter
// or a column; `alias` must be a plain SQL identifier, and its row must carry `approver_kind`, `mark_rev` (0898) and `verdict`. `alias.units` and `alias.records` are one call's (for a batch
// item, its call's: `units_max` bounds one call, never the total of a card many calls share). decide.property.test.ts checks this against `decideCore` on
// random D1 states.
import { OPERATION_KEYS, OPERATIONS } from '../outbox/operations/index.ts'
import { onCeiling } from '../outbox/operations/types.ts'
import type { OperationEntry, WriteOperationKey } from '../outbox/operations/types.ts'
import { membersApproveSql } from './members-approve.ts'
import { ANY_SCOPE, POLICY_REV, SWITCH_APPROVER } from './policy.ts'

/** The flags the guard reads from each operation's entry. */
export type GuardTable = Readonly<Record<WriteOperationKey, Pick<OperationEntry, 'memberMay' | 'effects' | 'connector'>>>

/**
 * A connection's write (`connector: 'mcp'`) has no `connector_accounts` row: its generation, the
 * tool's hash and the policy revision are the hub's, pinned on the send and checked there against the record now, so a
 * change during the hold stops it at the hub (`sent: 'no'`). D1's copy of a connection is never an input to a decision.
 * It has no ceiling row: none is read for it (a stale or forged row included), and no grant ever backs it, so it is
 * claimed only with its own approval, by an approver who may still give it.
 *
 * `table` is the real operation table; the differential test passes made-up flags so every branch runs.
 */
export function claimGuardSql(alias: string, table: GuardTable = OPERATIONS): { sql: string; params: unknown[] } {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error('claimGuardSql: alias must be a plain identifier')
  const a = alias
  // Each value is bound where the SQL below names it, so the parameters are always in their `?`s' order.
  const params: unknown[] = []
  const bind = (value: unknown) => {
    params.push(value)
    return '?'
  }
  // A list is one bound JSON value, however long: D1 refuses a statement with more than 100 bound values, so one for each
  // operation would stop every approved send once enough operations exist.
  const inList = (col: string, keys: readonly string[]) => `${col} IN (SELECT value FROM json_each(${bind(JSON.stringify(keys))}))`
  const memberMay = OPERATION_KEYS.filter(k => table[k].memberMay)
  const effectful = OPERATION_KEYS.filter(k => Object.values(table[k].effects).some(Boolean))
  const slack = OPERATION_KEYS.filter(k => table[k].connector === 'slack')
  const mcp = OPERATION_KEYS.filter(k => table[k].connector === 'mcp')
  // Those with no ceiling row and no `connector_accounts` row, so no grant either: a connection's write and Inhouse's own.
  const off = OPERATION_KEYS.filter(k => !onCeiling(table[k]))
  // A member may also do a write to the one connected tool marked "members can approve", read here in the
  // claim's own statement (`membersApproveSql`, no parameter) at the row's pinned revision, so a mark removed or written
  // again during the hold stops the send.
  const may = (m: string) => `(${m}.role = 'admin' OR ${inList(`${a}.operation`, memberMay)} OR ${membersApproveSql(a)})`
  const sql = `(
  (${inList(`${a}.operation`, off)} OR EXISTS (SELECT 1 FROM permission_ceiling pc WHERE pc.operation = ${a}.operation AND pc.enabled = 1 AND ${a}.units <= pc.units_max))
  AND ${a}.policy_rev = ${bind(POLICY_REV)}
  AND (${inList(`${a}.operation`, off)} OR EXISTS (SELECT 1 FROM connector_accounts ca WHERE ca.account_id = ${a}.account_id AND ca.connected_at_ms = ${a}.account_gen
    AND (ca.disconnected_at_ms IS NULL OR ca.disconnected_at_ms < ca.connected_at_ms)))
  AND EXISTS (SELECT 1 FROM members am WHERE am.id = ${a}.asked_by AND am.kind = 'person' AND am.status = 'active'
    AND (${may('am')} OR (${a}.approver_kind = 'admins' AND ${a}.grant_id IS NULL)))
  AND (NOT ${inList(`${a}.operation`, slack)} OR EXISTS (SELECT 1 FROM notify_channels nc
    WHERE nc.channel_id = json_extract(${a}.scope_json, '$.channelId') AND nc.removed_at_ms IS NULL))
  AND (
    (${a}.grant_id IS NOT NULL AND ${a}.approver_kind = 'person' AND NOT ${inList(`${a}.operation`, effectful)}
      AND NOT ${inList(`${a}.operation`, off)}
      AND EXISTS (SELECT 1 FROM permission_grants g
        JOIN permission_ceiling gc ON gc.operation = g.operation AND gc.enabled = 1
        JOIN members gm ON gm.id = ${a}.asked_by
        WHERE g.id = ${a}.grant_id AND g.revoked_at_ms IS NULL AND g.account_id = ${a}.account_id
          AND g.account_gen = ${a}.account_gen AND g.operation = ${a}.operation
          AND g.ceiling_rev = gc.lowered_rev AND g.policy_rev = ${bind(POLICY_REV)}
          AND ${a}.records <= gc.bulk_threshold AND ${a}.units <= g.units_max
          AND (CASE WHEN g.holder = 'brand' AND g.scope_key = '${ANY_SCOPE}' AND g.routine_id IS NULL THEN 1
            WHEN g.scope_key <> ${a}.scope_key THEN 0
            WHEN ${a}.origin = 'routine' THEN g.routine_id IS NOT NULL AND g.routine_id = ${a}.routine_id AND g.instruction_sha = ${a}.instruction_sha
              AND EXISTS (SELECT 1 FROM routines rt WHERE rt.id = g.routine_id AND rt.deleted_at_ms IS NULL)
            ELSE g.routine_id IS NULL END)
          AND ((g.holder = 'member:' || ${a}.asked_by AND (gm.role = 'admin' OR g.granted_role = 'member'))
            OR (g.holder = 'brand' AND g.granted_role = 'admin')))
      AND EXISTS (SELECT 1 FROM permission_uses u WHERE u.action_id = ${a}.id AND u.action_rev = ${a}.rev
        AND u.grant_id = ${a}.grant_id AND u.released_at_ms IS NULL))
    OR (${a}.grant_id IS NULL AND EXISTS (SELECT 1 FROM members ap WHERE ap.id = ${a}.approved_by AND ap.kind = 'person'
      AND ap.status = 'active' AND (CASE WHEN ${a}.approver_kind = 'admins' THEN ap.role = 'admin' ELSE ${may('ap')} END)))
    OR (${a}.grant_id IS NULL AND ${a}.approved_by = '${SWITCH_APPROVER}' AND ${a}.approver_kind = 'person' AND ${a}.verdict = 'run'
      AND ${inList(`${a}.operation`, mcp)})
  )
)`
  return { sql, params }
}
