// ci.yml's proof job: has this exact tree already passed the whole suite? It works out what this run tests (the tree
// of the commit checked out: a PR's merge commit, a queue group's commit, a pushed or dispatched commit) and the base
// the inventory job compares it with, then looks for a run that passed the whole suite on the same two trees. On a hit
// the app's jobs skip and ci passes naming that run; on a miss (or any doubt) everything runs.
//
// The index is an artifact named ci-proof-<tree>, which ci's last job uploads after a full pass. It's only a pointer:
// a run's own code can upload any artifact, so nothing in it is believed until this script has worked out, from what
// GitHub records and from git, that the run tested this tree. A candidate counts only when:
//   - it's a run of .github/workflows/ci.yml, in this repository, from this repository's code (never a fork's);
//   - it's completed and passed (its latest attempt: a re-run that failed, or one still going, doesn't count);
//   - it was a whole-suite run: every job in FULL_JOBS ran and passed in its latest attempt (a fast-set, docs-only,
//     covered or proven run skipped them), and it has a test-ids artifact, which the proven run carries as its own for
//     the scorecard and the flake ledger. A carried list is never read as a base's ids (listRefusal), so a run that
//     passed on a re-run still proves the suite;
//   - what it tested has this run's tree and base tree, worked out here:
//       push, workflow_dispatch: its head commit is what it checked out; its base is that commit's merge base with main.
//       pull_request: it checked out GitHub's merge of its head into its target branch, and only GitHub can say which
//         merge commit and which target. Its ci job records an OIDC token GitHub signed for that run (audience
//         ci-proof): this script checks the signature against GitHub's published keys and that the claims name this
//         repository, this run, a pull_request into main and ci.yml, then reads the merge commit the token's sha names:
//         its second parent must be the run's head, its first parent is the base (on main), its tree what it tested.
//         Nothing else in the record is read. A token's age doesn't matter (it's a signed statement about a finished
//         run), so its exp isn't checked.
//   A push run proves only another push: on a push to fleet/** the visual job passes when only screenshots changed,
//   which a queue group, a PR into main and a dispatch fail on. A fleet PR's run is never a proof: it skips visual, and
//   its base isn't on main.
//   A merge_group run is never a proof: the queue's own groups are what this saves, and its base sits only in a
//   branch name. A run is never its own proof: it isn't completed while this job runs.
// The runner image steps: a proven queue group doesn't build the image, though the queue's own run always does. A
// proving run skipped them only when its change reaches none of the image's inputs, so this tree's inputs are its base
// tree's, which main's runs (or this proof's own base) already built and probed; nightly.yml probes main's image each
// night either way. What reuse gives up is the queue's backstop for an input the derivation misses.
// Every event may be proven by a PR run, but only REUSE_EVENTS may skip on one: a PR run is what later runs are proven by.
//
// On a miss it also asks whether an earlier run already listed the base's test ids (`idsRun`): a passed PR run whose
// merge commit has exactly the base's tree, or a passed merge-queue run whose head commit has it, ran the base's own
// code, its ci.yml and collector included, so its test-ids are the base's. The usual case is a fleet tip (the merge of a
// PR that was tested on the tip before it) or a main commit (the squash of a queue group that tested that tree). The
// same record leads there and the same signed token says which commit a PR run checked out, but the PR run may be a
// fleet PR's (visual tests no id) and may target any branch: a tree equal to the base's leaves nothing for the target to
// change. A merge-queue run's commit is not in the branch history, so its tree comes from GitHub's commit record. Its
// list must be one it made itself on a first attempt (listRefusal). Any doubt is no run, and inventory-lists goes on
// without it (app/scripts/inventory-base.mjs).
//
// Writes tree=, base= (the inventory's base commit), proven=true|false, run=, run_url= and ids_run= (the run with the
// base's ids, or empty) to $GITHUB_OUTPUT. Fails only when it can't say what this run tests; a lookup that fails is a
// miss with a ::warning::.
// A dispatch with the full input set never skips (FULL=true).
// Usage, from the repository root: node app/scripts/ci-proof.mjs
// Env: EVENT, MQ_BASE (merge_group), FULL, GH_TOKEN (actions: read), GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_API_URL,
// GITHUB_OUTPUT.
import { execFileSync, spawnSync } from 'node:child_process'
import { createPublicKey, verify } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { api } from './e2e-shards.mjs'

export const WORKFLOW = '.github/workflows/ci.yml'
/** The jobs a whole-suite run runs, by display name (a matrix job is `<name> (<leg>)`). */
export const FULL_JOBS = ['e2e', 'visual', 'unit', 'test-build', 'runner', 'hub', 'ignore-scripts', 'inventory-lists', 'inventory', 'ci']
/** The events whose run may skip on a proof. */
export const REUSE_EVENTS = ['merge_group', 'push', 'workflow_dispatch']
const PROVING_EVENTS = ['pull_request', 'push', 'workflow_dispatch']
/** How many recorded runs of one tree are checked, the newest first. */
const CANDIDATES = 10
const SHA = /^[0-9a-f]{40}$/
export const OIDC_ISSUER = 'https://token.actions.githubusercontent.com'
export const OIDC_AUDIENCE = 'ci-proof'
/** The proof job's step that carries the proving run's test ids: it succeeds only on a proven run (the scorecard reads it). */
export const CARRY_STEP = "Carry the proving run's test ids"
/** The job that makes a run's test-ids artifact: its pass means the run listed its own ids. */
export const LIST_JOB = 'inventory'

export const artifactName = tree => `ci-proof-${tree}`

/** Why `jobs` (a run's latest attempt) isn't a whole-suite pass, or null when it is. */
export function notFull(jobs) {
  for (const name of FULL_JOBS) {
    const mine = jobs.filter(j => j.name === name || j.name.startsWith(`${name} (`))
    if (!mine.length) return `it has no ${name} job`
    const bad = mine.find(j => j.conclusion !== 'success')
    if (bad) return `its ${bad.name} job is ${bad.conclusion ?? bad.status}`
  }
  return null
}

/** This checkout's tree and the inventory's base commit for this event (ci.yml's inventory-lists job compares with it). */
export function underTest(event, mqBase, git) {
  const head = git.rev('HEAD')
  let base
  if (event === 'pull_request') base = git.rev('HEAD^1')
  else if (event === 'merge_group') base = mqBase
  else base = git.mergeBase('origin/main', 'HEAD')
  if (!SHA.test(base ?? '') || !git.has(base)) throw new Error(`no base commit for this ${event} run (got '${base}')`)
  return { head, tree: git.tree(head), base, baseTree: git.tree(base) }
}

const b64url = part => Buffer.from(part, 'base64url')

/** The claims of `token` once its RS256 signature checks out against `jwks` (GitHub's keys); throws otherwise. */
export function oidcClaims(token, jwks) {
  const parts = String(token ?? '').trim().split('.')
  if (parts.length !== 3) throw new Error('its record has no OIDC token')
  const header = JSON.parse(b64url(parts[0]))
  if (header.alg !== 'RS256') throw new Error(`its OIDC token is signed with ${header.alg}, not RS256`)
  const jwk = jwks.keys?.find(k => k.kid === header.kid && k.kty === 'RSA')
  if (!jwk) throw new Error(`its OIDC token's key ${header.kid} isn't one of GitHub's`)
  const key = createPublicKey({ key: jwk, format: 'jwk' })
  if (!verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, b64url(parts[2]))) throw new Error("its OIDC token's signature doesn't check out")
  return JSON.parse(b64url(parts[1]))
}

/** Why a PR run's verified claims don't vouch for run `run` of `repo`, or null when they do. */
export function claimsRefusal(c, run, repo) {
  if (c.iss !== OIDC_ISSUER) return `its OIDC token was issued by ${c.iss}`
  if (c.aud !== OIDC_AUDIENCE) return `its OIDC token is for ${c.aud}, not ${OIDC_AUDIENCE}`
  if (c.repository !== repo) return `its OIDC token is for ${c.repository}`
  if (String(c.run_id) !== String(run.id)) return `its OIDC token is run ${c.run_id}'s`
  if (c.event_name !== 'pull_request') return `its OIDC token is a ${c.event_name} run's`
  if (!String(c.workflow_ref ?? '').startsWith(`${repo}/${WORKFLOW}@`)) return `its OIDC token is ${c.workflow_ref}'s`
  if (!SHA.test(c.sha ?? '')) return `its OIDC token names no commit (sha '${c.sha}')`
  return null
}

/** What a PR run checked out, from the token GitHub signed for it: the merge commit's tree and base, and the PR's target. */
async function testedByPr(run, tree, { repo, read, readRecord, jwks }) {
  const { token } = await readRecord(run.id, tree)
  const claims = oidcClaims(token, await jwks())
  const no = claimsRefusal(claims, run, repo)
  if (no) throw new Error(no)
  const merge = await read(`git/commits/${claims.sha}`)
  const parents = (merge.parents ?? []).map(p => p.sha)
  if (parents.length !== 2 || parents[1] !== run.head_sha) throw new Error(`the commit it checked out, ${claims.sha}, isn't a merge of its head ${run.head_sha} (parents ${parents.join(', ')})`)
  return { tree: merge.tree.sha, base: parents[0], target: claims.base_ref }
}

/** The tree a candidate run tested and its base commit, from GitHub's records of the run and from git. */
async function tested(run, want, deps) {
  const { git } = deps
  if (!git.has(run.head_sha)) throw new Error(`its head ${run.head_sha} isn't in this checkout`)
  if (run.event !== 'pull_request') return { tree: git.tree(run.head_sha), base: git.mergeBase('origin/main', run.head_sha) }
  const { tree, base, target } = await testedByPr(run, want.tree, deps)
  if (target !== 'main') throw new Error(`its OIDC token says the PR targets ${target}, not main`)
  if (!git.has(base) || !git.isAncestor(base, 'origin/main')) throw new Error(`its merge commit's base ${base} isn't on main here`)
  return { tree, base }
}

/** Why `run` isn't a run of ci.yml from this repository's own code, or null when it is. */
function notOurs(run, repo) {
  if (run.path !== WORKFLOW) return `it's a run of ${run.path}`
  const from = run.head_repository?.full_name
  if (run.repository?.full_name !== repo || from !== repo) return `its code came from ${from ?? 'an unknown repository'}`
  return null
}

/** Why `run` hasn't passed (its latest attempt), or null when it has. */
const notPassed = run => (run.status === 'completed' && run.conclusion === 'success' ? null : `it's ${run.status}${run.conclusion ? `, ${run.conclusion}` : ''}`)

/** `run`'s unexpired test-ids artifacts. */
const testIds = async (run, read) => (await read(`actions/runs/${run.id}/artifacts?name=test-ids&per_page=10`)).artifacts.filter(a => a.name === 'test-ids' && !a.expired)

/**
 * Why `run`'s test-ids can't be read as the whole list of the tree it tested, or null when it can. One rule: the run made
 * the list itself, on a first attempt that passed. Then every unit shard and list behind it passed, and no other
 * attempt's artifact was there for its inventory job to read.
 * Never a re-run: artifacts of one name are picked by highest id, which doesn't follow time, so its list can be a failed
 * attempt's, or one built from a failed attempt's unit shard.
 * Never a proven run: its list is carried from the run that proved it, and that run may have been re-run.
 */
export async function listRefusal(run, read) {
  const no = notPassed(run)
  if (no) return no
  if (run.run_attempt !== 1) return `it's on attempt ${run.run_attempt}, and a re-run's test ids can mix two attempts`
  const ids = await testIds(run, read)
  if (ids.length !== 1) return `it has ${ids.length || 'no'} unexpired test-ids artifact${ids.length > 1 ? 's' : ''}`
  const own = (await read(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`)).jobs.some(j => j.name === LIST_JOB && j.conclusion === 'success')
  return own ? null : `its ${LIST_JOB} job didn't pass, so its test ids are another run's (a proven run carries its proof's)`
}

/** `what()`, or the reason it can't be worked out as a refusal (`{ no }`). */
async function orRefuse(what) {
  try {
    return await what()
  } catch (e) {
    // A stall ends the whole lookup (one warned miss): trying the next candidate could run past the job's time limit.
    if (e.name === 'TimeoutError' || e.code === 'ETIMEDOUT') throw e
    return { no: `what it tested can't be worked out: ${e.message}` }
  }
}

/** Why GitHub's record of a run (`run`) doesn't prove `want` ({ tree, baseTree }) for an `event` run, or null when it does. */
async function refusal(run, event, want, deps) {
  const { repo, read, git } = deps
  const no = notOurs(run, repo) ?? notPassed(run)
  if (no) return no
  if (!PROVING_EVENTS.includes(run.event)) return `a ${run.event} run is never a proof`
  if (run.event === 'push' && event !== 'push') return `a push run's visual job passes on changed screenshots, so it proves only another push`
  const short = notFull((await read(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`)).jobs)
  if (short) return short
  if (!(await testIds(run, read)).length) return 'it has no unexpired test-ids artifact'
  const t = await orRefuse(() => tested(run, want, deps))
  if (t.no) return t.no
  if (t.tree !== want.tree) return `it tested tree ${t.tree}`
  const baseTree = git.tree(t.base)
  if (baseTree !== want.baseTree) return `its base ${t.base} has tree ${baseTree}, this run's base tree is ${want.baseTree}`
  return null
}

/** The runs that recorded a pass on `tree`, the newest first. A pointer each: the caller checks the run itself. */
async function recorded(tree, read) {
  const name = artifactName(tree)
  const listed = (await read(`actions/artifacts?name=${name}&per_page=100`)).artifacts
  // A fork's PR run stores its artifacts here too: leave them out before taking candidates (past the first 100 listed
  // they aren't seen at all, and a tree a fork floods is a miss: everything runs).
  return [...new Set(listed.filter(a => a.name === name && !a.expired && a.workflow_run?.head_repository_id === a.workflow_run?.repository_id).map(a => a.workflow_run.id))]
    .sort((a, b) => b - a)
    .slice(0, CANDIDATES)
}

/** `{ run, why, warn }`: the run that proves this tree and base tree (null: run everything) and the reason, for the log. */
export async function decide(event, want, deps, { full = false } = {}) {
  if (!REUSE_EVENTS.includes(event)) return { run: null, why: `a ${event} run never skips on a proof` }
  if (full) return { run: null, why: 'this dispatch asked for a full run' }
  try {
    const ids = await recorded(want.tree, deps.read)
    if (!ids.length) return { run: null, why: `no run has recorded a pass on tree ${want.tree}` }
    const refused = []
    for (const id of ids) {
      const run = await deps.read(`actions/runs/${id}`)
      const why = await refusal(run, event, want, deps)
      if (!why) return { run, why: `${run.event} run ${id} (${run.html_url}) passed the whole suite on tree ${want.tree} with base tree ${want.baseTree}` }
      refused.push(`run ${id}: ${why}`)
    }
    return { run: null, why: `no recorded run proves tree ${want.tree} (${refused.join('; ')})` }
  } catch (e) {
    return { run: null, why: `the lookup failed (${e.message.replace(/\s+/g, ' ')})`, warn: true }
  }
}

/** The tree of `sha`, from the checkout when it has the commit, else GitHub's commit record (a queue commit may not be in a branch's history). */
async function commitTree(sha, deps) {
  if (deps.git.has(sha)) return deps.git.tree(sha)
  const commit = await deps.read(`git/commits/${sha}`)
  if (typeof commit?.tree?.sha !== 'string') throw new Error(`git/commits/${sha} has no tree`)
  return commit.tree.sha
}

/** Why run `run` didn't list the test ids of exactly `tree`, or null when it did. */
async function idsRefusal(run, tree, deps) {
  const foreign = notOurs(run, deps.repo)
  if (foreign) return foreign
  if (run.event !== 'pull_request' && run.event !== 'merge_group') return `it's a ${run.event} run (inventory-base.mjs looks those up by commit)`
  const short = await listRefusal(run, deps.read)
  if (short) return short
  if (run.event === 'merge_group') {
    // The queue commit is the tested tree itself; it is never read as a proof (PROVING_EVENTS excludes merge_group).
    const t = await orRefuse(async () => ({ tree: await commitTree(run.head_sha, deps) }))
    if (t.no) return t.no
    return t.tree === tree ? null : `it tested tree ${t.tree}`
  }
  const t = await orRefuse(() => testedByPr(run, tree, deps))
  if (t.no) return t.no
  return t.tree === tree ? null : `it tested tree ${t.tree}`
}

/** `{ run, why, warn }`: a passed PR or merge-queue run that tested exactly `tree` (the base's), so its test ids are that tree's (null: none). */
export async function idsRun(tree, deps) {
  try {
    const refused = []
    for (const id of await recorded(tree, deps.read)) {
      const run = await deps.read(`actions/runs/${id}`)
      const why = await idsRefusal(run, tree, deps)
      if (!why) return { run, why: `${run.event === 'merge_group' ? 'merge-queue' : 'pull_request'} run ${id} (${run.html_url}) tested exactly the base's tree ${tree}` }
      refused.push(`run ${id}: ${why}`)
    }
    return { run: null, why: refused.length ? `no run tested the base's tree ${tree} (${refused.join('; ')})` : `no run has recorded a pass on the base's tree ${tree}` }
  } catch (e) {
    return { run: null, why: `the lookup failed (${e.message.replace(/\s+/g, ' ')})`, warn: true }
  }
}

// A hung connection must end as a miss before the job's own time limit turns the queue red.
export const FETCH_MS = 20_000
const DOWNLOAD_MS = 60_000

function sh(cmd, args, cwd, timeout) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout }).trim()
}

/** git, read-only, in the checkout at `cwd`. Nothing is fetched: a commit the checkout lacks is refused. */
export const gitAt = cwd => ({
  has: sha => spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd }).status === 0,
  rev: ref => sh('git', ['rev-parse', '--verify', `${ref}^{commit}`], cwd),
  tree: ref => sh('git', ['rev-parse', '--verify', `${ref}^{tree}`], cwd),
  mergeBase: (a, b) => sh('git', ['merge-base', a, b], cwd),
  isAncestor(a, b) {
    const { status } = spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd })
    if (status === 0 || status === 1) return status === 0
    throw new Error(`git merge-base --is-ancestor ${a} ${b} exited ${status}`)
  },
})

const read = route => api(route, { token: process.env.GH_TOKEN, signal: AbortSignal.timeout(FETCH_MS) })

/**
 * The proof job's answers for this run, as $GITHUB_OUTPUT lines (the header lists them); each decision is logged.
 * Throws only when it can't say what this run tests.
 */
export async function answers({ event, mqBase, sha, full = false }, deps, log = console.log) {
  const t = underTest(event, mqBase, deps.git)
  if (t.head !== sha) throw new Error(`the checkout is at ${t.head}, not this run's commit ${sha}`)
  log(`This ${event} run tests tree ${t.tree} (commit ${t.head}) against base ${t.base} (tree ${t.baseTree}).`)
  const { run, why, warn } = await decide(event, { tree: t.tree, baseTree: t.baseTree }, deps, { full })
  // `why` can quote bytes from another run's record (an unverified token header): one line, so it can't start a workflow
  // command, and no `##[` (the runner finds that legacy form anywhere in a line).
  const oneLine = s => s.replace(/\s+/g, ' ').replaceAll('##[', '## [')
  log(run ? `Proven: ${oneLine(why)}. The app's jobs skip.` : `${warn ? '::warning::' : ''}Not proven, so everything runs: ${oneLine(why)}.`)
  const out = [`tree=${t.tree}`, `base=${t.base}`, `proven=${run ? 'true' : 'false'}`, `run=${run?.id ?? ''}`, `run_url=${run?.html_url ?? ''}`]
  if (!run) {
    // The base's tree, never this run's own: a run that tested this tree lists the tests this change keeps, and read as
    // the base's list it would hide every test the change deletes.
    const ids = await idsRun(t.baseTree, deps)
    log(`${ids.warn ? '::warning::' : ''}The base's test ids from an earlier run: ${ids.run ? 'yes' : 'no'}, ${oneLine(ids.why)}.`)
    out.push(`ids_run=${ids.run?.id ?? ''}`)
  }
  return out.map(line => `${line}\n`).join('')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { EVENT: event, MQ_BASE: mqBase, FULL, GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_OUTPUT: out } = process.env
  const readRecord = async (id, tree) => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-proof-'))
    sh('gh', ['run', 'download', String(id), '-R', repo, '-n', artifactName(tree), '-D', dir], undefined, DOWNLOAD_MS)
    return { token: readFileSync(join(dir, 'oidc.jwt'), 'utf8') }
  }
  const jwks = async () => {
    const res = await fetch(`${OIDC_ISSUER}/.well-known/jwks`, { signal: AbortSignal.timeout(FETCH_MS) })
    if (!res.ok) throw new Error(`GET ${OIDC_ISSUER}/.well-known/jwks: ${res.status}`)
    return res.json()
  }
  appendFileSync(out, await answers({ event, mqBase, sha, full: FULL === 'true' }, { repo, read, git: gitAt(process.cwd()), readRecord, jwks }))
}
