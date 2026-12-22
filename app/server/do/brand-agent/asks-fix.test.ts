// The resume turn of a change in a fix started from Today, through the real deliver. Ways it can fail:
//  1. the note leaves out the counts and the re-read once the last change has its result, or an ordinary task gets them;
//  2. a whole fix on one card resumes the task once a step, before its last step ended, or not at all; the counts go more
//     than once, or call a step that never ran failed.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { ACTION_TEXTS } from '../../prompt/actions.ts'
import { fixCountedText } from '../../prompt/fix.ts'
import { cardWith, drain, FIX, fixWorld, ME, port, rowsOf, stepHub, tag } from '../../outbox/group/test-support.ts'
import type { StepMode } from '../../outbox/group/test-support.ts'
import { ASKER, fresh, outbox, requestCtx, tagArgs, world } from '../../outbox/test-support.ts'
import { d1Chat, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import { fixResult, fixSteps } from '../../today/fix-result.ts'
import { Asks, deliverTaskId } from './asks.ts'

const db = env.DB
const SETTINGS = { model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium' as const, sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: [], webSearch: false, subagentModel: 'claude-sonnet-5-6' }

beforeEach(async () => { await world(db) })

it.each([
  ['a fix', true, `The note. ${fixCountedText('1 change done.')}`],
  ['an ordinary task', false, 'The note.'],
])("%s: the last change's resume note", (_what, fix, text) => inAgent(async h => {
  const chat = `c_${fresh('note')}`
  await d1Chat(chat, ASKER)
  const sent = await h.submit(chat, 'key-asksfix', { member: ASKER })
  if ('refused' in sent) throw new Error(JSON.stringify(sent))
  await settle()
  const r = await outbox(db, () => h.clock.now).request(requestCtx({ nowMs: h.clock.now, chatId: chat }), { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'ask_only' })
  if (r.outcome !== 'waiting') throw new Error(r.outcome)
  await db.prepare("UPDATE outbox_actions SET state = 'sent', result_json = '{\"ref\":\"vip\"}', final_at_ms = 1, report = 'later', turn_id = NULL WHERE id = ?").bind(r.action.id).run()
  if (fix) await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_asks', 'late-orders', 'p_1', ?, ?, 1)").bind(chat, ASKER).run()
  await new Asks({ sql: h.sql, scheduler: h.sched, db, core: h.core, deps: { texts: { result: () => 'The note.', steps: () => 'The steps.' }, settings: async () => SETTINGS, defaultSettings: async () => SETTINGS }, now: () => h.clock.now }).deliver(r.action.id)
  expect(h.turns().filter(t => t.chat_id === chat && t.source === 'action').map(t => t.text)).toEqual([text])
}))

describe('a whole fix on one card (failure 2)', () => {
  it.each([
    ['every step done', {}, 'Every step is done.', 'All 3 changes done.'],
    ['step 2 refused', { 2: 'no' }, 'Step 3, "Add a tag to order 3", didn\'t run', '1 of 3 done. 1 didn’t go out, 1 was withdrawn.'],
  ] as [string, Partial<Record<number, StepMode>>, string, string][])('%s: one resume turn, after the last step, with each outcome and the counts once', (_what, modes, words, counted) => inAgent(async h => {
    await fixWorld(db)
    const now = () => h.clock.now
    const sent = await h.submit(FIX, 'key-asksgroup', { member: ASKER })
    if ('refused' in sent) throw new Error(JSON.stringify(sent))
    await settle()
    const card = await cardWith(db, now, [tag([1]), tag([2]), tag([3])], { invocation: { runId: h.turn(sent.turnId).run_id, turnId: sent.turnId, toolUseId: 'tu_group' } })
    // The turn stopped waiting before the answer came.
    await db.prepare("UPDATE outbox_actions SET report = 'later', turn_id = NULL WHERE id = ?").bind(card.id).run()
    const asks = new Asks({ sql: h.sql, scheduler: h.sched, db, core: h.core, deps: { texts: ACTION_TEXTS, settings: async () => SETTINGS, defaultSettings: async () => SETTINGS }, now })
    const resumes = () => h.turns().filter(t => t.chat_id === FIX && t.source === 'action').map(t => t.text)
    /** What the sweep and each step's own change ask for: a delivery of every row, the card's and its steps'. */
    const deliverAll = async () => {
      await asks.sweep()
      for (const r of await rowsOf(db, card.id)) await asks.deliver(r.id)
      for (const t of h.dueTasks().filter(t => t.id === deliverTaskId(card.id))) await asks.deliver(t.id.slice(deliverTaskId('').length))
    }
    expect(await port(db, now).answer(ME, card.id, { choice: 'approve', ifRev: card.rev, steps: 3 })).toHaveProperty('action')
    const hub = stepHub(db, (_req, step) => modes[step] ?? 'ok', async () => {
      await deliverAll()
      expect(resumes()).toEqual([])
    })
    await drain(db, card.id, hub.gateway, now)
    await deliverAll()
    await deliverAll()
    expect(resumes()).toHaveLength(1)
    const [text] = resumes()
    for (const n of [1, 2, 3]) expect(text!.split(`Step ${n}, `)).toHaveLength(2)
    expect(text).toContain(words)
    expect(text!.split(fixCountedText(counted))).toHaveLength(2)
    expect((await rowsOf(db, card.id)).map(r => r.report)).toEqual(['resume', 'none', 'none'])
  }))

  it('sent back for a change: the note once, and the next version stands for all of it', () => inAgent(async h => {
    await fixWorld(db)
    const now = () => h.clock.now
    const card = await cardWith(db, now, [tag([1]), tag([2])])
    expect(await port(db, now).answer(ME, card.id, { choice: 'deny', ifRev: card.rev, steps: 2, changeNote: 'Order 5, not 2' })).toHaveProperty('action')
    const line = async () => fixResult((await fixSteps(db, [FIX], h.clock.now)).get(FIX)!)
    expect(await line()).toEqual({ verdict: 'nothing', held: 0, line: '0 of 2 done. 2 were sent back for a change.' })
    h.clock.now += 1_000
    const next = await cardWith(db, now, [tag([1]), tag([5])])
    const yes = await port(db, now).answer(ME, next.id, { choice: 'approve', ifRev: next.rev, steps: 2 })
    expect(yes).toHaveProperty('action')
    await drain(db, next.id, stepHub(db, () => 'ok').gateway, now)
    expect(await line()).toEqual({ verdict: 'done', held: 0, line: 'All 2 changes done.' })
  }))
})
