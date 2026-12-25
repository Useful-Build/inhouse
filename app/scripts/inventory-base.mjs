// Where ci.yml's inventory-lists job gets the base's test ids: from a run that already tested that exact commit, or
// here. A run whose head is the base has the base's ids in its test-ids artifact (head/). Two kinds of run check out
// exactly their head: a merge_group run (main only moves through the merge queue, and the queue puts on main the commit
// its group tested) and a push run (a fleet branch's tip, the base of every PR into that fleet). Such a run counts once
// it passed, or once the jobs that make the ids did (IDS_JOBS, in its latest attempt): an e2e shard that failed, or one
// still going, changes no id. A pull_request run tests a merge commit, not its head, so it's never found here; the proof
// job looks for one whose merge commit has exactly the base's tree (ci-proof.mjs `idsRun`) and names it in IDS_RUN.
// Reusing the ids saves about 8 minutes of the job.
// Collected here instead when:
//   - this change edits what decides the ids (COLLECTOR): ids listed by the base's copy could differ from what this
//     head's copy lists at the base; or ci.yml, which sets the jobs' environment (a test only listed under a new env var
//     would be missing from the reused ids);
//   - no run has the base's ids: its own run hasn't listed them yet (a group behind another in the queue), was
//     cancelled first (a fleet tip a newer merge replaced) or skipped its jobs (docs-only, or a push a ready PR covers),
//     and no PR run tested the same tree; or the artifact's 7 days are over;
//   - the API can't be read.
// Prints which path runs and why (a warning when it collects here), and writes `run=<id>` (reuse) or `run=` (collect here) to $GITHUB_OUTPUT.
// Usage, from app/: node scripts/inventory-base.mjs <base sha>
// Env: IDS_RUN (the proof job's ids_run, or empty), GITHUB_REPOSITORY, GITHUB_TOKEN (actions: read), GITHUB_API_URL, GITHUB_OUTPUT.
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { IDS_JOBS, WORKFLOW, notFull } from './ci-proof.mjs'

/** The scripts that decide which ids a checkout collects or its run reports, relative to app/. */
export const COLLECTOR = ['scripts/test-ids.mjs', 'scripts/vitest-collect.mjs', 'scripts/test-inventory.mjs', 'scripts/test-inventory-vitest-reporter.mjs']
/** COLLECTOR plus the workflow that runs it: a change to either collects the base here. */
export const WATCHED = [...COLLECTOR, '../.github/workflows/ci.yml']

/** The ci.yml runs that checked out exactly `base`, the newest first. */
export function sourceRuns(runs, base) {
  const ok = runs.filter(r => r.head_sha === base && (r.event === 'merge_group' || r.event === 'push') && r.path === WORKFLOW)
  return ok.sort((a, b) => b.id - a.id)
}

/** The run's unexpired test-ids artifact, or null. */
export const idsArtifact = artifacts => artifacts.find(a => a.name === 'test-ids' && !a.expired) ?? null

async function api(route) {
  const res = await fetch(`${process.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${process.env.GITHUB_REPOSITORY}/${route}`, {
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
  })
  if (!res.ok) throw new Error(`GET ${route}: ${res.status} ${(await res.text()).slice(0, 200)}`)
  return res.json()
}

/** `{ run, why }`: the run to take the base's ids from (null: collect them here) and the reason, for the log. */
export async function decide(base, { read = api, collectorDiffers, idsRun = '' } = {}) {
  if (collectorDiffers) return { run: null, why: `this change edits the collector or the workflow (${WATCHED.join(', ')}), so the base is listed with this head's copy` }
  try {
    const hasIds = async id => idsArtifact((await read(`actions/runs/${id}/artifacts?name=test-ids&per_page=10`)).artifacts) !== null
    const refused = []
    for (const run of sourceRuns((await read(`actions/workflows/ci.yml/runs?head_sha=${base}&per_page=100`)).workflow_runs, base)) {
      const short = run.conclusion === 'success' ? null : notFull((await read(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`)).jobs, IDS_JOBS)
      if (short) refused.push(`${run.event} run ${run.id} is ${run.conclusion ?? 'still going'}: ${short}`)
      else if (await hasIds(run.id)) return { run, why: `${run.event} run ${run.id} (${run.html_url}) has them at ${base.slice(0, 12)}` }
      else refused.push(`${run.event} run ${run.id} has no unexpired test-ids artifact`)
    }
    if (!refused.length) refused.push(`no merge_group or push run of ${base.slice(0, 12)}`)
    if (idsRun === '') refused.push('no PR run tested its tree')
    else if (await hasIds(idsRun)) return { run: { id: idsRun }, why: `pull_request run ${idsRun} tested exactly the tree of ${base.slice(0, 12)} (the proof job's log says how that was checked)` }
    else refused.push(`pull_request run ${idsRun} has no unexpired test-ids artifact`)
    return { run: null, why: refused.join('; ') }
  } catch (e) {
    return { run: null, why: `the lookup failed (${e.message.replace(/\s+/g, ' ')})` }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.argv[2]
  if (!/^[0-9a-f]{40}$/.test(base ?? '')) throw new Error(`Usage: node scripts/inventory-base.mjs <base sha> (got '${base}')`)
  const idsRun = process.env.IDS_RUN
  // Unset is a workflow that no longer passes the proof job's answer, not "no such run".
  if (!/^\d*$/.test(idsRun ?? 'unset')) throw new Error(`IDS_RUN must be a run id or empty (got '${idsRun}')`)
  const diff = spawnSync('git', ['diff', '--quiet', base, 'HEAD', '--', ...WATCHED], { stdio: 'inherit' })
  if (diff.status !== 0 && diff.status !== 1) throw new Error(`git diff exited ${diff.status ?? diff.signal}`)
  const { run, why } = await decide(base, { collectorDiffers: diff.status === 1, idsRun })
  console.log(run ? `Base ids: reused. ${why}.` : `::warning::Base ids: collected here (about 8 more minutes), because ${why}.`)
  appendFileSync(process.env.GITHUB_OUTPUT, `run=${run?.id ?? ''}\n`)
}
