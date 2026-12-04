// Stage 2 S-40 (decision 10; Wasim, 2026-12-03, strictness decision 4): an Admin may mark one tool connected by address
// "members can approve". A member's write to that tool is then a card the member answers themselves (`approver: 'asker'`)
// instead of a card for the admins; it is still exact, every time (`unreviewed` is an effect flag, so no grant ever covers
// it and no "Always allow" is offered). Every other connected tool, and every built-in operation, keeps its rule.
//
// The mark is the brand setting `t:mcp_member_approve` (shared/contract/settings-table.ts): one account id, `mcp:<slug>`,
// written through route 10 (an Admin or the Inhouse team) with its `setting.changed` audit line. It's read at the moment
// each decision is made:
//  - the request (`decideCore`, from `DecideFacts.membersApprove`, outbox/facts.ts);
//  - the answer: a member's Approve passes only while the mark still names the card's tool (outbox/store.ts), so a mark
//    removed while a card waits stops that member's answer;
//  - inside the claim's own statement (claim-guard.ts), so a mark removed during the hold stops the send (the row lapses
//    `approver_not_allowed`, claim.ts).
// A card the mark no longer covers never dead-ends (PR #915 review rounds 1 and 2): the setting's own write
// (db/settings.ts), the insert of a new card (outbox/store.ts, for a mark removed after the request read it), and every
// lapse back to waiting (claim.ts `lapseStmts`, gate.ts's pause, sweep.ts's stale approvals) hand a member's waiting card
// to the admins (`REROUTE_TO_ADMINS_SQL`), as an unmarked tool's card would have been. It stays theirs if the mark comes
// back.
// Only `mcp.tool.call` reads the mark: no other operation, whatever its account.
import { CONNECTION_ID_PATTERN as CONNECTION_ID, MEMBERS_APPROVE_SETTING } from '../../shared/contract/settings-table.ts'
import { first, stmt } from '../db/sql.ts'
import { ADMINS_APPROVER } from '../outbox/card.ts'

export const MEMBERS_APPROVE_KEY = MEMBERS_APPROVE_SETTING
/** The one operation the mark covers: a write to a tool connected by address. */
export const MEMBERS_APPROVE_OPERATION = 'mcp.tool.call'

/**
 * The marked tool from the stored text (`settings.value_json`, null when there's no row): the account id when the text is
 * exactly a JSON string holding one, else null. Exactly as `membersApproveSql` reads it: for an account id, the stored text
 * equals `'"' || account_id || '"'` only when this returns that id (claim-guard.property.test.ts, D7).
 */
export function membersApproveStored(valueJson: string | null): string | null {
  if (valueJson === null || !valueJson.startsWith('"') || !valueJson.endsWith('"')) return null
  const id = valueJson.slice(1, -1)
  return CONNECTION_ID.test(id) ? id : null
}

/** Whether members may approve this write now: a connected tool's write (`mcp.tool.call`) and the mark names its account. */
export const membersMayApprove = (marked: string | null | undefined, accountId: string, operation: string): boolean =>
  operation === MEMBERS_APPROVE_OPERATION && marked !== null && marked !== undefined && marked === accountId && CONNECTION_ID.test(accountId)

/**
 * The mark as a SQL condition on a row's `account_id`, true while the mark names that account. Holds no parameter, so it
 * drops into any statement (the claim's guard and the answer's update read it in their own statement). `alias` is a plain
 * SQL identifier of a table with `account_id` and `operation`. Only `mcp.tool.call` matches. The account id must be a connection's (`CONNECTION_ID`, in GLOB words), so a
 * built-in account id never matches.
 */
export function membersApproveSql(alias: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error('membersApproveSql: alias must be a plain identifier')
  return `EXISTS (SELECT 1 FROM settings mas WHERE mas.owner = 'brand' AND mas.key = '${MEMBERS_APPROVE_KEY}' AND ${alias}.operation = '${MEMBERS_APPROVE_OPERATION}'
    AND mas.value_json = '"' || ${alias}.account_id || '"'
    AND ${alias}.account_id GLOB 'mcp:[a-z]*' AND substr(${alias}.account_id, 5) NOT GLOB '*[^a-z0-9]*' AND length(${alias}.account_id) BETWEEN 6 AND 28)`
}

/** The marked tool now, or null. Every reader outside a single statement calls this at the moment it decides. */
export async function membersApproveTool(db: D1Database): Promise<string | null> {
  const row = await first<{ value_json: string }>(db, stmt(`SELECT value_json FROM settings WHERE owner = 'brand' AND key = ?`, MEMBERS_APPROVE_KEY))
  return membersApproveStored(row?.value_json ?? null)
}

/**
 * A row of `outbox_actions` that is a member's own card for a connected tool's write which the mark no longer covers: a
 * person card (no grant) asked by someone whose role is now member, on a tool the mark doesn't name. Nobody could
 * answer it (the member's Approve is refused, and it isn't an admins card), so it goes to the admins. Holds no parameter.
 */
export const REROUTE_TO_ADMINS_SQL = `(outbox_actions.operation = '${MEMBERS_APPROVE_OPERATION}' AND outbox_actions.approver_kind = 'person'
  AND outbox_actions.grant_id IS NULL
  AND EXISTS (SELECT 1 FROM members rtm WHERE rtm.id = outbox_actions.asked_by AND rtm.role = 'member')
  AND NOT ${membersApproveSql('outbox_actions')})`

/**
 * The SET clause that hands such a row to the admins on a lapse back to waiting (claim.ts `lapseStmts`, gate.ts's pause,
 * sweep.ts's stale approvals; PR #915 round 2), read on the row before the update. Ends with a comma: put it first.
 */
export const REROUTE_TO_ADMINS_SET = `approver_kind = CASE WHEN ${REROUTE_TO_ADMINS_SQL} THEN 'admins' ELSE approver_kind END,
  approver = CASE WHEN ${REROUTE_TO_ADMINS_SQL} THEN '${ADMINS_APPROVER}' ELSE approver END, `
