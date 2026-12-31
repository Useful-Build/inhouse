// The demo's agent actions as sample-data/actions.json holds them, before mock-actions.ts makes cards and permissions of them.
import actionsRaw from '@sample/actions.json'
import type { MessagePart } from '../../shared/contract/chat'
import type { ActionCard, ActionResolution, CeilingRow } from './types'
import type { ActionDetailRow } from '../../shared/contract/actions'
import type { NEEDS_CHECK } from '../../shared/contract/action-states'
import type { SampleRunRef } from './mock-routine-run'

export type RawBatch = { id: string; chatId: string; title: string; unitsLabel: string; guardrail: 'bulk' | 'count'; askedAt: string } & (
  | { kind: 'tags'; count: number; firstOrder: number; tag: string; customers: [string, string][] }
  | { kind: 'restock'; firstItem: number; location: number; reason: string; quantities: number[] }
) & {
  /** A batch that has already gone out, in part: the positions of the items that didn't ("447 of 450 went out"). */
  settled?: { failed: number[]; approvedAt: string }
}
export type ToolKey = 'shopify' | 'slack'
/** An operation as the demo knows it: its permission's words and default limits (server/outbox/operations). */
export interface RawOperation {
  title: string; tool: ToolKey; scope: string; unitsLabel: string
  /** The default grant's limits; null for an operation no grant covers (it is always an exact approval). */
  perDay: number | null; unitsMax: number | null
  ceilingPerDay: number; ceilingUnitsMax: number; reversible?: boolean; customerNotTold?: true
}
/** A one-change card: an ask, one that needs a check, a teammate's, or one that went out under a permission. */
export type RawSingle = {
  id: string; operation: string; chatId: string | null; title: string; lines: string[]; askedAt: string; askedBy?: string
  nudge?: boolean; result?: string; permission?: string
  /** What Always allow covers, in the server's words with its real daily limit (card.ts `alwaysCoversText`). */
  always?: string
  /** What a group's yes covers and the record it's for, as the server says it (server/outbox/like.ts): only where its operation has it. */
  like?: { records: string[]; what: string }
  /** Where the permission Always allow makes applies, for a tag card: the store and its exact tags (grants.ts `whereOf`). */
  where?: string
  /** The routine run that asked it: the card links to its report. */ routineRun?: SampleRunRef
  /** An operation that always needs an exact approval (a stock reduction: destructive), with Approve and No instead of Allow once. */
  exact?: boolean
  /** A tag card's order, as the store described it: its customer and total. */
  order?: { number: number; customer: string; amount: string }
  /** A draft order's lines, as the store described them: product, SKU and quantity. */
  details?: NonNullable<ActionCard['detail']>['rows']
  /** A waiting card that asks again: why its earlier approval lapsed (a key of `lapsed`, the server's words). */ lapsed?: keyof typeof raw.lapsed
  state: 'waiting' | typeof NEEDS_CHECK | 'sent' | 'failed'
}
/** A seeded permission; `routine` names the routine (routines.json) a routine grant was made for. */
export type RawPermission = { id: string; operation: string; holder: string; grantedBy: string; grantedAt: string; scope?: string; routine?: string }
/** A question the agent asked this person (actions.json `questions`): `next` is the agent's next line in its chat, per option (`nextInOwnWords` for own words). */
export type RawQuestion = { id: string; askedAt: string; chatId: string | null; question: string; options: string[]; next?: Record<string, string>; nextInOwnWords?: string }
/** One operation's row of the Inhouse ceiling, as the page reads it (server/api/ceiling-store.ts `rowOf`). */
export type RawCeiling = Omit<CeilingRow, 'always' | 'rev' | 'updatedAt' | 'updatedBy'>
/** Whether an Admin may set it to Always allow, as the server decides it: a change in Shopify that has no effect and isn't an Admin's to approve. */
export const takesAlways = (r: RawCeiling): boolean => r.tool === 'Shopify' && r.guardrails.length === 0 && r.approverKind !== 'admins'
/** A message of a chat the agent keeps (its history is read, not seeded): the same shape as the job chats' (jobs.json). */
export type RawMessage = { id: string; role: 'user' | 'agent'; text?: string; part?: MessagePart; trace?: string; model?: string; at: string; turnId: string; runId: string }
export const raw = actionsRaw as {
  tool: string; shop: string; batches: RawBatch[]; batchResult: string; batchStopped: string
  refund: { id: string; askedBy: string; title: string; lines: string[]; askedAt: string; order: number; customer: string; amount: string; items: ActionDetailRow[]; result: string }
  /** A write on a tool connected by address that no one at Inhouse has reviewed: an admins card in a chat of the signed-in person's. */
  closeTicket: { adminId: string; memberId: string; chatId: string; connection: { accountId: string; label: string }; tool: string; arguments: Record<string, unknown>; title: string; lines: string[]; askedAt: string }
  ceilingSetAt: string
  ceiling: RawCeiling[]
  questions: RawQuestion[]
  chats: Record<string, { messages: RawMessage[] }>
  /** What the agent says in a chat once a card it asked is settled: its turn and run, and the line for a card that went out or was refused. */
  resumes: Record<string, { turn: string; run: string; sent: string; denied: string }>
  late: { event: string; trace: string; /** After a change is asked for: what the new card says, and the agent's line before it. */ changed: { card: string; chat: string }; questionTurns: Record<string, { turn: string; run: string }> }
  tools: Record<ToolKey, { accountId: string; label: string }>
  operations: Record<string, RawOperation>
  singles: RawSingle[]
  /** The card a Run now of "Monday reorder list" asks: what it says to post, and what its Always allow covers. */
  routineAsk: { routine: string; line: string; always: string }
  resolved: Record<ActionResolution, string>
  lapsed: { paused: string; permission_removed: string; channel_not_listed: string; approver_not_allowed: string }
  withdrawn: { account_changed: string; step_stopped: string; now_reads: string }
  permissions: RawPermission[]
}
