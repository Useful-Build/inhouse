// A fix set aside or marked done while its task is still at it, on the real D1 with the real Today store, outbox and
// dispatcher. Ways it can fail, written first:
//  1. the task's turn, still running or let go on by the withdrawal, asks for another change: a card anyone can approve on
//     a fix that is over, beside the next fix's;
//  2. an approval that lapses after the set-aside (a pause, one not sent in time, a batch stopped partway) goes back to wait;
//  3. a send in flight is lost, reported as something else, or made again;
//  4. an ordinary lapse in an open fix stops asking again, or an approver isn't told theirs didn't go out.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { fixResult, fixSteps } from '../today/fix-result.ts'
import { todayStore } from '../today/store.ts'
import { addSlot } from '../today/test-kit.ts'
import { ceiling } from '../permissions/test-support.ts'
import { itemHub, itemsOf, pass } from './batch/test-support.ts'
import { outboxFacts } from './facts.ts'
import { syncGate } from './gate.ts'
import { FIX, ME, askSteps, cardWith, fixWorld, hold, port, rowsOf, tag } from './group/test-support.ts'
import { openOutbox } from './store.ts'
import { sweepOutbox } from './sweep.ts'
import { ASKER, HUB_FACTS, fakeHub, fresh, notices, requestCtx, rowOf } from './test-support.ts'
import { sendAction } from './dispatch.ts'
import { timing } from './timing.ts'
import type { OutboxActionRow } from './types.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const HOLD = 10_000
let now = T0
const ITEM = `p_${'a'.repeat(22)}`
const today = todayStore({ db, tasks: { busyChats: async ids => ids } })
const setAside = async () => {
  expect(await today.setAside({ id: ITEM, reason: 'done', ifRev: 0 }, { actorId: ASKER, requestId: fresh('aside'), nowMs: now })).toHaveProperty('ok')
}
const ask = (orders: readonly number[], name = 'vip') => port(db, () => now).request(requestCtx({ nowMs: now, chatId: FIX }), tag(orders, name), { mode: 'tool' })
const waiting = () => db.prepare("SELECT COUNT(*) AS n FROM outbox_actions WHERE state = 'waiting'").first<number>('n')
/** A card of the fix, approved. */
async function approved(orders: readonly number[] = [1]): Promise<OutboxActionRow> {
  const r = await ask(orders)
  if (r.outcome !== 'waiting') throw new Error(r.outcome)
  const { action } = r
  const a = await port(db, () => now).answer(ME, action.id, { choice: action.verdict === 'exact' ? 'approve' : 'once', ifRev: action.rev, ...(action.kind === 'batch' ? { upTo: action.items_n, totals: { records: action.records, units: action.units } } : {}) })
  if (!('action' in a)) throw new Error(a.refused.code)
  return a.action
}
const REFUSED = { outcome: 'refused', reason: 'fix_set_aside', text: 'This fix was set aside or marked done on Today, so nothing was asked or sent. Any further change needs a new task.' }

beforeEach(async () => {
  now = T0
  await fixWorld(db)
  await db.batch(['today_aside', 'today_items', 'tool_calls', 'routine_slots'].map(t => db.prepare(`DELETE FROM ${t}`)))
  const slot = await addSlot({ claimed: T0 - 1000, kind: 'manual', state: 'ended', ended: T0 - 500, text: 'found 1 thing', localDate: '2027-01-15' })
  const item = { id: ITEM, key: 'late-orders', sev: '#b23c22', area: 'Orders', title: 'Late', sub: '', cost: null, costNote: '', next: 'Next', found: [], sources: [], since: null, foundAt: { iso: new Date(T0).toISOString(), ms: T0 }, routineRun: 'r_1' }
  await db.prepare("INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (?, 'late-orders', '2027-01-15', ?, 1, 'r_1', ?, 1)").bind(ITEM, slot.key, JSON.stringify(item)).run()
  await db.prepare('UPDATE today_fixes SET item_id = ?').bind(ITEM).run()
})

describe('nothing more can be asked in its task (failure 1)', () => {
  it('refuses a single change, a batch, a script\'s collected ones and a whole fix, writing nothing', async () => {
    await ask([1])
    await setAside()
    expect(await ask([2])).toEqual(REFUSED)
    expect(await ask([2, 3, 4, 5])).toEqual(REFUSED)
    expect(await port(db, () => now).request(requestCtx({ nowMs: now, chatId: FIX }), tag([6]), { mode: 'tool', collect: true })).toEqual(REFUSED)
    expect(await askSteps(db, () => now, [tag([1]), hold(2)])).toMatchObject(REFUSED)
    expect((await db.prepare('SELECT state FROM outbox_actions').all()).results).toEqual([{ state: 'withdrawn' }])
  })

  it.each([['one change', [2]], ['a batch', [2, 3, 4, 5]]])('decides it in the insert too, for %s asked just before the set-aside', async (_, orders) => {
    const base = outboxFacts({ db, hubAccounts: async () => HUB_FACTS })
    const r = await openOutbox({
      db, requestId: fresh('req'), now: () => now, turnLive: async () => true, schedule: async () => {},
      facts: { ...base, decideFacts: async (x, ctx) => { await setAside(); return base.decideFacts(x, ctx) } },
    }).request(requestCtx({ nowMs: now, chatId: FIX }), tag(orders), { mode: 'tool' })
    expect(r).toEqual(REFUSED)
    expect(await waiting()).toBe(0)
  })

  it('a fix that closed by its own result still takes a card in its task', async () => {
    await db.prepare("UPDATE today_fixes SET closed_at_ms = 2, outcome = 'done', line = '1 change done.'").run()
    expect((await ask([2])).outcome).toBe('waiting')
  })
})

describe('an approval that lapses is over with its fix (failures 2 and 4)', () => {
  const pause = async () => {
    const told = notices()
    await syncGate({ db, state: () => ({ paused: true, pauseGen: 1 }), nowMs: now, requestId: fresh('pause'), notify: told.notify })
    return told.list
  }
  const sweep = async () => {
    const told = notices()
    now += timing().approvalMaxAgeMs + HOLD
    await sweepOutbox({ db, nowMs: now, requestId: fresh('sweep'), state: () => ({ paused: false, pauseGen: 0 }), notify: told.notify, scheduler: { ensure: () => {} } } as unknown as Parameters<typeof sweepOutbox>[0])
    return told.list
  }
  const claim = (id: string) => async () => {
    const told = notices()
    now += HOLD
    await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 2 })
    await sendAction(id, { db, nowMs: now, hub: fakeHub(db, () => 'ok').gateway, notify: told.notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
    return told.list
  }
  const WAYS = { 'a pause': () => pause, 'one not sent in time': () => sweep, 'a claim refused': claim }

  it.each(Object.keys(WAYS) as (keyof typeof WAYS)[])('%s: withdrawn once set aside, and its approver hears why; asked again while the fix is open', async way => {
    const open = await approved()
    await WAYS[way](open.id)()
    expect(await rowOf(db, open.id)).toMatchObject({ state: 'waiting' })
    await db.prepare('DELETE FROM outbox_actions').run()
    await db.prepare('UPDATE outbox_gate SET paused = 0, do_gen = 0 WHERE id = 1').run()
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 3, unitsMax: 50, bulkThreshold: 3 })
    const a = await approved()
    await setAside()
    expect(await rowOf(db, a.id)).toMatchObject({ state: 'approved', rev: a.rev })
    const told = await WAYS[way](a.id)()
    expect(await rowOf(db, a.id)).toMatchObject({ state: 'withdrawn', lapsed_reason: 'set_aside', report: 'none', final_at_ms: now, approved_by: null })
    expect(told).toEqual([expect.objectContaining({ to: ASKER, actionId: a.id, body: 'Its problem was set aside on Today, so this was withdrawn.' })])
  })

  it('a whole fix: every step of it', async () => {
    const card = await cardWith(db, () => now, [tag([1]), hold(2)])
    const a = await port(db, () => now).answer(ME, card.id, { choice: 'approve', ifRev: card.rev, steps: 2 })
    expect(a).toHaveProperty('action')
    await setAside()
    await claim(card.id)()
    expect((await rowsOf(db, card.id)).map(r => [r.state, r.lapsed_reason])).toEqual([['withdrawn', 'set_aside'], ['withdrawn', 'set_aside']])
  })

  it('a batch stopped partway: what went out stands, and the rest makes no new card', async () => {
    const b = await approved([1, 2, 3, 4])
    now += HOLD
    let sent = 0
    const hub = itemHub(db, () => { sent += 1; return 'ok' })
    const gateway = { runAction: async (req: Parameters<typeof hub.gateway.runAction>[0]) => {
      const r = await hub.gateway.runAction(req)
      if (sent === 2) { await setAside(); await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 2 }) }
      return r
    } }
    const r = await pass(db, b.id, { nowMs: now, hub: gateway })
    expect((await itemsOf(db, b.id)).map(i => i.state)).toEqual(['sent', 'sent', 'withdrawn', 'withdrawn'])
    expect(await db.prepare('SELECT COUNT(*) AS n FROM outbox_actions').first('n')).toBe(1)
    expect(r.notices.map(x => x.body).join()).not.toContain('approval again')
  })
})

it('set aside while a send is in flight: its result stands, it is sent once, and nothing goes back to wait (failure 3)', async () => {
  const a = await approved()
  now += HOLD
  const hub = fakeHub(db, () => 'ok')
  const send = () => sendAction(a.id, {
    db, nowMs: now, hub: { runAction: async req => { await setAside(); return hub.gateway.runAction(req) } }, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000,
  })
  expect(await send()).toMatchObject({ kind: 'sent' })
  expect(await rowOf(db, a.id)).toMatchObject({ state: 'sent', lapsed_reason: null })
  await send()
  expect(hub.calls.map(c => c.violation)).toEqual([null])
  expect(fixResult((await fixSteps(db, [FIX], now)).get(FIX)!)).toMatchObject({ verdict: 'done' })
  expect(await waiting()).toBe(0)
})
