// The tasks finished and not read yet: a task whose turn ended while it wasn't open, until the person opens it. Kept in
// this browser for the person signed in, since the server keeps no record of when a person last opened a task. So a turn
// that ends while no tab of the app is open isn't marked, and reading a task on another device doesn't clear it here.
import { useSyncExternalStore } from 'react'
import { agent } from '../agent'
import { settleUnread } from '../ui/chat-row-state'
import { isAnswering, openChatKey, own } from './store-types'
import type { UiState } from './store-types'

const KEY = 'inhouse.ui.unread'
/** What a browser keeps: whose list it is and the task ids (`{ member, ids }`). Chat ids only, never a title. */
type Saved = { member: string; ids: string[] }
const isSaved = (v: unknown): v is Saved => typeof v === 'object' && v !== null && typeof (v as Saved).member === 'string'
  && Array.isArray((v as Saved).ids) && (v as Saved).ids.every(id => typeof id === 'string')

let unread: ReadonlySet<string> = new Set()
/** The person signed in, once the app knows: until then nothing is saved, and what this browser kept isn't read. */
let member: string | undefined
const heard = new Set<() => void>()

const working = (s: Pick<UiState, 'runs' | 'views'>): Set<string> =>
  new Set(Object.keys(s.runs).filter(id => isAnswering(own(s.runs, id), own(s.views, id))))
/** The task on screen: the one a sidebar row shows as open. */
const shown = (s: UiState): string | null => s.page === 'chats' && !s.chatList ? openChatKey(s, agent.read()) : null

function put(next: ReadonlySet<string>, save = true) {
  if (next === unread) return
  unread = next
  if (save && member !== undefined) {
    // A full or blocked storage keeps the marks for this page only.
    try { localStorage.setItem(KEY, JSON.stringify({ member, ids: [...next] } satisfies Saved)) }
    catch (e) { console.warn('Inhouse: could not keep the tasks not read yet in this browser.', e) }
  }
  for (const l of heard) l()
}

/** This person's list as this browser kept it: another person's (or one that doesn't read) starts empty. */
function kept(who: string): string[] {
  let saved: unknown
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') }
  catch (e) { console.warn('Inhouse: could not read the tasks not read yet, starting with none.', e); return [] }
  if (saved === null) return []
  if (!isSaved(saved)) { console.warn('Inhouse: the tasks not read yet were kept in a shape this version can\'t read, starting with none.'); return [] }
  return saved.member === who ? saved.ids : []
}

/** Follows every task's turn and the task on screen, and the person signed in. Run once, by the store. */
export function watchUnread(subscribe: (listener: (s: UiState, prev: UiState) => void) => unknown, now: () => UiState): void {
  subscribe((s, prev) => {
    if (s.runs === prev.runs && s.views === prev.views && s.page === prev.page && s.chatList === prev.chatList && s.chatId === prev.chatId && s.fresh === prev.fresh) return
    put(settleUnread(unread, working(prev), working(s), shown(s)))
  })
  // The person may already be known (the demo's agent reads at once), so this looks now as well as on each change.
  const follow = () => {
    const who = agent.read().resources.meta.status === 'ready' ? agent.me()?.memberId : undefined
    if (who === undefined || who === member) return
    // A turn that ended before the app knew who is signed in stays marked; the open task is read. Saved again only
    // when that changed what this browser kept, so a reload writes nothing.
    const stored = kept(who)
    const ids = new Set([...stored, ...(member === undefined ? unread : [])])
    member = who
    const open = shown(now())
    if (open !== null) ids.delete(open)
    put(ids, ids.size !== stored.length || stored.some(id => !ids.has(id)))
  }
  agent.subscribe(follow)
  follow()
}

/** Sign out: the list and whose it is go from this browser, and nothing is saved again until someone signs in. */
export function forgetUnread(): void {
  member = undefined
  put(new Set(), false)
  localStorage.removeItem(KEY)
}

const subscribe = (l: () => void) => { heard.add(l); return () => { heard.delete(l) } }
/** The tasks finished and not read yet, now (for tests and for code outside React). */
export const unreadNow = (): ReadonlySet<string> => unread
/** The tasks finished and not read yet, for the rows. */
export const useUnread = (): ReadonlySet<string> => useSyncExternalStore(subscribe, unreadNow)
