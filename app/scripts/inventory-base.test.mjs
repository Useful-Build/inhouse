import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { COLLECTOR, decide, idsArtifact, sourceRun } from './inventory-base.mjs'

const BASE = 'a'.repeat(40)
const run = (id, over = {}) => ({ id, head_sha: BASE, event: 'merge_group', conclusion: 'success', path: '.github/workflows/ci.yml', html_url: `u/${id}`, ...over })

describe('sourceRun: the queue run that put the base on main', () => {
  test('only a passed ci.yml merge_group run of the base counts; the newest re-run wins', () => {
    expect(sourceRun([run(1), run(3), run(2)], BASE).id).toBe(3)
    expect(sourceRun([run(1, { head_sha: 'b'.repeat(40) })], BASE)).toBeNull()
    expect(sourceRun([run(1, { event: 'pull_request' })], BASE)).toBeNull()
    expect(sourceRun([run(1, { conclusion: 'failure' })], BASE)).toBeNull()
    expect(sourceRun([run(1, { path: '.github/workflows/deep.yml' })], BASE)).toBeNull()
  })
  test('an expired or other artifact is not the ids', () => {
    expect(idsArtifact([{ name: 'test-ids', expired: true }, { name: 'unit-inventory', expired: false }])).toBeNull()
    expect(idsArtifact([{ name: 'test-ids', expired: false }])).toEqual({ name: 'test-ids', expired: false })
  })
})

describe('decide: reuse, or collect here and say why', () => {
  const reader = (runs, artifacts) => async route => (route.startsWith('actions/workflows/') ? { workflow_runs: runs } : { artifacts })

  test('a passed run with its artifact is reused', async () => {
    const d = await decide(BASE, { read: reader([run(7)], [{ name: 'test-ids', expired: false }]) })
    expect(d.run.id).toBe(7)
    expect(d.why).toContain('run 7')
  })
  test('a change to the collector collects here, without reading the API', async () => {
    const d = await decide(BASE, { collectorDiffers: true, read: () => { throw new Error('not read') } })
    expect(d).toEqual({ run: null, why: expect.stringContaining('edits the collector') })
  })
  test('no run, or no artifact, collects here', async () => {
    expect((await decide(BASE, { read: reader([], []) })).why).toContain('no passed merge_group run')
    expect((await decide(BASE, { read: reader([run(7)], [{ name: 'test-ids', expired: true }]) })).why).toContain('no unexpired test-ids')
  })
  test('an API error collects here and names the error', async () => {
    const d = await decide(BASE, { read: async () => { throw new Error('GET x: 502') } })
    expect(d).toEqual({ run: null, why: 'the lookup failed (GET x: 502)' })
  })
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
