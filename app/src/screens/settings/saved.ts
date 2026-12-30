// The quiet "Saved" beside a setting's control: shown once the server took the change, for a moment, in the row it was made
// in. Kept outside React so a write that lands after its field re-rendered still finds its row.
import { useSyncExternalStore } from 'react'

const SHOWN_MS = 1800
let shown: ReadonlySet<string> = new Set()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const latest = new Map<string, number>()
const listeners = new Set<() => void>()
const set = (key: string, on: boolean) => {
  const next = new Set(shown)
  if (on) next.add(key)
  else next.delete(key)
  shown = next
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }

/** Says "Saved" in `key`'s row when `write` is in, unless a newer change to it is on its way. A refusal says nothing here: it is told elsewhere. */
export function sayWhenSaved(key: string, write: Promise<unknown>): void {
  const mine = (latest.get(key) ?? 0) + 1
  latest.set(key, mine)
  clearTimeout(timers.get(key))
  if (shown.has(key)) set(key, false)
  write.then(ok => {
    if (ok === false || latest.get(key) !== mine) return
    set(key, true)
    timers.set(key, setTimeout(() => set(key, false), SHOWN_MS))
  }, () => undefined)
}

/** Drops every mark, and any an unanswered write would bring: a "Saved" doesn't follow the person off the page. */
export function dropSaved(): void {
  for (const [key, n] of latest) latest.set(key, n + 1)
  for (const t of timers.values()) clearTimeout(t)
  timers.clear()
  if (shown.size > 0) { shown = new Set(); for (const l of listeners) l() }
}

export const useSaved = (key: string | undefined): boolean => useSyncExternalStore(subscribe, () => key !== undefined && shown.has(key))
/** Whether any row says it now: what the page's one status line reads out. */
export const useAnySaved = (): boolean => useSyncExternalStore(subscribe, () => shown.size > 0)
