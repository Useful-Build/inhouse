// The scheduler's lanes: a kind that can take minutes (a store's pages, a container start) runs beside the pass. All on
// the BrandAgent's real SQLite and alarm storage. Ways they can fail, written down first:
//  1. a lane's task holds the pass, so an approved change waits for it;
//  2. a task runs twice at once: two passes overlap, or it is scheduled again or cancelled while it runs;
//  3. a lane runs two of its tasks at once or out of order (`routine-end` before `stock-reads` is done finds no stock);
//  4. an object that stops while a lane runs loses the task: no alarm is left, or none that finds it due;
//  5. the alarm spins while a lane runs, or stands in the past for a task nobody may run;
//  6. a handler that throws, a crash before the commit or a result that can't be stored rejects unhandled, leaves the lane
//     shut for good, or runs the task again at once;
//  7. a running task that re-arms itself writes over a newer schedule of its id, or undoes a cancel;
//  8. `authority-sweep` no longer goes first.
import { fc, test } from '@fast-check/vitest'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runs } from '../../../shared/testing/prop-runs.ts'
import { fakeHub, fresh, outbox, requestCtx, rowOf, tagArgs, tagKey, world, ASKER, SHOP_GEN } from '../../outbox/test-support.ts'
import { SEND_KIND, sendTaskId } from '../../outbox/send-task.ts'
import { insertGrant } from '../../permissions/test-support.ts'
import { POLICY_REV } from '../../permissions/policy.ts'
import { checkDay, stockRead } from '../../stock/plan.ts'
import { STOCK_TASK, stockReads } from '../../stock/task.ts'
import { FIGURES_TASK, todayFigures } from '../../today/figures-task.ts'
import { deferred } from '../../testing/brand-agent/core-harness.ts'
import type { Deferred } from '../../testing/brand-agent/core-harness.ts'
import { quiet } from '../../testing/in-flight.ts'
import { RunnerPool } from '../runner/pool.ts'
import { BrandAgent } from './index.ts'
import { FALLBACK_ALARM_MS, TASK_LANES, alarmPort, backoffMs, createScheduler } from './scheduler.ts'
import type { AlarmPort, SqlScheduler, TaskHandler } from './scheduler.ts'

/** Far past the wall clock, so the runtime never fires an alarm of its own. */
const T = 4_102_444_800_000
const LANES = { slow: 'one', after: 'one', other: 'two', 'pool-retry': 'two', [STOCK_TASK]: 'one', [FIGURES_TASK]: 'one' }
type Handlers = Record<string, TaskHandler<{ nowMs: number }>>
type Options = Partial<Pick<Parameters<typeof createScheduler>[0], 'afterHandler' | 'alarm'>>

interface Rig {
  state: DurableObjectState
  clock: { now: number }
  sched: SqlScheduler
  /** Another scheduler over the same storage, as a new instance of the object makes it; the old one's work never returns. */
  restart(handlers?: Handlers): Promise<SqlScheduler>
  alarm(): Promise<number | null>
  rows(): { id: string; due_at_ms: number; attempts: number; state: string }[]
  /** Each lane run started so far. */
  lanes: Promise<void>[]
  /** Every one of them has ended. */
  settled(): Promise<unknown>
}

/** One test inside a BrandAgent of its own, its seeds cleared. Everything stays in one call: a lane outlives a pass, not the object. */
function rig(handlers: Handlers, fn: (r: Rig) => Promise<void>, options: (state: DurableObjectState) => Options = () => ({})): Promise<void> {
  return runInDurableObject(env.BRAND_AGENT.getByName(`lanes-${fresh('o')}`), async (_i, state) => {
    state.storage.sql.exec('DELETE FROM due_tasks')
    await state.storage.deleteAlarm()
    const clock = { now: T }
    const lanes: Promise<void>[] = []
    const build = (h: Handlers) => createScheduler({
      sql: state.storage.sql, alarm: alarmPort(state.storage), now: () => clock.now, handlers: h, context: nowMs => ({ nowMs }),
      lanes: { of: LANES, waitUntil: w => { lanes.push(w); state.waitUntil(w) } }, ...options(state),
    })
    const r: Rig = {
      state, clock, sched: build(handlers),
      restart: async (h = handlers) => { r.sched = build(h); await r.sched.syncAlarm(); return r.sched },
      alarm: () => state.storage.getAlarm(),
      rows: () => state.storage.sql.exec<{ id: string; due_at_ms: number; attempts: number; state: string }>('SELECT id, due_at_ms, attempts, state FROM due_tasks ORDER BY id').toArray().map(x => ({ ...x })),
      lanes, settled: () => Promise.all(lanes),
    }
    await fn(r)
  })
}

/** No stock read stored, whatever an earlier test read. */
const noStock = () => env.DB.batch(['stock_sales_days', 'stock_levels'].map(t => env.DB.prepare(`DELETE FROM ${t}`)))

/** A handler that waits to be let go, one gate a run. */
function gated() {
  const gates: Deferred<void>[] = []
  const handler: TaskHandler<{ nowMs: number }> = async () => {
    const g = deferred()
    gates.push(g)
    await g.promise
    return { done: true }
  }
  return { gates, handler }
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('a lane beside the pass', () => {
  it('a pass ends while a lane runs, the rest of its tasks done, and leaves the alarm a little ahead, never at the running task', async () => {
    const slow = gated()
    const ran: string[] = []
    await rig({ slow: slow.handler, send: async t => { ran.push(t.id); return { done: true } } }, async r => {
      r.sched.schedule({ id: 's', kind: 'slow', dueAtMs: T - 5 })
      r.sched.schedule({ id: 'approved', kind: 'send', dueAtMs: T })
      await r.sched.alarm()
      expect(ran).toEqual(['approved'])
      expect(r.rows().map(x => x.id)).toEqual(['s'])
      expect(await r.alarm()).toBe(T + FALLBACK_ALARM_MS)
      // One approved while the lane runs is due at once, and its pass doesn't start the lane's task again.
      r.sched.schedule({ id: 'later', kind: 'send', dueAtMs: T })
      await r.sched.settled()
      expect(await r.alarm()).toBe(T)
      await r.sched.alarm()
      expect(ran).toEqual(['approved', 'later'])
      expect(slow.gates).toHaveLength(1)
      slow.gates[0]!.resolve()
      await r.settled()
      expect(r.rows()).toEqual([])
      expect(await r.alarm()).toBeNull()
    })
  })

  it('a lane takes one task at a time in due order, and another lane runs beside it', async () => {
    const log: string[] = []
    const gates = new Map<string, Deferred<void>>()
    const handler: TaskHandler<{ nowMs: number }> = async t => {
      log.push(`+${t.id}`)
      const g = deferred()
      gates.set(t.id, g)
      await g.promise
      log.push(`-${t.id}`)
      return { done: true }
    }
    await rig({ slow: handler, after: handler, other: handler }, async r => {
      r.sched.schedule({ id: 'second', kind: 'after', dueAtMs: T - 1 })
      r.sched.schedule({ id: 'first', kind: 'slow', dueAtMs: T - 2 })
      r.sched.schedule({ id: 'pool', kind: 'other', dueAtMs: T })
      await r.sched.alarm()
      expect(log).toEqual(['+first', '+pool'])
      gates.get('first')!.resolve()
      await vi.waitFor(() => expect(log).toContain('-first'))
      await r.sched.settled()
      expect(await r.alarm(), 'the lane is open: its next task is due').toBe(T - 1)
      await r.sched.alarm()
      expect(log).toEqual(['+first', '+pool', '-first', '+second'])
      gates.get('second')!.resolve()
      gates.get('pool')!.resolve()
      await r.settled()
      expect(r.rows()).toEqual([])
    })
  })

  it('authority-sweep still goes before a lane task that was due earlier', async () => {
    const started: string[] = []
    const handler: TaskHandler<{ nowMs: number }> = async t => { started.push(t.kind); return { done: true } }
    await rig({ slow: handler, 'authority-sweep': handler }, async r => {
      r.sched.schedule({ id: 's', kind: 'slow', dueAtMs: T - 100 })
      r.sched.schedule({ id: 'authority-sweep', kind: 'authority-sweep', dueAtMs: T })
      await r.sched.alarm()
      expect(started).toEqual(['authority-sweep', 'slow'])
    })
  })

  it('the runtime fires the next alarm while a lane still runs', async () => {
    const slow = gated()
    const sent = deferred()
    const started = deferred()
    await runInDurableObject(env.BRAND_AGENT.getByName(`lanes-${fresh('o')}`), async (instance, state) => {
      ;(instance as unknown as { alarm: () => Promise<void> }).alarm = async () => {}
      await state.storage.deleteAlarm()
      state.storage.sql.exec('DELETE FROM due_tasks')
      const real = alarmPort(state.storage)
      // A task due on this test's clock is due now for the runtime, which fires it itself.
      const alarm: AlarmPort = { ...real, set: at => real.set(at <= T ? 1 : at) }
      const lanes: Promise<void>[] = []
      const sched = createScheduler({
        sql: state.storage.sql, alarm, now: () => T, context: nowMs => ({ nowMs }), lanes: { of: LANES, waitUntil: w => { lanes.push(w); state.waitUntil(w) } },
        handlers: { slow: (t, c) => { started.resolve(); return slow.handler(t, c) }, send: async () => { sent.resolve(); return { done: true } } },
      })
      ;(instance as unknown as { alarm: () => Promise<void> }).alarm = () => sched.alarm()
      sched.schedule({ id: 's', kind: 'slow', dueAtMs: T })
      await started.promise
      sched.schedule({ id: 'approved', kind: 'send', dueAtMs: T })
      await sent.promise
      expect(slow.gates).toHaveLength(1)
      slow.gates[0]!.resolve()
      await Promise.all(lanes)
    })
  })
})

describe('never twice at once', () => {
  it('scheduled again while it runs: overlapping passes leave it be, its result is dropped, and the new one runs after', async () => {
    const payloads: unknown[] = []
    const slow = gated()
    await rig({ slow: (t, c) => { payloads.push(t.payload); return slow.handler(t, c) } }, async r => {
      r.sched.schedule({ id: 's', kind: 'slow', dueAtMs: T, payload: 'old' })
      await Promise.all([r.sched.alarm(), r.sched.alarm()])
      r.sched.schedule({ id: 's', kind: 'slow', dueAtMs: T, payload: 'new' })
      await Promise.all([r.sched.alarm(), r.sched.alarm()])
      expect(payloads).toEqual(['old'])
      slow.gates[0]!.resolve()
      await r.settled()
      expect(r.rows()).toMatchObject([{ id: 's', state: 'ready' }])
      expect(await r.alarm()).toBe(T)
      await r.sched.alarm()
      expect(payloads).toEqual(['old', 'new'])
      slow.gates[1]!.resolve()
      await r.settled()
      expect(r.rows()).toEqual([])
    })
  })

  it('cancelled while it runs, it stays cancelled', async () => {
    const slow = gated()
    await rig({ slow: slow.handler }, async r => {
      r.sched.schedule({ id: 's', kind: 'slow', dueAtMs: T })
      await r.sched.alarm()
      r.sched.cancel('s')
      slow.gates[0]!.resolve()
      await r.settled()
      expect(r.rows()).toEqual([])
      expect(await r.alarm()).toBeNull()
    })
  })
})

describe('a running task that re-arms itself', () => {
  it.each([
    ['nothing happened meanwhile: it runs again when it asked to', () => {}, [{ payload_json: '"re-arm"', due_at_ms: T + 60_000 }]],
    ['it was scheduled again: the newer one stays', (s: SqlScheduler) => s.schedule({ id: 's', kind: 'slow', dueAtMs: T, payload: 'newer' }), [{ payload_json: '"newer"', due_at_ms: T }]],
    ['it was cancelled: it stays cancelled', (s: SqlScheduler) => s.cancel('s'), []],
  ])('%s', async (_name, meanwhile, left) => {
    const go = deferred()
    let sched!: SqlScheduler
    await rig({ slow: async t => { await go.promise; sched.schedule({ id: t.id, kind: t.kind, dueAtMs: T + 60_000, payload: 're-arm' }, t); return { done: true } } }, async r => {
      sched = r.sched
      sched.schedule({ id: 's', kind: 'slow', dueAtMs: T, payload: 'first' })
      await sched.alarm()
      meanwhile(sched)
      go.resolve()
      await r.settled()
      expect(r.state.storage.sql.exec('SELECT payload_json, due_at_ms FROM due_tasks').toArray()).toEqual(left)
      expect(await r.alarm()).toBe(left[0]?.due_at_ms ?? null)
    })
  })

  it("a newer store check's stock reads run after an older check's stop at the page cap, and its plan is whole", async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await noStock()
    const newer = { slotKey: 'b', claimedAtMs: T + 1_000 }
    let pages = 0
    let r!: Rig
    const hub = { callTool: async (_scope: unknown, name: string, args: Record<string, unknown>) => {
      if (++pages === 1) {
        r.clock.now = newer.claimedAtMs
        r.sched.schedule({ id: STOCK_TASK, kind: STOCK_TASK, dueAtMs: r.clock.now, payload: newer })
      }
      if (name === 'stock_levels_page') return { ok: true, value: { data: { currency: 'USD', gone: [], items: (args.ids as string[]).map(id => ({ id, sku: null, product: 'Cap', variant: 'Large', tracked: true, available: 5, incoming: 0, vendor: null, unitCost: null, createdMs: 0, oversell: false })) } } }
      return { ok: true, value: { data: { days: [{ date: args.from, units: [{ variant: '1', n: 1 }] }], longOrders: [], nextCursor: pages <= 40 ? String(pages) : null } } }
    } }
    await rig({ [STOCK_TASK]: (t, c) => stockReads(t, { nowMs: c.nowMs, env: { ...env, HUB: hub } as never, scheduler: r.sched }) }, async rigged => {
      r = rigged
      r.sched.schedule({ id: STOCK_TASK, kind: STOCK_TASK, dueAtMs: T, payload: { slotKey: 'a', claimedAtMs: T } })
      await r.sched.alarm()
      await r.settled()
      expect(pages).toBe(40)
      expect(JSON.parse(r.state.storage.sql.exec<{ p: string }>('SELECT payload_json AS p FROM due_tasks').one().p)).toEqual(newer)
      await r.sched.alarm()
      await r.settled()
      expect(r.rows()).toEqual([])
      expect((await stockRead(env.DB, 'America/New_York', checkDay('America/New_York', newer.claimedAtMs), newer.claimedAtMs))?.variants).toHaveLength(1)
    })
  })

  it('a runner slot freed during a placement pass is offered at once, not after the usual wait', async () => {
    let pool!: RunnerPool
    await rig({ 'pool-retry': async t => { await pool.retryQueue(t); return { done: true } } }, async r => {
      pool = new RunnerPool({
        sql: r.state.storage.sql, scheduler: r.sched, now: () => r.clock.now, size: 2, runner: () => { throw new Error('no runner is asked') },
        hooks: { placementExpired: () => {}, retryPlacement: () => { pool.turnEnded('runner-0', 't_other') } },
      })
      r.state.storage.sql.exec("INSERT INTO pool_queue (turn_id, queued_at_ms) VALUES ('t_waits', ?)", T)
      r.sched.schedule({ id: 'pool-retry', kind: 'pool-retry', dueAtMs: T })
      await r.sched.alarm()
      await r.settled()
      expect(r.rows()).toMatchObject([{ id: 'pool-retry', due_at_ms: T }])
    })
  })

  it("a newer check's figures survive an older check's rate limit", async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let r!: Rig
    const hub = { callTool: async () => {
      r.sched.schedule({ id: FIGURES_TASK, kind: FIGURES_TASK, dueAtMs: T, payload: { slotKey: 'b' } })
      return { ok: false, error: { code: 'rate_limited', message: 'slow down' } }
    } }
    await rig({ [FIGURES_TASK]: (t, c) => todayFigures(t, { nowMs: c.nowMs, env: { ...env, HUB: hub } as never, scheduler: r.sched }) }, async rigged => {
      r = rigged
      r.sched.schedule({ id: FIGURES_TASK, kind: FIGURES_TASK, dueAtMs: T, payload: { slotKey: 'a' } })
      await r.sched.alarm()
      await r.settled()
      expect(r.state.storage.sql.exec('SELECT payload_json, due_at_ms FROM due_tasks').toArray()).toEqual([{ payload_json: '{"slotKey":"b"}', due_at_ms: T }])
    })
  })
})

describe('an object that stops while a lane runs', () => {
  it('leaves an alarm that wakes it, and the task runs again with nobody doing anything', async () => {
    const slow = gated()
    const again: unknown[] = []
    await rig({ slow: slow.handler }, async r => {
      r.sched.schedule({ id: 's', kind: 'slow', dueAtMs: T, payload: { page: 1 } })
      await r.sched.alarm()
      // What storage holds if the object goes now: the task as it was, and the alarm.
      expect(r.rows()).toEqual([{ id: 's', due_at_ms: T, attempts: 0, state: 'ready' }])
      expect(await r.alarm()).toBe(T + FALLBACK_ALARM_MS)
      // That alarm fires: the runtime constructs the object, then calls its `alarm()`.
      r.clock.now = T + FALLBACK_ALARM_MS
      const next = await r.restart({ slow: async t => { again.push(t.payload); return { done: true } } })
      await next.alarm()
      await r.lanes.at(-1)
      expect(again).toEqual([{ page: 1 }])
      expect(r.rows()).toEqual([])
    })
  })

  it('a real reset keeps the task and its alarm, and the new instance finds it due', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T })
    const slow = gated()
    const stub = env.BRAND_AGENT.getByName(`lanes-${fresh('o')}`)
    await runInDurableObject(stub, async (_i, state) => {
      state.storage.sql.exec('DELETE FROM due_tasks')
      const sched = createScheduler({ sql: state.storage.sql, alarm: alarmPort(state.storage), now: () => T, context: nowMs => ({ nowMs }), handlers: { [STOCK_TASK]: slow.handler }, lanes: { of: TASK_LANES, waitUntil: w => state.waitUntil(w) } })
      sched.schedule({ id: STOCK_TASK, kind: STOCK_TASK, dueAtMs: T - 1, payload: { slotKey: 's', claimedAtMs: T } })
      await sched.alarm()
      expect(slow.gates).toHaveLength(1)
      expect(await state.storage.getAlarm()).toBe(T + FALLBACK_ALARM_MS)
      await state.storage.sync()
    })
    await runInDurableObject(stub, (_i, state) => { state.abort('a new instance, as after an eviction') }).catch(() => {})
    await runInDurableObject(env.BRAND_AGENT.get(stub.id), async (_i, state) => {
      expect(state.storage.sql.exec('SELECT due_at_ms, attempts, state FROM due_tasks WHERE id = ?', STOCK_TASK).toArray()).toEqual([{ due_at_ms: T - 1, attempts: 0, state: 'ready' }])
      expect(await state.storage.getAlarm()).toBe(T - 1)
    })
  })

  it('any other wake before that alarm finds the task due at once', async () => {
    const slow = gated()
    await rig({ slow: slow.handler }, async r => {
      r.sched.schedule({ id: 's', kind: 'slow', dueAtMs: T })
      await r.sched.alarm()
      await r.restart()
      expect(await r.alarm()).toBe(T)
    })
  })
})

describe('a lane that goes wrong', () => {
  it('a throw backs off as in the pass and opens the lane; ten quarantine the task', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ran: string[] = []
    await rig({ slow: async () => { throw new RangeError('no') }, after: async t => { ran.push(t.id); return { done: true } } }, async r => {
      r.sched.schedule({ id: 's', kind: 'slow', dueAtMs: T - 1 })
      r.sched.schedule({ id: 'behind', kind: 'after', dueAtMs: T })
      await r.sched.alarm()
      await r.settled()
      await r.sched.alarm()
      await r.settled()
      expect(ran).toEqual(['behind'])
      expect(r.rows()).toEqual([{ id: 's', due_at_ms: T + 30_000, attempts: 1, state: 'ready' }])
      expect(await r.alarm()).toBe(T + 30_000)
      for (let n = 1; n < 10; n++) {
        r.clock.now += backoffMs(n - 1)
        await r.sched.alarm()
        await r.settled()
      }
      expect(r.rows()).toMatchObject([{ id: 's', attempts: 10, state: 'quarantined' }])
      expect(await r.alarm()).toBeNull()
      expect(errors.mock.calls.map(c => c[0] as unknown)).toEqual([{ event: 'due_task_quarantined', kind: 'slow', why: 'attempts' }])
    })
  })

  it("a lane's run lasts until its alarm is stored, and an alarm that can't be stored is its own failure, never a later pass's", async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const slow = gated()
    const write = deferred()
    let next: (() => Promise<void>) | null = null
    await rig({ slow: slow.handler }, async r => {
      r.sched.schedule({ id: 's', kind: 'slow', dueAtMs: T })
      r.sched.schedule({ id: 'later', kind: 'plain', dueAtMs: T + 500 })
      await r.sched.alarm()
      let over = false
      const asked = deferred()
      next = () => { asked.resolve(); return write.promise }
      void r.lanes[0]!.then(() => { over = true })
      slow.gates[0]!.resolve()
      await asked.promise
      await quiet()
      expect(over).toBe(false)
      write.reject(new Error('storage down'))
      await r.lanes[0]
      expect(errors.mock.calls.map(c => (c[0] as { event: string }).event)).toEqual(['scheduler_alarm_failed'])
      expect(await r.alarm(), 'the alarm from before still stands').toBe(T + 500)
      await expect(r.sched.settled()).resolves.toBeUndefined()
    }, state => {
      const real = alarmPort(state.storage)
      return { alarm: { ...real, set: at => { const once = next; next = null; return once === null ? real.set(at) : once() } } }
    })
  })

  it.each([
    ['a crash before the commit', (n: { left: number }): Options => ({ afterHandler: t => { if (t.kind === 'slow' && n.left-- > 0) throw new Error('crashed') } }), undefined],
    ['a result that cannot be stored', (): Options => ({}), "CREATE TRIGGER block_delete BEFORE DELETE ON due_tasks WHEN OLD.id = 's' BEGIN SELECT RAISE(ABORT, 'blocked'); END"],
  ])('%s: the lane waits 30 s, holds no other task, then runs the task again', async (_name, options, trigger) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let calls = 0
    const ran: string[] = []
    const crash = { left: 1 }
    await rig({ slow: async () => { calls++; return { done: true } }, send: async t => { ran.push(t.id); return { done: true } } }, async r => {
      if (trigger !== undefined) r.state.storage.sql.exec(trigger)
      r.sched.schedule({ id: 's', kind: 'slow', dueAtMs: T })
      await r.sched.alarm()
      await r.settled()
      await r.sched.settled()
      expect(r.rows()).toEqual([{ id: 's', due_at_ms: T, attempts: 0, state: 'ready' }])
      expect(await r.alarm()).toBe(T + FALLBACK_ALARM_MS)
      r.clock.now += 1_000
      r.sched.schedule({ id: 'approved', kind: 'send', dueAtMs: r.clock.now })
      await r.sched.settled()
      expect(await r.alarm()).toBe(r.clock.now)
      await r.sched.alarm()
      expect([ran, calls]).toEqual([['approved'], 1])
      if (trigger !== undefined) r.state.storage.sql.exec('DROP TRIGGER block_delete')
      r.clock.now = T + FALLBACK_ALARM_MS
      await r.sched.alarm()
      await r.settled()
      expect(calls).toBe(2)
      expect(r.rows()).toEqual([])
      expect(await r.alarm()).toBeNull()
    }, () => options(crash))
  })
})

// ---------- any order of events ----------

const ids = fc.constantFrom('t1', 't2', 't3', 't4')
const kinds = fc.constantFrom('slow', 'after', 'other', 'plain', 'authority-sweep')
const step = fc.oneof(
  fc.record({ schedule: ids, kind: kinds, dueIn: fc.constantFrom(0, 0, 5_000, 90_000) }),
  fc.record({ cancel: ids }),
  fc.record({ advance: fc.constantFrom(1_000, 31_000, 120_000) }),
  fc.record({ letGo: fc.nat(3), how: fc.constantFrom<'done' | 'throw' | 'retry'>('done', 'done', 'throw', 'retry') }),
  fc.constant('fire' as const), fc.constant('fire' as const), fc.constant('overlap' as const), fc.constant('restart' as const),
)

describe('any order of schedules, cancels, alarms, results and restarts', () => {
  test.prop([fc.array(step, { minLength: 1, maxLength: 30 })], { numRuns: runs('default') })(
    'one task a lane at once, never the same task twice; an alarm always stands for what is left, and never spins; every task runs',
    async steps => {
      const running: { id: string; kind: string; gate: Deferred<'done' | 'throw' | 'retry'> }[] = []
      const finished = new Set<string>()
      const bad: string[] = []
      const lane = (k: string) => (LANES as Record<string, string>)[k]
      let epoch = 0
      const handlersOf = (mine: number): Handlers => {
        const slow: TaskHandler<{ nowMs: number }> = async (t, c) => {
          const entry = { id: t.id, kind: t.kind, gate: deferred<'done' | 'throw' | 'retry'>() }
          if (running.some(r => lane(r.kind) === lane(t.kind))) bad.push(`${t.id} beside another of its lane`)
          running.push(entry)
          const how = await entry.gate.promise
          // An instance that has gone writes nothing more: its work stops here.
          if (mine !== epoch) return new Promise(() => {})
          running.splice(running.indexOf(entry), 1)
          if (how === 'throw') throw new Error('no')
          if (how === 'retry') return { retryAtMs: c.nowMs + 1_000, error: 'later' }
          finished.add(t.id)
          return { done: true }
        }
        const plain: TaskHandler<{ nowMs: number }> = async t => { finished.add(t.id); return { done: true } }
        return { slow, after: slow, other: slow, plain, 'authority-sweep': plain }
      }
      await rig(handlersOf(0), async r => {
        /** Lets a lane's task end and waits for its lane to open and arm the alarm. */
        const letGo = async (n: number, how: 'done' | 'throw' | 'retry') => {
          const one = running[n % Math.max(1, running.length)]
          if (one === undefined) return
          one.gate.resolve(how)
          await vi.waitFor(() => { if (running.includes(one)) throw new Error('still running') })
          await quiet()
        }
        const fire = async () => {
          const at = await r.alarm()
          if (at === null || at > r.clock.now) return false
          await r.sched.alarm()
          return true
        }
        const check = async (label: string, passed: boolean) => {
          await r.sched.settled()
          const at = await r.alarm()
          const shut = new Set(running.map(x => lane(x.kind)))
          const open = r.state.storage.sql.exec<{ kind: string; due_at_ms: number }>("SELECT kind, due_at_ms FROM due_tasks WHERE state = 'ready'").toArray()
            .filter(t => lane(t.kind) === undefined || !shut.has(lane(t.kind))).map(t => t.due_at_ms)
          const first = Math.min(...open)
          if (shut.size === 0) expect(at, label).toBe(open.length === 0 ? null : first)
          else {
            expect(at, label).not.toBeNull()
            expect(at, label).toBeLessThanOrEqual(Math.min(first, r.clock.now + FALLBACK_ALARM_MS))
            // Right after a pass: in the past only for a task the next one may run.
            if (passed) expect(at, label).toBe(Math.min(first, r.clock.now + FALLBACK_ALARM_MS))
          }
          expect(bad, label).toEqual([])
        }
        for (const s of steps) {
          let passed = false
          if (s === 'fire') passed = await fire()
          else if (s === 'overlap') await Promise.all([r.sched.alarm(), r.sched.alarm()])
          else if (s === 'restart') { epoch++; running.length = 0; await r.restart(handlersOf(epoch)) }
          else if ('schedule' in s) {
            // An id keeps its kind, as every id in the product does.
            const kind = r.state.storage.sql.exec<{ kind: string }>('SELECT kind FROM due_tasks WHERE id = ?', s.schedule).toArray()[0]?.kind ?? s.kind
            if (running.some(x => x.id === s.schedule && x.kind !== kind)) continue
            finished.delete(s.schedule)
            r.sched.schedule({ id: s.schedule, kind, dueAtMs: r.clock.now + s.dueIn })
          }
          else if ('cancel' in s) r.sched.cancel(s.cancel)
          else if ('advance' in s) r.clock.now += s.advance
          else await letGo(s.letGo, s.how)
          await check(JSON.stringify(s), passed)
        }
        // From here only the alarm and the tasks' own results move anything: every task left still runs.
        const left = r.rows().map(t => t.id)
        let passes = 0
        for (; (r.rows().length > 0 || running.length > 0) && passes < 100; passes++) {
          if (!await fire()) {
            if (running.length > 0) await letGo(0, 'done')
            else r.clock.now = Math.max(r.clock.now, (await r.alarm())!)
          }
          await r.sched.settled()
        }
        expect(r.rows()).toEqual([])
        expect(left.filter(id => !finished.has(id))).toEqual([])
        expect(await r.alarm()).toBeNull()
      })
    },
  )
})

// ---------- the product's own wiring ----------

describe('an approval during a store check', () => {
  const PAGES = 38
  const TZ = 'America/New_York'

  /** One approved Shopify write, its hold over. */
  async function approvedWrite(): Promise<string> {
    const g = `pg_${fresh('g').replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'A').slice(0, 22)}`
    await insertGrant(env.DB, {
      id: g, holder: `member:${ASKER}`, accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add', scopeKey: await tagKey(),
      perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
    })
    const r = await outbox(env.DB, () => T - 20_000).request(requestCtx({ nowMs: T - 20_000 }), { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'tool' })
    if (r.outcome !== 'approved') throw new Error(`expected a run, got ${r.outcome}`)
    return r.action.id
  }

  it('is sent before the check reads its next page, once, and the check still has its whole stock plan', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await world(env.DB)
    await noStock()
    const id = await approvedWrite()
    let pages = 0
    let pagesWhenSent: number | null = null
    let agent!: BrandAgent
    const store = fakeHub(env.DB, () => 'ok', () => { pagesWhenSent = pages })
    /** The store's pages: 20 of sales on the window's first day, then the stock of the 540 variants they name. */
    const hub = {
      listTools: async () => ({ ok: true, value: [] }),
      callTool: async (_scope: unknown, name: string, args: Record<string, unknown>) => {
        pages++
        if (pages === 1) await agent.poke({ kind: SEND_KIND, id: sendTaskId(id) })
        // A page answers once everything else the object can do meanwhile is done.
        for (let i = 0; i < 5; i++) await quiet()
        if (name === 'stock_levels_page') {
          return { ok: true, value: { data: { currency: 'USD', gone: [], items: (args.ids as string[]).map(v => ({ id: v, sku: null, product: 'Cap', variant: 'Large', tracked: true, available: 5, incoming: 0, vendor: null, unitCost: null, createdMs: 0, oversell: false })) } } }
        }
        const n = args.after === undefined ? 0 : Number(args.after)
        return { ok: true, value: { data: { days: [{ date: args.from, units: Array.from({ length: 27 }, (_, i) => ({ variant: String(n * 27 + i + 1), n: 1 })) }], longOrders: [], nextCursor: n < 19 ? String(n + 1) : null } } }
      },
    }
    await runInDurableObject(env.BRAND_AGENT.getByName(`lanes-${fresh('o')}`), async (_i, state) => {
      agent = new BrandAgent(state, { ...env, HUB: hub, HUB_WRITE: store.gateway } as unknown as Env)
      await quiet()
      state.storage.sql.exec('DELETE FROM due_tasks')
      state.storage.sql.exec("INSERT INTO due_tasks (id, kind, gen, due_at_ms, payload_json) VALUES (?, ?, 1, ?, ?)", STOCK_TASK, STOCK_TASK, T, JSON.stringify({ slotKey: 's', claimedAtMs: T }))
      await state.storage.setAlarm(T)
      // The runtime's part: `alarm()` when it is due, never two at once.
      const left = () => state.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM due_tasks WHERE due_at_ms <= ?', T).one().n
      for (let i = 0; i < 5_000 && left() > 0; i++) {
        const at = await state.storage.getAlarm()
        if (at !== null && at <= T) {
          await state.storage.deleteAlarm()
          await agent.alarm()
        } else await new Response('x').text()
      }
      expect(left()).toBe(0)
    })
    expect({ pages, pagesWhenSent, sends: store.calls.length }).toEqual({ pages: PAGES, pagesWhenSent: 1, sends: 1 })
    expect(await rowOf(env.DB, id)).toMatchObject({ state: 'sent', attempt: 1 })
    const plan = await stockRead(env.DB, TZ, checkDay(TZ, T), T)
    expect(plan?.variants).toHaveLength(540)
  })

  it('keeps the stock reads and what follows them in one lane, and a placement in another', () => {
    expect(TASK_LANES).toEqual({ 'stock-reads': 'store', 'routine-end': 'store', 'today-figures': 'store', 'today-summary': 'store', 'pool-retry': 'pool' })
  })
})
