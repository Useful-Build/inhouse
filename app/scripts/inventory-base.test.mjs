import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { CARRY_STEP, listRefusal } from './ci-proof.mjs'
import { COLLECTOR, decide, sourceRuns } from './inventory-base.mjs'

const BASE = 'a'.repeat(40)
const run = (id, over = {}) => ({ id, head_sha: BASE, event: 'merge_group', status: 'completed', conclusion: 'success', path: '.github/workflows/ci.yml', html_url: `u/${id}`, ...over })
const at = min => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
/** A run's jobs in its latest attempt; the inventory job ran from minute 8 to 10. */
const job = (name, from = 0, to = 7, conclusion = 'success') => ({ name, conclusion, started_at: at(from), completed_at: at(to) })
const JOBS = [...[1, 2, 3, 4].map(n => job(`unit (${n}/4)`)), job('inventory-lists'), job('inventory', 8, 10)]
/** A test-ids artifact made at minute `min`. */
const ids = (min = 9, over = {}) => ({ name: 'test-ids', expired: false, created_at: at(min), ...over })

describe('sourceRun: the queue run that put the base on main', () => {
  test('only a passed ci.yml merge_group run of the base counts; the newest re-run wins', () => {
    expect(sourceRuns([run(1), run(3), run(2)], BASE).map(r => r.id)).toEqual([3, 2, 1])
    expect(sourceRuns([run(1, { head_sha: 'b'.repeat(40) })], BASE)).toEqual([])
    expect(sourceRuns([run(1, { event: 'pull_request' })], BASE)).toEqual([])
    expect(sourceRuns([run(1, { conclusion: 'failure' })], BASE)).toEqual([])
    expect(sourceRuns([run(1, { status: 'in_progress' })], BASE)).toEqual([])
    expect(sourceRuns([run(1, { path: '.github/workflows/deep.yml' })], BASE)).toEqual([])
  })
  test('an expired or other artifact is not the ids', () => {
    expect(listRefusal(JOBS, [ids(9, { expired: true }), ids(9, { name: 'unit-inventory' })])).toContain('no unexpired test-ids')
    expect(listRefusal(JOBS, [ids()])).toBeNull()
  })
})

describe('listRefusal: one whole list, from the job that passed', () => {
  test("two attempts' artifacts are refused whichever has the higher id, and when one has expired", () => {
    // As a real run left them: the failed first attempt's artifact with the higher id, which a download by name takes.
    const first = ids(1, { id: 20 }), second = ids(9, { id: 10 })
    for (const both of [[first, second], [second, first], [{ ...first, expired: true }, second]]) expect(listRefusal(JOBS, both)).toContain('2 test-ids artifacts')
  })
  test("a failed first attempt's list is refused though the re-run passed", () => {
    expect(listRefusal(JOBS, [ids(1)])).toContain("isn't from its passed inventory job")
    expect(listRefusal(JOBS, [ids(11)])).toContain("isn't from its passed inventory job")
    expect(listRefusal(JOBS, [ids(9, { created_at: undefined })])).toContain("isn't from its passed inventory job")
  })
  test('a list made beside a failed, skipped or unfinished unit shard or list is refused', () => {
    for (const bad of JOBS) {
      for (const conclusion of ['failure', 'cancelled', 'skipped', null]) {
        expect(listRefusal(JOBS.map(j => (j === bad ? { ...j, conclusion } : j)), [ids()]), `${bad.name} ${conclusion}`).toContain(`its ${bad.name} job is`)
      }
    }
  })
  test("a proven run's list comes from the proof job that carried it", () => {
    const proven = (conclusion = 'success') => [...JOBS.map(j => ({ ...j, conclusion: 'skipped' })), { ...job('proof', 0, 2), steps: [{ name: CARRY_STEP, conclusion }] }]
    expect(listRefusal(proven(), [ids(1)])).toBeNull()
    expect(listRefusal(proven(), [ids(9)])).toContain("isn't from its passed proof job")
    expect(listRefusal(proven('skipped'), [ids(1)])).toContain('no passed job made')
  })
  test('ci.yml uploads test-ids from inventory only when it and every unit shard passed', () => {
    const yml = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
    const inventory = yml.slice(yml.indexOf('\n  inventory:\n'), yml.indexOf('\n  hub:\n'))
    expect(inventory).toMatch(/- if: \$\{\{ success\(\) && needs\.unit\.result == 'success' \}\}\n\s+uses: actions\/upload-artifact@.*\n\s+with:\n\s+name: test-ids\n/)
  })
})

describe('decide: reuse, or collect here and say why', () => {
  /** GitHub's answers: the base's runs, and per run id its artifacts (or one list for all) and jobs. */
  const reader = (runs, artifacts, jobs = {}) => async route => {
    if (route.startsWith('actions/workflows/')) return { workflow_runs: runs }
    const [, id, what] = route.match(/^actions\/runs\/(\d+)\/(jobs|artifacts)\?/)
    return what === 'jobs' ? { jobs: jobs[id] ?? JOBS } : { artifacts: Array.isArray(artifacts) ? artifacts : artifacts[id] ?? [] }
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
  test("a passed run with a list per attempt, or only its failed first attempt's, collects here", async () => {
    expect(await decide(BASE, { read: reader([run(7)], [ids(9, { id: 10 }), ids(1, { id: 20 })]) })).toMatchObject({ run: null, why: expect.stringContaining('2 test-ids artifacts') })
    expect(await decide(BASE, { read: reader([run(7)], [ids(1)]) })).toMatchObject({ run: null, why: expect.stringContaining("isn't from its passed inventory job") })
  })
  test("the PR run the proof job named is reused when the base's own run has no ids, under the same check", async () => {
    const at9 = (own, pr, jobs) => decide(BASE, { read: reader([run(7)], { 7: own, 9: pr }, jobs), idsRun: '9' })
    expect((await at9([], [ids()])).run.id).toBe('9')
    expect((await at9([ids()], [ids()])).run.id).toBe(7)
    expect((await at9([], [ids(), ids(1)])).why).toContain('pull_request run 9: it has 2 test-ids artifacts')
    expect((await at9([], [ids()], { 9: JOBS.filter(j => j.name !== 'inventory') })).why).toContain('pull_request run 9: it has no inventory job')
    expect((await decide(BASE, { read: reader([run(7)], { 9: [ids()] }) })).run).toBeNull()
    expect((await decide(BASE, { read: reader([], { 9: [ids()] }), idsRun: '9', collectorDiffers: true })).run).toBeNull()
  })
  test('a change to the collector collects here, without reading the API', async () => {
    const d = await decide(BASE, { collectorDiffers: true, read: () => { throw new Error('not read') } })
    expect(d).toEqual({ run: null, why: expect.stringContaining('edits the collector') })
  })
  test('no run, or no artifact, collects here', async () => {
    expect((await decide(BASE, { read: reader([], []) })).why).toContain('no passed merge_group or push run')
    expect((await decide(BASE, { read: reader([run(7)], [ids(9, { expired: true })]) })).why).toContain('no unexpired test-ids')
  })
  test('an API error collects here and names the error', async () => {
    const d = await decide(BASE, { read: async () => { throw new Error('GET x: 502') } })
    expect(d).toEqual({ run: null, why: 'the lookup failed (GET x: 502)' })
  })
})

// The decision, then the compare ci.yml runs on the ids of the run it chose.
test("a test this change deletes is still caught when the base's ids come from the PR run", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'inventory-base-test-'))
  const inv = titles => JSON.stringify({ format: 'test-inventory/1', errors: [], tests: titles.map(title => ({ project: 'node', file: 'a.test.ts', title, status: 'passed' })) })
  const lists = { 9: inv(['kept', 'deleted by this change']) }
  const read = async route => (route.startsWith('actions/workflows/') ? { workflow_runs: [] } : route.includes('/jobs?') ? { jobs: JOBS } : { artifacts: [ids()] })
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
