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
    case 'picks': return deal.sets.map(set => set.map(saidPlainly))
    case 'starter': return [starterSet(deal.tools ?? STARTER_TOOLS, deal.custom) ?? WITHOUT_TOOLS]
  }
}

/** A dollar figure as the check writes one ("$18,420", "$0"). */
const MONEY = /\$\d+(?:,\d{3})*(?:\.\d+)?/g
const amount = (figure: string) => Number(figure.slice(1).replaceAll(',', ''))

/**
 * The sales change said plainly. Its value comes unsigned (the fact says which way sales moved), so the stored question
 * reads "What drove the 100.0% change in sales this week?" for a drop to nothing. The check writes the fact as "$18,420
 * this week against $16,390 last week" (the morning check's own example): when those two figures agree with the stored
 * percent (and aren't contradicted by direction words), the card says the direction and a whole percent, "Why did sales
 * drop 12% this week?" over "Sales dropped 12%: $16,210 against $18,420." Otherwise it keeps its fact and rounds the
 * neutral question's percent.
 */
const UP_WORD = /\b(?:rose|grew|up|higher|increased)\b/i
const DOWN_WORD = /\b(?:dropped|fell|down|lower|decreased)\b/i

export function saidPlainly(c: PickCard): PickCard {
  if (c.id !== 'lead:sales-change') return c
  const stored = /(\d+(?:\.\d+)?)%/.exec(c.question)?.[1]
  const [now, before] = [...c.fact.matchAll(MONEY)].map(m => m[0])
  const exact = now !== undefined && before !== undefined && amount(before) > 0
    ? ((amount(now) - amount(before)) / amount(before)) * 100
    : null
  const agrees = exact !== null
    && (stored === undefined || Math.abs(Math.abs(exact) - Number(stored)) <= 0.5)
    && !(exact < 0 && UP_WORD.test(c.fact) && !DOWN_WORD.test(c.fact))
    && !(exact > 0 && DOWN_WORD.test(c.fact) && !UP_WORD.test(c.fact))
  const change = agrees ? Math.round(exact) : 0
  if (change !== 0) {
    const up = change > 0
    const pct = `${Math.abs(change)}%`
    return { ...c, question: `Why did sales ${up ? 'rise' : 'drop'} ${pct} this week?`, fact: `Sales ${up ? 'rose' : 'dropped'} ${pct}: ${now} against ${before}.` }
  }
  return { ...c, question: c.question.replace(/(\d+(?:\.\d+)?)%/, (_, n: string) => `${Math.round(Number(n))}%`) }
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
