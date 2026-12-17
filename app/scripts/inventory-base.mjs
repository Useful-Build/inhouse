// Where ci.yml's inventory-lists job gets the base's test ids: from a run that already tested that exact commit, or
// here. A passed run whose head is the base has the base's ids in its test-ids artifact (head/). Two kinds of run check
// out exactly their head: a merge_group run (main only moves through the merge queue, and the queue puts on main the
// commit its group tested) and a push run (a fleet branch's tip, the base of every PR into that fleet). A pull_request
// run tests a merge commit, not its head, so it never counts. Reusing the ids saves about 8 minutes of the job.
// Collected here instead when:
//   - this change edits what decides the ids (COLLECTOR): ids listed by the base's copy could differ from what this
//     head's copy lists at the base; or ci.yml, which sets the jobs' environment (a test only listed under a new env var
//     would be missing from the reused ids);
//   - no passed run of the base is found (a group behind another, whose base is the entry ahead still in the queue; a
//     fleet tip whose push run failed, was cancelled or hasn't finished; a base older than the artifact's 7 days), or
//     none has its test-ids artifact (a push run that skipped its jobs because a ready PR covers it has none);
//   - the API can't be read.
// Prints which path runs and why (a warning when it collects here), and writes `run=<id>` (reuse) or `run=` (collect here) to $GITHUB_OUTPUT.
// Usage, from app/: node scripts/inventory-base.mjs <base sha>
// Env: GITHUB_REPOSITORY, GITHUB_TOKEN (actions: read), GITHUB_API_URL, GITHUB_OUTPUT.
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** The scripts that decide which ids a checkout collects or its run reports, relative to app/. */
export const COLLECTOR = ['scripts/test-ids.mjs', 'scripts/vitest-collect.mjs', 'scripts/test-inventory.mjs', 'scripts/test-inventory-vitest-reporter.mjs']
/** COLLECTOR plus the workflow that runs it: a change to either collects the base here. */
export const WATCHED = [...COLLECTOR, '../.github/workflows/ci.yml']

/** The passed ci.yml runs that checked out exactly `base`, the newest first. */
export function sourceRuns(runs, base) {
  const ok = runs.filter(r => r.head_sha === base && (r.event === 'merge_group' || r.event === 'push') && r.conclusion === 'success' && r.path === '.github/workflows/ci.yml')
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
export async function decide(base, { read = api, collectorDiffers } = {}) {
  if (collectorDiffers) return { run: null, why: `this change edits the collector or the workflow (${WATCHED.join(', ')}), so the base is listed with this head's copy` }
  try {
    const passed = sourceRuns((await read(`actions/workflows/ci.yml/runs?head_sha=${base}&status=success&per_page=100`)).workflow_runs, base)
    if (!passed.length) return { run: null, why: `no passed merge_group or push run of ${base.slice(0, 12)} (a group behind another, a fleet tip whose run hasn't passed, or a base older than 7 days)` }
    for (const run of passed) {
      const artifacts = (await read(`actions/runs/${run.id}/artifacts?name=test-ids&per_page=10`)).artifacts
      if (idsArtifact(artifacts)) return { run, why: `${run.event} run ${run.id} (${run.html_url}) has them at ${base.slice(0, 12)}` }
    }
    return { run: null, why: `no unexpired test-ids artifact in run ${passed.map(r => r.id).join(', ')}` }
  } catch (e) {
    return { run: null, why: `the lookup failed (${e.message.replace(/\s+/g, ' ')})` }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.argv[2]
  if (!/^[0-9a-f]{40}$/.test(base ?? '')) throw new Error(`Usage: node scripts/inventory-base.mjs <base sha> (got '${base}')`)
  const diff = spawnSync('git', ['diff', '--quiet', base, 'HEAD', '--', ...WATCHED], { stdio: 'inherit' })
  if (diff.status !== 0 && diff.status !== 1) throw new Error(`git diff exited ${diff.status ?? diff.signal}`)
  const { run, why } = await decide(base, { collectorDiffers: diff.status === 1 })
  console.log(run ? `Base ids: reused. ${why}.` : `::warning::Base ids: collected here (about 8 more minutes), because ${why}.`)
  appendFileSync(process.env.GITHUB_OUTPUT, `run=${run?.id ?? ''}\n`)
}
