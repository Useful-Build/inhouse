// What only the lazy step lists and the trace window draw from the steps, kept outside Today's first load.
import type { AgentData, TraceStep } from '../../agent/types'
import { splitStep, stepTool, type TraceRow } from './step-data'

/**
 * How many different tools these steps used (Details' "Tools used"): each connected tool once, by its label or its kept
 * call (`stepTool`), and a tool a label names that this reader has no record of, once by that name.
 */
export function toolsUsed(data: AgentData, steps: readonly TraceStep[]): number {
  return new Set(steps.flatMap(s => {
    const key = stepTool(data, s)
    const named = s.kind === 'tool' ? splitStep(s.label).tool : null
    return key !== null ? [key] : named !== null ? [`name:${named.toLowerCase()}`] : []
  })).size
}

/**
 * Rows in a run with the same plain words, no tool's logo and nothing under them read as one row ("Using one of your
 * tools, 5 times"), their time added up: a helper's chat can call tools the reader has no record of many times over.
 * Only for what the list draws, so the steps' count stays the count of the steps.
 */
export function foldRepeats(rows: readonly TraceRow[]): TraceRow[] {
  const foldable = (r: TraceRow) => r.logo === null && r.children.length === 0 && r.status === 'done' && splitStep(r.label).tool === null
  const out: TraceRow[] = []
  for (let i = 0; i < rows.length;) {
    const first = rows[i]!
    let j = i + 1
    if (foldable(first)) while (j < rows.length && foldable(rows[j]!) && rows[j]!.title === first.title) j++
    const run = rows.slice(i, j)
    const ms = run.reduce((sum, r) => sum + (r.endMs ?? 0) - (r.startMs ?? 0), 0)
    out.push(run.length === 1 ? first : { ...first, title: `${first.title}, ${run.length} times`, endMs: (first.startMs ?? 0) + ms })
    i = j
  }
  return out
}
