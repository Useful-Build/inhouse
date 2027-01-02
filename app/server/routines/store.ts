// A routine's writes and reads, shared by the routine tools and routes 52 to 56.
// Each write is one `rev`-guarded statement that bumps `rev`, with its audit line in the same batch (guarded on the row
// the write stamped, as the other writers do); a schedule or on/off change moves the cursor to now (no backfill). Who may
// change a routine (its creator or an active Admin) is part of the statement, so a refused write changes nothing.
import { stripFixed } from '../today/words.ts'
import { AuditArgsSchema } from '../../shared/contract/audit.ts'
import { MAX_TEAM_ROUTINES } from '../../shared/contract/keys.ts'
import type { AuditArgs, RoutineChange } from '../../shared/contract/audit.ts'
import type { RoutineRunOutcome } from '../../shared/contract/routines.ts'
import { recordActivity } from '../activity/store.ts'
import type { ActivityTemplateId } from '../activity/templates.ts'
import { SYSTEM_MEMBER_ID, writeStamp } from '../db/ids.ts'
import { revokeRoutineGrantsStmts } from '../permissions/grants.ts'
import { brandFacts, submitSettings } from './brand.ts'
import type { BrandFacts } from './brand.ts'
import { CLIENT_KEY, manualSlotKey, newRoutineId } from './keys.ts'
import { renderSlot, slotPins } from './render.ts'
import { slotInsert } from './rows.ts'
import type { StoredSchedule } from './schedule.ts'
import type { RoutineRow, SlotRow } from './rows.ts'
import { intlZone } from './slots.ts'
import { ON_TIME_MS } from './limits.ts'
import { routinesSignal } from './signal.ts'
import { CREATOR_PERSONAL } from './run-access.ts'

export interface At {
  actorId: string
  requestId: string
  nowMs: number
}

type Gate = { sql: string; params: (string | number)[] }

/** An audit line on a routine (target kind `routine`), only while `guard` holds: a write that matched no row writes none. */
function routineAudit(db: D1Database, at: At, args: AuditArgs, routineId: string, guard: Gate): D1PreparedStatement {
  const { action, ...rest } = AuditArgsSchema.parse(args)
  return db.prepare(
    `INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)
      SELECT ?, ?, ?, 'routine', ?, ?, ? WHERE ${guard.sql}`,
  ).bind(at.nowMs, at.actorId, action, routineId, JSON.stringify(rest), at.requestId, ...guard.params)
}

const stamped = (id: string, stamp: string): Gate => ({ sql: 'EXISTS (SELECT 1 FROM routines WHERE id = ? AND req_id = ?)', params: [id, stamp] })

/**
 * The routine's own grants ("Always allow for this routine") end in this write's batch, with their
 * `permission.revoked` lines, only where the write stamped the routine's row.
 */
const endRoutineGrants = (db: D1Database, id: string, stamp: string, reason: 'routine_changed' | 'routine_deleted', at: At): D1PreparedStatement[] =>
  revokeRoutineGrantsStmts(id, reason, at, { sql: 'SELECT 1 FROM routines WHERE id = ? AND req_id = ?', params: [id, stamp] })
    .map(s => db.prepare(s.sql).bind(...s.params))

/**
 * A person's Activity line for a routine write (source `routine`, fixed words, the person as `actorId`), in the write's
 * own batch and guarded like its audit line, so it commits exactly when the write changed the row.
 */
const personLine = (db: D1Database, template: ActivityTemplateId, at: At, key: string, guard?: Gate) =>
  recordActivity(db, { template, fields: {}, actorId: at.actorId, atMs: at.nowMs }, { source: 'routine', key }, guard)

/** The creator, or an active Admin, inside the statement. Params: `manageParams(at)`. */
const MAY_MANAGE = `(creator_id = ?
  OR EXISTS (SELECT 1 FROM members WHERE id = ? AND kind = 'person' AND role = 'admin' AND status = 'active'))`
const manageParams = (at: At): string[] => [at.actorId, at.actorId]

/** The row a write's `RETURNING *` gave back: no read after the commit, so a committed write never answers an error. */
function written(r: D1Result, what: string): RoutineRow {
  const row = (r.results as RoutineRow[] | undefined)?.[0]
  if (!row) throw new Error(`${what}: the write returned no row`)
  return row
}

export const readRoutine = (db: D1Database, id: string): Promise<RoutineRow | null> =>
  db.prepare('SELECT * FROM routines WHERE id = ?').bind(id).first<RoutineRow>()

export async function mayManage(db: D1Database, r: RoutineRow, at: Pick<At, 'actorId'>): Promise<boolean> {
  if (r.creator_id === at.actorId) return true
  return (await db.prepare(
    "SELECT 1 AS ok WHERE EXISTS (SELECT 1 FROM members WHERE id = ? AND kind = 'person' AND role = 'admin' AND status = 'active')",
  ).bind(at.actorId).first()) !== null
}

export type WriteOutcome = { ok: RoutineRow } | { conflict: RoutineRow } | { refused: 'not_found' | 'not_allowed' | 'routine_limit' }

/** Why a guarded write matched nothing: gone (removed for good too), a newer `rev`, or not this person's to change. */
async function whyNot(db: D1Database, id: string, ifRev: number, at: At, deleted: 'live' | 'deleted'): Promise<Exclude<WriteOutcome, { ok: RoutineRow }>> {
  const now = await readRoutine(db, id)
  // Both columns, as `allRoutines` reads them: a release from before `purged_at_ms` restores a routine without clearing it.
  const removed = now !== null && now.deleted_at_ms !== null && now.purged_at_ms !== null
  if (!now || removed || (deleted === 'live') !== (now.deleted_at_ms === null)) return { refused: 'not_found' }
  if (now.rev !== ifRev) return { conflict: now }
  return (await mayManage(db, now, at)) ? { conflict: now } : { refused: 'not_allowed' }
}

export interface NewRoutine extends StoredSchedule {
  name: string
  instruction: string
  /** What it does, in one plain sentence for a person. */
  description: string
  missed: 'skip' | 'catch_up'
  /** Whether it is saved on (`personAsking`). */
  enabled: boolean
}

/**
 * Whether the turn is a person asking in their own chat: its grant says it is the person's own message and no job's
 * step (`personAsking`, from the turn's row), and the member is a person (not the smoke service). Anything else, a
 * grant without the flag included, reads as not.
 */
export async function personAsking(db: D1Database, scope: { memberId: string; personAsking?: true }): Promise<boolean> {
  if (scope.personAsking !== true) return false
  const kind = await db.prepare('SELECT kind FROM members WHERE id = ?').bind(scope.memberId).first<string>('kind')
  return kind === 'person'
}

const LIVE_TEAM_COUNT = "SELECT COUNT(*) AS n FROM routines WHERE origin = 'team' AND deleted_at_ms IS NULL"

/**
 * A team routine, saved on when the person asked for it in their own message (asking is their yes; its card turns it
 * off), else off. Its cursor starts at now, so no time already past runs, catch-up or not. Refused at the cap: the
 * count is part of the insert's statement, so two creates at once can't both take the last slot, and its lines are
 * guarded on it. `tz`: the brand's zone, read before the write, so a caller answers the next run with no read after the
 * commit.
 */
export async function createRoutine(db: D1Database, n: NewRoutine, at: At, sourceChatId: string | null): Promise<{ ok: RoutineRow; tz: BrandFacts['tz'] } | { refused: 'routine_limit' }> {
  const brand = await brandFacts(db)
  const id = newRoutineId()
  const stamp = writeStamp(at.requestId)
  const [made] = await db.batch([
    db.prepare(
      `INSERT INTO routines (id, origin, kind, name, instruction, description, prompt_ref, days_mask, hour, minute, more_times, month_day, missed, need, enabled,
          creator_id, instruction_by, source_chat_id, checked_until_ms, created_at_ms, updated_at_ms, rev, req_id)
        SELECT ?, 'team', 'agent', ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 1, ?
        WHERE (${LIVE_TEAM_COUNT}) < ? RETURNING *`,
    ).bind(id, n.name, n.instruction, n.description, n.days_mask, n.hour, n.minute, n.more_times, n.month_day, n.missed, n.enabled ? 1 : 0, at.actorId, at.actorId, sourceChatId, at.nowMs, at.nowMs, at.nowMs, stamp, MAX_TEAM_ROUTINES),
    routineAudit(db, at, { action: 'routine.created', routineId: id }, id, stamped(id, stamp)),
    personLine(db, 'routine_made', at, `${id}|created`, stamped(id, stamp)),
  ])
  if (made.meta.changes === 0) return { refused: 'routine_limit' }
  return { ok: written(made, 'createRoutine'), tz: brand.tz }
}

export interface RoutinePatch extends Partial<StoredSchedule> {
  instruction?: string
  description?: string
  missed?: 'skip' | 'catch_up'
  enabled?: boolean
}

/** `grantsEnded`: how many of the routine's own grants ("Always allow for this routine") the edit ended. */
export type UpdateOutcome = Exclude<WriteOutcome, { ok: RoutineRow }> | { ok: RoutineRow; grantsEnded: number } | { refused: 'system_instruction' }

/**
 * An edit by the creator or an Admin, against `ifRev`. `routine.updated` names what changed besides on/off; a change of
 * on/off is its own `routine.enabled` line. An edit that changes nothing writes nothing. A system routine
 * runs its `prompt_ref`, never its instruction, and has a fixed description, so either for one is refused; its schedule,
 * missed-run rule and switch stay editable. A new instruction with no description clears the old one: it may no longer be
 * what the routine does.
 */
export async function updateRoutine(db: D1Database, id: string, ifRev: number, p: RoutinePatch, at: At): Promise<UpdateOutcome> {
  const r = await readRoutine(db, id)
  if (!r || r.deleted_at_ms !== null) return { refused: 'not_found' }
  if (r.origin === 'system' && (p.instruction !== undefined || p.description !== undefined)) return { refused: 'system_instruction' }
  const next = {
    instruction: p.instruction ?? r.instruction,
    description: p.description ?? (p.instruction !== undefined && p.instruction !== r.instruction ? null : r.description),
    days_mask: p.days_mask ?? r.days_mask, hour: p.hour ?? r.hour,
    minute: p.minute ?? r.minute, more_times: p.more_times === undefined ? r.more_times : p.more_times,
    month_day: p.month_day === undefined ? r.month_day : p.month_day, missed: p.missed ?? r.missed, enabled: p.enabled === undefined ? r.enabled : p.enabled ? 1 : 0,
  }
  const changed: RoutineChange[] = []
  if (next.instruction !== r.instruction) changed.push('instruction')
  if (next.description !== r.description) changed.push('description')
  if (next.days_mask !== r.days_mask || next.hour !== r.hour || next.minute !== r.minute || next.more_times !== r.more_times || next.month_day !== r.month_day) changed.push('schedule')
  if (next.missed !== r.missed) changed.push('missed')
  const enabledChanged = next.enabled !== r.enabled
  if (changed.length === 0 && !enabledChanged) {
    if (r.rev !== ifRev) return { conflict: r }
    return (await mayManage(db, r, at)) ? { ok: r, grantsEnded: 0 } : { refused: 'not_allowed' }
  }
  const stamp = writeStamp(at.requestId)
  // A schedule edit ends the later times' own days (0900's `more_days_mask`): the page and the agent edit times and days
  // only, so the edited schedule is the whole schedule.
  const scheduleChanged = changed.includes('schedule') ? 1 : 0
  const resetCursor = changed.includes('schedule') || enabledChanged ? 1 : 0
  // Whoever writes the instruction becomes its writer: the routine uses its creator's personal connections only while
  // the creator wrote what it runs (`acting.ts`).
  const instructionChanged = changed.includes('instruction') ? 1 : 0
  const stmts = [
    db.prepare(
      `UPDATE routines SET instruction = ?, description = ?, days_mask = ?, hour = ?, minute = ?, more_times = ?, month_day = ?, missed = ?, enabled = ?,
          more_days_mask = CASE WHEN ? = 1 THEN NULL ELSE more_days_mask END,
          instruction_by = CASE WHEN ? = 1 THEN ? ELSE instruction_by END,
          checked_until_ms = CASE WHEN ? = 1 THEN ? ELSE checked_until_ms END, updated_at_ms = ?, rev = rev + 1, req_id = ?
        WHERE id = ? AND rev = ? AND deleted_at_ms IS NULL AND ${MAY_MANAGE} RETURNING *`,
    ).bind(next.instruction, next.description, next.days_mask, next.hour, next.minute, next.more_times, next.month_day, next.missed, next.enabled, scheduleChanged, instructionChanged, at.actorId, resetCursor, at.nowMs, at.nowMs, stamp, id, ifRev, ...manageParams(at)),
  ]
  if (changed.length > 0) stmts.push(routineAudit(db, at, { action: 'routine.updated', routineId: id, changed }, id, stamped(id, stamp)))
  // A new instruction ends every grant made for the old one.
  // The revoke's own UPDATE is the first of its statements: its count is how many grants the edit ended.
  const revokeAt = changed.includes('instruction') ? stmts.length : -1
  if (changed.includes('instruction')) stmts.push(...endRoutineGrants(db, id, stamp, 'routine_changed', at))
  if (enabledChanged) stmts.push(routineAudit(db, at, { action: 'routine.enabled', routineId: id, on: next.enabled === 1 }, id, stamped(id, stamp)))
  // A write that only switched the routine says so in Activity.
  const switched = changed.length > 0 ? '' : next.enabled === 1 ? '|resumed' : '|paused'
  stmts.push(personLine(db, 'routine_changed', at, `${id}|rev${ifRev + 1}${switched}`, stamped(id, stamp)))
  const results = await db.batch(stmts)
  const res = results[0]!
  if (res.meta.changes === 0) return whyNot(db, id, ifRev, at, 'live')
  return { ok: written(res, 'updateRoutine'), grantsEnded: revokeAt < 0 ? 0 : results[revokeAt]!.meta.changes }
}

/**
 * A soft delete by the creator or an Admin, against `ifRev` (Undo is route 56's restore). It clears `purged_at_ms`: a
 * release from before the column restores a removed routine with the mark still on, which would keep this delete off the
 * deleted list.
 */
export async function deleteRoutine(db: D1Database, id: string, ifRev: number, at: At): Promise<WriteOutcome> {
  const stamp = writeStamp(at.requestId)
  const [res] = await db.batch([
    db.prepare(
      `UPDATE routines SET deleted_at_ms = ?, purged_at_ms = NULL, updated_at_ms = ?, rev = rev + 1, req_id = ?
        WHERE id = ? AND rev = ? AND deleted_at_ms IS NULL AND ${MAY_MANAGE} RETURNING *`,
    ).bind(at.nowMs, at.nowMs, stamp, id, ifRev, ...manageParams(at)),
    routineAudit(db, at, { action: 'routine.deleted', routineId: id }, id, stamped(id, stamp)),
    personLine(db, 'routine_deleted', at, `${id}|rev${ifRev + 1}`, stamped(id, stamp)),
    // A deleted routine's grants end; a restore brings none back.
    ...endRoutineGrants(db, id, stamp, 'routine_deleted', at),
  ])
  if (res.meta.changes === 0) return whyNot(db, id, ifRev, at, 'live')
  return { ok: written(res, 'deleteRoutine') }
}

/**
 * Undo of a delete (route 56) by the creator or an Admin, against `ifRev`: back with its cursor at now (no backfill). A
 * team routine is refused at the cap, counted in the statement as `createRoutine` does; a system one isn't.
 */
export async function restoreRoutine(db: D1Database, id: string, ifRev: number, at: At): Promise<WriteOutcome> {
  const stamp = writeStamp(at.requestId)
  const [res] = await db.batch([
    db.prepare(
      `UPDATE routines SET deleted_at_ms = NULL, checked_until_ms = ?, updated_at_ms = ?, rev = rev + 1, req_id = ?
        WHERE id = ? AND rev = ? AND deleted_at_ms IS NOT NULL AND purged_at_ms IS NULL AND ${MAY_MANAGE}
          AND (origin = 'system' OR (${LIVE_TEAM_COUNT}) < ?) RETURNING *`,
    ).bind(at.nowMs, at.nowMs, stamp, id, ifRev, ...manageParams(at), MAX_TEAM_ROUTINES),
    routineAudit(db, at, { action: 'routine.restored', routineId: id }, id, stamped(id, stamp)),
    personLine(db, 'routine_restored', at, `${id}|rev${ifRev + 1}`, stamped(id, stamp)),
  ])
  if (res.meta.changes === 0) {
    const o = await whyNot(db, id, ifRev, at, 'deleted')
    // Still deleted, at this rev and this person's to restore (whyNot answers `conflict` at the same rev only then), yet
    // not restored: the cap is the only clause left, so no second count (which could race the statement's).
    if ('conflict' in o && o.conflict.rev === ifRev && o.conflict.origin === 'team') return { refused: 'routine_limit' }
    return o
  }
  return { ok: written(res, 'restoreRoutine') }
}

/**
 * A deleted team routine removed for good (route 194) by the creator or an Admin, against `ifRev`: it leaves the deleted
 * list and can't be restored. Its row stays, so its runs, traces and Activity lines still read. A system routine is
 * refused: nothing but its Restore brings one back.
 */
export async function purgeRoutine(db: D1Database, id: string, ifRev: number, at: At): Promise<WriteOutcome> {
  const stamp = writeStamp(at.requestId)
  const [res] = await db.batch([
    db.prepare(
      `UPDATE routines SET purged_at_ms = ?, updated_at_ms = ?, rev = rev + 1, req_id = ?
        WHERE id = ? AND rev = ? AND deleted_at_ms IS NOT NULL AND purged_at_ms IS NULL AND origin <> 'system' AND ${MAY_MANAGE} RETURNING *`,
    ).bind(at.nowMs, at.nowMs, stamp, id, ifRev, ...manageParams(at)),
    routineAudit(db, at, { action: 'routine.purged', routineId: id }, id, stamped(id, stamp)),
    personLine(db, 'routine_purged', at, `${id}|rev${ifRev + 1}`, stamped(id, stamp)),
  ])
  if (res.meta.changes === 0) {
    const o = await whyNot(db, id, ifRev, at, 'deleted')
    return 'conflict' in o && o.conflict.origin === 'system' ? { refused: 'not_allowed' } : o
  }
  return { ok: written(res, 'purgeRoutine') }
}

export type RunNowOutcome =
  | { ok: SlotRow }
  | { conflict: SlotRow }
  | { refused: 'not_found' | 'unavailable' }
  | { refused: 'settings'; code: string; reason?: string }

/**
 * Run now (route 54 and `routine_run_now`): never submits itself. One `claimed` manual row (key
 * `now|<id>|<clientKey>`, due now, 10 minutes to start), then the caller pokes the tick, which submits it like any slot.
 * The same `clientKey` again answers the same row; another open Run now of the routine answers it as a conflict
 * (`run_open`). A disabled routine may run; a deleted one is not found.
 */
export async function runNow(db: D1Database, routineId: string, clientKey: string, at: At): Promise<RunNowOutcome> {
  if (!CLIENT_KEY.test(clientKey)) throw new Error('runNow: a client key is 8 to 64 of A-Z a-z 0-9 _ -')
  const key = manualSlotKey(routineId, clientKey)
  const existing = await db.prepare('SELECT * FROM routine_slots WHERE slot_key = ?').bind(key).first<SlotRow>()
  if (existing) return { ok: existing }
  const r = await readRoutine(db, routineId)
  if (!r || r.deleted_at_ms !== null) return { refused: 'not_found' }
  const brand = await brandFacts(db)
  if (typeof brand.tz !== 'string') return { refused: 'unavailable' }
  const settings = await submitSettings(db, r.origin)
  if ('refused' in settings) return { refused: 'settings', code: settings.refused.code, ...(settings.refused.reason ? { reason: settings.refused.reason } : {}) }
  const slot = await renderSlot(r, settings, {
    slot_key: key, kind: 'manual', local_date: intlZone(brand.tz)(at.nowMs).date, local_time: null, tz: brand.tz,
    due_at_ms: at.nowMs, deadline_ms: at.nowMs + ON_TIME_MS, state: 'claimed', reason: null, requested_by: at.actorId, claimed_at_ms: at.nowMs,
  }, await slotPins(db, r.kind))
  await db.batch([
    slotInsert(db, slot, { sql: 'EXISTS (SELECT 1 FROM routines WHERE id = ? AND deleted_at_ms IS NULL)', params: [routineId] }),
    routineAudit(db, at, { action: 'routine.run_now', routineId, slotKey: key }, routineId, {
      sql: 'EXISTS (SELECT 1 FROM routine_slots WHERE slot_key = ? AND claimed_at_ms = ? AND requested_by = ?)', params: [key, at.nowMs, at.actorId],
    }),
  ])
  const made = await db.prepare('SELECT * FROM routine_slots WHERE slot_key = ?').bind(key).first<SlotRow>()
  if (made) return { ok: made }
  const open = await db.prepare(
    "SELECT * FROM routine_slots WHERE routine_id = ? AND kind = 'manual' AND state IN ('claimed', 'started')",
  ).bind(routineId).first<SlotRow>()
  return open ? { conflict: open } : { refused: 'not_found' }
}

/**
 * A slot's result in plain words, for people who run a brand: its `result_text` (the agent's summary), else how it went.
 * Never a failure or refusal code (DESIGN.md, "Who it's for").
 */
export function resultWords(s: Pick<SlotRow, 'state' | 'result_text' | 'failure' | 'outcome' | 'reason'>): string {
  // A morning check's tail of normaliser counts (`(fixed: 2 cut)`) is for the eval runner, never for a person.
  if (s.result_text) return stripFixed(s.result_text)
  switch (s.state) {
    case 'claimed': case 'started': return "It's running"
    case 'ended':
      if (s.failure === 'no_limit') return 'No monthly spending limit is set'
      if (s.failure) return 'It stopped before it finished'
      return s.outcome === 'done' ? 'It finished' : 'It was stopped before it finished'
    case 'lost': return 'It stopped before it finished'
    case 'missed': return 'It missed its time'
    // `stage`: only a row from before the stage was retired; no slot is skipped for the stage any more. Its words name no stage.
    case 'skipped': return s.reason === 'disabled' ? 'It was off at its time' : s.reason === 'stage' ? "It wasn't available yet" : 'It was skipped'
    case 'refused': return s.reason === 'paused' ? 'Your Inhouse agent was paused' : s.reason === 'cap_reached' ? 'The spending limit was reached' : "It couldn't start"
  }
}

const STOPPED_ON_PURPOSE = new Set(['stopped', 'interrupted', 'cancelled'])

/** A slot's outcome in the panel's closed list (`RoutineRunOutcome`). */
export function runOutcome(s: Pick<SlotRow, 'state' | 'failure' | 'outcome' | 'reason'>): RoutineRunOutcome {
  switch (s.state) {
    case 'claimed': case 'started': return 'running'
    // A run someone stopped on purpose (stopped, interrupted or cancelled, with no failure) is neutral, not a warning.
    case 'ended': return s.failure !== null ? 'failed' : s.outcome === 'done' ? 'done' : STOPPED_ON_PURPOSE.has(s.outcome ?? '') ? 'skipped' : 'failed'
    case 'lost': return 'failed'
    case 'missed': case 'skipped': return 'skipped'
    case 'refused': return s.reason === 'paused' ? 'skipped' : 'failed'
  }
}

/**
 * The fields of a slot route 86 reads, whether its report is the creator's alone (`CREATOR_PERSONAL`), the creator's
 * name (null for a former member), and who an open question of the run waits on (`ask_of`: a member id or `admins`,
 * with that member's name), never the question itself.
 */
export type RunSlot = Pick<SlotRow, 'kind' | 'state' | 'reason' | 'due_at_ms' | 'started_at_ms' | 'run_id' | 'outcome' | 'failure' | 'result_text' | 'creator_id' | 'chat_id' | 'turn_id'
  | 'summary_text' | 'duration_ms' | 'quiet'>
  & { creator_personal: 0 | 1; creator_name: string | null; ask_of: string | null; ask_name: string | null }

/** A member's name, null for one who has none any more (pseudonymised) or no row. SQL over a member id expression. */
const memberName = (id: string) => `(SELECT m.name FROM members m WHERE m.id = ${id} AND m.pseudonymised_at_ms IS NULL)`
/** Who the newest open question in a slot `s`'s chat is asked of. Selects `asked_of` only: never its words. */
const OPEN_ASK = "(SELECT q.asked_of FROM questions q WHERE q.chat_id = s.chat_id AND q.state = 'open' ORDER BY q.created_at_ms DESC LIMIT 1)"

/**
 * Route 86's read: a routine's own slots, newest first (`(local_date, claimed_at_ms)`, as 0200 orders them), at most
 * `limit`. Null when the routine isn't this brand's or is deleted (each brand has its own D1, so another brand's id names
 * nothing here).
 */
export async function routineRuns(db: D1Database, id: string, limit: number): Promise<RunSlot[] | null> {
  // One batch, so the routine and its slots are read at the same moment.
  const [routine, slots] = await db.batch<RunSlot | { ok: number }>([
    db.prepare('SELECT 1 AS ok FROM routines WHERE id = ? AND deleted_at_ms IS NULL').bind(id),
    db.prepare(
      `SELECT kind, state, reason, due_at_ms, started_at_ms, run_id, outcome, failure, result_text, creator_id, chat_id, turn_id, summary_text,
              duration_ms, quiet, ${CREATOR_PERSONAL} AS creator_personal, ${memberName('s.creator_id')} AS creator_name,
              CASE WHEN s.turn_id IS NULL THEN NULL ELSE ${OPEN_ASK} END AS ask_of, ${memberName(OPEN_ASK)} AS ask_name FROM routine_slots s
        WHERE routine_id = ? ORDER BY local_date DESC, claimed_at_ms DESC, slot_key DESC LIMIT ?`,
    ).bind(id, limit),
  ])
  if (routine.results.length === 0) return null
  return slots.results as RunSlot[]
}

export interface ListedRoutine extends RoutineRow {
  /** The newest ended slot's fields (`last_slot_key`), when it's still there. */
  last_state: SlotRow['state'] | null
  last_ended_at_ms: number | null
  last_result_text: string | null
  last_failure: string | null
  last_outcome: string | null
  last_reason: string | null
  /** For whether a viewer may read the last run (route 52's `last.summary`, as route 86's `chatId`). */
  last_summary_text: string | null
  last_turn_id: string | null
  last_creator_id: string | null
  last_creator_personal: 0 | 1 | null
  /** The last ended run's open question's target and name, if one is open. */
  last_ask_of: string | null
  last_ask_name: string | null
  /** The last ended run's allowed `PreToolUse` tool calls, distinct in call order, as a JSON array. */
  last_tools_json: string | null
  /** Whether the last ended run's chat holds a Slack post action from the routine. */
  last_slack_post: 0 | 1
  /** The creator's name, null for a former member (`EXTRA_COLUMNS`). */
  creator_name: string | null
  /** Whether the creator holds a personal connection now (`CREATOR_PERSONAL`, for the routine). */
  creator_personal_now: 0 | 1
  /** The names of the creator's own live connections, a JSON array. */
  personal_tools_json: string
  /** The live connections' slugs, a JSON array, for naming the tools a run called. */
  connection_slugs_json: string
  /** Whether a run of it ever drafted an action for approval. */
  drafted: 0 | 1
  /** Its newest run that never finished, when it is newer than the last ended slot, as JSON (`notRunOf`). */
  not_run_json: string | null
}

/** A run that never finished: when it started (else was due), and how its slot closed. */
export type NotRun = Pick<SlotRow, 'state' | 'reason'> & { at_ms: number }
/** A listed routine's newest run, when that one never finished. */
export const notRunOf = (r: Pick<ListedRoutine, 'not_run_json'>): { atMs: number; result: string } | null => {
  if (r.not_run_json === null) return null
  const n = JSON.parse(r.not_run_json) as NotRun
  return { atMs: n.at_ms, result: resultWords({ state: n.state, reason: n.reason, result_text: null, failure: null, outcome: null }) }
}


/** The last ended run's called tools, distinct in call order, by its chat (`s.chat_id`). */
const LAST_TOOLS = `(SELECT COALESCE(json_group_array(tool), '[]') FROM (
    SELECT tc.tool FROM tool_calls tc WHERE s.chat_id IS NOT NULL AND tc.chat_id = s.chat_id
      AND tc.hook = 'PreToolUse' AND tc.decision = 'allow' GROUP BY tc.tool ORDER BY MIN(tc.n), tc.tool))`

/** The last ended slot's columns (`s`) as `ListedRoutine` names them. */
const LAST_COLUMNS = `s.state AS last_state, s.ended_at_ms AS last_ended_at_ms, s.result_text AS last_result_text, s.failure AS last_failure,
    s.outcome AS last_outcome, s.reason AS last_reason, s.summary_text AS last_summary_text, s.turn_id AS last_turn_id,
    s.creator_id AS last_creator_id, CASE WHEN s.slot_key IS NULL THEN NULL ELSE ${CREATOR_PERSONAL} END AS last_creator_personal,
    CASE WHEN s.turn_id IS NULL THEN NULL ELSE ${OPEN_ASK} END AS last_ask_of, ${memberName(OPEN_ASK)} AS last_ask_name,
    CASE WHEN s.slot_key IS NULL THEN NULL ELSE ${LAST_TOOLS} END AS last_tools_json,
    CASE WHEN s.chat_id IS NOT NULL AND EXISTS (SELECT 1 FROM outbox_actions o WHERE o.chat_id = s.chat_id AND o.origin = 'routine' AND o.operation = 'slack.channel.post') THEN 1 ELSE 0 END AS last_slack_post`

/**
 * A routine `r`'s own facts as the page shows them: its creator's name, whether the creator holds a personal connection
 * (as `CREATOR_PERSONAL` reads a slot's, so the routine's line agrees with its runs) and the names of their own live
 * connections, whether a run of it drafted an action (a routine card sits in its run's chat), and its newest run that
 * was missed, refused or lost since the last one that ended.
 */
const EXTRA_COLUMNS = `${memberName('r.creator_id')} AS creator_name,
    CASE WHEN r.creator_id <> '${SYSTEM_MEMBER_ID}' AND EXISTS (SELECT 1 FROM tool_connections t WHERE t.owner = r.creator_id OR t.owner_known = 0) THEN 1 ELSE 0 END AS creator_personal_now,
    (SELECT json_group_array(name) FROM (SELECT t.name FROM tool_connections t WHERE t.owner = r.creator_id AND t.removed IS NULL ORDER BY t.name)) AS personal_tools_json,
    COALESCE((SELECT json_group_array(slug) FROM tool_connections WHERE removed IS NULL), '[]') AS connection_slugs_json,
    CASE WHEN EXISTS (SELECT 1 FROM routine_slots d JOIN outbox_actions o ON o.chat_id = d.chat_id AND o.origin = 'routine' WHERE d.routine_id = r.id) THEN 1 ELSE 0 END AS drafted,
    (SELECT json_object('state', n.state, 'reason', n.reason, 'at_ms', COALESCE(n.started_at_ms, n.due_at_ms)) FROM routine_slots n
      WHERE n.routine_id = r.id AND n.state IN ('missed', 'refused', 'lost')
        AND NOT EXISTS (SELECT 1 FROM routine_slots l WHERE l.slot_key = r.last_slot_key AND (l.local_date, l.claimed_at_ms) >= (n.local_date, n.claimed_at_ms))
      ORDER BY n.local_date DESC, n.claimed_at_ms DESC, n.slot_key DESC LIMIT 1) AS not_run_json`

/** Routines not deleted, newest first, `limit` a page after `after` (`created_at_ms`, `id`). */
export async function listRoutines(db: D1Database, after: { ms: number; id: string } | null, limit: number): Promise<ListedRoutine[]> {
  const page = after === null ? '' : 'AND (r.created_at_ms, r.id) < (?, ?)'
  const params = after === null ? [limit] : [after.ms, after.id, limit]
  return (await db.prepare(
    `SELECT r.*, ${LAST_COLUMNS}, ${EXTRA_COLUMNS}
      FROM routines r LEFT JOIN routine_slots s ON s.slot_key = r.last_slot_key
      WHERE r.deleted_at_ms IS NULL ${page} ORDER BY r.created_at_ms DESC, r.id DESC LIMIT ?`,
  ).bind(...params).all<ListedRoutine>()).results
}

/** How long a deleted routine is listed for Restore. Its row stays after that: its runs, traces and Activity lines join on it. */
export const DELETED_LISTED_MS = 30 * 24 * 60 * 60_000

/**
 * Route 52's read: every routine, newest first. The deleted ones (to restore) are Inhouse's own, however long ago (nothing
 * else can bring one back), then the team's of the last 30 days; 50 at most. `purged`: the ids of the ones removed for
 * good, so a task's card for one still says it's deleted.
 */
export async function allRoutines(db: D1Database, nowMs: number): Promise<{ live: ListedRoutine[]; deleted: ListedRoutine[]; purged: string[] }> {
  const select = `SELECT r.*, ${LAST_COLUMNS}, ${EXTRA_COLUMNS} FROM routines r LEFT JOIN routine_slots s ON s.slot_key = r.last_slot_key`
  const [live, deleted, purged] = await db.batch<ListedRoutine>([
    db.prepare(`${select} WHERE r.deleted_at_ms IS NULL ORDER BY r.created_at_ms DESC, r.id DESC`),
    db.prepare(`${select} WHERE r.deleted_at_ms IS NOT NULL AND r.purged_at_ms IS NULL AND (r.origin = 'system' OR r.deleted_at_ms > ?) ORDER BY r.origin = 'system' DESC, r.deleted_at_ms DESC, r.id DESC LIMIT 50`).bind(nowMs - DELETED_LISTED_MS),
    // Still deleted: a release from before the column restores one without clearing it, and that routine runs.
    db.prepare('SELECT id FROM routines WHERE deleted_at_ms IS NOT NULL AND purged_at_ms IS NOT NULL'),
  ])
  return { live: live.results, deleted: deleted.results, purged: purged.results.map(r => r.id) }
}

/**
 * The routine run a run or turn id is, when it is one: its slot names it and its chat is the routine principal's (route 33).
 * The creator, the routine's name and when the run started. Null for any other id.
 */
export async function routineRunOf(db: D1Database, id: string): Promise<{ creatorId: string; name: string; atMs: number } | null> {
  return db.prepare(
    `SELECT s.creator_id AS creatorId, r.name AS name, COALESCE(s.started_at_ms, s.claimed_at_ms) AS atMs
       FROM routine_slots s JOIN chats c ON c.id = s.chat_id JOIN routines r ON r.id = s.routine_id
      WHERE c.owner_id = 'm_system' AND (s.run_id = ? OR s.turn_id = ?) LIMIT 1`,
  ).bind(id, id).first<{ creatorId: string; name: string; atMs: number }>()
}

/**
 * Who may read a routine run's trace (one door): a person's routine's run, its creator only; a system routine's run
 * (created by the routine principal, so its chat holds no person's words), an Admin. Route 33 and route 86's Steps
 * link both follow it.
 */
export const mayReadRoutineTrace = (creatorId: string, reader: { memberId: string; admin: boolean }): boolean =>
  creatorId === SYSTEM_MEMBER_ID ? reader.admin : creatorId === reader.memberId

type LastFields = Pick<ListedRoutine, 'last_state' | 'last_ended_at_ms' | 'last_result_text' | 'last_failure' | 'last_outcome' | 'last_reason'
  | 'last_summary_text' | 'last_turn_id' | 'last_creator_id' | 'last_creator_personal' | 'last_ask_of' | 'last_ask_name' | 'last_tools_json' | 'last_slack_post'>
type ExtraFields = Pick<ListedRoutine, 'creator_name' | 'creator_personal_now' | 'personal_tools_json' | 'connection_slugs_json' | 'drafted' | 'not_run_json'>
const NO_LAST: LastFields = {
  last_state: null, last_ended_at_ms: null, last_result_text: null, last_failure: null, last_outcome: null, last_reason: null,
  last_summary_text: null, last_turn_id: null, last_creator_id: null, last_creator_personal: null,
  last_ask_of: null, last_ask_name: null, last_tools_json: null, last_slack_post: 0,
}

/** A routine's last ended slot's fields, read before a write so its answer carries `last` with no read after the commit. */
async function lastOf(db: D1Database, id: string): Promise<LastFields> {
  return (await db.prepare(
    `SELECT ${LAST_COLUMNS} FROM routines r JOIN routine_slots s ON s.slot_key = r.last_slot_key WHERE r.id = ?`,
  ).bind(id).first<LastFields>()) ?? NO_LAST
}

/** A routine's `EXTRA_COLUMNS`, read before a write as `lastOf` is (a missing routine reads as a former member's, with nothing drafted). */
async function extrasOf(db: D1Database, id: string): Promise<ExtraFields> {
  return (await db.prepare(`SELECT ${EXTRA_COLUMNS} FROM routines r WHERE r.id = ?`).bind(id).first<ExtraFields>())
    ?? { creator_name: null, creator_personal_now: 0, personal_tools_json: '[]', connection_slugs_json: '[]', drafted: 0, not_run_json: null }
}

export type ListedOutcome = { ok: ListedRoutine } | { conflict: ListedRoutine } | { refused: 'not_found' | 'not_allowed' | 'routine_limit' }

/**
 * A route write with its routine's `last` and its `EXTRA_COLUMNS` (switching, deleting or restoring changes neither which
 * slot ended last nor who made it).
 */
async function withLast(db: D1Database, id: string, write: () => Promise<WriteOutcome>): Promise<ListedOutcome> {
  const [last, extras] = await Promise.all([lastOf(db, id), extrasOf(db, id)])
  const o = await write()
  if ('ok' in o) return { ok: { ...o.ok, ...last, ...extras } }
  if ('conflict' in o) return { conflict: { ...o.conflict, ...last, ...extras } }
  return o
}

/** The routines slot of the D1 stores (server/db/stores.ts): data in, data out, for routes 33, 52 to 56, 68 and 194 and the signal. */
export function routineStore({ db }: { db: D1Database }) {
  return {
    signal: (nowMs: number) => routinesSignal(db, nowMs),
    list: (nowMs: number) => allRoutines(db, nowMs),
    /** The brand's zone (or why it can't be used), for the routines' `next`. */
    zone: async () => (await brandFacts(db)).tz,
    setEnabled: (id: string, on: boolean, ifRev: number, at: At) => withLast(db, id, async () => {
      const o = await updateRoutine(db, id, ifRev, { enabled: on }, at)
      if ('refused' in o && o.refused === 'system_instruction') throw new Error('setEnabled: refused an instruction it never sent')
      return o
    }),
    runNow: (id: string, clientKey: string, at: At) => runNow(db, id, clientKey, at),
    remove: (id: string, ifRev: number, at: At) => withLast(db, id, () => deleteRoutine(db, id, ifRev, at)),
    restore: (id: string, ifRev: number, at: At) => withLast(db, id, () => restoreRoutine(db, id, ifRev, at)),
    purge: (id: string, ifRev: number, at: At) => withLast(db, id, () => purgeRoutine(db, id, ifRev, at)),
    routineRunOf: (id: string) => routineRunOf(db, id),
    runs: (id: string, limit: number) => routineRuns(db, id, limit),
    runOfChat: (id: string, chatId: string, viewerId: string) => runOfChat(db, id, chatId, viewerId),
  }
}
export type RoutineStore = ReturnType<typeof routineStore>

/** The run whose chat route 175 reads: its routine's kind, name and whether it's deleted, and what its report is read from. */
export type ChatRun = Pick<SlotRow, 'state' | 'run_id' | 'turn_id' | 'started_at_ms' | 'ended_at_ms' | 'claimed_at_ms' | 'report_text' | 'result_text' | 'failure' | 'failed_step'>
  & { routine_kind: string; routine_name: string; routine_deleted_at_ms: number | null }

/**
 * The run of routine `id` (deleted or removed for good too: its past runs stay) that started in chat `chatId` and that `viewerId` may read, else null: route 175
 * reads only such a chat. The chat itself is the system member's (tick.ts makes it), never a person's. Anyone but the
 * creator reads it only while the creator holds no personal connection (`CREATOR_PERSONAL`), Admins included.
 */
export async function runOfChat(db: D1Database, id: string, chatId: string, viewerId: string): Promise<ChatRun | null> {
  return db.prepare(
    `SELECT s.state, s.run_id, s.turn_id, s.started_at_ms, s.ended_at_ms, s.claimed_at_ms, s.report_text, s.result_text, s.failure, s.failed_step,
        r.kind AS routine_kind, r.name AS routine_name, r.deleted_at_ms AS routine_deleted_at_ms
      FROM routine_slots s JOIN routines r ON r.id = s.routine_id
      WHERE s.routine_id = ? AND s.chat_id = ? AND s.turn_id IS NOT NULL
        AND (s.creator_id = ? OR NOT ${CREATOR_PERSONAL}) LIMIT 1`,
  ).bind(id, chatId, viewerId).first<ChatRun>()
}
