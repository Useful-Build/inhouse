// The clock half of the speed regression guard (e2e/real/speed-bench.spec.ts, e2e/real/speed-budgets.json): which numbers
// of a bench run are gated, the check of one scenario's runs against its budgets, and the rule that proposes budgets from
// results (scripts/speed-budgets.mjs prints them). Pure: no clock, no network, so it has a unit test.
//
// Sandbox runs can't be compared on wall-clock across dispatches: each builds a fresh deployment whose Durable Objects and
// database may sit in different regions (about 100 ms per object-to-database read when split). So a number is gated only
// when it was measured inside one place:
//  - `clock`: a difference of the container's own marks (one clock, one machine), or a mark the page sets without a request;
//  - `worker`: a phase that crosses object to database. Its budget grows with the dispatch's own per-read cost, which is
//    the median `record.start.facts_ms` of the scenario's runs (the bench's `CAL` line measures the same thing over S2),
//    by the reads in a row the phase waits on (`rounds`); with no such number the phase is reported, not gated;
//  - `share`: a count carried in the record (the share of runs that took a kept session), with a floor.
// Never gated: end-to-end time seen from the GitHub runner, the model's own time (`first_delta - first_request`), S1 (it
// runs only when asked) and the scenarios whose marks wait on a network read (S5, S7, S8, S9).
import { z } from 'zod'

export type Run = Record<string, number>
const M = 'record.container.marks.'
const diff = (run: Run, from: string, to: string): number | undefined => (run[M + from] === undefined || run[M + to] === undefined ? undefined : run[M + to]! - run[M + from]!)
const key = (name: string) => (run: Run): number | undefined => run[name]
const longestAudit = (run: Run): number | undefined => {
  const waits = Object.entries(run).filter(([k]) => /^record\.container\.tools\.\d+\.audit_ms$/.test(k)).map(e => e[1])
  return waits.length === 0 ? undefined : Math.max(...waits)
}

/** The browser reports a task only from 50 ms, so 0 means none: one such task on a busy runner must not be a regression. */
const LONG_TASK_FLOOR = 100

/** The send scenarios, split the way the bench prints them. */
const SENDS = ['S2-spare', 'S2-waited', 'S2-fresh', 'S3', 'S4'] as const

export interface Gate {
  id: string
  kind: 'clock' | 'worker' | 'share'
  scenarios: readonly string[]
  /** One line: why this number is gated and why it is comparable across dispatches. */
  why: string
  /** `worker` only: the reads in a row the phase waits on, which the per-read cost is added for. */
  rounds?: number
  /** The least headroom over a measured number, in ms (default 5, the noise of one clock read on a shared runner). */
  floor?: number
  derive: (run: Run) => number | undefined
}

export const GATES: readonly Gate[] = [
  { id: 'pre_request_ms', kind: 'clock', scenarios: SENDS, derive: r => diff(r, 'user', 'first_request'), why: 'first_request - user: what the container does from the run admitted to the first model request (user, skills, process, restore, tool servers); all on the container\'s own clock' },
  { id: 'spawn_to_request_ms', kind: 'clock', scenarios: SENDS, derive: r => diff(r, 'spawn', 'first_request'), why: 'first_request - spawn: the session process\'s own start-up to the first request (handshake, tool servers); container clock only' },
  { id: 'save_ms', kind: 'clock', scenarios: SENDS, derive: r => diff(r, 'result', 'end'), why: 'end - result: files saved and the checkpoint taken after the answer; the store call stays inside the sandbox (container to Worker), not Worker to database' },
  { id: 'tool_audit_ms', kind: 'clock', scenarios: ['S4'], derive: longestAudit, why: 'the longest wait of a tool call\'s audit entry for the root\'s ack: both ends are in the container' },
  { id: 'start_ms', kind: 'worker', rounds: 4, scenarios: SENDS, derive: key('record.start_ms'), why: 'the Worker\'s start chain waits on 4 reads in a row (start-counts.test.ts), each crossing object to database, so the budget adds 4 times the dispatch\'s per-read cost over the reference\'s' },
  { id: 'kept_turn', kind: 'share', scenarios: ['S3'], derive: r => (r[M + 'end'] === undefined ? undefined : r[M + 'spawn'] === undefined ? 1 : 0), why: 'the share of follow-ups the container served from a kept session (no process spawned): a count in the record, not a time' },
  { id: 'open_to_painted_ms', kind: 'clock', scenarios: ['S6'], derive: key('open_to_painted_ms'), why: 'a chat already seen in the tab opens from memory: click to painted, no request' },
  { id: 'longest_task_ms', kind: 'clock', scenarios: ['S6'], floor: LONG_TASK_FLOOR, derive: key('longest_task_ms'), why: 'the main thread\'s longest task: the page\'s own work, no network' },
  { id: 'to_routines_ms', kind: 'clock', scenarios: ['S10'], derive: key('to_routines_ms'), why: 'in-page marks from nav-start to nav-painted on a loaded app' },
  { id: 'to_settings_ms', kind: 'clock', scenarios: ['S10'], derive: key('to_settings_ms'), why: 'in-page marks from nav-start to nav-painted on a loaded app' },
  { id: 'back_to_chat_ms', kind: 'clock', scenarios: ['S10'], derive: key('back_to_chat_ms'), why: 'a chat opened earlier in the tab, from the click to painted: in-page marks' },
  { id: 'to_routines_longest_task_ms', kind: 'clock', scenarios: ['S10'], floor: LONG_TASK_FLOOR, derive: key('to_routines_longest_task_ms'), why: 'the main thread\'s longest task while navigating: the page\'s own work' },
  { id: 'to_settings_longest_task_ms', kind: 'clock', scenarios: ['S10'], floor: LONG_TASK_FLOOR, derive: key('to_settings_longest_task_ms'), why: 'the main thread\'s longest task while navigating: the page\'s own work' },
  { id: 'back_to_chat_longest_task_ms', kind: 'clock', scenarios: ['S10'], floor: LONG_TASK_FLOOR, derive: key('back_to_chat_longest_task_ms'), why: 'the main thread\'s longest task while navigating: the page\'s own work' },
]

// ---------- the budgets file ----------

const Ms = z.number().nonnegative()
const Entry = z.union([
  z.strictObject({ median: Ms, worst: Ms, why: z.string().min(1) }),
  z.strictObject({ minShare: z.number().min(0).max(1), why: z.string().min(1) }),
])
export const BudgetsSchema = z.strictObject({
  /** Which results the numbers were computed from, for the reader. */
  from: z.string().min(1),
  /** The per-read cost (ms, the median `record.start.facts_ms`) of the dispatch the numbers were computed from. */
  do_d1_ms: Ms.nullable(),
  /** A scenario with fewer values of a metric than this is skipped with a note, never passed. */
  minRuns: z.int().min(1),
  scenarios: z.record(z.string(), z.record(z.string(), Entry)),
})
export type Budgets = z.infer<typeof BudgetsSchema>
type Entry = z.infer<typeof Entry>

/** Every budgeted metric is one a gate defines for that scenario, so a renamed gate can't leave a stale budget unchecked. */
export function validateBudgets(raw: unknown): Budgets {
  const budgets = BudgetsSchema.parse(raw)
  for (const [scenario, metrics] of Object.entries(budgets.scenarios)) {
    for (const [id, entry] of Object.entries(metrics)) {
      const gate = GATES.find(g => g.id === id && g.scenarios.includes(scenario))
      if (gate === undefined) throw new Error(`speed-budgets: ${scenario} ${id} is not a gated metric of that scenario`)
      if ((gate.kind === 'share') !== ('minShare' in entry)) throw new Error(`speed-budgets: ${scenario} ${id} is a ${gate.kind} gate and needs ${gate.kind === 'share' ? 'minShare' : 'median and worst'}`)
    }
  }
  return budgets
}

// ---------- statistics ----------

/** Nearest rank, as the bench prints it. */
const percentile = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!
}
const values = (gate: Gate, runs: Run[]): number[] => runs.flatMap(r => { const v = gate.derive(r); return v === undefined ? [] : [v] })
/** The dispatch's per-read cost: the median `record.start.facts_ms` of its runs, null with none. */
export const perReadMs = (runs: Run[]): number | null => {
  const facts = runs.flatMap(r => (r['record.start.facts_ms'] === undefined ? [] : [r['record.start.facts_ms']]))
  return facts.length === 0 ? null : percentile(facts, 50)
}

// ---------- the check ----------

export interface Verdict {
  scenario: string
  metric: string
  status: 'ok' | 'over' | 'skipped'
  n: number
  /** What was measured: median and worst run, or the share. */
  measured?: { median: number; worst: number } | { share: number }
  /** What was allowed, with the per-read allowance already added (`worker`). */
  allowed?: { median: number; worst: number } | { minShare: number }
  /** For `skipped`, why; for `over`, the message to fail with. */
  note?: string
}

const WHAT_TO_DO = 'Dispatch the bench once more on the same commit (a re-run of the sandbox workflow is refused, so dispatch again); it is red only if it is over in two dispatches. Loosening a budget in e2e/real/speed-budgets.json is a Lane 4 change: say why and give the new measured numbers in the PR.'

/** One scenario's runs against its budgets: a verdict per budgeted metric, none for a scenario with no budgets. */
export function checkScenario(scenario: string, runs: Run[], budgets: Budgets, reportedDo = perReadMs(runs)): Verdict[] {
  const entries = budgets.scenarios[scenario] ?? {}
  return Object.entries(entries).map(([metric, entry]): Verdict => {
    const gate = GATES.find(g => g.id === metric)!
    const v = values(gate, runs)
    const base = { scenario, metric, n: v.length }
    if (v.length < budgets.minRuns) return { ...base, status: 'skipped', note: `${scenario} ${metric}: only ${v.length} value${v.length === 1 ? '' : 's'} (fewer than ${budgets.minRuns}), so this budget was not checked` }
    if ('minShare' in entry) {
      const share = v.reduce((a, b) => a + b, 0) / v.length
      const measured = { share: Math.round(share * 100) / 100 }
      if (share >= entry.minShare) return { ...base, status: 'ok', measured, allowed: { minShare: entry.minShare } }
      return { ...base, status: 'over', measured, allowed: { minShare: entry.minShare }, note: `speed budget missed: ${scenario} ${metric}: ${measured.share} of runs against a floor of ${entry.minShare}. ${WHAT_TO_DO}` }
    }
    let extra = 0
    if (gate.kind === 'worker') {
      if (reportedDo === null || budgets.do_d1_ms === null) return { ...base, status: 'skipped', note: `${scenario} ${metric}: no per-read cost (record.start.facts_ms) in this run or in the budgets, so this phase is reported and not gated` }
      extra = (gate.rounds ?? 1) * Math.max(0, reportedDo - budgets.do_d1_ms)
    }
    const measured = { median: percentile(v, 50), worst: Math.max(...v) }
    const allowed = { median: entry.median + extra, worst: entry.worst + extra }
    const over: string[] = []
    if (measured.median > allowed.median) over.push(`median ${measured.median} ms against ${allowed.median} ms`)
    if (measured.worst > allowed.worst) over.push(`worst run ${measured.worst} ms against ${allowed.worst} ms`)
    if (over.length === 0) return { ...base, status: 'ok', measured, allowed }
    const scaled = extra > 0 ? ` (budget ${entry.median}/${entry.worst} plus ${extra} ms for this dispatch's per-read cost of ${reportedDo} ms against ${budgets.do_d1_ms} ms)` : ''
    return { ...base, status: 'over', measured, allowed, note: `speed budget over: ${scenario} ${metric}: ${over.join(' and ')}${scaled}. ${WHAT_TO_DO}` }
  })
}

// ---------- proposing budgets from results ----------

/** One printed scenario line of a bench `.jsonl` (`speedBench: 1`). */
export interface BenchLine { scenario: string; runs: number; metrics?: Record<string, { n: number; values: number[] }> }

/** Reads the bench's JSON lines out of a log or `.jsonl`, ignoring every other line. */
export function parseBenchLines(text: string): BenchLine[] {
  return text.split('\n').flatMap(l => {
    const t = l.trim()
    if (!t.startsWith('{')) return []
    const o = JSON.parse(t) as { speedBench?: unknown } & BenchLine
    return o.speedBench === 1 && typeof o.scenario === 'string' ? [o] : []
  })
}

/**
 * The runs of a line, by position. A metric a run lacked leaves a shorter list, so a metric that isn't in every run is left
 * out: the positions of its values can't be told.
 */
export function runsOf(line: BenchLine): Run[] {
  const whole = Object.entries(line.metrics ?? {}).filter(([, m]) => m.n === line.runs)
  return Array.from({ length: line.runs }, (_, i) => Object.fromEntries(whole.map(([name, m]) => [name, m.values[i]!])))
}

/** The scenarios a file gives, by name. A file from before the spare split has S2 only: all its runs started fresh. */
function scenariosOf(lines: BenchLine[]): Map<string, Run[]> {
  const out = new Map(lines.map(l => [l.scenario, runsOf(l)]))
  if (out.has('S2') && !['S2-spare', 'S2-waited', 'S2-fresh'].some(s => out.has(s))) out.set('S2-fresh', out.get('S2')!)
  return out
}

const ceil = (n: number) => Math.ceil(n)
const FLOOR_MS = 5

/**
 * Budgets from one or two results (two dispatches, ideally on the same commit):
 * median = the larger median plus 25%, and never less than the larger median plus the spread between the two dispatches'
 * medians; worst = the largest worst run plus 50%, and never less than it plus the spread between their worst runs; each
 * at least 5 ms over (100 ms for a longest-task number, which the browser reports only from 50 ms). A share's floor is 75% of the smallest share seen. A budget exists only where every file has at
 * least `minRuns` values of the metric.
 */
export function proposeBudgets(files: { name: string; lines: BenchLine[] }[], minRuns = 3): Budgets {
  const per = files.map(f => scenariosOf(f.lines))
  const scenarios: Budgets['scenarios'] = {}
  for (const scenario of new Set(per.flatMap(m => [...m.keys()]))) {
    for (const gate of GATES.filter(g => g.scenarios.includes(scenario))) {
      const seen = per.flatMap(m => { const runs = m.get(scenario); return runs === undefined ? [] : [values(gate, runs)] })
      if (seen.length < files.length || seen.some(v => v.length < minRuns)) continue
      const entry: Entry = gate.kind === 'share'
        ? { minShare: Math.floor(Math.min(...seen.map(v => v.reduce((a, b) => a + b, 0) / v.length)) * 75) / 100, why: gate.why }
        : (() => {
          const medians = seen.map(v => percentile(v, 50))
          const worsts = seen.map(v => Math.max(...v))
          const m = Math.max(...medians)
          const w = Math.max(...worsts)
          const median = ceil(Math.max(m * 1.25, m + (m - Math.min(...medians)), m + (gate.floor ?? FLOOR_MS)))
          const worst = ceil(Math.max(w * 1.5, w + (w - Math.min(...worsts)), w + (gate.floor ?? FLOOR_MS), median))
          return { median, worst, why: gate.why }
        })()
      ;(scenarios[scenario] ??= {})[gate.id] = entry
    }
  }
  const dos = per.flatMap(m => { const s2 = m.get('S2'); const d = s2 === undefined ? null : perReadMs(s2); return d === null ? [] : [d] })
  return { from: files.map(f => f.name).join(', '), do_d1_ms: dos.length === 0 ? null : Math.max(...dos), minRuns, scenarios }
}
