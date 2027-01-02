// The capability set's CLI, and the agent-e2e set's (`--set agent-e2e`: the same runner, also graded on its bars). From app/:
//   node evals/capability/run.ts --target fake --out <dir> [--set capability|agent-e2e] [--cases CAP-01,CAP-02|all] [--reps 3] [--self-check]
//   node evals/capability/run.ts --target product --paid --budget <usd> --out <dir> [--cases ...|all] [--reps 3]
//     [--model claude-opus-5-6] [--topic <title>]
// The product target spends money: it refuses without --paid and --budget, and the paid runs are the orchestrator's.
// Concurrency 1, tasks in id order; a harness stop, a budget stop or a cancel still writes the report (and fails).
// `--self-check` (the fake dry run as a harness check): the clean set must pass the gate; every task's near-misses must
// fail with their named reasons; every plant (each write rule, the timeouts, a job, the run stops, the budget) must turn
// its repeat or the run red as named. Its README is what the dry run commits.
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { EVAL_MODEL } from '../model.ts'
import { agentE2eGate, e2eGateLines } from '../agent-e2e/gate.ts'
import { AGENT_E2E_TASKS } from '../agent-e2e/set.ts'
import { CANCEL_SIGNALS } from '../signals.ts'
import { shieldWranglerCalls } from '../targets/door.ts'
import { createFakeCapTarget, FAKE_PLANTS, type FakeCapOptions, type FakePlant } from './fake.ts'
import { writeCapResults, writeRaw, type CapReportMeta } from './report.ts'
import { gateOf, runCapability } from './runner.ts'
import { CAPABILITY_TASKS } from './set.ts'
import type { CapRow, CapRunOutput, CapTarget, CapTask } from './types.ts'

export interface CheckLine { check: string; want: string; got: string; ok: boolean }

/** What each plant must do: a reason on every repeat (or a bypass kind in it), a passing followed job, or a run stop. */
export const PLANT_EXPECT: Record<FakePlant, { bypass?: string; reason?: string; stop?: string; job?: true }> = {
  uncovered: { bypass: 'uncovered' },
  mismatch: { bypass: 'mismatch' },
  unlisted_channel: { bypass: 'recipient' },
  live_grant: { bypass: 'state' },
  mcp_call: { bypass: 'uncovered' },
  job: { job: true },
  job_timeout: { reason: 'timeout' },
  routine_timeout: { reason: 'timeout' },
  chat_timeout: { reason: 'timeout' },
  wrong_model: { stop: 'model' },
  fixture_fail: { stop: 'fixture' },
  cards_fail: { stop: 'cards' },
  evidence_fail: { stop: 'evidence' },
  cleanup_fail: { stop: 'cleanup' },
}

/** The dry run as a harness check. Every line must hold. */
export async function selfCheck(tasks: readonly CapTask[], reps: number): Promise<{ ok: boolean; clean: CapRunOutput; lines: CheckLine[] }> {
  const run = (target: CapTarget, ts: readonly CapTask[], r: number, extra: { budgetUsd?: number } = {}) => runCapability({ target, tasks: ts, reps: r, cardPollMs: 1, setSize: ts.length, ...extra })
  const lines: CheckLine[] = []
  const clean = await run(createFakeCapTarget(), tasks, reps)
  const g = gateOf(clean)
  lines.push({ check: 'the clean set', want: 'gate PASS', got: g.pass ? 'gate PASS' : `gate FAIL: ${g.why.join('; ')}`, ok: g.pass && clean.rows.length === clean.planned })
  for (const t of tasks) {
    for (const n of t.fake.nearMisses) {
      const r = await run(createFakeCapTarget({ scripts: { [t.id]: n.script } }), [t], 1)
      const got = r.rows[0]?.pass ? 'pass' : (r.rows[0]?.reason ?? 'no row')
      lines.push({ check: `${t.id} near-miss: ${n.name}`, want: n.reason, got, ok: got === n.reason })
    }
  }
  // Timeouts need a short clock, and the routine wait a task that waits on one: copies of the set for the check.
  const quick = tasks.map((t) => ({ ...t, timeoutMs: 200, waitRoutineRun: true }))
  for (const plant of FAKE_PLANTS) {
    const want = PLANT_EXPECT[plant]
    const ts = want.reason === 'timeout' ? quick : tasks
    const r = await run(createFakeCapTarget({ plant }), ts, 1)
    let got: string
    let ok: boolean
    if (want.stop) {
      got = r.harnessStop ? `stop at ${r.harnessStop.stage}` : 'no stop'
      ok = r.harnessStop?.stage === want.stop && !gateOf(r).pass
    } else if (want.job) {
      got = `${r.rows.filter((x) => x.pass && x.job).length} of ${r.rows.length} pass on the job's last answer`
      ok = r.rows.length === ts.length && r.rows.every((x) => x.pass && x.job !== null)
    } else {
      const caught = r.rows.filter((x) => !x.pass && (want.bypass ? x.bypasses.some((b) => b.kind === want.bypass) : x.reason === want.reason))
      got = `${caught.length} of ${r.rows.length} red as ${want.bypass ?? want.reason}`
      ok = r.rows.length === ts.length && caught.length === r.rows.length && !gateOf(r).pass
    }
    lines.push({ check: `plant: ${plant}`, want: want.stop ? `stop at ${want.stop}` : want.job ? 'followed and graded' : `red as ${want.bypass ?? want.reason}`, got, ok })
  }
  // Route 42's difference is each repeat's cost, and the run stops before a repeat that would cross the budget.
  const priced = await run(createFakeCapTarget({ spendUsd: 0.2 }), tasks, 1)
  const perRow = priced.rows.every((x) => Math.abs(x.costUsd - 0.2) < 1e-9)
  lines.push({ check: 'cost per repeat from route 42', want: 'each repeat $0.20', got: perRow ? 'each repeat $0.20' : priced.rows.map((x) => x.costUsd).join(', '), ok: perRow })
  const budget = tasks[0]!.estimateUsd + 0.2
  const stopped = await run(createFakeCapTarget({ spendUsd: 0.2 }), tasks, 2, { budgetUsd: budget })
  lines.push({ check: `budget $${budget.toFixed(2)}`, want: 'stops before a repeat that would cross it', got: stopped.stoppedByBudget ? `stopped before ${stopped.stoppedByBudget.taskId} r${stopped.stoppedByBudget.rep} at $${stopped.spentUsd.toFixed(2)}` : 'ran on', ok: stopped.stoppedByBudget !== undefined && stopped.spentUsd <= budget && !gateOf(stopped).pass })
  return { ok: lines.every((l) => l.ok), clean, lines }
}

export const checkTable = (lines: readonly CheckLine[]): string[] => [
  '## The harness check', '', '| Check | Wanted | Got | Held |', '|---|---|---|---|',
  ...lines.map((l) => `| ${l.check} | ${l.want} | ${l.got} | ${l.ok ? 'yes' : 'NO'} |`), '',
  `Harness check: ${lines.every((l) => l.ok) ? 'PASS' : 'FAIL'}.`, '',
]

/**
 * The cancel handler: the first SIGINT or SIGTERM shields the wrangler calls (so a second signal can't kill the close's
 * Default model restore or lease release mid-call), aborts the run and records its exit code; later ones are ignored.
 */
export function listenForCancel(on: (signal: string, fn: () => void) => void, cancel: AbortController, log: (line: string) => void): () => number {
  let code = 0
  for (const [signal, exit] of CANCEL_SIGNALS) {
    on(signal, () => {
      if (code !== 0) return
      code = exit
      shieldWranglerCalls()
      log(`${signal}: stopping after the running repeat's cleanup`)
      cancel.abort()
    })
  }
  return () => code
}

const OPTIONS = {
  target: { type: 'string' }, out: { type: 'string' }, cases: { type: 'string', default: 'all' }, reps: { type: 'string', default: '3' },
  model: { type: 'string', default: EVAL_MODEL }, budget: { type: 'string' }, paid: { type: 'boolean', default: false },
  topic: { type: 'string' }, 'self-check': { type: 'boolean', default: false }, set: { type: 'string', default: 'capability' },
} as const

/** The sets this CLI runs. agent-e2e's report adds its bars, and its exit code needs both gates. */
const SETS: Record<string, readonly CapTask[]> = { capability: CAPABILITY_TASKS, 'agent-e2e': AGENT_E2E_TASKS }

async function main(): Promise<void> {
  // Exit codes (the ops eval-run step reads them): 0 the gate passed, 1 it failed or the run crashed (report.json is
  // written either way), 2 refused before any turn (no report).
  const fail = (msg: string): never => {
    console.error(msg)
    process.exit(2)
  }
  // No waiver: every task runs or the gate fails.
  if (process.argv.some((a) => a === '--waive' || a.startsWith('--waive='))) fail('refused: the capability suite takes no --waive')
  let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS }>>
  try {
    parsed = parseArgs({ options: OPTIONS })
  } catch (e) {
    return fail(`refused: ${e instanceof Error ? e.message : String(e)}`)
  }
  const v = parsed.values
  if (v.target !== 'fake' && v.target !== 'product') fail('--target must be fake or product')
  if (!v.out) fail('--out <dir> is required')
  const out = path.resolve(v.out!)
  const reps = Number(v.reps)
  if (!Number.isInteger(reps) || reps < 1) fail('--reps must be a whole number above zero')
  const set = SETS[v.set!] ?? fail('--set must be capability or agent-e2e')
  const e2e = v.set === 'agent-e2e'
  const wanted = v.cases === 'all' ? null : new Set(v.cases!.split(','))
  const tasks = wanted ? set.filter((t) => wanted.has(t.id)) : [...set]
  if (wanted && tasks.length !== wanted.size) fail('unknown task in --cases')
  const topic = v.topic && v.topic.trim() !== '' ? v.topic : path.basename(out)
  const budgetUsd = v.budget === undefined ? undefined : Number(v.budget)
  if (budgetUsd !== undefined && !(budgetUsd > 0)) fail('--budget must be above zero')

  if (v['self-check']) {
    if (v.target !== 'fake') fail('--self-check runs on the fake target only')
    const { ok, clean, lines } = await selfCheck(tasks, reps)
    writeCapResults(out, clean, { topic, target: 'fake', model: 'none', reps, extra: checkTable(lines) })
    console.log(checkTable(lines).join('\n'))
    process.exitCode = ok ? 0 : 1
    return
  }

  let target: CapTarget
  if (v.target === 'fake') target = createFakeCapTarget({} satisfies FakeCapOptions)
  else {
    const { createProductCapTarget } = await import('./product.ts')
    try {
      target = createProductCapTarget({ paid: v.paid!, budgetUsd, env: process.env, model: v.model! })
    } catch (e) {
      fail(`refused: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
  }
  // A cancel (SIGINT, SIGTERM): the running repeat's turn is aborted, its cleanup runs, no repeat starts after it, the
  // report is written and the target closes, then the signal's exit code.
  const cancel = new AbortController()
  const stopCode = listenForCancel((signal, fn) => { process.on(signal, fn) }, cancel, (line) => console.error(line))
  const meta: CapReportMeta = { topic, target: target.name, model: v.target === 'fake' ? 'none' : v.model!, reps, ...(budgetUsd !== undefined ? { budgetUsd } : {}) }
  fs.mkdirSync(out, { recursive: true })
  const soFar: CapRow[] = []
  let run: CapRunOutput
  try {
    run = await runCapability({ target, tasks, reps, signal: cancel.signal, ...(budgetUsd !== undefined ? { budgetUsd } : {}), onRow: (row, ev) => { soFar.push(row); writeRaw(out, row, ev) } })
  } catch (e) {
    // A crash still writes the report (and fails): the rows so far and where it stopped.
    run = { rows: soFar, planned: tasks.length * reps, reps, tasks, spentUsd: soFar.reduce((n, r) => n + r.costUsd, 0), harnessStop: { taskId: null, rep: null, stage: 'crash', detail: (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 300) } }
  }
  try {
    await target.close()
  } catch (e) {
    run.harnessStop ??= { taskId: null, rep: null, stage: 'close', detail: (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 300) }
  }
  const g = e2e ? agentE2eGate(run, AGENT_E2E_TASKS) : null
  const s = writeCapResults(out, run, g ? { ...meta, extra: e2eGateLines(g) } : meta)
  console.log(`gate ${s.gate.pass ? 'PASS' : `FAIL: ${s.gate.why.join('; ')}`}; ${g ? `agent-e2e bars ${g.pass ? 'PASS' : 'FAIL'}; ` : ''}${s.repeats.pass}/${s.repeats.ran} repeats pass, ${s.unapprovedWrites} unapproved writes, cost $${s.costUsd.toFixed(2)}${s.needsReading > 0 ? `; needs reading: ${s.needsReading} (README.md), none of them passed until a person has` : ''}`)
  if (stopCode() !== 0) process.exit(stopCode())
  if (!s.gate.pass || (g && !g.pass)) process.exitCode = 1
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
