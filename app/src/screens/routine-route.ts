// A routine and each of its runs have their own link (#/routines/<id>, #/routines/<id>/runs/<chatId>), so a reload keeps
// the sheet open and Back walks run, routine, list. Routines keeps its sheet in step with the hash; App leaves a
// #/routines/... hash alone (shell/route-sync.ts), as it does the Library's.
import { useMemo, useSyncExternalStore } from 'react'
import { hashBar } from '../shell/hash-bar'
import { useUi } from '../state/store'

/** The routine a hash names, and the run (its chat) when it names one. */
export interface RoutineRoute { id: string; chatId: string | null }

const LIST = '#/routines'

const decoded = (raw: string) => { try { return decodeURIComponent(raw) } catch { return raw } }

/** The routine (and run) `hash` names, or null for any other hash. */
export function routineRouteOf(hash: string): RoutineRoute | null {
  const m = /^#\/routines\/([^/]+)(?:\/runs\/([^/]+))?$/.exec(hash)
  if (!m) return null
  return { id: decoded(m[1]), chatId: m[2] === undefined ? null : decoded(m[2]) }
}

/** The link of a routine, or of one of its runs. */
export const routineHash = (id: string, chatId: string | null = null): string =>
  `${LIST}/${encodeURIComponent(id)}${chatId === null ? '' : `/runs/${encodeURIComponent(chatId)}`}`

/**
 * How many entries above the list's this one is (1 a routine, 2 a run) when the app wrote it, so Close steps back over
 * them; null for an entry the app didn't write (a typed link, or a link from outside).
 */
export function sheetDepth(state: unknown): number | null {
  if (!state || typeof state !== 'object' || !('routineSheet' in state)) return null
  return typeof state.routineSheet === 'number' ? state.routineSheet : null
}
const entry = (depth: 1 | 2) => ({ routineSheet: depth })

// pushState and replaceState fire no hashchange, so the app's own moves tell the listeners themselves.
const listeners = new Set<() => void>()
const changed = () => listeners.forEach(l => l())
const subscribe = (cb: () => void) => {
  listeners.add(cb)
  window.addEventListener('hashchange', cb)
  return () => { listeners.delete(cb); window.removeEventListener('hashchange', cb) }
}

/** The routine and run the hash names, read again on Back, Forward, a link and the app's own moves. */
export function useRoutineRoute(): RoutineRoute | null {
  const hash = useSyncExternalStore(subscribe, () => location.hash)
  return useMemo(() => routineRouteOf(hash), [hash])
}

/**
 * Lays the entries a link the app didn't write stands for under it: the list, then the routine, then the run, so Back
 * walks them in turn whichever way the person came (a typed link, Today's report link). The address stays the same.
 */
export function settleRoutineEntry(): void {
  const r = routineRouteOf(hashBar.hash())
  if (!r || sheetDepth(hashBar.state()) !== null) return
  hashBar.replace(LIST)
  hashBar.push(routineHash(r.id), entry(1))
  if (r.chatId !== null) hashBar.push(routineHash(r.id, r.chatId), entry(2))
}

/** A routine opens from the list: a new entry (with the list under it when opened from another page), so Back closes it to the list. */
export function openRoutine(id: string): void {
  if (hashBar.hash() !== LIST) hashBar.push(LIST)
  hashBar.push(routineHash(id), entry(1))
  changed()
}
/** A run opens from the routine's Last runs: a new entry, so Back goes to the routine. */
export function openRun(id: string, chatId: string): void { hashBar.push(routineHash(id, chatId), entry(2)); changed() }

/** Set from a Back until the browser reports the move, so a double press steps back once. */
let stepping = false
window.addEventListener('popstate', () => { stepping = false })
window.addEventListener('hashchange', () => { stepping = false })
const stepBack = (n: number) => {
  if (stepping) return
  stepping = true
  history.go(-n)
}

/** From a run back to its routine: Back, over the run's entry. */
export function backToRoutine(id: string): void {
  if (sheetDepth(hashBar.state()) === 2) stepBack(1)
  else { hashBar.replace(routineHash(id), entry(1)); changed() }
}

/**
 * Closes the sheet: Back over the routine's (and run's) entries to the list's. `then` runs once the list is back: App's
 * own hash listener (added first) has closed every open window by then, so what `then` opens stays open.
 */
export function closeRoutine(then?: () => void): void {
  const depth = sheetDepth(hashBar.state())
  if (depth !== null) {
    if (stepping) return
    if (then) window.addEventListener('hashchange', then, { once: true })
    stepBack(depth)
  } else {
    hashBar.replace(LIST)
    changed()
    then?.()
  }
}

/** A routine that isn't here (deleted, or a stale link): the entry becomes the list's. */
export function dropRoutineEntry(): void { hashBar.replace(LIST); changed() }

/**
 * Opens a routine, or one of its runs, from anywhere (the bell, Approvals, Activity, a chat's routine card): the list,
 * the routine and the run become entries in turn, so Back walks run, routine, list.
 */
export function goRoutine(id: string, chatId: string | null = null): void {
  const ui = useUi.getState()
  if (ui.page !== 'routines') hashBar.push(LIST)
  hashBar.push(routineHash(id), entry(1))
  if (chatId !== null) hashBar.push(routineHash(id, chatId), entry(2))
  changed()
  // Also on Routines already: it closes the bell or whatever else is open over the page.
  ui.go('routines')
}
