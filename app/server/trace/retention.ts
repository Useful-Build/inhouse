// Langfuse keeps traces for its plan's access window but deletes nothing on Hobby or Core, and our traces carry chat
// content (decision 0034), so this brand's traces older than 90 days are deleted from here, once a day.
//
// How it finds them: the v4 public API has no trace list any more; Observations API v2 is the read path. A trace's
// root observation starts when the turn starts, so root observations that started before the cutoff name exactly the
// traces to delete. Deletion is one bulk call, at most 1,000 ids (Langfuse's cap per call); the deletion bucket is a few
// dozen calls a day per organization, shared by every brand, so one call per brand per day is the budget.
// Langfuse deletes asynchronously (usually within 15 minutes) and a repeated id is harmless, so a run that fails or
// hits the cap just leaves the rest for tomorrow: the job is idempotent and never retries in a loop.
//
// The key is the exporter's (`TRACE_EXPORT_KEY`, `base64(public:secret)`), and Langfuse project keys are scoped to one
// project, so this can only ever see and delete this brand's own traces. No key, no work.
// https://cloud.langfuse.com/generated/api/openapi.yml (API version 4),
// https://langfuse.com/docs/administration/data-deletion, https://langfuse.com/faq/all/api-limits,
// https://langfuse.com/docs/api-and-data-platform/features/public-api (all read 2026-12-08)
import type { DueTask, TaskContext, TaskHandler, TaskResult } from '../do/brand-agent/scheduler.ts'
import { withSeed } from '../do/brand-agent/scheduler.ts'
import { nextDaily } from '../ops/backup-handlers.ts'
import { safeError } from '../safe-error.ts'

export const LANGFUSE_HOST = 'https://us.cloud.langfuse.com'
export const RETENTION_DAYS = 90
const DAY_MS = 86_400_000
/** Langfuse's own cap on ids per bulk delete, and this job's cap per run. */
export const MAX_DELETE_IDS = 1000
/** Observations v2 returns at most 1,000 rows a page. */
export const PAGE_LIMIT = 1000
/** List pages per run: with the delete, at most three calls of 10 s each, so a run never holds the alarm long. */
export const MAX_PAGES = 2
export const CALL_TIMEOUT_MS = 10_000
export const LANGFUSE_RETENTION_TASK_ID = 'langfuse-retention'
/** After the 03:30 retention, so the brand's own cleanups don't share a pass. */
export const LANGFUSE_RETENTION_AT = { hour: 4, minute: 30 } as const

/** Traces that started before this instant are deleted. */
export const cutoffMs = (nowMs: number): number => nowMs - RETENTION_DAYS * DAY_MS

export interface LangfuseRequest {
  url: string
  init: RequestInit
}

const authHeader = (key: string) => ({ authorization: `Basic ${key}` })

/** One page of root observations that started before the cutoff, only the `core` fields (ids and times, no content). */
export function listRequest(key: string, cutoff: number, cursor: string | null): LangfuseRequest {
  const q = new URLSearchParams({ fields: 'core', isRootObservation: 'true', toStartTime: new Date(cutoff).toISOString(), limit: String(PAGE_LIMIT) })
  if (cursor !== null) q.set('cursor', cursor)
  return { url: `${LANGFUSE_HOST}/api/public/v2/observations?${q.toString()}`, init: { method: 'GET', headers: authHeader(key) } }
}

export function deleteRequest(key: string, traceIds: readonly string[]): LangfuseRequest {
  return {
    url: `${LANGFUSE_HOST}/api/public/traces`,
    init: { method: 'DELETE', headers: { ...authHeader(key), 'content-type': 'application/json' }, body: JSON.stringify({ traceIds }) },
  }
}

export interface ObservationRow {
  traceId: string
  startTime: string
}

/** A page's rows and next cursor, or null when the body isn't the documented shape. */
export function parsePage(body: unknown): { rows: ObservationRow[]; cursor: string | null } | null {
  if (typeof body !== 'object' || body === null) return null
  const { data, meta } = body as { data?: unknown; meta?: unknown }
  if (!Array.isArray(data)) return null
  const rows: ObservationRow[] = []
  for (const d of data) {
    if (typeof d !== 'object' || d === null) return null
    const { traceId, startTime } = d as { traceId?: unknown; startTime?: unknown }
    if (typeof traceId !== 'string' || typeof startTime !== 'string') return null
    rows.push({ traceId, startTime })
  }
  const c = typeof meta === 'object' && meta !== null ? (meta as { cursor?: unknown }).cursor : undefined
  return { rows, cursor: typeof c === 'string' && c !== '' ? c : null }
}

/**
 * The trace ids to delete, added to `into` (kept in insertion order, at most `MAX_DELETE_IDS`): only rows whose start
 * is a real time strictly before the cutoff. The server already filters by `toStartTime`; this is the second guard, so
 * a filter Langfuse ignored or changed can never delete a trace newer than 90 days.
 */
export function selectExpired(rows: readonly ObservationRow[], cutoff: number, into: Set<string>): Set<string> {
  for (const r of rows) {
    if (into.size >= MAX_DELETE_IDS) break
    const start = Date.parse(r.startTime)
    if (r.traceId !== '' && Number.isFinite(start) && start < cutoff) into.add(r.traceId)
  }
  return into
}

export type RetentionOutcome =
  | { kind: 'off' }
  | { kind: 'done'; pages: number; deleted: number }
  | { kind: 'failed'; step: 'list' | 'delete'; pages: number; reason: string }

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** `ok` with the parsed JSON, or a reason that names only a status or an error class (never a body or the key). */
async function call(fetcher: Fetch, req: LangfuseRequest): Promise<{ ok: true; body: unknown } | { ok: false; reason: string }> {
  let res: Response
  try {
    res = await fetcher(req.url, { ...req.init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) })
  } catch (err) {
    return { ok: false, reason: safeError(err) }
  }
  if (!res.ok) {
    await res.body?.cancel()
    return { ok: false, reason: `status:${res.status}` }
  }
  try {
    return { ok: true, body: await res.json() }
  } catch (err) {
    return { ok: false, reason: safeError(err) }
  }
}

/** One bounded run: list up to `MAX_PAGES` pages, then one bulk delete. Never throws for a Langfuse failure. */
export async function deleteExpiredTraces(deps: { key: string | undefined; nowMs: number; fetch: Fetch }): Promise<RetentionOutcome> {
  const key = deps.key?.trim()
  if (!key) return { kind: 'off' }
  const cutoff = cutoffMs(deps.nowMs)
  const ids = new Set<string>()
  let cursor: string | null = null
  let pages = 0
  do {
    const res = await call(deps.fetch, listRequest(key, cutoff, cursor))
    pages++
    if (!res.ok) return { kind: 'failed', step: 'list', pages, reason: res.reason }
    const page = parsePage(res.body)
    if (page === null) return { kind: 'failed', step: 'list', pages, reason: 'bad_shape' }
    selectExpired(page.rows, cutoff, ids)
    cursor = page.cursor
  } while (cursor !== null && pages < MAX_PAGES && ids.size < MAX_DELETE_IDS)
  if (ids.size === 0) return { kind: 'done', pages, deleted: 0 }
  const del = await call(deps.fetch, deleteRequest(key, [...ids]))
  if (!del.ok) return { kind: 'failed', step: 'delete', pages, reason: del.reason }
  return { kind: 'done', pages, deleted: ids.size }
}

type TraceEnv = Env & { TRACE_EXPORT_KEY?: string }

/** The daily task, seeded (ensure semantics). Re-arms first, logs one line per run, and always answers `done`. */
export function createLangfuseRetentionTask(fetcher: Fetch = (url, init) => fetch(url, init)): TaskHandler {
  const handler = async (_task: DueTask, ctx: TaskContext): Promise<TaskResult> => {
    ctx.scheduler.schedule({ id: LANGFUSE_RETENTION_TASK_ID, kind: LANGFUSE_RETENTION_TASK_ID, dueAtMs: nextDaily(ctx.nowMs, LANGFUSE_RETENTION_AT) })
    try {
      const out = await deleteExpiredTraces({ key: (ctx.env as TraceEnv).TRACE_EXPORT_KEY, nowMs: ctx.nowMs, fetch: fetcher })
      if (out.kind === 'done') console.log({ event: 'langfuse_retention_done', pages: out.pages, deleted: out.deleted })
      if (out.kind === 'failed') console.error({ event: 'langfuse_retention_failed', step: out.step, pages: out.pages, reason: out.reason })
    } catch (err) {
      console.error({ event: 'langfuse_retention_failed', step: 'run', reason: safeError(err) })
    }
    return { done: true }
  }
  return withSeed(handler, { id: LANGFUSE_RETENTION_TASK_ID })
}

export const langfuseRetentionTask: TaskHandler = createLangfuseRetentionTask()
