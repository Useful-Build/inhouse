#!/usr/bin/env node
// The visual baseline patch: the new Linux baselines a visual run's failed screenshots ask for, as files at their repo
// paths, so adopting them is one copy and one commit. ci.yml's visual job runs this after the visual-desktop project and
// uploads <out> as the visual-baseline-patch artifact; on a push to fleet/** the job then passes with a warning instead
// of failing, so stale baselines stop burying real breaks on the fleet branch.
//
//   visual-patch.mjs <report.json> --root <repo root> --out <dir>
//
// It reads the run's Playwright JSON report. A failed toHaveScreenshot attaches `<name>-expected.png`, whose path is the
// baseline in the checkout (Playwright writes a missing baseline there before failing), and `<name>-actual.png`, this
// run's rendering. Each pair becomes <out>/<the baseline's path under --root>, a copy of the actual. Prints a summary
// with the apply command (to $GITHUB_STEP_SUMMARY too), and files=<count> to $GITHUB_OUTPUT.
// Exit 0 when every failed test failed only on its screenshots (the patch covers it), 1 when a test failed for any other
// reason or its attachments don't pair (named; what does pair is still written), 2 on usage or an unreadable report.
// Env: GITHUB_RUN_ID and GITHUB_REPOSITORY name the run in the apply command; GITHUB_STEP_SUMMARY, GITHUB_OUTPUT.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

export const ARTIFACT = 'visual-baseline-patch'
const FAILED = new Set(['failed', 'timedOut', 'interrupted'])
// What a screenshot-only failure says: a comparison that failed, or a baseline that wasn't there yet.
const SCREENSHOT_ERROR = /toHaveScreenshot\(.*\) failed|A snapshot doesn't exist at /s

class UsageError extends Error {}

/** Every test in a Playwright JSON report with its last result: `{ title, project, result }`. */
function testsOf(report) {
  if (!Array.isArray(report?.suites)) throw new UsageError('not a Playwright JSON report')
  const out = []
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) out.push({ title: [...titles, spec.title].join(' › '), project: t.projectName, result: t.results?.at(-1) })
    }
    for (const child of suite.suites ?? []) walk(child, child.title ? [...titles, child.title] : titles)
  }
  for (const file of report.suites) walk(file, [file.title])
  return out
}

/**
 * The patch a report asks for: `files` ({ from: actual png, to: repo-relative baseline, added }) and `problems`, each a
 * failed test the patch can't settle. `root` is the checkout's root, as the report's absolute paths have it.
 */
export function planPatch(report, root) {
  const files = []
  const problems = []
  const taken = new Map()
  for (const t of testsOf(report)) {
    if (!t.result || !FAILED.has(t.result.status)) continue
    const name = `[${t.project}] ${t.title}`
    const byName = new Map((t.result.attachments ?? []).filter(a => a.path).map(a => [a.name, a.path]))
    const actuals = [...byName.keys()].filter(n => n.endsWith('-actual.png'))
    const errors = (t.result.errors ?? []).map(e => stripVTControlCharacters(String(e.message ?? e)))
    const other = errors.filter(e => !SCREENSHOT_ERROR.test(e))
    if (!actuals.length || other.length || !errors.length) {
      problems.push(`${name} failed for another reason than a changed screenshot${other.length ? `: ${other[0].split('\n')[0].slice(0, 200)}` : ''}`)
      continue
    }
    for (const actual of actuals) {
      const expected = byName.get(actual.replace(/-actual\.png$/, '-expected.png'))
      if (!expected) { problems.push(`${name}: ${actual} has no matching -expected.png, so its baseline's path is unknown`); continue }
      const to = path.relative(root, expected).split(path.sep).join('/')
      if (to.startsWith('../') || path.isAbsolute(to) || !/^app\/e2e\/(.+\/)?[^/]+-snapshots\/[^/]+\.png$/.test(to)) {
        problems.push(`${name}: the baseline ${expected} isn't a snapshot file under ${root}/app/e2e/`)
        continue
      }
      if (taken.has(to)) { problems.push(`${name}: ${to} is also ${taken.get(to)}'s baseline`); continue }
      taken.set(to, name)
      files.push({ from: byName.get(actual), to, added: errors.some(e => e.includes(`A snapshot doesn't exist at ${expected}`)) })
    }
  }
  files.sort((a, b) => (a.to < b.to ? -1 : 1))
  return { files, problems }
}

/** The one line that adopts the patch, run from the repo's root on a branch that has the run's commit. */
export function applyCommand(files, { run = '<run id>', repo = '<owner/repo>' } = {}) {
  const dirs = [...new Set(files.map(f => path.posix.dirname(f.to)))]
  return `d=$(mktemp -d) && gh run download ${run} -R ${repo} -n ${ARTIFACT} -D "$d" && cp -R "$d"/. . && git add ${dirs.join(' ')}`
}

export function summaryOf({ files, problems }, env = {}) {
  const lines = ['### Visual baselines']
  if (!files.length) lines.push('', 'No screenshot differs from its baseline.')
  else {
    lines.push('', `${files.length} baseline(s) differ from this commit's rendering. Look at each diff in this run's playwright-shard-visual artifact first; to adopt them all, run from the repo's root:`)
    lines.push('', '```sh', applyCommand(files, env), '```', '')
    for (const f of files) lines.push(`- \`${f.to}\`${f.added ? ' (new)' : ''}`)
  }
  if (problems.length) lines.push('', `${problems.length} failed test(s) the patch doesn't settle:`, ...problems.map(p => `- ${p}`))
  return lines.join('\n') + '\n'
}

function args(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const v = argv[++i]
    if (v === undefined) throw new UsageError(`${a} needs a value`)
    out[a.slice(2)] = v
  }
  return out
}

export function main(argv, env = process.env, log = console.log) {
  const o = args(argv)
  if (o._.length !== 1 || !o.root || !o.out) throw new UsageError('usage: visual-patch.mjs <report.json> --root <repo root> --out <dir>')
  let report
  try { report = JSON.parse(readFileSync(o._[0], 'utf8')) } catch (e) { throw new UsageError(`${o._[0]}: ${e.message}`) }
  const plan = planPatch(report, path.resolve(o.root))
  for (const f of plan.files) {
    if (!existsSync(f.from)) throw new UsageError(`${f.from} (the actual for ${f.to}) isn't on disk`)
    const dest = path.join(o.out, f.to)
    mkdirSync(path.dirname(dest), { recursive: true })
    copyFileSync(f.from, dest)
  }
  const summary = summaryOf(plan, { run: env.GITHUB_RUN_ID, repo: env.GITHUB_REPOSITORY })
  log(summary)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary)
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `files=${plan.files.length}\n`)
  if (plan.files.length) log(`::warning::${plan.files.length} visual baseline(s) differ from this commit's rendering. The ${ARTIFACT} artifact adopts them in one commit: see this job's summary.`)
  for (const p of plan.problems) log(`::error::${p}`)
  return plan.problems.length ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (e) {
    console.error(e instanceof UsageError ? `visual-patch: ${e.message}` : e)
    process.exitCode = 2
  }
}
