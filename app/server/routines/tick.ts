// The routine tick: a due-task handler, kind `routine-tick`, under two ids. `routine-tick` is the
// heartbeat (seeded by the registry's `withSeed`); `routine-poke` is a wake-up a route asks for after a routine write or
// a Run now. One pass: decide new slots, close or submit the open ones, then (heartbeat only) arm the next pass. Every
// step is idempotent by the slot key, so two passes, a crash at any await or a re-delivered alarm can't run a slot twice.
// A slot's turn runs as `m_system` and ends through `routine-end` (end.ts).
// Durable Object alarms: at-least-once, one `alarm()` at a time (https://developers.cloudflare.com/durable-objects/api/alarms/);
// D1 batches are one transaction (https://developers.cloudflare.com/d1/worker-api/d1-database/#batch). Both read 2026-11-21.
import { ensureChat } from '../db/chats.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import type { DueTask, TaskContext, TaskResult } from '../do/brand-agent/scheduler.ts'
import { brandFacts, submitSettings } from './brand.ts'
import type { BrandFacts, SubmitSettings } from './brand.ts'
import { renderSlot, slotPins, submitOf } from './render.ts'
import type { ReadTool, StoredSubmit } from './render.ts'
import { RESULT_HANDLERS } from './results.ts'
import { alertStatement, inState, notRunNotice, slotInsert, slotLine } from './rows.ts'
import type { NewSlot, RoutineRow, SlotRow } from './rows.ts'
import { decideFirstCheck, isFirstCheck, releaseFirstCheck, storeNow } from './first-check.ts'
import { pendingRetry, retryGate, retrySlotKey } from './retry.ts'
import { nextSlot, slotsDue } from './slots.ts'
import { BACKSTOP_MS, ON_TIME_MS } from './limits.ts'
import type { Slot } from './slots.ts'
import { afterTickBatch } from '@test-controls'
import { safeError } from '../safe-error.ts'
import { MORNING_CHECK_ROUTINE } from '../today/ids.ts'
import { STOCK_TASK } from '../stock/task.ts'
import type { StockStart } from '../stock/task.ts'
import { HubConnectionSchema } from '../db/tool-connections.ts'
import { TOOLS_OFF_MAX } from '../../shared/contract/connections.ts'
import { CHECK_TOOLS, CHECK_TOOL_NAMES } from '../../shared/contract/today-kinds.ts'
import { plainAnswer } from '../../shared/rpc-answer.ts'
import type { ConnectGateway, ReadGateway } from '../../hub/index/contract.ts'
import { hashId, endTaskId } from './keys.ts'

export const TICK_KIND = 'routine-tick'
export const TICK_ID = 'routine-tick'
export const POKE_ID = 'routine-poke'

const MIN = 60_000
/** The heartbeat's longest gap. */
export const HEARTBEAT_MS = 5 * MIN
// ON_TIME_MS lives in limits.ts, beside BACKSTOP_MS: the store imports it without the tick's test-build controls.
export { ON_TIME_MS } from './limits.ts'
/** A started slot with no end after this, whose chat neither waits nor runs, is lost. */
export const LOST_AFTER_MS = 45 * MIN
export { BACKSTOP_MS } from './limits.ts'
/** A transient refusal or a thrown submit waits this long before the row is tried again. */
export const RETRY_MS = 30_000
export const MAX_SUBMIT_FAILURES = 3
/** Routines decided per pass (the most behind first). */
export const DECIDE_LIMIT = 50
/** Claimed rows worked per pass. */
export const SUBMIT_LIMIT = 20
/** Started rows closed per pass, and the sweep's page size. */
export const SWEEP_LIMIT = 50
/** Pages of started rows one pass reads at most (waiting rows are read but not counted). */
export const SWEEP_PAGES = 20
/** At most this many rows that won't run (missed, skipped) per routine per pass; older ones advance the cursor unrecorded. */
export const NOT_RUN_ROWS_MAX = 7
/** The enabled routines a pass reads for the next-slot time (a brand has a handful). */
const ROUTINES_READ_MAX = 500

/** Refusals that leave the row claimed until its deadline. */
const TRANSIENT = new Set(['rate_limited', 'unavailable'])

export type TickContext = Pick<TaskContext, 'nowMs' | 'env' | 'scheduler' | 'runs' | 'chats' | 'tasks'> & { agent: Pick<TaskContext['agent'], 'changed'> }

interface PassResult {
  /** Rows whose state this pass moved (made, started, refused, missed, skipped or lost). */
  moved: number
  /** A bound cut the pass short: work may be left. */
  stoppedEarly: boolean
  nextSlotAt: number | null
  nextAttemptAt: number | null
}

/** The `routine-tick` handler (both ids). */
export async function routineTick(task: DueTask, ctx: TickContext): Promise<TaskResult> {
  const now = ctx.nowMs
  const heartbeat = task.id === TICK_ID
  // Step 0: arm the next heartbeat before anything can throw. From here this task's own commit is on an old
  // generation and matches no row, so a failure below neither retries nor quarantines it.
  if (heartbeat) ctx.scheduler.schedule({ id: TICK_ID, kind: TICK_KIND, dueAtMs: now + HEARTBEAT_MS })
  try {
    const pass = await runPass(ctx, now)
    if (heartbeat) ctx.scheduler.schedule({ id: TICK_ID, kind: TICK_KIND, dueAtMs: rearmAt(pass, now) })
  } catch (err) {
    console.error({ event: 'routine_tick_failed', id: task.id, error: safeError(err) })
  }
  return { done: true }
}

/** Step 4: the next heartbeat, early for a slot or a retry, never a spin. */
export function rearmAt(p: PassResult, now: number): number {
  let at = Math.min(p.nextSlotAt ?? Infinity, now + HEARTBEAT_MS)
  if (p.nextAttemptAt !== null) at = Math.min(at, Math.max(p.nextAttemptAt, now + RETRY_MS))
  if (p.stoppedEarly) at = p.moved > 0 ? now : Math.min(at, now + RETRY_MS)
  return Math.max(at, now)
}

async function runPass(ctx: TickContext, now: number): Promise<PassResult> {
  const db = ctx.env.DB
  const brand = await brandFacts(db)
  const routines = (await db.prepare(
    'SELECT * FROM routines WHERE enabled = 1 AND deleted_at_ms IS NULL ORDER BY checked_until_ms ASC, id ASC LIMIT ?',
  ).bind(ROUTINES_READ_MAX).all<RoutineRow>()).results

  const decided = await decideAll(db, ctx, brand, routines, now)
  // After the schedule's own slots: one just made takes the place of an older check's second try.
  const retry = await decideRetry(db, routines, now)
  const first = await firstCheck(db, ctx, brand, now)
  // The test build's stop-after-batch control (server/ops/test-controls.ts, route 67); nothing in every other build.
  afterTickBatch()
  const swept = await sweepStarted(db, ctx, now)
  const worked = await workClaimed(db, ctx, now)

  let nextSlotAt: number | null = retry.nextAt
  if (first.lookAt !== null && (nextSlotAt === null || first.lookAt < nextSlotAt)) nextSlotAt = first.lookAt
  if (typeof brand.tz === 'string') {
    for (const r of routines) {
      const n = nextSlot(r, brand.tz, Math.max(now, r.checked_until_ms), HEARTBEAT_MS)
      if (n && (nextSlotAt === null || n.dueAtMs < nextSlotAt)) nextSlotAt = n.dueAtMs
    }
  }
  const nextAttemptAt = (await db.prepare("SELECT MIN(next_attempt_ms) AS at FROM routine_slots WHERE state = 'claimed'").first<{ at: number | null }>())?.at ?? null
  return {
    moved: decided.moved + retry.moved + first.moved + swept.moved + worked.moved,
    stoppedEarly: decided.stoppedEarly || swept.stoppedEarly || worked.stoppedEarly,
    nextSlotAt, nextAttemptAt,
  }
}

// ---------- step 1: decide new slots ----------

async function decideAll(db: D1Database, ctx: TickContext, brand: BrandFacts, routines: RoutineRow[], now: number): Promise<{ moved: number; stoppedEarly: boolean }> {
  const behind = routines.filter(r => r.checked_until_ms < now)
  if (behind.length === 0) return { moved: 0, stoppedEarly: false }
  if (typeof brand.tz !== 'string') {
    console.error({ event: 'routine_tz_invalid' })
    await alertStatement(db, 'tz_invalid', now).run()
    return { moved: 0, stoppedEarly: false }
  }
  // A system routine may run on a stronger model than a team one (brand.ts `SYSTEM_ROUTINE_FLOOR`).
  const [team, system] = await Promise.all([submitSettings(db, 'team'), submitSettings(db, 'system')])
  // The floor applies only when the floor model is usable, so a refusal is the brand's own and the same for both.
  if ('refused' in team || 'refused' in system) {
    const { refused } = 'refused' in team ? team : (system as Extract<typeof system, { refused: unknown }>)
    console.error({ event: 'routine_settings_refused', code: refused.code, reason: refused.reason ?? null })
    return { moved: 0, stoppedEarly: false }
  }
  let moved = 0
  for (const r of behind.slice(0, DECIDE_LIMIT)) {
    try {
      moved += await decideRoutine(db, ctx, r, brand.tz, r.origin === 'system' ? system : team, now)
    } catch (err) {
      console.error({ event: 'routine_decide_failed', routineId: r.id, error: safeError(err) })
    }
  }
  return { moved, stoppedEarly: behind.length > DECIDE_LIMIT }
}

interface Decision { slot: Slot; state: NewSlot['state']; reason: string | null; deadline: number }

/** The rules in words, oldest slot first. Exported for the model-based test's oracle to compare against. */
export function decideSlots(r: Pick<RoutineRow, 'missed' | 'catch_up_within_min'>, slots: readonly Slot[], now: number): Decision[] {
  const late = slots.filter(s => now - s.dueAtMs > ON_TIME_MS)
  const window = r.catch_up_within_min * MIN
  const newestLate = late[late.length - 1]
  const catchUp = r.missed === 'catch_up' && newestLate && now - newestLate.dueAtMs <= window ? newestLate : undefined
  return slots.map(slot => {
    // A slot claimed on time may still be held back (a drain, a full pool): it keeps the window a late one would get.
    if (now - slot.dueAtMs <= ON_TIME_MS) return { slot, state: 'claimed', reason: null, deadline: slot.dueAtMs + (r.missed === 'catch_up' ? window : ON_TIME_MS) }
    if (slot === catchUp) return { slot, state: 'claimed', reason: null, deadline: slot.dueAtMs + window }
    return { slot, state: 'missed', reason: 'late', deadline: slot.dueAtMs + ON_TIME_MS }
  })
}

async function decideRoutine(db: D1Database, ctx: TickContext, r: RoutineRow, tz: string, settings: SubmitSettings, now: number): Promise<number> {
  const all = decideSlots(r, slotsDue(r, tz, r.checked_until_ms, now), now)
  // Keep every claimed row and the newest rows that won't run, at most NOT_RUN_ROWS_MAX of them.
  const notRun = all.filter(d => d.state !== 'claimed')
  const dropped = new Set(notRun.slice(0, Math.max(0, notRun.length - NOT_RUN_ROWS_MAX)))
  if (dropped.size > 0) console.warn({ event: 'routine_slots_unrecorded', routineId: r.id, count: dropped.size })
  const kept = all.filter(d => !dropped.has(d))

  const pins = kept.length > 0 ? await slotPins(db, r.kind) : { toolsOff: [], rules: [] }
  const rows = await Promise.all(kept.map(d => renderSlot(r, settings, {
    slot_key: d.slot.key, kind: 'scheduled', local_date: d.slot.localDate, local_time: d.slot.localTime, tz,
    due_at_ms: d.slot.dueAtMs, deadline_ms: d.deadline, state: d.state, reason: d.reason, requested_by: null, claimed_at_ms: now,
  }, pins)))
  // Cursor first, inserts gated on it: a write that bumped `rev` or a pass that moved the cursor
  // since the read makes this batch insert nothing; the next pass decides again.
  const cursor = db.prepare(
    'UPDATE routines SET checked_until_ms = ? WHERE id = ? AND rev = ? AND checked_until_ms = ? AND enabled = 1 AND deleted_at_ms IS NULL',
  ).bind(now, r.id, r.rev, r.checked_until_ms)
  const gate = { sql: 'EXISTS (SELECT 1 FROM routines WHERE id = ? AND rev = ? AND checked_until_ms = ?)', params: [r.id, r.rev, now] }
  // A missed row's Activity line rides the same batch, guarded on the row this pass just made (state and claim time).
  const lines = rows.filter(s => s.state === 'missed')
    .map(s => slotLine(db, { template: 'routine_missed', key: `${s.slot_key}|missed`, runId: null, atMs: now }, inState(s.slot_key, 'missed', now)))
  // One notice for however many times an outage covered, the newest's; none when this pass catches up with a late run instead.
  const missed = rows.findLast(s => s.state === 'missed')
  const notice = missed === undefined || (r.missed === 'catch_up' && rows.some(s => s.state === 'claimed')) ? [] : await notRunNotice(db, missed, 'missed', 'late', now)
  const results = await db.batch([cursor, ...rows.map(s => slotInsert(db, s, gate)), ...lines, ...notice])
  if (results[0].meta.changes === 0) {
    console.warn({ event: 'routine_decide_raced', routineId: r.id })
    return 0
  }
  if (notice.length > 0) tellNotRun(ctx)
  return rows.filter((_, i) => results[i + 1].meta.changes > 0).length
}

/**
 * The store check's one second try after the model service ended a scheduled check (retry.ts): its slot, once it is due,
 * dated and named as the check it repeats. `nextAt`: when one still to come falls due. A failed read or write is
 * logged and the next pass tries again until its deadline.
 */
async function decideRetry(db: D1Database, routines: readonly RoutineRow[], now: number): Promise<{ moved: number; nextAt: number | null }> {
  const none = { moved: 0, nextAt: null }
  const r = routines.find(x => x.id === MORNING_CHECK_ROUTINE)
  if (r === undefined) return none
  try {
    const p = await pendingRetry(db, r.id, now)
    if (p === null) return none
    if (p.at_ms > now) return { moved: 0, nextAt: p.at_ms }
    const settings = await submitSettings(db, 'system')
    if ('refused' in settings) {
      console.error({ event: 'routine_settings_refused', code: settings.refused.code, reason: settings.refused.reason ?? null })
      return none
    }
    const slot = await renderSlot(r, settings, {
      slot_key: retrySlotKey(p.slot_key), kind: 'scheduled', local_date: p.local_date, local_time: p.local_time, tz: p.tz,
      due_at_ms: p.at_ms, deadline_ms: p.deadline_ms, state: 'claimed', reason: null, requested_by: null, claimed_at_ms: now,
    }, await slotPins(db, r.kind))
    const res = await slotInsert(db, slot, retryGate(r.id, now)).run()
    return { moved: res.meta.changes, nextAt: null }
  } catch (err) {
    console.error({ event: 'routine_retry_failed', routineId: r.id, error: safeError(err) })
    return none
  }
}

/** The store's first check (first-check.ts). A failed look is logged and never holds the pass; the next one looks again. */
async function firstCheck(db: D1Database, ctx: TickContext, brand: BrandFacts, now: number): Promise<{ moved: number; lookAt: number | null }> {
  if (typeof brand.tz !== 'string') return { moved: 0, lookAt: null }
  try {
    return await decideFirstCheck(db, {
      connect: ctx.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'listAccounts'>, read: ctx.env.HUB as unknown as Pick<ReadGateway, 'callTool'>,
      changed: () => ctx.agent.changed(['tools'], null),
    }, brand.tz, now)
  } catch (err) {
    console.error({ event: 'routine_first_check_failed', error: safeError(err) })
    return { moved: 0, lookAt: null }
  }
}

// ---------- step 2: the open rows ----------

/** A close's update, named from-state only. */
const close = (db: D1Database, slotKey: string, from: 'claimed' | 'started', to: 'lost' | 'missed' | 'skipped' | 'refused', reason: string) =>
  db.prepare('UPDATE routine_slots SET state = ?, reason = ? WHERE slot_key = ? AND state = ?').bind(to, reason, slotKey, from)

/** Open pages hear of a run that never finished as they do of an end: the routine's row, its Activity line and the bell. */
const tellNotRun = (ctx: TickContext): void => ctx.agent.changed(['routines', 'activity', 'notifications'], null)

type StartedRead = Pick<SlotRow, 'slot_key' | 'routine_id' | 'creator_id' | 'chat_id' | 'run_id'> & { started_at_ms: number }

/**
 * Started rows past 45 minutes, oldest first, paged by `(started_at_ms, slot_key)`. A row whose chat waits on a question
 * or runs a turn is passed over without counting toward the bound, so a pile of waiting rows can't starve a newer
 * overdue one or keep the pass "stopped early". At most SWEEP_LIMIT closes per pass; the scan itself stops after
 * SWEEP_PAGES pages (logged), which never re-arms early.
 */
async function sweepStarted(db: D1Database, ctx: TickContext, now: number): Promise<{ moved: number; stoppedEarly: boolean }> {
  let moved = 0
  let closes = 0
  let after: { ms: number; key: string } | null = null
  for (let page = 0; page < SWEEP_PAGES; page++) {
    const rows: StartedRead[] = (await db.prepare(
      `SELECT s.slot_key, s.routine_id, s.creator_id, s.chat_id, s.run_id, s.started_at_ms FROM routine_slots s
        WHERE s.state = 'started' AND s.started_at_ms <= ? AND (? IS NULL OR (s.started_at_ms, s.slot_key) > (?, ?))
        ORDER BY s.started_at_ms ASC, s.slot_key ASC LIMIT ?`,
    ).bind(now - LOST_AFTER_MS, after?.ms ?? null, after?.ms ?? 0, after?.key ?? '', SWEEP_LIMIT).all<StartedRead>()).results
    for (const s of rows) {
      after = { ms: s.started_at_ms, key: s.slot_key }
      let reason: string
      if (now > s.started_at_ms + BACKSTOP_MS) reason = 'timeout'
      else {
        // Section 6b: a chat that waits on a question, or runs a (resumed) turn, isn't lost; only read here.
        const st = ctx.chats.status(s.chat_id)
        if (st.waiting || st.liveRunId !== null) continue
        // The turn has ended and its end is still to run (it can wait behind a store read): the run isn't lost yet.
        if (ctx.tasks.due(endTaskId(s.slot_key))) continue
        reason = 'no_end'
      }
      if (closes === SWEEP_LIMIT) return { moved, stoppedEarly: true }
      closes++
      try {
        const notice = await notRunNotice(db, s, 'lost', reason, now)
        const [res] = await db.batch([
          close(db, s.slot_key, 'started', 'lost', reason),
          ...notice,
          slotLine(db, { template: 'routine_lost', key: `${s.slot_key}|lost`, runId: s.run_id, atMs: now }, inState(s.slot_key, 'lost')),
        ])
        moved += res.meta.changes
        if (res.meta.changes > 0 && notice.length > 0) tellNotRun(ctx)
      } catch (err) {
        console.error({ event: 'routine_sweep_failed', error: safeError(err) })
      }
    }
    if (rows.length < SWEEP_LIMIT) return { moved, stoppedEarly: false }
  }
  console.warn({ event: 'routine_sweep_scan_capped', pages: SWEEP_PAGES })
  return { moved, stoppedEarly: false }
}

interface ClaimedRead extends SlotRow {
  r_name: string
  r_enabled: number
  r_deleted_at_ms: number | null
  chat_deleted_at_ms: number | null
  /** 1: a scheduled slot of a catch-up routine, and a later pass has made a newer one: only the newest is caught up. */
  overtaken: 0 | 1
}

/**
 * `unpinned`: the slot leaves tools out and doesn't hold their connections yet, or it is the store check's and doesn't
 * hold the tools it reads yet.
 */
type ClaimedKey = Pick<SlotRow, 'slot_key' | 'routine_id' | 'creator_id' | 'chat_id'> & { local_date: string; r_name: string; reads_tools: number; unpinned: number }

/** The routine kinds told which connected tools to read: those whose handler leaves tools out by the brand's setting. */
const READS_TOOLS = JSON.stringify(Object.keys(RESULT_HANDLERS).filter(k => RESULT_HANDLERS[k].toolsOff !== undefined))

type Listed = Extract<ReturnType<typeof HubConnectionSchema.safeParse>, { success: true }>['data']

/** The hub couldn't be asked, or couldn't say, which connections there are: an outage that passes, never the slot's fault. */
class HubListError extends Error {}

/** The hub's connections, each in the shape this build reads (one it can't read has no logo to match). A failed list throws (`HubListError`). */
async function listedConnections(connect: Pick<ConnectGateway, 'listConnections'>, requestId: string): Promise<Listed[]> {
  let got: Awaited<ReturnType<typeof connect.listConnections>>
  try {
    got = await connect.listConnections({ kind: 'server', job: 'routine-tick', requestId })
  } catch (err) {
    console.error({ event: 'routine_hub_unreachable', error: safeError(err) })
    throw new HubListError("routine tick: the hub's connection list couldn't be asked for")
  }
  const answer = plainAnswer(got)
  if (!answer.ok) throw new HubListError(`routine tick: the hub's connection list failed (${answer.error.code})`)
  return answer.value.flatMap(entry => {
    const c = HubConnectionSchema.safeParse(entry)
    return c.success ? [c.data] : []
  })
}

/**
 * The hub accounts of every brand connection whose address earns one of `tools` (a vendor's logo, as the store check
 * names its tools), sorted: what a turn is told to leave out so it can't list or call them. A member's own connection
 * is left out of the list: the check's turn never holds one, and counting them could crowd a brand connection past
 * what a turn takes. One the hub lists in a shape this build can't read has no logo to match. A failed list throws,
 * and so does a list too long: cut short, a switched-off tool would still be read.
 */
export async function connectionsOfTools(connect: Pick<ConnectGateway, 'listConnections'>, tools: readonly string[], requestId: string): Promise<string[]> {
  return offOf(await listedConnections(connect, requestId), tools)
}

function offOf(listed: readonly Listed[], tools: readonly string[]): string[] {
  const ids = listed.flatMap(c => (c.owner === null && c.logo !== undefined && tools.includes(c.logo) ? [c.accountId] : []))
  const off = [...new Set(ids)].sort()
  if (off.length > TOOLS_OFF_MAX) throw new Error(`routine tick: ${off.length} connections to leave out, over the ${TOOLS_OFF_MAX} a turn takes`)
  return off
}

/**
 * The check's tools to read: every brand connection the server can read now (live, not paused, offering a read tool)
 * whose address earns one of the check's tools other than the store, and that isn't switched off; in the check's
 * order, then by slug.
 */
export function readToolsOf(listed: readonly Listed[], off: readonly string[]): ReadTool[] {
  return CHECK_TOOLS.flatMap(t => (t === 'shopify' || off.includes(t) ? [] : listed
    .filter(c => c.owner === null && c.logo === t && c.state === 'live' && !c.paused && c.tools.some(x => x.mode === 'read' && x.hidden === null))
    .map(c => ({ name: CHECK_TOOL_NAMES[t], slug: c.slug }))
    .sort((a, b) => (a.slug < b.slug ? -1 : 1))))
}

/**
 * Before a slot's first submit, from one hub list: the connections of the tools it leaves out, and for the store check
 * the tools it reads and the store it is of, go onto its stored submit, once. The row is matched on the text read, so a
 * second pass can't write another list over the one a submit already sent.
 */
async function pinTools(db: D1Database, connect: Pick<ConnectGateway, 'listConnections' | 'listAccounts'>, slotKey: string, readsTools: boolean, now: number): Promise<void> {
  const json = await db.prepare("SELECT submit_json FROM routine_slots WHERE slot_key = ? AND state = 'claimed'").bind(slotKey).first<string>('submit_json')
  if (json === null) return
  const stored = JSON.parse(json) as StoredSubmit
  const off = stored.toolsOff ?? []
  const offDue = off.length > 0 && stored.connectionsOff === undefined
  const readDue = readsTools && stored.readTools === undefined
  if (!offDue && !readDue) return
  const listed = await listedConnections(connect, await hashId('rto_', slotKey))
  const store = readDue ? await storeNow(db, connect, now, await hashId('rts_', slotKey)) : undefined
  const pinned: StoredSubmit = { ...stored, ...(offDue ? { connectionsOff: offOf(listed, off) } : {}), ...(readDue ? { readTools: readToolsOf(listed, off) } : {}), ...(store === undefined ? {} : { store }) }
  await db.prepare("UPDATE routine_slots SET submit_json = ? WHERE slot_key = ? AND state = 'claimed' AND submit_json = ?").bind(JSON.stringify(pinned), slotKey, json).run()
}

async function workClaimed(db: D1Database, ctx: TickContext, now: number): Promise<{ moved: number; stoppedEarly: boolean }> {
  const keys = (await db.prepare(
    // Closest to expiry first; among equals, the one waiting longest, so a bound can't starve the same rows every pass.
    `SELECT s.slot_key, s.routine_id, s.creator_id, s.chat_id, s.local_date, r.name AS r_name, (r.kind IN (SELECT value FROM json_each(?))) AS reads_tools,
        ((json_extract(s.submit_json, '$.toolsOff') IS NOT NULL AND json_extract(s.submit_json, '$.connectionsOff') IS NULL)
          OR (r.kind IN (SELECT value FROM json_each(?)) AND json_extract(s.submit_json, '$.readTools') IS NULL)) AS unpinned
      FROM routine_slots s JOIN routines r ON r.id = s.routine_id
      WHERE s.state = 'claimed' AND s.next_attempt_ms <= ?
      ORDER BY s.deadline_ms ASC, s.next_attempt_ms ASC, s.claimed_at_ms ASC, s.slot_key ASC LIMIT ?`,
  ).bind(READS_TOOLS, READS_TOOLS, now, SUBMIT_LIMIT + 1).all<ClaimedKey>()).results
  let moved = 0
  for (const k of keys.slice(0, SUBMIT_LIMIT)) {
    try {
      moved += await workOne(db, ctx, k, now)
    } catch (err) {
      console.error({ event: 'routine_work_failed', error: safeError(err) })
    }
  }
  return { moved, stoppedEarly: keys.length > SUBMIT_LIMIT }
}

/** The row stays claimed and is worked again after the delay, with no failure counted. */
const tryLater = (db: D1Database, slotKey: string, now: number): D1PreparedStatement =>
  db.prepare("UPDATE routine_slots SET next_attempt_ms = ? WHERE slot_key = ? AND state = 'claimed'").bind(now + RETRY_MS, slotKey)

/** A thrown submit (or chat): one more failure, tried again after the delay; the third makes it `refused` (internal). */
async function failedOnce(db: D1Database, ctx: TickContext, s: Pick<SlotRow, 'slot_key' | 'routine_id' | 'creator_id' | 'chat_id'>, now: number, err: unknown): Promise<number> {
  console.error({ event: 'routine_submit_failed', error: safeError(err) })
  const { notice, line } = await refusedWords(db, s, 'internal', now)
  const [row] = await db.batch<{ state: string }>([db.prepare(
    `UPDATE routine_slots SET submit_failures = submit_failures + 1, next_attempt_ms = ?,
        state = CASE WHEN submit_failures + 1 >= ? THEN 'refused' ELSE state END,
        reason = CASE WHEN submit_failures + 1 >= ? THEN 'internal' ELSE reason END
      WHERE slot_key = ? AND state = 'claimed' RETURNING state`,
  ).bind(now + RETRY_MS, MAX_SUBMIT_FAILURES, MAX_SUBMIT_FAILURES, s.slot_key), line, ...notice])
  if (row.results[0]?.state !== 'refused') return 0
  if (notice.length > 0) tellNotRun(ctx)
  return 1
}

/** What a refused slot's close writes beside it, each only once the row is `refused`: its Activity line and its maker's notice. */
const refusedWords = async (db: D1Database, s: Pick<SlotRow, 'slot_key' | 'routine_id' | 'creator_id' | 'chat_id'>, reason: string, now: number) => ({
  line: slotLine(db, { template: 'routine_refused', key: `${s.slot_key}|refused`, runId: null, atMs: now }, inState(s.slot_key, 'refused')),
  notice: await notRunNotice(db, s, 'refused', reason, now),
})

/**
 * One claimed row. The chat is ensured first, so the last D1 read (the row with its routine and chat) sits right before the synchronous checks and the submit: no write can land between what decides and the run.
 * A slot that leaves tools out, or the store check's, asks the hub for the connections only once those checks let it
 * run, so a hub that is down can't turn a late or switched-off slot into a refused one; the row is then read and checked
 * again, since the hub's answer took time and wrote the row.
 * How many rows it moved (0 or 1).
 */
async function workOne(db: D1Database, ctx: TickContext, k: ClaimedKey, now: number): Promise<number> {
  try {
    await ensureChat(db, { id: k.chat_id, ownerId: SYSTEM_MEMBER_ID, title: `${k.r_name}, ${k.local_date}` }, now)
  } catch (err) {
    return failedOnce(db, ctx, k, now, err)
  }
  const read = () => db.prepare(
    `SELECT s.*, r.name AS r_name, r.enabled AS r_enabled, r.deleted_at_ms AS r_deleted_at_ms,
        c.deleted_at_ms AS chat_deleted_at_ms,
        (s.kind = 'scheduled' AND r.missed = 'catch_up' AND EXISTS (SELECT 1 FROM routine_slots n
          WHERE n.routine_id = s.routine_id AND n.kind = 'scheduled' AND n.due_at_ms > s.due_at_ms AND n.claimed_at_ms > s.claimed_at_ms)) AS overtaken
      FROM routine_slots s JOIN routines r ON r.id = s.routine_id LEFT JOIN chats c ON c.id = s.chat_id
      WHERE s.slot_key = ? AND s.state = 'claimed'`,
  ).bind(k.slot_key).first<ClaimedRead>()
  const closeTo = async (to: 'missed' | 'skipped', reason: string, tell = true) => {
    const stmts = [close(db, k.slot_key, 'claimed', to, reason)]
    const notice = to === 'missed' && tell ? await notRunNotice(db, k, to, reason, now) : []
    if (to === 'missed') stmts.push(slotLine(db, { template: 'routine_missed', key: `${k.slot_key}|missed`, runId: null, atMs: now }, inState(k.slot_key, 'missed')))
    const [res] = await db.batch([...stmts, ...notice])
    if (res.meta.changes > 0 && notice.length > 0) tellNotRun(ctx)
    return res.meta.changes
  }
  const release = async () => (await releaseFirstCheck(db, k.slot_key).run()).meta.changes
  /** The rows it moved when the slot closes without a run; null when it may run. */
  const closedInstead = (s: ClaimedRead): Promise<number> | null => {
    // Never a submit into a trashed chat: `ensureChat` answers OK for one and the in-object submit reads no D1.
    if (s.chat_deleted_at_ms !== null) return closeTo('skipped', 'chat_deleted')
    // The first check waits for its routine instead of ending unrun.
    if (isFirstCheck(s.slot_key) && (s.r_deleted_at_ms !== null || s.r_enabled !== 1)) {
      // Unless a pass that died right after the submit left its turn running: the claim is that turn's, and its end lands on it.
      return ctx.chats.status(s.chat_id).liveRunId === null ? release() : tryLater(db, k.slot_key, now).run().then(() => 0)
    }
    if (s.r_deleted_at_ms !== null) return closeTo('skipped', 'deleted')
    if (s.kind === 'scheduled' && s.r_enabled !== 1) return closeTo('skipped', 'disabled')
    // Its newer slot is the run its maker hears of.
    if (s.overtaken === 1) return closeTo('missed', 'late', false)
    if (now > s.deadline_ms) return closeTo('missed', 'late')
    return null
  }
  let s = await read()
  if (!s) return 0
  const closed = closedInstead(s)
  if (closed !== null) return closed
  if (k.unpinned === 1) {
    try {
      await pinTools(db, ctx.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'listConnections' | 'listAccounts'>, k.slot_key, k.reads_tools === 1, now)
    } catch (err) {
      if (!(err instanceof HubListError)) return failedOnce(db, ctx, k, now, err)
      // Held back as a transient refusal is, until the hub answers or the slot's deadline closes it.
      console.error({ event: 'routine_hub_list_failed', error: safeError(err) })
      await tryLater(db, k.slot_key, now).run()
      return 0
    }
    s = await read()
    if (!s) return 0
    const closedSince = closedInstead(s)
    if (closedSince !== null) return closedSince
  }
  return submit(db, ctx, s, now)
}

async function submit(db: D1Database, ctx: TickContext, s: ClaimedRead, now: number): Promise<number> {
  let answer: Awaited<ReturnType<TickContext['runs']['submit']>>
  try {
    answer = await ctx.runs.submit(submitOf(s))
  } catch (err) {
    return failedOnce(db, ctx, s, now, err)
  }
  if (!('refused' in answer)) {
    // The store's sales and stock are read beside the check's turn, so its end can work out what to reorder. Before the
    // slot moves on: a pass that dies here submits again and asks for the same reads.
    if (s.routine_id === MORNING_CHECK_ROUTINE) ctx.scheduler.schedule({ id: STOCK_TASK, kind: STOCK_TASK, dueAtMs: now, payload: { slotKey: s.slot_key, claimedAtMs: s.claimed_at_ms } satisfies StockStart })
    // Forward only: an end that already landed (`ended`) can't be reopened by this answer.
    const res = await db.prepare(
      "UPDATE routine_slots SET state = 'started', run_id = ?, turn_id = ?, started_at_ms = ? WHERE slot_key = ? AND state = 'claimed'",
    ).bind(answer.runId, answer.turnId, now, s.slot_key).run()
    // The Store check started: an open Today switches to its Checking scene now, not at its next read. On a first check
    // the page may not know yet that the store is connected.
    if (res.meta.changes > 0 && s.routine_id === MORNING_CHECK_ROUTINE) ctx.agent.changed(isFirstCheck(s.slot_key) ? ['problems', 'tools'] : ['problems'], null)
    return res.meta.changes
  }
  const { code, reason } = answer.refused
  if (code === 'conflict' && reason === 'key_reused') {
    // An invariant break: the turn may be running, so never refused. Logged, counted, tried again after the delay.
    console.error({ event: 'routine_key_reused' })
    await db.batch([
      alertStatement(db, 'key_reused', now),
      tryLater(db, s.slot_key, now),
    ])
    return 0
  }
  if (TRANSIENT.has(code)) {
    await tryLater(db, s.slot_key, now).run()
    return 0
  }
  // Refused before any turn was made: a paused brand's first check waits for the resume.
  if (reason === 'paused' && isFirstCheck(s.slot_key)) return (await releaseFirstCheck(db, s.slot_key).run()).meta.changes
  // Final: paused, cap_reached, removed and any code not named transient.
  const { notice, line } = await refusedWords(db, s, reason ?? code, now)
  const [res] = await db.batch([close(db, s.slot_key, 'claimed', 'refused', reason ?? code), line, ...notice])
  if (res.meta.changes > 0 && notice.length > 0) tellNotRun(ctx)
  return res.meta.changes
}
