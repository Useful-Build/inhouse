// How a fix closes and what Today says of it, on the real D1, the real check end and the real BrandAgent. Ways it can
// fail, written first:
//  1. Today shows a batch as done because one item went out, or a card's title, a record or a tool's own words;
//  2. a fix closes while part of it isn't done, its agent is still at work or its last turn failed; or a finished one never closes;
//  3. one that closed keeps saying done after its task changed more;
//  4. someone else sees the task;
//  5. a check that couldn't read the area, left all it found there out for a team's rule, began before the fix finished, or still found the problem confirms or closes
//     it; or a kind that stops matching by itself reads as confirmed; or one fix is confirmed twice;
//  6. the resume note sends the agent to read again in an ordinary task, or while another change still waits;
//  7. a turn that ends in a fix's task never reaches any of this;
//  8. a turn that ended well with nothing proposed reads as stopped, or one that failed, or that ended on a question,
//     as answered; or the task's later change isn't the fix's any more;
//  9. what the person asks in the task later changes how the fix ended, so a card loses its button; or a turn that ended
//     before the fix was started again says how the new start ended;
// 10. Results loses a finished fix once its task goes on, or counts a reorder or held orders as a fix.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { TodayAnswerSchema } from '../../shared/contract/today.ts'
import type { ProblemKey } from '../../shared/contract/today.ts'
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import { routineEnd } from '../routines/end.ts'
import { endTaskId } from '../routines/keys.ts'
import { resultsStore } from '../results/store.ts'
import { FakeScheduler } from '../routines/test-kit.ts'
import { FIX_SETTLE_KIND, checkedFixes, closedKey, finishedFixes, fixResumeNote, fixSettle, fixTurnFinal, settleFix } from './fix-close.ts'
import { runBatch } from '../db/sql.ts'
import { STARTING_MS, openFixes, restartStmt } from './fixes.ts'
import { itemId } from './ids.ts'
import { todayStore } from './store.ts'
import { DAY, SHOPIFY, addSlot } from './test-kit.ts'

const db = env.DB
const ANA = 'm_close_ana'
const BO = 'm_close_bo'
const NOW = Date.parse('2026-06-01T15:00:00Z') // 11:00 AM in New York (the default zone)
const LATER = NOW + 60_000
const idle = { busyChats: async () => [] }
const today = todayStore({ db, tasks: idle })
const SECRET = 'Refund Mrs Smith'

beforeEach(async () => {
  await db.batch(['today_fixes', 'today_aside', 'today_items', 'tool_calls', 'routine_slots', 'outbox_items', 'outbox_actions', 'questions', 'notices'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await db.batch([ANA, BO].map(id => db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', ?, 1)").bind(id, id)))
})

/** A check that ended at `endMs` having found these kinds, stored as the end stores them. */
async function found(kinds: readonly ProblemKey[], endMs: number): Promise<void> {
  const slot = await addSlot({ claimed: endMs - 1000, kind: 'manual', state: 'ended', ended: endMs, text: 'found' })
  for (const key of kinds) {
    const id = await itemId(key, DAY)
    const item = { id, key, sev: PROBLEM_KINDS[key].sevs[0], area: PROBLEM_KINDS[key].area, title: key, sub: '', cost: null, costNote: '', next: 'Next', found: [], sources: [], since: null, foundAt: { iso: new Date(endMs).toISOString(), ms: endMs }, routineRun: slot.runId }
    await db.prepare(`INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET slot_key = excluded.slot_key, claimed_at_ms = excluded.claimed_at_ms, item_json = excluded.item_json`).bind(id, key, DAY, slot.key, endMs - 1000, slot.runId, JSON.stringify(item), endMs).run()
  }
}
async function start(kind: ProblemKey, who = ANA, nowMs = NOW): Promise<string> {
  const r = await today.startFix(await itemId(kind, DAY), { actorId: who, requestId: 'req_close', nowMs })
  if (!('fix' in r)) throw new Error(JSON.stringify(r))
  return r.fix.chatId
}
let n = 0
/** An action of the task as the outbox leaves it; `items`: a batch's, by state. */
async function action(chatId: string, state: string, o: { result?: unknown; items?: [string, number, unknown?, unknown?][]; report?: string | null; atMs?: number; hash?: string; op?: string; args?: unknown; records?: number } = {}): Promise<void> {
  const id = `ac_close${++n}`
  const atMs = o.atMs ?? NOW
  const final = ['sent', 'failed', 'denied', 'withdrawn', 'expired'].includes(state)
  await db.prepare(
    `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key,
       args_json, payload_hash, records, units, card_json, result_json, report, final_at_ms, expires_at_ms, kind, items_n, created_at_ms, updated_at_ms)
     VALUES (?, 1, ?, 'exact', 'chat', 'tool', ?, ?, ?, 'shopify:store', 1, ?, 1, '{}', 'k', ?, ?, ?, 1, ?, ?, ?, ?, 9e15, ?, ?, ?, ?)`,
  ).bind(id, state, ANA, ANA, chatId, o.op ?? 'shopify.order.tag_add', JSON.stringify(o.args ?? {}), o.hash ?? `h_${n}`, o.records ?? 1, JSON.stringify({ title: SECRET }), o.result === undefined ? null : JSON.stringify(o.result),
    o.report === undefined ? (final ? 'tool' : null) : o.report, final ? atMs : null, o.items ? 'batch' : 'single', o.items?.length ?? 0, atMs + n, atMs).run()
  for (const [i, [itemState, records, result, args]] of (o.items ?? []).entries()) {
    await db.prepare(`INSERT INTO outbox_items (item_id, action_id, n, chat_id, args_json, payload_hash, line, records, units, state, result_json, created_at_ms, updated_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`).bind(`oi_${id}_${i}`, id, i + 1, chatId, JSON.stringify(args ?? {}), `h_${id}_${i}`, SECRET, records, itemState, result === undefined ? null : JSON.stringify(result), atMs, atMs).run()
  }
}
const read = async (who = ANA, nowMs = LATER) => TodayAnswerSchema.parse(await today.read(nowMs, false, who))
const row = (chatId: string) => db.prepare('SELECT outcome, line, closed_at_ms FROM today_fixes WHERE chat_id = ?').bind(chatId).first<{ outcome: string | null; line: string | null; closed_at_ms: number | null }>()
const resultOf = async (kind: ProblemKey, who = ANA) => (await read(who)).fixes![await itemId(kind, DAY)]?.result

describe('what Today says of an open fix (failures 1 and 4)', () => {
  it('counts every item of a batch, whatever the batch itself says, and holds counts only for anyone else', async () => {
    await found(['late-orders'], NOW)
    const chat = await start('late-orders')
    expect(await resultOf('late-orders')).toBeUndefined()
    await action(chat, 'sent', { items: [['sent', 5], ['sent', 33], ['failed', 1, { missingScope: 'write_products' }], ['failed', 1, { already: true }]] })
    await action(chat, 'sent', { result: { ref: 'Notes', result: SECRET, toolError: true } })
    const line = '38 of 41 done. 1 came back with an error, 1 didn’t go out, 1 was already set that way.'
    expect(await resultOf('late-orders')).toEqual({ verdict: 'partly', line })
    const theirs = await read(BO)
    expect(theirs.fixes![await itemId('late-orders', DAY)]).toMatchObject({ taskId: null, result: { line } })
    expect(JSON.stringify(theirs)).not.toContain(SECRET)
    expect(JSON.stringify(theirs)).not.toContain(chat)
  })

  it("a batch that was declined, expired or still waits says that of its items, and a waiting card past its expiry isn't waiting", async () => {
    await found(['late-orders'], NOW)
    const chat = await start('late-orders')
    await action(chat, 'denied', { items: [['withdrawn', 2]] })
    await action(chat, 'expired', { items: [['withdrawn', 3]] })
    await action(chat, 'withdrawn', { items: [['withdrawn', 4]] })
    expect((await resultOf('late-orders'))!.line).toBe('0 of 9 done. 2 were declined, 4 didn’t run, 3 weren’t answered in time.')
    await action(chat, 'waiting', { items: [['pending', 5]] })
    expect(await resultOf('late-orders')).toMatchObject({ verdict: 'unfinished' })
    await db.prepare("UPDATE outbox_actions SET expires_at_ms = ? WHERE state = 'waiting'").bind(LATER).run()
    expect((await resultOf('late-orders'))!.line).toContain('8 weren’t answered in time')
  })
})

describe("closing when the task's agent is done (failures 2, 3 and 4)", () => {
  it('closes only once everything went out, the agent is idle and its last turn finished; Today then keeps the line for a day', async () => {
    await found(['late-orders'], NOW)
    const chat = await start('late-orders')
    await action(chat, 'sent', { items: [['sent', 2], ['sent', 1]] })
    expect(await settleFix(db, chat, { finished: false, endedAtMs: LATER }, idle, LATER)).toBe(false)
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, { busyChats: async ids => ids }, LATER)).toBe(false)
    // Done, and the agent hasn't been told: it goes on in a moment.
    await db.prepare('UPDATE outbox_actions SET report = NULL').run()
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(false)
    await db.prepare("UPDATE outbox_actions SET report = 'resume'").run()
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(true)
    expect(await row(chat)).toEqual({ outcome: 'done', line: 'All 3 changes done.', closed_at_ms: LATER })
    const cardId = await itemId('late-orders', DAY)
    const mine = await read(ANA, LATER)
    expect(mine.fixes).toEqual({})
    expect(mine.fixed).toEqual([{ kind: 'late-orders', name: 'Unshipped orders', cardId, by: ANA, taskId: chat, closedAt: expect.objectContaining({ ms: LATER }), result: { verdict: 'done', line: 'All 3 changes done.' } }])
    expect((await read(BO)).fixed).toMatchObject([{ by: ANA, taskId: null }])
    expect((await today.read(LATER + 86_400_000, false, ANA)).fixed).toEqual([])
    // Closed, so the problem is free for whoever finds more to do.
    expect(await start('late-orders', BO, LATER)).not.toBe(chat)
  })

  it('nothing proposed: answered once its turn ended well, for everyone, whatever is asked there later, and still the fix of a change its task makes later (failures 8 and 9)', async () => {
    await found(['low-stock'], NOW)
    const chat = await start('low-stock')
    const state = async (who = ANA) => (await read(who)).fixes![await itemId('low-stock', DAY)]
    expect(await settleFix(db, chat, { finished: true, endedAtMs: NOW + 1 }, { busyChats: async ids => ids }, NOW + 1)).toBe(false)
    // At once, though a fix just started counts as at work.
    expect(await settleFix(db, chat, { finished: true, endedAtMs: NOW + 1 }, idle, NOW + 1)).toBe(true)
    expect(TodayAnswerSchema.parse(await today.read(NOW + 1, false, ANA)).fixes![await itemId('low-stock', DAY)]).toMatchObject({ state: 'answered', taskId: chat })
    expect(await state(BO)).toEqual({ state: 'answered', by: ANA, startedAt: expect.anything(), taskId: null })
    // The person goes on in the task: one turn fails, one ends well, and one asks something nobody answers.
    for (const finished of [false, true]) {
      expect(await settleFix(db, chat, { finished, endedAtMs: NOW + 3 }, idle, NOW + 3)).toBe(false)
      expect((await state())!.state).toBe('answered')
    }
    await question(chat, NOW + 10)
    expect(await settleFix(db, chat, { finished: true, endedAtMs: NOW + 4 }, idle, NOW + 4)).toBe(false)
    expect((await state())!.state).toBe('answered')
    expect(await ended(chat)).toEqual({ answered_at_ms: NOW + 1, stopped_at_ms: null })
    // Then it proposes a change after all: declined, it's a fix that stopped; done, the fix closes by its count.
    await action(chat, 'waiting')
    expect(await state()).toMatchObject({ state: 'waiting', result: { verdict: 'unfinished' } })
    await db.prepare("UPDATE outbox_actions SET state = 'denied', report = 'resume', final_at_ms = 1").run()
    expect(await settleFix(db, chat, { finished: true, endedAtMs: NOW + 5 }, idle, NOW + 5)).toBe(false)
    expect(await state()).toMatchObject({ state: 'stopped', result: { line: '0 of 1 done. 1 was declined.' } })
    await db.prepare("UPDATE outbox_actions SET state = 'sent'").run()
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(true)
    expect(await row(chat)).toMatchObject({ outcome: 'done', line: '1 change done.' })
  })

  const ended = (chat: string) => db.prepare('SELECT answered_at_ms, stopped_at_ms FROM today_fixes WHERE chat_id = ?').bind(chat).first()
  const question = (chat: string, expiresAtMs: number) => db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms)
    VALUES (?, ?, 't', 'tu_close', ?, 'owner', 'Which?', '[]', 'open', 1, ?)`).bind(`q_${'c'.repeat(22)}`, chat, ANA, expiresAtMs).run()

  it('one that stopped keeps Try again when the person asks something in its task, and starts over when it is pressed (failure 9)', async () => {
    await found(['low-stock'], NOW)
    const chat = await start('low-stock')
    const state = async (nowMs: number) => TodayAnswerSchema.parse(await today.read(nowMs, false, ANA)).fixes![await itemId('low-stock', DAY)]!.state
    expect(await settleFix(db, chat, { finished: false, endedAtMs: NOW + 1 }, idle, NOW + 1)).toBe(true)
    expect(await settleFix(db, chat, { finished: true, endedAtMs: NOW + 2 }, idle, NOW + 2)).toBe(false)
    expect(await state(LATER)).toBe('stopped')
    expect(await start('low-stock', ANA, LATER)).toBe(chat)
    expect(await ended(chat)).toEqual({ answered_at_ms: null, stopped_at_ms: null })
    // The turn before it ended first and is settled only now: it says nothing of the new start, which stays its starter's.
    for (const finished of [true, false]) expect(await settleFix(db, chat, { finished, endedAtMs: LATER - 1 }, idle, LATER + 1)).toBe(false)
    expect(await state(LATER + 1)).toBe('working')
    expect(await today.startFix(await itemId('low-stock', DAY), { actorId: BO, requestId: 'req_bo', nowMs: LATER + 1 })).toMatchObject({ taken: { by: ANA, state: 'working' } })
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER + 2 }, idle, LATER + 2)).toBe(true)
    expect(await state(LATER + 2)).toBe('answered')
  })

  describe('started again after a try that did not go through', () => {
    const AGAIN = LATER + STARTING_MS
    /** What the fix says once the new try's agent is done. */
    const retried = async (chat: string, retry: () => Promise<void>) => {
      expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(false)
      expect(await start('late-orders', ANA, AGAIN)).toBe(chat)
      await retry()
      await settleFix(db, chat, { finished: true, endedAtMs: AGAIN + 60_000 }, idle, AGAIN + 60_000)
      return row(chat)
    }

    it.each(['expired', 'denied', 'withdrawn', 'failed'])('a change of the first try that was %s gives way to the different one approved since', async state => {
      await found(['late-orders'], NOW)
      const chat = await start('late-orders')
      await action(chat, state)
      expect(await retried(chat, () => action(chat, 'sent', { atMs: AGAIN + 1 }))).toMatchObject({ outcome: 'done', line: '1 change done.' })
    })

    it('the refused items of a batch give way to one call for them, and what went out still counts', async () => {
      await found(['late-orders'], NOW)
      const chat = await start('late-orders')
      const order = (n: number) => ({ orderIds: [`gid://shopify/Order/${n}`] })
      await action(chat, 'sent', { items: [['sent', 1, undefined, order(1)], ['sent', 1, undefined, order(2)], ['failed', 1, undefined, order(3)], ['failed', 1, undefined, order(4)]] })
      const both = { orderIds: [3, 4].map(n => order(n).orderIds[0]) }
      expect(await retried(chat, () => action(chat, 'sent', { atMs: AGAIN + 1, args: both, records: 2 }))).toMatchObject({ outcome: 'done', line: 'All 4 changes done.' })
    })

    it.each([['a batch', true], ['one call', false]])('orders %s was refused that the retry leaves out are still not done, until a later change names them', async (_, batch) => {
      await found(['late-orders'], NOW)
      const chat = await start('late-orders')
      const orders = (...ns: number[]) => ({ orderIds: ns.map(n => `gid://shopify/Order/${n}`) })
      if (batch) await action(chat, 'sent', { items: [1, 2, 3, 4, 5, 6, 7, 8].map(n => [n < 7 ? 'sent' : 'failed', 1, undefined, orders(n)]) })
      else { await action(chat, 'sent', { args: orders(1, 2, 3, 4, 5, 6), records: 6 }); await action(chat, 'failed', { args: orders(7, 8), records: 2 }) }
      expect(await retried(chat, () => action(chat, 'sent', { atMs: AGAIN + 1, args: orders(7) }))).toMatchObject({ outcome: null })
      expect((await today.read(AGAIN + 60_000, false, ANA)).fixes![await itemId('late-orders', DAY)]!.result).toEqual({ verdict: 'partly', line: '7 of 8 done. 1 didn’t go out.' })
      await action(chat, 'sent', { atMs: AGAIN + 2, args: orders(8) })
      await settleFix(db, chat, { finished: true, endedAtMs: AGAIN + 90_000 }, idle, AGAIN + 90_000)
      expect(await row(chat)).toMatchObject({ outcome: 'done', line: 'All 8 changes done.' })
    })

    it('a call that went out for some orders keeps the refused ones no later change names', async () => {
      const gid = (n: number) => `gid://shopify/Order/${n}`
      await found(['late-orders'], NOW)
      const chat = await start('late-orders')
      await action(chat, 'sent', { args: { orderIds: [1, 2, 3].map(gid) }, result: { partial: { sent: ['1'], refused: ['2', '3'], unclear: [] } } })
      const one = await retried(chat, () => action(chat, 'sent', { atMs: AGAIN + 1, args: { orderIds: [gid(2)] } }))
      expect(one).toMatchObject({ outcome: null })
      expect((await today.read(AGAIN + 60_000, false, ANA)).fixes![await itemId('late-orders', DAY)]!.result!.line).toBe('2 of 3 done. 1 didn’t go out.')
      await action(chat, 'sent', { atMs: AGAIN + 2, args: { orderIds: [gid(3)] } })
      await settleFix(db, chat, { finished: true, endedAtMs: AGAIN + 90_000 }, idle, AGAIN + 90_000)
      expect(await row(chat)).toMatchObject({ outcome: 'done', line: 'All 3 changes done.' })
    })

    it('keeps the first try while nothing new is proposed, and always one that came back with an error', async () => {
      await found(['late-orders'], NOW)
      const chat = await start('late-orders')
      await action(chat, 'expired')
      await action(chat, 'sent', { result: { toolError: true } })
      const line = async () => (await today.read(AGAIN + 60_000, false, ANA)).fixes![await itemId('late-orders', DAY)]!.result!.line
      await retried(chat, async () => { expect(await line()).toBe('0 of 2 done. 1 came back with an error, 1 wasn’t answered in time.') })
      await action(chat, 'sent', { atMs: AGAIN + 1 })
      expect(await line()).toBe('1 of 2 done. 1 came back with an error.')
    })

    it("keeps what Shopify said of an order's hold, so a hold it says is gone isn't called on hold", async () => {
      await found(['late-orders'], NOW)
      const chat = await start('late-orders')
      const hold = (state: string, order: string, atMs: number, result?: unknown) => action(chat, state, { op: 'shopify.order.hold', args: { orderId: order }, atMs, ...(result === undefined ? {} : { result }) })
      await hold('sent', '1', NOW)
      await hold('failed', '1', NOW, { nothing_to_hold: true })
      expect(await retried(chat, () => hold('sent', '2', AGAIN + 1))).toMatchObject({ outcome: null })
    })
  })

  it('an answer written just before the press is forgotten by it (failure 9)', async () => {
    await found(['low-stock'], NOW)
    const chat = await start('low-stock')
    const read = (await openFixes(db, LATER))[0]!
    await settleFix(db, chat, { finished: true, endedAtMs: NOW + 1 }, idle, NOW + 1)
    await runBatch(db, [restartStmt(read, LATER)])
    expect(await ended(chat)).toEqual({ answered_at_ms: null, stopped_at_ms: null })
  })

  it('a turn that ends on a question to the person has not answered (failure 8)', async () => {
    await found(['low-stock'], NOW)
    const chat = await start('low-stock')
    await question(chat, LATER)
    expect(await settleFix(db, chat, { finished: true, endedAtMs: NOW + 1 }, idle, NOW + 1)).toBe(false)
    expect((await read()).fixes![await itemId('low-stock', DAY)]!.state).toBe('stopped')
  })

  it.each([['failed', undefined], ['denied', undefined], ['needs_check', undefined], ['sent', { ref: 'x', toolError: true }], ['sent', { part: { did: 'held', holds: ['501'] } }]])('one change %s beside one that went out: it stays open', async (state, result) => {
    await found(['late-orders'], NOW)
    const chat = await start('late-orders')
    await action(chat, 'sent')
    await action(chat, state, { result })
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(false)
    expect((await row(chat))!.closed_at_ms).toBeNull()
  })

  it.each([['a card', undefined], ['a whole batch', [['withdrawn', 2], ['withdrawn', 1]] as [string, number][]]])('%s sent back for a change holds the fix until the next version goes out', async (_, items) => {
    await found(['late-orders'], NOW)
    const chat = await start('late-orders')
    await action(chat, 'denied', { items, atMs: NOW })
    await db.prepare("UPDATE outbox_actions SET change_note = ?, change_note_by = ?, final_at_ms = ?").bind(SECRET, ANA, NOW + 1000).run()
    const back = items ? '0 of 3 done. 3 were sent back for a change.' : '0 of 1 done. 1 was sent back for a change.'
    expect(await resultOf('late-orders')).toEqual({ verdict: 'nothing', line: back })
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(false)
    await action(chat, 'sent', { items, ...(items ? { items: items.map(([, r]) => ['sent', r] as [string, number]) } : {}), atMs: NOW + 2000 })
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(true)
    expect(await row(chat)).toMatchObject({ outcome: 'done', line: items ? 'All 3 changes done.' : '1 change done.' })
  })

  it('all of it already that way closes as cleared, never done', async () => {
    await found(['oversold'], NOW)
    const chat = await start('oversold')
    await action(chat, 'failed', { result: { already: true } })
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(true)
    expect(await row(chat)).toMatchObject({ outcome: 'cleared', line: '0 of 1 done. 1 was already set that way.' })
  })

  it('more changes in the same task after it closed move its line; a set-aside fix keeps none', async () => {
    await found(['late-orders'], NOW)
    const chat = await start('late-orders')
    await action(chat, 'sent')
    await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(false)
    await action(chat, 'failed')
    expect(await settleFix(db, chat, { finished: false, endedAtMs: LATER }, idle, LATER)).toBe(true)
    expect(await row(chat)).toEqual({ outcome: 'partly', line: '1 of 2 done. 1 didn’t go out.', closed_at_ms: LATER })
    await db.prepare("UPDATE today_fixes SET outcome = 'set_aside', line = NULL").run()
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(false)
  })

  it('every turn that ends in a fix task gets its settle, on the real object, and no other task does (failure 7)', async () => {
    await found(['late-orders'], Date.now())
    const chat = await start('late-orders')
    const agent = brandAgent(env)
    await runInDurableObject(agent, (_i, s) => {
      const tasks: { id: string; payload: unknown }[] = []
      const scheduler = { schedule: (t: { id: string; payload: unknown }) => { tasks.push(t) } }
      const turn = (chatId: string, source: string) => s.storage.sql.exec(
        `INSERT INTO turns (turn_id, run_id, chat_id, owner_id, ord, client_key, payload_hash, state, priority, text, attachments_json, model, picker_id, side_model, effort, max_turns, answer_position, source, created_at_ms)
         VALUES (?, 'r', ?, 'm', 1, 'k', 'h', 'ended', 'next', 't', '[]', 'm', 'p', 's', 'low', 1, 'x', ?, 1)`, `t_${chatId}`, chatId, source)
      turn(chat, 'fix')
      turn('c_ordinary', 'person')
      fixTurnFinal(s.storage.sql, scheduler as never, { chat_id: chat, outcome: 'done' }, NOW)
      fixTurnFinal(s.storage.sql, scheduler as never, { chat_id: 'c_ordinary', outcome: 'done' }, NOW)
      s.storage.sql.exec('DELETE FROM turns WHERE chat_id IN (?, ?)', chat, 'c_ordinary')
      expect(tasks).toMatchObject([{ id: `${FIX_SETTLE_KIND}:${chat}`, payload: { finished: true, endedAtMs: NOW } }])
    })
    await action(chat, 'sent')
    const told: unknown[] = []
    await fixSettle({ id: `${FIX_SETTLE_KIND}:${chat}`, kind: FIX_SETTLE_KIND, gen: 1, dueAtMs: LATER, payload: { finished: true, endedAtMs: LATER }, attempts: 0 }, { env, nowMs: LATER, agent: { changed: lists => { told.push(lists) } } })
    expect(await row(chat)).toMatchObject({ outcome: 'done' })
    expect(told).toEqual([['problems']])
  })
})

describe('what a later check says of it (failure 5)', () => {
  const CONNECT = { listConnections: async () => ({ ok: true, value: [] }), listAccounts: async () => ({ ok: true, value: [] }) }
  /** A check that began at `claimed`, ran a minute and found these kinds, through the real end and the real object. */
  async function check(claimed: number, o: { finds?: ProblemKey[]; gaps?: string[]; leftOut?: ProblemKey } = {}): Promise<void> {
    const s = await addSlot({ claimed, kind: 'manual' })
    if (o.leftOut) await db.prepare('UPDATE routine_slots SET submit_json = ? WHERE slot_key = ?').bind(JSON.stringify({ rules: [{ id: `cr_${'a'.repeat(22)}`, kind: o.leftOut, words: 'preorders', skus: [] }] }), s.key).run()
    await db.prepare("UPDATE tool_calls SET hook = 'PreToolUse' WHERE turn_id = ?").bind(s.turnId).run()
    const items = (o.finds ?? []).map(key => ({ key, sev: PROBLEM_KINDS[key].sevs[0], area: PROBLEM_KINDS[key].area, title: key, sub: '', cost: null, costNote: '', next: 'n', found: [], sources: [], since: null }))
    const structuredOutput = { coverage: o.gaps ? 'incomplete' : 'complete', gaps: o.gaps ?? [], items, leads: [], ignored: o.leftOut ? [{ rule: 1, kind: o.leftOut, count: 2, sev: PROBLEM_KINDS[o.leftOut].sevs[0] }] : [] }
    const task: DueTask = { id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: claimed, attempts: 0, payload: { turnId: s.turnId, runId: s.runId, chatId: 'c', outcome: 'done', failure: null, structuredOutput } }
    await routineEnd(task, { nowMs: claimed + 60_000, env: { DB: db, HUB: SHOPIFY, HUB_CONNECT: CONNECT, BRAND_AGENT: env.BRAND_AGENT } as unknown as Env, scheduler: new FakeScheduler(), agent: { changed: () => {}, flushTurn: async () => true } })
  }
  const AT_2PM = Date.parse('2026-06-01T17:59:00Z')
  const DONE = '1 change done.'

  async function closed(kind: ProblemKey): Promise<string> {
    await found([kind], NOW)
    const chat = await start(kind)
    await action(chat, 'sent')
    await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)
    return chat
  }

  it('confirms a finished fix once, by the time the check ran', async () => {
    const chat = await closed('late-orders')
    await check(AT_2PM)
    expect(await row(chat)).toEqual({ outcome: 'done', line: `${DONE} Confirmed at the 2:00 PM check.`, closed_at_ms: LATER })
    await check(AT_2PM + 3_600_000)
    expect((await row(chat))!.line).toBe(`${DONE} Confirmed at the 2:00 PM check.`)
    // The agent's later turn with nothing more changed leaves the check's word there.
    expect(await settleFix(db, chat, { finished: true, endedAtMs: AT_2PM + 1 }, idle, AT_2PM + 1)).toBe(false)
  })

  it('a check that was already reading when the fix closed, and saved the problem after it, does not keep the next one from confirming it', async () => {
    const chat = await closed('late-orders')
    await check(LATER - 30_000, { finds: ['late-orders'] })
    await check(AT_2PM)
    expect((await row(chat))!.line).toBe(`${DONE} Confirmed at the 2:00 PM check.`)
  })

  it.each([
    ['it could not read the orders', AT_2PM, { gaps: ['orders'] }],
    ['it began before the fix closed', LATER - 1, {}],
    ['it still found it', AT_2PM, { finds: ['late-orders' as const] }],
    ["a team's rule left it out", AT_2PM, { leftOut: 'late-orders' as const }],
  ])('says nothing when %s', async (_why, claimed, o) => {
    const chat = await closed('late-orders')
    await check(claimed, o)
    expect((await row(chat))!.line).toBe(DONE)
  })

  it('nor once an earlier check still found it, or when the kind stops matching by itself', async () => {
    const orders = await closed('late-orders')
    await check(AT_2PM - 3_600_000, { finds: ['late-orders'] })
    await check(AT_2PM)
    expect((await row(orders))!.line).toBe(DONE)
    const spike = await closed('refund-spike')
    await check(AT_2PM + 60_000)
    expect((await row(spike))!.line).toBe(DONE)
  })

  it("a stopped fix stays open when a team's rule left its problem out", async () => {
    await found(['late-orders'], NOW)
    const chat = await start('late-orders')
    await action(chat, 'sent')
    await action(chat, 'denied')
    await check(AT_2PM, { leftOut: 'late-orders' })
    expect(await row(chat)).toMatchObject({ outcome: null, closed_at_ms: null })
  })

  it('an answered fix the check no longer finds closes as cleared', async () => {
    await found(['low-stock'], NOW)
    const chat = await start('low-stock')
    await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)
    await check(AT_2PM)
    expect(await row(chat)).toMatchObject({ outcome: 'cleared', line: 'Nothing was changed. The 2:00 PM check didn’t find it any more.' })
  })

  it('closes a stopped fix the check no longer finds, as cleared, with what was done of it', async () => {
    await found(['late-orders', 'refund-spike'], NOW)
    const [orders, spike] = [await start('late-orders'), await start('refund-spike')]
    await action(orders, 'sent')
    await action(orders, 'denied')
    await check(AT_2PM)
    expect(await row(orders)).toMatchObject({ outcome: 'cleared', line: '1 of 2 done. 1 was declined. The 2:00 PM check didn’t find it any more.' })
    expect(await row(spike)).toMatchObject({ outcome: 'cleared', line: 'Nothing was changed. The 2:00 PM check didn’t find it any more.' })
  })

  it('leaves one that waits, has its agent at work, changed something since the check began, or that it still finds', async () => {
    await found(['late-orders', 'oversold', 'low-stock', 'open-returns'], NOW)
    const waits = await start('late-orders')
    await action(waits, 'waiting')
    const works = await start('oversold')
    const changed = await start('low-stock')
    await action(changed, 'sent', { atMs: AT_2PM + 1 })
    await start('open-returns')
    await runInDurableObject(brandAgent(env), (_i, s) => { s.storage.sql.exec("INSERT INTO runs (run_id, chat_id, owner_id, state, started_at_ms) VALUES ('r_closelive', ?, 'm_x', 'live', 1)", works) })
    await check(AT_2PM, { finds: ['open-returns'] })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM today_fixes WHERE closed_at_ms IS NULL').first('n')).toBe(4)
    await runInDurableObject(brandAgent(env), (_i, s) => { s.storage.sql.exec("DELETE FROM runs WHERE run_id = 'r_closelive'") })
  })
})

describe('a fix that holds orders', () => {
  const order = (op: 'hold' | 'release_hold', n: number) => ({ op: `shopify.order.${op}`, args: { orderId: `gid://shopify/Order/${n}` } })

  it('is finished only while none of its orders is on hold', async () => {
    const isFinished = async (chat: string) => (await finishedFixes(db, 0, LATER)).has(closedKey('oversold', (await row(chat))!.closed_at_ms!))
    await found(['oversold'], NOW)
    const chat = await start('oversold')
    await action(chat, 'sent', order('hold', 1))
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(true)
    expect(await isFinished(chat)).toBe(false)
    await action(chat, 'sent', order('release_hold', 1))
    await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)
    expect(await isFinished(chat)).toBe(true)
    await action(chat, 'sent', order('hold', 2))
    await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)
    expect(await isFinished(chat)).toBe(false)
  })

  it('says on hold, never done or confirmed, on Today, at its close, after a later check and in the resume note', async () => {
    await found(['oversold'], NOW)
    const chat = await start('oversold')
    for (const o of [1, 2, 3]) await action(chat, 'sent', order('hold', o))
    const said = '3 orders on hold. What’s left won’t ship until the holds are released.'
    expect(await resultOf('oversold')).toMatchObject({ line: said })
    expect(await fixResumeNote(db, { chat_id: chat, state: 'sent' }, LATER)).toContain(`Counted from the changes themselves: ${said} `)
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(true)
    expect(await row(chat)).toMatchObject({ outcome: 'done', line: said })
    await runBatch(db, await checkedFixes(db, { clear: ['oversold'], claimedAtMs: LATER + 1000, clock: '2:00 PM', nowMs: LATER + 2000, tasks: idle }))
    expect(await row(chat)).toMatchObject({ line: said })
    await action(chat, 'sent', order('release_hold', 2))
    expect(await settleFix(db, chat, { finished: true, endedAtMs: LATER }, idle, LATER)).toBe(true)
    expect(await row(chat)).toMatchObject({ line: '2 orders on hold. What’s left won’t ship until the holds are released. 2 other changes done.' })
  })

  it.each(['1 order on hold, not shipped.', '1 order on hold. What’s left won’t ship until the hold is released.'])('a later check never confirms a closed fix that reads "%s"', async line => {
    await found(['oversold'], NOW)
    const chat = await start('oversold')
    await db.prepare("UPDATE today_fixes SET closed_at_ms = ?, outcome = 'done', line = ? WHERE chat_id = ?").bind(NOW + 100, line, chat).run()
    await runBatch(db, await checkedFixes(db, { clear: ['oversold'], claimedAtMs: LATER, clock: '2:00 PM', nowMs: LATER + 1000, tasks: idle }))
    expect(await row(chat)).toMatchObject({ line })
  })

  it('a stopped one the check no longer finds is not confirmed', async () => {
    await found(['oversold'], NOW)
    const chat = await start('oversold')
    await action(chat, 'sent', order('hold', 1))
    await runBatch(db, await checkedFixes(db, { clear: ['oversold'], claimedAtMs: NOW + 1000, clock: '2:00 PM', nowMs: NOW + STARTING_MS + 2000, tasks: idle }))
    expect(await row(chat)).toMatchObject({ line: '1 order on hold. What’s left won’t ship until the hold is released. The 2:00 PM check didn’t find it any more.' })
  })
})

describe('what Results counts as a fix (failure 10)', () => {
  const fixed = async (period = '2026-06', nowMs = LATER) => (await resultsStore({ db }).read(period, { memberId: ANA, role: 'member' }, nowMs))!.fixes.map(f => ({ kind: f.kind, at: f.closedAt.ms }))
  const settle = (chat: string, atMs = LATER) => settleFix(db, chat, { finished: true, endedAtMs: atMs }, idle, atMs)
  const hold = (n: number, op = 'hold') => ({ op: `shopify.order.${op}`, args: { orderId: `gid://shopify/Order/${n}` } })

  it.each(['failed', 'denied', 'expired', 'needs_check'])('a finished fix stays, on its day, when a change asked in its task later is %s', async state => {
    await found(['late-orders'], NOW)
    const chat = await start('late-orders')
    await action(chat, 'sent')
    await settle(chat)
    await action(chat, state)
    expect(await settle(chat, LATER + 3 * 86_400_000)).toBe(true)
    expect((await row(chat))!.outcome).not.toBe('done')
    expect(await fixed()).toEqual([{ kind: 'late-orders', at: LATER }])
  })

  it('a purchase order is no fix: its stock is still on the way', async () => {
    await found(['out-of-stock'], NOW)
    const chat = await start('out-of-stock')
    await action(chat, 'sent', { op: 'purchase_order.create' })
    await settle(chat)
    expect(await row(chat)).toMatchObject({ outcome: 'done', line: '1 change done.' })
    expect(await fixed()).toEqual([])
  })

  it('a purchase order made later in its task takes no finished fix away', async () => {
    await found(['late-orders'], NOW)
    const chat = await start('late-orders')
    await action(chat, 'sent')
    await settle(chat)
    await action(chat, 'sent', { op: 'purchase_order.create' })
    await settle(chat, LATER + 1000)
    expect(await fixed()).toEqual([{ kind: 'late-orders', at: LATER }])
  })

  it('orders on hold are no fix, alone or beside other changes, until the last is released', async () => {
    await found(['oversold'], NOW)
    const chat = await start('oversold')
    await action(chat, 'sent', hold(1))
    await action(chat, 'sent')
    await settle(chat)
    expect(await row(chat)).toMatchObject({ outcome: 'done', line: '1 order on hold. What’s left won’t ship until the hold is released. 1 other change done.' })
    expect(await fixed()).toEqual([])
    await action(chat, 'sent', hold(1, 'release_hold'))
    await settle(chat, LATER + 1000)
    expect(await fixed()).toEqual([{ kind: 'oversold', at: LATER + 1000 }])
  })

  it('a stopped fix a check closes counts when all of it was done, never for a purchase order or a held order', async () => {
    await found(['late-orders', 'oversold', 'out-of-stock', 'refund-spike'], NOW)
    await action(await start('late-orders'), 'sent')
    await action(await start('oversold'), 'sent', hold(1))
    await action(await start('out-of-stock'), 'sent', { op: 'purchase_order.create' })
    await action(await start('refund-spike'), 'denied')
    const nowMs = NOW + STARTING_MS + 2000
    await runBatch(db, await checkedFixes(db, { clear: ['late-orders', 'oversold', 'out-of-stock', 'refund-spike'], claimedAtMs: NOW + 1000, clock: '2:00 PM', nowMs, tasks: idle }))
    expect(await db.prepare('SELECT COUNT(*) AS n FROM today_fixes WHERE closed_at_ms IS NOT NULL').first('n')).toBe(4)
    expect(await fixed()).toEqual([{ kind: 'late-orders', at: nowMs }])
  })
})

describe('the resume note (failure 6)', () => {
  it('gives the counts and the re-read after the last change, in a fix only', async () => {
    await found(['late-orders'], NOW)
    const chat = await start('late-orders', ANA, NOW - STARTING_MS)
    const note = (chatId: string, state: 'sent' | 'denied') => fixResumeNote(db, { chat_id: chatId, state }, LATER)
    await action('c_ordinary', 'sent')
    expect(await note('c_ordinary', 'sent')).toBe('')
    await action(chat, 'denied')
    expect(await note(chat, 'denied')).toBe('')
    await action(chat, 'sent')
    expect(await note(chat, 'sent')).toMatch(/Counted from the changes themselves: 1 of 2 done\. 1 was declined\. .*read the same records again now/)
    await action(chat, 'waiting')
    expect(await note(chat, 'sent')).toBe('')
  })
})
