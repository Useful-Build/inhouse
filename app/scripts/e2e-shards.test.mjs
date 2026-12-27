import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { balance, balanceFiles, findSource, guard, keyOf, lineOf, listOf, loaderOf, main, selects, testsOf, TIMINGS_FORMAT } from './e2e-shards.mjs'

const spec = (title, project, ms) => ({ title, file: 'a.spec.ts', tests: [{ projectName: project, results: ms === undefined ? [] : [{ duration: ms }] }] })
const report = suites => ({ config: {}, suites, errors: [] })
const t = (project, file, ...titles) => ({ project, file, titles, ms: 0 })

describe('testsOf: a Playwright report as tests', () => {
  test('nested describes join the title path; an anonymous describe is left out, as Playwright leaves it out', () => {
    const r = report([{ title: 'a.spec.ts', file: 'a.spec.ts', specs: [spec('top', 'desktop', 5)], suites: [
      { title: 'group', file: 'a.spec.ts', specs: [spec('inner', 'desktop', 7)], suites: [{ title: '', file: 'a.spec.ts', specs: [spec('deep', 'a11y', 2)] }] },
    ] }])
    expect(testsOf(r)).toEqual([
      { project: 'desktop', file: 'a.spec.ts', specFile: 'a.spec.ts', titles: ['top'], ms: 5 },
      { project: 'desktop', file: 'a.spec.ts', specFile: 'a.spec.ts', titles: ['group', 'inner'], ms: 7 },
      { project: 'a11y', file: 'a.spec.ts', specFile: 'a.spec.ts', titles: ['group', 'deep'], ms: 2 },
    ])
  })
})

describe('lineOf and selects: the --test-list format', () => {
  test('a line names project, file and title path, and selects exactly its own test', () => {
    const tests = [t('desktop', 'a.spec.ts', 'g', 'x'), t('a11y', 'a.spec.ts', 'g', 'x'), t('desktop', 'b.spec.ts', 'g', 'x')]
    expect(lineOf(tests[0])).toBe('[desktop] › a.spec.ts › g › x')
    for (const x of tests) expect(selects(lineOf(x), tests)).toBe(1)
  })
  test('a test a shared helper writes gets a loader line for its spec, which selects nothing', () => {
    const r = report([{ title: 'p.spec.ts', file: 'p.spec.ts', specs: [{ ...spec('own', 'desktop'), file: 'p.spec.ts' }, { ...spec('shared', 'desktop'), file: 'checks.ts' }] }])
    const tests = testsOf(r)
    expect(tests.map(x => [x.file, x.specFile])).toEqual([['p.spec.ts', 'p.spec.ts'], ['checks.ts', 'p.spec.ts']])
    expect(listOf(tests)).toEqual(['[desktop] › p.spec.ts › own', '[desktop] › checks.ts › shared', '[desktop] › p.spec.ts › shared'])
    expect(selects(loaderOf(tests[1]), tests)).toBe(0)
    expect(guard(tests, [{ tests }])).toEqual([])
  })
  test('the guard fails a loader line that would select a test of the spec', () => {
    const tests = [{ ...t('desktop', 'checks.ts', 'save'), specFile: 'p.spec.ts' }, { ...t('desktop', 'p.spec.ts', 'save', 'twice'), specFile: 'p.spec.ts' }]
    expect(guard(tests, [{ tests }])).toEqual([expect.stringContaining('loader line')])
  })
  test('a title Playwright would split or trim has no line', () => {
    expect(lineOf(t('desktop', 'a.spec.ts', 'a › b'))).toBeNull()
    expect(lineOf(t('desktop', 'a.spec.ts', ' padded'))).toBeNull()
    expect(lineOf(t('desktop', 'a.spec.ts', ''))).toBeNull()
  })
})

describe('balance and guard', () => {
  test('lists of near-equal time; a test without a timing counts as the mean', () => {
    const tests = ['a', 'b', 'c', 'd', 'e'].map(x => t('desktop', 'a.spec.ts', x))
    const timings = { [keyOf(tests[0])]: 9, [keyOf(tests[1])]: 5, [keyOf(tests[2])]: 4, [keyOf(tests[3])]: 2 }
    const shards = balance(tests, timings, 2)
    expect(shards.map(s => s.ms)).toEqual([13, 12])
    expect(shards.map(s => s.fresh)).toEqual([0, 1])
    expect(guard(tests, shards)).toEqual([])
  })
  test('the same inputs in any order give the same lists', () => {
    const tests = ['a', 'b', 'c', 'd'].map(x => t('desktop', 'a.spec.ts', x))
    const timings = Object.fromEntries(tests.map(x => [keyOf(x), 3]))
    const lines = ts => balance(ts, timings, 3).map(s => s.tests.map(lineOf))
    expect(lines([...tests].reverse())).toEqual(lines(tests))
  })
  test('property: every listed test lands in exactly one list, and no list is more than the longest test over another', () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 60_000 }), { minLength: 1, maxLength: 200 }), fc.integer({ min: 1, max: 8 }), (ms, of) => {
      const tests = ms.map((_, i) => t('desktop', 'a.spec.ts', `t${i}`))
      const timings = Object.fromEntries(tests.map((x, i) => [keyOf(x), ms[i]]))
      const shards = balance(tests, timings, of)
      expect(guard(tests, shards)).toEqual([])
      const loads = shards.map(s => s.ms)
      expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(Math.max(...ms))
    }))
  })
  test('the guard fails a dropped, a doubled or an unlisted test', () => {
    const tests = ['a', 'b'].map(x => t('desktop', 'a.spec.ts', x))
    expect(guard(tests, [{ tests: [tests[0]] }])).toEqual([expect.stringContaining('in the lists 0')])
    expect(guard(tests, [{ tests: [tests[0], tests[1]] }, { tests: [tests[1]] }])).toEqual([expect.stringContaining('in the lists 2')])
    expect(guard([tests[0]], [{ tests }])).toEqual([expect.stringContaining('never listed')])
  })
  test('the guard fails a line that would also select another test (a title path that starts another)', () => {
    const tests = [t('desktop', 'a.spec.ts', 'save'), t('desktop', 'a.spec.ts', 'save', 'twice')]
    expect(guard(tests, [{ tests }])).toEqual([expect.stringContaining('selects 2 tests')])
  })
})

describe('balanceFiles: whole files, in order', () => {
  const suite = files => files.flatMap(([name, ...ms]) => ms.map((x, i) => ({ project: 'api', file: name, specFile: name, titles: [`t${i}`], ms: x })))
  const timingsOf = tests => Object.fromEntries(tests.map(x => [keyOf(x), x.ms]))
  test('the runs whose longest is shortest, each a stretch of the suite', () => {
    const tests = suite([['a', 9], ['b', 1, 1], ['c', 5], ['d', 4], ['e', 3]])
    const shards = balanceFiles(tests, timingsOf(tests), 3)
    expect(shards.map(s => [...new Set(s.tests.map(x => x.file))])).toEqual([['a'], ['b', 'c'], ['d', 'e']])
    expect(shards.map(s => s.ms)).toEqual([9, 7, 7])
  })
  test('property: the lists put back together are the suite in its order, no file is cut and none is empty', () => {
    fc.assert(fc.property(fc.array(fc.array(fc.integer({ min: 0, max: 60_000 }), { minLength: 1, maxLength: 5 }), { minLength: 4, maxLength: 40 }), fc.integer({ min: 1, max: 4 }), (files, of) => {
      const tests = suite(files.map((ms, i) => [`f${i}`, ...ms]))
      const shards = balanceFiles(tests, timingsOf(tests), of)
      expect(guard(tests, shards)).toEqual([])
      expect(shards).toHaveLength(of)
      expect(shards.flatMap(s => s.tests)).toEqual(tests)
      const homes = shards.map(s => new Set(s.tests.map(x => x.file)))
      expect(homes.every(h => h.size > 0)).toBe(true)
      expect(homes.reduce((n, h) => n + h.size, 0)).toBe(files.length)
    }))
  })
  test('fewer files than shards fails loud', () => {
    const tests = suite([['a', 1], ['b', 1]])
    expect(() => balanceFiles(tests, {}, 3)).toThrow("2 spec file(s) can't fill 3 shards")
  })
})

describe('findSource: the newest passed queue run with its reports', () => {
  const run = (id, over = {}) => ({ id, event: 'merge_group', conclusion: 'success', path: '.github/workflows/ci.yml', html_url: `u/${id}`, ...over })
  const reader = (runs, artifactsByRun) => async route => (route.startsWith('actions/workflows/') ? { workflow_runs: runs } : { artifacts: artifactsByRun[route.split('/')[2]] ?? [] })
  const shardArtifact = { name: 'playwright-shard-1', expired: false }

  test('the newest run whose shard artifacts are still there', async () => {
    const d = await findSource({ read: reader([run(5), run(9), run(7)], { 9: [{ name: 'playwright-shard-1', expired: true }], 7: [shardArtifact], 5: [shardArtifact] }) })
    expect(d.run.id).toBe(7)
  })
  test('none, or an API error, says why', async () => {
    expect((await findSource({ read: reader([run(1, { path: '.github/workflows/deep.yml' })], {}) })).why).toContain('none of the newest 0')
    expect(await findSource({ read: async () => { throw new Error('GET x: 502') } })).toEqual({ run: null, why: 'the lookup failed (GET x: 502)' })
  })
})

describe('main: plan', () => {
  const dir = () => mkdtempSync(path.join(tmpdir(), 'e2e-shards-'))
  const listed = report([{ title: 'a.spec.ts', file: 'a.spec.ts', specs: ['a', 'b', 'c'].map(x => spec(x, 'desktop')) }])

  test('writes every list and this shard\'s inventory', async () => {
    const d = dir()
    writeFileSync(path.join(d, 'listed.json'), JSON.stringify(listed))
    writeFileSync(path.join(d, 'timings.json'), JSON.stringify({ format: TIMINGS_FORMAT, run: 1, why: 'run 1', tests: {} }))
    const log = []
    const rc = await main(['plan', '--shard', '2', '--of', '2', '--timings', path.join(d, 'timings.json'), '--listed', path.join(d, 'listed.json'), '--out', path.join(d, 'plan')], l => log.push(l))
    expect(rc).toBe(0)
    const lines = [1, 2].flatMap(n => readFileSync(path.join(d, 'plan', `shard-${n}.txt`), 'utf8').trim().split('\n'))
    expect(lines.sort()).toEqual(['[desktop] › a.spec.ts › a', '[desktop] › a.spec.ts › b', '[desktop] › a.spec.ts › c'])
    const inv = JSON.parse(readFileSync(path.join(d, 'plan', 'inventory-2.json'), 'utf8'))
    expect(inv.tests.map(x => x.title)).toEqual(readFileSync(path.join(d, 'plan', 'shard-2.txt'), 'utf8').trim().split('\n').map(l => l.split(' › ').at(-1)))
  })
  test('no timings: a warning, and no list (the job splits by count)', async () => {
    const d = dir()
    writeFileSync(path.join(d, 'timings.json'), JSON.stringify({ format: TIMINGS_FORMAT, run: null, why: 'the lookup failed (x)', tests: {} }))
    const log = []
    expect(await main(['plan', '--shard', '1', '--of', '4', '--timings', path.join(d, 'timings.json'), '--listed', 'unread.json', '--out', d], l => log.push(l))).toBe(0)
    expect(log.join('\n')).toMatch(/::warning::No e2e timings \(the lookup failed \(x\)\), so this shard runs --shard=1\/4/)
  })
})
