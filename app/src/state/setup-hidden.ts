// "Hide setup" on Today's first-day checklist (Today redesign, build 1), kept per person. The app has no personal setting
// for it (a new one would be a server registry change), so it's kept in this browser, by person (each brand has its own
// origin, so its own storage): another browser shows the checklist again, and the way back is always there (the line
// under the greeting, and Tools). Another tab's change shows here too.
import { useEffect, useSyncExternalStore } from 'react'

const KEY = 'inhouse.ui.setupHidden.v1'
const listeners = new Set<() => void>()

/** Every person this browser has hidden setup for, by member id. Blocked or broken storage: none, and the console says why. */
function load(): Record<string, true> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => v === true)) as Record<string, true>
  } catch (e) {
    console.warn('Inhouse: could not read whether setup is hidden.', e)
    return {}
  }
}
let hidden: Record<string, true> | null = null
const all = () => (hidden ??= load())

/** `key`: the person's member id. No id yet (nobody signed in): never hidden. */
export const isSetupHidden = (key: string): boolean => key !== '' && all()[key] === true

/**
 * Hides or shows setup for this person. Read fresh before the write, so another tab's choice for someone else isn't
 * lost. Storage that refuses the write keeps the choice for this visit and says why. No id yet: nothing to keep.
 */
export function setSetupHidden(key: string, on: boolean): void {
  if (key === '') return
  const next = { ...load() }
  if (on) next[key] = true; else delete next[key]
  hidden = next
  try { localStorage.setItem(KEY, JSON.stringify(next)) }
  catch (e) { console.warn('Inhouse: could not save whether setup is hidden.', e) }
  listeners.forEach(l => l())
}

// Another tab hid or showed setup: read it again. (`key` null: that tab cleared all of storage.)
if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (e.key !== KEY && e.key !== null) return
    hidden = null
    listeners.forEach(l => l())
  })
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }

/** Whether this person hid setup, kept current across Today, Tools and other tabs. */
export const useSetupHidden = (key: string): boolean => useSyncExternalStore(subscribe, () => isSetupHidden(key), () => isSetupHidden(key))

/**
 * Once the checklist is done for good (`done`: its lists are read and the store's first check is in), a hidden one has
 * nothing left to hide, so the next one starts shown. Today and Tools both call it.
 */
export function useClearDoneSetup(me: string, done: boolean): void {
  useEffect(() => { if (done) setSetupHidden(me, false) }, [me, done])
}
