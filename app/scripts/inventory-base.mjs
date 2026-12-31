// Where ci.yml's inventory-lists job gets the base's test ids: from a run that already tested that exact commit, or
// here. A passed run whose head is the base has the base's ids in its test-ids artifact (head/). Two kinds of run check
// out exactly their head: a merge_group run (main only moves through the merge queue, and the queue puts on main the
// commit its group tested) and a push run (a fleet branch's tip, the base of every PR into that fleet). A pull_request
// run tests a merge commit, not its head, so it's never found here; the proof job looks for one whose merge commit has
// exactly the base's tree (ci-proof.mjs `idsRun`) and names it in IDS_RUN. Either way the list must be one the run made
// itself, on a first attempt that passed (ci-proof.mjs `listRefusal`).
// A group behind another in the queue has a base whose own run is still going. Loading app/'s unit test files is nearly
// all of the time a base's list takes (about 13 of 14 minutes), and that run reports those ids as soon as its unit shards
// pass. So this waits for them, and the job lists only the base's other suites itself: WAIT_MS at most for every shard
// to get a machine, then for as long as they run (a shard is done in minutes, sooner than its ids are collected here).
// The ids are the base's whatever the rest of that run does: every unit job has to pass, on a first attempt
// (`unitState`). If the run fails later, the queue drops its entry and tests this one again on a new base.
// Collected here instead when:
//   - this change edits what decides the ids (COLLECTOR): ids listed by the base's copy could differ from what this
//     head's copy lists at the base; or ci.yml, which sets the jobs' environment (a test only listed under a new env var
//     would be missing from the reused ids);
//   - no run has the base's ids: its own run failed a unit shard, was slow to start them, was cancelled (a fleet tip a
//     newer merge replaced) or skipped its jobs (docs-only, a push a ready PR covers, or a run
//     proven by an earlier one, whose list it only carries), and no PR run tested the same tree; or the artifact's 7
//     days are over; or the run was re-run;
//   - the API can't be read.
// Prints which path runs and why (a warning when it collects here), and writes to $GITHUB_OUTPUT `run=<id>` (every id
// comes from that run's test-ids), `unit_run=<id>` (the unit suite's come from that run's unit-inventory-<n>), or both empty.
// Usage, from app/: node scripts/inventory-base.mjs <base sha>
// Env: IDS_RUN (the proof job's ids_run, or empty), GITHUB_REPOSITORY, GITHUB_TOKEN (actions: read), GITHUB_API_URL, GITHUB_OUTPUT.
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { FETCH_MS, WORKFLOW, listRefusal } from './ci-proof.mjs'
import { api } from './e2e-shards.mjs'

/** The scripts that decide which ids a checkout collects or its run reports, relative to app/. */
export const COLLECTOR = ['scripts/test-ids.mjs', 'scripts/vitest-collect.mjs', 'scripts/test-inventory.mjs', 'scripts/test-inventory-vitest-reporter.mjs']
/** COLLECTOR plus the workflow that runs it: a change to either collects the base here. */
export const WATCHED = [...COLLECTOR, '../.github/workflows/ci.yml']

/** The passed ci.yml runs that checked out exactly `base`, the newest first. */
export function sourceRuns(runs, base) {
  const ok = runs.filter(r => r.head_sha === base && (r.event === 'merge_group' || r.event === 'push') && r.conclusion === 'success' && r.path === WORKFLOW)
  return ok.sort((a, b) => b.id - a.id)
}

/**
 * How long to wait for every unit shard of the run ahead to get a machine, and how often to look. How long that takes
 * depends on how busy the runners are, and nothing says how much longer it will be: past this, collecting here is the
 * safer bet.
 */
export const WAIT_MS = 8 * 60_000
/**
 * How long shards that all have a machine may still run: ci.yml's limit for a unit job. They are done in 3 to 8 minutes,
 * and collecting their ids here takes about 14, so giving up on them at WAIT_MS cost more than it saved every time.
 */
export const RUNNING_MS = 15 * 60_000
const POLL_MS = 15_000

/**
 * Whether `run`'s unit shards have reported every unit id: `{ ready: <how many shards> }`, `{ no: why }` (they never
 * will), `{ running: true }` (every one has a machine, or has passed) or `{}` (some are still waiting for one).
 */
export function unitState(run, jobs) {
  if (run.run_attempt !== 1) return { no: `it's on attempt ${run.run_attempt}, and a re-run's unit ids can mix two attempts` }
  const unit = jobs.filter(j => j.name === 'unit' || j.name.startsWith('unit ('))
  const bad = unit.find(j => j.status === 'completed' && j.conclusion !== 'success')
  if (bad) return { no: `its ${bad.name} job is ${bad.conclusion}` }
  // `unit (3/8)`: the name says how many there are, so a list that's missing one isn't read as all of them.
  const total = Number(unit[0]?.name.match(/^unit \(\d+\/(\d+)\)$/)?.[1])
  if (unit.length === total && unit.every(j => j.conclusion === 'success')) return { ready: total }
  if (run.status === 'completed') return { no: `it ended with ${unit.length} unit jobs` }
  return unit.length === total && unit.every(j => j.status === 'in_progress' || j.conclusion === 'success') ? { running: true } : {}
}

/** `{ run, why }`: the queue run of `base` whose unit shards all passed, waiting for them if they're still going. */
async function unitRun(base, { read, wait, now }) {
  const runs = (await read(`actions/workflows/ci.yml/runs?head_sha=${base}&event=merge_group&per_page=100`)).workflow_runs
  let run = runs.filter(r => r.head_sha === base && r.event === 'merge_group' && r.path === WORKFLOW).sort((a, b) => b.id - a.id)[0]
  if (!run) return { run: null, why: 'no queue run is testing it' }
  for (const end = now() + WAIT_MS; ; run = await read(`actions/runs/${run.id}`)) {
    const { ready, no, running } = unitState(run, (await read(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`)).jobs)
    if (ready) {
      const kept = (await read(`actions/runs/${run.id}/artifacts?per_page=100`)).artifacts.filter(a => /^unit-inventory-\d+$/.test(a.name) && !a.expired)
      if (kept.length !== ready) return { run: null, why: `merge_group run ${run.id} has ${kept.length} of its ${ready} unit-inventory artifacts` }
      return { run, why: `the unit shards of merge_group run ${run.id} (${run.html_url}) passed at ${base.slice(0, 12)}` }
    }
    if (no) return { run: null, why: `unit ids of merge_group run ${run.id}: ${no}` }
    if (!running && now() >= end) return { run: null, why: `the unit shards of merge_group run ${run.id} hadn't all got a machine after ${WAIT_MS / 60_000} minutes` }
    if (now() >= end + RUNNING_MS) return { run: null, why: `the unit shards of merge_group run ${run.id} were still running after ${(WAIT_MS + RUNNING_MS) / 60_000} minutes` }
    await wait(POLL_MS)
  }
}

const readApi = route => api(route, { signal: AbortSignal.timeout(FETCH_MS) })

/**
 * `{ run, unitRun, why }`: the run to take all the base's ids from, else the one to take its unit ids from (neither:
 * collect them here), and the reason, for the log.
 */
export async function decide(base, { read = readApi, collectorDiffers, idsRun = '', wait = sleep, now = Date.now } = {}) {
  if (collectorDiffers) return { run: null, why: `this change edits the collector or the workflow (${WATCHED.join(', ')}), so the base is listed with this head's copy` }
  try {
    const passed = sourceRuns((await read(`actions/workflows/ci.yml/runs?head_sha=${base}&status=success&per_page=100`)).workflow_runs, base)
    const refused = passed.length ? [] : [`no passed merge_group or push run of ${base.slice(0, 12)}`]
    for (const run of passed) {
      const no = await listRefusal(run, read)
      if (!no) return { run, why: `${run.event} run ${run.id} (${run.html_url}) has them at ${base.slice(0, 12)}` }
      refused.push(`${run.event} run ${run.id}: ${no}`)
    }
    if (idsRun === '') refused.push('no PR run tested its tree')
    else {
      // Read again: minutes after the proof job's check, a re-run may have started.
      const no = await listRefusal(await read(`actions/runs/${idsRun}`), read)
      if (!no) return { run: { id: idsRun }, why: `pull_request run ${idsRun} tested exactly the tree of ${base.slice(0, 12)} (the proof job's log says how that was checked)` }
      refused.push(`pull_request run ${idsRun}: ${no}`)
    }
    const unit = await unitRun(base, { read, wait, now })
    if (unit.run) return { run: null, unitRun: unit.run, why: unit.why }
    refused.push(unit.why)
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
  const { run, unitRun: unit, why } = await decide(base, { collectorDiffers: diff.status === 1, idsRun })
  if (run) console.log(`Base ids: reused. ${why}.`)
  else if (unit) console.log(`Base ids: the unit suite's reused, the others listed here. ${why}.`)
  else console.log(`::warning::Base ids: collected here (about 14 more minutes), because ${why}.`)
  appendFileSync(process.env.GITHUB_OUTPUT, `run=${run?.id ?? ''}\nunit_run=${unit?.id ?? ''}\n`)
}
