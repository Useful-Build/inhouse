// What each state of a tool connected by address means, apart from the Tools page's words (view.ts): the chat's
// composer reads `isConnected` (state/derive.ts), and it loads with Today, so this stays small and the words load with the page.
import type { ToolConnectionDetail } from '../../../../shared/contract/tools'

export type State = ToolConnectionDetail['state']

/**
 * What each state of the hub means for the page. (A table, not comparisons: the app's icon check reads every quoted word with an
 * underscore as an icon name, and a state word isn't one.)
 * `waits`: the credential it waits for on that path. `worked`: it has been connected, so the Tools list files it under Connected.
 * `lost`: it worked and now doesn't (the one notice). `review`: signed in, an Admin confirms the tools next.
 */
export const STATE: Record<State, { waits: 'signin' | 'key' | null; worked: boolean; lost: 'login' | 'key' | 'down' | null; review: boolean; first: boolean }> = {
  waiting_signin: { waits: 'signin', worked: false, lost: null, review: false, first: true },
  waiting_key: { waits: 'key', worked: false, lost: null, review: false, first: true },
  needs_review: { waits: null, worked: false, lost: null, review: true, first: false },
  live: { waits: null, worked: true, lost: null, review: false, first: false },
  sign_in_again: { waits: 'signin', worked: true, lost: 'login', review: false, first: false },
  needs_key: { waits: 'key', worked: true, lost: 'key', review: false, first: false },
  unavailable: { waits: null, worked: true, lost: 'down', review: false, first: false },
}

/** Connected, but the leak check leaves its tools out of the agent's list (too much to check at once): the agent can't use them. */
export const isLeftOut = (c: Pick<ToolConnectionDetail, 'state' | 'leftOut'>): boolean => c.leftOut === true && STATE[c.state].worked && STATE[c.state].lost === null

/** A state the person has to hear about: something was working and now isn't, or its tools are left out. */
export const needsAttention = (c: Pick<ToolConnectionDetail, 'state' | 'leftOut'>): boolean => STATE[c.state].lost !== null || isLeftOut(c)

/** The Tools list puts a tool that has worked under Connected, and one still being set up under Being connected. */
export const isConnected = (state: State): boolean => STATE[state].worked

/** How a tool that worked stopped: its login ended, its key was refused, or its tools can't be read now. Null while it works or was never connected. */
export const lostOf = (state: State): 'login' | 'key' | 'down' | null => STATE[state].lost

/** Signed in, and an Admin confirms its tools next. */
export const isReview = (state: State): boolean => STATE[state].review
