// Langfuse keeps traces for its plan's access window but deletes nothing on Hobby or Core, and our traces carry chat
// content (decision 0034), so this brand's traces older than 90 days are deleted from here, once a day.
//
// Where the ids come from: never from Langfuse. On Cloud the Observations API v2 read window is 30 days (Hobby) or 90
// days (Core), so a list of traces older than 90 days comes back empty. A turn's trace id is a pure function of its
// turn id (`traceIdOf`), so the ids come from this brand's own D1: `usage_turns` holds one row per turn that reached
// its start hold, written before any model call (so before anything is exported), and is kept for the deployment's
// life (registry class `account`; chat deletion and retention never remove it). The BrandAgent's own `turns` rows are
// no source: they go with a deleted chat and with the brand's steps retention, which can be as short as 90 days.
// A row's `created_at_ms` is the start hold's time, never earlier than its trace's start, so a row older than the
// cutoff names a trace that started before it.
//
// Progress: a cursor (the last sent row's time and turn id) rides in this task's own payload in `due_tasks`. It moves
// only after Langfuse accepted the delete, so a failed or missed day re-sends the same ids next time (Langfuse deletes
// asynchronously; the docs don't say what it answers for a repeated or never-stored id, so a non-2xx never moves the
// cursor and the sandbox probe in the runbook settles it); nothing newer than the cutoff is ever read, so it is never
// sent. The first run has no cursor and starts at a floor of 90 days back, because this job ships with the exporter, so
// every older turn predates it and has no trace to delete.
//
// One run is one D1 read and at most one bulk delete of up to 1,000 ids (Langfuse's cap per call), under one deadline.
// The deletion bucket is per organization and shared by every brand (50 calls a day on Hobby, 200 on Core), so each
// brand sends one call a day, at its own minute in a three-hour window, so brands don't race the bucket at one instant.
//
// The key is the exporter's (`TRACE_EXPORT_KEY`, `base64(public:secret)`), scoped to this brand's Langfuse project, so
// this can only ever delete this brand's own traces. No key, no work.
// https://cloud.langfuse.com/generated/api/openapi.yml (API version 4, `trace_deleteMultiple`),
// https://langfuse.com/docs/administration/data-deletion, https://langfuse.com/faq/all/api-limits (all read 2026-12-08)
import type { DueTask, TaskContext, TaskHandler, TaskResult } from '../do/brand-agent/scheduler.ts'
import { withSeed } from '../do/brand-agent/scheduler.ts'
import { LANGFUSE_HOST } from '../egress/langfuse.ts'
import { traceIdOf } from './langfuse.ts'
import { nextDaily } from '../ops/backup-handlers.ts'
import { safeError } from '../safe-error.ts'

export const RETENTION_DAYS = 90
const DAY_MS = 86_400_000
/** Langfuse's own cap on ids per bulk delete, and this job's cap per run. */
export const MAX_DELETE_IDS = 1000
/**
 * The whole run's budget, D1 read and delete together: under the scheduler's 10 s pass budget, which it checks only
 * between tasks, so one slow Langfuse answer can't hold the tasks queued behind this one for longer.
 */
export const RUN_DEADLINE_MS = 8_000
export const LANGFUSE_RETENTION_TASK_ID = 'langfuse-retention'
/** The window's start: after the 03:30 retention, so the brand's own cleanups don't share a pass. */
export const LANGFUSE_RETENTION_AT = { hour: 4, minute: 30 } as const
/** Each brand's run lands at a stable minute in `[04:30, 07:30)` UTC. */
export const SPREAD_MINUTES = 180

/** Traces whose turn started before this instant are deleted. */
export const cutoffMs = (nowMs: number): number => nowMs - RETENTION_DAYS * DAY_MS

/** Where the last accepted delete stopped: the last row's `created_at_ms` and turn id. */
export interface Cursor { at: number; id: string }

/** The cursor in a task payload. The payload is only ever written by this task; anything else is the first run (null). */
export function cursorOf(payload: unknown): Cursor | null {
  if (typeof payload !== 'object' || payload === null) return null
  const { at, id } = payload as { at?: unknown; id?: unknown }
  return typeof at === 'number' && Number.isSafeInteger(at) && typeof id === 'string' ? { at, id } : null
}

/**
 * This brand's minute in the window, from the key's public half (`pk-lf-…`, not a secret): stable across runs and
 * different per Langfuse project. A key that doesn't decode takes minute 0; its delete fails and logs on its own.
 */
export function spreadMinute(key: string | undefined): number {
  const trimmed = key?.trim()
  if (!trimmed) return 0
  let decoded: string
  try {
    decoded = atob(trimmed)
  } catch {
    return 0
  }
  const pub = decoded.split(':', 1)[0]
  // FNV-1a: a cheap, stable spread; nothing here needs to be unpredictable.
  let h = 0x811c9dc5
  for (let i = 0; i < pub.length; i++) h = Math.imul(h ^ pub.charCodeAt(i), 0x01000193)
  return (h >>> 0) % SPREAD_MINUTES
}

/** The next run after `nowMs`, at this brand's minute. */
export function nextRunMs(nowMs: number, key: string | undefined): number {
  const minutes = LANGFUSE_RETENTION_AT.hour * 60 + LANGFUSE_RETENTION_AT.minute + spreadMinute(key)
  return nextDaily(nowMs, { hour: Math.floor(minutes / 60), minute: minutes % 60 })
}

/** The oldest turns past the cutoff and after the cursor, in cursor order, at most `limit`. */
export async function expiredTurns(db: D1Database, cutoff: number, from: Cursor, limit: number): Promise<{ turn_id: string; created_at_ms: number }[]> {
  const { results } = await db.prepare(`SELECT turn_id, created_at_ms FROM usage_turns
      WHERE created_at_ms < ? AND (created_at_ms > ? OR (created_at_ms = ? AND turn_id > ?))
      ORDER BY created_at_ms, turn_id LIMIT ?`)
    .bind(cutoff, from.at, from.at, from.id, limit).all<{ turn_id: string; created_at_ms: number }>()
  return results
}

export function deleteRequest(key: string, traceIds: readonly string[]): { url: string; init: RequestInit } {
  return {
    url: `${LANGFUSE_HOST}/api/public/traces`,
    init: { method: 'DELETE', headers: { authorization: `Basic ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ traceIds }) },
  }
}

/**
 * One bulk delete under the caller's signal: null when Langfuse accepted it, else a reason that names only a status or
 * an error class, never a body or the key. Never throws.
 */
async function sendDelete(key: string, ids: readonly string[], fetchImpl: Fetch, signal: AbortSignal): Promise<string | null> {
  const req = deleteRequest(key, ids)
  let res: Response
  try {
    res = await fetchImpl(req.url, { ...req.init, signal })
  } catch (err) {
    return safeError(err)
  }
  // The body is never read: Langfuse answers `{ message }`, and an empty or odd 200 body is still an accepted delete.
  await res.body?.cancel()
  return res.ok ? null : `status:${res.status}`
}

export type RetentionOutcome =
  | { kind: 'off' }
  | { kind: 'done'; deleted: number; next: Cursor }
  | { kind: 'failed'; step: 'read' | 'delete'; reason: string }

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/**
 * One bounded run: one D1 read, then at most one bulk delete, both inside `RUN_DEADLINE_MS`. With no cursor it only
 * returns the starting floor, sending nothing. Never throws for a Langfuse or D1 failure; a reason names only a status
 * or an error class, never a body or the key.
 */
export async function deleteExpiredTraces(deps: {
  key: string | undefined; nowMs: number; db: D1Database; after: Cursor | null; fetch: Fetch; limit?: number
}): Promise<RetentionOutcome> {
  const key = deps.key?.trim()
  if (!key) return { kind: 'off' }
  if (deps.after === null) return { kind: 'done', deleted: 0, next: { at: cutoffMs(deps.nowMs), id: '' } }
  // A timer-backed abort rather than `AbortSignal.timeout`, so the one deadline also covers the D1 read (checked after
  // it) and tests can drive it with fake timers.
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(Object.assign(new Error('run deadline'), { name: 'TimeoutError' })), RUN_DEADLINE_MS)
  try {
    let rows: { turn_id: string; created_at_ms: number }[]
    try {
      rows = await expiredTurns(deps.db, cutoffMs(deps.nowMs), deps.after, deps.limit ?? MAX_DELETE_IDS)
    } catch (err) {
      return { kind: 'failed', step: 'read', reason: safeError(err) }
    }
    if (rows.length === 0) return { kind: 'done', deleted: 0, next: deps.after }
    if (deadline.signal.aborted) return { kind: 'failed', step: 'delete', reason: 'TimeoutError' }
    const ids = await Promise.all(rows.map(r => traceIdOf(r.turn_id)))
    const refused = await sendDelete(key, ids, deps.fetch, deadline.signal)
    if (refused !== null) return { kind: 'failed', step: 'delete', reason: refused }
    const last = rows[rows.length - 1]
    return { kind: 'done', deleted: ids.length, next: { at: last.created_at_ms, id: last.turn_id } }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The daily task, seeded (ensure semantics). Re-arms first (same cursor), so an alarm that fires twice or a restart
 * mid-run finds nothing due until tomorrow; after an accepted delete it re-arms again with the cursor moved on. One
 * log line per run, and it always answers `done`.
 */
export function createLangfuseRetentionTask(fetcher: Fetch = (url, init) => fetch(url, init)): TaskHandler {
  const handler = async (task: DueTask, ctx: TaskContext): Promise<TaskResult> => {
    const after = cursorOf(task.payload)
    let armed = false
    const arm = (key: string | undefined, cursor: Cursor | null) => {
      ctx.scheduler.schedule({
        id: LANGFUSE_RETENTION_TASK_ID, kind: LANGFUSE_RETENTION_TASK_ID, dueAtMs: nextRunMs(ctx.nowMs, key), ...(cursor === null ? {} : { payload: cursor }),
      })
      armed = true
    }
    try {
      const key = ctx.env.TRACE_EXPORT_KEY
      arm(key, after)
      const out = await deleteExpiredTraces({ key, nowMs: ctx.nowMs, db: ctx.env.DB, after, fetch: fetcher })
      if (out.kind === 'done') {
        // Moved on: an accepted delete, or the first run's floor.
        if (out.next !== after) arm(key, out.next)
        console.log({ event: 'langfuse_retention_done', deleted: out.deleted })
      }
      // The org's deletion bucket is shared and self-heals by tomorrow: expected, so a warning, not an error.
      if (out.kind === 'failed' && out.reason === 'status:429') console.warn({ event: 'langfuse_retention_failed', step: out.step, reason: out.reason })
      else if (out.kind === 'failed') console.error({ event: 'langfuse_retention_failed', step: out.step, reason: out.reason })
    } catch (err) {
      console.error({ event: 'langfuse_retention_failed', step: 'run', reason: safeError(err) })
      // A throw before the re-arm would end the daily chain (`done` deletes the row): keep it, at the window's start.
      if (!armed) arm(undefined, after)
    }
    return { done: true }
  }
  return withSeed(handler, { id: LANGFUSE_RETENTION_TASK_ID })
}

export const langfuseRetentionTask: TaskHandler = createLangfuseRetentionTask()

export type PersonTracesOutcome =
  | { kind: 'off' }
  | { kind: 'done'; deleted: number }
  | { kind: 'failed'; deleted: number; reason: string }

/**
 * A deleted person's traces, found the way the daily job finds old ones: every turn of theirs in `usage_turns` (kept for
 * the deployment's life, so the ids are always there), mapped with `traceIdOf`, sent in bulk deletes of up to 1,000 ids,
 * each under its own `RUN_DEADLINE_MS`. It stops at the first refusal (a 429 from the shared deletion bucket included)
 * and says so; nothing is lost, because a re-run of the person's deletion reads the same ids again and Langfuse's delete
 * is safe to repeat. No key, no work. Never throws.
 */
export async function deletePersonTraces(deps: { key: string | undefined; db: D1Database; memberId: string; fetch: Fetch }): Promise<PersonTracesOutcome> {
  const key = deps.key?.trim()
  if (!key) return { kind: 'off' }
  let turnIds: string[]
  try {
    const { results } = await deps.db.prepare('SELECT turn_id FROM usage_turns WHERE member_id = ? ORDER BY turn_id').bind(deps.memberId).all<{ turn_id: string }>()
    turnIds = results.map(r => r.turn_id)
  } catch (err) {
    console.warn({ event: 'langfuse_person_delete_failed', step: 'read', reason: safeError(err) })
    return { kind: 'failed', deleted: 0, reason: safeError(err) }
  }
  let deleted = 0
  for (let at = 0; at < turnIds.length; at += MAX_DELETE_IDS) {
    const ids = await Promise.all(turnIds.slice(at, at + MAX_DELETE_IDS).map(traceIdOf))
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(Object.assign(new Error('run deadline'), { name: 'TimeoutError' })), RUN_DEADLINE_MS)
    let refused: string | null
    try {
      refused = await sendDelete(key, ids, deps.fetch, deadline.signal)
    } finally {
      clearTimeout(timer)
    }
    if (refused !== null) {
      console.warn({ event: 'langfuse_person_delete_failed', step: 'delete', reason: refused, deleted })
      return { kind: 'failed', deleted, reason: refused }
    }
    deleted += ids.length
  }
  return { kind: 'done', deleted }
}
