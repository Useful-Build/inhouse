#!/usr/bin/env node
// The planted-fault check (codebase health round, CH-30; audit F-S12): plants each known outbox bug in
// server/testing/planted-fault-list.ts, one at a time, through the property files' test-only D1 mock
// (server/testing/planted-faults.ts), runs the outbox's property files against it on a few seeds, and records which
// tests caught it and how many runs each property needed (fast-check's `Property failed after N tests`; properties stop
// at their first failure in this mode). Each seed runs once with no fault first, and must pass. Only a check's own
// failure catches a fault (a property's, or a fixed test's expectation); SQL the fault broke is `broken`. Every fault
// must be caught on every seed, or this fails. A property's PR count
// should be at least 3 times the most runs it needed for any fault it caught (plan §2.6); the summary says where not.
//
// In app/: [FAULTS="<id> ..." | FAULT_GROUP=<k/n>] [SEEDS=<count, 1 to 10> | SEED_LIST="<int> ..."] OUT_DIR=<dir>
//   node scripts/planted-faults.mjs
// FAULTS defaults to every fault (FAULT_GROUP=k/n: every n-th from the k-th), SEEDS to 1 (each seed drawn here and printed). Writes OUT_DIR/<fault>.<seed>.json
// (Vitest's json report), OUT_DIR/planted-faults.json (the results) and a summary (stdout and GITHUB_STEP_SUMMARY).
import { spawnSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLANTED_FAULTS } from '../server/testing/planted-fault-list.ts'
import { TIERS } from '../shared/testing/prop-budget.ts'

/** The property files the faults are planted under (each wraps its D1 binding in plantFault). */
export const FILES = [
  'server/outbox/write-safety.property.test.ts',
  'server/outbox/write-safety.m3.property.test.ts',
  'server/outbox/write-safety.batch-send.property.test.ts',
  'server/outbox/outbox.property.test.ts',
  'server/outbox/batch/batch.property.test.ts',
  'server/outbox/group/group.property.test.ts',
]

/** How many statements the fault changed in each file (server/testing/planted-faults.ts prints it at each file's end). */
export function readReached(output, fault) {
  const reached = {}
  for (const m of output.matchAll(/PLANTED_FAULT (\S+) changed (\d+) statements in (\S+)/g)) {
    if (m[1] !== fault) throw new Error(`a run planting ${fault} printed ${m[0]}`)
    const file = FILES.find(f => m[3].endsWith(f))
    if (!file) throw new Error(`a planted-fault count for a file this check doesn't run: ${m[0]}`)
    reached[file] = (reached[file] ?? 0) + Number(m[2])
  }
  return reached
}

/** Each property's tier (shared/testing/prop-budget.ts), by the start of its title: its PR count is the tier's. */
export const PROPERTY_TIERS = [
  ['holds W1 to W7 over random sequences of every kind of step', 'write-safety.main'],
  ['holds W1 to W7 on the send path', 'write-safety.send-path'],
  ['holds W1 to W9 over random sequences of every M3 step', 'write-safety.m3'],
  ['holds W1 to W11 when a script proposes', 'write-safety.scripts'],
  ['holds W1 to W9 on the batch send path', 'write-safety.batch-send'],
  ['#597: the rare paths', 'write-safety.rare'],
  ['holds every invariant over every kind of step', 'outbox'],
  ['holds every invariant on the send path', 'outbox.send-path'],
  ['holds B1 to B11 over random sequences', 'batch'],
  ['holds G1 to G8 for random cards, tools and orders', 'outbox.group'],
]

export function parseInputs(env) {
  const fail = msg => { throw new Error(msg) }
  const ids = PLANTED_FAULTS.map(f => f.id)
  const faults = (env.FAULTS ?? '').split(/\s+/).filter(Boolean)
  for (const f of faults) if (!ids.includes(f)) fail(`FAULTS: no fault ${JSON.stringify(f)} (server/testing/planted-fault-list.ts)`)
  // FAULT_GROUP=k/n: every n-th fault from the k-th (deep.yml's jobs split the list this way).
  const group = env.FAULT_GROUP ? /^([1-9])\/([1-9])$/.exec(env.FAULT_GROUP) : null
  if (env.FAULT_GROUP && (!group || Number(group[1]) > Number(group[2]))) fail(`FAULT_GROUP must be k/n with 1 <= k <= n <= 9; got ${JSON.stringify(env.FAULT_GROUP)}`)
  if (group && faults.length) fail('set FAULTS or FAULT_GROUP, not both')
  const grouped = group ? ids.filter((_, i) => i % Number(group[2]) === Number(group[1]) - 1) : ids
  if (env.SEEDS && env.SEED_LIST) fail('set SEEDS or SEED_LIST, not both')
  if (env.SEEDS && !/^([1-9]|10)$/.test(env.SEEDS)) fail(`SEEDS must be 1 to 10; got ${JSON.stringify(env.SEEDS)}`)
  const list = (env.SEED_LIST ?? '').split(/\s+/).filter(Boolean)
  for (const s of list) if (!/^-?[0-9]{1,10}$/.test(s) || Number(s) < -(2 ** 31) || Number(s) >= 2 ** 31) fail(`SEED_LIST: not a 32-bit integer: ${JSON.stringify(s)}`)
  if (list.length > 10) fail('SEED_LIST takes 1 to 10 seeds')
  if (!env.OUT_DIR) fail('OUT_DIR must name the folder for the reports')
  const seeds = list.length ? list : Array.from({ length: Number(env.SEEDS || '1') }, () => String(randomInt(-(2 ** 31), 2 ** 31)))
  return { faults: faults.length ? faults : grouped, seeds, outDir: env.OUT_DIR }
}

/** A failure that is the planted SQL breaking, not the check catching a bug: the fault is wrong, not caught. */
export const SQL_BROKE = /D1_ERROR|SQLITE_|syntax error|no such (column|table|function)|incomplete input/i

/**
 * A property's failure that is its oracle's: an expectation failed (`Got AssertionError: ...`, the oracles'
 * `expect(problems).toEqual([])` among them) or the predicate returned false. build-support/prop-seed.ts puts the
 * error in the message in this mode (includeErrorInReport). Any other error a property threw is a crash.
 */
export const ORACLE_FAILED = /\nGot (AssertionError: |error: Property failed by returning false)/

/**
 * What each failed test in one Vitest json report says (#968 review): only an oracle failure catches a fault, a
 * property's (`Property failed after N tests`, its runs to catch, with ORACLE_FAILED) or a fixed test's failed
 * expectation. A failure from SQL the fault broke, a timeout, a property or test that threw anything else and a file
 * that failed outside its tests are `broken`: they say nothing about the checks, and a fault with one counts as missed.
 */
export function readReport(report) {
  const caught = []
  const broken = []
  for (const file of report.testResults ?? []) {
    const rel = path.relative(process.cwd(), file.name)
    const cases = file.assertionResults ?? []
    if (file.status === 'failed' && !cases.some(t => t.status === 'failed')) broken.push(`${rel}: the file failed outside its tests: ${String(file.message ?? '').split('\n')[0]}`)
    for (const t of cases) {
      if (t.status !== 'failed') continue
      const message = (t.failureMessages ?? []).join('\n')
      const title = t.fullName ?? [...(t.ancestorTitles ?? []), t.title].join(' ')
      const first = message.split('\n')[0]
      if (/Test timed out in/.test(message)) { broken.push(`${rel}: ${title}: timed out`); continue }
      if (SQL_BROKE.test(message)) { broken.push(`${rel}: ${title}: the planted SQL failed: ${SQL_BROKE.exec(message)[0]}`); continue }
      const m = /Property failed after (\d+) tests/.exec(message)
      if (m && ORACLE_FAILED.test(message)) caught.push({ file: rel, title, runs: Number(m[1]) })
      else if (m) broken.push(`${rel}: ${title}: the property crashed: ${/\nGot ([^\n]*)/.exec(message)?.[1] ?? '(no error in the message)'}`)
      else if (/AssertionError/.test(message)) caught.push({ file: rel, title, runs: null })
      else broken.push(`${rel}: ${title}: failed with no check failing: ${first}`)
    }
  }
  return { caught, broken }
}

/** A property's tier from its full title, or null for one outside the table. */
export function tierOf(title) {
  const hit = PROPERTY_TIERS.find(([start]) => title.includes(start))
  return hit ? hit[1] : null
}

/** The summary: per fault, what caught it; per property, the most runs it needed against its PR count. */
export function summarize(results) {
  const faults = []
  const worst = new Map()
  for (const id of [...new Set(results.map(r => r.fault))]) {
    const runs = results.filter(r => r.fault === id)
    const missed = runs.filter(r => !r.caught.length || r.broken.length || r.exit === null)
    // The fewest runs any property needed on a seed; the worst seed is the fault's runs-to-catch.
    const fastest = runs.map(r => Math.min(...r.caught.filter(c => c.runs !== null).map(c => c.runs)))
    const fixed = [...new Set(runs.flatMap(r => r.caught.filter(c => c.runs === null).map(c => c.title)))]
    const reached = Math.min(...runs.map(r => Object.values(r.reached ?? {}).reduce((a, b) => a + b, 0)))
    faults.push({ id, seeds: runs.length, missed: missed.length, reached, runsToCatch: Math.max(...fastest), fixed: fixed.length })
    for (const r of runs) {
      for (const c of r.caught) {
        if (c.runs === null) continue
        const was = worst.get(c.title)
        if (!was || c.runs > was.runs) worst.set(c.title, { runs: c.runs, fault: id })
      }
    }
  }
  const properties = [...worst].map(([title, w]) => {
    const tier = tierOf(title)
    const pr = tier ? TIERS[tier].pr : null
    return { title, tier, pr, worst: w.runs, fault: w.fault, ok: pr === null ? null : pr >= 3 * w.runs }
  }).sort((a, b) => a.title.localeCompare(b.title))
  return { faults, properties, missed: faults.filter(f => f.missed).map(f => f.id) }
}

const cell = n => (Number.isFinite(n) ? String(n) : 'none')

export function summaryLines(s, seeds) {
  return [
    `### Planted faults: ${s.missed.length ? `${s.missed.length} not caught on every seed` : `all ${s.faults.length} caught`}`, '',
    `Seeds: ${seeds.join(', ')} (replay one: PLANTED_FAULT=<id> PROP_SEED=<seed> npx vitest run --project=server <file>).`, '',
    '| Fault | Seeds caught | Statements it changed (fewest of the seeds) | Runs to catch (fastest property, worst seed) | Fixed tests that caught it |', '|---|---|---|---|---|',
    ...s.faults.map(f => `| \`${f.id}\` | ${f.seeds - f.missed} of ${f.seeds}${f.missed ? ' **MISSED**' : ''} | ${f.reached} | ${cell(f.runsToCatch)} | ${f.fixed} |`),
    '', '| Property | Tier | PR count | Most runs to catch | For fault | PR count at least 3 times |', '|---|---|---|---|---|---|',
    ...s.properties.map(p => `| ${p.tier ? PROPERTY_TIERS.find(([, t]) => t === p.tier)[0] : p.title.slice(-90)} | ${p.tier ?? '(no tier)'} | ${p.pr ?? ''} | ${p.worst} | \`${p.fault}\` | ${p.ok === null ? 'n/a' : p.ok ? 'yes' : '**no**'} |`),
  ]
}

/** One Vitest run of the property files with `fault` planted ('' for none) on `seed`; its json report is `out`. */
function runFiles(fault, seed, out) {
  const args = ['vitest', 'run', '--project=server', '--reporter=dot', '--reporter=json', `--outputFile.json=${out}`, ...FILES]
  console.log(`\n=== ${fault || 'no fault (the baseline)'}, seed ${seed}: PLANTED_FAULT=${fault} PROP_SEED=${seed} npx ${args.join(' ')}`)
  const r = spawnSync('npx', args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, env: { ...process.env, PLANTED_FAULT: fault, PROP_SEED: seed } })
  if (r.error) throw r.error
  process.stdout.write(r.stdout)
  process.stderr.write(r.stderr)
  return { exit: r.status, output: `${r.stdout}\n${r.stderr}`, report: JSON.parse(readFileSync(out, 'utf8')) }
}

/** A baseline must pass whole: with no fault planted, any failure would read as every fault caught. */
export function baselineProblems(exit, report) {
  const { caught, broken } = readReport(report)
  const failed = [...caught.map(c => `${c.file}: ${c.title}`), ...broken]
  if (exit !== 0 && !failed.length) failed.push(`Vitest exited ${exit}`)
  return failed
}

function main() {
  const inputs = parseInputs(process.env)
  mkdirSync(inputs.outDir, { recursive: true })
  console.log(`Planted faults: ${inputs.faults.join(', ')}. Seeds: ${inputs.seeds.join(', ')}.`)
  // Each seed with no fault first: a red baseline stops the check before any fault is counted.
  for (const seed of inputs.seeds) {
    const base = runFiles('', seed, path.join(inputs.outDir, `baseline.${seed}.json`))
    const problems = baselineProblems(base.exit, base.report)
    if (problems.length) throw new Error(`the baseline (no fault) fails on seed ${seed}, so no fault can be counted:\n  ${problems.join('\n  ')}`)
  }
  const results = []
  for (const fault of inputs.faults) {
    for (const seed of inputs.seeds) {
      const run = runFiles(fault, seed, path.join(inputs.outDir, `${fault}.${seed}.json`))
      const reached = readReached(run.output, fault)
      const { caught, broken } = readReport(run.report)
      // A file that didn't print its count didn't plant the fault (its db isn't plantFault's): nothing it says counts.
      for (const f of FILES) if (reached[f] === undefined) broken.push(`${f}: printed no PLANTED_FAULT count`)
      console.log(`  statements changed: ${FILES.map(f => `${f} ${reached[f] ?? 'not reported'}`).join(', ')}`)
      for (const b of broken) console.log(`  BROKEN: ${b}`)
      for (const c of caught) console.log(`  caught by ${c.title}${c.runs === null ? ' (a fixed test)' : ` after ${c.runs} runs`}`)
      results.push({ fault, seed, exit: run.exit, reached, caught, broken })
    }
  }
  const s = summarize(results)
  writeFileSync(path.join(inputs.outDir, 'planted-faults.json'), JSON.stringify({ seeds: inputs.seeds, results, summary: s }, null, 2) + '\n')
  const lines = summaryLines(s, inputs.seeds)
  console.log(`\n${lines.join('\n')}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
  process.exitCode = s.missed.length ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
