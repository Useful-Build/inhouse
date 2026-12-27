// "Did the person stop this task" is one answer for the whole task, on the engine's real SQLite, the questions flow and the
// test D1: nothing of a task acts or speaks once they stopped it, whichever turn they stopped and whichever turn comes next.
// The orders of events that a mark on one turn missed, each as the person meets it. Ways it can fail:
//  1. the stored answer is given to a turn that isn't the task's: a long job's next step, a message already running, the
//     message after a Stop the runner couldn't carry out, or after a Pause that ended the job;
//  2. a turn of the task that waits (an answer's, a settled change's) starts after the Stop, or another keeps running;
//  3. a Delete goes through after a Stop because the answer's turn didn't exist yet;
//  4. the Stop reaches too far: a change that a crashed turn filed isn't followed up, an answer another message still waits
//     on ends with a job, a long job is told that its answer was stopped or is cancelled with a message beside it, or what an
//     answer given since the Stop asks for is never followed up, or ends with a second Stop on what was left of that task;
//  5. the stopped turn itself still acts while its runner lets go: a change goes out under "Always allow";
//  6. a check-back opens after the Stop, a Stop on one leaves the rest of the task going, or one that won't open keeps a
//     wanted one from being set;
//  7. one Stop is said twice.
import { beforeEach, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:workers'
import { createWriteDoor } from '../../../evals/targets/write-door.ts'
import { auditInputSha256 } from '../../../shared/protocol/index.ts'
import { ASKER, outbox, requestCtx, tagArgs, world } from '../../outbox/test-support.ts'
import { MIN, SEC, deferred, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { jobsOf, wireJobs } from '../../testing/brand-agent/job-kit.ts'
import { TOOL, asked, asksOf, by, cp, db, finish, jobResultTurn, liveTurn, maxTurns, results, send, settled, stopped } from '../../testing/brand-agent/stop-kit.ts'
import { openQuestions } from '../../questions/flow.ts'
import { STOPPED, aDelete, aQuestion, agentOf, answered, answers, asks, beganAt, checkBacks, crashes, init, isLive, liveIn, pressesStop, qid, questions, rerun, wireCheckBacks, withCheckBacks } from '../../testing/brand-agent/answer-kit.ts'
import { d1Reports } from './asks.ts'
import { recordInvocation } from './invocations.ts'
import { storedProjection } from './projection.ts'

beforeEach(async () => { await world(db) })

/** A long job whose first step is live. */
async function jobStep(h: Harness, card = false) {
  wireJobs(h)
  const { turnId, chat } = await liveTurn(h)
  const id = card ? await asked(h, turnId, chat) : ''
  h.push(turnId, ...maxTurns(1))
  await settle()
  await h.tick(0)
  return { chat, id, step: liveIn(h, chat), jobId: jobsOf(h)[0]!.job_id }
}
const sendNow = async (h: Harness, chat: string, key: string): Promise<string> => {
  const a = await h.submit(chat, key, { member: by.memberId, priority: 'now' })
  if ('refused' in a) throw new Error(`submit refused: ${JSON.stringify(a)}`)
  return a.turnId
}

describe('the stored answer (failure 1)', () => {
  it("a side question answered, then Stop, while a long job works: the job's next step isn't given the answer, and works on", () => inAgent(async h => {
    const { chat, step } = await jobStep(h)
    const mine = await send(h, chat)
    h.push(step, ...maxTurns(8))
    await settle()
    const what = aQuestion()
    await asks(h, mine, what, 10)
    const taking = await answered(h, mine, what)
    expect(h.core.stop(taking, by)).toEqual({ ok: true })
    h.push(taking, ev.released(null, false))
    await settle()
    await h.tick(61_000)
    const next = liveIn(h, chat)
    expect(h.turn(next)).toMatchObject({ source: 'job' })
    expect(beganAt(h, next)).toBe(10)
    expect(await rerun(h, next, what)).toMatchObject(STOPPED)
    expect(jobsOf(h)).toMatchObject([{ state: 'running' }])
  }))

  it("a long job's question answered, their message already running on it, then Cancel: the message isn't given the answer, and runs on", () => inAgent(async h => {
    const { chat, step, jobId } = await jobStep(h)
    const what = aQuestion()
    await asks(h, step, what, 2)
    const taking = await answered(h, step, what)
    const mine = await sendNow(h, chat, 'key-already-running')
    h.push(taking, ev.failed('interrupted'), ev.released(null, false))
    await settle()
    expect(beganAt(h, mine)).toBe(2)
    expect(await rerun(h, mine, what)).toMatchObject({ answer: 'Both' })
    h.core.cancelJob(jobId, by)
    expect(await rerun(h, mine, what)).toMatchObject(STOPPED)
    expect(h.turn(mine)).toMatchObject({ state: 'live', fenced: 0, person_stop: 0 })
  }))

  it("an interrupt as the answer's turn runs the call, which the runner couldn't carry out: neither that turn nor the next message is given the answer", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const what = aQuestion()
    await asks(h, turnId, what, 2)
    const taking = await answered(h, turnId, what)
    h.push(taking, ev.started(), init)
    expect(h.core.interrupt(taking, by)).toEqual({ ok: true })
    expect(await rerun(h, taking, what)).toMatchObject(STOPPED)
    // The runner aborts instead: the session moved with the call still open in it.
    h.push(taking, ev.failed('interrupted'), ev.released(cp(3)))
    await settle()
    const next = await send(h, chat)
    expect(beganAt(h, next)).toBe(3)
    expect(await rerun(h, next, what)).toMatchObject(STOPPED)
  }))

  it("a long job's question answered, then a Pause: after Resume the next message gets its own answer, on a fresh session", () => inAgent(async h => {
    const { chat, step } = await jobStep(h)
    const what = aQuestion()
    await asks(h, step, what, 2)
    const taking = await answered(h, step, what)
    await h.core.pause(by)
    h.push(taking, ev.released(null, false))
    await settle()
    await h.core.resume(by)
    const next = await send(h, chat)
    expect(beganAt(h, next)).toBeNull()
    expect(await rerun(h, next, what)).toMatchObject(STOPPED)
  }))

  it.each([{ at: 'live', waits: false }, { at: 'waiting for a runner', waits: true }])("Delete on a card that a long job's settled change showed, then a Pause with the answer's turn $at: nothing is deleted after Resume", ({ waits }) => inAgent(async h => {
    const { chat, result } = await jobResultTurn(h)
    const what = await aDelete()
    await asks(h, result, what, 2)
    if (waits) h.pool.placeAnswer = { queued: true }
    const taking = await answered(h, result, what)
    h.pool.placeAnswer = { admitted: 'runner-0' }
    await h.core.pause(by)
    if (!waits) h.push(taking, ev.released(null, false))
    await settle()
    await h.core.resume(by)
    await h.tick(0)
    expect(h.turn(taking)).toMatchObject({ state: waits ? 'cancelled' : 'ended', cancel_why: 'paused' })
    const next = await send(h, chat)
    expect(h.turn(next).state).toBe('live')
    expect(await rerun(h, next, what)).toMatchObject(STOPPED)
    expect(await isLive(what.file)).toBe(true)
  }))
})

describe('the rest of the task (failure 2)', () => {
  it("a change waits, the same answer asks a question, and its answer's turn crashes: Stop on the message that takes it up ends the change's follow-up too", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const card = await asked(h, turnId, chat)
    await d1Reports(db).set(card, 'later', [null])
    const what = aQuestion()
    await asks(h, turnId, what, 2)
    await crashes(h, await answered(h, turnId, what))
    await stopped(h, await send(h, chat), 2)
    await settled(card)
    await asksOf(h).deliver(card)
    expect(results(h, chat)).toEqual([])
  }))

  it.each(['stop', 'interrupt'] as const)("a question answered while the turn that asked is still ending, then %s on that turn: the answer's turn never starts", end => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const what = aQuestion()
    await asks(h, turnId, what, 2, false)
    const taking = await answered(h, turnId, what)
    expect(h.turn(taking).state).toBe('queued')
    expect(h.core[end](turnId, by)).toEqual({ ok: true })
    h.push(turnId, ev.released(cp(2)))
    await settle()
    expect(h.turn(taking)).toMatchObject({ state: 'ended', outcome: 'stopped', started_at_ms: null })
    // Said once, at the turn that ran: nothing of the one that waited, live or after a reload.
    expect(h.events(h.turn(turnId).run_id).filter(e => e.type === 'turn.finished' && e.outcome === 'stopped')).toHaveLength(end === 'stop' ? 1 : 0)
    expect(h.events(h.turn(turnId).run_id).filter(e => e.type === 'turn.cancelled')).toMatchObject([{ turnId: taking, why: 'stopped' }])
    expect(storedProjection(h.sql, taking)).toMatchObject({ rows: [] })
    const next = await send(h, chat)
    expect(h.turn(next).state).toBe('live')
    expect(beganAt(h, next)).toBeNull()
  }))

  it("Stop on a settled change's turn that waits behind the answer to its long job's question: the next message starts fresh", () => inAgent(async h => {
    const { chat, id, step } = await jobStep(h, true)
    const what = aQuestion()
    await asks(h, step, what, 2)
    const taking = await answered(h, step, what)
    await settled(id)
    await asksOf(h).deliver(id)
    const waiting = results(h, chat)[0]!
    expect(waiting.state).toBe('queued')
    expect(h.core.stop(waiting.turn_id, by)).toEqual({ ok: true })
    h.push(taking, ev.released(null, false))
    await settle()
    expect(h.turn(taking)).toMatchObject({ outcome: 'stopped' })
    expect(beganAt(h, await send(h, chat))).toBeNull()
  }))

  it("Delete on a card that one settled change of a long job showed, then Stop on another's waiting turn: the answer's turn ends and nothing is deleted", () => inAgent(async h => {
    wireJobs(h)
    const { turnId, chat } = await liveTurn(h)
    const [first, second] = [await asked(h, turnId, chat, 1), await asked(h, turnId, chat, 2)]
    h.push(turnId, ...maxTurns(1))
    await settle()
    await settled(first)
    await asksOf(h).deliver(first)
    await settle()
    const what = await aDelete()
    await asks(h, results(h, chat)[0]!.turn_id, what, 2)
    const taking = await answered(h, results(h, chat)[0]!.turn_id, what)
    await settled(second)
    await asksOf(h).deliver(second)
    const waiting = results(h, chat).find(t => t.state === 'queued')!
    expect(h.core.stop(waiting.turn_id, by)).toEqual({ ok: true })
    expect(jobsOf(h)).toMatchObject([{ outcome: 'cancelled' }])
    expect(h.turn(taking)).toMatchObject({ fenced: 1, outcome: 'stopped' })
    expect(await rerun(h, taking, what)).toMatchObject(STOPPED)
    expect(await isLive(what.file)).toBe(true)
  }))
})

describe("the message that took in an earlier task's answer (failure 2)", () => {
  it("a long job files a change and runs out of budget at the answer to its question: Stop on the message that was to take the answer in ends that change's follow-up too", () => inAgent(async h => {
    const { chat, id, step } = await jobStep(h, true)
    const reserve = h.usage.reserve.bind(h.usage)
    h.usage.reserve = async t => (t.jobId === undefined ? reserve(t) : { refused: 'job_budget' })
    const mine = await send(h, chat)
    const what = aQuestion()
    await asks(h, step, what, 2)
    await answered(h, step, what)
    await h.tick(0)
    // The job ended by itself, so its own row doesn't say the person stopped it: only the marks on its turns do.
    expect(jobsOf(h)).toMatchObject([{ state: 'ended', outcome: 'budget' }])
    expect(liveIn(h, chat)).toBe(mine)
    expect(h.core.stop(mine, by)).toEqual({ ok: true })
    await settled(id)
    await asksOf(h).deliver(id)
    await settle()
    expect(results(h, chat)).toEqual([])
  }))

  it("a crashed answer's turn, then their message is given the answer and writes: Stop on it ends the earlier task's change too", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const card = await asked(h, turnId, chat)
    await d1Reports(db).set(card, 'later', [null])
    const what = aQuestion()
    await asks(h, turnId, what, 2)
    await crashes(h, await answered(h, turnId, what))
    const mine = await send(h, chat)
    expect(await rerun(h, mine, what)).toMatchObject({ answer: 'Both' })
    h.push(mine, ev.started(), init, ev.text('Both stores, going on.'))
    await pressesStop(h, mine, 4)
    await settled(card)
    await asksOf(h).deliver(card)
    expect(results(h, chat)).toEqual([])
  }))
})

describe("Delete, then Stop before the answer's turn exists (failure 3)", () => {
  it.each([{ why: 'the answer is still being taken', held: 'read' }, { why: 'a deploy holds it back', held: 'drain' }] as const)('nothing is deleted when $why', ({ held }) => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const what = await aDelete()
    await asks(h, turnId, what, 2, false)
    const gate = deferred()
    if (held === 'read') h.chatCheck.gate = gate.promise
    else h.core.drain()
    const pressed = answers(h, turnId, what)
    await expect.poll(async () => (await questions.get(qid(turnId)))?.state).toBe('answered')
    if (held === 'drain') expect(await pressed).toHaveProperty('ok')
    expect(h.core.stop(turnId, by)).toEqual({ ok: true })
    gate.resolve()
    h.chatCheck.gate = null
    h.push(turnId, ev.released(cp(2)))
    if (held === 'read') expect(await pressed).toMatchObject({ refused: 'closed' })
    h.pool.undrain()
    await settle()
    await h.tick(20 * 60 * SEC)
    expect(h.turns().filter(t => t.chat_id === chat)).toMatchObject([{ turn_id: turnId, outcome: 'stopped' }])
    const next = await send(h, chat)
    expect(beganAt(h, next)).toBeNull()
    expect(await rerun(h, next, what)).toMatchObject(held === 'read' ? { error: 'question_closed' } : STOPPED)
    expect(await isLive(what.file)).toBe(true)
  }))
})

describe('Delete, then Stop while the saved answer is on its way (failure 3)', () => {
  it('Stop on the turn that asked: nothing is deleted', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const what = await aDelete()
    await asks(h, turnId, what, 2, false)
    const way = deferred()
    const pressed = answers(h, turnId, what, () => way.promise)
    await expect.poll(async () => (await questions.get(qid(turnId)))?.state).toBe('answered')
    h.clock.now += SEC
    expect(h.core.interrupt(turnId, by)).toEqual({ ok: true })
    // The runner saves the session again as it lets go: the Stop is still known, and the card isn't made a second time.
    h.push(turnId, ev.success(), ev.released(cp(2)))
    await settle()
    expect(h.sql.exec("SELECT id FROM due_tasks WHERE kind = 'deferred-hook'").toArray()).toEqual([])
    way.resolve()
    expect(await pressed).toMatchObject({ refused: 'closed' })
    await settle()
    expect(h.turns().filter(t => t.chat_id === chat)).toHaveLength(1)
    const next = await send(h, chat)
    expect(await rerun(h, next, what)).toHaveProperty('error')
    expect(await isLive(what.file)).toBe(true)
  }))

  it("Cancel on the long job whose settled change's turn asked: nothing is deleted", () => inAgent(async h => {
    const { chat, result, jobId } = await jobResultTurn(h)
    const what = await aDelete()
    await asks(h, result, what, 2)
    const way = deferred()
    const pressed = answers(h, result, what, () => way.promise)
    await expect.poll(async () => (await questions.get(qid(result)))?.state).toBe('answered')
    h.clock.now += SEC
    expect(h.core.cancelJob(jobId, by)).toMatchObject({ job: { outcome: 'cancelled' } })
    way.resolve()
    expect(await pressed).toMatchObject({ refused: 'closed' })
    const next = await send(h, chat)
    expect(await rerun(h, next, what)).toHaveProperty('error')
    expect(await isLive(what.file)).toBe(true)
  }))

  it('after an earlier Stop: a second one while the agent takes the Delete in counts too', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const what = await aDelete()
    await asks(h, turnId, what, 2, false)
    expect(h.core.interrupt(turnId, by)).toEqual({ ok: true })
    h.clock.now += SEC
    const gate = deferred()
    h.chatCheck.gate = gate.promise
    const pressed = answers(h, turnId, what)
    await expect.poll(async () => (await questions.get(qid(turnId)))?.state).toBe('answered')
    await settle()
    h.clock.now += SEC
    expect(h.core.interrupt(turnId, by)).toEqual({ ok: true })
    gate.resolve()
    h.chatCheck.gate = null
    h.push(turnId, ev.success(), ev.released(cp(2)))
    expect(await pressed).toMatchObject({ refused: 'closed' })
    await settle()
    expect(h.turns().filter(t => t.chat_id === chat)).toHaveLength(1)
    expect(await isLive(what.file)).toBe(true)
  }))

  it("Delete that couldn't reach the agent, then Stop: pressed again it goes ahead, and by itself it doesn't", () => inAgent(async h => {
    for (const again of [true, false]) {
      const { turnId } = await liveTurn(h)
      const what = await aDelete()
      await asks(h, turnId, what, 2, false)
      expect(await answers(h, turnId, what, () => Promise.reject(new Error('unreachable')))).toHaveProperty('unavailable')
      h.clock.now += SEC
      expect(h.core.interrupt(turnId, by)).toEqual({ ok: true })
      h.push(turnId, ev.success(), ev.released(cp(2)))
      await settle()
      h.clock.now += SEC
      if (again) expect(await rerun(h, await answered(h, turnId, what), what)).toMatchObject({ answer: 'Delete' })
      else {
        // The list of open questions hands on an answer that never arrived.
        await openQuestions(questions, agentOf(h), { memberId: ASKER, role: 'member' }, h.clock.now)
        expect((await questions.get(qid(turnId)))?.state).toBe('closed')
      }
      expect(await isLive(what.file)).toBe(!again)
    }
  }))

  it('Delete chosen after the Stop, however slow to arrive, goes ahead', () => inAgent(async h => {
    const { turnId } = await liveTurn(h)
    const what = await aDelete()
    await asks(h, turnId, what, 2, false)
    expect(h.core.interrupt(turnId, by)).toEqual({ ok: true })
    h.push(turnId, ev.success(), ev.released(cp(2)))
    await settle()
    h.clock.now += SEC
    expect(await rerun(h, await answered(h, turnId, what), what)).toMatchObject({ answer: 'Delete' })
    expect(await isLive(what.file)).toBe(false)
  }))
})

describe('the stopped turn itself (failure 5)', () => {
  it('"Always allow" is on; the Stop button, then a change the turn had already begun to ask for reaches us: nothing is approved to go out', () => inAgent(async h => {
    const door = createWriteDoor(async sql => (await env.DB.prepare(sql).all()).results as never, () => '4102444800000')
    await door.setCeiling('shopify.order.tag_add')
    await door.grant({ memberId: ASKER, operation: 'shopify.order.tag_add', tags: ['vip'] })
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ev.started(), init, ev.text('On it.'))
    /** As the egress does it: the call's admission, then the outbox. */
    const calls = async (order: number) => {
      const args = tagArgs(order)
      const [toolUseId, inputSha256] = [`toolu_late_${order}`, await auditInputSha256(args)]
      recordInvocation(h.sql, turnId, { hook: 'PreToolUse', toolName: TOOL, toolUseId, decision: 'allow', input: args, agentId: null, inputSha256 }, h.clock.now)
      const admitted = asksOf(h).admit(turnId, TOOL, inputSha256)
      if ('refused' in admitted) return admitted.refused
      const invocation = { runId: h.turn(turnId).run_id, turnId, toolUseId }
      return (await outbox(db, () => h.clock.now).request(requestCtx({ nowMs: h.clock.now, chatId: chat, invocation }), { operation: 'shopify.order.tag_add', args }, { mode: 'tool' })).outcome
    }
    expect(await calls(1)).toBe('approved')
    expect(h.core.interrupt(turnId, by)).toEqual({ ok: true })
    expect(h.turn(turnId)).toMatchObject({ state: 'live', fenced: 0 })
    expect(await calls(2)).toBe('turn_not_live')
    expect((await db.prepare('SELECT COUNT(*) AS n FROM outbox_actions WHERE chat_id = ?').bind(chat).first<{ n: number }>())!.n).toBe(1)
  }))
})

describe('check-backs (failure 6)', () => {
  /** A message whose turn filed a change and set a check-back, then ended. */
  async function withCheckBack(h: Harness) {
    wireCheckBacks(h)
    const { turnId, chat } = await liveTurn(h)
    const card = await asked(h, turnId, chat)
    await d1Reports(db).set(card, 'later', [null])
    expect(checkBacks(h).set(turnId, { minutes: 2, note: 'the image job' })).toMatchObject({ set: true })
    await finish(h, turnId, 1)
    return { chat, card }
  }
  const settles = async (h: Harness, card: string) => {
    await settled(card)
    await asksOf(h).deliver(card)
    await settle()
  }

  it("Stop on a settled change's turn with the check-back waiting behind it: the check-back never starts, and the Stop is said once", () => inAgent(async h => {
    const { chat, card } = await withCheckBack(h)
    await settles(h, card)
    const result = results(h, chat)[0]!.turn_id
    h.push(result, ev.started(), init, ev.text('Tagged, going on.'))
    await h.tick(2 * MIN)
    const back = h.turns().find(t => t.source === 'check_back')!
    expect(back.state).toBe('queued')
    await pressesStop(h, result, 2)
    expect(h.turn(back.turn_id)).toMatchObject({ state: 'ended', started_at_ms: null })
    expect(storedProjection(h.sql, back.turn_id)).toMatchObject({ rows: [] })
    await h.tick(10 * MIN)
    expect(h.turns().filter(t => t.chat_id === chat)).toHaveLength(3)
  }, withCheckBacks))

  it.each(['before', 'after'])("Stop on a check-back, the task's change settled %s it: the change's turn never starts", when => inAgent(async h => {
    const { chat, card } = await withCheckBack(h)
    await h.tick(2 * MIN)
    const back = liveIn(h, chat)
    expect(h.turn(back).source).toBe('check_back')
    h.push(back, ev.started(), init, ev.text('Still running.'))
    if (when === 'before') await settles(h, card)
    await pressesStop(h, back, 2)
    if (when === 'after') await settles(h, card)
    expect(results(h, chat).filter(t => t.started_at_ms !== null || t.state !== 'ended')).toEqual([])
  }, withCheckBacks))

  it("Stop on the answer to a check-back's question: the first message's change starts nothing", () => inAgent(async h => {
    const { chat, card } = await withCheckBack(h)
    await h.tick(2 * MIN)
    const [back, what] = [liveIn(h, chat), aQuestion()]
    await asks(h, back, what, 2)
    await pressesStop(h, await answered(h, back, what), 3)
    await settles(h, card)
    expect(results(h, chat)).toEqual([])
  }, withCheckBacks))

  it("a stopped task's check-back is still to come and its card is answered since: the check-back that answer sets is the one that opens", () => inAgent(async h => {
    const { chat, card } = await withCheckBack(h)
    await settles(h, card)
    const [result, what] = [results(h, chat)[0]!.turn_id, aQuestion()]
    await asks(h, result, what, 2, false)
    expect(h.core.interrupt(result, by)).toEqual({ ok: true })
    h.push(result, ev.success(), ev.released(cp(2)))
    await settle()
    h.clock.now += SEC
    const taking = await answered(h, result, what)
    expect(checkBacks(h).set(taking, { minutes: 3, note: 'the other job' })).toMatchObject({ set: true, n: 1 })
    // Its own one is wanted: a second still waits for it.
    expect(checkBacks(h).set(taking, { minutes: 1, note: 'again' })).toMatchObject({ set: false, why: 'pending' })
    await finish(h, taking, 4)
    await h.tick(10 * MIN)
    expect(h.turns().filter(t => t.source === 'check_back')).toMatchObject([{ state: 'live', client_key: `cb_${taking}.1` }])
  }, withCheckBacks))

  it('Stop on the second check-back in a row: neither the message nor the first check-back has a change followed up', () => inAgent(async h => {
    const { chat, card } = await withCheckBack(h)
    await h.tick(2 * MIN)
    const first = liveIn(h, chat)
    const own = await asked(h, first, chat, 2)
    await d1Reports(db).set(own, 'later', [null])
    expect(checkBacks(h).set(first, { minutes: 1, note: 'the image job' })).toMatchObject({ set: true, n: 2 })
    await finish(h, first, 2)
    await h.tick(MIN)
    const second = liveIn(h, chat)
    expect(second).not.toBe(first)
    await pressesStop(h, second, 3)
    for (const id of [card, own]) await settles(h, id)
    expect(results(h, chat)).toEqual([])
  }, withCheckBacks))
})

describe('what a Stop leaves alone (failure 4)', () => {
  it.each(['stopped', 'crashes'])("a long job's settled change asked and was answered, and their message sent now %s: the job's step works on the answer and crashes, and its next step is given it again", how => inAgent(async h => {
    const { chat, result, jobId } = await jobResultTurn(h)
    const what = aQuestion()
    await asks(h, result, what, 2)
    const taking = await answered(h, result, what)
    const mine = await sendNow(h, chat, 'key-beside-the-job')
    h.push(taking, ev.failed('interrupted'), ev.released(null, false))
    await settle()
    if (how === 'stopped') await pressesStop(h, mine, null)
    else await crashes(h, mine)
    await h.tick(2 * MIN)
    const step = liveIn(h, chat)
    expect(h.turn(step).source).toBe('job')
    expect(await rerun(h, step, what)).toMatchObject({ answer: 'Both' })
    await crashes(h, step, true)
    await h.tick(5 * MIN)
    const next = liveIn(h, chat)
    expect(next).not.toBe(step)
    expect(jobsOf(h)).toMatchObject([{ job_id: jobId, state: 'running' }])
    expect(await rerun(h, next, what)).toMatchObject({ answer: 'Both' })
  }))

  it("a change that both a long job and a message beside it asked for, whose turn asked and whose answer's turn crashed: Stop on the next message leaves the job running", () => inAgent(async h => {
    const { chat, id, step } = await jobStep(h, true)
    const mine = await send(h, chat)
    h.push(step, ...maxTurns(3))
    await settle()
    h.clock.now += SEC
    expect(asksOf(h).noted(mine, id)).toBe(true)
    await d1Reports(db).set(id, 'later', [null])
    await settled(id)
    await asksOf(h).deliver(id)
    await finish(h, mine, 4)
    const result = results(h, chat)[0]!
    expect(result.state).toBe('live')
    const what = aQuestion()
    await asks(h, result.turn_id, what, 7)
    const taking = await answered(h, result.turn_id, what)
    const next = await send(h, chat)
    await crashes(h, taking)
    expect(liveIn(h, chat)).toBe(next)
    await pressesStop(h, next, null)
    expect(jobsOf(h)).toMatchObject([{ state: 'running', outcome: null }])
  }))

  describe('a card answered after the Stop begins work of its own', () => {
    /** A task that filed a change and asked a question, stopped as it asked; its card is answered since, and that answer's turn is live. */
    async function answeredSince(h: Harness) {
      const { turnId, chat } = await liveTurn(h)
      const old = await asked(h, turnId, chat, 1)
      await d1Reports(db).set(old, 'later', [null])
      const what = aQuestion()
      await asks(h, turnId, what, 2, false)
      expect(h.core.interrupt(turnId, by)).toEqual({ ok: true })
      h.push(turnId, ev.success(), ev.released(cp(2)))
      await settle()
      h.clock.now += SEC
      return { chat, old, taking: await answered(h, turnId, what) }
    }
    /** "Change something" on the stopped task's card: the turn that drafts it again. */
    async function changes(h: Harness, chat: string, id: string): Promise<string> {
      h.clock.now += SEC
      await db.prepare("UPDATE outbox_actions SET state = 'denied', change_note = 'Use wholesale', final_at_ms = ? WHERE id = ?").bind(h.clock.now, id).run()
      await asksOf(h).deliver(id)
      await settle()
      return results(h, chat).at(-1)!.turn_id
    }
    /** The answer hits its limit and becomes a long job; their next message is live beside it and asks for the old card again. */
    async function besideItsJob(h: Harness) {
      wireJobs(h)
      const { chat, old, taking } = await answeredSince(h)
      h.push(taking, ...maxTurns(3))
      await settle()
      await h.tick(0)
      const step = liveIn(h, chat)
      const mine = await send(h, chat)
      h.push(step, ...maxTurns(4))
      await settle()
      expect(liveIn(h, chat)).toBe(mine)
      h.clock.now += SEC
      expect(asksOf(h).noted(mine, old)).toBe(true)
      return { chat, old, mine }
    }
    const settles = async (h: Harness, id: string) => {
      await settled(id)
      await asksOf(h).deliver(id)
      await settle()
    }

    it('the answer became a long job: "Change something" on the old card, then Stop on that turn, leaves the job running', () => inAgent(async h => {
      wireJobs(h)
      const { chat, old, taking } = await answeredSince(h)
      h.push(taking, ...maxTurns(4))
      await settle()
      const draft = await changes(h, chat, old)
      expect(h.turn(draft)).toMatchObject({ state: 'live', person_stop: 0 })
      await pressesStop(h, draft, 6)
      expect(jobsOf(h)).toMatchObject([{ state: 'running', outcome: null, root_turn_id: taking }])
    }))

    it('the answer filed a change: "Change something" on the old card, then Stop on that turn, leaves that change its follow-up', () => inAgent(async h => {
      const { chat, old, taking } = await answeredSince(h)
      const own = await asked(h, taking, chat, 2)
      await d1Reports(db).set(own, 'later', [null])
      await finish(h, taking, 4)
      const draft = await changes(h, chat, old)
      await pressesStop(h, draft, 6)
      await settles(h, own)
      expect(results(h, chat).filter(t => t.turn_id !== draft)).toMatchObject([{ state: 'live' }])
    }))

    it('the answer became a long job, and a message beside it asked for the old card again: Stop on that card\'s result leaves the job running', () => inAgent(async h => {
      const { chat, old, mine } = await besideItsJob(h)
      await finish(h, mine, 5)
      await settles(h, old)
      const result = results(h, chat)[0]!
      expect(result.state).toBe('live')
      await pressesStop(h, result.turn_id, 8)
      expect(jobsOf(h)).toMatchObject([{ state: 'running', outcome: null }])
    }))

    it("the same, Stop on that message with the card's result waiting behind it: the job runs on", () => inAgent(async h => {
      const { chat, old, mine } = await besideItsJob(h)
      await settles(h, old)
      expect(results(h, chat)).toMatchObject([{ state: 'queued' }])
      await pressesStop(h, mine, 6)
      expect(jobsOf(h)).toMatchObject([{ state: 'running', outcome: null }])
    }))

    it('Stop on the answer leaves the turn that drafts the old card again', () => inAgent(async h => {
      const { chat, old, taking } = await answeredSince(h)
      const draft = await changes(h, chat, old)
      expect(h.turn(draft).state).toBe('queued')
      await pressesStop(h, taking, 4)
      expect(h.turn(draft)).toMatchObject({ state: 'live', person_stop: 0 })
    }))
  })

  it('a card answered after the Stop: what the answer asks for is followed up', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const what = aQuestion()
    await asks(h, turnId, what, 2, false)
    expect(h.core.interrupt(turnId, by)).toEqual({ ok: true })
    h.push(turnId, ev.success(), ev.released(cp(2)))
    await settle()
    const taking = await answered(h, turnId, what)
    const card = await asked(h, taking, chat)
    await d1Reports(db).set(card, 'later', [null])
    await finish(h, taking, 4)
    await settled(card)
    await asksOf(h).deliver(card)
    await settle()
    expect(results(h, chat)).toMatchObject([{ state: 'live' }])
  }))

  it('an answer taken in and worked on, a change filed, then a crash: Stop on the next message leaves that change its follow-up', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const what = aQuestion()
    await asks(h, turnId, what, 2)
    const taking = await answered(h, turnId, what)
    h.push(taking, ev.started(), init, ev.text('On it.'))
    const card = await asked(h, taking, chat)
    await d1Reports(db).set(card, 'later', [null])
    h.push(taking, ev.failed('session_crashed'), ev.released(null))
    await settle()
    const mine = await send(h, chat)
    await stopped(h, mine, 2)
    await settled(card)
    await asksOf(h).deliver(card)
    await settle()
    expect(results(h, chat)).toMatchObject([{ state: 'live' }])
  }))

  it("a change that both a long job and a later message asked for: Cancel on the job leaves the Delete chosen in that change's turn", () => inAgent(async h => {
    const { chat, id, step, jobId } = await jobStep(h, true)
    const mine = await send(h, chat)
    h.push(step, ...maxTurns(3))
    await settle()
    expect(h.turn(mine).state).toBe('live')
    h.clock.now += SEC
    expect(asksOf(h).noted(mine, id)).toBe(true)
    await d1Reports(db).set(id, 'later', [null])
    await finish(h, mine, 4)
    await settled(id)
    await asksOf(h).deliver(id)
    await settle()
    const result = results(h, chat)[0]!
    expect(result.state).toBe('live')
    const what = await aDelete()
    await asks(h, result.turn_id, what, 7)
    const taking = await answered(h, result.turn_id, what)
    h.core.cancelJob(jobId, by)
    expect(h.turn(taking)).toMatchObject({ state: 'live', fenced: 0, person_stop: 0 })
    expect(await rerun(h, taking, what)).toMatchObject({ answer: 'Delete' })
    expect(await isLive(what.file)).toBe(false)
  }))
})
