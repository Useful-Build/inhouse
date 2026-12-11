// What the product shows in place of the pages, from the first resource the client reads (`meta`), which carries the
// failure with its kind. Not on the team (a 403 not invited or removed) and signed out (a 401: the Access session ended)
// can't be fixed by asking again; any other failure is a load error with Retry. `loading` renders the initial neutral
// loading screen (`NotConnected`), or the shell's frame when this browser was signed in last time (`wasSignedIn`).
import type { AgentData } from '../agent/types'
import { notOnTeam } from './not-on-team'
import { PINNED_HINT_KEY } from './pinned-hint'

export type StartScreen = 'app' | 'not-connected' | 'not-on-team' | 'signed-out' | 'load-error'

export function startScreen(data: Pick<AgentData, 'resources'>): StartScreen {
  const r = data.resources.meta
  if (r.status === 'ready') return 'app'
  if (r.status === 'loading') return 'not-connected'
  if (notOnTeam(data)) return 'not-on-team'
  if (r.error === 'unauthorized') return 'signed-out'
  return 'load-error'
}

// ---------- the "was signed in" hint ----------
// One flag in this browser, no content (no member, no name, no time): the app showed for a signed-in member here, and
// nobody signed out since. With it a reload paints the shell's frame (sidebar, top bar, skeletons) while `meta` loads,
// in place of the full-screen loading screen. A wrong hint (the Access session ended, the member was removed) costs a
// moment of skeletons before the signed-out or not-on-team screen, which removes the hint. A load error keeps it: the
// person is still signed in. A storage that refuses reads as no hint: the loading screen shows, as before.
export const SIGNED_IN_KEY = 'inhouse.ui.signedIn'

type HintStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** Whether this browser was signed in when the app last started (or since): read once, as the page loads. */
export function wasSignedIn(storage: HintStorage = localStorage): boolean {
  try { return storage.getItem(SIGNED_IN_KEY) === '1' }
  catch (err) { console.warn('Inhouse: could not read the signed-in hint, showing the loading screen.', err); return false }
}

/** Keeps the hint in step with the start screen: set once the app shows, removed by a screen that says the person is out. */
export function noteStartScreen(screen: StartScreen, storage: HintStorage = localStorage): void {
  if (screen === 'app') write(storage, s => s.setItem(SIGNED_IN_KEY, '1'))
  else if (screen === 'signed-out' || screen === 'not-on-team') forgetSignedIn(storage)
}

/** Sign out (with the saved session): the next load shows the loading screen, not a frame for someone who left. */
export function forgetSignedIn(storage: HintStorage = localStorage): void {
  write(storage, s => { s.removeItem(SIGNED_IN_KEY); s.removeItem(PINNED_HINT_KEY) })
}

function write(storage: HintStorage, op: (s: HintStorage) => void) {
  try { op(storage) }
  catch (err) { console.warn('Inhouse: could not update the signed-in hint.', err) }
}
