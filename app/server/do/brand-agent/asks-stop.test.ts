// What an action's result does once its asking turn was stopped, its job was cancelled, its turn ended at a limit or its
// chat's session is damaged, on the engine's real SQLite and the test D1. Ways it can fail:
//  1. a person's Stop is taken for a crash: the settled action starts a turn that carries the stopped task on, whether it
//     settled before the Stop, after it, or had its turn queued already; or a turn that really failed loses its one resume;
//  2. a cancelled job's task goes on, from an action its first turn asked (which names no job) or a result turn waiting;
//  3. a turn that ended at its limit has the results it already read told to it again, one turn each; or a result it
//     never got is taken for told;
//  4. a result that settles while the session is damaged is given up, or sent more than once after Start fresh;
//  5. Stop on a turn that only carries a task on (an action's result, an answered question) leaves the rest of that task
//     to start again: another result queued behind it, or one that settles later;
//  6. a card two turns asked for is called off with only one of them, so the turn nobody stopped never hears of it;
//  7. and 9.: what the agent is told and asked for afterwards, in asks-owed.test.ts;
//  8. a Stop that lands while a result's turn is being submitted is missed;
// 10. an answered question's turn stopped before its session moved past the call that asked leaves the chat there, so the
//     next message carries the stopped task on before it is read; the same when a later turn was taking the answer in; or an end
//     nobody asked for, one after it moved, a new message, or a Stop beside a long job drops a session still in use.
import { beforeEach, describe, expect, it } from 'vitest'
import { rowOf, world } from '../../outbox/test-support.ts'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import { SEC, deferred, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { jobsOf, wireJobs } from '../../testing/brand-agent/job-kit.ts'
import { d1Reports, deliverTaskId } from './asks.ts'
import { resumeKey } from './called-off.ts'
import { db, by, cp, maxTurns, asksOf, send, liveTurn, asked, settled, waited, reportOf, finish, stopped, results, jobResultTurn } from '../../testing/brand-agent/stop-kit.ts'

beforeEach(async () => { await world(db) })

describe("a person's Stop (failure 1)", () => {
  it('a change that settled before the Stop starts no turn, though the turn had read its result', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await waited(h, turnId, id, true)
    expect(h.core.stop(turnId, by)).toEqual({ ok: true })
    h.push(turnId, ev.released(cp(2)))
    await settle()
    await asksOf(h).turnEnded(turnId)
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toEqual([])
    expect(await reportOf(id)).toBe('none')
  }))

  it('a change that goes out only after the Stop starts no turn', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await waited(h, turnId, id, false)
    h.core.stop(turnId, by)
    h.push(turnId, ev.released(cp(2)))
    await settle()
    await asksOf(h).turnEnded(turnId)
    await asksOf(h).deliver(id)
    await settled(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toEqual([])
    expect(await reportOf(id)).toBe('none')
  }))

  it('a result turn already queued behind the turn goes with it, and a message the person queued still runs', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    // The wait ran out before the answer came, so the result came as a turn of its own while the asking one worked on.
    await d1Reports(db).set(id, 'later', [null])
    await settled(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toMatchObject([{ state: 'queued' }])
    const mine = await send(h, chat)
    h.core.stop(turnId, by)
    h.push(turnId, ev.released(cp(2)))
    await settle()
    expect(results(h, chat)).toMatchObject([{ state: 'ended', outcome: 'stopped', started_at_ms: null }])
    expect(h.turn(mine).state).toBe('live')
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toHaveLength(1)
  }))

  it('a waiting message the person takes back goes alone: the result turn queued beside it still runs', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await d1Reports(db).set(id, 'later', [null])
    await settled(id)
    await asksOf(h).deliver(id)
    const mine = await send(h, chat)
    expect(h.core.stop(mine, by)).toEqual({ ok: true })
    await finish(h, turnId, 2)
    expect(h.turn(mine)).toMatchObject({ outcome: 'stopped', started_at_ms: null })
    expect(results(h, chat)).toMatchObject([{ client_key: resumeKey(id), state: 'live' }])
  }))

  it('a card asked again in a later turn answers to that turn, not to the stopped one', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    h.core.stop(turnId, by)
    h.push(turnId, ev.released(cp(2)))
    await settle()
    const again = await send(h, chat)
    h.clock.now += 1_000
    expect(asksOf(h).noted(again, id)).toBe(true)
    h.push(again, ev.started(), ev.checkpoint(3, 'u3', 2), ev.success(), ev.released(cp(3)))
    await settle()
    await settled(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat).map(t => t.client_key)).toEqual([resumeKey(id)])
  }))

  it('a turn that failed still gets its one result turn', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await waited(h, turnId, id, true)
    h.push(turnId, ev.started(), ev.finished('error_during_execution'), ev.released(cp(2)))
    await settle()
    await asksOf(h).turnEnded(turnId)
    await asksOf(h).deliver(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat).map(t => t.client_key)).toEqual([resumeKey(id)])
    expect(await reportOf(id)).toBe('resume')
  }))
})

describe('a cancelled job, asked before its turn became the job (failure 2)', () => {
  /** A person's turn asks, hits its step limit and becomes a job whose first step is live. */
  async function job(h: Harness) {
    wireJobs(h)
    const t = await liveTurn(h)
    const id = await asked(h, t.turnId, t.chat)
    expect((await rowOf(db, id))!.job_id).toBeNull()
    h.push(t.turnId, ...maxTurns(3))
    await settle()
    await h.tick(0)
    const step = h.turns().find(x => x.chat_id === t.chat && x.state === 'live')!
    return { ...t, id, jobId: jobsOf(h)[0]!.job_id, step: step.turn_id }
  }

  it.each(['denied', 'sent'] as const)('its card, %s after Cancel, starts no turn', state => inAgent(async h => {
    const { chat, id, jobId, step } = await job(h)
    h.core.cancelJob(jobId, by)
    h.push(step, ev.checkpoint(5, 'u5', 4), ev.released(cp(5)))
    await settle()
    expect(h.sql.exec('SELECT session FROM chat_state WHERE chat_id = ?', chat).one().session).toBe('resumable')
    await settled(id, state)
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toEqual([])
    expect(await reportOf(id)).toBe('none')
  }))

  it('Cancel stops the result turn waiting behind the job', () => inAgent(async h => {
    const { chat, id, jobId } = await job(h)
    await settled(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toMatchObject([{ state: 'queued', asked_job_id: jobId }])
    h.core.cancelJob(jobId, by)
    expect(results(h, chat)).toMatchObject([{ state: 'ended', outcome: 'stopped' }])
  }))

  it('a result held back by a pause, which ended its job, starts no turn once the brand is resumed', () => inAgent(async h => {
    const { chat, id, step } = await job(h)
    await settled(id)
    await asksOf(h).deliver(id)
    await h.core.pause(by)
    h.push(step, ev.checkpoint(5, 'u5', 4), ev.released(cp(5)))
    await settle()
    await h.core.resume(by)
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toMatchObject([{ state: 'cancelled' }])
    expect(await reportOf(id)).toBe('none')
  }))
})

describe('a turn that ended at its limit (failure 3)', () => {
  it('results it read before its saved end are not told again; one it never got is', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const read = [await asked(h, turnId, chat, 1), await asked(h, turnId, chat, 2)]
    for (const id of read) await waited(h, turnId, id, true)
    const missed = await asked(h, turnId, chat, 3)
    await waited(h, turnId, missed, false)
    await settled(missed)
    h.push(turnId, ...maxTurns(3))
    await settle()
    expect(h.turn(turnId)).toMatchObject({ outcome: 'failed', failure: 'max_turns' })
    await asksOf(h).turnEnded(turnId)
    for (const id of [...read, missed]) await asksOf(h).deliver(id)
    expect(await Promise.all(read.map(reportOf))).toEqual(['tool', 'tool'])
    expect(results(h, chat).map(t => t.client_key)).toEqual([resumeKey(missed)])
  }))

  it('a limit end whose session did not save has its results told again', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await waited(h, turnId, id, true)
    h.push(turnId, ev.started(), ev.tool('Bash'), ev.mirrorError(), ev.finished('error_max_turns'), ev.released(null))
    await settle()
    await asksOf(h).turnEnded(turnId)
    expect(await reportOf(id)).toBe('later')
  }))
})

describe('a damaged session (failure 4)', () => {
  it('a result that settles meanwhile is kept, asks nothing while it waits, and is told once after Start fresh', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    h.push(turnId, ev.started(), ev.tool('Bash'), ev.mirrorError(), ev.success(), ev.released(null))
    await settle()
    expect(h.sql.exec('SELECT session FROM chat_state WHERE chat_id = ?', chat).one().session).toBe('damaged')
    await settled(id)
    h.sched.cancel(deliverTaskId(id))
    await asksOf(h).deliver(id)
    expect(await reportOf(id)).toBe('resume')
    expect(results(h, chat)).toEqual([])
    const due = () => h.dueTasks().filter(t => t.id === deliverTaskId(id))
    expect(due()).toEqual([])
    h.core.addSessionResetHook(c => asksOf(h).onSessionReset(c))
    expect(h.core.resetSession(chat, by)).toEqual({ ok: true })
    expect(due()).toEqual([{ id: deliverTaskId(id), due_at_ms: h.clock.now }])
    await asksOf(h).deliver(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat).map(t => t.client_key)).toEqual([resumeKey(id)])
  }))
})

describe("Stop on a turn that carries a task on (failure 5)", () => {
  /** A turn asked for two changes and ended; the first one's result turn is live. */
  async function carrying(h: Harness) {
    const { turnId, chat } = await liveTurn(h)
    const [x, y] = [await asked(h, turnId, chat, 1), await asked(h, turnId, chat, 2)]
    for (const id of [x, y]) await d1Reports(db).set(id, 'later', [null])
    await finish(h, turnId, 2)
    await settled(x)
    await asksOf(h).deliver(x)
    await settle()
    const first = results(h, chat)[0]!
    expect(first.state).toBe('live')
    return { turnId, chat, x, y, first: first.turn_id }
  }

  it('the next result, queued behind it, never starts, and a message the person queued does', () => inAgent(async h => {
    const { chat, y, first } = await carrying(h)
    await settled(y)
    await asksOf(h).deliver(y)
    const mine = await send(h, chat)
    await stopped(h, first, 3)
    expect(results(h, chat)).toMatchObject([{ outcome: 'stopped' }, { client_key: resumeKey(y), outcome: 'stopped', started_at_ms: null }])
    expect(h.turn(mine).state).toBe('live')
  }))

  it('a change that settles only after it starts no turn', () => inAgent(async h => {
    const { chat, y, first } = await carrying(h)
    await stopped(h, first, 3)
    await settled(y)
    await asksOf(h).deliver(y)
    expect(results(h, chat)).toHaveLength(1)
    expect(await reportOf(y)).toBe('none')
  }))

  it('it holds up the chain: a result of a result', () => inAgent(async h => {
    const { chat, y, first } = await carrying(h)
    const z = await asked(h, first, chat, 3)
    await d1Reports(db).set(z, 'later', [null])
    await finish(h, first, 3)
    await settled(z)
    await asksOf(h).deliver(z)
    await settle()
    const second = results(h, chat).find(t => t.client_key === resumeKey(z))!
    expect(second.state).toBe('live')
    await stopped(h, second.turn_id, 4)
    await settled(y)
    await asksOf(h).deliver(y)
    expect(results(h, chat).map(t => t.client_key)).toEqual([resumeKey(results(h, chat)[0]!.client_key.slice(4)), resumeKey(z)])
  }))

  it("it ends the task's long job too, and an interrupt stays an interrupt", () => inAgent(async h => {
    wireJobs(h)
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await d1Reports(db).set(id, 'later', [null])
    h.push(turnId, ...maxTurns(3))
    await settle()
    await h.tick(0)
    await settled(id)
    await asksOf(h).deliver(id)
    // The job's step hits its own limit, and the result's turn runs before the next step.
    h.push(h.turns().find(x => x.chat_id === chat && x.state === 'live')!.turn_id, ...maxTurns(5))
    await settle()
    const result = results(h, chat)[0]!
    expect(result.state).toBe('live')
    expect(jobsOf(h)).toMatchObject([{ state: 'running' }])
    expect(h.core.interrupt(result.turn_id, by)).toEqual({ ok: true })
    expect(jobsOf(h)).toMatchObject([{ state: 'ended', outcome: 'cancelled' }])
    expect(h.turn(result.turn_id)).toMatchObject({ state: 'live', fenced: 0, interrupt_asked: 1 })
  }))

  it("it holds for an answered question's turn", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await d1Reports(db).set(id, 'later', [null])
    h.push(turnId, ev.started(), ev.deferred(), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released(cp(2)))
    await settle()
    expect(await h.core.resumeDeferred(chat, 'allow', `q_${turnId.slice(2)}`)).not.toHaveProperty('refused')
    await settle()
    const resumed = h.turns().find(t => t.chat_id === chat && t.source === 'question')!
    expect(resumed.state).toBe('live')
    await stopped(h, resumed.turn_id, 3)
    await settled(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toEqual([])
  }))
})

describe("Stop on an answered question's turn that still waits to start (failure 5)", () => {
  it('ends the whole task', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await d1Reports(db).set(id, 'later', [null])
    // The runner hasn't let go of the asking turn, so the answer's turn is queued.
    h.push(turnId, ev.started(), ev.deferred(), ev.checkpoint(2, 'u2', 1), ev.success())
    await settle()
    expect(await h.core.resumeDeferred(chat, 'allow', `q_${turnId.slice(2)}`)).not.toHaveProperty('refused')
    const resumed = h.turns().find(t => t.chat_id === chat && t.source === 'question')!
    expect(resumed.state).toBe('queued')
    expect(h.core.stop(resumed.turn_id, by)).toEqual({ ok: true })
    h.push(turnId, ev.released(cp(2)))
    await settle()
    await settled(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toEqual([])
  }))
})

describe('a card two turns asked for (failure 6)', () => {
  async function shared(h: Harness) {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await d1Reports(db).set(id, 'later', [null])
    await finish(h, turnId, 2)
    const later = await send(h, chat)
    h.clock.now += 1_000
    expect(asksOf(h).noted(later, id)).toBe(true)
    return { turnId, chat, id, later }
  }

  it('Stop on the later one leaves the earlier one its result', () => inAgent(async h => {
    const { chat, id, later } = await shared(h)
    await stopped(h, later, 3)
    await settled(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat).map(t => t.client_key)).toEqual([resumeKey(id)])
  }))

  it("its result's turn, already queued, stays too", () => inAgent(async h => {
    const { chat, id, later } = await shared(h)
    await settled(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toMatchObject([{ state: 'queued' }])
    await stopped(h, later, 3)
    expect(results(h, chat)).toMatchObject([{ state: 'live' }])
  }))

  it("a cancelled job's card asked for again in a new message answers to that message", () => inAgent(async h => {
    wireJobs(h)
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...maxTurns(3))
    await settle()
    await h.tick(0)
    const step = h.turns().find(x => x.chat_id === chat && x.state === 'live')!.turn_id
    const jobId = jobsOf(h)[0]!.job_id
    const id = await asked(h, step, chat)
    await db.prepare("UPDATE outbox_actions SET job_id = ?, report = 'later' WHERE id = ?").bind(jobId, id).run()
    h.core.cancelJob(jobId, by)
    h.push(step, ev.checkpoint(5, 'u5', 4), ev.released(cp(5)))
    await settle()
    const again = await send(h, chat)
    h.clock.now += 1_000
    expect(asksOf(h).noted(again, id)).toBe(true)
    await finish(h, again, 6)
    await settled(id)
    await asksOf(h).deliver(id)
    expect(results(h, chat)).toMatchObject([{ client_key: resumeKey(id), asked_job_id: null }])
  }))
})

describe('a Stop that lands while a result turn is being submitted (failure 8)', () => {
  it.each(['Stop', 'Cancel'] as const)('%s wins: no turn starts, and the result waits for the next message', how => inAgent(async h => {
    wireJobs(h)
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await d1Reports(db).set(id, 'later', [null])
    let live = turnId
    if (how === 'Cancel') {
      h.push(turnId, ...maxTurns(3))
      await settle()
      await h.tick(0)
      live = h.turns().find(x => x.chat_id === chat && x.state === 'live')!.turn_id
    }
    await settled(id)
    const gate = deferred()
    h.chatCheck.gate = gate.promise
    const pass = asksOf(h).deliver(id)
    await expect.poll(() => reportOf(id)).toBe('resume')
    await settle()
    if (how === 'Stop') h.core.stop(live, by)
    else h.core.cancelJob(jobsOf(h)[0]!.job_id, by)
    gate.resolve()
    await pass
    expect(results(h, chat)).toEqual([])
    expect(await reportOf(id)).toBe('none')
  }))
})

describe("the message after a Stop on an answered question's turn (failure 10)", () => {
  const startOf = (h: Harness, turnId: string) => JSON.parse(h.turn(turnId).start_json!) as { sessionId: string; expect: { mainEntries: number } | null; prompt: string }
  /** The query started: the CLI's first message, before anything of the session changed. */
  const init: RunEventBody = { type: 'sdk', truncated: false, message: { type: 'system', subtype: 'init' } }
  const asksLast = [ev.started(), ev.deferred(), ev.checkpoint(2, 'u2', 1), ev.success()]
  const answer = async (h: Harness, turnId: string, chat: string): Promise<string> => {
    const a = await h.core.resumeDeferred(chat, 'allow', `q_${turnId.slice(2)}`)
    if ('refused' in a) throw new Error(`resume refused: ${JSON.stringify(a)}`)
    await settle()
    return a.turnId
  }
  /** It starts on a session of its own, which holds no call to run again, with the person's words. */
  const startsFresh = (h: Harness, asking: string, next: string) => {
    expect(h.turn(next)).toMatchObject({ state: 'live', resume_json: null })
    const start = startOf(h, next)
    expect(start.expect).toBeNull()
    expect(start.sessionId).not.toBe(h.turn(asking).session_id)
    expect(start.prompt).toContain(h.turn(next).text)
  }

  /** Where the answer's turn stands when the person ends it, and what its runner says after. */
  const cases: { at: string; state: string; released: boolean; started?: true; place?: Harness['pool']['placeAnswer']; end: (h: Harness, turnId: string) => unknown; after: (h: Harness, turnId: string) => unknown }[] = [
    { at: 'Stop while it is queued', state: 'queued', released: false, end: (h, t) => h.core.stop(t, by), after: () => {} },
    { at: 'an interrupt while it is queued', state: 'queued', released: false, end: (h, t) => h.core.interrupt(t, by), after: () => {} },
    { at: 'Stop while it waits for a runner', state: 'starting', released: true, place: { queued: true }, end: (h, t) => h.core.stop(t, by), after: () => {} },
    { at: 'Stop while its placement is out', state: 'starting', released: true, place: () => new Promise(() => {}), end: (h, t) => h.core.stop(t, by), after: (h, t) => h.push(t, ev.released(null, false)) },
    { at: 'Stop while it is live, before its query', state: 'live', released: true, end: (h, t) => h.core.stop(t, by), after: (h, t) => h.push(t, ev.released(null, false)) },
    { at: 'Stop while it is live, its runner naming the session it resumed', state: 'live', released: true, end: (h, t) => h.core.stop(t, by), after: (h, t) => h.push(t, ev.released(cp(2), false)) },
    { at: 'Stop while it is live, its runner never heard again', state: 'live', released: true, end: (h, t) => h.core.stop(t, by), after: h => h.tick(61_000) },
    { at: 'an interrupt while it is live, before its query', state: 'live', released: true, end: (h, t) => h.core.interrupt(t, by), after: (h, t) => h.push(t, ev.failed('interrupted'), ev.released(null, false)) },
    { at: 'Stop once its query started, the session unmoved', state: 'live', released: true, started: true, end: (h, t) => h.core.stop(t, by), after: (h, t) => h.push(t, ev.checkpoint(2, 'u2', 1), ev.released(cp(2))) },
    { at: 'Stop once its query started, no checkpoint after', state: 'live', released: true, started: true, end: (h, t) => h.core.stop(t, by), after: (h, t) => h.push(t, ev.released(null)) },
    { at: 'Stop once its query started, no word after', state: 'live', released: true, started: true, end: (h, t) => h.core.stop(t, by), after: h => h.tick(61_000) },
    { at: 'an interrupt once its query started, the session unmoved', state: 'live', released: true, started: true, end: (h, t) => h.core.interrupt(t, by), after: (h, t) => h.push(t, ev.finished('error_during_execution'), ev.released(cp(2))) },
    { at: 'an interrupt once its query started, the session crashed', state: 'live', released: true, started: true, end: (h, t) => h.core.interrupt(t, by), after: (h, t) => h.push(t, ev.failed('session_crashed'), ev.released(null)) },
  ]
  it.each(cases)('one queued behind the question starts fresh: $at', c => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const mine = await send(h, chat)
    h.push(turnId, ...asksLast, ...(c.released ? [ev.released(cp(2))] : []))
    await settle()
    expect(h.turn(mine).state).toBe('queued')
    if (c.place !== undefined) h.pool.placeAnswer = c.place
    const resumed = await answer(h, turnId, chat)
    expect(h.turn(resumed).state).toBe(c.state)
    h.pool.placeAnswer = { admitted: 'runner-0' }
    if (c.started) h.push(resumed, ev.started(), init)
    expect(c.end(h, resumed)).toEqual({ ok: true })
    await c.after(h, resumed)
    // The asking turn's own release comes after the Stop, with the session as the question left it.
    if (!c.released) h.push(turnId, ev.released(cp(2)))
    await settle()
    startsFresh(h, turnId, mine)
  }))

  it.each([
    { at: 'queued', released: false, started: false }, { at: 'live, before its query', released: true, started: false }, { at: 'live, its query started', released: true, started: true },
  ])("one queued behind a long job's question starts fresh after Cancel, the answer's turn $at", ({ released, started }) => inAgent(async h => {
    wireJobs(h)
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...maxTurns(1))
    await settle()
    await h.tick(0)
    const step = h.turns().find(x => x.chat_id === chat && x.state === 'live')!.turn_id
    const mine = await send(h, chat)
    h.push(step, ...asksLast, ...(released ? [ev.released(cp(2))] : []))
    await settle()
    const resumed = await answer(h, step, chat)
    expect(h.turn(resumed)).toMatchObject({ state: released ? 'live' : 'queued', job_id: jobsOf(h)[0]!.job_id })
    if (started) h.push(resumed, ev.started(), init)
    h.core.cancelJob(jobsOf(h)[0]!.job_id, by)
    h.push(released ? resumed : step, ev.released(released && !started ? null : cp(2), started || !released))
    await settle()
    startsFresh(h, step, mine)
  }))

  it('one the person writes after the Stop starts fresh', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...asksLast)
    await settle()
    expect(h.core.stop(await answer(h, turnId, chat), by)).toEqual({ ok: true })
    h.push(turnId, ev.released(cp(2)))
    await settle()
    startsFresh(h, turnId, await send(h, chat))
  }))

  it("one sent while the answer's turn starts takes the answer in first, on the task's session: it is no Stop", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...asksLast, ev.released(cp(2)))
    await settle()
    const resumed = await answer(h, turnId, chat)
    const mine = await h.submit(chat, 'key-takes-its-place', { member: by.memberId, priority: 'now' })
    if ('refused' in mine) throw new Error(`submit refused: ${JSON.stringify(mine)}`)
    h.push(resumed, ev.failed('interrupted'), ev.released(null, false))
    await settle()
    expect(h.turn(resumed)).toMatchObject({ outcome: 'interrupted', person_stop: 0 })
    expect(startOf(h, mine.turnId)).toMatchObject({ sessionId: h.turn(turnId).session_id, expect: { mainEntries: 2 } })
    expect(h.core.answerStands(mine.turnId, `q_${turnId.slice(2)}`)).toBe(true)
  }))

  /** The answer's turn crashes before its session moves: the chat's next turn is the one to take the answer in. */
  const crashed = [ev.started(), init, ev.failed('session_crashed'), ev.released(null)]

  it.each(['Stop', 'an interrupt'] as const)("one after %s on a message that was taking in a crashed turn's answer starts fresh", how => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...asksLast, ev.released(cp(2)))
    await settle()
    h.push(await answer(h, turnId, chat), ...crashed)
    await settle()
    const mine = await send(h, chat)
    expect(startOf(h, mine).expect).toMatchObject({ mainEntries: 2 })
    expect(how === 'Stop' ? h.core.stop(mine, by) : h.core.interrupt(mine, by)).toEqual({ ok: true })
    h.push(mine, ev.released(cp(2)))
    await settle()
    startsFresh(h, turnId, await send(h, chat))
  }))

  /** The same, after it took the answer in and worked: only a turn's end sends a checkpoint, so the chat's still names the call. */
  const worked = [ev.started(), init, ev.tool('Bash'), ev.text('half way')]
  const sessionOf = (h: Harness, chat: string) => h.sql.exec('SELECT session FROM chat_state WHERE chat_id = ?', chat).one().session
  /** The next message carries on the session that holds the work; the answer itself stays called off. */
  const carriesOn = async (h: Harness, asking: string, chat: string) => {
    const next = await send(h, chat)
    expect(startOf(h, next)).toMatchObject({ sessionId: h.turn(asking).session_id, expect: { mainEntries: 2 } })
    expect(h.core.answerStands(next, `q_${asking.slice(2)}`)).toBe(false)
  }
  /** A long job's step asked, and the answer's turn is live. */
  async function jobAnswered(h: Harness) {
    wireJobs(h)
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...maxTurns(1))
    await settle()
    await h.tick(0)
    const step = h.turns().find(x => x.chat_id === chat && x.state === 'live')!.turn_id
    h.push(step, ...asksLast, ev.released(cp(2)))
    await settle()
    return { chat, step, resumed: await answer(h, step, chat), jobId: jobsOf(h)[0]!.job_id }
  }

  it("Cancel in the last seconds of an answer's turn that worked on and lost its container keeps the session", () => inAgent(async h => {
    const { chat, step, resumed, jobId } = await jobAnswered(h)
    h.push(resumed, ...worked)
    h.pool.runnerTurns.set('runner-0', [resumed])
    h.core.containerExited('runner-0', 1, true)
    expect(h.turn(resumed)).toMatchObject({ state: 'ending', failure: 'session_crashed' })
    h.core.cancelJob(jobId, by)
    await h.tick(61_000)
    await carriesOn(h, step, chat)
  }))

  it("Cancel as the job's next step starts, after an answer's turn that worked on and crashed, keeps the session", () => inAgent(async h => {
    const { chat, step, resumed, jobId } = await jobAnswered(h)
    h.push(resumed, ...worked, ev.failed('session_crashed'), ev.released(null))
    await settle()
    await h.tick(0)
    const retry = h.turns().find(x => x.chat_id === chat && x.state === 'live')!.turn_id
    h.core.cancelJob(jobId, by)
    h.push(retry, ev.released(null, false))
    await settle()
    await carriesOn(h, step, chat)
  }))

  it("Stop on the message after an answer's turn that worked on and crashed keeps the session", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...asksLast, ev.released(cp(2)))
    await settle()
    h.push(await answer(h, turnId, chat), ...worked, ev.failed('session_crashed'), ev.released(null))
    await settle()
    const mine = await send(h, chat)
    expect(h.core.stop(mine, by)).toEqual({ ok: true })
    h.push(mine, ev.released(null, false))
    await settle()
    await carriesOn(h, turnId, chat)
  }))

  it.each([{ clock: 'going', ms: SEC }, { clock: 'standing still', ms: 0 }])("Stop on an earlier message's result, put back in the queue behind a message that worked on past the answer and crashed, keeps the session (the clock $clock)", ({ ms }) => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    h.push(turnId, ev.checkpoint(1, 'u1', 0), ev.success(), ev.released(cp(1)))
    await settle()
    const asking = await send(h, chat)
    h.push(asking, ...asksLast, ev.released(cp(2)))
    await settle()
    h.push(await answer(h, asking, chat), ...crashed)
    await settle()
    const free = h.usage.reserveAnswer
    h.usage.reserveAnswer = { refused: 'budget_busy' }
    await settled(id)
    await asksOf(h).deliver(id)
    await settle()
    const back = results(h, chat)[0]!.turn_id
    expect(h.turn(back)).toMatchObject({ state: 'queued', claimed_at_ms: h.clock.now })
    h.usage.reserveAnswer = free
    h.clock.now += SEC
    const first = await h.submit(chat, 'key-goes-first', { member: by.memberId, priority: 'now' })
    if ('refused' in first) throw new Error(`submit refused: ${JSON.stringify(first)}`)
    await settle()
    h.push(first.turnId, ...worked)
    // A deploy keeps the result waiting as the message ahead of it crashes.
    h.core.drain()
    h.clock.now += ms
    h.push(first.turnId, ev.failed('session_crashed'), ev.released(null))
    await settle()
    expect(h.turn(back).state).toBe('queued')
    expect(h.core.stop(back, by)).toEqual({ ok: true })
    await h.core.warmup()
    await h.tick(SEC)
    await carriesOn(h, asking, chat)
  }))

  it('Cancel while a message works on past the answer keeps the session when that message then crashes', () => inAgent(async h => {
    const { chat, step, resumed, jobId } = await jobAnswered(h)
    const mine = await h.submit(chat, 'key-works-past', { member: by.memberId, priority: 'now' })
    if ('refused' in mine) throw new Error(`submit refused: ${JSON.stringify(mine)}`)
    h.push(resumed, ev.failed('interrupted'), ev.released(null, false))
    await settle()
    h.push(mine.turnId, ...worked)
    h.core.cancelJob(jobId, by)
    h.push(mine.turnId, ev.failed('session_crashed'), ev.released(null))
    await settle()
    expect(h.turn(mine.turnId)).toMatchObject({ person_stop: 0, recovered: 1 })
    await carriesOn(h, step, chat)
  }))

  it("a Stop on an answer's turn that had worked on, ending with no checkpoint, leaves the session damaged as ever", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...asksLast, ev.released(cp(2)))
    await settle()
    const resumed = await answer(h, turnId, chat)
    h.push(resumed, ...worked)
    expect(h.core.stop(resumed, by)).toEqual({ ok: true })
    h.push(resumed, ev.released(null))
    await settle()
    expect(sessionOf(h, chat)).toBe('damaged')
  }))

  it('a message that fails by itself with no checkpoint, after its job was cancelled, leaves the session damaged as ever', () => inAgent(async h => {
    const job = await jobAnswered(h)
    const mine = await h.submit(job.chat, 'key-fails-itself', { member: by.memberId, priority: 'now' })
    if ('refused' in mine) throw new Error(`submit refused: ${JSON.stringify(mine)}`)
    h.push(job.resumed, ev.failed('interrupted'), ev.released(null, false))
    await settle()
    h.push(mine.turnId, ev.started(), init)
    h.core.cancelJob(job.jobId, by)
    h.push(mine.turnId, ev.failed('sdk_error'), ev.released(null))
    await settle()
    expect(h.turn(mine.turnId)).toMatchObject({ person_stop: 0, failure: 'sdk_error' })
    expect(sessionOf(h, job.chat)).toBe('damaged')
  }))

  it.each([{ at: 'queued', released: false }, { at: 'live', released: true }])("Cancel on a long job ends the answer's turn, $at, when a card's result turn had asked: the next message starts fresh", ({ at, released }) => inAgent(async h => {
    const { chat, result, jobId } = await jobResultTurn(h)
    h.push(result, ...asksLast, ...(released ? [ev.released(cp(2))] : []))
    await settle()
    const resumed = await answer(h, result, chat)
    expect(h.turn(resumed)).toMatchObject({ state: at, job_id: null })
    if (released) h.push(resumed, ...worked.slice(0, 2))
    h.core.cancelJob(jobId, by)
    expect(h.turn(resumed)).toMatchObject({ outcome: 'stopped', person_stop: 1 })
    h.push(released ? resumed : result, ev.released(released ? null : cp(2)))
    await settle()
    expect(h.turn(resumed)).toMatchObject({ state: 'ended', outcome: 'stopped' })
    startsFresh(h, result, await send(h, chat))
  }))

  it.each(['Stop', 'an interrupt'] as const)("%s on a card's result turn that was taking in a job's answer ends the job, and the next message starts fresh", how => inAgent(async h => {
    wireJobs(h)
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    h.push(turnId, ...maxTurns(1))
    await settle()
    await h.tick(0)
    const step = h.turns().find(x => x.chat_id === chat && x.state === 'live')!.turn_id
    h.push(step, ...asksLast, ev.released(cp(2)))
    await settle()
    const resumed = await answer(h, step, chat)
    await settled(id)
    await asksOf(h).deliver(id)
    h.push(resumed, ...crashed)
    await settle()
    const taking = results(h, chat)[0]!
    expect(taking).toMatchObject({ state: 'live', job_id: null })
    expect(startOf(h, taking.turn_id).expect).toMatchObject({ mainEntries: 2 })
    expect(how === 'Stop' ? h.core.stop(taking.turn_id, by) : h.core.interrupt(taking.turn_id, by)).toEqual({ ok: true })
    expect(jobsOf(h)).toMatchObject([{ state: 'ended', outcome: 'cancelled' }])
    h.push(taking.turn_id, ...(how === 'Stop' ? [] : [ev.failed('interrupted')]), ev.released(null, false))
    await settle()
    startsFresh(h, step, await send(h, chat))
  }))

  it('a waiting message taken back leaves the answer to the turn that takes it in', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...asksLast, ev.released(cp(2)))
    await settle()
    h.push(await answer(h, turnId, chat), ...crashed)
    await settle()
    const [taking, waiting] = [await send(h, chat), await send(h, chat)]
    expect(h.core.stop(waiting, by)).toEqual({ ok: true })
    h.push(taking, ...crashed)
    await settle()
    expect(startOf(h, await send(h, chat)).expect).toMatchObject({ mainEntries: 2 })
    expect(h.core.answerStands(taking, `q_${turnId.slice(2)}`)).toBe(true)
  }))

  it.each([
    { at: 'queued', state: 'queued' }, { at: 'live, before its query', state: 'live' }, { at: 'live, its query started and no checkpoint after', state: 'live', started: true },
  ])("a long job the question isn't part of keeps its session when the answer's turn is stopped $at", ({ state, started }) => inAgent(async h => {
    wireJobs(h)
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...maxTurns(3))
    await settle()
    await h.tick(0)
    const step = h.turns().find(x => x.chat_id === chat && x.state === 'live')!.turn_id
    const mine = await send(h, chat)
    h.push(step, ...maxTurns(8))
    await settle()
    await h.tick(0)
    expect(h.turn(mine)).toMatchObject({ state: 'live', job_id: null })
    h.push(mine, ev.started(), ev.deferred(), ev.checkpoint(10, 'u10', 9), ev.success(), ...(state === 'live' ? [ev.released(cp(10))] : []))
    await settle()
    const resumed = await answer(h, mine, chat)
    expect(h.turn(resumed)).toMatchObject({ state, job_id: null })
    if (started) h.push(resumed, ev.started(), init)
    expect(h.core.stop(resumed, by)).toEqual({ ok: true })
    h.push(state === 'live' ? resumed : mine, ev.released(state === 'live' ? null : cp(10), state !== 'live' || started === true))
    await settle()
    await h.tick(61_000)
    const next = h.turns().find(x => x.chat_id === chat && x.state === 'live')!
    expect(jobsOf(h)).toMatchObject([{ job_id: next.job_id, state: 'running' }])
    expect(startOf(h, next.turn_id)).toMatchObject({ sessionId: h.turn(step).session_id, expect: { mainEntries: 10 } })
    expect(h.core.answerStands(next.turn_id, `q_${mine.slice(2)}`)).toBe(false)
  }))

  it.each([
    { what: 'the Stop came after its session moved on', events: [ev.started(), ev.text('On it.')], stop: true, end: [ev.released(cp(3))], entries: 3 },
    { what: 'the session moved on, its query never seen', events: [ev.started()], stop: true, end: [ev.released(cp(3), false)], entries: 3 },
    { what: 'the turn failed by itself, its answer still owed', events: [ev.started()], stop: false, end: [ev.failed('protocol'), ev.released(null, false)], entries: 2 },
  ])('keeps the session when $what', c => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    h.push(turnId, ...asksLast, ev.released(cp(2)))
    await settle()
    const resumed = await answer(h, turnId, chat)
    h.push(resumed, ...c.events)
    if (c.stop) expect(h.core.stop(resumed, by)).toEqual({ ok: true })
    h.push(resumed, ...c.end)
    await settle()
    expect(startOf(h, await send(h, chat))).toMatchObject({ sessionId: h.turn(turnId).session_id, expect: { mainEntries: c.entries } })
  }))
})
