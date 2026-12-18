import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, test } from 'vitest'
import { FULL_JOBS, artifactName, decide, gitAt, notFull, underTest } from './ci-proof.mjs'

// A real repository, so trees and merges are git's own:
//   main: c0 (a) -> c1 (a, b), with origin/main at c1
//   pr:   c1 -> h (adds p); m is GitHub's merge of h into c1, q the queue's squash of it on c1 (same tree)
//   side: e, a commit on c0 with q's tree (same tree, another base); x, a commit on h with q's tree (not on main);
//         conflict, a commit on c0 adding another b
const REPO = 'Useful-Build/inhouse'
let dir, git, c
const sh = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim()
const commit = (file, msg) => { writeFileSync(join(dir, file), `${msg}\n`); sh('add', file); sh('commit', '-qm', msg); return sh('rev-parse', 'HEAD') }

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ci-proof-test-'))
  sh('init', '-q', '-b', 'main')
  c = {}
  c.c0 = commit('a', 'a')
  c.c1 = commit('b', 'b')
  sh('update-ref', 'refs/remotes/origin/main', c.c1)
  sh('checkout', '-qb', 'pr')
  c.h = commit('p', 'p')
  sh('checkout', '-q', '--detach', c.c1)
  sh('merge', '-q', '--no-ff', '-m', 'merge', c.h)
  c.m = sh('rev-parse', 'HEAD')
  const t = sh('rev-parse', `${c.m}^{tree}`)
  c.q = sh('commit-tree', t, '-p', c.c1, '-m', 'squash')
  c.e = sh('commit-tree', t, '-p', c.c0, '-m', 'same tree, older base')
  c.x = sh('commit-tree', t, '-p', c.h, '-m', 'forged merge')
  sh('checkout', '-q', '--detach', c.c0)
  c.conflict = commit('b', 'another b')
  git = gitAt(dir)
})

const fullJobs = () => [...FULL_JOBS.flatMap(n => (['e2e', 'unit'].includes(n) ? [1, 2, 3, 4].map(s => `${n} (${s}/4)`) : n === 'test-build' ? ['test-build (api)', 'test-build (real)'] : [n])).map(name => ({ name, status: 'completed', conclusion: 'success' })), { name: 'pr-gates', conclusion: 'success' }]
const ghRun = (id, over = {}) => ({ id, path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: 'success', head_sha: c.h, html_url: `u/${id}`, repository: { full_name: REPO }, head_repository: { full_name: REPO }, ...over })
const art = (runId, tree, over = {}) => ({ name: artifactName(tree), expired: false, workflow_run: { id: runId, repository_id: 1, head_repository_id: 1 }, ...over })

/** A faked GitHub: `runs` by id, each with optional jobs, test-ids and a recorded base (its proof.json). */
function fake(arts, runs, { jobs = {}, ids = {}, records = {} } = {}) {
  const asked = []
  const read = async route => {
    asked.push(route)
    let m
    if (route.startsWith('actions/artifacts?')) return { artifacts: arts }
    if ((m = route.match(/^actions\/runs\/(\d+)\/jobs/))) return { jobs: jobs[m[1]] ?? fullJobs() }
    if ((m = route.match(/^actions\/runs\/(\d+)\/artifacts/))) return { artifacts: ids[m[1]] ?? [{ name: 'test-ids', expired: false }] }
    if ((m = route.match(/^actions\/runs\/(\d+)$/))) return runs.find(r => String(r.id) === m[1]) ?? Promise.reject(new Error(`GET ${route}: 404`))
    throw new Error(`unexpected ${route}`)
  }
  const readRecord = async id => records[id] ?? { base: c.c1 }
  return { repo: REPO, read, git, readRecord, asked }
}
const want = () => ({ tree: git.tree(c.q), baseTree: git.tree(c.c1) })

describe('underTest: the tree this run tests and the inventory base, per event', () => {
  test('a PR run tests its merge commit against its first parent', () => {
    sh('checkout', '-q', '--detach', c.m)
    expect(underTest('pull_request', '', git)).toEqual({ head: c.m, tree: git.tree(c.m), base: c.c1, baseTree: git.tree(c.c1) })
  })
  test('a queue group against its base_sha; a push or dispatch against its merge base with main', () => {
    sh('checkout', '-q', '--detach', c.q)
    expect(underTest('merge_group', c.c1, git).base).toBe(c.c1)
    sh('checkout', '-q', '--detach', c.e)
    expect(underTest('workflow_dispatch', '', git)).toMatchObject({ base: c.c0, tree: git.tree(c.q) })
    expect(underTest('push', '', git).base).toBe(c.c0)
  })
  test('a queue group with no usable base fails loud', () => {
    sh('checkout', '-q', '--detach', c.q)
    expect(() => underTest('merge_group', '', git)).toThrow(/no base commit/)
    expect(() => underTest('merge_group', 'f'.repeat(40), git)).toThrow(/no base commit/)
  })
})

describe('notFull: only a run whose every suite ran and passed', () => {
  test('a whole-suite pass', () => expect(notFull(fullJobs())).toBeNull())
  test('a fast-set or docs-only run skipped jobs; a re-run shard that failed fails it', () => {
    expect(notFull(fullJobs().map(j => (j.name.startsWith('e2e (') ? { ...j, conclusion: 'skipped' } : j)))).toBe('its e2e (1/4) job is skipped')
    expect(notFull(fullJobs().filter(j => !j.name.startsWith('test-build')))).toBe('it has no test-build job')
    expect(notFull(fullJobs().map(j => (j.name === 'unit (3/4)' ? { ...j, conclusion: 'failure' } : j)))).toBe('its unit (3/4) job is failure')
    expect(notFull(fullJobs().map(j => (j.name === 'ci' ? { ...j, status: 'in_progress', conclusion: null } : j)))).toBe('its ci job is in_progress')
  })
  test('inventory is not inventory-lists', () => {
    expect(notFull(fullJobs().filter(j => j.name !== 'inventory'))).toBe('it has no inventory job')
  })
})

describe('decide: a hit only on a verified whole-suite pass of this tree and base tree', () => {
  test("the queue reuses the PR's passed run when main hasn't moved", async () => {
    const d = await decide('merge_group', want(), fake([art(7, want().tree)], [ghRun(7)]))
    expect(d.run.id).toBe(7)
    expect(d.why).toContain('pull_request run 7 (u/7)')
  })
  test('a dispatched or pushed run is proven by an earlier one on the same commit', async () => {
    const w = { tree: git.tree(c.e), baseTree: git.tree(c.c0) }
    for (const event of ['workflow_dispatch', 'push']) {
      expect((await decide(event, w, fake([art(9, w.tree)], [ghRun(9, { event, head_sha: c.e })]))).run.id).toBe(9)
    }
    expect((await decide('push', w, fake([art(9, w.tree)], [ghRun(9, { event: 'workflow_dispatch', head_sha: c.e })]))).run.id).toBe(9)
  })
  test("a push run proves only a push: its visual job passes on changed screenshots", async () => {
    const w = { tree: git.tree(c.e), baseTree: git.tree(c.c0) }
    for (const event of ['workflow_dispatch', 'merge_group']) {
      const d = await decide(event, w, fake([art(9, w.tree)], [ghRun(9, { event: 'push', head_sha: c.e })]))
      expect(d.run, event).toBeNull()
      expect(d.why).toContain("a push run's visual job passes on changed screenshots")
    }
  })
  test('a PR run never skips, and never reads the API', async () => {
    const d = await decide('pull_request', want(), { read: () => { throw new Error('not read') } })
    expect(d).toEqual({ run: null, why: 'a pull_request run never skips on a proof' })
  })
  test('no recorded run, an expired record, or only a fork’s: a miss', async () => {
    expect((await decide('merge_group', want(), fake([], []))).why).toMatch(/no run has recorded/)
    expect((await decide('merge_group', want(), fake([art(7, want().tree, { expired: true })], [ghRun(7)]))).run).toBeNull()
    const fork = fake([art(7, want().tree, { workflow_run: { id: 7, repository_id: 1, head_repository_id: 2 } })], [ghRun(7)])
    expect((await decide('merge_group', want(), fork)).why).toMatch(/no run has recorded/)
    expect(fork.asked.some(r => r.startsWith('actions/runs/'))).toBe(false)
  })

  const refused = async (runs, opts, w = want()) => {
    const d = await decide('merge_group', w, fake(runs.map(r => art(r.id, w.tree)), runs, opts))
    expect(d.run).toBeNull()
    expect(d.warn).toBeUndefined()
    return d.why
  }
  test('a fork’s run, whatever its artifact says, is refused by GitHub’s record of it', async () => {
    expect(await refused([ghRun(7, { head_repository: { full_name: 'someone/inhouse' } })])).toContain('its code came from someone/inhouse')
  })
  test('another workflow’s run is refused', async () => {
    expect(await refused([ghRun(7, { path: '.github/workflows/targeted.yml' })])).toContain("it's a run of .github/workflows/targeted.yml")
  })
  test('a cancelled, failed or still running run (a re-run in progress, or one whose re-run failed) is refused', async () => {
    expect(await refused([ghRun(7, { conclusion: 'cancelled' })])).toContain("it's completed, cancelled")
    expect(await refused([ghRun(7, { conclusion: 'failure' })])).toContain("it's completed, failure")
    expect(await refused([ghRun(7, { status: 'in_progress', conclusion: null })])).toContain("it's in_progress")
  })
  test("a fleet PR's run (visual skipped by design) is refused", async () => {
    const jobs = { 7: fullJobs().map(j => (j.name === 'visual' ? { ...j, conclusion: 'skipped' } : j)) }
    expect(await refused([ghRun(7)], { jobs })).toContain('its visual job is skipped')
  })
  test('a run whose latest attempt skipped or failed a suite is refused', async () => {
    const jobs = { 7: fullJobs().map(j => (j.name === 'test-build (real)' ? { ...j, conclusion: 'failure' } : j)) }
    expect(await refused([ghRun(7)], { jobs })).toContain('its test-build (real) job is failure')
  })
  test('a run without its test-ids artifact is refused (later runs read it as their base ids)', async () => {
    expect(await refused([ghRun(7)], { ids: { 7: [{ name: 'test-ids', expired: true }] } })).toContain('no unexpired test-ids')
  })
  test('a merge_group run is never a proof', async () => {
    expect(await refused([ghRun(7, { event: 'merge_group', head_sha: c.q })])).toContain('a merge_group run is never a proof')
  })
  test('a recorded tree is only a pointer: a run that tested another tree is refused', async () => {
    expect(await refused([ghRun(7, { event: 'workflow_dispatch', head_sha: c.c1 })])).toContain(`it tested tree ${git.tree(c.c1)}`)
    expect(await refused([ghRun(7, { head_sha: c.c0 })])).toContain(`it tested tree ${git.tree(c.c1)}`)
  })
  test('a PR run recorded on an older main is refused on its base tree', async () => {
    expect(await refused([ghRun(7)], { records: { 7: { base: c.c0 } } })).toContain(`its base ${c.c0} has tree`)
  })
  test('a forged record: a base off main whose merge with the head is this tree is refused', async () => {
    expect(git.mergeTree(c.x, c.h)).toBe(want().tree)
    expect(await refused([ghRun(7)], { records: { 7: { base: c.x } } })).toContain(`its recorded base ${c.x} isn't on main`)
  })
  test('a record that is no commit, a head missing here, or a merge that conflicts is refused', async () => {
    expect(await refused([ghRun(7)], { records: { 7: { base: 'nope' } } })).toContain("its recorded base 'nope' isn't a commit")
    expect(await refused([ghRun(7, { head_sha: 'f'.repeat(40) })])).toContain("isn't in this checkout")
    expect(await refused([ghRun(7, { head_sha: c.conflict })])).toContain(`${c.c1} and ${c.conflict} conflict`)
  })
  test('the same tree on another base tree is refused (the inventory compared another change)', async () => {
    expect(await refused([ghRun(7, { event: 'workflow_dispatch', head_sha: c.e })])).toContain("this run's base tree is")
  })
  test('the newest proving run wins over older and refused ones', async () => {
    const runs = [ghRun(5), ghRun(6), ghRun(8, { conclusion: 'failure' })]
    const d = await decide('merge_group', want(), fake(runs.map(r => art(r.id, want().tree)), runs))
    expect(d.run.id).toBe(6)
  })
  test('an API error is a miss with a warning, never a pass', async () => {
    const d = await decide('merge_group', want(), { ...fake([], []), read: async () => { throw new Error('GET x: 502') } })
    expect(d).toEqual({ run: null, why: 'the lookup failed (GET x: 502)', warn: true })
  })
})

// ci.yml's jobs by display name (`name:`, its matrix suffix cut, else the job id), with each job's `if:`.
function ciJobs() {
  const yml = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const jobs = []
  for (const line of yml.slice(yml.indexOf('\njobs:\n')).split('\n')) {
    const id = line.match(/^ {2}([a-z0-9-]+):$/)?.[1]
    if (id) jobs.push({ name: id, gated: false })
    const name = line.match(/^ {4}name: (.*?)(?: \(\$\{\{.*)?$/)?.[1]
    if (name) jobs.at(-1).name = name
    if (/^ {4}if:.*needs\.proof\.outputs\.proven == 'false'/.test(line)) jobs.at(-1).gated = true
  }
  return jobs
}

// A job renamed in ci.yml but not here would make every lookup refuse (a silent loss of every hit, never a false one).
test('every FULL_JOBS name is a job in ci.yml', () => {
  const names = ciJobs().map(j => j.name)
  expect(names.length).toBeGreaterThan(10)
  for (const name of FULL_JOBS) expect(names, name).toContain(name)
})

// A new job the proof skips but FULL_JOBS doesn't name would let a run that skipped it count as a whole-suite pass.
test('every job a proof skips is in FULL_JOBS', () => {
  const gated = ciJobs().filter(j => j.gated)
  expect(gated.length).toBeGreaterThan(5)
  for (const j of gated) expect(FULL_JOBS, j.name).toContain(j.name)
})
