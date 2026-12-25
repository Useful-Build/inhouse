// The first store check starts by itself once the store is live, through the real tick, end and Today on the migrated
// test D1, with the hub's accounts faked. Ways it can fail, written first:
//  1. two starts for one connection: two passes, a retry, a crash between the claim and the start, an older check of the
//     same shop, or a person's own Run now beside it;
//  2. no start: the hub signs in only on a read nobody makes, a pause, a check switched off or a spent budget uses the
//     claim up, a check that read no store counts as one of it, or another shop's check counts for this one;
//  3. a new brand waits the heartbeat out instead of a minute, or an established one is looked at every minute;
//  4. an open Today isn't told that the check runs and the store is connected;
//  5. a hub that can't answer stops the pass, so other routines don't run.
import { fc, test } from '@fast-check/vitest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runs as propRuns } from '../../shared/testing/prop-runs.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import { SHOPIFY } from '../today/test-kit.ts'
import { todayStore } from '../today/store.ts'
import { START_HOLD_MICRO } from '../usage/ledger.ts'
import { routineEnd } from './end.ts'
import { firstCheckKey, FIRST_LOOK_MS } from './first-check.ts'
import { END_KIND } from './render.ts'
import type { SlotRow } from './rows.ts'
import { readRoutine, runNow, updateRoutine } from './store.ts'
import { Crash, MIN, addPerson, at, db, fresh, harness, insertRoutine, insertSlot, routine, setSetting, setZone, slotsOf, wrapD1 } from './test-kit.ts'
import type { FakeTurn, Harness } from './test-kit.ts'
import { HEARTBEAT_MS, TICK_ID, TICK_KIND, routineTick } from './tick.ts'

const CHECK = 'routine-morning-check'
const ADMIN = 'm_first_admin'
// 11:00 in New York, hours from the check's own 06:00.
const T0 = at('2026-06-01T15:00:00Z')

/** The hub: no credentials, signed out until a read, or live since a date; paused or unreachable. */
class FakeHub {
  state: 'none' | 'empty' | 'active' | 'disconnected' = 'empty'
  connectedAtMs = 0
  shop: string | undefined = 'shop-a'
  paused = false
  down = false
  reads = 0
  now: () => number
  constructor(now: () => number) { this.now = now }
  connect(ms: number, shop = this.shop) { this.state = 'active'; this.connectedAtMs = ms; this.shop = shop }
  live(): boolean { return this.state === 'active' }
  env = (d1: D1Database) => ({
    DB: d1,
    HUB: {
      ...SHOPIFY,
      callTool: async () => {
        if (this.paused) return { ok: false, error: { code: 'paused' } }
        if (this.state !== 'empty') return { ok: false, error: { code: 'not_configured' } }
        this.reads++
        this.connect(this.now(), this.shop)
        return { ok: true, value: { data: {} } }
      },
    },
    HUB_CONNECT: {
      listConnections: async () => ({ ok: true, value: [] }),
      listAccounts: async () => {
        if (this.down) throw new Error('hub down')
        return { ok: true, value: [{
          accountId: 'shopify:store', connector: 'shopify', configured: this.state !== 'none', ...(this.shop === undefined ? {} : { shop: this.shop }),
          status: { state: this.state === 'none' ? 'empty' : this.state, paused: this.paused, connectedAt: this.connectedAtMs > 0 ? { ms: this.connectedAtMs } : null },
        }] }
      },
    },
  }) as unknown as Env
}

class World {
  now = T0
  h: Harness = harness()
  hub = new FakeHub(() => this.now)
  async tick(d1: D1Database = db) {
    const task: DueTask = { id: TICK_ID, kind: TICK_KIND, gen: 1, dueAtMs: this.now, payload: null, attempts: 0 }
    // As the BrandAgent answers it: a chat whose turn hasn't ended has a live run.
    const status = (chatId: string) => ({ waiting: false, liveRunId: this.open().find(t => t.chatId === chatId)?.runId ?? null })
    await routineTick(task, { ...this.h.ctx(this.now, d1), env: this.hub.env(d1), chats: { status } })
  }
  open = (): FakeTurn[] => [...this.h.runs.turns.values()].filter(t => !t.ended)
  async end(turn: FakeTurn, ok = true) {
    const structuredOutput = ok ? { coverage: 'complete', items: [], more: [], gaps: [], leads: [] } : null
    await routineEnd({ id: turn.submit.onEnd!.id, kind: END_KIND, gen: 1, dueAtMs: this.now, attempts: 0, payload: {
      turnId: turn.turnId, runId: turn.runId, chatId: turn.chatId, outcome: ok ? 'done' : 'failed', failure: ok ? null : 'session_crashed', structuredOutput,
    } }, { ...this.h.ctx(this.now), env: this.hub.env(db) })
    turn.ended = true
  }
  pause(on: boolean) { this.h.runs.refuse = on ? () => ({ refused: { code: 'forbidden', reason: 'paused' } }) : undefined }
}

const storeCheck = () => insertRoutine(routine({ id: CHECK, origin: 'system', kind: 'morning_check', prompt_ref: 'morning-check', need: 0, creator_id: 'm_system', checked_until_ms: T0 }))
let req = 0
const by = (nowMs: number) => ({ actorId: ADMIN, requestId: `req-first-${++req}`, nowMs })
const switchTo = async (enabled: boolean, nowMs: number) =>
  expect(await updateRoutine(db, CHECK, (await readRoutine(db, CHECK))!.rev, { enabled }, by(nowMs))).toHaveProperty('ok')
const month = (spentMicro: number) => db.prepare(
  "INSERT INTO usage_months (month, cap_micro, spent_micro) VALUES ('2026-06', 0, ?) ON CONFLICT (month) DO UPDATE SET spent_micro = excluded.spent_micro").bind(spentMicro).run()
const firsts = async () => (await slotsOf(CHECK)).filter(s => s.slot_key.startsWith('first|'))
const brief = (s: SlotRow) => [s.slot_key, s.state]

let silence: ReturnType<typeof vi.spyOn>[] = []
beforeAll(async () => {
  await addPerson(ADMIN, 'admin')
  silence = (['error', 'warn', 'log'] as const).map(k => vi.spyOn(console, k).mockImplementation(() => {}))
})
afterAll(async () => {
  for (const s of silence) s.mockRestore()
  await db.prepare('DELETE FROM usage_months').run()
  await setSetting('s:cap', null)
})
async function clean() {
  await fresh()
  await db.batch([db.prepare('DELETE FROM connector_accounts'), db.prepare('DELETE FROM usage_months')])
  await setZone('America/New_York')
  await setSetting('s:cap', '$100')
  await storeCheck()
}
beforeEach(clean)

describe('a new brand', () => {
  it('signs the store in, starts its first check in the same pass, tells open pages, and shows on Today (failures 2, 4)', async () => {
    const w = new World()
    await w.tick()
    expect(w.hub.reads).toBe(1)
    expect((await firsts()).map(brief)).toEqual([[firstCheckKey(T0), 'started']])
    expect(w.h.changed).toEqual([['tools'], ['problems', 'tools']])
    expect((await todayStore({ db }).read(T0)).progress).not.toBeNull()
    await w.end(w.open()[0]!)
    for (let m = 1; m <= 30; m++) { w.now = T0 + m * MIN; await w.tick() }
    expect(w.h.runs.turns.size).toBe(1)
    expect(w.hub.reads).toBe(1)
  })

  it('is looked at every minute until then, and on the heartbeat once its first check is in (failure 3)', async () => {
    const w = new World()
    w.hub.state = 'none'
    await w.tick()
    expect(w.h.scheduler.heartbeatAt()).toBe(T0 + FIRST_LOOK_MS)
    w.now = T0 + MIN
    w.hub.state = 'empty'
    await w.tick()
    await w.end(w.open()[0]!)
    w.now = T0 + 2 * MIN
    await w.tick()
    expect(w.h.scheduler.heartbeatAt()).toBe(w.now + HEARTBEAT_MS)
  })

  it('whose first check failed gets no second one: the schedule has the next', async () => {
    const w = new World()
    await w.tick()
    await w.end(w.open()[0]!, false)
    for (let m = 1; m <= 10; m++) { w.now = T0 + m * MIN; await w.tick() }
    expect(w.h.runs.turns.size).toBe(1)
  })

  it("beside a person's own Run now waits for it, and doesn't start when that one was good (failure 1)", async () => {
    const w = new World()
    await runNow(db, CHECK, 'person-key-1', by(T0))
    await w.tick()
    expect(await firsts()).toEqual([])
    await w.end(w.open()[0]!)
    w.now = T0 + MIN
    await w.tick()
    expect(await firsts()).toEqual([])
  })

  it('a hub that is down stops nothing else, and the check starts once it answers (failure 5)', async () => {
    const w = new World()
    w.hub.down = true
    const other = await insertRoutine(routine({ creator_id: ADMIN, hour: 11, checked_until_ms: T0 - MIN }))
    await w.tick()
    expect((await slotsOf(other.id)).map(s => s.state)).toEqual(['started'])
    expect(await firsts()).toEqual([])
    w.hub.down = false
    w.now = T0 + MIN
    await w.tick()
    expect((await firsts()).map(s => s.state)).toEqual(['started'])
  })
})

describe('what holds it, then lets it go (failure 2)', () => {
  it.each<[string, (w: World, on: boolean) => Promise<unknown>]>([
    ['a paused brand', async (w, on) => w.pause(on)],
    ['the check switched off', (w, on) => switchTo(!on, w.now)],
    ["the store's access paused", async (w, on) => { w.hub.paused = on }],
    ["the month's budget spent", (_w, on) => month(on ? 100_000_000 - START_HOLD_MICRO + 1 : 0)],
  ])('%s: nothing starts or stays claimed, and it starts once that ends', async (_name, hold) => {
    const w = new World()
    await hold(w, true)
    for (let m = 0; m < 12; m++) { w.now = T0 + m * MIN; await w.tick() }
    expect(w.h.runs.turns.size).toBe(0)
    expect(await slotsOf(CHECK)).toEqual([])
    await hold(w, false)
    w.now += MIN
    await w.tick()
    expect((await firsts()).map(s => s.state)).toEqual(['started'])
  })

  it('switched off between the claim and the start: the claim is given back', async () => {
    const w = new World()
    w.h.runs.refuse = () => ({ refused: { code: 'rate_limited' } })
    await w.tick()
    expect((await firsts()).map(s => s.state)).toEqual(['claimed'])
    await switchTo(false, T0)
    w.now = T0 + MIN
    await w.tick()
    expect(await firsts()).toEqual([])
  })
})

describe('a store connected again', () => {
  const checked = async (w: World) => { await w.tick(); await w.end(w.open()[0]!) }
  it.each<[string, string | undefined, string | undefined, number]>([
    ['the same shop: its good check stands', 'shop-a', 'shop-a', 1],
    ['another shop: a first check of its own', 'shop-a', 'shop-b', 2],
    ['a shop the hub never names: taken as the same', undefined, undefined, 1],
  ])('%s', async (_name, before, after, starts) => {
    const w = new World()
    w.hub.shop = before
    await checked(w)
    w.now = T0 + 10 * MIN
    w.hub.shop = after
    w.hub.connect(w.now)
    await w.tick()
    expect(w.h.runs.turns.size).toBe(starts)
  })

  it('a check made with no store connected is none of it', async () => {
    const w = new World()
    w.hub.state = 'none'
    await runNow(db, CHECK, 'person-key-2', by(T0))
    await w.tick()
    // Another tool gave it something to read, so it ended well.
    await db.prepare("UPDATE routine_slots SET state = 'ended', ended_at_ms = ?, outcome = 'done'").bind(T0).run()
    w.now = T0 + 5 * MIN
    w.hub.connect(w.now)
    await w.tick()
    expect((await firsts()).map(s => s.state)).toEqual(['started'])
  })

  it("an established brand's checks from before slots named their store count, with no question to the hub", async () => {
    const w = new World()
    w.hub.connect(T0 - 90 * 86_400_000)
    await insertSlot({ routine_id: CHECK, local_date: '2026-05-31', claimed_at_ms: T0 - 86_400_000 })
    await w.tick()
    expect(w.h.runs.turns.size).toBe(0)
    expect(await db.prepare('SELECT 1 FROM connector_accounts').first()).toBeNull()
  })
})

it('a crash at any call of the pass starts it once, on the next pass or hours later (failure 1)', async () => {
  const count = wrapD1(db)
  await new World().tick(count.db)
  expect(count.calls()).toBeGreaterThan(10)
  for (let n = 0; n < count.calls(); n++) {
    await clean()
    const w = new World()
    await w.tick(wrapD1(db, async (_k, i) => { if (i === n) throw new Crash() }).db)
    w.now = T0 + (n % 2 === 0 ? MIN : 180 * MIN)
    await w.tick()
    expect(w.h.runs.turns.size, `a crash at call ${n}`).toBe(1)
    // One already started when the crash came is only swept hours later; none is left unsent.
    expect((await firsts()).map(s => s.state), `a crash at call ${n}`).not.toContain('claimed')
    expect(await firsts(), `a crash at call ${n}`).toHaveLength(1)
  }
})

it('a crash right after the start, then the check switched off: its turn keeps its claim, and no second one starts (failure 1)', async () => {
  const w = new World()
  const crashing = wrapD1(db)
  w.h.runs.afterSubmit = () => crashing.kill()
  await w.tick(crashing.db)
  w.h.runs.afterSubmit = undefined
  expect((await firsts()).map(brief)).toEqual([[firstCheckKey(T0), 'claimed']])
  await switchTo(false, w.now)
  w.now = T0 + MIN
  await w.tick()
  expect((await firsts()).map(brief)).toEqual([[firstCheckKey(T0), 'claimed']])
  await switchTo(true, w.now)
  w.now = T0 + 2 * MIN
  await w.tick()
  expect((await firsts()).map(brief)).toEqual([[firstCheckKey(T0), 'started']])
  expect(w.h.runs.turns.size).toBe(1)
})

// Any order of what can happen, against rules written here from the issue: per connection at most one start ever; none
// for a shop that had a good check; and once nothing holds it, a connection that is owed one has had it.
type Step = { do: 'connect'; shop: 'shop-a' | 'shop-b' } | { do: 'disconnect' | 'pause' | 'resume' | 'off' | 'on' | 'spend' | 'raise' | 'tick' | 'twoTicks' | 'crash' | 'endWell' | 'endBadly' }
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant('connect' as const), shop: fc.constantFrom('shop-a' as const, 'shop-b' as const) }) },
  { weight: 9, arbitrary: fc.record({ do: fc.constantFrom('disconnect' as const, 'pause' as const, 'resume' as const, 'off' as const, 'on' as const, 'spend' as const, 'raise' as const, 'endWell' as const, 'endBadly' as const) }) },
  { weight: 8, arbitrary: fc.record({ do: fc.constantFrom('tick' as const, 'twoTicks' as const, 'crash' as const) }) },
)
test.prop([fc.array(step, { minLength: 1, maxLength: 10 }), fc.nat(40)], { numRuns: propRuns('default') })('any order of connects, disconnects, pauses, switches and passes: never two starts for a connection, never none', async (steps, crashAt) => {
  await clean()
  const w = new World()
  w.hub.state = 'none'
  const good = new Set<string>()
  const starts = () => [...w.h.runs.turns.values()]
  const shopOf = new Map<string, string>()
  const note = () => { for (const t of starts()) if (!shopOf.has(t.turnId)) shopOf.set(t.turnId, w.hub.shop!) }
  const run = async (s: Step) => {
    w.now += MIN
    switch (s.do) {
      case 'connect': w.hub.connect(w.now, s.shop); break
      case 'disconnect': if (w.hub.state === 'active') w.hub.state = 'disconnected'; break
      case 'pause': w.pause(true); break
      case 'resume': w.pause(false); break
      case 'off': case 'on': await switchTo(s.do === 'on', w.now); break
      case 'spend': await month(100_000_000); break
      case 'raise': await month(0); break
      case 'tick': await w.tick(); break
      case 'twoTicks': await Promise.all([w.tick(), w.tick()]); break
      case 'crash': await w.tick(wrapD1(db, async (_k, i) => { if (i === crashAt) throw new Crash() }).db); break
      case 'endWell': case 'endBadly': {
        const [t] = w.open()
        // A turn ends on the store it read: with the store gone the check ends another way, which its own tests hold.
        if (t === undefined || w.hub.state !== 'active') break
        await w.end(t, s.do === 'endWell')
        if (s.do === 'endWell') good.add(shopOf.get(t.turnId)!)
      }
    }
    note()
  }
  for (const s of steps) await run(s)
  // Nothing holds it any more, and whatever runs ends.
  await run({ do: 'resume' })
  await run({ do: 'raise' })
  if ((await readRoutine(db, CHECK))!.enabled !== 1) await run({ do: 'on' })
  if (!w.hub.live()) await run({ do: 'connect', shop: 'shop-a' })
  await run({ do: 'tick' })
  while (w.open().length > 0) await run({ do: 'endBadly' })
  await run({ do: 'tick' })
  const slots = await firsts()
  expect(new Set(slots.map(s => s.chat_id)).size).toBe(slots.length)
  expect(starts().length, 'one turn per claimed connection').toBe(slots.length)
  const mine = slots.filter(s => s.slot_key === firstCheckKey(w.hub.connectedAtMs)).length
  if (!good.has(w.hub.shop!)) expect(mine, 'the connection now has had its start').toBe(1)
}, 120_000)
