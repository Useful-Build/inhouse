// A slow connected write must not hold BrandAgent's task pass, and must never be sent twice. Ways it can go wrong:
//  1. a send whose hub call hangs keeps the scheduler's pass from running another due task (a turn's watch, its flush)
//     until the call's 90 s limit;
//  2. the hand-back sends the action a second time (a second run of its task, a pass beside the call), or loses the
//     result (never stored, or stored without the delivery to the chat that follows every send);
//  3. a send that finishes in time is changed by the hand-back, or a failure before it stops being retried.
// The real scheduler on a real BrandAgent's SQLite, the real send handler and real D1; only the hub binding is a fake.
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { alarmPort, createScheduler } from '../do/brand-agent/scheduler.ts'
import type { TaskContext, TaskHandler, TaskResult } from '../do/brand-agent/scheduler.ts'
import { DELIVER_KIND, withDelivery } from '../do/brand-agent/asks.ts'
import type { WriteGateway } from '../../hub/index/contract.ts'
import { POLICY_REV } from '../permissions/policy.ts'
import { insertGrant } from '../permissions/test-support.ts'
import { sendAction, outboxSendWith } from './dispatch.ts'
import type { Detach } from './dispatch.ts'
import { SEND_KIND, sendTaskId } from './send-task.ts'
import { ASKER, SHOP_GEN, fakeHub, fresh, notices, outbox, requestCtx, rowOf, tagArgs, tagKey, world } from './test-support.ts'

const db = env.DB
/** Far past the wall clock, so the runtime never fires an alarm of its own: only `runDurableObjectAlarm` does. */
const T = 4_102_444_800_000
const HOLD = 10_000
/** The hand-back's wait in these tests (the product's is `timing().detachSendMs`). */
const AFTER_MS = 20
const SLOW_MS = 250

beforeEach(() => world(db))

async function approvedRow(): Promise<string> {
  const g = `pg_${fresh('g').replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'A').slice(0, 22)}`
  await insertGrant(db, {
    id: g, holder: `member:${ASKER}`, accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add', scopeKey: await tagKey(),
    perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
  })
  const r = await outbox(db, () => T).request(requestCtx({ nowMs: T }), { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'tool' })
  if (r.outcome !== 'approved') throw new Error(`expected a run, got ${r.outcome}`)
  return r.action.id
}

/** A BrandAgent whose scheduler runs `handlers`, its context holding the fake hub as the write binding. */
async function brand(handlers: Record<string, TaskHandler>, hubBinding: unknown) {
  const stub = env.BRAND_AGENT.getByName(`slow-send-${fresh('o')}`)
  const clock = { now: T + HOLD }
  const sched = await runInDurableObject(stub, (instance, state) => {
    state.storage.sql.exec('DELETE FROM due_tasks')
    const s: ReturnType<typeof createScheduler> = createScheduler({
      sql: state.storage.sql, alarm: alarmPort(state.storage), now: () => clock.now, handlers,
      context: nowMs => ({ nowMs, env: { ...env, HUB_WRITE: hubBinding }, scheduler: s, paused: false, pauseGen: 0, waitUntil: (w: Promise<unknown>) => state.waitUntil(w) }) as unknown as TaskContext,
    })
    ;(instance as unknown as { alarm: () => Promise<void> }).alarm = () => s.alarm()
    return s
  })
  const ids = () => runInDurableObject(stub, (_i, state) => state.storage.sql.exec<{ id: string }>('SELECT id FROM due_tasks ORDER BY id').toArray().map(r => r.id))
  return { stub, sched, clock, ids }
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
