// The dispatcher (N11): the task `outbox-send:<id>` inside BrandAgent, one per approved action. The only module that
// names the hub's write binding (boundary.test.ts scans for it). Its steps:
//  1. Paused: don't claim (the pause sync sends the row back to waiting). No write binding: the row fails
//     `not_configured`, nothing sent.
//  2. The claim (claim.ts). Refused: the row lapses back to waiting (or is withdrawn; a switch row always is) and its
//     approver is told why.
//  3. The permit: the object's pause flag and generation read again, synchronously, and the real clock still inside the
//     claim's deadline (so the sweep can't call the row stale mid-send). If not, the row goes back to waiting with no
//     call made, and its approver is told. No `await` sits between this check and the start of the hub call. A Pause after the
//     permit can't recall the call; its result is recorded as usual.
//  4. The hub call, 90 s limit (timing.ts `hubTimeoutMs`). A single action's call still out after `detachSendMs` hands the
//     task back (`handBack`): steps 5 and 6 then run in the background, and the pass goes on with its other tasks. While
//     that tail is out, no other send for the same connected account starts its hub call (`AccountOrder`), nor does a
//     batch start its next pass: its task is handed back and runs again when the tail settles, so one account's writes
//     keep the order they were due in. Other accounts are not held.
//  5. The result, stored with a compare on the claim's attempt: the hub's `ok` is `sent`; an error with `sent: 'no'` is
//     `failed` (the use released); anything else (a throw, a timeout, `sent: 'unknown'`, an answer that doesn't parse)
//     is `needs_check`. No retry, ever: an unclear send is never sent again by the system.
//  6. Its audit line, and a notice to the approver for `needs_check`.
// Every step after the row is read goes under the request id of the turn that asked (`outbox_actions.request_id`). Media a
// sent call's answer names is saved to that chat afterwards, in the background (egress/media.ts `saveWriteMedia`).
// A result that arrives after the timeout may still move the row from `needs_check` to `sent` or `failed`, but only
// while no person has resolved it.
// A whole fix's steps (group/) go out under one task, named by its first step: each run sends the one step whose turn it is
// and asks for the next run once that step's result is stored. A step that didn't do what was approved withdraws the ones
// behind it in the same batch as its result, so a stop between two runs leaves nothing to send by mistake: the sweep finds
// an approved step whose task was lost, and the claim checks the ones before it again.
import type { z } from 'zod'
import type { WriteGateway, WriteRequest } from '../../hub/index/contract.ts'
import type { ActionFailCodeSchema } from '../../shared/contract/audit.ts'
import { writeStamp } from '../db/ids.ts'
import { first, runBatch, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import { isReadNow } from '../do/brand-agent/connections-sync.ts'
import type { DueTask, TaskContext, TaskResult } from '../do/brand-agent/scheduler.ts'
import { CONNECTED_TOOL_OPERATION, OWN_OPERATION } from '../../shared/packs/installed.ts'
import { makeOrder } from '../stock/orders.ts'
import { saveWriteMedia, type ToolMedia } from '../egress/media.ts'
import { ownHosts, recordFetch } from '../egress/webfetch.ts'
import { fileStore } from '../files-io/store.ts'
import { toolLinkStore, type ToolLinkStore } from '../egress/tool-links.ts'
import { safeError } from '../safe-error.ts'
import { sendBatch } from './batch/send.ts'
import { rowToSend } from './group/read.ts'
import { cardIdOf } from './group/sql.ts'
import { notifyLapsed, stopRestStmts } from './group/stop.ts'
import { claimStmt, lapseStmts, whyRefused } from './claim.ts'
import { actingOf, ASKER_ADMIN, expectOf, failedJson, outcomeOf, partialJson, requestArgs, startCall } from './hub-call.ts'
import type { SendOutcome } from './hub-call.ts'
import { notifyAll, outboxNotifier } from './notify.ts'
import type { OutboxNotice, OutboxNotifier } from './notify.ts'
import { actionLine, both, butNot, releaseUseWhere, stamped, unreleasedUse } from './sql.ts'
import { SEND_KIND } from './send-task.ts'
import { timing } from './timing.ts'
import type { OutboxActionRow } from './types.ts'
import { storedDetail } from './batch/rows.ts'
import type { SlackMessage } from '../slack/messages.ts'
import { summaryAsBot } from '../slack/summary.ts'
import type { SummaryItem, SummaryPost } from '../slack/summary.ts'
import { SUMMARY_CHAT } from '../today/ids.ts'
import { needsCheckText, ORDER_NEEDS_CHECK_TEXT, orderNamesOf } from './words.ts'
import { markOutcome, setAttrs, withSpan } from '../trace/span.ts'

/** Room left after the hub's limit for the result's own D1 write, so a send near the edge still lands before the sweep's stale mark. */
export const PERMIT_RESULT_MARGIN_MS = 5_000

export type { SendOutcome }

/** What a send answers its task: the outcome, or `in_flight` when `detach` handed the task back with the call still out. */
export type SendResult = SendOutcome | { kind: 'in_flight' }

export interface DispatchDeps {
  db: D1Database
  nowMs: number
  /** The object's pause flag and generation, read at each access (TaskContext's getters). */
  gate: { readonly paused: boolean; readonly pauseGen: number }
  hub: WriteGateway | null
  /** Runs Inhouse's own operation (a purchase order) in place of a hub call, and answers as the hub does. Absent: this build has none. */
  own?: (row: OutboxActionRow) => Promise<unknown>
  /** Runs this action's send task again at `atMs` (its hold isn't over yet). */
  again: (atMs: number) => void
  notify: OutboxNotifier
  /** The send task's own id: the row's `request_id` stands in its place (a row from before that column has none). */
  requestId: string
  /**
   * Whether the row's connected tool is a read now, asked when the hub knows no such change: its level moved after the
   * approval, and the card and the agent are told that. Never throws. Absent: the row keeps the closed code alone.
   */
  nowReads?: (row: OutboxActionRow) => Promise<boolean>
  /** The call's late result, stored after a timeout, settles this (the object keeps it alive: `ctx.waitUntil`). */
  onLate?: (p: Promise<void>) => void
  /** The real clock at the permit (default: `nowMs`, the pass's clock). */
  clock?: () => number
  /** Where a sent call's tool links are recorded (egress/tool-links.ts). Absent: none are. */
  toolLinks?: Pick<ToolLinkStore, 'record'>
  /** Saves the media a sent call's answer names (egress/media.ts `saveWriteMedia`), in the background: never the send's wait. Absent: none is. */
  media?: (row: OutboxActionRow, media: ToolMedia) => void
  /** Tests only: the hub call's limit (default `timing().hubTimeoutMs`). */
  timeoutMs?: number
  /**
   * A single action's send hands the task back once its hub call has been out `afterMs` (`handBack`). `tail` gets the
   * rest of the send as a promise that never rejects and settles when the result is stored (or the send failed), with
   * the account it writes to. Left out, the send waits for its whole result. A batch always waits: its pass is a loop
   * over items.
   */
  detach?: Detach
}

export interface Detach {
  afterMs: number
  tail: (finished: Promise<void>, accountId: string) => void
  /**
   * True while a handed-back send for `accountId` is still out; `wake` then runs once it has settled. Left out, nothing
   * is held.
   */
  hold?: (accountId: string, wake: () => void) => boolean
}

/** How long a held send waits if its wake never comes (the object restarted, so the tail it waited on is gone). */
const HELD_RECHECK_MS = 30_000

/**
 * Which accounts have a handed-back send in flight, in memory: a restart loses the tail too, and the sweep settles its
 * row. One per object (`orderOf`).
 */
export class AccountOrder {
  private readonly out = new Map<string, Array<() => void>>()

  hold = (accountId: string, wake: () => void): boolean => {
    const waiting = this.out.get(accountId)
    if (waiting === undefined) return false
    waiting.push(wake)
    return true
  }

  /** Marks `accountId` busy until `tail` settles, then wakes the sends that were held for it. */
  async track(accountId: string, tail: Promise<unknown>): Promise<void> {
    if (!this.out.has(accountId)) this.out.set(accountId, [])
    try {
      await tail
    } finally {
      const wakes = this.out.get(accountId) ?? []
      this.out.delete(accountId)
      for (const wake of wakes) wake()
    }
  }
}
const orders = new WeakMap<object, AccountOrder>()
/** The object's own order, keyed by its scheduler (one per BrandAgent). */
const orderOf = (key: object): AccountOrder => {
  let o = orders.get(key)
  if (!o) orders.set(key, o = new AccountOrder())
  return o
}

const SYSTEM = 'm_system'

/**
 * The write the hub is asked for (hub-call.ts `requestArgs` and `expectOf`): a Slack post names the listed channel's id
 * the claim just checked; every Shopify write names the store it was approved for (`expect.shop`). `idempotencyKey`
 * (Stage 1 M3, N21): `<actionId>:1` for a single action, the same on every attempt.
 */
export function writeRequest(row: OutboxActionRow & { asker_admin?: 0 | 1 }, requestId: string, bot: SlackMessage | null = null): WriteRequest {
  if (row.operation === OWN_OPERATION) throw new Error(`outbox: Inhouse's own action never goes to the hub (${row.id})`)
  const args = JSON.parse(row.args_json) as Record<string, unknown>
  const scope = JSON.parse(row.scope_json) as Record<string, string>
  return {
    actionId: row.id, attempt: row.attempt, requestId, accountId: row.account_id,
    expect: expectOf(row.operation, row.account_gen, scope, row.id, row.approved_by),
    operation: row.operation,
    // Today's link and the bot's buttons come from the row being the summary's own, so no agent's post can carry one.
    args: { ...requestArgs(row.operation, scope, args) as Record<string, unknown>, ...(row.chat_id === SUMMARY_CHAT ? { link: { kind: 'today' }, ...(bot === null ? {} : { bot }) } : {}) },
    idempotencyKey: `${row.id}:1`,
    ...actingOf(row),
  }
}

/**
 * What carries out this row once it's claimed: the hub's write, or this object for Inhouse's own operation. Null when this
 * build has neither. Throws on a row the hub can't be asked for (`writeRequest`).
 */
function callOf(d: Pick<DispatchDeps, 'hub' | 'own' | 'requestId'>, row: OutboxActionRow & { asker_admin?: 0 | 1 }, bot: SlackMessage | null): (() => Promise<unknown>) | null {
  const { hub, own } = d
  if (row.operation === OWN_OPERATION) return own === undefined ? null : () => own(row)
  const req = writeRequest(row, d.requestId, bot)
  return hub === null ? null : () => hub.runAction(req)
}

/**
 * A sent row's `result_json`: the safe ref and, for a connected tool's write, the tool's own answer text (outside data,
 * at most 128 KiB; ops/tables registers its retention and deletion). Only the turn waiting on the row reads `result`.
 * `toolError`: the tool ran and answered with an error of its own, so the row is sent (never sent again) but didn't succeed.
 * `items`: the morning summary's lines, kept with the message they're in, so it can be edited as its cards are handled
 * (slack/summary-redraw.ts). No reader of an action shows them.
 */
const sentJson = (o: Extract<SendOutcome, { kind: 'sent' }>, items: SummaryPost['items'] | undefined): string =>
  JSON.stringify({ ref: o.ref, ...(o.result !== undefined ? { result: o.result } : {}), ...(o.toolError ? { toolError: true } : {}), ...(items !== undefined && o.post !== undefined ? { post: { ...o.post, items } satisfies SummaryPost } : {}) })

/**
 * A sent call's tool links, recorded for the chat that asked. Before the row says `sent`: the turn waiting on it reads
 * the tool's answer the moment it does, and may write a link from it at once. Never the send's failure: unrecorded, the
 * links just aren't shown as links. Counted, never the addresses; a failure by its error's name only.
 */
async function recordToolLinks(d: Pick<DispatchDeps, 'toolLinks'>, row: Pick<OutboxActionRow, 'chat_id' | 'account_id'>, links: readonly string[]): Promise<void> {
  if (d.toolLinks === undefined) return
  try {
    const got = await d.toolLinks.record(row.chat_id, row.account_id, links)
    console.log({ event: 'egress_tool_link', path: 'write', accountId: row.account_id, recorded: got.recorded, refused: got.refused })
  } catch (err) {
    console.error({ event: 'egress_tool_link_failed', path: 'write', accountId: row.account_id, error: safeError(err) })
  }
}

/**
 * Stores one result for the claim's attempt: from `sending`, or (a late result) from an unresolved `needs_check`. A
 * late `needs_check` is stored only when it says which part was done (`sendOne`): what's known replaces what wasn't. Returns whether it applied.
 */
async function storeResult(d: Pick<DispatchDeps, 'db' | 'requestId' | 'notify' | 'toolLinks' | 'nowReads' | 'media'>, row: OutboxActionRow, came: SendOutcome, nowMs: number, late: boolean, items?: (SummaryItem | null)[]): Promise<boolean> {
  if (came.kind === 'not_claimed') return false
  const refusedAsRead = came.kind === 'failed' && came.code === 'unknown_tool' && row.operation === CONNECTED_TOOL_OPERATION && await d.nowReads?.(row) === true
  const outcome: Exclude<SendOutcome, { kind: 'not_claimed' }> = refusedAsRead ? { ...came, nowReads: true } : came
  const stamp = writeStamp(d.requestId)
  const mine = stamped(row.id, stamp)
  const useRev = row.approved_rev as number
  const from = late ? "(state = 'sending' OR (state = 'needs_check' AND resolved_by IS NULL))" : "state = 'sending'"
  const who = { atMs: nowMs, actorId: SYSTEM, requestId: d.requestId }
  const stmts: Stmt[] = []
  if (outcome.kind === 'sent') {
    stmts.push(
      stmt(`UPDATE outbox_actions SET state = 'sent', rev = rev + 1, result_json = ?, error_code = NULL, final_at_ms = ?, updated_at_ms = ?, stamp = ?
            WHERE id = ? AND attempt = ? AND ${from}`, sentJson(outcome, items), nowMs, nowMs, stamp, row.id, row.attempt),
      actionLine({ ...who, args: { action: 'action.sent', actionId: row.id, attempt: row.attempt } }, mine),
    )
  } else if (outcome.kind === 'failed') {
    const code = outcome.code as z.infer<typeof ActionFailCodeSchema>
    const line = (released: boolean) => ({ ...who, args: { action: 'action.failed' as const, actionId: row.id, attempt: row.attempt, code, released } })
    stmts.push(
      stmt(`UPDATE outbox_actions SET state = 'failed', rev = rev + 1, result_json = ?, error_code = ?, final_at_ms = ?, updated_at_ms = ?, stamp = ?
            WHERE id = ? AND attempt = ? AND ${from}`, failedJson(outcome), code, nowMs, nowMs, stamp, row.id, row.attempt),
      actionLine(line(true), both(mine, unreleasedUse(row.id, useRev))),
      actionLine(line(false), butNot(mine, unreleasedUse(row.id, useRev))),
      releaseUseWhere({ actionId: row.id, actionRev: useRev, reason: 'failed', atMs: nowMs }, mine),
    )
  } else {
    // #487: a partly-sent call keeps the hub's groups (order numbers only) for the person who checks it.
    stmts.push(
      stmt(`UPDATE outbox_actions SET state = 'needs_check', rev = rev + 1, result_json = ?, updated_at_ms = ?, stamp = ?
            WHERE id = ? AND attempt = ? AND ${from}`, partialJson(outcome), nowMs, stamp, row.id, row.attempt),
      actionLine({ ...who, args: { action: 'action.needs_check', actionId: row.id, attempt: row.attempt, why: outcome.why } }, mine),
    )
  }
  if (row.group_id !== null) stmts.push(...stopRestStmts(row.group_id, { nowMs, requestId: d.requestId }, writeStamp(d.requestId)))
  if (outcome.kind === 'sent' && outcome.links !== undefined) await recordToolLinks(d, row, outcome.links)
  await runBatch(d.db, stmts)
  const after = await first<{ stamp: string | null; rev: number }>(d.db, stmt('SELECT stamp, rev FROM outbox_actions WHERE id = ?', row.id))
  const applied = after?.stamp === stamp
  // After the row says `sent`: a slow download must not hold the result, or look like a send with no answer.
  if (applied && outcome.kind === 'sent' && !outcome.toolError && outcome.media !== undefined) d.media?.(row, outcome.media)
  if (applied && outcome.kind === 'needs_check') {
    await notifyAll(d.notify, [{ kind: 'needs_check', to: row.approver, actionId: cardIdOf(row), key: `needs_check:${cardIdOf(row)}:${row.attempt}`, body: row.operation === OWN_OPERATION ? ORDER_NEEDS_CHECK_TEXT : needsCheckText(partialJson(outcome), orderNamesOf(row.kind === 'batch' ? null : storedDetail(row.detail_json))) }])
  }
  return applied
}

/** One send of one approved action (steps 1 to 6 above), in a span with what came of it. */
export function sendAction(actionId: string, d: DispatchDeps): Promise<SendResult> {
  return withSpan('outbox.send', { 'inhouse.action_id': actionId }, async span => {
    const outcome = await sendOne(actionId, d, span)
    markSend(span, outcome)
    return outcome
  })
}

/** What a send came to, on its span; the handed-back tail marks its own span the same way. */
function markSend(span: Parameters<typeof markOutcome>[0], outcome: SendResult): void {
  setAttrs(span, { 'inhouse.code': outcome.kind === 'failed' ? outcome.code : undefined, 'inhouse.why': outcome.kind === 'needs_check' ? outcome.why : undefined })
  // `failed` and `needs_check` (the 90 s hub call that may or may not have sent) are failures a filter on errors finds,
  // and so is a send the tool answered with an error of its own: sent, never sent again, but it didn't succeed
  // (`upstream_rejected`, the name the egress.hub span gives a connected tool's own error).
  const toolError = outcome.kind === 'sent' && outcome.toolError === true
  markOutcome(span, toolError ? 'upstream_rejected' : outcome.kind, toolError || outcome.kind === 'failed' || outcome.kind === 'needs_check')
}

async function sendOne(taskFor: string, deps: DispatchDeps, span: Parameters<typeof markOutcome>[0]): Promise<SendResult> {
  const { db, nowMs } = deps
  const row = await rowToSend(db, taskFor)
  // The id of the request that asked, so one id follows a write from its turn to the tool. A row from before the column has none.
  const d: DispatchDeps = row?.request_id ? { ...deps, requestId: row.request_id } : deps
  setAttrs(span, { 'inhouse.request_id': d.requestId })
  if (d.gate.paused) {
    // Stage 1 M3-B (N22): a batch already sending stops at once (its pending items move to a new card); nothing else
    // is claimed while paused.
    return row?.kind === 'batch' && row.state === 'sending' ? sendBatch(row, d) : { kind: 'not_claimed' }
  }
  // Stage 1 M3-B (N22): only batch rows take the batch path; a single action keeps M2's, unchanged.
  // An earlier send for this account is still out in the background: this one waits for it (its task runs again when that
  // settles, and on a timer in case it never does), so the account's writes reach the tool in the order they were due.
  const held = (r: OutboxActionRow): boolean => {
    if (!d.detach?.hold?.(r.account_id, () => d.again(Date.now()))) return false
    d.again(nowMs + HELD_RECHECK_MS)
    return true
  }
  // Every pass of a batch waits, not just its first: another send for the account may have gone out since the last one.
  if (row?.kind === 'batch') return (row.state === 'approved' || row.state === 'sending') && held(row) ? { kind: 'not_claimed' } : sendBatch(row, d)
  if (!row || row.state !== 'approved') return { kind: 'not_claimed' }
  const actionId = row.id
  if (row.send_at_ms !== null && row.send_at_ms > nowMs) {
    d.again(row.send_at_ms)
    return { kind: 'not_claimed' }
  }
  const who = { atMs: nowMs, actorId: SYSTEM, requestId: d.requestId }
  // The request's shape is checked before the claim (M2-G, #454 review): a row writeRequest can't build (a Shopify
  // action with no shop in its scope, which resolve never makes) fails loud while still `approved`, never in `sending`.
  const summary = row.chat_id === SUMMARY_CHAT ? await summaryAsBot(db, row) : null
  const bot = summary?.message ?? null
  if (callOf(d, row, bot) === null) {
    // No write binding in this build: a definite failure, nothing sent.
    const stamp = writeStamp(d.requestId)
    const mine = stamped(row.id, stamp)
    const line = (released: boolean) => ({ ...who, args: { action: 'action.failed' as const, actionId: row.id, code: 'not_configured' as const, released } })
    await runBatch(db, [
      stmt(`UPDATE outbox_actions SET state = 'failed', rev = rev + 1, error_code = 'not_configured', final_at_ms = ?, updated_at_ms = ?, stamp = ?
            WHERE id = ? AND state = 'approved' AND rev = ?`, nowMs, nowMs, stamp, row.id, row.rev),
      actionLine(line(true), both(mine, unreleasedUse(row.id, row.rev))),
      actionLine(line(false), butNot(mine, unreleasedUse(row.id, row.rev))),
      releaseUseWhere({ actionId: row.id, actionRev: row.rev, reason: 'failed', atMs: nowMs }, mine),
      ...(row.group_id !== null ? stopRestStmts(row.group_id, d, writeStamp(d.requestId)) : []),
    ])
    return { kind: 'failed', code: 'not_configured' }
  }

  if (held(row)) return { kind: 'not_claimed' }

  const gen = d.gate.pauseGen
  const stamp = writeStamp(d.requestId)
  await runBatch(db, [claimStmt({ actionId, nowMs, pauseGen: gen, stamp })])
  const claimed = await first<OutboxActionRow & { asker_admin: 0 | 1 }>(db, stmt(`SELECT *, ${ASKER_ADMIN} FROM outbox_actions WHERE id = ?`, actionId))
  if (!claimed || claimed.stamp !== stamp) {
    if (!claimed) return { kind: 'not_claimed' }
    const why = await whyRefused(db, claimed, nowMs, gen)
    if (why.kind === 'gone') return { kind: 'not_claimed' }
    if (why.kind === 'wait') {
      d.again(why.atMs)
      return { kind: 'not_claimed' }
    }
    const lapse = writeStamp(d.requestId)
    await runBatch(db, lapseStmts({
      row: claimed, fromState: 'approved', to: why.kind === 'withdraw' ? 'withdrawn' : 'waiting', reason: why.reason, nowMs, stamp: lapse, requestId: d.requestId, actorId: SYSTEM,
    }))
    await notifyLapsed(d, claimed, lapse, why.reason)
    return { kind: 'not_claimed' }
  }

  const run = callOf(d, claimed, bot)
  if (run === null) throw new Error(`outbox: ${claimed.id} was claimed with nothing to send it`)
  // The permit (step 3): the object's pause state unchanged since the claim, and the call still able to finish before
  // the sweep may call this row stale (so a sweep and a person's resolve can never race the send, whatever runs the
  // tasks). From this check to the call's start there is no await.
  const permitBy = (claimed.claimed_at_ms ?? nowMs) + timing().staleSendingMs - timing().hubTimeoutMs - PERMIT_RESULT_MARGIN_MS
  const late = d.gate.paused || d.gate.pauseGen !== gen ? 'paused' as const : (d.clock ?? (() => nowMs))() >= permitBy ? 'stale_approval' as const : null
  if (late !== null) {
    const back = writeStamp(d.requestId)
    await runBatch(db, lapseStmts({
      row: claimed, fromState: 'sending', attempt: claimed.attempt, to: 'waiting', reason: late, nowMs, stamp: back, requestId: d.requestId, actorId: SYSTEM,
    }))
    await notifyLapsed(d, claimed, back, late)
    return { kind: 'not_claimed' }
  }
  const { answer: answering, settled } = startCall(run, d.timeoutMs ?? timing().hubTimeoutMs, { actionId, attempt: claimed.attempt })
  const finish = async (): Promise<SendOutcome> => {
    const answer = await answering
    const outcome = outcomeOf(answer)
    if (!(await storeResult(d, claimed, outcome, nowMs, false, summary?.items))) {
      // Nothing else moves a `sending` row within the permit's deadline; if this fires, something did. Loud, not silent.
      console.error({ event: 'outbox_result_not_stored', actionId, attempt: claimed.attempt, outcome: outcome.kind })
    }
    if ('timeout' in answer) {
      // The hub may still answer. A sure answer, or one that says which part was done, may then settle the row, while no
      // person has resolved it.
      const lateResult = settled.then(async a => {
        const o = outcomeOf(a)
        if (o.kind === 'sent' || o.kind === 'failed' || (o.kind === 'needs_check' && o.part !== undefined)) {
          const stored = await storeResult(d, claimed, o, Date.now(), true, summary?.items)
          console.log({ event: 'outbox_late_result', actionId, attempt: claimed.attempt, outcome: o.kind, stored })
        }
      }).catch((err: unknown) => console.error({ event: 'outbox_late_result_failed', actionId, error: safeError(err) }))
      d.onLate?.(lateResult)
    }
    console.log({ event: 'outbox_send', actionId, attempt: claimed.attempt, outcome: outcome.kind, ...(outcome.kind === 'needs_check' ? { why: outcome.why } : {}) })
    // The next step of its fix, if there is one to send.
    if (claimed.group_id !== null) d.again((d.clock ?? (() => nowMs))())
    return outcome
  }
  const finished = finish()
  return d.detach ? handBack(finished, d.detach, actionId, claimed.account_id) : finished
}

/**
 * Waits for a send's whole result for at most `detach.afterMs`. A send still out then returns `in_flight`, and the rest
 * (the answer, its stored result, the log) runs on in the background: the row is `sending` and holds its claim, so
 * nothing else can send it (a second run of its task finds it not `approved`), and a stop before the result lands is
 * the sweep's `needs_check`, as for a crash mid-call. A failure after the hand-back can't retry the task (it already
 * returned): it is logged, and the row stays `sending` for the sweep. A failure before it rejects as it always did.
 */
async function handBack(finished: Promise<SendOutcome>, detach: Detach, actionId: string, accountId: string): Promise<SendResult> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const handedBack = new Promise<'out'>(r => { timer = setTimeout(() => r('out'), detach.afterMs) })
  try {
    const first = await Promise.race([finished, handedBack])
    if (first !== 'out') return first
  } finally {
    clearTimeout(timer)
  }
  // The rest of the send is a span of its own (`outbox.send` ended with the hand-back), marked as the attached path marks it.
  const detached = withSpan('outbox.send.detached', { 'inhouse.action_id': actionId }, async span => { markSend(span, await finished) })
  detach.tail(detached.then(() => undefined, (err: unknown) => console.error({ event: 'outbox_send_detached_failed', actionId, error: safeError(err) })), accountId)
  return { kind: 'in_flight' }
}

/**
 * The task's handler (tasks/index.ts): the binding read here and nowhere else. A send whose hub call is still out after
 * `detachAfterMs` hands the task back (`handBack`); `settled` runs when that send has stored its result: the delivery of
 * the result, which the task's own return came too early for.
 */
export const outboxSendWith = (detachAfterMs: number) => async (task: DueTask, ctx: TaskContext, settled: () => void = () => {}): Promise<TaskResult> => {
  const actionId = task.id.slice(SEND_KIND.length + 1)
  const hub = (ctx.env as unknown as { HUB_WRITE?: WriteGateway }).HUB_WRITE ?? null
  const order = orderOf(ctx.scheduler)
  await sendAction(actionId, {
    db: ctx.env.DB, nowMs: ctx.nowMs, gate: ctx, hub, own: async row => {
      const { file, answer } = await makeOrder({ db: ctx.env.DB, bucket: ctx.env.FILES, nowMs: Date.now() }, row)
      if (file !== null) ctx.agent.fileMade(row.chat_id, file)
      return answer
    }, clock: () => Date.now(), notify: outboxNotifier(ctx.env), requestId: `outbox-send-${crypto.randomUUID()}`,
    toolLinks: toolLinkStore(ctx.env.DB, ctx.env.AUDIT_HASH_KEY),
    media: (row, media) => {
      const deps = {
        files: fileStore({ db: ctx.env.DB, bucket: ctx.env.FILES }),
        fetch: ((input, init) => fetch(input, init)) as typeof fetch,
        ownHosts: () => ownHosts(ctx.env.INHOUSE_ACCESS),
        // No container asks here: the egress log names the outbox in the runner's place.
        record: (r: Parameters<typeof recordFetch>[2]) => recordFetch(ctx.env.DB, { runner: 'outbox', containerGen: 0 }, r, Date.now()),
        fileMade: (chatId: string, file: Parameters<typeof ctx.agent.fileMade>[1]) => ctx.agent.fileMade(chatId, file),
      }
      ctx.waitUntil(saveWriteMedia({ chatId: row.chat_id, turnId: row.turn_id, connection: row.account_id }, media, deps)
        .catch((err: unknown) => console.error({ event: 'outbox_media_failed', actionId: row.id, error: safeError(err) })))
    },
    nowReads: row => isReadNow(ctx.env, row, lists => ctx.agent.changed(lists, null)),
    again: atMs => ctx.scheduler.schedule({ id: task.id, kind: SEND_KIND, dueAtMs: atMs }),
    onLate: p => ctx.waitUntil(p),
    detach: {
      afterMs: detachAfterMs,
      // The tail must not reject (nothing awaits it): a failed delivery request or wake is logged, never lost.
      tail: (finished, accountId) => ctx.waitUntil(order.track(accountId, finished.then(settled)).catch((err: unknown) => console.error({ event: 'outbox_send_settle_failed', actionId, error: safeError(err) }))),
      hold: order.hold,
    },
  })
  return { done: true }
}

export const outboxSend = outboxSendWith(timing().detachSendMs)

export type { OutboxNotice }
