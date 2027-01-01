// The card of a whole fix, from its steps' own cards (card.ts builds each as if it stood alone, so a step says exactly what
// its own card would): what each step is and came to, the group's counts, and what the card says of all of them together.
import type { ActionCard, ActionStep, ActionStepState } from '../../../shared/contract/actions.ts'
import { alreadyText, NOW_READS_TEXT, nowReads, nowReadsStepsText, orderNamesOf, partDoneText, stepNotRunText } from '../words.ts'
import type { OrderNames } from '../words.ts'
import type { LapseReason } from '../sql.ts'
import type { StoredCard } from '../card.ts'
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
export const stepLapsed = (row: Pick<StepRow, 'state' | 'lapsed_reason' | 'operation'>): string | undefined =>
  nowReads(row) ? NOW_READS_TEXT : row.state === 'withdrawn' && row.lapsed_reason !== null ? stepNotRunText(row.lapsed_reason as LapseReason) : undefined

/**
 * What was done of a step that did only part of what was approved, once that is all there is to know of it; null for any
 * other. A batch counts a change that was only partly done among those that went out, so it says how many were.
 */
export function stepPart(row: Pick<StepRow, 'state' | 'kind' | 'result_json' | 'parts' | 'unclear'>, names: OrderNames): string | null {
  if (row.unclear === 1 || (row.state !== 'needs_check' && row.state !== 'sent' && row.state !== 'failed')) return null
  if (row.kind === 'batch') return row.parts === 0 ? null : `${row.parts} of its changes ${row.parts === 1 ? 'was' : 'were'} only partly done.`
  return partDoneText(row.state, row.result_json, names)
}

/** A batch that ended with some of its changes out and others not: neither done nor failed whole. Its result counts them. */
const someWentOut = (row: Pick<StepRow, 'kind' | 'state' | 'done'>): boolean => row.kind === 'batch' && row.state === 'sent' && row.done === 0

function stepOf(row: StepRow, card: ActionCard): ActionStep {
  const lapsed = stepLapsed(row)
  const part = stepPart(row, orderNamesOf(card.detail ?? null))
  const result = part === null ? (row.done === 1 && row.state === 'failed' ? alreadyText(row.result_json) : undefined) ?? card.result : row.kind === 'batch' && row.state === 'sent' ? `${card.result}. ${part}` : part
  return {
    n: row.group_step, id: card.id, rev: card.rev, state: stepState(row), title: card.title, lines: card.lines, summary: card.says ?? card.title,
    tool: card.tool, records: card.records, reachesCustomer: card.reachesCustomer, reversible: card.reversible,
    ...(card.guardrail !== undefined ? { guardrail: card.guardrail } : {}), ...(card.reviewed ? { reviewed: true as const } : {}), ...(card.batch !== undefined ? { batch: card.batch } : {}),
    ...(card.detail !== undefined ? { detail: card.detail } : {}), ...(result !== undefined ? { result } : {}), ...(part !== null || someWentOut(row) ? { partDone: true as const } : {}),
    ...(lapsed !== undefined ? { lapsed } : {}), canResolve: card.can.resolve,
    ...(card.can.stopRest ? { canStop: true as const } : {}),
  }
}

const listed = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`)
/** "4 changes in Shopify (Store A) and Slack". */
export const stepsTitle = (n: number, labels: readonly string[]): string => `${n} changes in ${listed([...new Set(labels)])}`
/** The title a card was stored under, a whole fix's (`steps`) too. */
export function storedTitle(row: Pick<StepRow, 'card_json'>, steps: readonly Pick<StepRow, 'card_json'>[] | null): string {
  const cards = (steps ?? [row]).map(s => JSON.parse(s.card_json) as StoredCard)
  return steps === null ? cards[0]!.title : stepsTitle(steps.length, cards.map(c => c.label))
}

/** What came of the whole fix, once anything did: "3 of 5 steps are done. 1 failed. 1 didn’t run." A step known to be partly done is said as that, seen or not. */
export function stepsResult(items: readonly Pick<ActionStep, 'state' | 'partDone'>[]): string | undefined {
  const count = (state: ActionStepState) => items.filter(s => s.state === state && !s.partDone).length
  const [n, partly] = [items.length, items.filter(s => s.partDone).length]
  const c = { done: count('done'), failed: count('failed'), unclear: count('needs_check'), notRun: count('not_run') }
  if (c.done + c.failed + c.unclear + partly === 0) return undefined
  return [
    c.done === n ? (n === 2 ? 'Both steps are done.' : `All ${n} steps are done.`) : `${c.done} of ${n} steps ${c.done === 1 ? 'is' : 'are'} done.`,
    ...(partly > 0 ? [`${partly} ${partly === 1 ? 'was' : 'were'} only partly done.`] : []),
    ...(c.failed > 0 ? [`${c.failed} failed.`] : []), ...(c.unclear > 0 ? [`${c.unclear} ${c.unclear === 1 ? 'needs' : 'need'} a check.`] : []),
    ...(c.notRun > 0 ? [`${c.notRun} didn’t run.`] : []),
  ].join(' ')
}

/** The fix's one card. `own`: step 1's card, read with the group's state and revision (group/read.ts); `cards`: each step's own; `past`: why a step past a limit can't be approved, if one is. */
export function groupCard(own: ActionCard, rows: readonly StepRow[], cards: readonly ActionCard[], past?: string): ActionCard {
  const items = rows.map((r, i) => stepOf(r, cards[i]!))
  const count = (state: ActionStepState) => items.filter(s => s.state === state).length
  const counts = { done: count('done'), failed: count('failed'), unclear: count('needs_check'), notRun: count('not_run') }
  // What only a single action says of itself isn't true of the group: each step says its own.
  const { result: _r, toolError: _e, partDone: _o, detail: _d, batch: _b, guardrail: _g, reviewed: _v, plain: _p, says: _s, levelTool: _l, movesMoney: _m, billedToRun: _br, like: _k, ...rest } = own
  const result = stepsResult(items)
  // A step past a limit keeps the whole card from being approved, so its reason comes before any other step's.
  // Its bulk step was stopped with one still on its way: the card says so until that one ends.
  const lapsed = past ?? cards.find(c => c.state === 'sending')?.lapsed ?? (rows.some(nowReads) ? nowReadsStepsText(rows.every(nowReads)) : own.lapsed ?? cards.find(c => c.state === 'waiting' && c.lapsed)?.lapsed)
  const approve = own.can.approve && past === undefined
  return {
    ...rest, title: stepsTitle(items.length, items.map(s => s.tool.label)), lines: items.map(s => `${s.n}. ${s.summary}`),
    records: items.reduce((n, s) => n + s.records, 0), reachesCustomer: items.some(s => s.reachesCustomer), reversible: items.every(s => s.reversible),
    ...(result !== undefined ? { result } : {}), ...(lapsed !== undefined ? { lapsed } : {}), can: { ...own.can, approve, resolve: false, stopRest: items.some(s => s.canStop) || undefined }, steps: { items, counts },
  }
}
