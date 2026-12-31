// A batch cut off part way by a long D1 outage, its send given up by the scheduler, then brought back by the sweep. On real D1
// and the real scheduler; only the hub is a fake. Ways it can fail, written down first:
//  1. the batch stays stopped once D1 is back, or an item goes out twice;
//  2. the rest goes out on an approval past its limit, or is dropped instead of waiting on a new card, or an item that
//     went out is listed again;
//  3. a run that fails before it sends renews the approval, or a long batch still going out is cut off by its age;
//  4. a card nobody approves any more is brought back.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TaskHandler } from '../../do/brand-agent/scheduler.ts'
import { ceiling } from '../../permissions/test-support.ts'
import { inAgent } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { sendAction } from '../dispatch.ts'
import { SEND_KIND, sendTaskId } from '../send-task.ts'
import { sweepOutbox } from '../sweep.ts'
import { ASKER, fresh, notices, outbox, requestCtx, rowOf, tagArgs, tagGrant, world } from '../test-support.ts'
import { timing } from '../timing.ts'
import type { OutboxActionRow } from '../types.ts'
import { itemHub, itemsOf, pass, wideArgs } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000
let now = T0
const clock = () => now
const ME = { memberId: ASKER, role: 'member' as const }

beforeEach(async () => {
  now = T0
  await world(db)
})

/** A batch of three items approved as it was asked for: orders 100 to 102. */
async function approved(): Promise<OutboxActionRow> {
  await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 100 })
  await tagGrant(db, { unitsMax: 5 })
  const r = await outbox(db, clock).request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: wideArgs([100, 101, 102]) }, { mode: 'tool' })
  if (r.outcome !== 'approved') throw new Error(`expected approved, got ${r.outcome}`)
  return r.action
}

const taskState = (h: Harness, id: string) => h.sql.exec<{ state: string }>('SELECT state FROM due_tasks WHERE id = ?', sendTaskId(id)).toArray()[0]?.state ?? null
const sweepIn = (h: Harness) => sweepOutbox({ db, nowMs: h.clock.now, state: () => ({ paused: false, pauseGen: 0 }), scheduler: h.sched, notify: notices().notify, requestId: fresh('sweep') })

/** Three approved items: item 1 went out, D1 went away during item 2's call, and the send failed 9 more times, `everyMs` apart. */
async function stoppedMidBatch(everyMs: number, then: (h: Harness, b: OutboxActionRow, calls: () => unknown[]) => Promise<void>): Promise<void> {
  const b = await approved()
  let down = false
  const refuse = () => { throw new Error('D1 is down') }
  // D1 goes away while item 2's call is out: the call was made, its result can't be stored.
  const hub = itemHub(db, () => 'ok')
  const gateway: typeof hub.gateway = { runAction: async req => { const r = await hub.gateway.runAction(req); down ||= req.item!.n === 2; return r } }
  const send: TaskHandler = async (task, ctx) => {
    await sendAction(b.id, {
      db: down ? { prepare: refuse, batch: refuse } as unknown as D1Database : new Proxy(db, { get: (t, k) => { if (down) refuse(); const v = Reflect.get(t, k) as unknown; return typeof v === 'function' ? v.bind(t) : v } }),
      nowMs: ctx.nowMs, hub: gateway, notify: notices().notify, requestId: fresh('send'), gate: { paused: false, pauseGen: 0 },
      again: at => ctx.scheduler.schedule({ id: task.id, kind: SEND_KIND, dueAtMs: at }),
    })
    return { done: true }
  }
  await inAgent(async h => {
    h.clock.now = now
    h.sched.schedule({ id: sendTaskId(b.id), kind: SEND_KIND, dueAtMs: now })
    await h.tick(0)
    for (let i = 0; i < 9; i++) {
      h.sql.exec('UPDATE due_tasks SET due_at_ms = ?', h.clock.now + everyMs)
      await h.tick(everyMs)
    }
    expect(taskState(h, b.id)).toBe('quarantined')
    expect((await itemsOf(db, b.id)).map(i => i.state)).toEqual(['sent', 'sending', 'pending'])
    down = false
    await sweepIn(h)
    expect(taskState(h, b.id)).toBe('ready')
    expect(h.sched.quarantinedCount()).toBe(1)
    await h.tick(0)
    expect(h.sched.quarantinedCount()).toBe(0)
    const calls = () => hub.calls.map(c => [c.req.item!.n, c.violation])
    await then(h, b, calls)
    // Later sweeps and runs send nothing more.
    const sent = calls()
    h.clock.now += 60_000
    await sweepIn(h)
    await h.tick(0)
    expect(calls()).toEqual(sent)
  }, { handlers: { [SEND_KIND]: send } })
}

describe('a batch cut off by an outage', () => {
  it('a batch whose task was quarantined carries on within the approval\'s limit, and no item goes out twice', () =>
    stoppedMidBatch(60_000, async (_h, b, calls) => {
      // Item 2 may have gone out: a person checks it, and nothing sends it again.
      expect((await itemsOf(db, b.id)).map(i => i.state)).toEqual(['sent', 'needs_check', 'sent'])
      expect(calls()).toEqual([[1, null], [2, null], [3, null]])
    }))

  it('past the approval\'s limit it sends nothing more: only what never went out moves to a new card to approve', () =>
    stoppedMidBatch(3_600_000, async (_h, b, calls) => {
      expect(calls()).toEqual([[1, null], [2, null]])
      expect((await itemsOf(db, b.id)).map(i => [i.n, i.state])).toEqual([[1, 'sent'], [2, 'needs_check']])
      const cards = (await db.prepare("SELECT * FROM outbox_actions WHERE kind = 'batch' AND id <> ?").bind(b.id).all<OutboxActionRow>()).results
      expect(cards).toEqual([expect.objectContaining({ state: 'waiting', items_n: 1, lapsed_reason: 'stale_approval', approved_by: null })])
      expect((await itemsOf(db, cards[0]!.id)).map(i => [i.state, i.line])).toEqual([['pending', 'Order 102 (store-a): add “vip”']])
    }))

  // The row's own `updated_at_ms` is fresh in both: a run that fails before it sends refreshes it, and that renews nothing.
  it.each([
    ['sends the rest while its last item was tried within the limit, however old the approval', 1, ['sent', 'sent', 'sent'], [2, 3]],
    ['stops once no item was tried for the limit', 0, ['sent'], []],
  ])('a batch still sending %s', async (_name, early, states, sent) => {
    const b = await approved()
    const limit = timing().approvalMaxAgeMs
    const at = now + 3 * limit
    await db.batch([
      db.prepare("UPDATE outbox_actions SET state = 'sending', rev = rev + 1, attempt = 1, claimed_at_ms = ?, updated_at_ms = ? WHERE id = ?").bind(now, at - 1, b.id),
      db.prepare("UPDATE outbox_items SET state = 'sent', attempt = 1, claimed_at_ms = ? WHERE action_id = ? AND n = 1").bind(at - limit + early, b.id),
    ])
    const hub = itemHub(db, () => 'ok')
    await pass(db, b.id, { nowMs: at, hub: hub.gateway })
    expect((await itemsOf(db, b.id)).map(i => i.state)).toEqual(states)
    expect(hub.calls.map(c => c.req.item!.n)).toEqual(sent)
  })

  it('a quarantined send stays stopped when its card was denied, expired or its approval lapsed', async () => {
    const card = async (order: number) => {
      const r = await outbox(db, clock).request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
      if (r.outcome !== 'waiting') throw new Error(r.outcome)
      return r.action
    }
    const [denied, expired, lapsed] = [await card(1), await card(2), await card(3)]
    await outbox(db, clock).answer(ME, denied.id, { choice: 'deny', ifRev: denied.rev })
    now += timing().expiresMs
    await db.prepare('UPDATE outbox_actions SET expires_at_ms = ? WHERE id = ?').bind(now + timing().expiresMs, lapsed.id).run()
    await outbox(db, clock).answer(ME, lapsed.id, { choice: 'approve', ifRev: lapsed.rev })
    now += timing().approvalMaxAgeMs
    await inAgent(async h => {
      h.clock.now = now
      for (const a of [denied, expired, lapsed]) h.sched.schedule({ id: sendTaskId(a.id), kind: SEND_KIND, dueAtMs: now })
      h.sql.exec("UPDATE due_tasks SET state = 'quarantined', attempts = 10 WHERE kind = ?", SEND_KIND)
      await sweepIn(h)
      expect(await Promise.all([denied, expired, lapsed].map(async a => [(await rowOf(db, a.id))?.state, taskState(h, a.id)])))
        .toEqual([['denied', 'quarantined'], ['expired', 'quarantined'], ['waiting', 'quarantined']])
    })
  })
})
