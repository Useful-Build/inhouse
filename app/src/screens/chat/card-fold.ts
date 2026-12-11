// Whether a chat's question or action card has settled, so the thread folds it into its turn's steps row (bubbles.ts
// `Folds`). The server's state is the one truth: each card is read once by its id (an action's card, a question's settled
// read, which has none while it is open), and the cards the thread shows tell this what they read after that (AskCard's every
// newer card, QuestionCard's answer), so a card folds the moment its own read says it settled, live or after a reload. A
// question settled elsewhere is read again on its `question.updated`, and a card open when last read is read again each time
// a thread mounts (it may have settled while no thread was listening); until that read lands it is drawn as it was last
// read, so a thread drawn again looks as it did. Like traces.ts, readers render through `useCardFolds()`. Each card's last
// read is also kept whole for the tab (`lastAction`, `lastQuestion`): a card drawn again (a chat opened again) starts from
// it, so it never shows its loading line twice. An action is read once per thread mount: its card takes the read this
// makes (`lastAction`'s `current`, `actionRead`) instead of reading it a second time.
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
/** Cards open when a thread mounted, to read again when next shown. */
const stale = new Set<string>()
/**
 * Each action's newest card read in this tab, and when (the browser's clock: its hold counts down from then), and in which
 * thread mount (`mount`; -1 once an `action.updated` names a newer rev, so the card is read again when next shown).
 */
const actions = new Map<string, { card: ActionCard; at: number; mount: number }>()
/** Each action's read out now (this module's own), for its card to take instead of reading it again. */
const pending = new Map<string, Promise<ActionCard>>()
/** The thread mounts so far (`recheckOpenCards`). */
let mount = 0
/** Each question as last read in this tab; null for one its card couldn't find (not open, no settled read). */
const questions = new Map<string, Question | null>()
const listeners = new Set<() => void>()
let version = 0
let n = 0

// The demo's scenario changes what its cards are, so it's part of the key (as traces.ts).
const keyOf = (kind: 'a' | 'q', id: string) => `${useUi.getState().scenario}|${kind}:${id}`

function set(key: string, k: Known): void {
  known.set(key, k)
  stale.delete(key)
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

/** Keeps `card` as its action's last read, unless a newer one is kept. */
function keep(key: string, card: ActionCard): boolean {
  if (card.rev < (actions.get(key)?.card.rev ?? 0)) return false
  actions.set(key, { card, at: Date.now(), mount })
  return true
}

const readAction = (id: string) => read(keyOf('a', id), async () => {
  const key = keyOf('a', id)
  const out = agent.action(id)
  pending.set(key, out)
  const card = await out.finally(() => { if (pending.get(key) === out) pending.delete(key) })
  keep(key, card)
  // A newer card kept meanwhile is the one that counts.
  return actionKnown(actions.get(key)?.card ?? card)
})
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
  // An action changed: its card, if shown, reads itself; one drawn later (a far row back in view) must read it again.
  agent.onActionUpdated(u => {
    const kept = actions.get(keyOf('a', u.actionId))
    if (kept && u.rev > kept.card.rev) kept.mount = -1
  })
}

/**
 * A card part's fold: the settled card, null when it stays (open, unreadable, or no card at all), undefined while its first
 * read is out (asked on the first call). A card read again on a new thread mount stays as last read until that read lands.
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
    readIt()
  }
  return k.at === 'settled' ? k.fold : null
}

/** An action's card as its card in the thread read it (AskCard's every newer card). */
export function noteAction(card: ActionCard): void {
  const key = keyOf('a', card.id)
  if (!keep(key, card)) return
  reads.set(key, ++n)
  set(key, actionKnown(card))
}

/** A question as its card in the thread read it, or as the answer there returned it. */
export function noteQuestion(q: Question): void {
  const key = keyOf('q', q.id)
  questions.set(key, q)
  reads.set(key, ++n)
  set(key, questionKnown(q))
}

/** A question its card couldn't find (not open, no settled read): drawn again, the card says it isn't waiting. */
export function noteNoQuestion(id: string): void {
  questions.set(keyOf('q', id), null)
}

/**
 * The action's newest card read in this tab, and when; undefined for one never read here. `current`: read since the
 * thread mounted and not changed since, so its card needn't read it again on mount.
 */
export function lastAction(id: string): { card: ActionCard; at: number; current: boolean } | undefined {
  const kept = actions.get(keyOf('a', id))
  return kept && { card: kept.card, at: kept.at, current: kept.mount === mount }
}

/** This module's read of the action, while it is out: the card takes it in place of a read of its own. */
export const actionRead = (id: string): Promise<ActionCard> | undefined => pending.get(keyOf('a', id))

/** The question as its card last read it in this tab (null: it couldn't find it); undefined for one never read here. */
export const lastQuestion = (id: string): Question | null | undefined => questions.get(keyOf('q', id))

/** Every card open when last read is read again when next shown (drawn as last read until that read lands). */
export function recheckOpenCards(): void {
  mount++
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
