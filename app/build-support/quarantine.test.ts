// The quarantine lane's terms (CH-26, scripts/quarantine.mjs): the check `npm run lint` runs fails on an expired entry, a
// sixth entry, an entry kept more than 3 working days, an issue that isn't `#<number>`, a do-not-touch test (a spec the
// Firefox or WebKit projects run included, read from playwright.config.ts) and a title that matches no test, more than
// one, or a test inside a loop; the app's own quarantine.json passes. The reporter forgives a failure only in the
// `desktop` project, only for a live entry, and only with INHOUSE_QUARANTINE=1.
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { addWorkingDays, engineMatchers, entryId, quarantineHolds, quarantineProblems, specTests, type QuarantineEntry } from '../scripts/quarantine.mjs'
import QuarantineReporter, { type ReportedTest } from '../e2e/support/quarantine-reporter.mjs'

const APP = fileURLToPath(new URL('..', import.meta.url))
const SCRIPT = fileURLToPath(new URL('../scripts/check-quarantine.mjs', import.meta.url))
const TODAY = '2026-12-07' // a Monday

const MENUS = { file: 'e2e/menus.spec.ts', title: '1440x700 › Settings: the lowest dropdown on every page stays fully visible' }
const entry = (over: Partial<QuarantineEntry> = {}): QuarantineEntry => ({ ...MENUS, issue: '#999', owner: 'opus', added: TODAY, expires: TODAY, ...over })
const problems = (entries: unknown[], appDir = APP) => quarantineProblems({ entries }, TODAY, appDir)
const quarantineFile = (entries: unknown[]) => {
  const file = join(mkdtempSync(join(tmpdir(), 'quarantine-')), 'quarantine.json')
  writeFileSync(file, JSON.stringify({ entries }))
  return file
}
/** An app folder with the real playwright.config.ts and one spec of the test's own. */
const appWith = (spec: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'quarantine-app-'))
  mkdirSync(join(dir, 'e2e'))
  copyFileSync(join(APP, 'playwright.config.ts'), join(dir, 'playwright.config.ts'))
  writeFileSync(join(dir, 'e2e', 'probe.spec.ts'), spec)
  return dir
}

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
    const file = quarantineFile([entry({ added: '2026-12-03', expires: '2026-12-04' })])
    const r = spawnSync(process.execPath, [SCRIPT, file, TODAY], { encoding: 'utf8' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('entry 1: expired on 2026-12-04 (today is 2026-12-07)')
    // The control: the same file a day before its expiry passes.
    expect(spawnSync(process.execPath, [SCRIPT, file, '2026-12-04'], { encoding: 'utf8' }).status).toBe(0)
  })

  it('fails a sixth entry, and passes five', () => {
    const file = 'e2e/conversation-polish.spec.ts'
    const titles = specTests(readFileSync(join(APP, file), 'utf8')).filter(t => t.title !== null && !t.inLoop).map(t => t.title!)
    const six = titles.slice(0, 6).map(title => entry({ file, title }))
    expect(six).toHaveLength(6)
    expect(problems(six.slice(0, 5))).toEqual([])
    expect(problems(six)).toEqual(['quarantine.json: 6 entries, at most 5'])
  })

  it('fails an expiry more than 3 working days after the day it went in', () => {
    expect(addWorkingDays('2026-12-04', 3)).toBe('2026-12-09')
    expect(problems([entry({ added: '2026-12-04', expires: '2026-12-10' })])).toEqual(['entry 1: expires 2026-12-10, more than 3 working days after 2026-12-04'])
  })

  it.each(['#abc', '123', '#0', 'https://github.com/x/y/issues/1', '#12 and #13', ''])('fails an issue that isn\'t #<number>: %j', issue => {
    expect(problems([entry({ issue })])).toEqual(['entry 1: "issue" is an issue reference, #<number>'])
  })

  it.each([
    ['e2e/api/connect.spec.ts', 'an API spec (routes, the access matrix, the outbox, injection, isolation)'],
    ['e2e/real/actions-flow.spec.ts', 'a test-build, smoke, ship or product spec'],
    ['e2e/ship/connectors.spec.ts', 'a test-build, smoke, ship or product spec'],
    ['e2e/phone-smoke.spec.ts', 'the phone smoke'],
    ['e2e/a11y.spec.ts', 'an a11y spec'],
    ['e2e/visual.spec.ts', 'a visual spec'],
    ['e2e/csp-guard.spec.ts', 'a CSP spec'],
  ])('fails a do-not-touch spec as an entry: %s', (file, why) => {
    expect(problems([entry({ file })]).join('\n')).toContain(`${file} is ${why}, on the do-not-touch list`)
  })

  it.each(['e2e/diagram-engines.spec.ts', 'e2e/diagram-states.spec.ts'])('fails a spec the Firefox or WebKit project runs: %s', file => {
    const title = specTests(readFileSync(join(APP, file), 'utf8')).find(t => t.title !== null && !t.inLoop)!.title!
    expect(problems([entry({ file, title })])).toEqual([`entry 1: ${file} runs in the Firefox or WebKit project, on the do-not-touch list: fix it the same day`])
  })

  it('reads the engine projects\' specs from playwright.config.ts, and fails loud when it can\'t', () => {
    const matchers = engineMatchers(readFileSync(join(APP, 'playwright.config.ts'), 'utf8'))
    expect(matchers.length).toBeGreaterThanOrEqual(2)
    for (const f of ['e2e/diagram-engines.spec.ts', 'e2e/diagram-states.spec.ts']) expect(matchers.every(re => re.test(f)), f).toBe(true)
    expect(matchers.some(re => re.test('e2e/menus.spec.ts'))).toBe(false)
    expect(() => engineMatchers("export default { projects: [{ name: 'desktop' }] }")).toThrow('no Firefox or WebKit project')
    expect(() => engineMatchers("{ use: { ...devices['Desktop Firefox'] }, testMatch: /x/ }")).toThrow('names no testMatch constant')
    expect(() => engineMatchers("{ use: { ...devices['Desktop Safari'] }, testMatch: engines }")).toThrow('no regex literal for engines')
  })

  it('fails the connect spec\'s refresh racing a disconnect by its title as well as its folder', () => {
    const title = specTests(readFileSync(join(APP, 'e2e/api/connect.spec.ts'), 'utf8')).find(t => t.title?.startsWith('a refresh racing a disconnect'))!.title!
    expect(problems([entry({ file: 'e2e/api/connect.spec.ts', title })])).toContain('entry 1: the refresh racing a disconnect is never quarantined')
  })

  it('fails a title that matches no test, one that matches two, and a test inside a loop', () => {
    const dir = appWith([
      "import { test } from '@playwright/test'",
      "test.describe('box', () => {",
      "  test('one', async () => {})",
      "  test('twice', async () => {})",
      "  test('twice', async () => {})",
      '})',
      "for (const n of [1, 2]) {",
      "  test('looped', async () => { void n })",
      '}',
      "test.describe(`per ${1 + 1}`, () => { test('changing', async () => {}) })",
      "test('looped too', async () => {})",
    ].join('\n'))
    const at = (title: string) => problems([entry({ file: 'e2e/probe.spec.ts', title })], dir)
    expect(at('box › one')).toEqual([])
    expect(at('one')).toEqual(['entry 1: "one" matches 0 tests in e2e/probe.spec.ts, it must match exactly one (describe titles and the test\'s own, joined by " › ")'])
    expect(at('box › twice')[0]).toContain('"box › twice" matches 2 tests')
    expect(at('looped')).toEqual(['entry 1: "looped" is a test inside a loop in e2e/probe.spec.ts: one entry would mute every case it makes'])
    // A describe whose title changes per case never matches: its tests have no fixed title to name.
    expect(at('per 2 › changing')[0]).toContain('matches 0 tests')
    expect(at('looped too')).toEqual([])
  })

  it('reads the real specs\' titles: a loop with a changing title is unmatchable, a fixed one is found', () => {
    const menus = specTests(readFileSync(join(APP, MENUS.file), 'utf8'))
    expect(menus.filter(t => t.title === MENUS.title)).toEqual([{ title: MENUS.title, inLoop: false }])
    expect(menus.filter(t => t.inLoop).every(t => t.title === null)).toBe(true)
    // Brackets in strings, comments, templates and regexes don't move a describe's end.
    const tests = specTests("test.describe('a', () => { const r = /\\)/; const s = ')'; /* ) */ test('b', () => {}) })\ntest('c', () => {})")
    expect(tests.map(t => t.title)).toEqual(['a › b', 'c'])
  })

  it('fails a missing field, an unknown field, a bad day, a future start and a test listed twice', () => {
    expect(problems([{ ...MENUS, issue: '#1', owner: '', added: TODAY, expires: TODAY }])).toEqual(['entry 1: "owner" is a non-empty string'])
    expect(problems([{ ...entry(), reason: 'flaky' }])).toEqual(['entry 1: no field "reason"'])
    expect(problems([{ ...entry(), test: 'e2e/menus.spec.ts:161' }])).toEqual(['entry 1: no field "test"'])
    expect(problems([entry({ expires: '2026-02-30' })])).toEqual(['entry 1: "expires" is a YYYY-MM-DD day'])
    expect(problems([entry({ added: '2026-12-08', expires: '2026-12-08' })])).toEqual(['entry 1: added 2026-12-08, after today (2026-12-07)'])
    expect(problems([entry(), entry()])).toEqual([`entry 2: ${entryId(MENUS)} is listed twice`])
    expect(problems([entry({ file: 'server/questions/questions.property.test.ts' })])).toEqual(['entry 1: "server/questions/questions.property.test.ts" isn\'t e2e/<file>.spec.ts (the lane takes Playwright tests only)'])
    expect(problems([entry({ file: 'e2e/no-such.spec.ts' })])).toEqual(['entry 1: e2e/no-such.spec.ts doesn\'t exist'])
    expect(quarantineProblems({ entries: [], note: 'x' }, TODAY, APP)).toEqual(['quarantine.json: no field "note" beside entries'])
    expect(quarantineProblems([], TODAY, APP)).toEqual(['quarantine.json: an object with an `entries` array'])
  })
})

describe('the reporter\'s rule', () => {
  const live = [entry()]
  const desktop = { project: 'desktop', id: entryId(MENUS) }
  it('passes a run whose only failed tests are live entries, failed in the desktop project', () => {
    expect(quarantineHolds([desktop], live, 0)).toBe(true)
  })
  it('keeps a run failed for another project, any other failed test, an error outside a test, or no failed test at all', () => {
    for (const project of ['diagram-firefox', 'diagram-webkit', 'visual-desktop', 'a11y', 'phone-smoke', '']) {
      expect(quarantineHolds([{ ...desktop, project }], live, 0), project).toBe(false)
    }
    expect(quarantineHolds([desktop, { project: 'desktop', id: 'e2e/composer.spec.ts › x' }], live, 0)).toBe(false)
    expect(quarantineHolds([desktop], live, 1)).toBe(false)
    expect(quarantineHolds([], live, 0)).toBe(false)
    expect(quarantineHolds([desktop], [], 0)).toBe(false)
  })
})

describe('the reporter, driven as Playwright drives it', () => {
  const before = process.env.INHOUSE_QUARANTINE
  afterEach(() => {
    if (before === undefined) delete process.env.INHOUSE_QUARANTINE
    else process.env.INHOUSE_QUARANTINE = before
  })
  /** A failed menus test in `project`, nested in its real describe. */
  const failed = (project: string, id = `${project}-1`): ReportedTest => {
    const projectSuite = { type: 'project', title: project, project: () => ({ name: project }) }
    const fileSuite = { type: 'file', title: 'menus.spec.ts', parent: projectSuite, project: () => ({ name: project }) }
    const describeSuite = { type: 'describe', title: '1440x700', parent: fileSuite, project: () => ({ name: project }) }
    return { id, title: 'Settings: the lowest dropdown on every page stays fully visible', location: { file: join(APP, MENUS.file) }, outcome: () => 'unexpected', parent: describeSuite }
  }
  const reporter = () => new QuarantineReporter({ file: quarantineFile([entry()]), today: TODAY })

  it('passes a run whose one failure is a live entry in the desktop project, only with INHOUSE_QUARANTINE=1', () => {
    const r = reporter()
    r.onTestEnd(failed('desktop'))
    process.env.INHOUSE_QUARANTINE = '1'
    expect(r.onEnd({ status: 'failed' })).toEqual({ status: 'passed' })
    delete process.env.INHOUSE_QUARANTINE
    expect(r.onEnd({ status: 'failed' })).toBeUndefined()
  })

  it('forgives nothing for the same test failing in Firefox or WebKit, beside another failure, or once expired', () => {
    process.env.INHOUSE_QUARANTINE = '1'
    for (const project of ['diagram-firefox', 'diagram-webkit']) {
      const r = reporter()
      r.onTestEnd(failed('desktop'))
      r.onTestEnd(failed(project))
      expect(r.onEnd({ status: 'failed' }), project).toBeUndefined()
    }
    const other = reporter()
    other.onTestEnd(failed('desktop'))
    other.onTestEnd({ ...failed('desktop', 'b'), title: 'another test' })
    expect(other.onEnd({ status: 'failed' })).toBeUndefined()
    const expired = new QuarantineReporter({ file: quarantineFile([entry()]), today: '2026-12-08' })
    expired.onTestEnd(failed('desktop'))
    expect(expired.onEnd({ status: 'failed' })).toBeUndefined()
  })
})
