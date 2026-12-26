// What the P4 Watch specs share: the gate for specs that need the multi-config test build, the test controls of
// route 67, seeding a routine straight into D1 (no route makes one: only `routine_create` does, in a chat), the stage
// setting, and waiting by condition. The specs run against the multi-config test build the orchestrator starts under the
// heavy lock (product Worker with containers, hub, recorded Shopify fixture, scripted model, test issuer).
import { randomBytes } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { actor, call, me, putSetting } from './kit.ts'
import type { Actor, Reply } from './kit.ts'
import { readSql, writeSql } from './db.ts'
import { localClock } from '../support/watch-pure.ts'

/**
 * The switches the P4 Watch specs read, all set by the orchestrator's run under the heavy lock (the multi-config test build:
 * product Worker with containers, hub, recorded Shopify fixture, scripted model, test issuer):
 *   E2E_WATCH_BUILD=1     the multi-config build runs here with containers. Without it the specs that run a turn in a
 *                         container skip, and say so on stderr (`skipLoudly`). The cases that only seed or read the local D1
 *                         (`needsLocalD1`: roles, `ifRev`, paging, the zone `next`) run on any local test build, CI's included.
 *   E2E_HUB_ORIGIN        the hub Worker's own origin (hub.spec.ts: no public route). Without it that group skips, loudly.
 *   WATCH_ARTIFACTS_DIR   where the orchestrator keeps the canary sweep's live inputs (hub.spec.ts `ARTIFACTS`: product-wrangler.log,
 *                         hub-wrangler.log, runner-container.log, and run-tokens.txt with one `<runId> <token>` per line). The
 *                         local D1 and R2 are read by the spec itself, after its own runs. Under a watch build a missing
 *                         directory or file FAILS the hub specs (no check passes without its inputs).
 * API-only tests (roles, Library uploads, paging) need none of them.
 */

const warned = new Set<string>()
/** The spec file that called, from the stack (`routines.spec.ts`), for the warning's label. */
const callerOf = (): string => /([\w.-]+\.spec\.ts)/.exec(new Error().stack?.split('\n').slice(3).join('\n') ?? '')?.[1] ?? 'a Watch spec'

/** `test.skip(condition, reason)` that also says, once per file and reason on stderr, which spec is being skipped and why. */
export function skipLoudly(condition: boolean, reason: string, label: string = callerOf()): void {
  if (condition && !warned.has(`${label}|${reason}`)) {
    warned.add(`${label}|${reason}`)
    process.stderr.write(`\nWATCH SPECS SKIPPED in ${label}: ${reason}\n`)
  }
  test.skip(condition, reason)
}

/**
 * For a spec that seeds or reads the local D1 but runs no turn (the role, `ifRev`, paging and zone cases): runs on CI's test
 * build too, and skips only on a deployed one, which has no local D1.
 */
export function needsLocalD1(): void {
  skipLoudly(!!process.env.E2E_TEST_BUILD_REMOTE, 'E2E_TEST_BUILD_REMOTE is set: a deployed test build has no local D1 to seed and read', callerOf())
}

/** For a spec that runs a turn in a container: also needs `E2E_WATCH_BUILD=1` (see the switches above). Call first in a describe or test. */
export function needsWatchBuild(): void {
  const label = callerOf()
  skipLoudly(process.env.E2E_WATCH_BUILD !== '1', 'E2E_WATCH_BUILD is not 1: the multi-config test build with containers is not declared here', label)
  skipLoudly(!!process.env.E2E_TEST_BUILD_REMOTE, 'E2E_TEST_BUILD_REMOTE is set: a deployed test build has no local D1 to seed and read', label)
}

/** The brand's zone as the specs run: the default (`g:tz` unset), the seed's. */
export const BRAND_TZ = 'America/New_York'

const release = actor('release')

/** Route 67 (`POST /api/ops/alarm`, release token, the brand `Origin`, test build only). Returns the reply as it came. */
export const alarmControl = (request: APIRequestContext, body?: Record<string, unknown>): Promise<Reply> =>
  call(request, release, 'POST', '/api/ops/alarm', body === undefined ? {} : { json: body })

/** One scheduler pass with the routine tick made due first. */
export async function alarmAndTick(request: APIRequestContext): Promise<void> {
  const r = await alarmControl(request, { action: 'alarm', pokeTick: true })
  expect(r.status, r.text).toBe(200)
  expect(r.json).toEqual({ ran: true })
}

export interface RoutineSeed {
  creatorId: string
  /** Local `HH:MM` the routine runs at, every day. */
  hour: number
  minute: number
  /** The text of the routine's turn; a `scenario:<name>` marker picks the scripted model's script. */
  instruction: string
  missed?: 'skip' | 'catch_up'
  catchUpWithinMin?: number
  need?: 0 | 1 | 2
  /** The cursor: every slot due at or before it is decided. Default: now. */
  checkedUntilMs?: number
}

export const routineId = (): string => `rt_${randomBytes(16).toString('base64url')}`
const seeded: string[] = []

/** Inserts a team routine for `seed.creatorId` and returns its id. Soft-deleted again by `retireRoutines`. */
export function seedRoutine(seed: RoutineSeed): string {
  const id = routineId()
  const now = Date.now()
  writeSql(
    `INSERT INTO routines (id, origin, kind, name, instruction, prompt_ref, days_mask, hour, minute, missed, catch_up_within_min, need, enabled, creator_id, checked_until_ms, created_at_ms, updated_at_ms, rev)
     VALUES (?, 'team', 'agent', ?, ?, NULL, 127, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 1)`,
    id, `E2E routine ${id.slice(3, 9)}`, seed.instruction, seed.hour, seed.minute, seed.missed ?? 'skip', seed.catchUpWithinMin ?? 360, seed.need ?? 0, seed.creatorId, seed.checkedUntilMs ?? now, now, now,
  )
  seeded.push(id)
  return id
}

/** A finished run of `routineId` that failed a minute ago: the routines health signal reads it as red for 24 hours. */
export function seedFailedRun(routineId: string): void {
  const ms = Date.now() - 60_000
  const creatorId = readSql<{ creator_id: string }>('SELECT creator_id FROM routines WHERE id = ?', routineId)[0]!.creator_id
  const { date: day } = localSlot(1)
  writeSql(
    `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, reason, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, started_at_ms, ended_at_ms, run_id, outcome, failure, result_text)
     VALUES (?, ?, 'scheduled', ?, '06:00', ?, ?, ?, 'ended', NULL, ?, ?, 'x', '{}', 1, ?, ?, ?, ?, NULL, 'failed', 'run_failed', NULL)`,
    `${routineId}|${day}|06:00|f`, routineId, day, BRAND_TZ, ms, ms + 600_000, `rc_e2eFail${routineId.slice(3, 15)}`, `rs_e2efail${routineId.slice(3, 9)}`, creatorId, ms, ms, ms + 30_000,
  )
}

/** Retire a routine a spec didn't seed itself (a chat made it) with the others. */
export const trackRoutine = (id: string): void => { seeded.push(id) }

/** The wall `hour:minute` the brand's zone shows `minutesAgo` before now, and its local date. */
export function localSlot(minutesAgo: number, tz: string = BRAND_TZ): { hour: number; minute: number; date: string; time: string } {
  const c = localClock(Date.now() - minutesAgo * 60_000, tz)
  const pad = (n: number) => String(n).padStart(2, '0')
  return { hour: c.hour, minute: c.minute, date: c.date, time: `${pad(c.hour)}:${pad(c.minute)}` }
}

export interface SlotRow {
  slot_key: string
  routine_id: string
  kind: 'scheduled' | 'manual'
  state: string
  reason: string | null
  local_date: string
  local_time: string | null
  chat_id: string
  run_id: string | null
  turn_id: string | null
  outcome: string | null
  failure: string | null
  result_text: string | null
}
const SLOT_COLUMNS = 'slot_key, routine_id, kind, state, reason, local_date, local_time, chat_id, run_id, turn_id, outcome, failure, result_text'
export const slotsOf = (id: string): SlotRow[] => readSql<SlotRow>(`SELECT ${SLOT_COLUMNS} FROM routine_slots WHERE routine_id = ? ORDER BY claimed_at_ms, slot_key`, id)

/** The distinct turns a routine slot's chat holds in P3's history (a second source beside the slot row). */
export const turnsInChat = (chatId: string): number => readSql<{ n: number }>('SELECT COUNT(DISTINCT turn_id) AS n FROM chat_messages WHERE chat_id = ?', chatId)[0]!.n

/** Waits until the routine has a slot satisfying `ok`, by polling the slot rows (no fixed sleep). */
export async function slotWhere(id: string, what: string, ok: (s: SlotRow) => boolean, timeout = 180_000): Promise<SlotRow> {
  let found: SlotRow | undefined
  await expect.poll(() => (found = slotsOf(id).find(ok)) !== undefined, { timeout, message: what }).toBe(true)
  return found!
}

/**
 * Calls off the run a Run now started. Its turn is the system's, so no person can stop it: an Admin's pause cancels it, and
 * the brand is resumed at once. For a spec that only checks the route: with no container the turn may wait in the placement
 * queue, retried every 5 s, and after 30 s the health signal `pool_shortfall` is red for every later spec. One already
 * sent to a runner takes a minute to end, but never waits in that queue again, so nothing here waits for it.
 */
export async function callOffRunNow(request: APIRequestContext, id: string): Promise<void> {
  await slotWhere(id, 'the Run now to start its turn', s => s.turn_id !== null)
  // Resumed before either answer is checked: a failed pause must not leave the brand paused for the specs after it.
  const paused = await call(request, actor('admin'), 'POST', '/api/pause', { json: {} })
  const resumed = await call(request, actor('admin'), 'POST', '/api/resume', { json: {} })
  for (const r of [paused, resumed]) expect(r.status, r.text).toBe(200)
}

/** Soft-deletes (and switches off) every routine this spec seeded, so no later pass touches them. */
export function retireRoutines(): void {
  for (const id of seeded.splice(0)) writeSql('UPDATE routines SET enabled = 0, deleted_at_ms = ?, updated_at_ms = ?, rev = rev + 1 WHERE id = ?', Date.now(), Date.now(), id)
}

export const routineRow = (id: string) =>
  readSql<{ rev: number; enabled: number; deleted_at_ms: number | null; checked_until_ms: number; creator_id: string; need: number; source_chat_id: string | null }>(
    'SELECT rev, enabled, deleted_at_ms, checked_until_ms, creator_id, need, source_chat_id FROM routines WHERE id = ?', id)[0]

export const memberIdOf = async (request: APIRequestContext, who: Actor): Promise<string> => (await me(request, who)).memberId

/** The brand's stage, set as the Admin. */
export async function setStage(request: APIRequestContext, stage: 'Watch' | 'Act' | 'Run'): Promise<void> {
  const done = await putSetting(request, actor('admin'), 'technical', 'stage', stage)
  expect(done.status, done.text).toBe(200)
}

/** Every P4 route (access rows 52 to 66) as `<method> <pattern>`: the specs' 401 sweep keys on these, with cases.ts's requests. */
export const P4_ROUTES: readonly string[] = [
  'GET /api/routines', 'PUT /api/routines/:id/enabled', 'POST /api/routines/:id/run', 'POST /api/routines/:id/delete', 'POST /api/routines/:id/restore',
  'GET /api/routines/:id/runs',
  'GET /api/today', 'PUT /api/today/:id/aside',
  'GET /api/activity', 'GET /api/notifications', 'POST /api/notifications/read',
  'GET /api/library', 'POST /api/library/uploads', 'GET /api/library/:id/download', 'POST /api/library/delete', 'POST /api/library/restore',
]

// ---------- the local D1 and R2 the test build keeps, read by the spec itself (the canary sweep) ----------

const persistV3 = fileURLToPath(new URL('../../.wrangler/test-build/v3/', import.meta.url))

/** Every row of every table of the test build's local D1, as one text (JSON per table), read when called. Skips with the rest where there is none. */
export function dumpLocalD1(): string {
  test.skip(!!process.env.E2E_TEST_BUILD_REMOTE, 'a deployed test build has no local D1 to dump')
  const out: string[] = []
  for (const file of readdirSync(join(persistV3, 'd1'), { recursive: true, withFileTypes: true }).filter(d => d.isFile() && d.name.endsWith('.sqlite')).map(d => join(d.parentPath, d.name))) {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout = 10000')
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) {
        out.push(`-- ${name}\n${JSON.stringify(db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all(), (_k, v) => (typeof v === 'bigint' ? String(v) : v))}`)
      }
    } finally {
      db.close()
    }
  }
  expect(out.length, 'the local D1 has tables').toBeGreaterThan(0)
  return out.join('\n')
}

/** Every file of the test build's local R2 (object blobs and the metadata store), as latin1 text (a needle is ASCII either way), read when called. */
export function readLocalR2(): { path: string; text: string }[] {
  test.skip(!!process.env.E2E_TEST_BUILD_REMOTE, 'a deployed test build has no local R2 to read')
  const files = readdirSync(join(persistV3, 'r2'), { recursive: true, withFileTypes: true }).filter(d => d.isFile()).map(d => join(d.parentPath, d.name))
  return files.map(path => ({ path, text: readFileSync(path).toString('latin1') }))
}
