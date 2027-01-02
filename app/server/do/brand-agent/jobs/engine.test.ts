// The job engine case by case, on the BrandAgent's real SQLite with the port fakes and a fake texts
// port. Expected values are literals written here from N3's table and the spike's answer, never read from the engine.
// Ways it can fail, written down first:
//  1. a turn becomes a job when it shouldn't (a routine's turn, a person's stop racing the cut, a
//     person's message queued behind it, a damaged session), or doesn't when it should (max_turns, the cut);
//  2. a continuation is submitted twice, under an old gen, past the cap, without `openJob` first, without the job on
//     its start hold, or with the person's own source;
//  3. a job turn's end is judged wrong (N3's table), the no-progress guard or the retry bound never fires;
//  4. recovery (N4, variant A): a killed turn on either crash path damages the chat, or a mirror error or a turn with
//     no prior checkpoint keeps it resumable; `session_damaged` is ever bypassed;
//  5. the cap, Cancel, Pause, a person's stop or a removed owner leave a turn running or a continuation pending;
//  6. a person's message ends the job (Q4 = B says it carries on) or runs as the job's own turn;
//  7. `job.ended` or the notice comes twice or never; a reload can't see the job; progress is lost.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setTimings } from '@test-controls'
import { GRACE_MS } from '../core.ts'
import { DEFAULT_SETTINGS, MEMBER, MIN, OTHER, SEC, d1Chat, deferred, ev, fullAnswer, inAgent, settle } from '../../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../../testing/brand-agent/core-harness.ts'
import { AFTER_CUT_OFF, CARRY_ON, allEvents, jobsOf, wireJobs, cp, maxTurns } from '../../../testing/brand-agent/job-kit.ts'
import type { FakeJobDeps } from '../../../testing/brand-agent/job-kit.ts'
import { createAgentTables } from '../schema.ts'
import { JOB_DONE_LINE, MAX_UNFINISHED } from './rules.ts'
import type { RunEventBody, RunStart } from '../../../../shared/protocol/index.ts'
import { JOB_STOPPED_BODY, MONTH_CAP_BODY, jobNoticeInput } from './notice.ts'
import { checkNotice } from '../../../notices/store.ts'
import { NOTICE_TEMPLATES } from '../../../notices/templates.ts'

const by = { kind: 'person' as const, memberId: MEMBER }
// A chat of its own per test: D1 is shared across the file, and a chat's flushed history is keyed by its positions.
let CHAT = ''
let chats = 0
beforeEach(() => { CHAT = `c_job${++chats}_${Math.random().toString(36).slice(2, 8)}` })
const HOUR = 60 * MIN

const idleMax = (n: number): RunEventBody[] => [ev.started(), ev.checkpoint(n, `u${n}`, n - 1), ev.finished('error_max_turns'), ev.released(cp(n), true)]

const liveTurn = (h: Harness) => h.turns().find(t => t.chat_id === CHAT && t.state === 'live')
const runOf = (h: Harness) => h.turns()[0].run_id
const jobEvents = (h: Harness) => allEvents(h).filter(e => e.type.startsWith('job.'))

/** A person's turn that hits max_turns at `entries`, then the job's first step: its first continuation is live. */
async function startJob(h: Harness, deps?: FakeJobDeps, entries = 3, connectionsOff?: string[]): Promise<{ deps: FakeJobDeps; rootId: string; jobId: string }> {
  await d1Chat(CHAT, MEMBER)
  const d = wireJobs(h, deps)
  const r = await h.submit(CHAT, 'key-root1', connectionsOff === undefined ? {} : { connectionsOff })
  if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
  await settle()
  h.push(r.turnId, ...maxTurns(entries))
  await settle()
  await h.tick(0)
  return { deps: d, rootId: r.turnId, jobId: jobsOf(h)[0]?.job_id ?? '' }
}

describe('promotion (N3)', () => {
  it('a person\'s turn that hits max_turns becomes a job; the first step opens it and submits the carry-on turn', () => inAgent(async h => {
    const { rootId, jobId } = await startJob(h)
    expect(jobsOf(h)).toMatchObject([{ root_turn_id: rootId, state: 'running', pending_n: 2, gen: 0 }])
    expect(jobId).toMatch(/^j_[A-Za-z0-9_-]{22}$/)
    const cont = liveTurn(h)!
    expect(cont).toMatchObject({ job_id: jobId, job_n: 1, source: 'job', text: CARRY_ON(1), priority: 'next', client_key: `job_${jobId}_1`, on_end_json: JSON.stringify({ kind: 'job-step', id: `job-step:${jobId}:2` }) })
    // The ledger's job is opened before the continuation's start hold, and the hold names the job.
    const methods = h.usage.calls.map(c => c.method)
    expect(methods.indexOf('openJob')).toBeGreaterThan(-1)
    expect(methods.indexOf('openJob')).toBeLessThan(methods.lastIndexOf('reserve'))
    expect(h.usage.calls.filter(c => c.method === 'reserve').at(-1)!.args[0]).toMatchObject({ turnId: cont.turn_id, jobId })
    // One run carries the job: the root's run stays live between turns; the server's turn says it's the job's.
    expect(cont.run_id).toBe(runOf(h))
    const queued = h.events(runOf(h)).filter(e => e.type === 'turn.queued')
    expect(queued.map(e => ('source' in e ? e.source : undefined))).toEqual([undefined, 'job'])
    expect(jobEvents(h)).toEqual([{ type: 'job.started', jobId, rootTurnId: rootId }])
  }))

  it('the connections switched off for the root message stay off for each continuation: on the turn and its grant', () => inAgent(async h => {
    await startJob(h, undefined, 3, ['mcp:notes'])
    const cont = liveTurn(h)!
    expect(cont.connections_off_json).toBe('["mcp:notes"]')
    const hash = h.sql.exec<{ token_hash: string }>('SELECT token_hash FROM run_tokens WHERE turn_id = ?', cont.turn_id).one().token_hash
    expect(h.core.checkRunToken(hash, 'mcp')).toMatchObject({ turnId: cont.turn_id, connectionsOff: ['mcp:notes'] })
    // A job's step is not the person's own message.
    expect(h.core.checkRunToken(hash, 'mcp')).not.toHaveProperty('personAsking')
  }))

  it('a job started on Fable 5.2 at High while Max runs Opus 5.6 now carries on on Fable at High', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    const deps = wireJobs(h)
    deps.settingsAnswer = { ...deps.settingsAnswer as Exclude<typeof deps.settingsAnswer, { refused: unknown }>, model: 'claude-opus-5-6', pickerId: 'fable', effort: 'xhigh' }
    const root = await h.submit(CHAT, 'key-fable1')
    if (!('turnId' in root)) throw new Error(`refused ${JSON.stringify(root)}`)
    await settle()
    h.sql.exec("UPDATE turns SET model = 'claude-fable-5-2', picker_id = 'fable', effort = 'high' WHERE turn_id = ?", root.turnId)
    h.push(root.turnId, ...maxTurns(3))
    await settle()
    await h.tick(0)
    expect(liveTurn(h)).toMatchObject({ job_n: 1, model: 'claude-fable-5-2', picker_id: 'fable', effort: 'high' })
  }))

  it('the turn that resumes after a person answered a question becomes a job when it hits max_turns', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    wireJobs(h)
    const asking = await h.submit(CHAT, 'key-asks01')
    if (!('turnId' in asking)) throw new Error(`refused ${JSON.stringify(asking)}`)
    await settle()
    h.push(asking.turnId, ev.started(), ev.tool('Bash'), ev.deferred(), ev.checkpoint(3, 'u3', 2), ev.success(), ev.released(cp(3)))
    await settle()
    expect(jobsOf(h)).toEqual([])
    const q = (JSON.parse(h.sql.exec<{ waiting_json: string }>('SELECT waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one().waiting_json) as { questionId: string }).questionId
    const r = await h.core.resumeDeferred(CHAT, 'allow', q)
    if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
    await settle()
    expect(h.turn(r.turnId)).toMatchObject({ source: 'question', job_id: null })
    h.push(r.turnId, ...maxTurns(5))
    await settle()
    await h.tick(0)
    const [job] = jobsOf(h)
    expect(job).toMatchObject({ root_turn_id: r.turnId, state: 'running' })
    expect(liveTurn(h)).toMatchObject({ job_id: job.job_id, job_n: 1, source: 'job', text: CARRY_ON(1) })
  }))

  it('a turn_budget end promotes; done, a stop and an SDK error don\'t', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    wireJobs(h)
    const ends: [string, RunEventBody[]][] = [
      ['done', fullAnswer('ok', 2)],
      ['sdk', [ev.started(), ev.tool('Bash'), ev.checkpoint(3, 'u3', 2), ev.finished('error_during_execution'), ev.released(cp(3))]],
      ['budget', [ev.started(), ev.tool('Bash'), ev.checkpoint(4, 'u4', 3), ev.finished('error_max_budget_usd'), ev.released(cp(4))]],
    ]
    for (const [k, events] of ends) {
      const r = await h.submit(CHAT, `key-${k}-000`)
      await settle()
      if ('turnId' in r) h.push(r.turnId, ...events)
      await settle()
    }
    expect(jobsOf(h).map(j => h.turn(j.root_turn_id).client_key)).toEqual(['key-budget-000'])
  }))

  it('a person\'s message queued behind the turn keeps it from becoming a job', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    wireJobs(h)
    const a = await h.submit(CHAT, 'key-first01')
    await settle()
    await h.submit(CHAT, 'key-second1')
    if ('turnId' in a) h.push(a.turnId, ...maxTurns(3))
    await settle()
    expect(jobsOf(h)).toEqual([])
  }))

  it('a routine\'s turn (the system member) never becomes a job', () => inAgent(async h => {
    wireJobs(h)
    const r = await h.core.submitTurn({
      chatId: 'c_routine', by: { kind: 'service', memberId: 'm_system' }, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium',
      sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: null,
      input: { clientTurnKey: 'key-routine1', text: 'routine', priority: 'next', model: 'sonnet', attachments: [] },
    }, {})
    await settle()
    if ('turnId' in r) h.push(r.turnId, ...maxTurns(3))
    await settle()
    expect(jobsOf(h)).toEqual([])
  }))
})

describe('the server\'s cut (N3: 25 minutes)', () => {
  it('cuts a person\'s live turn at JOB_CUT_MS and the cut turn becomes a job', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    wireJobs(h)
    const r = await h.submit(CHAT, 'key-cut0001')
    await settle()
    if (!('turnId' in r)) throw new Error('refused')
    h.push(r.turnId, ev.started(), ev.tool('Bash'))
    // Progress every 5 minutes (no inactivity fence), the runner answering live.
    h.pool.statusAnswer = { state: 'live', containerGone: false }
    for (let i = 0; i < 4; i++) { await h.tick(5 * MIN); h.push(r.turnId, ev.text(`step ${i}`)) }
    await h.tick(4 * MIN)
    h.push(r.turnId, ev.text('still going'))
    expect(h.turn(r.turnId).interrupt_asked).toBe(0)
    await h.tick(61 * SEC)
    expect(h.turn(r.turnId)).toMatchObject({ cut_cause: 'job_cut', interrupt_asked: 1 })
    expect(h.pool.calls.filter(c => c.method === 'interrupt').map(c => c.args[1])).toEqual([r.turnId])
    h.push(r.turnId, ev.checkpoint(3, 'u3', 2), ev.finished('error_during_execution'), ev.released(cp(3)))
    await settle()
    expect(h.turn(r.turnId).outcome).toBe('interrupted')
    expect(jobsOf(h)).toMatchObject([{ root_turn_id: r.turnId, state: 'running' }])
  }))

  it('a person\'s interrupt racing the cut never starts a job', () => inAgent(async h => {
    setTimings({ JOB_CUT_MS: MIN })
    try {
      await d1Chat(CHAT, MEMBER)
      wireJobs(h)
      const r = await h.submit(CHAT, 'key-race001')
      await settle()
      if (!('turnId' in r)) throw new Error('refused')
      h.push(r.turnId, ev.started(), ev.tool('Bash'))
      await h.tick(MIN + SEC)
      expect(h.turn(r.turnId).cut_cause).toBe('job_cut')
      expect(h.core.interrupt(r.turnId, by)).toEqual({ ok: true })
      h.push(r.turnId, ev.checkpoint(3, 'u3', 2), ev.finished('error_during_execution'), ev.released(cp(3)))
      await settle()
      expect(h.turn(r.turnId)).toMatchObject({ outcome: 'interrupted', person_stop: 1 })
      expect(jobsOf(h)).toEqual([])
    } finally {
      setTimings({})
    }
  }))

  it('never cuts a routine\'s turn', () => inAgent(async h => {
    setTimings({ JOB_CUT_MS: MIN })
    try {
      wireJobs(h)
      const r = await h.core.submitTurn({
        chatId: 'c_routine', by: { kind: 'service', memberId: 'm_system' }, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium',
        sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: null,
        input: { clientTurnKey: 'key-routine2', text: 'routine', priority: 'next', model: 'sonnet', attachments: [] },
      }, {})
      await settle()
      if (!('turnId' in r)) throw new Error('refused')
      h.push(r.turnId, ev.started(), ev.tool('Bash'))
      await h.tick(MIN + SEC)
      expect(h.turn(r.turnId)).toMatchObject({ cut_cause: null, interrupt_asked: 0 })
    } finally {
      setTimings({})
    }
  }))
})

describe('after each job turn (N3\'s table)', () => {
  it('done: the job ends done, one job.ended, the ledger closed and one job_finished notice; the run ends', () => inAgent(async h => {
    const { deps, jobId } = await startJob(h)
    const t = liveTurn(h)!
    const live = vi.spyOn(h.hub, 'changed')
    h.push(t.turn_id, ...fullAnswer(`all done\n${JOB_DONE_LINE}`, 5))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)).toMatchObject([{ state: 'ended', outcome: 'done', result_sent: 1 }])
    // The bell's list is read again once its notice is written.
    expect(live.mock.calls.filter(c => c[0].includes('notifications'))).toEqual([[['notifications'], null]])
    expect(jobEvents(h).map(e => e.type)).toEqual(['job.started', 'job.ended'])
    expect(jobEvents(h)[1]).toMatchObject({ jobId, outcome: 'done', cost: { currency: 'USD' } })
    expect(h.usage.calls.filter(c => c.method === 'closeJob').map(c => c.args[0])).toEqual([jobId])
    expect(deps.sent).toEqual([{ id: `job_${jobId}`, jobId, chatId: CHAT, ownerId: MEMBER, outcome: 'done', cause: null, atMs: h.clock.now }])
    expect(h.events(runOf(h)).at(-1)!.type).toBe('run.finished')
    // A late second end task (an at-least-once alarm) changes nothing.
    await h.core.jobEnd({ id: `job-end:${jobId}`, kind: 'job-end', gen: 1, dueAtMs: h.clock.now, payload: null, attempts: 0 })
    expect(deps.sent).toHaveLength(1)
    expect(live.mock.calls.filter(c => c[0].includes('notifications'))).toHaveLength(1)
  }))

  it('max_turns carries on with the next step\'s text; two idle continuations end it stuck', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    expect(liveTurn(h)).toMatchObject({ job_n: 2, text: CARRY_ON(2) })
    h.push(liveTurn(h)!.turn_id, ...idleMax(6))
    await settle()
    await h.tick(0)
    expect(liveTurn(h)).toMatchObject({ job_n: 3 })
    h.push(liveTurn(h)!.turn_id, ...idleMax(7))
    await settle()
    await h.tick(0)
    expect(liveTurn(h)).toBeUndefined()
    expect(jobsOf(h)).toMatchObject([{ job_id: jobId, state: 'ended', outcome: 'stuck' }])
  }))

  it('a turn that ends on a progress note carries the job on; one that ends on the done line ends it', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    h.push(liveTurn(h)!.turn_id, ...fullAnswer('I am pulling the inventory next.', 5))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)).toMatchObject([{ job_id: jobId, state: 'running', text_ends: 1 }])
    expect(liveTurn(h)).toMatchObject({ job_n: 2, text: CARRY_ON(2) })
    h.push(liveTurn(h)!.turn_id, ...fullAnswer(`Here is the restock plan.\n${JOB_DONE_LINE}`, 7))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)).toMatchObject([{ job_id: jobId, state: 'ended', outcome: 'done' }])
    expect(liveTurn(h)).toBeUndefined()
  }))

  it('a turn that ends on a tool step, with no closing text, ends the job as before', () => inAgent(async h => {
    await startJob(h)
    h.push(liveTurn(h)!.turn_id, ev.started(), ev.text('Working on it.'), ev.tool('Bash'), ev.checkpoint(5, 'u5', 4), ev.success(), ev.released(cp(5)))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)).toMatchObject([{ state: 'ended', outcome: 'done' }])
  }))

  it('notes carry the job on at most MAX_UNFINISHED times in a row, then the next one ends it done; a limit in between starts the count again', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    let entries = 5
    for (let i = 1; i <= MAX_UNFINISHED; i++) {
      h.push(liveTurn(h)!.turn_id, ...fullAnswer('Next I will check the orders.', entries++))
      await settle()
      await h.tick(0)
      expect(jobsOf(h)).toMatchObject([{ state: 'running', text_ends: i }])
    }
    h.push(liveTurn(h)!.turn_id, ...maxTurns(entries++))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)).toMatchObject([{ state: 'running', text_ends: 0 }])
    for (let i = 0; i <= MAX_UNFINISHED; i++) {
      h.push(liveTurn(h)!.turn_id, ...fullAnswer('Next I will check the orders.', entries++))
      await settle()
      await h.tick(0)
    }
    expect(jobsOf(h)).toMatchObject([{ job_id: jobId, state: 'ended', outcome: 'done' }])
  }))

  it('an SDK error ends it failed; a stopped turn ends it cancelled', () => inAgent(async h => {
    await startJob(h)
    h.push(liveTurn(h)!.turn_id, ev.started(), ev.tool('Bash'), ev.checkpoint(5, 'u5', 4), ev.finished('error_during_execution'), ev.released(cp(5)))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'failed' })
  }))

  it('the job budget refuses a turn\'s start hold: the turn is cancelled job_budget (not retried), the job ends budget', () => inAgent(async h => {
    const { deps, jobId } = await startJob(h)
    const reserve = h.usage.reserve.bind(h.usage)
    h.usage.reserve = async t => (t.jobId !== undefined ? { refused: 'job_budget' } : reserve(t))
    h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    const cancelled = h.turns().find(t => t.job_n === 2)!
    expect(cancelled).toMatchObject({ state: 'cancelled', cancel_why: 'job_budget', started_at_ms: null })
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'budget' })
    expect(h.turns().filter(t => t.job_id === jobId)).toHaveLength(3)
    expect(deps.sent.map(n => n.outcome)).toEqual(['budget'])
    const notice = jobNoticeInput(deps.sent[0])
    expect(notice).toMatchObject({ template: 'job_stopped', body: JOB_STOPPED_BODY.budget, audience: 'member', audienceMemberId: MEMBER, link: { to: 'chat', id: CHAT } })
    expect(() => checkNotice(NOTICE_TEMPLATES, notice)).not.toThrow()
    expect(() => checkNotice(NOTICE_TEMPLATES, jobNoticeInput({ ...deps.sent[0], outcome: 'done' }))).not.toThrow()
  }))
})

describe('recovery (N4, the spike\'s variant A)', () => {
  it('a job turn killed after checkpoint A (the runner\'s own crash, no fence) resumes at A with afterCutOff', () => inAgent(async h => {
    await startJob(h, undefined, 3)
    const t = liveTurn(h)!
    expect(JSON.parse(t.start_json!).expect).toMatchObject({ mainEntries: 3 })
    h.push(t.turn_id, ev.started(), ev.tool('Bash'), ev.text('half way'), ev.failed('session_crashed'), ev.released(null, true))
    await settle()
    expect(h.turn(t.turn_id)).toMatchObject({ outcome: 'failed', failure: 'session_crashed', recovered: 1, fenced: 0 })
    expect(h.sql.exec('SELECT session, checkpoint_main_entries FROM chat_state').one()).toEqual({ session: 'resumable', checkpoint_main_entries: 3 })
    await h.tick(0)
    const next = liveTurn(h)!
    expect(next).toMatchObject({ job_n: 2, text: AFTER_CUT_OFF(2) })
    expect(JSON.parse(next.start_json!).expect).toMatchObject({ mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 })
  }))

  it('the same through the fence (the container exited, the grace ran out)', () => inAgent(async h => {
    await startJob(h, undefined, 3)
    const t = liveTurn(h)!
    h.push(t.turn_id, ev.started(), ev.tool('Bash'))
    h.pool.runnerTurns.set('runner-0', [t.turn_id])
    h.core.containerExited('runner-0', 1, true)
    expect(h.turn(t.turn_id)).toMatchObject({ state: 'ending', fenced: 1 })
    await h.tick(GRACE_MS)
    expect(h.turn(t.turn_id)).toMatchObject({ state: 'ended', recovered: 1 })
    expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('resumable')
    await h.tick(0)
    expect(liveTurn(h)).toMatchObject({ job_n: 2, text: AFTER_CUT_OFF(2) })
  }))

  it('a mirror error keeps the chat damaged: the job ends failed on session_damaged, never bypassed', () => inAgent(async h => {
    await startJob(h)
    const t = liveTurn(h)!
    h.push(t.turn_id, ev.started(), ev.tool('Bash'), ev.mirrorError(), ev.failed('session_crashed'), ev.released(null, true))
    await settle()
    expect(h.turn(t.turn_id).recovered).toBe(0)
    expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('damaged')
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'failed' })
    expect(h.turns().filter(t2 => t2.job_n === 2)).toEqual([])
  }))

  it('a kill before any checkpoint: the chat is damaged as before and no job exists', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    wireJobs(h)
    const r = await h.submit(CHAT, 'key-kill001')
    await settle()
    if (!('turnId' in r)) throw new Error('refused')
    h.push(r.turnId, ev.started(), ev.tool('Bash'), ev.failed('session_crashed'), ev.released(null, true))
    await settle()
    expect(h.turn(r.turnId).recovered).toBe(0)
    expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('damaged')
    expect(jobsOf(h)).toEqual([])
  }))

  it('a turn outside a job killed after a checkpoint keeps the chat at that checkpoint too, and starts no job', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    wireJobs(h)
    const a = await h.submit(CHAT, 'key-first01')
    await settle()
    if ('turnId' in a) h.push(a.turnId, ...fullAnswer('ok', 3))
    await settle()
    const b = await h.submit(CHAT, 'key-second1')
    await settle()
    if (!('turnId' in b)) throw new Error('refused')
    h.push(b.turnId, ev.started(), ev.tool('Bash'), ev.failed('session_crashed'), ev.released(null, true))
    await settle()
    expect(h.turn(b.turnId)).toMatchObject({ outcome: 'failed', failure: 'session_crashed', recovered: 1 })
    expect(h.sql.exec('SELECT session, checkpoint_main_entries FROM chat_state').one()).toEqual({ session: 'resumable', checkpoint_main_entries: 3 })
    expect(jobsOf(h)).toEqual([])
  }))

  it('three infrastructure retries in a row, then the job ends failed', () => inAgent(async h => {
    await startJob(h)
    for (let i = 0; i < 4; i++) {
      h.push(liveTurn(h)!.turn_id, ev.started(), ev.tool('Bash'), ev.failed('session_crashed'), ev.released(null, true))
      await settle()
      await h.tick(0)
    }
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'failed', infra_retries: 3 })
    expect(h.turns().filter(t => t.job_id !== null)).toHaveLength(5)
  }))
})

describe('the 8-hour cap, Cancel, Pause and authority', () => {
  it('the cap interrupts the live turn (cut job_deadline) and ends the job time; nothing starts after', () => inAgent(async h => {
    setTimings({ JOB_DEADLINE_MS: 20 * MIN })
    try {
      const { jobId } = await startJob(h)
      const t = liveTurn(h)!
      h.push(t.turn_id, ev.started(), ev.tool('Bash'))
      h.pool.statusAnswer = { state: 'live', containerGone: false }
      for (let i = 0; i < 5; i++) { h.push(t.turn_id, ev.text(`tick ${i}`)); await h.tick(5 * MIN + 1) }
      expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'time' })
      expect(h.turn(t.turn_id)).toMatchObject({ cut_cause: 'job_deadline', interrupt_asked: 1 })
      h.push(t.turn_id, ev.checkpoint(5, 'u5', 4), ev.finished('error_during_execution'), ev.released(cp(5)))
      await settle()
      await h.tick(0)
      expect(h.turns().filter(x => x.job_id === jobId)).toHaveLength(2)
      expect(jobEvents(h).filter(e => e.type === 'job.ended')).toHaveLength(1)
    } finally {
      setTimings({})
    }
  }))

  it('a continuation held by a drain whose retry comes after the cap never starts: the job ends time', () => inAgent(async h => {
    setTimings({ JOB_DEADLINE_MS: 30 * MIN })
    try {
      const { jobId } = await startJob(h)
      h.core.drain()
      h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
      await settle()
      await h.tick(0)
      expect(h.dueTasks().map(t => t.id)).toContain(`job-step:${jobId}:2`)
      h.pool.undrain()
      // The retry (due in a minute) runs only after the cap has passed, before the cap's own task.
      await h.tick(31 * MIN)
      expect(h.turns().filter(t => t.job_n === 2)).toEqual([])
      expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'time' })
    } finally {
      setTimings({})
    }
  }))

  it('a stale continuation (an older gen, or past the cap) is refused conflict in admit()', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const r = await h.core.submitTurn({
      chatId: CHAT, by, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium', sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: [],
      input: { clientTurnKey: `job_${jobId}_2`, text: 'x', priority: 'next', model: 'sonnet', attachments: [] },
    }, { onEnd: { kind: 'job-step', id: `job-step:${jobId}:3` }, job: { jobId, gen: 7, n: 2 } })
    expect(r).toEqual({ refused: { code: 'conflict' } })
  }))

  it('Cancel: the owner only; the live turn is stopped, the job ends cancelled once, and a second Cancel answers it', () => inAgent(async h => {
    const { deps, jobId } = await startJob(h)
    const t = liveTurn(h)!
    expect(h.core.cancelJob(jobId, { kind: 'person', memberId: OTHER })).toEqual({ refused: { code: 'not_found' } })
    const a = h.core.cancelJob(jobId, by)
    expect(a).toMatchObject({ job: { jobId, state: 'ended', outcome: 'cancelled' } })
    expect(h.turn(t.turn_id)).toMatchObject({ fenced: 1, outcome: 'stopped', person_stop: 1 })
    expect(h.core.cancelJob(jobId, by)).toEqual(a)
    await h.tick(GRACE_MS)
    expect(h.turns().filter(x => x.job_id === jobId)).toHaveLength(2)
    expect(deps.sent.map(n => n.outcome)).toEqual(['cancelled'])
    expect(jobEvents(h).filter(e => e.type === 'job.ended')).toHaveLength(1)
  }))

  it('a person\'s stop on a job turn cancels the job; Pause cancels a running one and Resume starts nothing', () => inAgent(async h => {
    await startJob(h)
    expect(h.core.stop(liveTurn(h)!.turn_id, by)).toEqual({ ok: true })
    expect(jobsOf(h)[0]).toMatchObject({ outcome: 'cancelled' })
  }))

  it('Pause ends the job cancelled; Resume starts nothing', () => inAgent(async h => {
    await startJob(h)
    await h.core.pause({ kind: 'person', memberId: 'm_admin' })
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'cancelled' })
    await h.core.resume({ kind: 'person', memberId: 'm_admin' })
    await h.tick(2 * GRACE_MS)
    expect(h.turns().filter(t => ['queued', 'starting', 'live'].includes(t.state))).toEqual([])
  }))

  it('authority on every continuation: an owner gone in D1 ends it cancelled; a model switched off ends it failed', () => inAgent(async h => {
    const { deps } = await startJob(h)
    deps.member.active = false
    h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ outcome: 'cancelled' })
  }))

  it('a model switched off at a continuation ends the job failed', () => inAgent(async h => {
    const { deps } = await startJob(h)
    deps.settingsAnswer = { refused: 'model_off' }
    h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ outcome: 'failed' })
  }))

  it("a job that started on the mode that is gone carries on on the brand's default, whole", () => inAgent(async h => {
    const { rootId, deps } = await startJob(h)
    h.sql.exec("UPDATE turns SET model = 'claude-haiku-5-5', picker_id = 'haiku', effort = 'low' WHERE turn_id = ?", rootId)
    deps.settingsAnswer = { refused: 'model_off' }
    deps.defaultSettings = async () => DEFAULT_SETTINGS
    h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'running' })
    expect(liveTurn(h)).toMatchObject({ job_n: 2, model: 'claude-opus-5-6', picker_id: 'opus', effort: 'medium', side_model: 'claude-sonnet-5-6' })
  }))

  it('a drain holds the continuation: tried again a minute later, then it starts', () => inAgent(async h => {
    await startJob(h)
    h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
    h.core.drain()
    await settle()
    await h.tick(0)
    expect(liveTurn(h)).toBeUndefined()
    expect(jobsOf(h)[0]).toMatchObject({ state: 'running', pending_n: 2 })
    h.pool.undrain()
    await h.tick(61 * SEC)
    expect(liveTurn(h)).toMatchObject({ job_n: 2 })
  }))
})

describe('a person\'s message during a job (Q4 = B)', () => {
  it('a next message is answered after the job\'s turn, then the job carries on', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const msg = await h.submit(CHAT, 'key-howsit1')
    expect(msg).toMatchObject({ position: 'queued' })
    h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    // The person's message runs first, as their own turn; the job's continuation waits behind it.
    expect(liveTurn(h)).toMatchObject({ client_key: 'key-howsit1', job_id: null, source: 'person' })
    expect(h.turns().find(t => t.job_n === 2)).toMatchObject({ state: 'queued' })
    h.push(liveTurn(h)!.turn_id, ...fullAnswer('it is going well', 6))
    await settle()
    expect(liveTurn(h)).toMatchObject({ job_id: jobId, job_n: 2 })
    expect(jobsOf(h)[0].state).toBe('running')
  }))

  it('a now message interrupts the job\'s turn without ending the job', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const jt = liveTurn(h)!
    await h.submit(CHAT, 'key-nowmsg1', { priority: 'now' })
    expect(h.turn(jt.turn_id)).toMatchObject({ cut_cause: 'message', interrupt_asked: 1 })
    h.push(jt.turn_id, ev.started(), ev.tool('Bash'), ev.checkpoint(5, 'u5', 4), ev.finished('error_during_execution'), ev.released(cp(5)))
    await settle()
    await h.tick(0)
    expect(liveTurn(h)).toMatchObject({ client_key: 'key-nowmsg1' })
    h.push(liveTurn(h)!.turn_id, ...fullAnswer('answered', 6))
    await settle()
    expect(liveTurn(h)).toMatchObject({ job_id: jobId, job_n: 2, text: CARRY_ON(2) })
  }))
})

describe('a now message while the job\'s step is still starting', () => {
  it('the step ends, the message is answered first and the job carries on', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    h.pool.placeAnswer = { queued: true }
    h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    const step = h.turns().find(t => t.job_n === 2)!
    expect(step).toMatchObject({ state: 'starting', pool_queued: 1 })
    h.pool.placeAnswer = { admitted: 'runner-0' }
    await h.submit(CHAT, 'key-nowstart', { priority: 'now' })
    await settle()
    expect(h.turn(step.turn_id)).toMatchObject({ outcome: 'interrupted', cut_cause: 'message' })
    expect(liveTurn(h)).toMatchObject({ client_key: 'key-nowstart' })
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'running', idle_steps: 0 })
    h.push(liveTurn(h)!.turn_id, ...fullAnswer('answered', 6))
    await settle()
    expect(liveTurn(h)).toMatchObject({ job_id: jobId, job_n: 3 })
  }))
})

describe('review round 1', () => {
  const deferredEnd = (n: number): RunEventBody[] => [ev.started(), ev.tool('Bash'), ev.deferred(), ev.checkpoint(n, `u${n}`, n - 1), ev.success(), ev.released(cp(n))]
  const questionOf = (h: Harness) => (JSON.parse(h.sql.exec<{ waiting_json: string }>('SELECT waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one().waiting_json) as { questionId: string }).questionId

  it('a deferred job turn\'s resume is the job\'s turn: its hold names the job, Cancel stops it, a now message carries the job on', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const parked = liveTurn(h)!
    h.push(parked.turn_id, ...deferredEnd(5))
    await settle()
    expect(jobsOf(h)[0].state).toBe('waiting')
    const r = await h.core.resumeDeferred(CHAT, 'allow', questionOf(h))
    if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
    await settle()
    expect(h.turn(r.turnId)).toMatchObject({ job_id: jobId, job_n: 1, state: 'live' })
    expect(jobsOf(h)[0]).toMatchObject({ state: 'running', last_turn_id: r.turnId })
    expect(h.usage.calls.filter(c => c.method === 'reserve').at(-1)!.args[0]).toMatchObject({ turnId: r.turnId, jobId })
    // Q4 = B reaches it: a now message interrupts it as the job's own, and the job carries on after the answer.
    await h.submit(CHAT, 'key-nowres1', { priority: 'now' })
    expect(h.turn(r.turnId)).toMatchObject({ cut_cause: 'message', interrupt_asked: 1 })
    h.push(r.turnId, ev.checkpoint(6, 'u6', 5), ev.finished('error_during_execution'), ev.released(cp(6)))
    await settle()
    await h.tick(0)
    h.push(liveTurn(h)!.turn_id, ...fullAnswer('answered', 7))
    await settle()
    expect(liveTurn(h)).toMatchObject({ job_id: jobId, job_n: 2 })
    // Cancel reaches the job's live turn.
    h.core.cancelJob(jobId, by)
    expect(liveTurn(h)).toBeUndefined()
  }))

  it('the budget runs out at the answer to a job\'s question, then a Stop racing the cut on the message behind it, then Cancel: the job gets no new turn, start or placement', () => inAgent(async h => {
    setTimings({ JOB_CUT_MS: MIN })
    try {
      const { deps, jobId } = await startJob(h)
      h.pool.statusAnswer = { state: 'live', containerGone: false }
      const reserve = h.usage.reserve.bind(h.usage)
      h.usage.reserve = async t => (t.jobId === undefined ? reserve(t) : { refused: 'job_budget' })
      await h.submit(CHAT, 'key-behind')
      h.push(liveTurn(h)!.turn_id, ...deferredEnd(5))
      await settle()
      const question = questionOf(h)
      await h.core.resumeDeferred(CHAT, 'allow', question)
      await settle()
      await h.tick(0)
      const jobTurns = () => h.turns().filter(t => t.job_id === jobId).map(t => [t.turn_id, t.source, t.state, t.started_at_ms !== null, t.placed])
      const before = jobTurns()
      expect(before.map(t => t.slice(1))).toEqual([['person', 'ended', true, 1], ['job', 'ended', true, 1], ['question', 'cancelled', false, 0]])
      expect(jobsOf(h)).toMatchObject([{ state: 'ended', outcome: 'budget' }])
      const behind = liveTurn(h)!
      expect(behind).toMatchObject({ source: 'person', job_id: null })
      h.push(behind.turn_id, ev.started())
      await h.tick(MIN + SEC)
      expect(h.turn(behind.turn_id)).toMatchObject({ state: 'live', cut_cause: 'job_cut' })
      const placed = h.placed()

      expect(h.core.stop(behind.turn_id, by)).toEqual({ ok: true })
      h.core.cancelJob(jobId, by)
      // What could carry it on: the answer sent again, a restart, the stopped turn let go, the job's old cap.
      await h.core.resumeDeferred(CHAT, 'allow', question)
      await h.tick(GRACE_MS + SEC)
      const again = h.restart()
      wireJobs(again, deps)
      await again.tick(9 * HOUR)
      await settle()
      expect(jobTurns()).toEqual(before)
      expect(h.placed()).toEqual(placed)
      expect(jobsOf(h)).toMatchObject([{ job_id: jobId, state: 'ended', outcome: 'budget' }])
    } finally {
      setTimings({})
    }
  }))

  it('every turn of a job is in the job\'s own chat: a step sent to another chat of the same person is refused', () => inAgent(async h => {
    const { rootId, jobId } = await startJob(h)
    const step = liveTurn(h)!
    await d1Chat(`${CHAT}_b`, MEMBER)
    const elsewhere = await h.core.submitTurn({
      chatId: `${CHAT}_b`, by, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium', sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: [],
      input: { clientTurnKey: `job_${jobId}_2`, text: 'x', priority: 'next', model: 'sonnet', attachments: [] },
    }, { onEnd: { kind: 'job-step', id: `job-step:${jobId}:3` }, job: { jobId, gen: 0, n: 2 } })
    expect(elsewhere).toEqual({ refused: { code: 'conflict' } })
    h.push(step.turn_id, ...deferredEnd(5))
    await settle()
    expect(await h.core.resumeDeferred(`${CHAT}_b`, 'allow', questionOf(h))).toEqual({ refused: { code: 'not_found' } })
    const resume = await h.core.resumeDeferred(CHAT, 'allow', questionOf(h))
    if (!('turnId' in resume)) throw new Error(`refused ${JSON.stringify(resume)}`)
    await settle()
    expect(h.turns().filter(t => t.job_id === jobId).map(t => [t.turn_id, t.chat_id])).toEqual([rootId, step.turn_id, resume.turnId].map(id => [id, CHAT]))
  }))

  it('two quick now messages that cut idle job turns never end the job stuck', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    for (let i = 0; i < 2; i++) {
      const jt = liveTurn(h)!
      await h.submit(CHAT, `key-quick${i}000`, { priority: 'now' })
      h.push(jt.turn_id, ev.started(), ev.checkpoint(5 + 2 * i, `u${5 + 2 * i}`, 4 + 2 * i), ev.finished('error_during_execution'), ev.released(cp(5 + 2 * i)))
      await settle()
      await h.tick(0)
      h.push(liveTurn(h)!.turn_id, ...fullAnswer('answered', 6 + 2 * i))
      await settle()
    }
    expect(jobsOf(h)[0]).toMatchObject({ job_id: jobId, state: 'running', idle_steps: 0 })
    expect(liveTurn(h)).toMatchObject({ job_id: jobId, job_n: 3 })
  }))

  it('Cancel on a waiting job closes its question: the chat takes messages again and an answer resumes nothing', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    h.push(liveTurn(h)!.turn_id, ...deferredEnd(5))
    await settle()
    const q = questionOf(h)
    h.core.cancelJob(jobId, by)
    expect(h.sql.exec('SELECT session, waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one()).toEqual({ session: 'resumable', waiting_json: null })
    expect(await h.core.resumeDeferred(CHAT, 'allow', q)).toEqual({ refused: { code: 'not_found' } })
    expect(await h.submit(CHAT, 'key-afterq1')).toMatchObject({ position: 'starting' })
  }))

  it.each([
    ['Cancel', (h: Harness, jobId: string) => { h.core.cancelJob(jobId, by) }],
    ['a Pause', async (h: Harness) => {
      await h.core.pause({ kind: 'person', memberId: 'm_admin' })
      await h.core.resume({ kind: 'person', memberId: 'm_admin' })
    }],
  ])('%s on a waiting job keeps the conversation: the next message resumes the session, and only the question\'s call is left out', (_, end) => inAgent(async h => {
    const { jobId } = await startJob(h)
    h.push(liveTurn(h)!.turn_id, ...deferredEnd(5))
    await settle()
    await end(h, jobId)
    await settle()
    expect(h.sql.exec('SELECT session, checkpoint_main_entries AS m, dropped_calls AS dropped FROM chat_state WHERE chat_id = ?', CHAT).one()).toEqual({ session: 'resumable', m: 5, dropped: '["tu_9"]' })
    const next = await h.submit(CHAT, 'key-keep0001')
    if (!('turnId' in next)) throw new Error(`refused ${JSON.stringify(next)}`)
    await settle()
    const start = h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as RunStart).find(r => r.runId === next.turnId)!
    expect(start).toMatchObject({ resume: true, expect: cp(5) })
  }))

  it('a call left out that is run again and given up again still frees the chat, and is listed once', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    h.push(liveTurn(h)!.turn_id, ...deferredEnd(5))
    await settle()
    h.core.cancelJob(jobId, by)
    await settle()
    const next = await h.submit(CHAT, 'key-again001')
    if (!('turnId' in next)) throw new Error(`refused ${JSON.stringify(next)}`)
    await settle()
    h.push(next.turnId, ...maxTurns(7))
    await settle()
    await h.tick(0)
    // A runner from before this release leaves nothing out, so the same call can be asked a second time.
    h.push(liveTurn(h)!.turn_id, ...deferredEnd(9))
    await settle()
    expect(h.sql.exec('SELECT session FROM chat_state WHERE chat_id = ?', CHAT).one().session).toBe('waiting')
    h.core.cancelJob(jobsOf(h).find(j => j.job_id !== jobId)!.job_id, by)
    expect(h.sql.exec('SELECT session, waiting_json, dropped_calls FROM chat_state WHERE chat_id = ?', CHAT).one()).toEqual({ session: 'resumable', waiting_json: null, dropped_calls: '["tu_9"]' })
  }))

  it('Cancel on a waiting job lets a message queued behind its question run', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const parked = liveTurn(h)!
    await h.submit(CHAT, 'key-behind01')
    h.push(parked.turn_id, ...deferredEnd(5))
    await settle()
    expect(jobsOf(h)[0].state).toBe('waiting')
    expect(h.turns().find(t => t.client_key === 'key-behind01')).toMatchObject({ state: 'queued' })
    h.core.cancelJob(jobId, by)
    await settle()
    expect(liveTurn(h)).toMatchObject({ client_key: 'key-behind01' })
  }))

  it('the answer to a job\'s question waits for a free runner; a Pause meanwhile still ends the job and its resume', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const parked = liveTurn(h)!
    h.push(parked.turn_id, ...deferredEnd(5))
    await settle()
    h.pool.placeAnswer = { refused: 'pool_full' }
    const r = await h.core.resumeDeferred(CHAT, 'allow', `q_${parked.turn_id.slice(2)}`)
    if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
    await settle()
    await h.tick(5 * MIN)
    expect(h.turn(r.turnId)).toMatchObject({ state: 'queued', job_id: jobId })
    expect(jobsOf(h)[0]).toMatchObject({ state: 'running', last_turn_id: r.turnId })
    await h.core.pause(by)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'cancelled' })
    expect(h.turn(r.turnId).state).toBe('cancelled')
    h.pool.placeAnswer = { admitted: 'runner-0' }
    await h.core.resume(by)
    await h.tick(5 * MIN)
    expect(liveTurn(h)).toBeUndefined()
  }))

  it('Pause while a person\'s turn is ending at max_turns, then Resume: no job', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    wireJobs(h)
    const r = await h.submit(CHAT, 'key-pausend')
    await settle()
    if (!('turnId' in r)) throw new Error('refused')
    h.push(r.turnId, ev.started(), ev.tool('Bash'), ev.checkpoint(3, 'u3', 2), ev.finished('error_max_turns'))
    expect(h.turn(r.turnId)).toMatchObject({ state: 'ending', outcome: 'failed', failure: 'max_turns' })
    await h.core.pause({ kind: 'person', memberId: 'm_admin' })
    h.push(r.turnId, ev.released(cp(3)))
    await settle()
    expect(h.turn(r.turnId)).toMatchObject({ state: 'ended', failure: 'max_turns', cancel_why: 'paused' })
    await h.core.resume({ kind: 'person', memberId: 'm_admin' })
    await h.tick(MIN)
    expect(jobsOf(h)).toEqual([])
    expect(h.turns()).toHaveLength(1)
  }))

  it('jobs off (no job ports): a person\'s turn is never cut, it runs on to the runner\'s own stop', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    const r = await h.submit(CHAT, 'key-nocut01')
    await settle()
    if (!('turnId' in r)) throw new Error('refused')
    h.push(r.turnId, ev.started(), ev.tool('Bash'))
    h.pool.statusAnswer = { state: 'live', containerGone: false }
    for (let i = 0; i < 6; i++) { await h.tick(5 * MIN); h.push(r.turnId, ev.text(`step ${i}`)) }
    expect(h.turn(r.turnId)).toMatchObject({ state: 'live', cut_cause: null, interrupt_asked: 0 })
  }))

  it('a short JOB_CUT_MS cuts on time: the first watch comes no later than the cut', () => inAgent(async h => {
    setTimings({ JOB_CUT_MS: 30 * SEC })
    try {
      await d1Chat(CHAT, MEMBER)
      wireJobs(h)
      const r = await h.submit(CHAT, 'key-short01')
      await settle()
      if (!('turnId' in r)) throw new Error('refused')
      h.push(r.turnId, ev.started(), ev.tool('Bash'))
      await h.tick(31 * SEC)
      expect(h.turn(r.turnId)).toMatchObject({ cut_cause: 'job_cut', interrupt_asked: 1 })
    } finally {
      setTimings({})
    }
  }))

  it('the monthly cap ends the job budget with its own words: raise the monthly cap, not the job budget', () => inAgent(async h => {
    const { deps } = await startJob(h)
    const reserve = h.usage.reserve.bind(h.usage)
    h.usage.reserve = async t => (t.jobId !== undefined ? { refused: 'cap_reached' } : reserve(t))
    h.push(liveTurn(h)!.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'budget', end_cause: 'month_cap' })
    expect(deps.sent.map(n => [n.outcome, n.cause])).toEqual([['budget', 'month_cap']])
    // The chat and its stored job say it too, so the result card names the right limit live and after a reload.
    expect(jobEvents(h).filter(e => e.type === 'job.ended')).toMatchObject([{ outcome: 'budget', cause: 'month_cap' }])
    expect(h.core.chatJob(CHAT)).toMatchObject({ outcome: 'budget', cause: 'month_cap' })
    const notice = jobNoticeInput(deps.sent[0])
    expect(notice.body).toBe(MONTH_CAP_BODY)
    expect(MONTH_CAP_BODY).toContain('The workspace reached')
    expect(() => checkNotice(NOTICE_TEMPLATES, notice)).not.toThrow()
  }))
})

describe('a job whose turn is refused because other turns hold the rest of the month\'s money', () => {
  /** The job's live turn asks for a call past its start hold while the money is held elsewhere: it ends `budget_busy`. */
  const refusedMidRun = async (h: Harness, entries: number) => {
    const t = liveTurn(h)!
    h.push(t.turn_id, ev.started(), ev.tool('Bash'))
    await h.core.admitModelCall(t.turn_id, `call-${entries}`, { model: 'claude-sonnet-5-6', inputTokens: 1000, maxTokens: 1000, modifiers: {}, micro: 400_000 })
    h.push(t.turn_id, ev.released(cp(entries)))
    await settle()
    expect(h.turn(t.turn_id)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'budget_busy' })
    await h.tick(0)
  }

  it('waits before the next step, longer each time, and ends for the monthly cap when the money never frees', () => inAgent(async h => {
    const { deps, jobId } = await startJob(h)
    h.usage.extendRefusal = 'held'
    // A minute, doubled each time: 31 minutes in all, longer than any one turn of the others can hold the money.
    for (const [i, minutes] of [1, 2, 4, 8, 16].entries()) {
      await refusedMidRun(h, 5 + i)
      await h.tick(minutes * MIN - SEC)
      expect(liveTurn(h)).toBeUndefined()
      expect(jobsOf(h)[0]).toMatchObject({ state: 'running' })
      await h.tick(SEC)
      expect(liveTurn(h)).toMatchObject({ job_id: jobId, job_n: 2 + i })
    }
    await refusedMidRun(h, 10)
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'budget' })
    expect(deps.sent.map(n => [n.outcome, n.cause])).toEqual([['budget', 'month_cap']])
  }))

  it('a step that gets its money in between starts the count again', () => inAgent(async h => {
    await startJob(h)
    h.usage.extendRefusal = 'held'
    await refusedMidRun(h, 5)
    await h.tick(MIN)
    await refusedMidRun(h, 6)
    await h.tick(2 * MIN)
    h.push(liveTurn(h)!.turn_id, ...maxTurns(7))
    await settle()
    await h.tick(0)
    await refusedMidRun(h, 8)
    await h.tick(MIN)
    expect(liveTurn(h)).toMatchObject({ job_n: 5 })
  }))
})

describe('review round 2: a turn ending, a job\'s question', () => {
  const deferredEnd = (n: number): RunEventBody[] => [ev.started(), ev.tool('Bash'), ev.deferred(), ev.checkpoint(n, `u${n}`, n - 1), ev.success(), ev.released(cp(n))]
  /** A person's turn whose terminal event came (`ending` at max_turns), its `released` not yet. */
  async function endingAtLimit(h: Harness): Promise<string> {
    await d1Chat(CHAT, MEMBER)
    wireJobs(h)
    const r = await h.submit(CHAT, `key-end${Math.random().toString(36).slice(2, 8)}`)
    await settle()
    if (!('turnId' in r)) throw new Error('refused')
    h.push(r.turnId, ev.started(), ev.tool('Bash'), ev.checkpoint(3, 'u3', 2), ev.finished('error_max_turns'))
    expect(h.turn(r.turnId)).toMatchObject({ state: 'ending', outcome: 'failed', failure: 'max_turns', fenced: 0 })
    return r.turnId
  }

  it('a chat deleted while its turn is ending at its limit: no job (no ledger job, no notice)', () => inAgent(async h => {
    const id = await endingAtLimit(h)
    h.core.endChats([{ id: CHAT, rev: 2 }])
    expect(h.turn(id)).toMatchObject({ cancel_why: 'deleted', failure: 'max_turns', fenced: 1 })
    h.push(id, ev.released(cp(3)))
    await settle()
    await h.tick(MIN)
    expect(jobsOf(h)).toEqual([])
    expect(h.usage.calls.filter(c => c.method === 'openJob')).toEqual([])
  }))

  it('an owner removed while their turn is ending at its limit: no job', () => inAgent(async h => {
    const id = await endingAtLimit(h)
    h.core.onMemberRemoved(MEMBER)
    expect(h.turn(id).cancel_why).toBe('removed')
    h.push(id, ev.released(cp(3)))
    await settle()
    await h.tick(MIN)
    expect(jobsOf(h)).toEqual([])
  }))

  it('Pause, then Resume before the ending turn\'s released: no job (cancel_why, not the pause flag, says so)', () => inAgent(async h => {
    const id = await endingAtLimit(h)
    await h.core.pause({ kind: 'person', memberId: 'm_admin' })
    await h.core.resume({ kind: 'person', memberId: 'm_admin' })
    h.push(id, ev.released(cp(3)))
    await settle()
    await h.tick(MIN)
    expect(h.turn(id)).toMatchObject({ state: 'ended', cancel_why: 'paused' })
    expect(jobsOf(h)).toEqual([])
  }))

  it('Pause and Resume on a turn the gate already fenced for turn_budget: no job', () => inAgent(async h => {
    await d1Chat(CHAT, MEMBER)
    wireJobs(h)
    const r = await h.submit(CHAT, 'key-gatefen')
    await settle()
    if (!('turnId' in r)) throw new Error('refused')
    h.push(r.turnId, ev.started(), ev.tool('Bash'))
    h.core.fence(h.turn(r.turnId), { outcome: 'failed', reason: 'turn_budget' })
    expect(h.turn(r.turnId)).toMatchObject({ state: 'ending', fenced: 1, failure: 'turn_budget', cancel_why: null })
    await h.core.pause({ kind: 'person', memberId: 'm_admin' })
    await h.core.resume({ kind: 'person', memberId: 'm_admin' })
    expect(h.turn(r.turnId)).toMatchObject({ failure: 'turn_budget', cancel_why: 'paused' })
    h.push(r.turnId, ev.checkpoint(3, 'u3', 2), ev.released(cp(3)))
    await settle()
    await h.tick(MIN)
    expect(jobsOf(h)).toEqual([])
  }))

  it('Cancel while the job\'s deferred turn sits between its checkpoint and released: the question closes, the chat takes messages', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const t = liveTurn(h)!
    h.push(t.turn_id, ev.started(), ev.tool('Bash'), ev.deferred(), ev.checkpoint(5, 'u5', 4), ev.success())
    expect(h.sql.exec('SELECT session FROM chat_state WHERE chat_id = ?', CHAT).one().session).toBe('waiting')
    expect(jobsOf(h)[0].state).toBe('running')
    h.core.cancelJob(jobId, by)
    expect(h.sql.exec('SELECT session FROM chat_state WHERE chat_id = ?', CHAT).one().session).not.toBe('waiting')
    h.push(t.turn_id, ev.released(cp(5)))
    await settle()
    await h.tick(GRACE_MS)
    expect(h.sql.exec('SELECT session, waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one()).toMatchObject({ waiting_json: null })
    expect(h.sql.exec('SELECT session FROM chat_state WHERE chat_id = ?', CHAT).one().session).not.toBe('waiting')
    expect(await h.submit(CHAT, 'key-afterc1')).toMatchObject({ runId: expect.any(String) })
    expect(h.core.personData(MEMBER, 'count')).toMatchObject({ counts: { jobs: 1 } })
  }))

  it('a deferred job turn whose checkpoint arrives after its job ended never parks the chat', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const t = liveTurn(h)!
    h.push(t.turn_id, ev.started(), ev.tool('Bash'), ev.deferred())
    h.core.cancelJob(jobId, by)
    expect(h.turn(t.turn_id)).toMatchObject({ fenced: 1, state: 'ending' })
    // The grace still takes the late checkpoint and release.
    h.push(t.turn_id, ev.checkpoint(5, 'u5', 4), ev.released(cp(5)))
    await settle()
    expect(h.sql.exec('SELECT session, waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one()).toEqual({ session: 'resumable', waiting_json: null })
    // Saved resumable on a session that ends in the question: what resumes it leaves that call out.
    expect(h.sql.exec('SELECT dropped_calls FROM chat_state WHERE chat_id = ?', CHAT).one().dropped_calls).toBe('["tu_9"]')
    expect(await h.submit(CHAT, 'key-afterc2')).toMatchObject({ runId: expect.any(String) })
  }))

  it('a wait given up outside the engine (a resume into a chat in the trash): the job\'s step ends it cancelled, not at its cap', () => inAgent(async h => {
    await startJob(h)
    h.push(liveTurn(h)!.turn_id, ...deferredEnd(5))
    await settle()
    expect(jobsOf(h)[0].state).toBe('waiting')
    // The chat in the trash in D1: the resume gives the wait up (core.ts abandonWait) and fires the parked end.
    await d1Chat(CHAT, MEMBER, h.clock.now)
    const q = (JSON.parse(h.sql.exec<{ waiting_json: string }>('SELECT waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one().waiting_json) as { questionId: string }).questionId
    expect(await h.core.resumeDeferred(CHAT, 'allow', q)).toEqual({ refused: { code: 'not_found' } })
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'cancelled' })
  }))

  it('a now message ending a held job turn carries the job on (Q4 = B)', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const t = liveTurn(h)!
    // A platform stop before anything ran: held, no outcome yet.
    h.push(t.turn_id, ev.failed('session_crashed'))
    expect(h.turn(t.turn_id)).toMatchObject({ state: 'ending', outcome: null })
    await h.submit(CHAT, 'key-nowheld', { priority: 'now' })
    expect(h.turn(t.turn_id)).toMatchObject({ cut_cause: 'message', outcome: 'interrupted' })
    await h.tick(GRACE_MS)
    h.push(liveTurn(h)!.turn_id, ...fullAnswer('answered', 6))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)[0]).toMatchObject({ job_id: jobId, state: 'running' })
    expect(h.turns().find(x => x.job_n === 2)).toBeDefined()
  }))
})

describe('progress, the stored job and an older object', () => {
  it('the SDK\'s task events become job.progress; GET\'s read shows the job and its progress after a restart', () => inAgent(async h => {
    const { jobId, rootId } = await startJob(h)
    const t = liveTurn(h)!
    const sys = (m: Record<string, unknown>): RunEventBody => ({ type: 'sdk', truncated: false, message: { type: 'system', uuid: 'x', session_id: 's', ...m } })
    h.push(t.turn_id, ev.started(),
      sys({ subtype: 'task_started', task_id: 'tk1', task_type: 'local_agent', description: 'secret model text' }),
      sys({ subtype: 'task_progress', task_id: 'tk1', description: 'x', last_tool_name: 'WebFetch', usage: {} }),
      sys({ subtype: 'task_started', task_id: 'tk2', task_type: 'local_bash', description: 'y', ambient: true }),
      sys({ subtype: 'task_notification', task_id: 'tk1', status: 'completed', output_file: 'o', summary: 's' }))
    await settle()
    expect(jobEvents(h).filter(e => e.type === 'job.progress')).toEqual([
      { type: 'job.progress', jobId, label: 'Bringing in helpers', helpers: 1 },
      { type: 'job.progress', jobId, label: 'Reading a web page', helpers: 1 },
      { type: 'job.progress', jobId, label: 'A helper finished', helpers: 0 },
    ])
    const h2 = h.restart()
    wireJobs(h2)
    expect(h2.core.chatJob(CHAT)).toMatchObject({ jobId, chatId: CHAT, rootTurnId: rootId, state: 'running', outcome: null, progress: { label: 'A helper finished', helpers: 0 }, cost: null, endedAt: null })
    expect(h2.core.chatJob('c_none')).toBeNull()
  }))

  it('person data (P8 C1): busy while the job runs or its notice is unwritten; then its row is counted and deleted', () => inAgent(async h => {
    await startJob(h)
    expect(h.core.personData(MEMBER, 'delete')).toEqual({ busy: true })
    h.push(liveTurn(h)!.turn_id, ...fullAnswer(`done\n${JOB_DONE_LINE}`, 5))
    await settle()
    await h.tick(MIN)
    expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', result_sent: 1 })
    expect(h.core.personData(MEMBER, 'count')).toMatchObject({ counts: { jobs: 1 } })
    expect(h.core.personData(MEMBER, 'delete')).toMatchObject({ counts: { jobs: 1 } })
    expect(jobsOf(h)).toEqual([])
    expect(h.sql.exec("SELECT COUNT(*) AS n FROM due_tasks WHERE id LIKE 'job-%'").one().n).toBe(0)
  }))

  it('a pre-M1 object upgrades: the new turns columns and the jobs table arrive, its rows kept', () => inAgent(async h => {
    await h.submit('c_old', 'key-oldrow1')
    await settle()
    h.sql.exec('DROP INDEX turns_job')
    h.sql.exec('DROP TABLE jobs')
    for (const col of ['job_id', 'job_n', 'cut_cause', 'person_stop', 'recovered', 'source']) h.sql.exec(`ALTER TABLE turns DROP COLUMN ${col}`)
    createAgentTables(h.sql)
    const cols = h.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('turns')").toArray().map(r => r.name)
    expect(cols).toEqual(expect.arrayContaining(['job_id', 'job_n', 'cut_cause', 'person_stop', 'recovered', 'source']))
    expect(h.turns()).toHaveLength(1)
    expect(h.turns()[0]).toMatchObject({ client_key: 'key-oldrow1', job_id: null, person_stop: 0, recovered: 0, source: null })
    expect(jobsOf(h)).toEqual([])
    // The upgraded object runs jobs.
    const h2 = h.restart()
    await startJob(h2)
    expect(jobsOf(h2)).toHaveLength(1)
  }))

  it('a waiting job\'s clock stops: past its cap it still waits, and the answer moves the cap on by the time waited', () => inAgent(async h => {
    setTimings({ JOB_DEADLINE_MS: 2 * HOUR })
    try {
      await startJob(h)
      const cap = jobsOf(h)[0].deadline_ms
      const t = liveTurn(h)!
      h.push(t.turn_id, ev.started(), ev.tool('Bash'), ev.deferred(), ev.checkpoint(5, 'u5', 4), ev.success(), ev.released(cp(5)))
      await settle()
      expect(jobsOf(h)[0].state).toBe('waiting')
      const since = jobsOf(h)[0].waiting_since_ms!
      await h.tick(3 * HOUR)
      expect(jobsOf(h)[0]).toMatchObject({ state: 'waiting', outcome: null, deadline_ms: cap })
      const q = (JSON.parse(h.sql.exec<{ waiting_json: string }>('SELECT waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one().waiting_json) as { questionId: string }).questionId
      const r = await h.core.resumeDeferred(CHAT, 'allow', q)
      if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
      await settle()
      const job = jobsOf(h)[0]
      expect(job).toMatchObject({ state: 'running', waiting_since_ms: null })
      expect(job.deadline_ms).toBe(cap + (h.clock.now - since))
      // The cap still holds once the job runs again: past the moved cap its live turn is cut and the job ends time.
      await h.tick(job.deadline_ms - h.clock.now)
      expect(jobsOf(h)[0]).toMatchObject({ state: 'ended', outcome: 'time' })
    } finally {
      setTimings({})
    }
  }))
})

describe("Stage 1 M2-Q: a person's question while a job runs", () => {
  it("an answer that comes while the job's next step is starting goes first: the step is cancelled and the job goes on after it", () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const cont1 = liveTurn(h)!
    const mine = await h.submit(CHAT, 'key-mine02')
    if (!('turnId' in mine)) throw new Error(`refused ${JSON.stringify(mine)}`)
    h.push(cont1.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    const next = h.turns().find(t => t.job_id === jobId && t.state === 'queued')!
    const hold = deferred()
    h.core.beforeStep = async (step, turnId) => { if (step === 'model' && turnId === next.turn_id) await hold.promise }
    h.push(mine.turnId, ev.started(), ev.deferred(), ev.checkpoint(6, 'u6', 5), ev.success(), ev.released(cp(6)))
    await settle()
    expect(h.turn(next.turn_id).state).toBe('starting')
    const r = await h.core.resumeDeferred(CHAT, 'allow', questionOf(h))
    if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
    expect(r.position).toBe('queued')
    hold.resolve()
    await settle()
    expect(h.turn(next.turn_id)).toMatchObject({ state: 'cancelled', cancel_why: 'session_unusable' })
    expect(h.turn(r.turnId).state).toBe('live')
    h.push(r.turnId, ...fullAnswer('answered', 7))
    await settle()
    await h.tick(SEC)
    expect(jobsOf(h)[0]).toMatchObject({ job_id: jobId, state: 'running' })
    expect(liveTurn(h)).toMatchObject({ job_id: jobId })
  }))

  const questionOf = (h: Harness) => (JSON.parse(h.sql.exec<{ waiting_json: string }>('SELECT waiting_json FROM chat_state WHERE chat_id = ?', CHAT).one().waiting_json) as { questionId: string }).questionId
  const jobTurns = (h: Harness, jobId: string) => h.turns().filter(t => t.job_id === jobId)

  it('the continuation behind the question waits it out (never failed), and the answer wakes it at once, not a minute later', () => inAgent(async h => {
    const { jobId } = await startJob(h)
    const cont1 = liveTurn(h)!
    // The person writes while the job runs (Q4 = B: the job carries on); their turn queues behind the continuation.
    const mine = await h.submit(CHAT, 'key-mine01')
    if (!('turnId' in mine)) throw new Error(`refused ${JSON.stringify(mine)}`)
    h.push(cont1.turn_id, ...maxTurns(5))
    await settle()
    await h.tick(0)
    // The person's turn runs and asks a question: the chat waits on it.
    const asking = h.turns().find(t => t.turn_id === mine.turnId)!
    expect(asking.state).toBe('live')
    h.push(asking.turn_id, ev.started(), ev.deferred(), ev.checkpoint(6, 'u6', 5), ev.success(), ev.released(cp(6)))
    await settle()
    await h.tick(0)
    await h.tick(SEC)
    expect(jobsOf(h)[0]).toMatchObject({ job_id: jobId, state: 'running', outcome: null })
    const before = jobTurns(h, jobId).length
    // Answered: the resume runs and ends; the job's continuation goes now.
    const r = await h.core.resumeDeferred(CHAT, 'allow', questionOf(h))
    if (!('turnId' in r)) throw new Error(`refused ${JSON.stringify(r)}`)
    await settle()
    h.push(r.turnId, ...fullAnswer('answered', 7))
    await settle()
    await h.tick(SEC)
    expect(jobsOf(h)[0]).toMatchObject({ job_id: jobId, state: 'running', outcome: null })
    const after = jobTurns(h, jobId)
    expect(after.length).toBeGreaterThan(before)
    expect(['queued', 'starting', 'live']).toContain(after.at(-1)!.state)
  }))
})
