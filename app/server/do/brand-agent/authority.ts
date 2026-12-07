// The BrandAgent's authority task (p3-design 4.10, 4.11): the `authority-sweep` reconciliation. The object keeps a
// removed-member set (`authority`); P2's `removeMember` tells it at once (`onMemberRemoved`), and the sweep reads D1
// every 5 minutes while any socket or unfinished turn exists, so a lost call is repaired within 5 minutes (the lease
// bounds the rest). Idempotent by task id: each run reads D1 as it is and applies only what the set lacks.
//
// Settled here (each in the PR body):
// - `ensureSeeds()` is synchronous and can't read D1, so it ensures the sweep at once.
// - The sweep reads from its cursor less 15 minutes (a removal committed while the last sweep's read was in flight is
//   seen by the next one); ids already in a set are skipped, so the overlap changes nothing twice.
// - A re-invited member keeps their member id (P2's `reinvite`): the sweep takes an id out of the removed set once D1
//   no longer says `removed`, but only a set row older than the sweep's read (a removal during the read stays).
import type { Scheduler, TaskResult } from './scheduler.ts'

export const SWEEP_ID = 'authority-sweep'
export const SWEEP_EVERY_MS = 5 * 60_000
export const SWEEP_OVERLAP_MS = 15 * 60_000
const CURSOR_FLAG = 'authority_cursor_ms'

/**
 * Makes the sweep run by `atMs` (moves a ready one earlier, never later). A quarantined sweep (10 failures, D1 down) is
 * revived here, by the next submit, upgrade or attach: authority must not stop for good.
 */
export function sweepBy(sql: SqlStorage, scheduler: Scheduler, atMs: number) {
  const row = sql.exec<{ due_at_ms: number; state: string }>('SELECT due_at_ms, state FROM due_tasks WHERE id = ?', SWEEP_ID).toArray()[0]
  if (row && row.state === 'ready' && row.due_at_ms <= atMs) return
  scheduler.schedule({ id: SWEEP_ID, kind: 'authority-sweep', dueAtMs: atMs })
}

/** The sockets' side of authority (sockets.ts `SocketHub`). */
export interface SocketAuthority {
  closeMember(memberId: string): void
  sweep(): { open: number; nextLeaseEndMs: number | null }
}

export interface AuthorityDeps {
  sql: SqlStorage
  db: D1Database
  scheduler: Scheduler
  now: () => number
  sockets: SocketAuthority | undefined
  onMemberRemoved(memberId: string): void
}

const removedIds = (sql: SqlStorage) =>
  new Set(sql.exec<{ id: string }>("SELECT id FROM authority WHERE kind = 'member'").toArray().map(r => r.id))

/** One `authority-sweep` run. D1 failing throws: the scheduler retries with its backoff. */
export async function runAuthoritySweep(d: AuthorityDeps): Promise<TaskResult> {
  // Lease ends need no D1: closed first, so a D1 outage doesn't keep an idle expired socket open.
  d.sockets?.sweep()
  const readAt = d.now()
  const cursor = d.sql.exec<{ value: number | null }>('SELECT value FROM flags WHERE key = ?', CURSOR_FLAG).toArray()[0]?.value ?? null
  const from = cursor === null ? 0 : cursor - SWEEP_OVERLAP_MS
  const inSet = [...removedIds(d.sql)]
  const [removed, back] = await d.db.batch([
    d.db.prepare("SELECT id FROM members WHERE status = 'removed' AND removed_at_ms >= ?").bind(from),
    d.db.prepare("SELECT id FROM members WHERE status != 'removed' AND id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(inSet)),
  ])
  // Applied in one synchronous step, against the set as it is now.
  const members = removedIds(d.sql)
  for (const r of removed.results as { id: string }[]) if (!members.has(r.id)) d.onMemberRemoved(r.id)
  for (const r of back.results as { id: string }[]) {
    d.sql.exec("DELETE FROM authority WHERE kind = 'member' AND id = ? AND at_ms < ?", r.id, readAt)
  }
  d.sql.exec('INSERT INTO flags (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', CURSOR_FLAG, readAt)
  const sockets = d.sockets?.sweep() ?? { open: 0, nextLeaseEndMs: null }
  const turns = d.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM turns WHERE state IN ('queued', 'starting', 'live', 'ending')").one().n
  if (sockets.open > 0 || turns > 0) {
    const now = d.now()
    d.scheduler.schedule({ id: SWEEP_ID, kind: 'authority-sweep', dueAtMs: Math.min(now + SWEEP_EVERY_MS, sockets.nextLeaseEndMs ?? Number.POSITIVE_INFINITY) })
  }
  return { done: true }
}
