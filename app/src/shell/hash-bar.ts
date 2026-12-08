// The app's one address bar: the browser's, with a record of what the app wrote (see route-sync.ts). Every write of the hash
// goes through `hashBar`; no other file calls history.replaceState or history.pushState (build-support/route-sync-wiring.test.ts).
import { noteRoute } from '../breadcrumbs'
import { createHashBar } from './route-sync'

/**
 * The sign-in return's address (`/tools/slack?connected=1`) becomes the app's own (`/#/tools/slack`): the one
 * write that changes the path and drops the query, so the code and state in it don't stay in the address bar or the history.
 */
export const leaveSignInReturn = (hash: string): void => history.replaceState(history.state, '', `/${hash}`)

export const hashBar = createHashBar({
  hash: () => location.hash,
  state: () => history.state,
  // Each move is a breadcrumb for client error reports (one per change of place).
  replace: (state, hash) => { history.replaceState(state, '', hash); noteRoute(hash) },
  push: (state, hash) => { history.pushState(state, '', hash); noteRoute(hash) },
})
