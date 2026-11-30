// The test build's controls (P4 wave 4, p4-w6.md OC 2), Worker side. Import it only as `@test-controls`: `vite build
// --mode product-test` resolves that to this file, every other build to test-controls-off.ts, so this never enters the
// deployable Worker (scripts/check-product-build.mjs scans for the canary below and for this module). Reached only
// through route 67 (alarm-now.ts), inside `if (__INHOUSE_TEST_BUILD__ && env.INHOUSE_TEST_BUILD === '1')`: the
// generic alarm-now control, routine controls and job test controls. The off module has no test behavior.
import type { JobTimingName } from './job-timings.ts'
import { JOB_TIMING_NAMES } from './job-timings.ts'

/** The bundle-scan canary: it must be in the test build's Worker and never in the deployable one. */
export const TEST_CONTROLS_CANARY = 'inhouse-test-controls-canary-5d81e0a7'

/**
 * Runs one scheduler pass now (the BrandAgent's `alarm()` body), for specs that can't wait for the runtime's alarm.
 * It may overlap the runtime's own pass; the scheduler's handlers are idempotent by task id (BrandAgent.testRunAlarm).
 */
export async function runAlarmNow(pass: () => Promise<void>): Promise<{ ran: true }> {
  console.log({ event: 'test_control', control: 'alarm_now', canary: TEST_CONTROLS_CANARY })
  await pass()
  return { ran: true }
}

/**
 * The stop-after-batch switch. Module state, so it lives in the isolate of the BrandAgent that armed it, where the tick
 * runs (the brand has one object). One-shot: the next tick pass that reaches its hook clears it.
 */
let stopAfterBatch = false

/** Arms the switch: the next tick pass throws right after its decide batches commit (a crash between slot row and run). */
export function armStopAfterBatch(): { armed: true } {
  console.log({ event: 'test_control', control: 'stop_after_batch', canary: TEST_CONTROLS_CANARY })
  stopAfterBatch = true
  return { armed: true }
}

// Set via RPC on the BrandAgent so the reads and writes happen in the same isolate. Kept in the BrandAgent's own SQLite
// too (its `flags` table) and loaded back when the object is constructed (`loadTestControls`): an eviction or a
// hibernation between a spec's `setTimings` and the turn it times cleared the memory copy, so a 150 s `JOB_CUT_MS`
// became the 25-minute default and no job started (jobs.spec.ts on #454 and #455, 2026-11-27).
let timings = new Map<JobTimingName, number>()
/** The `flags` row that keeps the overrides (JSON `{ setAtMs, overrides }`), in the BrandAgent's SQLite. */
export const TIMINGS_FLAG = 'test:job_timings'
/**
 * A kept row older than this is never loaded: a spec that died before its `finally` (a timeout, a cancelled run) can't
 * leave a short cut for every later run on that sandbox (#460 review). The longest spec that sets timings (jobs.spec.ts)
 * runs well under it; memory keeps the overrides as before, until the next eviction.
 */
export const TIMINGS_TTL_MS = 60 * 60_000

const validTimings = (o: Record<string, unknown>): [JobTimingName, number][] =>
  Object.entries(o).filter((e): e is [JobTimingName, number] =>
    (JOB_TIMING_NAMES as readonly string[]).includes(e[0]) && Number.isSafeInteger(e[1]) && (e[1] as number) > 0)

/**
 * Replaces the entire set, in memory and in the object's SQLite (`sql`, its `flags` table; the BrandAgent always passes
 * it). Pass an empty object in teardown to restore the defaults. Names: job-timings.ts.
 */
export function setTimings(overrides: Partial<Record<JobTimingName, number>>, sql?: SqlStorage): { set: true } {
  console.log({ event: 'test_control', control: 'set_timings', canary: TEST_CONTROLS_CANARY })
  timings = new Map(validTimings(overrides))
  // The BrandAgent always passes its SQLite; a unit test that runs no object keeps the overrides in memory only.
  sql?.exec('INSERT INTO flags (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', TIMINGS_FLAG,
    JSON.stringify({ setAtMs: Date.now(), overrides: Object.fromEntries(timings) }))
  return { set: true }
}

/** The overrides a kept row holds, or null (logged loud) for a row that isn't one `setTimings` writes. */
function keptOverrides(value: unknown, nowMs: number): [JobTimingName, number][] | null {
  let parsed: unknown
  try {
    parsed = typeof value === 'string' ? JSON.parse(value) : null
  } catch {
    parsed = null
  }
  const row = parsed as { setAtMs?: unknown; overrides?: unknown } | null
  if (row === null || typeof row !== 'object' || typeof row.setAtMs !== 'number' || row.overrides === null || typeof row.overrides !== 'object' || Array.isArray(row.overrides)) {
    console.error({ event: 'test_controls_bad_row', key: TIMINGS_FLAG, canary: TEST_CONTROLS_CANARY })
    return null
  }
  if (nowMs - row.setAtMs > TIMINGS_TTL_MS) return []
  return validTimings(row.overrides as Record<string, unknown>)
}

/**
 * The BrandAgent's constructor: the overrides kept in its SQLite, back in memory. Never throws (a throw here would
 * reset the object on every construction): a row it can't read is logged and loads none, an expired one loads none.
 * With no row at all, memory is left as it is (a unit test's in-memory overrides survive an object being built).
 */
export function loadTestControls(sql: SqlStorage, nowMs: number = Date.now()): void {
  let row: { value: SqlStorageValue } | undefined
  try {
    row = sql.exec<{ value: SqlStorageValue }>('SELECT value FROM flags WHERE key = ?', TIMINGS_FLAG).toArray()[0]
  } catch (err) {
    console.error({ event: 'test_controls_unreadable', error: err instanceof Error ? err.name : 'unknown', canary: TEST_CONTROLS_CANARY })
    return
  }
  if (row === undefined) return
  timings = new Map(keptOverrides(row.value, nowMs) ?? [])
}

/** The overrides in effect now, as the observe control reports them. */
export function currentTimings(): Partial<Record<JobTimingName, number>> {
  return Object.fromEntries(timings)
}

/**
 * This isolate's id, made on first use (a random value can't be made at a module's top level in Workers): the observe
 * control reports it, so a spec sees when the BrandAgent moved to a new isolate.
 */
let isolate: string | null = null
export function isolateId(): string {
  isolate ??= crypto.randomUUID()
  return isolate
}

export function timing(name: JobTimingName, fallback: number): number {
  return timings.get(name) ?? fallback
}

/** Hard kill, not a runner stop: the existing monitor detects the exit. Never starts a container. */
export async function killRunner(container: { readonly running: boolean; destroy(): Promise<void> } | undefined): Promise<{ killed: boolean }> {
  if (!container?.running) return { killed: false }
  console.log({ event: 'test_control', control: 'kill_runner', canary: TEST_CONTROLS_CANARY })
  await container.destroy()
  return { killed: true }
}

/** Restores the tests' fresh state (routines/test-kit.ts `fresh`). */
export function resetTestControls(): void {
  stopAfterBatch = false
  timings.clear()
}

/** The tick's hook, called after its decide step (routines/tick.ts). Throws once when armed, and clears the switch. */
export function afterTickBatch(): void {
  if (!stopAfterBatch) return
  stopAfterBatch = false
  console.log({ event: 'test_control', control: 'stopped_after_batch', canary: TEST_CONTROLS_CANARY })
  throw new Error('test control: the tick stopped after its batch')
}

/**
 * Sets one live routine's cursor to `checkedUntilMs` (the caller checks it's in the past), for the missed-run and
 * catch-up cases. `rev` is left alone: a pass that read the old cursor finds its gated update matches nothing and decides
 * again next pass (tick.ts `decideRoutine`). `{ seeded: false }` when no live routine has that id.
 */
export async function seedCursor(db: D1Database, routineId: string, checkedUntilMs: number): Promise<{ seeded: boolean }> {
  console.log({ event: 'test_control', control: 'seed_cursor', canary: TEST_CONTROLS_CANARY })
  const res = await db.prepare('UPDATE routines SET checked_until_ms = ? WHERE id = ? AND deleted_at_ms IS NULL')
    .bind(checkedUntilMs, routineId).run()
  return { seeded: res.meta.changes === 1 }
}

// ---------- the brand's clock (Stage 1 M5-F) ----------
//
// A test steps the brand's time without waiting: the test-fakes hook's `clock` op (server/ops/test-fakes/clock.ts) writes
// the reading, and what is time-dependent (the proactive tick's `nowMs`, M5-E1) reads it back here. It lives in a `settings`
// row owned by `test-control`, as the test shop override does (egress/test-shop.ts): D1 is the one store the Worker and
// the BrandAgent both reach, and no person or the brand ever owns that owner, so no settings route lists or writes it.
// The clock is frozen where a test sets it (`atMs`) until it is moved or cleared; with no row it is real time. A row
// older than an hour of real time is ignored, so a spec that died before its teardown can't leave a frozen clock for every
// later run on that deploy (the lesson of TIMINGS_TTL_MS above).

/** The row the `clock` op writes: an owner no person or the brand ever is. */
export const TEST_CLOCK_OWNER = 'test-control'
export const TEST_CLOCK_KEY = 'clock'
/** A clock row older than this (real time since it was set) is not read. */
export const TEST_CLOCK_TTL_MS = 60 * 60_000
/** The latest instant a clock can be set to (the largest JavaScript date). */
export const TEST_CLOCK_MAX_MS = 8_640_000_000_000_000

export type TestClock = { atMs: number; setAtMs: number }

/** The clock row, or null when none is set or it has expired. Throws on a row that isn't one the op writes (fail loud). */
export async function readTestClock(db: D1Database, realNowMs: number = Date.now()): Promise<TestClock | null> {
  const row = await db.prepare('SELECT value_json FROM settings WHERE owner = ? AND key = ?').bind(TEST_CLOCK_OWNER, TEST_CLOCK_KEY).first<{ value_json: string }>()
  if (row === null) return null
  let v: unknown
  try {
    v = JSON.parse(row.value_json)
  } catch {
    throw new Error('test clock: the row is not JSON')
  }
  const c = v as { atMs?: unknown; setAtMs?: unknown } | null
  if (c === null || typeof c !== 'object' || !Number.isSafeInteger(c.atMs) || (c.atMs as number) < 0 || (c.atMs as number) > TEST_CLOCK_MAX_MS || !Number.isSafeInteger(c.setAtMs)) {
    throw new Error('test clock: the row is not a clock')
  }
  if (realNowMs - (c.setAtMs as number) > TEST_CLOCK_TTL_MS) return null
  return { atMs: c.atMs as number, setAtMs: c.setAtMs as number }
}

/** The brand's now: the frozen reading when a test set one, else `realNowMs`. Outside the test build it is `realNowMs`, reading nothing. */
export async function testClockNow(db: D1Database, env: { INHOUSE_TEST_BUILD?: unknown }, realNowMs: number = Date.now()): Promise<number> {
  if (env.INHOUSE_TEST_BUILD !== '1') return realNowMs
  return (await readTestClock(db, realNowMs))?.atMs ?? realNowMs
}

/** Freezes the clock at `atMs` (the caller checks the range). */
export async function setTestClock(db: D1Database, atMs: number, realNowMs: number = Date.now()): Promise<TestClock> {
  console.log({ event: 'test_control', control: 'clock', canary: TEST_CONTROLS_CANARY })
  const value = { atMs, setAtMs: realNowMs }
  await db.prepare(
    `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES (?, ?, ?, 1, ?, ?, ?)
     ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1, updated_at_ms = excluded.updated_at_ms`,
  ).bind(TEST_CLOCK_OWNER, TEST_CLOCK_KEY, JSON.stringify(value), realNowMs, TEST_CLOCK_OWNER, 'test-clock').run()
  return value
}

/** Back to real time. */
export async function clearTestClock(db: D1Database): Promise<void> {
  await db.prepare('DELETE FROM settings WHERE owner = ? AND key = ?').bind(TEST_CLOCK_OWNER, TEST_CLOCK_KEY).run()
}
