// What this person did on Today during this visit: the cards they handled, in order (Undo walks back through them), the
// cards they brought back, and which handled cards were asked about. Outside the page's components, so it survives the
// composer opening and a trip to a task and back. The handled cards themselves come from the agent's data.
//
// The team shares the asked flag. Only the asker's browser remembers the task it started.
import { create } from 'zustand'
import { agent } from '../agent'
import { logFailure } from './store-helpers'
import type { AskedCards, HandledCard, HandledState, SavedRule } from './today-day'

const KEY = 'inhouse.ui.todayAsked.v1'
/** How long an asked card's task is remembered: a handled card shows for its own day only. */
const KEEP_MS = 3 * 24 * 60 * 60 * 1000

/** The remembered tasks, without the old ones. Blocked or broken storage: none, and the console says why. */
function load(): AskedCards {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
    const ok = (v: unknown): v is AskedCards[string] => {
      const a = v as Partial<AskedCards[string]> | null
      return typeof a === 'object' && a !== null && typeof a.chatId === 'string' && typeof a.by === 'string' && typeof a.atMs === 'number' && Date.now() - a.atMs < KEEP_MS
    }
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => ok(v))) as AskedCards
  } catch (e) {
    console.warn('Inhouse: could not read which cards were asked about.', e)
    return {}
  }
}
function save(asked: AskedCards): void {
  if (typeof localStorage === 'undefined') return
  try { localStorage.setItem(KEY, JSON.stringify(asked)) }
  catch (e) { console.warn('Inhouse: could not save which card was asked about.', e) }
}

interface TodayVisit {
  /** The cards handled on this visit, oldest first. One brought back leaves it. */
  acts: readonly string[]
  /** The cards brought back on this visit, as they were handled (the list's Redo). One handled again leaves it. */
  back: Readonly<Record<string, HandledCard>>
  /** A card was brought back from the list of the day's handled cards: the list stays until "Show it". */
  stay: boolean
  asked: AskedCards
  /** The rule saved with a card's Not a problem. */
  rules: Readonly<Record<string, SavedRule>>
}
export const useTodayVisit = create<TodayVisit>(() => ({ acts: [], back: {}, stay: false, asked: load(), rules: {} }))

const without = <T>(all: Readonly<Record<string, T>>, id: string): Record<string, T> => Object.fromEntries(Object.entries(all).filter(([k]) => k !== id))
const putIn = <T>(all: Readonly<Record<string, T>>, id: string, v: T | undefined): Record<string, T> => (v === undefined ? without(all, id) : { ...all, [id]: v })

/** Each card's latest click: a refusal of an earlier one can't undo what a newer one did. */
const latest = new Map<string, number>()

/** A card's latest-click count, so a slow write can tell a newer handling happened since it started. */
export const cardClicks = (id: string): number => latest.get(id) ?? 0

/** `then`, unless the card is handled again between now and when it runs. */
export const unlessHandledAgain = (id: string, then: () => void): (() => void) => {
  const clicks = cardClicks(id)
  return () => { if (cardClicks(id) === clicks) then() }
}

/** The rules on their way out. */
const leaving = new Set<Promise<void>>()

/** Takes a rule back; `failed` hears a refusal. */
export function takeRuleBack(ruleId: string, failed: (e: unknown) => void = logFailure('could not take the rule back')): Promise<void> {
  const gone: Promise<void> = agent.checkRules.remove(ruleId).then(() => {}, failed).finally(() => { leaving.delete(gone) })
  leaving.add(gone)
  return gone
}

/** Before a rule is saved: one with the same words still on its way out would be found already there, then go. */
export const rulesGone = async (): Promise<void> => { await Promise.all(leaving) }

/** Applies a change to one card, sends it, and puts this visit's word on the card back if the write is refused. */
function change(id: string, next: (s: TodayVisit) => Partial<TodayVisit>, write: () => Promise<void>, failed: string, saved?: () => void): void {
  const mine = (latest.get(id) ?? 0) + 1
  latest.set(id, mine)
  const was = useTodayVisit.getState()
  useTodayVisit.setState(next)
  if (was.asked !== useTodayVisit.getState().asked) save(useTodayVisit.getState().asked)
  // The rule this change put on the card, when this change made it. Saving it was a separate write, so a refused
  // write here rolls it back locally but leaves it open on the server, where the next Save would find it already
  // there and count it as not made by that press. A rule already there (`added` false) is not this press's to take.
  const put = useTodayVisit.getState().rules[id]
  const made = put?.added && put.id !== was.rules[id]?.id ? put : undefined
  write().then(() => { if (latest.get(id) === mine) saved?.() }, (e: unknown) => {
    logFailure(failed)(e)
    if (latest.get(id) !== mine) return
    useTodayVisit.setState(s => ({
      acts: was.acts.includes(id) ? (s.acts.includes(id) ? s.acts : [...s.acts, id]) : s.acts.filter(x => x !== id),
      back: putIn(s.back, id, was.back[id]),
      asked: putIn(s.asked, id, was.asked[id]),
      rules: putIn(s.rules, id, was.rules[id]),
    }))
    save(useTodayVisit.getState().asked)
    if (made) void takeRuleBack(made.id)
  })
}

/** What a person can say of a card: a finished fix isn't theirs to say. */
export type AsideState = Exclude<HandledState, 'closed'>

/**
 * Handles a card. `asked`: the task its question started, and who asked. `onList`: a Redo, so the list stays. `why`: what
 * the person said of a card that isn't a problem, and `rule` the rule they saved with it. `saved` hears the server take
 * the change, unless the card was handled again meanwhile.
 */
export function setCardAside(id: string, state: AsideState, opts: { asked?: { chatId: string; by: string } | undefined; onList?: boolean; why?: string | undefined; rule?: SavedRule | undefined; saved?: () => void } = {}): void {
  const { asked } = opts
  change(id, s => ({
    acts: [...s.acts.filter(x => x !== id), id],
    back: without(s.back, id),
    stay: opts.onList === true && s.stay,
    asked: putIn(s.asked, id, state === 'asked' && asked ? { ...asked, atMs: Date.now() } : undefined),
    rules: putIn(s.rules, id, opts.rule),
  }), () => (state === 'asked' ? agent.setAside(id, 'done', true) : agent.setAside(id, state, false, opts.why, opts.rule?.added ? opts.rule.id : undefined)), 'could not set the card aside', opts.saved)
}

/** Activity and the toast have an id but no list row to keep for Redo. */
export function undoAside(id: string): void {
  const saved = useTodayVisit.getState().rules[id]
  if (saved?.added) void takeRuleBack(saved.id)
  change(id, s => ({
    acts: s.acts.filter(x => x !== id),
    asked: without(s.asked, id),
    rules: without(s.rules, id),
  }), () => agent.setAside(id, null), 'could not bring the card back')
}

/** Brings a handled card back to To do. `onList`: from the list of the day's handled cards, which stays. */
export function bringCardBack(card: HandledCard, onList: boolean): void {
  const { id } = card.item
  change(id, s => ({
    acts: s.acts.filter(x => x !== id),
    back: { ...s.back, [id]: card },
    stay: onList,
    asked: without(s.asked, id),
    rules: without(s.rules, id),
  }), () => agent.setAside(id, null), 'could not bring the card back')
}

/** "Show it": the list gives way to the cards that are back. */
export const leaveList = (): void => useTodayVisit.setState({ stay: false })

/** This visit's cards that Undo can still bring back, newest first: handled now, whoever changed them since. */
export const undoable = (acts: readonly string[], handled: readonly HandledCard[]): HandledCard[] =>
  acts.toReversed().flatMap(id => handled.find(h => h.item.id === id) ?? [])
