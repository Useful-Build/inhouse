// The store check's one automatic second try after the model service ended it (retry.ts), through the real tick, end and
// Today on the migrated test D1. Ways it can fail, written down first: (1) two second tries for one check, or one of a
// second try; (2) one for a check that failed for another reason, our own limits included; (3) one after an edit, a
// switch, a delete, a newer run or the check's window, or none because a Run now failed too; (4) a restart loses it;
// (5) a clock change moves it by an hour; (6) Today calls the check final while one is to come, or promises one that isn't.
import { fc } from '@fast-check/vitest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runs as propRuns } from '../../shared/testing/prop-runs.ts'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { checkTimeBoxed } from '../testing/time-boxed.ts'
import { todayStore } from '../today/store.ts'
import { SHOPIFY } from '../today/test-kit.ts'
import { routineEnd } from './end.ts'
import { END_KIND } from './render.ts'
import { RETRY_AFTER_MS, retrySlotKey } from './retry.ts'
import type { RoutineRow, SlotRow } from './rows.ts'
import { deleteRoutine, readRoutine, runNow, updateRoutine } from './store.ts'
import type { RoutinePatch } from './store.ts'
import { Crash, MIN, addPerson, at, db, fresh, harness, insertRoutine, insertSlot, routine, setZone, slotsOf, wrapD1 } from './test-kit.ts'
import type { FakeTurn, Harness } from './test-kit.ts'

const CHECK = 'routine-morning-check'
const ADMIN = 'm_retry_admin'
// 2026-06-01 is a Monday; New York is on EDT (06:00 local = 10:00Z).
const SIX = at('2026-06-01T10:00:00Z')
const KEY = `${CHECK}|2026-06-01|06:00`

const storeCheck = (over: Partial<RoutineRow> = {}) => insertRoutine(routine({
  id: CHECK, origin: 'system', kind: 'morning_check', prompt_ref: 'morning-check', need: 0, creator_id: 'm_system', checked_until_ms: SIX - MIN,
  missed: 'catch_up', catch_up_within_min: 120, ...over,
}))

type End = Pick<TurnEndPayload, 'outcome' | 'failure' | 'structuredOutput' | 'apiStatus' | 'ownLimit'>
const DOWN: End = { outcome: 'failed', failure: 'sdk_error', structuredOutput: null, apiStatus: 529 }
const FOUND_NOTHING: End = { outcome: 'done', failure: null, structuredOutput: { coverage: 'complete', items: [], more: [], gaps: [], leads: [] } }

/** The turn's end as the BrandAgent delivers it, with Shopify connected. */
async function end(h: Harness, turn: FakeTurn, nowMs: number, e: End): Promise<void> {
  const ctx = h.ctx(nowMs)
  const HUB_CONNECT = { listConnections: async () => ({ ok: true, value: [] }), listAccounts: async () => ({ ok: true, value: [] }) }
  await routineEnd(
    { id: turn.submit.onEnd!.id, kind: END_KIND, gen: 1, dueAtMs: nowMs, attempts: 0, payload: { turnId: turn.turnId, runId: turn.runId, chatId: turn.chatId, ...e } },
    { ...ctx, env: { DB: db, HUB: SHOPIFY, HUB_CONNECT } as unknown as Env },
  )
  turn.ended = true
}
const openTurn = (h: Harness): FakeTurn => {
  const open = [...h.runs.turns.values()].filter(t => !t.ended)
  if (open.length !== 1) throw new Error(`${open.length} open turns`)
  return open[0]!
}
/** The 6:00 AM check, ended two minutes in. */
async function checkEnded(e: End, over: Partial<RoutineRow> = {}): Promise<Harness> {
  const h = harness()
  await storeCheck(over)
  await h.tick(SIX)
  await end(h, openTurn(h), SIX + 2 * MIN, e)
  return h
}
const DUE = SIX + 2 * MIN + RETRY_AFTER_MS

let req = 0
const by = (nowMs: number) => ({ actorId: ADMIN, requestId: `req-retry-${++req}`, nowMs })
async function edit(p: RoutinePatch, nowMs: number): Promise<void> {
  const r = await readRoutine(db, CHECK)
  expect(await updateRoutine(db, CHECK, r!.rev, p, by(nowMs))).toHaveProperty('ok')
}
const states = async () => (await slotsOf(CHECK)).map(s => [s.slot_key, s.state, s.failure ?? s.reason])
const cards = async (nowMs: number) => (await todayStore({ db }).read(nowMs)).items.map(i => [i.title, i.sub])

let silence: ReturnType<typeof vi.spyOn>[] = []
beforeAll(async () => {
  await addPerson(ADMIN, 'admin')
  silence = [vi.spyOn(console, 'error').mockImplementation(() => {}), vi.spyOn(console, 'warn').mockImplementation(() => {})]
})
afterAll(() => { for (const s of silence) s.mockRestore() })
beforeEach(async () => {
  await fresh()
  await setZone('America/New_York')
})

describe('a scheduled check the model service ended', () => {
  it('tries once more 45 minutes after it ended, in a slot and a turn of its own, and never a third time; Today says so until then', async () => {
    const first = await checkEnded(DOWN)
    expect(await cards(SIX + 3 * MIN)).toEqual([
      ["The 6:00 AM check didn't finish", "The model service wasn't available. It tries again by itself at 6:47 AM. Nothing from that run was saved."],
    ])
    // A restart: nothing of the first object is left but its D1.
    const h = harness()
    await h.tick(DUE - MIN)
    expect(h.runs.turns.size).toBe(0)
    expect(h.scheduler.heartbeatAt()).toBe(DUE)
    await h.tick(DUE)
    await h.tick(DUE)
    expect(await states()).toEqual([[KEY, 'ended', 'model_unavailable'], [retrySlotKey(KEY), 'started', null]])
    expect(openTurn(h).chatId).not.toBe([...first.runs.turns.values()][0]!.chatId)
    expect(await cards(DUE + MIN)).toEqual([])
    await end(h, openTurn(h), DUE + 2 * MIN, DOWN)
    expect(await cards(DUE + 3 * MIN)).toEqual([["The 6:00 AM check didn't finish", "The model service wasn't available. Nothing from that run was saved."]])
    for (let m = 5; m <= 180; m += 5) await h.tick(DUE + m * MIN)
    expect(await states()).toHaveLength(2)
  })

  it('a second try that works is the day\'s check', async () => {
    const h = await checkEnded(DOWN)
    await h.tick(DUE)
    await end(h, openTurn(h), DUE + 3 * MIN, FOUND_NOTHING)
    const today = await todayStore({ db }).read(DUE + 4 * MIN)
    expect(today.check.lastAt?.ms).toBe(DUE + 3 * MIN)
    expect(today.items.filter(i => i.title.includes("didn't finish"))).toEqual([])
  })

  it('a paused brand: the second try is refused, and that was the one', async () => {
    const h = await checkEnded(DOWN)
    h.runs.refuse = () => ({ refused: { code: 'forbidden', reason: 'paused' } })
    await h.tick(DUE)
    h.runs.refuse = undefined
    await h.tick(DUE + 10 * MIN)
    expect(await states()).toEqual([[KEY, 'ended', 'model_unavailable'], [retrySlotKey(KEY), 'refused', 'paused']])
  })

  it.each<[string, string, string]>([
    ['clocks go back', '2026-11-01T05:30:00Z', '1:17 AM'],
    ['clocks go forward', '2026-03-08T06:30:00Z', '3:17 AM'],
  ])('%s that night: the wait is still 45 minutes, once', async (_name, dueIso, clock) => {
    const due = at(dueIso)
    const h = harness()
    await storeCheck({ hour: 1, minute: 30, checked_until_ms: due - MIN })
    await h.tick(due)
    await end(h, openTurn(h), due + 2 * MIN, DOWN)
    expect((await cards(due + 3 * MIN))[0]![1]).toContain(`at ${clock}.`)
    for (let m = 2; m <= 180; m += 5) await h.tick(due + m * MIN)
    const slots = await slotsOf(CHECK)
    expect(slots.map(s => s.claimed_at_ms)).toEqual([due, due + 2 * MIN + RETRY_AFTER_MS])
  })
})

describe('no second try', () => {
  it.each<[string, End]>([
    ['our own budget wait', { ...DOWN, apiStatus: 503, ownLimit: 'budget_wait' }],
    ['a check too long for the model', { ...DOWN, apiStatus: 400, ownLimit: 'input_too_long' }],
    ["the brand's spending limit", { ...DOWN, failure: 'cap_reached', apiStatus: 400 }],
    ['a failure with no status', { outcome: 'failed', failure: 'sdk_error', structuredOutput: null }],
    ['an unusable result', { ...FOUND_NOTHING, structuredOutput: { nope: true } }],
    ['a check someone stopped', { outcome: 'stopped', failure: null, structuredOutput: null }],
    ['a check that worked', FOUND_NOTHING],
  ])('after %s', async (_name, e) => {
    const h = await checkEnded(e)
    for (let m = 3; m <= 130; m += 5) await h.tick(SIX + m * MIN)
    expect(await slotsOf(CHECK)).toHaveLength(1)
    expect((await cards(SIX + 5 * MIN)).flat().join(' ')).not.toContain('tries again')
  })

  it.each<[string, (h: Harness) => Promise<void>]>([
    ['switched off', async () => edit({ enabled: false }, SIX + 5 * MIN)],
    ['switched off and on again', async () => { await edit({ enabled: false }, SIX + 5 * MIN); await edit({ enabled: true }, SIX + 6 * MIN) }],
    ['edited', async () => edit({ hour: 9 }, SIX + 5 * MIN)],
    ['deleted', async () => { await deleteRoutine(db, CHECK, 1, by(SIX + 5 * MIN)) }],
    ['run by hand, and the run is still going', async h => { await runNow(db, CHECK, 'by-hand-01', by(SIX + 5 * MIN)); await h.tick(SIX + 5 * MIN) }],
    ['run by hand with a result', async h => {
      await runNow(db, CHECK, 'by-hand-01', by(SIX + 5 * MIN))
      await h.tick(SIX + 5 * MIN)
      await end(h, openTurn(h), SIX + 8 * MIN, FOUND_NOTHING)
    }],
    ['followed by a later scheduled check', async () => {
      await insertSlot({ routine_id: CHECK, local_date: '2026-06-01', claimed_at_ms: SIX + 20 * MIN, failure: 'run_failed', outcome: 'failed' })
    }],
  ])('once the routine was %s, and Today stops saying so', async (_name, act) => {
    const h = await checkEnded(DOWN)
    await act(h)
    expect((await cards(SIX + 25 * MIN)).flat().join(' ')).not.toContain('tries again')
    await h.tick(DUE)
    await h.tick(DUE + 5 * MIN)
    expect((await slotsOf(CHECK)).filter(s => s.slot_key === retrySlotKey(KEY))).toEqual([])
  })

  it('once the check is too old to be worth running: the object slept past the catch-up window', async () => {
    const h = await checkEnded(DOWN)
    await h.tick(SIX + 121 * MIN)
    expect(await slotsOf(CHECK)).toHaveLength(1)
    expect((await cards(SIX + 121 * MIN)).flat().join(' ')).not.toContain('tries again')
  })

  it('when the routine is switched off between the read and the write', async () => {
    const h = await checkEnded(DOWN)
    let off = false
    const d1 = wrapD1(db, async kind => {
      if (kind !== 'run' || off) return
      off = true
      await edit({ enabled: false }, DUE)
    })
    await h.tick(DUE, undefined, d1.db)
    expect(off).toBe(true)
    expect(await slotsOf(CHECK)).toHaveLength(1)
  })
})

it('a Run now that failed too leaves the second try due, and gets none of its own', async () => {
  const h = await checkEnded(DOWN)
  await runNow(db, CHECK, 'by-hand-01', by(SIX + 5 * MIN))
  await h.tick(SIX + 5 * MIN)
  await end(h, openTurn(h), SIX + 6 * MIN, DOWN)
  expect((await cards(SIX + 7 * MIN))[0]![1]).toContain('It tries again by itself at 6:47 AM.')
  await h.tick(DUE)
  await end(h, openTurn(h), DUE + MIN, DOWN)
  for (let m = 5; m <= 130; m += 5) await h.tick(DUE + m * MIN)
  expect((await slotsOf(CHECK)).map(s => s.slot_key)).toEqual([KEY, `now|${CHECK}|by-hand-01`, retrySlotKey(KEY)])
})

// ---------- any order ----------

type Op =
  | { t: 'advance'; min: number }
  | { t: 'tick'; crashAt: number | null }
  | { t: 'end'; how: 'down' | 'other' | 'found'; twice: boolean }
  | { t: 'round' }
  | { t: 'restart' | 'runNow' | 'pause' | 'switch' | 'edit' }
const op: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ t: fc.constant('advance' as const), min: fc.oneof(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 44, max: 50 }), fc.integer({ min: 44, max: 50 }), fc.integer({ min: 61, max: 400 })) }) },
  { weight: 5, arbitrary: fc.record({ t: fc.constant('tick' as const), crashAt: fc.option(fc.nat({ max: 14 }), { nil: null, freq: 2 }) }) },
  { weight: 5, arbitrary: fc.record({ t: fc.constant('end' as const), how: fc.constantFrom('down' as const, 'down' as const, 'down' as const, 'other' as const, 'found' as const), twice: fc.boolean() }) },
  { weight: 5, arbitrary: fc.record({ t: fc.constant('round' as const) }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constantFrom('restart' as const, 'runNow' as const, 'pause' as const, 'switch' as const, 'edit' as const) }) },
)
/** The model service still down one wait later: the pass that falls due then, and its run ended the same way. */
const ROUND: readonly Op[] = [{ t: 'advance', min: 46 }, { t: 'tick', crashAt: null }, { t: 'end', how: 'down', twice: false }]
const ENDS: Record<'down' | 'other' | 'found', End> = { down: DOWN, other: { ...DOWN, ownLimit: 'budget_wait' }, found: FOUND_NOTHING }

let retries = 0
describe('any order of failures, restarts, crashes, edits and runs by hand', () => {
  // Three nights: a plain one and both clock changes, each with a check at 1:30 AM and one at 6:00 AM.
  it('gives a check at most one automatic second try, and only one the model service ended', async () => {
    // Time-boxed with a floor: a run is dozens of real ticks on D1, which a loaded CI runner can stretch past the test
    // timeout with no counterexample.
    await checkTimeBoxed('one second try', fc.asyncProperty(fc.constantFrom('2026-06-01T05:30:00Z', '2026-11-01T05:30:00Z', '2026-03-08T06:30:00Z'), fc.array(op, { minLength: 6, maxLength: 24 }), async (startIso, ops) => {
      await fresh()
      let now = at(startIso)
      await storeCheck({ hour: 1, minute: 30, more_times: '06:00', checked_until_ms: now - MIN })
      let h = harness()
      const turns: FakeTurn[] = []
      let paused = false
      for (const o of [{ t: 'tick', crashAt: null } as Op, { t: 'end', how: 'down', twice: false } as Op, ...ops.flatMap(o => (o.t === 'round' ? ROUND : [o]))]) {
        if (o.t === 'advance') now += o.min * MIN
        else if (o.t === 'tick') {
          const w = wrapD1(db, async (_kind, n) => { if (n === o.crashAt) throw new Crash() })
          await h.tick(now, undefined, w.db)
          for (const t of h.runs.turns.values()) if (!turns.includes(t)) turns.push(t)
        } else if (o.t === 'end') {
          const turn = turns.find(t => !t.ended)
          if (turn) for (let i = 0; i < (o.twice ? 2 : 1); i++) await end(h, turn, now, ENDS[o.how])
        } else if (o.t === 'restart') {
          // The BrandAgent keeps its turns across a restart; the handlers keep nothing.
          const kept = h.runs
          h = harness()
          for (const [k, t] of kept.turns) h.runs.turns.set(k, t)
        } else if (o.t === 'runNow') await runNow(db, CHECK, `by-hand-${String(now)}`, by(now))
        else if (o.t === 'pause') paused = !paused
        else if (o.t === 'switch') await edit({ enabled: (await readRoutine(db, CHECK))!.enabled !== 1 }, now)
        else if (o.t === 'edit') await edit({ missed: (await readRoutine(db, CHECK))!.missed === 'skip' ? 'catch_up' : 'skip' }, now)
        h.runs.refuse = paused ? () => ({ refused: { code: 'forbidden', reason: 'paused' } }) : undefined
      }
      const slots = await slotsOf(CHECK)
      const second = slots.filter(s => s.kind === 'scheduled' && !/\|\d{2}:\d{2}$/.test(s.slot_key))
      const origins = second.map(s => {
        const origin = slots.find((x: SlotRow) => retrySlotKey(x.slot_key) === s.slot_key)
        expect(origin).toMatchObject({ kind: 'scheduled', state: 'ended', failure: 'model_unavailable', local_date: s.local_date, local_time: s.local_time, routine_rev: s.routine_rev })
        expect(origin!.slot_key).toMatch(/\|\d{2}:\d{2}$/)
        expect(s.claimed_at_ms).toBeGreaterThanOrEqual(origin!.ended_at_ms! + RETRY_AFTER_MS)
        expect(s.claimed_at_ms).toBeLessThanOrEqual(origin!.due_at_ms + 120 * MIN)
        return origin!.slot_key
      })
      expect(new Set(origins).size).toBe(origins.length)
      // One turn per slot, second tries included.
      expect(new Set(turns.map(t => t.chatId)).size).toBe(turns.length)
      retries += second.length
    }), { numRuns: propRuns('default'), floor: Math.ceil(propRuns('default') / 4), budgetMs: 15_000 })
  })
  it('and the orders drawn did make some', () => expect(retries).toBeGreaterThan(0))
})
