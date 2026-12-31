// Step 3d of a restore: what the backup caught half way. The live brand went on after the backup and dealt with it, and
// the BrandAgent, which isn't rewound, still holds the turns it became. Left as they are, the first passes after the
// switch would tell people to ask again, or that a routine was missed or lost, about work that was done.
// - A Slack delivery still open is done, its words gone as they go when one is dealt with. The live database isn't read
//   here, so one lost with it before its answer is closed too; the runbook says how to find those.
// - A routine run still open is `skipped`: no notice, no Activity line and no alarm follows from it, and it no longer
//   holds back a Run now. One that is really still going (it waits on an answer) is ended by its own end, which is taken
//   from any state (server/routines/end.ts).
// - A routine's cursor moves up to now, never back. The tick decides the times after the cursor, so none from before now
//   is decided again and every later one still is, those that pass before the switch as late: nothing ran them. A time the
//   brand really missed isn't caught up: as after a pause, nothing starts by itself.
// `notify_sends` stays the backup's: a row there only stops a repeat, and the rows lost can't be known.
// Idempotent, and only before the confirm (the reconcile refuses a `restored` record), so no live run is ever closed here.
import { runBatch, stmt } from '../../../server/db/sql.ts'

export async function closeOpenWork(target: D1Database, nowMs: number): Promise<void> {
  await runBatch(target, [
    stmt('UPDATE slack_inbox SET done_at_ms = ?, payload_json = NULL WHERE done_at_ms IS NULL', nowMs),
    stmt("UPDATE routine_slots SET state = 'skipped', reason = 'restored' WHERE state IN ('claimed', 'started')"),
    stmt('UPDATE routines SET checked_until_ms = ? WHERE checked_until_ms < ?', nowMs, nowMs),
  ])
}
