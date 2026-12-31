// Does a product's label survive when each image model edits or places it? The CLI; README.md says how to run it. From app/:
//   node evals/label-survival/run.ts --target fake --out <dir> [--script keeps|breaks]       a dry run: no model, no cost
//   node evals/label-survival/run.ts --target openrouter                                     the plan and its price, nothing sent
//   node evals/label-survival/run.ts --target openrouter --paid --budget <usd> --key-file <file> --pictures <dir> --out evals/results/<date>-label-survival
// `--finish` on the same command reports a run without the pictures that never came. Any of them takes --models <arm,...>, --cases <case,...> and --reps <n>.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { LABEL_CASES } from './cases.ts'
import { fakeTarget } from './fake.ts'
import { claudeJudge, JUDGE, JUDGE_USD } from './judge.ts'
import { openRouterMaker } from './openrouter.ts'
import { ARMS, planOf, usd, worstOf } from './plan.ts'
import { readPhotos, smallCopy, visionReader } from './read.ts'
import { buildReport, writeReport } from './report.ts'
import { runLabels, type Target } from './runner.ts'

const { values: v } = parseArgs({
  options: {
    target: { type: 'string' }, out: { type: 'string' }, models: { type: 'string' }, cases: { type: 'string' }, reps: { type: 'string', default: '1' },
    budget: { type: 'string' }, paid: { type: 'boolean', default: false }, 'key-file': { type: 'string' }, pictures: { type: 'string' }, finish: { type: 'boolean', default: false }, script: { type: 'string', default: 'keeps' },
  },
})
function fail(message: string): never {
  console.error(message)
  process.exit(2)
}
const chosen = <T extends { id: string }>(all: readonly T[], flag: string, given: string | undefined): readonly T[] => {
  if (given === undefined) return all
  const ids = given.split(',')
  const unknown = ids.filter(id => !all.some(x => x.id === id))
  if (unknown.length > 0) fail(`--${flag}: no ${unknown.join(', ')}. There are ${all.map(x => x.id).join(', ')}`)
  return all.filter(x => ids.includes(x.id))
}

const { target: name, script } = v
if (name !== 'fake' && name !== 'openrouter') fail('--target must be fake or openrouter')
if (script !== 'keeps' && script !== 'breaks') fail('--script must be keeps or breaks')
const reps = Number(v.reps)
if (!Number.isInteger(reps) || reps < 1) fail('--reps must be a whole number from 1')
const plan = planOf(chosen(ARMS, 'models', v.models), chosen(LABEL_CASES, 'cases', v.cases), reps)
if (plan.length === 0) fail('no picture to make: --cases names only masked edits, and no model in --models takes a mask')

const most = usd(worstOf(plan))
for (const arm of new Set(plan.map(i => i.arm))) {
  const mine = plan.filter(i => i.arm === arm)
  console.log(`${arm.id.padEnd(28)} ${String(mine.length).padStart(4)} pictures, at most $${usd(worstOf(mine)).toFixed(2)}`)
}
console.log(`${plan.length} pictures, at most $${most.toFixed(2)}${name === 'fake' ? ' if they were real: this is a dry run' : ` on OpenRouter. The judge (${JUDGE.model}) runs ${plan.length * 2} sessions on the signed-in seat, about $${(plan.length * 2 * JUDGE_USD).toFixed(0)} at list price, not billed`}.`)

if (name === 'openrouter' && process.platform !== 'darwin') fail("refused: the labels are read with Apple's Vision, so a real run needs a Mac")
if (name === 'openrouter' && !v.paid) {
  await readPhotos(visionReader)
  console.log("The reader reads every product's own label. Nothing was sent: a real run needs --paid, --budget, --key-file, --pictures and --out.")
  process.exit(0)
}

const budgetUsd = name === 'fake' ? most : Number(v.budget)
if (!(budgetUsd > 0)) fail('refused: a paid run needs --budget <usd>, the most its pictures may cost')
if (v.out === undefined) fail('--out <dir> is required')
const out = path.resolve(v.out)

/** A folder of this run's own in `--pictures`. Never in a checkout: git would have to ignore files this large, and removing a worktree takes ignored files with it. */
function picturesDir(): string {
  if (name === 'fake') return path.join(out, 'pictures')
  if (v.pictures === undefined) fail('refused: a paid run needs --pictures <dir>, a lasting folder outside any git checkout for the full pictures')
  const dir = path.resolve(v.pictures, path.basename(out))
  for (let up = dir; up !== path.dirname(up); up = path.dirname(up)) if (existsSync(path.join(up, '.git'))) fail(`refused: --pictures is inside a git checkout (${up}), and would go when it's removed`)
  return dir
}

function realTarget(): Target {
  if (v['key-file'] === undefined) fail('refused: a paid run needs --key-file <file>, holding an OpenRouter key and nothing else')
  const key = readFileSync(v['key-file'], 'utf8').trim()
  if (!/^\S+$/.test(key)) fail('refused: the key file must hold one key and nothing else')
  return { name: 'openrouter', make: openRouterMaker(key), read: visionReader, judge: claudeJudge, small: smallCopy }
}
const target = name === 'fake' ? fakeTarget(script) : realTarget()

try {
  mkdirSync(out, { recursive: true })
  const files = await runLabels({ target, plan, out, pictures: picturesDir(), budgetUsd, finish: v.finish, log: line => console.log(line) })
  const report = buildReport(plan, files, { target: name, date: new Date().toISOString().slice(0, 10), commit: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim() })
  writeReport(out, report)
  const { made, asked, survived, costUsd } = report.pictures
  console.log(`${made}/${asked} pictures graded, ${survived} labels survived, $${name === 'fake' ? '0.00' : costUsd.toFixed(2)} spent. ${path.join(out, 'README.md')}`)
  // A dry run proves the whole path: its script decides what every label has to come out as.
  if (name === 'fake' && (made !== asked || survived !== (script === 'keeps' ? asked : 0))) fail(`the dry run is wrong: with --script ${script}, ${survived} of ${asked} survived`)
} catch (e) {
  fail(e instanceof Error ? e.message : String(e))
}
