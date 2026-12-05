// "Hide setup" on Today's first-day checklist (Today redesign, build 1), kept per person. The app has no personal setting
// for it (a new one would be a server registry change), so it's kept in this browser, by person (each brand has its own
// origin, so its own storage): another browser shows the checklist again, and the way back is always there (the line
// under the greeting, and Tools).
import { useSyncExternalStore } from 'react'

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

/** `key`: the person's member id. */
export const isSetupHidden = (key: string): boolean => all()[key] === true

/** Hides or shows setup for this person. Storage that refuses the write keeps the choice for this visit and says why. */
export function setSetupHidden(key: string, on: boolean): void {
  const next = { ...all() }
  if (on) next[key] = true; else delete next[key]
  hidden = next
  try { localStorage.setItem(KEY, JSON.stringify(next)) }
  catch (e) { console.warn('Inhouse: could not save whether setup is hidden.', e) }
  listeners.forEach(l => l())
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }

/** Whether this person hid setup, kept current across Today and Tools. */
export const useSetupHidden = (key: string): boolean => useSyncExternalStore(subscribe, () => isSetupHidden(key), () => isSetupHidden(key))
