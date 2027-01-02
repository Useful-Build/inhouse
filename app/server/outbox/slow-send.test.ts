// A slow connected write must not hold BrandAgent's task pass, and must never be sent twice. Ways it can go wrong:
//  1. a send whose hub call hangs keeps the scheduler's pass from running another due task (a turn's watch, its flush)
//     until the call's 90 s limit;
//  2. the hand-back sends the action a second time (a second run of its task, a pass beside the call), or loses the
//     result (never stored, or stored without the delivery to the chat that follows every send);
//  3. a send that finishes in time is changed by the hand-back, or a failure before it stops being retried;
//  4. a failure after the hand-back loses the row (it must stay `sending` for the sweep) or its delivery, a result that
//     lands after the sweep's `needs_check` overwrites it, or the pass ends with no delivery asked for;
//  5. a second send for the same connected account, or the next pass of a batch already sending, starts its call while the
//     first is still out; or the batch that waited is never run again.
// The real scheduler on a real BrandAgent's SQLite, the real send handler and real D1; only the hub binding is a fake.
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { alarmPort, createScheduler } from '../do/brand-agent/scheduler.ts'
import type { TaskContext, TaskHandler, TaskResult } from '../do/brand-agent/scheduler.ts'
import { DELIVER_KIND, withDelivery } from '../do/brand-agent/asks.ts'
import type { WriteGateway } from '../../hub/index/contract.ts'
import { lastLineId, linesSince } from '../db/test-support.ts'
import { itemHub, itemsOf, pass } from './batch/test-support.ts'
import { AccountOrder, sendAction, outboxSendWith } from './dispatch.ts'
import type { Detach } from './dispatch.ts'
import { SEND_KIND, sendTaskId } from './send-task.ts'
import { sweepOutbox } from './sweep.ts'
import { timing } from './timing.ts'
import { ASKER, fakeHub, fresh, notices, outbox, requestCtx, rowOf, tagArgs, unreleasedUses, world, tagGrant } from './test-support.ts'

const db = env.DB
/** Far past the wall clock, so the runtime never fires an alarm of its own: only `runDurableObjectAlarm` does. */
const T = 4_102_444_800_000
const HOLD = 10_000
/** The hand-back's wait in these tests (the product's is `timing().detachSendMs`). */
const AFTER_MS = 20
const SLOW_MS = 250

beforeEach(() => world(db))

/** `n` approved rows for the same shop (orders 1 to n), under one grant. */
async function approvedRows(n: number): Promise<string[]> {
  await tagGrant(db, { perDay: 5 })
  const ids: string[] = []
  for (let k = 1; k <= n; k++) {
    const r = await outbox(db, () => T).request(requestCtx({ nowMs: T }), { operation: 'shopify.order.tag_add', args: tagArgs(k) }, { mode: 'tool' })
    if (r.outcome !== 'approved') throw new Error(`expected a run, got ${r.outcome}`)
    ids.push(r.action.id)
  }
  return ids
}
const approvedRow = async (): Promise<string> => (await approvedRows(1))[0]!

/** A hub that answers the first call `slowMs` in, on a timer of the object's own (a real binding's reply arrives as its own event), and the rest at once. */
function slowGateway(inner: ReturnType<typeof fakeHub>, before: () => void = () => {}): WriteGateway {
  let first = true
  return {
    async runAction(req) {
      const answer = await inner.gateway.runAction(req)
      before()
      if (first) {
        first = false
        await new Promise<void>(r => { setTimeout(r, SLOW_MS) })
      }
      return answer
    },
  }
}

/** A BrandAgent whose scheduler runs `handlers`, its context holding the fake hub as the write binding. */
async function brand(handlers: Record<string, TaskHandler>, hubBinding: unknown, objectDb: D1Database = env.DB) {
  const stub = env.BRAND_AGENT.getByName(`slow-send-${fresh('o')}`)
  const clock = { now: T + HOLD }
  const sched = await runInDurableObject(stub, (instance, state) => {
    state.storage.sql.exec('DELETE FROM due_tasks')
    const s: ReturnType<typeof createScheduler> = createScheduler({
      sql: state.storage.sql, alarm: alarmPort(state.storage), now: () => clock.now, handlers,
      context: nowMs => ({ nowMs, env: { ...env, DB: objectDb, HUB_WRITE: hubBinding }, scheduler: s, paused: false, pauseGen: 0, waitUntil: (w: Promise<unknown>) => state.waitUntil(w) }) as unknown as TaskContext,
    })
    ;(instance as unknown as { alarm: () => Promise<void> }).alarm = () => s.alarm()
    return s
  })
  const ids = () => runInDurableObject(stub, (_i, state) => state.storage.sql.exec<{ id: string }>('SELECT id FROM due_tasks ORDER BY id').toArray().map(r => r.id))
  const alarm = () => runInDurableObject(stub, (_i, state) => state.storage.getAlarm())
  return { stub, sched, clock, ids, alarm }
}

describe('a slow connected write and the task pass', () => {
  it('a due turn-watch runs while the call is out; the call is made once; the result lands, then its delivery runs', async () => {
    const id = await approvedRow()
    // The tool answers 250 ms in, on a timer of the object's own (the reply of a real binding arrives as its own event).
    const inner = fakeHub(db, () => 'ok')
    const gateway: WriteGateway = {
      async runAction(req) {
        const answer = await inner.gateway.runAction(req)
        await new Promise<void>(r => { setTimeout(r, SLOW_MS) })
        return answer
      },
    }
    // Resolves when the send's background part has stored its result and asked for its delivery.
    let landed!: () => void
    const landing = new Promise<void>(r => { landed = r })
    const send = outboxSendWith(AFTER_MS)
    const seen: { rowWhileWatching?: string; callsWhileWatching?: number; secondRun?: unknown; landedInTime?: boolean } = {}
    const ran: string[] = []
    const b = await brand({
      [SEND_KIND]: withDelivery((task, ctx, delivered) => send(task, ctx, () => { delivered(); landed() })),
      'turn-watch': async (): Promise<TaskResult> => {
        ran.push('turn-watch')
        // The pass reached this task while the call is still out.
        seen.rowWhileWatching = (await rowOf(db, id))?.state
        seen.callsWhileWatching = inner.calls.length
        // A second run of the send task finds the row claimed and sends nothing.
        const second = fakeHub(db, () => 'ok')
        seen.secondRun = [await sendAction(id, {
          db, nowMs: T + HOLD, hub: second.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 },
        }), second.calls.length]
        // Hold the pass open until the send's background part is done: the test's runtime has no event of its own to
        // run it on once the alarm has returned.
        seen.landedInTime = await Promise.race([landing.then(() => true), new Promise<boolean>(r => { setTimeout(() => r(false), 5 * SLOW_MS) })])
        return { done: true }
      },
      [DELIVER_KIND]: async (): Promise<TaskResult> => { ran.push(`deliver:${(await rowOf(db, id))?.state}`); return { done: true } },
    }, gateway)
    await runInDurableObject(b.stub, () => {
      b.sched.schedule({ id: sendTaskId(id), kind: SEND_KIND, dueAtMs: T })
      b.sched.schedule({ id: 'turn-watch:t1', kind: 'turn-watch', dueAtMs: T + 1 })
    })
    await b.sched.settled()

    expect(await runDurableObjectAlarm(b.stub)).toBe(true)
    expect(seen).toEqual({ rowWhileWatching: 'sending', callsWhileWatching: 1, secondRun: [{ kind: 'not_claimed' }, 0], landedInTime: true })
    expect(inner.calls).toHaveLength(1)
    expect(await rowOf(db, id)).toMatchObject({ state: 'sent', attempt: 1 })
    // The delivery the send task asked for on its return was asked for again when the result landed: it runs once, on the
    // final state, not on `sending`.
    expect(ran).toEqual(['turn-watch', 'deliver:sent'])
    expect(await b.ids()).toEqual([])
  })
})

describe('the hand-back at the dispatcher', () => {
  const dispatch = (id: string, detach: Detach, mode: Parameters<typeof fakeHub>[1], timeoutMs = 1_000) => {
    const hub = fakeHub(db, mode)
    const run = sendAction(id, {
      db, nowMs: T + HOLD, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs, detach,
    })
    return { hub, run }
  }

  it('a send that finishes in time answers as it always did', async () => {
    const id = await approvedRow()
    const d = dispatch(id, { afterMs: 5_000, tail: () => { throw new Error('nothing to hand back') } }, () => 'ok')
    expect(await d.run).toEqual({ kind: 'sent', ref: 'vip' })
    expect(await rowOf(db, id)).toMatchObject({ state: 'sent' })
  })

  it('a call that outlives the hand-back, then times out, is stored as a check by the background part', async () => {
    const id = await approvedRow()
    const tails: Promise<void>[] = []
    const d = dispatch(id, { afterMs: AFTER_MS, tail: p => tails.push(p) }, () => 'hang', 60)
    expect(await d.run).toEqual({ kind: 'in_flight' })
    expect(await rowOf(db, id)).toMatchObject({ state: 'sending' })
    await Promise.all(tails)
    expect(await rowOf(db, id)).toMatchObject({ state: 'needs_check' })
    // Never sent again: a later run of the task finds a row that is no longer approved.
    const again = dispatch(id, { afterMs: AFTER_MS, tail: () => {} }, () => 'ok')
    expect(await again.run).toEqual({ kind: 'not_claimed' })
    expect(again.hub.calls).toHaveLength(0)
    d.hub.release({ ok: true, value: { ref: 'vip' } })
  })

  it('a failure before the hand-back still rejects, so the task retries as before', async () => {
    const id = await approvedRow()
    await db.prepare("UPDATE outbox_actions SET scope_json = '{}' WHERE id = ?").bind(id).run()
    const d = dispatch(id, { afterMs: AFTER_MS, tail: () => {} }, () => 'ok')
    await expect(d.run).rejects.toThrow(/no shop/)
  })
})

/** The test D1 with its writes failing from the moment `fail.on` is set (reads keep working). */
function flakyDb(fail: { on: boolean }): D1Database {
  return new Proxy(db, {
    get(target, key) {
      if (key === 'batch') return (...args: Parameters<D1Database['batch']>) => (fail.on ? Promise.reject(new Error('d1 down')) : target.batch(...args))
      const v = Reflect.get(target, key) as unknown
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}
const staleAt = async (id: string) => (await rowOf(db, id))!.claimed_at_ms! + timing().staleSendingMs + 1
const sweepAt = (nowMs: number) => {
  const note = notices()
  return { note, run: sweepOutbox({ db, nowMs, state: () => ({ paused: false, pauseGen: 0 }), scheduler: { ensure: () => {} }, notify: note.notify, requestId: fresh('sw') }) }
}

describe('what happens to the row when the background part goes wrong', () => {
  it('a failure after the hand-back is logged and its delivery still asked for; the row stays sending until the sweep makes it a check, with no second call', async () => {
    const id = await approvedRow()
    const fail = { on: false }
    const inner = fakeHub(db, () => 'ok')
    let landed!: () => void
    const landing = new Promise<void>(r => { landed = r })
    const send = outboxSendWith(AFTER_MS)
    const ran: string[] = []
    const b = await brand({
      [SEND_KIND]: withDelivery((task, ctx, delivered) => send(task, ctx, () => { delivered(); landed() })),
      // Holds the pass open until the send's background part is done (the test's runtime has no event of its own to run it on).
      'turn-watch': async (): Promise<TaskResult> => { await Promise.race([landing, new Promise<void>(r => { setTimeout(r, 5 * SLOW_MS) })]); return { done: true } },
      [DELIVER_KIND]: async (): Promise<TaskResult> => { ran.push(`deliver:${(await rowOf(db, id))?.state}`); return { done: true } },
    }, slowGateway(inner, () => { fail.on = true }), flakyDb(fail))
    await runInDurableObject(b.stub, () => {
      b.sched.schedule({ id: sendTaskId(id), kind: SEND_KIND, dueAtMs: T })
      b.sched.schedule({ id: 'turn-watch:t1', kind: 'turn-watch', dueAtMs: T + 1 })
    })
    await b.sched.settled()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const mark = await lastLineId(db)
    try {
      await runDurableObjectAlarm(b.stub)
      expect(errors).toHaveBeenCalledWith(expect.objectContaining({ event: 'outbox_send_detached_failed', actionId: id }))
    } finally {
      errors.mockRestore()
    }
    // The delivery was asked for after the failure too; it found the row where it was left.
    expect(ran).toEqual(['deliver:sending'])
    expect(await rowOf(db, id)).toMatchObject({ state: 'sending', attempt: 1 })

    const sweep = sweepAt(await staleAt(id))
    expect(await sweep.run).toMatchObject({ stale: 1 })
    expect(await rowOf(db, id)).toMatchObject({ state: 'needs_check' })
    expect((await linesSince(db, mark)).filter(l => l.action === 'action.needs_check')).toHaveLength(1)
    expect(sweep.note.list).toEqual([expect.objectContaining({ kind: 'needs_check', actionId: id })])
    expect(inner.calls).toHaveLength(1)
  })

  it('a failure before the hand-back rejects the send, and its retry finds the row claimed and sends nothing', async () => {
    const id = await approvedRow()
    const fail = { on: false }
    const hub = fakeHub(db, () => 'ok', () => { fail.on = true })
    const run = sendAction(id, {
      db: flakyDb(fail), nowMs: T + HOLD, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 },
      detach: { afterMs: 5_000, tail: () => { throw new Error('nothing to hand back') } },
    })
    await expect(run).rejects.toThrow(/D1 failed/)
    expect(await rowOf(db, id)).toMatchObject({ state: 'sending' })
    const retry = fakeHub(db, () => 'ok')
    const again = await sendAction(id, {
      db, nowMs: T + HOLD, hub: retry.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 },
      detach: { afterMs: AFTER_MS, tail: () => {} },
    })
    expect(again).toEqual({ kind: 'not_claimed' })
    expect(retry.calls).toHaveLength(0)
  })

  it('a result that lands after the sweep made the row a check changes nothing: no sent line, the reserved use kept', async () => {
    const id = await approvedRow()
    const tails: Promise<void>[] = []
    const hub = fakeHub(db, () => 'hang')
    const run = await sendAction(id, {
      db, nowMs: T + HOLD, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 5_000,
      detach: { afterMs: AFTER_MS, tail: p => tails.push(p) },
    })
    expect(run).toEqual({ kind: 'in_flight' })
    const uses = await unreleasedUses(db, id)
    expect(uses).toHaveLength(1)
    const mark = await lastLineId(db)
    expect(await sweepAt(await staleAt(id)).run).toMatchObject({ stale: 1 })
    expect(await rowOf(db, id)).toMatchObject({ state: 'needs_check' })
    // The call finishes and says it was sent: too late.
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      hub.release({ ok: true, value: { ref: 'vip' } })
      await Promise.all(tails)
    } finally {
      errors.mockRestore()
    }
    expect(await rowOf(db, id)).toMatchObject({ state: 'needs_check' })
    expect((await linesSince(db, mark)).map(l => l.action)).toEqual(['action.needs_check'])
    expect(await unreleasedUses(db, id)).toEqual(uses)
    expect(hub.calls).toHaveLength(1)
  })
})

describe('delivery after the pass', () => {
  it('a result that lands after the send task returned asks for its delivery: a ready task due now, and the alarm set', async () => {
    const id = await approvedRow()
    const inner = fakeHub(db, () => 'ok')
    const send = outboxSendWith(AFTER_MS)
    let object!: DurableObjectState
    let landed!: () => void
    const landing = new Promise<void>(r => { landed = r })
    const snap: { ready?: { id: string; due_at_ms: number }[]; alarm?: Promise<number | null> } = {}
    const seen: { alarm?: number | null } = {}
    const b = await brand({
      // The send task returns at once (`in_flight`); its first delivery ran and found nothing left to run. What the
      // background part asks for when the result lands is read inside the object, from its own callback.
      [SEND_KIND]: withDelivery((task, ctx, delivered) => send(task, ctx, () => {
        delivered()
        snap.ready = object.storage.sql.exec<{ id: string; due_at_ms: number }>("SELECT id, due_at_ms FROM due_tasks WHERE state = 'ready' AND kind = ?", DELIVER_KIND).toArray()
        snap.alarm = object.storage.getAlarm()
        landed()
      })),
      // Holds the pass open until then: the test's runtime has no event of its own to run the background part on.
      'turn-watch': async (): Promise<TaskResult> => {
                await Promise.race([landing, new Promise<void>(r => { setTimeout(r, 5 * SLOW_MS) })])
        seen.alarm = await snap.alarm
        return { done: true }
      },
      // Not run again: the delivery asked for when the result landed stays where this test reads it.
      [DELIVER_KIND]: async (): Promise<TaskResult> => ({ retryAtMs: T + HOLD + 3_600_000, error: 'kept for the test' }),
    }, slowGateway(inner))
    object = await runInDurableObject(b.stub, (_i, state) => state)
    await runInDurableObject(b.stub, () => {
      b.sched.schedule({ id: sendTaskId(id), kind: SEND_KIND, dueAtMs: T })
      b.sched.schedule({ id: 'turn-watch:t1', kind: 'turn-watch', dueAtMs: T + 1 })
    })
    await b.sched.settled()
    await runDurableObjectAlarm(b.stub)
    expect(await rowOf(db, id)).toMatchObject({ state: 'sent' })
    expect(snap.ready).toEqual([{ id: `${DELIVER_KIND}:${id}`, due_at_ms: T + HOLD }])
    expect(seen.alarm).toBeLessThanOrEqual(T + HOLD)
  })
})

describe('one connected account, one send at a time in the background', () => {
  it('a second send for the same account waits for the first one\'s result, then goes, after it', async () => {
    const [a, b2] = await approvedRows(2) as [string, string]
    const inner = fakeHub(db, () => 'ok')
    let landed!: () => void
    const landing = new Promise<void>(r => { landed = r })
    const send = outboxSendWith(AFTER_MS)
    const seen: { callsWhileHeld?: number; secondWhileHeld?: string } = {}
    const o = await brand({
      [SEND_KIND]: withDelivery((task, ctx, delivered) => send(task, ctx, () => { delivered(); landed() })),
      'turn-watch': async (): Promise<TaskResult> => {
        seen.callsWhileHeld = inner.calls.length
        seen.secondWhileHeld = (await rowOf(db, b2))?.state
        await Promise.race([landing, new Promise<void>(r => { setTimeout(r, 5 * SLOW_MS) })])
        return { done: true }
      },
      [DELIVER_KIND]: async (): Promise<TaskResult> => ({ done: true }),
    }, slowGateway(inner))
    await runInDurableObject(o.stub, () => {
      o.sched.schedule({ id: sendTaskId(a), kind: SEND_KIND, dueAtMs: T })
      o.sched.schedule({ id: sendTaskId(b2), kind: SEND_KIND, dueAtMs: T + 1 })
      o.sched.schedule({ id: 'turn-watch:t1', kind: 'turn-watch', dueAtMs: T + 2 })
    })
    await o.sched.settled()

    await runDurableObjectAlarm(o.stub)
    // While the first call was out the second held its call; once the first result landed it was scheduled again.
    expect(seen).toEqual({ callsWhileHeld: 1, secondWhileHeld: 'approved' })
    expect(inner.calls.map(c => c.req.actionId)).toEqual([a])
    expect(await rowOf(db, a)).toMatchObject({ state: 'sent' })
    expect(await rowOf(db, b2)).toMatchObject({ state: 'approved' })

    await runDurableObjectAlarm(o.stub)
    expect(inner.calls.map(c => c.req.actionId)).toEqual([a, b2])
    expect(await rowOf(db, b2)).toMatchObject({ state: 'sent' })
  })

  /** An approved batch of 21 orders after its first pass: 20 sent, one left, its row still `sending`. */
  async function betweenPasses(): Promise<string> {
    const port = outbox(db, () => T)
    const ask = (order: number) => port.request(requestCtx({ nowMs: T }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
    // Five cards wait on their own; the calls after them collect onto one.
    for (let k = 1; k <= 5; k++) await ask(200 + k)
    let made = await ask(100)
    for (let k = 1; k < 21; k++) made = await ask(100 + k)
    if (made.outcome !== 'collected') throw new Error(`expected a collected call, got ${made.outcome}`)
    const card = made.action
    const yes = await port.answer({ memberId: ASKER, role: 'member' }, card.id, { choice: 'approve', ifRev: card.rev, upTo: 21, totals: { records: 21, units: 21 } })
    if (!('action' in yes)) throw new Error(`answer refused: ${yes.refused.code}`)
    const hub = itemHub(db, () => 'ok')
    await pass(db, card.id, { nowMs: T, hub: hub.gateway })
    expect(hub.calls).toHaveLength(20)
    expect(await rowOf(db, card.id)).toMatchObject({ kind: 'batch', state: 'sending' })
    return card.id
  }

  it('a batch between two passes waits for a send of the same account still out, and that send\'s result runs it again', async () => {
    const batch = await betweenPasses()
    const single = await approvedRow()
    const singles = fakeHub(db, () => 'ok')
    const slow = slowGateway(singles)
    const items = itemHub(db, () => 'ok')
    let landed!: () => void
    const landing = new Promise<void>(r => { landed = r })
    const send = outboxSendWith(AFTER_MS)
    const seen: { itemCalls?: number; single?: string; batch?: string } = {}
    const o = await brand({
      [SEND_KIND]: withDelivery((task, ctx, delivered) => send(task, ctx, () => { delivered(); landed() })),
      'turn-watch': async (): Promise<TaskResult> => {
        seen.itemCalls = items.calls.length
        seen.single = (await rowOf(db, single))?.state
        seen.batch = (await rowOf(db, batch))?.state
        await Promise.race([landing, new Promise<void>(r => { setTimeout(r, 5 * SLOW_MS) })])
        return { done: true }
      },
      [DELIVER_KIND]: async (): Promise<TaskResult> => ({ done: true }),
    }, { runAction: req => (req.actionId === batch ? items.gateway : slow).runAction(req) } satisfies WriteGateway)
    await runInDurableObject(o.stub, () => {
      o.sched.schedule({ id: sendTaskId(single), kind: SEND_KIND, dueAtMs: T })
      o.sched.schedule({ id: sendTaskId(batch), kind: SEND_KIND, dueAtMs: T + 1 })
      o.sched.schedule({ id: 'turn-watch:t1', kind: 'turn-watch', dueAtMs: T + 2 })
    })
    await o.sched.settled()

    await runDurableObjectAlarm(o.stub)
    expect(seen).toEqual({ itemCalls: 0, single: 'sending', batch: 'sending' })
    expect(await rowOf(db, single)).toMatchObject({ state: 'sent' })
    expect(items.calls).toHaveLength(0)

    // The clock hasn't moved, so what runs the batch now is the landed result's wake, not the 30 s re-check.
    await runDurableObjectAlarm(o.stub)
    expect(items.calls.map(c => [c.req.item?.n, c.violation])).toEqual([[21, null]])
    expect(await rowOf(db, batch)).toMatchObject({ state: 'sent' })
    expect((await itemsOf(db, batch)).every(i => i.state === 'sent' && i.attempt === 1)).toBe(true)
  })

  it('a batch held between passes runs again on a timer when the send it waits for never wakes it', async () => {
    const batch = await betweenPasses()
    const hub = itemHub(db, () => 'ok')
    const detach = (busy: boolean): Detach => ({ afterMs: AFTER_MS, tail: () => {}, hold: () => busy })
    const held = await pass(db, batch, { nowMs: T + HOLD, hub: hub.gateway, detach: detach(true) })
    expect(held).toMatchObject({ outcome: { kind: 'not_claimed' }, again: [T + HOLD + 30_000] })
    expect(hub.calls).toHaveLength(0)
    const next = await pass(db, batch, { nowMs: T + HOLD + 30_000, hub: hub.gateway, detach: detach(false) })
    expect(next.outcome).toMatchObject({ kind: 'sent' })
    expect(hub.calls).toHaveLength(1)
  })

  it('holds a send only for the account with a send in flight, and wakes what waited once that settles', async () => {
    const order = new AccountOrder()
    let settle!: () => void
    const tail = order.track('shopify:a', new Promise<void>(r => { settle = r }))
    const woken: string[] = []
    expect(order.hold('shopify:b', () => woken.push('b'))).toBe(false)
    expect(order.hold('shopify:a', () => woken.push('a1'))).toBe(true)
    expect(order.hold('shopify:a', () => woken.push('a2'))).toBe(true)
    settle()
    await tail
    expect(woken).toEqual(['a1', 'a2'])
    expect(order.hold('shopify:a', () => woken.push('late'))).toBe(false)
  })

  it('wakes what waited even when the tail it waited on fails', async () => {
    const order = new AccountOrder()
    const woken: string[] = []
    const tail = order.track('shopify:a', Promise.reject(new Error('settle failed')))
    order.hold('shopify:a', () => woken.push('a'))
    await expect(tail).rejects.toThrow('settle failed')
    expect(woken).toEqual(['a'])
  })
})
