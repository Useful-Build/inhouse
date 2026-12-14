// How many of the agent's actions and questions wait on this person, for the sidebar's Approvals badge, and the tasks they
// were asked in, for the sidebar rows' "Needs you". A
// card counts when its viewer can act on it (an answer while it waits, a resolve when it needs a check), never an
// admin's view of someone else's card; every open question asked of them counts. Read when the app starts, when the
// window gets focus again or the tab is shown, when the socket is live again, on an `action.updated` or a live notice
// that Approvals changed, after each answer or conflict, when a card read again changes state, and whenever the bell's list changes (a run ended, or a new notice:
// a question waiting on them is one); Approvals hands over what it read itself. The demo's cards are its sample ones
// (mock-actions.ts).
import { useEffect, useSyncExternalStore } from 'react'
import { agent } from '../agent'
import type { ActionCard, Question } from '../agent/types'
import { NEEDS_CHECK } from '../../shared/contract/action-states'
import { pendingIds } from '../state/derive'
import type { Ctx } from '../state/derive'

/** The cards and questions that wait on this viewer. */
const asksOf = (actions: readonly ActionCard[], questions: readonly Question[]): (ActionCard | Question)[] => [
  ...actions.filter(a => (a.state === 'waiting' && (a.can.allowOnce || a.can.alwaysAllow || a.can.approve || a.can.deny))
    || (a.state === NEEDS_CHECK && a.can.resolve)),
  ...questions.filter(q => q.state === 'open'),
]

/** How many cards and questions wait on this viewer. */
export const countAsks = (actions: readonly ActionCard[], questions: readonly Question[]): number => asksOf(actions, questions).length

/** The tasks (by chat id) a card or question that waits on this viewer was asked in; a routine's or a job's has none. */
export const asksChats = (actions: readonly ActionCard[], questions: readonly Question[]): ReadonlySet<string> =>
  new Set(asksOf(actions, questions).flatMap(a => a.chatId === null ? [] : [a.chatId]))

/** The cards among `actions` that ask this viewer to check something (Needs a check), not for their OK. */
const countChecks = (actions: readonly ActionCard[]): number => actions.filter(a => a.state === NEEDS_CHECK && a.can.resolve).length

/**
 * What each list last gave: one list's failed read keeps its own last number, never the other's. `checks`: how many of
 * `actions` are Needs a check cards. `read`: which lists have been read at least once.
 */
let parts = { actions: 0, checks: 0, questions: 0 }
let read = { actions: false, questions: false }
/** The tasks each list's waiting cards or questions were asked in, kept apart for the same reason as `parts`. */
const NO_CHATS: ReadonlySet<string> = new Set()
let chats = { actions: NO_CHATS, questions: NO_CHATS }
/** What the badge and Today's Approvals line read: one object, replaced on each change (a stable snapshot). */
export interface Waiting {
  /** The agent's actions and questions waiting on this viewer (the drafts aren't counted here). */
  count: number
  /** How many of `count` ask for an answer or a check rather than an OK: the line says "waiting for you" when any does. */
  forYou: number
  /** Both lists have been read: until then nobody may say that nothing waits. */
  ready: boolean
}
let snapshot: Waiting = { count: 0, forYou: 0, ready: false }
/** The tasks something waits on this viewer in: the sidebar's "Needs you". Replaced only when its ids change. */
let waitingChats: ReadonlySet<string> = NO_CHATS
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
const get = () => snapshot.count
const getSnapshot = () => snapshot
const put = (next: Partial<typeof parts>, lists: Partial<typeof read>, inChats: Partial<typeof chats>) => {
  parts = { ...parts, ...next }
  read = { ...read, ...lists }
  chats = { ...chats, ...inChats }
  const ids = new Set([...chats.actions, ...chats.questions])
  const chatsChanged = ids.size !== waitingChats.size || [...ids].some(id => !waitingChats.has(id))
  if (chatsChanged) waitingChats = ids
  const fresh: Waiting = { count: parts.actions + parts.questions, forYou: parts.checks + parts.questions, ready: read.actions && read.questions }
  const same = fresh.count === snapshot.count && fresh.forYou === snapshot.forYou && fresh.ready === snapshot.ready
  if (!same) snapshot = fresh
  if (!same || chatsChanged) listeners.forEach(l => l())
}

const getChats = () => waitingChats
/**
 * The tasks a card or question waits on this person in (the sidebar's "Needs you"). It only reads: the sidebar's
 * `useAsksCount` keeps the lists current. Nobody but a brand person has any.
 */
export function useWaitingChats(): ReadonlySet<string> {
  const brandPerson = useBrandPerson()
  const ids = useSyncExternalStore(subscribe, getChats)
  return brandPerson ? ids : NO_CHATS
}

/** What waits now, as the badge has it (for tests and for code outside React). */
export const waitingNow = (): Waiting => snapshot

/** Bumped by each published read, so an older read still out can't overwrite it when it lands. */
let gen = 0

/** Puts a fresh read in the badge (Approvals' own read passes its lists here too). */
export function publishAsks(actions: readonly ActionCard[], questions: readonly Question[]): void {
  gen++
  put({ actions: countAsks(actions, []), checks: countChecks(actions), questions: countAsks([], questions) }, { actions: true, questions: true },
    { actions: asksChats(actions, []), questions: asksChats([], questions) })
}

let inFlight: Promise<void> | null = null
let again: Promise<void> | null = null
/**
 * Reads both lists again, one read at a time. Asked while a read is out, it runs one more read after that one (shared by
 * every ask made meanwhile), so an answer that lands mid-read is never counted from the older read. A list whose read
 * fails keeps its last number and says so in the console.
 */
export function readAsks(): Promise<void> {
  if (inFlight !== null) {
    again ??= inFlight.then(() => { again = null; return readAsks() })
    return again
  }
  const warn = (e: unknown) => { console.warn('Inhouse: could not read what waits for you.', e) }
  // A list published after this read started (Approvals' own read) is newer: this read's answer for it is dropped, and
  // the lists are read once more after it, so a count that changed since the publish can't stick.
  const started = gen
  let dropped = false
  const fresh = (next: Partial<typeof parts>, list: keyof typeof read, inChats: ReadonlySet<string>) => {
    if (gen === started) put(next, { [list]: true }, { [list]: inChats }); else dropped = true
  }
  inFlight = Promise.all([
    agent.actions({ states: ['waiting', NEEDS_CHECK] }).then(a => fresh({ actions: countAsks(a, []), checks: countChecks(a) }, 'actions', asksChats(a, [])), warn),
    agent.questions().then(q => fresh({ questions: countAsks([], q) }, 'questions', asksChats([], q)), warn),
  ]).then(() => undefined).finally(() => {
    inFlight = null
    if (dropped) void readAsks()
  })
  return inFlight
}

/**
 * Whether `me()` is in, so the viewer is known to be a signed-in person (a member or an admin). False until then: the
 * agent's actions and questions screens read nothing, and show nothing, unless this is true.
 */
export function useBrandPerson(): boolean {
  const role = useSyncExternalStore(agent.subscribe, () => agent.me()?.role ?? null)
  return role !== null
}

/**
 * The badge's number, kept current while the sidebar is up. Nothing is read until `me()` says who is signed in.
 */
export function useAsksCount(): number {
  const reads = useBrandPerson()
  // Who is signed in as: the lists are read as that person, so a change of role (the demo's "View as") counts again.
  const role = useSyncExternalStore(agent.subscribe, () => agent.me()?.role ?? null)
  useEffect(() => {
    if (!reads) return
    void readAsks()
    const onFocus = () => { void readAsks() }
    window.addEventListener('focus', onFocus)
    const onShown = () => { if (document.visibilityState === 'visible') void readAsks() }
    document.addEventListener('visibilitychange', onShown)
    const offLink = agent.onLink(state => { if (state === 'live') void readAsks() })
    const off = agent.onActionUpdated(() => { void readAsks() })
    const offApprovals = agent.onApprovalsChanged(() => { void readAsks() })
    // The bell's list is read again after every run and changes with a new notice, such as a question waiting on them.
    let notices = agent.listNotifications()
    const offNotices = agent.subscribe(() => {
      const next = agent.listNotifications()
      if (next === notices) return
      notices = next
      void readAsks()
    })
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onShown); offLink(); off(); offApprovals(); offNotices() }
  }, [reads, role])
  const n = useSyncExternalStore(subscribe, get)
  return reads ? n : 0
}

/**
 * What waits on this person in Approvals: the sidebar badge's count (the drafts waiting, from Act, plus the agent's
 * actions and questions they can answer), how many of them ask for an answer or a check, and whether the lists are read.
 * Today's Approvals line reads the same. It only reads the number: the sidebar's `useAsksCount` keeps it current, so
 * the lists aren't read twice. Nobody but a brand person has any, so for anyone else it's ready at nothing.
 */
export function useWaiting(ctx: Ctx): Waiting {
  const brandPerson = useBrandPerson()
  const asks = useSyncExternalStore(subscribe, getSnapshot)
  const drafts = ctx.S >= 1 ? pendingIds(ctx).length : 0
  if (!brandPerson) return { count: drafts, forYou: 0, ready: true }
  return { count: drafts + asks.count, forYou: asks.forYou, ready: asks.ready }
}
