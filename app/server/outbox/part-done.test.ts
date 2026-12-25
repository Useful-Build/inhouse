// A change that did only part of its order (a hold or its release), from the hub's answer to every reader, on real D1.
// Ways it can go wrong, written first:
//  1. the person is asked whether it went out, or may say it didn't, while part of it is done in the store;
//  2. the card, the waiting turn, a batch's call or a later turn says all of it was done or that nothing was changed, or
//     doesn't name what was done and the permission that's missing;
//  3. the turn waits on for a person when what was done is already known, or hears it a second time;
//  4. an answer after the wait for the hub is dropped, so the card goes on asking, or it overrides a person's word;
//  5. once seen, nothing beside the state says it was only part;
//  6. a change refused whole is told with no reason, or with another change's.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { AuditArgsSchema } from '../../shared/contract/audit.ts'
import { lastLineId, linesSince } from '../db/test-support.ts'
import { resumeFacts, WAIT_MAX_MS } from '../do/brand-agent/asks.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import { ACTION_WORDS, callAction, itemWords, wordsFor } from '../egress/actions.ts'
import { ACTION_TEXTS } from '../prompt/actions.ts'
import { cardOf } from './card.ts'
import { sendAction } from './dispatch.ts'
import { outboxNotifier } from './notify.ts'
import type { OutboxNotifier } from './notify.ts'
import { NEEDS_CHECK_TEXT } from './words.ts'
import { ASKER, HUB_FACTS, PART_HELD, fakeHub, fresh, notices, outbox, requestCtx, rowOf, sendNow, tagArgs, world } from './test-support.ts'
import type { HubMode } from './test-support.ts'
import type { OutboxItemRow } from './types.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const ME = { memberId: ASKER, role: 'member' as const }
const store = outbox(db, () => T0)
const PART = /^Only part of this order is on hold\. The rest may still ship\. .*write_third_party_fulfillment_orders permission\./

beforeEach(() => world(db))

/** An approved action sent once through a fake hub that answers `mode`. */
async function sent(mode: HubMode, notify?: OutboxNotifier) {
  const r = await store.request(requestCtx({ nowMs: T0 }), { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'tool' })
  if (r.outcome !== 'waiting') throw new Error(`expected a card, got ${r.outcome}`)
  await store.answer(ME, r.action.id, { choice: 'once', ifRev: r.action.rev })
  const hub = fakeHub(db, () => mode)
  const note = notices()
  const late: Promise<void>[] = []
  const out = await sendAction(r.action.id, {
    db, nowMs: T0, hub: hub.gateway, notify: notify ?? note.notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 5, onLate: p => late.push(p),
  })
  return { out, note, hub, late, row: (await rowOf(db, r.action.id))! }
}

it('the person can only say they saw it, and every text says which part (failures 1, 2, 5)', async () => {
  const { out, note, row } = await sent('part')
  expect(out).toMatchObject({ kind: 'needs_check', why: 'part' })
  expect(note.list).toEqual([expect.objectContaining({ kind: 'needs_check', body: expect.stringMatching(PART) })])
  const open = cardOf(row, ME, T0)
  expect(open).toMatchObject({ state: 'needs_check', partDone: true, result: expect.stringMatching(PART) })

  expect(await store.resolve(ME, row.id, { outcome: 'failed', ifRev: row.rev })).toEqual({ refused: { code: 'invalid' } })
  expect(await rowOf(db, row.id)).toEqual(row)
  const mark = await lastLineId(db)
  await store.resolve(ME, row.id, { outcome: 'sent', ifRev: row.rev })
  const lines = (await linesSince(db, mark)).map(l => AuditArgsSchema.parse({ action: l.action, ...JSON.parse(l.args_json) }))
  expect(lines).toEqual([expect.objectContaining({ action: 'action.resolved', outcome: 'sent', part: true })])

  const seen = (await rowOf(db, row.id))!
  expect(JSON.parse(seen.result_json!)).toMatchObject({ part: { did: 'held', holds: ['501'], missingScope: 'write_third_party_fulfillment_orders' } })
  expect(cardOf(seen, ME, T0)).toMatchObject({ state: 'sent', partDone: true, result: open.result })

  const later = ACTION_TEXTS.result({ title: 'Hold', lines: [], state: 'sent', ...resumeFacts(seen, seen.asked_by), laterWait: false })
  const inBatch = itemWords({ state: 'sent', result_json: seen.result_json } as OutboxItemRow, { ...seen, kind: 'batch' }, 'Asker', false)
  for (const text of [wordsFor(row, 'Asker', false), wordsFor(seen, 'Asker', false), inBatch, later]) {
    expect(text).toContain('only partly done')
    expect(text).toContain(open.result!)
    expect(text).toContain('never that all of it was done or that nothing was changed')
    expect(text).not.toMatch(/Nothing was changed|, and nothing was changed|went out|go out|isn't clear/)
  }
  expect(later).toContain("with the parts that don't depend on this action")
})

it('the waiting turn hears it at once, and only once (failure 3)', async () => {
  const clock = { now: T0 }
  const rpc = new FakeBrandAgentRpc()
  const turnId = fresh('t')
  rpc.admitActionAnswer = (): Admitted => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_part', chatId: 'c_part', ownerId: ASKER, jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: true, untilMs: T0 + WAIT_MAX_MS }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  let sentAt = 0
  const r = await callAction({
    turnId, runId: 'r_part', chatId: 'c_part', memberId: ASKER, sessionId: '00000000-0000-4000-8000-0000000000d2', model: 'claude-sonnet-5-6',
    sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
  }, 'shopify_order_tag_add', tagArgs(1), {
    db, rpc, now: () => clock.now, requestId: () => fresh('req'), log: () => {},
    sleep: async ms => {
      clock.now += ms
      const row = await db.prepare("SELECT id, rev FROM outbox_actions WHERE state = 'waiting'").first<{ id: string; rev: number }>()
      if (!row) return
      await outbox(db, () => clock.now).answer(ME, row.id, { choice: 'once', ifRev: row.rev })
      await sendNow(db, row.id, clock.now, { mode: 'part' })
      sentAt = clock.now
    },
  })
  expect(r.content[0]!.text).toMatch(/^It was only partly done\. Only part of this order is on hold\. .*write_third_party_fulfillment_orders permission\..* Tell the person exactly that/)
  expect(sentAt).toBeGreaterThan(T0)
  expect(clock.now).toBe(sentAt)
  // Delivered, so "Got it" later starts no turn that says it again.
  expect(rpc.calls.find(c => c.method === 'endAskWait')!.args).toEqual([expect.stringMatching(/^ac_/), true])
})

it('a late answer rewrites the bell already there, with what the card says, and adds none', async () => {
  const bells = async () => (await db.prepare("SELECT body FROM notices WHERE template = 'needs_check'").all<{ body: string }>()).results.map(r => r.body)
  await db.prepare('DELETE FROM notices').run()
  const { row, hub, late } = await sent('hang', outboxNotifier(env))
  expect(await bells()).toEqual([NEEDS_CHECK_TEXT])
  await db.prepare("INSERT INTO notice_reads (member_id, notice_id, at_ms) SELECT ?, id, ? FROM notices WHERE template = 'needs_check'").bind(ASKER, T0).run()
  const reads = () => db.prepare("SELECT COUNT(*) AS n FROM notice_reads r JOIN notices n ON n.id = r.notice_id WHERE n.template = 'needs_check'").first('n')
  hub.release(PART_HELD)
  await Promise.all(late)
  expect(await bells()).toEqual([cardOf((await rowOf(db, row.id))!, ME, T0).result])
  expect(await reads()).toBe(1)
})

it('an answer after the wait for the hub replaces "no answer" (failure 4)', async () => {
  const { row, hub, late } = await sent('hang')
  expect(cardOf(row, ME, T0).partDone).toBeUndefined()
  hub.release(PART_HELD)
  await Promise.all(late)
  expect(cardOf((await rowOf(db, row.id))!, ME, T0)).toMatchObject({ state: 'needs_check', partDone: true, result: expect.stringMatching(PART) })
})

it("an answer after a person said what happened changes nothing (failure 4)", async () => {
  const { row, hub, late } = await sent('hang')
  await store.resolve(ME, row.id, { outcome: 'sent', ifRev: row.rev })
  const said = await rowOf(db, row.id)
  hub.release(PART_HELD)
  await Promise.all(late)
  expect(await rowOf(db, row.id)).toEqual(said)
})

it('a refusal known only by its code: the waiting turn hears why, and a collected call hears its own reason, never its batch’s (failure 6)', async () => {
  const { row } = await sent('no')
  expect(wordsFor(row, 'Asker', false)).toBe(`${ACTION_WORDS.failed} Why: the tool refused it.`)
  const item = { state: 'failed', result_json: null, error_code: 'rate_limited' } as OutboxItemRow
  expect(itemWords(item, { ...row, kind: 'batch' }, 'Asker', false)).toBe(`${ACTION_WORDS.failed} Why: the tool asked to slow down.`)
})
