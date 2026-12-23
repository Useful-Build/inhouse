// An action as one card stands for it. For a whole fix that is step 1's row with the state and the revision of the group:
// the sum of its steps' revisions, so any change to any step is a new revision and an answer to an older one conflicts.
// Every reader that shows, waits on or reports an action reads it here; what changes a row works on the rows themselves.
import { all, first, stmt } from '../../db/sql.ts'
import type { SqlValue } from '../../db/sql.ts'
import type { OutboxActionRow } from '../types.ts'
import { inPart, stepDone } from './sql.ts'

/** The group's state, over its steps `s` (`a`: step 1). A group between two steps is on its way out. */
const GROUP_STATE = `(SELECT CASE
    WHEN SUM(s.state = 'sending') > 0 THEN 'sending'
    WHEN SUM(s.state = 'needs_check') > 0 THEN 'needs_check'
    WHEN SUM(s.state = 'approved') = COUNT(*) THEN 'approved'
    WHEN SUM(s.state = 'approved') > 0 THEN 'sending'
    WHEN SUM(s.state = 'waiting') > 0 THEN 'waiting'
    WHEN SUM(${stepDone('s')}) = COUNT(*) THEN 'sent'
    WHEN SUM(s.state IN ('sent', 'failed')) > 0 THEN 'failed'
    ELSE a.state END
  FROM outbox_actions s WHERE s.group_id = a.id)`

const CARD_ROWS = `SELECT a.*, CASE WHEN a.group_id IS NULL THEN a.state ELSE ${GROUP_STATE} END AS card_state,
    CASE WHEN a.group_id IS NULL THEN a.rev ELSE (SELECT SUM(s.rev) FROM outbox_actions s WHERE s.group_id = a.id) END AS card_rev
  FROM outbox_actions a WHERE (a.group_id IS NULL OR a.group_step = 1)`

type CardRow = OutboxActionRow & { card_state: OutboxActionRow['state']; card_rev: number }
const asCard = ({ card_state, card_rev, ...row }: CardRow): OutboxActionRow => ({ ...row, state: card_state, rev: card_rev })

/** The card that holds this action: its own, or for any step the whole fix's. */
export async function cardRow(db: D1Database, actionId: string): Promise<OutboxActionRow | null> {
  const row = await first<CardRow>(db, stmt(`${CARD_ROWS} AND a.id = (SELECT COALESCE(group_id, id) FROM outbox_actions WHERE id = ?)`, actionId))
  return row && asCard(row)
}

/** The card a row just read is on: itself, or its whole fix's. */
export async function cardOfRow(db: D1Database, row: OutboxActionRow): Promise<OutboxActionRow> {
  if (row.group_id === null) return row
  const card = await cardRow(db, row.id)
  if (!card) throw new Error(`outbox: step ${row.id} is on no card`)
  return card
}

/** The cards `where` picks (over `c`, a card's columns with its own `state` and `rev` as `card_state` and `card_rev`), newest first. */
export async function cardRows(db: D1Database, where: readonly string[], params: readonly SqlValue[], limit: number): Promise<OutboxActionRow[]> {
  const rows = await all<CardRow>(db, stmt(
    `SELECT * FROM (${CARD_ROWS}) c ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at_ms DESC, id DESC LIMIT ?`, ...params, limit))
  return rows.map(asCard)
}

/**
 * One step's row, and what is known of it: whether it did what was approved (`done`), how many items of its batch were only
 * partly done (`parts`), and whether a person has to say what became of it (`unclear`).
 */
export interface StepRow extends OutboxActionRow { group_id: string; group_step: number; done: 0 | 1; parts: number; unclear: 0 | 1 }

const ofItems = (what: string, where: string): string => `(SELECT ${what} FROM outbox_items i WHERE i.action_id = a.id AND ${where})`
const PARTS = ofItems('COUNT(*)', inPart('i'))
/** Needs a check, and for more than being told which part of it was done. */
const UNCLEAR = `(a.state = 'needs_check' AND CASE WHEN a.kind = 'batch' THEN EXISTS ${ofItems('1', `i.state = 'needs_check' AND NOT ${inPart('i')}`)} ELSE NOT ${inPart('a')} END)`

/** The steps of these groups, in order, by group. */
export async function stepsOf(db: D1Database, groupIds: readonly string[]): Promise<Map<string, StepRow[]>> {
  const out = new Map<string, StepRow[]>()
  if (groupIds.length === 0) return out
  const rows = await all<StepRow>(db, stmt(
    `SELECT a.*, ${stepDone('a')} AS done, ${PARTS} AS parts, ${UNCLEAR} AS unclear FROM outbox_actions a WHERE a.group_id IN (SELECT value FROM json_each(?)) ORDER BY a.group_id, a.group_step`, JSON.stringify(groupIds)))
  for (const r of rows) out.set(r.group_id, [...(out.get(r.group_id) ?? []), r])
  return out
}

/** A group's steps, in order. */
export const stepsOfOne = async (db: D1Database, groupId: string): Promise<StepRow[]> => (await stepsOf(db, [groupId])).get(groupId) ?? []

/**
 * The row the send task of `actionId` works on now: the action itself, or of a whole fix the step whose turn it is (being
 * sent, or the first still approved). With none left it's the row asked for, which the send then leaves alone.
 */
export const rowToSend = (db: D1Database, actionId: string): Promise<OutboxActionRow | null> => first<OutboxActionRow>(db, stmt(
  `SELECT a.* FROM outbox_actions o JOIN outbox_actions a ON a.id = o.id OR (a.group_id = o.group_id AND a.state IN ('approved', 'sending'))
   WHERE o.id = ? ORDER BY a.state IN ('approved', 'sending') DESC, a.group_step LIMIT 1`, actionId))
