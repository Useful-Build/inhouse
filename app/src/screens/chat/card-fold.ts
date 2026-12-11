// Whether a chat's question or action card has settled, so the thread folds it into its turn's steps row (bubbles.ts
// `Folds`). The server's state is the one truth: each card is read once by its id (an action's card, a question's settled
// read, which has none while it is open), and the cards the thread shows tell this what they read after that (AskCard's every
// newer card, QuestionCard's answer), so a card folds the moment its own read says it settled, live or after a reload. A
// question settled elsewhere is read again on its `question.updated`, and a card open when last read is read again each time
// a thread mounts (it may have settled while no thread was listening). Like traces.ts, readers render through `useCardFolds()`.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { agent } from '../../agent'
import type { ActionCard, MessagePart, Question } from '../../agent/types'
import { NEEDS_CHECK } from '../../../shared/contract/action-states'
import { useUi } from '../../state/store'

/** A settled card, as the steps row tells it. */
export type CardFold = { kind: 'action'; card: ActionCard } | { kind: 'question'; question: Question }

type Known = { at: 'open' } | { at: 'settled'; fold: CardFold } | { at: 'failed' }

/**
 * The states whose card stays in the thread: still waiting on a person, in its hold (Undo), going out or needing a check
 * (ask-card.ts `OPEN_STATES`), or ended without going out (failed, expired), which the person must see where it was asked.
 * A sent batch with failed items stays too (`staysOf`).
 */
const STAYS = new Set<ActionCard['state']>(['waiting', 'approved', 'sending', NEEDS_CHECK, 'failed', 'expired'])

const known = new Map<string, Known>()
/** The newest read of each card: an older one that lands late is dropped. */
const reads = new Map<string, number>()
/** The newest rev seen of each action, so an older card never replaces a newer one. */
const revs = new Map<string, number>()
/** Cards open when a thread mounted, to read again before they are trusted (hidden in an ended turn until then). */
const stale = new Set<string>()
/** Stale cards whose read again is out. */
const rechecking = new Set<string>()
const listeners = new Set<() => void>()
let version = 0
let n = 0

// The demo's scenario changes what its cards are, so it's part of the key (as traces.ts).
const keyOf = (kind: 'a' | 'q', id: string) => `${useUi.getState().scenario}|${kind}:${id}`

function set(key: string, k: Known): void {
  known.set(key, k)
  stale.delete(key)
  rechecking.delete(key)
  version++
  listeners.forEach(l => l())
}

/** A card that stays: its state says so, or it is a sent batch some of whose items didn't go out (seen where it was asked). */
const staysOf = (card: ActionCard): boolean => STAYS.has(card.state) || (card.state === 'sent' && (card.batch?.failedCount ?? 0) > 0)

function actionKnown(card: ActionCard): Known {
  return staysOf(card) ? { at: 'open' } : { at: 'settled', fold: { kind: 'action', card } }
}

function questionKnown(q: Question): Known {
  return q.state === 'open' ? { at: 'open' } : { at: 'settled', fold: { kind: 'question', question: q } }
}

/** Reads one card; only the newest read of it is kept. A failed read leaves the card in place: it says so itself. */
function read(key: string, load: () => Promise<Known>): void {
  const mine = ++n
  reads.set(key, mine)
  load().then(
    k => { if (reads.get(key) === mine) set(key, k) },
    (e: unknown) => { if (reads.get(key) !== mine) return; console.warn('Inhouse: could not read a card in this chat.', e); set(key, { at: 'failed' }) },
  )
}

const readAction = (id: string) => read(keyOf('a', id), async () => actionKnown(await agent.action(id)))
// A question that isn't open is read by its id; none back means it is open (or can't be read), and its card stays.
const readQuestion = (id: string) => read(keyOf('q', id), async () => {
  const settled = await agent.settledQuestion(id)
  return settled ? questionKnown(settled) : { at: 'open' }
})

let heard = false
function hear(): void {
  if (heard) return
  heard = true
  // Settled or asked again where this thread's card didn't answer it: read it again.
  agent.onQuestionUpdated(u => { if (known.has(keyOf('q', u.questionId))) readQuestion(u.questionId) })
}

/**
 * A card part's fold: the settled card, null when it stays (open, unreadable, or no card at all), undefined while its first
 * read is out (asked on the first call).
 */
export function cardFoldOf(part: MessagePart): CardFold | null | undefined {
  const card = part.type === 'ask' ? { kind: 'a' as const, id: part.actionId } : part.type === 'question' ? { kind: 'q' as const, id: part.questionId } : null
  // A question a script hasn't asked yet has no id: nothing to read.
  if (card === null || card.id === '') return null
  hear()
  const key = keyOf(card.kind, card.id)
  const k = known.get(key)
  const readIt = () => { if (card.kind === 'a') readAction(card.id); else readQuestion(card.id) }
  if (k === undefined) {
    if (!reads.has(key)) readIt()
    return undefined
  }
  if (stale.has(key)) {
    stale.delete(key)
    rechecking.add(key)
    readIt()
  }
  if (rechecking.has(key)) return undefined
  return k.at === 'settled' ? k.fold : null
}

/** An action's card as its card in the thread read it (AskCard's every newer card). */
export function noteAction(card: ActionCard): void {
  const key = keyOf('a', card.id)
  if (card.rev < (revs.get(key) ?? 0)) return
  revs.set(key, card.rev)
  reads.set(key, ++n)
  set(key, actionKnown(card))
}

/** A question as its card in the thread read it, or as the answer there returned it. */
export function noteQuestion(q: Question): void {
  const key = keyOf('q', q.id)
  reads.set(key, ++n)
  set(key, questionKnown(q))
}

/** Every card open when last read is read again when next shown, and not trusted open until then. */
export function recheckOpenCards(): void {
  for (const [key, k] of known) if (k.at === 'open') stale.add(key)
}

/** Once per thread mount, before its first render: `recheckOpenCards`. */
export function useRecheckOpenCards(): void {
  useState(recheckOpenCards)
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
/** Re-renders when a card's state is known or changes. */
export const useCardFolds = (): number => useSyncExternalStore(subscribe, () => version)

/**
 * The place of a card part (ask-part.tsx, question-part.tsx). A card that folds while it holds the focus (its answer button,
 * the heading its answer moved the focus to, Undo) hands it to the composer as it leaves, not to the page. Checked as it
 * leaves (its element is still in the page then), since the card itself may move the focus after it told this its answer.
 */
export function useFoldFocus(part: MessagePart) {
  const ref = useRef<HTMLDivElement>(null)
  const partRef = useRef(part)
  useLayoutEffect(() => { partRef.current = part })
  useLayoutEffect(() => {
    const el = ref.current
    return () => {
      if (el?.contains(document.activeElement) && cardFoldOf(partRef.current)) document.querySelector<HTMLElement>('[data-composer] textarea')?.focus()
    }
  }, [])
  return ref
}
