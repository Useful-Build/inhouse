import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { listRefusal } from './ci-proof.mjs'
import { COLLECTOR, decide, sourceRuns } from './inventory-base.mjs'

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

// A queue group's base is the group ahead, and the two start together: its list is waited for, not made again.
describe('decide: the group ahead in the queue', () => {
  const going = (over = {}) => run(7, { status: 'in_progress', conclusion: null, ...over })
  const jobs = (inventory, over = {}) => Object.entries({ 'unit (1/8)': 'success', 'unit (2/8)': 'success', 'inventory-lists': 'success', 'e2e (1/8)': null, inventory, ...over }).map(([name, conclusion]) => ({ name, conclusion }))
  /** Decides while the run ahead moves through `looks` ({ jobs, run, artifacts }), one per poll; the last one stays. */
  const queued = async (...looks) => {
    let t = 0, i = 0
    const at = () => looks[Math.min(i, looks.length - 1)]
    const read = async route => {
      if (route.startsWith('actions/workflows/')) return { workflow_runs: [going()] }
      if (route.includes('/jobs?')) return { jobs: at().jobs }
      if (route.includes('/artifacts?')) return { artifacts: at().artifacts ?? [ids()] }
      return at().run ?? going()
    }
    const d = await decide(BASE, { read, clock: { now: () => t, wait: async ms => { t += ms; i++ }, log: () => {} } })
    return { ...d, polls: i, minutes: t / 60_000 }
  }

  test("its list is taken as soon as its inventory job passes, while its browser tests still run", async () => {
    expect(await queued({ jobs: jobs('success') })).toMatchObject({ run: { id: 7 }, polls: 0, why: expect.stringContaining('the group ahead in the queue') })
    expect(await queued({ jobs: jobs(null, { 'unit (2/8)': null }) }, { jobs: jobs(null) }, { jobs: jobs('success') })).toMatchObject({ run: { id: 7 }, polls: 2 })
  })
  test('a unit shard or list of it that failed, was cancelled or skipped collects here at once', async () => {
    for (const bad of [{ 'unit (2/8)': 'failure' }, { 'inventory-lists': 'cancelled' }, { inventory: 'skipped' }]) {
      const d = await queued({ jobs: jobs(null, bad) })
      expect(d, JSON.stringify(bad)).toMatchObject({ run: null, polls: 0, why: expect.stringContaining(`its ${Object.keys(bad)[0]} job is ${Object.values(bad)[0]}`) })
    }
    // The list says success, but a shard behind it didn't: the shard's report can be partial.
    expect((await queued({ jobs: jobs('success', { 'unit (1/8)': 'failure' }) })).run).toBeNull()
  })
  test('a re-run of it, or a list that is missing or there twice, collects here', async () => {
    expect((await queued({ jobs: jobs('success'), run: going({ run_attempt: 2 }) })).why).toContain("it's on attempt 2")
    for (const artifacts of [[], [ids(), ids()], [ids({ expired: true })]]) expect((await queued({ jobs: jobs('success'), artifacts })).run).toBeNull()
  })
  test('it ends without a list, or takes too long: collected here', async () => {
    expect((await queued({ jobs: jobs(null) }, { jobs: jobs(null), run: run(7, { conclusion: 'cancelled' }) })).why).toContain('it ended (cancelled) without a list')
    const slow = await queued({ jobs: jobs(null) })
    expect(slow).toMatchObject({ run: null, minutes: 25 })
  })
  test("only the base's own queue run is waited for", async () => {
    for (const over of [{ head_sha: 'b'.repeat(40) }, { event: 'push' }, { path: '.github/workflows/deep.yml' }]) {
      const d = await decide(BASE, { read: async () => ({ workflow_runs: [going(over)] }), clock: { wait: () => { throw new Error('waited') }, log: () => {} } })
      expect(d.why, JSON.stringify(over)).toBe('no passed merge_group or push run of aaaaaaaaaaaa; no PR run tested its tree')
    }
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
