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
//  7. a Stop that lands while a result's turn is being submitted is missed.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { auditInputSha256 } from '../../../shared/protocol/index.ts'
import type { AuditEntry } from '../../../shared/protocol/index.ts'
import { ASKER, fresh, outbox, requestCtx, rowOf, tagArgs, world } from '../../outbox/test-support.ts'
import { d1Chat, deferred, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { jobsOf, wireJobs } from '../../testing/brand-agent/job-kit.ts'
import { Asks, d1Reports, deliverTaskId } from './asks.ts'
import { resumeKey } from './called-off.ts'
import { ACTIONS_TOOL_PREFIX, recordInvocation } from './invocations.ts'

const db = env.DB
const TOOL = `${ACTIONS_TOOL_PREFIX}shopify_order_tag_add`
const SETTINGS = { model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium' as const, sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: [], webSearch: false, subagentModel: 'claude-sonnet-5-6' }
const by = { kind: 'person' as const, memberId: ASKER }
const cp = (n: number) => ({ mainEntries: n, lastUuid: `u${n}`, lastUuidIndex: n - 1 })
const maxTurns = (n: number) => [ev.started(), ev.tool('Bash'), ev.checkpoint(n, `u${n}`, n - 1), ev.finished('error_max_turns'), ev.released(cp(n))]

const asksOf = (h: Harness) => new Asks({
  sql: h.sql, scheduler: h.sched, db, core: h.core, now: () => h.clock.now,
  deps: { texts: { result: p => `${p.title} is ${p.state}.`, steps: p => `${p.title} ran.` }, settings: async () => SETTINGS, defaultSettings: async () => SETTINGS },
})

async function send(h: Harness, chat: string): Promise<string> {
  const a = await h.submit(chat, `key-${fresh('k').replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 60), { member: ASKER })
  if ('refused' in a) throw new Error(`submit refused: ${JSON.stringify(a)}`)
  await settle()
  return a.turnId
}

async function liveTurn(h: Harness): Promise<{ turnId: string; chat: string }> {
  const chat = `c_stop_${fresh('c')}`
  await d1Chat(chat, ASKER)
  const turnId = await send(h, chat)
  expect(h.turn(turnId).state).toBe('live')
  return { turnId, chat }
}

/** An action this live turn asked: its call admitted, its part in the chat. */
async function asked(h: Harness, turnId: string, chat: string, order = 1): Promise<string> {
  const args = tagArgs(order)
  const inputSha256 = await auditInputSha256(args)
  const toolUseId = fresh('toolu')
  const entry: AuditEntry = { hook: 'PreToolUse', toolName: TOOL, toolUseId, decision: 'allow', input: args, agentId: null, inputSha256 }
  recordInvocation(h.sql, turnId, entry, h.clock.now)
  expect(asksOf(h).admit(turnId, TOOL, inputSha256)).toMatchObject({ replay: false })
  const r = await outbox(db, () => h.clock.now).request(
    requestCtx({ nowMs: h.clock.now, chatId: chat, invocation: { runId: h.turn(turnId).run_id, turnId, toolUseId } }),
    { operation: 'shopify.order.tag_add', args }, { mode: 'tool' })
  if (r.outcome === 'refused') throw new Error(r.reason)
  expect(asksOf(h).noted(turnId, r.action.id)).toBe(true)
  return r.action.id
}

const settled = (id: string, state: 'sent' | 'denied' = 'sent') =>
  db.prepare("UPDATE outbox_actions SET state = ?, result_json = CASE WHEN ?1 = 'sent' THEN '{\"ref\":\"vip\"}' END WHERE id = ?").bind(state, id).run()

/** The waiter owns the action's report; `delivered`: it returned the final result to the turn. */
async function waited(h: Harness, turnId: string, id: string, delivered: boolean) {
  expect(asksOf(h).beginWait(turnId, id)).toMatchObject({ wait: true })
  expect(await d1Reports(db).set(id, 'tool', [null])).toBe(true)
  if (delivered) {
    await settled(id)
    asksOf(h).endWait(id, true)
  }
}

const reportOf = async (id: string) => (await rowOf(db, id))!.report
/** The turn ends done, its session saved. */
const finish = async (h: Harness, turnId: string, n: number) => {
  h.push(turnId, ev.started(), ev.checkpoint(n, `u${n}`, n - 1), ev.success(), ev.released(cp(n)))
  await settle()
}
/** The person stops the turn; its runner saves the session and lets go. */
const stopped = async (h: Harness, turnId: string, n: number) => {
  expect(h.core.stop(turnId, by)).toEqual({ ok: true })
  h.push(turnId, ev.released(cp(n)))
  await settle()
}
const results = (h: Harness, chat: string) => h.turns().filter(t => t.chat_id === chat && t.source === 'action')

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

describe('a Stop that lands while a result turn is being submitted (failure 7)', () => {
  it.each(['Stop', 'Cancel'] as const)('%s wins: no turn starts', how => inAgent(async h => {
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
