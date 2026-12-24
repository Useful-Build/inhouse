// What each step of a whole fix says on its card, as pure functions: FixSteps.tsx draws them. A step reads as its own card
// would (`stepCard`), so its rows and words are the ones every card has; this adds its short line, its state and its risks.
import type { ActionCard, ActionStep } from '../../agent/types'
import { NEEDS_CHECK, NOT_RUN } from '../../../shared/contract/action-states'
import { fmtCount } from '../../lib/format'
import { display } from '../../state/display'
import { factsOf, GUARDRAIL_TEXT, listed, resultText } from './ask-card'
import { detailRows, rowView } from './item-detail'
import { moneyLabels, saysAmount } from './spend-words'
import { argRows, isUnreviewed } from './unreviewed'

/** The step as a card of its own. */
export function stepCard(card: ActionCard, s: ActionStep): ActionCard {
  const { steps: _steps, detail: _detail, batch: _batch, guardrail: _guardrail, result: _result, lapsed: _lapsed, changeNote: _note, ...rest } = card
  return {
    ...rest, id: s.id, rev: s.rev, title: s.title, lines: s.lines, tool: s.tool, records: s.records, reachesCustomer: s.reachesCustomer, reversible: s.reversible,
    ...(s.summary !== s.title ? { says: s.summary } : {}), ...(s.guardrail ? { guardrail: s.guardrail } : {}), ...(s.batch ? { batch: s.batch } : {}), ...(s.detail ? { detail: s.detail } : {}),
  }
}

/** The first two of `names`, and how many more of `total` there are: "Nora Lind, Theo Brandt and 3 more". */
function some(names: readonly string[], total: number): string {
  const shown = names.slice(0, 2)
  return total > shown.length ? `${shown.join(', ')} and ${fmtCount(total - shown.length, display())} more` : listed(shown)
}

/** How much a step on a tool nobody has reviewed says it moves, the first three: "Amount: 500". Null when it says none. */
function amountsLine(s: ActionStep): string | null {
  const lines = isUnreviewed(s) ? s.lines.filter(saysAmount) : []
  if (lines.length === 0) return null
  const rows = argRows(lines)
  const labels = rows && moneyLabels(rows)
  const shown = (rows ? rows.map((r, i) => `${labels![i]}: ${r.value}`) : lines).slice(0, 3)
  const more = lines.length - shown.length
  return more > 0 ? `${shown.join(', ')} and ${fmtCount(more, display())} more ${more === 1 ? 'amount' : 'amounts'}` : listed(shown)
}

/**
 * The short line under a step's title: which records it changes, or what its change does, and how much, since the one yes
 * covers it whether or not the step was opened. Null when the title says it all.
 */
export function stepLine(s: ActionStep): string | null {
  const amounts = amountsLine(s)
  if (s.summary !== s.title) return amounts === null ? s.summary : `${s.summary} ${amounts}`
  const { batch } = s
  if (batch) {
    const names = batch.firstRows.map((r, i) => {
      const v = rowView(r, batch.firstDetails?.[i])
      // With the store's facts the row leads with who or what; else its record, whose change the title already names.
      return v.sub !== undefined ? v.main : [v.ref, v.amount].filter(Boolean).join(' ')
    })
    return names.length === 0 ? null : `${some(names, batch.itemCount)}${batch.totals.amount ? `, ${batch.totals.amount}` : ''}`
  }
  const rows = s.detail ? detailRows(s.detail) : []
  // One product is already the title's own name for it (`cardTitle`).
  if (rows.length > 1 || rows[0]?.ref) return some(rows.map(r => [r.main || r.ref, r.amount].filter(Boolean).join(', ')), rows.length)
  if (amounts !== null) return amounts
  const arg = isUnreviewed(s) ? argRows(s.lines)?.[0] : undefined
  return arg ? `${arg.label}: ${arg.value}` : s.lines[0] ?? null
}

export type StepMark = 'number' | 'going' | 'done' | 'part' | 'failed' | 'check'
/**
 * Where a step is: its mark, its word, and why once there is a reason. No word while the card waits, nor on a card that
 * ended with no step run (the card's own line says that once for all of them).
 */
export function stepStatus(card: Pick<ActionCard, 'state'>, s: ActionStep): { mark: StepMark; word: string | null; why: string | null } {
  if (s.partDone) return { mark: 'part', word: 'Partly done', why: s.result ?? null }
  switch (s.state) {
    case 'waiting': return { mark: 'number', word: null, why: null }
    case 'queued': return { mark: 'number', word: 'Waiting its turn', why: null }
    case 'sending': return { mark: 'going', word: 'Going out now', why: null }
    // Done with nothing sent (the order was already on hold) has to say so: "Done" alone reads as our change. A plain send adds nothing.
    case 'done': return { mark: 'done', word: 'Done', why: s.result && !s.result.startsWith('Sent.') ? s.result : null }
    // Some of its records went out and some didn't, which the server's result counts: it isn't done, and it didn't fail whole.
    case 'failed': return s.batch && s.batch.failedCount !== s.batch.itemCount ? { mark: 'part', word: 'Not all done', why: resultText(s) } : { mark: 'failed', word: 'Failed', why: s.result ?? null }
    case NEEDS_CHECK: return { mark: 'check', word: 'Needs a check', why: s.result ?? null }
    case NOT_RUN: {
      const whole = card.state === 'denied' || card.state === 'withdrawn' || card.state === 'expired'
      return { mark: 'number', word: whole ? null : "Didn't run", why: whole ? null : s.lapsed ?? null }
    }
  }
}

/** Whether this step waits for the viewer to say what became of it. */
export const stepAsks = (s: ActionStep): boolean => s.canResolve && s.state === NEEDS_CHECK

/** Said while a step goes out, for a screen reader: "Step 2 of 3 is going out now." */
export function goingLine(card: ActionCard): string {
  const items = card.steps?.items ?? []
  const s = items.find(x => x.state === 'sending')
  return s ? `Step ${s.n} of ${items.length} is going out now.` : ''
}

/** A fact as a sentence about one step or several ("reaches customers", "reach customers"). The counts say nothing a step's own title doesn't. */
const RISKS: readonly (readonly [fact: string, one: string, many: string])[] = [
  [GUARDRAIL_TEXT.money, 'moves money', 'move money'],
  [GUARDRAIL_TEXT.customer, 'reaches customers', 'reach customers'],
  [GUARDRAIL_TEXT.access, 'changes who has access', 'change who has access'],
  [GUARDRAIL_TEXT.unreviewed, "uses a tool Inhouse hasn't reviewed", "use a tool Inhouse hasn't reviewed"],
  [GUARDRAIL_TEXT.destructive, "can't be taken back", "can't be taken back"],
]

/** What to know before one yes to all of it, by step: "Step 3 reaches customers and can't be taken back." Null once it's answered. */
export function stepsRisk(card: ActionCard): string | null {
  if (!card.steps || card.state !== 'waiting') return null
  const by = new Map<string, { ns: number[]; risks: typeof RISKS[number][] }>()
  for (const s of card.steps.items) {
    const facts = factsOf(stepCard(card, s)).slice(1)
    const risks = RISKS.filter(([fact]) => facts.includes(fact))
    if (risks.length === 0) continue
    const key = risks.map(r => r[0]).join('|')
    by.set(key, { risks, ns: [...(by.get(key)?.ns ?? []), s.n] })
  }
  const said = [...by.values()].map(({ ns, risks }) => `Step${ns.length > 1 ? 's' : ''} ${listed(ns.map(String))} ${listed(risks.map(r => r[ns.length > 1 ? 2 : 1]))}.`)
  return said.length > 0 ? said.join(' ') : null
}
