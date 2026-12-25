// Where a sandbox run's time went, for its job summary: sandbox-test-deploy.yml's last pr-code step runs
//   node <main checkout>/app/scripts/sandbox/step-times.mjs <this run's jobs, JSON lines> [<the deploy job's log>]
// and appends the Markdown it prints to $GITHUB_STEP_SUMMARY. The jobs come from the Actions API (each step's start and
// end); the deploy's own phases (teardown, create, migrate, seed, deploys) from deploy.mjs's `phase <name>: <s> s` lines.
// main's code, Node builtins only.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// The five times CH-49 names, by the step that holds each (the migrate one is a deploy phase).
export const KEY = [
  ['image build', 'pr-code', /^Build the runner image$/],
  ['deploy wait', 'pr-code', /^Wait for the deploy job$/],
  ['migrate', 'phase', /^migrate$/],
  ['warm-up', 'pr-code', /^Warm the runners/],
  ['specs', 'pr-code', /^Specs against the deployment$/],
]

const secs = (a, b) => (a && b ? (Date.parse(b) - Date.parse(a)) / 1000 : null)
const fmt = s => {
  if (s === null) return 'not finished'
  const whole = Math.round(s)
  return whole >= 60 ? `${Math.floor(whole / 60)} min ${whole % 60} s` : `${whole} s`
}

/** `jobs`: the API's job objects; `deployLog`: the deploy job's log text, or null. Returns Markdown. */
export function stepTimes(jobs, deployLog) {
  const phases = []
  for (const m of (deployLog ?? '').matchAll(/deploy: phase ([a-z ]+): ([0-9.]+) s$/gm)) phases.push([m[1], Number(m[2])])
  const stepOf = (job, re) => jobs.find(j => j.name === job)?.steps?.find(s => re.test(s.name))
  const out = ['## Where the time went', '', '| Step | Time |', '|---|---|']
  for (const [label, job, re] of KEY) {
    if (job === 'phase') {
      const p = phases.find(([n]) => re.test(n))
      out.push(`| ${label} | ${p ? fmt(p[1]) : deployLog === null ? 'no deploy log' : 'no such phase'} |`)
      continue
    }
    const s = stepOf(job, re)
    out.push(`| ${label} | ${!s ? 'no such step' : s.conclusion === 'skipped' ? 'skipped' : fmt(secs(s.started_at, s.completed_at))} |`)
  }
  for (const j of jobs) {
    out.push('', `<details><summary>${j.name}: ${fmt(secs(j.started_at, j.completed_at))} (${j.conclusion ?? j.status})</summary>`, '', '| Step | Time | Result |', '|---|---|---|')
    for (const s of j.steps ?? []) out.push(`| ${s.name.replaceAll('|', '/')} | ${s.conclusion === 'skipped' ? '' : fmt(secs(s.started_at, s.completed_at))} | ${s.conclusion ?? s.status} |`)
    if (j.name === 'deploy') for (const [n, s] of phases) out.push(`| deploy phase: ${n} | ${fmt(s)} | |`)
    out.push('', '</details>')
  }
  return `${out.join('\n')}\n`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [jobsFile, logFile] = process.argv.slice(2)
  const jobs = readFileSync(jobsFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  process.stdout.write(stepTimes(jobs, logFile ? readFileSync(logFile, 'utf8') : null))
}
