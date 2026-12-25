// A stopped task stays stopped, over random orders of events in one chat: the person's messages, a turn that works, asks a
// question, files a change, hits its limit (a long job), ends or crashes, an answer (also one a deploy holds back), a
// settled change's result, Stop, an interrupt, Cancel, and the object restarted. The test keeps its own account of which
// task each turn is of (the message it follows from) and what the person ended. Checked after every step:
//  1. nothing of a task runs or starts once the person ended it, and none of its stored answers is given to any turn; an
//     answer they give after the Stop starts its own turn;
//  2. a task they didn't end is untouched: no turn of it is marked or stopped, its job isn't cancelled, its answers stand;
//     and at rest each of its messages and each of its settled changes' results had their turn.
import { fc } from '@fast-check/vitest'
import { beforeEach, describe, expect, it } from 'vitest'
import { world } from '../../outbox/test-support.ts'
import { MIN, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { jobsOf, wireJobs } from '../../testing/brand-agent/job-kit.ts'
import { asked, asksOf, by, cp, db, liveTurn, settled } from '../../testing/brand-agent/stop-kit.ts'
import { beganAt, init, qid } from '../../testing/brand-agent/answer-kit.ts'
import { checkTimeBoxed } from '../../testing/time-boxed.ts'
import { d1Reports } from './asks.ts'
import type { TurnRow } from './core.ts'

beforeEach(async () => { await world(db) })

const OPS = ['message', 'now', 'work', 'ask', 'askHeld', 'answer', 'answerHeld', 'letGo', 'file', 'settle', 'limit', 'done', 'crash', 'stop', 'stopWaiting', 'interrupt', 'cancel', 'restart'] as const
type Op = (typeof OPS)[number]
const WEIGHT: Partial<Record<Op, number>> = { ask: 5, answer: 6, file: 3, settle: 3, limit: 3, crash: 3, stop: 3, message: 3 }
/** Where a case begins: most are deep in a task already, since random steps seldom get there. */
const BEGIN: readonly Op[][] = [
  [], ['ask', 'answer'], ['askHeld', 'answer'], ['askHeld', 'answerHeld'], ['file', 'ask', 'answer', 'crash', 'message'], ['ask', 'answer', 'file', 'crash', 'message'],
  ['limit', 'ask', 'answer'], ['limit', 'message', 'limit', 'ask', 'answer'], ['file', 'limit', 'settle', 'limit', 'ask', 'answer'], ['file', 'file', 'limit', 'settle', 'limit', 'ask', 'answer', 'settle'],
]
const opArb: fc.Arbitrary<Op> = fc.oneof(...OPS.map(op => ({ weight: WEIGHT[op] ?? 2, arbitrary: fc.constant(op) })))

const running = (t: TurnRow) => ['queued', 'starting', 'live'].includes(t.state) && t.fenced === 0 && t.interrupt_asked === 0

async function run(h0: Harness, ops: readonly Op[]) {
  let h = h0
  const deps = wireJobs(h)
  const { chat } = await liveTurn(h)
  let entries = 1
  let key = 0
  /** Who filed each change, and those settled. */
  const cards = new Map<string, { by: string; settled: boolean }>()
  /** The answers given after their task had been ended: each begins a line of its own. */
  const since = new Set<string>()
  /** The tasks the person ended, and which of their turns had started by then. */
  const ended = new Map<string, Set<string>>()
  /**
   * The answered call the session still ends in: who asked it, whether a turn had worked on past it, and whether the person
   * then stopped a later one that began there: that ends no earlier task, but should the call run again, it gets no answer.
   */
  let call: { asking: string; past: boolean; stopped?: true } | null = null
  let held: string | null = null

  const all = () => h.turns().filter(t => t.chat_id === chat)
  const live = () => all().find(t => t.state === 'live')
  /** The message a turn follows from, by the test's own account. */
  const taskOf = (t: TurnRow): string => {
    if (t.source === 'question') return since.has(t.turn_id) ? t.turn_id : taskOf(h.turn(`t_${t.client_key.slice('resume_q_'.length)}`))
    if (t.source === 'action') return taskOf(h.turn(cards.get(/^act_(ac_.{22})/.exec(t.client_key)![1]!)!.by))
    return t.source === 'job' ? taskOf(h.turn(jobsOf(h).find(j => j.job_id === t.job_id)!.root_turn_id)) : t.turn_id
  }
  const answerOf = (asking: string) => all().find(t => t.client_key === `resume_${qid(asking)}`)
  const waiting = () => h.sql.exec<{ s: string }>('SELECT session AS s FROM chat_state WHERE chat_id = ?', chat).one().s === 'waiting'
  const jobTask = () => { const j = jobsOf(h).find(x => x.state !== 'ended'); return j === undefined ? null : taskOf(h.turn(j.root_turn_id)) }
  const worked = (t: TurnRow) => t.parts_n > 0

  /** The turn ends with its session saved further on. */
  const end = (t: TurnRow, ...how: Parameters<Harness['push']>[1][]) => {
    entries++
    h.push(t.turn_id, ev.started(), init, ...(how.length > 0 ? [ev.tool('Bash')] : []), ev.checkpoint(entries, `u${entries}`, entries - 1), ...(how.length > 0 ? how : [ev.success()]), ev.released(cp(entries)))
    call = null
  }
  const ends = (task: string) => { if (!ended.has(task)) ended.set(task, new Set(all().filter(t => taskOf(t) === task && t.started_at_ms !== null).map(t => t.turn_id))) }
  /** The person ends the turn: its task, and the earlier one whose answer it was taking in (never a living job's). */
  const personEnds = (t: TurnRow, how: 'stop' | 'interrupt') => {
    const takes = call !== null && !call.past && t.state === 'live' && !worked(t) && answerOf(call.asking) !== undefined ? taskOf(answerOf(call.asking)!) : null
    const job = jobTask()
    if (call !== null && call.past && t.state === 'live' && answerOf(call.asking)!.job_id === null) call.stopped = true
    expect(h.core[how](t.turn_id, by)).toEqual({ ok: true })
    ends(taskOf(t))
    if (takes !== null && (takes !== job || takes === taskOf(t))) ends(takes)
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

  const step = async (op: Op) => {
    const t = live()
    switch (op) {
      case 'message': case 'now': await h.submit(chat, `key-prop-${String(++key).padStart(4, '0')}`, { member: by.memberId, priority: op === 'now' ? 'now' : 'next' }); break
      case 'work': if (t && !t.deferred_json) h.push(t.turn_id, ev.started(), init, ev.text('On it.')); break
      case 'ask': case 'askHeld':
        if (!t || t.deferred_json) break
        entries++
        h.push(t.turn_id, ev.started(), ev.deferred(), ev.checkpoint(entries, `u${entries}`, entries - 1), ...(op === 'ask' ? [ev.success(), ev.released(cp(entries))] : []))
        call = { asking: t.turn_id, past: false }
        break
      case 'answer': case 'answerHeld': {
        if (call === null || !waiting() || held !== null) break
        const asking = h.turn(call.asking)
        const late = ended.has(taskOf(asking))
        if (op === 'answerHeld') h.core.drain()
        const r = await h.core.resumeDeferred(chat, 'allow', qid(asking.turn_id))
        if (!('refused' in r)) { if (late) since.add(r.turnId) } else if (!late) held = asking.turn_id
        // One given after a Stop and held back is the same as one given once the deploy is over.
        else { h.pool.undrain(); h.sched.cancel(`deferred-resume:${qid(asking.turn_id)}`) }
        break
      }
      case 'letGo': if (t?.deferred_json) h.push(t.turn_id, ev.success(), ev.released(cp(entries))); break
      case 'file':
        if (!t || t.deferred_json) break
        h.push(t.turn_id, ev.started(), init, ev.text('Asked.'))
        cards.set(await asked(h, t.turn_id, chat, cards.size + 1), { by: t.turn_id, settled: false })
        for (const id of cards.keys()) await d1Reports(db).set(id, 'later', [null])
        break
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
        h.core.cancelJob(j.job_id, by)
        ends(taskOf(h.turn(j.root_turn_id)))
        break
      }
      case 'restart': h = h.restart(); wireJobs(h, deps); break
    }
    await settle()
    await runnersLetGo()
    if (held !== null && op !== 'answerHeld') {
      h.pool.undrain()
      await h.tick(MIN)
      held = null
    }
    await h.tick(0)
  }

  const check = (after: string) => {
    for (const t of all()) {
      const task = taskOf(t)
      const at = ended.get(task)
      const what = `${after}: ${t.source} turn of ${at ? 'an ended' : 'a live'} task`
      if (at !== undefined) {
        expect(running(t), `${what} runs`).toBe(false)
        if (t.started_at_ms !== null) expect(at.has(t.turn_id), `${what} started since`).toBe(true)
      } else if (!since.has(task)) {
        expect(t, what).toMatchObject({ person_stop: 0 })
        expect(t.outcome, what).not.toBe('stopped')
      }
    }
    for (const j of jobsOf(h)) if (j.outcome === 'cancelled') expect(ended.has(taskOf(h.turn(j.root_turn_id))), `${after}: a cancelled job`).toBe(true)
    // The answer the session still ends in, asked for by whichever turn has it now.
    const [t, answer] = [live(), call === null ? undefined : answerOf(call.asking)]
    if (t && running(t) && answer) expect(h.core.answerStands(t.turn_id, qid(call!.asking)), `${after}: the answer, asked for by a ${t.source} turn`).toBe(!ended.has(taskOf(answer)) && call!.stopped === undefined)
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
    if (!open && !waiting() && !all().some(running) && ![...cards.values()].some(c => !c.settled) && jobTask() === null) break
  }
  for (const t of all()) {
    if (t.source === 'person' && !ended.has(t.turn_id)) expect(t.started_at_ms, `${did.join(' ')}: a message never ran`).not.toBeNull()
  }
  for (const [id, c] of cards) {
    const task = taskOf(h.turn(c.by))
    if (ended.has(task) || since.has(task)) continue
    expect(all().some(t => t.client_key.startsWith(`act_${id}`) && t.started_at_ms !== null), `${did.join(' ')}: a change's result never ran`).toBe(true)
  }
}

describe('a stopped task stays stopped', () => {
  it('nothing of it acts or speaks, and the next task is untouched, over random orders of events', () => checkTimeBoxed('stop per task',
    fc.asyncProperty(fc.constantFrom(...BEGIN), fc.array(opArb, { minLength: 1, maxLength: 10 }), (begin, ops) => inAgent(h => run(h, [...begin, ...ops]))), { numRuns: 100, floor: 25, budgetMs: 15_000 }))
})
