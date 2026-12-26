// A question asked again in place of an earlier one (an edited question, Regenerate, Try again), on the engine's real
// SQLite and the test D1. Ways it can fail:
//  1. the earlier question's card keeps waiting beside the new one, so both can be approved; also when the page only knows
//     the turn (a reload), when it isn't the chat's last question, or when the card was made by a turn that carried it on;
//  2. a card goes that should stay: a later question's, another chat's, or one approved, going out or gone;
//  3. a card goes in part: some steps of a fix, or a list whose other items stay;
//  4. another person's or another chat's turn is taken for this one's;
//  5. a send that is refused, or sent again under its key, takes cards back;
//  6. the withdrawn card starts a turn of its own, or the chat isn't told it changed.
import { beforeEach, describe, expect, it } from 'vitest'
import { ASKER, fresh, outbox, requestCtx, rowOf, world } from '../../outbox/test-support.ts'
import { note, port, rowsOf, tag } from '../../outbox/group/test-support.ts'
import { ceiling } from '../../permissions/test-support.ts'
import { inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { asked, asksOf, by, db, finish, liveTurn, results, send, settled, stopped, wireOwed, told } from '../../testing/brand-agent/stop-kit.ts'
import { deliverTaskId } from './asks.ts'

beforeEach(async () => { await world(db) })

const stateOf = async (id: string) => (await rowOf(db, id))!.state
const key = () => `key-${fresh('k')}`.replace(/[^A-Za-z0-9_-]/g, '')
/** The question asked again in place of `turnId`'s. */
async function instead(h: Harness, chat: string, turnId: string, o: { key?: string; member?: string } = {}) {
  const a = await h.submit(chat, o.key ?? key(), { member: o.member ?? ASKER, replacesTurn: turnId })
  await settle()
  return a
}
const waiting = async (chat: string) =>
  (await db.prepare("SELECT id FROM outbox_actions WHERE chat_id = ? AND state = 'waiting' ORDER BY created_at_ms").bind(chat).all<{ id: string }>()).results.map(r => r.id)
const approve = async (h: Harness, id: string) => outbox(db, () => h.clock.now).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'once', ifRev: (await rowOf(db, id))!.rev })

describe('the earlier question\'s cards (failures 1 and 6)', () => {
  it('a card for 20 waits, the question is stopped, edited and sent for 12: only the new card waits, and the first can\'t be approved', () => inAgent(async h => {
    wireOwed(h)
    const { turnId, chat } = await liveTurn(h)
    const first = await asked(h, turnId, chat, 20)
    const shown = (await rowOf(db, first))!.rev
    await stopped(h, turnId, 2)
    const a = await instead(h, chat, turnId)
    if ('refused' in a) throw new Error(a.refused.code)
    // Taken back before the new turn asked for anything.
    expect(await rowOf(db, first)).toMatchObject({ state: 'withdrawn', report: 'none', lapsed_reason: null, coalesce_key: null })
    const second = await asked(h, a.turnId, chat, 12)
    expect(await waiting(chat)).toEqual([second])
    expect(await outbox(db, () => h.clock.now).answer({ memberId: ASKER, role: 'member' }, first, { choice: 'once', ifRev: shown })).toEqual({ refused: { code: 'conflict' } })
    expect(await approve(h, first)).toEqual({ refused: { code: 'conflict' } })
    expect(await approve(h, second)).toMatchObject({ action: { state: 'approved' } })
    // The chat hears of it, and no turn starts about it.
    expect(h.dueTasks().map(t => t.id)).toContain(deliverTaskId(first))
    await asksOf(h).deliver(first)
    expect(results(h, chat)).toEqual([])
    const line = await db.prepare("SELECT actor_id, args_json FROM audit_log WHERE action = 'action.withdrawn' AND target_id = ?").bind(first).all<{ actor_id: string; args_json: string }>()
    expect(line.results.map(l => [l.actor_id, JSON.parse(l.args_json)])).toEqual([[ASKER, { actionId: first, by: 'member' }]])
  }))

  it('an answer that ended by itself, regenerated: the same, with nothing new said to the agent', () => inAgent(async h => {
    wireOwed(h)
    const { turnId, chat } = await liveTurn(h)
    const first = await asked(h, turnId, chat, 20)
    await finish(h, turnId, 2)
    const a = await instead(h, chat, turnId)
    if ('refused' in a) throw new Error(a.refused.code)
    expect(await stateOf(first)).toBe('withdrawn')
    expect(told(h, a.turnId)).toEqual([])
  }))

  it('an earlier question edited: its card goes, and the later question\'s stays', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const first = await asked(h, turnId, chat, 20)
    await finish(h, turnId, 2)
    const later = await send(h, chat)
    const other = await asked(h, later, chat, 7)
    await finish(h, later, 3)
    await instead(h, chat, turnId)
    expect([await stateOf(first), await stateOf(other)]).toEqual(['withdrawn', 'waiting'])
  }))

  it('cards made by a turn that carried the question on go too, whichever of its turns is named', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const done = await asked(h, turnId, chat, 1)
    const first = await asked(h, turnId, chat, 20)
    await finish(h, turnId, 2)
    await settled(done)
    await asksOf(h).turnEnded(turnId)
    await asksOf(h).deliver(done)
    await settle()
    const carried = results(h, chat)[0]!.turn_id
    const second = await asked(h, carried, chat, 21)
    await finish(h, carried, 3)
    await instead(h, chat, carried)
    expect([await stateOf(done), await stateOf(first), await stateOf(second)]).toEqual(['sent', 'withdrawn', 'withdrawn'])
  }))

  it('a card an earlier question made and this one asked for again goes with it', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const first = await asked(h, turnId, chat, 20)
    await stopped(h, turnId, 2)
    const again = await send(h, chat)
    expect(asksOf(h).noted(again, first)).toBe(true)
    await finish(h, again, 3)
    await instead(h, chat, again)
    expect(await stateOf(first)).toBe('withdrawn')
  }))

  it('an older page that names no turn takes nothing back', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const first = await asked(h, turnId, chat, 20)
    await finish(h, turnId, 2)
    await send(h, chat)
    expect(await stateOf(first)).toBe('waiting')
  }))
})

describe('what stays (failures 2, 4 and 5)', () => {
  it.each(['approved', 'sending', 'sent', 'needs_check'])('a card that is %s keeps its course', state => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat, 20)
    await db.prepare('UPDATE outbox_actions SET state = ? WHERE id = ?').bind(state, id).run()
    await finish(h, turnId, 2)
    await instead(h, chat, turnId)
    expect(await rowOf(db, id)).toMatchObject({ state, rev: 1, report: null })
  }))

  it('a turn of another chat, or another person\'s, is not found: nothing is sent and nothing goes', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat, 20)
    await finish(h, turnId, 2)
    const mine = await liveTurn(h)
    expect(await instead(h, mine.chat, turnId)).toEqual({ refused: { code: 'not_found' } })
    expect(await instead(h, chat, turnId, { member: 'm_other' })).toEqual({ refused: { code: 'not_found' } })
    expect(await stateOf(id)).toBe('waiting')
    expect(h.turns()).toHaveLength(2)
  }))

  it('a refused send, and one sent again under its key, take nothing back', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const first = await asked(h, turnId, chat, 20)
    await finish(h, turnId, 2)
    await h.core.pause(by)
    expect(await instead(h, chat, turnId)).toEqual({ refused: { code: 'forbidden', reason: 'paused' } })
    expect(await stateOf(first)).toBe('waiting')
    await h.core.resume(by)
    const k = key()
    const a = await instead(h, chat, turnId, { key: k })
    if ('refused' in a) throw new Error(a.refused.code)
    const second = await asked(h, a.turnId, chat, 12)
    expect(await instead(h, chat, turnId, { key: k })).toMatchObject({ turnId: a.turnId })
    expect(await waiting(chat)).toEqual([second])
  }))

  it('a turn this chat has no record of withdraws only what it made here', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat, 20)
    await finish(h, turnId, 2)
    expect(await instead(h, chat, 't_unknownunknownunknown1')).toMatchObject({ runId: expect.any(String) as string })
    expect(await stateOf(id)).toBe('waiting')
  }))
})

describe('a card goes whole (failure 3)', () => {
  /** This chat is a fix's task, its first turn done. */
  async function fixTask(h: Harness) {
    const t = await liveTurn(h)
    await db.batch([
      db.prepare('DELETE FROM today_fixes'),
      db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_r', 'late-orders', 'p_1', ?, ?, 1)").bind(t.chat, ASKER),
    ])
    const ctx = requestCtx({ nowMs: h.clock.now, chatId: t.chat, invocation: { runId: h.turn(t.turnId).run_id, turnId: t.turnId, toolUseId: fresh('toolu') } })
    const r = await port(db, () => h.clock.now).requestSteps(ctx, [tag([1]), note('Tagged.')])
    if (r.outcome !== 'waiting') throw new Error(r.outcome)
    expect(asksOf(h).noted(t.turnId, r.action.id)).toBe(true)
    await finish(h, t.turnId, 2)
    return { ...t, card: r.action.id }
  }

  it('every step of a fix, as one card', () => inAgent(async h => {
    const { turnId, chat, card } = await fixTask(h)
    await instead(h, chat, turnId)
    expect((await rowsOf(db, card)).map(s => [s.state, s.report])).toEqual([['withdrawn', 'none'], ['withdrawn', 'none']])
    expect(h.dueTasks().map(t => t.id)).toContain(deliverTaskId(card))
  }))

  it('none of them once one is no longer waiting', () => inAgent(async h => {
    const { turnId, chat, card } = await fixTask(h)
    await db.prepare("UPDATE outbox_actions SET state = 'approved' WHERE group_id = ? AND group_step = 1").bind(card).run()
    await instead(h, chat, turnId)
    expect((await rowsOf(db, card)).map(s => s.state)).toEqual(['approved', 'waiting'])
  }))

  it('a shared list an earlier question opened goes with every item, once this one added to it', () => inAgent(async h => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 50, bulkThreshold: 3, batchMax: 100 })
    const { turnId, chat } = await liveTurn(h)
    const collect = async (turn: string, order: number) => {
      const r = await outbox(db, () => h.clock.now).request(
        requestCtx({ nowMs: h.clock.now, chatId: chat, invocation: { runId: h.turn(turn).run_id, turnId: turn, toolUseId: fresh('toolu') } }),
        tag([order]), { mode: 'tool', collect: true })
      if (r.outcome !== 'collected') throw new Error(r.outcome)
      asksOf(h).noted(turn, r.action.id)
      return r.action.id
    }
    const list = await collect(turnId, 1)
    await finish(h, turnId, 2)
    const later = await send(h, chat)
    expect(await collect(later, 2)).toBe(list)
    await finish(h, later, 3)
    await instead(h, chat, later)
    expect(await rowOf(db, list)).toMatchObject({ state: 'withdrawn', items_n: 2, coalesce_key: null })
    const items = await db.prepare('SELECT state FROM outbox_items WHERE action_id = ? AND final_at_ms IS NULL').bind(list).all()
    expect(items.results).toEqual([])
  }))
})
