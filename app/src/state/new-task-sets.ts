// New Task's cards (new-task-ideas.ts says which set and why): shared/picks.ts's questions, laid out for the fan. This
// file and the fan load on demand, when a blank New Task or the empty chat list first shows, not with Today.
import type { PickCard } from '../../shared/contract/picks'
import { STARTER_TOOLS, TOPICS, arrange, noToolsSet, starterSet, unreadableSet } from '../../shared/picks'
import type { Deal } from './new-task-ideas'

/** What still works with no tool: for readable tools that have no starter questions, before their first check. */
const WITHOUT_TOOLS: readonly PickCard[] = arrange([TOPICS.brand, TOPICS.setup, TOPICS.returnsPolicy, TOPICS.description], null)

/** The sets Shuffle deals in turn, the first shown first. Empty while the tools load. */
export function setsOf(deal: Deal): (readonly PickCard[])[] {
  switch (deal.from) {
    case 'nothing': return []
    case 'no-tools': return [noToolsSet()]
    case 'unreadable': return [deal.fix ? unreadableSet(deal.fix) : [TOPICS.brand, TOPICS.returnsPolicy, TOPICS.description]]
    case 'picks': return [...deal.sets]
    case 'starter': return [starterSet(deal.tools ?? STARTER_TOOLS) ?? WITHOUT_TOOLS]
  }
}

/**
 * A set's cards that ask a question (not a routine, a connect or a fix), strongest first: `arrange` read backwards
 * (the middle card, then leftward from it, then the rest to its right; a routine, last, is left out).
 */
export function questionsOf(set: readonly PickCard[]): PickCard[] {
  const n = set.at(-1)?.kind === 'routine' ? set.length - 1 : set.length
  if (n === 0) return []
  const centre = Math.floor(n / 2)
  const order = [...Array.from({ length: centre + 1 }, (_, i) => centre - i), ...Array.from({ length: n - centre - 1 }, (_, i) => centre + 1 + i)]
  return order.map(i => set[i]!).filter(c => c.kind === 'lead' || c.kind === 'topic')
}
