// Approvals' cards, worked out from what waits: which requests it shows, in which section, and which like requests share one
// card. Pure, so the page draws it and the tests read it. A request that must be answered alone (shared/alone.ts) is never in
// a group; the server says what's alike (`card.like`).
import { isAlone } from '../../../shared/alone'
import { withStockNames } from '../../../shared/stock-names'
import { NEEDS_CHECK } from '../../../shared/contract/action-states'
import type { ActionCard, Question } from '../../agent/types'
import { isOpenAsk, waitsOnViewer } from '../../state/waits'
import { kickerTone, outcomeOf } from '../chat/ask-card'
import type { Whose } from '../chat/ask-card'
import { cardTitle } from '../chat/item-detail'

export type Section = 'answer' | 'alone' | 'quick' | 'team'
export const SECTIONS: readonly { key: Section; title: string }[] = [
  { key: 'answer', title: 'Needs your answer' }, { key: 'quick', title: 'Quick to clear' },
  { key: 'alone', title: 'One at a time' }, { key: 'team', title: 'Waiting on your team' },
]

/** A drafted fix of the demo's, as the page needs it (the product has none). */
export interface DraftRow { id: string; title: string; alone: boolean }

/** What a card of like requests asks for, with the store's names where the server's words put ids. */
export const likeTitle = (cards: readonly ActionCard[]): string => cap(withStockNames(cards[0]!.like!.what, cards.find(c => c.detail)?.detail))

export type Row = { id: string; section: Section; title: string } & (
  | { kind: 'question'; question: Question; settled: boolean }
  | { kind: 'action'; card: ActionCard }
  | { kind: 'group'; cards: ActionCard[] }
  | { kind: 'draft' })

export const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)
export const requestsText = (n: number): string => `${n} ${n === 1 ? 'request' : 'requests'}`

/** A bulk change on its way out, or about to be: its rest can be stopped from its card, and stopped, one of it may still be going. */
const goingInBulk = (a: ActionCard): boolean => ((a.state === 'approved' || a.state === 'sending') && a.batch !== undefined)
  || (a.steps?.items.some(s => s.batch !== undefined && (s.state === 'queued' || s.state === 'sending')) ?? false)

/** A card answered here leaves the list, unless it came back, didn't go as approved (a person still has to see it) or goes out in bulk. */
export const cleared = (a: ActionCard): boolean =>
  a.state !== 'waiting' && !goingInBulk(a) && a.state !== NEEDS_CHECK && !['bad', 'part'].includes(kickerTone(a))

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
  const theirs = isOpenAsk(a) ? !waitsOnViewer(a) && !a.can.undo && !a.can.stopRest : whose !== null && a.approverKind !== 'admins'
  if (theirs) return 'team'
  return isAlone(a) || a.state === NEEDS_CHECK ? 'alone' : 'quick'
}

const groupId = (key: string) => `like:${key}`

export function rowsOf({ questions, settled, actions, drafts, whose, at, answered, tried }: {
  questions: readonly Question[]
  /** The questions that need no answer any more: connected here, answered elsewhere or expired. */
  settled: ReadonlySet<string>
  actions: readonly ActionCard[]; drafts: readonly DraftRow[]; whose: (a: ActionCard) => Whose
  /** The cards answered on this page; true for one a person said the outcome of ("It didn't go out"), which leaves whatever that was. */
  answered: ReadonlyMap<string, boolean>
  /** The request the person is on. */
  at: string | null
  /** The cards and questions an answer here was refused for, and their groups: they stay, settled or alone in their group, so each can say why. */
  tried: ReadonlySet<string>
}): Row[] {
  // What's settled leaves the page, but for the one the person is on, one refused here, and one answered here that came back.
  const shown = actions.filter(a => (answered.has(a.id) ? !answered.get(a.id) && !cleared(a)
    : isOpenAsk(a) || tried.has(a.id) || at === a.id || (a.like !== undefined && at === groupId(a.like.key))))
  // One that needs a check, or came back from an answer, is its own card with its own answers.
  const groups = (a: ActionCard): a is ActionCard & { like: NonNullable<ActionCard['like']> } => a.like !== undefined && a.state !== NEEDS_CHECK && !answered.has(a.id)
  const alike = new Map<string, ActionCard[]>()
  for (const a of shown) if (groups(a)) alike.set(a.like.key, [...(alike.get(a.like.key) ?? []), a])
  const grouped = (a: ActionCard) => groups(a) && (alike.get(a.like.key)!.length > 1 || tried.has(a.like.key))
  const rows: Row[] = questions.filter(q => !settled.has(q.id) || at === q.id || tried.has(q.id)).map(q => ({ kind: 'question', id: q.id, section: 'answer', title: q.steps?.[0]?.question ?? q.question, question: q, settled: settled.has(q.id) }))
  for (const a of shown) {
    if (!grouped(a)) {
      rows.push({ kind: 'action', id: a.id, section: sectionOf(a, whose(a)), title: cardTitle(a), card: a })
      continue
    }
    const cards = alike.get(a.like!.key)!
    if (cards[0] === a) rows.push({ kind: 'group', id: groupId(a.like!.key), section: 'quick', title: likeTitle(cards), cards })
  }
  for (const d of drafts) rows.push({ kind: 'draft', id: `draft:${d.id}`, section: d.alone ? 'alone' : 'quick', title: d.title })
  return SECTIONS.flatMap(s => rows.filter(r => r.section === s.key))
}

/** How many answers it waits on this person for. */
const waitingIn = (r: Row): number =>
  r.kind === 'group' ? r.cards.filter(waitsOnViewer).length : r.kind === 'action' ? Number(waitsOnViewer(r.card)) : r.kind === 'question' ? Number(!r.settled) : 1

/** What a request shows, by revision: when it's drawn anew under the person, it isn't what they read. A batch says itself what joined. */
export const versionOf = (r: Row): string =>
  r.kind === 'group' ? r.cards.map(c => `${c.id}@${c.rev}`).join() : r.kind === 'action' && !r.card.batch ? String(r.card.rev) : ''

/** Where the keyboard goes once `gone` left the page: the next request this person can answer, else the one before it. */
export function nextUp(before: readonly string[], rows: readonly Row[], gone: string): string | null {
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
