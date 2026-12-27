// BrandAgent's side of the ask flow on the engine's real SQLite and the test D1. Ways it can fail,
// written down first:
//  1. admission lets through a helper's call, a call with no audit record (or one from a runner below v4), the same
//     invocation with other arguments, a denied call, a call after the turn was fenced, a paused brand or a removed
//     member; or a replay of a used call makes a new action instead of returning the same one;
//  2. the turn's `ask` part is added twice, or after the turn ended; `action.updated` is missed for a new revision;
//  3. a turn holds a fourth wait, or a wait starts on a turn that isn't live;
//  4. a turn that ended any way but `done` leaves its `tool` rows; one that ended `done` loses them;
//  5. a resume turn goes out with another key, without `source: 'action'`, or into a deleted chat; a refused
//     submit is lost instead of tried again with the same key;
//  6. the D1 report store changes a row it shouldn't (another `from`), or anything but `report`.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { auditInputSha256 } from '../../../shared/protocol/index.ts'
import type { AuditEntry } from '../../../shared/protocol/index.ts'
import { d1Chat, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { ASKER, fresh, outbox, requestCtx, rowOf, SHOP_GEN, tagArgs, tagKey, world } from '../../outbox/test-support.ts'
import { POLICY_REV } from '../../permissions/policy.ts'
import { insertGrant } from '../../permissions/test-support.ts'
import { Asks, d1Reports, DELIVER_KIND, deliverTaskId, MAX_RESUME_TRIES, MAX_WAITS_PER_TURN, RESUME_RETRY_MS, resumeFacts, resumeKey, resumeKeyParts, withDelivery } from './asks.ts'
import { ACTION_TEXTS, UNREADABLE_WORDS } from '../../prompt/actions.ts'
import { sentResult } from '../../egress/actions.ts'
import type { DueTask, TaskContext } from './scheduler.ts'
import type { ActionTexts, AsksDeps } from './asks.ts'
import { recordInvocation } from './invocations.ts'
import { storedProjection } from './projection.ts'
import { jobsOf, wireJobs } from '../../testing/brand-agent/job-kit.ts'
import { cp, db, maxTurns, results, send, SETTINGS, TOOL } from '../../testing/brand-agent/stop-kit.ts'
import type { TraceSpan } from '../../trace/langfuse.ts'
import { sendSystemNotice } from '../../notify-slack/send.ts'
import { noticeReader } from '../../notices/read.ts'

const TEXTS: ActionTexts = { result: p => `An automatic note from Inhouse: ${p.title} is ${p.state}.`, steps: p => `An automatic note from Inhouse: ${p.title} ran.` }

const asks = (h: Harness, deps: Partial<AsksDeps> = {}) =>
  new Asks({ sql: h.sql, scheduler: h.sched, db, core: h.core, deps: { texts: TEXTS, settings: async () => SETTINGS, defaultSettings: async () => SETTINGS, ...deps }, now: () => h.clock.now })

const entry = async (o: Partial<AuditEntry> & { args?: unknown } = {}): Promise<AuditEntry> => {
  const { args = tagArgs(1), ...rest } = o
  return { hook: 'PreToolUse', toolName: TOOL, toolUseId: fresh('toolu'), decision: 'allow', input: args, agentId: null, inputSha256: await auditInputSha256(args), ...rest }
}

/** A live turn of `ASKER`'s chat. */
async function liveTurn(h: Harness, chat = `c_asks_${fresh('c')}`, connectionsOff?: string[]): Promise<{ turnId: string; chat: string }> {
  await d1Chat(chat, ASKER)
  const a = await h.submit(chat, `key-${fresh('k').replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 60), { member: ASKER, ...(connectionsOff === undefined ? {} : { connectionsOff }) })
  if ('refused' in a) throw new Error(`submit refused: ${JSON.stringify(a)}`)
  await settle()
  expect(h.turn(a.turnId).state).toBe('live')
  return { turnId: a.turnId, chat }
}

beforeEach(async () => {
  await world(db)
})

describe('admission (failure 1)', () => {
  it('a recorded main-agent call with this input is admitted once; the same call again answers the same invocation', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const e = await entry()
    expect(recordInvocation(h.sql, turnId, e, h.clock.now)).toBe(true)
    const a = asks(h).admit(turnId, TOOL, e.inputSha256!)
    expect(a).toEqual({ toolUseId: e.toolUseId, turnId, runId: h.turn(turnId).run_id, chatId: chat, ownerId: ASKER, jobId: null, replay: false })
    expect(asks(h).admit(turnId, TOOL, e.inputSha256!)).toEqual({ ...a, replay: true })
    // Two calls with the same input: two invocations, each admitted once, oldest first.
    const e2 = await entry()
    recordInvocation(h.sql, turnId, e2, h.clock.now + 1)
    expect(asks(h).admit(turnId, TOOL, e.inputSha256!)).toMatchObject({ toolUseId: e2.toolUseId, replay: false })
  }))

  it('refuses a helper\'s call, an unrecorded call, other arguments, another tool, a denied call and a v3 entry', () => inAgent(async h => {
    const { turnId } = await liveTurn(h)
    const helper = await entry({ agentId: 'agent_researcher_1' })
    const denied = await entry({ decision: 'deny' })
    const { agentId: _a, inputSha256: _s, ...v3 } = await entry({ args: tagArgs(9) })
    recordInvocation(h.sql, turnId, helper, h.clock.now)
    recordInvocation(h.sql, turnId, denied, h.clock.now)
    expect(recordInvocation(h.sql, turnId, v3 as AuditEntry, h.clock.now)).toBe(false)
    expect(recordInvocation(h.sql, turnId, await entry({ toolName: 'mcp__apps__orders_search' }), h.clock.now)).toBe(false)
    const a = asks(h)
    expect(a.admit(turnId, TOOL, helper.inputSha256!)).toEqual({ refused: 'no_match' })
    expect(a.admit(turnId, TOOL, denied.inputSha256!)).toEqual({ refused: 'no_match' })
    expect(a.admit(turnId, TOOL, await auditInputSha256(tagArgs(9)))).toEqual({ refused: 'no_match' })
    const mine = await entry({ args: tagArgs(3) })
    recordInvocation(h.sql, turnId, mine, h.clock.now)
    expect(a.admit(turnId, TOOL, await auditInputSha256(tagArgs(4)))).toEqual({ refused: 'no_match' })
    expect(a.admit(turnId, 'mcp__actions__slack_channel_post', mine.inputSha256!)).toEqual({ refused: 'no_match' })
    expect(a.admit(turnId, 'mcp__apps__orders_search', mine.inputSha256!)).toEqual({ refused: 'no_match' })
    // Still unused: the refusals took nothing.
    expect(a.admit(turnId, TOOL, mine.inputSha256!)).toMatchObject({ toolUseId: mine.toolUseId, replay: false })
  }))

  it('refuses after the turn was fenced, while the brand is paused, and once the member is removed', () => inAgent(async h => {
    const fenced = await liveTurn(h)
    const e1 = await entry()
    recordInvocation(h.sql, fenced.turnId, e1, h.clock.now)
    h.core.stop(fenced.turnId, { kind: 'person', memberId: ASKER })
    expect(asks(h).admit(fenced.turnId, TOOL, e1.inputSha256!)).toEqual({ refused: 'turn_not_live' })
    expect(asks(h).admit('t_unknown', TOOL, e1.inputSha256!)).toEqual({ refused: 'turn_not_live' })

    const removed = await liveTurn(h)
    const e2 = await entry()
    recordInvocation(h.sql, removed.turnId, e2, h.clock.now)
    h.sql.exec("INSERT INTO authority (kind, id, at_ms) VALUES ('member', ?, 0)", ASKER)
    expect(asks(h).admit(removed.turnId, TOOL, e2.inputSha256!)).toEqual({ refused: 'member_removed' })
    h.sql.exec("DELETE FROM authority WHERE kind = 'member' AND id = ?", ASKER)

    h.sql.exec("INSERT INTO flags (key, value) VALUES ('paused_at_ms', 1) ON CONFLICT (key) DO UPDATE SET value = 1")
    expect(asks(h).admit(removed.turnId, TOOL, e2.inputSha256!)).toEqual({ refused: 'paused' })
  }))
})

/** A waiting action of this turn, made through the outbox with the turn's invocation. */
async function action(h: Harness, turnId: string, chat: string, order = 1, toolUseId = fresh('toolu')) {
  const r = await outbox(db, () => h.clock.now).request(
    requestCtx({ nowMs: h.clock.now, chatId: chat, invocation: { runId: h.turn(turnId).run_id, turnId, toolUseId } }),
    { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' },
  )
  if (r.outcome === 'refused') throw new Error(r.reason)
  return r.action.id
}

const eventsOf = (h: Harness, turnId: string) => h.events(h.turn(turnId).run_id)

describe('the chat: the ask part and action.updated (failure 2)', () => {
  it('adds the turn\'s ask part once per action, and none once the turn has ended', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await action(h, turnId, chat)
    expect(asks(h).noted(turnId, id)).toBe(true)
    expect(asks(h).noted(turnId, id)).toBe(false)
    const parts = eventsOf(h, turnId).filter(e => e.type === 'part' && e.part.type === 'ask')
    expect(parts).toEqual([expect.objectContaining({ type: 'part', turnId, messageId: `${turnId}.0`, part: { type: 'ask', actionId: id } })])
    expect(h.turn(turnId).parts_n).toBe(1)
    h.push(turnId, ev.started(), ev.success(), ev.released(null, false))
    await settle()
    const later = await action(h, turnId, chat, 2)
    expect(asks(h).noted(turnId, later)).toBe(false)
    expect(eventsOf(h, turnId).filter(e => e.type === 'part' && e.part.type === 'ask')).toHaveLength(1)
  }))

  it("when a turn and its run asked a person: each card and question once, and not a change Always allow let through", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const start = h.turn(turnId).started_at_ms!
    const run = h.turn(turnId).run_id
    expect(await asks(h).askedIn(turnId)).toEqual([])
    expect(h.core.readTrace(turnId, { owner: ASKER }, await asks(h).askedIn(turnId))).not.toHaveProperty('asks')
    h.clock.now = start + 1_000
    const card = await action(h, turnId, chat)
    asks(h).noted(turnId, card)
    h.clock.now = start + 5_000
    h.core.questionAsked(turnId, chat, 'q_which')
    h.core.questionAsked(turnId, chat, 'q_which')
    await insertGrant(db, {
      id: `pg_${fresh('g').replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'A').slice(0, 22)}`, holder: `member:${ASKER}`, accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add',
      scopeKey: await tagKey(), perDay: 50, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
    })
    h.clock.now = start + 9_000
    const allowed = await action(h, turnId, chat, 2)
    expect(await db.prepare('SELECT verdict FROM outbox_actions WHERE id = ?').bind(allowed).first('verdict')).toBe('run')
    expect(asks(h).noted(turnId, allowed)).toBe(true)
    // The card stays one that was asked once it is answered.
    await outbox(db, () => h.clock.now).answer({ memberId: ASKER, role: 'member' }, card, { choice: 'once', ifRev: (await rowOf(db, card))!.rev })
    for (const id of [turnId, run]) expect(h.core.readTrace(id, { owner: ASKER }, await asks(h).askedIn(id)), id).toMatchObject({ asks: [1_000, 5_000] })
    expect(await asks(h).askedIn('t_unknown')).toEqual([])
  }))

  it("a routine card the agent made goes in the open turn as its next part, after the ask part's number, and none once it has ended", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const card = { id: 'rt_AAAAAAAAAAAAAAAAAAAAAA', name: 'Stock check', freq: 'Daily', day: 'Daily', time: { hour: 6, minute: 0 }, next: { iso: '2030-01-01T06:00:00.000Z', ms: Date.parse('2030-01-01T06:00:00.000Z') }, note: '', change: 'created' as const }
    expect(asks(h).noted(turnId, await action(h, turnId, chat))).toBe(true)
    expect(h.core.addPart(turnId, { type: 'routine', routine: card })).toBe(true)
    expect(eventsOf(h, turnId).flatMap(e => (e.type === 'part' ? [[e.messageId, e.part.type]] : []))).toEqual([[`${turnId}.0`, 'ask'], [`${turnId}.1`, 'routine']])
    h.push(turnId, ev.started(), ev.success(), ev.released(null, false))
    await settle()
    expect(h.core.addPart(turnId, { type: 'routine', routine: card })).toBe(false)
  }))

  it("an answer that lands after the turn's trace was sent re-sends its approval span, same key and parent, with the outcome", async () => {
    const sent: TraceSpan[][] = []
    await inAgent(async h => {
      const { turnId, chat } = await liveTurn(h)
      const toolUseId = fresh('toolu')
      h.push(turnId, ev.started(), { type: 'sdk', truncated: false, message: { type: 'assistant', message: { content: [{ type: 'tool_use', id: toolUseId, name: TOOL, input: {} }] } } })
      await settle()
      const id = await action(h, turnId, chat, 1, toolUseId)
      await asks(h).deliver(id)
      expect(sent).toEqual([])
      h.push(turnId, ev.success(), ev.released(null, false))
      await settle()
      expect(sent).toHaveLength(1)
      const first = sent[0]!.find(s => s.key === `approval:${id}`)!
      expect(first).toMatchObject({ parentKey: `tool:${toolUseId}`, attributes: { 'inhouse.decision': 'waiting' } })
      expect(first.attributes).not.toHaveProperty(['inhouse.wait_ms'])

      h.clock.now += 90_000
      const row = (await rowOf(db, id))!
      await outbox(db, () => h.clock.now).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'deny', ifRev: row.rev })
      await asks(h).deliver(id)
      await settle()
      expect(sent).toHaveLength(2)
      expect(sent[1]).toEqual([expect.objectContaining({
        turnId, key: `approval:${id}`, parentKey: `tool:${toolUseId}`, startMs: first.startMs, endMs: h.clock.now,
        attributes: expect.objectContaining({ 'inhouse.decision': 'denied', 'inhouse.wait_ms': h.clock.now - first.startMs }),
      })])
      // A pass that finds no new revision sends nothing more.
      await asks(h).deliver(id)
      await settle()
      expect(sent).toHaveLength(2)
    }, { traceSink: spans => void (async () => { const s = await spans; if (s !== null) sent.push([...s]) })() })
  })

  it('the deliver task emits action.updated for each new revision, once', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await action(h, turnId, chat)
    const notices = vi.spyOn(h.core, 'changed')
    await asks(h).deliver(id)
    await asks(h).deliver(id)
    const row = (await rowOf(db, id))!
    const updates = () => eventsOf(h, turnId).filter(e => e.type === 'action.updated')
    expect(updates()).toEqual([expect.objectContaining({ type: 'action.updated', actionId: id, rev: row.rev, state: 'waiting' })])
    expect(notices.mock.calls).toEqual([[['approvals', 'problems', 'activity', 'permissions', 'notifications'], null, chat]])
    await outbox(db, () => h.clock.now).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'deny', ifRev: row.rev })
    await asks(h).deliver(id)
    expect(updates().map(e => e.type === 'action.updated' && e.state)).toEqual(['waiting', 'denied'])
    expect(notices).toHaveBeenCalledTimes(2)
  }))

  it("the bell's notices that said a card waited turn read once it is answered, and the bells read their list again", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await action(h, turnId, chat)
    const other = await action(h, turnId, chat, 2)
    const notice = async (key: string, kind: 'approval_waiting' | 'approval_lapsed' | 'needs_check', actionId: string) =>
      expect(await sendSystemNotice(env, { key, source: 'approvals', kind, to: { members: [ASKER] }, link: { kind: 'approval', id: actionId } }, { nowMs: h.clock.now })).toMatchObject({ ok: true })
    await notice(`approval-waiting:${id}`, 'approval_waiting', id)
    await notice(`lapsed:${id}:1`, 'approval_lapsed', id)
    await notice(`lapsed:${other}:1`, 'approval_lapsed', other)
    const unread = async () => (await noticeReader({ db }).list({ id: ASKER, admin: false })).rows.filter(r => r.unread === 1).length
    const notices = vi.spyOn(h.core, 'changed')
    // Still waiting: nothing is read.
    await asks(h).deliver(id)
    expect(await unread()).toBe(3)
    expect(notices.mock.calls).not.toContainEqual([['notifications'], null])
    const row = (await rowOf(db, id))!
    await outbox(db, () => h.clock.now).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'deny', ifRev: row.rev })
    await asks(h).deliver(id)
    // Its two are read; the other card's, still waiting, is not.
    expect(await unread()).toBe(1)
    expect(notices.mock.calls).toContainEqual([['notifications'], null])
    // A pass with nothing new to read tells no bell.
    notices.mockClear()
    await asks(h).deliver(id)
    expect(notices).not.toHaveBeenCalled()
  }))

  it('a bell says an approval waits only while its card does, a list\'s moved items included', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await action(h, turnId, chat)
    const notice = async (key: string, kind: 'approval_waiting' | 'approval_lapsed') =>
      expect(await sendSystemNotice(env, { key, source: 'approvals', kind, to: { members: [ASKER] }, link: { kind: 'approval', id } }, { nowMs: h.clock.now })).toMatchObject({ ok: true })
    const rows = async () => (await db.prepare('SELECT s.system_key AS key, n.waiting, EXISTS (SELECT 1 FROM notice_reads r WHERE r.notice_id = n.id) AS read FROM notify_sends s JOIN notices n ON n.id = s.id WHERE n.link_json LIKE ? AND (s.system_key LIKE ? OR s.system_key LIKE ?) ORDER BY s.system_key')
      .bind('%approvals%', `%${id}%`, 'stopped:ac_old:%').all<{ key: string; waiting: number; read: number }>()).results
    // The stopped list's items moved to this card, and its notice is keyed to the list they left.
    await db.prepare(
      `INSERT INTO outbox_items (item_id, action_id, n, chat_id, args_json, payload_hash, line, records, units, moved_from, created_at_ms, updated_at_ms)
       VALUES (?, ?, 1, ?, '{}', 'h', 'line', 1, 1, 'ac_old', 0, 0)`,
    ).bind(fresh('it'), id, chat).run()
    await notice(`approval-waiting:${id}`, 'approval_waiting')
    await notice('stopped:ac_old:1', 'approval_lapsed')
    expect(await rows()).toEqual([{ key: `approval-waiting:${id}`, waiting: 1, read: 0 }, { key: 'stopped:ac_old:1', waiting: 1, read: 0 }])
    const row = (await rowOf(db, id))!
    await outbox(db, () => h.clock.now).answer({ memberId: ASKER, role: 'member' }, id, { choice: 'deny', ifRev: row.rev })
    await asks(h).deliver(id)
    expect(await rows()).toEqual([{ key: `approval-waiting:${id}`, waiting: 0, read: 1 }, { key: 'stopped:ac_old:1', waiting: 0, read: 1 }])
    // Written after the answer: nothing waits, so "Approval waiting" arrives read and "sent back" stays news.
    await db.prepare('DELETE FROM notify_sends WHERE system_key = ?').bind(`approval-waiting:${id}`).run()
    await notice(`approval-waiting:${id}`, 'approval_waiting')
    await notice(`lapsed:${id}:9`, 'approval_lapsed')
    expect((await rows()).filter(r => r.key !== 'stopped:ac_old:1').map(r => [r.waiting, r.read])).toEqual([[0, 1], [0, 0]])
  }))

  it("a card withdrawn after it was approved keeps its own \"Approval sent back\" unread; an earlier one is read", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await action(h, turnId, chat)
    const notice = async (key: string) =>
      expect(await sendSystemNotice(env, { key, source: 'approvals', kind: 'approval_lapsed', to: { members: [ASKER] }, link: { kind: 'approval', id } }, { nowMs: h.clock.now })).toMatchObject({ ok: true })
    const unread = async () => (await noticeReader({ db }).list({ id: ASKER, admin: false })).rows.filter(r => r.unread === 1).length
    const before = await unread()
    const row = (await rowOf(db, id))!
    // The dispatcher withdraws it at a new revision and sends the notice keyed to that revision.
    await db.prepare("UPDATE outbox_actions SET state = 'withdrawn', rev = ? WHERE id = ?").bind(row.rev + 1, id).run()
    await notice(`lapsed:${id}:${row.rev}`)
    await notice(`lapsed:${id}:${row.rev + 1}`)
    await asks(h).deliver(id)
    // The earlier one is read; the withdrawal's own stays unread.
    expect(await unread()).toBe(before + 1)
    const read = await db.prepare('SELECT s.system_key AS key FROM notify_sends s JOIN notice_reads r ON r.notice_id = s.id WHERE r.member_id = ? AND s.system_key LIKE ?').bind(ASKER, `lapsed:${id}:%`).all<{ key: string }>()
    expect(read.results.map(r => r.key)).toEqual([`lapsed:${id}:${row.rev}`])
  }))

  it('changed() schedules the deliver task now', () => inAgent(async h => {
    const notices = vi.spyOn(h.core, 'changed')
    asks(h).changed('ac_xxxxxxxxxxxxxxxxxxxxxx')
    expect(notices).not.toHaveBeenCalled()
    expect(h.dueTasks()).toContainEqual(expect.objectContaining({ id: deliverTaskId('ac_xxxxxxxxxxxxxxxxxxxxxx'), due_at_ms: h.clock.now }))
    expect(DELIVER_KIND).toBe('action-deliver')
  }))

  it('the send task\'s end puts its action\'s deliver task due now, so the result is live without the sweep', () => inAgent(async h => {
    const task = vi.fn(async () => ({ done: true as const }))
    const ctx = { scheduler: h.sched, nowMs: h.clock.now } as unknown as TaskContext
    await withDelivery(task)({ id: 'outbox-send:ac_sendsendsendsendsendse' } as DueTask, ctx)
    expect(task).toHaveBeenCalledOnce()
    expect(h.dueTasks()).toContainEqual(expect.objectContaining({ id: deliverTaskId('ac_sendsendsendsendsendse'), due_at_ms: h.clock.now }))
  }))
})

describe('waits (failure 3)', () => {
  it('at most 3 live waits per turn, one per action, only on a live turn; a finished wait frees its place', () => inAgent(async h => {
    const { turnId } = await liveTurn(h)
    const a = asks(h)
    for (let i = 0; i < MAX_WAITS_PER_TURN; i++) expect(a.beginWait(turnId, `ac_w${i}`)).toMatchObject({ wait: true })
    expect(a.beginWait(turnId, 'ac_w3')).toEqual({ wait: false, why: 'busy' })
    a.endWait('ac_w0', false)
    // A second waiter on a live wait's action: not `busy` (that would hand its report on), `already_waiting`.
    expect(a.beginWait(turnId, 'ac_w1')).toEqual({ wait: false, why: 'already_waiting' })
    expect(a.beginWait(turnId, 'ac_w3')).toMatchObject({ wait: true })
    expect(a.beginWait('t_unknown', 'ac_w9')).toEqual({ wait: false, why: 'turn_not_live' })
    h.core.stop(turnId, { kind: 'person', memberId: ASKER })
    expect(a.beginWait(turnId, 'ac_w8')).toEqual({ wait: false, why: 'turn_not_live' })
  }))
})

describe('the turn\'s end and the resume turn (failures 4, 5)', () => {
  /** A turn with one admitted call and its action, its report claimed by the waiter (`tool`), settled `sent`. */
  async function claimed(h: Harness, connectionsOff?: string[]) {
    const t = await liveTurn(h, undefined, connectionsOff)
    const e = await entry()
    recordInvocation(h.sql, t.turnId, e, h.clock.now)
    expect(asks(h).admit(t.turnId, TOOL, e.inputSha256!)).toMatchObject({ replay: false })
    const id = await action(h, t.turnId, t.chat)
    expect(await d1Reports(db).set(id, 'tool', [null])).toBe(true)
    await db.prepare("UPDATE outbox_actions SET state = 'sent', result_json = '{\"ref\":\"vip\"}' WHERE id = ?").bind(id).run()
    return { ...t, id }
  }

  /** The claimed action's turn fails and its result is delivered (twice, as a retry would): the resume turn that carries it. */
  async function resumeAfterFailure(h: Harness, { turnId, chat, id }: { turnId: string; chat: string; id: string }, texts: ActionTexts = TEXTS) {
    const a = asks(h, { texts })
    h.core.addFinalHook(t => a.onTurnFinal(t))
    h.push(turnId, ev.started(), ev.finished('error_during_execution'), ev.released(cp(2)))
    await settle()
    await a.turnEnded(turnId)
    await a.deliver(id)
    await a.deliver(id)
    await settle()
    return h.turns().find(t => t.chat_id === chat && t.source === 'action')!
  }

  it('a turn that fails flips its tool rows to later, and with the texts port on, one resume turn goes out with key act_<id>', () => inAgent(async h => {
    const { turnId, chat, id } = await claimed(h)
    const a = asks(h)
    h.core.addFinalHook(t => a.onTurnFinal(t))
    h.push(turnId, ev.started(), ev.finished('error_during_execution'), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
    await settle()
    expect(h.turn(turnId)).toMatchObject({ state: 'ended', outcome: 'failed' })
    expect(h.dueTasks()).toContainEqual(expect.objectContaining({ id: `ask-turn-end:${turnId}` }))
    await a.turnEnded(turnId)
    expect((await rowOf(db, id))!.report).toBe('later')
    await a.deliver(id)
    await a.deliver(id)
    expect((await rowOf(db, id))!.report).toBe('resume')
    const resumes = h.turns().filter(t => t.chat_id === chat && t.source === 'action')
    expect(resumes.map(t => [t.client_key, t.owner_id, t.priority, t.text])).toEqual([[resumeKey(id), ASKER, 'next', 'An automatic note from Inhouse: Add a tag to order 1 is sent.']])
    // The chat says whose words these are: the server's, for an action (`turn.queued`'s source).
    const queued = h.events(resumes[0]!.run_id).filter(e => e.type === 'turn.queued' && e.turnId === resumes[0]!.turn_id)
    expect(queued).toEqual([expect.objectContaining({ type: 'turn.queued', source: 'action', by: ASKER })])
  }))

  it('the connections switched off for the asking message stay off for its resume: on the turn and its grant', () => inAgent(async h => {
    const { turnId, chat, id } = await claimed(h, ['mcp:notes'])
    const resume = await resumeAfterFailure(h, { turnId, chat, id })
    expect(resume.connections_off_json).toBe('["mcp:notes"]')
    const hash = h.sql.exec<{ token_hash: string }>('SELECT token_hash FROM run_tokens WHERE turn_id = ?', resume.turn_id).one().token_hash
    expect(h.core.checkRunToken(hash, 'mcp')).toMatchObject({ turnId: resume.turn_id, connectionsOff: ['mcp:notes'] })
    // The resume after an approval is not the person's own message, even in their chat.
    expect(h.core.checkRunToken(hash, 'mcp')).not.toHaveProperty('personAsking')
  }))

  it('the resume carries on the asking turn\'s request id: on the turn and its grant', () => inAgent(async h => {
    const { turnId, chat, id } = await claimed(h)
    h.sql.exec('UPDATE turns SET request_id = ? WHERE turn_id = ?', 'req-ask', turnId)
    const resume = await resumeAfterFailure(h, { turnId, chat, id })
    expect(resume.request_id).toBe('req-ask')
    const hash = h.sql.exec<{ token_hash: string }>('SELECT token_hash FROM run_tokens WHERE turn_id = ?', resume.turn_id).one().token_hash
    expect(h.core.checkRunToken(hash, 'mcp')).toMatchObject({ turnId: resume.turn_id, requestId: 'req-ask' })
  }))

  it("a connected tool's call approved after the wait: the resume says it didn't succeed on the tool's error, and where its answer is", () => inAgent(async h => {
    const { turnId, chat, id } = await claimed(h)
    await db.prepare("UPDATE outbox_actions SET operation = 'mcp.tool.call', account_id = 'mcp:notes', result_json = ? WHERE id = ?")
      .bind(JSON.stringify({ ref: 'Notes desk answered with an error', result: 'Folder is locked.', toolError: true }), id).run()
    const resume = await resumeAfterFailure(h, { turnId, chat, id }, ACTION_TEXTS)
    expect(resume.text).toContain(`"Add a tag to order 1" went out, but it didn't succeed (Notes desk answered with an error). Don't tell the person it's done.`)
    expect(resume.text).toContain(`approval_get (approval_id: ${id})`)
    // The tool's own words never ride in the turn's text: approval_get frames them as its data.
    expect(resume.text).not.toContain('Folder is locked')
  }))

  it("a card withdrawn, or refused as it went out, because its tool runs without asking now: the resume says to call it again, never not to", () => inAgent(async h => {
    for (const [state, lapsed, result] of [['withdrawn', 'permission_removed', null], ['failed', null, '{"nowReads":true}']] as const) {
      const { turnId, chat, id } = await claimed(h)
      await db.prepare("UPDATE outbox_actions SET state = ?, operation = 'mcp.tool.call', account_id = 'mcp:notes', verdict = 'exact', lapsed_reason = ?, result_json = ?, error_code = 'unknown_tool' WHERE id = ?").bind(state, lapsed, result, id).run()
      const { text } = await resumeAfterFailure(h, { turnId, chat, id }, ACTION_TEXTS)
      expect(text).toContain('now runs without asking')
      expect(text).toContain("If it's still right for the task, call the same tool again: it runs at once, with no card. If the task it was part of isn't finished, carry on with it now")
      expect(text).not.toContain("Don't try the action again")
    }
  }))

  it('the resume points to approval_get exactly when it carries a tool answer, and only when the resume runs as the person who asked', () => {
    const base = { id: 'ac_0123456789012345678901', account_id: 'mcp:notes', asked_by: ASKER, change_note: null, approver_kind: 'person', kind: 'single' } as const
    for (const state of ['sent', 'failed', 'needs_check'] as const) {
      for (const operation of ['mcp.tool.call', 'shopify.order.tag_add'] as const) {
        for (const result_json of [null, '{"ref":"r"}', '{"ref":"r","result":"x"}', '{"ref":"r","result":"x","toolError":true}']) {
          for (const error_code of [null, 'credentials_rejected']) {
            const row = { ...base, state, operation, result_json, error_code }
            const framed = sentResult(row)
            const facts = resumeFacts(row, ASKER)
            expect(facts.answerId, JSON.stringify(row)).toBe(framed === null ? null : row.id)
            expect(facts.toolError, JSON.stringify(row)).toBe(state === 'sent' && result_json?.includes('toolError') === true)
            if (framed !== null) expect(framed.error === true).toBe(facts.toolError)
            expect(facts.readable).toBe(true)
            // Only a failed send's code is a reason; a code left on another state says nothing.
            expect(facts.failCode, JSON.stringify(row)).toBe(state === 'failed' ? error_code : null)
            const routine = resumeFacts(row, 'm_system')
            expect(routine.answerId).toBeNull()
            expect(routine.readable).toBe(false)
            expect(routine).toEqual({ ...facts, answerId: null, readable: false })
          }
        }
      }
    }
  })

  it("a routine's resume for a connected call approved after its run: sent or failed in our words, no answer id, and it doesn't go looking with approval_get", () => {
    const row = { id: 'ac_0123456789012345678901', account_id: 'mcp:notes', asked_by: ASKER, operation: 'mcp.tool.call', change_note: null, approver_kind: 'person', kind: 'single' } as const
    const text = (r: Parameters<typeof resumeFacts>[0]) => ACTION_TEXTS.result({ title: 'Add a note', lines: [], state: r.state, ...resumeFacts(r, 'm_system'), laterWait: false })
    const sent = text({ ...row, state: 'sent', error_code: null, result_json: JSON.stringify({ ref: 'Notes desk', result: 'Note 7 saved in folder Secret plans.' }) })
    expect(sent).toContain(`"Add a note" went out (Notes desk). ${UNREADABLE_WORDS}`)
    expect(sent).not.toContain('approval_id')
    expect(sent).not.toContain('Secret plans')
    // A failed send stores only the hub's closed code: the vendor's own words never reach the row, let alone the text.
    const failed = text({ ...row, state: 'failed', error_code: 'upstream_rejected', result_json: null })
    expect(failed).toContain(`"Add a note" didn't go out (the tool refused it), and nothing was changed. ${UNREADABLE_WORDS}`)
    expect(failed).not.toContain('upstream_rejected')
    expect(failed).not.toContain('approval_id')
  })

  it('a turn that ends done keeps its tool rows: the waiter told the agent', () => inAgent(async h => {
    const { turnId, id } = await claimed(h)
    const a = asks(h)
    h.sql.exec('INSERT INTO ask_waits (action_id, turn_id, started_at_ms, until_ms, finished, delivered) VALUES (?, ?, ?, ?, 1, 1)', id, turnId, h.clock.now, h.clock.now + 1)
    h.push(turnId, ...[ev.started(), ev.text('done'), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 })])
    await settle()
    await a.turnEnded(turnId)
    await a.deliver(id)
    expect((await rowOf(db, id))!.report).toBe('tool')
    expect(h.turns().filter(t => t.source === 'action')).toEqual([])
  }))

  it('a deleted chat gets none: no turn goes in', () => inAgent(async h => {
    const { turnId, chat, id } = await claimed(h)
    h.core.fence(h.turn(turnId), { outcome: 'failed', reason: 'session_crashed' })
    await settle()
    await d1Chat(chat, ASKER, 1)
    const a = asks(h)
    await a.turnEnded(turnId)
    await a.deliver(id)
    expect((await rowOf(db, id))!.report).toBe('none')
    expect(h.turns().filter(t => t.source === 'action')).toEqual([])
  }))

  it('a refused submit (paused) is tried again later with the same key, and then goes in once', () => inAgent(async h => {
    const { turnId, chat, id } = await claimed(h)
    h.core.fence(h.turn(turnId), { outcome: 'failed', reason: 'session_crashed' })
    await settle()
    const a = asks(h)
    await a.turnEnded(turnId)
    await h.core.pause({ kind: 'person', memberId: ASKER })
    await a.deliver(id)
    expect((await rowOf(db, id))!.report).toBe('resume')
    expect(h.turns().filter(t => t.source === 'action')).toEqual([])
    expect(h.dueTasks()).toContainEqual(expect.objectContaining({ id: deliverTaskId(id) }))
    await h.core.resume({ kind: 'person', memberId: ASKER })
    await a.deliver(id)
    await a.deliver(id)
    expect(h.turns().filter(t => t.chat_id === chat && t.source === 'action').map(t => t.client_key)).toEqual([resumeKey(id)])
  }))
})

/** A turn that crashed with its action sent and its result not told yet. */
async function ended(h: Harness) {
  const t = await liveTurn(h)
  const id = await action(h, t.turnId, t.chat)
  await db.prepare("UPDATE outbox_actions SET state = 'sent', report = 'later' WHERE id = ?").bind(id).run()
  h.core.fence(h.turn(t.turnId), { outcome: 'failed', reason: 'session_crashed' })
  await settle()
  return { ...t, id }
}

// M2-G (from #444's review, Fable). Ways it can fail: a resume is dropped (`none`) while the chat and its owner are there,
// because the asking turn's row is gone or its model is off; a card first made in an earlier turn and asked again in a
// turn that then fails keeps its `tool` report (no one tells the agent); a final row left `later` is never
// delivered.
describe('reports that must not be lost (M2-G)', () => {
  const DEFAULT = { ...SETTINGS, model: 'claude-haiku-5-5', pickerId: 'haiku' }

  it('the asking turn\'s row gone: the chat\'s owner gets the resume on the default model', () => inAgent(async h => {
    const { chat, id } = await ended(h)
    await db.prepare("UPDATE outbox_actions SET turn_id = 't_gone' WHERE id = ?").bind(id).run()
    await asks(h, { defaultSettings: async () => DEFAULT }).deliver(id)
    expect((await rowOf(db, id))!.report).toBe('resume')
    expect(results(h, chat).map(t => [t.client_key, t.owner_id, t.picker_id])).toEqual([[resumeKey(id), ASKER, 'haiku']])
  }))

  it('the asking turn\'s model off now: the default model', () => inAgent(async h => {
    const { chat, id } = await ended(h)
    await asks(h, { settings: async () => ({ refused: 'model_off' }), defaultSettings: async () => DEFAULT }).deliver(id)
    expect(results(h, chat).map(t => t.picker_id)).toEqual(['haiku'])
  }))

  it('no usable model at all: the report stays `resume` and is tried again later, nothing goes in', () => inAgent(async h => {
    const { chat, id } = await ended(h)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await asks(h, { settings: async () => ({ refused: 'model_off' }), defaultSettings: async () => ({ refused: 'model_off' }) }).deliver(id)
    errors.mockRestore()
    expect((await rowOf(db, id))!.report).toBe('resume')
    expect(results(h, chat)).toEqual([])
    expect(h.dueTasks()).toContainEqual(expect.objectContaining({ id: deliverTaskId(id) }))
  }))

  it('a card first made in an earlier turn: the turn that asked it again and failed flips it to later', () => inAgent(async h => {
    const first = await liveTurn(h)
    const id = await action(h, first.turnId, first.chat)
    h.push(first.turnId, ev.started(), ev.text('asked'), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
    await settle()
    const second = await send(h, first.chat)
    expect(h.turn(second).state).toBe('live')
    const a = asks(h)
    a.noted(second, id)
    expect(a.beginWait(second, id)).toMatchObject({ wait: true })
    expect(await d1Reports(db).set(id, 'tool', [null])).toBe(true)
    await db.prepare("UPDATE outbox_actions SET state = 'sent' WHERE id = ?").bind(id).run()
    h.push(second, ev.started(), ev.finished('error_during_execution'), ev.released({ mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 }))
    await settle()
    await a.turnEnded(second)
    expect((await rowOf(db, id))!.report).toBe('later')
  }))

  it('the sweep gives a final, unreported row its deliver task again, whenever it last changed', () => inAgent(async h => {
    const { id } = await ended(h)
    const a = asks(h)
    await a.sweep()
    h.clock.now += 60_000
    await a.sweep()
    h.sched.cancel(deliverTaskId(id))
    await a.sweep()
    expect(h.dueTasks()).toContainEqual(expect.objectContaining({ id: deliverTaskId(id) }))
    // Reported (`resume`, `tool` or `none`), or not final: left alone.
    h.sched.cancel(deliverTaskId(id))
    await db.prepare("UPDATE outbox_actions SET report = 'resume' WHERE id = ?").bind(id).run()
    await a.sweep()
    expect(h.dueTasks().filter(t => t.id === deliverTaskId(id))).toEqual([])
  }))
})

// M2-G (from #444's final re-check, Fable and Neon). Ways it can fail: a resume turn cancelled before it started (a Pause,
// a full pool, the chat starting to wait on a question while it was queued) is answered `submitted` on every keyed retry,
// so the report is lost; or a try is made again after a final cancel, or without end.
describe('a resume turn cancelled before it started (M2-G)', () => {
  const keys = (h: Harness, chat: string) => h.turns().filter(t => t.chat_id === chat && t.source === 'action').map(t => [t.client_key, t.state, t.cancel_why])

  it('a Pause cancels the queued resume: its deliver task is due again, and once resumed the next try goes in, once', () => inAgent(async h => {
    const { chat, id } = await ended(h)
    await send(h, chat)
    const a = asks(h)
    h.core.addFinalHook(t => a.onTurnFinal(t))
    await a.deliver(id)
    expect(keys(h, chat)).toEqual([[resumeKey(id), 'queued', null]])
    h.sched.cancel(deliverTaskId(id))
    await h.core.pause({ kind: 'person', memberId: ASKER })
    await settle()
    expect(keys(h, chat)).toEqual([[resumeKey(id), 'cancelled', 'paused']])
    expect(h.dueTasks()).toContainEqual(expect.objectContaining({ id: deliverTaskId(id) }))
    await a.deliver(id)
    expect(keys(h, chat)).toHaveLength(1)
    await h.core.resume({ kind: 'person', memberId: ASKER })
    await a.deliver(id)
    await a.deliver(id)
    expect(keys(h, chat).map(k => k[0])).toEqual([resumeKey(id), resumeKey(id, 1)])
    expect((await rowOf(db, id))!.report).toBe('resume')
  }))

  const cancelLast = (h: Harness, chat: string, why: string) =>
    h.sql.exec("UPDATE turns SET state = 'cancelled', cancel_why = ? WHERE chat_id = ? AND source = 'action' AND state != 'cancelled'", why, chat)

  it('a try queued, running or ended is never submitted again (no `key_reused` that would clobber the report)', () => inAgent(async h => {
    const { chat, id } = await ended(h)
    let calls = 0
    const a = asks(h, { texts: { ...TEXTS, result: p => `${TEXTS.result(p)} ${++calls}` } })
    await a.deliver(id)
    // The action moves on (its text would change); a second delivery leaves the queued try alone.
    await db.prepare("UPDATE outbox_actions SET state = 'failed' WHERE id = ?").bind(id).run()
    await a.deliver(id)
    expect(keys(h, chat).map(k => k[0])).toEqual([resumeKey(id)])
    expect((await rowOf(db, id))!.report).toBe('resume')
    expect(calls).toBe(1)
  }))

  it('a final cancel (the member removed) is never tried again: the report is given up', () => inAgent(async h => {
    const { chat, id } = await ended(h)
    const a = asks(h)
    await a.deliver(id)
    cancelLast(h, chat, 'removed')
    await a.deliver(id)
    expect(keys(h, chat).map(k => k[0])).toEqual([resumeKey(id)])
    expect((await rowOf(db, id))!.report).toBe('none')
  }))

  it('passing cancels stop after MAX_RESUME_TRIES, given up loud; a full pool doesn\'t count', () => inAgent(async h => {
    const { chat, id } = await ended(h)
    const a = asks(h)
    await a.deliver(id)
    // Seven full-pool cancels in a row: none counts, each is tried again.
    for (let n = 1; n <= 7; n++) {
      cancelLast(h, chat, 'pool_full')
      await a.deliver(id)
      expect(keys(h, chat).map(k => k[0])).toContain(resumeKey(id, n))
    }
    for (let i = 0; i < MAX_RESUME_TRIES - 1; i++) {
      cancelLast(h, chat, 'session_unusable')
      await a.deliver(id)
    }
    cancelLast(h, chat, 'session_unusable')
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await a.deliver(id)
    expect(errors).toHaveBeenCalledWith({ event: 'action_resume_given_up', actionId: id, tries: MAX_RESUME_TRIES })
    errors.mockRestore()
    expect(keys(h, chat)).toHaveLength(8 + MAX_RESUME_TRIES - 1)
    expect((await rowOf(db, id))!.report).toBe('none')
  }))

  it('a try cancelled for a passing cause gets its next delivery RESUME_RETRY_MS later, never at once', () => inAgent(async h => {
    const { chat, id } = await ended(h)
    const a = asks(h)
    await a.deliver(id)
    h.sched.cancel(deliverTaskId(id))
    const [t] = h.turns().filter(x => x.chat_id === chat && x.source === 'action')
    a.onTurnFinal({ ...t!, state: 'cancelled', cancel_why: 'pool_full' })
    expect(h.dueTasks()).toContainEqual(expect.objectContaining({ id: deliverTaskId(id), due_at_ms: h.clock.now + RESUME_RETRY_MS }))
  }))

  // #454 round 1 (Fable, Neon): a resume turn's text is the server's, never the person's. Its stored row says so (the
  // reload shows M1-D's note, db/chats.ts) and a failure's Try again offers no question (projection.ts, view.ts).
  it('a failed resume turn: its row is the server\'s (`source: action`), and Try again asks nothing', () => inAgent(async h => {
    const { turnId, chat, id } = await ended(h)
    h.push(turnId, ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
    await settle()
    await asks(h).deliver(id)
    await settle()
    const [t] = h.turns().filter(x => x.chat_id === chat && x.source === 'action')
    expect(t!.state).toBe('live')
    h.push(t!.turn_id, ev.started(), ev.failed('sdk_error'), ev.released({ mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 }))
    await settle()
    const rows = storedProjection(h.sql, t!.turn_id)!.rows
    expect(rows[0]).toMatchObject({ id: `${t!.turn_id}.u`, role: 'user', extra_json: JSON.stringify({ source: 'action' }) })
    const end = rows.at(-1)!
    expect(end.id).toBe(`${t!.turn_id}.f`)
    expect(JSON.parse(end.extra_json!)).toEqual({ failure: 'sdk_error', retryQuestion: '' })
  }))

  it('resume keys: act_<id>, then act_<id>-<n>; nothing else parses', () => {
    const id = 'ac_0123456789abcdefghijkl'
    expect(resumeKeyParts(resumeKey(id))).toEqual({ actionId: id, n: 0 })
    expect(resumeKeyParts(resumeKey(id, 4))).toEqual({ actionId: id, n: 4 })
    for (const k of [`act_${id}-0`, `act_${id}-`, `act_${id}x`, `resume_${id}`, 'act_ac_short']) expect(resumeKeyParts(k)).toBeNull()
  })
})

describe('the asks sweep', () => {
  it('schedules a deliver task for each action changed since its last pass, once, and keeps its place', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    await db.prepare('DELETE FROM outbox_actions').run()
    const ids = [await action(h, turnId, chat, 1), await action(h, turnId, chat, 2)]
    const delivers = () => h.dueTasks().filter(t => t.id.startsWith('action-deliver:')).map(t => t.id).sort()
    await asks(h).sweep()
    expect(delivers()).toEqual(ids.map(deliverTaskId).sort())
    for (const id of ids) h.sched.cancel(deliverTaskId(id))
    // A row written in the same millisecond after a pass is read on the next one, whatever its id.
    const third = await action(h, turnId, chat, 3)
    await asks(h).sweep()
    expect(delivers()).toContain(deliverTaskId(third))
    // Once the clock has moved on, a pass reads only what changed within its overlap of the last one.
    h.clock.now += 10_000
    const fourth = await action(h, turnId, chat, 4)
    await asks(h).sweep()
    for (const id of [...ids, third, fourth]) h.sched.cancel(deliverTaskId(id))
    await asks(h).sweep()
    expect(delivers()).toEqual([deliverTaskId(fourth)])
    // Once the last row is older than the overlap, a pass schedules nothing again: the cursor is exactly past it.
    h.clock.now += 10_000
    await asks(h).sweep()
    h.sched.cancel(deliverTaskId(fourth))
    await asks(h).sweep()
    await asks(h).sweep()
    expect(delivers()).toEqual([])
  }))
})

describe('the D1 report store (failure 6)', () => {
  it('changes `report` only from the given values, and nothing else on the row', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await action(h, turnId, chat)
    const before = (await rowOf(db, id))!
    const s = d1Reports(db)
    expect(await s.set(id, 'later', ['tool'])).toBe(false)
    expect(await s.set(id, 'tool', [null])).toBe(true)
    expect(await s.set(id, 'tool', [null])).toBe(false)
    expect(await s.set(id, 'resume', [null, 'later'])).toBe(false)
    expect(await s.set(id, 'later', ['tool'])).toBe(true)
    expect(await s.set(id, 'resume', [null, 'later'])).toBe(true)
    expect(await rowOf(db, id)).toEqual({ ...before, report: 'resume' })
    expect(await s.read(id)).toEqual({ id, state: 'waiting', report: 'resume', turnId, chatId: chat, askedBy: ASKER, jobId: null })
  }))
})

describe('a late result of a job that ran out, asked before its turn became the job (failure 5)', () => {
  const sent = (id: string) => db.prepare("UPDATE outbox_actions SET state = 'sent', report = 'later', result_json = '{\"ref\":\"vip\"}' WHERE id = ?").bind(id).run()
  /** The resume turn an action's result started, once delivered. */
  const resumeOf = async (h: Harness, chat: string, id: string) => {
    await asks(h).deliver(id)
    await settle()
    return h.turns().find(x => x.chat_id === chat && x.client_key === resumeKey(id))!
  }
  /** A person's turn asks an action (no job named), becomes a job's root at its step limit, and the job runs out of budget. */
  async function ranOut(h: Harness) {
    wireJobs(h)
    const t = await liveTurn(h)
    const id = await action(h, t.turnId, t.chat)
    // Asked while the turn was still a person's own: the action names no job.
    expect((await rowOf(db, id))!.job_id).toBeNull()
    await sent(id)
    h.push(t.turnId, ...maxTurns(3))
    await settle()
    await h.tick(0)
    const [job] = jobsOf(h)
    expect(h.turn(t.turnId).job_id).toBe(job!.job_id)
    const reserve = h.usage.reserve.bind(h.usage)
    h.usage.reserve = async r => (r.jobId !== undefined ? { refused: 'job_budget' } : reserve(r))
    h.push(h.turns().find(x => x.chat_id === t.chat && x.state === 'live')!.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    await h.tick(0)
    h.usage.reserve = reserve
    expect(jobsOf(h)).toEqual([expect.objectContaining({ job_id: job!.job_id, state: 'ended', outcome: 'budget' })])
    return { ...t, id, jobId: job!.job_id }
  }
  /** The turn runs to its step limit: it ends there, and the chat still has its one job, opened once. */
  async function endsAtLimit(h: Harness, turnId: string, n: number) {
    const opened = h.usage.calls.filter(c => c.method === 'openJob').length
    h.push(turnId, ...maxTurns(n))
    await settle()
    await h.tick(0)
    expect(h.turn(turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'max_turns', job_id: null })
    expect(jobsOf(h)).toHaveLength(1)
    expect(h.usage.calls.filter(c => c.method === 'openJob')).toHaveLength(opened)
  }

  it('the action carries no job of its own, so the resume takes its asking turn\'s job: at its step limit it starts no new job', () => inAgent(async h => {
    const { chat, id, jobId } = await ranOut(h)
    // The action's result comes in: its resume names the asking turn's job, and at its own limit nothing starts.
    const resume = await resumeOf(h, chat, id)
    expect(resume).toMatchObject({ asked_job_id: jobId, job_id: null })
    await endsAtLimit(h, resume.turn_id, 7)
  }))

  it('a second action asked by that resume keeps the spent job: its own late result at its step limit starts no new job', () => inAgent(async h => {
    const { chat, id, jobId } = await ranOut(h)
    const first = await resumeOf(h, chat, id)
    const second = await action(h, first.turn_id, chat, 2)
    await sent(second)
    h.push(first.turn_id, ev.started(), ev.finished('error_during_execution'), ev.released(cp(7)))
    await settle()
    const next = await resumeOf(h, chat, second)
    expect(next).toMatchObject({ asked_job_id: jobId, job_id: null })
    await endsAtLimit(h, next.turn_id, 9)
  }))
})
