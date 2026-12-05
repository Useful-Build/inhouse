// remote-cases.mjs (CH-50). Ways the sandbox run could stay green while a remote case didn't run, written down first:
//  1. a file with two remote cases loses one (a new skip, a broken gate) and the other keeps the file green;
//  2. a file's remote cases vanish from the report altogether (renamed, filtered, the tag dropped at runtime);
//  3. a new remote-only test joins the grep's set but not the tag's, or the other way round;
//  4. nothing ran at all, or a file asked for ran nothing (the current guard, kept until parity).
// The fixtures are Playwright JSON reports cut to the fields the check reads; the real source scan runs on this tree.
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { checkRemote, scanSource, testsOf } from './remote-cases.mjs'

const APP = fileURLToPath(new URL('../..', import.meta.url))
const GATE = 'needsContainer\\(\\)|\\.skip\\(!process\\.env\\.E2E_TEST_BUILD_REMOTE[,)]'

const t = (status, reason) => ({ projectName: 'api', status, annotations: reason ? [{ type: 'skip', description: reason }] : [], results: [] })
const spec = (file, title, tags, ...tests) => ({ file, title, tags, tests })
const report = (...specs) => {
  const tests = specs.flatMap(s => s.tests)
  const n = st => tests.filter(x => x.status === st).length
  return { stats: { expected: n('expected'), unexpected: n('unexpected'), flaky: n('flaky'), skipped: n('skipped') }, suites: [{ title: 'api/jobs.spec.ts', specs }] }
}
const A = 'e2e/api/jobs.spec.ts'
const base = { chosen: [A], perFile: true, containers: true, agentSkip: [], gated: [A], tagged: [A] }

describe('remote-cases.mjs', () => {
  test('both remote cases ran: green, and the executed ids and skip reasons are listed', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('expected')), spec('api/jobs.spec.ts', 'two', ['remote'], t('expected')), spec('api/jobs.spec.ts', 'local only', [], t('skipped', 'runs in the local build only')))
    const { errors, lines } = checkRemote({ ...base, report: r })
    expect(errors).toEqual([])
    expect(lines).toContain('2 of 2 @remote tests ran; 0 untagged tests ran')
    expect(lines).toContain('- api › api/jobs.spec.ts › one @remote')
    expect(lines).toContain('- runs in the local build only (1)')
  })

  // The negative fixture (failure 1): the current guard alone stays green, the tag guard turns the run red.
  test('a file that loses one of its two remote cases turns the run red, naming the case and its skip reason', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('expected')), spec('api/jobs.spec.ts', 'two', ['remote'], t('skipped', 'needs a fixture this deployment lacks')))
    expect(checkRemote({ ...base, report: r, containers: false }).errors).toEqual([])
    expect(checkRemote({ ...base, report: r }).errors).toEqual(['api › api/jobs.spec.ts › two: tagged @remote, but it skipped on the deployment (needs a fixture this deployment lacks)'])
  })

  test('a file whose source tags remote cases but whose report has none is red (failure 2)', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', [], t('expected')))
    expect(checkRemote({ ...base, report: r }).errors).toEqual([`${A}: its source tags a test @remote, but no @remote test is in the report (a remote case went missing)`])
  })

  test('the grep and the tag must find the same files (failure 3)', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('expected')))
    expect(checkRemote({ ...base, report: r, gated: [A, 'e2e/api/new.spec.ts'] }).errors).toEqual(['e2e/api/new.spec.ts: the deployment gate grep finds it, but no test in it is tagged @remote (tag each test that runs only on the deployment)'])
    expect(checkRemote({ ...base, report: r, tagged: [A, 'e2e/api/new.spec.ts'] }).errors).toEqual([`e2e/api/new.spec.ts: it tags a test @remote, but the deployment gate grep doesn't find it (gate it with needsContainer() or test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...))`])
  })

  test('the current guard stays: nothing ran, or a file asked for ran nothing (failure 4)', () => {
    const none = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('skipped', 'x')))
    expect(checkRemote({ ...base, report: none }).errors).toEqual(expect.arrayContaining(['no test ran (all skipped or none matched)', `${A}: no test ran (1 listed, all skipped)`]))
    expect(checkRemote({ ...base, report: none, containers: false, perFile: false }).errors).toEqual(['no test ran (all skipped or none matched)'])
  })

  test('AGENT_SKIP files and runs without containers are left out of the tag guard', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('skipped', 'writeSql skips on a deployed build')), spec('api/jobs.spec.ts', 'local', [], t('expected')))
    expect(checkRemote({ ...base, report: r, agentSkip: [A] }).errors).toEqual([])
    expect(checkRemote({ ...base, report: r, containers: false }).errors).toEqual([])
  })

  test('tags read from a report with or without their @, from nested describes, with runtime skip reasons', () => {
    const r = { suites: [{ title: 'api/jobs.spec.ts', specs: [], suites: [{ title: 'a block', specs: [spec('api/jobs.spec.ts', 'case', ['@remote'], { projectName: 'api', status: 'skipped', annotations: [], results: [{ annotations: [{ type: 'skip', description: 'later' }] }] })] }] }] }
    expect(testsOf(r)).toEqual([{ id: 'api › api/jobs.spec.ts › a block › case', file: 'api/jobs.spec.ts', project: 'api', status: 'skipped', tags: ['@remote'], reasons: ['later'] }])
  })

  test('a head from before the tags gets the current guard alone, with a warning', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', [], t('expected')), spec('api/jobs.spec.ts', 'two', [], t('skipped', 'x')))
    const out = checkRemote({ ...base, report: r, tagged: [], adopted: false })
    expect(out.errors).toEqual([])
    expect(out.warnings).toEqual(['this head predates the @remote tags (its e2e/api/chat-kit.ts doesn\'t require one), so only the current guard ran: merge main for the tag guard and the parity check'])
    expect(checkRemote({ ...base, report: report(spec('api/jobs.spec.ts', 'one', [], t('skipped', 'x'))), tagged: [], adopted: false }).errors).toEqual(expect.arrayContaining([`${A}: no test ran (1 listed, all skipped)`]))
  })

  // This tree is at parity: every file the gate grep finds tags its remote tests, and no other file does.
  test('this tree: the grep and the tag find the same spec files', () => {
    const { gated, tagged, adopted } = scanSource(APP, GATE)
    expect(adopted).toBe(true)
    expect(gated.length).toBeGreaterThan(15)
    expect(tagged).toEqual(gated)
  })
})
