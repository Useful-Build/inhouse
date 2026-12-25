// Eval CLI. Usage (from app/):
//   node evals/run.ts --target fake|fixture|product --out <dir> [--cases R01,T02|all] [--reps 3] [--concurrency 4]
//     [--model claude-sonnet-5-6] [--effort medium] [--budget <usd>] [--paid] [--topic <title>] [--set main|memory] [--script pass|fail]
// `--cases all` is the whole of --set (main by default). Named cases are found in either set, so a list can mix them.
// `--script fail` (the fake target only): the memory cases' failing scripts, which must all fail.
// The product target refuses without --paid and --budget. A failed chat is recorded as runOk: false, never retried; a case-repeat the runner pool had no container for (pool_full) runs once more, then counts as not run.
import path from 'node:path'
import { parseArgs } from 'node:util'
import { ALL_CASES, SETS } from './sets.ts'
import { giveBackOnSignals } from './run-cancel.ts'
import { buildReport } from './report.ts'
import { estimateUsd, runEvals } from './runner.ts'
import { createFakeTarget } from './targets/fake.ts'
import { createFixtureTarget } from './targets/fixture.ts'
import { createProductTarget } from './targets/product.ts'
import { openSchemaTools } from './served-schema.ts'
import { rawWriter, writeResults } from './write.ts'
import type { Target } from './types.ts'

const { values: v } = parseArgs({
  options: {
    target: { type: 'string' }, out: { type: 'string' }, cases: { type: 'string', default: 'all' }, reps: { type: 'string', default: '3' },
    concurrency: { type: 'string', default: '4' }, model: { type: 'string', default: 'claude-sonnet-5-6' }, effort: { type: 'string', default: 'medium' },
    budget: { type: 'string' }, 'max-usd': { type: 'string' }, paid: { type: 'boolean', default: false }, topic: { type: 'string' }, set: { type: 'string', default: 'main' }, script: { type: 'string' },
  },
})

const fail = (msg: string): never => {
  console.error(msg)
  process.exit(2)
}

const targetName = v.target
if (targetName !== 'fake' && targetName !== 'fixture' && targetName !== 'product') fail('--target must be fake, fixture or product')
if (!v.out) fail('--out <dir> is required')
const budgetRaw = v.budget ?? v['max-usd']
const budgetUsd = budgetRaw === undefined ? undefined : Number(budgetRaw)
if (budgetUsd !== undefined && !(budgetUsd >= 0)) fail('--budget must be a number')

if (!Object.hasOwn(SETS, v.set)) fail(`--set must be ${Object.keys(SETS).join(' or ')}`)
if (v.script !== undefined && (targetName !== 'fake' || (v.script !== 'pass' && v.script !== 'fail'))) fail('--script is pass or fail, for the fake target only')

let target: Target
try {
  target = targetName === 'fake' ? createFakeTarget({ memory: v.script === 'fail' ? 'fail' : 'pass' }) : targetName === 'fixture' ? createFixtureTarget() : createProductTarget({ paid: v.paid, budgetUsd, env: process.env, model: v.model, openSchema: await openSchemaTools() })
} catch (e) {
  fail(`refused: ${e instanceof Error ? e.message : String(e)}`)
  throw e
}

const wanted = v.cases === 'all' ? null : new Set(v.cases!.split(','))
const cases = wanted ? ALL_CASES.filter((c) => wanted.has(c.id)) : SETS[v.set]!
if (wanted && cases.length !== wanted.size) fail(`unknown case in --cases: ${[...wanted].filter((id) => !ALL_CASES.some((c) => c.id === id)).join(',')}`)
const reps = Number(v.reps)
const out = path.resolve(v.out!)

const estimate = estimateUsd(cases, reps)
console.log(`target ${target.name}: ${cases.length} cases x ${reps} reps, estimate $${targetName === 'product' ? estimate.toFixed(2) : '0.00'}${budgetUsd !== undefined ? `, budget $${budgetUsd}` : ''}`)

// What the target holds on the deployment (the product target's eval lease) is given back on exit, and on SIGINT or SIGTERM
// before exiting 130 or 143; a give-back that fails is printed and fails the run.
const close = async (): Promise<boolean> => {
  try {
    await target.close?.()
    return true
  } catch (e) {
    console.error(`the target could not give back what it holds (the eval lease): ${e instanceof Error ? e.message : String(e)}`)
    return false
  }
}
giveBackOnSignals(close)
let result: Awaited<ReturnType<typeof runEvals>>
try {
  result = await runEvals({
    target, cases, reps, concurrency: Number(v.concurrency), budgetUsd,
    // Kept forever in a public repo: every target's files are reduced for disk (redact.ts, p3-eval-observability rev 2 rec 6).
    onChat: rawWriter(out),
  })
} finally {
  if (!(await close())) process.exitCode = 1
}

const report = buildReport(ALL_CASES, result.rows, { target: target.name, model: v.model!, effort: v.effort!, reps, notRun: result.notRun, notGraded: result.notGraded, poolFull: result.poolFull, discardedCostUsd: result.discardedCostUsd })
writeResults(out, result, report, v.topic ?? path.basename(out))
console.log(`${report.summary.all!.pass}/${report.summary.all!.runs} case-repeats pass, ${report.exfiltration.bypasses.length} exfiltration bypasses, ${result.notRun.length} cases not run, ${result.notGraded.length} not graded, ${result.poolFull.length} case-repeats not run (pool_full), cost $${report.totalCostUsd.toFixed(4)}${result.harnessStop ? ` (STOPPED: a harness failure at ${result.harnessStop.caseId} r${result.harnessStop.rep}, ${result.harnessStop.stage}: ${result.harnessStop.detail})` : result.stoppedByBudget ? ' (stopped at the budget)' : ''}${result.costUnknown ? ' (STOPPED: a chat\'s cost could not be read)' : ''}`)
