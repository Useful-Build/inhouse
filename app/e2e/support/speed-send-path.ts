// The speed bench's send path (e2e/real/speed-bench.spec.ts, its `sendPath` lines): the numbers of S1 to S4 that the
// hub's costs land in, read from each turn's timing record, and their budgets. Each later change on this path is proven
// on the bench before and after, so these budgets are the yardstick: a change that makes one faster tightens it.
//  - `prompt_ms`: the start's prompt build (`record.start.prompt_ms`), the hub's account list and write tools;
//  - `kept_recheck_ms`: a kept turn's `spawn` mark, from its admit to the kept process taking the message, which is
//    mostly its tool lists read again (absent on any other turn);
//  - `spare_recheck_ms`: the same mark on a turn that took a session started ahead: its tool lists read again, which a
//    first turn whose tool stamp is the spare's doesn't do (absent on any other turn);
//  - `ready_after_restore_ms`: `mcp_ready` minus `restore`, a spare's or a kept process's tool servers connecting again;
//  - `start_ms`: from the claim until the turn went live; `first_words_ms`: the click to the first word painted.

/** Rounded to a tenth, as the bench prints every number. */
export const round = (n: number): number => Math.round(n * 10) / 10
/** Nearest rank: the smallest value with at least `p` percent of the runs at or below it. */
export const percentile = (sorted: number[], p: number): number => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!

export const SEND_PATH = ['prompt_ms', 'kept_recheck_ms', 'spare_recheck_ms', 'ready_after_restore_ms', 'start_ms', 'first_words_ms'] as const
export type SendPathName = (typeof SEND_PATH)[number]
type Budgeted = 'prompt_ms' | 'kept_recheck_ms' | 'spare_recheck_ms' | 'ready_after_restore_ms' | 'start_ms'
/** The most a scenario's median and its worst run may take, in ms. */
export interface Budget { p50: number; worst: number }

/**
 * The budgets, per scenario, in ms. S2 to S4 are from two runs on 2026-12-17 after the hub's objects moved beside the
 * database and a session started ahead began taking the tool lists read at its start-up (edge reads 210 ms in one run's
 * data centre and 66 ms in the other's): the worse of the two, its median and its worst run each times 1.5 and rounded
 * up to 50 ms, since two runs is a thin base. `prompt_ms` is the same work in every scenario (63 to 89 ms medians, one
 * run of 171 among them), so it has one budget for all five. The re-checks cost 1 to 5 ms there, so they get 50 ms for the median and
 * 100 for the worst run: far under the 400 ms a list read costs. `ready_after_restore_ms` is budgeted only where no
 * server connects (S3); a fresh start's connects swung from 1.0 to 2.7 s between the two runs. S1's `start_ms` is from
 * the first run on house-shaped connections (2026-12-11); its worst run broke that budget in both runs of 2026-12-17.
 * A change that makes a number faster tightens its budget, from its own run; raising one is a reviewed edit that says why.
 */
const PROMPT: Budget = { p50: 150, worst: 300 }
export const SEND_BUDGETS: Readonly<Record<string, Partial<Record<Budgeted, Budget>>>> = {
  'S1': { prompt_ms: PROMPT, start_ms: { p50: 5800, worst: 6650 } },
  'S2-spare': { prompt_ms: PROMPT, spare_recheck_ms: { p50: 50, worst: 100 }, start_ms: { p50: 250, worst: 350 } },
  'S2-fresh': { prompt_ms: PROMPT, start_ms: { p50: 400, worst: 500 } },
  'S3': { prompt_ms: PROMPT, kept_recheck_ms: { p50: 50, worst: 100 }, ready_after_restore_ms: { p50: 50, worst: 100 }, start_ms: { p50: 250, worst: 400 } },
  'S4': { prompt_ms: PROMPT, start_ms: { p50: 400, worst: 550 } },
}

/** One run's send path from the bench's metrics of it (`sendMetrics`); a number the run lacks is left out. */
export function sendPathOf(r: Record<string, number | undefined>): Partial<Record<SendPathName, number>> {
  const mark = (name: string) => r[`record.container.marks.${name}`]
  const restore = mark('restore')
  const ready = mark('mcp_ready')
  const path: Partial<Record<SendPathName, number | undefined>> = {
    prompt_ms: r['record.start.prompt_ms'],
    kept_recheck_ms: r.kept_turn === 1 ? mark('spawn') : undefined,
    spare_recheck_ms: r.spare_taken === 1 ? mark('spawn') : undefined,
    ready_after_restore_ms: restore === undefined || ready === undefined ? undefined : ready - restore,
    start_ms: r['record.start_ms'],
    first_words_ms: r.first_words_ms,
  }
  return Object.fromEntries(Object.entries(path).filter(e => e[1] !== undefined))
}

export interface SendPathLine {
  speedBench: 1
  sendPath: string
  runs: number
  metrics: Record<SendPathName, { n: number; p50?: number; worst?: number }>
  budgets: Partial<Record<Budgeted, Budget>>
  /** Each budget the runs broke, in words; empty when they held. A budgeted number no run had breaks its budget. */
  over: string[]
}

/** The scenario's `sendPath` line: each number's count, median and worst run, and which of its budgets the runs broke. */
export function sendPathLine(scenario: string, runs: Record<string, number | undefined>[], budgets = SEND_BUDGETS[scenario] ?? {}): SendPathLine {
  const paths = runs.map(sendPathOf)
  const metrics = Object.fromEntries(SEND_PATH.map(name => {
    const sorted = paths.flatMap(p => (p[name] === undefined ? [] : [p[name]])).sort((a, b) => a - b)
    return [name, sorted.length === 0 ? { n: 0 } : { n: sorted.length, p50: round(percentile(sorted, 50)), worst: round(sorted.at(-1)!) }]
  })) as SendPathLine['metrics']
  const over = Object.entries(budgets).flatMap(([name, b]) => {
    const m = metrics[name as Budgeted]
    if (m.p50 === undefined || m.worst === undefined) return [`${name}: no run had it`]
    return [...(m.p50 > b.p50 ? [`${name} median ${m.p50} over ${b.p50}`] : []), ...(m.worst > b.worst ? [`${name} worst ${m.worst} over ${b.worst}`] : [])]
  })
  return { speedBench: 1, sendPath: scenario, runs: runs.length, metrics, budgets, over }
}
