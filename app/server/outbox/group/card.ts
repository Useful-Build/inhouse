// The card of a whole fix, from its steps' own cards (card.ts builds each as if it stood alone, so a step says exactly what
// its own card would): what each step is and came to, the group's counts, and what the card says of all of them together.
import type { ActionCard, ActionStep, ActionSteps, ActionStepState } from '../../../shared/contract/actions.ts'
import { stepNotRunText } from '../words.ts'
import type { LapseReason } from '../sql.ts'
import type { StepRow } from './read.ts'

/** A step's state on its card. */
export function stepState(row: Pick<StepRow, 'state' | 'done'>): ActionStepState {
  switch (row.state) {
    case 'waiting': return 'waiting'
    case 'approved': return 'queued'
    case 'sending': return 'sending'
    case 'needs_check': return 'needs_check'
    case 'sent':
    case 'failed': return row.done === 1 ? 'done' : 'failed'
    default: return 'not_run'
  }
}

/** Why a step that was stopped didn't run; undefined for one that ran, or that a person declined or took back. */
export const stepLapsed = (row: Pick<StepRow, 'state' | 'lapsed_reason'>): string | undefined =>
  row.state === 'withdrawn' && row.lapsed_reason !== null ? stepNotRunText(row.lapsed_reason as LapseReason) : undefined

function stepOf(row: StepRow, card: ActionCard): ActionStep {
  const lapsed = stepLapsed(row)
  return {
    n: row.group_step, id: card.id, rev: card.rev, state: stepState(row), title: card.title, lines: card.lines, summary: card.says ?? card.title,
    tool: card.tool, records: card.records, reachesCustomer: card.reachesCustomer, reversible: card.reversible,
    ...(card.guardrail !== undefined ? { guardrail: card.guardrail } : {}), ...(card.batch !== undefined ? { batch: card.batch } : {}),
    ...(card.detail !== undefined ? { detail: card.detail } : {}), ...(card.result !== undefined ? { result: card.result } : {}),
    ...(lapsed !== undefined ? { lapsed } : {}), canResolve: card.can.resolve,
  }
}

const listed = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`)
/** "4 changes in Shopify (Store A) and Slack". */
export const stepsTitle = (n: number, labels: readonly string[]): string => `${n} changes in ${listed([...new Set(labels)])}`

/** What came of the whole fix, once anything did: "3 of 5 steps are done. 1 failed. 1 didn’t run." */
export function stepsResult(c: ActionSteps['counts'], n: number): string | undefined {
  if (c.done + c.failed + c.unclear === 0) return undefined
  return [
    c.done === n ? `All ${n} steps are done.` : `${c.done} of ${n} steps ${c.done === 1 ? 'is' : 'are'} done.`,
    ...(c.failed > 0 ? [`${c.failed} failed.`] : []), ...(c.unclear > 0 ? [`${c.unclear} ${c.unclear === 1 ? 'needs' : 'need'} a check.`] : []),
    ...(c.notRun > 0 ? [`${c.notRun} didn’t run.`] : []),
  ].join(' ')
}

/** The fix's one card. `own`: step 1's card, read with the group's state and revision (group/read.ts); `cards`: each step's own. */
export function groupCard(own: ActionCard, rows: readonly StepRow[], cards: readonly ActionCard[]): ActionCard {
  const items = rows.map((r, i) => stepOf(r, cards[i]!))
  const count = (state: ActionStepState) => items.filter(s => s.state === state).length
  const counts = { done: count('done'), failed: count('failed'), unclear: count('needs_check'), notRun: count('not_run') }
  // What only a single action says of itself isn't true of the group: each step says its own.
  const { result: _r, toolError: _e, detail: _d, batch: _b, guardrail: _g, plain: _p, says: _s, levelTool: _l, movesMoney: _m, ...rest } = own
  const result = stepsResult(counts, items.length)
  return {
    ...rest, title: stepsTitle(items.length, items.map(s => s.tool.label)), lines: items.map(s => `${s.n}. ${s.summary}`),
    records: items.reduce((n, s) => n + s.records, 0), reachesCustomer: items.some(s => s.reachesCustomer), reversible: items.every(s => s.reversible),
    ...(result !== undefined ? { result } : {}), can: { ...own.can, resolve: false }, steps: { items, counts },
  }
}
