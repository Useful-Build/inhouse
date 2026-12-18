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
//     covered or proven run skipped them), and it has the test-ids artifact later runs read as their base's ids;
//   - what it tested has this run's tree and base tree, worked out here:
//       push, workflow_dispatch: its head commit is what it checked out; its base is that commit's merge base with main.
//       pull_request: it checked out GitHub's merge of its head (GitHub's record) into main at the time. That main
//         commit is the one value taken from the run's own record, and it must be on main: this script merges it
//         with the head itself, so the tree compared is computed here, never read.
//   A push run proves only another push: on a push to fleet/** the visual job passes when only screenshots changed,
//   which a queue group, a PR into main and a dispatch fail on. A fleet PR's run is never a proof: it skips visual, and
//   its base isn't on main.
//   A merge_group run is never a proof: the queue's own groups are what this saves, and its base sits only in a
//   branch name. A run is never its own proof: it isn't completed while this job runs.
// The runner image steps: a proven queue group doesn't build the image, though the queue's own run always does. A
// proving run skipped them only when its change reaches none of the image's inputs, so this tree's inputs are its base
// tree's, which main's runs (or this proof's own base) already built and probed; nightly.yml probes main's image each
// night either way. What reuse gives up is the queue's backstop for an input the derivation misses.
// Every event may be proven by a PR run, but only REUSE_EVENTS may skip on one: a PR run's e2e shard builds its preview.
//
// Writes tree=, base= (the inventory's base commit), proven=true|false, run= and run_url= to $GITHUB_OUTPUT. Fails
// only when it can't say what this run tests; a lookup that fails is a miss with a ::warning::.
// Usage, from the repository root: node app/scripts/ci-proof.mjs
// Env: EVENT, MQ_BASE (merge_group), GH_TOKEN (actions: read), GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_API_URL,
// GITHUB_OUTPUT.
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const WORKFLOW = '.github/workflows/ci.yml'
/** The jobs a whole-suite run runs, by display name (a matrix job is `<name> (<leg>)`). */
export const FULL_JOBS = ['e2e timings', 'e2e', 'visual', 'unit', 'test-build', 'runner', 'hub', 'ignore-scripts', 'inventory-lists', 'inventory', 'ci']
/** The events whose run may skip on a proof. */
export const REUSE_EVENTS = ['merge_group', 'push', 'workflow_dispatch']
const PROVING_EVENTS = ['pull_request', 'push', 'workflow_dispatch']
/** How many recorded runs of one tree are checked, the newest first. */
const CANDIDATES = 10
const SHA = /^[0-9a-f]{40}$/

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

/** The tree a candidate run tested and its base commit, from GitHub's record of the run and from git. */
async function tested(run, { git, readRecord }) {
  if (!git.has(run.head_sha)) throw new Error(`its head ${run.head_sha} isn't in this checkout`)
  if (run.event !== 'pull_request') return { tree: git.tree(run.head_sha), base: git.mergeBase('origin/main', run.head_sha) }
  const { base } = await readRecord(run.id)
  if (!SHA.test(base ?? '') || !git.has(base)) throw new Error(`its recorded base '${base}' isn't a commit in this checkout`)
  if (!git.isAncestor(base, 'origin/main')) throw new Error(`its recorded base ${base} isn't on main`)
  return { tree: git.mergeTree(base, run.head_sha), base }
}

/** Why GitHub's record of a run (`run`) doesn't prove `want` ({ tree, baseTree }) for an `event` run, or null when it does. */
async function refusal(run, event, want, { repo, read, git, readRecord }) {
  const { id } = run
  if (run.path !== WORKFLOW) return `it's a run of ${run.path}`
  const from = run.head_repository?.full_name
  if (run.repository?.full_name !== repo || from !== repo) return `its code came from ${from ?? 'an unknown repository'}`
  if (run.status !== 'completed' || run.conclusion !== 'success') return `it's ${run.status}${run.conclusion ? `, ${run.conclusion}` : ''}`
  if (!PROVING_EVENTS.includes(run.event)) return `a ${run.event} run is never a proof`
  if (run.event === 'push' && event !== 'push') return `a push run's visual job passes on changed screenshots, so it proves only another push`
  const short = notFull((await read(`actions/runs/${id}/jobs?filter=latest&per_page=100`)).jobs)
  if (short) return short
  if (!(await read(`actions/runs/${id}/artifacts?name=test-ids&per_page=10`)).artifacts.some(a => a.name === 'test-ids' && !a.expired)) return 'it has no unexpired test-ids artifact'
  let t
  try {
    t = await tested(run, { git, readRecord })
  } catch (e) {
    return `what it tested can't be worked out: ${e.message}`
  }
  if (t.tree !== want.tree) return `it tested tree ${t.tree}`
  const baseTree = git.tree(t.base)
  if (baseTree !== want.baseTree) return `its base ${t.base} has tree ${baseTree}, this run's base tree is ${want.baseTree}`
  return null
}

/** `{ run, why, warn }`: the run that proves this tree and base tree (null: run everything) and the reason, for the log. */
export async function decide(event, want, deps) {
  if (!REUSE_EVENTS.includes(event)) return { run: null, why: `a ${event} run never skips on a proof` }
  try {
    const name = artifactName(want.tree)
    const listed = (await deps.read(`actions/artifacts?name=${name}&per_page=100`)).artifacts
    // A fork's PR run stores its artifacts here too: leave them out first, so they can't crowd out this repo's runs.
    const ids = [...new Set(listed.filter(a => a.name === name && !a.expired && a.workflow_run?.head_repository_id === a.workflow_run?.repository_id).map(a => a.workflow_run.id))]
      .sort((a, b) => b - a)
      .slice(0, CANDIDATES)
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

function sh(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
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
  // GitHub's test merge of a PR is merge-ort, as git merge-tree is; a conflict or any other answer is a refusal.
  mergeTree(a, b) {
    const r = spawnSync('git', ['merge-tree', '--write-tree', '--no-messages', a, b], { cwd, encoding: 'utf8' })
    if (r.status === 0) return r.stdout.trim().split('\n')[0]
    throw new Error(r.status === 1 ? `${a} and ${b} conflict` : `git merge-tree exited ${r.status}: ${r.stderr.trim()}`)
  },
})

async function api(route) {
  const res = await fetch(`${process.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${process.env.GITHUB_REPOSITORY}/${route}`, {
    headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
  })
  if (!res.ok) throw new Error(`GET ${route}: ${res.status} ${(await res.text()).slice(0, 200)}`)
  return res.json()
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { EVENT: event, MQ_BASE: mqBase, GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_OUTPUT: out } = process.env
  const git = gitAt(process.cwd())
  const t = underTest(event, mqBase, git)
  if (t.head !== sha) throw new Error(`the checkout is at ${t.head}, not this run's commit ${sha}`)
  console.log(`This ${event} run tests tree ${t.tree} (commit ${t.head}) against base ${t.base} (tree ${t.baseTree}).`)
  appendFileSync(out, `tree=${t.tree}\nbase=${t.base}\n`)
  const readRecord = async id => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-proof-'))
    sh('gh', ['run', 'download', String(id), '-R', repo, '-n', artifactName(t.tree), '-D', dir])
    return JSON.parse(readFileSync(join(dir, 'proof.json'), 'utf8'))
  }
  const { run, why, warn } = await decide(event, { tree: t.tree, baseTree: t.baseTree }, { repo, read: api, git, readRecord })
  console.log(run ? `Proven: ${why}. The app's jobs skip.` : `${warn ? '::warning::' : ''}Not proven, so everything runs: ${why}.`)
  appendFileSync(out, `proven=${run ? 'true' : 'false'}\nrun=${run?.id ?? ''}\nrun_url=${run?.html_url ?? ''}\n`)
}
