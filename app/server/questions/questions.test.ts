// Questions, case by case, on the real turn engine and D1. Ways it could fail, written first:
//  1. a deferral asks twice (a retried hook, or the same call deferred again), asks with the tool's input unchecked,
//     or leaves the chat waiting on a question nobody can see;
//  2. a routine's question goes to someone other than its creator (while an active person), else every admin;
//  3. the bell or the audit line is missing, doubled, or carries the question's words;
//  4. a question is answered by someone it wasn't asked of, with a choice that isn't an option, or twice by two admins;
//  5. expiry: an open question past 7 days isn't closed, its people aren't told, or its turn keeps waiting; a question
//     whose turn no longer waits is expired (and resumed) instead of withdrawn;
//  6. the list shows another person's question, an admin's question to a member, or one already expired;
//  8. a resume that didn't land is never retried after a reload (the chat blocked for 7 days);
//  9. a chat in the trash: its question listed, answered (a line, a 409), or expired with a notice; a restore loses it;
//  10. the list asks the object about more than 100 chats at once;
//  7. the product build's hook (compose.ts) doesn't ask;
//  11. the chat doesn't show the question: no card in the asking turn (or two), none in the stored history, or a chat
//      that stays open isn't told when the question is answered, expires or is withdrawn.
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import type { RunEventBody } from '../../shared/protocol/index.ts'
import type { SendTurnResult } from '../../shared/contract/runs.ts'
import { MEMBER, OTHER, SEC, d1Chat, ev, fullAnswer, inAgent, settle } from '../testing/brand-agent/core-harness.ts'
import type { Harness } from '../testing/brand-agent/core-harness.ts'
import type { InternalSubmit, Refusal } from '../do/brand-agent/ports.ts'
import { internalSubmit } from '../do/brand-agent/task-ops.ts'
import { questionWaits, waitingQuestionOf } from './agent.ts'
import { expiryTaskId, questionOnDeferred } from './ask.ts'
import { wireP6 } from '../do/brand-agent/compose.ts'
import { WAITS_BATCH, answerQuestion, openQuestions, settledQuestion } from './flow.ts'
import type { QuestionAgent } from './flow.ts'
import { questionStore } from './store.ts'
import { noticeReader } from '../notices/read.ts'
import { QUESTION_TTL_MS, toQuestion } from './types.ts'
import type { QuestionRow } from './types.ts'

const db = env.DB
const store = questionStore({ db })
const OPTIONS = ['Yes', 'No']
const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}
const agentOf = (h: Harness): QuestionAgent => ({ waits: async ids => questionWaits(h.sql, ids), resume: (c, q) => h.core.resumeDeferred(c, 'allow', q) })
/** The same, counting the closes it tells the tabs of. */
const tellingAgent = (h: Harness) => { const told = { n: 0 }; return { told, agent: { ...agentOf(h), closed: async () => { told.n++ } } satisfies QuestionAgent } }
const resumes = (h: Harness, id: string) => h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM turns WHERE client_key = ?', `resume_${id}`).one().n
const at = (h: Harness, actorId = MEMBER) => ({ actorId, requestId: `req-${crypto.randomUUID()}`, nowMs: h.clock.now })
const lines = async (action: string, id: string) =>
  (await db.prepare("SELECT args_json FROM audit_log WHERE action = ? AND json_extract(args_json, '$.questionId') = ?").bind(action, id).all<{ args_json: string }>()).results.map(r => JSON.parse(r.args_json) as unknown)
const notices = async (id: string) =>
  (await db.prepare("SELECT id, audience, audience_member_id, template, body, waiting FROM notices WHERE id IN (?, ?)").bind(`qw_${id}`, `qc_${id}`).all()).results

let n = 0
/** A turn in `chatId` that defers `question_ask` with `input`; the hook runs. Returns the asking turn. */
async function ask(h: Harness, chatId: string, input: unknown, o: { submit?: () => Promise<SendTurnResult | Refusal>; toolUseId?: string } = {}) {
  const a = ok(await (o.submit ? o.submit() : h.submit(chatId, `key-q-${String(++n).padStart(6, '0')}`)))
  await settle()
  const deferred: RunEventBody = { type: 'deferred', toolUseId: o.toolUseId ?? 'tu_ask', toolName: 'mcp__inhouse__question_ask', input }
  h.push(a.turnId, ev.started(), deferred, ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
  await h.tick(SEC)
  return a
}
const qid = (turnId: string) => `q_${turnId.slice(2)}`
const row = async (id: string) => (await store.get(id))!
/** The question's waiting notice in this person's bell: whether it is unread and still says it waits. */
const bellOf = async (id: string, viewer: string, admin = false) => {
  const n = (await noticeReader({ db }).list({ id: viewer, admin })).rows.find(r => r.id === `qw_${id}`)
  return n && { unread: n.unread, waiting: n.waiting }
}

describe('asking (failures 1 and 3)', () => {
  it('one question per deferral: the row, one asked line with no words, one waiting bell notice for the owner, and its expiry', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-ask-1', MEMBER)
    const a = await ask(h, 'c-ask-1', { question: ' Ship the late order today? ', options: OPTIONS })
    const id = qid(a.turnId)
    expect(await row(id)).toMatchObject({
      chat_id: 'c-ask-1', turn_id: a.turnId, tool_use_id: 'tu_ask', asked_of: MEMBER, asked_as: 'owner', question: 'Ship the late order today?',
      options_json: JSON.stringify(OPTIONS), state: 'open', answer: null, created_at_ms: h.clock.now, expires_at_ms: h.clock.now + QUESTION_TTL_MS,
    })
    expect(await lines('question.asked', id)).toEqual([{ questionId: id, askedOf: 'owner', options: 2 }])
    expect(await notices(id)).toEqual([{ id: `qw_${id}`, audience: 'member', audience_member_id: MEMBER, template: 'question_waiting', body: null, waiting: 1 }])
    expect(h.dueTasks().find(t => t.id === expiryTaskId(id))).toEqual({ id: expiryTaskId(id), due_at_ms: h.clock.now + QUESTION_TTL_MS })
    expect(waitingQuestionOf(h.sql, 'c-ask-1')).toBe(id)
    // The hook again (a revive, a retry): nothing new.
    await questionOnDeferred({ questionId: id, chatId: 'c-ask-1', turnId: a.turnId, runId: a.runId, ownerId: MEMBER, toolUseId: 'tu_ask', toolName: 'mcp__inhouse__question_ask', input: { question: 'Ship the late order today?', options: OPTIONS } },
      { env, nowMs: h.clock.now, scheduler: h.sched, agent: h.core, resumeDeferred: () => { throw new Error('no resume') } } as never)
    expect(await lines('question.asked', id)).toHaveLength(1)
    expect(await notices(id)).toHaveLength(1)
  }))

  it('an input the tool would refuse asks nothing: the call runs again at once (a resume), so the agent reads the refusal', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-ask-bad', MEMBER)
    for (const input of [{ question: 'Which?', options: ['Only one'] }, { question: 'Which?', options: ['A', 'A'] }, { question: '', options: OPTIONS }, { q: 1 }]) {
      const a = await ask(h, 'c-ask-bad', input)
      expect(await store.get(qid(a.turnId))).toBeNull()
      expect(resumes(h, qid(a.turnId))).toBe(1)
      expect(waitingQuestionOf(h.sql, 'c-ask-bad')).toBeNull()
      const r = h.turns().find(t => t.client_key === `resume_${qid(a.turnId)}`)!
      h.push(r.turn_id, ev.started(), ev.text('fixed'), ev.checkpoint(3, 'u3', 2), ev.success(), ev.released({ mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 }))
      await settle()
    }
  }))

  it('the same call deferred again on its resume asks nothing new: the call runs and reads its question', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-ask-again', MEMBER)
    const a = await ask(h, 'c-ask-again', { question: 'Which?', options: OPTIONS }, { toolUseId: 'tu_same' })
    const first = qid(a.turnId)
    const out = await answerQuestion(store, agentOf(h), { id: first, answer: { choice: 'Yes' }, viewer: { memberId: MEMBER, role: 'member' }, at: at(h) })
    expect('ok' in out).toBe(true)
    const r = h.turns().find(t => t.client_key === `resume_${first}`)!
    await settle()
    // The resume turn defers the same call again (the runner never should; this is the server's own guard).
    h.push(r.turn_id, ev.started(), { type: 'deferred', toolUseId: 'tu_same', toolName: 'mcp__inhouse__question_ask', input: { question: 'Which?', options: OPTIONS } },
      ev.checkpoint(3, 'u3', 2), ev.success(), ev.released({ mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 }))
    await h.tick(SEC)
    expect((await db.prepare('SELECT COUNT(*) AS n FROM questions WHERE chat_id = ?').bind('c-ask-again').first<number>('n'))).toBe(1)
    expect(resumes(h, qid(r.turn_id))).toBe(1)
  }))
})

describe('the question in the chat (failure 11)', () => {
  const partsOf = (h: Harness, runId: string) => h.events(runId).flatMap(e => (e.type === 'part' ? [e] : []))
  /** Every `question.updated` of the chat, whichever of its runs carried it (an answer's resume opens a run of its own). */
  const updates = (h: Harness, chatId: string) =>
    h.sql.exec<{ run_id: string }>('SELECT run_id FROM runs WHERE chat_id = ? ORDER BY started_at_ms, run_id', chatId).toArray()
      .flatMap(r => h.events(r.run_id).flatMap(e => (e.type === 'question.updated' ? [{ questionId: e.questionId, state: e.state }] : [])))
  const storedParts = (h: Harness, turnId: string) =>
    (JSON.parse(h.sql.exec<{ json: string }>('SELECT json FROM turn_rows WHERE turn_id = ?', turnId).one().json) as { id: string; part_json: string | null }[])
      .flatMap(r => (r.part_json === null ? [] : [{ id: r.id, part: JSON.parse(r.part_json) as { type: string; questionId?: string } }]))

  it('a turn still open when the hook runs gets one question card, once, and keeps it in its stored rows', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-part-1', MEMBER)
    const a = ok(await h.submit('c-part-1', 'key-part-0001'))
    await settle()
    // The runner has deferred and checkpointed, but the turn has not ended: the hook finds it live.
    h.push(a.turnId, ev.started(), { type: 'deferred', toolUseId: 'tu_p1', toolName: 'mcp__inhouse__question_ask', input: { question: 'Which?', options: OPTIONS } }, ev.checkpoint(2, 'u2', 1))
    await h.tick(SEC)
    const id = qid(a.turnId)
    expect(partsOf(h, a.runId).map(e => [e.messageId, e.part])).toEqual([[`${a.turnId}.0`, { type: 'question', questionId: id }]])
    expect(updates(h, 'c-part-1')).toEqual([{ questionId: id, state: 'open' }])
    // The hook again (a retry): no second card, though the chat is told again.
    await questionOnDeferred({ questionId: id, chatId: 'c-part-1', turnId: a.turnId, runId: a.runId, ownerId: MEMBER, toolUseId: 'tu_p1', toolName: 'mcp__inhouse__question_ask', input: { question: 'Which?', options: OPTIONS } },
      { env, nowMs: h.clock.now, scheduler: h.sched, agent: h.core, resumeDeferred: () => { throw new Error('no resume') } } as never)
    expect(partsOf(h, a.runId)).toHaveLength(1)
    // The turn ends: the card is one of its stored rows (what a reload reads).
    h.push(a.turnId, ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
    await h.tick(SEC)
    expect(storedParts(h, a.turnId)).toEqual([{ id: `${a.turnId}.0`, part: { type: 'question', questionId: id } }])
  }))

  it("a turn that ended first keeps no part (D1 holds the question for the history); the run's stream still gets the card before it ends", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-part-2', MEMBER)
    const a = await ask(h, 'c-part-2', { question: 'Which?', options: OPTIONS })
    // The id the history gives a card for a turn that ended before its question (db/chats.ts `page`).
    expect(partsOf(h, a.runId).map(e => [e.messageId, e.part])).toEqual([[`${a.turnId}.q`, { type: 'question', questionId: qid(a.turnId) }]])
    const types = h.events(a.runId).map(e => e.type)
    expect(types.indexOf('part')).toBeLessThan(types.indexOf('run.finished'))
    expect(storedParts(h, a.turnId)).toEqual([])
    expect(updates(h, 'c-part-2')).toEqual([{ questionId: qid(a.turnId), state: 'open' }])
  }))

  it('an input the tool would refuse puts no card in the chat', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-part-3', MEMBER)
    const a = await ask(h, 'c-part-3', { question: 'Which?', options: ['Only one'] })
    expect(partsOf(h, a.runId)).toEqual([])
    expect(updates(h, 'c-part-3')).toEqual([])
  }))

  it('the chat is told when the question is answered, and when it expires or is withdrawn', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-upd-1', MEMBER)
    const a = await ask(h, 'c-upd-1', { question: 'Which?', options: OPTIONS })
    const id = qid(a.turnId)
    const out = await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Yes' }, viewer: { memberId: MEMBER, role: 'member' }, at: at(h) })
    expect('ok' in out).toBe(true)
    expect(updates(h, 'c-upd-1')).toEqual([{ questionId: id, state: 'open' }, { questionId: id, state: 'answered' }])

    await d1Chat('c-upd-2', MEMBER)
    const b = await ask(h, 'c-upd-2', { question: 'Which?', options: OPTIONS })
    await h.tick(QUESTION_TTL_MS)
    expect(updates(h, 'c-upd-2')).toEqual([{ questionId: qid(b.turnId), state: 'open' }, { questionId: qid(b.turnId), state: 'expired' }])

    await d1Chat('c-upd-3', MEMBER)
    const c = await ask(h, 'c-upd-3', { question: 'Which?', options: OPTIONS })
    expect(h.core.resetSession('c-upd-3', { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    await h.tick(QUESTION_TTL_MS)
    expect(updates(h, 'c-upd-3').at(-1)).toEqual({ questionId: qid(c.turnId), state: 'closed' })
  }))
})

describe('a settled question read by its id (the chat card after a reload)', () => {
  it('the asker reads it with the answer and who gave it; someone else, an open one, an unknown id and the trash read nothing', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-settled', MEMBER)
    const a = await ask(h, 'c-settled', { question: 'Which colour?', options: ['Blue', 'Green'] })
    const id = qid(a.turnId)
    const me = { memberId: MEMBER, role: 'member' as const }
    // Open: the list reads it (its wait checked), never this.
    expect(await settledQuestion(store, me, id)).toBeNull()
    expect('ok' in (await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Blue' }, viewer: me, at: at(h) }))).toBe(true)
    const got = await settledQuestion(store, me, id)
    expect(got && toQuestion(got)).toMatchObject({ id, state: 'answered', answer: 'Blue', answeredBy: MEMBER, chatId: 'c-settled' })
    expect(await settledQuestion(store, { memberId: OTHER, role: 'admin' }, id)).toBeNull()
    expect(await settledQuestion(store, me, 'q_0000000000000000000000')).toBeNull()
    await d1Chat('c-settled', MEMBER, h.clock.now)
    expect(await settledQuestion(store, me, id)).toBeNull()
  }))
})

describe("who is asked (failure 2)", () => {
  /** A routine's slot naming this chat, its routine made by `creator`. */
  async function routineChat(chatId: string, creator: string, status: 'active' | 'removed', kind = 'person') {
    const rt = `rt_${crypto.randomUUID().replace(/-/g, '').slice(0, 22)}`
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO members (id, kind, role, status, created_at_ms) VALUES (?, ?, 'member', ?, 0)").bind(creator, kind, status),
      db.prepare(`INSERT INTO routines (id, origin, name, instruction, days_mask, hour, minute, missed, need, creator_id, checked_until_ms, created_at_ms, updated_at_ms)
        VALUES (?, 'team', 'Stock check', 'Check stock', 127, 6, 0, 'skip', 0, ?, 0, 0, 0)`).bind(rt, creator),
      db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms)
        VALUES (?, ?, 'manual', '2100-01-01', 'UTC', 0, 0, 'started', ?, ?, 'x', '{}', 1, ?, 0)`).bind(`${rt}:m`, rt, chatId, `k_${rt}`, creator),
    ])
    await d1Chat(chatId, 'm_system')
  }
  const routineSubmit = (h: Harness, chatId: string) => () => internalSubmit(h.core, h.sql, h.registry, {
    chatId, by: { kind: 'service', memberId: 'm_system' }, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'high', sideModel: 'claude-haiku-5-5',
    maxTurns: 25, webFetchDomains: null, input: { clientTurnKey: `key-r-${String(++n).padStart(6, '0')}`, text: 'routine', priority: 'next', model: 'sonnet', attachments: [] },
  } satisfies InternalSubmit)

  it("a routine's question goes to its creator while an active person; the admins see it, but no chat", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await routineChat('c-rt-1', 'm_creator1', 'active')
    const a = await ask(h, 'c-rt-1', { question: 'Reorder?', options: OPTIONS }, { submit: routineSubmit(h, 'c-rt-1') })
    const r = await row(qid(a.turnId))
    expect({ asked_of: r.asked_of, asked_as: r.asked_as }).toEqual({ asked_of: 'm_creator1', asked_as: 'creator' })
    expect(toQuestion(r).chatId).toBeNull()
    expect(await lines('question.asked', r.id)).toEqual([{ questionId: r.id, askedOf: 'creator', options: 2 }])
  }))

  it('a removed creator: every admin, the first answer wins, a member is refused, and a second admin gets the first answer', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await routineChat('c-rt-2', 'm_creator2', 'removed')
    const a = await ask(h, 'c-rt-2', { question: 'Reorder?', options: OPTIONS }, { submit: routineSubmit(h, 'c-rt-2') })
    const id = qid(a.turnId)
    expect(await row(id)).toMatchObject({ asked_of: 'admins', asked_as: 'admins' })
    expect(await notices(id)).toEqual([{ id: `qw_${id}`, audience: 'admins', audience_member_id: null, template: 'question_waiting', body: null, waiting: 1 }])
    for (const m of ['m_adm1', 'm_adm2']) await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, created_at_ms) VALUES (?, 'person', 'admin', 'active', 0)").bind(m).run()
    const agent = agentOf(h)
    expect(await answerQuestion(store, agent, { id, answer: { choice: 'No' }, viewer: { memberId: OTHER, role: 'member' }, at: at(h, OTHER) })).toEqual({ refused: 'not_found' })
    expect((await openQuestions(store, agent, { memberId: OTHER, role: 'member' }, h.clock.now))).toEqual([])
    expect((await openQuestions(store, agent, { memberId: 'm_adm1', role: 'admin' }, h.clock.now)).map(r => r.id)).toEqual([id])
    const [x, y] = await Promise.all([
      answerQuestion(store, agent, { id, answer: { choice: 'Yes' }, viewer: { memberId: 'm_adm1', role: 'admin' }, at: at(h, 'm_adm1') }),
      answerQuestion(store, agent, { id, answer: { choice: 'No' }, viewer: { memberId: 'm_adm2', role: 'admin' }, at: at(h, 'm_adm2') }),
    ])
    const won = [x, y].filter(o => 'ok' in o)
    expect(won).toHaveLength(1)
    expect([x, y].filter(o => 'refused' in o && o.refused === 'conflict')).toHaveLength(1)
    expect(resumes(h, id)).toBe(1)
    expect(await lines('question.answered', id)).toHaveLength(1)
    // Answered by one admin, it waits on none: read in every admin's bell.
    for (const m of ['m_adm1', 'm_adm2']) expect(await bellOf(id, m, true)).toEqual({ unread: 0, waiting: 0 })
  }))

  it("own words go only into the answerer's own chat: refused on a question asked of every Admin, taken from a routine's creator", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, created_at_ms) VALUES ('m_adm1', 'person', 'admin', 'active', 0)").run()
    const admin = { memberId: 'm_adm1', role: 'admin' as const }
    const agent = agentOf(h)
    const words = 'Ask Dana first, she is on 555 0101'
    /** Every row of the chat's object (its turns, tool calls and steps) and the question's D1 row, as text. */
    const stored = async (id: string) => [
      ...h.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 4) <> '_cf_'").toArray().map(t => JSON.stringify(h.sql.exec(`SELECT * FROM "${t.name}"`).toArray())),
      JSON.stringify(await row(id)), JSON.stringify(await lines('question.answered', id)),
    ].join('\n')

    await routineChat('c-rt-words', 'm_creator3', 'removed')
    const one = qid((await ask(h, 'c-rt-words', { question: 'Reorder?', options: OPTIONS }, { submit: routineSubmit(h, 'c-rt-words') })).turnId)
    expect(await answerQuestion(store, agent, { id: one, answer: { text: words }, viewer: admin, at: at(h, 'm_adm1') })).toMatchObject({ refused: 'invalid' })
    await routineChat('c-rt-words-card', 'm_creator4', 'removed')
    const steps = [{ question: 'Reorder?', options: OPTIONS }, { question: 'From whom?', options: ['Usual supplier', 'The new one'] }]
    const card = qid((await ask(h, 'c-rt-words-card', { questions: steps }, { submit: routineSubmit(h, 'c-rt-words-card') })).turnId)
    expect(await answerQuestion(store, agent, { id: card, answer: { answers: [{ choice: 'Yes' }, { text: words }] }, viewer: admin, at: at(h, 'm_adm1') })).toMatchObject({ refused: 'invalid' })
    for (const id of [one, card]) {
      expect(await row(id)).toMatchObject({ asked_as: 'admins', state: 'open', answer: null })
      // The card is told, so it never offers the words the answer would be refused for.
      expect(toQuestion(await row(id)).optionsOnly).toBe(true)
      expect(resumes(h, id)).toBe(0)
      for (const part of [words, 'Dana', '555 0101']) expect(await stored(id)).not.toContain(part)
    }
    // An option still answers it, and resumes the routine.
    expect('ok' in (await answerQuestion(store, agent, { id: one, answer: { choice: 'No' }, viewer: admin, at: at(h, 'm_adm1') }))).toBe(true)
    expect(resumes(h, one)).toBe(1)

    // A routine's creator reads its run chat (mayReadRoutineTrace): their own words are theirs to put there.
    await routineChat('c-rt-words-mine', 'm_creator5', 'active')
    const mine = qid((await ask(h, 'c-rt-words-mine', { question: 'Reorder?', options: OPTIONS }, { submit: routineSubmit(h, 'c-rt-words-mine') })).turnId)
    expect(toQuestion(await row(mine)).optionsOnly).toBeUndefined()
    const out = await answerQuestion(store, agent, { id: mine, answer: { text: words }, viewer: { memberId: 'm_creator5', role: 'member' }, at: at(h, 'm_creator5') })
    expect('ok' in out && out.ok).toMatchObject({ asked_as: 'creator', state: 'answered', answer: words })
  }))

  it("a person's chat: the owner only; a choice that isn't an option is refused", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-own', MEMBER)
    const a = await ask(h, 'c-own', { question: 'Which?', options: OPTIONS })
    const id = qid(a.turnId)
    const agent = agentOf(h)
    expect(await answerQuestion(store, agent, { id, answer: { choice: 'Yes' }, viewer: { memberId: OTHER, role: 'admin' }, at: at(h, OTHER) })).toEqual({ refused: 'not_found' })
    expect(await answerQuestion(store, agent, { id, answer: { choice: 'Maybe' }, viewer: { memberId: MEMBER, role: 'member' }, at: at(h) })).toMatchObject({ refused: 'invalid' })
    expect((await openQuestions(store, agent, { memberId: OTHER, role: 'admin' }, h.clock.now))).toEqual([])
    expect(await bellOf(id, MEMBER)).toEqual({ unread: 1, waiting: 1 })
    const out = await answerQuestion(store, agent, { id, answer: { choice: 'No' }, viewer: { memberId: MEMBER, role: 'member' }, at: at(h) })
    expect('ok' in out && out.ok).toMatchObject({ state: 'answered', answer: 'No', answered_by: MEMBER, answered_at_ms: h.clock.now })
    expect(await lines('question.answered', id)).toEqual([{ questionId: id }])
    expect(resumes(h, id)).toBe(1)
    expect((await openQuestions(store, agent, { memberId: MEMBER, role: 'member' }, h.clock.now))).toEqual([])
    // Answered in the chat (or on Approvals: the same call), its bell notice is read and waits no more.
    expect(await bellOf(id, MEMBER)).toEqual({ unread: 0, waiting: 0 })
  }))
})

describe("own words (failure 4)", () => {
  it("the person's own words answer it: kept as typed, the same words again are the same answer, other words a conflict, words that are an option that option", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-own-words', MEMBER)
    const agent = agentOf(h)
    const me = { memberId: MEMBER, role: 'member' as const }
    const a = await ask(h, 'c-own-words', { question: 'Which?', options: OPTIONS })
    const id = qid(a.turnId)
    const words = 'Only the ones over $500,\nthe rest next week'
    const out = await answerQuestion(store, agent, { id, answer: { text: words }, viewer: me, at: at(h) })
    expect('ok' in out && out.ok).toMatchObject({ state: 'answered', answer: words, answered_by: MEMBER })
    expect(toQuestion(await row(id))).toMatchObject({ state: 'answered', answer: words })
    expect(await lines('question.answered', id)).toEqual([{ questionId: id }])
    expect('ok' in (await answerQuestion(store, agent, { id, answer: { text: words }, viewer: me, at: at(h) }))).toBe(true)
    expect(await answerQuestion(store, agent, { id, answer: { text: 'Something else' }, viewer: me, at: at(h) })).toMatchObject({ refused: 'conflict' })
    expect(await answerQuestion(store, agent, { id, answer: { choice: 'Yes' }, viewer: me, at: at(h) })).toMatchObject({ refused: 'conflict' })
    expect(resumes(h, id)).toBe(1)

    await d1Chat('c-own-words-2', MEMBER)
    const b = await ask(h, 'c-own-words-2', { question: 'Again?', options: OPTIONS })
    const typedOption = await answerQuestion(store, agent, { id: qid(b.turnId), answer: { text: 'No' }, viewer: me, at: at(h) })
    expect('ok' in typedOption && typedOption.ok).toMatchObject({ state: 'answered', answer: 'No' })
  }))

  it('a connect card takes only Connect or Not now: own words are refused and it stays open', () => inAgent(async h => {
    await d1Chat('c-own-connect', MEMBER)
    const id = 'q_ownWordsConnectAAAAAAA'
    await store.create({
      id, chatId: 'c-own-connect', turnId: 't_ownWordsConnectAAAAAAA', toolUseId: 'tu_connect', askedOf: MEMBER, askedAs: 'owner',
      question: 'Connect Klaviyo?', options: ['Connect', 'Not now'], createdAtMs: h.clock.now, expiresAtMs: h.clock.now + QUESTION_TTL_MS,
      connect: { kind: 'catalog', catalogKey: 'klaviyo' },
    }, at(h))
    expect(await answerQuestion(store, agentOf(h), { id, answer: { text: 'Maybe later' }, viewer: { memberId: MEMBER, role: 'member' }, at: at(h) })).toMatchObject({ refused: 'invalid' })
    expect((await row(id)).state).toBe('open')
  }))
})

describe('a card of several questions', () => {
  const STEPS = [
    { question: 'Which stores?', options: ['Every store', 'Online only'] },
    { question: 'How far ahead?', options: ['2 weeks', '4 weeks', '8 weeks'] },
    { question: 'Where should the plan go?', options: ['A sheet', 'A post'] },
  ]
  it('asked once with every question; answered only with one answer per question, in order, then resumed once', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-card', MEMBER)
    const agent = agentOf(h)
    const me = { memberId: MEMBER, role: 'member' as const }
    const a = await ask(h, 'c-card', { questions: STEPS })
    const id = qid(a.turnId)
    // The row keeps the first question as its own (the bell, the lists) and every question in order.
    expect(toQuestion(await row(id))).toMatchObject({ state: 'open', question: 'Which stores?', options: ['Every store', 'Online only'], steps: STEPS })
    // One answer, too few, too many, or a choice that isn't its question's option: refused, still open.
    for (const answer of [{ choice: 'Every store' }, { answers: [{ choice: 'Every store' }, { choice: '2 weeks' }] },
      { answers: [{ choice: 'Every store' }, { choice: '2 weeks' }, { choice: 'A sheet' }, { choice: 'A sheet' }] },
      { answers: [{ choice: 'Every store' }, { choice: 'A sheet' }, { choice: '2 weeks' }] }]) {
      expect(await answerQuestion(store, agent, { id, answer, viewer: me, at: at(h) })).toMatchObject({ refused: 'invalid' })
    }
    expect(resumes(h, id)).toBe(0)
    const given = { answers: [{ choice: 'Online only' }, { text: 'Six weeks,\nthen check' }, { choice: 'A post' }] }
    const out = await answerQuestion(store, agent, { id, answer: given, viewer: me, at: at(h) })
    expect('ok' in out && out.ok).toMatchObject({ state: 'answered', answer: 'Online only', answered_by: MEMBER })
    expect(toQuestion(await row(id))).toMatchObject({ state: 'answered', answer: 'Online only', answers: ['Online only', 'Six weeks,\nthen check', 'A post'] })
    // The same answers again are the same answer; any other is a conflict.
    expect('ok' in (await answerQuestion(store, agent, { id, answer: given, viewer: me, at: at(h) }))).toBe(true)
    expect(await answerQuestion(store, agent, { id, answer: { answers: [{ choice: 'Online only' }, { choice: '2 weeks' }, { choice: 'A post' }] }, viewer: me, at: at(h) })).toMatchObject({ refused: 'conflict' })
    expect(await lines('question.answered', id)).toEqual([{ questionId: id }])
    expect(resumes(h, id)).toBe(1)
  }))

  it("one question in `questions` is a plain question; a call made before cards (its own `question` and `options`) is too; six questions ask nothing", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    for (const [chat, input] of [['c-card-one', { questions: [STEPS[0]] }], ['c-card-old', STEPS[0]]] as const) {
      await d1Chat(chat, MEMBER)
      const q = toQuestion(await row(qid((await ask(h, chat, input)).turnId)))
      expect(q).toMatchObject({ question: 'Which stores?', options: ['Every store', 'Online only'] })
      expect(q.steps).toBeUndefined()
    }
    await d1Chat('c-card-six', MEMBER)
    const six = await ask(h, 'c-card-six', { questions: [...STEPS, ...STEPS] })
    expect(await store.get(qid(six.turnId))).toBeNull()
  }))
})

describe('expiry (failure 5)', () => {
  it('7 days on: expired, one closed notice, its line, and the turn resumes once to read that nobody answered', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-exp', MEMBER)
    const a = await ask(h, 'c-exp', { question: 'Which?', options: OPTIONS })
    const id = qid(a.turnId)
    await h.tick(QUESTION_TTL_MS - 2 * SEC)
    expect((await row(id)).state).toBe('open')
    // The bell row is written before the update that tells open bells to read it.
    const prepared = vi.spyOn(db, 'prepare')
    const updated = vi.spyOn(h.core, 'questionUpdated')
    await h.tick(2 * SEC)
    const noticeAt = prepared.mock.calls.findIndex(c => String(c[0]).includes('INSERT INTO notices'))
    expect(noticeAt).toBeGreaterThanOrEqual(0)
    expect(updated.mock.calls).toEqual([[`c-exp`, id, 'expired']])
    expect(prepared.mock.invocationCallOrder[noticeAt]).toBeLessThan(updated.mock.invocationCallOrder[0])
    prepared.mockRestore(); updated.mockRestore()
    const r: QuestionRow = await row(id)
    expect(r).toMatchObject({ state: 'expired', answer: null, ended_at_ms: h.clock.now })
    expect(await lines('question.expired', id)).toEqual([{ questionId: id }])
    expect((await notices(id)).map(x => x.id)).toEqual([`qw_${id}`, `qc_${id}`].sort())
    // Nobody answered, so nothing waits: the waiting notice is read, and "A question was closed" arrives unread.
    expect(await bellOf(id, MEMBER)).toEqual({ unread: 0, waiting: 0 })
    expect((await noticeReader({ db }).list({ id: MEMBER, admin: false })).rows.find(r => r.id === `qc_${id}`)?.unread).toBe(1)
    expect(resumes(h, id)).toBe(1)
    expect(waitingQuestionOf(h.sql, 'c-exp')).toBeNull()
    // An answer now: closed.
    expect(await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Yes' }, viewer: { memberId: MEMBER, role: 'member' }, at: at(h) })).toMatchObject({ refused: 'closed' })
  }))

  it('a question closed by the list, or by an answer that came too late, tells the open tabs once; one still waited on tells nobody', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    const { told, agent } = tellingAgent(h)
    const viewer = { memberId: MEMBER, role: 'member' as const }
    const asked = async (chatId: string) => { await d1Chat(chatId, viewer.memberId); return qid((await ask(h, chatId, { question: 'Which?', options: OPTIONS })).turnId) }
    // What earlier tests left open for this person is closed first.
    await openQuestions(store, agent, viewer, h.clock.now)
    told.n = 0
    const [listed, answered, waiting] = [await asked('c-tell-list'), await asked('c-tell-answer'), await asked('c-tell-waits')]
    h.core.resetSession('c-tell-answer', { kind: 'person', memberId: viewer.memberId })
    expect(await answerQuestion(store, agent, { id: answered, answer: { choice: 'Yes' }, viewer, at: at(h, viewer.memberId) })).toMatchObject({ refused: 'closed' })
    expect(told.n).toBe(1)
    h.core.resetSession('c-tell-list', { kind: 'person', memberId: viewer.memberId })
    expect((await openQuestions(store, agent, viewer, h.clock.now)).map(r => r.id)).toEqual([waiting])
    expect([told.n, (await row(listed)).state]).toEqual([2, 'closed'])
    // The tabs read the list again on the notice: that read closes nothing, so it tells nobody and never goes round.
    await openQuestions(store, agent, viewer, h.clock.now)
    expect(told.n).toBe(2)
  }))

  it('a question whose turn no longer waits (the chat reset) is withdrawn at its expiry: no expiry line, no notice, no resume', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-exp-reset', MEMBER)
    const a = await ask(h, 'c-exp-reset', { question: 'Which?', options: OPTIONS })
    const id = qid(a.turnId)
    expect(h.core.resetSession('c-exp-reset', { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    await h.tick(QUESTION_TTL_MS)
    expect(await row(id)).toMatchObject({ state: 'closed', answer: null })
    expect(await lines('question.expired', id)).toEqual([])
    expect((await notices(id)).map(x => x.id)).toEqual([`qw_${id}`])
    expect(resumes(h, id)).toBe(0)
  }))
})

describe('the product build asks (failure 7)', () => {
  it("the product build's hook (compose.ts) asks: the question, its waiting notice, its expiry, and the chat waits on it", () => inAgent(async h => {
    wireP6(h.core, env, { sql: h.sql })
    await d1Chat('c-on', MEMBER)
    const a = await ask(h, 'c-on', { question: 'Which?', options: OPTIONS })
    const id = qid(a.turnId)
    expect(await row(id)).toMatchObject({ chat_id: 'c-on', asked_of: MEMBER, asked_as: 'owner', state: 'open' })
    expect(await lines('question.asked', id)).toEqual([{ questionId: id, askedOf: 'owner', options: 2 }])
    expect((await notices(id)).map(x => x.id)).toEqual([`qw_${id}`])
    expect(waitingQuestionOf(h.sql, 'c-on')).toBe(id)
    expect(resumes(h, id)).toBe(0)
    expect(h.dueTasks().find(t => t.id === expiryTaskId(id))).toEqual({ id: expiryTaskId(id), due_at_ms: h.clock.now + QUESTION_TTL_MS })
  }))
})

describe('retries, the trash and many chats (failures 8 to 10)', () => {
  it("a resume that didn't land: the answer is kept, and the owner's next list resumes it (no 7-day block)", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-retry', MEMBER)
    const a = await ask(h, 'c-retry', { question: 'Which?', options: OPTIONS })
    const id = qid(a.turnId)
    const down: QuestionAgent = { waits: async ids => questionWaits(h.sql, ids), resume: async () => { throw new Error('unreachable') } }
    expect(await answerQuestion(store, down, { id, answer: { choice: 'Yes' }, viewer: { memberId: MEMBER, role: 'member' }, at: at(h) })).toMatchObject({ unavailable: { state: 'answered' } })
    expect(resumes(h, id)).toBe(0)
    // Another member's list never resumes someone else's answer.
    await openQuestions(store, agentOf(h), { memberId: OTHER, role: 'member' }, h.clock.now)
    expect(resumes(h, id)).toBe(0)
    expect(await openQuestions(store, agentOf(h), { memberId: MEMBER, role: 'member' }, h.clock.now)).toEqual([])
    expect(resumes(h, id)).toBe(1)
    expect((await row(id)).delivered_at_ms).toBe(h.clock.now)
  }))

  it('a chat in the trash: not listed, an answer is refused with no line and nothing resumed; a restore brings it back', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-trash-q', MEMBER)
    const a = await ask(h, 'c-trash-q', { question: 'Which?', options: OPTIONS })
    const id = qid(a.turnId)
    const me = { memberId: MEMBER, role: 'member' as const }
    await d1Chat('c-trash-q', MEMBER, h.clock.now)
    expect(await openQuestions(store, agentOf(h), me, h.clock.now)).toEqual([])
    expect(await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Yes' }, viewer: me, at: at(h) })).toEqual({ refused: 'not_found' })
    expect(await lines('question.answered', id)).toEqual([])
    expect(resumes(h, id)).toBe(0)
    expect((await row(id)).state).toBe('open')
    await d1Chat('c-trash-q', MEMBER, null)
    expect((await openQuestions(store, agentOf(h), me, h.clock.now)).map(r => r.id)).toEqual([id])
    expect('ok' in (await answerQuestion(store, agentOf(h), { id, answer: { choice: 'No' }, viewer: me, at: at(h) }))).toBe(true)
    expect(resumes(h, id)).toBe(1)
  }))

  it('a chat in the trash at the expiry: withdrawn, no expiry line, no closed notice; the wait is given up', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-trash-exp', MEMBER)
    const a = await ask(h, 'c-trash-exp', { question: 'Which?', options: OPTIONS })
    const id = qid(a.turnId)
    await d1Chat('c-trash-exp', MEMBER, h.clock.now)
    await h.tick(QUESTION_TTL_MS)
    expect(await row(id)).toMatchObject({ state: 'closed', answer: null })
    expect(await lines('question.expired', id)).toEqual([])
    expect((await notices(id)).map(x => x.id)).toEqual([`qw_${id}`])
    expect(waitingQuestionOf(h.sql, 'c-trash-exp')).toBeNull()
    expect(resumes(h, id)).toBe(0)
  }))

  it(`101 chats with open questions: the object is asked about at most ${WAITS_BATCH} at a time, and every one is answered`, async () => {
    const rows = Array.from({ length: 101 }, (_, i) => ({ id: `q_${String(i).padStart(22, '0')}`, chat_id: `c-many-${i}` }) as QuestionRow)
    const fake = {
      openFor: async () => rows, undeliveredBy: async () => [], withdraw: async () => { throw new Error('nothing to withdraw') },
    } as unknown as Parameters<typeof openQuestions>[0]
    const asked: number[] = []
    const agent: QuestionAgent = {
      waits: async ids => { asked.push(ids.length); return questionWaitsLike(ids) },
      resume: async () => { throw new Error('no resume') },
    }
    const questionWaitsLike = (ids: string[]) => {
      if (ids.length > 100) throw new Error('questionWaits: 1 to 100 chat ids')
      return Object.fromEntries(ids.map(c => [c, rows.find(r => r.chat_id === c)!.id]))
    }
    expect((await openQuestions(fake, agent, { memberId: MEMBER, role: 'member' }, 0)).map(r => r.id)).toEqual(rows.map(r => r.id))
    expect(asked).toEqual([100, 1])
  })
})

describe("a question's resume always runs before a turn queued behind the asking turn (review round 2)", () => {
  const Q_EVENT = (tu: string): RunEventBody => ({ type: 'deferred', toolUseId: tu, toolName: 'mcp__inhouse__question_ask', input: { question: 'Which?', options: OPTIONS } })
  const cp = { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }

  it('answered while the asking turn is ending (before its released): the resume is claimed first, not the turn queued earlier', () => inAgent(async h => {
    await d1Chat('c-race-a', MEMBER)
    const p = ok(await h.submit('c-race-a', 'key-race-p1'))
    await settle()
    const q = ok(await h.submit('c-race-a', 'key-race-q1'))
    // The events one by one: the deferral and its checkpoint (the chat waits), the turn's end, and no `released` yet.
    h.push(p.turnId, ev.started(), Q_EVENT('tu_race_a'), ev.checkpoint(2, 'u2', 1), ev.success())
    await settle()
    expect(waitingQuestionOf(h.sql, 'c-race-a')).toBe(qid(p.turnId))
    const r = ok(await h.core.resumeDeferred('c-race-a', 'allow', qid(p.turnId)))
    await settle()
    expect(h.turn(r.turnId).state).toBe('queued')
    h.push(p.turnId, ev.released(cp))
    await settle()
    expect(['starting', 'live']).toContain(h.turn(r.turnId).state)
    expect(h.turn(q.turnId).state).toBe('queued')
  }))

  /** A follow-up queued while the asking turn runs, then the question asked and its turn released with no answer yet. */
  const asksWithOneQueued = async (h: Harness, chatId: string, key: string) => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat(chatId, MEMBER)
    const p = ok(await h.submit(chatId, `key-${key}-p`))
    await settle()
    const q = ok(await h.submit(chatId, `key-${key}-q`))
    h.push(p.turnId, ev.started(), Q_EVENT(`tu_${key}`), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released(cp))
    await settle()
    await h.tick(SEC)
    expect(waitingQuestionOf(h.sql, chatId)).toBe(qid(p.turnId))
    return { p, q }
  }

  it('a turn queued behind the asking turn waits for the answer: never cancelled, still there after a restart, and it runs after the resume', () => inAgent(async h0 => {
    const { p, q } = await asksWithOneQueued(h0, 'c-hold-a', 'holda')
    expect(h0.turn(q.turnId).state).toBe('queued')
    const h = h0.restart()
    await h.tick(10 * 60 * SEC)
    expect(h.turn(q.turnId).state).toBe('queued')
    expect(h.events(p.runId).filter(e => e.type === 'turn.cancelled' || e.type === 'run.finished')).toEqual([])
    // The asking turn's end says the chat waits, so an open tab shows a wait for an answer, not work.
    expect(h.events(p.runId).find(e => e.type === 'turn.finished')).toMatchObject({ turnId: p.turnId, outcome: 'done', waits: true })
    const r = ok(await h.core.resumeDeferred('c-hold-a', 'allow', qid(p.turnId)))
    await settle()
    expect(h.turn(r.turnId).state).toBe('live')
    expect(h.turn(q.turnId).state).toBe('queued')
    h.push(r.turnId, ...fullAnswer('resumed', 4))
    await settle()
    expect(h.turn(q.turnId).state).toBe('live')
    expect(h.events(p.runId).filter(e => e.type === 'turn.finished').at(-1)).not.toHaveProperty('waits')
  }))

  it('the answer waiting for a free runner still goes before the turn queued behind', () => inAgent(async h => {
    const { p, q } = await asksWithOneQueued(h, 'c-hold-e', 'holde')
    h.pool.placeAnswer = { refused: 'pool_full' }
    const r = ok(await h.core.resumeDeferred('c-hold-e', 'allow', qid(p.turnId)))
    await settle()
    await h.tick(10 * 60 * SEC)
    expect([h.turn(r.turnId).state, h.turn(q.turnId).state]).toEqual(['queued', 'queued'])
    h.pool.placeAnswer = { admitted: 'runner-0' }
    await h.tick(60 * SEC)
    expect([h.turn(r.turnId).state, h.turn(q.turnId).state]).toEqual(['live', 'queued'])
  }))

  it('a queue filled behind questions never blocks their answers: ten in one task, twenty for the person', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    const asked: { chatId: string; p: string; first: string }[] = []
    for (const chatId of ['c-fill-a', 'c-fill-b']) {
      await d1Chat(chatId, MEMBER)
      const p = ok(await h.submit(chatId, `key-${chatId}`))
      await settle()
      const behind: string[] = []
      for (let i = 0; i < 10; i++) behind.push(ok(await h.submit(chatId, `key-${chatId}-${i}`)).turnId)
      h.push(p.turnId, ev.started(), Q_EVENT(`tu_${chatId}`), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released(cp))
      await settle()
      asked.push({ chatId, p: p.turnId, first: behind[0] })
    }
    for (const { chatId, p, first } of asked) {
      const r = ok(await h.core.resumeDeferred(chatId, 'allow', qid(p)))
      await settle()
      expect(h.turn(r.turnId).state).toBe('live')
      h.push(r.turnId, ...fullAnswer('resumed', 4))
      await settle()
      expect(h.turn(first).state).toBe('live')
    }
  }))

  it('a message sent after the answer, while its turn waits for a runner, queues behind it, a now one too', () => inAgent(async h => {
    const { p, q } = await asksWithOneQueued(h, 'c-hold-f', 'holdf')
    h.pool.placeAnswer = { queued: true }
    const r = ok(await h.core.resumeDeferred('c-hold-f', 'allow', qid(p.turnId)))
    await settle()
    expect(h.turn(r.turnId)).toMatchObject({ state: 'starting', pool_queued: 1 })
    const plain = ok(await h.submit('c-hold-f', 'key-holdf-plain'))
    const now = ok(await h.submit('c-hold-f', 'key-holdf-now', { priority: 'now' }))
    expect([plain.position, now.position]).toEqual(['queued', 'queued'])
    expect(h.turn(r.turnId)).toMatchObject({ state: 'starting', pool_queued: 1, outcome: null })
    h.pool.placeAnswer = { admitted: 'runner-0' }
    await h.core.retryPlacement(r.turnId)
    await settle()
    for (const id of [r.turnId, now.turnId, q.turnId, plain.turnId]) {
      expect(h.turn(id).state).toBe('live')
      h.push(id, ...fullAnswer('ok', 4))
      await settle()
    }
  }))

  it('nobody answers: the turn queued behind runs once the expired question has closed', () => inAgent(async h => {
    const { p, q } = await asksWithOneQueued(h, 'c-hold-b', 'holdb')
    await h.tick(QUESTION_TTL_MS)
    expect((await row(qid(p.turnId))).state).toBe('expired')
    const closing = h.turns().find(t => t.client_key === `resume_${qid(p.turnId)}`)!
    expect(closing.state).toBe('live')
    h.push(closing.turn_id, ...fullAnswer('closed', 4))
    await settle()
    expect(h.turn(q.turnId).state).toBe('live')
  }))

  it('the resume is refused for good: the wait is given up and the turn queued behind runs in a fresh session', () => inAgent(async h => {
    const { p, q } = await asksWithOneQueued(h, 'c-hold-c', 'holdc')
    h.sql.exec("UPDATE chat_state SET provider = 'other' WHERE chat_id = 'c-hold-c'")
    expect(await h.core.resumeDeferred('c-hold-c', 'allow', qid(p.turnId))).toEqual({ refused: { code: 'conflict', reason: 'provider_changed' } })
    await settle()
    expect(h.turn(q.turnId).state).toBe('live')
  }))

  it('a chat in the trash when its question closes: the turn queued behind is cancelled with it, never run there', () => inAgent(async h => {
    const { p, q } = await asksWithOneQueued(h, 'c-hold-d', 'holdd')
    await d1Chat('c-hold-d', MEMBER, h.clock.now)
    expect(await h.core.resumeDeferred('c-hold-d', 'deny', qid(p.turnId))).toEqual({ refused: { code: 'not_found' } })
    await settle()
    expect(h.turn(q.turnId)).toMatchObject({ state: 'cancelled', cancel_why: 'deleted' })
    expect(h.events(p.runId).at(-1)).toMatchObject({ type: 'run.finished' })
  }))
})

describe('expiry in a trashed chat survives a transient failure (review round 2)', () => {
  it("the resume's D1 read throws once: the retry still gives the wait up and withdraws the question", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-trash-flaky', MEMBER)
    const a = await ask(h, 'c-trash-flaky', { question: 'Which?', options: OPTIONS })
    const id = qid(a.turnId)
    await d1Chat('c-trash-flaky', MEMBER, h.clock.now)
    // The resume's chat read (core.ts `chatGone`) fails once, at the expiry.
    const down = Promise.reject(new Error('D1 down'))
    down.catch(() => {})
    h.chatCheck.gate = down
    await h.tick(QUESTION_TTL_MS)
    h.chatCheck.gate = null
    // The task's retry (the scheduler's backoff).
    await h.tick(10 * 60 * SEC)
    expect(await row(id)).toMatchObject({ state: 'closed', answer: null })
    expect(waitingQuestionOf(h.sql, 'c-trash-flaky')).toBeNull()
    expect(await lines('question.expired', id)).toEqual([])
    expect(resumes(h, id)).toBe(0)
  }))
})
