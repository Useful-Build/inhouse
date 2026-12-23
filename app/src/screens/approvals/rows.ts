// Approvals' list, worked out from what waits: which requests it shows, in which section, and which like requests share one
// row. Pure, so the page draws it and the tests read it. A request that must be answered alone (shared/alone.ts) is never in
// a group; the server says what's alike (`card.like`).
import { isAlone } from '../../../shared/alone'
import { NEEDS_CHECK } from '../../../shared/contract/action-states'
import type { ActionCard, Question } from '../../agent/types'
import { fmtAskedAgo } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { isOpenAsk, waitsOnViewer } from '../../state/waits'
import { GUARDRAIL_TEXT, itemsText, kickerOf, kickerTone, outcomeOf } from '../chat/ask-card'
import type { Whose } from '../chat/ask-card'
import { cardTitle } from '../chat/item-detail'

export type Section = 'answer' | 'alone' | 'quick' | 'team'
export const SECTIONS: readonly { key: Section; title: string }[] = [
  { key: 'answer', title: 'Needs your answer' }, { key: 'alone', title: 'One at a time' },
  { key: 'quick', title: 'Quick to clear' }, { key: 'team', title: 'Waiting on your team' },
]

/** A drafted fix of the demo's, as the list needs it (the product has none). */
export interface DraftRow { id: string; title: string; sub: string; alone: boolean }

export type Row = { id: string; section: Section; title: string; sub: string; side?: string } & (
  | { kind: 'question'; question: Question; settled: boolean }
  | { kind: 'action'; card: ActionCard }
  | { kind: 'group'; cards: ActionCard[] }
  | { kind: 'draft' })

export const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
export const requestsText = (n: number): string => `${n} ${n === 1 ? 'request' : 'requests'}`

/** A card answered here leaves the list, unless it came back or didn't go as approved: then a person still has to see it. */
export const cleared = (a: ActionCard): boolean =>
  a.state !== 'waiting' && a.state !== NEEDS_CHECK && !['bad', 'part'].includes(kickerTone(a))

/** A second request for a record its group already has is asked about by itself: one yes never adds an item's stock twice. */
export function oncePerRecord(actions: readonly ActionCard[]): ActionCard[] {
  const held = new Map<string, Set<string>>()
  return actions.map(a => {
    if (!a.like) return a
    const seen = held.get(a.like.key) ?? new Set<string>()
    held.set(a.like.key, seen)
    if (a.like.records.some(r => seen.has(r))) return { ...a, like: undefined }
    for (const r of a.like.records) seen.add(r)
    return a
  })
}

function sectionOf(a: ActionCard, whose: Whose): Section {
  const theirs = isOpenAsk(a) ? !waitsOnViewer(a) && !a.can.undo : whose !== null && a.approverKind !== 'admins'
  if (theirs) return 'team'
  return isAlone(a) || a.state === NEEDS_CHECK ? 'alone' : 'quick'
}

/** Why a request stands apart, or where it is: one short line under its title. */
function subOf(a: ActionCard, whose: Whose): string {
  if (a.state !== 'waiting' || whose !== null || !waitsOnViewer(a)) return kickerOf(a, whose)
  if (a.steps) return `${a.steps.items.length} steps`
  if (a.batch) return a.batch.totals.records === a.batch.itemCount ? `${itemsText(a.batch)} changes` : itemsText(a.batch)
  if (a.guardrail) return GUARDRAIL_TEXT[a.guardrail]
  if (a.movesMoney) return GUARDRAIL_TEXT.money
  if (a.spend) return 'Uses credits'
  if (a.reachesCustomer) return GUARDRAIL_TEXT.customer
  if (!a.reversible) return GUARDRAIL_TEXT.destructive
  return `${a.tool.label}, ${fmtAskedAgo(a.askedAt, nowOf(), display())}`
}

const groupId = (key: string) => `like:${key}`

export function rowsOf({ questions, settled, actions, drafts, whose, open, answered, tried }: {
  questions: readonly Question[]
  /** The questions that need no answer any more: connected here, answered elsewhere or expired. */
  settled: ReadonlySet<string>
  actions: readonly ActionCard[]; drafts: readonly DraftRow[]; whose: (a: ActionCard) => Whose
  /** The cards answered on this page; true for one a person said the outcome of ("It didn't go out"), which leaves whatever that was. */
  answered: ReadonlyMap<string, boolean>
  /** The open row. */
  open: string | null
  /** The cards an answer here was refused for, and their groups: they stay, settled or alone in their group, so each can say why. */
  tried: ReadonlySet<string>
}): Row[] {
  // What's settled leaves the list, but for the one being read, one refused here, and one answered here that came back.
  const shown = actions.filter(a => (answered.has(a.id) ? !answered.get(a.id) && !cleared(a)
    : isOpenAsk(a) || tried.has(a.id) || open === a.id || (a.like !== undefined && open === groupId(a.like.key))))
  // One that needs a check, or came back from an answer, is its own card with its own answers.
  const groups = (a: ActionCard): a is ActionCard & { like: NonNullable<ActionCard['like']> } => a.like !== undefined && a.state !== NEEDS_CHECK && !answered.has(a.id)
  const alike = new Map<string, ActionCard[]>()
  for (const a of shown) if (groups(a)) alike.set(a.like.key, [...(alike.get(a.like.key) ?? []), a])
  const grouped = (a: ActionCard) => groups(a) && (alike.get(a.like.key)!.length > 1 || tried.has(a.like.key))
  const rows: Row[] = questions.filter(q => !settled.has(q.id) || open === q.id).map(q => ({ kind: 'question', id: q.id, section: 'answer', title: q.steps?.[0]?.question ?? q.question, sub: settled.has(q.id) ? 'No answer needed now' : 'A question', question: q, settled: settled.has(q.id) }))
  for (const a of shown) {
    if (!grouped(a)) {
      const money = a.guardrail === 'money' && a.detail?.rows.length === 1 ? a.detail.rows[0]!.amount : undefined
      rows.push({ kind: 'action', id: a.id, section: sectionOf(a, whose(a)), title: cardTitle(a), sub: subOf(a, whose(a)), ...(money ? { side: money } : {}), card: a })
      continue
    }
    const cards = alike.get(a.like!.key)!
    if (cards[0] === a) rows.push({ kind: 'group', id: groupId(a.like!.key), section: 'quick', title: cap(a.like!.what), sub: a.tool.label, side: requestsText(cards.filter(waitsOnViewer).length), cards })
  }
  for (const d of drafts) rows.push({ kind: 'draft', id: `draft:${d.id}`, section: d.alone ? 'alone' : 'quick', title: d.title, sub: d.sub })
  return SECTIONS.flatMap(s => rows.filter(r => r.section === s.key))
}

const waitingIn = (r: Row): number =>
  r.kind === 'group' ? r.cards.filter(waitsOnViewer).length : r.kind === 'action' ? Number(waitsOnViewer(r.card)) : r.kind === 'question' ? Number(!r.settled) : 1

/** How many answers wait on this person: what the sidebar's badge counts. */
export const waitingCount = (rows: readonly Row[]): number => rows.reduce((n, r) => n + waitingIn(r), 0)

/** What the open request shows, by revision: when it's drawn anew under the person, it isn't what they read. A batch says itself what joined. */
export const versionOf = (r: Row): string =>
  r.kind === 'group' ? r.cards.map(c => `${c.id}@${c.rev}`).join() : r.kind === 'action' && !r.card.batch ? String(r.card.rev) : ''

/** The request to open once `gone` left the list: the next one this person can answer, else the one before it. */
export function nextOpen(before: readonly string[], rows: readonly Row[], gone: string): string | null {
  const mine = rows.filter(r => waitingIn(r) > 0).map(r => r.id)
  const after = before.slice(before.indexOf(gone) + 1)
  return after.find(id => mine.includes(id)) ?? mine.at(-1) ?? rows[0]?.id ?? null
}

/** What came of one answered card, in one line: its title, then the card's own words. */
export const saidOf = (a: ActionCard, whose: Whose): string => [`${cardTitle(a)}.`, outcomeOf(a, whose)].filter(Boolean).join(' ')

/** What came of a group's answer, over the cards it reached, as they are now, and how many it didn't. */
export function groupSaid(what: string, cards: readonly ActionCard[], refused: number): string {
  const n = cards.length, all = requestsText(n), is = n === 1 ? 'is' : 'are'
  const sent = cards.filter(a => a.state === 'sent' && cleared(a)).length
  const said = cards.every(a => a.state === 'denied') ? (cards[0]!.changeNote === undefined ? `You said no to ${all}. Nothing went out.` : `You sent ${all} back for a change. Nothing went out.`)
    : cards.some(a => a.state === 'approved' || a.state === 'sending') ? `${all} ${is} going out now.`
      : sent === n ? `${all} went out.` : `${sent} of ${all} went out.`
  return `${cap(what)}. ${said}${refused > 0 ? ` ${requestsText(refused)} didn’t go through.` : ''}`
}
