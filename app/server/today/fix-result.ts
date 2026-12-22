// What a fix came to, counted from the actions of its task and every item of its batches, never from the agent's words.
// Counts only: Today shows the line to the whole team, and the task belongs to whoever started it. A batch reads `sent`
// once any item went out and a connected tool's own error is `sent` too, so an action's state alone never says it's done.
import type { FixVerdict } from '../../shared/contract/today.ts'
import type { PartialGroups } from '../../shared/partial-send.ts'
import { all, stmt } from '../db/sql.ts'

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
}

type Part = 'done' | 'unclear' | 'inPart' | 'toolError' | 'failed' | 'declined' | 'sentBack' | 'withdrawn' | 'expired' | 'already' | 'open'

function partOf(s: Pick<FixStep, 'state' | 'toolError' | 'already' | 'inPart' | 'sentBackAtMs'>): Part {
  if (s.inPart && (s.state === 'sent' || s.state === 'failed')) return 'inPart'
  switch (s.state) {
    case 'sent': return s.toolError ? 'toolError' : 'done'
    case 'failed': return s.already ? 'already' : 'failed'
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

function count(steps: readonly FixStep[]): Record<Part, number> {
  const n: Record<Part, number> = { done: 0, unclear: 0, inPart: 0, toolError: 0, failed: 0, declined: 0, sentBack: 0, withdrawn: 0, expired: 0, already: 0, open: 0 }
  steps.forEach((s, i) => {
    const part = partOf(s)
    // The person asked for another version: whatever was proposed since stands for it. A card that already waited beside it doesn't.
    if (part === 'sentBack' && steps.some(later => later.atMs > s.sentBackAtMs!)) return
    // The tool said which orders of the call went out and which it refused; a person's answer covers only the unclear ones.
    if (s.partial !== null) {
      n.done += s.partial.sent.length
      n.failed += s.partial.refused.length
      n[part] += s.partial.unclear.length
    } else if (!SENT_NOTHING.has(part) || !steps.slice(i + 1).some(later => later.same === s.same)) n[part] += s.records
  })
  return n
}

/** Why the rest isn't done, in the order a person should read it. */
const NOTES: readonly (readonly [Part, one: string, many: string])[] = [
  ['unclear', 'needs a check', 'need a check'],
  ['inPart', 'was only partly done', 'were only partly done'],
  ['toolError', 'came back with an error', 'came back with an error'],
  ['failed', 'didn’t go out', 'didn’t go out'],
  ['declined', 'was declined', 'were declined'],
  ['sentBack', 'was sent back for a change', 'were sent back for a change'],
  ['withdrawn', 'was withdrawn', 'were withdrawn'],
  ['expired', 'wasn’t answered in time', 'weren’t answered in time'],
  ['already', 'was already set that way', 'were already set that way'],
  ['open', 'isn’t finished', 'aren’t finished'],
]

/** The steps (oldest first) as Today's line, or null when the task has proposed nothing. */
export function fixResult(steps: readonly FixStep[]): { verdict: FixVerdict; line: string } | null {
  const n = count(steps)
  const total = Object.values(n).reduce((a, b) => a + b, 0)
  if (total === 0) return null
  const verdict: FixVerdict = n.unclear > 0 ? 'needs_check'
    : n.open > 0 ? 'unfinished'
      : n.done === total ? 'done'
        : n.done + n.already === total ? 'cleared'
          : n.done > 0 ? 'partly' : 'nothing'
  if (verdict === 'done') return { verdict, line: total === 1 ? '1 change done.' : `All ${total} changes done.` }
  const notes = NOTES.flatMap(([part, one, many]) => (n[part] === 0 ? [] : [`${n[part]} ${n[part] === 1 ? one : many}`]))
  return { verdict, line: `${n.done} of ${total} done. ${notes.join(', ')}.` }
}

interface StepRow { chat_id: string; state: string; expires_at_ms: number; item_state: string | null; records: number; same: string; tool_error: number | null; already: number | null; partial: string | null; in_part: number; at_ms: number; sent_back_at_ms: number | null }

// Only the flags of a stored result: a connected tool's own answer sits beside them, and it's the asker's alone.
const flags = (r: string) => `json_extract(${r}, '$.toolError') AS tool_error, json_extract(${r}, '$.already') AS already, json_extract(${r}, '$.partial') AS partial, json_extract(${r}, '$.part') IS NOT NULL AS in_part`
// The steps of a whole fix are sent back together, with the one note on the step their card goes by.
const SENT_BACK = `CASE WHEN a.state = 'denied' AND (SELECT c.change_note FROM outbox_actions c WHERE c.id = COALESCE(a.group_id, a.id)) IS NOT NULL
  THEN a.final_at_ms END AS sent_back_at_ms`

/** The steps of each of these tasks, oldest first. A card past its expiry can't be answered, swept yet or not. */
export async function fixSteps(db: D1Database, chatIds: readonly string[], nowMs: number): Promise<Map<string, FixStep[]>> {
  const steps = new Map<string, FixStep[]>()
  if (chatIds.length === 0) return steps
  const chats = JSON.stringify(chatIds)
  const rows = await all<StepRow>(db, stmt(
    `SELECT a.chat_id, a.state, a.expires_at_ms, NULL AS item_state, a.records, a.payload_hash AS same, ${flags('a.result_json')}, ${SENT_BACK}, a.created_at_ms AS at_ms, a.id AS aid, 0 AS n
       FROM outbox_actions a WHERE a.kind = 'single' AND a.chat_id IN (SELECT value FROM json_each(?))
     UNION ALL
     SELECT a.chat_id, a.state, a.expires_at_ms, i.state, i.records, i.payload_hash, ${flags('i.result_json')}, ${SENT_BACK}, i.created_at_ms, a.id, i.n
       FROM outbox_actions a JOIN outbox_items i ON i.action_id = a.id WHERE a.kind = 'batch' AND a.chat_id IN (SELECT value FROM json_each(?))
     ORDER BY at_ms, aid, n`, chats, chats))
  for (const r of rows) {
    const action = r.state === 'waiting' && r.expires_at_ms <= nowMs ? 'expired' : r.state
    // An item that never left its batch says only `pending` or `withdrawn`: what became of the batch says why.
    const state = r.item_state === null || ((r.item_state === 'pending' || r.item_state === 'withdrawn') && ['waiting', 'denied', 'expired'].includes(action)) ? action : r.item_state
    const step: FixStep = {
      state, records: r.records, same: r.same, toolError: r.tool_error === 1, already: r.already === 1,
      partial: r.partial === null ? null : JSON.parse(r.partial) as PartialGroups,
      inPart: r.in_part === 1, atMs: r.at_ms, sentBackAtMs: r.sent_back_at_ms,
    }
    steps.set(r.chat_id, [...(steps.get(r.chat_id) ?? []), step])
  }
  return steps
}
