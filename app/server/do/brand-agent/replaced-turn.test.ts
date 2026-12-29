// A question asked again in place of an earlier one (an edited question, Regenerate, Try again), on the engine's real
// SQLite and the test D1. Ways it can fail:
//  1. the earlier question's card keeps waiting beside the new one, so both can be approved; also when the page only knows
//     the turn (a reload), when it isn't the chat's last question, or when the card was made by a turn that carried it on;
//  2. a card goes that should stay: a later question's, another chat's, or one approved, going out or gone;
//  3. a card goes in part: some steps of a fix, or a list whose other items stay;
//  4. another person's or another chat's turn is taken for this one's;
//  5. a send that is refused, or sent again under its key, takes cards back;
//  6. the withdrawn card starts a turn of its own, or the chat isn't told it changed;
//  7. a list was answered in part since, so what's left of it waits on a card of its own: that one keeps this question's
//     item approvable, or goes with a question that has nothing on it;
//  8. the cards are gone and the question that replaces them is refused, for what came up while they were taken back;
//  9. the agent isn't told its card is gone and speaks of it as waiting, or is told again at every turn.
import { beforeEach, describe, expect, it } from 'vitest'
import { ASKER, fresh, outbox, requestCtx, rowOf, world } from '../../outbox/test-support.ts'
import { note, port, rowsOf, tag } from '../../outbox/group/test-support.ts'
import { proposalKey } from '../../outbox/store.ts'
import { ceiling } from '../../permissions/test-support.ts'
import { MIN, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { TOOL, asked, asksOf, by, db, finish, liveTurn, results, send, settled, stopped, wireOwed, told } from '../../testing/brand-agent/stop-kit.ts'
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

describe('what the agent is told of a card taken back (failure 9)', () => {
  const lines = (h: Harness, turnId: string) =>
    (JSON.parse(h.turn(turnId).start_json!) as { prompt: string }).prompt.split('\n').filter(l => l.includes('was taken back'))
  const titleOf = async (id: string) => (JSON.parse((await rowOf(db, id))!.card_json) as { title: string }).title

  it('the question asked in its place starts with a line naming the card, and the turn after it says nothing', () => inAgent(async h => {
    wireOwed(h)
    const { turnId, chat } = await liveTurn(h)
    const first = await asked(h, turnId, chat, 20)
    await finish(h, turnId, 2)
    const a = await instead(h, chat, turnId)
    if ('refused' in a) throw new Error(a.refused.code)
    expect(lines(h, a.turnId)).toEqual([`[Inhouse: Your earlier card "${await titleOf(first)}" was taken back, so nothing went out and it no longer waits for an answer. Ask for that change again only if the person's message still calls for it.]`])
    await asksOf(h).deliver(first)
    await finish(h, a.turnId, 3)
    expect(lines(h, await send(h, chat))).toEqual([])
  }))

  it('a question with no card still waiting says nothing of one', () => inAgent(async h => {
    wireOwed(h)
    const { turnId, chat } = await liveTurn(h)
    await settled(await asked(h, turnId, chat, 20))
    await finish(h, turnId, 2)
    const a = await instead(h, chat, turnId)
    if ('refused' in a) throw new Error(a.refused.code)
    expect(lines(h, a.turnId)).toEqual([])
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

  it('a send again under its key that names another turn is another send, and takes nothing back', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const first = await asked(h, turnId, chat, 20)
    await finish(h, turnId, 2)
    const later = await send(h, chat)
    const other = await asked(h, later, chat, 7)
    await finish(h, later, 3)
    const k = key()
    const a = await instead(h, chat, turnId, { key: k })
    expect(await instead(h, chat, turnId, { key: k })).toMatchObject({ turnId: (a as { turnId: string }).turnId })
    expect(await instead(h, chat, later, { key: k })).toEqual({ refused: { code: 'conflict', reason: 'key_reused' } })
    expect([await stateOf(first), await stateOf(other)]).toEqual(['withdrawn', 'waiting'])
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

describe('a list answered in part since (failure 7)', () => {
  beforeEach(() => ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 50, bulkThreshold: 3, batchMax: 100 }))
  /** This turn's call puts one order on the chat's shared list, its call kept as the runner's hook posts it. `n`: a script's `n`th proposal. */
  const add = async (h: Harness, chat: string, turnId: string, order: number, n?: number) => {
    const call = fresh('toolu')
    await h.core.writeToolCall(turnId, order, { hook: 'PreToolUse', toolName: TOOL, toolUseId: call, decision: 'allow', input: {}, agentId: null })
    const r = await outbox(db, () => h.clock.now).request(
      requestCtx({ nowMs: h.clock.now, chatId: chat, invocation: { runId: h.turn(turnId).run_id, turnId, toolUseId: n === undefined ? call : proposalKey(call, n) } }),
      tag([order]), { mode: 'tool', collect: true })
    if (r.outcome !== 'collected') throw new Error(r.outcome)
    asksOf(h).noted(turnId, r.action.id)
    return r.action.id
  }
  const yes = async (h: Harness, id: string, upTo: number) =>
    outbox(db, () => h.clock.now).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'approve', ifRev: (await rowOf(db, id))!.rev, upTo, totals: { records: upTo, units: upTo } })
  /** `n` questions, each with one order on the same list. */
  async function questions(h: Harness, n: number, proposal?: number) {
    const { turnId, chat } = await liveTurn(h)
    const turns = [turnId]
    const list = await add(h, chat, turnId, 1, proposal)
    await finish(h, turnId, 2)
    for (let i = 2; i <= n; i++) {
      const t = await send(h, chat)
      turns.push(t)
      expect(await add(h, chat, t, i, proposal)).toBe(list)
      await finish(h, t, i + 1)
    }
    return { chat, list, turns }
  }

  it.each([['a call of its own', undefined], ['a script\'s proposal', 2]])('the item this question added goes, on the card it moved to (%s), and the approved part keeps its course', (_name, proposal) => inAgent(async h => {
    const { chat, list, turns } = await questions(h, 2, proposal)
    expect(await yes(h, list, 1)).toMatchObject({ action: { state: 'approved' } })
    const [rest] = await waiting(chat)
    expect(await rowOf(db, rest!)).toMatchObject({ turn_id: turns[0], items_n: 1 })
    await instead(h, chat, turns[1]!)
    expect(await yes(h, rest!, 1)).toEqual({ refused: { code: 'conflict' } })
    expect([await stateOf(list), await stateOf(rest!)]).toEqual(['approved', 'withdrawn'])
  }))

  it('so it does once that card was answered in part too', () => inAgent(async h => {
    const { chat, list, turns } = await questions(h, 3)
    await yes(h, list, 1)
    const [second] = await waiting(chat)
    await yes(h, second!, 1)
    const [third] = await waiting(chat)
    await instead(h, chat, turns[2]!)
    expect([await stateOf(list), await stateOf(second!), await stateOf(third!)]).toEqual(['approved', 'approved', 'withdrawn'])
  }))

  it('a card left with only a later question\'s items stays when the one that opened the list is asked again', () => inAgent(async h => {
    const { chat, list, turns } = await questions(h, 2)
    await yes(h, list, 1)
    const [rest] = await waiting(chat)
    await instead(h, chat, turns[0]!)
    expect([await stateOf(list), await stateOf(rest!)]).toEqual(['approved', 'waiting'])
  }))
})

describe('what comes up while the cards are taken back (failure 8)', () => {
  /** A card waits, and `then` runs once its withdrawal is stored, before the object hears of it. Answers what the send did. */
  const during = (then: (h: Harness) => void, check: (h: Harness, of: { chat: string; card: string; answer: Awaited<ReturnType<typeof instead>> }) => Promise<void>, o: { cards?: false } = {}) => {
    let stored: (() => void) | null = null
    const d1 = {
      prepare: (q: string) => db.prepare(q),
      batch: async (s: D1PreparedStatement[]) => {
        const r = await db.batch(s)
        stored?.()
        stored = null
        return r
      },
    } as unknown as D1Database
    return inAgent(async h => {
      const { turnId, chat } = await liveTurn(h)
      const card = await asked(h, turnId, chat, 20)
      if (o.cards === false) await settled(card, 'denied')
      await finish(h, turnId, 2)
      stored = () => then(h)
      const answer = await instead(h, chat, turnId)
      expect(stored).toBeNull()
      await check(h, { chat, card, answer })
    }, { db: d1 })
  }

  it('the brand is paused: the question is in the chat, cancelled as one sent just before, and Resume starts nothing', () => during(h => { void h.core.pause(by) }, async (h, { card, answer }) => {
    if ('refused' in answer) throw new Error(answer.refused.reason)
    expect(await stateOf(card)).toBe('withdrawn')
    expect(h.turn(answer.turnId)).toMatchObject({ state: 'cancelled', cancel_why: 'paused', claimed_at_ms: null })
    expect(h.events(answer.runId).map(e => e.type)).toEqual(expect.arrayContaining(['turn.queued', 'turn.cancelled', 'run.finished']))
    await h.core.resume(by)
    await h.tick(MIN)
    expect(h.placed()).not.toContain(answer.turnId)
  }))

  it('a release drains the runners: the question waits and is answered after it', () => during(h => { h.core.drain() }, async (h, { card, answer }) => {
    if ('refused' in answer) throw new Error(answer.refused.reason)
    expect(await stateOf(card)).toBe('withdrawn')
    expect(h.turn(answer.turnId).state).toBe('queued')
    await h.tick(60 * MIN)
    await settle()
    expect(h.placed()).toContain(answer.turnId)
  }))

  it('its person is removed: still refused', () => during(h => { h.sql.exec("INSERT INTO authority (kind, id, at_ms) VALUES ('member', ?, ?)", ASKER, h.clock.now) }, async (_h, { answer }) => {
    expect(answer).toEqual({ refused: { code: 'forbidden', reason: 'removed' } })
  }))

  it('with no card to take back, a pause refuses it as any other send', () => during(h => { void h.core.pause(by) }, async (_h, { answer }) => {
    expect(answer).toEqual({ refused: { code: 'forbidden', reason: 'paused' } })
  }, { cards: false }))
})
