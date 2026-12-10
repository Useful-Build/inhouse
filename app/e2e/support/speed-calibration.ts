// The speed bench's calibration (e2e/real/speed-bench.spec.ts, the `CAL` line): what the first test and S2 measured,
// kept in a file for the last test to read. Not in a module variable: Playwright starts a fresh worker after a failed
// test, so a later test may run in another process than the ones that measured (a failed S7 once left the line with no
// S2 numbers and no edge reads before S1).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** The edge reads before S1 (ms), the data centre then (null: the trace gave none), and S2's `record.start.facts_ms`. */
export interface Calibration { edge: number[]; colo: string | null | undefined; facts: number[] }

const EMPTY: Calibration = { edge: [], colo: undefined, facts: [] }

/** What the run has kept so far; nothing yet (or a file this run never wrote) reads as empty. */
export function readCalibration(path: string): Calibration {
  if (!existsSync(path)) return { ...EMPTY }
  const kept = JSON.parse(readFileSync(path, 'utf8')) as Partial<Calibration>
  return { edge: kept.edge ?? [], colo: kept.colo ?? undefined, facts: kept.facts ?? [] }
}

/** Starts the run's calibration afresh (the first test): whatever an earlier run left is gone. */
export function startCalibration(path: string, before: Pick<Calibration, 'edge' | 'colo'>): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ ...EMPTY, ...before }))
}

/** Adds S2's runs: their `record.start.facts_ms`, the runs without one left out. */
export function keepFacts(path: string, runs: Record<string, number>[]): void {
  const facts = runs.flatMap(r => (r['record.start.facts_ms'] === undefined ? [] : [r['record.start.facts_ms']]))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ ...readCalibration(path), facts }))
}

const round = (n: number) => Math.round(n * 10) / 10
/** The median by nearest rank, rounded, or null for no values. */
const median = (values: number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return round(sorted[Math.max(0, Math.ceil(sorted.length / 2) - 1)]!)
}

/** The `CAL` line from what was kept and the reads after S10. */
export function calibrationLine(kept: Calibration, after: { colo: string | null; edge: number[] }) {
  const notes = [
    'do_d1_ms is the p50 of record.start.facts_ms over S2 (one object-to-database read); edge_ms is the p50 of 10 reads of /api/me from the page, before S1 and after S10, and of all 20',
    'two runs compare in wall-clock only when both do_d1_ms and edge_ms.all are within the larger of 5 ms or 25% of each other; otherwise they are not comparable; the deploy job\'s log line `D1 <name>: primary in <region>` says where the database runs, while the objects start near the first request (the test job\'s warm-up) and their data centre is not reported',
  ]
  if (kept.facts.length === 0) notes.push('S2 gave no record.start.facts_ms, so do_d1_ms is null')
  if (kept.edge.length === 0) notes.push('the pre-S1 edge reads did not run, so edge_ms covers the after reads only')
  if (kept.colo === null || after.colo === null) notes.push('/cdn-cgi/trace gave no colo code')
  if (kept.colo !== undefined && kept.colo !== null && after.colo !== null && kept.colo !== after.colo) notes.push(`the data centre changed during the run: ${kept.colo} then ${after.colo}`)
  return {
    speedBench: 1, scenario: 'CAL', what: 'calibration: object-to-database read, edge read and data centre',
    do_d1_ms: median(kept.facts), do_d1_runs: kept.facts.length,
    edge_ms: { before: median(kept.edge), after: median(after.edge), all: median([...kept.edge, ...after.edge]) },
    colo: kept.colo ?? after.colo, notes,
  }
}
