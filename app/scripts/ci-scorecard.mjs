#!/usr/bin/env node
// The CI scorecard and the flake ledger (codebase health round, CH-80 and CH-07). Read-only on GitHub except where the
// ledger is told to write issues. Every number comes from GitHub's own records of ci.yml runs (`gh api`), measured the
// way the round's baseline was (verify/audits, the Astra report's "What the runs actually cost"):
//   - push to green: the run's creation to the end of its `ci` job, for a successful run. GitHub has no record of the
//     push itself; the run is created seconds after it.
//   - job-minutes: the sum of every job's own duration (started to completed), before billing rounding.
//   - runner wait: a job's queue time (created to started). A run's wait is its longest job wait, since its `ci` can't
//     finish before that job starts.
//   - p50 and p90: nearest rank.
//   - a run's kind: full (every suite job ran; a ready PR into a fleet, which skips only visual, counts), fast (the
//     fast job ran: a draft PR), proven (an earlier run passed the whole suite on the same tree, so every suite job
//     skipped: the proof job carried its test ids), covered (a push to fleet/** whose ready PR into main is already
//     running the whole suite on this commit: the changes job's log says so), docs (every suite job skipped otherwise),
//     or other (cancelled before the suite jobs, or a layout this script doesn't know). A covered run is left out of
//     the runner wait figures, since it never waited for the suites.
//   - a failed merge-queue group: a merge_group run that concluded failure, over those that concluded success or failure.
//
// Commands (in app/, `gh` signed in; GITHUB_REPOSITORY or --repo names the repo):
//   scorecard --since <YYYY-MM-DD> --until <YYYY-MM-DD> [--json <file>] [--cache <dir>]
//       every ci.yml run created in the window (UTC days, both included), and the shadow selection's misses:
//       for each failed PR or merge-queue run whose unit, runner or e2e job failed, the selection its changes job printed
//       (app/scripts/shadow-select.mjs) against what failed. A miss is a failure in something the selector would have
//       skipped: a unit test of a skipped project, an eval harness test with evals skipped, the runner's image steps
//       with the image skipped, a Firefox or WebKit diagram test with the engines skipped.
//   ledger --since <YYYY-MM-DD> --until <YYYY-MM-DD> [--json <file>] [--cache <dir>] [--write-issues]
//       every failed merge-queue group in the window: its first failed job and step, the tests that failed (from the
//       failed jobs' logs) with the job's run seed (`Property seed <n> (replay: PROP_SEED=<n>)`, the one to replay with,
//       targeted.yml's prop_seed) and any property's own seed and path, and what happened next to its PR: requeued unchanged and
//       passed (a flake or infra, unless a person finds otherwise), changed before it passed (a real catch or a fix),
//       not passed yet, or unknown PR head (no run of the PR before the group). With --write-issues (the scheduled job
//       only), one open issue per test that failed in a group requeued unchanged, labelled `flake`; a second hit within
//       7 days adds `flake-due` and a comment naming the owner (the test's area) and the due date (that day: VERIFY.md
//       §4, a second flake is fixed the same day). A failure that printed a property's seed is a counterexample, a bug
//       until the seed replays green (VERIFY.md §4), never a flake: it files as `bug`, with its replay command.
//       A hit files only while it is news. It is skipped when its test is no longer on main (not among the ids the
//       newest passed merge-queue run collected, its test-ids artifact), when its issue was closed after the hit ran,
//       or when a commit other than the hit's own PR's changed the test's file on main after the hit ran (the test's
//       last fix): a window reaching back past a fix would otherwise file every old hit again for a test already
//       fixed, deleted or renamed. A test that is still flaky fails again and files then. Without --write-issues it
//       prints what it would file and skip.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { CARRY_STEP } from './ci-proof.mjs'
import { parseSelection } from './shadow-select.mjs'
import { normalTitle, toInventory } from './test-inventory.mjs'

class UsageError extends Error {}

// ---------------------------------------------------------------------------------------------------------------------
// Pure parts (tested in ci-scorecard.test.mjs).

const MIN = 60_000
const minutes = (a, b) => (Date.parse(b) - Date.parse(a)) / MIN

/** Nearest-rank percentile; undefined for no values. */
export function percentile(values, p) {
  if (!values.length) return undefined
  const sorted = [...values].sort((x, y) => x - y)
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]
}

// The suite jobs by name (a matrix job's name carries its leg or shard): every one runs on a full run. A draft PR's fast
// run skips e2e and test-build and runs unit beside the fast job, so a run with the fast job is a fast run whatever
// the suite jobs did (summarizeRun checks it first). hub, runner and ignore-scripts run on both.
const SUITE = [/^e2e \(\d\/\d\)$/, /^unit( \(.+\))?$/, /^test-build( \(.+\))?$/]
const isSuite = name => SUITE.some(re => re.test(name))
const ran = job => job.conclusion !== 'skipped' && job.started_at && job.completed_at

const proofCarried = jobs => (jobs.find(j => j.name === 'proof')?.steps ?? []).some(s => s.name === CARRY_STEP && s.conclusion === 'success')

/** Whether the changes job's log says a ready PR into main covers this push's tree. */
export const prCovers = log => /(?:^|\n)[^\n]*\bpr covers: true\b/.test(log)

/** One run in the scorecard's terms. `jobs` are the REST jobs of its latest attempt; `changesLog` is the changes job's log when read. */
export function summarizeRun(run, jobs, changesLog = '') {
  const byName = new Map(jobs.map(j => [j.name, j]))
  const suite = jobs.filter(j => isSuite(j.name))
  const fast = byName.get('fast')
  const proven = proofCarried(jobs)
  const suiteSkipped = suite.length > 0 && suite.every(j => j.conclusion === 'skipped')
  let kind = 'other'
  if (fast && ran(fast)) kind = 'fast'
  else if (proven && suiteSkipped) kind = 'proven'
  else if (suiteSkipped && run.event === 'push' && prCovers(changesLog)) kind = 'covered'
  else if (suiteSkipped) kind = 'docs'
  else if (suite.length && suite.every(ran)) kind = 'full'
  const ranJobs = jobs.filter(ran)
  const ci = byName.get('ci')
  const durations = ranJobs.map(j => ({ name: j.name, min: minutes(j.started_at, j.completed_at) }))
  const slowest = durations.filter(d => d.name !== 'ci').sort((a, b) => b.min - a.min)[0]
  // The unit suite's step, wherever it ran: inside e2e (4/4), in its own job or in shards (the longest one's, which the
  // run waits for).
  const unitSteps = ranJobs.flatMap(j => j.name === 'fast' ? [] : (j.steps ?? []).filter(s => /npm run test:unit/.test(s.name) && s.conclusion !== 'skipped' && s.started_at && s.completed_at))
  return {
    id: run.id,
    event: run.event,
    conclusion: run.conclusion,
    attempt: run.run_attempt,
    created: run.created_at,
    kind,
    green: run.conclusion === 'success' && ci && ran(ci) ? minutes(run.created_at, ci.completed_at) : undefined,
    jobMinutes: durations.reduce((s, d) => s + d.min, 0),
    wait: ranJobs.length ? Math.max(...ranJobs.map(j => minutes(j.created_at, j.started_at))) : undefined,
    slowest,
    unitStep: unitSteps.length ? Math.max(...unitSteps.map(s => minutes(s.started_at, s.completed_at))) : undefined,
    failedJob: firstFailed(jobs),
  }
}

/** The first job (by completion) that failed, and its first failed step. */
function firstFailed(jobs) {
  const failed = jobs.filter(j => j.conclusion === 'failure' && j.name !== 'ci').sort((a, b) => Date.parse(a.completed_at) - Date.parse(b.completed_at))[0]
  if (!failed) return undefined
  const step = (failed.steps ?? []).find(s => s.conclusion === 'failure')
  return { id: failed.id, name: failed.name, step: step?.name }
}

const round = x => (x === undefined ? undefined : Math.round(x * 10) / 10)

/** The scorecard of summarized runs (cancelled runs carry no jobs: `summarizeRun` isn't needed for them). */
export function scorecard(runs) {
  const events = {}
  for (const event of [...new Set(runs.map(r => r.event))].sort()) {
    const all = runs.filter(r => r.event === event)
    const done = all.filter(r => r.conclusion === 'success' || r.conclusion === 'failure')
    // Covered pushes skip every suite because their PR is already testing the same tree, so their short wait says nothing.
    const waited = done.filter(r => r.kind !== 'covered')
    const full = done.filter(r => r.kind === 'full')
    const greenFull = full.filter(r => r.green !== undefined)
    const fast = done.filter(r => r.kind === 'fast')
    const proven = done.filter(r => r.kind === 'proven')
    const greenProven = proven.filter(r => r.green !== undefined)
    const slow = full.map(r => r.slowest).filter(Boolean)
    const slowNames = Object.entries(slow.reduce((m, s) => ({ ...m, [s.name]: (m[s.name] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1])
    const unit = full.map(r => r.unitStep).filter(x => x !== undefined)
    events[event] = {
      runs: all.length,
      success: all.filter(r => r.conclusion === 'success').length,
      failure: all.filter(r => r.conclusion === 'failure').length,
      cancelled: all.filter(r => r.conclusion === 'cancelled').length,
      cancelledShare: all.length ? round((100 * all.filter(r => r.conclusion === 'cancelled').length) / all.length) : undefined,
      greenFullRuns: greenFull.length,
      greenP50: round(percentile(greenFull.map(r => r.green), 50)),
      greenP90: round(percentile(greenFull.map(r => r.green), 90)),
      waitP50: round(percentile(waited.map(r => r.wait).filter(x => x !== undefined), 50)),
      waitP90: round(percentile(waited.map(r => r.wait).filter(x => x !== undefined), 90)),
      jobMinutesFullP50: round(percentile(full.map(r => r.jobMinutes), 50)),
      fastRuns: fast.length,
      jobMinutesFastP50: round(percentile(fast.map(r => r.jobMinutes), 50)),
      provenRuns: proven.length,
      provenGreenP50: round(percentile(greenProven.map(r => r.green), 50)),
      slowestJobP50: round(percentile(slow.map(s => s.min), 50)),
      slowestJobMost: slowNames[0] ? `${slowNames[0][0]} (${slowNames[0][1]} of ${slow.length})` : undefined,
      unitStepP50: round(percentile(unit, 50)),
      unitStepP90: round(percentile(unit, 90)),
      failedGroupShare: event === 'merge_group' && done.length ? round((100 * done.filter(r => r.conclusion === 'failure').length) / done.length) : undefined,
    }
  }
  return events
}

// An ANSI colour code (ESC [ ... m), built so the source holds no control character. `gh run view --log-failed` prints the
// ESC as the two characters `^[`.
const ANSI = new RegExp(`(?:${String.fromCharCode(27)}|\\^\\[)\\[[0-9;]*m`, 'g')
// `gh run view --log-failed` lines: job, step and time before the text.
const logText = line => line.split('\t').at(-1).replace(/^\uFEFF/, '').replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').replace(ANSI, '')
const dropSeed = title => title.replace(/ \(with seed=-?\d+\)/g, '').trim()

/**
 * The failed tests in a failed job's log, in order, each once: Playwright's numbered failure list (`1) [api] ›
 * e2e/api/x.spec.ts:10:5 › title`), Vitest's FAIL lines (`FAIL |server| server/x.test.ts > d > title`) and the file
 * an unhandled error came from, with the fast-check seed and path the failure printed (`seed: -1, path: "1:2"`), if any,
 * and its job's run seed (`runSeed`, from the `Property seed <n> (replay: PROP_SEED=<n>)` line Vitest's config prints
 * first). The run seed replays the run (targeted.yml's prop_seed); the property's seed is the one build-support/prop-seed.ts
 * derived from it for that property, and replays nothing given as prop_seed.
 */
export function parseFailures(log) {
  const out = new Map()
  const runSeeds = new Map()
  let current
  for (const raw of log.split('\n')) {
    const line = logText(raw)
    const job = raw.includes('\t') ? raw.split('\t')[0] : ''
    const run = /Property seed (-?\d+) \(replay: PROP_SEED=/.exec(line)
    if (run) { runSeeds.set(job, Number(run[1])); continue }
    const pw = /^\s*\d+\) \[([^\]]+)\] › (\S+?):\d+:\d+ › (.+?)\s*─*\s*$/.exec(line)
    // Vitest names the project `|server|` without colour and as a coloured badge (` server `, plain once stripped) with it.
    const vt = /^\s*(?:FAIL|×|✗)\s+(?:\|([^|]+)\|\s+|([\w-]+)\s+(?=\S+\.test\.))?(\S+\.test\.[cm]?[jt]sx?) > (.+?)(?:\s+\d+ms)?\s*$/.exec(line)
    // An unhandled error fails the run with every test passed; Vitest names the file it came from.
    const un = /^This error originated in "(\S+)" test file/.exec(line)
    if (pw || vt || un) {
      const [project, file, title] = pw ? [pw[1], pw[2].replace(/^app\//, ''), pw[3]] : vt ? [vt[1] ?? vt[2] ?? '', vt[3], vt[4]] : ['', un[1], '(an unhandled error)']
      const id = `[${project}] ${file} › ${dropSeed(title)}`
      current = out.get(id) ?? { id, project, file, title: dropSeed(title), runSeed: undefined, seed: undefined, path: undefined }
      if (current.runSeed === undefined) current.runSeed = runSeeds.get(job)
      out.set(id, current)
      continue
    }
    const fc = /seed: (-?\d+), path: "([^"]+)"/.exec(line)
    if (fc && current && current.seed === undefined) Object.assign(current, { seed: Number(fc[1]), path: fc[2] })
  }
  return [...out.values()]
}

/** The test's area, the ledger's owner (the implementing subsystem, not a person). */
export function areaOf(file) {
  const m = /^(e2e\/(?:api|real|smoke)|e2e|server\/[^/]+|hub|runner|evals|ops|scripts|shared|src)\b/.exec(file.replace(/^app\//, ''))
  return m ? m[1] : 'unknown'
}

const QUEUE_PR = /^gh-readonly-queue\/[^/]+\/pr-(\d+)-/
/** The PR a merge-queue run tests, from its branch (`gh-readonly-queue/main/pr-<n>-<base sha>`). */
export const queuedPr = run => Number(QUEUE_PR.exec(run.head_branch)?.[1]) || undefined
/**
 * What happened to a failed group's PR next. `queueRuns` are every merge_group run, `prRuns` that PR's own pull_request
 * runs (created_at, head_sha): its head when the group failed is the last one created before it, and a run on another
 * head before the PR's next passing group means it changed.
 */
export function nextForPr(failed, queueRuns, prRuns) {
  const pr = queuedPr(failed)
  if (!pr) return { pr: undefined, outcome: 'unknown PR' }
  const t = Date.parse(failed.created_at)
  const forPr = [...prRuns].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  const headAt = [...forPr].reverse().find(r => Date.parse(r.created_at) <= t)?.head_sha
  const passed = queueRuns
    .filter(r => queuedPr(r) === pr && r.conclusion === 'success' && Date.parse(r.created_at) > t)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0]
  if (!passed) return { pr, outcome: 'not passed yet' }
  if (!headAt) return { pr, outcome: 'unknown PR head', passedRun: passed.id }
  const changed = forPr.some(r => Date.parse(r.created_at) > t && Date.parse(r.created_at) < Date.parse(passed.created_at) && r.head_sha !== headAt)
  return { pr, outcome: changed ? 'changed before it passed' : 'requeued unchanged and passed', passedRun: passed.id }
}

// The runner job's steps the image switch (runner_image) would skip (ci.yml's runner job).
const IMAGE_STEP = /^(Run docker build|The image starts|Probe setup|The guards in the container)/
// The unit suite's one job, or a shard of it (`unit (1/4)`).
const isUnit = name => /^unit( \(\d\/\d\))?$/.test(name)
// The runner package's job, or a leg of it (`runner (image)`).
const isRunner = name => /^runner( \(\w+\))?$/.test(name)
/** The failed jobs a shadow selection could have skipped part of: unit, runner and the e2e shards. */
export const shadowRelevant = failedJob => isUnit(failedJob.name) || isRunner(failedJob.name) || /^e2e \(\d\/\d\)$/.test(failedJob.name)

/**
 * One failed run's misses: each failure (parseFailures' shape) or failed job step in a target the selection would have
 * skipped. `unclassified` names a failed unit job whose log named no test while a unit project was skipped (a miss can't
 * be ruled out; the scorecard lists it beside the misses).
 */
export function shadowMisses(selection, failedJobs, failures) {
  const misses = []
  const miss = (target, what) => misses.push({ target, what })
  for (const f of failures) {
    if (f.project === 'server' && !selection.unit_server) miss('unit_server', f.id)
    if (f.project === 'node' && !selection.unit_node) miss('unit_node', f.id)
    if (/^evals\/.*\.test\.[cm]?[jt]s$/.test(f.file) && !selection.evals) miss('evals', f.id)
    if (/^diagram-(firefox|webkit)$/.test(f.project) && !selection.cross_engine) miss('cross_engine', f.id)
  }
  for (const j of failedJobs) {
    if (isRunner(j.name) && IMAGE_STEP.test(j.step ?? '') && !selection.runner_image) miss('runner_image', `runner (${j.step})`)
  }
  const unitFailed = failedJobs.some(j => isUnit(j.name))
  const unitNamed = failures.some(f => f.project === 'node' || f.project === 'server' || /\.test\.[cm]?[jt]sx?$/.test(f.file))
  const unclassified = unitFailed && !unitNamed && !(selection.unit_node && selection.unit_server)
  return { misses, unclassified }
}

export function shadowMarkdown(shadow) {
  const lines = [
    `### Shadow selection (CH-42): ${shadow.misses.length} misses`, '',
    `Failed PR and queue runs with a unit, runner or e2e failure: ${shadow.read}. With a shadow line: ${shadow.shadowed}. ` +
    `Selected everything the failures needed: ${shadow.shadowed - shadow.runsWithMisses - shadow.unclassified.length}. With a miss: ${shadow.runsWithMisses}. ` +
    `Unclassified (a unit failure that named no test while a project was skipped): ${shadow.unclassified.length}.`, '',
  ]
  if (shadow.misses.length) {
    lines.push('| Run | Event | Target it would skip | Failure |', '|---|---|---|---|')
    for (const m of shadow.misses) lines.push(`| [${m.run}](${m.url}) | ${m.event} | ${m.target} | \`${m.what}\` |`)
    lines.push('')
  }
  for (const u of shadow.unclassified) lines.push(`- Unclassified: [${u.run}](${u.url})`)
  return lines.join('\n') + '\n'
}

const fmt = x => (x === undefined ? 'n/a' : String(x))
export function scorecardMarkdown(card, { since, until }) {
  const rows = [
    ['Runs (success / failure / cancelled)', e => `${e.runs} (${e.success} / ${e.failure} / ${e.cancelled})`],
    ['Cancelled share', e => `${fmt(e.cancelledShare)}%`],
    ['Push to green, p50 / p90 (min, green full runs)', e => `${fmt(e.greenP50)} / ${fmt(e.greenP90)} (${e.greenFullRuns} runs)`],
    ['Runner wait, p50 / p90 (min, longest job wait per run)', e => `${fmt(e.waitP50)} / ${fmt(e.waitP90)}`],
    ['Job-minutes per full run, p50', e => fmt(e.jobMinutesFullP50)],
    ['Job-minutes per fast run (fleet or draft PR), p50', e => `${fmt(e.jobMinutesFastP50)} (${e.fastRuns} runs)`],
    ['Proven runs (the same tree passed earlier), push to green p50 (min)', e => `${e.provenRuns} runs, ${fmt(e.provenGreenP50)}`],
    ['Slowest job, p50 (min) and most often', e => `${fmt(e.slowestJobP50)}, ${fmt(e.slowestJobMost)}`],
    ['Unit test step, p50 / p90 (min)', e => `${fmt(e.unitStepP50)} / ${fmt(e.unitStepP90)}`],
    ['Failed queue groups', e => (e.failedGroupShare === undefined ? 'n/a' : `${e.failedGroupShare}% (${e.failure} of ${e.success + e.failure})`)],
  ]
  const events = Object.keys(card)
  return [
    `### CI scorecard, ${since} to ${until} (UTC, ci.yml runs by creation)`, '',
    `| Measure | ${events.join(' | ')} |`, `|---|${events.map(() => '---:').join('|')}|`,
    ...rows.map(([label, f]) => `| ${label} | ${events.map(e => f(card[e])).join(' | ')} |`), '',
  ].join('\n')
}

/** A failed test's seeds, labelled: the run seed replays it (prop_seed); the property's own seed doesn't. */
export function seedText(t) {
  return (t.runSeed !== undefined ? ` Run seed ${t.runSeed} (replay: prop_seed=${t.runSeed}).` : '')
    + (t.seed !== undefined ? ` Property seed ${t.seed}, path "${t.path}" (derived from the run seed; not a prop_seed).` : '')
}

export function ledgerMarkdown(groups, { since, until }) {
  const lines = [`### Failed merge-queue groups, ${since} to ${until}: ${groups.length}`, '', '| Run | PR | First failed job (step) | Failed tests | Next |', '|---|---|---|---|---|']
  for (const g of groups) {
    const tests = g.tests.length ? g.tests.map(t => `\`${t.id}\`${seedText(t)}`).join('<br>') : '(no test named in the log)'
    lines.push(`| [${g.id}](${g.url}) | ${g.pr ? `#${g.pr}` : 'n/a'} | ${g.failedJob ? `${g.failedJob.name} (${g.failedJob.step ?? 'n/a'})` : 'n/a'} | ${tests} | ${g.outcome} |`)
  }
  const by = o => groups.filter(g => g.outcome === o).length
  lines.push('', `Requeued unchanged and passed: ${by('requeued unchanged and passed')}. Changed before it passed: ${by('changed before it passed')}. Not passed yet: ${by('not passed yet')}. Unknown PR head: ${by('unknown PR head')}.`, '')
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------------------------------
// GitHub reads (gh api) and the ledger's writes.

function gh(args, { input } = {}) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, input, stdio: ['pipe', 'pipe', 'inherit'] })
}
const lines = text => text.split('\n').filter(Boolean).map(l => JSON.parse(l))

function days(since, until) {
  const out = []
  for (let d = Date.parse(`${since}T00:00:00Z`); d <= Date.parse(`${until}T00:00:00Z`); d += 86_400_000) out.push(new Date(d).toISOString().slice(0, 10))
  if (!out.length) throw new UsageError(`--since ${since} is after --until ${until}`)
  return out
}

/** Every ci.yml run created in the window, one day per query (a filtered list stops at 1,000 results). */
function listRuns(repo, since, until, event) {
  const runs = []
  for (const day of days(since, until)) {
    const q = `created=${day}&per_page=100${event ? `&event=${event}` : ''}`
    const got = lines(gh(['api', '--paginate', `repos/${repo}/actions/workflows/ci.yml/runs?${q}`, '--jq', '.workflow_runs[] | {id, event, status, conclusion, created_at, run_attempt, head_branch, head_sha, html_url, pull_requests: [.pull_requests[]? | {number}]}']))
    if (got.length >= 1000) throw new UsageError(`${day}: 1,000 runs or more in a day, past what one query lists`)
    runs.push(...got)
  }
  return runs
}

function jobsOf(repo, run, cache) {
  const file = cache && path.join(cache, `jobs-${run.id}-${run.run_attempt}.json`)
  if (file && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
  const jobs = lines(gh(['api', '--paginate', `repos/${repo}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`, '--jq', '.jobs[] | {id, name, conclusion, created_at, started_at, completed_at, steps: [.steps[]? | {name, conclusion, started_at, completed_at}]}']))
  if (file) writeFileSync(file, JSON.stringify(jobs))
  return jobs
}

/**
 * A PR's pull_request runs of ci.yml, by its head branch: a run's `pull_requests` list is empty once its PR is merged, so
 * it can't name the PR. Cached by PR (its runs, read once the ledger looks at it, don't change after it merged).
 */
function prRunsOf(repo, pr, cache) {
  const file = cache && path.join(cache, `pr-runs-${pr}.json`)
  if (file && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
  const branch = gh(['api', `repos/${repo}/pulls/${pr}`, '--jq', '.head.ref']).trim()
  if (!branch) throw new Error(`PR #${pr} has no head branch`)
  const runs = lines(gh(['api', '--paginate', `repos/${repo}/actions/workflows/ci.yml/runs?event=pull_request&branch=${encodeURIComponent(branch)}&per_page=100`, '--jq', '.workflow_runs[] | {id, created_at, head_sha}']))
  if (file) writeFileSync(file, JSON.stringify(runs))
  return runs
}

/**
 * The `gh api` call for a job's raw log. A raw log holds terminal escape codes (Vitest's colours), and a newer `gh`
 * refuses to print a response that holds them unless told `--allow-escape-sequences`: the runner's `gh` did, and the
 * scheduled scorecard of 2026-12-08 failed on it. An older `gh` prints the log and has no such flag, so the flag goes in
 * only when `gh api --help` lists it.
 */
export function jobLogArgs(repo, jobId, apiHelp) {
  const args = ['api', `repos/${repo}/actions/jobs/${jobId}/logs`]
  return /--allow-escape-sequences\b/.test(apiHelp) ? [...args, '--allow-escape-sequences'] : args
}
let apiHelp

/** A job's whole log (the changes job's is short). */
function jobLog(repo, jobId, cache) {
  const file = cache && path.join(cache, `log-job-${jobId}.txt`)
  if (file && existsSync(file)) return readFileSync(file, 'utf8')
  apiHelp ??= gh(['api', '--help'])
  const log = gh(jobLogArgs(repo, jobId, apiHelp))
  if (file) writeFileSync(file, log)
  return log
}

/** The shadow selection's misses over the window's failed runs. Reads a log only where a miss is possible. */
function shadowScore(repo, runs, jobsById, cache) {
  const out = { read: 0, shadowed: 0, runsWithMisses: 0, misses: [], unclassified: [] }
  for (const run of runs) {
    if (run.conclusion !== 'failure' || (run.event !== 'pull_request' && run.event !== 'merge_group')) continue
    const jobs = jobsById.get(run.id)
    const failedJobs = jobs.filter(j => j.conclusion === 'failure' && shadowRelevant(j)).map(j => ({ name: j.name, step: (j.steps ?? []).find(s => s.conclusion === 'failure')?.name }))
    const changes = jobs.find(j => j.name === 'changes')
    if (!failedJobs.length || !changes) continue
    out.read++
    const selection = parseSelection(jobLog(repo, changes.id, cache))
    if (!selection) continue
    out.shadowed++
    if (Object.values(selection).every(Boolean)) continue
    const { misses, unclassified } = shadowMisses(selection, failedJobs, parseFailures(failedLog(repo, run, cache)))
    if (misses.length) out.runsWithMisses++
    out.misses.push(...misses.map(m => ({ ...m, run: run.id, url: run.html_url, event: run.event })))
    if (unclassified) out.unclassified.push({ run: run.id, url: run.html_url })
  }
  return out
}

function failedLog(repo, run, cache) {
  const file = cache && path.join(cache, `log-failed-${run.id}-${run.run_attempt}.txt`)
  if (file && existsSync(file)) return readFileSync(file, 'utf8')
  const log = gh(['run', 'view', String(run.id), '--repo', repo, '--attempt', String(run.run_attempt), '--log-failed'])
  if (file) writeFileSync(file, log)
  return log
}

const MARK = id => `<!-- flake-id: ${Buffer.from(id).toString('base64url')} -->`
const HIT = runId => `<!-- flake-hit: ${runId} -->`

/**
 * A test id as issue text: test titles come from PR-authored code, so `@` gets a zero-width joiner after it (no mention,
 * no notification) and a backtick becomes a plain quote (the id sits in a code span).
 */
export const issueText = id => id.replace(/@/g, '@\u200d').replace(/`/g, "'")

/**
 * The test on main that a failure names, or undefined. `onMain` is an inventory's tests (project, file under its suite's
 * root, title). A log's path and an inventory's can each be the longer one (Playwright's `e2e/x.spec.ts` against `x.spec.ts`,
 * the runner's `test/x.test.ts` against `runner/test/x.test.ts`), and a log's Playwright title carries the test's tags.
 * An unhandled error names only its file.
 */
export function onMainNow(t, onMain) {
  const sameFile = f => f === t.file || f.endsWith(`/${t.file}`) || t.file.endsWith(`/${f}`)
  const title = normalTitle(t.title)
  const unhandled = t.title === '(an unhandled error)'
  return onMain.find(r => sameFile(r.file) && (unhandled || r.title === title || title.startsWith(`${r.title} @`)))
}

/** The test's file under the repository's root, from the longer of the log's path and the inventory's. */
export const repoPath = (t, found) => `app/${(found.file.length > t.file.length ? found.file : t.file).replace(/^app\//, '')}`

/** A hit's kind: a failure that printed a property's seed is a counterexample (a bug), anything else a flake. */
export const kindOf = t => (t.seed === undefined ? 'flake' : 'bug')

/**
 * Why a hit files nothing, or null when it should be filed. `found` is the test on main (onMainNow); `closed` the
 * ledger's closed issues as `{ body, closedAt }`; `commits` the commits that changed the test's file on main after the
 * hit's group ran, as `{ sha, subject }`.
 */
export function staleHit(t, g, { found, closed, commits }) {
  if (!found) return 'no such test on main now (deleted or renamed)'
  const mark = MARK(t.id)
  if (closed.some(i => i.body?.includes(mark) && Date.parse(i.closedAt) >= Date.parse(g.created))) return 'its issue was closed after this hit'
  // The group's own PR changed the file when it merged: that's the change that failed, not a fix after it.
  const later = commits.filter(c => !(g.pr && c.subject.endsWith(`(#${g.pr})`)))
  if (later.length) return `its file changed on main after this hit (${later[0].sha.slice(0, 9)} ${later[0].subject})`
  return null
}

/** Every test id on main: the test-ids artifact (its head/) of the newest passed merge-queue run in `queue`. */
function testsOnMain(repo, queue) {
  const run = queue.filter(r => r.conclusion === 'success').sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0]
  if (!run) throw new Error('no passed merge-queue run in the window, so no list of the tests on main to check a hit against')
  const dir = mkdtempSync(path.join(tmpdir(), 'ledger-ids-'))
  try {
    gh(['run', 'download', String(run.id), '--repo', repo, '--name', 'test-ids', '--dir', dir])
    const head = path.join(dir, 'head')
    const tests = readdirSync(head).filter(f => f.endsWith('.json')).flatMap(f => toInventory(JSON.parse(readFileSync(path.join(head, f), 'utf8'))).tests)
    if (!tests.length) throw new Error(`run ${run.id}'s test-ids artifact lists no test`)
    return tests
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The commits that changed `file` on main after `since`, newest first. */
function commitsSince(repo, file, since) {
  return lines(gh(['api', '--paginate', `repos/${repo}/commits?sha=main&path=${encodeURIComponent(file)}&since=${since}&per_page=100`, '--jq', '.[] | {sha, subject: (.commit.message | split("\\n")[0])}']))
}

/** The replay a counterexample's issue names: the run seed when the job printed one (the app's suite), else the property's own. */
export function replayText(t) {
  const project = t.project.replace(/^hub\//, '')
  if (t.runSeed !== undefined) return `Replay it: \`cd app && PROP_SEED=${t.runSeed} npx vitest run --project ${project} ${t.file}\` (or targeted.yml with \`kind=unit\`, \`prop_seed=${t.runSeed}\`).`
  return `Replay it: run the property with \`{ seed: ${t.seed}, path: "${t.path}" }\` (fast-check's own seed and path: this suite prints no run seed).`
}

const KINDS = {
  flake: { label: 'flake', title: 'Flaky', what: 'Flaky test' },
  bug: { label: 'bug', title: 'Counterexample', what: 'A property found a counterexample (a bug until its seed replays green, VERIFY.md §4)' },
}

/**
 * One open issue per test and kind: `flake` for a test that failed a merge-queue group its PR then passed unchanged, a
 * comment per new hit and `flake-due` on a second hit within 7 days; `bug` for a property's counterexample, with its
 * replay. Only when `write`; otherwise each decision is printed.
 */
function fileIssues(repo, groups, queue, write, log) {
  const hits = groups.filter(g => g.outcome === 'requeued unchanged and passed').flatMap(g => g.tests.map(t => ({ t, g })))
  if (!hits.length) return
  if (write) {
    for (const label of [['flake', 'A test failed a merge-queue group that later passed unchanged (CI scorecard)'], ['flake-due', 'A second flake within 7 days: fix it today (VERIFY.md §4)']]) {
      gh(['label', 'create', label[0], '--repo', repo, '--description', label[1], '--force'])
    }
  }
  const issues = (label, state) => JSON.parse(gh(['issue', 'list', '--repo', repo, '--label', label, '--state', state, '--limit', '1000', '--json', 'number,title,body,closedAt']))
    .filter(i => i.body?.includes('<!-- flake-id: '))
  const open = { flake: issues('flake', 'open'), bug: issues('bug', 'open') }
  const closed = [...issues('flake', 'closed'), ...issues('bug', 'closed')]
  const onMain = testsOnMain(repo, queue)
  const changed = new Map()
  for (const { t, g } of hits) {
    const kind = kindOf(t), k = KINDS[kind], mark = MARK(t.id)
    const found = onMainNow(t, onMain)
    let commits = []
    if (found) {
      const key = `${repoPath(t, found)}@${g.created}`
      if (!changed.has(key)) changed.set(key, commitsSince(repo, repoPath(t, found), g.created))
      commits = changed.get(key)
    }
    const stale = staleHit(t, g, { found, closed, commits })
    if (stale) {
      log(`skipped ${t.id} in ${g.id}: ${stale}`)
      continue
    }
    const issue = open[kind].find(i => i.body.includes(mark))
    const hitLine = `${HIT(g.id)}\nFailed merge-queue group [${g.id}](${g.url}) on ${g.created.slice(0, 10)} (PR #${g.pr}), passed unchanged in run ${g.passedRun}.${seedText(t)}${kind === 'bug' ? `\n\n${replayText(t)}` : ''}`
    if (!issue) {
      const body = `${mark}\n${k.what}: \`${issueText(t.id)}\`\nArea (owner): ${areaOf(t.file)}\n\n${hitLine}\n\nOpened by the CI scorecard's flake ledger (app/scripts/ci-scorecard.mjs).${kind === 'flake' ? ' A second hit within 7 days makes it due that day.' : ''}`
      if (!write) { log(`would open a ${k.label} issue for ${t.id} (${g.id})`); continue }
      const url = gh(['issue', 'create', '--repo', repo, '--title', `${k.title}: ${issueText(t.id)}`.slice(0, 250), '--label', k.label, '--body', body]).trim()
      log(`opened ${url} for ${t.id}`)
      open[kind].push({ number: Number(url.split('/').at(-1)), title: t.id, body })
      continue
    }
    const comments = JSON.parse(gh(['issue', 'view', String(issue.number), '--repo', repo, '--json', 'comments'])).comments.map(c => c.body)
    if (issue.body.includes(HIT(g.id)) || comments.some(c => c.includes(HIT(g.id)))) continue
    const earlier = [issue.body, ...comments].flatMap(b => [...b.matchAll(/on (\d{4}-\d\d-\d\d) \(PR/g)].map(m => m[1]))
    const second = kind === 'flake' && earlier.some(d => Math.abs(Date.parse(g.created) - Date.parse(`${d}T00:00:00Z`)) <= 7 * 86_400_000)
    const due = second ? `\n\nSecond hit within 7 days. Owner: ${areaOf(t.file)}. Due: ${g.created.slice(0, 10)} (VERIFY.md §4: fixed that day, in its own PR, proven with 20 repeats).` : ''
    if (!write) { log(`would comment on #${issue.number} for ${t.id} (${g.id})${second ? ' (due)' : ''}`); continue }
    gh(['issue', 'comment', String(issue.number), '--repo', repo, '--body', hitLine + due])
    if (second) gh(['issue', 'edit', String(issue.number), '--repo', repo, '--add-label', 'flake-due'])
    log(`hit on #${issue.number} for ${t.id}${second ? ' (due)' : ''}`)
  }
}

// ---------------------------------------------------------------------------------------------------------------------

function args(argv) {
  const o = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--write-issues') { o.writeIssues = true; continue }
    if (!a.startsWith('--')) { o._.push(a); continue }
    if (argv[i + 1] === undefined) throw new UsageError(`${a} needs a value`)
    o[a.slice(2)] = argv[++i]
  }
  for (const k of ['since', 'until']) if (!/^\d{4}-\d\d-\d\d$/.test(o[k] ?? '')) throw new UsageError(`--${k} YYYY-MM-DD is required`)
  o.repo ??= process.env.GITHUB_REPOSITORY
  if (!o.repo) throw new UsageError('--repo owner/name (or GITHUB_REPOSITORY) is required')
  if (o.cache) mkdirSync(o.cache, { recursive: true })
  return o
}

function emit(o, md, data, log) {
  if (o.json) writeFileSync(o.json, JSON.stringify(data, null, 2) + '\n')
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')
  log(md)
}

export function main(argv, log = console.log) {
  const [cmd, ...rest] = argv
  if (cmd === 'scorecard') {
    const o = args(rest)
    const runs = listRuns(o.repo, o.since, o.until).filter(r => r.status === 'completed')
    const jobsById = new Map()
    const summaries = runs.map(r => {
      if (r.conclusion !== 'success' && r.conclusion !== 'failure') return { id: r.id, event: r.event, conclusion: r.conclusion }
      const jobs = jobsOf(o.repo, r, o.cache)
      jobsById.set(r.id, jobs)
      // Only a skipped push can be covered or docs, and the changes job's log tells them apart.
      const suite = jobs.filter(j => isSuite(j.name))
      const allSkipped = suite.length > 0 && suite.every(j => j.conclusion === 'skipped')
      const changes = jobs.find(j => j.name === 'changes')
      const changesLog = r.event === 'push' && allSkipped && !proofCarried(jobs) && changes ? jobLog(o.repo, changes.id, o.cache) : ''
      return summarizeRun(r, jobs, changesLog)
    })
    const card = scorecard(summaries)
    const shadow = shadowScore(o.repo, runs, jobsById, o.cache)
    emit(o, scorecardMarkdown(card, o) + '\n' + shadowMarkdown(shadow), { window: { since: o.since, until: o.until }, card, shadow, runs: summaries }, log)
    return 0
  }
  if (cmd === 'ledger') {
    const o = args(rest)
    const queue = listRuns(o.repo, o.since, o.until, 'merge_group').filter(r => r.status === 'completed')
    const groups = queue.filter(r => r.conclusion === 'failure').sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).map(r => {
      const jobs = jobsOf(o.repo, r, o.cache)
      return { id: r.id, url: r.html_url, created: r.created_at, failedJob: firstFailed(jobs), tests: parseFailures(failedLog(o.repo, r, o.cache)), ...nextForPr(r, queue, queuedPr(r) ? prRunsOf(o.repo, queuedPr(r), o.cache) : []) }
    })
    emit(o, ledgerMarkdown(groups, o), { window: { since: o.since, until: o.until }, finished: queue.filter(r => r.conclusion === 'success' || r.conclusion === 'failure').length, groups }, log)
    fileIssues(o.repo, groups, queue, Boolean(o.writeIssues), log)
    return 0
  }
  throw new UsageError('usage: ci-scorecard.mjs scorecard|ledger --since YYYY-MM-DD --until YYYY-MM-DD (see the header)')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (e) {
    if (!(e instanceof UsageError)) throw e
    console.error(`ci-scorecard: ${e.message}`)
    process.exitCode = 2
  }
}
