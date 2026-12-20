// The routines signal (p4-w2.md section 11, Opus F4): red when routines stop deciding, a system routine missed its time,
// a routine is failing, a claimed row outlived its deadline, or an invariant alarm fired, in the last 24 hours. A routine
// is failing when a failure under 24 hours old is its latest finished run, or it has 2 or more such failures: one
// failure a later run already recovered from stays green. A run that ended with a valid result is no failure here, even
// one that couldn't read a tool (`incomplete`): the signal says whether routines run, and a tool's own refusal or a
// login that ended is the brand's data, which Today and the bell already show, never a sign of a broken build. The
// detail names counts only. No rule reads `started` slots: one may wait on a question for days (section 6b).
import type { Signal, SignalResult } from '../ops/signals/types.ts'
import { BACKSTOP_MS } from './limits.ts'

const DAY = 86_400_000
/** A routine whose cursor lags `now` by more than this means the heartbeat stopped, or its pass throws. */
export const LAG_MS = 15 * 60_000

export async function routinesSignal(db: D1Database, nowMs: number): Promise<SignalResult> {
  const since = nowMs - DAY
  const r = await db.prepare(
    `WITH failed AS (
        SELECT routine_id, claimed_at_ms, due_at_ms, slot_key FROM routine_slots WHERE
          -- W3's quiet case: a brand with no store connected ends every check not_connected; that isn't a failure here,
          -- and neither is a run that saved its result but couldn't read part of it (incomplete).
          (state = 'ended' AND failure IS NOT NULL AND failure NOT IN ('not_connected', 'incomplete') AND ended_at_ms >= ?)
          -- A backstop close happens 8 days after the start: counted from then, so it turns the signal red when it closes.
          OR (state = 'lost' AND reason = 'timeout' AND started_at_ms + ? >= ?)
          OR (((state = 'lost' AND reason IS NOT 'timeout') OR (state = 'refused' AND reason = 'internal')) AND claimed_at_ms >= ?)),
      -- Per routine: its recent failures, and whether one of them has no success claimed after it (the latest finished
      -- run failed). Runs order by claim time; due time and key only break ties within one tick.
      failing AS (
        SELECT f.routine_id, COUNT(*) AS n, MAX(NOT EXISTS (SELECT 1 FROM routine_slots s
          WHERE s.routine_id = f.routine_id AND s.state = 'ended' AND (s.failure IS NULL OR s.failure IN ('not_connected', 'incomplete'))
            AND (s.claimed_at_ms, s.due_at_ms, s.slot_key) > (f.claimed_at_ms, f.due_at_ms, f.slot_key))) AS last_failed
        FROM failed f GROUP BY f.routine_id)
    SELECT
        (SELECT COUNT(*) FROM routines WHERE enabled = 1 AND deleted_at_ms IS NULL AND checked_until_ms < ?) AS lagging,
        (SELECT COUNT(*) FROM routine_slots s JOIN routines r ON r.id = s.routine_id
          WHERE r.origin = 'system' AND s.state = 'missed' AND s.claimed_at_ms >= ?) AS system_missed,
        (SELECT COUNT(*) FROM failing WHERE last_failed) AS last_failed,
        (SELECT COUNT(*) FROM failing WHERE NOT last_failed AND n >= 2) AS repeated,
        (SELECT COUNT(*) FROM routine_slots WHERE state = 'claimed' AND deadline_ms < ?) AS overdue,
        (SELECT COUNT(*) FROM routine_alerts WHERE last_at_ms >= ?) AS alerts`,
  ).bind(since, BACKSTOP_MS, since, since, nowMs - LAG_MS, since, nowMs, since)
    .first<Record<'lagging' | 'system_missed' | 'last_failed' | 'repeated' | 'overdue' | 'alerts', number>>()
  if (!r) throw new Error('routinesSignal: no row')
  const parts = [
    r.lagging > 0 ? `${r.lagging} behind` : '',
    r.system_missed > 0 ? `${r.system_missed} system missed` : '',
    r.last_failed > 0 ? `${r.last_failed} last run failed` : '',
    r.repeated > 0 ? `${r.repeated} failed 2+ times in 24h` : '',
    r.overdue > 0 ? `${r.overdue} past deadline` : '',
    r.alerts > 0 ? `${r.alerts} alarms` : '',
  ].filter(Boolean)
  return parts.length === 0 ? { ok: true } : { ok: false, detail: parts.join(', ') }
}

/** The `routines` health signal over the request's stores. `now`: the health route's clock (signals get none of their own). */
export function routinesHealth(now: () => number = () => Date.now()): Signal {
  return { name: 'routines', check: ({ stores }) => stores.routines.signal(now()) }
}

export const routinesSignals: readonly Signal[] = [routinesHealth()]
