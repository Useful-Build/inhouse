// The unit shards, balanced by measured time. Vitest's --shard splits the files by a hash of their path, so one slow file
// and its neighbours could land together: unit (1/4) ran 8 to 11 minutes while another shard took 3. `plan` gives each
// shard files of near-equal measured time instead, from each file's time in the newest passed merge-queue ci run (the
// `fileTimes` scripts/unit-metrics-vitest-reporter.mjs writes). scripts/unit-shards.mjs finds and reads those times in
// CI (its header has ci.yml's flow); UnitShardSequencer (unit-shard-sequencer.ts, named by vitest.config.ts) splits
// the run with them.
// Same inputs, same shards: files go longest first (ties by key) to the least loaded shard (the lowest index on a tie).
// A file the timings don't have (new since that run) counts as the mean of its project's known files, else of all.
import { readFileSync } from 'node:fs'

export const TIMINGS_FORMAT = 'unit-timings/1'

export interface UnitFile { project: string; file: string }
export interface Shard { ms: number; keys: string[]; fresh: number }
/** A timings file: the run the times came from (null: none, and `why`), and each file's ms by `keyOf`. */
export interface Timings { format: typeof TIMINGS_FORMAT; run: number | null; why: string; files: Record<string, number> }

export const keyOf = (project: string, file: string): string => `${project}|${file}`

const mean = (xs: number[]): number | undefined => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined)

/** `count` shards of `files` with near-equal estimated ms. Throws unless the shards hold every file exactly once. */
export function plan(files: readonly UnitFile[], times: Readonly<Record<string, number>>, count: number): Shard[] {
  if (!Number.isInteger(count) || count < 1) throw new Error(`unit-shards: ${count} shards`)
  const keys = files.map(f => keyOf(f.project, f.file))
  if (new Set(keys).size !== keys.length) throw new Error('unit-shards: a file is listed twice')
  const timeOf = (f: UnitFile): number | undefined => {
    const ms = times[keyOf(f.project, f.file)]
    return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : undefined
  }
  const known = (fs: readonly UnitFile[]) => fs.map(timeOf).filter((ms): ms is number => ms !== undefined)
  const all = mean(known(files)) ?? 1
  const projectMean = new Map<string, number>()
  for (const p of new Set(files.map(f => f.project))) projectMean.set(p, mean(known(files.filter(f => f.project === p))) ?? all)
  const items = files.map(f => {
    const ms = timeOf(f)
    return { key: keyOf(f.project, f.file), ms: ms ?? projectMean.get(f.project)!, fresh: ms === undefined }
  })
  items.sort((a, b) => b.ms - a.ms || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const shards: Shard[] = Array.from({ length: count }, () => ({ ms: 0, keys: [], fresh: 0 }))
  for (const item of items) {
    const s = shards.reduce((min, x) => (x.ms < min.ms ? x : min))
    s.ms += item.ms
    s.keys.push(item.key)
    if (item.fresh) s.fresh++
  }
  const placed = new Set(shards.flatMap(s => s.keys))
  if (placed.size !== keys.length || shards.reduce((n, s) => n + s.keys.length, 0) !== keys.length || keys.some(k => !placed.has(k))) {
    throw new Error('unit-shards: the shards do not hold every file exactly once')
  }
  return shards
}

/** A timings file, checked. Throws on anything else, so a broken file fails the run. */
export function readTimings(file: string): Timings {
  const t = JSON.parse(readFileSync(file, 'utf8')) as Partial<Timings>
  if (t.format !== TIMINGS_FORMAT) throw new Error(`${file}: not a ${TIMINGS_FORMAT} file`)
  if (t.run !== null && !(Number.isInteger(t.run) && typeof t.files === 'object' && t.files !== null)) throw new Error(`${file}: no run or no per-file times`)
  if (typeof t.why !== 'string') throw new Error(`${file}: no why`)
  return t as Timings
}

/** Per-file ms from unit metrics files (their `fileTimes`), or `missing` when one has none (a run from before them, or a failed reporter). */
export function durationsOf(metrics: readonly { fileTimes?: unknown; error?: string }[]): { files: Record<string, number> } | { missing: string } {
  const files: Record<string, number> = {}
  for (const m of metrics) {
    if (!Array.isArray(m.fileTimes)) return { missing: `a unit metrics file has no fileTimes${m.error ? ` (it says: ${m.error})` : ''}` }
    for (const t of m.fileTimes as (UnitFile & { ms: number })[]) {
      const k = keyOf(t.project, t.file)
      files[k] = Math.max(files[k] ?? 0, t.ms)
    }
  }
  return { files }
}
