// Results' words: ways they can fail, written first.
//  1. a figure that isn't the count of the records it opens, or a line that says something the records don't;
//  2. a period that skips or repeats a week or month as the arrows step, or an arrow into a time with nothing to show;
//  3. "by you" when a teammate approved;
//  4. the demo's sample saying something its own records don't.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { HELD_STATES, ResultsAnswerSchema } from '../../../shared/contract/results'
import type { ResultsAnswer } from '../../../shared/contract/results'
import { SEVERITIES } from '../../../shared/contract/today-kinds'
import { runs } from '../../../shared/testing/prop-runs'
import { sampleResults } from '../../agent/sample-results'
import { changeLine, figures, fixBadge, fixLine, hasStep, headline, heldOf, mondayLine, others, periodLabel, settled, stepPeriod, weekBefore } from './words'

const d = { locale: 'en-US', timeZone: 'America/New_York' }
const ME = 'm_me', OTHER = 'm_other'
const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NOW = Date.parse('2026-12-14T15:00:00Z')

const answer: fc.Arbitrary<ResultsAnswer> = fc.record({
  checks: fc.nat(40), found: fc.nat(12),
  rows: fc.array(fc.record({ by: fc.constantFrom(ME, ME, OTHER), done: fc.nat(4), notDone: fc.nat(2), open: fc.nat(2) }), { maxLength: 8 }),
  fixes: fc.array(fc.constantFrom(...HELD_STATES), { maxLength: 8 }),
}).map(({ checks, found, rows, fixes }) => {
  const changes = rows.filter(r => r.done + r.notDone + r.open > 0).map((r, i) => ({ id: `ac_${String(i).padStart(22, '0')}`, what: 'A change', at: at(NOW), by: r.by, approved: r.done + r.notDone + r.open, done: r.done, notDone: r.notDone, unclear: 0, open: r.open, taskId: null, money: [] }))
  const sum = (k: 'approved' | 'done' | 'notDone' | 'open') => changes.reduce((n, c) => n + c[k], 0)
  return {
    period: '2026-12', from: '2026-12-01', to: '2027-01-01', firstMonth: '2026-10', checks,
    found: Array.from({ length: found }, (_, i) => ({ id: `td_${i}`, kind: 'oversold', name: 'Negative stock', title: 'T', sev: SEVERITIES[1], first: '2026-12-02', last: '2026-12-02', open: false })),
    changes: { approved: sum('approved'), done: sum('done'), notDone: sum('notDone'), unclear: 0, open: sum('open'), rows: changes },
    fixes: fixes.map((state, i) => ({ id: `fx_${i}`, kind: 'oversold', name: 'Negative stock', title: 'T', state, closedAt: at(NOW), dueAt: at(NOW), line: '', by: ME, taskId: null })), money: [],
  }
})
const figure = (r: ResultsAnswer, key: string) => figures(r, ME, d).find(f => f.key === key)!

describe('the sentence', () => {
  test.prop([answer], { numRuns: runs('default') })('says only counts of records it can open', r => {
    const opened = Object.fromEntries(figures(r, ME, d).flatMap(f => (f.proof === undefined ? [] : [[String(f.proof), Number(/\d+/.exec(f.figure)![0])]])))
    const want: Record<string, number> = {}
    if (r.found.length > 0) want.found = r.found.length
    if (r.changes.approved > 0) want.approved = r.changes.rows.reduce((n, c) => n + c.approved, 0)
    if (r.changes.done > 0) want.done = r.changes.rows.reduce((n, c) => n + c.done, 0)
    if (heldOf(r).length > 0) want.held = r.fixes.filter(f => f.state === 'held').length
    expect(opened).toEqual(want)
    const said = [headline(r, d), ...figures(r, ME, d).flatMap(f => [f.figure, f.note])].join(' ')
    expect(said).not.toMatch(/\.\.| {2}|undefined|NaN/)
    if (r.changes.approved > 0) expect(figure(r, 'approved').note).toBe(r.changes.rows.some(c => c.by === OTHER) ? 'by your team' : 'by you')
    // Every fix is either held or listed with what became of it.
    expect(heldOf(r).length + others(r).length).toBe(r.fixes.length)
  })
})

describe('the line', () => {
  const none = sampleResults('2026-11', true)
  const fix = (state: 'held' | 'back' | 'soon' | 'unknown') => ({ id: `fx_${state}`, kind: 'oversold', name: 'N', title: 'T', state, closedAt: at(NOW), dueAt: at(NOW), line: '', by: ME, taskId: null })
  const changes = (part: Partial<ResultsAnswer['changes']>) => ({ ...none.changes, ...part })
  const found = sampleResults('2026-10', false).found.slice(0, 6)
  it('says the most pressing thing that is true', () => {
    const all: ResultsAnswer = { ...none, checks: 7, found, changes: changes({ approved: 9, done: 4, notDone: 2, unclear: 1, open: 2 }), fixes: [fix('back'), fix('held')] }
    expect(headline(all, d)).toBe('1 fix came back.')
    const calm = { ...all, fixes: [fix('held')] }
    expect(headline(calm, d)).toBe("2 changes didn't happen.")
    expect(headline({ ...calm, changes: changes({ approved: 7, done: 4, unclear: 1, open: 2 }) }, d)).toBe('1 change needs a check.')
    expect(headline({ ...calm, fixes: [fix('held'), fix('held')], changes: changes({ approved: 6, done: 4, open: 2 }) }, d)).toBe('All 2 fixes held.')
    // One held with others not judged yet isn't "the fix held".
    expect(headline({ ...calm, fixes: [fix('held'), fix('soon')], changes: changes({ approved: 2, done: 2 }) }, d)).toBe('All 2 changes went through.')
    expect(headline({ ...calm, fixes: [], changes: changes({ approved: 8, done: 8 }) }, d)).toBe('All 8 changes went through.')
    expect(headline({ ...calm, fixes: [], changes: changes({ approved: 3, open: 3 }) }, d)).toBe('3 changes are on the way.')
    expect(headline({ ...all, fixes: [], changes: none.changes }, d)).toBe('6 problems found.')
    expect(headline({ ...none, checks: 3 }, d)).toBe('No new problems.')
    expect(headline(none, d)).toBe('No checks ran in this time, so there is nothing to show.')
  })
  it('says why a fix has no verdict yet, and opens nothing for it', () => {
    const held = (fixes: ResultsAnswer['fixes']) => figure({ ...none, checks: 1, fixes }, 'held')
    expect(held([])).toMatchObject({ figure: 'None' })
    expect(held([fix('soon'), fix('soon'), { ...fix('unknown'), leftOut: true }])).toEqual({ key: 'held', label: 'Fixes held', figure: 'Too early', words: true, note: '2 not judged yet' })
    expect(figure({ ...none, checks: 1, changes: changes({ approved: 1, done: 1 }) }, 'done').note).toBe('the only one')
    expect(held([{ ...fix('unknown'), leftOut: true }])).toMatchObject({ figure: "Can't tell", note: '1 left out by your rule' })
    expect(held([fix('back'), fix('back')])).toEqual({ key: 'held', label: 'Fixes held', figure: '0 of 2', note: '2 came back', warn: true })
    expect(fixBadge(fix('soon'), d)).toEqual({ text: 'Check after Dec 14', warn: false })
  })
})

describe('periods', () => {
  const day = fc.integer({ min: 0, max: 3000 }).map(n => new Date(Date.UTC(2024, 0, 1 + n)).toISOString().slice(0, 10))
  test.prop([day, fc.nat(5), fc.boolean()], { numRuns: runs('default') })('step one at a time, back and forth', (date, back, week) => {
    const period = week ? weekBefore(date, back) : date.slice(0, 7)
    expect(stepPeriod(stepPeriod(period, 1), -1)).toBe(period)
    if (week) {
      expect(new Date(`${period.slice(5)}T00:00:00Z`).getUTCDay()).toBe(1)
      expect(stepPeriod(weekBefore(date, back + 1), 1)).toBe(period)
    }
  })
  it('stops at the first month and at today', () => {
    expect(hasStep('2026-12', 1, '2026-10', NOW, d)).toBe(false)
    expect(hasStep('2026-10', -1, '2026-10', NOW, d)).toBe(false)
    expect(hasStep('2026-11', -1, '2026-10', NOW, d)).toBe(true)
    expect(hasStep('week-2026-12-07', 1, '2026-10', NOW, d)).toBe(true)
    expect(hasStep('week-2026-12-14', 1, '2026-10', NOW, d)).toBe(false)
    // The week with October 1 in it is the first with anything to show.
    expect(hasStep('week-2026-10-05', -1, '2026-10', NOW, d)).toBe(true)
    expect(hasStep('week-2026-09-28', -1, '2026-10', NOW, d)).toBe(false)
  })
  it('names them', () => {
    expect(periodLabel('2026-10', d)).toBe('Oct 2026')
    expect(periodLabel('week-2026-11-30', d)).toBe('Nov 30 to Dec 6')
  })
})

describe("the demo's sample", () => {
  const periods = ['2026-10', '2026-11', 'week-2026-11-09', 'week-2026-11-02']
  it.each(periods)('%s adds up', period => {
    const r = ResultsAnswerSchema.parse(sampleResults(period, false))
    const { rows, approved, done, notDone, unclear, open } = r.changes
    expect(done + notDone + unclear + open).toBe(approved)
    expect(rows.reduce((n, c) => n + c.approved, 0)).toBe(approved)
    expect(r.money.map(m => [m.count, m.total.minor])).toEqual([[rows.filter(c => c.money.length > 0).length, rows.flatMap(c => c.money).reduce((n, m) => n + m.total!.minor, 0)]])
    // No fix is judged before its 7 days are over, except one found again.
    const now = new Date(2026, 10, 16, 8).getTime()
    for (const f of r.fixes) if (f.state === 'soon' ? f.dueAt.ms <= now : f.state !== 'back' && f.dueAt.ms > now) throw new Error(`${f.title}: ${f.state}, due ${f.dueAt.iso}`)
  })
  it('has nothing before the first check', () => {
    expect(headline(sampleResults('2026-11', true), d)).toBe('No checks ran in this time, so there is nothing to show.')
  })
  it('gives Monday its line', () => {
    const [last, before] = [sampleResults('week-2026-11-09', false), sampleResults('week-2026-11-02', false)]
    expect(mondayLine(last, before, d)).toBe(`Last week: ${last.found.length} problems found, ${last.changes.done} changes made, ${heldOf(before).length} of ${settled(before).length} earlier fixes held.`)
    const quiet = { ...last, found: [], changes: { ...last.changes, approved: 0, done: 0, rows: [] } }
    expect(mondayLine(quiet, before, d)).toBe(`Last week: no new problems, ${heldOf(before).length} of ${settled(before).length} earlier fixes held.`)
    expect(mondayLine(quiet, { ...before, fixes: [] }, d)).toBeNull()
  })
})

it('says what became of a change and a fix', () => {
  const change = { id: 'ac_x', what: 'W', at: at(NOW), by: ME, approved: 5, done: 3, notDone: 2, unclear: 0, open: 0, taskId: null, money: [] }
  expect(changeLine(change, 'Sam', d)).toBe("Approved Dec 14 by Sam. 3 went through, 2 didn't happen.")
  expect(changeLine({ ...change, approved: 1, done: 0, notDone: 1 }, 'Sam', d)).toBe("Approved Dec 14 by Sam. It didn't happen.")
  const ruled = { id: 'f', kind: 'oversold', name: 'N', title: null, state: 'unknown' as const, leftOut: true, closedAt: at(NOW), dueAt: at(NOW), line: '', by: ME, taskId: null }
  expect(fixLine(ruled, d)).toEqual({ state: 'Left out by your rule.', line: "Fixed Dec 14. A rule left some of these out of later checks, so they can't tell if it held." })
  // Not judged, so it isn't one that failed to hold; it's still listed.
  const only = { ...sampleResults('2026-11', true), fixes: [ruled] }
  expect([settled(only), others(only)]).toEqual([[], [ruled]])
  expect(fixLine({ id: 'f', kind: 'oversold', name: 'N', title: null, state: 'back', closedAt: at(NOW), dueAt: at(NOW), line: '', by: ME, taskId: null }, d)).toEqual({ state: 'Came back.', line: 'Fixed Dec 14. A later check found it again.' })
})
