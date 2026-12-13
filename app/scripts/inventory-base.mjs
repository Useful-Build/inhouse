// Where ci.yml's inventory job gets the base's test ids (2026-12-13): from the run that already
// collected them, or here. Main only moves through the merge queue, and the queue puts on main the exact commit its
// group's ci run tested, so the passed merge_group run whose head is the base has the base's ids in its test-ids
// artifact (head/). Reusing them saves the base half of the job (about 8 of its 14 minutes on 2026-12-06 to 12-12).
// Collected here instead, as before, when:
//   - this change edits the collector (COLLECTOR): ids listed by the base's copy could differ from what this head's
//     copy lists at the base; or ci.yml, which sets the job's environment (a test only listed under a new env var
//     would be missing from the reused ids);
//   - no passed merge_group run of the base is found (a group behind another, whose base is the entry ahead still in
//     the queue; a base older than the artifact's 7 days), or its test-ids artifact is gone;
//   - the API can't be read (a warning names the error).
// Prints which path runs and why, and writes `run=<id>` (reuse) or `run=` (collect here) to $GITHUB_OUTPUT.
// Usage, from app/: node scripts/inventory-base.mjs <base sha>
// Env: GITHUB_REPOSITORY, GITHUB_TOKEN (actions: read), GITHUB_API_URL, GITHUB_OUTPUT.
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** The scripts that decide which ids a checkout collects, relative to app/. */
export const COLLECTOR = ['scripts/test-ids.mjs', 'scripts/vitest-collect.mjs', 'scripts/test-inventory.mjs']
/** COLLECTOR plus the workflow that runs it: a change to either collects the base here. */
export const WATCHED = [...COLLECTOR, '../.github/workflows/ci.yml']

/** The passed ci.yml merge_group run of `base`, the newest if it was re-run, or null. */
export function sourceRun(runs, base) {
  const ok = runs.filter(r => r.head_sha === base && r.event === 'merge_group' && r.conclusion === 'success' && r.path === '.github/workflows/ci.yml')
  return ok.sort((a, b) => b.id - a.id)[0] ?? null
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
    const runs = (await read(`actions/workflows/ci.yml/runs?head_sha=${base}&event=merge_group&status=success&per_page=20`)).workflow_runs
    const run = sourceRun(runs, base)
    if (!run) return { run: null, why: `no passed merge_group run of ${base.slice(0, 12)} (a group behind another, or a base older than 7 days)` }
    const artifacts = (await read(`actions/runs/${run.id}/artifacts?name=test-ids&per_page=10`)).artifacts
    if (!idsArtifact(artifacts)) return { run: null, why: `run ${run.id} has no unexpired test-ids artifact` }
    return { run, why: `run ${run.id} (${run.html_url}) collected them at ${base.slice(0, 12)}` }
  } catch (e) {
    const msg = e.message.replace(/\s+/g, ' ')
    console.log(`::warning::The inventory couldn't look up the base's ids, so it collects them here: ${msg}`)
    return { run: null, why: `the lookup failed (${msg})` }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.argv[2]
  if (!/^[0-9a-f]{40}$/.test(base ?? '')) throw new Error(`Usage: node scripts/inventory-base.mjs <base sha> (got '${base}')`)
  const diff = spawnSync('git', ['diff', '--quiet', base, 'HEAD', '--', ...WATCHED], { stdio: 'inherit' })
  if (diff.status !== 0 && diff.status !== 1) throw new Error(`git diff exited ${diff.status ?? diff.signal}`)
  const { run, why } = await decide(base, { collectorDiffers: diff.status === 1 })
  console.log(run ? `Base ids: reused. ${why}.` : `Base ids: collected here, because ${why}.`)
  appendFileSync(process.env.GITHUB_OUTPUT, `run=${run?.id ?? ''}\n`)
}
