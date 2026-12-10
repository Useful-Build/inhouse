// One audit entry posted to the Worker's `/audit/` route under its run's token (the root's runs, src/server/app.ts).
import { auditEntryForPeer, type AuditEntry, type AuditPost } from '../../../shared/protocol/index.ts'
import { monotonicMs } from '../protocol/local.ts'
import { RUN_TOKEN_HEADER } from '../proxy/server.ts'
import { safeError } from '../safe-error.ts'
import type { PushFetch, Timers } from './pusher.ts'

/** The audit route's deadline (and never past the entry's own expiry). */
export const AUDIT_POST_TIMEOUT_MS = 10_000

/** The run an entry is for: its token (null once its end dropped it), whether the Worker said it's gone, its id and protocol. */
export type AuditRun = { readonly token: string | null; readonly gone: boolean; readonly runId: string; readonly protocol: number }

/**
 * Posts one entry as the run's `n`th; `expiresAt` null: a background entry, whose call isn't waiting, gets the route's
 * whole deadline. True once the Worker holds it (its 204).
 */
export async function postAudit(
  io: { fetch: PushFetch; egressUrl: string; timers: Timers; log: (entry: Record<string, unknown>) => void },
  live: AuditRun,
  entry: AuditEntry,
  expiresAt: number | null,
  n: number,
): Promise<boolean> {
  const token = live.token
  if (token === null || live.gone) return false
  const wait = expiresAt === null ? AUDIT_POST_TIMEOUT_MS : Math.min(AUDIT_POST_TIMEOUT_MS, expiresAt - monotonicMs())
  if (wait <= 0) return false
  const abort = new AbortController()
  const deadline = io.timers.setTimeout(() => abort.abort(), wait)
  const post: AuditPost = { turnId: live.runId, n, entry: auditEntryForPeer(entry, live.protocol) }
  try {
    const res = await io.fetch(`${io.egressUrl.replace(/\/$/, '')}/audit/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [RUN_TOKEN_HEADER]: token },
      body: JSON.stringify(post),
      signal: abort.signal,
    })
    void res.body?.cancel().catch(() => undefined)
    if (res.status !== 204) io.log({ type: 'audit_refused', runId: live.runId, n: post.n, status: res.status })
    return res.status === 204
  } catch (e) {
    io.log({ type: 'audit_failed', runId: live.runId, n: post.n, error: safeError(e) })
    return false
  } finally {
    io.timers.clearTimeout(deadline)
  }
}
