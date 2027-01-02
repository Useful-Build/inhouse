// The demo's whole fix on one card (server/outbox/group/): its steps are the cards each change would have had, answered
// together, then sent one at a time on the demo clock, each behind the one before it. One that doesn't do all it was
// approved for ends it, and the steps behind it never run. Pure: mock-actions.ts holds the card and says when it moved.
import { NEEDS_CHECK, NOT_RUN } from '../../shared/contract/action-states.ts'
import type { ActionCard, ActionItem, ActionStep } from '../../shared/contract/actions.ts'

/** A step as its own card, and its items when it's a batch. */
interface StepOf<I extends ActionItem> { card: ActionCard; items: I[] }
/** `stopAt`: the step whose last item doesn't go out, which ends the fix there. */
export interface Group<I extends ActionItem = ActionItem> { steps: StepOf<I>[]; stopAt?: number; approved?: { atMs: number; rev: number } }

/** How long a step takes to go out: long enough to be seen. */
export const STEP_SEND_MS = 1200

/** The server's words (server/outbox/words.ts, group/card.ts; server/outbox/demo-parity.test.ts holds them). */
export interface GroupWords { sent: string; failed: string; stepStopped: string }

const listed = (names: readonly string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`)
type State = ActionStep['state']

function stepOf(c: ActionCard, i: number, state: State, rev: number, more: Partial<ActionStep> = {}): ActionStep {
  return {
    n: i + 1, id: c.id, rev, state, title: c.title, lines: c.lines, summary: c.says ?? c.title, tool: c.tool, records: c.records, reachesCustomer: c.reachesCustomer, reversible: c.reversible,
    ...(c.guardrail ? { guardrail: c.guardrail } : {}), ...(c.batch ? { batch: c.batch } : {}), ...(c.detail ? { detail: c.detail } : {}), canResolve: false, ...more,
  }
}
const withCounts = (items: ActionStep[]): NonNullable<ActionCard['steps']> => {
  const count = (s: State) => items.filter(x => x.state === s).length
  return { items, counts: { done: count('done'), failed: count('failed'), unclear: count(NEEDS_CHECK), notRun: count(NOT_RUN) } }
}

/** The one card that asks for every step. */
export function groupCard(group: Group, can: ActionCard['can']): ActionCard {
  const cards = group.steps.map(s => s.card)
  const { detail: _d, batch: _b, guardrail: _g, says: _s, ...own } = cards[0]!
  return {
    ...own, rev: cards.length, kind: 'exact', state: 'waiting', can, title: `${cards.length} changes in ${listed([...new Set(cards.map(c => c.tool.label))])}`,
    lines: cards.map((c, i) => `${i + 1}. ${c.says ?? c.title}`), records: cards.reduce((n, c) => n + c.records, 0),
    reachesCustomer: cards.some(c => c.reachesCustomer), reversible: cards.every(c => c.reversible), steps: withCounts(cards.map((c, i) => stepOf(c, i, 'waiting', 1))),
  }
}

/** What the server says came of the whole fix once any of it ran (group/card.ts `stepsResult`). */
export function groupResult({ items, counts: c }: NonNullable<ActionCard['steps']>): string | undefined {
  if (c.done + c.failed === 0) return undefined
  const partly = items.filter(s => s.partDone).length, failed = c.failed - partly
  return [
    c.done === items.length ? (items.length === 2 ? 'Both steps are done.' : `All ${items.length} steps are done.`) : `${c.done} of ${items.length} steps ${c.done === 1 ? 'is' : 'are'} done.`,
    ...(partly > 0 ? [`${partly} ${partly === 1 ? 'was' : 'were'} only partly done.`] : []), ...(failed > 0 ? [`${failed} failed.`] : []), ...(c.notRun > 0 ? [`${c.notRun} didn’t run.`] : []),
  ].join(' ')
}

/** The answered card, every step with it: approved, or said no to or taken back and never run. */
export function answeredGroup(card: ActionCard, state: 'approved' | 'denied' | 'withdrawn', can: ActionCard['can']): ActionCard {
  const items = card.steps!.items.map(s => ({ ...s, rev: s.rev + 1, state: state === 'approved' ? 'queued' as const : NOT_RUN as typeof NOT_RUN }))
  return { ...card, state, can, rev: card.rev + items.length, steps: withCounts(items) }
}

/** An approved fix as it stands at `now`, its items with it. `ended`: its last step to run has. */
export function runGroup<I extends ActionItem>(card: ActionCard, group: Group<I>, now: number, words: GroupWords): { card: ActionCard; steps: StepOf<I>[]; ended: boolean } {
  const { approved, stopAt } = group
  if (!approved) throw new Error('The demo ran a fix nobody approved.')
  const last = stopAt ?? group.steps.length
  const at = Math.min(last, Math.max(0, Math.floor((now - approved.atMs) / STEP_SEND_MS)))
  const ended = at === last
  const steps = group.steps.map((s, i): StepOf<I> => {
    if (i >= at) return ended ? { ...s, items: s.items.map(it => ({ ...it, state: 'withdrawn' as const })) } : s
    const n = s.items.length, stops = i + 1 === stopAt
    const items = s.items.map(it => (stops && it.n === n ? { ...it, state: 'failed' as const, result: words.failed } : { ...it, state: 'sent' as const, result: words.sent }))
    const batch = s.card.batch && { ...s.card.batch, ...(stops ? { failedCount: 1 } : {}) }
    return { items, card: { ...s.card, ...(batch ? { batch } : {}), result: batch ? `${words.sent} ${stops ? n - 1 : n} of ${n} went out` : stops ? words.failed : words.sent } }
  })
  const items = steps.map((s, i) => (i < at ? stepOf(s.card, i, i + 1 === stopAt ? 'failed' : 'done', 4, { result: s.card.result, ...(i + 1 === stopAt && s.items.length > 1 ? { partDone: true } : {}) })
    : ended ? stepOf(s.card, i, NOT_RUN, 3, { lapsed: words.stepStopped }) : stepOf(s.card, i, i === at ? 'sending' : 'queued', i === at ? 3 : 2)))
  const said = withCounts(items)
  const result = groupResult(said)
  // Every step's start and end is a revision of the card, as on the server.
  return { ended, steps, card: { ...card, rev: approved.rev + 2 * at + 1, state: ended ? (stopAt === undefined ? 'sent' : 'failed') : 'sending', steps: said, ...(result ? { result } : {}) } }
}
