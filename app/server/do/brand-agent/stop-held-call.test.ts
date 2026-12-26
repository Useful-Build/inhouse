// A Stop once a turn had worked on past an answered question and crashed. The answer's own task goes on, but the question's
// call was the stopped turn's to run again, so the Stop holds for it (core-state.ts `holdCall`): kept on the answer as the
// Stop comes, and work done after it changes nothing.
import { beforeEach, describe, expect, it } from 'vitest'
import { world } from '../../outbox/test-support.ts'
import { MIN, SEC, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { jobsOf, wireJobs } from '../../testing/brand-agent/job-kit.ts'
import { asked, asksOf, by, db, finish, liveTurn, maxTurns, results, send, settled } from '../../testing/brand-agent/stop-kit.ts'
import { STOPPED, aQuestion, answered, asks, crashes, init, liveIn, pressesStop, rerun } from '../../testing/brand-agent/answer-kit.ts'
import { d1Reports } from './asks.ts'
import { createAgentTables } from './schema.ts'

beforeEach(async () => { await world(db) })

describe('a Stop once a turn had worked on past the answered call and crashed holds for that call', () => {
  /** A message's question is answered, and the answer's turn crashes: `worked`, once it had gone on past the call. */
  async function answerCrashed(h: Harness, worked: boolean, meanwhile = async (_chat: string) => {}, busy = false) {
    const { turnId, chat } = await liveTurn(h)
    await meanwhile(chat)
    const what = aQuestion()
    await asks(h, turnId, what, 2)
    const taking = await answered(h, turnId, what)
    h.clock.now += SEC
    if (busy) h.usage.reserveAnswer = { refused: 'budget_busy' }
    await crashes(h, taking, worked)
    return { chat, what, taking }
  }
  /** A change that a long job and a message both asked for asked in its turn and was answered; that turn is live. The job alone waits on `own`. */
  async function sharedAnswer(h: Harness) {
    wireJobs(h)
    const { turnId, chat } = await liveTurn(h)
    const [shared, own] = [await asked(h, turnId, chat, 1), await asked(h, turnId, chat, 2)]
    h.push(turnId, ...maxTurns(1))
    await settle()
    await h.tick(0)
    const step = liveIn(h, chat)
    const mine = await send(h, chat)
    h.push(step, ...maxTurns(3))
    await settle()
    h.clock.now += SEC
    expect(asksOf(h).noted(mine, shared)).toBe(true)
    for (const id of [shared, own]) await d1Reports(db).set(id, 'later', [null])
    await settled(shared)
    await asksOf(h).deliver(shared)
    await finish(h, mine, 4)
    const what = aQuestion()
    const result = results(h, chat)[0]!.turn_id
    await asks(h, result, what, 7)
    return { chat, what, own, jobId: jobsOf(h)[0]!.job_id, taking: await answered(h, result, what) }
  }

  it("Cancel ends a job's starting step, the result behind it starts and ends in that same moment and so the next message starts too: what that message does leaves the other message's answer", () => inAgent(async h => {
    const { chat, what, own, jobId, taking } = await sharedAnswer(h)
    h.pool.placeAnswer = { queued: true }
    await crashes(h, taking)
    await h.tick(2 * MIN)
    const step = h.turns().at(-1)!
    expect(step).toMatchObject({ source: 'job', state: 'starting' })
    await settled(own)
    await asksOf(h).deliver(own)
    const next = await send(h, chat)
    const behind = results(h, chat).at(-1)!.turn_id
    expect([h.turn(behind).state, h.turn(next).state]).toEqual(['queued', 'queued'])
    h.pool.placeAnswer = { admitted: 'runner-0' }
    h.core.cancelJob(jobId, by)
    await settle()
    const at = h.clock.now
    expect(h.turn(behind)).toMatchObject({ person_stop: 1, claimed_at_ms: at, ended_at_ms: at })
    expect(h.turn(next)).toMatchObject({ state: 'live', claimed_at_ms: at })
    await crashes(h, next, true)
    expect(await rerun(h, await send(h, chat), what)).toMatchObject({ answer: 'Both' })
  }))

  it.each([{ at: 'live', busy: false }, { at: 'put back in the queue before it had a start', busy: true }])('a message that waited since before the answer came, and is then stopped $at', ({ busy }) => inAgent(async h => {
    let waiting = ''
    const { chat, what } = await answerCrashed(h, true, async c => { waiting = await send(h, c) }, busy)
    expect(h.turn(waiting)).toMatchObject(busy ? { state: 'queued', start_json: null, claimed_at_ms: h.clock.now } : { state: 'live' })
    h.usage.reserveAnswer = { reservedMicro: 250_000 }
    if (busy) expect(h.core.stop(waiting, by)).toEqual({ ok: true })
    else await pressesStop(h, waiting, null)
    expect(await rerun(h, await send(h, chat), what)).toMatchObject(STOPPED)
  }))

  it.each([{ sent: 'after the answer', early: false }, { sent: 'before the answer came', early: true }])('Stop on the waiting result of a change that a crashed message, sent $sent, had asked for', ({ early }) => inAgent(async h => {
    const { chat, what } = await answerCrashed(h, false, async c => { if (early) await send(h, c) })
    if (!early) await send(h, chat)
    const mine = liveIn(h, chat)
    h.push(mine, ev.started(), init, ev.text('On it.'))
    const id = await asked(h, mine, chat)
    await d1Reports(db).set(id, 'later', [null])
    h.push(mine, ev.failed('session_crashed'), ev.released(null))
    await settle()
    const next = await send(h, chat)
    await settled(id)
    await asksOf(h).deliver(id)
    const result = results(h, chat)[0]!
    expect(result).toMatchObject({ state: 'queued', claimed_at_ms: null })
    expect(h.core.stop(result.turn_id, by)).toEqual({ ok: true })
    expect(await rerun(h, next, what)).toMatchObject(STOPPED)
  }))

  it('an interrupt beside a long job on a message that works a little more as it lets go, then crashes, once the job is over', () => inAgent(async h => {
    const { chat, what, jobId, taking } = await sharedAnswer(h)
    const mine = await send(h, chat)
    await crashes(h, taking)
    h.push(mine, ev.started(), init)
    expect(h.core.interrupt(mine, by)).toEqual({ ok: true })
    await crashes(h, mine, true)
    h.core.cancelJob(jobId, by)
    await settle()
    expect(h.turn(mine)).toMatchObject({ person_stop: 1, recovered: 1 })
    expect(await rerun(h, await send(h, chat), what)).toMatchObject(STOPPED)
  }))

  it("and a Stop from before the object kept it on the answer's turn: filled once, as the column is added", () => inAgent(async h => {
    const { chat, what, taking } = await answerCrashed(h, true)
    await pressesStop(h, await send(h, chat), null)
    h.sql.exec('ALTER TABLE turns DROP COLUMN stopped_past')
    createAgentTables(h.sql)
    expect(h.turns().filter(t => t.stopped_past === 1).map(t => t.turn_id)).toEqual([taking])
    expect(await rerun(h, await send(h, chat), what)).toMatchObject(STOPPED)
    h.sql.exec('UPDATE turns SET stopped_past = 0')
    createAgentTables(h.sql)
    expect(h.turn(taking).stopped_past).toBe(0)
  }))

  it.each(['ends', 'is cancelled'])('beside a long job, which is still given it until it %s: then through a restart and a turn put back in the queue', how => inAgent(async h0 => {
    let h = h0
    const { chat, what, jobId, taking } = await sharedAnswer(h)
    const mine = await send(h, chat)
    await crashes(h, taking, true)
    expect(liveIn(h, chat)).toBe(mine)
    await pressesStop(h, mine, null)
    await h.tick(2 * MIN)
    const step = liveIn(h, chat)
    expect(h.turn(step).source).toBe('job')
    expect(await rerun(h, step, what)).toMatchObject({ answer: 'Both' })
    if (how === 'ends') h.core.jobs.endWhere('chat_id = ?', [chat], 'done')
    else h.core.cancelJob(jobId, by)
    h.push(step, ev.released(null, false))
    await settle()
    h = h.restart()
    wireJobs(h)
    h.usage.reserveAnswer = { refused: 'budget_busy' }
    const next = await send(h, chat)
    expect(h.turn(next).state).toBe('queued')
    h.usage.reserveAnswer = { reservedMicro: 250_000 }
    await h.tick(MIN)
    expect(h.turn(next).state).toBe('live')
    expect(await rerun(h, next, what)).toMatchObject(STOPPED)
  }))

  it.each([{ first: 'given its turn before the question', since: false }, { first: 'kept from starting since the answer', since: true }])("a Stop on an earlier message's waiting result holds only when that message had a turn since the answer: another result, $first", ({ since }) => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const [first, second] = [await asked(h, turnId, chat, 1), await asked(h, turnId, chat, 2)]
    for (const id of [first, second]) await d1Reports(db).set(id, 'later', [null])
    const settles = async (id: string) => { await settled(id); await asksOf(h).deliver(id); await settle() }
    await finish(h, turnId, 1)
    if (!since) {
      await settles(first)
      await finish(h, results(h, chat)[0]!.turn_id, 2)
    }
    const what = aQuestion()
    const asking = await send(h, chat)
    await asks(h, asking, what, 3)
    await crashes(h, await answered(h, asking, what), true)
    if (since) {
      h.usage.reserveAnswer = { refused: 'cap_reached' }
      await settles(first)
      h.usage.reserveAnswer = { reservedMicro: 250_000 }
      expect(results(h, chat)).toMatchObject([{ state: 'cancelled', start_json: null }])
    }
    const next = await send(h, chat)
    await settles(second)
    const waiting = results(h, chat).at(-1)!
    expect(waiting).toMatchObject({ state: 'queued', claimed_at_ms: null })
    expect(h.core.stop(waiting.turn_id, by)).toEqual({ ok: true })
    expect(await rerun(h, next, what)).toMatchObject(since ? STOPPED : { answer: 'Both' })
  }))
})
