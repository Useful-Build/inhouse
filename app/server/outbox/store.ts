// The outbox's port (N11, N15): `request` is the only way a write gets in; every other change to a row is a person's
// (answer, Undo, withdraw, resolve) or the dispatcher's (dispatch.ts, sweep.ts). Each write is one D1 batch: one
// conditional update (or insert) that decides, then statements and audit lines that act only where its stamp is. The
// rules on who may act sit in that update's WHERE, never only in a read before it.
import { BATCH_FIRST_LINES, type ActionCard, type ActionDetail, type ActionFilter, type ActionItemsPage } from '../../shared/contract/actions.ts'
import type { AuditHook } from '../db/audit.ts'
import { writeStamp } from '../db/ids.ts'
import { first, runBatch, stmt } from '../db/sql.ts'
import type { SqlValue, Stmt } from '../db/sql.ts'
import { decideCore, memberHolder } from '../permissions/decide.ts'
import { alwaysAllowStmts, instructionShaOf } from '../permissions/grants.ts'
import { MARKED_NOW_SQL, membersApproveSql, REROUTE_TO_ADMINS_SQL } from '../permissions/members-approve.ts'
import { NUDGE_AFTER } from '../permissions/policy.ts'
import { resolve } from '../permissions/resolve.ts'
import type { DecideCtx, Proposed, Resolved, Verdict } from '../permissions/types.ts'
import { reserveUseSql, useDay as dayOfUse } from '../permissions/uses.ts'
import { collectScope, itemsPage } from './batch/rows.ts'
import { ADMINS_APPROVER, cardsOf, kindOf, runActionRows, type StoredCard, type Viewer } from './card.ts'
import { spendOfCall, storedTitle } from './spend.ts'
import { accountOf, brandTimeZone, cardFactsFor, type OutboxFacts } from './facts.ts'
import { callDetail } from './detail.ts'
import { batchAnswerStmts, changeNoteParams, ITEMS_WITHIN_UNITS_MAX, resolveItem } from './batch/answer.ts'
import { stopRest } from './batch/stop-rest.ts'
import { outboxNotifier } from './notify.ts'
import { answerSteps, withdrawSteps } from './group/answer.ts'
import { cardOfRow, cardRow, cardRows } from './group/read.ts'
import { pastLimitNow } from './past-limit.ts'
import { payloadsOf, requestSteps, unclearIn } from './group/request.ts'
import type { StepsResult } from './group/request.ts'
import { beforeDeciding, chatClosed, existsNow, matchesOrderRecord, refusal, turnOver } from './exists.ts'
import { alreadyWaiting, collect, collectingItems, noWaitingDup, oneCallBatch, overBatchMax, overBulk, replayItem, roomForCard } from './batch/request.ts'
import { grantDefaults, operationEntry } from './operations/index.ts'
import { onCeiling } from './operations/types.ts'
import {
  ANSWERER, actionLine, both, butNot, CHAT_NOT_DELETED, discountKept, dropKept, GATE_OPEN, mayDo, newActionId, permissionUseKey, releaseUseWhere, reserveUseByKeyWhere, stamped,
  unreleasedUse, type Exists,
} from './sql.ts'
import { insertAction } from './insert.ts'
import { switchCapRoom } from './switch.ts'
import { timing } from './timing.ts'
import { markOutcome, setAttrs, withSpan } from '../trace/span.ts'
import type {
  OutboxActionRow, OutboxActor, OutboxChange, OutboxPort, OutboxRefusal, OutboxRefuseReason, OutboxRequestCtx, OutboxRequestResult,
} from './types.ts'
import { partText, REFUSAL_TEXT } from './words.ts'
import { isFixTask } from '../today/fixes.ts'

export interface OutboxDeps {
  db: D1Database
  /** This request's id: every write stamps with it and its audit lines carry it. */
  requestId: string
  now: () => number
  /** `request`'s reads (accounts, channels, ceiling, grants). Only `request` needs them. */
  facts?: OutboxFacts
  /**
   * Asks BrandAgent to run `outbox-send:<id>` at `atMs` (its `poke`). A failure is logged, not thrown: the approval
   * stands, and the sweep finds an approved row whose task was lost within `lostTaskMs` of its hold.
   */
  schedule: (actionId: string, atMs: number) => Promise<void>
  /** Whether the asking turn still runs (exists.ts `turnOver`): a `request` that would store a change with no card throws without it. */
  turnLive?: (turnId: string) => Promise<boolean>
  /** Tests only: swaps an audit statement (an invalid one proves the change rolls back with it). */
  hook?: AuditHook
}

/**
 * Stage 1 M4-K3 (N48): the action key of a script's `n`th proposal (1-based, at most SCRIPT_PROPOSAL_KEYS): the admitted
 * code_run call's `tool_use_id`, `#`, `n`. The outbox's `(chat_id, tool_use_id)` index then makes each proposal's
 * request, made again after a crash or by a replay, return its own row or item. (notification_send keys its channels
 * `<tool_use_id>#<channel id>` on its own call's id; a channel id is never a bare number, and the ids differ anyway.)
 */
export const SCRIPT_PROPOSAL_KEYS = 50
/**
 * Stage 1 M4-K3 (N48): the most proposals, and records across them, one script makes: the hub contract's
 * SCRIPT_PROPOSALS_MAX, written out here because product code never imports a value from the hub (the product build's
 * scan fails on it). script-proposals.test.ts checks the two are equal.
 */
export const SCRIPT_PROPOSALS_MAX = { proposals: SCRIPT_PROPOSAL_KEYS, records: 500 } as const
export function proposalKey(toolUseId: string, n: number): string {
  if (toolUseId.includes('#') || !Number.isInteger(n) || n < 1 || n > SCRIPT_PROPOSAL_KEYS) throw new Error(`outbox: no proposal key ${n} for a call`)
  return `${toolUseId}#${n}`
}
/**
 * Stage 1 M4-K3 (N48): how one script's proposals go in. A kind (operation, account, scope) of two or more proposals
 * whose records add up past the operation's bulk threshold, when it collects, is collected (`request`'s `collect`): one
 * item a proposal. The rest go one by one (a lone proposal over the threshold is M3's own exact batch, a line a record). Decided from the operation's facts only (its entry and the ceiling), never from a tool's text or the
 * script's return. A proposal that doesn't resolve is left to its own request (which refuses it).
 */
export interface ScriptPlan { collect: boolean[]; records: number }

const refusedRequest = (reason: OutboxRefuseReason, detail?: string): OutboxRequestResult => ({ outcome: 'refused', reason, text: detail ?? REFUSAL_TEXT[reason] })

/** A row a person may see: their own (asked or to approve), or any for an admin (N15; an admins card is every admin's). */
export const mayView = (row: Pick<OutboxActionRow, 'asked_by' | 'approver'>, v: Viewer): boolean =>
  v.role === 'admin' || row.asked_by === v.memberId || row.approver === v.memberId

/**
 * The row's units, price drop and discount are within the ceiling and the brand's limits now. An approval past one (lowered
 * since the card was made) is refused at the answer; a missing row is the claim's `over_ceiling`. One parameter, the time.
 */
const WITHIN_LIMITS = `(NOT EXISTS (SELECT 1 FROM permission_ceiling pc WHERE pc.operation = outbox_actions.operation
  AND outbox_actions.units > pc.units_max) AND ${dropKept('outbox_actions')} AND ${discountKept('outbox_actions')})`

/** Stage 1 M3-X (N25): who may undo an approval in its hold: the approver, or for an admins card the admin who approved it. */
const UNDOER = "(CASE WHEN approver_kind = 'admins' THEN approved_by = ? ELSE approver = ? END)"

export function openOutbox(d: OutboxDeps): OutboxPort & {
  get(viewer: Viewer, id: string): Promise<OutboxActionRow | null>
  list(viewer: Viewer, filter: ActionFilter): Promise<OutboxActionRow[]>
  /** Stage 1 M4-K3 (N48): which of one script's proposals collect, and the records they add up to (`ScriptPlan`). */
  planScript(proposed: readonly Proposed[]): Promise<ScriptPlan>
  /** A fix's ordered steps as one card (group/request.ts). */
  requestSteps(ctx: OutboxRequestCtx, proposed: readonly Proposed[]): Promise<StepsResult>
} {
  const { db } = d
  const hook = d.hook ?? (s => s)
  const row = (id: string) => first<OutboxActionRow>(db, stmt('SELECT * FROM outbox_actions WHERE id = ?', id))
  const byInvocation = (chatId: string, toolUseId: string) =>
    first<OutboxActionRow>(db, stmt('SELECT * FROM outbox_actions WHERE chat_id = ? AND tool_use_id = ?', chatId, toolUseId))
  const holds = (e: Exists) => existsNow(db, e)
  const chatDeleted = (chatId: string) => holds({ sql: 'SELECT 1 FROM chats WHERE id = ? AND deleted_at_ms IS NOT NULL', params: [chatId] })
  const gateOpen = () => holds({ sql: GATE_OPEN, params: [] })
  const scheduleSend = async (actionId: string, atMs: number) => {
    try {
      await d.schedule(actionId, atMs)
    } catch (err) {
      console.error({ event: 'outbox_schedule_failed', actionId, requestId: d.requestId, error: err instanceof Error ? err.name : 'unknown' })
    }
  }
  const at = (actorId: string, nowMs: number) => ({ atMs: nowMs, actorId, requestId: d.requestId })

  /**
   * `decideCore` on fresh facts; `ask_only` never runs (`approval_request`): a grant's run is an ask card, and a switch
   * run is the exact card the tool's write always is without its switch. A script's proposal (`script`) never runs on
   * the switch either (decision 0033, kept guard 9: connected writes never run from `code_run`); a grant's run stands. `exactOnly` (exists.ts `beforeDeciding`): only the exact card.
   */
  function decide(facts: OutboxFacts, ctx: OutboxRequestCtx, r: Resolved, mode: 'tool' | 'ask_only', script: boolean, exactOnly: boolean): Promise<Verdict> {
    // The decision in a span: where the ask came from, how it was asked, and the verdict (never the write's content).
    return withSpan('outbox.decide', { 'inhouse.request_id': d.requestId, 'inhouse.origin': ctx.origin, 'inhouse.mode': mode, 'inhouse.script': script }, async span => {
      const v = await decideOn(facts, ctx, r, mode, script, exactOnly)
      span.setAttribute('inhouse.outcome', v.verdict)
      return v
    })
  }

  async function decideOn(facts: OutboxFacts, ctx: OutboxRequestCtx, r: Resolved, mode: 'tool' | 'ask_only', script: boolean, exactOnly: boolean): Promise<Verdict> {
    const f = await facts.decideFacts(r, ctx satisfies DecideCtx)
    const v = decideCore(f, ctx, r)
    if ((exactOnly && (v.verdict === 'run' || v.verdict === 'ask')) || (script && v.verdict === 'run' && 'authority' in v)) return { verdict: 'exact', guardrail: 'unreviewed', approver: 'asker' }
    if (mode === 'ask_only' && v.verdict === 'run') {
      return 'authority' in v ? { verdict: 'exact', guardrail: 'unreviewed', approver: 'asker' } : { verdict: 'ask', nudge: ctx.origin !== 'routine' && f.allowOnceCount >= NUDGE_AFTER }
    }
    return v
  }

  /** One call's payloads: as it runs on its switch, and as a card carries it. Equal unless an On tool takes a `confirm`. */
  interface CallHashes { ran: string; card: string }
  const sameCall = (prior: OutboxActionRow, h: CallHashes) => prior.payload_hash === h.ran || prior.payload_hash === h.card

  /** After an insert that didn't apply: the same invocation's row, the waiting card for the same payload, or why its chat takes none. */
  async function existingFor(ctx: OutboxRequestCtx, h: CallHashes): Promise<OutboxRequestResult | null> {
    if (ctx.invocation) {
      const prior = await byInvocation(ctx.chatId, ctx.invocation.toolUseId)
      if (prior) return sameCall(prior, h) ? { outcome: 'existing', action: prior } : refusedRequest('invocation_conflict')
    }
    const dup = await alreadyWaiting(db, ctx, h.card, d.now())
    if (dup) return dup
    const closed = await chatClosed(db, ctx.chatId)
    return closed && refusedRequest(closed)
  }

  /**
   * Stage 2 S-41: the routine a routine's card would make "Always allow for this routine" for: its id, the instruction as
   * read now and its digest, when the routine is a live team routine whose instruction digest is still the card's; null
   * otherwise (no grant). A card with no routine (made before 0895) is never an ask card, so never answered `always`.
   */
  async function routineForGrant(before: OutboxActionRow): Promise<{ id: string; instructionSha: string; instruction: string } | null> {
    if (before.routine_id === null || before.instruction_sha === null) return null
    const rt = await first<{ instruction: string }>(db, stmt("SELECT instruction FROM routines WHERE id = ? AND origin = 'team' AND deleted_at_ms IS NULL", before.routine_id))
    if (!rt) return null
    const sha = await instructionShaOf(rt.instruction)
    return sha === before.instruction_sha ? { id: before.routine_id, instructionSha: sha, instruction: rt.instruction } : null
  }

  /** Stage 1 M3-B (N22, N33): Approve or No for a batch's items 1 to `upTo`, as the card showed them. */
  async function answerBatch(actor: OutboxActor, before: OutboxActionRow, input: Parameters<OutboxPort['answer']>[2], nowMs: number): Promise<OutboxChange> {
    if (input.upTo === undefined || input.totals === undefined) return refusal('invalid')
    if (input.choice !== 'approve' && input.choice !== 'deny') return refusal('invalid')
    const entry = operationEntry(before.operation)
    if (!entry) throw new Error(`outbox: a stored action names no operation (${before.id})`)
    const stamp = writeStamp(d.requestId)
    const { stmts } = batchAnswerStmts({
      before, entry, actorId: actor.memberId, choice: input.choice, ifRev: input.ifRev, upTo: input.upTo, totals: input.totals, nowMs,
      holdMs: timing().holdMs, stamp, requestId: d.requestId, changeNote: input.changeNote ?? null,
    }, hook)
    await runBatch(db, stmts)
    const after = await row(before.id)
    if (after && after.stamp === stamp) {
      if (after.state === 'approved') await scheduleSend(after.id, after.send_at_ms as number)
      return { action: after }
    }
    if (!after || after.rev !== input.ifRev || after.state !== 'waiting' || after.expires_at_ms <= nowMs) return refusal('conflict')
    if (await chatDeleted(after.chat_id)) return refusal('conflict')
    const shown = await first<{ n: number; records: number; units: number; open: number }>(db, stmt(
      `SELECT COUNT(*) AS n, COALESCE(SUM(records), 0) AS records, COALESCE(SUM(units), 0) AS units, SUM(state <> 'pending') AS open
       FROM outbox_items WHERE action_id = ? AND n <= ?`,
      after.id, input.upTo,
    ))
    if (after.items_n < input.upTo || !shown || shown.n === 0 || shown.records !== input.totals.records || shown.units !== input.totals.units || (shown.open ?? 0) > 0) {
      return refusal('conflict', 'totals_changed')
    }
    if (input.choice === 'approve' && !(await gateOpen())) return refusal('conflict', 'paused')
    if (input.choice === 'approve' && entry.connector !== 'mcp' && (await first<{ one: number }>(db, stmt(`SELECT 1 AS one FROM outbox_actions WHERE id = ? AND NOT ${ITEMS_WITHIN_UNITS_MAX}`, after.id, input.upTo))) !== null) {
      return refusal('conflict', 'over_limit')
    }
    return refusal('forbidden')
  }

  async function answerOne(actor: OutboxActor, actionId: string, input: Parameters<OutboxPort['answer']>[2]): Promise<OutboxChange> {
    const nowMs = d.now()
    const before = await row(actionId)
    if (!before || !mayView(before, actor)) return refusal('not_found')
    // Stage 1 M3-X (N25): an admins card is any active admin's to answer, never its member asker's.
    if (before.approver_kind === 'admins' ? actor.role !== 'admin' : before.approver !== actor.memberId) return refusal('forbidden', 'not_owner')
    // M2-D (N11): a card whose chat was deleted can't be answered (its deletion withdraws it; this covers the race).
    if (await chatDeleted(before.chat_id)) return refusal('conflict')
    if (input.changeNote !== undefined && input.choice !== 'deny') return refusal('invalid')
    const past = input.choice === 'approve' && before.state === 'waiting' ? await pastLimitNow(db, before, nowMs) : null
    if (past !== null) return refusal('conflict', 'over_limit', past)
    if (before.group_id !== null) return answerSteps({ db, requestId: d.requestId, hook, nowMs, schedule: scheduleSend }, actor, before, input)
    if (input.steps !== undefined) return refusal('invalid')
    const kind = kindOf(before)
    if (before.kind === 'batch') return answerBatch(actor, before, input, nowMs)
    // Stage 1 M3 (N33): `upTo` and `totals` belong to a batch's answer only.
    if (input.upTo !== undefined || input.totals !== undefined) return refusal('invalid')
    if (input.choice !== 'deny' && kind !== (input.choice === 'approve' ? 'exact' : 'ask')) return refusal('invalid')
    if (input.choice === 'always' && await isFixTask(db, before.chat_id)) return refusal('invalid') // In a fix every change asks, whatever is allowed.
    const entry = operationEntry(before.operation)
    if (!entry) throw new Error(`outbox: a stored action names no operation (${actionId})`)
    const stamp = writeStamp(d.requestId)
    const mine = stamped(actionId, stamp)
    const approving = input.choice !== 'deny'
    const mcp = entry.connector === 'mcp'
    const ceiled = onCeiling(entry)
    const sendAt = nowMs + timing().holdMs
    // Stage 2 S-40: a member's Approve on a connected tool's write passes only while the mark "members can approve" still
    // covers the card (members-approve.ts: its tool, at the revision the card was made under), read in the update itself:
    // a mark changed while the card waited stops it. A connected tool's write has no ceiling row, so no ceiling limit is
    // read for it.
    // The card's kind, in SQL: an `ask` card takes Allow once and Always allow, an exact one Approve (card.ts `kindOf`;
    // Stage 2 S-41: a routine's card is an ask card only when it carries its routine).
    // Only a single action is answered here (a batch's answer is `answerBatch`'s).
    const kindSql = input.choice === 'approve' ? "kind = 'single' AND (verdict = 'exact' OR (origin = 'routine' AND routine_id IS NULL))"
      : input.choice === 'deny' ? "kind = 'single'" : "kind = 'single' AND verdict <> 'exact' AND (origin <> 'routine' OR routine_id IS NOT NULL)"
    const stmts: Stmt[] = [approving
      ? stmt(
        `UPDATE outbox_actions SET state = 'approved', rev = rev + 1, approved_by = ?, approved_rev = rev + 1, approved_at_ms = ?,
           approved_epoch = (SELECT epoch FROM outbox_gate WHERE id = 1), send_at_ms = ?, grant_id = NULL, lapsed_reason = NULL,
           updated_at_ms = ?, stamp = ?
         WHERE id = ? AND rev = ? AND state = 'waiting' AND ${ANSWERER} AND expires_at_ms > ? AND ${kindSql}
           AND ${mayDo('?', entry.memberMay, mcp ? membersApproveSql('outbox_actions') : undefined)}
           AND EXISTS (${GATE_OPEN}) AND ${CHAT_NOT_DELETED}${ceiled ? ` AND ${WITHIN_LIMITS}` : ''}`,
        actor.memberId, nowMs, sendAt, nowMs, stamp, actionId, input.ifRev, actor.memberId, actor.memberId, nowMs, actor.memberId, ...(ceiled ? [nowMs] : []),
      )
      : stmt(
        `UPDATE outbox_actions SET state = 'denied', rev = rev + 1, change_note = ?, change_note_by = ?, final_at_ms = ?, updated_at_ms = ?, stamp = ?
         WHERE id = ? AND rev = ? AND state = 'waiting' AND ${ANSWERER} AND ${kindSql}
           AND EXISTS (SELECT 1 FROM members m WHERE m.id = ? AND m.kind = 'person' AND m.status = 'active') AND ${CHAT_NOT_DELETED}`,
        ...changeNoteParams(input.changeNote ?? null, actor.memberId), nowMs, nowMs, stamp, actionId, input.ifRev, actor.memberId, actor.memberId, actor.memberId,
      )]
    const line = (permissionId?: string) => ({
      ...at(actor.memberId, nowMs),
      args: { action: 'action.answered' as const, actionId, choice: input.choice, ...(permissionId ? { permissionId } : {}), approverKind: before.approver_kind },
    })
    // Stage 2 S-41: "Always allow for this routine" on a routine's card makes a grant for that routine only, and only
    // while its instruction is the one the card was made under (the grant's insert checks the text it was read as). A
    // routine changed since the card was made gets no grant: the answer stands as Allow once for this card.
    const routine = input.choice === 'always' && before.origin === 'routine' ? await routineForGrant(before) : undefined
    if (input.choice === 'always' && routine !== null) {
      // The grant (or the live one already there), the action's use under it and `grant_id`, all only under this
      // answer's stamp. Which grant is found in SQL by its key when the batch runs, never read before it. `grant_id`
      // is set only where the use was reserved: otherwise the person's own approval of this revision stands, and the
      // grant is there for the next one.
      const scope = JSON.parse(before.scope_json) as Record<string, string>
      const key = { holder: memberHolder(actor.memberId), accountId: before.account_id, operation: before.operation, scopeKey: before.scope_key, routineId: routine?.id ?? null, instructionSha: routine?.instructionSha ?? null }
      const grant = alwaysAllowStmts({
        holderMemberId: actor.memberId, grantedRole: actor.role,
        resolved: { accountId: before.account_id, accountGen: before.account_gen, operation: before.operation, scope, scopeKey: before.scope_key, policyRev: before.policy_rev },
        ...grantDefaults(entry.key), sourceAction: actionId, onlyIf: mine, at: { actorId: actor.memberId, requestId: d.requestId, nowMs },
        ...(routine ? { routine } : {}),
      })
      const nextRev = input.ifRev + 1
      const tz = await brandTimeZone(db)
      const use = permissionUseKey(actionId, nextRev)
      stmts.push(
        ...grant.stmts.map(s => hook(s)),
        // #493: a grant covers no call over the bulk threshold (claim-guard.ts), so a card over the threshold now (it was
        // lowered while the card waited) keeps the person's own approval of this revision rather than a use that the
        // claim could only refuse.
        reserveUseByKeyWhere(key, { actionId, actionRev: nextRev, day: dayOfUse(nowMs, tz), units: before.units, atMs: nowMs }, both(mine, {
          sql: 'SELECT 1 FROM outbox_actions a JOIN permission_ceiling pc ON pc.operation = a.operation WHERE a.id = ? AND a.records <= pc.bulk_threshold',
          params: [actionId],
        })),
        stmt(
          `UPDATE outbox_actions SET grant_id = (SELECT grant_id FROM permission_uses WHERE id = ? AND released_at_ms IS NULL)
           WHERE id = ? AND stamp = ? AND EXISTS (SELECT 1 FROM permission_uses WHERE id = ? AND released_at_ms IS NULL)`,
          use, actionId, stamp, use,
        ),
        // The line names the grant the batch found, so it's built in SQL from the row (ids and a closed code only).
        stmt(
          `INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)
           SELECT ?, ?, 'action.answered', 'action', a.id, json_object('actionId', a.id, 'choice', 'always', 'permissionId', a.grant_id, 'approverKind', a.approver_kind), ?
           FROM outbox_actions a WHERE a.id = ? AND a.stamp = ? AND a.grant_id IS NOT NULL`,
          nowMs, actor.memberId, d.requestId, actionId, stamp,
        ),
        hook(actionLine(line(), { sql: `${mine.sql} AND grant_id IS NULL`, params: mine.params })),
      )
    } else {
      stmts.push(hook(actionLine(line(), mine)))
    }
    await runBatch(db, stmts)
    const after = await row(actionId)
    if (after && after.stamp === stamp) {
      if (after.state === 'approved') await scheduleSend(actionId, after.send_at_ms as number)
      // Stage 2 S-41: say when "Always allow for this routine" stood as Allow once because the instruction changed: none
      // to grant at the read, or no live grant for the card's instruction once the batch ran (it changed in between).
      const changed = routine === null || (routine !== undefined && after.grant_id === null && (await first<{ one: number }>(db, stmt(
        `SELECT 1 AS one FROM permission_grants WHERE holder = ? AND account_id = ? AND operation = ? AND scope_key = ?
           AND routine_id = ? AND instruction_sha = ? AND revoked_at_ms IS NULL`,
        memberHolder(actor.memberId), before.account_id, before.operation, before.scope_key, routine.id, routine.instructionSha,
      ))) === null)
      return changed ? { action: after, routineChanged: true } : { action: after }
    }
    if (!after || after.rev !== input.ifRev || after.state !== 'waiting') return refusal('conflict')
    if (after.expires_at_ms <= nowMs) return refusal('conflict')
    if (await chatDeleted(after.chat_id)) return refusal('conflict')
    if (approving && !(await gateOpen())) return refusal('conflict', 'paused')
    if (approving && ceiled && (await first<{ one: number }>(db, stmt(`SELECT 1 AS one FROM outbox_actions WHERE id = ? AND NOT ${WITHIN_LIMITS}`, actionId, nowMs))) !== null) {
      return refusal('conflict', 'over_limit')
    }
    return refusal('forbidden')
  }

  return {
    async planScript(proposed) {
      const facts = d.facts
      if (!facts) throw new Error('outbox: planScript needs the facts reader')
      const rf = await facts.resolveFacts(d.now())
      const kinds = new Map<string, { records: number; at: number[]; collects: boolean; operation: string }>()
      let records = 0
      for (const [i, p] of proposed.entries()) {
        const r = await resolve(rf, p)
        if ('refuse' in r) continue
        records += r.records
        const entry = operationEntry(r.operation)
        // Stage 2 A4: a kind is what collects together (`collectScope`: tag calls on any tags, per shop).
        const key = JSON.stringify([r.operation, r.accountId, collectScope(r.operation, r.scope).scopeKey])
        const k = kinds.get(key) ?? { records: 0, at: [], collects: entry?.coalesces === true, operation: r.operation }
        k.records += r.records
        k.at.push(i)
        kinds.set(key, k)
      }
      const collect = proposed.map(() => false)
      for (const k of kinds.values()) {
        // One proposal alone is one call: M3's own rules (over the threshold, its own exact batch, a line per record).
        if (!k.collects || k.at.length < 2) continue
        const ceiling = await first<{ bulk_threshold: number }>(db, stmt('SELECT bulk_threshold FROM permission_ceiling WHERE operation = ?', k.operation))
        if (ceiling && k.records > ceiling.bulk_threshold) for (const i of k.at) collect[i] = true
      }
      return { collect, records }
    },

    async request(ctx, proposed, { mode, collect: collectAll, script: fromScript }) {
      const script = fromScript === true
      const facts = d.facts
      if (!facts) throw new Error('outbox: request needs the facts reader')
      const fix = await isFixTask(db, ctx.chatId)
      const decideMode = fix ? 'ask_only' : mode // In a fix a person sees every change first: no grant and no switch runs one.
      // Read again after the store's facts (#572): the rows' times and an approved row's hold count from the write.
      let nowMs = d.now()
      const rf = await facts.resolveFacts(nowMs)
      const resolved = await resolve(rf, proposed, fix)
      if ('refuse' in resolved) return refusedRequest(resolved.refuse.reason, resolved.refuse.detail)
      let r = resolved
      // An On tool's call as a card would carry it (its `confirm` set). Whether it makes one is known only once it's
      // decided, or once its insert on the switch finds no room; a replay or a waiting card may hold either form.
      const asCard = r.toolMode === 'write' && !fix ? await resolve(rf, proposed, true) : r
      const hashes: CallHashes = { ran: r.payloadHash, card: 'refuse' in asCard ? r.payloadHash : asCard.payloadHash }
      // A replay of the same invocation is answered from its row (or, Stage 1 M3-B, its item, wherever it sits now),
      // whatever the rules say now.
      if (ctx.invocation) {
        const prior = await byInvocation(ctx.chatId, ctx.invocation.toolUseId)
        if (prior) return sameCall(prior, hashes) ? { outcome: 'existing', action: prior } : refusedRequest('invocation_conflict')
        const item = await replayItem(db, ctx, r.payloadHash)
        if (item === 'conflict') return refusedRequest('invocation_conflict')
        if (item) return item
      }
      // Nothing new from a deleted chat or a set-aside fix's: that withdrew what it had, and this covers a request that lands before its turns end.
      const held = await beforeDeciding(db, ctx.chatId, r.operation, decideMode === 'ask_only')
      if (held.refused) return refusedRequest(held.refused)
      let v = await decide(facts, ctx, r, decideMode, script, held.exact)
      if (v.verdict === 'refuse') return refusedRequest(v.reason)
      const dup = await alreadyWaiting(db, ctx, hashes.card, d.now())
      if (dup) return dup
      if (!(v.verdict === 'run' && 'authority' in v)) {
        if ('refuse' in asCard) return refusedRequest(asCard.refuse.reason, asCard.refuse.detail)
        r = asCard
      }
      const entry = operationEntry(r.operation)
      // A fix's step that may have gone out is never offered again, on a card of its own either.
      if (fix && entry && await holds(unclearIn(ctx.chatId, await payloadsOf(entry, r)))) return refusedRequest('unclear')
      const account = entry && accountOf(entry, r, rf)
      if (!entry || !account) throw new Error('outbox: a resolved action names no operation or account')
      // Stage 2 A4: what "Always allow" would cover, for the card's line above its buttons.
      const always = entry.always?.(r.args, rf)
      const spend = await spendOfCall(r, rf, ctx.invocation?.turnId, nowMs, facts.takeQuote)
      // Asked only because the tool is on Needs approval (a spend asks whatever its level): the one card "Always allow this tool" is true on.
      const askMode = r.toolMode === 'ask' && decideMode === 'tool' && !script && spend === null && r.toolBulk !== true && !held.exact
      const card = (nudge: boolean, words = entry.card(r.args, rf)): StoredCard => ({ title: storedTitle(spend, account.label, words.title), lines: words.lines, label: account.label, nudge, ...(always ? { always } : {}), ...(askMode ? { askMode: true } : {}), ...(r.toolReads === true ? { reads: true } : {}), ...(r.toolReviewed === true ? { reviewed: true } : {}), ...(spend ? { spend } : {}) })
      // Stage 1 M3 (card details, #488): the store's facts for this call, read once, for the card's and each item's
      // display-only rows. Never in `card` or an item's line (the words the agent reads back).
      // A call that goes on to join the chat's collecting batch for its kind (a script's proposal, an exact card past the
      // grant's count, or a single-record run the grant has no room left for: a loop's calls, whose reserve then fails) while that batch
      // is already past the lines its card shows reads nothing now: a loop of collected calls costs the store one read per
      // shown line, not one per call. Should that batch close before the insert, the call opens the next one as a shown line
      // and `collect` asks for its rows then (`call.detail` reads, once). A card of its own (`ask`, any other exact) reads now.
      const unshown = entry.coalesces === true && !(v.verdict === 'exact' && v.approver === 'admins')
        && (collectAll === true || (v.verdict === 'run' && !('authority' in v) && !(entry.items !== undefined && r.records > 1)) || (v.verdict === 'exact' && v.guardrail === 'count'))
        && (await collectingItems(db, ctx, r, nowMs)) >= BATCH_FIRST_LINES
      const view = unshown ? null : await cardFactsFor(facts, entry, r, account.shop)
      const problem = view && entry.problem?.(r.args, view)
      if (problem) return refusedRequest('invalid_args', problem)
      // The read can take up to 5 s: every row below takes the clock after it, so an "Always allow" hold runs its full length.
      nowMs = d.now()
      let late: Promise<typeof view> | undefined
      const detail = (a: unknown, read = unshown ? null : { view }): ActionDetail | null => (read === null ? null : callDetail(entry, read.view, a))
      const asker = ctx.asker
      if (!asker) throw new Error('outbox: decide let through an action with no asker')
      const via = mode === 'ask_only' ? 'approval_request' : 'tool'
      // Stage 1 M3-B (N22): a multi-record call of an operation that splits is a batch of its own when it runs under a
      // grant or is over the bulk threshold; a call that collects joins the chat's collecting batch.
      const call = { ctx, r, entry, rf, via, label: account.label, detail: async (a: unknown) => (unshown ? detail(a, { view: await (late ??= cardFactsFor(facts, entry, r, account.shop)) }) : detail(a)) } as const
      const bd = { db, requestId: d.requestId, nowMs, hook }
      const splits = entry.items !== undefined && r.records > 1
      const collectAs = async (guardrail: 'count' | 'bulk'): Promise<OutboxRequestResult> => {
        const c = await collect(bd, call, guardrail)
        switch (c.outcome) {
          case 'busy': return refusedRequest('busy')
          case 'full': return refusedRequest('batch_full')
          case 'conflict': return refusedRequest('invocation_conflict')
          case 'gone': return refusedRequest(c.reason)
          default: return c
        }
      }
      /** After a batch insert that didn't apply: the same invocation's row, the card for the same payload, or why not. */
      const batchLost = async (): Promise<OutboxRequestResult | null> => {
        const existing = await existingFor(ctx, hashes)
        if (existing) return existing
        if (await overBatchMax(db, r.operation, r.records)) return refusedRequest('batch_full')
        return null
      }

      // Stage 1 M4-K3 (N48): a script's proposal whose kind adds up past the bulk threshold joins the kind's collecting
      // batch (one item a proposal), whatever the verdict, when the kind collects; never an admins card.
      if (collectAll === true && entry.coalesces && !(v.verdict === 'exact' && v.approver === 'admins')) return collectAs('bulk')

      /** Whether the turn is over, asked last before each of the three writes below that need nobody's yes: nothing slow may come between. */
      const over = () => turnOver(d.turnLive, ctx)
      if (v.verdict === 'run' && 'authority' in v) {
        if (await over()) return refusedRequest('turn_over')
        // Decision 0033: the switch is the approval. The row goes in approved, only where the gate is open, the asker may
        // still use the tool (an Admin, or the set "Members can use changes" holds it now) and the connection has room
        // under the volume cap in this turn and day (switch.ts), all in the insert itself.
        const turnId = ctx.invocation?.turnId
        if (turnId !== undefined) {
          const id = newActionId()
          const stamp = writeStamp(d.requestId)
          const may: Exists = { sql: `SELECT 1 WHERE ${mayDo('?', entry.memberMay, MARKED_NOW_SQL)}`, params: [asker.memberId, r.accountId] }
          const room = switchCapRoom({ accountId: r.accountId, turnId, nowMs })
          await runBatch(db, [
            insertAction({ id, state: 'approved', verdict: 'run', guardrail: null, ctx, via, r, card: card(false), grantId: null, onSwitch: true, nowMs, stamp, requestId: d.requestId, approverKind: 'person', detail: detail(r.args) }, [
              { sql: GATE_OPEN, params: [] }, may, room, noWaitingDup(ctx, hashes.card, nowMs),
            ]),
            hook(actionLine(
              { ...at(asker.memberId, nowMs), args: { action: 'action.requested', actionId: id, operation: r.operation, verdict: 'run', origin: ctx.origin, records: r.records, units: r.units, authority: 'switch' } },
              stamped(id, stamp),
            )),
          ])
          const made = await row(id)
          if (made) {
            // Branch on the row as it is now: a Pause's sync may have withdrawn it since the batch.
            if (made.state === 'approved' && made.send_at_ms !== null) {
              await scheduleSend(id, made.send_at_ms)
              return { outcome: 'approved', action: made }
            }
            return { outcome: 'existing', action: made }
          }
          const existing = await existingFor(ctx, hashes)
          if (existing) return existing
          // Paused: nothing runs on the switch, and it never becomes a card to approve after the Resume.
          if (!(await gateOpen())) return refusedRequest('paused')
          // Past the cap: an exact card, once per call (it never runs on the switch again in this turn).
          v = await holds(room) ? await decide(facts, ctx, r, decideMode, script, held.exact) : { verdict: 'exact', guardrail: 'count', approver: 'asker' }
          if (v.verdict === 'refuse') return refusedRequest(v.reason)
          // The asker could no longer use it at the insert but the facts read again say they may (a mark changed and
          // back): a card rather than another try, so a request never loops.
          if (v.verdict === 'run') v = { verdict: 'exact', guardrail: 'unreviewed', approver: 'asker' }
        } else {
          // No turn to count the cap against (never the agent's own call): a card.
          v = { verdict: 'exact', guardrail: 'count', approver: 'asker' }
        }
        if ('refuse' in asCard) return refusedRequest(asCard.refuse.reason, asCard.refuse.detail)
        r = asCard
      } else if (v.verdict === 'run' && splits) {
        const made = await oneCallBatch(bd, call, { kind: 'run', grantId: v.grantId, tz: await brandTimeZone(db), over })
        if (made === 'turn_over') return refusedRequest('turn_over')
        if (made) {
          if (made.state === 'approved' && made.send_at_ms !== null) {
            await scheduleSend(made.id, made.send_at_ms)
            return { outcome: 'approved', action: made }
          }
          return made.state === 'waiting' ? { outcome: 'waiting', action: made, existing: false } : { outcome: 'existing', action: made }
        }
        const lost = await batchLost()
        if (lost) return lost
        // As a single `run` below: decide again; a run that still can't reserve is an exact `count` (collected).
        v = await decide(facts, ctx, r, decideMode, script, held.exact)
        if (v.verdict === 'refuse') return refusedRequest(v.reason)
        if (v.verdict === 'run') v = (await gateOpen()) ? { verdict: 'exact', guardrail: 'count', approver: 'asker' } : { verdict: 'ask', nudge: false }
      } else if (v.verdict === 'run') {
        // The use first, then the action only where that use exists and the gate is open; the use goes again in the same
        // batch if the action didn't (a closed gate, a card that appeared meanwhile).
        const id = newActionId()
        const stamp = writeStamp(d.requestId)
        const tz = await brandTimeZone(db)
        const use = reserveUseSql({ actionId: id, actionRev: 1, grantId: v.grantId, day: dayOfUse(nowMs, tz), units: r.units, atMs: nowMs })
        if (await over()) return refusedRequest('turn_over')
        await runBatch(db, [
          use,
          insertAction({ id, state: 'approved', verdict: 'run', guardrail: null, ctx, via, r, card: card(false), grantId: v.grantId, nowMs, stamp, requestId: d.requestId, approverKind: 'person', detail: detail(r.args) }, [unreleasedUse(id, 1), { sql: GATE_OPEN, params: [] }]),
          stmt('DELETE FROM permission_uses WHERE id = ? AND NOT EXISTS (SELECT 1 FROM outbox_actions WHERE id = ?)', `${id}#1`, id),
          hook(actionLine(
            { ...at(asker.memberId, nowMs), args: { action: 'action.requested', actionId: id, operation: r.operation, verdict: 'run', origin: ctx.origin, records: r.records, units: r.units, permissionId: v.grantId } },
            stamped(id, stamp),
          )),
        ])
        const made = await row(id)
        if (made) {
          // Branch on the row as it is now: a Pause's sync may have sent it back to waiting since the batch.
          if (made.state === 'approved' && made.send_at_ms !== null) {
            await scheduleSend(id, made.send_at_ms)
            return { outcome: 'approved', action: made }
          }
          return made.state === 'waiting' ? { outcome: 'waiting', action: made, existing: false } : { outcome: 'existing', action: made }
        }
        const existing = await existingFor(ctx, hashes)
        if (existing) return existing
        // The reservation lost (the day's units spent, the grant revoked meanwhile) or the gate closed: decide again. A
        // `run` that still can't reserve is an exact approval with guardrail `count`, never `run` and never `ask` (N10);
        // a closed gate leaves an ordinary card for after the Resume.
        v = await decide(facts, ctx, r, decideMode, script, held.exact)
        if (v.verdict === 'refuse') return refusedRequest(v.reason)
        if (v.verdict === 'run') v = (await gateOpen()) ? { verdict: 'exact', guardrail: 'count', approver: 'asker' } : { verdict: 'ask', nudge: false }
      }

      // Stage 1 M3-X (N25): an admins card is always one single waiting card (no batch ever needs an admin).
      const admins = v.verdict === 'exact' && v.approver === 'admins'
      if (v.verdict === 'exact' && splits && !admins && await overBulk(db, r.operation, r.records)) {
        // Way 1 (N22): over the bulk threshold, one exact card with the full list.
        if (await overBatchMax(db, r.operation, r.records)) return refusedRequest('batch_full')
        const made = await oneCallBatch(bd, call, { kind: 'exact' })
        if (made) return { outcome: 'waiting', action: made, existing: false }
        const lost = await batchLost()
        if (lost) return lost
        throw new Error('outbox: a batch insert applied nothing and no row explains it')
      }
      // Way 2 (N22): a call its grant can't take collects, when its kind does.
      if (v.verdict === 'exact' && v.guardrail === 'count' && entry.coalesces && !admins) return collectAs('count')

      const id = newActionId()
      const stamp = writeStamp(d.requestId)
      const verdict = v.verdict as 'ask' | 'exact'
      const guardrail = v.verdict === 'exact' ? v.guardrail : null
      const nudge = v.verdict === 'ask' && v.nudge
      // Stage 1 M3-B (N22): at most 5 waiting single cards of one operation in a chat, decided in the insert itself.
      const roomForOne = roomForCard(ctx.chatId, [r.operation], nowMs)
      await runBatch(db, [
        insertAction({ id, state: 'waiting', verdict, guardrail, ctx, via, r, card: card(nudge), grantId: null, nowMs, stamp, requestId: d.requestId, approverKind: admins ? 'admins' : 'person', detail: detail(r.args) }, [roomForOne]),
        // Stage 2 S-40 (PR #915 round 2): the mark read by `decideFacts` may be gone by this insert; a member's new card it no
        // longer covers is the admins' before anyone reads it (members-approve.ts `REROUTE_TO_ADMINS_SQL`, read in this batch).
        stmt(
          `UPDATE outbox_actions SET approver_kind = 'admins', approver = ? WHERE id = ? AND stamp = ? AND state = 'waiting' AND ${REROUTE_TO_ADMINS_SQL}`,
          ADMINS_APPROVER, id, stamp,
        ),
        hook(actionLine(
          { ...at(asker.memberId, nowMs), args: { action: 'action.requested', actionId: id, operation: r.operation, verdict, ...(guardrail ? { guardrail } : {}), origin: ctx.origin, records: r.records, units: r.units } },
          stamped(id, stamp),
        )),
      ])
      const made = await row(id)
      if (made) return { outcome: 'waiting', action: made, existing: false }
      const existing = await existingFor(ctx, hashes)
      if (existing) return existing
      if (!(await holds(roomForOne))) {
        // The 6th waiting card of this kind: collected when the kind collects, refused otherwise (money, destructive).
        return entry.coalesces && !admins ? collectAs('bulk') : refusedRequest('too_many_waiting')
      }
      throw new Error('outbox: a waiting insert applied nothing and no row explains it')
    },

    async requestSteps(ctx, proposed) {
      const { facts } = d
      if (!facts) throw new Error('outbox: requestSteps needs the facts reader')
      return requestSteps({ db, requestId: d.requestId, now: d.now, facts, hook }, ctx, proposed)
    },

    // A person's answer in a span: their role (never who), the choice, how long the card waited and the state it left.
    answer(actor, actionId, input) {
      return withSpan('approval.answer', { 'inhouse.request_id': d.requestId, 'inhouse.action_id': actionId, 'inhouse.role': actor.role, 'inhouse.choice': input.choice }, async span => {
        const c = await answerOne(actor, actionId, input)
        setAttrs(span, 'action' in c ? { 'inhouse.wait_ms': Math.max(0, d.now() - c.action.created_at_ms) } : { 'inhouse.reason': c.refused.reason ?? c.refused.code })
        markOutcome(span, 'action' in c ? c.action.state : 'refused', false)
        return c
      })
    },

    async undo(actor, actionId, input) {
      const nowMs = d.now()
      const before = await row(actionId)
      if (!before || !mayView(before, actor)) return refusal('not_found')
      // A whole fix's first step goes out at once and may be done already: there is no taking all of it back.
      if (before.group_id !== null) return refusal('invalid')
      // Stage 1 M3-X (N25): an admins card's approval is undone by the admin who gave it.
      if ((before.approver_kind === 'admins' ? before.approved_by : before.approver) !== actor.memberId) return refusal('forbidden', 'not_owner')
      const stamp = writeStamp(d.requestId)
      const mine = stamped(actionId, stamp)
      const line = (released: boolean) => ({ ...at(actor.memberId, nowMs), args: { action: 'action.undone' as const, actionId, released } })
      await runBatch(db, [
        stmt(
          `UPDATE outbox_actions SET state = 'undone', rev = rev + 1, final_at_ms = ?, updated_at_ms = ?, stamp = ?
           WHERE id = ? AND rev = ? AND state = 'approved' AND ${UNDOER}`,
          nowMs, nowMs, stamp, actionId, input.ifRev, actor.memberId, actor.memberId,
        ),
        hook(actionLine(line(true), both(mine, unreleasedUse(actionId, input.ifRev)))),
        hook(actionLine(line(false), butNot(mine, unreleasedUse(actionId, input.ifRev)))),
        releaseUseWhere({ actionId, actionRev: input.ifRev, reason: 'undone', atMs: nowMs }, mine),
      ])
      const after = await row(actionId)
      if (after && after.stamp === stamp) return { action: after }
      return refusal('conflict')
    },

    async withdraw(by, actionId, input) {
      const nowMs = d.now()
      const before = await row(actionId)
      if (!before) return refusal('not_found')
      if (by.kind === 'member') {
        if (!mayView(before, by.actor)) return refusal('not_found')
        if (before.asked_by !== by.actor.memberId) return refusal('forbidden', 'not_owner')
        // Stage 1 M3-X (N25, #527): a person takes back only their own single card. A batch holds other calls' items
        // (a collecting one can grow under the same revision), so it's answered with its `upTo` and totals, never
        // withdrawn whole from here. The update's WHERE says the same.
        if (before.kind !== 'single' && before.group_id === null) return refusal('forbidden', 'not_owner')
      } else if (before.chat_id !== by.chatId) {
        return refusal('not_found')
      }
      const stamp = writeStamp(d.requestId)
      const actorId = by.kind === 'member' ? by.actor.memberId : before.asked_by
      if (before.group_id !== null) return withdrawSteps({ db, requestId: d.requestId, hook, nowMs }, by, before, input.ifRev)
      const who = by.kind === 'member' ? stmt("asked_by = ? AND kind = 'single'", by.actor.memberId) : stmt('chat_id = ?', by.chatId)
      // Stage 1 M2-G: the agent's own withdraw (approval_withdraw) told the agent in its answer, so nobody needs a resume
      // turn about it (`report = 'none'`). A person's withdraw leaves `report` for the asks' delivery to decide.
      const report = by.kind === 'agent' ? ", report = 'none'" : ''
      await runBatch(db, [
        stmt(
          `UPDATE outbox_actions SET state = 'withdrawn', rev = rev + 1, final_at_ms = ?, updated_at_ms = ?, stamp = ?${report}
           WHERE id = ? AND rev = ? AND state = 'waiting' AND ${who.sql}`,
          nowMs, nowMs, stamp, actionId, input.ifRev, ...who.params,
        ),
        hook(actionLine({ ...at(actorId, nowMs), args: { action: 'action.withdrawn', actionId, by: by.kind } }, stamped(actionId, stamp))),
      ])
      const after = await row(actionId)
      if (after && after.stamp === stamp) return { action: after }
      return refusal('conflict')
    },

    async resolve(actor, actionId, input) {
      const nowMs = d.now()
      const before = await row(actionId)
      if (!before || !mayView(before, actor)) return refusal('not_found')
      if (before.approver !== actor.memberId && actor.role !== 'admin') return refusal('forbidden', 'not_owner')
      if (before.kind === 'batch') return resolveItem({ db, requestId: d.requestId, hook, nowMs }, actor, before, input)
      // Stage 1 M3 (N22): an item belongs to a batch's resolve only.
      if (input.item !== undefined) return refusal('invalid')
      // Part of it was done, and we know which: "it didn't go out" would be false, so it can only be acknowledged.
      const part = partText(before.result_json) !== null
      if ((part && input.outcome === 'failed') || !(await matchesOrderRecord(db, before, input.outcome))) return refusal('invalid')
      const stamp = writeStamp(d.requestId)
      const mine = stamped(actionId, stamp)
      // The use was reserved at the approved revision (the claim moved `rev` on).
      const useRev = before.approved_rev ?? before.rev
      const line = (released: boolean) => ({ ...at(actor.memberId, nowMs), args: { action: 'action.resolved' as const, actionId, outcome: input.outcome, released, ...(part ? { part: true as const } : {}) } })
      const stmts: Stmt[] = [
        stmt(
          `UPDATE outbox_actions SET state = ?, rev = rev + 1, resolved_by = ?, resolved_at_ms = ?, final_at_ms = ?, updated_at_ms = ?, stamp = ?
           WHERE id = ? AND rev = ? AND state = 'needs_check' AND kind = 'single' AND approved_rev IS ?
             AND EXISTS (SELECT 1 FROM members m WHERE m.id = ? AND m.kind = 'person' AND m.status = 'active'
               AND (m.id = outbox_actions.approver OR m.role = 'admin'))`,
          input.outcome, actor.memberId, nowMs, nowMs, nowMs, stamp, actionId, input.ifRev, before.approved_rev, actor.memberId,
        ),
      ]
      if (input.outcome === 'failed') {
        // "It didn't go out": the use goes back.
        stmts.push(
          hook(actionLine(line(true), both(mine, unreleasedUse(actionId, useRev)))),
          hook(actionLine(line(false), butNot(mine, unreleasedUse(actionId, useRev)))),
          releaseUseWhere({ actionId, actionRev: useRev, reason: 'not_sent', atMs: nowMs }, mine),
        )
      } else {
        stmts.push(hook(actionLine(line(false), mine)))
      }
      await runBatch(db, stmts)
      const after = await row(actionId)
      if (after && after.stamp === stamp) return { action: await cardOfRow(db, after) }
      if (!after || after.rev !== input.ifRev || after.state !== 'needs_check') return refusal('conflict')
      return refusal('forbidden')
    },

    // A step's id finds its whole card.
    async get(viewer, id) {
      const r = await cardRow(db, id)
      return r && mayView(r, viewer) ? r : null
    },

    async list(viewer, filter) {
      const where: string[] = []
      const params: SqlValue[] = []
      if (viewer.role !== 'admin') {
        where.push('(asked_by = ? OR approver = ?)')
        params.push(viewer.memberId, viewer.memberId)
      }
      if (filter.states) {
        where.push(`card_state IN (${filter.states.map(() => '?').join(', ')})`)
        params.push(...filter.states)
      }
      // One chat's cards are its owner's only: an admin's view of another person's card never names the chat.
      if (filter.chatId !== undefined) {
        where.push('chat_id = ? AND asked_by = ?')
        params.push(filter.chatId, viewer.memberId)
      }
      return cardRows(db, where, params, 200)
    },
  }
}

/**
 * The request's outbox store (db/stores.ts): data in, data out (the store contract), one port per call with that
 * call's request id and clock. It schedules nothing: the route asks BrandAgent for an approved action's send itself.
 */
export function outboxStore({ db, hook }: { db: D1Database; hook?: AuditHook }) {
  const port = (at: { requestId: string; nowMs: number }) => openOutbox({ db, hook, requestId: at.requestId, now: () => at.nowMs, schedule: async () => {} })
  const reads = port({ requestId: 'outbox-read', nowMs: 0 })
  return {
    list: (viewer: Viewer, filter: ActionFilter): Promise<OutboxActionRow[]> => reads.list(viewer, filter),
    get: (viewer: Viewer, id: string): Promise<OutboxActionRow | null> => reads.get(viewer, id),
    ofRun: (viewer: Viewer, chatId: string): Promise<OutboxActionRow[]> => runActionRows(db, viewer, chatId),
    /** The rows' cards for this viewer, each batch's first lines read with them (Stage 1 M3-B, N33). */
    cards: (viewer: Viewer, rows: readonly OutboxActionRow[], nowMs: number): Promise<ActionCard[]> => cardsOf(db, rows, viewer, nowMs),
    /** Stage 1 M3-B (N22, N33): a batch's full list, a page after `after`, for a person who may see its card. */
    async items(viewer: Viewer, id: string, query: { after: number }): Promise<{ page: ActionItemsPage } | OutboxRefusal> {
      const r = await first<OutboxActionRow>(db, stmt('SELECT * FROM outbox_actions WHERE id = ?', id))
      if (!r || !mayView(r, viewer) || r.kind !== 'batch') return refusal('not_found')
      return { page: await itemsPage(db, r, query.after) }
    },
    answer: (actor: OutboxActor, id: string, input: Parameters<OutboxPort['answer']>[2], at: { requestId: string; nowMs: number }): Promise<OutboxChange> =>
      port(at).answer(actor, id, input),
    resolve: (actor: OutboxActor, id: string, input: Parameters<OutboxPort['resolve']>[2], at: { requestId: string; nowMs: number }): Promise<OutboxChange> =>
      port(at).resolve(actor, id, input),
    /** Stage 1 M3-X (N25): the asker takes back their own waiting card. */
    withdraw: (actor: OutboxActor, id: string, input: { ifRev: number }, at: { requestId: string; nowMs: number }): Promise<OutboxChange> =>
      port(at).withdraw({ kind: 'member', actor }, id, input),
    stop: (actor: OutboxActor, id: string, input: { ifRev: number }, at: { requestId: string; nowMs: number }): Promise<OutboxChange> =>
      stopRest({ ...at, db, hook, notify: outboxNotifier({ DB: db }) }, actor, id, input),
    /** The health signals' counts (ops/signals/needs-check.ts): open checks, sends past their deadline (a single's or a batch item's, as the sweep), the gate. */
    async health(nowMs: number): Promise<{ needsCheck: number; staleSending: number; gate: { paused: boolean; doGen: number; updatedAtMs: number } }> {
      const [counts, gate] = await Promise.all([
        first<{ checks: number; stale: number }>(db, stmt(
          `SELECT (SELECT COUNT(*) FROM outbox_actions WHERE state = 'needs_check') AS checks, (SELECT COUNT(*) FROM outbox_actions WHERE state = 'sending'
           AND kind = 'single' AND claimed_at_ms <= ?) + (SELECT COUNT(*) FROM outbox_items WHERE state = 'sending' AND claimed_at_ms <= ?) AS stale`,
          ...Array<number>(2).fill(nowMs - timing().staleSendingMs - timing().sweepEveryMs),
        )),
        first<{ paused: number; do_gen: number; updated_at_ms: number }>(db, stmt('SELECT paused, do_gen, updated_at_ms FROM outbox_gate WHERE id = 1')),
      ])
      if (!gate) throw new Error('outbox: the gate row is missing')
      return { needsCheck: counts?.checks ?? 0, staleSending: counts?.stale ?? 0, gate: { paused: gate.paused === 1, doGen: gate.do_gen, updatedAtMs: gate.updated_at_ms } }
    },
  }
}

export type OutboxApiStore = ReturnType<typeof outboxStore>
