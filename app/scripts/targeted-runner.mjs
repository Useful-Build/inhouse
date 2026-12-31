#!/usr/bin/env node
// targeted.yml's runner mode: the runner package's own tests (app/runner, the `runner (checks)` job's `npm test`), some
// files or all of them, run REPEAT times, each in a fresh Vitest process. Every run goes on to the next, so the summary
// says how many failed; any failed run fails this script, and so does a named file that ran no test.
//
// CPU is what makes it a proof for this package. Its tests start real session processes and fail by their time limit
// when the machine is slow, which a quiet machine never shows however often it repeats them. CPU=<percent> gives the
// run that share of the machine through a cgroup CPU quota (systemd-run --scope -p CPUQuota, as root: a GitHub runner
// has passwordless sudo), so a slow machine can be asked for. Measured on the whole suite: 50 runs it about 1.3 times
// slower, 25 about 2.3 times and 12 about 4.7 times. The slowest machine seen in the merge queue ran it about 3 times
// slower than its neighbours, between the last two. Linux only below 100.
//
// In app/runner: [FILES="test/run/keep.test.ts ..."] [GREP=<regex>] [REPEAT=1..20] [CPU=100|50|25|12] OUT_DIR=<dir>
//   node ../scripts/targeted-runner.mjs
// Each run's report (Vitest's JSON reporter) is written to OUT_DIR/run-<n>.json. The inputs are checked again here
// (targeted.yml's check job checks them first).
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const FILE = /^test\/[A-Za-z0-9_][A-Za-z0-9_./-]{0,150}\.test\.ts$/
const CPUS = ['100', '50', '25', '12']

export function parseInputs(env) {
  const fail = msg => { throw new Error(msg) }
  const files = (env.FILES ?? '').split(/\s+/).filter(Boolean).map(f => f.replace(/^app\/runner\//, ''))
  if (files.length > 20) fail('FILES names at most 20 test files (none: the whole suite)')
  for (const f of files) if (!FILE.test(f) || f.includes('..')) fail(`FILES must be .test.ts paths under app/runner/test; got ${JSON.stringify(f)}`)
  if (!/^([1-9]|1[0-9]|20)$/.test(env.REPEAT ?? '1')) fail(`REPEAT must be 1 to 20; got ${JSON.stringify(env.REPEAT)}`)
  const cpu = env.CPU || '100'
  if (!CPUS.includes(cpu)) fail(`CPU must be one of ${CPUS.join(', ')}; got ${JSON.stringify(env.CPU)}`)
  if (!env.OUT_DIR) fail('OUT_DIR must name the folder for the reports')
  return { files, grep: env.GREP || undefined, repeat: Number(env.REPEAT ?? '1'), cpu: Number(cpu), outDir: env.OUT_DIR }
}

export function vitestArgs({ files, grep }, out) {
  return ['run', ...(grep ? ['-t', grep] : []), '--reporter=default', '--reporter=json', `--outputFile.json=${out}`, ...files]
}

/**
 * The command for one run. Below 100 it runs inside a scope whose quota is that share of every CPU (CPUQuota counts
 * one CPU as 100%), back as the calling user and with only the environment Vitest needs: sudo drops the rest.
 * Node counts a quota as fewer CPUs, and Vitest would then start fewer workers and the tests would crowd each other
 * less, not more. So the worker count is pinned to what Vitest starts on the unslowed machine (one less than its CPUs).
 */
export function command(inputs, out, { cpus, uid, env, node }) {
  const vitest = [node, 'node_modules/vitest/vitest.mjs', ...vitestArgs(inputs, out)]
  if (inputs.cpu === 100) return vitest
  const quota = Math.max(1, Math.round(inputs.cpu * cpus))
  const keep = ['PATH', 'HOME', 'CI'].filter(k => env[k] !== undefined).map(k => `${k}=${env[k]}`)
  return ['sudo', 'systemd-run', '--scope', '--quiet', '-p', `CPUQuota=${quota}%`, '--', 'sudo', '-u', `#${uid}`, '--', 'env', ...keep, ...vitest, `--maxWorkers=${Math.max(cpus - 1, 1)}`]
}

/** What a failed run's last cell says. A run can fail with no test failed (a file that didn't load, an error outside any test): the log has it. */
export function failedCell(r) {
  const named = [...(r.read?.failed ?? []), ...(r.read?.empty ?? []).map(f => `ran nothing in ${f}`)]
  return r.ok || named.length > 0 ? named.join('<br>') : 'no test failed: the error is in the log'
}

/** What one run's report says: its tests, the failed ones, any named file that ran none, and its three slowest tests. */
export function readReport(report, files) {
  const tests = report.testResults.flatMap(f => f.assertionResults.map(t => ({ file: path.relative(process.cwd(), f.name), ...t })))
  const ran = tests.filter(t => t.status === 'passed' || t.status === 'failed')
  const empty = files.filter(f => !ran.some(t => t.file === f))
  const slowest = ran.toSorted((a, b) => (b.duration ?? 0) - (a.duration ?? 0)).slice(0, 3).map(t => ({ ms: Math.round(t.duration ?? 0), name: t.fullName }))
  return { tests: ran.length, failed: ran.filter(t => t.status === 'failed').map(t => `${t.file} › ${t.fullName}`), empty, slowest }
}

function main() {
  const inputs = parseInputs(process.env)
  if (inputs.cpu !== 100 && process.platform !== 'linux') throw new Error('CPU below 100 needs Linux (a cgroup quota through systemd-run)')
  mkdirSync(inputs.outDir, { recursive: true })
  const results = []
  for (let n = 1; n <= inputs.repeat; n++) {
    const out = path.join(inputs.outDir, `run-${n}.json`)
    const [cmd, ...args] = command(inputs, out, { cpus: os.availableParallelism(), uid: process.getuid(), env: process.env, node: process.execPath })
    console.log(`\n=== Run ${n} of ${inputs.repeat}: ${[cmd, ...args].join(' ')}`)
    const t0 = process.hrtime.bigint()
    const r = spawnSync(cmd, args, { stdio: 'inherit' })
    if (r.error) throw r.error
    const wall = Number(process.hrtime.bigint() - t0) / 1e9
    let read = null
    try {
      read = readReport(JSON.parse(readFileSync(out, 'utf8')), inputs.files)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    results.push({ n, ok: r.status === 0 && read !== null && read.tests > 0 && read.empty.length === 0, exit: r.status ?? r.signal, wall, read })
  }
  const failed = results.filter(r => !r.ok).length
  const cell = s => String(s).replaceAll('|', '\\|')
  const lines = [
    `### Runner tests at ${inputs.cpu}% CPU: ${failed} of ${inputs.repeat} runs failed`, '',
    `Files: ${inputs.files.length ? inputs.files.map(f => `\`${f}\``).join(', ') : 'the whole suite'}${inputs.grep ? `, grep \`${inputs.grep}\`` : ''}. ${os.availableParallelism()} CPUs.`,
    '',
    '| Run | Result | Vitest exit | Tests | Wall (s) | Slowest tests (ms) | Failed or empty |', '|---|---|---|---:|---:|---|---|',
    ...results.map(r => `| ${r.n} | ${r.ok ? 'pass' : 'FAIL'} | ${r.exit} | ${r.read?.tests ?? 'no report'} | ${r.wall.toFixed(0)} | ${cell((r.read?.slowest ?? []).map(t => `${t.ms}: ${t.name.slice(0, 70)}`).join('<br>'))} | ${cell(failedCell(r))} |`),
  ]
  console.log(`\n${lines.join('\n')}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
  process.exitCode = failed ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
