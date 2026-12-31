// A person's answers to a batch (Stage 1 M3-B, N22, N33): Approve or No for the items the card showed, and a
// "Needs a check" resolved item by item.
//  - Approve what you saw: the answer carries `upTo` (at most the tip) and the totals the card showed for items 1 to
//    `upTo`. One conditional update answers `(id, upTo)` only where those totals equal the stored items' (and every one
//    of them is still pending), clears `coalesce_key` and keeps items 1 to `upTo` on the card. In the same D1 batch, the
//    items after `upTo` (added while the card was open) move to a new card that collects in its place: a No covers only
//    what it saw too. Items 1 to `upTo` can't change after it (the triggers in 0770).
//  - Resolve: one unclear item at a time; "it didn't go out" gives its units back to a grant-backed batch's use once.
//    The batch ends `sent` or `failed` once no item is unclear (or still to send).
import type { ActionAnswerTotals, ActionChoice, ActionItemRow, ActionResolution } from '../../../shared/contract/actions.ts'
import type { PartialGroups } from '../../../shared/partial-send.ts'
import { writeStamp } from '../../db/ids.ts'
import { all, first, runBatch, stmt } from '../../db/sql.ts'
import type { Stmt } from '../../db/sql.ts'
import { membersApproveSql } from '../../permissions/members-approve.ts'
import { releaseItemSql } from '../../permissions/uses.ts'
import { refusal } from '../exists.ts'
import { cardOfRow } from '../group/read.ts'
import { sentInPart } from '../group/sql.ts'
import { operationEntry } from '../operations/index.ts'
import type { OperationEntry } from '../operations/types.ts'
import { actionLine, CHAT_NOT_DELETED, dropKept, GATE_OPEN, mayDo, newActionId, releaseUseWhere, stamped } from '../sql.ts'
import type { Exists } from '../sql.ts'
import { timing } from '../timing.ts'
import type { OutboxActionRow, OutboxActor, OutboxChange, OutboxItemRow, OutboxPort } from '../types.ts'
import { missedText, partText, STOPPED_REST } from '../words.ts'
import { batchPayloadHash, coalesceKeyOf, collectScope, itemRowOf } from './rows.ts'

/** Every item of the batch 1 to `upTo` is pending and the stored totals are the ones the card showed. SQL on `outbox_actions`. */
const SHOWN = `(SELECT COALESCE(SUM(i.records), 0) FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.n <= ?) = ?
  AND (SELECT COALESCE(SUM(i.units), 0) FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.n <= ?) = ?
  AND (SELECT COUNT(*) FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.n <= ?) >= 1
  AND NOT EXISTS (SELECT 1 FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.n <= ? AND i.state <> 'pending')`

/**
 * Stage 1 M3-L (N23): no item 1 to `upTo` is past the ceiling's largest single call now (`units_max` bounds one call,
 * one item, never a batch's total), and the batch's deepest price drop is within the brand's limit now. SQL on `outbox_actions`.
 */
export const ITEMS_WITHIN_UNITS_MAX = `(NOT EXISTS (SELECT 1 FROM outbox_items i JOIN permission_ceiling pc ON pc.operation = outbox_actions.operation
  WHERE i.action_id = outbox_actions.id AND i.n <= ? AND i.units > pc.units_max) AND ${dropKept('outbox_actions')})`

export interface BatchAnswer {
  before: OutboxActionRow
  entry: OperationEntry
  actorId: string
  choice: Extract<ActionChoice, 'approve' | 'deny'>
  ifRev: number
  upTo: number
  totals: ActionAnswerTotals
  nowMs: number
  /** From the approval to its send's start (timing.ts `holdMs`: none). */
  holdMs: number
  stamp: string
  requestId: string
  /** With a No: the change the approver asks for. */
  changeNote: string | null
}

/** A No's `change_note` and `change_note_by`: who wrote it is kept only with a note. */
export const changeNoteParams = (note: string | null, actorId: string): [string | null, string | null] => [note, note === null ? null : actorId]

/** The answer's batch. The new card's id is returned so the caller can name it. */
export function batchAnswerStmts(a: BatchAnswer, hook: (s: Stmt) => Stmt): { stmts: Stmt[]; remainderId: string } {
  const { before, nowMs, stamp } = a
  const mine = stamped(before.id, stamp)
  const approving = a.choice === 'approve'
  const shown = [a.upTo, a.totals.records, a.upTo, a.totals.units, a.upTo, a.upTo]
  const prefix = (col: 'records' | 'units') => `(SELECT COALESCE(SUM(i.${col}), 0) FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.n <= ?)`
  // As a single's answer (store.ts): for a connected tool's write, a member's Approve only while the mark covers the row
  // (PR #915 round 2). No such batch is made (`mcp.tool.call` doesn't collect); the claim's guard reads the mark, so the
  // answer does too. It has no ceiling row, so no largest call is read for it (a forged row included).
  const mcp = a.entry.connector === 'mcp'
  const may = mayDo('?', a.entry.memberMay, mcp ? membersApproveSql('outbox_actions') : undefined)
  const answer = approving
    ? stmt(
      `UPDATE outbox_actions SET state = 'approved', rev = rev + 1, approved_by = ?, approved_rev = rev + 1, approved_at_ms = ?,
         approved_epoch = (SELECT epoch FROM outbox_gate WHERE id = 1), send_at_ms = ?, grant_id = NULL, lapsed_reason = NULL,
         approved_upto = ?, coalesce_key = NULL, items_n = ?, records = ${prefix('records')}, units = ${prefix('units')}, updated_at_ms = ?, stamp = ?
       WHERE id = ? AND rev = ? AND state = 'waiting' AND kind = 'batch' AND approver = ? AND expires_at_ms > ? AND items_n >= ?
         AND ${may} AND EXISTS (${GATE_OPEN}) AND ${CHAT_NOT_DELETED}${mcp ? '' : ` AND ${ITEMS_WITHIN_UNITS_MAX}`} AND ${SHOWN}`,
      a.actorId, nowMs, nowMs + a.holdMs, a.upTo, a.upTo, a.upTo, a.upTo, nowMs, stamp,
      before.id, a.ifRev, a.actorId, nowMs, a.upTo, a.actorId, ...(mcp ? [] : [a.upTo]), ...shown,
    )
    : stmt(
      `UPDATE outbox_actions SET state = 'denied', rev = rev + 1, coalesce_key = NULL, items_n = ?, records = ${prefix('records')},
         units = ${prefix('units')}, change_note = ?, change_note_by = ?, updated_at_ms = ?, stamp = ?
       WHERE id = ? AND rev = ? AND state = 'waiting' AND kind = 'batch' AND approver = ? AND items_n >= ?
         AND EXISTS (SELECT 1 FROM members m WHERE m.id = ? AND m.kind = 'person' AND m.status = 'active') AND ${CHAT_NOT_DELETED} AND ${SHOWN}`,
      a.upTo, a.upTo, a.upTo, ...changeNoteParams(a.changeNote, a.actorId), nowMs, stamp, before.id, a.ifRev, a.actorId, a.upTo, a.actorId, ...shown,
    )
  const remainderId = newActionId()
  const stmts: Stmt[] = [
    answer,
    ...remainderStmts({ from: before, upTo: a.upTo, newId: remainderId, onlyIf: mine, nowMs, stamp, actorId: a.actorId, requestId: a.requestId }),
  ]
  // A No is final: only now, with the items after `upTo` gone to their new card, so the trigger withdraws only the
  // items the person said no to.
  if (!approving) stmts.push(stmt('UPDATE outbox_actions SET final_at_ms = ? WHERE id = ? AND stamp = ?', nowMs, before.id, stamp))
  stmts.push(hook(actionLine({
    atMs: nowMs, actorId: a.actorId, requestId: a.requestId, args: { action: 'action.answered', actionId: before.id, choice: a.choice, upTo: a.upTo },
  }, mine)))
  return { stmts, remainderId }
}

/**
 * Whether items that joined this declined card after its approver saw it still wait on a card of their own (the remainder
 * below). Asked only for a No with a change note: the agent is told those changes stand as they were.
 */
export async function laterItemsWait(db: D1Database, row: Pick<OutboxActionRow, 'id' | 'chat_id' | 'kind' | 'change_note'>, nowMs: number): Promise<boolean> {
  if (row.kind !== 'batch' || row.change_note === null) return false
  return (await first<{ one: number }>(db, stmt(
    `SELECT 1 AS one FROM outbox_actions k WHERE k.chat_id = ? AND k.state = 'waiting' AND k.kind = 'batch' AND k.expires_at_ms > ?
       AND EXISTS (SELECT 1 FROM outbox_items i WHERE i.action_id = k.id AND i.moved_from = ?) LIMIT 1`, row.chat_id, nowMs, row.id))) !== null
}

/** The most of a draft order's products its name lists. */
const DRAFT_LINES_NAMED = 3

/**
 * A change with no record of its own yet (a draft order), named by its products and quantities, or null. Only that
 * shape is taken from the row: what follows it holds free text.
 */
function productsName(change: string): string | null {
  const lines = change.split(';')[0]!.split(', ')
  if (!lines.every(l => /^\d+ × variant \d+$/.test(l))) return null
  const more = lines.length - DRAFT_LINES_NAMED
  return `draft order of ${lines.slice(0, DRAFT_LINES_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

/** The records one item changes: each order of a call that names orders. */
function itemRecords(row: ActionItemRow, n: number): string[] {
  const orders = /^Orders? (\d+(?:, \d+)*)$/.exec(row.ref)?.[1]
  if (orders !== undefined) return orders.split(', ').map(o => `Order ${o}`)
  return [row.ref || (productsName(row.change) ?? `item ${n}`)]
}

/** Null for any row but a batch that ended `sent` or waits on a check, and for one with every item gone out. */
export async function batchMissed(db: D1Database, row: Pick<OutboxActionRow, 'id' | 'kind' | 'state' | 'operation'>): Promise<string | null> {
  if (row.kind !== 'batch' || (row.state !== 'sent' && row.state !== 'needs_check')) return null
  const entry = operationEntry(row.operation)
  if (!entry) throw new Error(`outbox: batch ${row.id} names no operation`)
  const items = (await all<Pick<OutboxItemRow, 'n' | 'line' | 'args_json' | 'state' | 'result_json'>>(db, stmt(
    'SELECT n, line, args_json, state, result_json FROM outbox_items WHERE action_id = ? ORDER BY n', row.id,
  ))).map(i => {
    const shown = itemRowOf(entry, i.args_json, i.line)
    return { ...i, shown, records: itemRecords(shown, i.n) }
  })
  const times = (of: readonly string[]) => of.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<string, number>())
  const perRecord = times(items.flatMap(i => i.records))
  // A record changed more than once is named with the change where the row says it in server words and digits (a
  // stock change's place and amount).
  const nameOf = (record: string, shown: ActionItemRow) =>
    perRecord.get(record)! > 1 && shown.amount !== undefined ? `${record} (${shown.change}, ${shown.amount})` : record
  const perName = times(items.flatMap(i => i.records.map(r => nameOf(r, i.shown))))
  const refused: string[] = []
  const unclear: string[] = []
  for (const i of items) {
    if (i.state !== 'sent' && i.state !== 'failed' && i.state !== 'needs_check') continue
    // A call of several orders that went out in part names which of its own didn't.
    const groups = i.result_json === null ? undefined : (JSON.parse(i.result_json) as { partial?: PartialGroups }).partial
    if (groups !== undefined) {
      // Once a person has answered for the unclear ones, the item's state says which way they went.
      refused.push(...[...groups.refused, ...(i.state === 'failed' ? groups.unclear : [])].map(o => nameOf(`Order ${o}`, i.shown)))
      if (i.state === 'needs_check') unclear.push(...groups.unclear.map(o => nameOf(`Order ${o}`, i.shown)))
    } else if (i.state !== 'sent') {
      ;(i.state === 'failed' ? refused : unclear).push(...i.records.map(r => nameOf(r, i.shown)))
    }
  }
  // What still reads alike says how many of the changes by that name it stands for.
  const counted = (names: readonly string[]) => [...times(names)].map(([name, k]) => {
    const of = perName.get(name)!
    return of > 1 ? `${name.charAt(0).toLowerCase()}${name.slice(1)} (${k} of ${of} changes)` : name
  })
  return refused.length + unclear.length === 0 ? null : missedText(counted(refused), counted(unclear))
}

/**
 * The items after `upTo` of `from` (pending ones only) to a new waiting batch, in place: their ids and calls kept,
 * `action_id` and `n` renumbered from 1, `moved_from` set. The new card collects under the batch's key unless another
 * row holds it. Only where `onlyIf` holds and there is such an item.
 */
function remainderStmts(p: {
  from: OutboxActionRow; upTo: number; newId: string; onlyIf: Exists; nowMs: number; stamp: string; actorId: string; requestId: string
}): Stmt[] {
  // Stage 2 A4: the key calls collect under (`collectScope`): a grant-backed batch's row holds its call's own scope.
  const scopeKey = collectScope(p.from.operation, JSON.parse(p.from.scope_json) as Record<string, string>).scopeKey
  const key = coalesceKeyOf({ operation: p.from.operation, accountId: p.from.account_id, accountGen: p.from.account_gen, scopeKey })
  const after = "FROM outbox_items i WHERE i.action_id = o.id AND i.n > ? AND i.state = 'pending'"
  return [
    // A batch is never a connected tool's write (`mcp.tool.call` never collects or splits), so the remainder names no
    // `mark_rev` and the insert trigger pins nothing: no mark can cover it.
    stmt(
      `INSERT INTO outbox_actions (id, rev, state, verdict, guardrail, origin, via, asked_by, approver, chat_id, run_id, turn_id, tool_use_id, job_id,
         account_id, account_gen, operation, policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json,
         expires_at_ms, created_at_ms, updated_at_ms, stamp, kind, items_n, coalesce_key, request_id)
       SELECT ?, 1, 'waiting', 'exact', o.guardrail, o.origin, o.via, o.asked_by, o.approver, o.chat_id, o.run_id, o.turn_id, NULL, o.job_id,
         o.account_id, o.account_gen, o.operation, o.policy_rev, o.scope_json, o.scope_key, 'null', ?,
         (SELECT SUM(i.records) ${after}), (SELECT SUM(i.units) ${after}), json_set(o.card_json, '$.title', 'Changes in ' || json_extract(o.card_json, '$.label'), '$.lines', json('[]')),
         ?, ?, ?, ?, 'batch', (SELECT MAX(i.n) - ? ${after}),
         CASE WHEN EXISTS (SELECT 1 FROM outbox_actions k WHERE k.chat_id = o.chat_id AND k.coalesce_key = ?) THEN NULL ELSE ? END, o.request_id
       FROM outbox_actions o WHERE o.id = ? AND EXISTS (${p.onlyIf.sql}) AND EXISTS (SELECT 1 ${after})`,
      p.newId, batchPayloadHash(p.newId), p.upTo, p.upTo, p.nowMs + timing().expiresMs, p.nowMs, p.nowMs, p.stamp, p.upTo, p.upTo,
      key, key, p.from.id, ...p.onlyIf.params, p.upTo,
    ),
    stmt(
      `UPDATE outbox_items SET action_id = ?, n = n - ?, moved_from = ?, updated_at_ms = ?
       WHERE action_id = ? AND n > ? AND state = 'pending' AND EXISTS (SELECT 1 FROM outbox_actions WHERE id = ? AND stamp = ?)`,
      p.newId, p.upTo, p.from.id, p.nowMs, p.from.id, p.upTo, p.newId, p.stamp,
    ),
    // The new card's request line, with no guardrail when its batch ran under a grant (as a stopped batch's, send.ts).
    stmt(
      `INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)
       SELECT ?, ?, 'action.requested', 'action', a.id,
         json_remove(json_object('actionId', a.id, 'operation', a.operation, 'verdict', 'exact', 'guardrail', a.guardrail, 'origin', a.origin,
           'records', a.records, 'units', a.units), CASE WHEN a.guardrail IS NULL THEN '$.guardrail' ELSE '$.none' END), ?
       FROM outbox_actions a WHERE a.id = ? AND a.stamp = ?`,
      p.nowMs, p.actorId, p.requestId, p.newId, p.stamp,
    ),
  ]
}

/**
 * A batch ends once no item is pending, sending or unclear: `sent` if any item went out (its ref counts them against
 * what the approval covered, in server words: "48 of 50 went out", "2 of 5 went out; the other 3 moved to a new card
 * for a new OK", "2 of 2 went out; 1 only in part", "20 of 40 went out; someone stopped the rest"); `failed` if none did and one failed (with the reason when every item it covered failed with the same one, or how many failed and how many a person stopped); `withdrawn` if none was sent or failed (every item
 * moved to a new card or was withdrawn when the batch stopped, its `lapsed_reason` saying why). Only where `onlyIf`
 * holds and the row is in `from`. A batch that ends `failed` or `withdrawn` gives its whole use back (`release`, to run
 * after any line that reads whether it was held).
 */
export function endBatchStmts(p: {
  row: Pick<OutboxActionRow, 'id' | 'approved_rev'>; from: 'sending' | 'needs_check'; onlyIf: Exists; nowMs: number; requestId: string; stamp: string
}): { end: Stmt; release: Stmt | null } {
  const open = "SELECT 1 FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.state IN ('pending', 'sending', 'needs_check')"
  const count = (state: string) => `(SELECT COUNT(*) FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.state = '${state}')`
  // Counted against what the approval covered (#501): items that moved to a new card when the batch stopped are named
  // as such, never left out of the count.
  const total = 'COALESCE(approved_upto, (SELECT COUNT(*) FROM outbox_items i WHERE i.action_id = outbox_actions.id))'
  const moved = `(${total} - (SELECT COUNT(*) FROM outbox_items i WHERE i.action_id = outbox_actions.id))`
  // A whole fix's step says this of itself (group/card.ts `stepPart`).
  const inPart = `(SELECT COUNT(*) FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.state = 'sent' AND outbox_actions.group_id IS NULL AND ${sentInPart('i')})`
  const restStopped = `(lapsed_reason = 'stopped' AND ${count('withdrawn')} > 0)`
  // Why nothing went out, when every item the approval covered failed with the same stored reason; else null, so a batch
  // stopped partway never gives one item's reason for the items that were withdrawn or moved to a new card untried.
  const why = `(SELECT CASE WHEN COUNT(i.result_json) = ${total} AND COUNT(DISTINCT i.result_json) = 1 THEN MIN(i.result_json) END
           FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.state = 'failed')`
  const ended = stamped(p.row.id, p.stamp)
  const useRev = p.row.approved_rev
  return {
    end: stmt(
      `UPDATE outbox_actions SET state = CASE WHEN ${count('sent')} > 0 THEN 'sent' WHEN ${count('failed')} > 0 THEN 'failed' ELSE 'withdrawn' END,
         rev = rev + 1,
         result_json = CASE WHEN ${count('sent')} > 0 THEN json_object('ref', ${count('sent')} || ' of ' || ${total} || ' went out'
           || CASE WHEN ${inPart} > 0 THEN '; ' || ${inPart} || ' only in part' ELSE '' END
           || CASE WHEN ${moved} > 0 THEN '; the other ' || ${moved} || ' moved to a new card for a new OK' ELSE '' END
           || CASE WHEN ${restStopped} THEN '; ${STOPPED_REST}' ELSE '' END)
           WHEN ${count('failed')} > 0 AND ${restStopped} THEN json_object('stopped', json_object('failed', ${count('failed')}, 'notRun', ${count('withdrawn')}))
           ELSE ${why} END,
         error_code = CASE WHEN ${count('sent')} > 0 OR ${count('failed')} = 0 THEN NULL
           ELSE COALESCE((SELECT i.error_code FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.state = 'failed'
             AND i.error_code IS NOT NULL ORDER BY i.n LIMIT 1), 'internal') END,
         final_at_ms = ?, updated_at_ms = ?, stamp = ?
       WHERE id = ? AND state = ? AND kind = 'batch' AND NOT EXISTS (${open}) AND EXISTS (${p.onlyIf.sql})`,
      p.nowMs, p.nowMs, p.stamp, p.row.id, p.from, ...p.onlyIf.params,
    ),
    release: useRev === null ? null : releaseUseWhere(
      { actionId: p.row.id, actionRev: useRev, reason: 'failed', atMs: p.nowMs },
      { sql: `${ended.sql} AND state IN ('failed', 'withdrawn')`, params: ended.params },
    ),
  }
}

/** `endBatchStmts` as a list, the end first. */
export function endBatchList(p: Parameters<typeof endBatchStmts>[0]): Stmt[] {
  const e = endBatchStmts(p)
  return e.release ? [e.end, e.release] : [e.end]
}

/** One unclear item resolved: the batch's revision moves (the person's `ifRev`), then the item, then maybe the batch's end. */
function resolveItemStmts(p: {
  before: OutboxActionRow; item: Pick<OutboxItemRow, 'n' | 'units'>; outcome: ActionResolution; ifRev: number; actorId: string; nowMs: number
  stamp: string; requestId: string; hook: (s: Stmt) => Stmt
}): Stmt[] {
  const { before, nowMs, stamp } = p
  const mine = stamped(before.id, stamp)
  const useRev = before.approved_rev
  const itemNow = (state: string): Exists => ({
    sql: `${mine.sql} AND EXISTS (SELECT 1 FROM outbox_items WHERE action_id = ? AND n = ? AND state = '${state}' AND resolved_at_ms = ?)`,
    params: [...mine.params, before.id, p.item.n, nowMs],
  })
  const line = (released: boolean, onlyIf: Exists) => p.hook(actionLine({
    atMs: nowMs, actorId: p.actorId, requestId: p.requestId, args: { action: 'action.resolved', actionId: before.id, outcome: p.outcome, released, item: p.item.n },
  }, onlyIf))
  const itemUse: Exists = { sql: 'SELECT 1 FROM permission_uses WHERE id = ? AND released_at_ms IS NULL', params: [`${before.id}#${useRev ?? 0}`] }
  return [
    stmt(
      `UPDATE outbox_actions SET rev = rev + 1, resolved_by = ?, resolved_at_ms = ?, updated_at_ms = ?, stamp = ?
       WHERE id = ? AND rev = ? AND state = 'needs_check' AND kind = 'batch'
         AND EXISTS (SELECT 1 FROM members m WHERE m.id = ? AND m.kind = 'person' AND m.status = 'active'
           AND (m.id = outbox_actions.approver OR m.role = 'admin'))
         AND EXISTS (SELECT 1 FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.n = ? AND i.state = 'needs_check')`,
      p.actorId, nowMs, nowMs, stamp, before.id, p.ifRev, p.actorId, p.item.n,
    ),
    stmt(
      `UPDATE outbox_items SET state = ?, resolved_by = ?, resolved_at_ms = ?, updated_at_ms = ?
       WHERE action_id = ? AND n = ? AND state = 'needs_check' AND EXISTS (${mine.sql})`,
      p.outcome, p.actorId, nowMs, nowMs, before.id, p.item.n, ...mine.params,
    ),
    // The line's `released` is decided before the release, in SQL: this item gave units back only from a live use.
    ...(p.outcome === 'failed' && useRev !== null
      ? [
        line(true, { sql: `${itemNow('failed').sql} AND EXISTS (${itemUse.sql})`, params: [...itemNow('failed').params, ...itemUse.params] }),
        line(false, { sql: `${itemNow('failed').sql} AND NOT EXISTS (${itemUse.sql})`, params: [...itemNow('failed').params, ...itemUse.params] }),
        releaseItemSql({ actionId: before.id, actionRev: useRev, n: p.item.n, units: p.item.units, reason: 'failed', atMs: nowMs }, itemNow('failed')),
      ]
      : [line(false, itemNow(p.outcome))]),
    ...endBatchList({ row: before, from: 'needs_check', onlyIf: mine, nowMs, requestId: p.requestId, stamp }),
  ]
}

/** A person's word on one unclear item of a batch, by its position (store.ts `resolve`, which checked who may say it). */
export async function resolveItem(
  d: { db: D1Database; requestId: string; hook: (s: Stmt) => Stmt; nowMs: number }, actor: OutboxActor, before: OutboxActionRow, input: Parameters<OutboxPort['resolve']>[2],
): Promise<OutboxChange> {
  if (input.item === undefined) return refusal('invalid')
  const item = await first<Pick<OutboxItemRow, 'n' | 'units' | 'state' | 'result_json'>>(d.db, stmt('SELECT n, units, state, result_json FROM outbox_items WHERE action_id = ? AND n = ?', before.id, input.item))
  if (!item) return refusal('not_found')
  if (partText(item.result_json) !== null && input.outcome === 'failed') return refusal('invalid')
  const stamp = writeStamp(d.requestId)
  await runBatch(d.db, resolveItemStmts({ before, item, outcome: input.outcome, ifRev: input.ifRev, actorId: actor.memberId, nowMs: d.nowMs, stamp, requestId: d.requestId, hook: d.hook }))
  const after = await first<OutboxActionRow>(d.db, stmt('SELECT * FROM outbox_actions WHERE id = ?', before.id))
  if (after && after.stamp === stamp) return { action: await cardOfRow(d.db, after) }
  if (!after || after.rev !== input.ifRev || after.state !== 'needs_check' || item.state !== 'needs_check') return refusal('conflict')
  return refusal('forbidden')
}
