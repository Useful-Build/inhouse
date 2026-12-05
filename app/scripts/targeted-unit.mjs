#!/usr/bin/env node
// targeted.yml's unit mode (codebase health round, CH-06): some Vitest files of one project, run REPEAT times, each time
// in a fresh Vitest process (a fresh worker and, unless PROP_SEED is set, fresh property seeds). Every run goes on to
// the next, so the summary says how many of the runs failed; any failed run fails this script. A run also fails when a
// named file ran no test (a mistyped path, a grep that matches nothing there): Vitest's file filter matches by
// substring and its -t skips what it doesn't match, so its own exit code can't say every named file ran.
//
// In app/: PROJECT=node|server FILES="<path> ..." [GREP=<regex>] [REPEAT=1..20] [VITE_PROP_RUNS=<n>] [PROP_SEED=<int>]
//   OUT_DIR=<dir> node scripts/targeted-unit.mjs
// Each run's inventory (scripts/test-inventory-vitest-reporter.mjs) is written to OUT_DIR/run-<n>.json. The inputs are
// checked again here (targeted.yml's check job checks them first).
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { check, toInventory } from './test-inventory.mjs'

const FILE = /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,150}\.test\.(ts|mjs)$/

export function parseInputs(env) {
  const fail = msg => { throw new Error(msg) }
  const project = env.PROJECT
  if (project !== 'node' && project !== 'server') fail(`PROJECT must be node or server; got ${JSON.stringify(project)}`)
  const files = (env.FILES ?? '').split(/\s+/).filter(Boolean).map(f => f.replace(/^app\//, ''))
  if (!files.length || files.length > 20) fail('FILES must name 1 to 20 test files')
  for (const f of files) if (!FILE.test(f) || f.includes('..')) fail(`FILES must be .test.ts or .test.mjs paths under app/; got ${JSON.stringify(f)}`)
  const repeat = Number(env.REPEAT ?? '1')
  if (!/^([1-9]|1[0-9]|20)$/.test(env.REPEAT ?? '1')) fail(`REPEAT must be 1 to 20; got ${JSON.stringify(env.REPEAT)}`)
  if (env.VITE_PROP_RUNS && !/^[1-9][0-9]{0,4}$/.test(env.VITE_PROP_RUNS)) fail(`VITE_PROP_RUNS must be 1 to 99999; got ${JSON.stringify(env.VITE_PROP_RUNS)}`)
  if (env.PROP_SEED && !/^-?[0-9]{1,10}$/.test(env.PROP_SEED)) fail(`PROP_SEED must be an integer; got ${JSON.stringify(env.PROP_SEED)}`)
  if (!env.OUT_DIR) fail('OUT_DIR must name the folder for the inventories')
  return { project, files, grep: env.GREP || undefined, repeat, outDir: env.OUT_DIR }
}

export function vitestArgs({ project, files, grep }) {
  return ['vitest', 'run', `--project=${project}`, ...(grep ? ['-t', grep] : []), '--reporter=default', '--reporter=./scripts/test-inventory-vitest-reporter.mjs', ...files]
}

function main() {
  const inputs = parseInputs(process.env)
  mkdirSync(inputs.outDir, { recursive: true })
  const results = []
  for (let n = 1; n <= inputs.repeat; n++) {
    console.log(`\n=== Run ${n} of ${inputs.repeat}: npx ${vitestArgs(inputs).join(' ')}`)
    const out = path.join(inputs.outDir, `run-${n}.json`)
    const r = spawnSync('npx', vitestArgs(inputs), { stdio: 'inherit', env: { ...process.env, TEST_INVENTORY_OUT: out } })
    if (r.error) throw r.error
    let inventory = 'no inventory written'
    let ok = r.status === 0
    try {
      const c = check(toInventory(JSON.parse(readFileSync(out, 'utf8'))), { require: inputs.files.map(f => `${inputs.project}|${f}`) })
      inventory = `${c.tests} tests${c.empty.length ? `; ran nothing in ${c.empty.join(', ')}` : ''}`
      ok &&= c.empty.length === 0
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      ok = false
    }
    results.push({ n, ok, exit: r.status ?? r.signal, inventory })
  }
  const failed = results.filter(r => !r.ok).length
  const lines = [
    `### Unit, ${inputs.project}: ${failed} of ${inputs.repeat} runs failed`, '',
    `Files: ${inputs.files.map(f => `\`${f}\``).join(', ')}${inputs.grep ? `, grep \`${inputs.grep}\`` : ''}`,
    `Property runs: ${process.env.VITE_PROP_RUNS || 'each test\'s own'}. Seed: ${process.env.PROP_SEED || 'drawn per run, printed in its log'}.`, '',
    '| Run | Result | Vitest exit | Inventory |', '|---|---|---|---|',
    ...results.map(r => `| ${r.n} | ${r.ok ? 'pass' : 'FAIL'} | ${r.exit} | ${r.inventory} |`),
  ]
  console.log(`\n${lines.join('\n')}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
  process.exitCode = failed ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
