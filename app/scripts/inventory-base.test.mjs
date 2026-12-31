import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { listRefusal } from './ci-proof.mjs'
import { COLLECTOR, RUNNING_MS, WAIT_MS, decide, sourceRuns, unitState } from './inventory-base.mjs'

const BASE = 'a'.repeat(40)
const run = (id, over = {}) => ({ id, head_sha: BASE, event: 'merge_group', status: 'completed', conclusion: 'success', run_attempt: 1, path: '.github/workflows/ci.yml', html_url: `u/${id}`, ...over })
const ids = (over = {}) => ({ name: 'test-ids', expired: false, ...over })

describe('sourceRun: the queue run that put the base on main', () => {
  test('only a passed ci.yml merge_group run of the base counts; the newest re-run wins', () => {
    expect(sourceRuns([run(1), run(3), run(2)], BASE).map(r => r.id)).toEqual([3, 2, 1])
    expect(sourceRuns([run(1, { head_sha: 'b'.repeat(40) })], BASE)).toEqual([])
    expect(sourceRuns([run(1, { event: 'pull_request' })], BASE)).toEqual([])
    expect(sourceRuns([run(1, { conclusion: 'failure' })], BASE)).toEqual([])
    expect(sourceRuns([run(1, { path: '.github/workflows/deep.yml' })], BASE)).toEqual([])
  })
  test('an expired or other artifact is not the ids', async () => {
    const look = (artifacts, over) => listRefusal(run(7, over), async route => (route.includes('/jobs?') ? { jobs: [{ name: 'inventory', conclusion: 'success' }] } : { artifacts }))
    expect(await look([ids({ expired: true }), ids({ name: 'unit-inventory' })])).toContain('no unexpired test-ids')
    expect(await look([ids()])).toBeNull()
    expect(await look([ids({ id: 10 }), ids({ id: 20 })])).toContain('2 unexpired test-ids artifacts')
    expect(await look([ids()], { status: 'in_progress', conclusion: null })).toBe("it's in_progress")
  })
})

describe('decide: reuse, or collect here and say why', () => {
  /** GitHub's answers: the base's runs, any other run by id, per run id its artifacts (or one list for all), and its jobs. */
  const reader = (runs, artifacts, others = [], jobs = {}) => async route => {
    if (route.startsWith('actions/workflows/')) return { workflow_runs: runs }
    const [, id, sub] = route.match(/^actions\/runs\/(\d+)(?:\/(artifacts|jobs)\?.*)?$/)
    if (sub === 'artifacts') return { artifacts: Array.isArray(artifacts) ? artifacts : artifacts[id] ?? [] }
    if (sub === 'jobs') return { jobs: jobs[id] ?? [{ name: 'inventory-lists', conclusion: 'success' }, { name: 'inventory', conclusion: 'success' }] }
    return others.find(r => String(r.id) === id)
  }

  test('a passed run with its artifact is reused', async () => {
    const d = await decide(BASE, { read: reader([run(7)], [ids()]) })
    expect(d.run.id).toBe(7)
    expect(d.why).toContain('run 7')
  })
  test('a fleet tip is reused from its passed push run, never from one that failed or was cancelled', async () => {
    const d = await decide(BASE, { read: reader([run(7, { event: 'push' })], [ids()]) })
    expect(d.run.id).toBe(7)
    expect(d.why).toContain('push run 7')
    for (const conclusion of ['failure', 'cancelled', null]) {
      expect((await decide(BASE, { read: reader([run(7, { event: 'push', conclusion })], [ids()]) })).run, conclusion).toBeNull()
    }
  })
  test('a newer passed run without the artifact (its jobs skipped) gives way to an older one that has it', async () => {
    expect((await decide(BASE, { read: reader([run(8, { event: 'push' }), run(7)], { 7: [ids()] }) })).run.id).toBe(7)
  })
  test('a base run that passed on a re-run collects here, though it has exactly one list', async () => {
    // Its first attempt's unit shard died after a partial report, and the re-run's inventory can have read that one.
    for (const run_attempt of [2, undefined]) {
      expect(await decide(BASE, { read: reader([run(7, { run_attempt })], [ids()]) })).toMatchObject({ run: null, why: expect.stringContaining("a re-run's test ids can mix two attempts") })
    }
  })
  test("a base its queue run only proved lends no list from that run: the list is its proof's, carried", async () => {
    // The proving PR run can have passed on a re-run, and the carried copy looks like a first-attempt pass with one list.
    const proven = { 7: [{ name: 'proof', conclusion: 'success' }, { name: 'inventory-lists', conclusion: 'skipped' }, { name: 'inventory', conclusion: 'skipped' }] }
    const d = await decide(BASE, { read: reader([run(7)], [ids()], [], proven) })
    expect(d).toMatchObject({ run: null, why: expect.stringContaining("merge_group run 7: its inventory job didn't pass, so its test ids are another run's") })
    // The proving run itself, when the proof job found it and it passed on its first attempt.
    const viaPr = await decide(BASE, { read: reader([run(7)], [ids()], [run(9, { event: 'pull_request' })], proven), idsRun: '9' })
    expect(viaPr.run.id).toBe('9')
    const rerun = await decide(BASE, { read: reader([run(7)], [ids()], [run(9, { event: 'pull_request', run_attempt: 2 })], proven), idsRun: '9' })
    expect(rerun).toMatchObject({ run: null, why: expect.stringContaining("pull_request run 9: it's on attempt 2") })
  })
  test("the PR run the proof job named is reused when the base's own run has no ids, under the same check", async () => {
    const pr = (over = {}) => run(9, { event: 'pull_request', ...over })
    const look = (own, list, over) => decide(BASE, { read: reader([run(7)], { 7: own, 9: list }, [pr(over)]), idsRun: '9' })
    expect((await look([], [ids()])).run.id).toBe('9')
    expect((await look([ids()], [ids()])).run.id).toBe(7)
    expect((await look([], [ids(), ids()])).why).toContain('pull_request run 9: it has 2 unexpired test-ids artifacts')
    // A re-run that started after the proof job's check, still going or done.
    expect((await look([], [ids()], { run_attempt: 2, status: 'in_progress', conclusion: null })).why).toContain("pull_request run 9: it's in_progress")
    expect((await look([], [ids()], { run_attempt: 2 })).why).toContain("pull_request run 9: it's on attempt 2")
    expect((await decide(BASE, { read: reader([run(7)], { 9: [ids()] }, [pr()]) })).run).toBeNull()
    expect((await decide(BASE, { read: reader([], { 9: [ids()] }, [pr()]), idsRun: '9', collectorDiffers: true })).run).toBeNull()
  })
  test('a change to the collector collects here, without reading the API', async () => {
    const d = await decide(BASE, { collectorDiffers: true, read: () => { throw new Error('not read') } })
    expect(d).toEqual({ run: null, why: expect.stringContaining('edits the collector') })
  })
  test('no run, or no artifact, collects here', async () => {
    expect((await decide(BASE, { read: reader([], []) })).why).toContain('no passed merge_group or push run')
    expect((await decide(BASE, { read: reader([run(7)], [ids({ expired: true })]) })).why).toContain('no unexpired test-ids')
  })
  test('an API error collects here and names the error', async () => {
    const d = await decide(BASE, { read: async () => { throw new Error('GET x: 502') } })
    expect(d).toEqual({ run: null, why: 'the lookup failed (GET x: 502)' })
  })
})

describe('a base the queue is still testing: its unit ids come from its unit shards', () => {
  const shards = (over = {}, n = 8) => Array.from({ length: n }, (_, i) => ({ name: `unit (${i + 1}/8)`, status: 'completed', conclusion: 'success', ...over[i + 1] }))
  const going = { status: 'in_progress', conclusion: null }
  const lists = Array.from({ length: 8 }, (_, i) => ({ name: `unit-inventory-${i + 1}`, expired: false }))
  /** `looks`: what each look at the run finds, `{ run, jobs }`; the last one stays. The clock moves only when it waits. */
  const queue = (looks, { artifacts = lists, passed = [] } = {}) => {
    let clock = 0, at = 0
    const look = () => looks[Math.min(at, looks.length - 1)]
    const now = () => clock
    const wait = async ms => { clock += ms; at++ }
    const read = async route => {
      if (route.includes('&status=success')) return { workflow_runs: passed }
      if (route.startsWith('actions/workflows/')) return { workflow_runs: look() ? [run(7, look().run)] : [] }
      if (route.includes('/artifacts?')) return { artifacts }
      if (route.includes('/jobs?')) return { jobs: look().jobs }
      return run(7, look().run)
    }
    return decide(BASE, { read, wait, now }).then(d => ({ ...d, waited: clock }))
  }

  test('all its unit shards passed: their ids are taken while the run goes on, with no wait', async () => {
    expect(await queue([{ run: going, jobs: [...shards(), { name: 'e2e (1/8)', ...going }] }])).toMatchObject({ run: null, unitRun: { id: 7 }, waited: 0 })
  })
  test('it waits for shards not made yet, then still going, and takes them once they pass', async () => {
    const d = await queue([{ run: going, jobs: [] }, { run: going, jobs: shards({ 3: going }) }, { run: going, jobs: shards() }])
    expect(d).toMatchObject({ unitRun: { id: 7 }, waited: 30_000 })
  })
  test('a shard that failed, was cancelled or was skipped (docs-only or proven) collects here at once', async () => {
    for (const conclusion of ['failure', 'cancelled', 'skipped']) {
      const d = await queue([{ run: going, jobs: shards({ 1: going, 5: { conclusion } }) }])
      expect(d, conclusion).toMatchObject({ run: null, why: expect.stringContaining(`its unit (5/8) job is ${conclusion}`), waited: 0 })
      expect(d.unitRun, conclusion).toBeUndefined()
    }
  })
  const waiting = { status: 'queued', conclusion: null }
  test('shards that never finish stop the wait at its limit', async () => {
    // With no machine (none made yet, some made, one still queued): the limit for getting one.
    for (const jobs of [[], shards({}, 5), shards({ 3: waiting }), shards({ 2: going, 3: waiting })]) {
      const d = await queue([{ run: going, jobs }])
      expect(d, JSON.stringify(jobs.map(j => j.status))).toMatchObject({ run: null, why: expect.stringContaining("hadn't all got a machine after 8 minutes"), waited: WAIT_MS })
      expect(d.unitRun).toBeUndefined()
    }
    // All on a machine and never done: a unit job's own limit, after that one.
    const stuck = await queue([{ run: going, jobs: shards({ 3: going }) }])
    expect(stuck).toMatchObject({ run: null, why: expect.stringContaining('were still running after 23 minutes'), waited: WAIT_MS + RUNNING_MS })
    expect(stuck.unitRun).toBeUndefined()
  })
  test('shards that all have a machine at the limit are waited for until they pass', async () => {
    const looks = [...Array.from({ length: 40 }, () => ({ run: going, jobs: shards({ 3: going, 7: going }) })), { run: going, jobs: shards() }]
    expect(await queue(looks)).toMatchObject({ unitRun: { id: 7 }, waited: 40 * 15_000 })
  })
  test('one that got its machine only after the limit was already given up on', async () => {
    const queued = { run: going, jobs: shards({ 3: waiting }) }
    const d = await queue([...Array.from({ length: 33 }, () => queued), { run: going, jobs: shards({ 3: going }) }])
    expect(d).toMatchObject({ run: null, waited: WAIT_MS })
  })
  test('a running shard that fails after the limit ends the wait at once', async () => {
    const d = await queue([...Array.from({ length: 40 }, () => ({ run: going, jobs: shards({ 3: going }) })), { run: going, jobs: shards({ 3: { conclusion: 'failure' } }) }])
    expect(d).toMatchObject({ run: null, why: expect.stringContaining('its unit (3/8) job is failure'), waited: 40 * 15_000 })
    expect(d.unitRun).toBeUndefined()
  })
  test('a re-run, a short list of shards, or an ended run without them is never read', async () => {
    expect(unitState(run(7, { ...going, run_attempt: 2 }), shards()).no).toContain('on attempt 2')
    expect(unitState(run(7, going), shards({}, 7))).toEqual({})
    expect(unitState(run(7, going), shards({ 1: going }))).toEqual({ running: true })
    expect(unitState(run(7, going), shards({ 1: going, 2: { status: 'queued', conclusion: null } }))).toEqual({})
    expect(unitState(run(7), shards({}, 7)).no).toBe('it ended with 7 unit jobs')
    expect(unitState(run(7), []).no).toBe('it ended with 0 unit jobs')
  })
  test('a run whose lists expired, or lost one, collects here instead of failing on the download', async () => {
    for (const artifacts of [lists.map(a => ({ ...a, expired: true })), lists.slice(1)]) {
      const d = await queue([{ jobs: shards() }], { artifacts, passed: [run(7)] })
      expect(d).toMatchObject({ run: null, why: expect.stringContaining('of its 8 unit-inventory artifacts') })
      expect(d.unitRun).toBeUndefined()
    }
  })
  test('no queue run of the base collects here', async () => {
    expect((await queue([])).why).toContain('no queue run is testing it')
  })
  test('ci.yml reads one list per unit shard, at the head and at the base', () => {
    const yml = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
    const matrix = yml.match(/\n {2}unit:\n[\s\S]*?shard: \[([\d, ]+)\]/)[1].replaceAll(' ', '')
    expect([...yml.matchAll(/unit-inventory-\{([\d,]+)\}\.json/g)].map(m => m[1])).toEqual([matrix, matrix])
  })
})

// The decision, then the compare ci.yml runs on the ids of the run it chose.
test("a test this change deletes is still caught when the base's ids come from the PR run", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'inventory-base-test-'))
  const inv = titles => JSON.stringify({ format: 'test-inventory/1', errors: [], tests: titles.map(title => ({ project: 'node', file: 'a.test.ts', title, status: 'passed' })) })
  const lists = { 9: inv(['kept', 'deleted by this change']) }
  const read = async route => (route.startsWith('actions/workflows/') ? { workflow_runs: [] } : route.includes('/artifacts?') ? { artifacts: [ids()] } : route.includes('/jobs?') ? { jobs: [{ name: 'inventory', conclusion: 'success' }] } : run(9, { event: 'pull_request' }))
  const { run: source } = await decide(BASE, { read, idsRun: '9' })
  writeFileSync(join(dir, 'base.json'), lists[source.id])
  writeFileSync(join(dir, 'declared.txt'), '')
  const removed = head => {
    writeFileSync(join(dir, 'head.json'), inv(head))
    return spawnSync(process.execPath, [fileURLToPath(new URL('./test-inventory.mjs', import.meta.url)), 'removed', '--base', join(dir, 'base.json'), '--head', join(dir, 'head.json'), '--declared', join(dir, 'declared.txt')], { encoding: 'utf8' })
  }
  expect(removed(['kept', 'deleted by this change', 'new']).status).toBe(0)
  const caught = removed(['kept', 'new'])
  expect(caught.status).toBe(1)
  expect(caught.stdout + caught.stderr).toContain('deleted by this change')
})

test("the script stops when the workflow doesn't pass the proof job's answer, and ci.yml passes it", () => {
  const { IDS_RUN: _, ...env } = process.env
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./inventory-base.mjs', import.meta.url)), BASE], { encoding: 'utf8', env })
  expect(r.status).toBe(1)
  expect(r.stderr).toContain('IDS_RUN must be a run id or empty')
  const yml = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  expect(yml).toContain('ids_run: ${{ steps.lookup.outputs.ids_run }}\n')
  expect(yml).toContain('IDS_RUN: ${{ needs.proof.outputs.ids_run }}\n')
})

// A collector module missing from COLLECTOR would let a change to it reuse ids its old copy listed.
test('COLLECTOR names every local module the collector loads', () => {
  for (const f of COLLECTOR) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
    for (const [, rel] of src.matchAll(/(?:from|import\(|new URL\()\s*['"](\.\/[^'"]+)['"]/g)) {
      expect(COLLECTOR, `${f} loads ${rel}`).toContain(`scripts/${rel.slice(2)}`)
    }
  }
})

// RUNNING_MS stands for the unit job's own limit: past it GitHub has ended the shard, so a longer wait waits for nothing
// and a shorter one gives up on shards that would still pass.
test("the wait for running shards is the unit job's time limit in ci.yml", () => {
  const yml = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const limit = /^ {2}unit:\n(?:(?: {4}.*)?\n)*? {4}timeout-minutes: (\d+)\n/m.exec(yml)
  expect(Number(limit?.[1]) * 60_000).toBe(RUNNING_MS)
})
