// A job that ran out, and the turns that come after it, on the BrandAgent's real SQLite with the port fakes and a fake
// texts port. Ways it can fail, written down first:
//  1. a job ends on its budget or its 8 hours while an action waits; the action's result turn then hits its step limit
//     and becomes a new job, with a new budget and a new 8 hours nobody asked for (also when a later job in the chat
//     ended `done` before the result came);
//  2. the same rule keeps a person's own message, or the resume of a task asked outside the spent job, from becoming a
//     job;
//  3. a waiting job shows the deadline from before its wait, though its clock is stopped.
import { beforeEach, describe, expect, it } from 'vitest'
import { setTimings } from '@test-controls'
import { MEMBER, MIN, d1Chat, ev, fullAnswer, inAgent, settle } from '../../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../../testing/brand-agent/core-harness.ts'
import { CARRY_ON, allEvents, jobsOf, wireJobs, cp, maxTurns } from '../../../testing/brand-agent/job-kit.ts'
import type { SubmitTurn } from '../ports.ts'
import { deadlineTaskId } from './engine.ts'
import { JOB_DONE_LINE } from './rules.ts'
import type { RunEventBody } from '../../../../shared/protocol/index.ts'

let CHAT = ''
let chats = 0
beforeEach(() => { CHAT = `c_spent${++chats}_${Math.random().toString(36).slice(2, 8)}` })
const HOUR = 60 * MIN

const deferredEnd = (n: number): RunEventBody[] => [ev.started(), ev.tool('Bash'), ev.deferred(), ev.checkpoint(n, `u${n}`, n - 1), ev.success(), ev.released(cp(n))]
const liveTurn = (h: Harness) => h.turns().find(t => t.chat_id === CHAT && t.state === 'live')
const openJobs = (h: Harness) => h.usage.calls.filter(c => c.method === 'openJob').length
const jobStarts = (h: Harness) => allEvents(h).filter(e => e.type === 'job.started').length

/** A person's turn that hits max_turns, then the job's first step: its first continuation is live. */
async function startJob(h: Harness): Promise<string> {
  await d1Chat(CHAT, MEMBER)
  wireJobs(h)
  const r = await h.submit(CHAT, 'key-root1')
  if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
  await settle()
  h.push(r.turnId, ...maxTurns(3))
  await settle()
  await h.tick(0)
  return jobsOf(h)[0]!.job_id
}

/** The job's next continuation is refused by the job budget: the job ends `budget`. */
async function endOnBudget(h: Harness): Promise<void> {
  const reserve = h.usage.reserve.bind(h.usage)
  h.usage.reserve = async t => (t.jobId !== undefined ? { refused: 'job_budget' } : reserve(t))
  h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
  await settle()
  await h.tick(0)
  await h.tick(0)
  h.usage.reserve = reserve
  expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'budget' })
}

/** The job's live turn runs past the 8-hour cap (20 minutes here): the cap cuts it and the job ends `time`. */
async function endOnTime(h: Harness): Promise<void> {
  const t = liveTurn(h)!
  h.push(t.turn_id, ev.started(), ev.tool('Bash'))
  h.pool.statusAnswer = { state: 'live', containerGone: false }
  for (let i = 0; i < 5; i++) { h.push(t.turn_id, ev.text(`tick ${i}`)); await h.tick(5 * MIN + 1) }
  h.push(t.turn_id, ev.checkpoint(5, 'u5', 4), ev.finished('error_during_execution'), ev.released(cp(5)))
  await settle()
  await h.tick(0)
  expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'time' })
}

/**
 * An action's result coming in (asks.ts `submitResume`): the resume turn, `source: 'action'`, by the chat's owner, with
 * the job the asking turn was in (the action's own `job_id`).
 */
async function actionResult(h: Harness, key: string, askedJobId: string | null): Promise<string> {
  const t: SubmitTurn = {
    chatId: CHAT, by: { kind: 'person', memberId: MEMBER }, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium',
    sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: null,
    input: { clientTurnKey: key, text: 'Automatic note from Inhouse: the action was sent.', priority: 'next', model: 'sonnet', attachments: [] },
  }
  const r = await h.core.submitTurn(t, { source: 'action', askedJobId })
  if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
  await settle()
  return r.turnId
}

/** The turn runs to its step limit and the engine takes its end. */
async function atStepLimit(h: Harness, turnId: string, n: number): Promise<void> {
  h.push(turnId, ...maxTurns(n))
  await settle()
  await h.tick(0)
}

describe('a job that ran out never restarts from a late result (failure 1)', () => {
  it('ended on its budget: the action\'s result turn at its step limit ends there, no new job, no new budget', () => inAgent(async h => {
    const jobId = await startJob(h)
    await endOnBudget(h)
    const opened = openJobs(h)
    const resume = await actionResult(h, 'act_a1_1', jobId)
    await atStepLimit(h, resume, 7)
    expect(h.turn(resume)).toMatchObject({ source: 'action', job_id: null, state: 'ended', outcome: 'failed', failure: 'max_turns' })
    expect(jobsOf(h)).toHaveLength(1)
    expect(openJobs(h)).toBe(opened)
    expect(jobStarts(h)).toBe(1)
    expect(liveTurn(h)).toBeUndefined()
  }))

  it('ended on its budget: the late result asks a question, and the answer\'s resume at its step limit starts no job either', () => inAgent(async h => {
    const jobId = await startJob(h)
    await endOnBudget(h)
    const opened = openJobs(h)
    const resume = await actionResult(h, 'act_a6_1', jobId)
    h.push(resume, ...deferredEnd(7))
    await settle()
    const q = (JSON.parse(h.sql.exec<{ waiting_json: string }>('SELECT waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one().waiting_json) as { questionId: string }).questionId
    const answered = await h.core.resumeDeferred(CHAT, 'allow', q)
    if (!('turnId' in answered)) throw new Error(`refused ${JSON.stringify(answered)}`)
    await settle()
    expect(h.turn(answered.turnId)).toMatchObject({ source: 'question', job_id: null, asked_job_id: jobId })
    await atStepLimit(h, answered.turnId, 9)
    expect(h.turn(answered.turnId)).toMatchObject({ job_id: null, state: 'ended', outcome: 'failed', failure: 'max_turns' })
    expect(jobsOf(h)).toHaveLength(1)
    expect(openJobs(h)).toBe(opened)
    expect(jobStarts(h)).toBe(1)
  }))

  it('ended on its 8 hours: the same', () => inAgent(async h => {
    setTimings({ JOB_DEADLINE_MS: 20 * MIN })
    try {
      const jobId = await startJob(h)
      await endOnTime(h)
      const opened = openJobs(h)
      const resume = await actionResult(h, 'act_a2_1', jobId)
      await atStepLimit(h, resume, 7)
      expect(h.turn(resume)).toMatchObject({ source: 'action', job_id: null, state: 'ended', outcome: 'failed', failure: 'max_turns' })
      expect(jobsOf(h)).toHaveLength(1)
      expect(openJobs(h)).toBe(opened)
      expect(jobStarts(h)).toBe(1)
    } finally {
      setTimings({})
    }
  }))

  it('ended on its budget, then a later job in the chat ended done: the first job\'s late result still starts no job', () => inAgent(async h => {
    const first = await startJob(h)
    await endOnBudget(h)
    // The person's next message becomes the chat's newest job, which finishes.
    const r = await h.submit(CHAT, 'key-second1')
    if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
    await settle()
    await atStepLimit(h, r.turnId, 7)
    const second = jobsOf(h).find(j => j.root_turn_id === r.turnId)!
    h.push(liveTurn(h)!.turn_id, ...fullAnswer(`All set.\n${JOB_DONE_LINE}`, 9))
    await settle()
    await h.tick(0)
    expect(jobsOf(h).find(j => j.job_id === second.job_id)).toMatchObject({ state: 'ended', outcome: 'done' })
    const opened = openJobs(h)
    const resume = await actionResult(h, 'act_a4_1', first)
    await atStepLimit(h, resume, 11)
    expect(h.turn(resume)).toMatchObject({ source: 'action', job_id: null, asked_job_id: first, state: 'ended', outcome: 'failed', failure: 'max_turns' })
    expect(jobsOf(h)).toHaveLength(2)
    expect(openJobs(h)).toBe(opened)
  }))
})

describe('what still becomes a job (failure 2)', () => {
  it('after a job ended on its budget, an action asked outside it (a later task in the chat) at its step limit becomes a job', () => inAgent(async h => {
    await startJob(h)
    await endOnBudget(h)
    const resume = await actionResult(h, 'act_a5_1', null)
    await atStepLimit(h, resume, 7)
    expect(jobsOf(h)).toHaveLength(2)
    expect(jobsOf(h).find(j => j.root_turn_id === resume)).toMatchObject({ state: 'running' })
  }))

  it('after a job ended on its budget, a question asked outside it is answered and its resume at its step limit becomes a job', () => inAgent(async h => {
    await startJob(h)
    await endOnBudget(h)
    const asking = await h.submit(CHAT, 'key-asks02')
    if (!('turnId' in asking)) throw new Error(`refused ${JSON.stringify(asking)}`)
    await settle()
    h.push(asking.turnId, ...deferredEnd(7))
    await settle()
    const q = (JSON.parse(h.sql.exec<{ waiting_json: string }>('SELECT waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one().waiting_json) as { questionId: string }).questionId
    const r = await h.core.resumeDeferred(CHAT, 'allow', q)
    if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
    await settle()
    expect(h.turn(r.turnId)).toMatchObject({ source: 'question', job_id: null, asked_job_id: null })
    await atStepLimit(h, r.turnId, 9)
    expect(jobsOf(h).find(j => j.root_turn_id === r.turnId)).toMatchObject({ state: 'running' })
  }))

  it('an action\'s result turn with no job before it is a job\'s root when it hits its step limit', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    wireJobs(h)
    const resume = await actionResult(h, 'act_a3_1', null)
    await atStepLimit(h, resume, 3)
    const [job] = jobsOf(h)
    expect(job).toMatchObject({ root_turn_id: resume, state: 'running' })
    expect(liveTurn(h)).toMatchObject({ job_id: job!.job_id, job_n: 1, source: 'job', text: CARRY_ON(1) })
  }))

  it('after a job ended on its budget, a person\'s own message at its step limit still becomes a job', () => inAgent(async h => {
    await startJob(h)
    await endOnBudget(h)
    const r = await h.submit(CHAT, 'key-again1')
    if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
    await settle()
    await atStepLimit(h, r.turnId, 7)
    expect(jobsOf(h)).toHaveLength(2)
    expect(jobsOf(h).find(j => j.root_turn_id === r.turnId)).toMatchObject({ state: 'running' })
  }))
})

describe('a waiting job\'s deadline (failure 3)', () => {
  it('shows the time it has left, counted from now, while its clock is stopped', () => inAgent(async h => {
    const jobId = await startJob(h)
    h.push(liveTurn(h)!.turn_id, ...deferredEnd(5))
    await settle()
    const stored = h.sql.exec<{ deadline_ms: number; state: string }>('SELECT deadline_ms, state FROM jobs WHERE job_id = ?', jobId).one()
    expect(stored.state).toBe('waiting')
    expect(h.core.chatJob(CHAT)!.deadlineAt.ms).toBe(stored.deadline_ms)
    await h.tick(HOUR)
    expect(h.core.chatJob(CHAT)!.deadlineAt.ms).toBe(stored.deadline_ms + HOUR)
    await h.tick(2 * HOUR)
    expect(h.core.chatJob(CHAT)!.deadlineAt.ms).toBe(stored.deadline_ms + 3 * HOUR)
  }))
})

const deadlineTasks = (h: Harness, jobId: string) => h.dueTasks().filter(d => d.id === deadlineTaskId(jobId))
const waitingQuestion = (h: Harness) => (JSON.parse(h.sql.exec<{ waiting_json: string }>('SELECT waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one().waiting_json) as { questionId: string }).questionId
const answerWaiting = async (h: Harness) => {
  const r = await h.core.resumeDeferred(CHAT, 'allow', waitingQuestion(h))
  if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
  await settle()
  return r.turnId
}
const parkJob = async (h: Harness) => {
  h.push(liveTurn(h)!.turn_id, ...deferredEnd(5))
  await settle()
}

describe('the cap task while a job waits', () => {
  it('parks with no cap task and has exactly one at the moved cap after the answer', () => inAgent(async h => {
    const jobId = await startJob(h)
    const cap = jobsOf(h)[0].deadline_ms
    expect(deadlineTasks(h, jobId)).toHaveLength(1)
    await parkJob(h)
    const since = jobsOf(h)[0].waiting_since_ms!
    expect(jobsOf(h)[0].state).toBe('waiting')
    await h.tick(3 * HOUR)
    expect(jobsOf(h)[0].state).toBe('waiting')
    expect(deadlineTasks(h, jobId)).toEqual([])
    await answerWaiting(h)
    const moved = cap + (h.clock.now - since)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'running', waiting_since_ms: null, deadline_ms: moved })
    expect(deadlineTasks(h, jobId)).toHaveLength(1)
    expect(deadlineTasks(h, jobId)[0].due_at_ms).toBe(moved)
  }))

  it('a leftover cap task from before the fix fires while waiting and leaves none behind', () => inAgent(async h => {
    const jobId = await startJob(h)
    await parkJob(h)
    // The version before this fix left its re-arming cap task in storage for this parked job.
    h.sched.schedule({ id: deadlineTaskId(jobId), kind: 'job-deadline', dueAtMs: h.clock.now + MIN })
    await h.tick(MIN)
    expect(jobsOf(h)[0].state).toBe('waiting')
    expect(deadlineTasks(h, jobId)).toEqual([])
    await answerWaiting(h)
    expect(deadlineTasks(h, jobId)).toHaveLength(1)
  }))

  it('a reset while parked seeds no cap task, and the answer gives the resumed job one', () => inAgent(async h => {
    const jobId = await startJob(h)
    await parkJob(h)
    h = h.restart()
    expect(jobsOf(h)[0].state).toBe('waiting')
    expect(deadlineTasks(h, jobId)).toEqual([])
    await answerWaiting(h)
    expect(jobsOf(h)[0].state).toBe('running')
    expect(deadlineTasks(h, jobId)).toHaveLength(1)
  }))

  it('park and answer in the same millisecond still leave exactly one cap task', () => inAgent(async h => {
    const jobId = await startJob(h)
    await parkJob(h)
    expect(jobsOf(h)[0].state).toBe('waiting')
    await answerWaiting(h)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'running', waiting_since_ms: null })
    expect(deadlineTasks(h, jobId)).toHaveLength(1)
  }))

  it('Cancel while waiting ends the job with no cap task left behind', () => inAgent(async h => {
    const jobId = await startJob(h)
    await parkJob(h)
    expect(deadlineTasks(h, jobId)).toEqual([])
    h.core.cancelJob(jobId, { kind: 'person', memberId: MEMBER })
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'cancelled' })
    expect(deadlineTasks(h, jobId)).toEqual([])
  }))

  it('Pause while waiting ends the job with no cap task left behind', () => inAgent(async h => {
    const jobId = await startJob(h)
    await parkJob(h)
    expect(deadlineTasks(h, jobId)).toEqual([])
    await h.core.pause({ kind: 'person', memberId: 'm_admin' })
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'cancelled' })
    expect(deadlineTasks(h, jobId)).toEqual([])
  }))
})
