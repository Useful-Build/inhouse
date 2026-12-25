// "Did the person stop this task" is one answer for the whole task, on the engine's real SQLite, the questions flow and the
// test D1: nothing of a task acts or speaks once they stopped it, whichever turn they stopped and whichever turn comes next.
// The orders of events that a mark on one turn missed, each as the person meets it. Ways it can fail:
//  1. the stored answer is given to a turn that isn't the task's: a long job's next step, a message already running, the
//     message after a Stop the runner couldn't carry out, or after a Pause that ended the job;
//  2. a turn of the task that waits (an answer's, a settled change's) starts after the Stop, or another keeps running;
//  3. a Delete goes through after a Stop because the answer's turn didn't exist yet;
//  4. the Stop reaches too far: a change that a crashed turn filed isn't followed up, or an answer another message still
//     waits on ends with a job.
import { beforeEach, describe, expect, it } from 'vitest'
import { world } from '../../outbox/test-support.ts'
import { SEC, deferred, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { jobsOf, wireJobs } from '../../testing/brand-agent/job-kit.ts'
import { asked, asksOf, by, cp, db, finish, jobResultTurn, liveTurn, maxTurns, results, send, settled, stopped } from '../../testing/brand-agent/stop-kit.ts'
import { STOPPED, aDelete, aQuestion, answered, answers, asks, beganAt, crashes, init, isLive, liveIn, qid, questions, rerun } from '../../testing/brand-agent/answer-kit.ts'
import { d1Reports } from './asks.ts'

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

describe('what a Stop leaves alone (failure 4)', () => {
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
