// A change asked for on a card: the note through the store, the waiting turn's answer (egress/actions.ts) and the resume
// turn (do/brand-agent/asks.ts). Ways it can fail:
//  1. an approval takes a note and drops it, or a No without one keeps something;
//  2. either path loses the note, or tells the agent not to ask again;
//  3. the note reads as the task owner's own message, when an Admin answered a Member's card;
//  4. an Admin reads the note on another person's own card, or a card's asker or answerers don't;
//  5. a No on part of a batch leaves later items waiting and the agent isn't told, or it is told so when none wait.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { getAction } from '../api/actions.ts'
import { openStores } from '../db/stores.ts'
import { ctx, lastLineId, linesSince, personPrincipal } from '../db/test-support.ts'
import { Asks, d1Reports } from '../do/brand-agent/asks.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import { callAction, itemWords } from '../egress/actions.ts'
import { ACTION_TEXTS } from '../prompt/actions.ts'
import { changeAskedWords } from '../prompt/change-asked.ts'
import { d1Chat, ev, inAgent, settle } from '../testing/brand-agent/core-harness.ts'
import type { Harness } from '../testing/brand-agent/core-harness.ts'
import { laterItemsWait } from './batch/answer.ts'
import { cardOf } from './card.ts'
import { ADMIN, ASKER, fresh, HUB_FACTS, outbox, requestCtx, rowOf, tagArgs, world } from './test-support.ts'
import type { OutboxActionRow, OutboxItemRow } from './types.ts'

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

  it("an Admin doesn't read the note on a Member's own card; on an admins card the Member who asked and every Admin do", async () => {
    const other = { memberId: 'm_ob_admin2', role: 'admin' as const }
    const viewers = { asker: ASKER_ACTOR, admin: { memberId: ADMIN, role: 'admin' as const }, other }
    const stores = openStores(env)
    const seen = async (id: string) => Object.fromEntries(await Promise.all(Object.entries(viewers).map(async ([k, v]) => {
      const { c } = ctx(stores, personPrincipal(v.memberId, v.role), { path: `/api/actions/${id}`, params: { id }, nowMs: T0 })
      const res = await getAction({ ...c, env })
      expect(res.status).toBe(200)
      return [k, (await res.json() as { changeNote?: string }).changeNote]
    })))
    const own = await waitingCard(1)
    await outbox(db, () => T0).answer(ASKER_ACTOR, own.id, { choice: 'deny', ifRev: 1, changeNote: 'Use wholesale' })
    expect(await seen(own.id)).toEqual({ asker: 'Use wholesale', admin: undefined, other: undefined })
    const admins = await waitingCard(2)
    await db.prepare("UPDATE outbox_actions SET approver_kind = 'admins', approver = 'role:admin' WHERE id = ?").bind(admins.id).run()
    await outbox(db, () => T0).answer(viewers.admin, admins.id, { choice: 'deny', ifRev: 1, changeNote: 'Use wholesale' })
    expect(await seen(admins.id)).toEqual({ asker: 'Use wholesale', admin: 'Use wholesale', other: 'Use wholesale' })
  })

  it('a No on part of a batch: the waiter and the resume say the later items still wait as they were, only while they do', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const port = outbox(db, () => h.clock.now)
    let first: OutboxActionRow | null = null
    let firstCall = ''
    for (let order = 1; first === null || first.items_n < 3; order++) {
      const toolUseId = fresh('toolu')
      const r = await port.request(requestCtx({ nowMs: h.clock.now, chatId: chat, invocation: { runId: h.turn(turnId).run_id, turnId, toolUseId } }),
        { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
      if (r.outcome === 'refused') throw new Error(r.reason)
      if (r.outcome !== 'collected') continue
      firstCall ||= toolUseId
      first = r.action
    }
    const batch = (await rowOf(db, first.id))!
    await d1Reports(db).set(batch.id, 'later', [null])
    const denied = await port.answer(ASKER_ACTOR, batch.id, { choice: 'deny', ifRev: batch.rev, upTo: 1, totals: { records: 1, units: 1 }, changeNote: 'Use wholesale' })
    if (!('action' in denied)) throw new Error('refused')
    expect(await laterItemsWait(db, denied.action, h.clock.now)).toBe(true)
    // The call answered again (a replay of the declined item's own call) reads the same words.
    const item = (await db.prepare('SELECT * FROM outbox_items WHERE tool_use_id = ?').bind(firstCall).first<OutboxItemRow>())!
    expect(item.action_id).toBe(batch.id)
    expect(itemWords(item, denied.action, 'Asker', true)).toBe(`It didn't go out. ${changeAskedWords('Use wholesale', true)}`)
    h.push(turnId, ev.started(), ev.text('done'), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
    await settle()
    await asks(h).deliver(batch.id)
    const resume = h.turns().find(t => t.chat_id === chat && t.source === 'action')!
    expect(resume.text).toContain(changeAskedWords('Use wholesale', true))
    // Once those are answered too, nothing waits.
    await db.prepare("UPDATE outbox_actions SET state = 'withdrawn' WHERE chat_id = ? AND state = 'waiting'").bind(chat).run()
    expect(await laterItemsWait(db, denied.action, h.clock.now)).toBe(false)
  }))

  it('a No with a change: the waiting turn reads the approver\'s words, credited to the approver, and is told to draft it again', async () => {
    const w = waitingTurn()
    const note = 'Use "wholesale"\nnot vip'
    w.onSleep = async now => {
      const row = await db.prepare("SELECT * FROM outbox_actions WHERE state = 'waiting' ORDER BY created_at_ms DESC LIMIT 1").first<{ id: string; rev: number }>()
      if (row) await outbox(db, () => now).answer({ memberId: ASKER, role: 'member' }, row.id, { choice: 'deny', ifRev: row.rev, changeNote: note })
    }
    const r = await w.call(tagArgs(1042, 'sale'))
    expect(text(r)).toBe(`It didn't go out. ${changeAskedWords(note, false)} (approval_id: ${idOf(r)})`)
    expect(text(r)).toContain('The approver asked for a change: "Use \\"wholesale\\"\\nnot vip". Draft it again with that change')
    expect(r.structuredContent).toMatchObject({ status: 'denied' })
    expect(await rowOf(db, idOf(r))).toMatchObject({ state: 'denied', report: 'tool', change_note: note, change_note_by: ASKER })
    // The changed draft is a new card, not the declined one again.
    w.onSleep = null
    const again = await w.call(tagArgs(1042, 'wholesale'))
    expect(idOf(again)).not.toBe(idOf(r))
    expect(await rowOf(db, idOf(again))).toMatchObject({ state: 'waiting', change_note: null, change_note_by: null })
  })

  it("an Admin's plain No on a Member's card, while the turn waits: the answer says an admin said no, not the person the agent is talking to", async () => {
    const w = waitingTurn()
    w.onSleep = async now => {
      const row = await db.prepare("SELECT id, rev FROM outbox_actions WHERE state = 'waiting' ORDER BY created_at_ms DESC LIMIT 1").first<{ id: string; rev: number }>()
      if (!row) return
      await db.prepare("UPDATE outbox_actions SET approver_kind = 'admins', approver = 'role:admin' WHERE id = ?").bind(row.id).run()
      expect(await outbox(db, () => now).answer({ memberId: ADMIN, role: 'admin' }, row.id, { choice: 'deny', ifRev: row.rev })).toHaveProperty('action')
    }
    const r = await w.call(tagArgs(1043, 'vip'))
    expect(text(r)).toBe(`An admin said no. (approval_id: ${idOf(r)})`)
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
