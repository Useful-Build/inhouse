#!/usr/bin/env node
// targeted.yml's unit mode (codebase health round, CH-06): some Vitest files of one project, run REPEAT times, each time
// in a fresh Vitest process (a fresh worker and, unless PROP_SEED is set, fresh property seeds). Every run goes on to
// the next, so the summary says how many of the runs failed; any failed run fails this script. A run also fails when a
// named file ran no test (a mistyped path, a grep that matches nothing there): Vitest's file filter matches by
// substring and its -t skips what it doesn't match, so its own exit code can't say every named file ran.
//
// In app/: PROJECT=node|server FILES="<path> ..." [GREP=<regex>] [REPEAT=1..20] [VITE_PROP_RUNS=<n>] [PROP_SEED=<int>]
//   [SWITCHES="<switch> ..."] OUT_DIR=<dir> node scripts/targeted-unit.mjs
// or PROJECT=all with no FILES: the whole unit suite, every project, as ci.yml's unit job runs it (the A/B unit, CH-46).
// SWITCHES turns on vitest.config.ts's unit-internals switches for these runs (CH-46; off unless named):
//   workers=<2..8> (UNIT_MAX_WORKERS), node_no_isolate (UNIT_NODE_NO_ISOLATE=1),
//   deps_optimizer=<pkg>,<pkg>... (UNIT_DEPS_OPTIMIZER), server_pure (UNIT_SERVER_PURE=1).
// Each run's inventory (scripts/test-inventory-vitest-reporter.mjs) is written to OUT_DIR/run-<n>.json and its metrics
// (scripts/unit-metrics-vitest-reporter.mjs, CH-44) to OUT_DIR/metrics-<n>.json. The inputs are checked again here
// (targeted.yml's check job checks them first).
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { check, toInventory } from './test-inventory.mjs'

const FILE = /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,150}\.test\.(ts|mjs)$/

const SWITCHES = {
  workers: { env: 'UNIT_MAX_WORKERS', value: /^[2-8]$/ },
  node_no_isolate: { env: 'UNIT_NODE_NO_ISOLATE' },
  deps_optimizer: { env: 'UNIT_DEPS_OPTIMIZER', value: /^[@a-z0-9][\w@./-]*(,[@a-z0-9][\w@./-]*)*$/ },
  server_pure: { env: 'UNIT_SERVER_PURE' },
}

/** SWITCHES ("workers=3 server_pure") as the environment vitest.config.ts reads; throws on an unknown or malformed one. */
export function parseSwitches(text = '') {
  const env = {}
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const [name, value, extra] = word.split('=')
    const sw = SWITCHES[name]
    if (!sw || extra !== undefined) throw new Error(`SWITCHES: unknown switch ${JSON.stringify(word)} (one of ${Object.keys(SWITCHES).join(', ')})`)
    if (sw.value ? !(value !== undefined && sw.value.test(value)) : value !== undefined) throw new Error(`SWITCHES: ${JSON.stringify(word)} ${sw.value ? `needs a value matching ${sw.value}` : 'takes no value'}`)
    if (sw.env in env) throw new Error(`SWITCHES: ${name} given twice`)
    env[sw.env] = sw.value ? value : '1'
  }
  return env
}

export function parseInputs(env) {
  const fail = msg => { throw new Error(msg) }
  const project = env.PROJECT
  if (project !== 'node' && project !== 'server' && project !== 'all') fail(`PROJECT must be node, server or all; got ${JSON.stringify(project)}`)
  const files = (env.FILES ?? '').split(/\s+/).filter(Boolean).map(f => f.replace(/^app\//, ''))
  if (project === 'all' ? files.length : !files.length || files.length > 20) fail(project === 'all' ? 'PROJECT=all runs the whole suite: no FILES' : 'FILES must name 1 to 20 test files')
  for (const f of files) if (!FILE.test(f) || f.includes('..')) fail(`FILES must be .test.ts or .test.mjs paths under app/; got ${JSON.stringify(f)}`)
  const repeat = Number(env.REPEAT ?? '1')
  if (!/^([1-9]|1[0-9]|20)$/.test(env.REPEAT ?? '1')) fail(`REPEAT must be 1 to 20; got ${JSON.stringify(env.REPEAT)}`)
  if (env.VITE_PROP_RUNS && !/^[1-9][0-9]{0,4}$/.test(env.VITE_PROP_RUNS)) fail(`VITE_PROP_RUNS must be 1 to 99999; got ${JSON.stringify(env.VITE_PROP_RUNS)}`)
  if (env.PROP_SEED && !/^-?[0-9]{1,10}$/.test(env.PROP_SEED)) fail(`PROP_SEED must be an integer; got ${JSON.stringify(env.PROP_SEED)}`)
  if (!env.OUT_DIR) fail('OUT_DIR must name the folder for the inventories')
  const switches = parseSwitches(env.SWITCHES)
  if (project === 'all' && env.GREP) fail('PROJECT=all runs the whole suite: no GREP')
  return { project, files, grep: env.GREP || undefined, repeat, outDir: env.OUT_DIR, switches }
}

/** server_pure moves the binding-free server files into server-pure (vitest.config.ts): a server run runs both. */
export function vitestArgs({ project, files, grep, switches = {} }) {
  const projects = project === 'all' ? [] : project === 'server' && switches.UNIT_SERVER_PURE ? ['--project=server', '--project=server-pure'] : [`--project=${project}`]
  return ['vitest', 'run', ...projects, ...(grep ? ['-t', grep] : []), '--reporter=default', '--reporter=./scripts/test-inventory-vitest-reporter.mjs', '--reporter=./scripts/unit-metrics-vitest-reporter.mjs', ...files]
}

/** Every project a whole run must run; a file run, each named file in its project (or server-pure's, when moved). */
export function requiredSelectors({ project, files, switches = {} }) {
  if (project === 'all') return ['node', 'server', ...(switches.UNIT_SERVER_PURE ? ['server-pure'] : [])]
  return files.map(f => `${project}|${f}`)
}

function main() {
  const inputs = parseInputs(process.env)
  mkdirSync(inputs.outDir, { recursive: true })
  const results = []
  for (let n = 1; n <= inputs.repeat; n++) {
    console.log(`\n=== Run ${n} of ${inputs.repeat}: npx ${vitestArgs(inputs).join(' ')}`)
    const out = path.join(inputs.outDir, `run-${n}.json`)
    const metricsOut = path.join(inputs.outDir, `metrics-${n}.json`)
    const r = spawnSync('npx', vitestArgs(inputs), { stdio: 'inherit', env: { ...process.env, ...inputs.switches, TEST_INVENTORY_OUT: out, UNIT_METRICS_OUT: metricsOut } })
    if (r.error) throw r.error
    let inventory = 'no inventory written'
    let ok = r.status === 0
    try {
      // A moved file (server_pure) runs in server-pure: a named server file may be found in either.
      const run = toInventory(JSON.parse(readFileSync(out, 'utf8')))
      const merged = inputs.switches.UNIT_SERVER_PURE && inputs.project === 'server' ? { ...run, tests: run.tests.map(t => (t.project === 'server-pure' ? { ...t, project: 'server' } : t)) } : run
      const c = check(merged, { require: requiredSelectors(inputs) })
      inventory = `${c.tests} tests${c.empty.length ? `; ran nothing in ${c.empty.join(', ')}` : ''}`
      ok &&= c.empty.length === 0
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      ok = false
    }
    let wall = 'n/a', memory = 'n/a'
    try {
      const m = JSON.parse(readFileSync(metricsOut, 'utf8'))
      wall = String(m.wall)
      memory = m.memory ? String(m.memory.peakInUseMb) : 'n/a'
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    results.push({ n, ok, exit: r.status ?? r.signal, inventory, wall, memory })
  }
  const failed = results.filter(r => !r.ok).length
  const lines = [
    `### Unit, ${inputs.project}: ${failed} of ${inputs.repeat} runs failed`, '',
    `Files: ${inputs.files.length ? inputs.files.map(f => `\`${f}\``).join(', ') : 'the whole suite'}${inputs.grep ? `, grep \`${inputs.grep}\`` : ''}`,
    `Property runs: ${process.env.VITE_PROP_RUNS || 'each test\'s own'}. Seed: ${process.env.PROP_SEED || 'drawn per run, printed in its log'}.`,
    `Switches: ${Object.entries(inputs.switches).map(([k, v]) => `${k}=${v}`).join(' ') || 'none (the default config)'}.`, '',
    '| Run | Result | Vitest exit | Inventory | Wall (s) | Peak memory in use (MB) |', '|---|---|---|---|---:|---:|',
    ...results.map(r => `| ${r.n} | ${r.ok ? 'pass' : 'FAIL'} | ${r.exit} | ${r.inventory} | ${r.wall} | ${r.memory} |`),
  ]
  console.log(`\n${lines.join('\n')}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
  process.exitCode = failed ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
