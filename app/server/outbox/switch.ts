// Switch writes (decision 0033): a connected tool's write on a tool switched On runs without a card. The switch is the
// approval, so the row goes in already approved (`approved_by = 'switch'`, verdict `run`, no grant) and sends after the
// usual hold unless its asker Undoes it. What holds it, each in SQL where the write happens:
//  - the insert (store.ts `request`): the gate open, the asker still an active person who may use the tool (an Admin,
//    or a member while "Members can use changes" holds the tool), and the volume cap below. Any of those failing is
//    decided again, never a switch row that waits;
//  - the claim (claim-guard.ts branch c): the same asker check at the row's pinned mark revision; the hub checks the tool
//    is still On at the send (`authority: 'switch'`, hub-call.ts);
//  - every way a row could lapse back to waiting (a pause, a stale approval, a claim the guard refuses, the permit's
//    `late`): a switch row is withdrawn instead, never turned into a card nobody asked for (`lapseTo`, gate.ts, sweep.ts).
// A switch row is counted by `verdict = 'run'` on a connected tool's write: no grant ever backs one, so `run` is only
// ever the switch's, and the verdict outlives every state change (a lapse clears `approved_by`).
import { MEMBERS_APPROVE_OPERATION } from '../permissions/members-approve.ts'
import { SWITCH_APPROVER } from '../permissions/policy.ts'
import { HALFWAY } from './group/sql.ts'
import type { Exists } from './sql.ts'

export { SWITCH_APPROVER }

/**
 * The volume cap for one connection: at most 10 switch writes in one turn and 100 in any 24 hours. Past either, the
 * call is an exact card with guardrail `count`. Every switch row counts once inserted, whatever became of it (Undone,
 * withdrawn, failed), so an Undo never buys room.
 */
export const SWITCH_CAP = { perTurn: 10, perDay: 100, dayMs: 86_400_000 } as const

/** A row of `outbox_actions` (unaliased) that is a switch write, whatever its state now. */
export const SWITCH_ROW_SQL = `(outbox_actions.operation = '${MEMBERS_APPROVE_OPERATION}' AND outbox_actions.verdict = 'run')`

/** A row approved on the switch, still approved or sending: one that would otherwise lapse back to waiting. */
export const SWITCH_APPROVED_SQL = `(${SWITCH_ROW_SQL} AND outbox_actions.approved_by = '${SWITCH_APPROVER}')`

/** A row that a lapse withdraws rather than sends back to wait: a switch row, or a step of a fix already under way (group/sql.ts). */
export const LAPSE_WITHDRAWS_SQL = `(${SWITCH_APPROVED_SQL} OR ${HALFWAY})`

/** Whether a row read in TS is a switch write. */
export const isSwitchRow = (row: { operation: string; verdict: string }): boolean => row.operation === MEMBERS_APPROVE_OPERATION && row.verdict === 'run'

/**
 * Room for one more switch write on this connection, in this turn and in the last 24 hours, decided in the insert itself
 * (two requests racing each count the other once it's in). Both counts read the partial index 0903 adds.
 */
export function switchCapRoom(p: { accountId: string; turnId: string; nowMs: number }): Exists {
  const since = p.nowMs - SWITCH_CAP.dayMs
  const counted = `SELECT COUNT(*) FROM outbox_actions WHERE operation = '${MEMBERS_APPROVE_OPERATION}' AND verdict = 'run' AND account_id = ? AND created_at_ms > ?`
  return {
    sql: `SELECT 1 WHERE (${counted} AND turn_id = ?) < ? AND (${counted}) < ?`,
    params: [p.accountId, since, p.turnId, SWITCH_CAP.perTurn, p.accountId, since, SWITCH_CAP.perDay],
  }
}

/** Where a lapse sends a row: a switch row is withdrawn, never sent back to wait as a card nobody asked for. */
export const lapseTo = (row: { operation: string; verdict: string }, to: 'waiting' | 'withdrawn'): 'waiting' | 'withdrawn' =>
  isSwitchRow(row) ? 'withdrawn' : to
