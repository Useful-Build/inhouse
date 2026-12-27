// "Members can use changes" (decision 0033, after Stage 2 S-40's one-tool mark): an Admin marks any set of tools
// connected by address. A member's write to a marked tool goes on as an Admin's would: run on the switch when the tool is
// On (decide.ts step 4b), or a card the member answers themselves (`approver: 'asker'`) on Ask each time, still exact
// every time (`unreviewed` is an effect flag, so no grant ever covers it). Every other connected tool, and every built-in
// operation, keeps its rule: a member's write is a card for the admins.
//
// The mark is the brand setting `t:mcp_member_approve` (shared/contract/settings-table.ts): a JSON string of account ids
// (`mcp:<slug>`) joined by a newline, written through route 10 (an active Admin, db/settings.ts) with its
// `setting.changed` audit line. A single id, as the one-tool mark stored it, is a set of one.
// Every row for a connected tool's write carries the mark's revision when it was made, if the set held its tool then,
// else 0, which no revision matches (`outbox_actions.mark_rev`, pinned by the insert trigger, 0898 and 0903, when the
// insert gives no value, so no app insert names it). The mark covers a row only while the set still holds the row's
// tool at that same revision: a row made before the mark, or under a mark written since (any change to the set,
// another tool's included, is a new revision), is never a member's. That is stricter than it needs to be for a change
// that only adds a tool, and fails closed. It's read at the moment each decision is made:
//  - the request (`decideCore`, from `DecideFacts.membersApprove`, outbox/facts.ts);
//  - the answer: a member's Approve passes only while the mark covers the card (outbox/store.ts, a single's answer and
//    a batch's), so a mark changed while a card waits stops that member's answer;
//  - inside the claim's own statement (claim-guard.ts), so a mark changed during the hold stops the send (a card lapses
//    `approver_not_allowed`, a switch row is withdrawn, claim.ts; `whyRefused` reads the revision too).
// A card the mark no longer covers never dead-ends: the setting's own write (db/settings.ts), the insert of a new card
// (outbox/store.ts, for a mark removed after the request read it), a demotion (db/members.ts, the demoted person's own
// cards), and every lapse back to waiting (claim.ts `lapseStmts`, gate.ts's pause, sweep.ts's stale approvals) hand a
// member's waiting card to the admins (`REROUTE_TO_ADMINS_SQL`), as an unmarked tool's card would have been, each with
// its `action.handed_over` line (`handedOverLines`). It stays theirs if the mark comes back. A switch row is never a
// card, so it is never handed over: it is withdrawn instead.
// Only `mcp.tool.call` reads the mark: no other operation, whatever its account. The hand-over is wider: any card only an
// Admin may approve (a refund) goes to the admins once the person it waits on is a member.
import { CONNECTION_ID_PATTERN as CONNECTION_ID, MEMBERS_APPROVE_SETTING, membersApproveTools as toolsOfStored } from '../../shared/contract/settings-table.ts'
import { first, stmt } from '../db/sql.ts'
import type { SqlValue, Stmt } from '../db/sql.ts'
import { ADMINS_APPROVER } from '../outbox/card.ts'
import { HALFWAY } from '../outbox/group/sql.ts'
import { OPERATION_KEYS, OPERATIONS } from '../outbox/operations/index.ts'

export const MEMBERS_APPROVE_KEY = MEMBERS_APPROVE_SETTING
/** The one operation the mark covers: a write to a tool connected by address. */
export const MEMBERS_APPROVE_OPERATION = 'mcp.tool.call'

/**
 * The marked tools from the stored text (`settings.value_json`, null when there's no row): when the text is JSON holding
 * a string, each of its newline-separated lines that is a connection's account id, else none. Exactly as
 * `membersApproveSql` reads it: for an account id, the SQL matches only when this holds that id
 * (claim-guard.property.test.ts, 0903.test.ts). Text that isn't JSON names no tool (fail closed), as `json_valid` says.
 */
export function membersApproveStored(valueJson: string | null): string[] {
  if (valueJson === null) return []
  let stored: unknown
  try {
    stored = JSON.parse(valueJson)
  } catch {
    return []
  }
  return toolsOfStored(stored)
}

/** Whether members may use this write now: a connected tool's write (`mcp.tool.call`) and the mark holds its account. */
export const membersMayApprove = (marked: readonly string[] | null | undefined, accountId: string, operation: string): boolean =>
  operation === MEMBERS_APPROVE_OPERATION && marked !== null && marked !== undefined && CONNECTION_ID.test(accountId) && marked.includes(accountId)

/**
 * Whether the mark covers this row now, as a SQL condition: the set holds the row's account at the revision the row was
 * pinned to (`alias.mark_rev`). Holds no parameter, so it drops into any statement (the claim's guard and the answer's
 * update read it in their own statement). `alias` is a plain SQL identifier of a table with `account_id`, `operation` and
 * `mark_rev`. Only `mcp.tool.call` matches. The text is decoded only when valid JSON holding a string (CASE: a forged
 * value never fails the statement), and the id is matched between newlines, so one id never matches inside another. The
 * account id must be a connection's (`CONNECTION_ID`, in GLOB words), so a built-in account id never matches. A row
 * pinned 0 (before the mark, or under one that didn't name its tool) never matches, whatever the setting's revision.
 */
export function membersApproveSql(alias: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error('membersApproveSql: alias must be a plain identifier')
  // The set is decoded in a FROM subquery: SQLite doesn't count a FROM subquery toward the outer expression's depth (D1
  // allows 100), and the claim's guard nests this deep inside its own statement. The match comes last for the same reason.
  return `EXISTS (SELECT 1 FROM (SELECT rev, (CASE WHEN json_valid(value_json) THEN (CASE WHEN json_type(value_json) = 'text'
      THEN char(10) || json_extract(value_json, '$') || char(10) ELSE '' END) ELSE '' END) AS ids
    FROM settings WHERE owner = 'brand' AND key = '${MEMBERS_APPROVE_KEY}') mas
    WHERE ${alias}.operation = '${MEMBERS_APPROVE_OPERATION}' AND ${alias}.mark_rev > 0 AND mas.rev = ${alias}.mark_rev
    AND ${alias}.account_id GLOB 'mcp:[a-z]*' AND substr(${alias}.account_id, 5) NOT GLOB '*[^a-z0-9]*' AND length(${alias}.account_id) BETWEEN 6 AND 28
    AND instr(mas.ids, char(10) || ${alias}.account_id || char(10)) > 0)`
}

/**
 * Whether the set holds this account now, at whatever revision, as a SQL condition with one parameter (the account id):
 * the switch row's insert reads it, and the insert trigger pins the same revision in the same statement (0903).
 */
export const MARKED_NOW_SQL = `EXISTS (SELECT 1 FROM settings mnow WHERE mnow.owner = 'brand' AND mnow.key = '${MEMBERS_APPROVE_KEY}'
  AND (CASE WHEN json_valid(mnow.value_json) THEN (CASE WHEN json_type(mnow.value_json) = 'text'
    THEN instr(char(10) || json_extract(mnow.value_json, '$') || char(10), char(10) || ? || char(10)) > 0 ELSE 0 END) ELSE 0 END))`

/** The mark now: its tools and the setting's revision, or null when it names none. */
export interface MembersApproveMark { tools: readonly string[]; rev: number }

/** The mark now, or null. Every reader outside a single statement calls this at the moment it decides. */
export async function membersApproveMark(db: D1Database): Promise<MembersApproveMark | null> {
  const row = await first<{ value_json: string; rev: number }>(db, stmt(`SELECT value_json, rev FROM settings WHERE owner = 'brand' AND key = ?`, MEMBERS_APPROVE_KEY))
  const tools = membersApproveStored(row?.value_json ?? null)
  return row && tools.length > 0 ? { tools, rev: row.rev } : null
}

/** The marked tools now, or null (the request's read: a new row is pinned to the revision at its insert). */
export async function membersApproveTools(db: D1Database): Promise<readonly string[] | null> {
  return (await membersApproveMark(db))?.tools ?? null
}

/** `membersApproveSql` in TS, for a row read: the set holds its tool now, at the revision the row was pinned to. */
export const markCovers = (mark: MembersApproveMark | null, row: { account_id: string; operation: string; mark_rev: number | null }): boolean =>
  mark !== null && row.mark_rev !== null && row.mark_rev > 0 && row.mark_rev === mark.rev && membersMayApprove(mark.tools, row.account_id, row.operation)

/** The operations only an Admin approves (`memberMay: false`): a refund, and a connected tool's write unless the mark covers it. */
const ADMIN_ONLY = OPERATION_KEYS.filter(k => !OPERATIONS[k].memberMay)

/**
 * A row of `outbox_actions` that is a member's own card for something only an Admin approves (one they asked for while an
 * Admin, or a connected tool's write the mark no longer covers): a
 * person card (no grant) asked by someone whose role is now member, that the mark doesn't cover (`membersApproveSql`: it
 * names another tool or none, or was written since the card was made; it never covers another operation). Nobody could answer it (the member's Approve is
 * refused, and it isn't an admins card), so it goes to the admins. Never a switch row (`verdict = 'run'`: a connected
 * tool's write has no grant, so `run` is only ever the switch's), which is withdrawn rather than handed over. Holds no
 * parameter.
 * One card for a whole fix has one approver for all its steps, so a step takes every other step of its group with it, in
 * whichever statement hands it over. A fix already under way is withdrawn, never handed over (outbox/group/sql.ts).
 */
const uncovered = (a: string): string => `(${a}.operation IN (${ADMIN_ONLY.map(k => `'${k}'`).join(', ')})
  AND ${a}.grant_id IS NULL AND ${a}.verdict <> 'run'
  AND EXISTS (SELECT 1 FROM members rtm WHERE rtm.id = ${a}.asked_by AND rtm.role = 'member')
  AND NOT ${membersApproveSql(a)})`
export const REROUTE_TO_ADMINS_SQL = `(outbox_actions.approver_kind = 'person' AND (${uncovered('outbox_actions')}
    OR (outbox_actions.group_id IS NOT NULL AND EXISTS (SELECT 1 FROM outbox_actions rg WHERE rg.group_id = outbox_actions.group_id
      AND (rg.approver_kind = 'admins' OR ${uncovered('rg')}))))
  AND NOT ${HALFWAY})`

/**
 * The SET clause that hands such a row to the admins on a lapse back to waiting (claim.ts `lapseStmts`, gate.ts's pause,
 * sweep.ts's stale approvals; PR #915 round 2), read on the row before the update. Ends with a comma: put it first. Put
 * `handedOverLines` with the same rows before the update.
 */
export const REROUTE_TO_ADMINS_SET = `approver_kind = CASE WHEN ${REROUTE_TO_ADMINS_SQL} THEN 'admins' ELSE approver_kind END,
  approver = CASE WHEN ${REROUTE_TO_ADMINS_SQL} THEN '${ADMINS_APPROVER}' ELSE approver END, `

/**
 * One `action.handed_over` line for each row of `outbox_actions` that `where` picks and the hand-over
 * takes (`REROUTE_TO_ADMINS_SQL`). Put it in the hand-over's batch before the update that hands them over (the condition
 * reads the row as it was), with the update's own conditions in `where` (columns of `outbox_actions`, unaliased).
 */
export function handedOverLines(where: string, params: readonly SqlValue[], at: { atMs: number; actorId: string; requestId: string }): Stmt {
  return stmt(
    `INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)
     SELECT ?, ?, 'action.handed_over', 'action', outbox_actions.id, json_object('actionId', outbox_actions.id), ?
     FROM outbox_actions WHERE (${where}) AND ${REROUTE_TO_ADMINS_SQL} ORDER BY outbox_actions.id`,
    at.atMs, at.actorId, at.requestId, ...params,
  )
}
