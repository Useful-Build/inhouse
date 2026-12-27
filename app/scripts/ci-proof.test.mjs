import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, test } from 'vitest'
import { CARRY_STEP, FULL_JOBS, LIST_JOB, answers, artifactName, decide, gitAt, idsRun, notFull, underTest } from './ci-proof.mjs'

// A real repository, so trees and merges are git's own:
//   main: c0 (a) -> c1 (a, b), with origin/main at c1
//   pr:   c1 -> h (adds p); m is GitHub's merge of h into c1, q the queue's squash of it on c1 (same tree)
//   side: e, a commit on c0 with q's tree (same tree, another base); x, a commit on h with q's tree (not on main);
//         conflict, a commit on c0 adding another b
//   merge commits as GitHub's test merges would be: offMain (x and h), old (c0 and h), wrongHead (c1 and c0, as h's),
//   ofC0 (c1 and c0, a PR whose head is c0)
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
  c.offMain = sh('commit-tree', t, '-p', c.x, '-p', c.h, '-m', 'merge off main')
  c.old = sh('commit-tree', sh('rev-parse', `${c.h}^{tree}`), '-p', c.c0, '-p', c.h, '-m', 'merge into older main')
  c.wrongHead = sh('commit-tree', t, '-p', c.c1, '-p', c.c0, '-m', 'merge of another head')
  c.ofC0 = sh('commit-tree', sh('rev-parse', `${c.c1}^{tree}`), '-p', c.c1, '-p', c.c0, '-m', 'merge of c0')
  git = gitAt(dir)
})

const fullJobs = () => [...FULL_JOBS.flatMap(n => (['e2e', 'unit'].includes(n) ? [1, 2, 3, 4].map(s => `${n} (${s}/4)`) : n === 'test-build' ? ['test-build (api)', 'test-build (real)'] : [n])).map(name => ({ name, status: 'completed', conclusion: 'success' })), { name: 'pr-gates', conclusion: 'success' }]
const ghRun = (id, over = {}) => ({ id, path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: 'success', run_attempt: 1, head_sha: c.h, html_url: `u/${id}`, repository: { full_name: REPO }, head_repository: { full_name: REPO }, ...over })
const art = (runId, tree, over = {}) => ({ name: artifactName(tree), expired: false, workflow_run: { id: runId, repository_id: 1, head_repository_id: 1 }, ...over })

// GitHub's OIDC signing key, faked: tokens are real RS256 JWTs, checked against this JWKS.
const KEY = generateKeyPairSync('rsa', { modulusLength: 2048 })
const OTHER = generateKeyPairSync('rsa', { modulusLength: 2048 })
const JWKS = { keys: [{ ...KEY.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] }
const b64 = v => Buffer.from(JSON.stringify(v)).toString('base64url')
function jwt(claims, key = KEY.privateKey) {
  const head = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64(claims)}`
  return `${head}.${sign('RSA-SHA256', Buffer.from(head), key).toString('base64url')}`
}
/** The claims GitHub signs for PR run `id` into main that checked out `sha`, with `over` changed. */
const claims = (id, sha, over = {}) => ({ iss: 'https://token.actions.githubusercontent.com', aud: 'ci-proof', repository: REPO, run_id: String(id), event_name: 'pull_request', base_ref: 'main', ref: 'refs/pull/1/merge', workflow_ref: `${REPO}/.github/workflows/ci.yml@refs/pull/1/merge`, sha, exp: 1, ...over })
/** A commit as GitHub's git/commits API answers it, from the test repository. */
function ghCommit(sha) {
  let body
  try { body = sh('cat-file', '-p', sha) } catch { throw new Error(`GET git/commits/${sha}: 404`) }
  return { sha, tree: { sha: body.match(/^tree (\S+)/m)[1] }, parents: [...body.matchAll(/^parent (\S+)/gm)].map(m => ({ sha: m[1] })) }
}

/** A faked GitHub: `runs` by id, each with optional jobs, test-ids and a record (by default a token for merge commit m). */
function fake(arts, runs, { jobs = {}, ids = {}, records = {} } = {}) {
  const asked = []
  const read = async route => {
    asked.push(route)
    let m
    if (route.startsWith('actions/artifacts?')) return { artifacts: arts }
    if ((m = route.match(/^actions\/runs\/(\d+)\/jobs/))) return { jobs: jobs[m[1]] ?? fullJobs() }
    if ((m = route.match(/^actions\/runs\/(\d+)\/artifacts/))) return { artifacts: ids[m[1]] ?? [{ name: 'test-ids', expired: false }] }
    if ((m = route.match(/^actions\/runs\/(\d+)$/))) return runs.find(r => String(r.id) === m[1]) ?? Promise.reject(new Error(`GET ${route}: 404`))
    if ((m = route.match(/^git\/commits\/(\S+)$/))) return ghCommit(m[1])
    throw new Error(`unexpected ${route}`)
  }
  const readRecord = async id => records[id] ?? { token: jwt(claims(id, c.m)) }
  return { repo: REPO, read, git, readRecord, jwks: async () => JWKS, asked }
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
  test('a run without its test-ids artifact is refused (the proven run carries it as its own)', async () => {
    expect(await refused([ghRun(7)], { ids: { 7: [{ name: 'test-ids', expired: true }] } })).toContain('no unexpired test-ids')
  })
  test("a run that passed on a re-run still proves the suite, with each attempt's list: none is read as a base's", async () => {
    const list = { name: 'test-ids', expired: false }
    const d = await decide('merge_group', want(), fake([art(7, want().tree)], [ghRun(7, { run_attempt: 2 })], { ids: { 7: [list, list] } }))
    expect(d.run.id).toBe(7)
  })
  test('a merge_group run is never a proof', async () => {
    expect(await refused([ghRun(7, { event: 'merge_group', head_sha: c.q })])).toContain('a merge_group run is never a proof')
  })
  test('a recorded tree is only a pointer: a run that tested another tree is refused', async () => {
    expect(await refused([ghRun(7, { event: 'workflow_dispatch', head_sha: c.c1 })])).toContain(`it tested tree ${git.tree(c.c1)}`)
    expect(await refused([ghRun(7, { head_sha: c.c0 })], { records: { 7: { token: jwt(claims(7, c.ofC0)) } } })).toContain(`it tested tree ${git.tree(c.c1)}`)
  })
  test('a PR run recorded on an older main is refused on its base tree', async () => {
    expect(await refused([ghRun(7)], { records: { 7: { token: jwt(claims(7, c.old)) } } })).toContain(`its base ${c.c0} has tree`)
  })
  test('a forged record: a base off main whose merge with the head is this tree is refused', async () => {
    expect(git.tree(c.offMain)).toBe(want().tree)
    expect(await refused([ghRun(7)], { records: { 7: { token: jwt(claims(7, c.offMain)) } } })).toContain(`its merge commit's base ${c.x} isn't on main`)
  })
  test('a record that is no commit, a head missing here, or a merge that conflicts is refused', async () => {
    // GitHub makes no merge commit for a PR that conflicts, so its token can name no merge of its head.
    expect(await refused([ghRun(7)], { records: { 7: { token: jwt(claims(7, 'f'.repeat(40))) } } })).toContain(`GET git/commits/${'f'.repeat(40)}: 404`)
    expect(await refused([ghRun(7, { head_sha: 'f'.repeat(40) })])).toContain("isn't in this checkout")
    expect(await refused([ghRun(7, { head_sha: c.conflict })], { records: { 7: { token: jwt(claims(7, c.conflict)) } } })).toContain(`${c.conflict}, isn't a merge of its head`)
  })
  test("a PR run into another branch is refused whatever its record says: GitHub's claims name the target", async () => {
    // The forgery this closes: branch x = main plus a rewritten ci.yml, and a PR from the victim's head into x whose
    // run writes a record naming main. Only GitHub's signed base_ref says where the PR went.
    expect(await refused([ghRun(7)], { records: { 7: { base: c.c1, token: jwt(claims(7, c.m, { base_ref: 'x' })) } } })).toContain('the PR targets x, not main')
  })
  test("a token that isn't GitHub's, another run's, or for another audience, repository, event or workflow is refused", async () => {
    const no = async (token, text) => expect(await refused([ghRun(7)], { records: { 7: { token } } })).toContain(text)
    await no(jwt(claims(7, c.m), OTHER.privateKey), "signature doesn't check out")
    await no(jwt(claims(8, c.m)), "run 8's")
    await no(jwt(claims(7, c.m, { aud: 'sts.amazonaws.com' })), 'is for sts.amazonaws.com')
    await no(jwt(claims(7, c.m, { repository: 'someone/inhouse' })), 'is for someone/inhouse')
    await no(jwt(claims(7, c.m, { event_name: 'push' })), 'a push run')
    await no(jwt(claims(7, c.m, { workflow_ref: `${REPO}/.github/workflows/targeted.yml@refs/pull/1/merge` })), 'targeted.yml')
    await no(jwt(claims(7, c.m, { iss: 'https://example.com' })), 'issued by https://example.com')
    await no(undefined, 'no OIDC token')
  })
  test("a merge commit whose second parent isn't the run's head is refused", async () => {
    expect(await refused([ghRun(7)], { records: { 7: { token: jwt(claims(7, c.wrongHead)) } } })).toContain(`${c.wrongHead}, isn't a merge of its head ${c.h}`)
  })
  test('a dispatch with the full input never skips', async () => {
    const d = await decide('workflow_dispatch', want(), { read: () => { throw new Error('not read') } }, { full: true })
    expect(d).toEqual({ run: null, why: 'this dispatch asked for a full run' })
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
  test('a stalled record download ends the lookup as one warned miss, trying no other candidate', async () => {
    const f = fake([art(6, want().tree), art(5, want().tree)], [ghRun(5), ghRun(6)])
    const read = []
    const readRecord = async id => { read.push(id); throw Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT' }) }
    const d = await decide('merge_group', want(), { ...f, readRecord })
    expect(d).toMatchObject({ run: null, warn: true })
    expect(read).toEqual([6])
  })
})

describe("idsRun: only a passed PR run that tested exactly the base's tree lends its test ids", () => {
  // The base is q, a fleet tip: the merge of PR head h, whose own run tested m (another commit, the same tree).
  const tree = () => git.tree(c.q)
  const fleetJobs = () => fullJobs().map(j => (j.name === 'visual' ? { ...j, conclusion: 'skipped' } : j))
  const fleetToken = (over = {}, key) => jwt(claims(7, c.m, { base_ref: 'fleet/x', ...over }), key)
  const look = (over = {}, { token = fleetToken(), jobs = fleetJobs(), ids } = {}) => idsRun(tree(), fake([art(7, tree())], [ghRun(7, over)], { jobs: { 7: jobs }, records: { 7: { token } }, ids }))
  const refused = async (text, over, opts) => {
    const d = await look(over, opts)
    expect(d.run).toBeNull()
    expect(d.warn).toBeUndefined()
    expect(d.why).toContain(text)
  }

  test("a fleet PR's run on the base's tree is taken, and so is one into main", async () => {
    expect((await look()).run.id).toBe(7)
    expect((await look({}, { token: jwt(claims(7, c.m)), jobs: fullJobs() })).run.id).toBe(7)
  })
  test('the same record never proves the suite: visual skipped, and with every job passed its target is still not main', async () => {
    const as = jobs => decide('merge_group', want(), fake([art(7, tree())], [ghRun(7)], { jobs: { 7: jobs }, records: { 7: { token: fleetToken() } } }))
    expect(await as(fleetJobs())).toMatchObject({ run: null, why: expect.stringContaining('its visual job is skipped') })
    expect(await as(fullJobs())).toMatchObject({ run: null, why: expect.stringContaining('the PR targets fleet/x, not main') })
  })
  test("a record filed under the base's tree by a run that tested another tree is refused", async () => {
    // Also what a PR into a branch with a rewritten ci.yml is: that file is part of the tree it tested.
    await refused(`it tested tree ${git.tree(c.c1)}`, { head_sha: c.c0 }, { token: fleetToken({ sha: c.ofC0 }) })
  })
  test("a forged, borrowed or missing token is refused, and so is a merge of another head", async () => {
    await refused("signature doesn't check out", {}, { token: fleetToken({}, OTHER.privateKey) })
    await refused("run 8's", {}, { token: fleetToken({ run_id: '8' }) })
    await refused('is for someone/inhouse', {}, { token: fleetToken({ repository: 'someone/inhouse' }) })
    await refused('targeted.yml', {}, { token: fleetToken({ workflow_ref: `${REPO}/.github/workflows/targeted.yml@refs/pull/1/merge` }) })
    await refused("isn't a merge of its head", {}, { token: fleetToken({ sha: c.wrongHead }) })
    await refused('no OIDC token', {}, { token: '' })
  })
  test("a fork's run, another workflow's, another event's, or one that hasn't passed is refused", async () => {
    await refused('its code came from someone/inhouse', { head_repository: { full_name: 'someone/inhouse' } })
    await refused("it's a run of .github/workflows/targeted.yml", { path: '.github/workflows/targeted.yml' })
    await refused("it's a push run", { event: 'push' })
    await refused("it's completed, failure", { conclusion: 'failure' })
    await refused("it's in_progress", { status: 'in_progress', conclusion: null })
  })
  test('a run that passed on a re-run, or without exactly one list, is refused', async () => {
    await refused("it's on attempt 2", { run_attempt: 2 })
    const list = { name: 'test-ids', expired: false }
    await refused('no unexpired test-ids', {}, { ids: { 7: [{ ...list, expired: true }] } })
    await refused('2 unexpired test-ids', {}, { ids: { 7: [list, list] } })
  })
  test("a list the run didn't make itself is refused: a proven run carries the list of its proof, which may have been re-run", async () => {
    const proven = fleetJobs().map(j => (j.name === 'inventory' ? { ...j, conclusion: 'skipped' } : j))
    await refused("its inventory job didn't pass, so its test ids are another run's", {}, { jobs: proven })
    await refused("its inventory job didn't pass", {}, { jobs: fleetJobs().filter(j => j.name !== 'inventory') })
  })
  test('no record is no run; an API error is no run with a warning', async () => {
    expect((await idsRun(tree(), fake([], []))).why).toMatch(/no run has recorded/)
    expect(await idsRun(tree(), { ...fake([], []), read: async () => { throw new Error('GET x: 502') } })).toEqual({ run: null, why: 'the lookup failed (GET x: 502)', warn: true })
  })
  test("a passed merge-queue run whose tested tree is the base's lends its test ids", async () => {
    const t = git.tree(c.q)
    const look = (head_sha, f = fake([art(8, t)], [ghRun(8, { event: 'merge_group', head_sha })])) => idsRun(t, f)
    const ok = await look(c.q)
    expect(ok.run.id).toBe(8)
    expect(ok.why).toContain('merge-queue run 8')
    // The queue commit need not be in the branch history: its tree comes from GitHub's commit record.
    const noGit = await look(c.q, { ...fake([art(8, t)], [ghRun(8, { event: 'merge_group', head_sha: c.q })]), git: { ...git, has: () => false } })
    expect(noGit.run.id).toBe(8)
    // A queue run that tested another tree is refused, as is one whose commit can't be read.
    const wrong = await look(c.c1)
    expect(wrong.run).toBeNull()
    expect(wrong.why).toContain(`it tested tree ${git.tree(c.c1)}`)
    const unknown = await look('f'.repeat(40))
    expect(unknown.run).toBeNull()
    expect(unknown.why).toContain("what it tested can't be worked out")
  })
  test('a merge-queue run still never proves the suite, even though its tree is recorded', async () => {
    const d = await decide('merge_group', want(), fake([art(8, want().tree)], [ghRun(8, { event: 'merge_group', head_sha: c.q })]))
    expect(d.run).toBeNull()
    expect(d.why).toContain('a merge_group run is never a proof')
  })
})

describe('answers: what the proof job writes for the jobs after it', () => {
  // Run 7 recorded a pass on the tree of m and q (PR head h on c1). Run 9 recorded one on c1's tree: a PR whose head is
  // c0, merged into c1 by GitHub as ofC0.
  const gh = () => fake([art(7, git.tree(c.m)), art(9, git.tree(c.c1))], [ghRun(7), ghRun(9, { head_sha: c.c0 })], { records: { 9: { token: jwt(claims(9, c.ofC0)) } } })
  const quiet = () => {}

  test("a PR run names the PR run that tested its base's tree, never the one that tested its own", async () => {
    sh('checkout', '-q', '--detach', c.m)
    expect(await answers({ event: 'pull_request', mqBase: '', sha: c.m }, gh(), quiet)).toBe(`tree=${git.tree(c.m)}\nbase=${c.c1}\nproven=false\nrun=\nrun_url=\nids_run=9\n`)
  })
  test('a miss with no such run still says so, with an empty ids_run', async () => {
    sh('checkout', '-q', '--detach', c.m)
    expect(await answers({ event: 'pull_request', mqBase: '', sha: c.m }, fake([art(7, git.tree(c.m))], [ghRun(7)]), quiet)).toMatch(/\nproven=false\nrun=\nrun_url=\nids_run=\n$/)
  })
  test("a PR run names a merge-queue run that tested its base's tree", async () => {
    sh('checkout', '-q', '--detach', c.m)
    const f = fake([art(7, git.tree(c.m)), art(8, git.tree(c.c1))], [ghRun(7), ghRun(8, { event: 'merge_group', head_sha: c.ofC0 })])
    expect(await answers({ event: 'pull_request', mqBase: '', sha: c.m }, f, quiet)).toBe(`tree=${git.tree(c.m)}\nbase=${c.c1}\nproven=false\nrun=\nrun_url=\nids_run=8\n`)
  })
  test('a proven queue group names its proof, and asks for no ids: its inventory jobs skip', async () => {
    sh('checkout', '-q', '--detach', c.q)
    expect(await answers({ event: 'merge_group', mqBase: c.c1, sha: c.q }, gh(), quiet)).toBe(`tree=${git.tree(c.q)}\nbase=${c.c1}\nproven=true\nrun=7\nrun_url=u/7\n`)
  })
  test("a checkout that isn't this run's commit fails loud", async () => {
    sh('checkout', '-q', '--detach', c.q)
    await expect(answers({ event: 'merge_group', mqBase: c.c1, sha: c.m }, gh(), quiet)).rejects.toThrow(/the checkout is at/)
  })
})

// ci.yml's jobs by display name (`name:`, its matrix suffix cut, else the job id), with each job's `if:`.
function ciJobs() {
  const yml = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const jobs = []
  for (const line of yml.slice(yml.indexOf('\njobs:\n')).split('\n')) {
    const id = line.match(/^ {2}([a-z0-9-]+):$/)?.[1]
    if (id) jobs.push({ id, name: id, gated: false })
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

// ci treats a job it needs as skipped by design on a proven run only if the proof gates it; an ungated one would run,
// or fail, on a run whose suite was skipped.
test('every job ci needs is gated on the proof, but changes, proof and fast', () => {
  const yml = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const needs = yml.slice(yml.indexOf('\n  ci:\n')).match(/^ {4}needs: \[(.*)\]$/m)[1].split(', ')
  const byId = Object.fromEntries(ciJobs().map(j => [j.id, j]))
  for (const id of needs.filter(n => !['changes', 'proof', 'fast'].includes(n))) expect(byId[id]?.gated, id).toBe(true)
})

// listRefusal reads a pass of LIST_JOB as "this run made its own list": true only while that job uploads test-ids.
test('LIST_JOB is the ci.yml job that uploads test-ids', () => {
  const yml = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const uploads = id => {
    const body = yml.slice(yml.indexOf(`\n  ${id}:\n`) + 1).split(/\n {2}[a-z0-9-]+:\n/)[0]
    return /uses: actions\/upload-artifact@[^\n]*\n +with:\n +name: test-ids\n/.test(body)
  }
  expect(ciJobs().filter(j => uploads(j.id)).map(j => j.name)).toEqual(['proof', LIST_JOB])
})

// The scorecard counts a run as proven by this step's success.
test('the carry step the scorecard reads is in ci.yml', () => {
  expect(readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')).toContain(`- name: ${CARRY_STEP}\n`)
})

// A merge-queue pass records its tree so a later run can reuse its test ids; dropping the event from the step's
// condition would silently bring back the 12 to 17 minute base collects. Proof refusal is pinned in idsRun's tests.
test('ci.yml records a merge-queue pass for its test ids (never as a proof)', () => {
  const yml = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const at = yml.indexOf("- name: Record this tree's proof")
  expect(at).toBeGreaterThan(0)
  const next = yml.indexOf('\n      - ', at + 10)
  const block = yml.slice(at, next > at ? next : undefined)
  const condition = /^ {8}if: (.+)$/m.exec(block)?.[1] ?? ''
  expect(condition).toContain("needs.proof.outputs.proven == 'false'")
  expect(condition).not.toContain("github.event_name != 'merge_group'")
})
