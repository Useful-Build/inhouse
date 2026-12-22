// How a whole fix becomes one card: its ordered steps stored whole or not at all, in one D1 batch. Each step is the row its
// own tool call would have made, with its own exact arguments, payload hash, claim guard and key at the tool; a step that
// changes many records is a batch like any other. One yes covers them all, so the strictest approver any of them needs
// answers the card, every row is `exact` (never "Always allow"), and nothing in it may still be open when the person reads
// it: a step that would use an earlier one's result is refused, and so is one that spends, whose price goes out of date
// while the steps before it run.
// Only in a fix's task: there every change waits for a card whatever its grant or switch says, so a list of steps is never a
// slower way to do what would have gone out by itself, and no other task carries the tool. Nothing is got round by grouping:
// each step counts toward the five single cards of a kind a task may have waiting, and one too big for a call is refused.
import { BATCH_FIRST_LINES } from '../../../shared/contract/actions.ts'
import type { AuditHook } from '../../db/audit.ts'
import { writeStamp } from '../../db/ids.ts'
import { first, runBatch, stmt } from '../../db/sql.ts'
import { decideCore } from '../../permissions/decide.ts'
import { REROUTE_TO_ADMINS_SQL } from '../../permissions/members-approve.ts'
import { payloadHashOf, resolve } from '../../permissions/resolve.ts'
import type { Guardrail, Proposed, Resolved } from '../../permissions/types.ts'
import { isFixTask } from '../../today/fixes.ts'
import { fitsBatchMax, overBatchMax, splitItems, WAITING_SINGLES_MAX } from '../batch/request.ts'
import type { NewItem } from '../batch/rows.ts'
import { insertItemsStmt } from '../batch/rows.ts'
import { ADMINS_APPROVER } from '../card.ts'
import type { StoredCard } from '../card.ts'
import { callDetail } from '../detail.ts'
import { existsNow } from '../exists.ts'
import { accountOf, cardFactsFor } from '../facts.ts'
import type { OutboxFacts } from '../facts.ts'
import { insertAction } from '../insert.ts'
import type { NewRow } from '../insert.ts'
import { operationEntry } from '../operations/index.ts'
import type { OperationEntry } from '../operations/types.ts'
import { spendsOf } from '../spend.ts'
import { actionLine, newActionId, stamped, type Exists } from '../sql.ts'
import type { OutboxActionRow, OutboxRefuseReason, OutboxRequestCtx } from '../types.ts'
import { REFUSAL_TEXT } from '../words.ts'
import { cardRow, stepsOfOne } from './read.ts'

/**
 * The steps of one card. At most the lines a card shows whole, with nothing behind a "show more": one yes covers every step,
 * so every step has to be in front of the person who gives it. A step can itself change up to a batch's worth of records.
 */
export const STEPS = { min: 2, max: BATCH_FIRST_LINES } as const

export type StepsResult =
  /** Nothing was written. `step`: the one that can't be part of it, from 1. */
  | { outcome: 'refused'; reason: OutboxRefuseReason; step?: number; text: string }
  /** The card, waiting for its answer. `existing`: the same steps already wait on it. */
  | { outcome: 'waiting'; action: OutboxActionRow; existing: boolean }
  /** This very call already made its card: as it is now. */
  | { outcome: 'existing'; action: OutboxActionRow }

export interface StepsDeps { db: D1Database; requestId: string; now: () => number; facts: OutboxFacts; hook: AuditHook }

export const refusedStep = (reason: OutboxRefuseReason, step?: number, text: string = REFUSAL_TEXT[reason]): StepsResult & { outcome: 'refused' } =>
  ({ outcome: 'refused', reason, ...(step !== undefined ? { step } : {}), text: step === undefined ? text : `Step ${step} can’t be on this card. ${text}` })

const STEP_N = String.raw`steps?[\s_.[-]*\d+`
const RESULT = '(?:ids?|result|output|value|answer|url|link)'
/** Words between the two, inside one pair of brackets and never an HTML attribute's. */
const NEAR = String.raw`[^<>[\]=]{0,60}`
/** A stand-in for an earlier step's result: `{{step1.id}}`, `${steps[0].id}`, `$step1`, `<id from step 1>`, `[result of step 1]`, `step1.id`. */
const EARLIER_STEP = new RegExp([
  String.raw`[{$]\{?\s*${STEP_N}`,
  String.raw`[<[]${NEAR}(?:\b${RESULT}\b${NEAR}\b${STEP_N}|\b${STEP_N}${NEAR}\b${RESULT}\b)`,
  String.raw`^\s*${STEP_N}\]?\.${RESULT}\s*$`,
].join('|'), 'i')

/** Whether a value stands in for something an earlier step returns: the person would approve a blank. */
export function usesEarlierStep(v: unknown): boolean {
  if (typeof v === 'string') return EARLIER_STEP.test(v)
  if (Array.isArray(v)) return v.some(usesEarlierStep)
  return typeof v === 'object' && v !== null && Object.values(v).some(usesEarlierStep)
}

/** The payloads a call stands for: its own, and each record's as a batch's item would hold it. */
export async function payloadsOf(entry: OperationEntry, r: Resolved): Promise<string[]> {
  const parts = entry.items !== undefined && r.records > 1 ? entry.items(r.args) : []
  return [r.payloadHash, ...await Promise.all(parts.map(args => payloadHashOf({ operation: r.operation, accountId: r.accountId, accountGen: r.accountGen, scope: r.scope, args })))]
}

/** One of these payloads went out in this task and it isn't clear whether it did: until a person says so, it's never offered again. */
export const unclearIn = (chatId: string, payloads: readonly string[]): Exists => ({
  sql: `SELECT 1 FROM (SELECT payload_hash AS h FROM outbox_actions WHERE chat_id = ? AND state = 'needs_check'
      UNION ALL SELECT payload_hash FROM outbox_items WHERE chat_id = ? AND state = 'needs_check') WHERE h IN (SELECT value FROM json_each(?))`,
  params: [chatId, chatId, JSON.stringify(payloads)],
})
const waitingIn = (chatId: string, payloads: readonly string[], nowMs: number): Exists => ({
  sql: "SELECT 1 FROM outbox_actions WHERE chat_id = ? AND state = 'waiting' AND expires_at_ms > ? AND payload_hash IN (SELECT value FROM json_each(?))",
  params: [chatId, nowMs, JSON.stringify(payloads)],
})
const not = (e: Exists): Exists => ({ sql: `SELECT 1 WHERE NOT EXISTS (${e.sql})`, params: e.params })
/** Room for `n` more waiting single cards of an operation in the task. */
const roomFor = (chatId: string, operation: string, n: number, nowMs: number): Exists => ({
  sql: `SELECT 1 WHERE (SELECT COUNT(*) FROM outbox_actions WHERE chat_id = ? AND operation = ? AND kind = 'single' AND state = 'waiting' AND expires_at_ms > ?) + ? <= ?`,
  params: [chatId, operation, nowMs, n, WAITING_SINGLES_MAX],
})

interface Step { r: Resolved; entry: OperationEntry; guardrail: Guardrail | null; admins: boolean; card: StoredCard; detail: NewRow['detail']; items: NewItem[]; payloads: string[] }

const sameSteps = (rows: readonly { payload_hash: string }[], payloads: readonly string[]): boolean =>
  rows.length === payloads.length && rows.every((s, i) => s.payload_hash === payloads[i])

/** Stores a fix's steps as one waiting card, or refuses them all. */
export async function requestSteps(d: StepsDeps, ctx: OutboxRequestCtx, proposed: readonly Proposed[]): Promise<StepsResult> {
  const { db, facts } = d
  if (proposed.length < STEPS.min || proposed.length > STEPS.max) return refusedStep('steps_count')
  if (!(await isFixTask(db, ctx.chatId))) return refusedStep('not_a_fix')
  const rf = await facts.resolveFacts(d.now())
  const resolved: Resolved[] = []
  for (const [i, p] of proposed.entries()) {
    if (usesEarlierStep(p.args)) return refusedStep('needs_earlier_step', i + 1)
    const r = await resolve(rf, p)
    if ('refuse' in r) return refusedStep(r.refuse.reason, i + 1, r.refuse.detail)
    resolved.push(r)
  }
  const hashes = resolved.map(r => r.payloadHash)
  // A replay of the same call is answered from the card it made, whatever the rules say now.
  if (ctx.invocation) {
    const prior = await first<OutboxActionRow>(db, stmt('SELECT * FROM outbox_actions WHERE chat_id = ? AND tool_use_id = ?', ctx.chatId, ctx.invocation.toolUseId))
    if (prior) {
      const card = prior.group_id !== null && sameSteps(await stepsOfOne(db, prior.group_id), hashes) ? await cardRow(db, prior.id) : null
      return card ? { outcome: 'existing', action: card } : refusedStep('invocation_conflict')
    }
  }
  const alike = hashes.findIndex((h, i) => hashes.indexOf(h) !== i)
  if (alike >= 0) return refusedStep('steps_alike', alike + 1)

  const asker = ctx.asker
  const steps: Step[] = []
  for (const [i, r] of resolved.entries()) {
    const v = decideCore(await facts.decideFacts(r, ctx), ctx, r)
    if (v.verdict === 'refuse') return refusedStep(v.reason, i + 1)
    if (spendsOf(r, rf)) return refusedStep('step_spends', i + 1)
    const entry = operationEntry(r.operation)
    const account = entry && accountOf(entry, r, rf)
    if (!entry || !account || !asker) throw new Error('outbox: a decided step names no operation, account or asker')
    const guardrail = v.verdict === 'exact' ? v.guardrail : null
    const admins = v.verdict === 'exact' && v.approver === 'admins'
    const view = await cardFactsFor(facts, entry, r, account.shop)
    const detail = (a: unknown) => callDetail(entry, view, a)
    // As a card of its own would be: over the bulk threshold, a batch with an item a record.
    const splits = guardrail === 'bulk' && !admins && entry.items !== undefined && r.records > 1
    if (splits && await overBatchMax(db, r.operation, r.records)) return refusedStep('batch_full', i + 1)
    const words = entry.card(r.args, rf)
    steps.push({
      r, entry, guardrail, admins, detail: splits ? null : detail(r.args), payloads: await payloadsOf(entry, r),
      items: splits ? await splitItems({ r, entry, rf, detail: async a => detail(a) }) : [],
      card: { title: words.title, lines: words.lines, label: account.label, nudge: false, ...(r.toolReads === true ? { reads: true } : {}) },
    })
  }

  const nowMs = d.now()
  const singles = new Map<string, number>()
  for (const s of steps) if (s.items.length === 0) singles.set(s.r.operation, (singles.get(s.r.operation) ?? 0) + 1)
  const rooms = [...singles].map(([operation, n]) => roomFor(ctx.chatId, operation, n, nowMs))
  const allPayloads = steps.flatMap(s => s.payloads)
  const conditions = [
    not(waitingIn(ctx.chatId, hashes, nowMs)), not(unclearIn(ctx.chatId, allPayloads)), ...rooms,
    ...steps.filter(s => s.items.length > 0).map(s => fitsBatchMax(s.r.operation, s.items.length)),
  ]
  const ids = steps.map(() => newActionId())
  const groupId = ids[0]!
  const stamp = writeStamp(d.requestId)
  const lead = stamped(groupId, stamp)
  const approverKind = steps.some(s => s.admins) ? 'admins' : 'person'
  await runBatch(db, [
    // Step 1 decides for all of them; the rest go in only behind it.
    ...steps.map((s, i) => insertAction({
      id: ids[i]!, state: 'waiting', verdict: 'exact', guardrail: s.guardrail, ctx, via: 'tool', r: s.r, card: s.card, grantId: null, nowMs, stamp, approverKind,
      detail: s.detail, step: { groupId, n: i + 1, itemsN: s.items.length },
    }, i === 0 ? conditions : [lead])),
    // Whole or not at all, whatever a statement above did: any other count breaks the row's own NOT NULLs and undoes the batch.
    stmt(`INSERT INTO outbox_actions (id) SELECT ? WHERE (SELECT COUNT(*) FROM outbox_actions WHERE group_id = ?) NOT IN (0, ?)`, newActionId(), groupId, steps.length),
    ...steps.flatMap((s, i) => (s.items.length === 0 ? [] : [insertItemsStmt(ids[i]!, ctx.chatId, s.items, nowMs, stamped(ids[i]!, stamp))])),
    // The mark that let a member approve a connected tool's write may be gone since it was read: all of them go to the admins.
    stmt(`UPDATE outbox_actions SET approver_kind = 'admins', approver = ? WHERE group_id = ? AND stamp = ? AND state = 'waiting' AND ${REROUTE_TO_ADMINS_SQL}`, ADMINS_APPROVER, groupId, stamp),
    ...steps.map((s, i) => d.hook(actionLine({
      atMs: nowMs, actorId: asker!.memberId, requestId: d.requestId,
      args: {
        action: 'action.requested', actionId: ids[i]!, operation: s.r.operation, verdict: 'exact', ...(s.guardrail ? { guardrail: s.guardrail } : {}),
        origin: ctx.origin, records: s.r.records, units: s.r.units,
      },
    }, stamped(ids[i]!, stamp)))),
  ])
  const made = await cardRow(db, groupId)
  if (made) return { outcome: 'waiting', action: made, existing: false }

  // Nothing went in: why.
  if (await existsNow(db, { sql: 'SELECT 1 FROM chats WHERE id = ? AND deleted_at_ms IS NOT NULL', params: [ctx.chatId] })) return refusedStep('chat_deleted')
  for (const [i, s] of steps.entries()) {
    const waiting = await first<{ id: string }>(db, stmt(`SELECT id FROM outbox_actions WHERE chat_id = ? AND payload_hash = ? AND state = 'waiting' AND expires_at_ms > ? LIMIT 1`, ctx.chatId, s.r.payloadHash, nowMs))
    if (waiting) {
      const card = await cardRow(db, waiting.id)
      if (card && card.group_id !== null && sameSteps(await stepsOfOne(db, card.id), hashes)) return { outcome: 'waiting', action: card, existing: true }
      return refusedStep('step_waiting', i + 1)
    }
    if (await existsNow(db, unclearIn(ctx.chatId, s.payloads))) return refusedStep('unclear', i + 1)
  }
  for (const room of rooms) if (!(await existsNow(db, room))) return refusedStep('too_many_waiting')
  throw new Error('outbox: a fix’s steps were not stored and nothing explains it')
}
