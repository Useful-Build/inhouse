// The notices and outcomes a chat shows, against the words written out here (a literal table, not the code's own constants).
// Ways this can fail, written first: a budget_busy turn shown as failed while it waits; the spending notice lost; a notice
// that stays after the turn starts; a turn that ended before it started never showing what was asked; a damaged session
// that clears on its own.
import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import type { ChatEvent } from '../../../shared/contract/runs'
import { emptyView, filesOfTurns, helpersBack, reduce } from './view'
import { runs } from '../../../shared/testing/prop-runs'
import { STARTING, statusLine, statusWords } from './status'
import { helpersOf, stoppedTurn } from './helpers'
import type { ChatView } from './view'

const AT = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10, 0, 0) }
const T = 't_Aaaaaaaaaaaaaaaaaaaaaa'
const queued: ChatEvent = { type: 'turn.queued', turnId: T, messageId: `${T}.u`, text: 'How many?', attachments: [], priority: 'next', by: 'm_sam' }
/** The line's words for a view alone (no live frames), the send taken. */
const statusText = (answering: boolean, v: ChatView) => statusWords(statusLine(answering, v, null, true))
const run = (...events: ChatEvent[]): ChatView => events.reduce((v, e) => reduce(v, e, AT, 'r_Rrrrrrrrrrrrrrrrrrrrrr'), emptyView())
const lastText = (v: ChatView) => { const m = v.messages.at(-1); return m?.role === 'agent' && m.part.type === 'error' ? m.part.text : undefined }

describe('turn outcomes, each with its own words', () => {
  const CASES: [Extract<ChatEvent, { type: 'turn.finished' }>['reason'], string][] = [
    ['turn_budget', 'This answer reached the spending limit for one answer, so it stopped.'],
    // No cheaper mode named: the turn was already on the cheapest, or it was a routine's or a job's (no picker).
    ['cap_reached', "There isn't enough left of this month's spending limit, so this answer stopped. An admin can raise the monthly spending limit in Settings."],
    ['budget_busy', "This answer waited for others to finish and didn't get its turn. Try again in a minute."],
    ['max_turns', 'This answer needed more steps than one answer may take, so it stopped. Ask again to carry on, or ask an admin to raise the limit.'],
    ['pool_full', 'Your Inhouse agent is busy right now. Try again in a moment.'],
    ['timeout', 'This answer took too long, so your Inhouse agent stopped it.'],
  ]
  // A person's turn that hit a limit may become a long job in the same step (Stage 1 M1-D): its words show with the next
  // event that isn't its `job.started` (here the run's end), see 'a turn that hits a limit' below.
  test.each(CASES)('%s', (reason, text) => {
    const v = run(queued, { type: 'turn.started', turnId: T, model: 'sonnet' }, { type: 'turn.finished', turnId: T, outcome: 'failed', reason },
      { type: 'run.finished', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } })
    expect(lastText(v)).toBe(text)
    expect(v.turns[T].state).toBe('failed')
  })
  test('cap_reached names the cheaper mode only when the server says there is one', () => {
    const v = run(queued, { type: 'turn.started', turnId: T, model: 'sonnet' }, { type: 'turn.finished', turnId: T, outcome: 'failed', reason: 'cap_reached', cheaper: 'Instant' })
    expect(lastText(v)).toBe("There isn't enough left of this month's spending limit for this model, so this answer stopped. Pick a cheaper model, like Instant, and ask again, or an admin can raise the monthly spending limit in Settings.")
  })
  test('a turn that fails before it starts still shows what was asked', () => {
    const v = run(queued, { type: 'turn.finished', turnId: T, outcome: 'failed', reason: 'cap_reached' })
    expect(v.messages.map(m => m.id)).toEqual([`${T}.u`, `${T}.f`])
  })
})

describe('a message taken out of the queue', () => {
  const W = 't_Waitingaaaaaaaaaaaaaaa'
  const waiting: ChatEvent = { type: 'turn.queued', turnId: W, messageId: `${W}.u`, text: 'And the caps', attachments: [], priority: 'next', by: 'm_sam' }
  const started: ChatEvent = { type: 'turn.started', turnId: T, model: 'sonnet' }
  const ids = (v: ChatView) => v.messages.map(m => m.id)

  test.each(['stopped', 'interrupted'] as const)('leaves no question and no note (%s)', outcome => {
    const v = run(queued, started, waiting, { type: 'turn.finished', turnId: W, outcome })
    expect(ids(v)).toEqual([`${T}.u`])
    expect(v.queued).toEqual([])
    expect(v.live).toBe(T)
  })
  test('nor does one taken out while the chat waits on a question', () => {
    const v = run(queued, started, waiting, { type: 'turn.finished', turnId: T, outcome: 'done', waits: true }, { type: 'turn.finished', turnId: W, outcome: 'stopped' })
    expect(ids(v)).toEqual([`${T}.u`])
    expect(v.waiting).toBe(true)
  })
  test('nor does one taken out while one of the server\'s own turns is next', () => {
    const C = 't_Checkingaaaaaaaaaaaaaa'
    const check: ChatEvent = { type: 'turn.queued', turnId: C, messageId: `${C}.u`, text: 'Look again', attachments: [], priority: 'next', by: 'm_sam', source: 'check_back' }
    const v = run(queued, started, check, waiting, { type: 'turn.finished', turnId: T, outcome: 'done' }, { type: 'turn.finished', turnId: W, outcome: 'stopped' })
    expect(ids(v)).toEqual([`${T}.u`])
  })
  // Claimed, then put back in the queue: the server keeps its question and note.
  test.each(['starting', 'live'] as const)('one that was being answered and lost its place to an answer still %s keeps both', ahead => {
    const A = 't_Answeraaaaaaaaaaaaaaaa'
    const resume: ChatEvent = { type: 'turn.queued', turnId: A, messageId: `${A}.u`, text: '', attachments: [], priority: 'next', by: 'm_sam', source: 'question' }
    const v = run(queued, resume, ...(ahead === 'live' ? [{ type: 'turn.started', turnId: A, model: 'sonnet' } as const] : []), { type: 'turn.finished', turnId: T, outcome: 'stopped' })
    expect(ids(v)).toContain(`${T}.u`)
    expect(ids(v)).toContain(`${T}.x`)
  })
  test('a message stopped while it was starting keeps its question and note', () => {
    const v = run(queued, { type: 'turn.finished', turnId: T, outcome: 'stopped' })
    expect(ids(v)).toEqual([`${T}.u`, `${T}.x`])
  })
})

describe('a turn that made a change, then was stopped or cut off', () => {
  const ENDS: [Extract<ChatEvent, { type: 'turn.finished' }>['outcome'], Extract<ChatEvent, { type: 'turn.finished' }>['reason']][] =
    [['stopped', undefined], ['interrupted', undefined], ['failed', 'timeout'], ['failed', 'session_crashed'], ['failed', 'store'], ['failed', 'files'], ['failed', 'unknown']]
  test.each(ENDS)('its end (%s %s) never says nothing was changed', (outcome, reason) => {
    const v = run(queued, { type: 'turn.started', turnId: T, model: 'sonnet' },
      { type: 'part', turnId: T, messageId: `${T}.0`, part: { type: 'ask', actionId: 'ac_Aaaaaaaaaaaaaaaaaaaaaa' }, model: 'sonnet', at: AT },
      { type: 'turn.finished', turnId: T, outcome, ...(reason ? { reason } : {}) },
      { type: 'run.finished', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } })
    const end = v.messages.at(-1)!
    const words = end.role === 'event' ? end.text : lastText(v)
    expect(words).toMatch(/^(You stopped your|Your|This)/)
    expect(words).not.toMatch(/nothing was changed/i)
  })
})

describe('budget_busy waits, it does not fail', () => {
  const busy: ChatEvent = { type: 'notice', code: 'budget_busy' }
  test('the notice says why and the turn is waiting, not failed', () => {
    const v = run(queued, busy)
    expect(v.budgetWait).toBe(true)
    expect(v.notice?.text).toBe("You're close to your spending limit, so this answer is waiting for others to finish")
    expect(v.turns[T].state).toBe('queued')
    // U-01: it is the turn that starts next (nothing ahead of it), so its question already shows, once, and it is no chip.
    expect(v.starting).toBe(T)
    expect(v.messages.map(m => m.id)).toEqual([`${T}.u`])
  })
  test('it stops waiting when the turn starts', () => {
    const v = run(queued, busy, { type: 'turn.started', turnId: T, model: 'sonnet' })
    expect(v.budgetWait).toBe(false)
    expect(v.notice).toBeNull()
  })
  test('it stops waiting when the turn fails', () => {
    const v = run(queued, busy, { type: 'turn.finished', turnId: T, outcome: 'failed', reason: 'budget_busy' })
    expect(v.budgetWait).toBe(false)
  })
})

describe('notices', () => {
  test('no_limit says nobody set one, on the notice, a turn that never ran and one that stopped', () => {
    expect(run({ type: 'notice', code: 'no_limit' }).notice?.text).toBe('No monthly spending limit is set.')
    expect(run(queued, { type: 'turn.cancelled', turnId: T, why: 'no_limit' }).messages.at(-1))
      .toHaveProperty('text', "No monthly spending limit is set, so this answer didn't run. An admin can set one in Settings > Spending.")
    expect(lastText(run(queued, { type: 'turn.started', turnId: T, model: 'sonnet' }, { type: 'turn.finished', turnId: T, outcome: 'failed', reason: 'no_limit' },
      { type: 'run.finished', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } })))
      .toBe('No monthly spending limit is set, so this answer stopped. An admin can set one in Settings > Spending.')
  })
  test('cap_reached and paused say what they are', () => {
    expect(run({ type: 'notice', code: 'cap_reached' }).notice?.text).toBe('Your team has reached its spending limit.')
    expect(run({ type: 'notice', code: 'paused' }).notice?.text).toBe("Your Inhouse agent is paused, so it can't answer questions until an Admin resumes it.")
  })
  test('a clamped answer says it may be cut short, without waiting or damage', () => {
    const v = run({ type: 'notice', code: 'cap_short' })
    expect(v.notice?.text).toBe("You're close to your spending limit, so this answer may be cut short.")
    expect(v.budgetWait).toBe(false)
    expect(v.damaged).toBe(false)
  })
  test('a damaged session stays damaged through the run ending and keeps its notice', () => {
    for (const code of ['session_damaged', 'mirror_error'] as const) {
      const v = run({ type: 'notice', code }, { type: 'run.finished', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } })
      expect(v.damaged).toBe(true)
      expect(v.notice?.text).toBe("This task's memory couldn't be saved, so it can't go on. Start it fresh to keep asking.")
    }
  })
  test('an ordinary notice goes with the run', () => {
    const v = run({ type: 'notice', code: 'pool_busy' }, { type: 'run.finished', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turns: 0, durationMs: 1, cost: { minor: 0, currency: 'USD' } })
    expect(v.notice).toBeNull()
  })
})

describe('a turn ends once', () => {
  test('a second turn.finished for it changes nothing: no second line, the outcome stays', () => {
    // `timeout`, not a limit: a limit's words wait for the next event (M1-D), which job-view.test.ts covers once over.
    const fin = (outcome: 'done' | 'failed', reason?: 'timeout'): ChatEvent => ({ type: 'turn.finished', turnId: T, outcome, ...(reason ? { reason } : {}) })
    const once = run(queued, { type: 'turn.started', turnId: T, model: 'sonnet' }, fin('failed', 'timeout'))
    const twice = [fin('failed', 'timeout'), fin('done')].reduce((v, e) => reduce(v, e, AT), once)
    expect(twice).toBe(once)
    expect(twice.messages.filter(m => m.id === `${T}.f`)).toHaveLength(1)
    expect(twice.turns[T].state).toBe('failed')
  })
})

describe('saved files (the `file` event)', () => {
  const T2 = 't_Bbbbbbbbbbbbbbbbbbbbbb'
  const file = (turnId: string, fileId: string, name = 'a.csv'): ChatEvent => ({ type: 'file', turnId, fileId, name, bytes: 10, contentType: 'text/csv' })
  const F1 = 'f_Aaaaaaaaaaaaaaaaaaaaaa'
  const F2 = 'f_Bbbbbbbbbbbbbbbbbbbbbb'

  test('a file event adds the file under its turn, once, however often it is sent', () => {
    const v = run(queued, file(T, F1), file(T, F1), file(T, F2, 'b.pdf'))
    expect(v.files).toEqual([
      { turnId: T, fileId: F1, name: 'a.csv', bytes: 10, contentType: 'text/csv' },
      { turnId: T, fileId: F2, name: 'b.pdf', bytes: 10, contentType: 'text/csv' },
    ])
  })

  test("a file event keeps the picture's size and its place among the results, as a reload reads them", () => {
    const v = run(queued, { type: 'file', turnId: T, fileId: F1, name: 'banner.png', bytes: 10, contentType: 'image/png', pixels: { width: 1200, height: 1500 }, pick: 1 })
    expect(v.files).toEqual([{ turnId: T, fileId: F1, name: 'banner.png', bytes: 10, contentType: 'image/png', pixels: { width: 1200, height: 1500 }, pick: 1 }])
  })

  test('filesOfTurns gives each turn its own files, and a block of two turns gets both', () => {
    const v = run(queued, file(T, F1), file(T2, F2, 'b.pdf'))
    expect(filesOfTurns(v, undefined, new Set([T])).map(f => f.fileId)).toEqual([F1])
    expect(filesOfTurns(v, undefined, new Set([T2])).map(f => f.fileId)).toEqual([F2])
    expect(filesOfTurns(v, undefined, new Set([T, T2])).map(f => f.fileId)).toEqual([F1, F2])
    expect(filesOfTurns(v, undefined, new Set(['t_Cccccccccccccccccccccc']))).toEqual([])
    expect(filesOfTurns(undefined, undefined, new Set([T]))).toEqual([])
  })
})

describe('files the agent made but could not save, and earlier files left out', () => {
  const started: ChatEvent = { type: 'turn.started', turnId: T, model: 'sonnet' }
  const refused = (name: string, reason: Extract<ChatEvent, { type: 'file.refused' }>['reason']): ChatEvent => ({ type: 'file.refused', turnId: T, name, reason })
  const notes = (v: ChatView) => v.messages.filter(m => m.role === 'event').map(m => [m.id, m.role === 'event' ? m.text : ''])

  const REFUSED: [Extract<ChatEvent, { type: 'file.refused' }>['reason'], string][] = [
    ['too_large', "Your Inhouse agent made report.pdf, but it wasn't saved because it's too big (the limits are 20 MB for a text file, 50 MB for any other file and 200 MB for the whole answer)."],
    ['too_many', "Your Inhouse agent made report.pdf, but it wasn't saved because this answer made too many files."],
    ['type_not_allowed', "Your Inhouse agent made report.pdf, but Inhouse can't keep that type of file. It can keep PDF, PNG, JPEG, WEBP, GIF, CSV, plain text, Markdown, JSON, Excel (.xlsx), Word (.docx), PowerPoint (.pptx), HTML and SVG."],
    ['save_failed', "Your Inhouse agent made report.pdf, but it couldn't be saved. Ask again to try once more."],
    ['bad_name', "Your Inhouse agent made report.pdf, but it wasn't saved because its name can't be used."],
  ]
  test.each(REFUSED)('a refused file (%s) shows a note with its name and why', (reason, text) => {
    expect(notes(run(queued, started, refused('report.pdf', reason)))).toEqual([[`${T}.r.report.pdf`, text]])
  })

  test('the same refusal sent twice shows once; two files show two notes', () => {
    const v = run(queued, started, refused('a.pdf', 'too_large'), refused('a.pdf', 'too_large'), refused('b.csv', 'save_failed'))
    expect(notes(v).map(([id]) => id)).toEqual([`${T}.r.a.pdf`, `${T}.r.b.csv`])
  })

  test('files left out of the restore are named, without their folder', () => {
    const v = run(queued, started, { type: 'files.restored', turnId: T, restored: 2, leftOut: ['inputs/big.pdf', 'outputs/old.csv'] })
    expect(notes(v)).toEqual([[`${T}.l`, "Some of this task's earlier files couldn't be brought back into this answer (too big together, or holding more emails, ids or order numbers than Inhouse can track in one file), so your Inhouse agent can't use these: big.pdf and old.csv."]])
  })

  test('past five left-out files, the rest are counted', () => {
    const leftOut = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(n => `inputs/${n}.pdf`)
    const v = run(queued, started, { type: 'files.restored', turnId: T, restored: 0, leftOut })
    expect(notes(v)).toEqual([[`${T}.l`, "Some of this task's earlier files couldn't be brought back into this answer (too big together, or holding more emails, ids or order numbers than Inhouse can track in one file), so your Inhouse agent can't use these: a.pdf, b.pdf, c.pdf, d.pdf, e.pdf and 2 more."]])
  })

  test("past the runner's 1000 names, its last entry counts the rest: the total stays right", () => {
    // The runner's cap (files.ts capLeftOut): 999 names, then `and <n> more` for the 1501 past them (2500 in all).
    const leftOut = [...Array.from({ length: 999 }, (_, i) => `inputs/f${i}.pdf`), 'and 1501 more']
    const v = run(queued, started, { type: 'files.restored', turnId: T, restored: 0, leftOut })
    expect(notes(v)).toEqual([[`${T}.l`, "Some of this task's earlier files couldn't be brought back into this answer (too big together, or holding more emails, ids or order numbers than Inhouse can track in one file), so your Inhouse agent can't use these: f0.pdf, f1.pdf, f2.pdf, f3.pdf, f4.pdf and 2495 more."]])
  })

  test('a restore with nothing left out shows nothing', () => {
    const before = run(queued, started)
    const after = reduce(before, { type: 'files.restored', turnId: T, restored: 3, leftOut: [] }, AT)
    expect(after).toBe(before)
  })
})

describe('a live turn cancelled (a pause stops the answer being written)', () => {
  const live = [queued, { type: 'turn.started', turnId: T, model: 'sonnet' }] as const
  test('it gets its cancel note, the turn is over and the thinking line is gone', () => {
    const v = run(...live, { type: 'turn.cancelled', turnId: T, why: 'paused' })
    expect(v.messages.at(-1)).toEqual({ id: `${T}.x`, role: 'event', text: 'Your Inhouse agent was paused, so this question was not asked.' })
    expect(v.turns[T].state).toBe('cancelled')
    expect(v.live).toBeNull()
    expect(v.thinking).toBeNull()
  })
  test('one that had already streamed part of its answer says the answer stopped, not that the question was not asked', () => {
    const part: ChatEvent = { type: 'part', turnId: T, messageId: `${T}.0`, part: { type: 'text', text: 'Waiting a while.' }, model: 'sonnet', at: AT }
    const v = run(...live, part, { type: 'turn.cancelled', turnId: T, why: 'paused' })
    expect(v.messages.at(-1)).toEqual({ id: `${T}.x`, role: 'event', text: 'Your Inhouse agent was paused, so this answer stopped.' })
    expect(v.messages.some(m => m.role === 'agent' && m.part.type === 'text' && m.part.text === 'Waiting a while.')).toBe(true)
  })
  test('a cancel with nothing to say (the person removed it) adds no note', () => {
    const v = run(...live, { type: 'turn.cancelled', turnId: T, why: 'removed' })
    expect(v.messages.map(m => m.id)).toEqual([`${T}.u`])
    expect(v.turns[T].state).toBe('cancelled')
  })
  test('a finish that follows the cancel changes nothing', () => {
    const cancelled = run(...live, { type: 'turn.cancelled', turnId: T, why: 'paused' })
    expect(reduce(cancelled, { type: 'turn.finished', turnId: T, outcome: 'stopped' }, AT)).toBe(cancelled)
  })
  test('a turn that already finished is not cancelled afterwards', () => {
    const done = run(...live, { type: 'turn.finished', turnId: T, outcome: 'done' })
    expect(reduce(done, { type: 'turn.cancelled', turnId: T, why: 'paused' }, AT)).toBe(done)
  })
})

describe("the person's message time (the thread's time markers)", () => {
  const LATER = { iso: '2026-11-20T10:05:00.000Z', ms: Date.UTC(2026, 10, 20, 10, 5, 0) }
  const at = (v: ChatView) => { const m = v.messages.find(x => x.id === `${T}.u`); return m?.role === 'user' ? m.at : undefined }
  test('the question carries the time it was sent (the turn.queued frame), not when its turn started', () => {
    const v = reduce(reduce(emptyView(), queued, AT), { type: 'turn.started', turnId: T, model: 'sonnet' }, LATER)
    expect(at(v)).toEqual(AT)
  })
  test('a question that never ran, failed or cancelled, keeps the same time', () => {
    expect(at(reduce(reduce(emptyView(), queued, AT), { type: 'turn.finished', turnId: T, outcome: 'failed', reason: 'cap_reached' }, LATER))).toEqual(AT)
    expect(at(reduce(reduce(reduce(emptyView(), queued, AT), { type: 'turn.started', turnId: T, model: 'sonnet' }, LATER), { type: 'turn.cancelled', turnId: T, why: 'paused' }, LATER))).toEqual(AT)
  })
})

describe('liveSteps track the running turn', () => {
  const started: ChatEvent = { type: 'turn.started', turnId: T, model: 'sonnet' }
  const step = (stepId: string, label: string, tool?: string): ChatEvent => ({ type: 'step', turnId: T, stepId, label, ...(tool ? { tool } : {}) })

  test('accumulates steps in order, updates thinking label, deduplicates by stepId, and ignores non-live turns', () => {
    const v = run(
      queued,
      started,
      step('s1', 'Looking at your Shopify orders…', 'Shopify'),
      step('s2', 'Checking ShipBob shipments…', 'ShipBob'),
      step('s2', 'Checking ShipBob shipments (retry)…', 'ShipBob'),
      { type: 'step', turnId: 't_Other00000000000000000', stepId: 's3', label: 'Other turn' },
    )
    expect(v.thinking).toBe('Checking ShipBob shipments (retry)…')
    expect(v.liveSteps).toEqual([
      { id: 's1', label: 'Looking at your Shopify orders…', tool: 'Shopify' },
      { id: 's2', label: 'Checking ShipBob shipments (retry)…', tool: 'ShipBob' },
    ])
  })

  test('clears liveSteps when the turn finishes, cancels, or the run finishes', () => {
    const s1 = step('s1', 'Looking at your Shopify orders…', 'Shopify')
    expect(run(queued, started, s1, { type: 'turn.finished', turnId: T, outcome: 'done' }).liveSteps).toEqual([])
    expect(run(queued, started, s1, { type: 'turn.cancelled', turnId: T, why: 'paused' }).liveSteps).toEqual([])
    expect(run(queued, started, s1, { type: 'run.finished', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } }).liveSteps).toEqual([])
  })

  // U-02: the steps row counts the steps the view saw the moment the turn ends (no wait for the trace), and opens to each
  // note with the steps that followed it. Ways it can fail: the count is gone at turn.finished (liveSteps clears), a retried
  // step counts twice, or a step is put after the wrong note.
  test('keeps each turn\'s steps after it ends, each with how many text parts came before it', () => {
    const text = (n: number): ChatEvent => ({ type: 'part', turnId: T, messageId: `${T}.${n}`, part: { type: 'text', text: `note ${n}` }, model: 'sonnet', at: AT })
    const card = (n: number): ChatEvent => ({ type: 'part', turnId: T, messageId: `${T}.${n}`, part: { type: 'ask', actionId: 'a_1' as never }, model: 'sonnet', at: AT })
    const v = run(
      queued, started,
      step('s1', 'Looking at your Shopify orders…', 'Shopify'),
      text(0), step('s2', 'Checking ShipBob shipments…', 'ShipBob'),
      card(1), text(2), step('s3', 'Checking what it remembers'), step('s2', 'Checking ShipBob shipments (retry)…', 'ShipBob'),
      text(3),
      { type: 'turn.finished', turnId: T, outcome: 'done' },
      { type: 'run.finished', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } },
    )
    expect(v.liveSteps).toEqual([])
    expect(v.turnSteps[T].map(s => [s.id, s.after])).toEqual([['s1', 0], ['s2', 1], ['s3', 2]])
    expect(v.turnSteps[T][1].label).toBe('Checking ShipBob shipments (retry)…')
  })
})

// U-01 (W1, W6, W7): the run's own first turn is never a queued chip, the status line has only the run's words, and it
// goes the moment the answer is being written. Ways it can fail: the first message shows as "Queued" above the composer
// while the runner is placed; "Reading your question…" (or any word no event sent) shows; the line stays under the
// answer; a later step doesn't bring it back; the next queued question never moves into the thread.
describe('the starting turn and the status line (U-01)', () => {
  const T2 = 't_Bbbbbbbbbbbbbbbbbbbbbb'
  const T3 = 't_Cccccccccccccccccccccc'
  const started = (turnId = T): ChatEvent => ({ type: 'turn.started', turnId, model: 'sonnet' })
  const step = (stepId: string, label: string, turnId = T): ChatEvent => ({ type: 'step', turnId, stepId, label })
  const part = (n: number, turnId = T): ChatEvent => ({ type: 'part', turnId, messageId: `${turnId}.${n}`, part: { type: 'text', text: `words ${n}` }, model: 'sonnet', at: AT })
  const q = (turnId: string, priority: 'now' | 'next' | 'later' = 'next'): ChatEvent => ({ type: 'turn.queued', turnId, messageId: `${turnId}.u`, text: `asked ${turnId}`, attachments: [], priority, by: 'm_sam' })
  const finished = (turnId = T): ChatEvent => ({ type: 'turn.finished', turnId, outcome: 'done' })
  const chips = (v: ChatView) => v.queued.filter(x => x.turnId !== v.starting).map(x => x.turnId)

  test("the run's first turn is starting, not queued: no chip, its question in the thread, Starting until a step", () => {
    const v = run({ type: 'run.started', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', chatId: 'c' }, queued)
    expect(v.starting).toBe(T)
    expect(chips(v)).toEqual([])
    expect(v.messages.map(m => m.id)).toEqual([`${T}.u`])
    expect(statusText(true, v)).toBe(STARTING)
    const live = run(queued, started())
    expect(live.thinking).toBeNull()
    expect(live.starting).toBeNull()
    expect(statusText(true, live)).toBe(STARTING)
    expect(live.messages.map(m => m.id), 'the question shows once').toEqual([`${T}.u`])
  })

  test('a step names the line, the answer clears it, a later step brings it back, the turn end ends it', () => {
    let v = run(queued, started(), step('s1', 'Checking what it remembers'))
    expect(statusText(true, v)).toBe('Checking what it remembers')
    v = reduce(v, part(0), AT)
    expect(v.thinking).toBeNull()
    expect(statusText(true, v), 'the line goes once the answer is being written').toBe('')
    v = reduce(v, step('s2', 'Looking at your Shopify'), AT)
    expect(statusText(true, v)).toBe('Looking at your Shopify')
    expect(v.liveSteps.map(x => x.label)).toEqual(['Checking what it remembers', 'Looking at your Shopify'])
    v = reduce(v, part(1), AT)
    expect(statusText(true, v)).toBe('')
    v = reduce(v, finished(), AT)
    expect(v.live).toBeNull()
    expect(v.writing).toBe(false)
    expect(statusText(false, v)).toBe('')
  })

  test("another turn's part leaves the live turn's line alone", () => {
    const v = run(queued, started(), step('s1', 'Checking what it remembers'), part(0, T2))
    expect(statusText(true, v)).toBe('Checking what it remembers')
  })

  test('a message sent while a turn is live is a chip; when the live turn ends it is starting and its question moves in', () => {
    let v = run(queued, started(), q(T2))
    expect(chips(v)).toEqual([T2])
    expect(v.messages.some(m => m.id === `${T2}.u`)).toBe(false)
    v = reduce(v, finished(), AT)
    expect(v.starting).toBe(T2)
    expect(chips(v)).toEqual([])
    expect(v.messages.map(m => m.id)).toEqual([`${T}.u`, `${T2}.u`])
    v = reduce(v, started(T2), AT)
    expect(v.messages.map(m => m.id), 'started, it shows once').toEqual([`${T}.u`, `${T2}.u`])
  })

  test('Send now: the message that interrupted the live turn is starting, not a chip (W1 on the interrupt path)', () => {
    const v = run(queued, started(), q(T2, 'now'), { type: 'turn.finished', turnId: T, outcome: 'interrupted' })
    expect(v.starting).toBe(T2)
    expect(chips(v), 'no chip above the composer during the start-up').toEqual([])
  })

  test('the head of the queue starts next: by priority, then arrival (core.ts advance)', () => {
    const v = run(queued, started(), q(T2, 'later'), q(T3, 'now'), finished())
    expect(v.starting).toBe(T3)
    expect(chips(v)).toEqual([T2])
  })

  test('an end at a limit is held only while no person waits (the server never makes it a job then); held, nothing moves in before it', () => {
    // A person's turn queued: the end shows at once, then the next question, starting (no chip).
    const v = run(queued, started(), q(T2), { type: 'turn.finished', turnId: T, outcome: 'failed', reason: 'max_turns' })
    expect(v.pendingEnd).toBeNull()
    expect(v.starting).toBe(T2)
    expect(chips(v)).toEqual([])
    expect(v.messages.map(m => m.id)).toEqual([`${T}.u`, `${T}.f`, `${T2}.u`])
    // Nobody waiting: held until the run settles it.
    const held = run(queued, started(), { type: 'turn.finished', turnId: T, outcome: 'failed', reason: 'max_turns' })
    expect(held.pendingEnd?.turnId).toBe(T)
    expect(held.starting).toBeNull()
  })

  test('the starting turn cancelled or failed before it started leaves nothing starting', () => {
    expect(run(queued, { type: 'turn.cancelled', turnId: T, why: 'paused' }).starting).toBeNull()
    expect(run(queued, { type: 'turn.finished', turnId: T, outcome: 'failed', reason: 'cap_reached' }).starting).toBeNull()
    expect(run(queued, { type: 'run.finished', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turns: 0, durationMs: 1, cost: { minor: 0, currency: 'USD' } }).starting).toBeNull()
  })

  test('the notices that hold a turn back are said in the status line', () => {
    expect(statusText(true, run(queued, { type: 'notice', code: 'budget_busy' }))).toBe("You're close to your spending limit, so this answer is waiting for others to finish")
    expect(statusText(true, run(queued, { type: 'notice', code: 'pool_busy' }))).toBe('Your Inhouse agent is busy, so this answer starts in a moment.')
    // A job's own turn: the job's line, from the event's source.
    const job: ChatEvent = { type: 'turn.queued', turnId: T2, messageId: `${T2}.u`, text: '', attachments: [], priority: 'next', by: 'm_sam', source: 'job' }
    expect(statusText(true, run(job, started(T2)))).toBe('Carrying on with this task…')
  })

  // Property: for any order of the run's events, the line is only ever an event's label, a notice's words or "Thinking…",
  // it is empty whenever the newest event of the live turn was a part, and the starting turn is never a chip.
  test('property: the status words always come from an event, a notice or "Thinking…"', () => {
    const turns = [T, T2, T3]
    const ev = fc.oneof(
      fc.record({ k: fc.constant('q' as const), t: fc.constantFrom(...turns), p: fc.constantFrom('now' as const, 'next' as const, 'later' as const) }),
      fc.record({ k: fc.constantFrom('start' as const, 'part' as const, 'end' as const, 'cancel' as const), t: fc.constantFrom(...turns) }),
      fc.record({ k: fc.constant('step' as const), t: fc.constantFrom(...turns), label: fc.constantFrom('Checking what it remembers', 'Looking at your Shopify', 'Using one of your tools') }),
      fc.record({ k: fc.constant('notice' as const), code: fc.constantFrom('budget_busy' as const, 'pool_busy' as const, 'cap_reached' as const) }),
    )
    const NOTICES = new Set(["You're close to your spending limit, so this answer is waiting for others to finish", 'Your Inhouse agent is busy, so this answer starts in a moment.'])
    fc.assert(fc.property(fc.array(ev, { maxLength: 30 }), list => {
      let v = emptyView()
      let n = 0
      const labels = new Set<string>()
      for (const e of list) {
        let event: ChatEvent
        if ('code' in e) event = { type: 'notice', code: e.code }
        else if ('p' in e) event = q(e.t, e.p)
        else if ('label' in e) { event = step(`s${n++}`, e.label, e.t); labels.add(e.label) }
        else event = e.k === 'start' ? started(e.t) : e.k === 'part' ? part(n++, e.t) : e.k === 'end' ? finished(e.t) : { type: 'turn.cancelled', turnId: e.t, why: 'removed' }
        v = reduce(v, event, AT)
        const words = statusText(true, v)
        expect(words === '' || words === STARTING || labels.has(words) || NOTICES.has(words), words).toBe(true)
        if (e.k === 'part' && e.t === v.live) expect(words).toBe('')
        if (v.starting !== null) expect(v.live).toBeNull()
        expect(words).not.toMatch(/Reading your question/)
      }
    }))
  })
})

describe('a message queued behind a turn that asks a question', () => {
  const B = 't_Bbbbbbbbbbbbbbbbbbbbbb'
  const R = 't_Rrrrrrrrrrrrrrrrrrrrrr'
  const behind: ChatEvent = { type: 'turn.queued', turnId: B, messageId: `${B}.u`, text: 'And last week?', attachments: [], priority: 'next', by: 'm_sam' }
  const resume: ChatEvent = { type: 'turn.queued', turnId: R, messageId: `${R}.u`, text: '', attachments: [], priority: 'next', by: 'm_sam' }
  const asked: ChatEvent[] = [queued, { type: 'turn.started', turnId: T, model: 'sonnet' }, behind, { type: 'turn.finished', turnId: T, outcome: 'done', waits: true }]
  test('stays a chip while the chat waits for the answer: never shown as the turn that starts next', () => {
    const v = run(...asked)
    expect(v).toMatchObject({ waiting: true, starting: null, live: null })
    expect(v.queued.map(q => q.turnId)).toEqual([B])
    expect(v.messages.map(m => m.id)).toEqual([`${T}.u`])
  })
  test('the answer starts first, then the message', () => {
    const answered = run(...asked, resume)
    expect(answered).toMatchObject({ waiting: false, starting: R })
    expect(answered.queued.map(q => q.turnId)).toEqual([B])
    expect(answered.messages.map(m => m.id)).toEqual([`${T}.u`])
    const done = run(...asked, resume, { type: 'turn.started', turnId: R, model: 'sonnet' }, { type: 'turn.finished', turnId: R, outcome: 'done' })
    expect(done).toMatchObject({ waiting: false, starting: B })
    expect(done.messages.map(m => m.id)).toEqual([`${T}.u`, `${B}.u`])
  })
  test('an answer that came before the asking turn ended starts first too', () => {
    const v = run(queued, { type: 'turn.started', turnId: T, model: 'sonnet' }, behind, resume, { type: 'turn.finished', turnId: T, outcome: 'done' })
    expect(v).toMatchObject({ waiting: false, starting: R })
    expect(v.queued.map(q => q.turnId)).toEqual([B])
  })
  test('one of two taken out of the queue: the other stays a chip, and the chat still waits', () => {
    const C = 't_Cccccccccccccccccccccc'
    const second: ChatEvent = { type: 'turn.queued', turnId: C, messageId: `${C}.u`, text: 'And the week before?', attachments: [], priority: 'next', by: 'm_sam' }
    const v = run(...asked, second, { type: 'turn.finished', turnId: B, outcome: 'stopped' })
    expect(v).toMatchObject({ waiting: true, starting: null, live: null })
    expect(v.queued.map(q => q.turnId)).toEqual([C])
    expect(v.messages.map(m => m.id)).not.toContain(`${C}.u`)
  })
  test('answered, its turn waiting to start: the line says what it waits for, never for the person, and a new message is a chip', () => {
    const C = 't_Cccccccccccccccccccccc'
    const sent: ChatEvent = { type: 'turn.queued', turnId: C, messageId: `${C}.u`, text: 'One more thing', attachments: [], priority: 'next', by: 'm_sam' }
    const v = run(...asked, resume, { type: 'notice', code: 'budget_busy' }, sent)
    expect(v).toMatchObject({ waiting: false, starting: R })
    expect(v.queued.map(q => q.turnId)).toEqual([B, C])
    expect(statusWords(statusLine(true, v, null, true, 'answer'))).toBe("You're close to your spending limit, so this answer is waiting for others to finish")
    expect(statusWords(statusLine(true, run(...asked, resume, sent), null, true, 'answer'))).toBe('Getting started')
  })
  test('nobody answered: the message starting, or the run ending, ends the wait', () => {
    expect(run(...asked, { type: 'turn.started', turnId: B, model: 'sonnet' })).toMatchObject({ waiting: false, live: B, queued: [] })
    expect(run(...asked, { type: 'run.finished', runId: 'r_Rrrrrrrrrrrrrrrrrrrrrr', turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } }).waiting).toBe(false)
  })
})

describe('a question.updated event', () => {
  test('is for the question card to read, so the thread is exactly as it was', () => {
    const before = run(queued, { type: 'turn.started', turnId: T, model: 'sonnet' })
    const after = reduce(before, { type: 'question.updated', questionId: 'q_Cccccccccccccccccccccc', state: 'answered' }, AT, 'r_Rrrrrrrrrrrrrrrrrrrrrr')
    expect(after).toEqual(before)
  })
})

describe('the model a turn starts on', () => {
  test('is on the turn from its start, before any part arrives', () => {
    const v = run(queued, { type: 'turn.started', turnId: T, model: 'opus' })
    expect(v.live).toBe(T)
    expect(v.turns[T].model).toBe('opus')
    expect(v.messages.some(m => m.role === 'agent')).toBe(false)
  })
  test('a queued turn has none yet', () => {
    expect(run(queued).turns[T].model).toBeUndefined()
  })
})

describe("a turn's helpers (`helperFrames`, helpers.ts `helpersOf`)", () => {
  const R = 'r_Rrrrrrrrrrrrrrrrrrrrrr'
  const at = (s: number) => ({ iso: new Date(AT.ms + s * 1000).toISOString(), ms: AT.ms + s * 1000 })
  const start: ChatEvent = { type: 'turn.started', turnId: T, model: 'sonnet' }
  const began = (helperId: string, name: string, work: 'reading' | 'files' = 'reading'): ChatEvent => ({ type: 'helper.started', turnId: T, helperId, name, work })
  const stepOf = (n: number, label: string, helper?: string, tool?: string): ChatEvent => ({ type: 'step', turnId: T, stepId: `${T}.s${n}`, label, ...(tool ? { tool } : {}), ...(helper ? { helper } : {}) })
  const endOf = (helperId: string, outcome: 'done' | 'failed'): ChatEvent => ({ type: 'helper.ended', turnId: T, helperId, outcome })
  const finish = (outcome: 'done' | 'stopped' | 'interrupted' | 'failed'): ChatEvent => ({ type: 'turn.finished', turnId: T, outcome, ...(outcome === 'failed' ? { reason: 'sdk_error' as const } : {}) })
  /** Each event at its own second. */
  const timed = (...events: [number, ChatEvent][]) => events.reduce((v, [s, e]) => reduce(v, e, at(s), R), emptyView())
  const helpers = (v: ChatView) => helpersOf(v.helperFrames[T] ?? [])
  const brief = (v: ChatView) => helpers(v).map(h => [h.name, h.state, h.steps.at(-1)?.label ?? null, h.endMs === null ? null : (h.endMs - h.startMs) / 1000])

  test('start in order, take their own steps, end by their results and keep after the turn', () => {
    const v = timed([0, queued], [0, start], [1, stepOf(0, 'Bringing in helpers', undefined, 'Agent')], [1, began('hA', 'Read refund reasons')],
      [2, began('hB', 'Pull Klaviyo flows')], [3, began('hC', 'Compare last 4 weeks', 'files')],
      [4, stepOf(1, 'Looking at past tasks', 'hA')], [5, stepOf(2, 'Using one of your tools', 'hB', 'mcp__apps__klaviyo_flows_search')], [6, stepOf(3, 'Reading a file')],
      [13, endOf('hB', 'failed')], [16, endOf('hA', 'done')],
      // Late or repeated words change nothing: a step after its helper ended, a second end, an unknown helper.
      [17, stepOf(4, 'Looking at your Shopify', 'hA')], [18, endOf('hA', 'failed')], [18, endOf('hZ', 'done')], [18, stepOf(5, 'Reading a file', 'hZ')])
    expect(brief(v)).toEqual([
      ['Read refund reasons', 'done', 'Looking at past tasks', 15],
      ['Pull Klaviyo flows', 'failed', 'Using one of your tools', 11],
      ['Compare last 4 weeks', 'working', null, null],
    ])
    expect(helpers(v)[1]!.steps).toEqual([{ id: `${T}.s2`, label: 'Using one of your tools', tool: 'mcp__apps__klaviyo_flows_search' }])
    // The main agent's step and a helper's step both still count as the turn's steps.
    expect(v.turnSteps[T]!.map(s => s.label)).toEqual(['Bringing in helpers', 'Looking at past tasks', 'Using one of your tools', 'Reading a file', 'Looking at your Shopify', 'Reading a file'])
    const after = reduce(v, finish('done'), at(24), R)
    expect(brief(after)).toEqual([
      ['Read refund reasons', 'done', 'Looking at past tasks', 15],
      ['Pull Klaviyo flows', 'failed', 'Using one of your tools', 11],
      ['Compare last 4 weeks', 'stopped', null, 21],
    ])
  })

  test('a helper still working is stopped by a stop, an interrupt or a cancel, and fails with a failed turn', () => {
    const working = [[0, queued], [0, start], [1, began('hA', 'A')], [2, began('hB', 'B')], [3, endOf('hA', 'done')]] as [number, ChatEvent][]
    for (const outcome of ['stopped', 'interrupted'] as const) {
      expect(brief(timed(...working, [9, finish(outcome)])).map(h => h[1]), outcome).toEqual(['done', 'stopped'])
    }
    expect(brief(timed(...working, [9, finish('failed')])).map(h => h[1])).toEqual(['done', 'failed'])
    expect(brief(timed(...working, [9, { type: 'turn.cancelled', turnId: T, why: 'paused' }])).map(h => h[1])).toEqual(['done', 'stopped'])
    // The steps row says "Stopped" for a stop, an interrupt or a cancel, never for a turn that finished or failed.
    const frames = (end: ChatEvent) => timed(...working, [9, end]).helperFrames[T]!
    expect(['stopped', 'interrupted', 'done', 'failed'].map(o => stoppedTurn(frames(finish(o as 'done'))))).toEqual([true, true, false, false])
    expect(stoppedTurn(frames({ type: 'turn.cancelled', turnId: T, why: 'paused' }))).toBe(true)
  })

  test("a helper's start for a turn that isn't live, or seen twice, adds nothing", () => {
    expect(timed([0, queued], [1, began('hA', 'A')]).helperFrames[T]).toBeUndefined()
    expect(brief(timed([0, queued], [0, start], [1, began('hA', 'A')], [2, began('hA', 'A again')]))).toEqual([['A', 'working', null, null]])
  })

  test('every helper is back only once each one it started has ended', () => {
    const back = (...events: [number, ChatEvent][]) => helpersBack(timed([0, queued], [0, start], ...events).helperFrames[T])
    expect(back()).toBe(false)
    expect(back([1, began('hA', 'A')], [2, began('hB', 'B')], [3, endOf('hA', 'done')])).toBe(false)
    expect(back([1, began('hA', 'A')], [2, began('hB', 'B')], [3, endOf('hA', 'done')], [4, endOf('hB', 'failed')])).toBe(true)
    // A late helper is out again.
    expect(back([1, began('hA', 'A')], [2, endOf('hA', 'done')], [3, began('hB', 'B')])).toBe(false)
  })

  // Property: for any order of the turn's events, each helper shows once, in the order it started; an ended helper never
  // changes again; none ends before it started; and none is still working once the turn has ended.
  test('property: helpers start once, end once, never before they start, and never outlive their turn', () => {
    const ids = ['hA', 'hB', 'hC']
    const ev = fc.oneof(
      fc.record({ k: fc.constant('start' as const), id: fc.constantFrom(...ids) }),
      fc.record({ k: fc.constant('step' as const), id: fc.option(fc.constantFrom(...ids), { nil: undefined }) }),
      fc.record({ k: fc.constant('end' as const), id: fc.constantFrom(...ids), outcome: fc.constantFrom('done' as const, 'failed' as const) }),
      fc.record({ k: fc.constant('finish' as const), outcome: fc.constantFrom('done' as const, 'stopped' as const, 'interrupted' as const, 'failed' as const) }),
      fc.record({ k: fc.constant('cancel' as const) }),
    )
    fc.assert(fc.property(fc.array(fc.record({ e: ev, dt: fc.nat(5) }), { maxLength: 30 }), list => {
      let v = timed([0, queued], [0, start])
      let s = 0, n = 0
      const startedOrder: string[] = []
      let over = false
      for (const { e, dt } of list) {
        s += dt
        const before = helpers(v)
        const event: ChatEvent = e.k === 'start' ? began(e.id, e.id) : e.k === 'step' ? stepOf(n++, 'Reading a file', e.id) : e.k === 'end' ? endOf(e.id, e.outcome)
          : e.k === 'finish' ? finish(e.outcome) : { type: 'turn.cancelled', turnId: T, why: 'paused' }
        v = reduce(v, event, at(s), R)
        if (e.k === 'start' && !over && !startedOrder.includes(e.id)) startedOrder.push(e.id)
        if (e.k === 'finish' || e.k === 'cancel') over = true
        const hs = helpers(v)
        expect(hs.map(h => h.id)).toEqual(startedOrder)
        for (const h of hs) {
          if (h.endMs !== null) expect(h.endMs).toBeGreaterThanOrEqual(h.startMs)
          const was = before.find(b => b.id === h.id)
          if (was !== undefined && was.state !== 'working') expect(h).toEqual(was)
          if (over) expect(h.state).not.toBe('working')
        }
      }
    }), { numRuns: runs('default') })
  })
})
