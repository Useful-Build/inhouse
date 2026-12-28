// Results, counted (route 190). Pure: the stored rows and the clock come in, the answer's lists and sums come out, so the
// property test's own recount is the whole oracle. Nothing is estimated: what the records can't say is `unknown`, and money
// is only what a change that went out carried.
import { SEVERITIES } from '../../shared/contract/today-kinds.ts'
import type { Severity } from '../../shared/contract/today-kinds.ts'
import type { HeldState, ResultsAnswer } from '../../shared/contract/results.ts'
import { partOf } from '../today/fix-result.ts'
import type { FixStep, Part } from '../today/fix-result.ts'

const DAY = 86_400_000
/** How long a finished fix has to hold. */
export const HOLD_MS = 7 * DAY
/** How long after its 7 days a fix still waits for a check to look: a check that's off at the weekend looks on Monday. */
const LOOK_MS = 3 * DAY
/** The most records one card names (`sources`, shared/contract/today.ts): at this many it may have left some out. */
export const NAMED_MAX = 10

/** A valid check: when it began, the kinds it read in full, and those a team's rule left something out of. */
export interface Check { slot: string; atMs: number; reads: ReadonlySet<string>; leftOut: ReadonlySet<string> }
/** A kind's card of one day: the first and the newest check that found it, by when they began (no newest slot when a check that couldn't read the area carried the card on). */
export interface Find { id: string; kind: string; date: string; sev: string; firstMs: number; lastMs: number; firstSlot: string; lastSlot: string | null; records: readonly string[] }

/** One problem: the finds of a kind with no check between them that read it and didn't find it. */
export interface Problem { kind: string; finds: Find[]; open: boolean }

/** The values by key, in the order each key first came. */
export function groupBy<T>(all: readonly T[], keyOf: (t: T) => string): Map<string, T[]> {
  const by = new Map<string, T[]>()
  for (const t of all) {
    const key = keyOf(t)
    const of = by.get(key)
    if (of === undefined) by.set(key, [t])
    else of.push(t)
  }
  return by
}

/** `finds` and `checks` of any order. */
export function problems(finds: readonly Find[], checks: readonly Check[]): Problem[] {
  const out: Problem[] = []
  const byKind = groupBy([...finds].sort((a, b) => a.firstMs - b.firstMs), f => f.kind)
  for (const [kind, all] of byKind) {
    const clears = checks.filter(c => c.reads.has(kind)).map(c => c.atMs)
    const clearBetween = (after: number, before: number) => clears.some(t => t > after && t < before)
    let run: Find[] = []
    for (const f of all) {
      if (run.length > 0 && clearBetween(run.at(-1)!.lastMs, f.firstMs)) {
        out.push({ kind, finds: run, open: false })
        run = []
      }
      run.push(f)
    }
    out.push({ kind, finds: run, open: !clearBetween(run.at(-1)!.lastMs, Infinity) })
  }
  return out
}

/** The worst a problem was seen at. */
export const worst = (p: Problem): Severity => (p.finds.some(f => f.sev === SEVERITIES[1]) ? SEVERITIES[1] : SEVERITIES[0])

/** A fix that closed as done: when, and the records its card named as it started (none known for a fix from before they were kept). */
export interface DoneFix { kind: string; closedMs: number; records: readonly string[] }

/**
 * Whether it held, and the check that says so. Only checks that began after the fix closed say anything: an earlier one may
 * have read the store before it.
 */
export function heldState(fix: DoneFix, finds: readonly Find[], checks: readonly Check[], nowMs: number): { state: HeldState; slot: string | null; leftOut?: true } {
  const due = fix.closedMs + HOLD_MS
  const after = checks.filter(c => c.atMs >= due && c.atMs <= Math.min(due + LOOK_MS, nowMs))
  // The first check once the 7 days are over says it: one before then can't speak for the time that was left.
  const look = after.filter(c => c.reads.has(fix.kind)).sort((a, b) => a.atMs - b.atMs)[0]
  const until = look?.atMs ?? due
  const again = finds.filter(f => f.kind === fix.kind && f.lastMs > fix.closedMs && f.firstMs <= until)
  const same = again.find(f => f.records.some(r => fix.records.includes(r)))
  if (same !== undefined) return { state: 'back', slot: same.firstMs > fix.closedMs ? same.firstSlot : same.lastSlot }
  if (nowMs < due || (look === undefined && nowMs < due + LOOK_MS)) return { state: 'soon', slot: null }
  // A rule may leave out only some of a kind: found again beside it, the problem wasn't left out.
  const found = finds.some(f => f.kind === fix.kind && f.lastMs >= due && f.firstMs <= due + LOOK_MS)
  if (look === undefined && !found && after.some(c => c.leftOut.has(fix.kind))) return { state: 'unknown', slot: null, leftOut: true }
  const whole = (records: readonly string[]) => records.length > 0 && records.length < NAMED_MAX
  if (look === undefined || (again.length > 0 && !(whole(fix.records) && again.every(f => whole(f.records))))) return { state: 'unknown', slot: null }
  return { state: 'held', slot: look.slot }
}

export type Counts = Pick<ResultsAnswer['changes'], 'approved' | 'done' | 'notDone' | 'unclear' | 'open'>
type Became = Exclude<keyof Counts, 'approved'>
const BECAME: Readonly<Record<Part, Became>> = {
  done: 'done', open: 'open', unclear: 'unclear',
  inPart: 'notDone', toolError: 'notDone', failed: 'notDone', declined: 'notDone', sentBack: 'notDone', withdrawn: 'notDone', expired: 'notDone', already: 'notDone',
}

/** The approved changes by what became of them, record by record. */
export function countChanges(steps: readonly FixStep[]): Counts {
  const n: Counts = { approved: 0, done: 0, notDone: 0, unclear: 0, open: 0 }
  const add = (to: Became, records: number) => { n[to] += records; n.approved += records }
  for (const s of steps) {
    const became = BECAME[partOf(s)]
    if (s.partial === null) add(became, s.records)
    else {
      add('done', s.partial.sent.length)
      add('notDone', s.partial.refused.length)
      add(became, s.partial.unclear.length)
    }
  }
  return n
}
