// The job rules as tables written from N3's "after each job turn" table and the spike's recover rule (N4,
// variant A). Ways they can fail: an end in N3's table maps to the wrong verdict; a timeout with no cut is retried
// (inactivity must fail); a person's stop that raced the cut carries on; the recover rule keeps a mirror error, a
// fresh session or a changed checkpoint resumable, or refuses either crash path, or a turn outside a job.
import { describe, expect, it } from 'vitest'
import { endsWithDoneLine, idle, judge, promotable, recoverable } from './rules.ts'
import type { TurnEnd } from './rules.ts'

const end = (o: Partial<TurnEnd>): TurnEnd => ({
  outcome: null, failure: null, cancel_why: null, cut_cause: null, person_stop: 0, abandoned: null, steps_n: 1, parts_n: 1, ...o,
})

describe('judge: N3\'s table', () => {
  const cases: [string, Partial<TurnEnd>, ReturnType<typeof judge>][] = [
    ['done', { outcome: 'done' }, 'done'],
    ['max_turns', { outcome: 'failed', failure: 'max_turns' }, 'carry'],
    ['turn_budget', { outcome: 'failed', failure: 'turn_budget' }, 'carry'],
    ['the cut', { outcome: 'interrupted', cut_cause: 'job_cut' }, 'carry'],
    ['a person\'s now message', { outcome: 'interrupted', cut_cause: 'message' }, 'carry'],
    ['the cap\'s cut', { outcome: 'interrupted', cut_cause: 'job_deadline' }, { end: 'time' }],
    ['a person\'s interrupt', { outcome: 'interrupted' }, { end: 'cancelled' }],
    ['the cut, raced by a person\'s stop', { outcome: 'interrupted', cut_cause: 'job_cut', person_stop: 1 }, { end: 'cancelled' }],
    ['max_turns, then a person\'s stop', { outcome: 'failed', failure: 'max_turns', person_stop: 1 }, { end: 'cancelled' }],
    ['timeout after a cut', { outcome: 'failed', failure: 'timeout', cut_cause: 'job_cut' }, 'retry'],
    ['timeout with no cut (inactivity)', { outcome: 'failed', failure: 'timeout' }, { end: 'failed' }],
    ['session_crashed', { outcome: 'failed', failure: 'session_crashed' }, 'retry'],
    ['protocol', { outcome: 'failed', failure: 'protocol' }, 'retry'],
    ['store', { outcome: 'failed', failure: 'store' }, 'retry'],
    ['unknown', { outcome: 'failed', failure: 'unknown' }, 'retry'],
    ['sdk_error', { outcome: 'failed', failure: 'sdk_error' }, { end: 'failed' }],
    ['model_off', { outcome: 'failed', failure: 'model_off' }, { end: 'failed' }],
    ['structured_output', { outcome: 'failed', failure: 'structured_output' }, { end: 'failed' }],
    ['files', { outcome: 'failed', failure: 'files' }, { end: 'failed' }],
    ['cap_reached failed (the monthly cap)', { outcome: 'failed', failure: 'cap_reached' }, { end: 'budget', cause: 'month_cap' }],
    ['job_budget failed (the gate)', { outcome: 'failed', failure: 'job_budget' }, { end: 'budget' }],
    ['budget_busy (never ran)', { outcome: 'failed', failure: 'budget_busy', steps_n: 0, parts_n: 0 }, 'busy'],
    ['budget_busy (refused mid-run)', { outcome: 'failed', failure: 'budget_busy' }, 'busy'],
    ['cancelled cap_reached (the monthly cap)', { cancel_why: 'cap_reached' }, { end: 'budget', cause: 'month_cap' }],
    ['no_limit failed (the limit was reset mid-run)', { outcome: 'failed', failure: 'no_limit' }, { end: 'budget', cause: 'month_cap' }],
    ['cancelled no_limit', { cancel_why: 'no_limit' }, { end: 'budget', cause: 'month_cap' }],
    ['cancelled job_budget', { cancel_why: 'job_budget' }, { end: 'budget' }],
    ['cancelled pool_full', { cancel_why: 'pool_full' }, 'again'],
    // A continuation that started into a chat waiting on a person's question; tried again (it waits the
    // question out, and a damaged session refuses the retry).
    ['cancelled session_unusable', { cancel_why: 'session_unusable' }, 'again'],
    ['cancelled paused', { cancel_why: 'paused' }, { end: 'cancelled' }],
    ['cancelled removed', { cancel_why: 'removed' }, { end: 'cancelled' }],
    ['cancelled deleted', { cancel_why: 'deleted' }, { end: 'cancelled' }],
    ['stopped', { outcome: 'stopped' }, { end: 'cancelled' }],
    ['a wait given up', { outcome: 'done', abandoned: 'session_damaged' }, { end: 'cancelled' }],
  ]
  for (const [name, o, want] of cases) it(name, () => expect(judge(end(o))).toEqual(want))
})

describe('a turn that ends done on a note, not the answer', () => {
  it('carries on; a stop or a wait given up still ends the job, and no other end changes', () => {
    expect(judge(end({ outcome: 'done' }), true)).toBe('unfinished')
    expect(judge(end({ outcome: 'done', person_stop: 1 }), true)).toEqual({ end: 'cancelled' })
    expect(judge(end({ outcome: 'done', abandoned: 'session_damaged' }), true)).toEqual({ end: 'cancelled' })
    expect(judge(end({ outcome: 'failed', failure: 'sdk_error' }), true)).toEqual({ end: 'failed' })
    expect(judge(end({ outcome: 'done' }), false)).toBe('done')
  })
  const lines: [string, boolean][] = [
    ['Here is the plan.\nTask complete.', true],
    ['Here is the plan.\n\n**Task complete.**\n', true],
    ['task complete', true],
    ['All set. TASK COMPLETE!', false],
    ['Task complete.\nOne more thing: I will check the orders next.', false],
    ['I will pull the inventory next.', false],
    ['The task is not complete yet.', false],
    ['', false],
  ]
  for (const [text, want] of lines) it(JSON.stringify(text), () => expect(endsWithDoneLine(text)).toBe(want))
})

describe('promotable', () => {
  const facts = { textsWired: true, session: 'resumable', personQueued: false, jobLive: false, paused: false, deleted: false, ownerRemoved: false, askedJobOutcome: null }
  const person = { ...end({ outcome: 'failed', failure: 'max_turns' }), source: 'person', job_id: null }
  it('a person\'s turn at max_turns, turn_budget or the cut', () => {
    expect(promotable(person, facts)).toBe(true)
    expect(promotable({ ...person, failure: 'turn_budget' }, facts)).toBe(true)
    expect(promotable({ ...person, outcome: 'interrupted', failure: null, cut_cause: 'job_cut' }, facts)).toBe(true)
  })
  it('the turn that picks a person\'s task up after their answer or an action\'s result becomes a job like their own', () => {
    expect(promotable({ ...person, source: 'question' }, facts)).toBe(true)
    expect(promotable({ ...person, source: 'action' }, facts)).toBe(true)
    expect(promotable({ ...person, source: 'fix' }, facts)).toBe(true)
    expect(promotable({ ...person, source: 'action', outcome: 'done', failure: null }, facts)).toBe(false)
  })
  it('the resume of a job that ended on its budget or its time (its asking turn was in it) never becomes a job; a person\'s own message still does', () => {
    for (const askedJobOutcome of ['budget', 'time'] as const) {
      expect(promotable({ ...person, source: 'question' }, { ...facts, askedJobOutcome })).toBe(false)
      expect(promotable({ ...person, source: 'action' }, { ...facts, askedJobOutcome })).toBe(false)
      expect(promotable({ ...person, source: 'action', failure: 'turn_budget' }, { ...facts, askedJobOutcome })).toBe(false)
      expect(promotable(person, { ...facts, askedJobOutcome })).toBe(true)
    }
    for (const askedJobOutcome of ['done', 'failed', 'cancelled', 'stuck', 'taken_over'] as const) {
      expect(promotable({ ...person, source: 'action' }, { ...facts, askedJobOutcome })).toBe(true)
    }
  })
  it('never without the texts, a resumable session, or with a person queued or a job alive; never a job\'s or a routine\'s turn', () => {
    expect(promotable(person, { ...facts, textsWired: false })).toBe(false)
    expect(promotable(person, { ...facts, session: 'damaged' })).toBe(false)
    expect(promotable(person, { ...facts, session: 'waiting' })).toBe(false)
    expect(promotable(person, { ...facts, personQueued: true })).toBe(false)
    expect(promotable(person, { ...facts, jobLive: true })).toBe(false)
    expect(promotable(person, { ...facts, paused: true })).toBe(false)
    expect(promotable(person, { ...facts, deleted: true })).toBe(false)
    expect(promotable(person, { ...facts, ownerRemoved: true })).toBe(false)
    expect(promotable({ ...person, cancel_why: 'deleted' }, facts)).toBe(false)
    // Fenced by a pause, a removal or a delete while ending: the outcome stays, `cancel_why` says it was stopped.
    expect(promotable({ ...person, cancel_why: 'paused' }, facts)).toBe(false)
    expect(promotable({ ...person, cancel_why: 'removed' }, facts)).toBe(false)
    expect(promotable({ ...person, source: 'job' }, facts)).toBe(false)
    expect(promotable({ ...person, source: 'task' }, facts)).toBe(false)
    expect(promotable({ ...person, source: null }, facts)).toBe(false)
    expect(promotable({ ...person, job_id: 'j_x' }, facts)).toBe(false)
    expect(promotable({ ...person, person_stop: 1 }, facts)).toBe(false)
    expect(promotable({ ...person, outcome: 'interrupted', failure: null }, facts)).toBe(false)
    expect(promotable({ ...person, outcome: 'done', failure: null }, facts)).toBe(false)
  })
})

describe('recoverable (N4, variant A)', () => {
  const t = { session_id: 's1', query_ran: 1, saw_checkpoint: 0, mirror_error: 0, outcome: 'failed', failure: 'session_crashed', cut_cause: null }
  const f = { expect: { mainEntries: 27 }, session: 'resumable', sessionId: 's1', checkpointMainEntries: 27, tokensClosed: true }
  it('either crash path, a release with no terminal event, a timeout after a cut', () => {
    expect(recoverable(t, f)).toBe(true)
    expect(recoverable({ ...t, outcome: null, failure: null }, f)).toBe(true)
    expect(recoverable({ ...t, failure: 'timeout', cut_cause: 'job_cut' }, f)).toBe(true)
    expect(recoverable({ ...t, failure: 'store' }, f)).toBe(true)
  })
  it('damaged otherwise', () => {
    expect(recoverable({ ...t, mirror_error: 1 }, f)).toBe(false)
    expect(recoverable({ ...t, saw_checkpoint: 1 }, f)).toBe(false)
    expect(recoverable({ ...t, query_ran: 0 }, f)).toBe(false)
    expect(recoverable(t, { ...f, expect: null })).toBe(false)
    expect(recoverable(t, { ...f, expect: { mainEntries: 0 } })).toBe(false)
    expect(recoverable(t, { ...f, session: 'damaged' })).toBe(false)
    expect(recoverable(t, { ...f, sessionId: 's2' })).toBe(false)
    expect(recoverable(t, { ...f, checkpointMainEntries: 30 })).toBe(false)
    expect(recoverable(t, { ...f, tokensClosed: false })).toBe(false)
    expect(recoverable({ ...t, failure: 'timeout' }, f)).toBe(false)
    expect(recoverable({ ...t, failure: 'sdk_error' }, f)).toBe(false)
    expect(recoverable({ ...t, outcome: 'stopped', failure: null }, f)).toBe(false)
  })
})

describe('the no-progress guard', () => {
  it('a turn with no step and no part is idle; one cut by a person\'s now message never counts either way', () => {
    expect(idle(end({ steps_n: 0, parts_n: 0 }))).toBe(true)
    expect(idle(end({ steps_n: 1, parts_n: 0 }))).toBe(false)
    expect(idle(end({ steps_n: 0, parts_n: 0, cut_cause: 'message' }))).toBeNull()
    expect(idle(end({ steps_n: 0, parts_n: 0, cut_cause: 'job_cut' }))).toBe(true)
  })
})
