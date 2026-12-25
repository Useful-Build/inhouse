import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { COLLECTOR, decide, idsArtifact, sourceRuns } from './inventory-base.mjs'

const BASE = 'a'.repeat(40)
const run = (id, over = {}) => ({ id, head_sha: BASE, event: 'merge_group', conclusion: 'success', path: '.github/workflows/ci.yml', html_url: `u/${id}`, ...over })

describe('sourceRun: the queue run that put the base on main', () => {
  test('only a ci.yml merge_group or push run of the base counts; the newest comes first', () => {
    expect(sourceRuns([run(1), run(3), run(2)], BASE).map(r => r.id)).toEqual([3, 2, 1])
    expect(sourceRuns([run(1, { head_sha: 'b'.repeat(40) })], BASE)).toEqual([])
    expect(sourceRuns([run(1, { event: 'pull_request' })], BASE)).toEqual([])
    expect(sourceRuns([run(1, { path: '.github/workflows/deep.yml' })], BASE)).toEqual([])
  })
  test('an expired or other artifact is not the ids', () => {
    expect(idsArtifact([{ name: 'test-ids', expired: true }, { name: 'unit-inventory', expired: false }])).toBeNull()
    expect(idsArtifact([{ name: 'test-ids', expired: false }])).toEqual({ name: 'test-ids', expired: false })
  })
})

describe('decide: reuse, or collect here and say why', () => {
  const job = (name, conclusion = 'success') => ({ name, conclusion, status: conclusion ? 'completed' : 'in_progress' })
  const idsJobs = [...[1, 2, 3, 4].map(n => job(`unit (${n}/4)`)), job('inventory-lists'), job('inventory')]
  const reader = (runs, artifacts, jobs = []) => async route => {
    if (route.startsWith('actions/workflows/')) return { workflow_runs: runs }
    return /\/jobs\?filter=latest/.test(route) ? { jobs } : { artifacts }
  }

  test('a passed run with its artifact is reused', async () => {
    const d = await decide(BASE, { read: reader([run(7)], [{ name: 'test-ids', expired: false }]) })
    expect(d.run.id).toBe(7)
    expect(d.why).toContain('run 7')
  })
  test('a fleet tip is reused from its passed push run, never from one that failed, was cancelled or is going without its ids', async () => {
    const ids = [{ name: 'test-ids', expired: false }]
    const d = await decide(BASE, { read: reader([run(7, { event: 'push' })], ids) })
    expect(d.run.id).toBe(7)
    expect(d.why).toContain('push run 7')
    for (const conclusion of ['failure', 'cancelled', null]) {
      expect((await decide(BASE, { read: reader([run(7, { event: 'push', conclusion })], ids) })).run, conclusion).toBeNull()
    }
  })
  test('a base run that failed elsewhere or is still going lends its ids once the jobs that make them passed', async () => {
    const ids = [{ name: 'test-ids', expired: false }]
    for (const conclusion of ['failure', 'cancelled', null]) {
      const read = jobs => reader([run(7, { event: 'push', conclusion })], ids, [...jobs, job('e2e (3/8)', conclusion)])
      expect((await decide(BASE, { read: read(idsJobs) })).run?.id, conclusion).toBe(7)
      // Each of them, in the latest attempt: a failed unit shard or list may have reported short.
      for (const bad of idsJobs) {
        for (const c of ['failure', 'cancelled', 'skipped', null]) {
          const d = await decide(BASE, { read: read(idsJobs.map(j => (j === bad ? job(j.name, c) : j))) })
          expect(d.run, `${bad.name} ${c}`).toBeNull()
          expect(d.why).toContain(`its ${bad.name} job is`)
        }
      }
      expect((await decide(BASE, { read: reader([run(7, { event: 'push', conclusion })], [], idsJobs) })).run).toBeNull()
    }
  })
  test("the PR run the proof job named is reused when the base's own run has no ids, and only with its artifact", async () => {
    const ids = [{ name: 'test-ids', expired: false }]
    const read = (own, pr) => async route => (route.startsWith('actions/workflows/') ? { workflow_runs: [run(7)] } : { artifacts: route.startsWith('actions/runs/9/') ? pr : own })
    expect((await decide(BASE, { read: read([], ids), idsRun: '9' })).run.id).toBe('9')
    expect((await decide(BASE, { read: read(ids, ids), idsRun: '9' })).run.id).toBe(7)
    expect((await decide(BASE, { read: read([], [{ name: 'test-ids', expired: true }]), idsRun: '9' })).run).toBeNull()
    expect((await decide(BASE, { read: read([], ids) })).run).toBeNull()
    expect((await decide(BASE, { read: read([], ids), idsRun: '9', collectorDiffers: true })).run).toBeNull()
  })
  test('a newer passed run without the artifact (its jobs skipped) gives way to an older one that has it', async () => {
    const read = async route => {
      if (route.startsWith('actions/workflows/')) return { workflow_runs: [run(8, { event: 'push' }), run(7)] }
      return { artifacts: route.startsWith('actions/runs/7/') ? [{ name: 'test-ids', expired: false }] : [] }
    }
    expect((await decide(BASE, { read })).run.id).toBe(7)
  })
  test('a change to the collector collects here, without reading the API', async () => {
    const d = await decide(BASE, { collectorDiffers: true, read: () => { throw new Error('not read') } })
    expect(d).toEqual({ run: null, why: expect.stringContaining('edits the collector') })
  })
  test('no run, or no artifact, collects here', async () => {
    expect((await decide(BASE, { read: reader([], []) })).why).toContain('no merge_group or push run')
    expect((await decide(BASE, { read: reader([run(7)], [{ name: 'test-ids', expired: true }]) })).why).toContain('no unexpired test-ids')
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
  const artifacts = { 9: inv(['kept', 'deleted by this change']) }
  const read = async route => (route.startsWith('actions/workflows/') ? { workflow_runs: [run(7, { event: 'push', conclusion: 'cancelled' })] } : /\/jobs/.test(route) ? { jobs: [] } : { artifacts: [{ name: 'test-ids', expired: false }] })
  const { run: source } = await decide(BASE, { read, idsRun: '9' })
  writeFileSync(join(dir, 'base.json'), artifacts[source.id])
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
  const script = fileURLToPath(new URL('./inventory-base.mjs', import.meta.url))
  const { IDS_RUN: _, ...env } = process.env
  const r = spawnSync(process.execPath, [script, BASE], { encoding: 'utf8', env })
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
