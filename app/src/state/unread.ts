// The tasks finished and not read yet: a task whose last turn ended after the person last opened it. The server keeps
// when they last opened each task (`openedAt` on the chat list, the same on every device), so a turn that ends while no
// tab is open is marked, and opening a task on one device clears it on the others at their next list read. Opening a task
// here saves that once (`openedChat`), and so does its turn ending while it is open. A task counts as open only while this
// tab is in view: a hidden tab saves nothing, and coming back into view on a task saves it. A turn that ends in this tab while
// its task isn't open is marked at once, before the list is read again; that mark holds until the task is opened here,
// or the list says it was opened elsewhere. Nothing is kept in this browser.
import { useSyncExternalStore } from 'react'
import { agent } from '../agent'
import type { ChatThread } from '../agent/types'
import { notRead, settleUnread } from '../ui/chat-row-state'
import { isAnswering, openChatKey, own } from './store-types'
import type { UiState } from './store-types'

/** The key the list was kept under before the server kept the times: its task ids go from this browser at sign out. */
const RETIRED_KEY = 'inhouse.ui.unread'

let unread: ReadonlySet<string> = new Set()
const heard = new Set<() => void>()
/** The tasks whose turn ended in this tab while they weren't open (`settleUnread`), and each one's `openedAt` then. */
let endedHere: ReadonlySet<string> = new Set()
const openedThen = new Map<string, number | null>()
/** How many "opened" writes are on their way for each task: until the last answers, the list may hold the time before it. */
const saving = new Map<string, number>()
/** The task the last "opened" write was for, while it stays open: one write per open, never one per render. */
let marked: string | null = null
/** The person signed in, once the app knows: until then nothing is written. */
let member: string | undefined
/** Signed out: nothing is marked or written again in this page, even while the agent still names the person. */
let ended = false

const working = (s: Pick<UiState, 'runs' | 'views'>): Set<string> =>
  new Set(Object.keys(s.runs).filter(id => isAnswering(own(s.runs, id), own(s.views, id))))
/** This tab is in view. With no document (the store run without a page, as in node tests) nothing is hidden. */
const inView = (): boolean => typeof document === 'undefined' || document.visibilityState === 'visible'
/**
 * The task being read: the one a sidebar row shows as open, while this tab is in view. A hidden tab reads nothing, so its
 * open task isn't saved as opened (that would clear the dot on every device) until the person comes back to it.
 */
const shown = (s: UiState): string | null =>
  inView() && s.page === 'chats' && !s.chatList ? openChatKey(s, agent.read()) : null
const listed = (id: string): ChatThread | undefined => agent.read().chat.chats.find(c => c.id === id)
const openedMs = (c: ChatThread | undefined): number | null => c?.openedAt?.ms ?? null

/** The not-read tasks now: the server's times, and the turns that ended here since. */
function current(open: string | null): ReadonlySet<string> {
  const next = new Set<string>()
  // The list is trusted once the app knows who is signed in (until then a reload may hold another person's session).
  if (member !== undefined) for (const c of agent.read().chat.chats) if (!saving.has(c.id) && notRead(c, c.id === open)) next.add(c.id)
  for (const id of endedHere) {
    const c = listed(id)
    // Opened since, on another tab or device: the list's time moved, and from now on it says whether anything is new.
    // Not while this tab's own write for it is on its way: that time is from before its turn ended.
    if (c !== undefined && !saving.has(id) && openedMs(c) !== openedThen.get(id)) forgetEnded(id)
    else if (id !== open) next.add(id)
  }
  return next
}

function forgetEnded(id: string) {
  const next = new Set(endedHere)
  next.delete(id)
  endedHere = next
  openedThen.delete(id)
}

function put(next: ReadonlySet<string>) {
  if (next.size === unread.size && [...next].every(id => unread.has(id))) return
  unread = next
  for (const l of heard) l()
}

/**
 * The person has `id` open: saved once for this open, and again when its turn ends while it is (`again`). Only a chat the
 * server lists: one started here a moment ago is opened as it's saved, and the list's arrival (a reload) tries again.
 */
function opened(id: string, again = false) {
  if (endedHere.has(id)) forgetEnded(id)
  if (member === undefined || (marked === id && !again) || listed(id) === undefined) return
  marked = id
  saving.set(id, (saving.get(id) ?? 0) + 1)
  agent.openedChat(id)
    .catch((e: unknown) => console.warn('Inhouse: could not save that this task was opened, so it may show as not read on another device.', e))
    .finally(() => {
      const left = saving.get(id)! - 1
      if (left === 0) saving.delete(id); else saving.set(id, left)
      if (endedHere.has(id)) openedThen.set(id, openedMs(listed(id)))
      put(current(openNow()))
    })
}

let openNow: () => string | null = () => null

/** Follows every task's turn and the task on screen, and the person signed in. Run once, by the store. */
export function watchUnread(subscribe: (listener: (s: UiState, prev: UiState) => void) => unknown, now: () => UiState): void {
  openNow = () => shown(now())
  subscribe((s, prev) => {
    if (ended) return
    if (s.runs === prev.runs && s.views === prev.views && s.page === prev.page && s.chatList === prev.chatList && s.chatId === prev.chatId && s.fresh === prev.fresh) return
    const open = shown(s)
    const was = working(prev), is = working(s)
    const before = endedHere
    endedHere = settleUnread(endedHere, was, is, open)
    for (const id of endedHere) if (!before.has(id)) openedThen.set(id, openedMs(listed(id)))
    for (const id of openedThen.keys()) if (!endedHere.has(id)) openedThen.delete(id)
    if (open !== marked) marked = null
    if (open !== null) opened(open, was.has(open) && !is.has(open))
    put(current(open))
  })
  // The person may already be known (the demo's agent reads at once), so this looks now as well as on each change. The
  // list's own changes (another device opened a task, a turn ended while away) come this way too.
  const follow = () => {
    if (ended) return
    const who = agent.read().resources.meta.status === 'ready' ? agent.me()?.memberId : undefined
    if (who !== undefined && who !== member) {
      // A turn that ended before the app knew who is signed in stays marked; one of another person's doesn't.
      if (member !== undefined) { endedHere = new Set(); openedThen.clear() }
      member = who
      marked = null
    }
    const open = openNow()
    // Hidden, or moved on: coming back to the task is a new open, saved again.
    if (open !== marked) marked = null
    if (open !== null) opened(open)
    put(current(open))
  }
  agent.subscribe(follow)
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', follow)
  follow()
}

/** Sign out: the marks go, and this page marks and saves nothing more (the next sign-in loads a new page). */
export function forgetUnread(): void {
  ended = true
  member = undefined
  marked = null
  endedHere = new Set()
  openedThen.clear()
  put(new Set())
  localStorage.removeItem(RETIRED_KEY)
}

const subscribe = (l: () => void) => { heard.add(l); return () => { heard.delete(l) } }
/** The tasks finished and not read yet, now (for tests and for code outside React). */
export const unreadNow = (): ReadonlySet<string> => unread
/** The tasks finished and not read yet, for the rows. */
export const useUnread = (): ReadonlySet<string> => useSyncExternalStore(subscribe, unreadNow)
