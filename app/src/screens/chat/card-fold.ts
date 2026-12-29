// Whether a chat's question or action card has settled, so the thread folds it into its turn's steps row (bubbles.ts
// `Folds`), and each action's card as last read here: the one store of a chat's cards. The server's state is the one
// truth: a chat's page carries the cards it asks for (route 24 `cards`, `seedCards`), so each is known before the thread
// draws it; a card the page didn't carry is read once by its id (an action's card, a question's settled read, which has
// none while it is open); and the cards the thread shows tell this what they read after that (AskCard's every newer card,
// QuestionCard's answer), so a card folds the moment its own read says it settled, live or after a reload (an action's card
// that settled while shown first holds `SHOWN_SETTLE_MS`, so its last words show). A question
// settled elsewhere is read again on its `question.updated`, and a card open when last read is read again each time a
// thread mounts (it may have settled while no thread was listening); until that read lands it is drawn as it was last
// read, so a thread drawn again looks as it did. Like traces.ts, readers render through `useCardFolds()`. An action's card
// takes this module's read of it while it is out, or one just read with no change heard since (`actionRead`), rather
// than sending a second one; any other card it knows it draws at once and reads again (`lastCard`).
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { agent } from '../../agent'
import type { ActionCard, MessagePart, Question } from '../../agent/types'
import type { ChatPageCards } from '../../../shared/contract/chats'
import type { StoredMessage } from '../../agent/types'
import { NEEDS_CHECK, partOnly } from '../../../shared/contract/action-states'
import { useUi } from '../../state/store'
import { keepQuestion, lastQuestion } from './kept-cards'
import type { CardWait } from './status'

/** A settled card, as the steps row tells it. */
export type CardFold = { kind: 'action'; card: ActionCard } | { kind: 'question'; question: Question }

/** An open action keeps its card: the status line says whom it waits on (`cardWaitOf`). */
type Known = { at: 'open'; card?: ActionCard } | { at: 'settled'; fold: CardFold } | { at: 'failed' }

/**
 * The states whose card stays in the thread: still waiting on a person, approved and going out, or needing a check
 * (ask-card.ts `OPEN_STATES`), or ended without going out (failed, expired), which the person must see where it was asked.
 * A sent batch not all of which went out stays too (`staysOf`).
 */
const STAYS = new Set<ActionCard['state']>(['waiting', 'approved', 'sending', NEEDS_CHECK, 'failed', 'expired'])

const known = new Map<string, Known>()
/** The newest read of each card: an older one that lands late is dropped. */
const reads = new Map<string, number>()
/** Cards open when a thread mounted, to read again when next shown. */
const stale = new Set<string>()
/** The newest rev seen of each action, so an older card never replaces a newer one. */
const revs = new Map<string, number>()
/**
 * Each action's read out now (this module's own), for a card mounting to take instead of reading it again. One sent
 * before a change was heard (`hear`) may answer from before it, so it is dropped from here then: no card takes it.
 */
const pending = new Map<string, Promise<ActionCard>>()
/**
 * How long a card the store just read counts as current: a card drawn within it (the chat's page carried it and the
 * thread draws it, or an ended turn shows its card once its read lands) takes that read as its own. Drawn any later (a
 * chat opened again, a far row back in view), it reads again: it may have been decided anywhere meanwhile.
 */
export const FRESH_MS = 2000
/**
 * When each action's known card was read with no change heard since (the chat's page, this module's own read): the card
 * takes it as read within `FRESH_MS`. Dropped, like `pending`, once a change is heard.
 */
const fresh = new Map<string, number>()
/** When each question was last known settled here (its card's answer, a read of it): a chat's page read before then is older. */
const settledHere = new Map<string, number>()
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

/** A card that stays: its state says so, or it went out only in part (seen where it was asked). */
const staysOf = (card: ActionCard): boolean => STAYS.has(card.state) || (card.state === 'sent' && partOnly(card))

function actionKnown(card: ActionCard): Known {
  return staysOf(card) ? { at: 'open', card } : { at: 'settled', fold: { kind: 'action', card } }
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

const readAction = (id: string) => read(keyOf('a', id), async () => {
  const key = keyOf('a', id)
  const out = agent.action(id)
  pending.set(key, out)
  // Still this module's read as it lands: no change was heard while it was out (`hear` drops it then).
  let heardNothing = false
  const card = await out.finally(() => { heardNothing = pending.get(key) === out; if (heardNothing) pending.delete(key) })
  // Not older than a card its card told this meanwhile (then this read is dropped anyway: `read`).
  if (heardNothing && card.rev >= (revs.get(key) ?? 0)) {
    revs.set(key, card.rev)
    fresh.set(key, Date.now())
  }
  return actionKnown(card)
})
// A question that isn't open is read by its id; none back means it is open (or can't be read), and its card stays.
const readQuestion = (id: string) => read(keyOf('q', id), async () => {
  const settled = await agent.settledQuestion(id)
  if (settled) settledHere.set(keyOf('q', id), Date.now())
  return settled ? questionKnown(settled) : { at: 'open' }
})

let heard = false
function hear(): void {
  if (heard) return
  heard = true
  // Settled or asked again where this thread's card didn't answer it: read it again.
  agent.onQuestionUpdated(u => { if (known.has(keyOf('q', u.questionId))) readQuestion(u.questionId) })
  // An action changed (its card, if shown, reads itself), or Approvals did (answered in another tab or by an Admin, no
  // run of it here): a read out now may answer from before, so a card mounting from here on sends its own. The rev heard
  // is kept, so a chat's page read before the change and landing after it isn't taken as current (`seedCards`).
  agent.onActionUpdated(u => {
    const key = keyOf('a', u.actionId)
    if (u.rev > (revs.get(key) ?? 0)) { revs.set(key, u.rev); pending.delete(key); fresh.delete(key) }
  })
  agent.onApprovalsChanged(() => { pending.clear(); fresh.clear() })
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

/**
 * An answer pressed on an action's card, before the server's word: the status line moves on from the click's frame (the
 * card draws its own guess, AskCard.tsx). Null takes it back (refused, or the server's card landed). Not a fold: the card
 * never leaves the thread on a guess. By the action's id alone: a press lasts as long as its answer is on its way.
 */
const presses = new Map<string, { state: 'approved' | 'denied'; at: number }>()
export function notePress(actionId: string, state: 'approved' | 'denied' | null): void {
  if (state === null ? !presses.delete(actionId) : presses.get(actionId)?.state === state) return
  if (state !== null) presses.set(actionId, { state, at: Date.now() })
  version++
  listeners.forEach(l => l())
}


/**
 * The newest card of a live turn, as the status line tells it: a press here first, then the card as last read. Null for a
 * part that isn't an action's card, and while its first read is out.
 */
export function cardWaitOf(part: MessagePart): Exclude<CardWait, 'answer'> | null {
  if (part.type !== 'ask' || part.actionId === '') return null
  const press = presses.get(part.actionId)?.state
  if (press !== undefined) return press === 'approved' ? 'sending' : 'carrying'
  const k = known.get(keyOf('a', part.actionId))
  if (k === undefined || k.at === 'failed') return null
  if (k.at === 'settled') return 'carrying'
  if (k.card === undefined) return null
  const { state, can } = k.card
  if (state === 'waiting') return can.approve || can.allowOnce || can.alwaysAllow || can.deny ? 'you' : 'other'
  return state === 'approved' || state === 'sending' ? 'sending' : 'carrying'
}

/**
 * How long a card that settled while the person watched it (their press, or an answer landing while it showed) stays in the
 * thread before it folds into the steps row: long enough for its last words to arrive and be read, the boards' fold beat.
 */
export const SHOWN_SETTLE_MS = 1500
/** How often a card kept past its beat by the keyboard looks again whether the keyboard has left it. */
export const KEYS_RECHECK_MS = 250
const folding = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * Holds a card that settled before the person's eyes open for `SHOWN_SETTLE_MS`, then folds it as last known, unless a read
 * came meanwhile (that read's card stands). The beat counts from when the person saw the card settled: a No shows "Not
 * approved" on the press's own frame, so the server's word that confirms it lands partway through the beat, not before it.
 * A card the keyboard is still on stays until it leaves: folding it would take the focus off what the person is reading.
 */
function hold(key: string, card: ActionCard): void {
  const press = presses.get(card.id)
  const seenAt = press?.state === 'denied' && card.state === 'denied' ? press.at : Date.now()
  revs.set(key, card.rev)
  const mine = ++n
  reads.set(key, mine)
  set(key, { at: 'open', card })
  clearTimeout(folding.get(key))
  const fold = () => {
    if ([...shown.get(key) ?? []].some(keysOn => keysOn())) {
      folding.set(key, setTimeout(fold, KEYS_RECHECK_MS))
      return
    }
    folding.delete(key)
    const k = known.get(key)
    if (reads.get(key) === mine && k?.at === 'open' && k.card) set(key, actionKnown(k.card))
  }
  folding.set(key, setTimeout(fold, Math.max(0, SHOWN_SETTLE_MS - (Date.now() - seenAt))))
}

/** A card open here that's still waiting on someone, going out or needing a check: one that settles now does so in view. */
const openHere = (k: Known | undefined): boolean => k?.at === 'open' && (k.card === undefined || staysOf(k.card))

/** The action cards in a thread now, by key: each place that draws one, as whether the keyboard is on it there. */
const shown = new Map<string, Set<() => boolean>>()
/** Marks an action's card as in the thread until the returned call: one settling while drawn holds its beat. */
export function showCard(actionId: string, keysOn: () => boolean): () => void {
  const key = keyOf('a', actionId)
  const places = shown.get(key) ?? new Set<() => boolean>()
  // Its own entry, so a part drawn twice in a moment counts twice.
  const place = () => keysOn()
  shown.set(key, places.add(place))
  return () => {
    places.delete(place)
    if (places.size === 0 && shown.get(key) === places) shown.delete(key)
  }
}

/**
 * An action's card as its card in the thread read it (AskCard's every newer card), or as a chat's page carried it. A card
 * open here that settles while the thread draws it, or while a press of it is out, holds, whichever word lands first (the
 * page read again as the agent goes on can land before the card's own read); a settled card told while one holds updates
 * it without ending the beat.
 */
export function noteAction(card: ActionCard): void {
  const key = keyOf('a', card.id)
  if (card.rev < (revs.get(key) ?? 0)) return
  const k = known.get(key)
  if (!staysOf(card) && k?.at === 'open' && folding.has(key)) {
    revs.set(key, card.rev)
    set(key, { at: 'open', card })
    return
  }
  if (!staysOf(card) && (presses.has(card.id) || shown.has(key)) && openHere(k)) {
    hold(key, card)
    return
  }
  // Any other card ends a beat still running (one that stays now, or no longer open here): a later settling starts its own.
  clearTimeout(folding.get(key))
  folding.delete(key)
  revs.set(key, card.rev)
  reads.set(key, ++n)
  set(key, actionKnown(card))
}

/**
 * An action's card as its card in the thread read it (AskCard's every newer card). One that was open here and settled now
 * holds (`hold`); any other is told as `noteAction` tells it.
 */
export function noteShownAction(card: ActionCard): void {
  const key = keyOf('a', card.id)
  if (!staysOf(card) && !folding.has(key) && card.rev >= (revs.get(key) ?? 0) && openHere(known.get(key))) hold(key, card)
  else noteAction(card)
}

/**
 * The cards a chat's page carried (route 24 `cards`), read with it: known before the thread draws the page, so each card
 * shows in its first frame, folded or open. A question the page asks that `cards` holds no settled read of is open (drawn whole when `cards` carries it). A
 * page from a server before `cards` (none) leaves each card to read itself. `leftAt`: when the page's read left (epoch
 * ms). Its cards are as they were then: current for `FRESH_MS` from then (a change made while it was out may not have
 * been heard: this module may not have been listening yet), and never over a question settled here since.
 */
export function seedCards(messages: readonly StoredMessage[], cards: ChatPageCards | undefined, leftAt: number): void {
  if (cards === undefined) return
  hear()
  for (const card of cards.actions) {
    const key = keyOf('a', card.id)
    if (card.rev < (revs.get(key) ?? 0)) continue
    // Newer than any read of it still out: a card mounting takes this one.
    pending.delete(key)
    fresh.set(key, leftAt)
    noteAction(card)
  }
  const settled = new Map(cards.settledQuestions.map(q => [q.id, q]))
  for (const m of messages) {
    if (m.role !== 'agent' || m.part.type !== 'question' || m.part.questionId === '') continue
    const key = keyOf('q', m.part.questionId)
    // Answered here (or read settled) after the page left: the page's question is older, and may still say open.
    if ((settledHere.get(key) ?? -Infinity) >= leftAt) continue
    const q = settled.get(m.part.questionId)
    reads.set(key, ++n)
    fresh.set(key, leftAt)
    set(key, q ? questionKnown(q) : { at: 'open' })
    // The open card draws from this until its own read lands, its answers waiting until then; never over a later read.
    const open = cards.openQuestions?.find(x => keyOf('q', x.id) === key)
    if (open && lastQuestion(open.id) === undefined) keepQuestion(open.id, open)
  }
}

/** The action's card as last read here (open or settled), to draw at once while it reads itself; undefined if never read. */
export function lastCard(id: string): ActionCard | undefined {
  const k = known.get(keyOf('a', id))
  return k?.at === 'open' ? k.card : k?.at === 'settled' && k.fold.kind === 'action' ? k.fold.card : undefined
}

/** A question as its card in the thread read it, or as the answer there returned it. */
export function noteQuestion(q: Question): void {
  const key = keyOf('q', q.id)
  if (q.state !== 'open') settledHere.set(key, Date.now())
  reads.set(key, ++n)
  set(key, questionKnown(q))
}

/**
 * This module's read of the action while it is out, or its card read within `FRESH_MS` with no change heard since: the
 * card takes it in place of a read of its own.
 */
export function actionRead(id: string): Promise<ActionCard> | ActionCard | undefined {
  const key = keyOf('a', id)
  return pending.get(key) ?? (isFresh(key) ? lastCard(id) : undefined)
}

const isFresh = (key: string): boolean => {
  const at = fresh.get(key)
  return at !== undefined && Date.now() - at < FRESH_MS
}

/**
 * Every card open when last read is read again when next shown (drawn as last read until that read lands), unless it was
 * just read (a chat's page read as the thread mounts).
 */
export function recheckOpenCards(): void {
  // A card holding its fold beat was just read: it folds when the beat ends, with no read again.
  for (const [key, k] of known) if (k.at === 'open' && !isFresh(key) && !folding.has(key)) stale.add(key)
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
 * An action's card the keyboard is on (`:focus-visible`, so not after a mouse click) doesn't fold until it leaves (`hold`).
 */
export function useFoldFocus(part: MessagePart) {
  const ref = useRef<HTMLDivElement>(null)
  const partRef = useRef(part)
  useLayoutEffect(() => { partRef.current = part })
  useLayoutEffect(() => {
    const el = ref.current
    const p = partRef.current
    const hide = p.type === 'ask' && p.actionId !== '' ? showCard(p.actionId, () => {
      const on = document.activeElement
      return on !== null && el !== null && el.contains(on) && on.matches(':focus-visible')
    }) : null
    return () => {
      hide?.()
      if (el?.contains(document.activeElement) && cardFoldOf(partRef.current)) document.querySelector<HTMLElement>('[data-composer] textarea')?.focus()
    }
  }, [])
  return ref
}
