// What a fix came to, counted from the actions of its task and every item of its batches, never from the agent's words.
// Counts only: Today shows the line to the whole team, and the task belongs to whoever started it. A batch reads `sent`
// once any item went out and a connected tool's own error is `sent` too, so an action's state alone never says it's done.
import type { FixVerdict } from '../../shared/contract/today.ts'
import { PART_ALREADY_SHIPPED } from '../../shared/order-part.ts'
import type { PartialGroups } from '../../shared/partial-send.ts'
import type { SettingRefusal } from '../../shared/setting-refusal.ts'
import { all, stmt } from '../db/sql.ts'
import { operationEntry } from '../outbox/operations/index.ts'

/** The hub's refusals that say what is true of an order's hold. */
const HOLD_ANSWERS = ['already_held', 'held_elsewhere', 'nothing_to_hold', 'cannot_hold', 'no_hold'] as const satisfies readonly SettingRefusal[]

/** One change of a fix's task: a single action, or one item of a batch. */
export interface FixStep {
  /** The item's state, or its action's while that decides it (waiting for an answer, declined, expired). */
  state: string
  /** The records it changes ("tag these 5 orders" is 5). */
  records: number
  /** The same for the same operation, account and arguments (`payload_hash`). */
  same: string
  toolError: boolean
  /** A setting that was already the way the change would have set it. */
  already: boolean
  partial: PartialGroups | null
  /** The change itself went through in part only (some of an order's shipments), whatever a person said of it later. */
  inPart: boolean
  /** When it was proposed. */
  atMs: number
  /** When a person sent it back asking for a change to it; null for a plain No. */
  sentBackAtMs: number | null
  /** It puts a hold on an order, or takes Inhouse's off; null for every other change. */
  hold: { order: string; release: boolean } | null
  /** A hold that found part of the order had already left. */
  shipped?: boolean
  /** Why the hub refused a hold or a release, where that says what is true of the order. */
  holdRefused: (typeof HOLD_ANSWERS)[number] | null
  /** Proposed before the fix was last started again. */
  earlierTry?: boolean
  /** Each order a change names, as `<operation> <order number>`: what a later change must name to stand for a refused one. */
  orders?: readonly string[]
}

export type Part = 'done' | 'unclear' | 'inPart' | 'toolError' | 'failed' | 'declined' | 'sentBack' | 'withdrawn' | 'expired' | 'already' | 'open'

export function partOf(s: Pick<FixStep, 'state' | 'toolError' | 'already' | 'inPart' | 'sentBackAtMs' | 'holdRefused'>): Part {
  if (s.inPart && (s.state === 'sent' || s.state === 'failed')) return 'inPart'
  switch (s.state) {
    case 'sent': return s.toolError ? 'toolError' : 'done'
    case 'failed': return s.already || s.holdRefused === 'already_held' ? 'already' : 'failed'
    case 'needs_check': return 'unclear'
    case 'denied': return s.sentBackAtMs === null ? 'declined' : 'sentBack'
    case 'undone':
    case 'withdrawn': return 'withdrawn'
    case 'expired': return 'expired'
    case 'waiting':
    case 'approved':
    case 'pending':
    case 'sending': return 'open'
    default: throw new Error(`today: a fix's change in an unknown state (${s.state})`)
  }
}

/** A step that sent nothing: made again exactly, the later try stands for it. */
const SENT_NOTHING: ReadonlySet<Part> = new Set(['failed', 'declined', 'withdrawn', 'expired'])

/** A release that went out, or may have: the hold it takes off no longer reads as on hold. */
const MAY_HAVE_GONE: ReadonlySet<Part> = new Set(['done', 'inPart', 'unclear'])

/** It ended Inhouse's hold, or found none left to end. */
const endsHold = (s: FixStep): boolean => s.hold?.release === true && (s.holdRefused === 'no_hold' || MAY_HAVE_GONE.has(partOf(s)))

/** Whether the answer to a hold try says the order is on hold; null when it says neither, as for a try that never reached Shopify. */
function saysHeld(t: FixStep): boolean | null {
  if (t.holdRefused === 'already_held') return true
  if (t.holdRefused === 'held_elsewhere' || t.holdRefused === 'nothing_to_hold' || t.holdRefused === 'cannot_hold' || t.inPart) return false
  return partOf(t) === 'done' ? true : null
}

/** What an order's hold tries since our hold last ended say of it now: the newest answer about the order wins. */
function orderNow(tries: readonly FixStep[]): Part {
  const at = tries.findLastIndex(t => saysHeld(t) !== null)
  if (at >= 0 && saysHeld(tries[at]!)) return 'done'
  const parts = tries.slice(Math.max(at, 0)).map(partOf)
  return parts.findLast(p => !SENT_NOTHING.has(p) && p !== 'sentBack') ?? parts.at(at >= 0 ? 0 : -1)!
}

interface Counts {
  /** Every change by what became of it; an order to be held is one, however many tries it took. */
  n: Record<Part, number>
  holds: { total: number; held: number; inPart: number; shipped: number }
  /** A hold try still waits or needs a check, whether or not its order is on hold by now. */
  waits: { open: boolean; unclear: boolean }
}

/** The orders of an earlier try's change that a change of the newer try names. */
const retriedOrders = (s: FixStep, all: readonly FixStep[]): readonly string[] =>
  s.earlierTry === true ? (s.orders ?? []).filter(o => all.some(later => later.earlierTry !== true && later.orders?.includes(o))) : []

/** The orders a call refused that no change of a newer try names. */
const stillRefused = (s: FixStep, refused: readonly string[], all: readonly FixStep[]): number => {
  const retried = retriedOrders(s, all)
  return refused.filter(order => !retried.some(o => o.endsWith(` ${order}`))).length
}

/**
 * Whether a change of an earlier try is over: it sent nothing, and the fix was started again and has proposed something
 * since. The new try read the records afresh, so what it proposes stands for all of it, however different. Orders the
 * store refused are the exception: those no newer change names are still not done. What Shopify
 * said of an order whose hold may stand isn't a try given up, so it stays.
 */
const givenUp = (s: FixStep, all: readonly FixStep[]): boolean =>
  s.earlierTry === true && s.partial === null && SENT_NOTHING.has(partOf(s)) && all.some(later => later.earlierTry !== true)
  && !(partOf(s) === 'failed' && s.orders !== undefined && retriedOrders(s, all).length < s.orders.length)
  && !(s.holdRefused !== null && all.some(o => o.hold !== null && o.hold.order === s.hold?.order && !SENT_NOTHING.has(partOf(o))))

function count(all: readonly FixStep[]): Counts {
  const n: Record<Part, number> = { done: 0, unclear: 0, inPart: 0, toolError: 0, failed: 0, declined: 0, sentBack: 0, withdrawn: 0, expired: 0, already: 0, open: 0 }
  // The person asked for another version: whatever was proposed since stands for it. A card that already waited beside it doesn't.
  const steps = all.filter(s => !givenUp(s, all) && (partOf(s) !== 'sentBack' || !all.some(later => later.atMs > s.sentBackAtMs!)))
  const ended = new Map(steps.flatMap((s, i) => (endsHold(s) ? [[s.hold!.order, i] as const] : [])))
  const orders = new Map<string, FixStep[]>()
  steps.forEach((s, i) => {
    // A hold released since is a change like any other.
    if (s.hold !== null && !s.hold.release && i > (ended.get(s.hold.order) ?? -1)) {
      orders.set(s.hold.order, [...(orders.get(s.hold.order) ?? []), s])
      return
    }
    const part = partOf(s)
    // The tool said which orders of the call went out and which it refused; a person's answer covers only the unclear ones.
    if (s.partial !== null) {
      n.done += s.partial.sent.length
      n.failed += stillRefused(s, s.partial.refused, all)
      n[part] += s.partial.unclear.length
    // Made again exactly, the later card stands for it even when that one was then replaced.
    } else if (!SENT_NOTHING.has(part) || !all.slice(all.indexOf(s) + 1).some(later => later.same === s.same)) n[part] += s.records - (part === 'failed' ? retriedOrders(s, all).length : 0)
  })
  const holds = { total: orders.size, held: 0, inPart: 0, shipped: 0 }
  const waits = { open: false, unclear: false }
  for (const tries of orders.values()) {
    const now = orderNow(tries)
    n[now] += 1
    if (now === 'done') holds.held += 1
    if (now === 'done' && tries.some(t => t.shipped === true)) holds.shipped += 1
    if (now === 'inPart') holds.inPart += 1
    waits.open ||= tries.some(t => partOf(t) === 'open')
    waits.unclear ||= tries.some(t => partOf(t) === 'unclear')
  }
  return { n, holds, waits }
}

const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** A held order waits on the shelf, so it's never said to be done: its own count first, then the other changes'. */
function holdLine(holds: { total: number; held: number; shipped: number }, done: number, total: number): string {
  const { held, shipped } = holds
  const count = held === holds.total ? counted(held, 'order') : `${held} of ${counted(holds.total, 'order')}`
  const gone = shipped === 0 ? '' : held === 1 ? ' Part of it had already shipped.' : ` Part of ${shipped} of them had already shipped.`
  const orders = held === 0 ? 'No order is confirmed on hold.'
    : `${count} on hold. What’s left won’t ship until the ${held === 1 ? 'hold is' : 'holds are'} released.${gone}`
  const others = total - holds.total
  if (others === 0) return orders
  const othersDone = done - held
  return `${orders} ${othersDone === others ? counted(others, 'other change') : `${othersDone} of ${counted(others, 'other change')}`} done.`
}

/** Why the rest isn't done, in the order a person should read it. */
const NOTES: readonly (readonly [Part, one: string, many: string])[] = [
  ['unclear', 'needs a check', 'need a check'],
  ['inPart', 'was only partly done', 'were only partly done'],
  ['toolError', 'came back with an error', 'came back with an error'],
  ['failed', 'didn’t go out', 'didn’t go out'],
  ['declined', 'was declined', 'were declined'],
  ['sentBack', 'was sent back for a change', 'were sent back for a change'],
  ['withdrawn', 'didn’t run', 'didn’t run'],
  ['expired', 'wasn’t answered in time', 'weren’t answered in time'],
  ['already', 'was already set that way', 'were already set that way'],
  ['open', 'isn’t finished', 'aren’t finished'],
]

/** The steps (oldest first) as Today's line, or null when the task has proposed nothing. */
export function fixResult(steps: readonly FixStep[]): { verdict: FixVerdict; line: string; held: number } | null {
  const { n, holds, waits } = count(steps)
  const total = Object.values(n).reduce((a, b) => a + b, 0)
  if (total === 0) return null
  const verdict: FixVerdict = n.unclear > 0 || waits.unclear ? 'needs_check'
    : n.open > 0 || waits.open ? 'unfinished'
      : n.done === total ? 'done'
        : n.done + n.already === total ? 'cleared'
          : n.done > 0 ? 'partly' : 'nothing'
  const { held } = holds
  const notes = NOTES.flatMap(([part, one, many]) => {
    if (n[part] === 0) return []
    // "Partly done" would call part of a hold done.
    if (part === 'inPart' && holds.inPart === n.inPart) [one, many] = ['is only partly on hold', 'are only partly on hold']
    return [`${n[part]} ${n[part] === 1 ? one : many}`]
  })
  const said = holds.total > 0 ? holdLine(holds, n.done, total)
    : verdict === 'done' ? (total === 1 ? '1 change done.' : `All ${total} changes done.`)
      : `${n.done} of ${total} done.`
  return { verdict, held, line: notes.length === 0 ? said : `${said} ${notes.join(', ')}.` }
}

interface StepRow { shipped: number | null; chat_id: string; state: string; expires_at_ms: number; item_state: string | null; records: number; same: string; tool_error: number | null; already: number | null; partial: string | null; in_part: number; at_ms: number; sent_back_at_ms: number | null; operation: string; order_id: string | null; order_ids: string | null; earlier_try: number; hold_refused: FixStep['holdRefused'] }

// Only the flags of a stored result: a connected tool's own answer sits beside them, and it's the asker's alone.
export const stepFlags = (r: string) => `json_extract(${r}, '$.toolError') AS tool_error, json_extract(${r}, '$.already') AS already, CASE ${HOLD_ANSWERS.map(a => `WHEN json_extract(${r}, '$.${a}') THEN '${a}'`).join(' ')} END AS hold_refused, instr(json_extract(${r}, '$.ref'), '${PART_ALREADY_SHIPPED}') > 0 AS shipped, json_extract(${r}, '$.partial') AS partial, json_extract(${r}, '$.part') IS NOT NULL AS in_part`
// The steps of a whole fix are sent back together, with the one note on the step their card goes by.
const SENT_BACK = `CASE WHEN a.state = 'denied' AND (SELECT c.change_note FROM outbox_actions c WHERE c.id = COALESCE(a.group_id, a.id)) IS NOT NULL
  THEN a.final_at_ms END AS sent_back_at_ms`

/** Proposed at `at`, before its fix was last started. */
const EARLIER_TRY = (at: string) => `COALESCE(${at} < (SELECT f.started_at_ms FROM today_fixes f WHERE f.chat_id = a.chat_id), 0) AS earlier_try`

/** The steps of each of these tasks, oldest first, a whole fix's in the order they run (they're proposed at one moment). A card past its expiry can't be answered, swept yet or not. */
export async function fixSteps(db: D1Database, chatIds: readonly string[], nowMs: number): Promise<Map<string, FixStep[]>> {
  const steps = new Map<string, FixStep[]>()
  if (chatIds.length === 0) return steps
  const chats = JSON.stringify(chatIds)
  const rows = await all<StepRow>(db, stmt(
    `SELECT a.chat_id, a.state, a.expires_at_ms, NULL AS item_state, a.records, a.payload_hash AS same, ${stepFlags('a.result_json')}, ${SENT_BACK}, a.operation, json_extract(a.args_json, '$.orderId') AS order_id, json_extract(a.args_json, '$.orderIds') AS order_ids, ${EARLIER_TRY('a.created_at_ms')}, a.created_at_ms AS at_ms, COALESCE(a.group_id, a.id) AS card, a.group_step AS step, 0 AS n
       FROM outbox_actions a WHERE a.kind = 'single' AND a.chat_id IN (SELECT value FROM json_each(?))
     UNION ALL
     SELECT a.chat_id, a.state, a.expires_at_ms, i.state, i.records, i.payload_hash, ${stepFlags('i.result_json')}, ${SENT_BACK}, a.operation, json_extract(i.args_json, '$.orderId'), json_extract(i.args_json, '$.orderIds'), ${EARLIER_TRY('i.created_at_ms')}, i.created_at_ms, COALESCE(a.group_id, a.id), a.group_step, i.n
       FROM outbox_actions a JOIN outbox_items i ON i.action_id = a.id WHERE a.kind = 'batch' AND a.chat_id IN (SELECT value FROM json_each(?))
     ORDER BY at_ms, card, step, n`, chats, chats))
  for (const r of rows) {
    const action = r.state === 'waiting' && r.expires_at_ms <= nowMs ? 'expired' : r.state
    // An item that never left its batch says only `pending` or `withdrawn`: what became of the batch says why.
    const state = r.item_state === null || ((r.item_state === 'pending' || r.item_state === 'withdrawn') && ['waiting', 'denied', 'expired'].includes(action)) ? action : r.item_state
    const holding = operationEntry(r.operation)?.holdsOrder
    const step: FixStep = {
      state, records: r.records, same: r.same, toolError: r.tool_error === 1, already: r.already === 1,
      partial: r.partial === null ? null : JSON.parse(r.partial) as PartialGroups,
      inPart: r.in_part === 1, atMs: r.at_ms, sentBackAtMs: r.sent_back_at_ms,
      hold: holding === undefined ? null : { order: r.order_id!, release: holding === 'release' },
      holdRefused: r.hold_refused,
      shipped: r.shipped === 1,
      earlierTry: r.earlier_try === 1,
      ...(r.order_ids === null && r.order_id === null ? {} : { orders: (r.order_ids === null ? [r.order_id!] : JSON.parse(r.order_ids) as string[]).map(id => `${r.operation} ${id.slice(id.lastIndexOf('/') + 1)}`) }),
    }
    steps.set(r.chat_id, [...(steps.get(r.chat_id) ?? []), step])
  }
  return steps
}
