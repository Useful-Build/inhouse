// Delete from chat (`library_delete`), on the real turn engine, D1 and R2: the deferral makes the card, the person
// answers it through the questions flow, and the call that runs again on the resume deletes. (The tool's own cases are
// in mcp/tools/library/delete.test.ts.) Ways it could fail, written first:
//  1. the card doesn't hold the files as the Library lists them (a name, type, size or revision is off), shows the
//     revisions to the browser, or isn't asked of the chat's own person;
//  2. a card is made for a file that isn't a live Library file (deleted, a chat's attachment, unknown), for an input the
//     tool would refuse, or in a routine's chat; or the chat is left waiting on a card nobody can see;
//  3. a file is deleted before the person's Delete: when the card is made, while it is open, on Keep, on own words, or
//     at its expiry;
//  4. the person's Delete doesn't resume the turn, or the resumed call deletes other files than the card's;
//  5. Delete, then Stop (or an interrupt, or a job's Cancel) before the call's delete: the call, or the chat's next
//     message, deletes the files all the same; the same when a later turn had picked the call up;
//     or a Delete chosen after an earlier Stop of the task is refused.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { RunEventBody } from '../../shared/protocol/index.ts'
import type { SendTurnResult } from '../../shared/contract/runs.ts'
import { QuestionSchema } from '../../shared/contract/questions.ts'
import { openStores } from '../db/stores.ts'
import type { Refusal } from '../do/brand-agent/ports.ts'
import { TOOL_HANDLERS } from '../mcp/tools/index.ts'
import type { ToolResult } from '../mcp/server/tool.ts'
import { SEC, d1Chat, ev, inAgent, settle } from '../testing/brand-agent/core-harness.ts'
import type { Harness } from '../testing/brand-agent/core-harness.ts'
import { wireJobs } from '../testing/brand-agent/job-kit.ts'
import { asked, asksOf, cp, jobResultTurn, liveTurn, maxTurns, results, stopped } from '../testing/brand-agent/stop-kit.ts'
import { ASKER, world } from '../outbox/test-support.ts'
import { questionWaits, waitingQuestionOf } from './agent.ts'
import { questionOnDeferred } from './ask.ts'
import { answerQuestion } from './flow.ts'
import type { QuestionAgent } from './flow.ts'
import { DELETE_OPTIONS, LIBRARY_DELETE_TOOL, deleteQuestion } from './library-delete.ts'
import { questionStore } from './store.ts'
import { QUESTION_TTL_MS, libraryDeleteOf, toQuestion } from './types.ts'

const db = env.DB
const bucket = env.FILES
const store = questionStore({ db })
const library = openStores(env).library
const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}
const qid = (turnId: string) => `q_${turnId.slice(2)}`
const resumes = (h: Harness, id: string) => h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM turns WHERE client_key = ?', `resume_${id}`).one().n
const agentOf = (h: Harness): QuestionAgent => ({ waits: async ids => questionWaits(h.sql, ids), resume: (c, q) => h.core.resumeDeferred(c, 'allow', q) })
const at = (h: Harness, actorId: string) => ({ actorId, requestId: `req-${crypto.randomUUID()}`, nowMs: h.clock.now })

beforeAll(async () => {
  for (const [id, role] of [['m_dother', 'member'], ['m_dadmin', 'admin']]) {
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, created_at_ms) VALUES (?, 'person', ?, 'active', 0)").bind(id, role).run()
  }
})

let n = 0
/** A team upload through the Library's own store (route 63's). */
async function upload(by: string, name: string, body: string): Promise<string> {
  await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, created_at_ms) VALUES (?, 'person', 'member', 'active', 0)").bind(by).run()
  const bytes = new TextEncoder().encode(body)
  const request = new Request('https://brand.example.test/u', { method: 'POST', headers: { 'Content-Length': String(bytes.length) }, body: bytes })
  const saved = await library.upload({ name, request, sha256: undefined, at: { actorId: by, requestId: `req-${crypto.randomUUID()}`, nowMs: 10 + ++n } })
  if (!('ok' in saved)) throw new Error(saved.refused)
  return saved.ok.id
}
/** A person's message in `chatId` whose run defers `library_delete` with `input`; the hook runs. Returns the asking turn. */
async function askDelete(h: Harness, chatId: string, owner: string, input: unknown, toolUseId = 'tu_delete') {
  const a = ok(await h.submit(chatId, `key-d-${String(++n).padStart(6, '0')}`, { member: owner }))
  await settle()
  const deferred: RunEventBody = { type: 'deferred', toolUseId, toolName: LIBRARY_DELETE_TOOL, input }
  h.push(a.turnId, ev.started(), deferred, ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
  await h.tick(SEC)
  return a
}
/** The resume the deferral took for a card it didn't show, played to its end. */
async function finishResume(h: Harness, id: string) {
  const r = h.turns().find(t => t.client_key === `resume_${id}`)!
  h.push(r.turn_id, ev.started(), ev.text('no card'), ev.checkpoint(3, 'u3', 2), ev.success(), ev.released({ mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 }))
  await settle()
}
/** The call the SDK runs again on the resume: the same tool-use id, in the chat's newest turn, as the chat's person. */
function rerun(h: Harness, chatId: string, owner: string, fileIds: string[], toolUseId = 'tu_delete'): Promise<ToolResult> {
  const tool = TOOL_HANDLERS.get('library_delete')!
  return tool.call(tool.input.parse({ file_ids: fileIds }), {
    memberId: owner, chatId, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: h.turns().findLast(t => t.chat_id === chatId)!.turn_id, nowMs: h.clock.now, requestId: `req-${crypto.randomUUID()}`, toolUseId,
  }, { db, bucket, answerStands: async (scope, questionId) => h.core.answerStands(scope.turnId, questionId) })
}
const live = async (ids: string[]) => (await Promise.all(ids.map(id => library.live(id)))).flatMap(r => (r ? [r.id] : []))

describe('the card', () => {
  it("a Member's own chat: one card listing the files as the Library has them, Delete and Keep, nothing deleted by asking", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-del-card', 'm_dmember')
    const a1 = await upload('m_dother', 'Old price list (1).csv', 'sku,price\nA,1\n')
    const a2 = await upload('m_dmember', '<img src=x onerror=alert(1)>.md', '# x\n')
    const a = await askDelete(h, 'c-del-card', 'm_dmember', { file_ids: [a1, a2] })
    const row = (await store.get(qid(a.turnId)))!
    expect(row).toMatchObject({ asked_of: 'm_dmember', asked_as: 'owner', question: 'Delete these 2 files from the Library?', options_json: JSON.stringify(DELETE_OPTIONS), state: 'open', connect_json: null })
    expect(deleteQuestion(1)).toBe('Delete this file from the Library?')
    expect(libraryDeleteOf(row)).toEqual({
      files: [{ id: a1, name: 'Old price list (1).csv', type: 'CSV', size: '14 B', rev: 1 }, { id: a2, name: '<img src=x onerror=alert(1)>.md', type: 'MD', size: '4 B', rev: 1 }],
    })
    // What the browser gets: the names as plain text in their own field, and no revision.
    const shown = toQuestion(row)
    expect(QuestionSchema.parse(shown)).toEqual(shown)
    expect(shown).toMatchObject({ chatId: 'c-del-card', options: ['Delete', 'Keep'] })
    expect(shown.libraryDelete).toEqual({ files: [{ id: a1, name: 'Old price list (1).csv', type: 'CSV', size: '14 B' }, { id: a2, name: '<img src=x onerror=alert(1)>.md', type: 'MD', size: '4 B' }] })
    expect(shown.connect).toBeUndefined()
    expect(waitingQuestionOf(h.sql, 'c-del-card')).toBe(row.id)
    expect(resumes(h, row.id)).toBe(0)
    expect(await live([a1, a2])).toEqual([a1, a2])
  }))
})

describe('the hook run again', () => {
  it('after its card was stored, with a listed file deleted since: the card still waits, nothing is let run', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-del-retry', 'm_dmember')
    const f = await upload('m_dmember', 'retry keeps the card.csv', 'k,1\n')
    const a = await askDelete(h, 'c-del-retry', 'm_dmember', { file_ids: [f] }, 'tu_retry')
    const id = qid(a.turnId)
    // A teammate deletes the file on the Library page while the card waits; then the hook is retried.
    expect(await library.delete([{ id: f, ifRev: 1 }], at(h, 'm_dother'))).toHaveProperty('ok')
    await questionOnDeferred({ questionId: id, chatId: 'c-del-retry', turnId: a.turnId, runId: a.runId, ownerId: 'm_dmember', toolUseId: 'tu_retry', toolName: LIBRARY_DELETE_TOOL, input: { file_ids: [f] } },
      { env, nowMs: h.clock.now, sql: h.sql, scheduler: h.sched, agent: h.core, resumeDeferred: () => { throw new Error('the waiting card was let run') } } as never)
    expect(await store.get(id)).toMatchObject({ state: 'open' })
    expect(waitingQuestionOf(h.sql, 'c-del-retry')).toBe(id)
    expect(resumes(h, id)).toBe(0)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM questions WHERE chat_id = ?').bind('c-del-retry').first<number>('n')).toBe(1)
    // Their Delete then deletes nothing more: the file changed since the card was made, and the agent is told.
    expect(await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Delete' }, viewer: { memberId: 'm_dmember', role: 'member' }, at: at(h, 'm_dmember') })).toHaveProperty('ok')
    const r = await rerun(h, 'c-del-retry', 'm_dmember', [f], 'tu_retry')
    expect(r.structuredContent?.error).toBe('changed')
  }))
})

describe('no card', () => {
  it('a file that is not a live Library file, or an input the tool would refuse: no card, and the call runs again at once to say why', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-del-none', 'm_dmember2')
    const good = await upload('m_dmember2', 'keep me.csv', 'k,1\n')
    const gone = await upload('m_dmember2', 'gone already.csv', 'g,1\n')
    expect(await library.delete([{ id: gone, ifRev: 1 }], at(h, 'm_dmember2'))).toHaveProperty('ok')
    const unknown = `f_${'Z'.repeat(22)}`
    for (const input of [
      { file_ids: [good, gone] }, { file_ids: [unknown] }, { file_ids: [good, good] }, { file_ids: [] }, { file_ids: ['not-an-id'] },
      { file_ids: Array.from({ length: 26 }, (_, i) => `f_${String(i).padStart(22, 'A')}`) }, { file_ids: [good], confirmed: true }, {},
    ]) {
      const a = await askDelete(h, 'c-del-none', 'm_dmember2', input)
      expect(await store.get(qid(a.turnId)), JSON.stringify(input).slice(0, 60)).toBeNull()
      expect(resumes(h, qid(a.turnId))).toBe(1)
      expect(waitingQuestionOf(h.sql, 'c-del-none')).toBeNull()
      await finishResume(h, qid(a.turnId))
    }
    // The call that runs again names the file that isn't there, and deletes nothing.
    const said = await rerun(h, 'c-del-none', 'm_dmember2', [good, gone])
    expect(said.structuredContent).toMatchObject({ error: 'not_found' })
    expect(said.content[0]!.text).toContain(`"${gone}" isn't a file in the Library now`)
    expect(await live([good])).toEqual([good])
  }))

  it("a routine's chat: no card, whoever made the routine", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-del-routine', 'm_dmember3')
    const f = await upload('m_dmember3', 'routine wants this gone.csv', 'r,1\n')
    const turn = ok(await h.submit('c-del-routine', 'key-d-routine', { member: 'm_dmember3' }))
    await settle()
    // A routine's chat is owned by the system member: the same deferral, read directly.
    const resumed: string[] = []
    await questionOnDeferred({ questionId: 'q_RoutineDeleteRoutine01', chatId: 'c-del-routine', turnId: turn.turnId, runId: turn.runId, ownerId: 'm_system', toolUseId: 'tu_r', toolName: LIBRARY_DELETE_TOOL, input: { file_ids: [f] } },
      { env, nowMs: h.clock.now, sql: h.sql, scheduler: h.sched, agent: h.core, resumeDeferred: async (_c: string, d: string, q: string) => { resumed.push(`${d}:${q}`); return { refused: { code: 'not_found' } } } } as never)
    expect(resumed).toEqual(['deny:q_RoutineDeleteRoutine01'])
    expect(await store.get('q_RoutineDeleteRoutine01')).toBeNull()
    expect(await live([f])).toEqual([f])
  }))
})

describe("the person's answer", () => {
  it('own words are refused and the card stays open; Delete resumes the turn once, and the call run again deletes the listed files', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-del-yes', 'm_dmember4')
    const ids = [await upload('m_dother', 'q3 report.csv', 'a,1\n'), await upload('m_dmember4', 'q3 report copy.csv', 'a,1\n')]
    const other = await upload('m_dmember4', 'q4 report.csv', 'b,1\n')
    const a = await askDelete(h, 'c-del-yes', 'm_dmember4', { file_ids: ids })
    const id = qid(a.turnId)
    const viewer = { memberId: 'm_dmember4', role: 'member' as const }
    // While it waits, the call (were it run) deletes nothing.
    expect((await rerun(h, 'c-del-yes', 'm_dmember4', ids)).structuredContent).toMatchObject({ error: 'not_answered' })
    expect(await answerQuestion(store, agentOf(h), { id, answer: { text: 'Yes, delete them all' }, viewer, at: at(h, 'm_dmember4') })).toMatchObject({ refused: 'invalid' })
    expect(await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Delete everything' }, viewer, at: at(h, 'm_dmember4') })).toMatchObject({ refused: 'invalid' })
    // Someone the card wasn't asked of can't answer it, an Admin included (a chat is its person's own).
    expect(await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Delete' }, viewer: { memberId: 'm_dadmin', role: 'admin' }, at: at(h, 'm_dadmin') })).toEqual({ refused: 'not_found' })
    expect((await store.get(id))!.state).toBe('open')
    expect(await live([...ids, other])).toEqual([...ids, other])

    expect(await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Delete' }, viewer, at: at(h, 'm_dmember4') })).toMatchObject({ ok: { state: 'answered', answer: 'Delete', answered_by: 'm_dmember4' } })
    expect(resumes(h, id)).toBe(1)
    // The answer alone deletes nothing: the delete is the resumed call's.
    expect(await live([...ids, other])).toEqual([...ids, other])
    const done = await rerun(h, 'c-del-yes', 'm_dmember4', ids)
    expect(done.isError).toBeUndefined()
    expect(done.structuredContent).toMatchObject({ question_id: id, answer: 'Delete', deleted: [{ file_id: ids[0], name: 'q3 report.csv' }, { file_id: ids[1], name: 'q3 report copy.csv' }] })
    expect(await live([...ids, other])).toEqual([other])
  }))

  /** A long job's step, or the person's own message, asks to delete one file; the person says Delete. */
  async function deleteChosen(h: Harness, chat: string, owner: string, o: { job?: boolean; place?: Harness['pool']['placeAnswer'] } = {}) {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat(chat, owner)
    const ids = [await upload(owner, `${chat}.csv`, 's,1\n')]
    const input = { file_ids: ids }
    let asking: string
    if (o.job === true) {
      wireJobs(h)
      const root = ok(await h.submit(chat, `key-${chat}`, { member: owner }))
      await settle()
      h.push(root.turnId, ...maxTurns(1))
      await settle()
      await h.tick(0)
      asking = h.turns().find(t => t.chat_id === chat && t.state === 'live')!.turn_id
      h.push(asking, ev.started(), { type: 'deferred', toolUseId: 'tu_delete', toolName: LIBRARY_DELETE_TOOL, input }, ev.checkpoint(2, 'u2', 1), ev.success(), ev.released(cp(2)))
      await h.tick(SEC)
    } else asking = (await askDelete(h, chat, owner, input)).turnId
    if (o.place !== undefined) h.pool.placeAnswer = o.place
    const id = qid(asking)
    expect(await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Delete' }, viewer: { memberId: owner, role: 'member' }, at: at(h, owner) })).toMatchObject({ ok: { state: 'answered', answer: 'Delete' } })
    await settle()
    h.pool.placeAnswer = { admitted: 'runner-0' }
    return { ids, resumed: h.turns().find(t => t.client_key === `resume_${id}`)!, by: { kind: 'person' as const, memberId: owner } }
  }

  it.each([
    { how: 'Stop', at: 'queued' }, { how: 'Stop', at: 'live' }, { how: 'Stop', at: 'started' }, { how: 'Cancel', at: 'live' }, { how: 'Cancel', at: 'started' },
  ] as const)('Delete, then $how with its turn $at and the call not run: the next message deletes nothing', ({ how, at: when }) => inAgent(async h => {
    const [chat, owner] = [`c-del-${how}-${when}`, 'm_dmember7']
    const { ids, resumed, by } = await deleteChosen(h, chat, owner, { job: how === 'Cancel', ...(when === 'queued' ? { place: { refused: 'pool_full' as const } } : {}) })
    expect(resumed.state).toBe(when === 'queued' ? 'queued' : 'live')
    if (when === 'started') h.push(resumed.turn_id, ev.started(), { type: 'sdk', truncated: false, message: { type: 'system', subtype: 'init' } })
    if (how === 'Stop') expect(h.core.stop(resumed.turn_id, by)).toEqual({ ok: true })
    else h.core.cancelJob(resumed.job_id!, by)
    if (when !== 'queued') h.push(resumed.turn_id, when === 'started' ? ev.released(cp(2)) : ev.released(null, false))
    const next = ok(await h.submit(chat, `key-d-after-${how}-${when}`, { member: owner }))
    await settle()
    expect(h.turn(next.turnId).state).toBe('live')
    // As the CLI does: a session that ends in a deferred call runs that call again before it reads the message.
    expect((JSON.parse(h.turn(next.turnId).start_json!) as { expect: unknown }).expect).toBeNull()
    // And were it run again all the same, the person's Stop still wins.
    expect((await rerun(h, chat, owner, ids)).structuredContent).toMatchObject({ error: 'stopped' })
    expect(await live(ids)).toEqual(ids)
  }))

  it.each([
    { how: 'Stop', job: false, mcp: 'closed' }, { how: 'an interrupt', job: false, mcp: 'open' }, { how: 'Cancel', job: true, mcp: 'closed' },
  ] as const)('Delete, then $how as the call runs: a call already past its token check deletes nothing', ({ how, job, mcp }) => inAgent(async h => {
    const [chat, owner] = [`c-del-race-${mcp}-${job}`, 'm_dmember8']
    const { ids, resumed, by } = await deleteChosen(h, chat, owner, { job })
    h.push(resumed.turn_id, ev.started())
    const hash = h.sql.exec<{ token_hash: string }>('SELECT token_hash FROM run_tokens WHERE turn_id = ?', resumed.turn_id).one().token_hash
    expect(h.core.checkRunToken(hash, 'mcp')).not.toHaveProperty('refused')
    if (how === 'Stop') h.core.stop(resumed.turn_id, by)
    else if (how === 'an interrupt') h.core.interrupt(resumed.turn_id, by)
    else h.core.cancelJob(resumed.job_id!, by)
    // A new call is refused at its token check after a Stop or a Cancel; an interrupt leaves the route open.
    if (mcp === 'closed') expect(h.core.checkRunToken(hash, 'mcp')).toEqual({ refused: 'closed' })
    else expect(h.core.checkRunToken(hash, 'mcp')).not.toHaveProperty('refused')
    expect((await rerun(h, chat, owner, ids)).structuredContent).toMatchObject({ error: 'stopped' })
    expect(await live(ids)).toEqual(ids)
  }))

  /** A turn that ends with the session where it was: the call that asked is still the last of it. */
  const crash = (h: Harness, turnId: string) => h.push(turnId, ev.started(), { type: 'sdk', truncated: false, message: { type: 'system', subtype: 'init' } }, ev.failed('session_crashed'), ev.released(null))
  const liveIn = (h: Harness, chat: string) => h.turns().find(t => t.chat_id === chat && t.state === 'live')!.turn_id
  type Taking = (h: Harness, chat: string, owner: string, resumed: string) => Promise<string | null>
  /** The job's next step took the answered call up. */
  const byStep: Taking = async (h, chat, _owner, resumed) => { crash(h, resumed); await settle(); await h.tick(0); return liveIn(h, chat) }
  /** The person's next message did. */
  const byMessage: Taking = async (h, chat, owner, resumed) => { crash(h, resumed); await settle(); ok(await h.submit(chat, `key-took-${chat}`, { member: owner })); await settle(); return liveIn(h, chat) }
  /** The person's next message was claimed, then put back to wait for money. */
  const byWaiting: Taking = async (h, chat, owner, resumed) => {
    crash(h, resumed)
    await settle()
    const free = h.usage.reserveAnswer
    h.usage.reserveAnswer = { refused: 'budget_busy' }
    const mine = ok(await h.submit(chat, `key-took-${chat}`, { member: owner }))
    await settle()
    h.usage.reserveAnswer = free
    expect(h.turn(mine.turnId)).toMatchObject({ state: 'queued', start_json: null, claimed_at_ms: h.clock.now })
    return mine.turnId
  }
  /** `takes`: the later turn (null: none yet) that is to run the answered call. `end`: the person ends it, or its job. */
  const laterTurns: { at: string; job: boolean; takes: Taking; end: 'stop' | 'interrupt' | 'cancel' }[] = [
    { at: "Cancel during the job's next step, after a crash", job: true, takes: byStep, end: 'cancel' },
    { at: "Stop on the job's next step, after a crash", job: true, takes: byStep, end: 'stop' },
    { at: "Cancel while the job's next step waits for money", job: true, end: 'cancel', takes: async (h, chat, _owner, resumed) => {
      crash(h, resumed)
      await settle()
      const free = h.usage.reserveAnswer
      h.usage.reserveAnswer = { refused: 'budget_busy' }
      await h.tick(0)
      h.usage.reserveAnswer = free
      expect(h.turns().findLast(t => t.chat_id === chat)).toMatchObject({ source: 'job', state: 'queued' })
      return null
    } },
    { at: "Cancel between the job's steps, after a crash", job: true, takes: async (h, _chat, _owner, resumed) => { crash(h, resumed); await settle(); return null }, end: 'cancel' },
    { at: "Cancel while a message sent during the job's turn runs", job: true, end: 'cancel', takes: async (h, chat, owner, resumed) => {
      ok(await h.submit(chat, `key-took-${chat}`, { member: owner, priority: 'now' }))
      h.push(resumed, ev.failed('interrupted'), ev.released(null, false))
      await settle()
      return liveIn(h, chat)
    } },
    { at: 'Stop on the next message, after a crash', job: false, takes: byMessage, end: 'stop' },
    { at: 'an interrupt on the next message, after a crash', job: false, takes: byMessage, end: 'interrupt' },
    { at: 'Stop on the next message as it waits for money, after a crash', job: false, takes: byWaiting, end: 'stop' },
    { at: 'an interrupt on the next message as it waits for money, after a crash', job: false, takes: byWaiting, end: 'interrupt' },
  ]
  it.each(laterTurns)('Delete, then $at: neither that turn nor the next message deletes', ({ at: when, job, takes, end }) => inAgent(async h => {
    const [chat, owner] = [`c-del-later-${laterTurns.findIndex(l => l.at === when)}`, 'm_dmember10']
    const { ids, resumed, by } = await deleteChosen(h, chat, owner, { job })
    const taking = await takes(h, chat, owner, resumed.turn_id)
    // A message put back to wait for money has no start yet.
    if (taking !== null && takes !== byWaiting) expect((JSON.parse(h.turn(taking).start_json!) as { expect: unknown }).expect).toMatchObject({ mainEntries: 2 })
    if (end === 'cancel') h.core.cancelJob(resumed.job_id!, by)
    else expect(h.core[end](taking!, by)).toEqual({ ok: true })
    // The call of the turn that took it up, in flight or yet to come.
    expect((await rerun(h, chat, owner, ids)).structuredContent).toMatchObject({ error: 'stopped' })
    if (taking !== null) h.push(taking, ev.released(null, false))
    await settle()
    const next = ok(await h.submit(chat, `key-after-${chat}`, { member: owner }))
    await settle()
    expect(h.turn(next.turnId).state).toBe('live')
    expect((JSON.parse(h.turn(next.turnId).start_json!) as { expect: unknown }).expect).toBeNull()
    expect((await rerun(h, chat, owner, ids)).structuredContent).toMatchObject({ error: 'stopped' })
    expect(await live(ids)).toEqual(ids)
  }))

  it("Stop on a message sent during a long job's Delete: the message's call deletes nothing, and the job, which lives on, still may", () => inAgent(async h => {
    const [chat, owner] = ['c-del-message-stop', 'm_dmember12']
    const { ids, resumed, by } = await deleteChosen(h, chat, owner, { job: true })
    const mine = ok(await h.submit(chat, 'key-d-message-stop', { member: owner, priority: 'now' }))
    h.push(resumed.turn_id, ev.failed('interrupted'), ev.released(null, false))
    await settle()
    expect(h.core.stop(mine.turnId, by)).toEqual({ ok: true })
    expect((await rerun(h, chat, owner, ids)).structuredContent).toMatchObject({ error: 'stopped' })
    h.push(mine.turnId, ev.released(null, false))
    await settle()
    await h.tick(61_000)
    expect(h.turns().findLast(t => t.chat_id === chat)).toMatchObject({ job_id: resumed.job_id, state: 'live' })
    expect((await rerun(h, chat, owner, ids)).structuredContent).toMatchObject({ answer: 'Delete' })
  }))

  /** The person presses Delete on the card `asking` left. */
  const pressDelete = async (h: Harness, asking: string, owner: string) => {
    expect(await answerQuestion(store, agentOf(h), { id: qid(asking), answer: { choice: 'Delete' }, viewer: { memberId: owner, role: 'member' }, at: at(h, owner) })).toMatchObject({ ok: { answer: 'Delete' } })
    await settle()
  }

  it.each([
    { at: "with the answer's turn live", when: 'live' }, { at: "with the answer's turn queued", when: 'queued' }, { at: "after a crash, the job's next step taking the call up", when: 'crashed' },
  ])("Delete on a card that the turn of a long job's settled change showed, then Cancel $at: nothing is deleted", ({ when }) => inAgent(async h => {
    await world(db)
    h.core.setOnDeferred(questionOnDeferred)
    const { chat, result, jobId } = await jobResultTurn(h)
    const ids = [await upload(ASKER, `job-result-${when}.csv`, 'r,1\n')]
    h.push(result, ev.started(), { type: 'deferred', toolUseId: 'tu_delete', toolName: LIBRARY_DELETE_TOOL, input: { file_ids: ids } }, ev.checkpoint(2, 'u2', 1), ev.success(), ev.released(cp(2)))
    await h.tick(SEC)
    if (when === 'queued') h.pool.placeAnswer = { refused: 'pool_full' }
    await pressDelete(h, result, ASKER)
    h.pool.placeAnswer = { admitted: 'runner-0' }
    const resumed = h.turns().find(t => t.client_key === `resume_${qid(result)}`)!
    expect(resumed).toMatchObject({ state: when === 'queued' ? 'queued' : 'live', job_id: null, asked_job_id: jobId })
    let taking = resumed.turn_id
    if (when === 'crashed') {
      crash(h, taking)
      await settle()
      await h.tick(61_000)
      taking = liveIn(h, chat)
      expect(h.turn(taking)).toMatchObject({ source: 'job', job_id: jobId })
      expect((JSON.parse(h.turn(taking).start_json!) as { expect: unknown }).expect).toMatchObject({ mainEntries: 2 })
    }
    h.core.cancelJob(jobId, { kind: 'person', memberId: ASKER })
    await settle()
    expect(h.turn(taking)).toMatchObject({ outcome: 'stopped', person_stop: 1 })
    expect((await rerun(h, chat, ASKER, ids)).structuredContent).toMatchObject({ error: 'stopped' })
    if (when !== 'queued') h.push(taking, ev.released(null, false))
    await settle()
    const next = ok(await h.submit(chat, `key-after-result-${when}`, { member: ASKER }))
    await settle()
    expect(h.turn(next.turnId).state).toBe('live')
    expect((JSON.parse(h.turn(next.turnId).start_json!) as { expect: unknown }).expect).toBeNull()
    expect((await rerun(h, chat, ASKER, ids)).structuredContent).toMatchObject({ error: 'stopped' })
    expect(await live(ids)).toEqual(ids)
  }))

  it('a Delete chosen after an earlier Stop of the task deletes: "Change something" on a card that Stop left open, then a delete card', () => inAgent(async h => {
    await world(db)
    h.core.setOnDeferred(questionOnDeferred)
    const { turnId, chat } = await liveTurn(h)
    const card = await asked(h, turnId, chat)
    await stopped(h, turnId, 2)
    await asksOf(h).turnEnded(turnId)
    h.clock.now += SEC
    await db.prepare("UPDATE outbox_actions SET state = 'denied', change_note = 'make it 12', change_note_by = ?, final_at_ms = ? WHERE id = ?").bind(ASKER, h.clock.now, card).run()
    await asksOf(h).deliver(card)
    await settle()
    const redraft = results(h, chat)[0]!
    expect(redraft.state).toBe('live')
    const ids = [await upload(ASKER, 'after a change.csv', 'c,1\n')]
    h.push(redraft.turn_id, ev.started(), { type: 'deferred', toolUseId: 'tu_delete', toolName: LIBRARY_DELETE_TOOL, input: { file_ids: ids } }, ev.checkpoint(3, 'u3', 2), ev.success(), ev.released(cp(3)))
    await h.tick(SEC)
    await pressDelete(h, redraft.turn_id, ASKER)
    expect((await rerun(h, chat, ASKER, ids)).structuredContent).toMatchObject({ answer: 'Delete' })
    expect(await live(ids)).toEqual([])
  }))

  it.each([{ how: 'Stop', end: 'stop' }, { how: 'an interrupt', end: 'interrupt' }] as const)('a Delete chosen after $how that landed as the turn asked deletes', ({ end }) => inAgent(async h => {
    const [chat, owner] = [`c-del-asked-${end}`, 'm_dmember13']
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat(chat, owner)
    const ids = [await upload(owner, `${chat}.csv`, 'a,1\n')]
    const a = ok(await h.submit(chat, `key-${chat}`, { member: owner }))
    await settle()
    h.push(a.turnId, ev.started(), { type: 'deferred', toolUseId: 'tu_delete', toolName: LIBRARY_DELETE_TOOL, input: { file_ids: ids } })
    expect(h.core[end](a.turnId, { kind: 'person', memberId: owner })).toEqual({ ok: true })
    h.push(a.turnId, ev.checkpoint(2, 'u2', 1), ev.released(cp(2)))
    await h.tick(60 * SEC)
    await pressDelete(h, a.turnId, owner)
    expect((await rerun(h, chat, owner, ids)).structuredContent).toMatchObject({ answer: 'Delete' })
    expect(await live(ids)).toEqual([])
  }))

  it.each([{ how: 'Stop', end: 'stop' }, { how: 'an interrupt', end: 'interrupt' }] as const)("Delete, then $how on the turn that asked, still ending with the answer's turn queued behind it: nothing is deleted", ({ end }) => inAgent(async h => {
    const [chat, owner] = [`c-del-ending-${end}`, 'm_dmember14']
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat(chat, owner)
    const ids = [await upload(owner, `${chat}.csv`, 'e,1\n')]
    const a = ok(await h.submit(chat, `key-${chat}`, { member: owner }))
    await settle()
    h.push(a.turnId, ev.started(), { type: 'deferred', toolUseId: 'tu_delete', toolName: LIBRARY_DELETE_TOOL, input: { file_ids: ids } }, ev.checkpoint(2, 'u2', 1))
    await h.tick(SEC)
    await pressDelete(h, a.turnId, owner)
    expect(h.turns().filter(t => t.chat_id === chat)).toMatchObject([{ state: 'live' }, { client_key: `resume_${qid(a.turnId)}`, state: 'queued' }])
    expect(h.core[end](a.turnId, { kind: 'person', memberId: owner })).toEqual({ ok: true })
    h.push(a.turnId, ev.released(cp(2)))
    await settle()
    expect((await rerun(h, chat, owner, ids)).structuredContent).toMatchObject({ error: 'stopped' })
    expect(await live(ids)).toEqual(ids)
  }))

  it('Delete, then a Pause that ends the long job: after Resume the next message deletes nothing', () => inAgent(async h => {
    const [chat, owner] = ['c-del-pause', 'm_dmember15']
    const { ids, resumed, by } = await deleteChosen(h, chat, owner, { job: true })
    await h.core.pause(by)
    h.push(resumed.turn_id, ev.released(null, false))
    await settle()
    await h.core.resume(by)
    const next = ok(await h.submit(chat, 'key-after-pause', { member: owner }))
    await settle()
    expect(h.turn(next.turnId).state).toBe('live')
    expect(h.turn(resumed.turn_id).person_stop).toBe(0)
    expect((await rerun(h, chat, owner, ids)).structuredContent).toMatchObject({ error: 'stopped' })
    expect(await live(ids)).toEqual(ids)
  }))

  it('a message sent while the turn of a Delete starts is no Stop: the call it takes up deletes the files', () => inAgent(async h => {
    const [chat, owner] = ['c-del-message', 'm_dmember11']
    const { ids, resumed } = await deleteChosen(h, chat, owner)
    ok(await h.submit(chat, 'key-d-message', { member: owner, priority: 'now' }))
    expect(h.turn(resumed.turn_id)).toMatchObject({ interrupt_asked: 1, person_stop: 0 })
    h.push(resumed.turn_id, ev.failed('interrupted'), ev.released(null, false))
    await settle()
    expect((await rerun(h, chat, owner, ids)).structuredContent).toMatchObject({ answer: 'Delete', deleted: [{ file_id: ids[0] }] })
    expect(await live(ids)).toEqual([])
  }))

  it("a message that interrupts a long job's turn, which carries on after it, leaves the person's Delete standing", () => inAgent(async h => {
    const [chat, owner] = ['c-del-now', 'm_dmember9']
    const { ids, resumed } = await deleteChosen(h, chat, owner, { job: true })
    ok(await h.submit(chat, 'key-d-now', { member: owner, priority: 'now' }))
    expect(h.turn(resumed.turn_id)).toMatchObject({ interrupt_asked: 1, cut_cause: 'message' })
    expect(h.core.answerStands(resumed.turn_id, `q_${resumed.client_key.slice('resume_q_'.length)}`)).toBe(true)
    expect(await live(ids)).toEqual(ids)
  }))

  it('Keep resumes the turn and deletes nothing', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-del-keep', 'm_dmember5')
    const ids = [await upload('m_dmember5', 'keep a.csv', 'a,1\n'), await upload('m_dmember5', 'keep b.csv', 'b,1\n')]
    const a = await askDelete(h, 'c-del-keep', 'm_dmember5', { file_ids: ids })
    const id = qid(a.turnId)
    expect(await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Keep' }, viewer: { memberId: 'm_dmember5', role: 'member' }, at: at(h, 'm_dmember5') })).toMatchObject({ ok: { state: 'answered', answer: 'Keep' } })
    expect(resumes(h, id)).toBe(1)
    expect((await rerun(h, 'c-del-keep', 'm_dmember5', ids)).structuredContent).toMatchObject({ answer: 'Keep', deleted: [] })
    expect(await live(ids)).toEqual(ids)
  }))

  it('nobody answers: the card expires after 7 days, the turn resumes once, and nothing is deleted', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-del-exp', 'm_dmember6')
    const ids = [await upload('m_dmember6', 'unanswered.csv', 'u,1\n')]
    const a = await askDelete(h, 'c-del-exp', 'm_dmember6', { file_ids: ids })
    const id = qid(a.turnId)
    await h.tick(QUESTION_TTL_MS)
    expect((await store.get(id))!.state).toBe('expired')
    expect(resumes(h, id)).toBe(1)
    expect((await rerun(h, 'c-del-exp', 'm_dmember6', ids)).structuredContent).toMatchObject({ error: 'question_expired' })
    // A late Delete is refused, and still nothing goes.
    expect(await answerQuestion(store, agentOf(h), { id, answer: { choice: 'Delete' }, viewer: { memberId: 'm_dmember6', role: 'member' }, at: at(h, 'm_dmember6') })).toMatchObject({ refused: 'closed' })
    expect(await live(ids)).toEqual(ids)
  }))
})
