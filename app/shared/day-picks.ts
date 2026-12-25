// The day's picked set (New Task's card fan and its Shuffle sets), built once from a run of the morning check: pure, so
// the same run always gives the same sets, and the server stores what it built with the run. The texts are the fixed
// tables of shared/picks.ts; from the model come only which leads, their order and their figures.
import type { LeadKind, PickCard, Picks } from './contract/picks.ts'
import type { MorningCheckLead } from './contract/today.ts'
import type { Area } from './contract/today-kinds.ts'
import { LEADS, ROUTINES, STARTER_TOOLS, STARTERS, arrange, customCards, leadCard, routineCard, starterCard, topicOf, withTopics } from './picks.ts'
import type { CustomTool, StarterTool } from './picks.ts'

/** The questions a set takes besides its routine. */
const QUESTIONS_PER_SET = 4

/**
 * The lead kind each of a tool's starter questions asks about, in `STARTERS` order: a lead of that kind takes the
 * starter's place (they ask the same thing), and the starter has the kind's Today area. Tools missing here have no
 * leads yet and their starters no area.
 */
const STARTER_KINDS: Partial<Record<StarterTool, readonly (LeadKind | null)[]>> = {
  shopify: ['sales-change', 'orders-waiting', 'sell-out-soon', 'refunds-rising'],
  stripe: ['disputes-open', 'payout-next', null],
  klaviyo: ['flow-revenue', 'campaign-results', null],
  gorgias: ['ticket-themes', null, null],
  shipbob: ['ship-times', null, null],
  loopreturns: ['return-reasons', null, null],
  triplewhale: ['channel-roas', null, null],
  slack: [null, 'team-unanswered', null],
}

interface Candidate { card: PickCard; lead: number | null }

/**
 * The day's sets. `leads`: the run's leads, strongest first (normalised: at most one per kind). `skipAreas`: the Today
 * areas that hold a card from this run or weren't read in full: their leads are left out and their starters asked
 * last, so the picks don't repeat Today. `readable`: the tools the server can read now, by key. `custom`: the tools
 * connected by address that no table names, each with its one plain question after the named tools'. Null when none
 * of them has questions.
 *
 * Each set takes one question per readable tool in turn until it has 4, the tools with leads first by their strongest:
 * a tool's leads first, then its starter questions (a starter a lead already asks is left out). Within a set the leads
 * come first in their order, then the starters, laid out with the strongest in the middle; then the routine for that
 * set, if the readable tools have one left. The sets after the first are what Shuffle deals, until every question is
 * used. No question shows twice.
 */
export function dayPicks(input: { leads: readonly MorningCheckLead[]; skipAreas: readonly Area[]; readable: readonly string[]; custom?: readonly CustomTool[]; fromRun: string }): Picks | null {
  const tools = STARTER_TOOLS.filter(t => input.readable.includes(t))
  const custom: Candidate[][] = customCards(input.custom ?? []).map(card => [{ card, lead: null }])
  if (tools.length === 0 && custom.length === 0) return null
  const skip = new Set<string>(input.skipAreas)
  const open = (kind: LeadKind | null) => { const area = kind === null ? null : LEADS[kind].area; return area === null || !skip.has(area) }
  const kinds = new Set<LeadKind>()
  const leads = input.leads.filter(l => (tools as readonly string[]).includes(l.tool) && LEADS[l.kind].tool === l.tool && open(l.kind) && !kinds.has(l.kind) && kinds.add(l.kind))
  // A tool's queue: its leads, its starters, then its starters of Today's areas (asked last, so a tool whose every
  // question is about Today still gets its card). A starter a lead already asks is left out. A lead of Today's areas
  // never comes back (its card is on Today, or its area wasn't read in full).
  const queues: Candidate[][] = [...tools.map(t => {
    const own: Candidate[] = leads.flatMap((l, i) => (l.tool === t ? [{ card: leadCard(l), lead: i }] : []))
    const starters = STARTERS[t].flatMap((_, n) => {
      const kind = STARTER_KINDS[t]?.[n] ?? null
      return kind !== null && kinds.has(kind) ? [] : [{ card: starterCard(t, n), lead: null, last: !open(kind) }]
    })
    return [...own, ...starters.filter(c => !c.last), ...starters.filter(c => c.last)]
  }).map((q, i) => ({ q, i, lead: q.find(c => c.lead !== null)?.lead ?? Infinity }))
    // The tools with leads first, by their strongest (so the day's strongest lead is in the first set), then the rest in
    // strength order.
    .sort((a, b) => a.lead - b.lead || a.i - b.i).map(x => x.q), ...custom]
  const routines = ROUTINES.filter(r => r.tools.every(t => tools.includes(t)))
  const sets: PickCard[][] = []
  while (queues.some(q => q.length > 0)) {
    const picked: Candidate[] = []
    while (picked.length < QUESTIONS_PER_SET && queues.some(q => q.length > 0)) {
      for (const q of queues) if (picked.length < QUESTIONS_PER_SET && q.length > 0) picked.push(q.shift()!)
    }
    const strongest = [...picked.filter(c => c.lead !== null).sort((a, b) => a.lead! - b.lead!), ...picked.filter(c => c.lead === null)]
    const routine = routines[sets.length]
    sets.push(withTopics(arrange(strongest.map(c => c.card), routine ? routineCard(routine) : null), topicOf))
  }
  return { sets, fromRun: input.fromRun }
}
