// The Routines page's words. Ways they can fail, written first:
//  - the schedule chip drops the later times' own days ("7:30 AM daily, and 11:30 AM, 2:00 PM, 6:00 PM weekdays");
//  - a status word says "Always on", or "On" while the agent is paused;
//  - a built-in check reads "Drafts for your approval", or a routine that drafted reads "Read only";
//  - a teammate's private run reads "Read only" when its write is hidden;
//  - a run line shows an open question's words, names no one, or says "Waiting for your answer" to a teammate;
//  - a private run folds into the quiet runs (which tells that it was quiet), or a single quiet run folds alone;
//  - a Run now pressed here hides how that run ended, or any run after it;
//  - a former member's name is cut to "A";
//  - a run's timing, chips or the Approvals "From" line read wrong (an Oxford comma, a plural for one).
import { beforeAll, describe, expect, test } from 'vitest'
import { fc, test as fcTest } from '@fast-check/vitest'
import { runs as propRuns } from '../../shared/testing/prop-runs'
import type { RoutineHistoryRun } from '../agent/types'
import { setBrandZone } from '../state/display'
import {
  doesWord, fromRoutineWords, lastOf, lastRowWords, listWords, onlyMakerLine, personLabel, personalNote, personalSheetLine, rowLastRun, runChips, runMeta, runRows, scheduleChip, statusWord, tookWords, waitingWords,
} from './routine-lines'

beforeAll(() => setBrandZone(() => 'UTC'))

const NOW = Date.parse('2026-12-15T15:00:00Z')
const at = (iso: string) => ({ iso, ms: Date.parse(iso) })
const run = (iso: string, over: Partial<RoutineHistoryRun> = {}): RoutineHistoryRun => ({ at: at(iso), outcome: 'done', result: 'It finished', manual: false, ...over })

describe('the row', () => {
  test('the schedule chip names the later times\' own days, and is the plain sentence otherwise', () => {
    const t = (hour: number, minute = 0) => ({ hour, minute })
    expect(scheduleChip({ freq: 'Daily', day: '', time: t(7, 30), times: [t(7, 30), t(11, 30), t(14), t(18)], moreDaysMask: 0b0011111 }))
      .toBe('7:30 AM daily, and 11:30 AM, 2:00 PM, 6:00 PM weekdays')
    expect(scheduleChip({ freq: 'Weekly', day: 'Monday, Thursday', time: t(8), times: [t(8), t(17)], moreDaysMask: 1 }))
      .toBe('8:00 AM Mondays and Thursdays, and 5:00 PM Mondays')
    expect(scheduleChip({ freq: 'Daily', day: '', time: t(6) })).toBe('Every day at 6:00 AM')
  })

  test('status is On, Off or Paused, never Always on', () => {
    expect([statusWord(true, false), statusWord(false, false), statusWord(true, true), statusWord(false, true)]).toEqual(['On', 'Off', 'Paused', 'Off'])
  })

  test('what it does: drafts only when a run drafted, and never for a built-in check', () => {
    const last = (write?: 'slack' | 'tools') => ({ at: at('2026-12-15T07:00:00Z'), result: 'It finished', ...(write ? { write } : {}) })
    expect(doesWord({ drafts: true })).toBe('Drafts for your approval')
    expect(doesWord({ drafts: false })).toBe('Read only')
    expect(doesWord({})).toBe('Read only')
    expect(doesWord({ drafts: true, builtIn: true })).toBe('Read only')
    expect(doesWord({ last: last('slack') })).toBe('Posts to Slack')
    expect(doesWord({ last: last('tools') })).toBe('Makes changes')
    expect(doesWord({ drafts: true, last: last('tools') })).toBe('Drafts for your approval')
    expect(doesWord({ builtIn: true, last: last('slack') })).toBe('Read only')
    const privateRun = { at: at('2026-12-15T07:00:00Z'), result: 'It finished', privateTo: 'Sam' }
    expect(doesWord({ last: privateRun })).toBe('')
    expect(doesWord({ drafts: true, last: privateRun })).toBe('Drafts for your approval')
  })

  test('the row\'s last run line says who it waits on before a private note or summary', () => {
    const privateAndWaiting = { at: at('2026-12-15T07:15:00Z'), result: 'It finished', privateTo: 'Dana Kim', openQuestion: { isSelf: false, waitingOn: 'Dana Kim' } }
    expect(lastRowWords(privateAndWaiting, NOW)).toMatch(/^Last run today at .*\. Waiting on Dana to answer a question$/)
    expect(lastRowWords({ at: at('2026-12-15T07:15:00Z'), result: 'It finished', openQuestion: { isSelf: true } }, NOW))
      .toMatch(/^Last run today at .*\. Waiting for your answer$/)
    expect(lastRowWords({ at: at('2026-12-15T07:15:00Z'), result: 'It finished', privateTo: 'Dana Kim' }, NOW)).toMatch(/\. Private to Dana$/)
    expect(lastRowWords({ at: at('2026-12-15T07:15:00Z'), result: 'found 2 things', summary: 'Sent 1 notice' }, NOW)).toMatch(/\. Sent 1 notice$/)
  })

  test('the row leads with a newer run that never finished, over the last one that did', () => {
    const last = { at: at('2026-12-14T07:15:00Z'), result: 'It finished', summary: 'Sent 1 notice' }
    expect(rowLastRun({ last, notRun: { at: at('2026-12-15T07:15:00Z'), result: 'It missed its time' } }, NOW)).toMatch(/^Last run today at .*\. It missed its time$/)
    expect(rowLastRun({ last }, NOW)).toMatch(/\. Sent 1 notice$/)
    expect(rowLastRun({}, NOW)).toBeUndefined()
  })

  test("the personal sign-in note names the maker's first name, or says your own", () => {
    expect(personalNote({ personal: { by: 'Sam Mercer', tools: ['Gorgias'] } }, 'Dana Kim')).toBe("Uses Sam's own Gorgias sign-in")
    expect(personalNote({ personal: { by: 'Dana Kim', tools: ['Gorgias', 'Slack'] } }, 'Dana Kim')).toBe('Uses your own Gorgias and Slack sign-ins')
    expect(personalNote({ personal: { by: 'Sam Mercer', tools: [] } }, 'Dana Kim')).toBe("Uses Sam's own sign-in")
    expect(personalNote({}, 'Dana Kim')).toBeNull()
    expect(personalSheetLine({ personal: { by: 'Sam Mercer', tools: ['Gorgias'] } }, 'Dana Kim')).toBe("It uses Sam's own Gorgias sign-in, so only Sam can open its runs. Files it saves go to Library, where your team can see them.")
    expect(personalSheetLine({ personal: { by: 'Dana Kim', tools: ['Gorgias'] } }, 'Dana Kim')).toBe('It uses your own Gorgias sign-in, so only you can open its runs. Your team sees when it ran. Files it saves go to Library, where your team can see them.')
    expect(onlyMakerLine('Sam Mercer')).toBe('Only Sam or an admin can change it.')
    expect(onlyMakerLine('Sam Mercer', 'restore')).toBe('Only Sam Mercer or an admin can restore it.')
  })

  test('a person reads by first name; a former member is never cut to "A"', () => {
    expect(personLabel('Sam Patel')).toBe('Sam')
    expect(personLabel('A former member')).toBe('a former member')
    expect(personalNote({ personal: { by: 'A former member', tools: [] } }, 'Dana Kim')).toBe("Uses a former member's own sign-in")
    expect(onlyMakerLine('A former member')).toBe('Only a former member or an admin can change it.')
    expect(onlyMakerLine('A former member', 'restore')).toBe('Only a former member or an admin can restore it.')
  })

  test('lists read with no Oxford comma', () => {
    expect([listWords(['A']), listWords(['A', 'B']), listWords(['A', 'B', 'C'])]).toEqual(['A', 'A and B', 'A, B and C'])
  })
})

describe('Last runs', () => {
  test('a Run now from here shows until the server has a later run, whose result or question then shows', () => {
    const pressed = [{ routine: 'rt_a', at: at('2026-12-15T07:00:00Z') }]
    const line = (last?: Parameters<typeof lastRowWords>[0]) => lastOf(pressed, { id: 'rt_a', last }, NOW)?.replace(/\s/g, ' ')
    expect(line()).toBe('Last run today at 7:00 AM')
    expect(line({ at: at('2026-12-15T06:00:00Z'), result: 'found 2 things' })).toBe('Last run today at 7:00 AM')
    expect(line({ at: at('2026-12-15T07:05:00Z'), result: 'It stopped before it finished' })).toBe('Last run today at 7:05 AM. It stopped before it finished')
    expect(line({ at: at('2026-12-15T07:05:00Z'), result: 'It finished', openQuestion: { isSelf: true } })).toBe('Last run today at 7:05 AM. Waiting for your answer')
    // A pressed run that never finished is dated by its press; one that never finished before the press is old news.
    const stopped = (iso: string) => lastOf(pressed, { id: 'rt_a', notRun: { at: at(iso), result: "It couldn't start" } }, NOW)?.replace(/\s/g, ' ')
    expect(stopped('2026-12-15T07:00:00Z')).toBe("Last run today at 7:00 AM. It couldn't start")
    expect(stopped('2026-12-15T06:00:00Z')).toBe('Last run today at 7:00 AM')
  })

  test('a question names who it waits on and never its words; the one it waits on reads "Waiting for your answer"', () => {
    expect(waitingWords({ isSelf: true })).toBe('Waiting for your answer')
    expect(waitingWords({ isSelf: false, waitingOn: 'Sam Mercer' })).toBe('Waiting on Sam to answer a question')
    expect(waitingWords({ isSelf: false, admins: true })).toBe('Waiting on an admin to answer a question')
    expect(waitingWords({ isSelf: true, admins: true })).toBe('Waiting for your answer')
  })

  test('quiet runs in a row fold into one line; a lone quiet run, a private run and a summary stay their own', () => {
    const rows = runRows([
      run('2026-12-15T09:00:00Z', { chatId: 'rc_a', openQuestion: { isSelf: false, waitingOn: 'Sam Mercer' } }),
      run('2026-12-14T09:00:00Z', { chatId: 'rc_b', summary: 'Sent 1 notice to #support' }),
      run('2026-12-13T09:00:00Z', { chatId: 'rc_c', quiet: true }),
      run('2026-12-12T09:00:00Z', { chatId: 'rc_d', quiet: true }),
      run('2026-12-11T09:00:00Z', { chatId: 'rc_e', quiet: true }),
      run('2026-12-10T09:00:00Z', { privateTo: 'Sam Mercer' }),
      run('2026-12-09T09:00:00Z', { chatId: 'rc_f', quiet: true }),
    ], NOW)
    expect(rows.map(r => [r.kind, r.text])).toEqual([
      ['waiting', 'Waiting on Sam to answer a question'],
      ['plain', 'Sent 1 notice to #support'],
      ['quiet', '3 quiet runs. Nothing to report'],
      ['private', 'Finished. Private to Sam'],
      ['quiet', 'Nothing to report'],
    ])
    expect(rows[2]!.when).toBe('Sun, Dec 13 to Fri, Dec 11')
    expect(rows[2]!.folded!.map(r => r.chatId)).toEqual(['rc_c', 'rc_d', 'rc_e'])
    expect(rows[3]!.chatId).toBeUndefined()
  })

  fcTest.prop([fc.array(fc.record({ quiet: fc.boolean(), priv: fc.boolean() }), { maxLength: 20 })], { numRuns: propRuns('default') })(
    'a private run never folds, every run is listed once, and no two quiet lines sit next to each other',
    flags => {
      const runs = flags.map((f, i) => run(new Date(NOW - (i + 1) * 3_600_000).toISOString(),
        f.priv ? { privateTo: 'Sam Mercer' } : { chatId: `rc_${i}`, ...(f.quiet ? { quiet: true as const } : {}) }))
      const rows = runRows(runs, NOW)
      expect(rows.flatMap(r => r.folded ?? [r]).length).toBe(runs.length)
      expect(rows.every(r => !(r.folded ?? []).some(k => k.kind !== 'quiet'))).toBe(true)
      for (let i = 1; i < rows.length; i++) expect(rows[i - 1]!.kind === 'quiet' && rows[i]!.kind === 'quiet').toBe(false)
    },
  )

  test("a run's meta line, how long it took and its chips", () => {
    expect(runMeta({ when: 'Today at 7:30 AM', outcome: 'done', durationMs: 3 * 60_000 })).toBe('Today at 7:30 AM. Finished. Took 3 min')
    expect(runMeta({ when: 'Today at 7:30 AM', outcome: 'running', durationMs: 60_000 })).toBe('Today at 7:30 AM. Running')
    expect([tookWords(20_000), tookWords(65 * 60_000), tookWords(120 * 60_000)]).toEqual(['Took under a minute', 'Took 1 hr 5 min', 'Took 2 hr'])
    expect(runChips(2, 3, 1)).toEqual(['Drafted 2 approvals', 'Made 3 changes', 'Saved 1 file'])
    expect(runChips(1, 0, 0)).toEqual(['Drafted 1 approval'])
    expect(runChips(0, 0, 0)).toEqual([])
  })
})

describe('Approvals', () => {
  test('a routine card says which run drafted it, today or on its day', () => {
    expect(fromRoutineWords({ routineName: 'Restock planner', runAt: at('2026-12-15T07:30:00Z') }, NOW)).toBe('From Restock planner, today 7:30 AM')
    expect(fromRoutineWords({ routineName: 'Restock planner', runAt: at('2026-12-14T07:30:00Z') }, NOW)).toBe('From Restock planner, Mon, Dec 14, 7:30 AM')
    expect(fromRoutineWords({ routineName: 'Restock planner' }, NOW)).toBe('From Restock planner')
  })
})
