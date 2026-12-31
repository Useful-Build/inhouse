// A whole fix on one card, once it was approved: the order it goes out in, what stops it and what it tells, on the real D1
// through the real dispatcher and sweep. Ways it can fail, written first:
//  1. a step goes out before the one ahead of it did what was approved, twice, or after one failed, is unclear or got a
//     tool's own error; a store that was already that way stops the rest;
//  2. a step that never went out ends as failed, or an unclear one is told as one that can be offered again;
//  3. the approval's age ends steps that queue behind a long one, or spares a group that never started;
//  4. a Pause, a deleted task, an approver who's gone, an operation switched off, a lowered limit, a changed store or a
//     removed connection lets a later step out that a card of its own wouldn't, or sends what's left of a fix back to wait
//     as if it were all of it; the same before anything went doesn't leave the whole card waiting;
//  5. a crash after a claim leaves the rest queued, or runs the step again; a lost task leaves a group stuck;
//  6. more than one notice for one stop; an unclear step a person can't settle, or that starts the rest again;
//  7. a step that did only part of what was approved counts as done, before or after a person has seen it, or lets one behind
//     it go; its card asks whether it went out, or says nothing of the part.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { openStores } from '../../db/stores.ts'
import { runBatch } from '../../db/sql.ts'
import { ceiling, person } from '../../permissions/test-support.ts'
import { stepsWords } from '../../prompt/steps.ts'
import { itemsOf } from '../batch/test-support.ts'
import { claimStmt } from '../claim.ts'
import { withdrawForRemovedConnection } from '../connection-removed.ts'
import { syncGate } from '../gate.ts'
import { restoreHoldStmts } from '../restore-hold.ts'
import { sendTaskId } from '../send-task.ts'
import { outboxStore } from '../store.ts'
import { sweepOutbox } from '../sweep.ts'
import { ADMIN, ASKER, fresh, notices, SHOP_GEN } from '../test-support.ts'
import { timing } from '../timing.ts'
import type { OutboxActionRow } from '../types.ts'
import { stepNotRunText } from '../words.ts'
import { cardRow, stepsOfOne } from './read.ts'
import { aroundBatch, cardWith, drain, FIX, fixWorld, hold, ME, note, port, rowsOf, statesOf, stepHub, tag } from './test-support.ts'
import type { StepMode } from './test-support.ts'

declare global {
  var __INHOUSE_HUB_TEST__: boolean
}
globalThis.__INHOUSE_HUB_TEST__ = false

const db = env.DB
const T0 = 1_800_000_000_000
let now = T0
const clock = () => now
const MINUTE = 60_000
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }
const tags = (n: number) => Array.from({ length: n }, (_, i) => tag([i + 1]))
const range = (n: number, from = 1) => Array.from({ length: n }, (_, i) => from + i)

beforeEach(async () => {
  now = T0
  await fixWorld(db)
  await db.prepare("UPDATE permission_ceiling SET units_max = 50 WHERE operation = 'shopify.order.tag_add'").run()
})

async function approved(steps: Parameters<typeof cardWith>[2], who: typeof ME | typeof AN_ADMIN = ME): Promise<OutboxActionRow> {
  const card = await cardWith(db, clock, steps)
  const r = await port(db, clock).answer(who, card.id, { choice: 'approve', ifRev: card.rev, steps: steps.length })
  if (!('action' in r)) throw new Error(JSON.stringify(r.refused))
  return r.action
}
/** The tool answers each step by its place; `ok` when none is given. */
const byStep = (modes: Partial<Record<number, StepMode>>, onCall?: Parameters<typeof stepHub>[2]) => stepHub(db, (_req, step) => modes[step] ?? 'ok', onCall)
const view = async (id: string) => (await outboxStore({ db }).cards(ME, [(await outboxStore({ db }).get(ME, id))!], now))[0]!
const sweep = async () => {
  const told = notices()
  const scheduled: string[] = []
  const r = await sweepOutbox({ db, nowMs: now, state: () => ({ paused: false, pauseGen: 0 }), scheduler: { ensure: t => { scheduled.push(t.id) } }, notify: told.notify, requestId: fresh('sweep') })
  return { ...r, notices: told.list, scheduled }
}

describe('the order (failure 1)', () => {
  it('each step goes once, in order, and the card is sent when the last is done', async () => {
    const card = await approved([tag([1]), tag(range(5, 10)), tag([2])])
    const hub = byStep({})
    const { notices: told } = await drain(db, card.id, hub.gateway, clock)
    expect(hub.violations).toEqual([])
    expect(hub.calls.map(c => [c.step, c.item])).toEqual([[1, undefined], ...range(5).map(n => [2, n]), [3, undefined]])
    expect(await statesOf(db, card.id)).toEqual(['sent', 'sent', 'sent'])
    expect(await view(card.id)).toMatchObject({ state: 'sent', result: 'All 3 steps are done.', steps: { counts: { done: 3, failed: 0, unclear: 0, notRun: 0 } } })
    expect(told).toEqual([])
    // The task run again finds nothing to do.
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls).toHaveLength(7)
  })

  it('while one is out the card is sending, the ones behind it queued, and a second run of the task sends nothing', async () => {
    const card = await approved(tags(3))
    let seen: Awaited<ReturnType<typeof view>> | null = null
    const hub = byStep({}, async () => {
      if (seen) return
      seen = await view(card.id)
      await drain(db, card.id, hub.gateway, clock)
    })
    await drain(db, card.id, hub.gateway, clock)
    expect(seen).toMatchObject({ state: 'sending', steps: { items: [{ state: 'sending' }, { state: 'queued' }, { state: 'queued' }] } })
    expect(hub.calls.map(c => c.step)).toEqual([1, 2, 3])
    expect(hub.violations).toEqual([])
  })

  it('the claim itself refuses a step out of its turn, whatever the one before it came to but done', async () => {
    const card = await approved(tags(2))
    const second = (await rowsOf(db, card.id))[1]!
    const claims = async (state: string, result: string | null) => {
      await db.prepare('UPDATE outbox_actions SET state = ?, result_json = ? WHERE id = ?').bind(state, result, card.id).run()
      await runBatch(db, [claimStmt({ actionId: second.id, nowMs: now, pauseGen: 0, stamp: 'early' })])
      return (await rowsOf(db, card.id))[1]!.state === 'sending'
    }
    for (const [state, result] of [['approved', null], ['sending', null], ['failed', '{}'], ['needs_check', null], ['withdrawn', null], ['sent', '{"ref":"x","toolError":true}']] as const) expect(await claims(state, result), state).toBe(false)
    expect(await claims('sent', '{"ref":"x"}')).toBe(true)
  })

  it('a store that was already that way is a step done, and the rest go on', async () => {
    const card = await approved(tags(3))
    const hub = byStep({ 1: 'already', 2: 'already' })
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => c.step)).toEqual([1, 2, 3])
    expect(hub.violations).toEqual([])
    expect(await view(card.id)).toMatchObject({ state: 'sent', steps: { counts: { done: 3 }, items: [{ state: 'done' }, { state: 'done' }, { state: 'done' }] } })
    // Every step already right: nothing went out and nothing was left to do.
    const all = await approved([tag([8]), tag([9])])
    await drain(db, all.id, byStep({ 1: 'already', 2: 'already' }).gateway, clock)
    expect(await view(all.id)).toMatchObject({ state: 'sent', result: 'All 2 steps are done.' })
  })

  it('an order that was already on hold is a step done, said as that and never as our hold; any other hold refusal stops the rest', async () => {
    const card = await approved([hold(1), tag([2])])
    const hub = byStep({ 1: 'already_held' })
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => c.step)).toEqual([1, 2])
    expect(hub.violations).toEqual([])
    expect(await view(card.id)).toMatchObject({
      state: 'sent', result: 'All 2 steps are done.', steps: { counts: { done: 2 }, items: [{ state: 'done', result: 'The order was already on hold in Shopify.' }, { state: 'done' }] },
    })
    const words = stepsWords(await stepsOfOne(db, card.id), null)
    expect(words).toContain('The order was already on hold in Shopify.')
    expect(words).toContain('Every step is done.')
    for (const [i, no] of (['nothing_to_hold', 'cannot_hold', 'no_hold'] as const).entries()) {
      const other = await approved([hold(10 + i), tag([20 + i])])
      const stops = byStep({ 1: no })
      await drain(db, other.id, stops.gateway, clock)
      expect(stops.calls.map(c => c.step), no).toEqual([1])
      expect(await view(other.id), no).toMatchObject({ state: 'failed', steps: { items: [{ state: 'failed' }, { state: 'not_run' }] } })
    }
  })

  it('a batch step with items already right is done; with one that didn’t go out it stops the rest', async () => {
    const card = await approved([tag(range(4)), tag([9])])
    const hub = stepHub(db, req => (req.item?.n === 2 ? 'already' : 'ok'))
    await drain(db, card.id, hub.gateway, clock)
    expect(await statesOf(db, card.id)).toEqual(['sent', 'sent'])
    const other = await approved([tag(range(4, 20)), tag([29])])
    const failing = stepHub(db, req => (req.item?.n === 2 ? 'no' : 'ok'))
    await drain(db, other.id, failing.gateway, clock)
    expect(failing.calls.map(c => c.step)).toEqual([1, 1, 1, 1])
    expect(await view(other.id)).toMatchObject({ state: 'failed', result: '0 of 2 steps are done. 1 was only partly done. 1 didn’t run.', steps: { items: [{ state: 'failed', partDone: true, result: 'Sent. 3 of 4 went out', batch: { failedCount: 1 } }, { state: 'not_run' }] } })
    // One none of whose changes went out did fail.
    const none = await approved([tag(range(4, 40)), tag([49])])
    await drain(db, none.id, stepHub(db, () => 'no').gateway, clock)
    const failed = await view(none.id)
    expect(failed.result).toBe('0 of 2 steps are done. 1 failed. 1 didn’t run.')
    expect(failed.steps!.items[0]!.partDone).toBeUndefined()
  })
})

describe('a stop (failures 1, 2 and 6)', () => {
  it.each([
    ['no', 'failed', 'failed', 'failed'],
    ['unknown', 'needs_check', 'needs_check', 'needs_check'],
    ['throw', 'needs_check', 'needs_check', 'needs_check'],
  ] as const)('a step the tool answers "%s": the ones behind it are withdrawn and never called', async (mode, rowState, stepState, cardState) => {
    const card = await approved(tags(4))
    const hub = byStep({ 2: mode })
    const { notices: told } = await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => c.step)).toEqual([1, 2])
    const rows = await rowsOf(db, card.id)
    expect(rows.map(r => r.state)).toEqual(['sent', rowState, 'withdrawn', 'withdrawn'])
    expect(rows.slice(2).map(r => [r.lapsed_reason, r.error_code, r.final_at_ms])).toEqual(Array(2).fill(['step_stopped', null, T0]))
    const seen = await view(card.id)
    expect(seen).toMatchObject({ state: cardState, steps: { counts: { done: 1, failed: rowState === 'failed' ? 1 : 0, unclear: rowState === 'failed' ? 0 : 1, notRun: 2 } } })
    expect(seen.steps!.items.map(s => [s.state, s.lapsed])).toEqual([['done', undefined], [stepState, undefined], ['not_run', stepNotRunText('step_stopped')], ['not_run', stepNotRunText('step_stopped')]])
    expect(told.map(n => [n.kind, n.actionId])).toEqual(rowState === 'needs_check' ? [['needs_check', card.id]] : [])
    // Nothing starts it again.
    now += 20 * MINUTE
    await sweep()
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls).toHaveLength(2)
  })

  it('a tool’s own error went out and still stops the rest', async () => {
    const card = await approved([tag([1]), note('Order 1 is on its way'), tag([2])], AN_ADMIN)
    const hub = byStep({ 2: 'toolError' })
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => c.step)).toEqual([1, 2])
    expect(await statesOf(db, card.id)).toEqual(['sent', 'sent', 'withdrawn'])
    const seen = (await outboxStore({ db }).cards(AN_ADMIN, [(await outboxStore({ db }).get(AN_ADMIN, card.id))!], now))[0]!
    expect(seen).toMatchObject({ state: 'failed', result: '1 of 3 steps is done. 1 failed. 1 didn’t run.', steps: { items: [{ state: 'done' }, { state: 'failed' }, { state: 'not_run' }] } })
  })

  it('a step only partly done (failure 7): the rest never run, a person can only say they saw it, and it is never counted as done', async () => {
    const card = await approved(tags(3))
    const hub = byStep({ 2: 'part' })
    await drain(db, card.id, hub.gateway, clock)
    const open = await view(card.id)
    expect(open).toMatchObject({ state: 'needs_check', result: '1 of 3 steps is done. 1 was only partly done. 1 didn’t run.', steps: { counts: { done: 1, failed: 0, unclear: 1, notRun: 1 } } })
    expect(open.partDone).toBeUndefined()
    const step = open.steps!.items[1]!
    expect(step).toMatchObject({ state: 'needs_check', partDone: true, canResolve: true, result: expect.stringMatching(/^Only part of this order is on hold\./) })
    expect(await port(db, clock).resolve(ME, step.id, { outcome: 'failed', ifRev: step.rev })).toEqual({ refused: { code: 'invalid' } })
    expect(await port(db, clock).resolve(ME, step.id, { outcome: 'sent', ifRev: step.rev })).toMatchObject({ action: { id: card.id, state: 'failed' } })
    const seen = await view(card.id)
    expect(seen).toMatchObject({ state: 'failed', result: open.result, steps: { counts: { done: 1, failed: 1, unclear: 0, notRun: 1 } } })
    expect(seen.steps!.items[1]).toMatchObject({ state: 'failed', partDone: true, canResolve: false, result: step.result })
    now += 20 * MINUTE
    await sweep()
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => c.step)).toEqual([1, 2])
    // The last step, with nothing behind it to stop: the fix still isn't done.
    const last = await approved([tag([11]), tag([12])])
    await drain(db, last.id, byStep({ 2: 'part' }).gateway, clock)
    const s = (await view(last.id)).steps!.items[1]!
    await port(db, clock).resolve(ME, s.id, { outcome: 'sent', ifRev: s.rev })
    expect(await view(last.id)).toMatchObject({ state: 'failed', result: '1 of 2 steps is done. 1 was only partly done.' })
  })

  it('a batch step with one change only partly done (failure 7): the same, though every item went out', async () => {
    const card = await approved([tag(range(4)), tag([9])])
    const hub = stepHub(db, req => (req.item?.n === 2 ? 'part' : 'ok'))
    await drain(db, card.id, hub.gateway, clock)
    const step = (await view(card.id)).steps!.items[0]!
    expect(step).toMatchObject({ state: 'needs_check', partDone: true, result: '1 of its changes was only partly done.' })
    expect(await port(db, clock).resolve(ME, step.id, { outcome: 'sent', ifRev: step.rev, item: 2 })).toMatchObject({ action: { id: card.id, state: 'failed' } })
    expect(await statesOf(db, card.id)).toEqual(['sent', 'withdrawn'])
    expect(await view(card.id)).toMatchObject({
      result: '0 of 2 steps are done. 1 was only partly done. 1 didn’t run.',
      steps: { items: [{ state: 'failed', partDone: true, result: expect.stringMatching(/4 of 4 went out\. 1 of its changes was only partly done\.$/) }, { state: 'not_run' }] },
    })
    expect(stepsWords(await stepsOfOne(db, card.id), null)).toContain('was only partly done. 1 of its changes was only partly done.')
    expect(hub.calls.map(c => c.step)).toEqual([1, 1, 1, 1])
    // One change nobody can speak for beside it: that comes first.
    const other = await approved([tag(range(4, 20)), tag([29])])
    await drain(db, other.id, stepHub(db, req => (req.item?.n === 2 ? 'part' : req.item?.n === 3 ? 'unknown' : 'ok')).gateway, clock)
    const unclear = (await view(other.id)).steps!.items[0]!
    expect(unclear.state).toBe('needs_check')
    expect(unclear.partDone).toBeUndefined()
    // Its list says which one: only the partly done change refuses "it didn't go out".
    const list = async () => {
      const r = await outboxStore({ db }).items(ME, unclear.id, { after: 0 })
      if (!('page' in r)) throw new Error(JSON.stringify(r))
      return r.page.items
    }
    expect((await list()).map(i => [i.state, i.partDone])).toEqual([['sent', undefined], ['needs_check', true], ['needs_check', undefined], ['sent', undefined]])
    const rev = () => view(other.id).then(c => c.steps!.items[0]!.rev)
    expect(await port(db, clock).resolve(ME, unclear.id, { outcome: 'failed', ifRev: await rev(), item: 2 })).toEqual({ refused: { code: 'invalid' } })
    await port(db, clock).resolve(ME, unclear.id, { outcome: 'failed', ifRev: await rev(), item: 3 })
    await port(db, clock).resolve(ME, unclear.id, { outcome: 'sent', ifRev: await rev(), item: 2 })
    // Seen, it still says so.
    expect((await list()).map(i => [i.state, i.partDone])).toEqual([['sent', undefined], ['sent', true], ['failed', undefined], ['sent', undefined]])
    expect((await list())[1]!.result).toMatch(/^Only part of this order is on hold\./)
  })

  it('a call the tool did for some orders and refused for others (failure 7): not done, whatever a person says of the rest', async () => {
    for (const [i, [said, outcome, state, words]] of ([
      ['sent 9001; refused 9002', 'sent', 'failed', '1 order went out. 1 order didn’t.'],
      ['sent 9001; refused 9002; unclear 9003', 'sent', 'failed', '2 orders went out. 1 order didn’t.'],
      ['sent 9001; unclear 9003', 'failed', 'failed', '1 order went out. 1 order didn’t.'],
      ['sent 9001; unclear 9003', 'sent', 'done', undefined],
    ] as const).entries()) {
      const card = await approved([tag([10 * i + 1]), tag([10 * i + 2])])
      const calls: string[] = []
      await drain(db, card.id, {
        runAction: async req => {
          calls.push(req.actionId)
          return calls.length === 1 ? { ok: true, value: { ref: 'x' } } : { ok: false, error: { code: 'upstream_rejected', message: `upstream rejected the request: ${said}` }, sent: 'unknown' }
        },
      }, clock)
      const step = (await view(card.id)).steps!.items[1]!
      // With no order unclear, what came of it is known: there is only that to say.
      expect(step.partDone, said).toBe(said.includes('unclear') ? undefined : true)
      await port(db, clock).resolve(ME, step.id, { outcome, ifRev: step.rev })
      const seen = await view(card.id)
      expect(seen.steps!.items[1], said).toMatchObject({ state })
      expect(seen.state, said).toBe(state === 'done' ? 'sent' : 'failed')
      const agent = stepsWords(await stepsOfOne(db, card.id), null)
      if (words === undefined) expect(agent).toContain('Every step is done.')
      else {
        expect(seen).toMatchObject({ result: '1 of 2 steps is done. 1 was only partly done.', steps: { items: [{}, { partDone: true, result: words }] } })
        expect(agent).toMatch(/was only partly done\. Orders? 9001(, 9003)? went out\. Order 900[23] didn’t\. Tell the person exactly that/)
        expect(agent).not.toContain(', and nothing was changed')
      }
    }
  })

  it('no write binding in the build: the first step fails and the rest don’t run', async () => {
    const card = await approved(tags(3))
    await drain(db, card.id, null, clock)
    expect(await statesOf(db, card.id)).toEqual(['failed', 'withdrawn', 'withdrawn'])
  })

  it('a person settles the unclear step on its own; that never starts the rest, and the agent is told what may be asked again', async () => {
    const card = await approved(tags(3))
    const hub = byStep({ 2: 'unknown' })
    await drain(db, card.id, hub.gateway, clock)
    const step = (await view(card.id)).steps!.items[1]!
    expect(step).toMatchObject({ state: 'needs_check', canResolve: true })
    expect(await port(db, clock).resolve(ME, step.id, { outcome: 'sent', ifRev: step.rev + 1 })).toMatchObject({ refused: { code: 'conflict' } })
    expect(await port(db, clock).resolve(ME, step.id, { outcome: 'sent', ifRev: step.rev })).toMatchObject({ action: { id: card.id, state: 'failed' } })
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls).toHaveLength(2)
    expect(await statesOf(db, card.id)).toEqual(['sent', 'sent', 'withdrawn'])
    const words = stepsWords(await stepsOfOne(db, card.id), null)
    expect(words).toContain('Step 3, "Add a tag to order 3", didn\'t run')
    expect(words).toContain('ask for them again together on one new card')
  })

  it('the agent never reads that an unclear or failed step may be offered again', async () => {
    const card = await approved(tags(3))
    await drain(db, card.id, byStep({ 1: 'unknown' }).gateway, clock)
    const words = stepsWords(await stepsOfOne(db, card.id), null)
    expect(words).toContain('Never ask again for a step that may have gone out')
    expect(words).toContain("Don't tell the person the whole fix is done.")
    const other = await approved([tag([11]), tag([12])])
    await drain(db, other.id, byStep({ 1: 'no' }).gateway, clock)
    expect(stepsWords(await stepsOfOne(db, other.id), null)).toContain("Don't ask again for a step that went out or failed")
  })
})

describe('the approval’s age (failure 3)', () => {
  it('a step behind others that took longer than the age between them still goes', async () => {
    const card = await approved(tags(3))
    const slow = byStep({}, () => { now += timing().approvalMaxAgeMs - MINUTE })
    await drain(db, card.id, slow.gateway, clock)
    expect(slow.calls.map(c => c.step)).toEqual([1, 2, 3])
    expect(await statesOf(db, card.id)).toEqual(['sent', 'sent', 'sent'])
  })

  it('a batch step that takes longer than the age: the sweep leaves the ones behind it, and they go', async () => {
    const card = await approved([tag(range(5)), tag([9])])
    await db.batch([
      db.prepare("UPDATE outbox_actions SET state = 'sending', rev = rev + 1, attempt = 1, claimed_at_ms = ? WHERE id = ?").bind(T0, card.id),
    ])
    now += timing().approvalMaxAgeMs + MINUTE
    // It is still at work: its first item went out just now.
    await db.prepare("UPDATE outbox_items SET state = 'sent', attempt = 1, claimed_at_ms = ? WHERE action_id = ? AND n = 1").bind(now - 1, card.id).run()
    const swept = await sweep()
    expect(swept.tooOld).toBe(0)
    expect(swept.scheduled).toEqual([sendTaskId(card.id)])
    expect(await statesOf(db, card.id)).toEqual(['sending', 'approved'])
    const hub = byStep({})
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.violations).toEqual([])
    expect(await statesOf(db, card.id)).toEqual(['sent', 'sent'])
  })

  it.each(['the sweep', 'the claim'])('a group that never started goes back to wait whole (%s), once told', async by => {
    const card = await approved(tags(3))
    now += timing().approvalMaxAgeMs
    const hub = byStep({})
    const told = by === 'the sweep' ? (await sweep()).notices : (await drain(db, card.id, hub.gateway, clock)).notices
    expect(hub.calls).toEqual([])
    expect((await rowsOf(db, card.id)).map(r => [r.state, r.approved_by, r.lapsed_reason])).toEqual(Array(3).fill(['waiting', null, 'stale_approval']))
    expect(told.map(n => [n.kind, n.actionId, n.to])).toEqual([['approval_lapsed', card.id, ASKER]])
    // The old revision is no answer to it; a new one is.
    expect(await port(db, clock).answer(ME, card.id, { choice: 'approve', ifRev: card.rev, steps: 3 })).toMatchObject({ refused: { code: 'conflict' } })
    const again = (await cardRow(db, card.id))!
    expect(await port(db, clock).answer(ME, card.id, { choice: 'approve', ifRev: again.rev, steps: 3 })).toMatchObject({ action: { state: 'approved' } })
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => c.step)).toEqual([1, 2, 3])
  })

  it.each(['the sweep', 'the claim'])('a step nobody claimed for the whole age after the one before it ended is withdrawn, not sent (%s)', async by => {
    const card = await approved(tags(3))
    const hub = byStep({})
    // The task is lost once step 1 is out.
    await drain(db, card.id, hub.gateway, clock, { again: () => {} })
    expect(await statesOf(db, card.id)).toEqual(['sent', 'approved', 'approved'])
    now += timing().approvalMaxAgeMs
    const told = by === 'the sweep' ? (await sweep()).notices : (await drain(db, card.id, hub.gateway, clock)).notices
    expect(hub.calls).toHaveLength(1)
    expect((await rowsOf(db, card.id)).map(r => [r.state, r.lapsed_reason])).toEqual([['sent', null], ['withdrawn', 'stale_approval'], ['withdrawn', 'stale_approval']])
    expect(told.map(n => [n.kind, n.key])).toEqual([['approval_lapsed', `stopped:${card.id}`]])
    expect(await view(card.id)).toMatchObject({ state: 'failed', result: '1 of 3 steps is done. 2 didn’t run.' })
  })
})

describe('something changes under it (failure 4)', () => {
  const pause = async (paused: boolean, pauseGen: number) => {
    const told = notices()
    await syncGate({ db, state: () => ({ paused, pauseGen }), nowMs: now, requestId: fresh('sync'), notify: told.notify })
    return told.list
  }
  /** Each change, and what a single card would say of it. `whole`: what the card does before anything went out. */
  const CHANGES: [string, () => Promise<unknown>, 'waiting' | 'withdrawn'][] = [
    ['a Pause', () => pause(true, 1), 'waiting'],
    ['a Pause and a Resume', async () => { await pause(true, 1); return pause(false, 2) }, 'waiting'],
    ['the operation switched off', () => ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 1 }), 'waiting'],
    ['the store changed', () => db.prepare('UPDATE connector_accounts SET connected_at_ms = ? WHERE account_id = ?').bind(SHOP_GEN + 1, 'shopify:store').run(), 'withdrawn'],
    ['the asker, who approved it, gone', () => person(db, ASKER, 'member', 'removed'), 'withdrawn'],
    ['the task deleted', () => openStores(env).chats.markDeleted([FIX], ASKER, { requestId: fresh('req'), nowMs: now, actorId: ASKER }), 'withdrawn'],
    ['the policy moved', () => db.prepare('UPDATE outbox_actions SET policy_rev = policy_rev - 1 WHERE chat_id = ?').bind(FIX).run(), 'withdrawn'],
  ]

  it.each(CHANGES)('%s before anything went: nothing is sent and all of it ends the way a single card would', async (_n, change, whole) => {
    const card = await approved(tags(3))
    await change()
    const hub = byStep({})
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls).toEqual([])
    expect(await statesOf(db, card.id)).toEqual(Array(3).fill(whole))
  })

  it.each(CHANGES)('%s while step 1 is out: step 1 keeps its result, and what’s left is withdrawn, never waiting', async (_n, change) => {
    const card = await approved(tags(3))
    const hub = byStep({}, async () => { await change() })
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => c.step)).toEqual([1])
    expect(await statesOf(db, card.id)).toEqual(['sent', 'withdrawn', 'withdrawn'])
    expect((await cardRow(db, card.id))!.state).toBe('failed')
  })

  it.each(CHANGES)('%s halfway through a batch step: no later item and no later step goes', async (_n, change) => {
    const card = await approved([tag([9]), tag(range(5, 20)), tag([8])])
    const hub = byStep({}, async req => { if (req.item?.n === 2) await change() })
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => [c.step, c.item])).toEqual([[1, undefined], [2, 1], [2, 2]])
    const rows = await rowsOf(db, card.id)
    expect([rows[0]!.state, rows[2]!.state]).toEqual(['sent', 'withdrawn'])
    // What's left of the batch goes on no card of its own.
    expect((await itemsOf(db, rows[1]!.id)).map(i => i.state)).toEqual(['sent', 'sent', 'withdrawn', 'withdrawn', 'withdrawn'])
    expect((await db.prepare('SELECT COUNT(*) AS n FROM outbox_actions WHERE group_id IS NULL').first<{ n: number }>())!.n).toBe(0)
    expect(await view(card.id)).toMatchObject({ state: 'failed' })
  })

  it.each([['uses', 't:discount_uses', '100'], ['days', 't:discount_days', '7 days']])('a discount limit on %s lowered while step 1 is out: the code behind it is withdrawn, over the limit', async (_n, key, value) => {
    await ceiling(db, 'shopify.discount.create', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 50 })
    await db.prepare("DELETE FROM settings WHERE key LIKE 't:discount_%'").run()
    const code = { operation: 'shopify.discount.create', args: { code: 'WINTER20', percentOff: 20, endsAt: new Date(T0 + 30 * 86_400_000).toISOString(), usageLimit: 500 } } as const
    const card = await approved([tag([1]), code])
    const hub = byStep({}, async () => {
      await db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 0, 'm_admin', 'req-code')").bind(key, JSON.stringify(value)).run()
    })
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => c.step)).toEqual([1])
    expect((await rowsOf(db, card.id)).map(r => [r.state, r.lapsed_reason])).toEqual([['sent', null], ['withdrawn', 'over_limit']])
  })

  it('an approving admin demoted: before anything, it waits for any admin; halfway, the rest is withdrawn', async () => {
    await person(db, 'm_ob_admin2', 'admin')
    const steps = [tag([1]), note('Order 1 is on its way'), tag([2])]
    const card = await approved(steps, AN_ADMIN)
    await person(db, ADMIN, 'member')
    const hub = byStep({})
    await drain(db, card.id, hub.gateway, clock)
    expect((await rowsOf(db, card.id)).map(r => [r.state, r.approver_kind])).toEqual(Array(3).fill(['waiting', 'admins']))
    const again = (await cardRow(db, card.id))!
    expect(await port(db, clock).answer({ memberId: 'm_ob_admin2', role: 'admin' }, card.id, { choice: 'approve', ifRev: again.rev, steps: 3 })).toMatchObject({ action: { state: 'approved' } })
    const halfway = byStep({}, () => person(db, 'm_ob_admin2', 'member'))
    await drain(db, card.id, halfway.gateway, clock)
    expect(halfway.calls.map(c => c.step)).toEqual([1])
    expect((await rowsOf(db, card.id)).map(r => [r.state, r.lapsed_reason])).toEqual([['sent', null], ['withdrawn', 'approver_not_allowed'], ['withdrawn', 'approver_not_allowed']])
  })

  it('a Pause tells of the card once, whole or halfway', async () => {
    const card = await approved(tags(3))
    expect((await pause(true, 1)).map(n => [n.kind, n.actionId])).toEqual([['approval_lapsed', card.id]])
    await db.prepare("UPDATE outbox_actions SET state = 'denied' WHERE chat_id = ?").bind(FIX).run()
    await pause(false, 0)
    await db.prepare('UPDATE outbox_gate SET paused = 0, do_gen = 0 WHERE id = 1').run()
    const other = await approved([tag([11]), tag([12]), tag([13])])
    await db.prepare("UPDATE outbox_actions SET state = 'sending', attempt = 1, rev = rev + 1, claimed_at_ms = ? WHERE id = ?").bind(now, other.id).run()
    expect((await pause(true, 1)).map(n => [n.kind, n.key])).toEqual([['approval_lapsed', `stopped:${other.id}`]])
    expect(await statesOf(db, other.id)).toEqual(['sending', 'withdrawn', 'withdrawn'])
  })

  it('a Pause that lands once step 1 is claimed, before its call: nothing goes, and no notice asks for an OK that no card waits for', async () => {
    const card = await approved(tags(2))
    const gate = { paused: false, pauseGen: 0 }
    const told: Awaited<ReturnType<typeof pause>> = []
    const during = aroundBatch(db, {
      after: async () => {
        if (gate.paused || (await statesOf(db, card.id))[0] !== 'sending') return
        Object.assign(gate, { paused: true, pauseGen: 1 })
        told.push(...await pause(true, 1))
      },
    })
    const hub = byStep({})
    told.push(...(await drain(during, card.id, hub.gateway, clock, { gate })).notices)
    expect(hub.calls).toEqual([])
    expect(await statesOf(db, card.id)).toEqual(['withdrawn', 'withdrawn'])
    expect((await cardRow(db, card.id))!.state).toBe('withdrawn')
    expect([...new Set(told.map(n => n.key))]).toEqual([`stopped:${card.id}`])
    for (const n of told) expect(n.body).toMatch(/Your Inhouse agent was paused, so this change didn’t run\.$/)
  })

  it('the store that removes a connection names each card it ended once, to tell its task', async () => {
    const card = await approved([tag([1]), note('one'), note('two')], AN_ADMIN)
    expect(await openStores(env).toolConnections.removed('mcp:notes', true, 0, { nowMs: now, requestId: fresh('req'), actorId: ADMIN })).toEqual([{ id: card.id }])
  })

  it.each([['waiting', 0], ['approved', 0], ['halfway', 1]] as const)('one step’s connection removed while the card is %s: all that’s left of it goes', async (when, sent) => {
    const steps = [tag([1]), note('Order 1 is on its way'), tag([2])]
    const card = when === 'waiting' ? await cardWith(db, clock, steps) : await approved(steps, AN_ADMIN)
    if (when === 'halfway') await drain(db, card.id, byStep({}).gateway, clock, { again: () => {} })
    const lone = await port(db, clock).request({ asker: ME, origin: 'chat', chatId: FIX, nowMs: now, jobId: null, invocation: { runId: 'r', turnId: 't', toolUseId: fresh('tu') } }, tag([40]), { mode: 'tool' })
    await runBatch(db, withdrawForRemovedConnection('mcp:notes', { nowMs: now, requestId: fresh('req'), actorId: ADMIN }, null).stmts)
    expect(await statesOf(db, card.id)).toEqual(Array.from({ length: 3 }, (_, i) => (i < sent ? 'sent' : 'withdrawn')))
    if (lone.outcome !== 'waiting') throw new Error(lone.outcome)
    expect((await cardRow(db, lone.action.id))!.state).toBe('waiting')
  })
})

describe('a crash or a lost task (failure 5)', () => {
  it('a step claimed and never heard of: the sweep makes it unclear and withdraws the rest in one go, told once', async () => {
    const card = await approved(tags(3))
    await runBatch(db, [claimStmt({ actionId: card.id, nowMs: now, pauseGen: 0, stamp: 'crash' })])
    expect(await statesOf(db, card.id)).toEqual(['sending', 'approved', 'approved'])
    const hub = byStep({})
    await drain(db, card.id, hub.gateway, clock)
    now += timing().staleSendingMs
    const swept = await sweep()
    expect(await statesOf(db, card.id)).toEqual(['needs_check', 'withdrawn', 'withdrawn'])
    expect(swept.notices.map(n => [n.kind, n.actionId])).toEqual([['needs_check', card.id]])
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls).toEqual([])
  })

  it('the sender gone with step 2’s call at the tool, then started again: nothing goes twice, and that step asks a person', async () => {
    const card = await approved(tags(3))
    let gone = false
    const hub = byStep({}, () => { gone = hub.calls.length === 2 })
    const dying = aroundBatch(db, { before: async () => { if (gone) throw new Error('the process is gone') } })
    await expect(drain(dying, card.id, hub.gateway, clock)).rejects.toThrow('D1 failed')
    expect(await statesOf(db, card.id)).toEqual(['sent', 'sending', 'approved'])
    // Back on its feet: its task runs again, and finds a step nobody can say the end of.
    await drain(db, card.id, hub.gateway, clock)
    now += timing().staleSendingMs
    await sweep()
    await drain(db, card.id, hub.gateway, clock)
    const seen = await view(card.id)
    expect(seen).toMatchObject({ state: 'needs_check', result: '1 of 3 steps is done. 1 needs a check. 1 didn’t run.' })
    expect(seen.steps!.items.map(s => [s.state, s.canResolve])).toEqual([['done', false], ['needs_check', true], ['not_run', false]])
    const { id, rev } = seen.steps!.items[1]!
    expect(await port(db, clock).resolve(ME, id, { outcome: 'sent', ifRev: rev })).toHaveProperty('action')
    await sweep()
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => c.step)).toEqual([1, 2])
    expect(await statesOf(db, card.id)).toEqual(['sent', 'sent', 'withdrawn'])
  })

  it('a late answer settles the step and still starts nothing', async () => {
    const card = await approved(tags(2))
    const late: Promise<void>[] = []
    const hub = byStep({ 1: 'hang' })
    await drain(db, card.id, hub.gateway, clock, { timeoutMs: 1, onLate: p => late.push(p) })
    expect(await statesOf(db, card.id)).toEqual(['needs_check', 'withdrawn'])
    hub.release({ ok: true, value: { ref: 'vip' } })
    await Promise.all(late)
    expect(await statesOf(db, card.id)).toEqual(['sent', 'withdrawn'])
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls).toHaveLength(1)
  })

  it('a task lost between two steps is scheduled again once, by the card', async () => {
    const card = await approved(tags(3))
    const hub = byStep({})
    await drain(db, card.id, hub.gateway, clock, { again: () => {} })
    now += timing().lostTaskMs
    expect((await sweep()).scheduled).toEqual([sendTaskId(card.id)])
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls.map(c => c.step)).toEqual([1, 2, 3])
  })

  it('a send still out hands the task back, and its result asks for the next step', async () => {
    const card = await approved(tags(2))
    const hub = byStep({ 1: 'hang' })
    let runs = 0
    const tails: Promise<void>[] = []
    const { outcomes } = await drain(db, card.id, hub.gateway, clock, { again: () => { runs++ }, detach: { afterMs: 1, tail: p => { tails.push(p) } }, timeoutMs: 5_000 })
    expect(outcomes).toEqual(['in_flight'])
    expect([runs, await statesOf(db, card.id)]).toEqual([0, ['sending', 'approved']])
    hub.release({ ok: true, value: { ref: 'vip' } })
    await Promise.all(tails)
    expect([runs, await statesOf(db, card.id)]).toEqual([1, ['sent', 'approved']])
  })

  it('a card past its days expires whole, told once', async () => {
    const card = await cardWith(db, clock, tags(3))
    now = card.expires_at_ms
    const swept = await sweep()
    expect(await statesOf(db, card.id)).toEqual(['expired', 'expired', 'expired'])
    expect(swept.notices.map(n => [n.kind, n.actionId])).toEqual([['approval_expired', card.id]])
  })

  it('a restored backup holds every step that was queued: a person checks each, none is sent', async () => {
    const card = await approved(tags(3))
    await runBatch(db, restoreHoldStmts({ restoreId: 'rs_1', afterId: 0, gap: false, at: { nowMs: now, actorId: ADMIN, requestId: 'restore' } }, 'hold'))
    expect(await statesOf(db, card.id)).toEqual(['needs_check', 'needs_check', 'needs_check'])
    const hub = byStep({})
    for (let n = 1; n <= 3; n++) {
      expect((await view(card.id)).state).toBe('needs_check')
      const step = (await view(card.id)).steps!.items[n - 1]!
      expect(step.canResolve).toBe(true)
      expect(await port(db, clock).resolve(ME, step.id, { outcome: n === 3 ? 'failed' : 'sent', ifRev: step.rev })).toHaveProperty('action')
    }
    expect(await view(card.id)).toMatchObject({ state: 'failed', steps: { counts: { done: 2, failed: 1 } } })
    await drain(db, card.id, hub.gateway, clock)
    expect(hub.calls).toEqual([])
  })
})
