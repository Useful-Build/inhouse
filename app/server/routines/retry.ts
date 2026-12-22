// The store check's one automatic second try, for a scheduled check the model service ended (`model_unavailable`). An
// ended slot is final and its turn key allows one turn, so the second try is a slot of its own: the first slot's key plus
// `|retry`, made by the tick once it falls due, like any scheduled slot. Nothing is stored before that: whether one is
// due is read from the slots and the routine each time, so a restart loses nothing and an edit or a newer run needs no
// clean-up. The tick, its insert's guard and Today all use the one condition below.
const MIN = 60_000
const DAY = 86_400_000

/**
 * How long after the failed check ended. An outage of 25 minutes is the longest seen, and 45 leaves it room to run
 * longer. It also fits the seeded schedule: a check is worth running for 2 hours after its time (`catch_up_within_min`)
 * and the next one is at least 2.5 hours away.
 */
export const RETRY_AFTER_MS = 45 * MIN

export const retrySlotKey = (slotKey: string): string => `${slotKey}|retry`

/**
 * Due or still to come, for the routine `s.routine_id`:
 * - the routine is on and unchanged since the check was made (`rev`: any edit, switch or delete moves it);
 * - the try starts while the check is still worth running: within the routine's catch-up window from its scheduled time;
 * - no newer run took its place: a scheduled one whatever became of it (its own second try is one, which is what makes it
 *   the only one), or a Run now that is still open or gave a result. A Run now that failed too leaves it due.
 * Runs order by claim then due time: rows made in one pass share their claim time.
 */
const PENDING = `FROM routine_slots s JOIN routines r ON r.id = s.routine_id
  WHERE s.routine_id = ? AND s.local_date >= ? AND s.kind = 'scheduled' AND s.state = 'ended' AND s.failure = 'model_unavailable'
    AND s.slot_key NOT LIKE '%|retry' AND r.enabled = 1 AND r.deleted_at_ms IS NULL AND r.rev = s.routine_rev
    AND MAX(s.ended_at_ms + ${RETRY_AFTER_MS}, ?) <= s.due_at_ms + r.catch_up_within_min * ${MIN}
    AND NOT EXISTS (SELECT 1 FROM routine_slots n WHERE n.routine_id = s.routine_id AND n.local_date >= ?
      AND (n.claimed_at_ms, n.due_at_ms) > (s.claimed_at_ms, s.due_at_ms)
      AND (n.kind = 'scheduled' OR n.state IN ('claimed', 'started') OR (n.state = 'ended' AND (n.failure IS NULL OR n.failure = 'incomplete'))))`

function pendingParams(routineId: string, nowMs: number): (string | number)[] {
  // The catch-up window is at most a day; two days back covers it in every zone and keeps the read on the date index.
  const since = new Date(nowMs - 2 * DAY).toISOString().slice(0, 10)
  return [routineId, since, nowMs, since]
}

export interface PendingRetry {
  /** The slot that failed. */
  slot_key: string
  local_date: string
  local_time: string
  tz: string
  /** When the second try falls due, and the last moment it may start. */
  at_ms: number
  deadline_ms: number
}

/** The routine's second try that is due or still to come, or null. */
export const pendingRetry = (db: D1Database, routineId: string, nowMs: number): Promise<PendingRetry | null> =>
  db.prepare(
    `SELECT s.slot_key, s.local_date, s.local_time, s.tz, s.ended_at_ms + ${RETRY_AFTER_MS} AS at_ms,
        s.due_at_ms + r.catch_up_within_min * ${MIN} AS deadline_ms ${PENDING}`,
  ).bind(...pendingParams(routineId, nowMs)).first<PendingRetry>()

/** The insert's guard: a second try is still pending at the moment its slot is written. */
export const retryGate = (routineId: string, nowMs: number): { sql: string; params: (string | number)[] } =>
  ({ sql: `EXISTS (SELECT 1 ${PENDING})`, params: pendingParams(routineId, nowMs) })
