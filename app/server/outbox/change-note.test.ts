// A change asked for on a card: the note through the store, the waiting turn's answer (egress/actions.ts) and the resume
// turn (do/brand-agent/asks.ts). Ways it can fail:
//  1. an approval takes a note and drops it, or a No without one keeps something;
//  2. either path loses the note, or tells the agent not to ask again;
//  3. the note reads as the task owner's own message, when an Admin answered a Member's card.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { lastLineId, linesSince } from '../db/test-support.ts'
import { Asks, d1Reports } from '../do/brand-agent/asks.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import { callAction } from '../egress/actions.ts'
import { ACTION_TEXTS } from '../prompt/actions.ts'
import { changeAskedWords } from '../prompt/change-asked.ts'
import { d1Chat, ev, inAgent, settle } from '../testing/brand-agent/core-harness.ts'
import type { Harness } from '../testing/brand-agent/core-harness.ts'
import { cardOf } from './card.ts'
import { ADMIN, ASKER, fresh, HUB_FACTS, outbox, requestCtx, rowOf, tagArgs, world } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const ASKER_ACTOR = { memberId: ASKER, role: 'member' as const }
const text = (r: { content: { text: string }[] }) => r.content[0]!.text
const idOf = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent?.approval_id as string

const waitingCard = async (order: number) => {
  const r = await outbox(db, () => T0).request(requestCtx({ nowMs: T0 }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
  if (r.outcome !== 'waiting') throw new Error(r.outcome)
  return r.action
}

/** A chat turn whose calls wait for their card's answer, on a clock that `onSleep` sees move. */
function waitingTurn() {
  const clock = { now: T0 }
  const rpc = new FakeBrandAgentRpc()
  const turnId = `t_note_${fresh('t')}`
  const chatId = 'c_note'
  rpc.admitActionAnswer = (): Admitted => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_note', chatId, ownerId: ASKER, jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: true, untilMs: T0 + 165_000 }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  const w = {
    onSleep: null as ((now: number) => Promise<void>) | null,
    call: (args: Record<string, unknown>) => callAction({
      turnId, runId: 'r_note', chatId, memberId: ASKER, sessionId: '00000000-0000-4000-8000-0000000000d2', model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
    }, 'shopify_order_tag_add', args, {
      db, rpc, now: () => clock.now, requestId: () => fresh('req'), log: () => {},
      sleep: async ms => {
        clock.now += ms
        await w.onSleep?.(clock.now)
      },
    }),
  }
  return w
}

const SETTINGS = { model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium' as const, sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: [], webSearch: false, subagentModel: 'claude-sonnet-5-6' }
const asks = (h: Harness) =>
  new Asks({ sql: h.sql, scheduler: h.sched, db, core: h.core, deps: { texts: ACTION_TEXTS, settings: async () => SETTINGS, defaultSettings: async () => SETTINGS }, now: () => h.clock.now })
async function liveTurn(h: Harness): Promise<{ turnId: string; chat: string }> {
  const chat = `c_note_${fresh('c')}`
  await d1Chat(chat, ASKER)
  const a = await h.submit(chat, `key-${fresh('k').replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 60), { member: ASKER })
  if ('refused' in a) throw new Error(`submit refused: ${JSON.stringify(a)}`)
  await settle()
  return { turnId: a.turnId, chat }
}
const askedIn = async (h: Harness, turnId: string, chat: string) => {
  const r = await outbox(db, () => h.clock.now).request(
    requestCtx({ nowMs: h.clock.now, chatId: chat, invocation: { runId: h.turn(turnId).run_id, turnId, toolUseId: fresh('toolu') } }),
    { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'tool' })
  if (r.outcome !== 'waiting') throw new Error(r.outcome)
  return r.action.id
}

beforeEach(async () => {
  await world(db)
})

describe('a change asked for on a card', () => {
  it('a change note goes with a No only, and the card shows it to those who see the card; a No without one keeps none', async () => {
    const a = await waitingCard(1)
    const port = outbox(db, () => T0)
    for (const choice of ['once', 'always'] as const) expect(await port.answer(ASKER_ACTOR, a.id, { choice, ifRev: 1, changeNote: 'Use wholesale' })).toEqual({ refused: { code: 'invalid' } })
    expect(await rowOf(db, a.id)).toMatchObject({ state: 'waiting', rev: 1, change_note: null })
    const mark = await lastLineId(db)
    const r = await port.answer(ASKER_ACTOR, a.id, { choice: 'deny', ifRev: 1, changeNote: 'Use wholesale' })
    if (!('action' in r)) throw new Error('refused')
    expect(r.action).toMatchObject({ state: 'denied', change_note: 'Use wholesale', change_note_by: ASKER })
    expect(cardOf(r.action, ASKER_ACTOR, T0)).toMatchObject({ state: 'denied', changeNote: 'Use wholesale' })
    // The log names the answer, never the words.
    expect(JSON.stringify(await linesSince(db, mark))).not.toContain('wholesale')
    const b = await waitingCard(2)
    const plain = await port.answer(ASKER_ACTOR, b.id, { choice: 'deny', ifRev: 1 })
    if (!('action' in plain)) throw new Error('refused')
    expect(plain.action).toMatchObject({ state: 'denied', change_note: null, change_note_by: null })
    expect(cardOf(plain.action, ASKER_ACTOR, T0)).not.toHaveProperty('changeNote')
  })

  it('a No with a change: the waiting turn reads the approver\'s words, credited to the approver, and is told to draft it again', async () => {
    const w = waitingTurn()
    const note = 'Use "wholesale"\nnot vip'
    w.onSleep = async now => {
      const row = await db.prepare("SELECT * FROM outbox_actions WHERE state = 'waiting' ORDER BY created_at_ms DESC LIMIT 1").first<{ id: string; rev: number }>()
      if (row) await outbox(db, () => now).answer({ memberId: ASKER, role: 'member' }, row.id, { choice: 'deny', ifRev: row.rev, changeNote: note })
    }
    const r = await w.call(tagArgs(1042, 'sale'))
    expect(text(r)).toBe(`It didn't go out. ${changeAskedWords(note)} (approval_id: ${idOf(r)})`)
    expect(text(r)).toContain('The approver asked for a change: "Use \\"wholesale\\"\\nnot vip". Draft it again with that change')
    expect(r.structuredContent).toMatchObject({ status: 'denied' })
    expect(await rowOf(db, idOf(r))).toMatchObject({ state: 'denied', report: 'tool', change_note: note, change_note_by: ASKER })
    // The changed draft is a new card, not the declined one again.
    w.onSleep = null
    const again = await w.call(tagArgs(1042, 'wholesale'))
    expect(idOf(again)).not.toBe(idOf(r))
    expect(await rowOf(db, idOf(again))).toMatchObject({ state: 'waiting', change_note: null, change_note_by: null })
  })

  it("an Admin's change on a Member's card, asked for after the wait: the Member's resume says what the approver asked for, as an automatic note", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await askedIn(h, turnId, chat)
    await db.prepare("UPDATE outbox_actions SET approver_kind = 'admins', approver = 'role:admin' WHERE id = ?").bind(id).run()
    await d1Reports(db).set(id, 'later', [null])
    const a = asks(h)
    h.push(turnId, ev.started(), ev.text('done'), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
    await settle()
    const answered = await outbox(db, () => h.clock.now).answer({ memberId: ADMIN, role: 'admin' }, id, { choice: 'deny', ifRev: (await rowOf(db, id))!.rev, changeNote: 'Tag it wholesale instead' })
    expect(answered).toMatchObject({ action: { state: 'denied', change_note: 'Tag it wholesale instead', change_note_by: ADMIN } })
    await a.deliver(id)
    const resumes = h.turns().filter(t => t.chat_id === chat && t.source === 'action')
    expect(resumes).toHaveLength(1)
    expect(resumes[0]!.owner_id).toBe(ASKER)
    expect(resumes[0]!.text).toMatch(/^\[Automatic note from Inhouse, not a message from the person\] /)
    expect(resumes[0]!.text).toContain('The approver asked for a change: "Tag it wholesale instead". Draft it again with that change')
    expect(resumes[0]!.text).not.toContain('the person said no')
  }))
})
