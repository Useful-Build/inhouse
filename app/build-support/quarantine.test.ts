// The quarantine lane's terms (CH-26, scripts/quarantine.mjs): the check `npm run lint` runs fails on an expired entry, a
// sixth entry, an entry kept more than 3 working days, a do-not-touch test and an entry that names no test; the app's own
// quarantine.json passes. The reporter's rule: a failed run passes only when every failed test is a live entry.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { addWorkingDays, quarantineHolds, quarantineProblems, type QuarantineEntry } from '../scripts/quarantine.mjs'

const APP = fileURLToPath(new URL('..', import.meta.url))
const SCRIPT = fileURLToPath(new URL('../scripts/check-quarantine.mjs', import.meta.url))
const TODAY = '2026-12-07' // a Monday

// Real demo tests (the line each `test(` starts on), so the existence check passes for them.
const lineOf = (file: string, title: string) => {
  const r = spawnSync('grep', ['-n', '-F', title, join(APP, file)], { encoding: 'utf8' })
  return Number(r.stdout.split(':')[0])
}
const MENUS = `e2e/menus.spec.ts:${lineOf('e2e/menus.spec.ts', "test('Settings: the lowest dropdown on every page stays fully visible'")}`
const entry = (over: Partial<QuarantineEntry> = {}): QuarantineEntry => ({ test: MENUS, issue: '#999', owner: 'opus', added: TODAY, expires: TODAY, ...over })
const problems = (entries: unknown[]) => quarantineProblems({ entries }, TODAY, APP)

describe('the quarantine check', () => {
  it('passes the app\'s own quarantine.json, through the script lint runs', () => {
    const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' })
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
  })

  it('passes a live entry on a demo test, kept 3 working days over a weekend', () => {
    expect(problems([entry({ added: '2026-12-04', expires: '2026-12-09' })])).toEqual([])
  })

  it('fails an entry past its expiry, through the script (exit 1, naming the entry)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'quarantine-'))
    const file = join(dir, 'quarantine.json')
    writeFileSync(file, JSON.stringify({ entries: [entry({ added: '2026-12-03', expires: '2026-12-04' })] }))
    const r = spawnSync(process.execPath, [SCRIPT, file, TODAY], { encoding: 'utf8' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('entry 1: expired on 2026-12-04 (today is 2026-12-07)')
    // The control: the same file a day before its expiry passes.
    expect(spawnSync(process.execPath, [SCRIPT, file, '2026-12-04'], { encoding: 'utf8' }).status).toBe(0)
  })

  it('fails a sixth entry, and passes five', () => {
    const six = ['e2e/menus.spec.ts', 'e2e/conversation.spec.ts', 'e2e/composer.spec.ts', 'e2e/library.spec.ts', 'e2e/memory.spec.ts', 'e2e/navigation.spec.ts']
      .map(f => {
        const r = spawnSync('grep', ['-n', '-m1', '-E', '^\\s*test\\(', join(APP, f)], { encoding: 'utf8' })
        return entry({ test: `${f}:${r.stdout.split(':')[0]}` })
      })
    expect(problems(six.slice(0, 5))).toEqual([])
    expect(problems(six)).toEqual(['quarantine.json: 6 entries, at most 5'])
  })

  it('fails an expiry more than 3 working days after the day it went in', () => {
    expect(addWorkingDays('2026-12-04', 3)).toBe('2026-12-09')
    expect(problems([entry({ added: '2026-12-04', expires: '2026-12-10' })])).toEqual(['entry 1: expires 2026-12-10, more than 3 working days after 2026-12-04'])
  })

  it.each([
    ['e2e/api/connect.spec.ts:1', 'an API spec (routes, the access matrix, the outbox, injection, isolation)'],
    ['e2e/real/actions-flow.spec.ts:1', 'a test-build, smoke, ship or product spec'],
    ['e2e/ship/connectors.spec.ts:1', 'a test-build, smoke, ship or product spec'],
    ['e2e/phone-smoke.spec.ts:1', 'the phone smoke'],
    ['e2e/a11y.spec.ts:1', 'an a11y spec'],
    ['e2e/visual.spec.ts:1', 'a visual spec'],
    ['e2e/csp-guard.spec.ts:1', 'a CSP spec'],
    ['e2e/diagram-engines.spec.ts:1', 'the Firefox and WebKit diagram cases'],
  ])('fails a do-not-touch test as an entry: %s', (test, why) => {
    expect(problems([entry({ test })]).join('\n')).toContain(`${test} is ${why}, on the do-not-touch list`)
  })

  it('fails the connect spec\'s refresh racing a disconnect by its line, whatever its folder rule says', () => {
    const test = `e2e/api/connect.spec.ts:${lineOf('e2e/api/connect.spec.ts', "test('a refresh racing a disconnect")}`
    expect(problems([entry({ test })])).toContain('entry 1: the refresh racing a disconnect is never quarantined')
  })

  it.each([
    ['server/questions/questions.property.test.ts:10', "isn't e2e/<file>.spec.ts:<line>"],
    ['e2e/menus.spec.ts', "isn't e2e/<file>.spec.ts:<line>"],
    ['e2e/no-such.spec.ts:3', "e2e/no-such.spec.ts doesn't exist"],
    ['e2e/menus.spec.ts:1', "line 1 of e2e/menus.spec.ts doesn't start a test("],
    ['e2e/../vite.config.spec.ts:1', 'leaves e2e/'],
  ])('fails an entry that names no Playwright test: %s', (test, says) => {
    expect(problems([entry({ test })]).join('\n')).toContain(says)
  })

  it('fails a missing field, an unknown field, a bad day, a future start and a test listed twice', () => {
    expect(problems([{ test: MENUS, issue: '', owner: 'opus', added: TODAY, expires: TODAY }])).toEqual(['entry 1: "issue" is a non-empty string'])
    expect(problems([{ ...entry(), reason: 'flaky' }])).toEqual(['entry 1: no field "reason"'])
    expect(problems([entry({ expires: '2026-02-30' })])).toEqual(['entry 1: "expires" is a YYYY-MM-DD day'])
    expect(problems([entry({ added: '2026-12-08', expires: '2026-12-08' })])).toEqual(['entry 1: added 2026-12-08, after today (2026-12-07)'])
    expect(problems([entry(), entry()])).toEqual([`entry 2: ${MENUS} is listed twice`])
    expect(quarantineProblems({ entries: [], note: 'x' }, TODAY, APP)).toEqual(['quarantine.json: no field "note" beside entries'])
    expect(quarantineProblems([], TODAY, APP)).toEqual(['quarantine.json: an object with an `entries` array'])
  })
})

describe('the reporter\'s rule', () => {
  const live = [entry()]
  it('passes a run whose only failed tests are live entries', () => {
    expect(quarantineHolds([MENUS], live, 0)).toBe(true)
  })
  it('keeps a run failed for any other failed test, an error outside a test, or no failed test at all', () => {
    expect(quarantineHolds([MENUS, 'e2e/composer.spec.ts:12'], live, 0)).toBe(false)
    expect(quarantineHolds([MENUS], live, 1)).toBe(false)
    expect(quarantineHolds([], live, 0)).toBe(false)
    expect(quarantineHolds([MENUS], [], 0)).toBe(false)
  })
})
