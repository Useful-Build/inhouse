// A stopped task stays stopped, over random orders of events in one chat: the person's messages, a turn that works, asks a
// question, files a change (or asks for one that another message waits on), sets a check-back, hits its limit (a long job),
// ends or crashes, an answer (also one a deploy holds back, or still on its way as the next thing happens), a settled
// change's result, Stop, an interrupt, Cancel, Pause, and the object restarted. The test keeps its own account of which
// tasks each turn is of (the messages it follows from: more than one for a change that several asked for) and what the
// person ended. Checked after every step:
//  1. nothing of a task runs or starts once the person ended it, and none of its stored answers is given to any turn; an
//     answer they give after the Stop starts its own turn, and what that turn asks for is followed up;
//  2. a task they didn't end is untouched: no turn of it is marked or stopped, its job isn't cancelled, its answers stand;
//     and at rest each of its messages and each of its settled changes' results had their turn.
// "Change something" isn't an event here: the turn that drafts a stopped task's card again is that task's (asks-owed.test.ts).
// A Library delete isn't an event of its own: it asks the same question of its answer (`answerStands`) as a question does.
import { fc } from '@fast-check/vitest'
import { beforeEach, describe, expect, it } from 'vitest'
import { world } from '../../outbox/test-support.ts'
import { MIN, SEC, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { jobsOf, wireJobs } from '../../testing/brand-agent/job-kit.ts'
import { asked, asksOf, by, cp, db, liveTurn, settled } from '../../testing/brand-agent/stop-kit.ts'
import { beganAt, checkBacks, init, qid, wireCheckBacks, withCheckBacks } from '../../testing/brand-agent/answer-kit.ts'
import { checkTimeBoxed } from '../../testing/time-boxed.ts'
import { d1Reports } from './asks.ts'
import type { TurnRow } from './core.ts'

beforeEach(async () => { await world(db) })

const OPS = ['message', 'now', 'work', 'ask', 'askHeld', 'answer', 'answerHeld', 'answerSent', 'letGo', 'file', 'share', 'checkBack', 'settle', 'limit', 'done', 'crash', 'stop', 'stopWaiting', 'interrupt', 'cancel', 'pause', 'restart'] as const
type Op = (typeof OPS)[number]
const WEIGHT: Partial<Record<Op, number>> = { ask: 5, answer: 6, file: 3, settle: 3, limit: 3, crash: 3, stop: 3, message: 3 }
/** Where a case begins: most are deep in a task already, since random steps seldom get there. */
const BEGIN: readonly Op[][] = [
  [], ['ask', 'answer'], ['askHeld', 'answer'], ['askHeld', 'answerHeld'], ['file', 'ask', 'answer', 'crash', 'message'], ['ask', 'answer', 'file', 'crash', 'message'],
  ['limit', 'ask', 'answer'], ['limit', 'message', 'limit', 'ask', 'answer'], ['file', 'limit', 'settle', 'limit', 'ask', 'answer'], ['file', 'file', 'limit', 'settle', 'limit', 'ask', 'answer', 'settle'],
  ['file', 'checkBack', 'done'], ['askHeld', 'answerSent', 'stop'], ['askHeld', 'stop', 'answer', 'file', 'done'], ['file', 'askHeld', 'stop', 'answer', 'limit', 'message', 'limit', 'share', 'settle'], ['file', 'ask', 'answer', 'crash', 'message', 'work', 'stop'],
  ['file', 'limit', 'message', 'limit', 'share', 'done', 'settle'], ['file', 'limit', 'message', 'limit', 'share', 'done', 'settle', 'limit', 'ask', 'answer', 'message', 'crash', 'stop'],
]
const opArb: fc.Arbitrary<Op> = fc.oneof(...OPS.map(op => ({ weight: WEIGHT[op] ?? 2, arbitrary: fc.constant(op) })))

const running = (t: TurnRow) => ['queued', 'starting', 'live'].includes(t.state) && t.fenced === 0 && t.interrupt_asked === 0

async function run(h0: Harness, ops: readonly Op[]) {
  let h = h0
  const deps = wireJobs(h)
  wireCheckBacks(h)
  const { chat } = await liveTurn(h)
  let entries = 1
  let key = 0
  /** The turns that asked for each change, and those settled. */
  const cards = new Map<string, { by: string[]; settled: boolean }>()
  /** The answers given after their task had been ended: each begins a task of its own. */
  const since = new Set<string>()
  /** The tasks the person ended. */
  const ended = new Set<string>()
  /** The turns that had started by the time the last of their tasks was ended. */
  const hadStarted = new Map<string, boolean>()
  /** The answered call the session still ends in: who asked it, whether a turn had worked on past it and crashed, and whether the person stopped one since. */
  let call: { asking: string; past: boolean; held: boolean } | null = null
  let held: string | null = null
  /** An answer saved and not yet with the agent: whose question, when they gave it, and what had been ended by then. */
  let sent: { asking: string; atMs: number; late: boolean } | null = null

  const all = () => h.turns().filter(t => t.chat_id === chat)
  const live = () => all().find(t => t.state === 'live')
  /** The messages a turn follows from, by the test's own account. */
  const tasksOf = (t: TurnRow): string[] => {
    const from = (ids: string[]) => [...new Set(ids.flatMap(id => tasksOf(h.turn(id))))]
    if (since.has(t.turn_id)) return [t.turn_id]
    if (t.source === 'question') return from([`t_${t.client_key.slice('resume_q_'.length)}`])
    if (t.source === 'action') return from(cards.get(/^act_(ac_.{22})/.exec(t.client_key)![1]!)!.by)
    if (t.source === 'check_back') return from([/^cb_(t_.{22})/.exec(t.client_key)![1]!])
    return t.source === 'job' ? from([jobsOf(h).find(j => j.job_id === t.job_id)!.root_turn_id]) : [t.turn_id]
  }
  /** The person ended all of what the turn follows from. */
  const over = (t: TurnRow): boolean => tasksOf(t).every(x => ended.has(x))
  const answerOf = (asking: string) => all().find(t => t.client_key === `resume_${qid(asking)}`)
  const waiting = () => h.sql.exec<{ s: string }>('SELECT session AS s FROM chat_state WHERE chat_id = ?', chat).one().s === 'waiting'
  const jobTasks = (): string[] => { const j = jobsOf(h).find(x => x.state !== 'ended'); return j === undefined ? [] : tasksOf(h.turn(j.root_turn_id)) }
  const ofJob = (t: TurnRow): boolean => { const j = jobTasks(); return tasksOf(t).some(x => j.includes(x)) }
  const worked = (t: TurnRow) => t.parts_n > 0

  /** The turn ends with its session saved further on. */
  const end = (t: TurnRow, ...how: Parameters<Harness['push']>[1][]) => {
    entries++
    h.push(t.turn_id, ev.started(), init, ...(how.length > 0 ? [ev.tool('Bash')] : []), ev.checkpoint(entries, `u${entries}`, entries - 1), ...(how.length > 0 ? how : [ev.success()]), ev.released(cp(entries)))
    call = null
  }
  const ends = (tasks: string[]) => {
    for (const x of tasks) ended.add(x)
    for (const t of all()) if (over(t) && !hadStarted.has(t.turn_id)) hadStarted.set(t.turn_id, t.started_at_ms !== null)
  }
  /** The person ends the turn: its tasks, and the earlier one whose answer it took in (never a living job's). */
  const personEnds = (t: TurnRow, how: 'stop' | 'interrupt') => {
    const answer = call !== null && !call.past && t.state === 'live' ? answerOf(call.asking) : undefined
    const tasks = [...tasksOf(t), ...(answer !== undefined && !ofJob(answer) ? tasksOf(answer) : [])]
    expect(h.core[how](t.turn_id, by)).toEqual({ ok: true })
    ends(tasks)
    if (call?.past && t.state === 'live') call.held = true
  }
  /** Every runner told to stop lets go: what its turn had done is saved, or the session is where it was. */
  const runnersLetGo = async () => {
    for (const t of all().filter(x => (x.state === 'live' && x.interrupt_asked === 1) || (x.state === 'ending' && x.fenced === 1))) {
      if (t.interrupt_asked === 1 && t.fenced === 0) h.push(t.turn_id, ev.failed('interrupted'))
      // One that asked had saved its session at the call.
      if (t.deferred_json !== null) h.push(t.turn_id, ev.released(cp(entries)))
      else if (worked(t)) {
        h.push(t.turn_id, ev.released(cp(++entries)))
        call = null
      } else h.push(t.turn_id, ev.released(null, false))
      await settle()
    }
  }

  /** The answer reaches the agent: a turn of its own, or none when the person ended the task since they gave it. */
  const arrives = async (a: NonNullable<typeof sent>): Promise<boolean> => {
    const asking = h.turn(a.asking)
    const since0 = !a.late && over(asking)
    const r = await h.core.resumeDeferred(chat, 'allow', qid(a.asking), a.atMs)
    if ('refused' in r) return false
    expect(since0, 'an answer given before the Stop has a turn').toBe(false)
    if (a.late) since.add(r.turnId)
    return true
  }

  const step = async (op: Op) => {
    h.clock.now += SEC
    const t = live()
    const wasSent = sent
    switch (op) {
      case 'message': case 'now': await h.submit(chat, `key-prop-${String(++key).padStart(4, '0')}`, { member: by.memberId, priority: op === 'now' ? 'now' : 'next' }); break
      case 'work': if (t && !t.deferred_json) h.push(t.turn_id, ev.started(), init, ev.text('On it.')); break
      case 'ask': case 'askHeld':
        if (!t || t.deferred_json) break
        entries++
        h.push(t.turn_id, ev.started(), ev.deferred(), ev.checkpoint(entries, `u${entries}`, entries - 1), ...(op === 'ask' ? [ev.success(), ev.released(cp(entries))] : []))
        call = { asking: t.turn_id, past: false, held: false }
        break
      case 'answer': case 'answerHeld': case 'answerSent': {
        if (call === null || !waiting() || held !== null || sent !== null) break
        const a = { asking: call.asking, atMs: h.clock.now, late: over(h.turn(call.asking)) }
        if (op === 'answerSent') { sent = a; break }
        if (op === 'answerHeld') h.core.drain()
        if (await arrives(a)) break
        if (!a.late) held = a.asking
        // One given after a Stop and held back is the same as one given once the deploy is over.
        else { await h.core.warmup(); h.sched.cancel(`deferred-resume:${qid(a.asking)}`) }
        break
      }
      case 'letGo': if (t?.deferred_json) h.push(t.turn_id, ev.success(), ev.released(cp(entries))); break
      case 'file':
        if (!t || t.deferred_json) break
        h.push(t.turn_id, ev.started(), init, ev.text('Asked.'))
        cards.set(await asked(h, t.turn_id, chat, cards.size + 1), { by: [t.turn_id], settled: false })
        for (const id of cards.keys()) await d1Reports(db).set(id, 'later', [null])
        break
      case 'share': {
        const waits = [...cards].find(([, c]) => !c.settled && !c.by.includes(t?.turn_id ?? ''))
        if (!t || t.deferred_json || !waits) break
        expect(asksOf(h).noted(t.turn_id, waits[0])).toBe(true)
        waits[1].by.push(t.turn_id)
        break
      }
      case 'checkBack': if (t && !t.deferred_json) checkBacks(h).set(t.turn_id, { minutes: 1, note: 'the image job' }); break
      case 'settle': {
        const next = [...cards].find(([, c]) => !c.settled)
        if (!next) break
        next[1].settled = true
        await settled(next[0])
        await asksOf(h).deliver(next[0])
        break
      }
      case 'limit': if (t && !t.deferred_json) end(t, ev.finished('error_max_turns')); break
      case 'done': if (t && !t.deferred_json) end(t); break
      case 'crash':
        // On a session of its own it would leave the chat damaged, which is no Stop's doing.
        if (!t || t.deferred_json || beganAt(h, t.turn_id) === null) break
        if (call !== null && worked(t)) call.past = true
        h.push(t.turn_id, ev.started(), init, ev.failed('session_crashed'), ev.released(null))
        break
      case 'stop': case 'interrupt': if (t) personEnds(t, op); break
      case 'stopWaiting': { const q = all().find(x => x.state === 'queued'); if (q) personEnds(q, 'stop'); break }
      case 'cancel': {
        const j = jobsOf(h).find(x => x.state !== 'ended')
        if (!j) break
        const tasks = jobTasks()
        h.core.cancelJob(j.job_id, by)
        ends(tasks)
        break
      }
      case 'pause': {
        // It ends the long job and its task. Of the others only what runs is stopped, and an answer waits it out.
        const tasks = jobTasks()
        await h.core.pause(by)
        ends(tasks)
        await settle()
        await runnersLetGo()
        await h.core.resume(by)
        break
      }
      case 'restart': h = h.restart(); wireJobs(h, deps); wireCheckBacks(h); break
    }
    await settle()
    await runnersLetGo()
    if (held !== null && op !== 'answerHeld') {
      // The deploy is over as it is for real: its warm-up starts whatever each run had waiting, not only this answer.
      await h.core.warmup()
      await h.tick(MIN)
      held = null
    }
    if (wasSent !== null) {
      sent = null
      await arrives(wasSent)
      await settle()
    }
    // A minute on whenever a check-back waits, so it opens.
    await h.tick(checkBacks(h).waits(chat) ? MIN : 0)
  }

  const check = (after: string) => {
    for (const t of all()) {
      const what = `${after}: ${t.source} turn of ${over(t) ? 'an ended' : 'a live'} task`
      if (over(t)) {
        expect(running(t), `${what} runs`).toBe(false)
        if (t.started_at_ms !== null) expect(hadStarted.get(t.turn_id), `${what} started since`).toBe(true)
      } else {
        expect(t, what).toMatchObject({ person_stop: 0 })
        expect(t.outcome, what).not.toBe('stopped')
      }
    }
    for (const j of jobsOf(h)) if (j.outcome === 'cancelled') expect(over(h.turn(j.root_turn_id)), `${after}: a cancelled job`).toBe(true)
    // The answer the session still ends in, asked for by whichever turn has it now.
    const [t, answer] = [live(), call === null ? undefined : answerOf(call.asking)]
    if (!t || !running(t) || !answer) return
    const stands = () => expect(h.core.answerStands(t.turn_id, qid(call!.asking)), `${after}: the answer, asked for by a ${t.source} turn`)
    if (over(answer)) stands().toBe(false)
    // Once a turn had worked on past the call, only a living job is sure to need it again, and a Stop since holds for it.
    else if (!call!.past || ofJob(answer)) stands().toBe(true)
    else if (call!.held) stands().toBe(false)
  }

  const did: Op[] = []
  for (const op of ops) {
    did.push(op)
    await step(op)
    check(did.join(' '))
  }
  // To rest: every question answered, every turn ended, every change settled.
  for (let i = 0; i < 60; i++) {
    const open = waiting()
    if (open) await step('answer')
    if (live()?.deferred_json) await step('letGo')
    await step(live() ? 'done' : 'settle')
    for (const [id, c] of cards) if (c.settled) await asksOf(h).deliver(id)
    await settle()
    check(`${did.join(' ')}, to rest`)
    if (!open && !waiting() && !all().some(running) && ![...cards.values()].some(c => !c.settled) && jobTasks().length === 0 && !checkBacks(h).waits(chat)) break
  }
  for (const t of all()) {
    if (t.source === 'person' && !over(t) && t.cancel_why !== 'paused') expect(t.started_at_ms, `${did.join(' ')}: a message never ran`).not.toBeNull()
  }
  for (const [id, c] of cards) {
    if (c.by.every(x => over(h.turn(x)))) continue
    expect(all().some(t => t.client_key.startsWith(`act_${id}`) && t.started_at_ms !== null), `${did.join(' ')}: a change's result never ran`).toBe(true)
  }
}

describe('a stopped task stays stopped', () => {
  it("a long job's change asked and was answered, their message sent now is stopped, and so is the next one once the job had worked on: the answer stays the job's", () =>
    inAgent(h => run(h, ['file', 'limit', 'settle', 'limit', 'ask', 'answer', 'now', 'stop', 'file', 'stop']), withCheckBacks))

  it("a stopped task's card is answered and becomes a long job, a message beside it asks for that task's change again and is stopped: the job runs on", () =>
    inAgent(h => run(h, ['file', 'askHeld', 'stop', 'answer', 'limit', 'message', 'limit', 'share', 'settle', 'stop']), withCheckBacks))

  it("a change that a long job and a message both asked for asked in its turn and was answered, a message that was to take the answer in is stopped, and a later one works on: Cancel on the job leaves the other message's answer", () =>
    inAgent(h => run(h, ['file', 'limit', 'message', 'limit', 'share', 'done', 'settle', 'limit', 'ask', 'answer', 'message', 'crash', 'stop', 'now', 'file', 'cancel']), withCheckBacks))

  it("the same, and Stop ends the job before the later message works on: that work leaves the other message's answer", () =>
    inAgent(h => run(h, ['file', 'limit', 'message', 'limit', 'share', 'done', 'settle', 'limit', 'ask', 'answer', 'message', 'crash', 'stop', 'stop', 'now', 'file', 'message']), withCheckBacks))

  it("a message queued behind the stopped one starts as it ends, and isn't counted as having run before it", () =>
    inAgent(h => run(h, ['file', 'limit', 'message', 'limit', 'share', 'done', 'settle', 'limit', 'ask', 'answer', 'message', 'crash', 'stop', 'message', 'message', 'stop', 'file', 'message']), withCheckBacks))

  it("a deploy holds back an answer of a long job's task and the job is cancelled: a message that waited behind the question runs once the deploy is over", () =>
    inAgent(h => run(h, ['file', 'file', 'limit', 'settle', 'limit', 'ask', 'answer', 'settle', 'message', 'ask', 'answerHeld', 'cancel', 'checkBack']), withCheckBacks))

  it('nothing of it acts or speaks, and the next task is untouched, over random orders of events', () => checkTimeBoxed('stop per task',
    fc.asyncProperty(fc.constantFrom(...BEGIN), fc.array(opArb, { minLength: 1, maxLength: 10 }), (begin, ops) => inAgent(h => run(h, [...begin, ...ops]), withCheckBacks)), { numRuns: 100, floor: 100, budgetMs: 120_000 }), 150_000)
})
