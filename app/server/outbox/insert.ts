// The action's insert, apart from the store (store.ts) so the request's logic reads on its own: one conditional
// INSERT that writes a row only where its conditions hold, decided in the statement itself.
import type { ActionDetail } from '../../shared/contract/actions.ts'
import { stmt } from '../db/sql.ts'
import type { SqlValue, Stmt } from '../db/sql.ts'
import type { Resolved } from '../permissions/types.ts'
import { ADMINS_APPROVER } from './card.ts'
import type { StoredCard } from './card.ts'
import { detailJson } from './detail.ts'
import { routineColumns } from './sql.ts'
import type { Exists } from './sql.ts'
import { SWITCH_APPROVER } from './switch.ts'
import { timing } from './timing.ts'
import type { OutboxRequestCtx } from './types.ts'

const INSERT_COLUMNS = [
  'id', 'rev', 'state', 'verdict', 'guardrail', 'origin', 'via', 'asked_by', 'approver', 'chat_id', 'run_id', 'turn_id', 'tool_use_id', 'job_id',
  'account_id', 'account_gen', 'operation', 'policy_rev', 'scope_json', 'scope_key', 'args_json', 'payload_hash', 'records', 'units', 'card_json',
  'grant_id', 'approved_by', 'approved_rev', 'approved_at_ms', 'send_at_ms', 'expires_at_ms', 'created_at_ms', 'updated_at_ms', 'stamp', 'approver_kind',
  'detail_json', 'routine_id', 'instruction_sha', 'kind', 'items_n', 'group_id', 'group_step', 'report',
] as const

export interface NewRow {
  id: string
  state: 'waiting' | 'approved'
  verdict: 'run' | 'ask' | 'exact'
  guardrail: string | null
  ctx: OutboxRequestCtx
  via: 'tool' | 'approval_request'
  r: Resolved
  card: StoredCard
  grantId: string | null
  /** An approved row with no grant: approved on the connected tool's switch (switch.ts). */
  onSwitch?: true
  nowMs: number
  stamp: string
  /** Stage 1 M3-X (N25): `admins` for a card any active admin answers (`approver = 'role:admin'`); a waiting single only. */
  approverKind: 'person' | 'admins'
  /** Stage 1 M3 (card details): the card's display-only detail rows (detail.ts), or null. */
  detail: ActionDetail | null
  /**
   * One step of a whole fix (group/request.ts), a batch of `itemsN` items or a single action (0). Step 1 carries the call that
   * made them and reports for them all; the others name no call and report nothing (`none`).
   */
  step?: { groupId: string; n: number; itemsN: number }
}

/**
 * The action's insert: never a second waiting card for the same payload in this chat, never a second row for the same
 * invocation (the unique index, `ON CONFLICT DO NOTHING`), and only where `also` holds. An approved row takes the
 * gate's epoch in the same statement.
 */
export function insertAction(n: NewRow, also: readonly Exists[]): Stmt {
  const asker = n.ctx.asker
  if (!asker) throw new Error('outbox: an action with no asker')
  const t = timing()
  const approved = n.state === 'approved'
  if (n.approverKind === 'admins' && (approved || n.verdict !== 'exact' || n.grantId !== null)) throw new Error('outbox: an admins card is a waiting exact card, never grant-backed')
  if (approved && (n.grantId === null) !== (n.onSwitch === true)) throw new Error('outbox: an approved row is approved by a grant or by the switch, exactly one')
  const reports = n.step === undefined || n.step.n === 1
  const values: SqlValue[] = [
    n.id, 1, n.state, n.verdict, n.guardrail, n.ctx.origin, n.via, asker.memberId, n.approverKind === 'admins' ? ADMINS_APPROVER : asker.memberId, n.ctx.chatId,
    n.ctx.invocation?.runId ?? null, n.ctx.invocation?.turnId ?? null, reports ? n.ctx.invocation?.toolUseId ?? null : null, n.ctx.jobId,
    n.r.accountId, n.r.accountGen, n.r.operation, n.r.policyRev, JSON.stringify(n.r.scope), n.r.scopeKey, JSON.stringify(n.r.args), n.r.payloadHash,
    n.r.records, n.r.units, JSON.stringify(n.card),
    n.grantId, approved ? (n.onSwitch ? SWITCH_APPROVER : `grant:${n.grantId}`) : null, approved ? 1 : null, approved ? n.nowMs : null, approved ? n.nowMs + t.holdMs : null,
    n.nowMs + t.expiresMs, n.nowMs, n.nowMs, n.stamp, n.approverKind, detailJson(n.detail), ...routineColumns(n.ctx),
    n.step !== undefined && n.step.itemsN > 0 ? 'batch' : 'single', n.step?.itemsN ?? 0, n.step?.groupId ?? null, n.step?.n ?? null, reports ? null : 'none',
  ]
  const conds = [
    `NOT EXISTS (SELECT 1 FROM outbox_actions WHERE chat_id = ? AND payload_hash = ? AND state = 'waiting' AND expires_at_ms > ?)`,
    // M2-D (N11): never into a chat in the trash, decided in the insert itself (a deletion may land after any read).
    'NOT EXISTS (SELECT 1 FROM chats WHERE id = ? AND deleted_at_ms IS NOT NULL)',
    ...also.map(e => `EXISTS (${e.sql})`),
  ]
  return stmt(
    `INSERT INTO outbox_actions (${INSERT_COLUMNS.join(', ')}, approved_epoch)
     SELECT ${INSERT_COLUMNS.map(() => '?').join(', ')}, ${approved ? '(SELECT epoch FROM outbox_gate WHERE id = 1)' : 'NULL'}
     WHERE ${conds.join(' AND ')}
     ON CONFLICT DO NOTHING`,
    ...values, n.ctx.chatId, n.r.payloadHash, n.nowMs, n.ctx.chatId, ...also.flatMap(e => e.params),
  )
}
