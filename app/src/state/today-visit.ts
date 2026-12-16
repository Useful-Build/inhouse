// What this person did on Today during this visit: the cards they handled, in order (Undo walks back through them), the
// cards they brought back, and which handled cards were asked about. Outside the page's components, so it survives the
// composer opening and a trip to a task and back. The handled cards themselves come from the agent's data.
//
// The server keeps no "asked" reason: an asked card is saved as done, and this browser remembers the task it started.
import { create } from 'zustand'
import { agent } from '../agent'
import { logFailure } from './store-helpers'
import type { AskedCards, HandledCard, HandledState } from './today-day'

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

/** The card attached to Today's composer by Ask Inhouse: its short question fills the field, its facts go as the quote. `task` is the task open in the app when it was attached. */
export interface AttachedCard {
  id: string
  title: string
  quote: string
  task: string | null
  /** The question Ask Inhouse put in the field, so its unedited text can be told from words the person typed. */
  question: string
}

interface TodayVisit {
  /** The cards handled on this visit, oldest first. One brought back leaves it. */
  acts: readonly string[]
  /** The cards brought back on this visit, as they were handled (the list's Redo). One handled again leaves it. */
  back: Readonly<Record<string, HandledCard>>
  /** A card was brought back from the list of the day's handled cards: the list stays until "Show it". */
  stay: boolean
  asked: AskedCards
  /** The card attached to the composer, kept here so leaving Today and coming back returns it with its question and facts. */
  about: AttachedCard | null
}
export const useTodayVisit = create<TodayVisit>(() => ({ acts: [], back: {}, stay: false, asked: load(), about: null }))

/** Attaches a card to Today's composer, or takes it off. */
export function setAbout(about: AttachedCard | null): void {
  useTodayVisit.setState({ about })
}

const without = <T>(all: Readonly<Record<string, T>>, id: string): Record<string, T> => Object.fromEntries(Object.entries(all).filter(([k]) => k !== id))
const putIn = <T>(all: Readonly<Record<string, T>>, id: string, v: T | undefined): Record<string, T> => (v === undefined ? without(all, id) : { ...all, [id]: v })

/** Each card's latest click: a refusal of an earlier one can't undo what a newer one did. */
const latest = new Map<string, number>()

/** Applies a change to one card, sends it, and puts this visit's word on the card back if the write is refused. */
function change(id: string, next: (s: TodayVisit) => Partial<TodayVisit>, write: () => Promise<void>, failed: string): void {
  const mine = (latest.get(id) ?? 0) + 1
  latest.set(id, mine)
  const was = useTodayVisit.getState()
  useTodayVisit.setState(next)
  if (was.asked !== useTodayVisit.getState().asked) save(useTodayVisit.getState().asked)
  write().catch((e: unknown) => {
    logFailure(failed)(e)
    if (latest.get(id) !== mine) return
    useTodayVisit.setState(s => ({
      acts: was.acts.includes(id) ? (s.acts.includes(id) ? s.acts : [...s.acts, id]) : s.acts.filter(x => x !== id),
      back: putIn(s.back, id, was.back[id]),
      asked: putIn(s.asked, id, was.asked[id]),
    }))
    save(useTodayVisit.getState().asked)
  })
}

/** Handles a card. `asked`: the task its question started, and who asked. `onList`: a Redo, so the list stays. */
export function setCardAside(id: string, state: HandledState, opts: { asked?: { chatId: string; by: string } | undefined; onList?: boolean } = {}): void {
  const { asked } = opts
  change(id, s => ({
    acts: [...s.acts.filter(x => x !== id), id],
    back: without(s.back, id),
    stay: opts.onList === true && s.stay,
    asked: putIn(s.asked, id, state === 'asked' && asked ? { ...asked, atMs: Date.now() } : undefined),
  }), () => agent.setAside(id, state === 'asked' ? 'done' : state), 'could not set the card aside')
}

/** Brings a handled card back to To do. `onList`: from the list of the day's handled cards, which stays. */
export function bringCardBack(card: HandledCard, onList: boolean): void {
  const { id } = card.item
  change(id, s => ({
    acts: s.acts.filter(x => x !== id),
    back: { ...s.back, [id]: card },
    stay: onList,
    asked: without(s.asked, id),
  }), () => agent.setAside(id, null), 'could not bring the card back')
}

/** "Show it": the list gives way to the cards that are back. */
export const leaveList = (): void => useTodayVisit.setState({ stay: false })

/** This visit's cards that Undo can still bring back, newest first: handled now, whoever changed them since. */
export const undoable = (acts: readonly string[], handled: readonly HandledCard[]): HandledCard[] =>
  acts.toReversed().flatMap(id => handled.find(h => h.item.id === id) ?? [])
