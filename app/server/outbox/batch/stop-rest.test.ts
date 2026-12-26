// "Stop the rest" of a batch going out, on real D1. Ways it can fail, written down first:
//  1. an item that hadn't gone out goes out after the stop, or one that went out, or is on its way, loses its result;
//  2. an item on its way comes back (throttled, or held at its permit) and waits, on a batch nobody will send, or is sent;
//  3. someone who neither asked nor approved stops it; an old revision or a second press stops something else;
//  4. a press as the last item goes, or after a Pause moved the rest on, withdraws what it never named or says it did;
//  5. units aren't given back once; the batch never ends, or ends with no word of who stopped it;
//  6. the card, the notice and the agent say different counts, or say all of it went out;
//  7. a stopped step of a whole fix lets the steps behind it run;
//  8. a stop that was stored answers as refused, tells nobody, or counts an item twice or not at all, as a pass ends the batch
//     or stores an item right beside it.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { AuditArgsSchema } from '../../../shared/contract/audit.ts'
import { ActionCardSchema } from '../../../shared/contract/actions.ts'
import { auditText } from '../../../shared/audit-text.ts'
import { ceiling } from '../../permissions/test-support.ts'
import { resumeFacts } from '../../do/brand-agent/asks.ts'
import { wordsFor } from '../../egress/actions.ts'
import { ACTION_TEXTS } from '../../prompt/actions.ts'
import { renderNotice } from '../../notices/render.ts'
import type { NoticeRow } from '../../notices/read.ts'
import { TEXT } from '../../mcp/tools/approvals/words.ts'
import { cardsOf } from '../card.ts'
import type { Viewer } from '../card.ts'
import { aroundBatch, cardWith, fixWorld, ME as FIXER, port, rowsOf, stepHub, tag } from '../group/test-support.ts'
import { cardRow } from '../group/read.ts'
import { outboxStore } from '../store.ts'
import { sweepOutbox } from '../sweep.ts'
import { sendTaskId } from '../send-task.ts'
import { timing } from '../timing.ts'
import { ADMIN, ASKER, fresh, notices, OTHER, outbox, requestCtx, rowOf, tagArgs, tagGrant, world } from '../test-support.ts'
import type { OutboxActionRow, OutboxRequestResult } from '../types.ts'
import { batchShortfall, failedWhyForAgent, REST_STOPPED_TEXT } from '../words.ts'
import { stopRest } from './stop-rest.ts'
import { afterNthCall, itemHub, itemsOf, pass, wideArgs } from './test-support.ts'
import type { ItemMode } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000
let now = T0
const clock = () => now
const ME = { memberId: ASKER, role: 'member' as const }
const BOSS = { memberId: ADMIN, role: 'admin' as const }

beforeEach(async () => {
  now = T0
  await world(db)
  await db.prepare("UPDATE chats SET deleted_at_ms = NULL WHERE id = 'c_ob_chat'").run()
})

/** A batch of `n` changes, approved whole by its asker. */
async function approved(n: number): Promise<OutboxActionRow> {
  const ask = (order: number) => outbox(db, clock).request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
  for (let k = 1; k <= 5; k++) await ask(k)
  let last: OutboxRequestResult | null = null
  for (let k = 0; k < n; k++) last = await ask(100 + k)
  if (last?.outcome !== 'collected') throw new Error(`expected a collected call, got ${last?.outcome}`)
  const r = await outbox(db, clock).answer(ME, last.action.id, { choice: 'approve', ifRev: last.action.rev, upTo: n, totals: { records: n, units: n } })
  if (!('action' in r)) throw new Error(`answer refused: ${r.refused.code}`)
  now += 10_000
  return r.action
}

const row = async (id: string) => (await rowOf(db, id))!
const states = async (id: string) => (await itemsOf(db, id)).map(i => i.state)
const cardFor = async (id: string, viewer: Viewer = ME) => ActionCardSchema.parse((await cardsOf(db, [(await cardRow(db, id))!], viewer, now))[0])
const lines = async (id: string) => (await db.prepare("SELECT actor_id, action, args_json FROM audit_log WHERE target_id = ? AND action IN ('action.lapsed', 'action.sent', 'action.failed', 'action.withdrawn') ORDER BY id").bind(id).all<{ actor_id: string; action: string; args_json: string }>()).results
  .map(l => { const args = AuditArgsSchema.parse({ action: l.action, ...JSON.parse(l.args_json) as object }); return { by: l.actor_id, args } })

/** A press now, at the row's revision unless one is given. */
async function stop(id: string, who = ME as { memberId: string; role: 'member' | 'admin' }, ifRev?: number, on: D1Database = db) {
  const note = notices()
  const r = await stopRest({ db: on, requestId: fresh('stop'), nowMs: now, notify: note.notify }, who, id, { ifRev: ifRev ?? (await row(id)).rev })
  return { r, notices: note.list, code: 'refused' in r ? r.refused.code : 'stopped' }
}
/** A hub that answers by `mode`, with `then` run once inside its `at`-th call. */
function during(at: number, then: () => Promise<unknown>, mode: (n: number) => ItemMode = () => 'ok') {
  const hub = itemHub(db, req => mode(req.item!.n))
  let n = 0
  return { calls: hub.calls, gateway: { runAction: async (req: Parameters<typeof hub.gateway.runAction>[0]) => {
    const out = hub.gateway.runAction(req)
    if (++n === at) await then()
    return out
  } } }
}

describe('what a stop does to each item (failures 1 and 5)', () => {
  it('40 changes, one pass of 20, then a stop: 20 went out and stay sent, 20 are withdrawn, and the hub is never called again', async () => {
    const b = await approved(40)
    const hub = itemHub(db, () => 'ok')
    await pass(db, b.id, { nowMs: now, hub: hub.gateway })
    expect(await row(b.id)).toMatchObject({ state: 'sending' })
    expect((await cardFor(b.id)).can.stopRest).toBe(true)
    const { r } = await stop(b.id)
    if (!('action' in r)) throw new Error(r.refused.code)
    expect(r.action).toMatchObject({ state: 'sent', lapsed_reason: 'stopped', result_json: JSON.stringify({ ref: '20 of 40 went out; someone stopped the rest' }) })
    expect(await states(b.id)).toEqual([...Array<string>(20).fill('sent'), ...Array<string>(20).fill('withdrawn')])
    now += 2_000
    await pass(db, b.id, { nowMs: now, hub: hub.gateway })
    expect(hub.calls).toHaveLength(20)
    // No new card asks for them again.
    expect(await db.prepare("SELECT COUNT(*) AS n FROM outbox_actions WHERE kind = 'batch'").first<number>('n')).toBe(1)
  })

  it('a press while one is on its way: that one keeps its result, the rest are withdrawn, and the pass ends the batch', async () => {
    const b = await approved(5)
    let during2: Awaited<ReturnType<typeof stop>> | null = null
    let said: string | undefined
    const hub = during(2, async () => { during2 = await stop(b.id); said = (await cardFor(b.id)).lapsed })
    await pass(db, b.id, { nowMs: now, hub: hub.gateway })
    expect(during2!.code).toBe('stopped')
    expect(during2!.r).toMatchObject({ action: { state: 'sending' } })
    expect(said).toBe(REST_STOPPED_TEXT)
    expect(await states(b.id)).toEqual(['sent', 'sent', 'withdrawn', 'withdrawn', 'withdrawn'])
    expect(await row(b.id)).toMatchObject({ state: 'sent', result_json: JSON.stringify({ ref: '2 of 5 went out; someone stopped the rest' }) })
    expect(hub.calls).toHaveLength(2)
  })

  it('stopped before any went out: withdrawn whole, saying who stopped it', async () => {
    const b = await approved(3)
    // The batch is claimed, and the press lands before its first item's claim.
    let code = ''
    await pass(afterNthCall(db, 3, async () => { code = (await stop(b.id)).code }), b.id, { nowMs: now, hub: itemHub(db, () => 'ok').gateway })
    expect(code).toBe('stopped')
    expect(await states(b.id)).toEqual(['withdrawn', 'withdrawn', 'withdrawn'])
    expect(await cardFor(b.id)).toMatchObject({ state: 'withdrawn', lapsed: 'Someone stopped it before any of it went out.' })
    expect((await cardFor(b.id)).can.stopRest).toBeUndefined()
  })

  it('under a permission, the units of what never went out come back once', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 100, loweredRev: 1, unitsMax: 100, bulkThreshold: 5 })
    await tagGrant(db, { perDay: 50, unitsMax: 10 })
    const made = await outbox(db, clock).request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: wideArgs([1, 2, 3, 4]) }, { mode: 'tool' })
    if (made.outcome !== 'approved') throw new Error(made.outcome)
    now += 10_000
    const id = made.action.id
    const hub = during(2, () => stop(id))
    const r = await pass(db, id, { nowMs: now, hub: hub.gateway })
    expect((await db.prepare('SELECT n, units, reason FROM permission_item_releases WHERE action_id = ? ORDER BY n').bind(id).all()).results)
      .toEqual([{ n: 3, units: 1, reason: 'withdrawn' }, { n: 4, units: 1, reason: 'withdrawn' }])
    expect(r.notices).toEqual([])
  })
})

describe('one that comes back after the stop (failure 2)', () => {
  it('throttled: nothing ran, so it is withdrawn with the rest, never tried again', async () => {
    const b = await approved(3)
    const hub = during(1, () => stop(b.id), () => 'throttle')
    const r = await pass(db, b.id, { nowMs: now, hub: hub.gateway })
    expect(await states(b.id)).toEqual(['withdrawn', 'withdrawn', 'withdrawn'])
    expect(await row(b.id)).toMatchObject({ state: 'withdrawn', lapsed_reason: 'stopped' })
    expect([hub.calls.length, r.again]).toEqual([1, []])
  })

  it('held at its permit by a Pause: withdrawn, never moved to a new card, and the reason stays the stop', async () => {
    const b = await approved(3)
    const gate = { paused: false, pauseGen: 0 }
    const hub = itemHub(db, () => 'ok')
    // After the first item's claim (the pass's 5th call: claim, row, touch, item, item's claim) the stop, then a Pause.
    let code = ''
    const at = afterNthCall(db, 6, async () => { code = (await stop(b.id)).code; gate.paused = true; gate.pauseGen = 1 })
    await pass(at, b.id, { nowMs: now, hub: hub.gateway, gate })
    expect([code, hub.calls.length]).toEqual(['stopped', 0])
    expect(await states(b.id)).toEqual(['withdrawn', 'withdrawn', 'withdrawn'])
    expect(await row(b.id)).toMatchObject({ state: 'withdrawn', lapsed_reason: 'stopped' })
    expect(await db.prepare("SELECT COUNT(*) AS n FROM outbox_actions WHERE kind = 'batch'").first<number>('n')).toBe(1)
  })

  it('unclear: it still needs a check, and settling it ends the batch with the stop’s own words', async () => {
    const b = await approved(4)
    const hub = during(2, () => stop(b.id), n => (n === 2 ? 'unknown' : 'ok'))
    const r = await pass(db, b.id, { nowMs: now, hub: hub.gateway })
    expect(await states(b.id)).toEqual(['sent', 'needs_check', 'withdrawn', 'withdrawn'])
    expect(r.notices.map(n => n.kind)).toEqual(['needs_check'])
    const open = await row(b.id)
    expect(open.state).toBe('needs_check')
    expect((await stop(b.id)).code).toBe('conflict')
    const done = await outbox(db, clock).resolve(ME, b.id, { outcome: 'failed', ifRev: open.rev, item: 2 })
    if (!('action' in done)) throw new Error(done.refused.code)
    expect(await cardFor(b.id)).toMatchObject({ state: 'sent', result: 'Sent. 1 of 4 went out; someone stopped the rest', batch: { failedCount: 1, notRunCount: 2 } })
  })

  it('the sender gone after the stop with one at the store: the sweep asks a person about that one, and nothing more is sent', async () => {
    const b = await approved(3)
    let gone = false
    const hub = during(1, async () => { await stop(b.id); gone = true })
    const dying = aroundBatch(db, { before: async () => { if (gone) throw new Error('the process is gone') } })
    await expect(pass(dying, b.id, { nowMs: now, hub: hub.gateway })).rejects.toThrow('D1 failed')
    expect([(await row(b.id)).state, await states(b.id)]).toEqual(['sending', ['sending', 'withdrawn', 'withdrawn']])
    now += timing().staleSendingMs
    const scheduled: string[] = []
    await sweepOutbox({ db, nowMs: now, state: () => ({ paused: false, pauseGen: 0 }), scheduler: { ensure: t => { scheduled.push(t.id) } }, notify: notices().notify, requestId: fresh('sweep') })
    expect(scheduled).toEqual([sendTaskId(b.id)])
    await pass(db, b.id, { nowMs: now, hub: hub.gateway })
    expect([(await row(b.id)).state, await states(b.id)]).toEqual(['needs_check', ['needs_check', 'withdrawn', 'withdrawn']])
    expect(hub.calls).toHaveLength(1)
  })
})

describe('who, and when (failures 3 and 4)', () => {
  it('only the person who asked and the person who approved: any other admin is refused, a member who can’t see it gets nothing', async () => {
    const b = await approved(25)
    await pass(db, b.id, { nowMs: now, hub: itemHub(db, () => 'ok').gateway })
    expect(await stop(b.id, BOSS)).toMatchObject({ r: { refused: { code: 'forbidden', reason: 'not_owner' } } })
    expect((await cardFor(b.id, BOSS)).can.stopRest).toBeUndefined()
    expect((await stop(b.id, { memberId: OTHER, role: 'member' })).code).toBe('not_found')
    // The admin who approved it may, though they never asked for it.
    await db.prepare('UPDATE outbox_actions SET approved_by = ? WHERE id = ?').bind(ADMIN, b.id).run()
    expect((await cardFor(b.id, BOSS)).can.stopRest).toBe(true)
    expect((await stop(b.id, BOSS)).code).toBe('stopped')
  })

  it('someone who has left can’t, whatever their page still shows', async () => {
    const b = await approved(25)
    await pass(db, b.id, { nowMs: now, hub: itemHub(db, () => 'ok').gateway })
    await db.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(ASKER).run()
    expect((await stop(b.id)).code).toBe('conflict')
    expect((await states(b.id)).filter(s => s === 'pending')).toHaveLength(5)
  })

  it('a second press, an old revision and a card not going out change nothing', async () => {
    const b = await approved(25)
    expect((await stop(b.id)).code).toBe('conflict')
    await pass(db, b.id, { nowMs: now, hub: itemHub(db, () => 'ok').gateway })
    const { rev } = await row(b.id)
    expect((await stop(b.id, ME, rev - 1)).code).toBe('conflict')
    const two = await Promise.all([stop(b.id, ME, rev), stop(b.id, ME, rev)])
    expect(two.map(x => x.code).sort()).toEqual(['conflict', 'stopped'])
    expect((await stop(b.id)).code).toBe('conflict')
    expect(await lines(b.id)).toHaveLength(2)
    // A single change has nothing to stop part of.
    const single = await db.prepare("SELECT id, rev FROM outbox_actions WHERE kind = 'single' LIMIT 1").first<{ id: string; rev: number }>()
    expect((await stop(single!.id)).code).toBe('invalid')
  })

  it('a press as the last one goes: nothing is left to stop, and it ends as it would have', async () => {
    const b = await approved(2)
    let press: Awaited<ReturnType<typeof stop>> | null = null
    let offered: boolean | undefined = true
    const hub = during(2, async () => { offered = (await cardFor(b.id)).can.stopRest; press = await stop(b.id) })
    await pass(db, b.id, { nowMs: now, hub: hub.gateway })
    expect([press!.code, offered]).toEqual(['conflict', undefined])
    expect(await row(b.id)).toMatchObject({ state: 'sent', lapsed_reason: null, result_json: JSON.stringify({ ref: '2 of 2 went out' }) })
  })

  it('a Pause that got there first: the rest already moved to a new card, and the press takes nothing from it', async () => {
    const b = await approved(3)
    const gate = { paused: false, pauseGen: 0 }
    const hub = itemHub(db, () => { gate.paused = true; gate.pauseGen = 1; return 'ok' })
    const { rev } = { rev: b.rev + 1 }
    await pass(db, b.id, { nowMs: now, hub: hub.gateway, gate })
    expect((await stop(b.id, ME, rev)).code).toBe('conflict')
    const rest = await db.prepare("SELECT id, state, items_n FROM outbox_actions WHERE kind = 'batch' AND id <> ?").bind(b.id).first<{ id: string; state: string; items_n: number }>()
    expect(rest).toMatchObject({ state: 'waiting', items_n: 2 })
  })

  it('at every point of the pass: each item either went out once or was withdrawn, and the batch ends', async () => {
    const seen = new Set<string>()
    for (let at = 1; at <= 26; at++) {
      await world(db)
      now = T0
      const b = await approved(3)
      const hub = itemHub(db, () => 'ok')
      let code = 'never'
      await pass(afterNthCall(db, at, async () => { code = (await stop(b.id)).code }), b.id, { nowMs: now, hub: hub.gateway })
      const items = await itemsOf(db, b.id)
      const went = items.filter(i => i.state === 'sent').length
      seen.add(`${code}:${went}`)
      expect(items.every(i => i.state === 'sent' || i.state === 'withdrawn'), `at ${at}`).toBe(true)
      expect(hub.calls.map(c => [c.req.item!.n, c.violation]), `at ${at}`).toEqual(items.filter(i => i.state === 'sent').map(i => [i.n, null]))
      expect((await row(b.id)).state, `at ${at}`).toBe(went > 0 ? 'sent' : 'withdrawn')
    }
    // It reached a stop before the first, between items, and too late.
    expect([...seen]).toEqual(expect.arrayContaining(['stopped:0', 'stopped:1', 'stopped:2', 'conflict:3']))
  })
})

describe('what everyone is told (failures 5 and 6)', () => {
  it('the card, the agent and its approval tool give one count; the audit names the person once', async () => {
    const b = await approved(5)
    await pass(db, b.id, { nowMs: now, hub: during(3, () => stop(b.id), n => (n === 2 ? 'no' : 'ok')).gateway })
    const after = await row(b.id)
    expect(await cardFor(b.id)).toMatchObject({ state: 'sent', result: 'Sent. 2 of 5 went out; someone stopped the rest', batch: { itemCount: 5, failedCount: 1, notRunCount: 2 } })
    expect(resumeFacts(after, ASKER).result).toBe('2 of 5 went out; someone stopped the rest')
    expect(wordsFor(after, 'Sam', false)).toBe('Done: 2 of 5 went out; someone stopped the rest.')
    expect(TEXT.notAll('x', batchShortfall(after)!)).toBe('Approval x: 2 of 5 went out; someone stopped the rest. Never tell the person that all of it was done.')
    const said = await lines(b.id)
    expect(said).toEqual([
      { by: ASKER, args: { action: 'action.lapsed', actionId: b.id, reason: 'stopped', released: false } },
      { by: 'm_system', args: { action: 'action.sent', actionId: b.id, attempt: 1, items: { sent: 2, failed: 1 } } },
    ])
    expect(auditText(said[0]!.args, () => null)).toEqual({ what: 'stopped the rest of a bulk change', detail: 'what was already on its way still finishes' })
  })

  it('stopped part way, the agent carries on only with what does not depend on it; one that went out whole, with all of it', async () => {
    const note = async (at: number) => {
      const b = await approved(5)
      await pass(db, b.id, { nowMs: now, hub: during(at, () => stop(b.id)).gateway })
      const after = await row(b.id)
      return ACTION_TEXTS.result({ title: 'Tag 5 orders', lines: [], state: after.state, ...resumeFacts(after, ASKER), laterWait: false })
    }
    const part = await note(2)
    expect(part).toContain('"Tag 5 orders" was only partly done. 2 of 5 went out; someone stopped the rest. Tell the person exactly that, never that all of it was done')
    expect(part).toContain("carry on now with the parts that don't depend on this action")
    await world(db)
    const whole = await note(9)
    expect(whole).toContain('went out (5 of 5 went out)')
    expect(whole).toContain('carry on with the rest of it now')
  })

  it('the first failed and the rest stopped: the card and the agent say both', async () => {
    const b = await approved(5)
    await pass(db, b.id, { nowMs: now, hub: during(1, () => stop(b.id), () => 'no').gateway })
    const after = await row(b.id)
    expect(await cardFor(b.id)).toMatchObject({ state: 'failed', result: 'It didn’t go out. Someone stopped the rest: 1 failed and 4 didn’t run.' })
    const told = 'Someone stopped the rest: 1 failed and 4 didn’t run. Tell the person that, and don’t ask again for the rest unless they want it.'
    expect([resumeFacts(after, ASKER).failReason, failedWhyForAgent(after)]).toEqual([told, told])
  })

  it('the one who pressed gets no notice; the other of the two does, once, counting one still on its way apart', async () => {
    const b = await approved(5)
    await db.prepare('UPDATE outbox_actions SET approved_by = ? WHERE id = ?').bind(ADMIN, b.id).run()
    let told: Awaited<ReturnType<typeof stop>> | null = null
    // The approver changed after the claim's guard would read it: only the notice is looked at here.
    await db.prepare("UPDATE outbox_actions SET state = 'sending', attempt = 1, claimed_at_ms = ? WHERE id = ?").bind(now, b.id).run()
    await db.prepare("UPDATE outbox_items SET state = 'sent' WHERE action_id = ? AND n = 1").bind(b.id).run()
    await db.prepare("UPDATE outbox_items SET state = 'sending', attempt = 1, claimed_at_ms = ? WHERE action_id = ? AND n = 2").bind(now, b.id).run()
    told = await stop(b.id)
    expect(told.notices).toEqual([{
      kind: 'approval_failed', to: ADMIN, actionId: b.id, key: `stopped_rest:${b.id}`,
      body: 'The person who asked for this stopped the rest. 1 of 5 went out. 1 was already on the way. 3 didn’t run.',
    }])
  })

  it('through the store, the other person’s bell has it', async () => {
    const b = await approved(25)
    await pass(db, b.id, { nowMs: now, hub: itemHub(db, () => 'ok').gateway })
    await db.prepare('UPDATE outbox_actions SET approved_by = ? WHERE id = ?').bind(ADMIN, b.id).run()
    const r = await outboxStore({ db }).stop(BOSS, b.id, { ifRev: (await row(b.id)).rev }, { requestId: fresh('api'), nowMs: now })
    expect(r).toMatchObject({ action: { state: 'sent' } })
    const bell = await db.prepare("SELECT n.* FROM notices n JOIN notify_sends s ON s.id = n.id WHERE s.system_key LIKE ?").bind(`%stopped_rest:${b.id}%`).all<NoticeRow>()
    expect(bell.results.map(x => { const n = renderNotice({ ...x, unread: 1 }, new Map()); return [n.text, n.body] }))
      .toEqual([['An approved change was stopped', 'The person who approved this stopped the rest. 20 of 25 went out. 5 didn’t run.']])
  })
})

describe('a step of a whole fix (failure 7)', () => {
  it('stopped by its own id and revision: the steps behind it never run, and the card says which', async () => {
    await fixWorld(db)
    const card = await cardWith(db, clock, [tag([1, 2, 3, 4]), tag([9], 'later')])
    const yes = await port(db, clock).answer(FIXER, card.id, { choice: 'approve', ifRev: card.rev, steps: 2 })
    if (!('action' in yes)) throw new Error(yes.refused.code)
    let offered: unknown = null
    let r: Awaited<ReturnType<typeof stop>> | null = null
    let n = 0
    const hub = stepHub(db, () => 'ok', async () => {
      if (++n !== 2) return
      const now1 = await cardFor(card.id)
      const step = now1.steps!.items.find(s => s.canStop)!
      offered = [now1.can.stopRest, step.n]
      // The card's own revision isn't the step's.
      expect((await stop(step.id, ME, now1.rev + 1)).code).toBe('conflict')
      r = await stop(step.id, ME, step.rev)
      expect(await cardFor(card.id)).toMatchObject({ state: 'sending', lapsed: REST_STOPPED_TEXT })
    })
    for (let k = 0; k < 4; k++) await pass(db, card.id, { nowMs: now += 1_000, hub: hub.gateway })
    expect(offered).toEqual([true, 1])
    expect(r!.r).toMatchObject({ action: { id: card.id } })
    expect(hub.calls.map(c => c.step)).toEqual([1, 1])
    expect((await rowsOf(db, card.id)).map(x => [x.state, x.lapsed_reason])).toEqual([['sent', 'stopped'], ['withdrawn', 'step_stopped']])
    const after = await cardFor(card.id)
    expect(after).toMatchObject({ state: 'failed', result: '0 of 2 steps are done. 1 was only partly done. 1 didn’t run.' })
    expect(after.can.stopRest).toBeUndefined()
    expect(after.steps!.items[0]).toMatchObject({ partDone: true, result: 'Sent. 2 of 4 went out; someone stopped the rest', batch: { notRunCount: 2 } })
  })
})

describe('a pass right beside the stop (failure 8)', () => {
  /** `n` changes approved by an Admin, so the asker's stop has someone to tell. */
  const theirs = async (n: number) => {
    const b = await approved(n)
    return { id: b.id, byAdmin: () => db.prepare('UPDATE outbox_actions SET approved_by = ? WHERE id = ?').bind(ADMIN, b.id).run() }
  }

  it('a pass ends the batch the moment the stop is stored: it still answers as stopped, tells the other person once and counts all 40', async () => {
    const b = await theirs(40)
    const hub = itemHub(db, () => 'ok')
    await pass(db, b.id, { nowMs: now, hub: hub.gateway })
    await b.byAdmin()
    let ran = false
    const beside = aroundBatch(db, { after: async () => {
      if (ran) return
      ran = true
      await pass(db, b.id, { nowMs: now, hub: hub.gateway })
      expect((await row(b.id)).state).toBe('sent')
    } })
    const r = await stop(b.id, ME, undefined, beside)
    expect(r.r).toMatchObject({ action: { state: 'sent' } })
    expect(r.notices.map(n => n.body)).toEqual(['The person who asked for this stopped the rest. 20 of 40 went out. 20 didn’t run.'])
    expect((await lines(b.id)).map(l => l.args.action)).toEqual(['action.lapsed', 'action.sent'])
  })

  it.each([
    ['just before', { before: true }, 'The person who asked for this stopped the rest. 1 of 5 went out. 4 didn’t run.'],
    ['just after', { before: false }, 'The person who asked for this stopped the rest. 1 of 5 went out. 1 was already on the way. 3 didn’t run.'],
  ])('one comes back throttled %s the stop is stored: every item is counted once', async (_, { before }, body) => {
    const b = await theirs(5)
    const fake = itemHub(db, req => (req.item!.n === 1 ? 'ok' : 'throttle'))
    let reached = () => {}, release = () => {}
    const atStore = new Promise<void>(r => { reached = r }), let2 = new Promise<void>(r => { release = r })
    const hub = { runAction: async (req: Parameters<typeof fake.gateway.runAction>[0]) => {
      const out = fake.gateway.runAction(req)
      if (req.item!.n === 2) { reached(); await let2 }
      return out
    } }
    const passed = pass(db, b.id, { nowMs: now, hub })
    await atStore
    let ran = false
    const beside = async () => {
      if (ran) return
      ran = true
      release()
      await passed
    }
    const { rev } = await row(b.id)
    await db.prepare('UPDATE outbox_actions SET asked_by = ?, approved_by = ? WHERE id = ?').bind(ASKER, ADMIN, b.id).run()
    const r = await stop(b.id, ME, rev, aroundBatch(db, before ? { before: beside } : { after: beside }))
    expect(r.code).toBe('stopped')
    expect(r.notices.map(n => n.body)).toEqual([body])
    expect(await states(b.id)).toEqual(['sent', 'withdrawn', 'withdrawn', 'withdrawn', 'withdrawn'])
    expect(await row(b.id)).toMatchObject({ state: 'sent', result_json: JSON.stringify({ ref: '1 of 5 went out; someone stopped the rest' }) })
  })
})
