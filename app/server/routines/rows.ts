// The routines tables' rows (0200_routines.sql) and the statements more than one writer shares: a slot's insert, the
// alarm counter and the Activity line a close writes. Every slot write names its from-states (p4-w2.md section 6's
// transition table), so a state only moves forward.
import { recordActivity } from '../activity/store.ts'
import type { ActivityGuard } from '../activity/store.ts'
import type { ActivityTemplateId } from '../activity/templates.ts'
import type { FieldValues } from '../activity/fields.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { addNotice } from '../notices/store.ts'
import { runBellLink } from '../../shared/notify/links.ts'
import { hashId } from './keys.ts'

export interface RoutineRow {
  id: string
  origin: 'system' | 'team'
  kind: string
  name: string
  instruction: string
  /** What a team routine does, in one plain sentence for a person (0965); null: none written. */
  description: string | null
  prompt_ref: string | null
  days_mask: number
  hour: number
  minute: number
  /** The day's later times, `HH:MM` comma-separated (0885); null: one time a day. */
  more_times: string | null
  /** The day of the month, 1 to 28 or -1 for the last (0885); null: the weekday mask rules. */
  month_day: number | null
  /** The weekdays the later times run on (0900); null: every day the routine runs. Cleared by any schedule edit. */
  more_days_mask: number | null
  missed: 'skip' | 'catch_up'
  catch_up_within_min: number
  need: number
  enabled: number
  deleted_at_ms: number | null
  /** When a person removed the deleted routine for good (0962); null: not removed. */
  purged_at_ms: number | null
  creator_id: string
  /** Who last wrote the instruction (0904). Null only for a row written before it and not filled. */
  instruction_by: string | null
  source_chat_id: string | null
  checked_until_ms: number
  last_slot_key: string | null
  created_at_ms: number
  updated_at_ms: number
  rev: number
}

export type SlotState = 'claimed' | 'started' | 'ended' | 'lost' | 'missed' | 'skipped' | 'refused'

export interface SlotRow {
  slot_key: string
  routine_id: string
  kind: 'scheduled' | 'manual'
  local_date: string
  local_time: string | null
  tz: string
  due_at_ms: number
  deadline_ms: number
  state: SlotState
  reason: string | null
  chat_id: string
  client_key: string
  prompt_text: string
  submit_json: string
  routine_rev: number
  creator_id: string
  requested_by: string | null
  submit_failures: number
  next_attempt_ms: number
  run_id: string | null
  turn_id: string | null
  outcome: string | null
  failure: string | null
  result_text: string | null
  claimed_at_ms: number
  started_at_ms: number | null
  ended_at_ms: number | null
  /** From the start (else the claim) to the end, written by the end. */
  duration_ms: number | null
  /** The Store check's account of a stopped or partial read; NULL until it writes them. */
  failed_step: string | null
  read_areas_json: string | null
  skipped_tools_json: string | null
  /** What the Store check's rules left out (today/check.ts); NULL when it had none, or on another kind's run. */
  left_out_json: string | null
  /** A team routine's run in fixed words ("Sent 1 notice"): only for a viewer who may read the run's chat. */
  summary_text: string | null
  /** 1: a team routine's run that ended with nothing sent, drafted, asked or saved (it rings no bell). */
  quiet: 0 | 1
  /** The run's report in fixed words, written by the end for a routine whose turn answers with a structured result (the store check). */
  report_text: string | null
}

/** A new slot row's values (the tick's decision or a Run now). */
export interface NewSlot {
  slot_key: string
  routine_id: string
  kind: 'scheduled' | 'manual'
  local_date: string
  local_time: string | null
  tz: string
  due_at_ms: number
  deadline_ms: number
  state: 'claimed' | 'missed' | 'skipped'
  reason: string | null
  chat_id: string
  client_key: string
  prompt_text: string
  submit_json: string
  routine_rev: number
  creator_id: string
  requested_by: string | null
  claimed_at_ms: number
}

const SLOT_COLUMNS = [
  'slot_key', 'routine_id', 'kind', 'local_date', 'local_time', 'tz', 'due_at_ms', 'deadline_ms', 'state', 'reason',
  'chat_id', 'client_key', 'prompt_text', 'submit_json', 'routine_rev', 'creator_id', 'requested_by', 'claimed_at_ms',
] as const satisfies readonly (keyof NewSlot)[]

const values = (s: NewSlot) => SLOT_COLUMNS.map(c => s[c])

/**
 * A slot's insert, only while `gate` (an SQL condition with its params) holds; an existing key is left as it is. `ON
 * CONFLICT DO NOTHING` (no target) rather than the brief's `INSERT OR IGNORE`: it skips only a uniqueness conflict (the
 * key, or a second open Run now), while a CHECK or NOT NULL failure still aborts the batch (W4's store made the same
 * call).
 */
export function slotInsert(db: D1Database, s: NewSlot, gate: { sql: string; params: (string | number | null)[] }): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO routine_slots (${SLOT_COLUMNS.join(', ')}) SELECT ${SLOT_COLUMNS.map(() => '?').join(', ')} WHERE ${gate.sql} ON CONFLICT DO NOTHING`)
    .bind(...values(s), ...gate.params)
}

/** Records one of the tick's invariant alarms (the routines signal is red for 24 hours after). */
export const alertStatement = (db: D1Database, code: 'key_reused' | 'tz_invalid', nowMs: number): D1PreparedStatement =>
  db.prepare('INSERT INTO routine_alerts (code, last_at_ms, count) VALUES (?, ?, 1) ON CONFLICT (code) DO UPDATE SET last_at_ms = excluded.last_at_ms, count = count + 1')
    .bind(code, nowMs)

/** A slot's own Activity line (source `routine-slot`): fixed words, the run as its trace. */
export function slotLine(
  db: D1Database, l: { template: ActivityTemplateId; fields?: FieldValues; key: string; runId: string | null; atMs: number }, guard?: ActivityGuard,
): D1PreparedStatement {
  return recordActivity(db, {
    template: l.template, fields: l.fields ?? {}, atMs: l.atMs, ...(l.runId ? { trace: l.runId } : {}),
  }, { source: 'routine-slot', key: l.key }, guard)
}

/** A slot line's guard: the slot is in `state` now (a close that matched nothing writes no line). */
export const inState = (slotKey: string, state: SlotState, claimedAtMs?: number): ActivityGuard => claimedAtMs === undefined
  ? { sql: 'EXISTS (SELECT 1 FROM routine_slots WHERE slot_key = ? AND state = ?)', params: [slotKey, state] }
  : { sql: 'EXISTS (SELECT 1 FROM routine_slots WHERE slot_key = ? AND state = ? AND claimed_at_ms = ?)', params: [slotKey, state, claimedAtMs] }

/**
 * The bell notice to a team routine's maker about a run that never finished, one per slot, written only while the slot is
 * in `to` (the close it rides with took it there). None for a built-in routine (Today shows its state) and none for a
 * paused agent, which someone chose. A lost run started, so its notice opens it; the others open Routines.
 */
export async function notRunNotice(
  db: D1Database, s: Pick<SlotRow, 'slot_key' | 'routine_id' | 'creator_id' | 'chat_id'>, to: 'missed' | 'lost' | 'refused', reason: string, atMs: number,
): Promise<D1PreparedStatement[]> {
  if (s.creator_id === SYSTEM_MEMBER_ID || (to === 'refused' && reason === 'paused')) return []
  return [addNotice(db, {
    id: await hashId('rn_', `${s.slot_key}|${s.creator_id}`), audience: 'member', audienceMemberId: s.creator_id,
    template: to === 'refused' && reason === 'cap_reached' ? 'routine_over_limit' : `routine_${to}`, fields: { routine: s.routine_id }, icon: 'error',
    link: to === 'lost' ? runBellLink({ kind: 'run', routineId: s.routine_id, chatId: s.chat_id }) : { to: 'page', page: 'routines' }, atMs,
  }, inState(s.slot_key, to))]
}
